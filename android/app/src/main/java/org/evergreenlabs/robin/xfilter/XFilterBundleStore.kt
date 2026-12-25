package org.evergreenlabs.robin.xfilter

import android.content.Context
import android.util.Log
import io.sentry.Sentry
import io.sentry.SentryLevel
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.Executors
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.evergreenlabs.robin.BuildConfig

data class XFilterAssets(
    val js: String,
    val css: String,
    val version: String,
    val isOTA: Boolean,
)

@Serializable
data class XFilterBundleManifest(
    val version: String? = null,
    val minAppVersion: String? = null,
    val url: String? = null,
    val sha256: String? = null,
    val sig: String? = null,
    val killSwitch: Boolean = false,
)

@Serializable
data class XFilterBundlePayload(
    val version: String,
    val js: String,
    val css: String,
)

@Serializable
private data class XFilterBundleMeta(
    val version: String = "0.0.0",
)

enum class XFilterActivationDecision {
    USE_OTA,
    USE_BUNDLED_KILL_SWITCH,
    USE_BUNDLED_MISSING_OR_MALFORMED,
    USE_BUNDLED_SUPERSEDED,
    USE_BUNDLED_QUARANTINED,
    USE_BUNDLED_APP_TOO_OLD,
    USE_BUNDLED_UNVERIFIED,
}

/**
 * Manages cryptographically signed Over-The-Air (OTA) `filter-core.{js,css}` bundles
 * hosted on `https://robin-evergreen.web.app/x-filter/` and referenced by Firebase
 * Remote Config (`x_filter_bundle`). Mirrors iOS `XFilterBundleStore`.
 *
 * Updates download and verify in the background and take effect **on next app launch only**.
 * If an OTA bundle hits the 5.5s boot-gate timeout twice consecutively, it is quarantined
 * and removed so the next launch automatically reverts to the app-bundled copy.
 */
class XFilterBundleStore(
    context: Context,
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val storageDir = File(appContext.filesDir, STORAGE_DIR_NAME)
    private val activeBundleFile = File(storageDir, ACTIVE_BUNDLE_FILE)
    private val activeMetaFile = File(storageDir, ACTIVE_META_FILE)
    private val lock = Any()
    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "xfilter-ota").apply { isDaemon = true }
    }

    @Volatile
    private var resolvedAssets: XFilterAssets? = null
    private var inFlightVersion: String? = null

    /** Frozen once per process launch so downloaded updates never churn mid-session. */
    fun activeAssets(): XFilterAssets {
        resolvedAssets?.let { return it }
        synchronized(lock) {
            resolvedAssets?.let { return it }
            val resolved = resolveLaunchAssetsLocked()
            resolvedAssets = resolved
            return resolved
        }
    }

    fun handleRemoteConfigManifest(rawJson: String) {
        val manifest = parseManifest(rawJson) ?: return
        if (manifest.killSwitch) {
            Log.w(TAG, "x-filter OTA killSwitch active — clearing cached bundle")
            synchronized(lock) {
                prefs.edit().putBoolean(KEY_KILL_SWITCH, true).apply()
                removeCachedBundleLocked()
            }
            return
        }

        val quarantined: Set<String>
        val cachedMeta: XFilterBundleManifest?
        synchronized(lock) {
            prefs.edit().putBoolean(KEY_KILL_SWITCH, false).apply()
            quarantined = loadQuarantinedVersionsLocked()
            cachedMeta = loadCachedMetaLocked()
        }

        val version = manifest.version?.trim().orEmpty()
        val minAppVersion = manifest.minAppVersion?.trim().orEmpty()
        val urlString = manifest.url?.trim().orEmpty()
        val sha256 = manifest.sha256?.trim()?.lowercase().orEmpty()
        val sig = manifest.sig?.trim().orEmpty()

        if (version.isEmpty() ||
            minAppVersion.isEmpty() ||
            !isAllowedBundleUrl(urlString) ||
            !isValidSha256Hex(sha256) ||
            !verifySignature(
                version = version,
                minAppVersion = minAppVersion,
                sha256 = sha256,
                signatureBase64Der = sig,
                publicKeySpkiBase64 = PINNED_PUBLIC_KEY_SPKI_BASE64,
            )
        ) {
            Log.w(TAG, "Rejected invalid or unsigned x-filter OTA manifest")
            return
        }

        val appVersion = BuildConfig.VERSION_NAME
        if (compareDotVersions(appVersion, minAppVersion) < 0) {
            Log.i(TAG, "Skipping x-filter OTA $version: requires app >= $minAppVersion (current $appVersion)")
            return
        }

        val bundledVersion = loadBundledVersion()
        if (compareDotVersions(version, bundledVersion) <= 0) {
            return
        }

        if (quarantined.contains(version)) {
            Log.i(TAG, "Skipping quarantined x-filter OTA $version")
            return
        }

        if (cachedMeta != null &&
            cachedMeta.version == version &&
            cachedMeta.sha256?.lowercase() == sha256
        ) {
            return
        }

        synchronized(lock) {
            if (inFlightVersion == version) return
            inFlightVersion = version
        }

        val normalizedManifest = XFilterBundleManifest(
            version = version,
            minAppVersion = minAppVersion,
            url = urlString,
            sha256 = sha256,
            sig = sig,
            killSwitch = false,
        )

        executor.execute {
            try {
                downloadAndStage(normalizedManifest, sha256, version)
            } finally {
                synchronized(lock) {
                    if (inFlightVersion == version) {
                        inFlightVersion = null
                    }
                }
            }
        }
    }

    fun recordBootSuccess() {
        synchronized(lock) {
            val assets = resolvedAssets ?: return
            if (!assets.isOTA) return
            val counts = loadFailureCountsLocked()
            if (counts.remove(assets.version) != null) {
                saveFailureCountsLocked(counts)
            }
        }
    }

    fun recordBootFailure() {
        var quarantinedInfo: Pair<String, Int>? = null
        synchronized(lock) {
            val assets = resolvedAssets ?: return
            if (!assets.isOTA) return
            val counts = loadFailureCountsLocked()
            val nextCount = (counts[assets.version] ?: 0) + 1
            if (nextCount >= MAX_CONSECUTIVE_BOOT_FAILURES) {
                val quarantined = loadQuarantinedVersionsLocked().toMutableSet()
                quarantined.add(assets.version)
                saveQuarantinedVersionsLocked(quarantined)
                counts.remove(assets.version)
                saveFailureCountsLocked(counts)
                removeCachedBundleLocked()
                quarantinedInfo = assets.version to nextCount
            } else {
                counts[assets.version] = nextCount
                saveFailureCountsLocked(counts)
            }
        }

        quarantinedInfo?.let { (version, count) ->
            Log.e(TAG, "Quarantined x-filter OTA $version after $count consecutive boot timeouts")
            runCatching {
                if (Sentry.isEnabled()) {
                    Sentry.withScope { scope ->
                        scope.level = SentryLevel.WARNING
                        scope.setTag("source", "xfilter_ota_quarantine")
                        scope.setExtra("bundleVersion", version)
                        scope.setExtra("consecutiveFailures", count.toString())
                        Sentry.captureMessage("x-filter OTA quarantined after repeated boot timeouts")
                    }
                }
            }
        }
    }

    private fun downloadAndStage(
        manifest: XFilterBundleManifest,
        expectedSha256: String,
        version: String,
    ) {
        var connection: HttpURLConnection? = null
        try {
            val url = URL(manifest.url)
            connection = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = NETWORK_TIMEOUT_MS
                readTimeout = NETWORK_TIMEOUT_MS
                useCaches = false
                instanceFollowRedirects = false
                requestMethod = "GET"
            }
            val status = connection.responseCode
            if (status != HttpURLConnection.HTTP_OK) {
                Log.w(TAG, "Failed to download x-filter OTA $version: HTTP $status")
                return
            }
            val bytes = readBoundedBytes(connection, MAX_BUNDLE_BYTES)
            if (bytes == null || bytes.isEmpty()) {
                Log.w(TAG, "Rejected x-filter OTA $version: empty or oversized payload")
                return
            }
            val actualSha256 = sha256Hex(bytes)
            if (actualSha256 != expectedSha256) {
                Log.w(TAG, "Rejected x-filter OTA $version: SHA-256 mismatch")
                return
            }
            val payload = decodeAndValidatePayload(bytes, version)
            if (payload == null) {
                Log.w(TAG, "Rejected x-filter OTA $version: invalid bundle JSON")
                return
            }
            val metaJson = encodeManifest(manifest)
            synchronized(lock) {
                if (!storageDir.exists()) storageDir.mkdirs()
                writeAtomic(activeBundleFile, bytes)
                writeAtomic(activeMetaFile, metaJson.toByteArray(StandardCharsets.UTF_8))
            }
            Log.i(TAG, "Staged verified x-filter OTA $version for next app launch")
        } catch (e: Exception) {
            Log.w(TAG, "Failed to stage x-filter OTA $version: ${e.localizedMessage}")
        } finally {
            connection?.disconnect()
        }
    }

    private fun readBoundedBytes(connection: HttpURLConnection, maxBytes: Int): ByteArray? {
        if (connection.contentLength > maxBytes) return null
        connection.inputStream.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                total += read
                if (total > maxBytes) return null
                out.write(buf, 0, read)
            }
            return out.toByteArray()
        }
    }

    private fun writeAtomic(target: File, data: ByteArray) {
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(data)
        try {
            Files.move(
                tmp.toPath(),
                target.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
                StandardCopyOption.ATOMIC_MOVE,
            )
        } catch (_: Exception) {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }

    private fun resolveLaunchAssetsLocked(): XFilterAssets {
        val bundledVersion = loadBundledVersion()
        val killSwitch = prefs.getBoolean(KEY_KILL_SWITCH, false)
        val meta = loadCachedMetaLocked()
        val bundleBytes = if (activeBundleFile.exists()) {
            runCatching {
                if (activeBundleFile.length() in 1..MAX_BUNDLE_BYTES.toLong()) {
                    activeBundleFile.readBytes()
                } else {
                    null
                }
            }.getOrNull()
        } else {
            null
        }
        val quarantined = loadQuarantinedVersionsLocked()

        val decision = evaluateActivationDecision(
            killSwitch = killSwitch,
            meta = meta,
            bundleBytes = bundleBytes,
            bundledVersion = bundledVersion,
            appVersion = BuildConfig.VERSION_NAME,
            quarantinedVersions = quarantined,
            publicKeySpkiBase64 = PINNED_PUBLIC_KEY_SPKI_BASE64,
        )

        if (decision != XFilterActivationDecision.USE_OTA) {
            if (decision != XFilterActivationDecision.USE_BUNDLED_APP_TOO_OLD &&
                (activeBundleFile.exists() || activeMetaFile.exists())
            ) {
                removeCachedBundleLocked()
            }
            val bundled = loadBundledAssets(bundledVersion)
            Log.i(TAG, "x-filter active: bundled ${bundled.version} ($decision)")
            return bundled
        }

        val verifiedMeta = meta!!
        val verifiedVersion = verifiedMeta.version!!
        val payload = decodeAndValidatePayload(bundleBytes!!, verifiedVersion)
        if (payload == null) {
            removeCachedBundleLocked()
            val bundled = loadBundledAssets(bundledVersion)
            Log.w(TAG, "Cleared invalid cached x-filter OTA $verifiedVersion; using bundled ${bundled.version}")
            return bundled
        }

        Log.i(TAG, "x-filter active: OTA $verifiedVersion (bundled $bundledVersion)")
        return XFilterAssets(
            js = payload.js,
            css = payload.css,
            version = verifiedVersion,
            isOTA = true,
        )
    }

    private fun loadQuarantinedVersionsLocked(): Set<String> =
        prefs.getStringSet(KEY_QUARANTINED_VERSIONS, emptySet())?.toSet().orEmpty()

    private fun saveQuarantinedVersionsLocked(versions: Set<String>) {
        prefs.edit().putStringSet(KEY_QUARANTINED_VERSIONS, versions).apply()
    }

    private fun loadFailureCountsLocked(): MutableMap<String, Int> {
        val raw = prefs.getString(KEY_BOOT_FAILURE_COUNTS, null) ?: return mutableMapOf()
        return runCatching {
            json.decodeFromString<Map<String, Int>>(raw).toMutableMap()
        }.getOrDefault(mutableMapOf())
    }

    private fun saveFailureCountsLocked(counts: Map<String, Int>) {
        prefs.edit().putString(KEY_BOOT_FAILURE_COUNTS, json.encodeToString(counts)).apply()
    }

    private fun loadCachedMetaLocked(): XFilterBundleManifest? {
        if (!activeMetaFile.exists()) return null
        return runCatching {
            parseManifest(activeMetaFile.readText(StandardCharsets.UTF_8))
        }.getOrNull()
    }

    private fun removeCachedBundleLocked() {
        runCatching { if (activeBundleFile.exists()) activeBundleFile.delete() }
        runCatching { if (activeMetaFile.exists()) activeMetaFile.delete() }
    }

    private fun loadBundledVersion(): String =
        runCatching {
            val raw = readAsset(META_ASSET)
            json.decodeFromString<XFilterBundleMeta>(raw).version.ifBlank { "0.0.0" }
        }.getOrDefault("0.0.0")

    private fun loadBundledAssets(version: String = loadBundledVersion()): XFilterAssets =
        XFilterAssets(
            js = readAsset(JS_ASSET),
            css = readAsset(CSS_ASSET),
            version = version,
            isOTA = false,
        )

    private fun readAsset(path: String): String {
        appContext.assets.open(path).use { input ->
            BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { reader ->
                return reader.readText()
            }
        }
    }

    companion object {
        private const val TAG = "XFilterOTA"
        private const val PREFS = "robin_prefs"
        private const val STORAGE_DIR_NAME = "x-filter"
        private const val ACTIVE_BUNDLE_FILE = "active.json"
        private const val ACTIVE_META_FILE = "active-meta.json"
        private const val KEY_KILL_SWITCH = "robin:xfilter:killSwitch"
        private const val KEY_QUARANTINED_VERSIONS = "robin:xfilter:quarantinedVersions"
        private const val KEY_BOOT_FAILURE_COUNTS = "robin:xfilter:bootFailureCounts"
        private const val CSS_ASSET = "x-filter/filter-core.css"
        private const val JS_ASSET = "x-filter/filter-core.js"
        private const val META_ASSET = "x-filter/bundle-meta.json"
        private const val SENTINEL_JS = "__ROBIN_FILTER_INSTALLED__"
        private const val NETWORK_TIMEOUT_MS = 15_000
        private val json = Json { ignoreUnknownKeys = true }

        const val REMOTE_CONFIG_KEY = "x_filter_bundle"
        const val ALLOWED_URL_PREFIX = "https://robin-evergreen.web.app/x-filter/"
        const val PINNED_PUBLIC_KEY_SPKI_BASE64 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEkqBuhApbWOzA0wL/KfJUBZLdAlv7Qqo3ErJDfbZbDo7Vl8AaGd06FgPZ5aeJUzGhkEKxbi6qiM8T03PJdnMm9g=="
        const val MAX_BUNDLE_BYTES = 2 * 1024 * 1024
        const val MAX_CONSECUTIVE_BOOT_FAILURES = 2

        fun canonicalSigningPayload(version: String, minAppVersion: String, sha256: String): ByteArray =
            "robin-xfilter-v1\n$version\n$minAppVersion\n$sha256".toByteArray(StandardCharsets.UTF_8)

        fun sha256Hex(data: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(data)
            val sb = StringBuilder(digest.size * 2)
            for (b in digest) {
                sb.append("%02x".format(b.toInt() and 0xff))
            }
            return sb.toString()
        }

        fun isValidSha256Hex(value: String): Boolean {
            if (value.length != 64) return false
            return value.all { (it in '0'..'9') || (it in 'a'..'f') }
        }

        fun verifySignature(
            version: String,
            minAppVersion: String,
            sha256: String,
            signatureBase64Der: String,
            publicKeySpkiBase64: String,
        ): Boolean =
            runCatching {
                val decoder = Base64.getDecoder()
                val pubDer = decoder.decode(publicKeySpkiBase64.trim())
                val sigDer = decoder.decode(signatureBase64Der.trim())
                val keySpec = X509EncodedKeySpec(pubDer)
                val publicKey = KeyFactory.getInstance("EC").generatePublic(keySpec)
                val verifier = Signature.getInstance("SHA256withECDSA")
                verifier.initVerify(publicKey)
                verifier.update(canonicalSigningPayload(version, minAppVersion, sha256))
                verifier.verify(sigDer)
            }.getOrDefault(false)

        fun isAllowedBundleUrl(urlString: String): Boolean {
            if (!urlString.startsWith(ALLOWED_URL_PREFIX)) return false
            if (!urlString.endsWith(".json")) return false
            if (urlString.contains("..") || urlString.contains("?") || urlString.contains("#")) {
                return false
            }
            val filename = urlString.removePrefix(ALLOWED_URL_PREFIX)
            if (filename.isEmpty() || filename.contains("/")) return false
            return filename.all { ch ->
                ch in '0'..'9' || ch in 'A'..'Z' || ch in 'a'..'z' || ch == '.' || ch == '_' || ch == '-'
            }
        }

        fun compareDotVersions(a: String, b: String): Int {
            fun parse(raw: String): List<Int>? {
                val trimmed = raw.trim()
                if (trimmed.isEmpty()) return null
                val parts = trimmed.split('.')
                val nums = ArrayList<Int>(parts.size)
                for (p in parts) {
                    if (p.isEmpty()) return null
                    val n = p.toIntOrNull() ?: return null
                    if (n < 0) return null
                    nums.add(n)
                }
                return nums
            }
            val pa = parse(a) ?: return 0
            val pb = parse(b) ?: return 0
            val maxLen = maxOf(pa.size, pb.size)
            for (i in 0 until maxLen) {
                val va = if (i < pa.size) pa[i] else 0
                val vb = if (i < pb.size) pb[i] else 0
                if (va < vb) return -1
                if (va > vb) return 1
            }
            return 0
        }

        fun parseManifest(rawJson: String): XFilterBundleManifest? {
            val trimmed = rawJson.trim()
            if (trimmed.isEmpty()) return null
            return runCatching {
                json.decodeFromString<XFilterBundleManifest>(trimmed)
            }.getOrNull()
        }

        fun encodeManifest(manifest: XFilterBundleManifest): String =
            json.encodeToString(manifest)

        fun decodeAndValidatePayload(data: ByteArray, expectedVersion: String): XFilterBundlePayload? =
            runCatching {
                val payload = json.decodeFromString<XFilterBundlePayload>(String(data, StandardCharsets.UTF_8))
                if (payload.version != expectedVersion) return null
                if (payload.js.isBlank() || payload.css.isBlank()) return null
                if (!payload.js.contains(SENTINEL_JS)) return null
                payload
            }.getOrNull()

        fun evaluateActivationDecision(
            killSwitch: Boolean,
            meta: XFilterBundleManifest?,
            bundleBytes: ByteArray?,
            bundledVersion: String,
            appVersion: String,
            quarantinedVersions: Set<String>,
            publicKeySpkiBase64: String,
        ): XFilterActivationDecision {
            if (killSwitch) return XFilterActivationDecision.USE_BUNDLED_KILL_SWITCH
            if (meta == null || bundleBytes == null) {
                return XFilterActivationDecision.USE_BUNDLED_MISSING_OR_MALFORMED
            }
            val version = meta.version ?: return XFilterActivationDecision.USE_BUNDLED_MISSING_OR_MALFORMED
            val minAppVersion = meta.minAppVersion ?: return XFilterActivationDecision.USE_BUNDLED_MISSING_OR_MALFORMED
            val expectedSha256 = meta.sha256?.lowercase() ?: return XFilterActivationDecision.USE_BUNDLED_MISSING_OR_MALFORMED
            val sig = meta.sig ?: return XFilterActivationDecision.USE_BUNDLED_MISSING_OR_MALFORMED
            if (meta.killSwitch) return XFilterActivationDecision.USE_BUNDLED_KILL_SWITCH
            if (bundleBytes.isEmpty() || bundleBytes.size > MAX_BUNDLE_BYTES || !isValidSha256Hex(expectedSha256)) {
                return XFilterActivationDecision.USE_BUNDLED_MISSING_OR_MALFORMED
            }
            if (quarantinedVersions.contains(version)) {
                return XFilterActivationDecision.USE_BUNDLED_QUARANTINED
            }
            if (compareDotVersions(version, bundledVersion) <= 0) {
                return XFilterActivationDecision.USE_BUNDLED_SUPERSEDED
            }
            if (compareDotVersions(appVersion, minAppVersion) < 0) {
                return XFilterActivationDecision.USE_BUNDLED_APP_TOO_OLD
            }
            if (sha256Hex(bundleBytes) != expectedSha256) {
                return XFilterActivationDecision.USE_BUNDLED_UNVERIFIED
            }
            if (!verifySignature(version, minAppVersion, expectedSha256, sig, publicKeySpkiBase64)) {
                return XFilterActivationDecision.USE_BUNDLED_UNVERIFIED
            }
            if (decodeAndValidatePayload(bundleBytes, version) == null) {
                return XFilterActivationDecision.USE_BUNDLED_UNVERIFIED
            }
            return XFilterActivationDecision.USE_OTA
        }
    }
}
