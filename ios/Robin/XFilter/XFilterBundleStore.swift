import CryptoKit
import Foundation
import OSLog
import Sentry

struct XFilterAssets: Sendable {
    let js: String
    let css: String
    let version: String
    let isOTA: Bool
}

struct XFilterBundleManifest: Codable, Sendable, Equatable {
    let version: String?
    let minAppVersion: String?
    let url: String?
    let sha256: String?
    let sig: String?
    let killSwitch: Bool?
}

private struct XFilterBundlePayload: Codable, Sendable {
    let version: String
    let js: String
    let css: String
}

private struct XFilterBundleMeta: Codable, Sendable {
    let version: String
}

/// Manages cryptographically signed Over-The-Air (OTA) `filter-core.{js,css}` bundles
/// hosted on `https://robin-evergreen.web.app/x-filter/` and referenced by Firebase
/// Remote Config (`x_filter_bundle`).
///
/// Updates download and verify in the background and take effect **on next app launch only**.
/// If an OTA bundle hits the 5.5s boot-gate timeout twice consecutively, it is quarantined
/// and removed so the next launch automatically reverts to the app-bundled copy.
final class XFilterBundleStore: @unchecked Sendable {
    static let shared = XFilterBundleStore()

    static let remoteConfigKey = "x_filter_bundle"
    static let allowedURLPrefix = "https://robin-evergreen.web.app/x-filter/"
    static let pinnedPublicKeySPKIBase64 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEkqBuhApbWOzA0wL/KfJUBZLdAlv7Qqo3ErJDfbZbDo7Vl8AaGd06FgPZ5aeJUzGhkEKxbi6qiM8T03PJdnMm9g=="
    static let maxBundleBytes = 2 * 1024 * 1024
    static let maxConsecutiveBootFailures = 2

    private static let subdirectory = "x-filter"
    private static let storageDirName = "x-filter"
    private static let activeBundleFileName = "active.json"
    private static let activeMetaFileName = "active-meta.json"
    private static let killSwitchKey = "robin:xfilter:killSwitch"
    private static let quarantinedVersionsKey = "robin:xfilter:quarantinedVersions"
    private static let bootFailureCountsKey = "robin:xfilter:bootFailureCounts"
    private static let sentinelJS = "__ROBIN_FILTER_INSTALLED__"

    private let log = Logger(subsystem: "org.evergreenlabs.robin", category: "XFilterOTA")
    private let lock = NSLock()
    private let defaults = UserDefaults.standard
    private let session: URLSession

    private var resolvedAssets: XFilterAssets?
    private var inFlightVersion: String?

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 15
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: config)
    }

    /// Frozen once per process launch so downloaded updates never churn mid-session.
    var activeAssets: XFilterAssets {
        lock.lock()
        if let cached = resolvedAssets {
            lock.unlock()
            return cached
        }
        let resolved = resolveLaunchAssetsLocked()
        resolvedAssets = resolved
        lock.unlock()
        return resolved
    }

    func handleRemoteConfigManifest(_ rawJSON: String) {
        let trimmed = rawJSON.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let data = trimmed.data(using: .utf8),
              let manifest = try? JSONDecoder().decode(XFilterBundleManifest.self, from: data)
        else {
            return
        }

        if manifest.killSwitch == true {
            log.warning("x-filter OTA killSwitch active — clearing cached bundle")
            lock.lock()
            defaults.set(true, forKey: Self.killSwitchKey)
            removeCachedBundleLocked()
            lock.unlock()
            return
        }

        lock.lock()
        defaults.set(false, forKey: Self.killSwitchKey)
        let quarantined = loadQuarantinedVersionsLocked()
        let cachedMeta = loadCachedMetaLocked()
        lock.unlock()

        guard let version = manifest.version?.trimmingCharacters(in: .whitespacesAndNewlines),
              let minAppVersion = manifest.minAppVersion?.trimmingCharacters(in: .whitespacesAndNewlines),
              let urlString = manifest.url?.trimmingCharacters(in: .whitespacesAndNewlines),
              let sha256 = manifest.sha256?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              let sig = manifest.sig?.trimmingCharacters(in: .whitespacesAndNewlines),
              !version.isEmpty,
              !minAppVersion.isEmpty,
              Self.isAllowedBundleURL(urlString),
              Self.isValidSHA256Hex(sha256),
              Self.verifySignature(
                version: version,
                minAppVersion: minAppVersion,
                sha256: sha256,
                signatureBase64DER: sig,
                publicKeySPKIBase64: Self.pinnedPublicKeySPKIBase64
              )
        else {
            log.warning("Rejected invalid or unsigned x-filter OTA manifest")
            return
        }

        let appVersion = Self.currentAppVersion()
        guard Self.compareDotVersions(appVersion, minAppVersion) >= 0 else {
            log.info("Skipping x-filter OTA \(version, privacy: .public): requires app >= \(minAppVersion, privacy: .public) (current \(appVersion, privacy: .public))")
            return
        }

        let bundledVersion = Self.loadBundledVersion()
        guard Self.compareDotVersions(version, bundledVersion) > 0 else {
            return
        }

        if quarantined.contains(version) {
            log.info("Skipping quarantined x-filter OTA \(version, privacy: .public)")
            return
        }

        if let cachedMeta,
           cachedMeta.version == version,
           cachedMeta.sha256?.lowercased() == sha256
        {
            return
        }

        guard let url = URL(string: urlString) else { return }

        lock.lock()
        if inFlightVersion == version {
            lock.unlock()
            return
        }
        inFlightVersion = version
        lock.unlock()

        Task.detached(priority: .utility) { [weak self] in
            guard let self else { return }
            await self.downloadAndStage(
                url: url,
                manifest: XFilterBundleManifest(
                    version: version,
                    minAppVersion: minAppVersion,
                    url: urlString,
                    sha256: sha256,
                    sig: sig,
                    killSwitch: false
                ),
                expectedSHA256: sha256,
                version: version
            )
            self.lock.lock()
            if self.inFlightVersion == version {
                self.inFlightVersion = nil
            }
            self.lock.unlock()
        }
    }

    func recordBootSuccess() {
        lock.lock()
        defer { lock.unlock() }
        guard let assets = resolvedAssets, assets.isOTA else { return }
        var counts = defaults.dictionary(forKey: Self.bootFailureCountsKey) as? [String: Int] ?? [:]
        if counts.removeValue(forKey: assets.version) != nil {
            defaults.set(counts, forKey: Self.bootFailureCountsKey)
        }
    }

    func recordBootFailure() {
        let shouldReport: (version: String, count: Int)?
        lock.lock()
        if let assets = resolvedAssets, assets.isOTA {
            var counts = defaults.dictionary(forKey: Self.bootFailureCountsKey) as? [String: Int] ?? [:]
            let nextCount = (counts[assets.version] ?? 0) + 1
            counts[assets.version] = nextCount
            defaults.set(counts, forKey: Self.bootFailureCountsKey)
            if nextCount >= Self.maxConsecutiveBootFailures {
                var quarantined = loadQuarantinedVersionsLocked()
                quarantined.insert(assets.version)
                defaults.set(Array(quarantined), forKey: Self.quarantinedVersionsKey)
                counts.removeValue(forKey: assets.version)
                defaults.set(counts, forKey: Self.bootFailureCountsKey)
                removeCachedBundleLocked()
                shouldReport = (assets.version, nextCount)
            } else {
                shouldReport = nil
            }
        } else {
            shouldReport = nil
        }
        lock.unlock()

        if let info = shouldReport {
            log.error("Quarantined x-filter OTA \(info.version, privacy: .public) after \(info.count) consecutive boot timeouts")
            SentrySDK.capture(message: "x-filter OTA quarantined after repeated boot timeouts") { scope in
                scope.setLevel(.warning)
                scope.setTag(value: "xfilter_ota_quarantine", key: "source")
                scope.setExtra(value: info.version, key: "bundleVersion")
                scope.setExtra(value: info.count, key: "consecutiveFailures")
            }
        }
    }

    // MARK: - Pure Verification Helpers

    static func canonicalSigningPayload(version: String, minAppVersion: String, sha256: String) -> Data {
        Data("robin-xfilter-v1\n\(version)\n\(minAppVersion)\n\(sha256)".utf8)
    }

    static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func isValidSHA256Hex(_ value: String) -> Bool {
        guard value.count == 64 else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 48 && scalar.value <= 57) || (scalar.value >= 97 && scalar.value <= 102)
        }
    }

    static func verifySignature(
        version: String,
        minAppVersion: String,
        sha256: String,
        signatureBase64DER: String,
        publicKeySPKIBase64: String
    ) -> Bool {
        guard let pubDER = Data(base64Encoded: publicKeySPKIBase64.trimmingCharacters(in: .whitespacesAndNewlines)),
              let sigDER = Data(base64Encoded: signatureBase64DER.trimmingCharacters(in: .whitespacesAndNewlines)),
              let publicKey = try? P256.Signing.PublicKey(derRepresentation: pubDER),
              let signature = try? P256.Signing.ECDSASignature(derRepresentation: sigDER)
        else {
            return false
        }
        let payload = canonicalSigningPayload(version: version, minAppVersion: minAppVersion, sha256: sha256)
        return publicKey.isValidSignature(signature, for: payload)
    }

    static func isAllowedBundleURL(_ urlString: String) -> Bool {
        guard urlString.hasPrefix(allowedURLPrefix),
              urlString.hasSuffix(".json"),
              !urlString.contains(".."),
              !urlString.contains("?"),
              !urlString.contains("#")
        else {
            return false
        }
        let filename = String(urlString.dropFirst(allowedURLPrefix.count))
        guard !filename.isEmpty, !filename.contains("/") else { return false }
        return filename.unicodeScalars.allSatisfy { scalar in
            let v = scalar.value
            return (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122)
                || v == 46 || v == 95 || v == 45
        }
    }

    static func compareDotVersions(_ a: String, _ b: String) -> Int {
        func parse(_ raw: String) -> [Int]? {
            let parts = raw.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false)
            guard !parts.isEmpty else { return nil }
            var nums: [Int] = []
            nums.reserveCapacity(parts.count)
            for p in parts {
                guard !p.isEmpty, let n = Int(p), n >= 0 else { return nil }
                nums.append(n)
            }
            return nums
        }
        guard let pa = parse(a), let pb = parse(b) else { return 0 }
        let maxLen = max(pa.count, pb.count)
        for i in 0..<maxLen {
            let va = i < pa.count ? pa[i] : 0
            let vb = i < pb.count ? pb[i] : 0
            if va < vb { return -1 }
            if va > vb { return 1 }
        }
        return 0
    }

    // MARK: - Staging & Launch Resolution

    private func downloadAndStage(
        url: URL,
        manifest: XFilterBundleManifest,
        expectedSHA256: String,
        version: String
    ) async {
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                log.warning("Failed to download x-filter OTA \(version, privacy: .public): bad HTTP status")
                return
            }
            guard !data.isEmpty, data.count <= Self.maxBundleBytes else {
                log.warning("Rejected x-filter OTA \(version, privacy: .public): invalid size \(data.count)")
                return
            }
            let actualSHA256 = Self.sha256Hex(data)
            guard actualSHA256 == expectedSHA256 else {
                log.warning("Rejected x-filter OTA \(version, privacy: .public): SHA-256 mismatch")
                return
            }
            guard let payload = Self.decodeAndValidatePayload(data: data, expectedVersion: version) else {
                log.warning("Rejected x-filter OTA \(version, privacy: .public): invalid bundle JSON")
                return
            }
            _ = payload
            let metaData = try JSONEncoder().encode(manifest)
            lock.lock()
            let dir = Self.storageDirectoryURL()
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let bundleURL = dir.appendingPathComponent(Self.activeBundleFileName)
            let metaURL = dir.appendingPathComponent(Self.activeMetaFileName)
            try data.write(to: bundleURL, options: .atomic)
            try metaData.write(to: metaURL, options: .atomic)
            lock.unlock()
            log.info("Staged verified x-filter OTA \(version, privacy: .public) for next app launch")
        } catch {
            log.warning("Failed to stage x-filter OTA \(version, privacy: .public): \(error.localizedDescription)")
        }
    }

    private func resolveLaunchAssetsLocked() -> XFilterAssets {
        let bundledVersion = Self.loadBundledVersion()
        if defaults.bool(forKey: Self.killSwitchKey) {
            removeCachedBundleLocked()
            let bundled = Self.loadBundledAssets(version: bundledVersion)
            log.info("x-filter active: bundled \(bundled.version, privacy: .public) (killSwitch)")
            return bundled
        }

        let dir = Self.storageDirectoryURL()
        let bundleURL = dir.appendingPathComponent(Self.activeBundleFileName)
        let metaURL = dir.appendingPathComponent(Self.activeMetaFileName)
        guard FileManager.default.fileExists(atPath: bundleURL.path),
              FileManager.default.fileExists(atPath: metaURL.path),
              let metaData = try? Data(contentsOf: metaURL),
              let meta = try? JSONDecoder().decode(XFilterBundleManifest.self, from: metaData),
              let bundleData = try? Data(contentsOf: bundleURL)
        else {
            let bundled = Self.loadBundledAssets(version: bundledVersion)
            log.info("x-filter active: bundled \(bundled.version, privacy: .public)")
            return bundled
        }

        guard let version = meta.version,
              let minAppVersion = meta.minAppVersion,
              let expectedSHA256 = meta.sha256?.lowercased(),
              let sig = meta.sig,
              meta.killSwitch != true,
              !bundleData.isEmpty,
              bundleData.count <= Self.maxBundleBytes,
              Self.isValidSHA256Hex(expectedSHA256)
        else {
            removeCachedBundleLocked()
            let bundled = Self.loadBundledAssets(version: bundledVersion)
            log.warning("Cleared malformed cached x-filter OTA; using bundled \(bundled.version, privacy: .public)")
            return bundled
        }

        let quarantined = loadQuarantinedVersionsLocked()
        if quarantined.contains(version) || Self.compareDotVersions(version, bundledVersion) <= 0 {
            removeCachedBundleLocked()
            let bundled = Self.loadBundledAssets(version: bundledVersion)
            log.info("x-filter active: bundled \(bundled.version, privacy: .public) (cached \(version, privacy: .public) superseded or quarantined)")
            return bundled
        }

        let appVersion = Self.currentAppVersion()
        guard Self.compareDotVersions(appVersion, minAppVersion) >= 0 else {
            let bundled = Self.loadBundledAssets(version: bundledVersion)
            log.info("x-filter active: bundled \(bundled.version, privacy: .public) (cached \(version, privacy: .public) requires app >= \(minAppVersion, privacy: .public))")
            return bundled
        }

        guard Self.sha256Hex(bundleData) == expectedSHA256,
              Self.verifySignature(
                version: version,
                minAppVersion: minAppVersion,
                sha256: expectedSHA256,
                signatureBase64DER: sig,
                publicKeySPKIBase64: Self.pinnedPublicKeySPKIBase64
              ),
              let payload = Self.decodeAndValidatePayload(data: bundleData, expectedVersion: version)
        else {
            removeCachedBundleLocked()
            let bundled = Self.loadBundledAssets(version: bundledVersion)
            log.warning("Cleared unverified cached x-filter OTA \(version, privacy: .public); using bundled \(bundled.version, privacy: .public)")
            return bundled
        }

        log.info("x-filter active: OTA \(version, privacy: .public) (bundled \(bundledVersion, privacy: .public))")
        return XFilterAssets(js: payload.js, css: payload.css, version: version, isOTA: true)
    }

    private static func decodeAndValidatePayload(data: Data, expectedVersion: String) -> XFilterBundlePayload? {
        guard let payload = try? JSONDecoder().decode(XFilterBundlePayload.self, from: data),
              payload.version == expectedVersion,
              !payload.js.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !payload.css.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              payload.js.contains(sentinelJS)
        else {
            return nil
        }
        return payload
    }

    private func loadQuarantinedVersionsLocked() -> Set<String> {
        Set(defaults.stringArray(forKey: Self.quarantinedVersionsKey) ?? [])
    }

    private func loadCachedMetaLocked() -> XFilterBundleManifest? {
        let metaURL = Self.storageDirectoryURL().appendingPathComponent(Self.activeMetaFileName)
        guard let data = try? Data(contentsOf: metaURL) else { return nil }
        return try? JSONDecoder().decode(XFilterBundleManifest.self, from: data)
    }

    private func removeCachedBundleLocked() {
        let dir = Self.storageDirectoryURL()
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(Self.activeBundleFileName))
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(Self.activeMetaFileName))
    }

    private static func storageDirectoryURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent(storageDirName, isDirectory: true)
    }

    private static func currentAppVersion() -> String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
    }

    private static func loadBundledVersion() -> String {
        let url =
            Bundle.main.url(forResource: "bundle-meta", withExtension: "json", subdirectory: subdirectory)
            ?? Bundle.main.url(forResource: "bundle-meta", withExtension: "json")
        guard let url,
              let data = try? Data(contentsOf: url),
              let meta = try? JSONDecoder().decode(XFilterBundleMeta.self, from: data)
        else {
            return "0.0.0"
        }
        return meta.version
    }

    private static func loadBundledAssets(version: String? = nil) -> XFilterAssets {
        let js = loadResource(named: "filter-core", extension: "js")
        let css = loadResource(named: "filter-core", extension: "css")
        return XFilterAssets(js: js, css: css, version: version ?? loadBundledVersion(), isOTA: false)
    }

    private static func loadResource(named name: String, extension ext: String) -> String {
        let url =
            Bundle.main.url(forResource: name, withExtension: ext, subdirectory: subdirectory)
            ?? Bundle.main.url(forResource: name, withExtension: ext)
        guard let url,
              let data = try? Data(contentsOf: url),
              let text = String(data: data, encoding: .utf8)
        else {
            assertionFailure("Missing x-filter resource \(name).\(ext)")
            return ""
        }
        return text
    }
}
