import Foundation
import Observation
import WebKit

@MainActor
@Observable
final class RssFeedStore {
    private static let feedUrlKey = "robin:rss:feedUrl:v1"
    private static let statusKey = "robin:rss:status:v1"
    private static let lastFetchedKey = "robin:rss:lastFetchedMs:v1"
    private static let itemCountKey = "robin:rss:itemCount:v1"
    private static let includeRepostsKey = "robin:rss:includeReposts:v1"
    private static let includeRepliesKey = "robin:rss:includeReplies:v1"
    private static let flipboardSummaryKey = "robin:rss:flipboardSummary:v1"

    private let defaults: UserDefaults
    private var filterSyncTask: Task<Void, Never>?

    var feedUrl: String?
    var status: String
    var lastFetchedAt: Date?
    var itemCount: Int?
    var includeReposts: Bool
    var includeReplies: Bool
    var isBusy = false
    var errorMessage: String?

    var flipboard: FlipboardSummary?
    var isFlipboardBusy = false
    var flipboardErrorMessage: String?
    var flipboardSyncNotice: String?

    var isActive: Bool {
        feedUrl != nil && RssFeedKeychain.load() != nil
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let storedUrl = defaults.string(forKey: Self.feedUrlKey)
        if let storedUrl, !storedUrl.isEmpty, RssFeedKeychain.load() != nil {
            self.feedUrl = storedUrl
        } else {
            self.feedUrl = nil
        }
        self.status = defaults.string(forKey: Self.statusKey) ?? "active"
        let fetchedMs = defaults.double(forKey: Self.lastFetchedKey)
        self.lastFetchedAt = fetchedMs > 0 ? Date(timeIntervalSince1970: fetchedMs / 1000.0) : nil
        self.itemCount = defaults.object(forKey: Self.itemCountKey) as? Int
        self.includeReposts = defaults.object(forKey: Self.includeRepostsKey) as? Bool ?? true
        self.includeReplies = defaults.object(forKey: Self.includeRepliesKey) as? Bool ?? true
        if self.feedUrl != nil,
           let raw = defaults.data(forKey: Self.flipboardSummaryKey),
           let decoded = try? JSONDecoder().decode(FlipboardSummary.self, from: raw) {
            self.flipboard = decoded
        } else {
            self.flipboard = nil
        }
    }

    func createFeed(filterSettings: FilterSettings, webView: WKWebView?) async {
        guard !isBusy else { return }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        do {
            guard let cookies = await RssFeedService.extractXCookies() else {
                throw RssFeedError.notSignedIn
            }
            let gqlMeta = await RssFeedService.readGqlMeta(from: webView)
            let payload = RssFeedFiltersPayload(
                from: filterSettings,
                includeReposts: includeReposts,
                includeReplies: includeReplies
            )
            let resp = try await RssFeedService.shared.createFeed(
                cookies: cookies,
                filters: payload,
                gqlMeta: gqlMeta
            )
            RssFeedKeychain.save(
                RssStoredCredentials(feedToken: resp.feedToken, manageSecret: resp.manageSecret)
            )
            applyState(
                url: resp.feedUrl,
                status: resp.status ?? "active",
                lastFetchedMs: resp.lastFetchedAt,
                itemCount: resp.itemCount
            )
            Analytics.track("rss_feed_created")
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func refreshSession(filterSettings: FilterSettings, webView: WKWebView?) async {
        guard !isBusy else { return }
        guard let creds = RssFeedKeychain.load() else {
            clearLocalState()
            errorMessage = RssFeedError.missingCredentials.localizedDescription
            return
        }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        do {
            guard let cookies = await RssFeedService.extractXCookies() else {
                throw RssFeedError.notSignedIn
            }
            let gqlMeta = await RssFeedService.readGqlMeta(from: webView)
            let payload = RssFeedFiltersPayload(
                from: filterSettings,
                includeReposts: includeReposts,
                includeReplies: includeReplies
            )
            let resp = try await RssFeedService.shared.refreshFeed(
                creds: creds,
                cookies: cookies,
                filters: payload,
                gqlMeta: gqlMeta
            )
            applyState(
                url: feedUrl,
                status: resp.status ?? "active",
                lastFetchedMs: resp.lastFetchedAt,
                itemCount: resp.itemCount
            )
            Analytics.track("rss_feed_refreshed")
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func rotateLink() async {
        guard !isBusy else { return }
        guard let creds = RssFeedKeychain.load() else {
            clearLocalState()
            return
        }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        do {
            let resp = try await RssFeedService.shared.rotateFeed(creds: creds)
            RssFeedKeychain.updateFeedToken(resp.feedToken)
            applyState(
                url: resp.feedUrl,
                status: resp.status ?? status,
                lastFetchedMs: resp.lastFetchedAt,
                itemCount: itemCount
            )
            Analytics.track("rss_feed_rotated")
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func deleteFeed() async {
        guard !isBusy else { return }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        if let creds = RssFeedKeychain.load() {
            do {
                try await RssFeedService.shared.deleteFeed(creds: creds)
            } catch {
                errorMessage = error.localizedDescription
                return
            }
        }
        clearLocalState()
        Analytics.track("rss_feed_deleted")
    }

    func syncStatusIfActive() async {
        guard let creds = RssFeedKeychain.load(), feedUrl != nil else { return }
        do {
            let resp = try await RssFeedService.shared.fetchStatus(creds: creds)
            applyState(
                url: feedUrl,
                status: resp.status ?? "active",
                lastFetchedMs: resp.lastFetchedAt,
                itemCount: resp.itemCount
            )
            applyFlipboard(resp.flipboard)
        } catch {
            // Non-blocking status check on Settings open.
        }
    }

    func fetchFlipboardMagazines(flipboardCookies: String?) async throws -> FlipboardMagazinesResponse {
        guard let creds = RssFeedKeychain.load() else {
            throw RssFeedError.missingCredentials
        }
        return try await RssFeedService.shared.fetchFlipboardMagazines(
            creds: creds,
            flipboardCookies: flipboardCookies
        )
    }

    func connectFlipboardMagazine(
        magazineTarget: String,
        flipboardCookies: String?
    ) async throws {
        guard let creds = RssFeedKeychain.load() else {
            throw RssFeedError.missingCredentials
        }
        isFlipboardBusy = true
        flipboardErrorMessage = nil
        flipboardSyncNotice = nil
        defer { isFlipboardBusy = false }

        do {
            let resp = try await RssFeedService.shared.connectFlipboardMagazine(
                creds: creds,
                flipboardCookies: flipboardCookies,
                magazineTarget: magazineTarget,
                syncNow: true
            )
            applyFlipboard(resp.flipboard)
            let count = resp.flippedCount ?? 0
            flipboardSyncNotice = count > 0
                ? "Added \(count) \(count == 1 ? "post" : "posts") to \(resp.flipboard?.magazineTitle ?? "magazine")."
                : "Connected to \(resp.flipboard?.magazineTitle ?? "magazine"). New posts will sync automatically."
            Analytics.track("rss_flipboard_connected")
        } catch {
            flipboardErrorMessage = error.localizedDescription
            throw error
        }
    }

    func syncFlipboardNow() async {
        guard !isFlipboardBusy else { return }
        guard let creds = RssFeedKeychain.load() else {
            flipboardErrorMessage = RssFeedError.missingCredentials.localizedDescription
            return
        }
        isFlipboardBusy = true
        flipboardErrorMessage = nil
        flipboardSyncNotice = nil
        defer { isFlipboardBusy = false }

        do {
            let resp = try await RssFeedService.shared.syncFlipboardNow(creds: creds)
            applyFlipboard(resp.flipboard)
            let count = resp.flippedCount ?? 0
            flipboardSyncNotice = count > 0
                ? "Added \(count) new \(count == 1 ? "post" : "posts")."
                : "Magazine is already up to date."
            Analytics.track("rss_flipboard_synced")
        } catch {
            flipboardErrorMessage = error.localizedDescription
        }
    }

    func disconnectFlipboard() async {
        guard !isFlipboardBusy else { return }
        guard let creds = RssFeedKeychain.load() else {
            applyFlipboard(nil)
            return
        }
        isFlipboardBusy = true
        flipboardErrorMessage = nil
        flipboardSyncNotice = nil
        defer { isFlipboardBusy = false }

        do {
            try await RssFeedService.shared.disconnectFlipboard(creds: creds)
            applyFlipboard(nil)
            Analytics.track("rss_flipboard_disconnected")
        } catch {
            flipboardErrorMessage = error.localizedDescription
        }
    }

    func setIncludeReposts(_ value: Bool, filterSettings: FilterSettings) {
        includeReposts = value
        defaults.set(value, forKey: Self.includeRepostsKey)
        syncFiltersIfActive(filterSettings)
    }

    func setIncludeReplies(_ value: Bool, filterSettings: FilterSettings) {
        includeReplies = value
        defaults.set(value, forKey: Self.includeRepliesKey)
        syncFiltersIfActive(filterSettings)
    }

    func syncFiltersIfActive(_ filterSettings: FilterSettings) {
        guard let creds = RssFeedKeychain.load(), feedUrl != nil else { return }
        let payload = RssFeedFiltersPayload(
            from: filterSettings,
            includeReposts: includeReposts,
            includeReplies: includeReplies
        )
        filterSyncTask?.cancel()
        filterSyncTask = Task { [weak self] in
            guard !Task.isCancelled else { return }
            do {
                let resp = try await RssFeedService.shared.updateFilters(
                    creds: creds,
                    filters: payload
                )
                guard !Task.isCancelled else { return }
                if let count = resp.itemCount {
                    self?.itemCount = count
                    self?.defaults.set(count, forKey: Self.itemCountKey)
                }
            } catch {
                // Silent background sync failure; next Settings open or manual refresh retries.
            }
        }
    }

    /// Best-effort revocation when signing out of X in Robin.
    func revokeOnSignOut() {
        filterSyncTask?.cancel()
        let creds = RssFeedKeychain.load()
        clearLocalState()
        guard let creds else { return }
        Task {
            try? await RssFeedService.shared.deleteFeed(creds: creds)
        }
    }

    private func applyState(
        url: String?,
        status: String,
        lastFetchedMs: Double?,
        itemCount: Int?
    ) {
        self.feedUrl = url
        self.status = status
        if let url {
            defaults.set(url, forKey: Self.feedUrlKey)
        } else {
            defaults.removeObject(forKey: Self.feedUrlKey)
        }
        defaults.set(status, forKey: Self.statusKey)
        if let ms = lastFetchedMs, ms > 0 {
            self.lastFetchedAt = Date(timeIntervalSince1970: ms / 1000.0)
            defaults.set(ms, forKey: Self.lastFetchedKey)
        }
        if let count = itemCount {
            self.itemCount = count
            defaults.set(count, forKey: Self.itemCountKey)
        }
    }

    private func applyFlipboard(_ summary: FlipboardSummary?) {
        self.flipboard = summary
        if let summary, let data = try? JSONEncoder().encode(summary) {
            defaults.set(data, forKey: Self.flipboardSummaryKey)
        } else {
            defaults.removeObject(forKey: Self.flipboardSummaryKey)
        }
    }

    private func clearLocalState() {
        RssFeedKeychain.clear()
        feedUrl = nil
        status = "active"
        lastFetchedAt = nil
        itemCount = nil
        errorMessage = nil
        flipboard = nil
        flipboardErrorMessage = nil
        flipboardSyncNotice = nil
        defaults.removeObject(forKey: Self.feedUrlKey)
        defaults.removeObject(forKey: Self.statusKey)
        defaults.removeObject(forKey: Self.lastFetchedKey)
        defaults.removeObject(forKey: Self.itemCountKey)
        defaults.removeObject(forKey: Self.flipboardSummaryKey)
    }
}
