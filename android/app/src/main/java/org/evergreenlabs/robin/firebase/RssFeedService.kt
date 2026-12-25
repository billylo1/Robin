package org.evergreenlabs.robin.firebase

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.WebView
import com.google.firebase.FirebaseApp
import com.google.firebase.appcheck.FirebaseAppCheck
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.evergreenlabs.robin.xfilter.FilterSettings
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume

@Serializable
data class RssFeedFiltersPayload(
    val hidePromoted: Boolean = true,
    val hideLiveContent: Boolean = true,
    val hideKeywords: List<String> = emptyList(),
    val allowedLanguages: List<String> = emptyList(),
    val includeReposts: Boolean = true,
    val includeReplies: Boolean = true,
) {
    companion object {
        fun from(
            settings: FilterSettings,
            includeReposts: Boolean,
            includeReplies: Boolean,
        ): RssFeedFiltersPayload = RssFeedFiltersPayload(
            hidePromoted = settings.hidePromoted,
            hideLiveContent = settings.hideLiveContent,
            hideKeywords = settings.hideKeywords,
            allowedLanguages = settings.allowedLanguages,
            includeReposts = includeReposts,
            includeReplies = includeReplies,
        )
    }
}

@Serializable
data class RssGqlMetaPayload(
    val queryId: String,
    val operationName: String? = null,
    val method: String? = null,
    val endpointBase: String? = null,
    val features: Map<String, Boolean>? = null,
    val variables: Map<String, JsonPrimitive>? = null,
    val fieldToggles: Map<String, Boolean>? = null,
)

@Serializable
data class RssSessionCookies(
    @SerialName("auth_token") val authToken: String,
    val ct0: String,
    val twid: String? = null,
    val kdt: String? = null,
)

data class RssStoredCredentials(
    val feedToken: String,
    val manageSecret: String,
)

@Serializable
data class RssCreateResponse(
    val feedToken: String,
    val manageSecret: String,
    val feedUrl: String,
    val status: String? = null,
    val itemCount: Int? = null,
    val lastFetchedAt: Long? = null,
)

@Serializable
data class FlipboardUser(
    val userid: String? = null,
    val screenname: String? = null,
    val name: String? = null,
)

@Serializable
data class FlipboardMagazine(
    val id: String,
    val title: String,
    val magazineTarget: String,
    val visibility: String = "public",
    val itemCount: Int? = null,
    val url: String? = null,
)

@Serializable
data class FlipboardSummary(
    val enabled: Boolean = false,
    val status: String = "active",
    val userName: String? = null,
    val magazineId: String? = null,
    val magazineTarget: String? = null,
    val magazineTitle: String? = null,
    val magazineVisibility: String? = null,
    val lastSyncedAt: Long? = null,
    val lastSyncedCount: Int? = null,
    val totalSyncedCount: Int? = null,
    val lastError: String? = null,
)

@Serializable
data class FlipboardMagazinesResponse(
    val user: FlipboardUser? = null,
    val magazines: List<FlipboardMagazine> = emptyList(),
)

@Serializable
data class FlipboardSyncResponse(
    val flipboard: FlipboardSummary? = null,
    val flippedCount: Int? = null,
    val failedCount: Int? = null,
)

@Serializable
data class RssStatusResponse(
    val status: String? = null,
    val lastError: String? = null,
    val lastFetchedAt: Long? = null,
    val itemCount: Int? = null,
    val flipboard: FlipboardSummary? = null,
)

@Serializable
data class RssRotateResponse(
    val feedToken: String,
    val feedUrl: String,
    val status: String? = null,
    val lastFetchedAt: Long? = null,
)

@Serializable
private data class RssDeleteResponse(
    val deleted: Boolean? = null,
)

@Serializable
private data class RssErrorResponse(
    val error: String? = null,
)

@Serializable
private data class RssCreateRequest(
    val action: String = "create",
    val cookies: RssSessionCookies,
    val filters: RssFeedFiltersPayload,
    val gqlMeta: RssGqlMetaPayload? = null,
)

@Serializable
private data class RssRefreshRequest(
    val action: String = "refresh",
    val feedToken: String,
    val manageSecret: String,
    val cookies: RssSessionCookies,
    val filters: RssFeedFiltersPayload,
    val gqlMeta: RssGqlMetaPayload? = null,
)

@Serializable
private data class RssUpdateFiltersRequest(
    val action: String = "updateFilters",
    val feedToken: String,
    val manageSecret: String,
    val filters: RssFeedFiltersPayload,
)

@Serializable
private data class RssTokenActionRequest(
    val action: String,
    val feedToken: String,
    val manageSecret: String,
)

@Serializable
private data class FlipboardMagazinesRequest(
    val action: String = "flipboardMagazines",
    val feedToken: String,
    val manageSecret: String,
    val flipboardCookies: String? = null,
)

@Serializable
private data class FlipboardConnectRequest(
    val action: String = "flipboardConnect",
    val feedToken: String,
    val manageSecret: String,
    val flipboardCookies: String? = null,
    val magazineTarget: String,
    val syncNow: Boolean = true,
)

@Serializable
private data class FlipboardDisconnectResponse(
    val disconnected: Boolean? = null,
)

class RssFeedException(message: String) : Exception(message)

/**
 * Encrypts RSS credentials at rest using AndroidKeyStore AES-256-GCM without extra dependencies.
 */
object RssCredentialVault {
    private const val PREFS_NAME = "robin_rss_vault_v1"
    private const val KEY_FEED_TOKEN = "enc_feed_token"
    private const val KEY_MANAGE_SECRET = "enc_manage_secret"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "robin_rss_vault_aes_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val IV_LENGTH = 12
    private const val TAG_BITS = 128

    fun save(context: Context, creds: RssStoredCredentials) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(KEY_FEED_TOKEN, encrypt(creds.feedToken))
            .putString(KEY_MANAGE_SECRET, encrypt(creds.manageSecret))
            .apply()
    }

    fun updateFeedToken(context: Context, newToken: String) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(KEY_FEED_TOKEN, encrypt(newToken))
            .apply()
    }

    fun load(context: Context): RssStoredCredentials? {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val encToken = prefs.getString(KEY_FEED_TOKEN, null) ?: return null
        val encSecret = prefs.getString(KEY_MANAGE_SECRET, null) ?: return null
        val token = decrypt(encToken) ?: return null
        val secret = decrypt(encSecret) ?: return null
        if (token.isEmpty() || secret.isEmpty()) return null
        return RssStoredCredentials(feedToken = token, manageSecret = secret)
    }

    fun clear(context: Context) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().clear().apply()
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        gen.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    private fun encrypt(plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ct.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(ct, 0, combined, iv.size, ct.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String): String? = runCatching {
        val combined = Base64.decode(encoded, Base64.NO_WRAP)
        if (combined.size <= IV_LENGTH) return null
        val iv = combined.copyOfRange(0, IV_LENGTH)
        val ct = combined.copyOfRange(IV_LENGTH, combined.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(TAG_BITS, iv))
        String(cipher.doFinal(ct), Charsets.UTF_8)
    }.getOrNull()
}

object RssFeedService {
    private const val REQUEST_TIMEOUT_MS = 20_000
    private const val SYNC_TIMEOUT_MS = 45_000

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    fun extractFlipboardCookies(): String? {
        val cm = CookieManager.getInstance()
        cm.flush()
        val raw = cm.getCookie("https://flipboard.com")?.trim()
        return raw?.takeIf { it.isNotEmpty() }
    }

    fun hasFlipboardLoginCookie(): Boolean {
        val raw = extractFlipboardCookies() ?: return false
        for (part in raw.split(';')) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val name = part.substring(0, idx).trim()
            val value = part.substring(idx + 1).trim()
            if (name == "userid" && value.isNotEmpty() && value != "0") {
                return true
            }
        }
        return false
    }

    fun clearFlipboardCookies() {
        val cm = CookieManager.getInstance()
        val raw = cm.getCookie("https://flipboard.com") ?: return
        for (part in raw.split(';')) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val name = part.substring(0, idx).trim()
            if (name.isEmpty()) continue
            cm.setCookie("https://flipboard.com", "$name=; Max-Age=0; Path=/; Domain=.flipboard.com")
            cm.setCookie("https://flipboard.com", "$name=; Max-Age=0; Path=/")
        }
        cm.flush()
    }

    fun extractXCookies(): RssSessionCookies? {
        val cm = CookieManager.getInstance()
        cm.flush()
        val primary = parseCookieHeader(cm.getCookie("https://x.com"))
        val fallback = parseCookieHeader(cm.getCookie("https://twitter.com"))
        val authToken = primary["auth_token"] ?: fallback["auth_token"]
        val ct0 = primary["ct0"] ?: fallback["ct0"]
        if (authToken.isNullOrBlank() || ct0.isNullOrBlank()) return null
        return RssSessionCookies(
            authToken = authToken,
            ct0 = ct0,
            twid = primary["twid"] ?: fallback["twid"],
            kdt = primary["kdt"] ?: fallback["kdt"],
        )
    }

    suspend fun readGqlMeta(webView: WebView?): RssGqlMetaPayload? {
        if (webView == null) return null
        val script = """
            (function(){
              if (window.__ROBIN_HOME_LATEST_GQL__) {
                return JSON.stringify(window.__ROBIN_HOME_LATEST_GQL__);
              }
              try {
                var cached = localStorage.getItem('robin:homeLatestGql');
                if (cached) return cached;
              } catch (e1) {}
              try {
                var entries = performance.getEntriesByType('resource') || [];
                var re = /(https?:\/\/(?:api\.)?(?:x|twitter)\.com(?:\/i\/api)?\/graphql|\/i\/api\/graphql)\/([A-Za-z0-9_-]{8,64})\/(HomeLatestTimeline(?:Query)?)\b/;
                for (var i = entries.length - 1; i >= 0; i--) {
                  var u = String(entries[i].name || '');
                  var m = re.exec(u);
                  if (m && m[2] && m[3]) {
                    var feats = null;
                    var fq = /[?&]features=([^&]*)/.exec(u);
                    if (fq) {
                      try {
                        var parsed = JSON.parse(decodeURIComponent(fq[1]));
                        if (parsed && typeof parsed === 'object') {
                          feats = {};
                          Object.keys(parsed).forEach(function(k){
                            if (typeof parsed[k] === 'boolean') feats[k] = parsed[k];
                          });
                        }
                      } catch (e2) {}
                    }
                    var base = m[1].indexOf('http') === 0 ? m[1] : (location.origin + m[1]);
                    return JSON.stringify({ queryId: m[2], operationName: m[3], endpointBase: base, features: feats });
                  }
                }
              } catch (e3) {}
              return '';
            })();
        """.trimIndent()
        val raw = withContext(Dispatchers.Main) {
            suspendCancellableCoroutine<String?> { cont ->
                webView.evaluateJavascript(script) { value ->
                    if (cont.isActive) cont.resume(value)
                }
            }
        } ?: return null
        val unquoted = runCatching { json.decodeFromString<String>(raw) }.getOrNull() ?: return null
        if (unquoted.isBlank()) return null
        return runCatching { json.decodeFromString<RssGqlMetaPayload>(unquoted) }.getOrNull()
    }

    suspend fun createFeed(
        cookies: RssSessionCookies,
        filters: RssFeedFiltersPayload,
        gqlMeta: RssGqlMetaPayload?,
    ): RssCreateResponse {
        val body = json.encodeToString(
            RssCreateRequest(cookies = cookies, filters = filters, gqlMeta = gqlMeta),
        )
        val resp = postJson(body)
        return json.decodeFromString(resp)
    }

    suspend fun refreshFeed(
        creds: RssStoredCredentials,
        cookies: RssSessionCookies,
        filters: RssFeedFiltersPayload,
        gqlMeta: RssGqlMetaPayload?,
    ): RssStatusResponse {
        val body = json.encodeToString(
            RssRefreshRequest(
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
                cookies = cookies,
                filters = filters,
                gqlMeta = gqlMeta,
            ),
        )
        val resp = postJson(body)
        return json.decodeFromString(resp)
    }

    suspend fun updateFilters(
        creds: RssStoredCredentials,
        filters: RssFeedFiltersPayload,
    ): RssStatusResponse {
        val body = json.encodeToString(
            RssUpdateFiltersRequest(
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
                filters = filters,
            ),
        )
        val resp = postJson(body)
        return json.decodeFromString(resp)
    }

    suspend fun fetchStatus(creds: RssStoredCredentials): RssStatusResponse {
        val body = json.encodeToString(
            RssTokenActionRequest(
                action = "status",
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
            ),
        )
        val resp = postJson(body)
        return json.decodeFromString(resp)
    }

    suspend fun rotateFeed(creds: RssStoredCredentials): RssRotateResponse {
        val body = json.encodeToString(
            RssTokenActionRequest(
                action = "rotate",
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
            ),
        )
        val resp = postJson(body)
        return json.decodeFromString(resp)
    }

    suspend fun deleteFeed(creds: RssStoredCredentials) {
        val body = json.encodeToString(
            RssTokenActionRequest(
                action = "delete",
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
            ),
        )
        val resp = postJson(body)
        json.decodeFromString<RssDeleteResponse>(resp)
    }

    suspend fun fetchFlipboardMagazines(
        creds: RssStoredCredentials,
        flipboardCookies: String?,
    ): FlipboardMagazinesResponse {
        val body = json.encodeToString(
            FlipboardMagazinesRequest(
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
                flipboardCookies = flipboardCookies,
            ),
        )
        val resp = postJson(body)
        return json.decodeFromString(resp)
    }

    suspend fun connectFlipboardMagazine(
        creds: RssStoredCredentials,
        flipboardCookies: String?,
        magazineTarget: String,
        syncNow: Boolean = true,
    ): FlipboardSyncResponse {
        val body = json.encodeToString(
            FlipboardConnectRequest(
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
                flipboardCookies = flipboardCookies,
                magazineTarget = magazineTarget,
                syncNow = syncNow,
            ),
        )
        val resp = postJson(body, timeoutMs = SYNC_TIMEOUT_MS)
        return json.decodeFromString(resp)
    }

    suspend fun syncFlipboardNow(creds: RssStoredCredentials): FlipboardSyncResponse {
        val body = json.encodeToString(
            RssTokenActionRequest(
                action = "flipboardSync",
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
            ),
        )
        val resp = postJson(body, timeoutMs = SYNC_TIMEOUT_MS)
        return json.decodeFromString(resp)
    }

    suspend fun disconnectFlipboard(creds: RssStoredCredentials) {
        val body = json.encodeToString(
            RssTokenActionRequest(
                action = "flipboardDisconnect",
                feedToken = creds.feedToken,
                manageSecret = creds.manageSecret,
            ),
        )
        val resp = postJson(body)
        json.decodeFromString<FlipboardDisconnectResponse>(resp)
    }

    private fun parseCookieHeader(raw: String?): Map<String, String> {
        if (raw.isNullOrBlank()) return emptyMap()
        val allowed = setOf("auth_token", "ct0", "twid", "kdt")
        val out = LinkedHashMap<String, String>()
        for (part in raw.split(';')) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val name = part.substring(0, idx).trim()
            if (name !in allowed) continue
            val value = part.substring(idx + 1).trim()
            if (value.isNotEmpty()) out[name] = value
        }
        return out
    }

    private fun endpointUrl(): String {
        val projectId = runCatching {
            FirebaseApp.getInstance().options.projectId
        }.getOrNull()?.trim().orEmpty()
        if (projectId.isEmpty()) {
            throw RssFeedException("RSS service is unavailable in this build.")
        }
        return "https://us-central1-$projectId.cloudfunctions.net/manageRssFeed"
    }

    private suspend fun postJson(body: String, timeoutMs: Int = REQUEST_TIMEOUT_MS): String {
        val urlStr = endpointUrl()
        val appCheckToken = runCatching {
            FirebaseAppCheck.getInstance().getAppCheckToken(false).await().token
        }.getOrNull() ?: throw RssFeedException("App verification failed. Please try again.")

        return withContext(Dispatchers.IO) {
            val conn = (URL(urlStr).openConnection() as? HttpURLConnection)
                ?: throw RssFeedException("Could not open connection.")
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = timeoutMs
                conn.readTimeout = timeoutMs
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.setRequestProperty("X-Firebase-AppCheck", appCheckToken)
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }

                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                if (code !in 200..299) {
                    val serverMsg = runCatching {
                        json.decodeFromString<RssErrorResponse>(text).error
                    }.getOrNull()
                    throw RssFeedException(
                        serverMsg?.takeIf { it.isNotBlank() } ?: "Server returned HTTP $code.",
                    )
                }
                text
            } finally {
                conn.disconnect()
            }
        }
    }
}
