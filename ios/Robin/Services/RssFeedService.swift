import FirebaseAppCheck
import FirebaseCore
import Foundation
import Security
import WebKit

struct RssFeedFiltersPayload: Codable, Equatable, Sendable {
    var hidePromoted: Bool
    var hideLiveContent: Bool
    var hideKeywords: [String]
    var allowedLanguages: [String]
    var includeReposts: Bool
    var includeReplies: Bool

    init(from settings: FilterSettings, includeReposts: Bool, includeReplies: Bool) {
        self.hidePromoted = settings.hidePromoted
        self.hideLiveContent = settings.hideLiveContent
        self.hideKeywords = settings.hideKeywords
        self.allowedLanguages = settings.allowedLanguages
        self.includeReposts = includeReposts
        self.includeReplies = includeReplies
    }
}

enum RssJsonScalar: Codable, Sendable {
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let v = try? c.decode(Bool.self) { self = .bool(v); return }
        if let v = try? c.decode(Int.self) { self = .int(v); return }
        if let v = try? c.decode(Double.self) { self = .double(v); return }
        if let v = try? c.decode(String.self) { self = .string(v); return }
        throw DecodingError.dataCorruptedError(in: c, debugDescription: "Unsupported scalar")
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .bool(let v): try c.encode(v)
        case .int(let v): try c.encode(v)
        case .double(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        }
    }
}

struct RssGqlMetaPayload: Codable, Sendable {
    var queryId: String
    var operationName: String?
    var method: String?
    var endpointBase: String?
    var features: [String: Bool]?
    var variables: [String: RssJsonScalar]?
    var fieldToggles: [String: Bool]?
}

struct RssSessionCookies: Encodable, Sendable {
    var auth_token: String
    var ct0: String
    var twid: String?
    var kdt: String?
}

struct RssStoredCredentials: Sendable {
    var feedToken: String
    var manageSecret: String
}

struct RssCreateResponse: Decodable, Sendable {
    var feedToken: String
    var manageSecret: String
    var feedUrl: String
    var status: String?
    var itemCount: Int?
    var lastFetchedAt: Double?
}

struct FlipboardUser: Codable, Equatable, Sendable {
    var userid: String?
    var screenname: String?
    var name: String?
}

struct FlipboardMagazine: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var title: String
    var magazineTarget: String
    var visibility: String
    var itemCount: Int?
    var url: String?
}

struct FlipboardSummary: Codable, Equatable, Sendable {
    var enabled: Bool
    var status: String
    var userName: String?
    var magazineId: String?
    var magazineTarget: String?
    var magazineTitle: String?
    var magazineVisibility: String?
    var lastSyncedAt: Double?
    var lastSyncedCount: Int?
    var totalSyncedCount: Int?
    var lastError: String?
}

struct FlipboardMagazinesResponse: Decodable, Sendable {
    var user: FlipboardUser?
    var magazines: [FlipboardMagazine]
}

struct FlipboardSyncResponse: Decodable, Sendable {
    var flipboard: FlipboardSummary?
    var flippedCount: Int?
    var failedCount: Int?
}

struct RssStatusResponse: Decodable, Sendable {
    var status: String?
    var lastError: String?
    var lastFetchedAt: Double?
    var itemCount: Int?
    var flipboard: FlipboardSummary?
}

struct RssRotateResponse: Decodable, Sendable {
    var feedToken: String
    var feedUrl: String
    var status: String?
    var lastFetchedAt: Double?
}

private struct RssErrorResponse: Decodable {
    var error: String?
}

enum RssFeedError: LocalizedError {
    case notSignedIn
    case notConfigured
    case missingCredentials
    case serverError(String)

    var errorDescription: String? {
        switch self {
        case .notSignedIn:
            "Sign in to X first to create your Following RSS feed."
        case .notConfigured:
            "RSS service is unavailable in this build."
        case .missingCredentials:
            "No active RSS feed found on this device."
        case .serverError(let msg):
            msg
        }
    }
}

enum RssFeedKeychain {
    private static let service = "org.evergreenlabs.robin.rss"
    private static let feedTokenAccount = "feedToken"
    private static let manageSecretAccount = "manageSecret"

    static func save(_ creds: RssStoredCredentials) {
        write(creds.feedToken, account: feedTokenAccount)
        write(creds.manageSecret, account: manageSecretAccount)
    }

    static func updateFeedToken(_ newToken: String) {
        write(newToken, account: feedTokenAccount)
    }

    static func load() -> RssStoredCredentials? {
        guard let token = read(account: feedTokenAccount), !token.isEmpty,
              let secret = read(account: manageSecretAccount), !secret.isEmpty else {
            return nil
        }
        return RssStoredCredentials(feedToken: token, manageSecret: secret)
    }

    static func clear() {
        delete(account: feedTokenAccount)
        delete(account: manageSecretAccount)
    }

    private static func write(_ value: String, account: String) {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        var attrs = query
        attrs[kSecValueData as String] = data
        attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(attrs as CFDictionary, nil)
    }

    private static func read(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func delete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

actor RssFeedService {
    static let shared = RssFeedService()

    private static let requestTimeout: TimeInterval = 20.0

    @MainActor
    static func extractXCookies() async -> RssSessionCookies? {
        let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        var preferred: [String: String] = [:]
        var fallback: [String: String] = [:]
        let names: Set<String> = ["auth_token", "ct0", "twid", "kdt"]

        for cookie in cookies {
            guard names.contains(cookie.name), !cookie.value.isEmpty else { continue }
            let domain = cookie.domain.lowercased()
            if domain == "x.com" || domain.hasSuffix(".x.com") {
                preferred[cookie.name] = cookie.value
            } else if domain == "twitter.com" || domain.hasSuffix(".twitter.com") {
                fallback[cookie.name] = cookie.value
            }
        }

        let authToken = preferred["auth_token"] ?? fallback["auth_token"]
        let ct0 = preferred["ct0"] ?? fallback["ct0"]
        guard let authToken, !authToken.isEmpty, let ct0, !ct0.isEmpty else {
            return nil
        }

        return RssSessionCookies(
            auth_token: authToken,
            ct0: ct0,
            twid: preferred["twid"] ?? fallback["twid"],
            kdt: preferred["kdt"] ?? fallback["kdt"]
        )
    }

    @MainActor
    static func extractFlipboardCookies() async -> String? {
        let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        var byName: [String: String] = [:]
        for cookie in cookies {
            guard !cookie.name.isEmpty, !cookie.value.isEmpty else { continue }
            let domain = cookie.domain.lowercased()
            if domain == "flipboard.com" || domain.hasSuffix(".flipboard.com") {
                byName[cookie.name] = cookie.value
            }
        }
        guard !byName.isEmpty else { return nil }
        return byName
            .sorted { $0.key < $1.key }
            .map { "\($0.key)=\($0.value)" }
            .joined(separator: "; ")
    }

    @MainActor
    static func hasFlipboardLoginCookie() async -> Bool {
        let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        for cookie in cookies {
            let domain = cookie.domain.lowercased()
            guard domain == "flipboard.com" || domain.hasSuffix(".flipboard.com") else { continue }
            if cookie.name == "userid", !cookie.value.isEmpty, cookie.value != "0" {
                return true
            }
        }
        return false
    }

    @MainActor
    static func clearFlipboardCookies() async {
        let store = WKWebsiteDataStore.default().httpCookieStore
        let cookies = await store.allCookies()
        for cookie in cookies {
            let domain = cookie.domain.lowercased()
            if domain == "flipboard.com" || domain.hasSuffix(".flipboard.com") {
                await store.deleteCookie(cookie)
            }
        }
    }

    @MainActor
    static func readGqlMeta(from webView: WKWebView?) async -> RssGqlMetaPayload? {
        guard let webView else { return nil }
        let js = """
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
            var re = /(https?:\\/\\/(?:api\\.)?(?:x|twitter)\\.com(?:\\/i\\/api)?\\/graphql|\\/i\\/api\\/graphql)\\/([A-Za-z0-9_-]{8,64})\\/(HomeLatestTimeline(?:Query)?)\\b/;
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
        """
        guard let raw = try? await webView.evaluateJavaScript(js) as? String,
              !raw.isEmpty,
              let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(RssGqlMetaPayload.self, from: data) else {
            return nil
        }
        return decoded
    }

    func createFeed(
        cookies: RssSessionCookies,
        filters: RssFeedFiltersPayload,
        gqlMeta: RssGqlMetaPayload?
    ) async throws -> RssCreateResponse {
        struct Body: Encodable {
            let action = "create"
            let cookies: RssSessionCookies
            let filters: RssFeedFiltersPayload
            let gqlMeta: RssGqlMetaPayload?
        }
        return try await post(Body(cookies: cookies, filters: filters, gqlMeta: gqlMeta))
    }

    func refreshFeed(
        creds: RssStoredCredentials,
        cookies: RssSessionCookies,
        filters: RssFeedFiltersPayload,
        gqlMeta: RssGqlMetaPayload?
    ) async throws -> RssStatusResponse {
        struct Body: Encodable {
            let action = "refresh"
            let feedToken: String
            let manageSecret: String
            let cookies: RssSessionCookies
            let filters: RssFeedFiltersPayload
            let gqlMeta: RssGqlMetaPayload?
        }
        return try await post(Body(
            feedToken: creds.feedToken,
            manageSecret: creds.manageSecret,
            cookies: cookies,
            filters: filters,
            gqlMeta: gqlMeta
        ))
    }

    func updateFilters(
        creds: RssStoredCredentials,
        filters: RssFeedFiltersPayload
    ) async throws -> RssStatusResponse {
        struct Body: Encodable {
            let action = "updateFilters"
            let feedToken: String
            let manageSecret: String
            let filters: RssFeedFiltersPayload
        }
        return try await post(Body(
            feedToken: creds.feedToken,
            manageSecret: creds.manageSecret,
            filters: filters
        ))
    }

    func fetchStatus(creds: RssStoredCredentials) async throws -> RssStatusResponse {
        struct Body: Encodable {
            let action = "status"
            let feedToken: String
            let manageSecret: String
        }
        return try await post(Body(feedToken: creds.feedToken, manageSecret: creds.manageSecret))
    }

    func rotateFeed(creds: RssStoredCredentials) async throws -> RssRotateResponse {
        struct Body: Encodable {
            let action = "rotate"
            let feedToken: String
            let manageSecret: String
        }
        return try await post(Body(feedToken: creds.feedToken, manageSecret: creds.manageSecret))
    }

    func deleteFeed(creds: RssStoredCredentials) async throws {
        struct Body: Encodable {
            let action = "delete"
            let feedToken: String
            let manageSecret: String
        }
        struct DeleteResp: Decodable {
            let deleted: Bool?
        }
        let _: DeleteResp = try await post(
            Body(feedToken: creds.feedToken, manageSecret: creds.manageSecret)
        )
    }

    func fetchFlipboardMagazines(
        creds: RssStoredCredentials,
        flipboardCookies: String?
    ) async throws -> FlipboardMagazinesResponse {
        struct Body: Encodable {
            let action = "flipboardMagazines"
            let feedToken: String
            let manageSecret: String
            let flipboardCookies: String?
        }
        return try await post(
            Body(
                feedToken: creds.feedToken,
                manageSecret: creds.manageSecret,
                flipboardCookies: flipboardCookies
            )
        )
    }

    func connectFlipboardMagazine(
        creds: RssStoredCredentials,
        flipboardCookies: String?,
        magazineTarget: String,
        syncNow: Bool = true
    ) async throws -> FlipboardSyncResponse {
        struct Body: Encodable {
            let action = "flipboardConnect"
            let feedToken: String
            let manageSecret: String
            let flipboardCookies: String?
            let magazineTarget: String
            let syncNow: Bool
        }
        return try await post(
            Body(
                feedToken: creds.feedToken,
                manageSecret: creds.manageSecret,
                flipboardCookies: flipboardCookies,
                magazineTarget: magazineTarget,
                syncNow: syncNow
            ),
            timeout: 60.0
        )
    }

    func syncFlipboardNow(creds: RssStoredCredentials) async throws -> FlipboardSyncResponse {
        struct Body: Encodable {
            let action = "flipboardSync"
            let feedToken: String
            let manageSecret: String
        }
        return try await post(
            Body(feedToken: creds.feedToken, manageSecret: creds.manageSecret),
            timeout: 60.0
        )
    }

    func disconnectFlipboard(creds: RssStoredCredentials) async throws {
        struct Body: Encodable {
            let action = "flipboardDisconnect"
            let feedToken: String
            let manageSecret: String
        }
        struct DisconnectResp: Decodable {
            let disconnected: Bool?
        }
        let _: DisconnectResp = try await post(
            Body(feedToken: creds.feedToken, manageSecret: creds.manageSecret)
        )
    }

    private func post<Req: Encodable, Resp: Decodable>(
        _ payload: Req,
        timeout: TimeInterval = RssFeedService.requestTimeout
    ) async throws -> Resp {
        guard let url = Self.endpointURL() else {
            throw RssFeedError.notConfigured
        }
        let appCheckToken = try await AppCheck.appCheck().token(forcingRefresh: false)
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(appCheckToken.token, forHTTPHeaderField: "X-Firebase-AppCheck")
        request.httpBody = try JSONEncoder().encode(payload)

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw RssFeedError.serverError("Unexpected server response.")
        }
        guard (200..<300).contains(http.statusCode) else {
            let msg = (try? JSONDecoder().decode(RssErrorResponse.self, from: data).error)
                ?? "Server returned HTTP \(http.statusCode)."
            throw RssFeedError.serverError(msg)
        }
        return try JSONDecoder().decode(Resp.self, from: data)
    }

    private static func endpointURL() -> URL? {
        guard let projectID = FirebaseApp.app()?.options.projectID,
              !projectID.isEmpty else {
            return nil
        }
        return URL(string: "https://us-central1-\(projectID).cloudfunctions.net/manageRssFeed")
    }
}
