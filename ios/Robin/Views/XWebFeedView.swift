import SafariServices
import Sentry
import SwiftUI
import UIKit
import WebKit

/// Robin breast orange-red — SFSafari control tint.
private let robinBrowserTint = UIColor(red: 0xD9 / 255, green: 0x48 / 255, blue: 0x1C / 255, alpha: 1)

/// Opens http(s) in an in-app Safari sheet (Done returns to the feed).
private func openInAppBrowser(_ url: URL, from webView: WKWebView?) {
    let safari = SFSafariViewController(url: url)
    safari.preferredControlTintColor = robinBrowserTint
    safari.dismissButtonStyle = .done
    guard let presenter = webView?.window?.rootViewController?.topMostPresenter() else {
        NSLog("XWebFeed: no presenter for Safari; falling back to openURL")
        UIApplication.shared.open(url)
        return
    }
    // Avoid stacking Safari sheets if the user double-taps.
    if presenter is SFSafariViewController {
        presenter.dismiss(animated: false) {
            webView?.window?.rootViewController?.topMostPresenter().present(safari, animated: true)
        }
        return
    }
    presenter.present(safari, animated: true)
}

private let xHomeURL = URL(string: "https://x.com/home")!

#if DEBUG
private let robinProcessLaunchTime = CACurrentMediaTime()
private func robinBootLog(_ msg: String) {
    let ms = Int((CACurrentMediaTime() - robinProcessLaunchTime) * 1000)
    NSLog("RobinBootTrace [+%dms] %@", ms, msg)
}
#endif

/// Home / Following timeline — native back should not return to login from here.
private func isFeedHome(_ url: URL?) -> Bool {
    guard let url else { return false }
    let host = (url.host ?? "").lowercased()
    guard host.contains("x.com") || host.contains("twitter.com") else { return false }
    let path = url.path
    return path.isEmpty || path == "/" || path == "/home" || path.hasPrefix("/home/")
}

private func isReloadableURL(_ url: URL?) -> Bool {
    guard let url,
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          let host = url.host,
          !host.isEmpty
    else { return false }
    return true
}

/// Login / SSO pages we never want to re-enter via WebView back.
private func isAuthFlow(_ url: URL?) -> Bool {
    guard let s = url?.absoluteString.lowercased() else { return false }
    return s.contains("/i/flow/login")
        || s.contains("/i/flow/single_sign_on")
        || s.contains("/i/flow/signup")
        || s.contains("/i/jf/")
        || s.contains("accounts.google.com")
        || s.contains("appleid.apple.com")
}

private let googleOAuthCctldRegex = try? NSRegularExpression(pattern: #"^accounts\.google\.[a-z]{2,3}(\.[a-z]{2})?$"#)

/// Matches google.com and regional Google ccTLDs used by OAuth SetSID (e.g. accounts.google.ca, accounts.google.co.uk).
private func isGoogleHost(_ host: String) -> Bool {
    if host == "google.com" || host.hasSuffix(".google.com") { return true }
    if let regex = googleOAuthCctldRegex,
       regex.firstMatch(in: host, range: NSRange(location: 0, length: host.utf16.count)) != nil {
        return true
    }
    return false
}

/// Google / Apple OAuth documents that should appear in the in-app popup sheet.
private func isOAuthPopupURL(_ url: URL) -> Bool {
    let host = (url.host ?? "").lowercased()
    if host.isEmpty { return false }
    if isGoogleHost(host) { return true }
    if host == "appleid.apple.com" || host.hasSuffix(".apple.com") { return true }
    if host == "accounts.youtube.com" || host.hasSuffix(".youtube.com") { return true }
    if host.hasSuffix(".googleusercontent.com") || host.hasSuffix(".googleapis.com") {
        return true
    }
    return false
}

/// Hosts allowed inside the X WebView (feed + OAuth).
/// Note: `t.co` is intentionally excluded — short links open in the default browser.
private func isAllowedWebViewURL(_ url: URL) -> Bool {
    let s = url.absoluteString.lowercased()
    if s.hasPrefix("about:") || s.hasPrefix("blob:") {
        return true
    }
    let scheme = (url.scheme ?? "").lowercased()
    if scheme == "http" || scheme == "https" {
        guard let host = url.host?.lowercased(), !host.isEmpty else { return false }
        if isGoogleHost(host) { return true }
        let allowedExact: Set<String> = [
            "x.com", "twitter.com", "api.x.com", "api.twitter.com",
            "mobile.twitter.com", "mobile.x.com",
            "accounts.google.com", "appleid.apple.com", "accounts.youtube.com",
        ]
        if allowedExact.contains(host) { return true }
        let allowedSuffixes = [
            ".x.com", ".twitter.com",
            ".google.com", ".googleapis.com", ".gstatic.com", ".youtube.com",
            ".apple.com", ".cdn-apple.com",
        ]
        for suffix in allowedSuffixes {
            if host.hasSuffix(suffix) || host == String(suffix.dropFirst()) {
                return true
            }
        }
        return false
    }
    // Custom schemes (e.g. intent-like) — let the system handle outside the WebView.
    return false
}

/// x.com / twitter.com document URLs that should stay in the main WebView.
private func isXSiteURL(_ url: URL) -> Bool {
    let host = (url.host ?? "").lowercased()
    return host == "x.com" || host.hasSuffix(".x.com")
        || host == "twitter.com" || host.hasSuffix(".twitter.com")
}

/// Clears X cookies / site storage and opens the login flow.
enum XWebSession {
    /// Boot cover already hides the live SPA. Skip about:blank — it can race
    /// the cookie wipe. Auth `/i/flow/*` pages skip filter bootstrap.
    static func signOut(webView: WKWebView?) {
        webView?.stopLoading()
        let store = WKWebsiteDataStore.default()
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        store.removeData(ofTypes: types, modifiedSince: .distantPast) {
            DispatchQueue.main.async {
                webView?.load(URLRequest(url: URL(string: "https://x.com/i/flow/login")!))
            }
        }
    }
}

struct XWebFeedView: View {
    @Environment(AppChrome.self) private var chrome
    @Environment(FilterSettingsStore.self) private var filterStore
    @Environment(FontScaleStore.self) private var fontScale
    @Environment(FeedRefreshIntervalStore.self) private var feedRefresh
    @Environment(FactCheckModelStore.self) private var factCheckModel
    @Environment(RssFeedStore.self) private var rssFeed
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme

    @State private var webView: WKWebView?
    @State private var pageURL: URL?
    @State private var progress: Double = 0
    @State private var showScrollTop = false
    @State private var lastScrollY: CGFloat = 0
    /// Covers the WebView until filter-core posts `mtBoot` (or timeout).
    @State private var showBootCover = true
    @State private var bootCoverTimeoutTask: Task<Void, Never>?
    /// Next home document load skips the spinner cover (warm refresh shows a snapshot).
    @State private var suppressNextHomeBootCover = false
    @State private var lastFeedRefreshAt: Date?
    /// True after the app left the foreground at least once (skip initial `.active`).
    @State private var didLeaveActive = false
    /// Poll near-top refresh while the feed stays in the foreground.
    @State private var nearTopPollTask: Task<Void, Never>?
    /// Snapshot → load → timeout fallback for a warm reload.
    @State private var warmReloadTask: Task<Void, Never>?
    /// Last touch / scroll / key / pointer activity in the feed.
    @State private var lastInteractionAt = Date()
    /// Snapshot of feed-affecting settings when Settings opened (reload on return if changed).
    @State private var filterSettingsWhenInfoOpened: FilterSettings?
    /// True after Settings changed Following / ordering / feed filters until home reloads.
    @State private var pendingFeedSettingsReload = false
    /// Automatic /home retries per refresh when X paints the "Welcome to X!" / "Let's go!" empty state.
    @State private var welcomeAutoRetryCount = 0
    @State private var welcomeRetryTask: Task<Void, Never>?
    @State private var activeFactCheck: FactCheckRequest?
    @State private var windowSize: CGSize = .zero
    @State private var qualityFilterActive = false
    @State private var qualityFilteredCount = 0
    @State private var revealFilteredSlop = false
    @State private var reloadGen = 0
    @State private var rightEdgeSwipeOffset: CGFloat = 0
    @State private var rightEdgeSwipeReady = false

    private static let maxWelcomeAutoRetries = 2
    private static let welcomeRetrySecondBackoffNs: UInt64 = 500_000_000
    fileprivate static let rightEdgeSwipeThreshold: CGFloat = 72

    private static let scrollTopThreshold: CGFloat = 400
    private static let nearTopThreshold: CGFloat = 80
    /// Matches Android `RobinHeaderLight` / launcher mark field.
    private static let robinHeaderLight = Color(red: 0xEE / 255, green: 0xF3 / 255, blue: 0xF8 / 255)
    /// Matches Android `RobinHeaderDark` / DarkColors.surface.
    private static let robinHeaderDark = Color(red: 0x15 / 255, green: 0x20 / 255, blue: 0x2B / 255)
    /// Matches Android `RobinRed` — breast orange-red, not Twitter blue.
    private static let robinRed = Color(red: 0xD9 / 255, green: 0x48 / 255, blue: 0x1C / 255)
    /// Matches Android `RobinRedLight` — readable on dark header chrome.
    private static let robinRedLight = Color(red: 0xFF / 255, green: 0x6B / 255, blue: 0x45 / 255)
    /// Slightly longer than filter-core's 5s hard reveal (counted from didCommit).
    private static let bootCoverTimeoutNs: UInt64 = 5_500_000_000
    /// Initial cold-start cap before didCommit arrives (WebKit process boot + TLS + HTML).
    private static let coldBootCoverTimeoutNs: UInt64 = 8_500_000_000

    private var headerAccent: Color {
        colorScheme == .dark ? Self.robinRedLight : Self.robinRed
    }

    /// Reports scrollY from nested X containers (window scroll often stays at 0).
    fileprivate static let scrollProbeJS = """
    (function(){
      if (window.__ROBIN_SCROLL_PROBE__) return;
      window.__ROBIN_SCROLL_PROBE__ = true;
      var last = -1;
      function report(y) {
        y = Math.max(0, Math.round(y || 0));
        if (y === last) return;
        last = y;
        try {
          if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.mtScroll) {
            window.webkit.messageHandlers.mtScroll.postMessage(y);
          }
          if (window.RobinScroll && window.RobinScroll.post) {
            window.RobinScroll.post(y);
          }
        } catch (e) {}
      }
      function fromEvent(e) {
        var t = e && e.target;
        if (!t || t === document || t === window) {
          var r = document.scrollingElement || document.documentElement;
          report(r ? r.scrollTop : 0);
          return;
        }
        if (typeof t.scrollTop === 'number') {
          if ((t.scrollHeight || 0) <= (t.clientHeight || 0) + 4) return;
          report(t.scrollTop);
        }
      }
      window.addEventListener('scroll', fromEvent, true);
      document.addEventListener('scroll', fromEvent, true);

      var lastInteract = 0;
      function interact() {
        var now = Date.now();
        if (now - lastInteract < 1000) return;
        lastInteract = now;
        try {
          if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.mtInteract) {
            window.webkit.messageHandlers.mtInteract.postMessage(1);
          }
          if (window.RobinInteract && window.RobinInteract.post) {
            window.RobinInteract.post();
          }
        } catch (e) {}
      }
      ['pointerdown', 'touchstart', 'keydown', 'wheel', 'mousemove'].forEach(function (n) {
        window.addEventListener(n, interact, { capture: true, passive: true });
      });
    })();
    """

    var body: some View {
        VStack(spacing: 0) {
            feedHeader
            if progress > 0, progress < 1, !showBootCover {
                ProgressView(value: progress)
                    .progressViewStyle(.linear)
            }
            ZStack {
                XWebViewRepresentable(
                    webView: $webView,
                    pageURL: $pageURL,
                    progress: $progress,
                    showBootCover: $showBootCover,
                    suppressNextHomeBootCover: $suppressNextHomeBootCover,
                    settings: filterStore.settings,
                    fontScale: fontScale.scale,
                    onScroll: handleScroll,
                    onInteract: noteUserInteraction,
                    onWelcomeRetry: retryWelcomeLoad,
                    onCleanBoot: { welcomeAutoRetryCount = 0 },
                    onHomeCommit: {
                        if showBootCover {
                            armBootCoverTimeout(timeoutNs: Self.bootCoverTimeoutNs)
                        }
                    },
                    onFactCheck: handleFactCheckRequest,
                    onQualityStatus: { active, count, revealed in
                        qualityFilterActive = active
                        qualityFilteredCount = count
                        revealFilteredSlop = revealed
                    },
                    onRightEdgeSwipeChange: { offset, ready in
                        if offset == 0 {
                            withAnimation(.easeOut(duration: 0.18)) {
                                rightEdgeSwipeOffset = 0
                                rightEdgeSwipeReady = false
                            }
                        } else {
                            rightEdgeSwipeOffset = offset
                            rightEdgeSwipeReady = ready
                        }
                    }
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if rightEdgeSwipeOffset > 0 {
                    let clamped = min(rightEdgeSwipeOffset, 96)
                    let progress = min(1, rightEdgeSwipeOffset / Self.rightEdgeSwipeThreshold)
                    HStack {
                        Spacer()
                        Image(systemName: "chevron.left")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(rightEdgeSwipeReady ? Color.white : Color.primary)
                            .frame(width: 40, height: 40)
                            .background(
                                Circle()
                                    .fill(
                                        rightEdgeSwipeReady
                                            ? headerAccent
                                            : Color(.secondarySystemBackground).opacity(0.95)
                                    )
                                    .shadow(color: .black.opacity(0.18), radius: 6, x: -2, y: 2)
                            )
                            .scaleEffect(rightEdgeSwipeReady ? 1.05 : (0.75 + 0.25 * progress))
                            .opacity(Double(min(1, progress * 1.4)))
                            .offset(x: 44 - clamped * 0.72)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }

                if showBootCover {
                    Color(.systemBackground)
                        .overlay {
                            VStack(spacing: 12) {
                                ProgressView()
                                Text("Preparing feed…")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .transition(.opacity)
                        .allowsHitTesting(false)
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("Preparing feed")
                }
            }
            .animation(.easeInOut(duration: 0.12), value: showBootCover)
        }
        .animation(.easeInOut(duration: 0.15), value: showScrollTop)
        .onGeometryChange(for: CGSize.self) { proxy in
            proxy.size
        } action: { newSize in
            if newSize.width > 0, newSize.height > 0 {
                windowSize = newSize
            }
        }
        .sheet(isPresented: Binding(
            get: { chrome.infoPresented },
            set: { chrome.infoPresented = $0 }
        )) {
            InfoSheet(
                containerSize: windowSize,
                webView: webView,
                onSignOut: {
                    Analytics.track("sign_out")
                    rssFeed.revokeOnSignOut()
                    cancelWarmReloadTask()
                    cancelWelcomeRetryTask()
                    welcomeAutoRetryCount = 0
                    showBootCover = true
                    XWebSession.signOut(webView: webView)
                }
            )
            .environment(chrome)
            .environment(fontScale)
            .environment(feedRefresh)
            .environment(filterStore)
            .environment(factCheckModel)
            .environment(rssFeed)
            .presentationBackground(.background)
        }
        .sheet(item: $activeFactCheck) { req in
            FactCheckSheet(
                request: req,
                initialModel: modelForFactCheck(req),
                containerSize: windowSize
            )
            .environment(factCheckModel)
        }
        .onChange(of: filterStore.settings) { oldSettings, newSettings in
            if newSettings.forYouQualityFilter == .off {
                qualityFilterActive = false
                qualityFilteredCount = 0
                revealFilteredSlop = false
            }
            if oldSettings.forYouQualityStrictness != newSettings.forYouQualityStrictness {
                Task {
                    await FeedQualityService.shared.clearTweetCache()
                }
            }
            rssFeed.syncFiltersIfActive(newSettings)
            guard let webView else { return }
            updateUserScripts(webView: webView, settings: newSettings, fontScale: fontScale.scale)
            XFilterInjector.applySettingsOnly(
                to: webView,
                settings: newSettings,
                fontScale: fontScale.scale,
                resetPickedTab: oldSettings.homeFeedMode != newSettings.homeFeedMode
            )
        }
        .onChange(of: fontScale.scale) { _, newScale in
            guard let webView else { return }
            updateUserScripts(webView: webView, settings: filterStore.settings, fontScale: newScale)
            XFilterInjector.applySettingsOnly(
                to: webView,
                settings: filterStore.settings,
                fontScale: newScale
            )
        }
        .onChange(of: chrome.infoPresented) { _, presented in
            guard !presented else { return }
            let opened = filterSettingsWhenInfoOpened
            filterSettingsWhenInfoOpened = nil
            guard let opened else { return }
            if Self.feedReloadFingerprint(filterStore.settings)
                != Self.feedReloadFingerprint(opened)
            {
                pendingFeedSettingsReload = true
            }
            flushPendingFeedSettingsReloadIfNeeded()
        }
        .onChange(of: pageURL) { _, _ in
            flushPendingFeedSettingsReloadIfNeeded()
        }
        .onChange(of: webView, initial: true) { _, newWv in
            guard let newWv else {
                chrome.benchmark.runner = nil
                return
            }
            chrome.benchmark.runner = { completion in
                let script = "(async function(){ try { return typeof window.__ROBIN_RUN_BENCHMARK__ === 'function' ? await window.__ROBIN_RUN_BENCHMARK__() : JSON.stringify({error:'Harness not ready'}); } catch(e) { return JSON.stringify({error: e.message}); } })()"
                newWv.evaluateJavaScript(script) { rawResult, error in
                    guard let rawStr = rawResult as? String,
                          let data = rawStr.data(using: .utf8),
                          let res = try? JSONDecoder().decode(BenchmarkResult.self, from: data) else {
                        completion(nil)
                        return
                    }
                    completion(res)
                }
            }
        }
        .onChange(of: showBootCover) { _, show in
            if !show {
                bootCoverTimeoutTask?.cancel()
                flushPendingFeedSettingsReloadIfNeeded()
            }
            guard show else { return }
            armBootCoverTimeout(timeoutNs: Self.coldBootCoverTimeoutNs)
        }
        .onAppear {
            if showBootCover {
                armBootCoverTimeout(timeoutNs: Self.coldBootCoverTimeoutNs)
            }
            startNearTopPollIfNeeded()
        }
        .onDisappear {
            stopNearTopPoll()
            cancelWarmReloadTask()
            cancelWelcomeRetryTask()
            restoreFeedOpacityIfNeeded()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                didLeaveActive = true
                stopNearTopPoll()
                cancelWarmReloadTask()
                cancelWelcomeRetryTask()
                restoreFeedOpacityIfNeeded()
            } else if phase == .inactive {
                didLeaveActive = true
                // Phones: stop while inactive. Mac: keep polling — the window often
                // stays visible without being key, and that used to kill self-refresh.
                if !ProcessInfo.processInfo.isiOSAppOnMac {
                    stopNearTopPoll()
                    cancelWarmReloadTask()
                    cancelWelcomeRetryTask()
                    restoreFeedOpacityIfNeeded()
                }
            } else if phase == .active {
                if didLeaveActive {
                    didLeaveActive = false
                    if let webView {
                        XFilterInjector.applySettingsOnly(
                            to: webView,
                            settings: filterStore.settings,
                            fontScale: fontScale.scale
                        )
                    }
                    requestNearTopAutoRefresh()
                }
                startNearTopPollIfNeeded()
            }
        }
    }

    private var feedHeader: some View {
        HStack(spacing: 16) {
            HStack(spacing: 8) {
                Image("RobinMark")
                    .resizable()
                    .scaledToFill()
                    .frame(width: 24, height: 24)
                    .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                Text("Robin")
                    .font(.headline)
                    .foregroundStyle(headerAccent)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture(perform: onTitleTap)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Robin")
            .accessibilityAddTraits(.isButton)
            .accessibilityHint(
                lastScrollY <= Self.nearTopThreshold
                    ? "Refresh feed"
                    : "Back to top"
            )
            if filterStore.settings.forYouQualityFilter != .off,
               qualityFilterActive,
               qualityFilteredCount > 0 || revealFilteredSlop
            {
                Button(action: toggleRevealFilteredSlop) {
                    HStack(spacing: 4) {
                        Image(systemName: revealFilteredSlop ? "eye" : "eye.slash")
                            .font(.system(size: 12, weight: .semibold))
                        Text("\(qualityFilteredCount)")
                            .font(.caption.weight(.semibold))
                            .monospacedDigit()
                    }
                    .foregroundStyle(revealFilteredSlop ? headerAccent : .secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        Capsule()
                            .fill(
                                revealFilteredSlop
                                    ? headerAccent.opacity(0.15)
                                    : Color.primary.opacity(0.08)
                            )
                    )
                    .overlay(
                        Capsule()
                            .strokeBorder(
                                revealFilteredSlop ? headerAccent.opacity(0.55) : Color.clear,
                                lineWidth: 1
                            )
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(
                    revealFilteredSlop
                        ? "Hide \(qualityFilteredCount) filtered posts"
                        : "Show \(qualityFilteredCount) filtered posts"
                )
                .transition(.opacity.combined(with: .scale(scale: 0.9)))
            }
            if showScrollTop {
                Button(action: scrollToTop) {
                    Image(systemName: "arrow.up")
                        .foregroundStyle(.primary)
                }
                .accessibilityLabel("Back to top")
                .transition(.opacity.combined(with: .scale(scale: 0.9)))
            }
            Button(action: openCompose) {
                Image(systemName: "square.and.pencil")
                    .foregroundStyle(.primary)
            }
            .accessibilityLabel("New post")
            Button {
                reloadCurrentView()
            } label: {
                Image(systemName: "arrow.clockwise")
                    .foregroundStyle(.primary)
            }
            .accessibilityLabel("Refresh")
            Button {
                Analytics.track("settings_opened")
                filterSettingsWhenInfoOpened = filterStore.settings
                chrome.infoPresented = true
            } label: {
                Image(systemName: "gearshape")
                    .foregroundStyle(.primary)
            }
            .accessibilityLabel("Settings")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(colorScheme == .dark ? Self.robinHeaderDark : Self.robinHeaderLight)
    }

    private func modelForFactCheck(_ req: FactCheckRequest) -> FactCheckModelOption {
        let selected = factCheckModel.selectedModel
        if req.forceDetailed && selected.isDecisionModel {
            return factCheckModel.availableModels.first(where: { !$0.isDecisionModel }) ?? selected
        }
        return selected
    }

    private func handleFactCheckRequest(_ req: FactCheckRequest) {
        let model = factCheckModel.selectedModel
        guard !req.forceDetailed,
              model.isDecisionModel,
              let requestId = req.requestId,
              let targetWebView = webView else {
            activeFactCheck = req
            return
        }

        sendInlineFactCheck(
            to: targetWebView,
            payload: [
                "requestId": requestId,
                "state": "loading",
                "label": "Checking credibility with \(model.label)…",
            ]
        )

        Task {
            do {
                let outcome = try await GenerativeAIService.factCheckTweet(
                    text: req.text,
                    author: req.author,
                    tweetURL: req.tweetURL,
                    externalLinks: req.externalLinks,
                    imageURLs: req.imageURLs,
                    model: model
                )
                let res = outcome.result
                var payload: [String: Any] = [
                    "requestId": requestId,
                    "state": "result",
                    "score": res.decisionScore ?? Double(res.score),
                    "label": res.verdict,
                ]
                if let s = res.decisionSensational { payload["sensational"] = s }
                if let u = res.decisionUnsupported { payload["unsupported"] = u }
                if let o = res.decisionOpinion { payload["opinion"] = o }
                await MainActor.run {
                    sendInlineFactCheck(to: targetWebView, payload: payload)
                }
            } catch {
                await MainActor.run {
                    sendInlineFactCheck(
                        to: targetWebView,
                        payload: [
                            "requestId": requestId,
                            "state": "error",
                            "message": error.localizedDescription,
                        ]
                    )
                }
            }
        }
    }

    private func sendInlineFactCheck(to webView: WKWebView, payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript(
            "window.__ROBIN_SHOW_INLINE_FACT_CHECK__ && window.__ROBIN_SHOW_INLINE_FACT_CHECK__(\(json));",
            completionHandler: nil
        )
    }

    private func handleScroll(y: CGFloat) {
        lastScrollY = y
        showScrollTop = y >= Self.scrollTopThreshold
        noteUserInteraction()
    }

    private func noteUserInteraction() {
        lastInteractionAt = Date()
    }

    private func onTitleTap() {
        if lastScrollY <= Self.nearTopThreshold {
            requestNearTopAutoRefresh(userInitiated: true)
        } else {
            scrollToTop()
        }
    }

    private static let openComposeJS = """
    (function() {
      try {
        if (typeof window.__ROBIN_OPEN_COMPOSE__ === 'function') {
          return window.__ROBIN_OPEN_COMPOSE__();
        }
        var selectors = [
          'a[data-testid="FloatingActionButton_compose"]',
          'a[data-testid="SideNav_NewTweet_Button"]',
          'a[href="/compose/post"]',
          'a[href="/compose/tweet"]',
          'a[href="/compose/post/"]',
          'a[href*="/compose/"]'
        ];
        for (var i = 0; i < selectors.length; i++) {
          var el = document.querySelector(selectors[i]);
          if (el) {
            el.click();
            return true;
          }
        }
        var inline = document.querySelector('[data-testid="tweetTextarea_0"]') ||
                     document.querySelector('div[role="textbox"][contenteditable="true"]');
        if (inline) {
          inline.focus();
          return true;
        }
        var a = document.createElement("a");
        a.href = "/compose/post";
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        a.remove();
        return true;
      } catch (e) {
        return false;
      }
    })();
    """

    private func openCompose() {
        guard let webView else { return }
        Analytics.track("compose_opened")
        noteUserInteraction()
        webView.evaluateJavaScript(Self.openComposeJS) { result, error in
            if let error {
                NSLog("XWebFeed openCompose error: %@", error.localizedDescription)
            } else {
                NSLog("XWebFeed openCompose result: \(String(describing: result))")
            }
        }
    }

    /// Automatic refreshes wait until the user has left the feed alone.
    private func userIsIdle() -> Bool {
        guard !chrome.infoPresented else { return false }
        return Date().timeIntervalSince(lastInteractionAt) >= FeedRefreshInterval.idleSeconds
    }

    private func canRefreshFeedNow() -> Bool {
        guard !showBootCover else { return false }
        guard warmReloadTask == nil else { return false }
        guard isFeedHome(pageURL) else { return false }
        guard lastScrollY <= Self.nearTopThreshold else { return false }
        guard progress == 0 || progress >= 1 else { return false }
        if feedRefresh.isEnabled,
           let last = lastFeedRefreshAt,
           Date().timeIntervalSince(last) < TimeInterval(feedRefresh.seconds)
        {
            return false
        }
        return webView != nil
    }

    private func requestNearTopAutoRefresh(userInitiated: Bool = false) {
        if !userInitiated && !feedRefresh.isEnabled { return }
        guard canRefreshFeedNow() else { return }
        guard userInitiated || userIsIdle() else { return }
        // Pill auto-click already handles “Show N posts” when X paints it.
        // Host-driven refresh must force a network fetch — SPA reload() often
        // serves a cached document and leaves the same stale Following posts.
        hardReloadFeed(warm: true, preserveHomeTab: true)
    }

    private func startNearTopPollIfNeeded() {
        // Phone/iPad: only while `.active`. Mac: also while `.inactive` so a
        // visible but non-key window still self-refreshes without user input.
        if ProcessInfo.processInfo.isiOSAppOnMac {
            guard scenePhase != .background else { return }
        } else {
            guard scenePhase == .active else { return }
        }
        guard nearTopPollTask == nil else { return }
        nearTopPollTask = Task { @MainActor in
            while !Task.isCancelled {
                let tickNs = UInt64(FeedRefreshInterval.pollTickSeconds * 1_000_000_000)
                try? await Task.sleep(nanoseconds: tickNs)
                guard !Task.isCancelled else { return }
                requestNearTopAutoRefresh()
            }
        }
    }

    private func stopNearTopPoll() {
        nearTopPollTask?.cancel()
        nearTopPollTask = nil
    }

    private func cancelWarmReloadTask() {
        warmReloadTask?.cancel()
        warmReloadTask = nil
    }

    private func cancelWelcomeRetryTask() {
        welcomeRetryTask?.cancel()
        welcomeRetryTask = nil
    }

    /// If a warm reload was interrupted before mtBoot, reset suppress state.
    private func restoreFeedOpacityIfNeeded() {
        cancelWarmReloadTask()
        suppressNextHomeBootCover = false
    }

    /// If a /home load committed X's "Welcome to X!" / "Let's go!" empty state,
    /// retry under the cover or warm reload state (first with default cache, then
    /// after a brief backoff with cache bypass). Returns true if a retry started.
    private func retryWelcomeLoad() -> Bool {
        guard let webView else { return false }
        guard welcomeAutoRetryCount < Self.maxWelcomeAutoRetries else {
            NSLog("XWebFeed: welcome interstitial persisted after %d retries", welcomeAutoRetryCount)
            let attempts = welcomeAutoRetryCount
            SentrySDK.capture(message: "X DOM: Welcome / Let's go interstitial persisted after auto-retries") { scope in
                scope.setLevel(.warning)
                scope.setTag(value: "welcome_interstitial_exhausted", key: "source")
                scope.setExtra(value: attempts, key: "retriesAttempted")
            }
            return false
        }
        welcomeAutoRetryCount += 1
        let attempt = welcomeAutoRetryCount
        let bypassCache = attempt >= 2
        NSLog("XWebFeed: welcome interstitial — reloading home (attempt %d, bypassCache=%d)", attempt, bypassCache ? 1 : 0)
        cancelWarmReloadTask()
        cancelWelcomeRetryTask()
        let request = URLRequest(
            url: xHomeURL,
            cachePolicy: bypassCache ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy,
            timeoutInterval: 60
        )
        if suppressNextHomeBootCover {
            armWarmReloadFallback()
        } else {
            suppressNextHomeBootCover = false
            if !showBootCover { showBootCover = true }
            armBootCoverTimeout()
        }
        if bypassCache {
            welcomeRetryTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: Self.welcomeRetrySecondBackoffNs)
                guard !Task.isCancelled else { return }
                webView.load(request)
            }
        } else {
            webView.load(request)
        }
        return true
    }

    private func armBootCoverTimeout(timeoutNs: UInt64 = bootCoverTimeoutNs) {
        bootCoverTimeoutTask?.cancel()
        bootCoverTimeoutTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: timeoutNs)
            guard !Task.isCancelled else { return }
            if showBootCover {
                #if DEBUG
                robinBootLog("bootCoverTimeout fired (\(timeoutNs / 1_000_000)ms)!")
                #endif
                // Always lift the CSS boot gate before dropping the native cover so
                // a timeout never exposes a blank hidden page or leaking chrome bar.
                webView?.evaluateJavaScript(
                    "window.__ROBIN_REVEAL_BOOT__ && window.__ROBIN_REVEAL_BOOT__();",
                    completionHandler: nil
                )
                showBootCover = false
                XFilterBundleStore.shared.recordBootFailure()
            }
        }
    }

    private func armWarmReloadFallback() {
        warmReloadTask?.cancel()
        warmReloadTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: Self.bootCoverTimeoutNs)
            guard !Task.isCancelled else { return }
            suppressNextHomeBootCover = false
        }
    }

    private func reloadCurrentView() {
        noteUserInteraction()
        guard let webView else { return }
        guard let currentURL = (isReloadableURL(webView.url) ? webView.url : nil)
            ?? (isReloadableURL(pageURL) ? pageURL : nil)
        else {
            hardReloadFeed(warm: !showBootCover, preserveHomeTab: false)
            return
        }
        if isFeedHome(currentURL) {
            hardReloadFeed(
                warm: !showBootCover,
                markRefresh: true,
                targetURL: currentURL,
                preserveHomeTab: true
            )
            return
        }
        reloadGen += 1
        welcomeAutoRetryCount = 0
        qualityFilteredCount = 0
        revealFilteredSlop = false
        cancelWarmReloadTask()
        cancelWelcomeRetryTask()
        suppressNextHomeBootCover = false
        updateUserScripts(webView: webView, settings: filterStore.settings, fontScale: fontScale.scale)
        if isReloadableURL(webView.url) {
            webView.reloadFromOrigin()
        } else {
            let request = URLRequest(
                url: currentURL,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 60
            )
            webView.load(request)
        }
    }

    private func hardReloadFeed(
        warm: Bool,
        markRefresh: Bool = true,
        targetURL: URL = xHomeURL,
        preserveHomeTab: Bool = false
    ) {
        guard let webView else { return }
        reloadGen += 1
        let gen = reloadGen
        if markRefresh { lastFeedRefreshAt = Date() }
        welcomeAutoRetryCount = 0
        qualityFilteredCount = 0
        revealFilteredSlop = false
        cancelWarmReloadTask()
        cancelWelcomeRetryTask()
        updateUserScripts(webView: webView, settings: filterStore.settings, fontScale: fontScale.scale)

        @MainActor
        func startLoad() {
            guard gen == reloadGen else { return }
            let request = URLRequest(
                url: targetURL,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 60
            )
            if warm {
                suppressNextHomeBootCover = true
                warmReloadTask = Task { @MainActor in
                    webView.load(request)
                    try? await Task.sleep(nanoseconds: Self.bootCoverTimeoutNs)
                    guard !Task.isCancelled else { return }
                    suppressNextHomeBootCover = false
                }
            } else {
                suppressNextHomeBootCover = false
                showBootCover = true
                armBootCoverTimeout()
                webView.load(request)
            }
        }

        if !showBootCover {
            let preserveLiteral = preserveHomeTab ? "true" : "false"
            webView.evaluateJavaScript(
                "window.__ROBIN_PREPARE_RELOAD__ && window.__ROBIN_PREPARE_RELOAD__(\(preserveLiteral));"
            ) { _, _ in
                Task { @MainActor in
                    startLoad()
                }
            }
        } else {
            startLoad()
        }
    }

    private func updateUserScripts(webView: WKWebView, settings: FilterSettings, fontScale: Double) {
        let ucc = webView.configuration.userContentController
        ucc.removeAllUserScripts()
        let userScript = XFilterInjector.makeUserScript(
            settings: settings,
            fontScale: fontScale
        )
        ucc.addUserScript(userScript)
        ucc.addUserScript(
            WKUserScript(
                source: XWebFeedView.scrollProbeJS,
                injectionTime: .atDocumentEnd,
                forMainFrameOnly: true
            )
        )
    }

    /// Feed type / ordering / content filters that need a home reload to fully apply.
    private static func feedReloadFingerprint(_ s: FilterSettings) -> (
        Bool, Bool, Bool
    ) {
        (s.forceFollowing, s.preferLatest, s.hideLiveContent)
    }

    private func flushPendingFeedSettingsReloadIfNeeded() {
        guard pendingFeedSettingsReload else { return }
        guard !chrome.infoPresented else { return }
        guard isFeedHome(pageURL) else { return }
        cancelWarmReloadTask()
        pendingFeedSettingsReload = false
        hardReloadFeed(warm: false, markRefresh: false, preserveHomeTab: false)
    }

    private func toggleRevealFilteredSlop() {
        revealFilteredSlop.toggle()
        noteUserInteraction()
        let flag = revealFilteredSlop ? "true" : "false"
        webView?.evaluateJavaScript(
            "window.__ROBIN_SET_REVEAL_SLOP__ && window.__ROBIN_SET_REVEAL_SLOP__(\(flag));",
            completionHandler: nil
        )
    }

    private func scrollToTop() {
        guard let webView else { return }
        webView.scrollView.setContentOffset(.zero, animated: true)
        webView.evaluateJavaScript(
            """
            (function(){
              var r = document.scrollingElement || document.documentElement;
              if (r && r.scrollTo) r.scrollTo({ top: 0, behavior: 'smooth' });
              else { document.documentElement.scrollTop = 0; document.body.scrollTop = 0; }
              var nodes = document.querySelectorAll('div');
              for (var i = 0; i < Math.min(nodes.length, 80); i++) {
                var el = nodes[i];
                if (el.scrollTop > 0) el.scrollTop = 0;
              }
            })();
            """,
            completionHandler: nil
        )
        lastScrollY = 0
        showScrollTop = false
    }
}

// MARK: - Cold-start WKWebView preloader

/// Weak-forwarding bridge so preloaded WKWebView message handlers can be
/// re-targeted to `XWebViewCoordinator` without removing/re-adding handlers
/// or creating retain cycles. Buffers any messages arriving before attachment.
@MainActor
private final class ScriptMessageProxy: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    private var buffered: [(WKUserContentController, WKScriptMessage)] = []

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        if let target {
            target.userContentController(userContentController, didReceive: message)
        } else {
            buffered.append((userContentController, message))
        }
    }

    func attach(_ handler: WKScriptMessageHandler) {
        target = handler
        guard !buffered.isEmpty else { return }
        let pending = buffered
        buffered.removeAll()
        for (ucc, msg) in pending {
            handler.userContentController(ucc, didReceive: msg)
        }
    }
}

/// Spins up `WKWebView` (WebContent/Networking XPC processes) and kicks off
/// `https://x.com/home` during `AppDelegate.didFinishLaunchingWithOptions` so
/// process boot + TLS + HTML download overlap with SDK init and SwiftUI layout.
@MainActor
final class XWebViewPreloader: NSObject, WKNavigationDelegate {
    static let shared = XWebViewPreloader()

    static let messageHandlerNames = [
        "mtScroll",
        "mtBoot",
        "mtRetry",
        "mtInteract",
        "robinFactCheck",
        "robinFeedFilter",
        "robinFeedQualityStatus",
        "robinSentry",
    ]

    private var webView: WKWebView?
    private var messageProxy: ScriptMessageProxy?
    private var settings: FilterSettings?
    private var fontScale: Double = FontScale.defaultValue
    private var sawProvisional = false
    private var sawCommit = false
    private var sawFinish = false
    private var pendingMainFrameURL: URL?

    func warmUp() {
        guard webView == nil else { return }
        let initialSettings = FilterSettingsStore.loadPersisted()
        let storedScale = UserDefaults.standard.object(forKey: FontScale.storageKey) as? Double
        let initialScale = FontScale.clamp(storedScale ?? FontScale.defaultValue)

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        config.allowsInlineMediaPlayback = true

        let proxy = ScriptMessageProxy()
        config.userContentController.addUserScript(
            XFilterInjector.makeUserScript(
                settings: initialSettings,
                fontScale: initialScale
            )
        )
        for name in Self.messageHandlerNames {
            config.userContentController.add(proxy, name: name)
        }
        config.userContentController.addUserScript(
            WKUserScript(
                source: XWebFeedView.scrollProbeJS,
                injectionTime: .atDocumentEnd,
                forMainFrameOnly: true
            )
        )

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.isOpaque = false
        wv.backgroundColor = .systemBackground
        wv.scrollView.backgroundColor = .systemBackground
        wv.navigationDelegate = self
        wv.allowsBackForwardNavigationGestures = true
        wv.allowsLinkPreview = false
        wv.scrollView.contentInsetAdjustmentBehavior = .automatic
        wv.customUserAgent = XWebViewRepresentable.mobileSafariUserAgent
        if #available(iOS 16.4, *) {
            wv.isInspectable = true
        }

        self.webView = wv
        self.messageProxy = proxy
        self.settings = initialSettings
        self.fontScale = initialScale
        self.pendingMainFrameURL = xHomeURL
        #if DEBUG
        robinBootLog("XWebViewPreloader.warmUp calling wv.load(xHomeURL)")
        #endif
        wv.load(URLRequest(url: xHomeURL))
    }

    fileprivate struct AdoptedWebView {
        let webView: WKWebView
        let settings: FilterSettings
        let fontScale: Double
        let sawCommit: Bool
        let sawFinish: Bool
        let pendingMainFrameURL: URL?
        let proxy: ScriptMessageProxy
    }

    fileprivate func takeWebView() -> AdoptedWebView? {
        guard let wv = webView, let proxy = messageProxy, let settings else { return nil }
        let adopted = AdoptedWebView(
            webView: wv,
            settings: settings,
            fontScale: fontScale,
            sawCommit: sawCommit,
            sawFinish: sawFinish,
            pendingMainFrameURL: pendingMainFrameURL,
            proxy: proxy
        )
        webView = nil
        messageProxy = nil
        self.settings = nil
        sawProvisional = false
        sawCommit = false
        sawFinish = false
        pendingMainFrameURL = nil
        return adopted
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow, preferences)
            return
        }
        let host = url.host?.lowercased() ?? ""
        let isX = host == "x.com" || host.hasSuffix(".x.com")
            || host == "twitter.com" || host.hasSuffix(".twitter.com")
        preferences.preferredContentMode = isX ? .mobile : .recommended
        if navigationAction.targetFrame?.isMainFrame == true {
            pendingMainFrameURL = url
        }
        decisionHandler(.allow, preferences)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        sawProvisional = true
        #if DEBUG
        robinBootLog("preloader didStartProvisionalNavigation url=\(webView.url?.absoluteString ?? "nil")")
        #endif
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        sawCommit = true
        #if DEBUG
        robinBootLog("preloader didCommit url=\(webView.url?.absoluteString ?? "nil")")
        #endif
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        sawFinish = true
        #if DEBUG
        robinBootLog("preloader didFinish url=\(webView.url?.absoluteString ?? "nil")")
        #endif
    }
}

// MARK: - WKWebView bridge

private struct XWebViewRepresentable: UIViewRepresentable {
    /// iPhone Mobile Safari — keeps X on the mobile DOM (TopNavBar) even on Mac.
    static let mobileSafariUserAgent =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
        + "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"

    @Binding var webView: WKWebView?
    @Binding var pageURL: URL?
    @Binding var progress: Double
    @Binding var showBootCover: Bool
    @Binding var suppressNextHomeBootCover: Bool
    var settings: FilterSettings
    var fontScale: Double
    var onScroll: (CGFloat) -> Void
    var onInteract: () -> Void
    var onWelcomeRetry: () -> Bool
    var onCleanBoot: () -> Void
    var onHomeCommit: () -> Void
    var onFactCheck: (FactCheckRequest) -> Void
    var onQualityStatus: (Bool, Int, Bool) -> Void
    var onRightEdgeSwipeChange: (CGFloat, Bool) -> Void

    func makeCoordinator() -> XWebViewCoordinator {
        XWebViewCoordinator(
            pageURL: $pageURL,
            progress: $progress,
            showBootCover: $showBootCover,
            suppressNextHomeBootCover: $suppressNextHomeBootCover,
            settings: settings,
            fontScale: fontScale,
            onScroll: onScroll,
            onInteract: onInteract,
            onWelcomeRetry: onWelcomeRetry,
            onCleanBoot: onCleanBoot,
            onHomeCommit: onHomeCommit,
            onFactCheck: onFactCheck,
            onQualityStatus: onQualityStatus,
            onRightEdgeSwipeChange: onRightEdgeSwipeChange
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let adopted = XWebViewPreloader.shared.takeWebView()
        let wv: WKWebView
        if let adopted {
            wv = adopted.webView
            wv.navigationDelegate = context.coordinator
            wv.uiDelegate = context.coordinator
            context.coordinator.injectedSettings = adopted.settings
            context.coordinator.injectedFontScale = adopted.fontScale
            context.coordinator.messageProxy = adopted.proxy
            if let pending = adopted.pendingMainFrameURL {
                context.coordinator.seedPendingMainFrameURL(pending)
            }
        } else {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .default()
            config.defaultWebpagePreferences.allowsContentJavaScript = true
            // Prefer mobile X layout on iPhone, iPad, and Mac (Designed for iPhone/iPad).
            config.defaultWebpagePreferences.preferredContentMode = .mobile
            config.allowsInlineMediaPlayback = true

            let proxy = ScriptMessageProxy()
            let userScript = XFilterInjector.makeUserScript(
                settings: settings,
                fontScale: fontScale
            )
            config.userContentController.addUserScript(userScript)
            for name in XWebViewPreloader.messageHandlerNames {
                config.userContentController.add(proxy, name: name)
            }
            config.userContentController.addUserScript(
                WKUserScript(
                    source: XWebFeedView.scrollProbeJS,
                    injectionTime: .atDocumentEnd,
                    forMainFrameOnly: true
                )
            )

            let created = WKWebView(frame: .zero, configuration: config)
            created.isOpaque = false
            created.backgroundColor = .systemBackground
            created.scrollView.backgroundColor = .systemBackground
            created.navigationDelegate = context.coordinator
            created.uiDelegate = context.coordinator
            created.allowsBackForwardNavigationGestures = true
            created.allowsLinkPreview = false
            created.scrollView.contentInsetAdjustmentBehavior = .automatic
            // Force mobile Safari UA so X serves TopNavBar layout (not desktop chrome).
            created.customUserAgent = Self.mobileSafariUserAgent
            if #available(iOS 16.4, *) {
                created.isInspectable = true
            }
            context.coordinator.injectedSettings = settings
            context.coordinator.injectedFontScale = fontScale
            context.coordinator.messageProxy = proxy
            wv = created
        }

        let rightEdgeBack = UIScreenEdgePanGestureRecognizer(
            target: context.coordinator,
            action: #selector(XWebViewCoordinator.handleRightEdgeBack(_:))
        )
        rightEdgeBack.edges = .right
        rightEdgeBack.delegate = context.coordinator
        rightEdgeBack.isEnabled = false
        wv.addGestureRecognizer(rightEdgeBack)
        context.coordinator.rightEdgeBackGesture = rightEdgeBack

        // Native 750ms long-press recognizer survives iOS WKContentView's ~500ms
        // touch/pointer cancellation so tweet fact-checking triggers reliably.
        let factCheckLongPress = UILongPressGestureRecognizer(
            target: context.coordinator,
            action: #selector(XWebViewCoordinator.handleFactCheckLongPress(_:))
        )
        factCheckLongPress.minimumPressDuration = 0.75
        factCheckLongPress.allowableMovement = 12
        factCheckLongPress.cancelsTouchesInView = false
        factCheckLongPress.delegate = context.coordinator
        wv.addGestureRecognizer(factCheckLongPress)
        context.coordinator.factCheckLongPressGesture = factCheckLongPress

        context.coordinator.observe(wv)
        context.coordinator.liveSettings = settings
        context.coordinator.liveFontScale = fontScale
        context.coordinator.onScroll = onScroll
        context.coordinator.onInteract = onInteract
        context.coordinator.onWelcomeRetry = onWelcomeRetry
        context.coordinator.onCleanBoot = onCleanBoot
        context.coordinator.onHomeCommit = onHomeCommit
        context.coordinator.onFactCheck = onFactCheck
        context.coordinator.onQualityStatus = onQualityStatus
        context.coordinator.onRightEdgeSwipeChange = onRightEdgeSwipeChange
        context.coordinator.messageProxy?.attach(context.coordinator)

        DispatchQueue.main.async {
            webView = wv
        }
        if let adopted {
            #if DEBUG
            robinBootLog("makeUIView adopted preloaded WKWebView (sawCommit=\(adopted.sawCommit) sawFinish=\(adopted.sawFinish))")
            #endif
            if adopted.sawCommit {
                context.coordinator.replayEarlyCommit(on: wv)
            }
            if adopted.sawFinish {
                context.coordinator.replayEarlyFinish(on: wv)
            }
            if adopted.settings != settings || adopted.fontScale != fontScale {
                XFilterInjector.applySettingsOnly(
                    to: wv,
                    settings: settings,
                    fontScale: fontScale
                )
            }
        } else {
            #if DEBUG
            robinBootLog("makeUIView calling wv.load(xHomeURL)")
            #endif
            wv.load(URLRequest(url: xHomeURL))
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.liveSettings = settings
        context.coordinator.liveFontScale = fontScale
        context.coordinator.onScroll = onScroll
        context.coordinator.onInteract = onInteract
        context.coordinator.onWelcomeRetry = onWelcomeRetry
        context.coordinator.onCleanBoot = onCleanBoot
        context.coordinator.onHomeCommit = onHomeCommit
        context.coordinator.onFactCheck = onFactCheck
        context.coordinator.onQualityStatus = onQualityStatus
        context.coordinator.onRightEdgeSwipeChange = onRightEdgeSwipeChange
        // Settings / font scale are applied via onChange in XWebFeedView — avoid
        // re-toggling zoom/classes on every SwiftUI pass (causes paint churn).
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: XWebViewCoordinator) {
        let ucc = uiView.configuration.userContentController
        ucc.removeScriptMessageHandler(forName: "mtScroll")
        ucc.removeScriptMessageHandler(forName: "mtBoot")
        ucc.removeScriptMessageHandler(forName: "mtRetry")
        ucc.removeScriptMessageHandler(forName: "mtInteract")
        ucc.removeScriptMessageHandler(forName: "robinFactCheck")
        ucc.removeScriptMessageHandler(forName: "robinFeedFilter")
        ucc.removeScriptMessageHandler(forName: "robinFeedQualityStatus")
        ucc.removeScriptMessageHandler(forName: "robinSentry")
    }
}

@MainActor
final class XWebViewCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIGestureRecognizerDelegate {
    @Binding var pageURL: URL?
    @Binding var progress: Double
    @Binding var showBootCover: Bool
    @Binding var suppressNextHomeBootCover: Bool
    var liveSettings: FilterSettings
    var liveFontScale: Double
    var injectedSettings: FilterSettings?
    var injectedFontScale: Double?
    fileprivate var messageProxy: ScriptMessageProxy?
    var onScroll: (CGFloat) -> Void
    var onInteract: () -> Void
    var onWelcomeRetry: () -> Bool
    var onCleanBoot: () -> Void
    var onHomeCommit: () -> Void
    var onFactCheck: (FactCheckRequest) -> Void
    var onQualityStatus: (Bool, Int, Bool) -> Void
    var onRightEdgeSwipeChange: (CGFloat, Bool) -> Void

    weak var rightEdgeBackGesture: UIScreenEdgePanGestureRecognizer?
    weak var factCheckLongPressGesture: UILongPressGestureRecognizer?
    private var rightEdgeDidTriggerHaptic = false
    private let rightEdgeFeedback = UIImpactFeedbackGenerator(style: .light)

    /// After a welcome-state reload, ignore mtBoot from the document we left.
    private var rejectBootUntilFreshNonce = false
    private var liveBootNonce = ""
    private var pendingBootNonce: String?
    private var lastRetriedBootNonce = ""
    private var nonceFetchGen = 0

    private var progressObservation: NSKeyValueObservation?
    private var backObservation: NSKeyValueObservation?
    private var urlObservation: NSKeyValueObservation?

    /// Destination of the in-flight main-frame load (decidePolicy → provisional).
    /// `webView.url` can still be the prior page when provisional starts.
    private var pendingMainFrameURL: URL?

    /// In-app Google/Apple SSO window (`window.open`) — must keep `window.opener`.
    private weak var authPopupWebView: WKWebView?
    private weak var authPopupPresenter: UIViewController?
    /// Main webview waiting for an about:blank popup to navigate to http(s).
    private weak var pendingAuthPopupSource: WKWebView?

    init(
        pageURL: Binding<URL?>,
        progress: Binding<Double>,
        showBootCover: Binding<Bool>,
        suppressNextHomeBootCover: Binding<Bool>,
        settings: FilterSettings,
        fontScale: Double,
        onScroll: @escaping (CGFloat) -> Void,
        onInteract: @escaping () -> Void,
        onWelcomeRetry: @escaping () -> Bool,
        onCleanBoot: @escaping () -> Void,
        onHomeCommit: @escaping () -> Void,
        onFactCheck: @escaping (FactCheckRequest) -> Void,
        onQualityStatus: @escaping (Bool, Int, Bool) -> Void,
        onRightEdgeSwipeChange: @escaping (CGFloat, Bool) -> Void
    ) {
        _pageURL = pageURL
        _progress = progress
        _showBootCover = showBootCover
        _suppressNextHomeBootCover = suppressNextHomeBootCover
        liveSettings = settings
        liveFontScale = fontScale
        self.onScroll = onScroll
        self.onInteract = onInteract
        self.onWelcomeRetry = onWelcomeRetry
        self.onCleanBoot = onCleanBoot
        self.onHomeCommit = onHomeCommit
        self.onFactCheck = onFactCheck
        self.onQualityStatus = onQualityStatus
        self.onRightEdgeSwipeChange = onRightEdgeSwipeChange
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        let originHost = message.frameInfo.securityOrigin.host.lowercased()
        let isXOrigin = originHost == "x.com" || originHost.hasSuffix(".x.com")
            || originHost == "twitter.com" || originHost.hasSuffix(".twitter.com")
        guard isXOrigin else { return }

        // Boot, retry, fact-check, feed-filter, and Sentry diagnostics must only be accepted from the main frame
        if message.name == "robinFactCheck" || message.name == "robinFeedFilter" || message.name == "robinFeedQualityStatus" || message.name == "robinSentry" || message.name == "mtBoot" || message.name == "mtRetry" {
            guard message.frameInfo.isMainFrame else { return }
        }

        if message.name == "robinFeedQualityStatus" {
            let dict = message.body as? [String: Any] ?? [:]
            let active = (dict["active"] as? Bool) ?? false
            let count = (dict["count"] as? Int) ?? (dict["count"] as? NSNumber)?.intValue ?? 0
            let revealed = (dict["revealed"] as? Bool) ?? false
            DispatchQueue.main.async {
                self.onQualityStatus(active, count, revealed)
            }
            return
        }

        if message.name == "robinFeedFilter" {
            guard let body = message.body as? [String: Any],
                  JSONSerialization.isValidJSONObject(body),
                  let rawData = try? JSONSerialization.data(withJSONObject: body),
                  let webView = message.webView else { return }

            struct IncomingBatch: Decodable {
                var posts: [FeedQualityPost]?
                var localHidden: [String]?
                var followedExempt: Int?
                var mode: String?
            }
            guard let batch = try? JSONDecoder().decode(IncomingBatch.self, from: rawData) else { return }
            let posts = batch.posts ?? []
            let localHidden = batch.localHidden ?? []
            NSLog(
                "FeedQuality: HomeTimeline mode=%@ followedExempt=%d localHidden=%d [%@] aiCandidates=%d",
                batch.mode ?? liveSettings.forYouQualityFilter.rawValue,
                batch.followedExempt ?? 0,
                localHidden.count,
                localHidden.joined(separator: ", "),
                posts.count
            )
            guard liveSettings.forYouQualityFilter == .ai, !posts.isEmpty else { return }
            let strictness = liveSettings.forYouQualityStrictness

            Task { [weak webView] in
                let result = await FeedQualityService.shared.classifyBatch(posts, strictness: strictness)
                guard !result.hidden.isEmpty || !result.keptIds.isEmpty || !result.retryIds.isEmpty,
                      let encoded = try? JSONEncoder().encode(result),
                      let jsonStr = String(data: encoded, encoding: .utf8) else { return }
                await MainActor.run {
                    webView?.evaluateJavaScript(
                        "window.__ROBIN_APPLY_FEED_FILTER__ && window.__ROBIN_APPLY_FEED_FILTER__(\(jsonStr));",
                        completionHandler: nil
                    )
                }
            }
            return
        }

        if message.name == "robinFactCheck" {
            let dict = message.body as? [String: Any] ?? [:]
            let text = dict["text"] as? String ?? ""
            let author = dict["author"] as? String
            let urlStr = dict["url"] as? String
            let tweetURL = urlStr.flatMap { URL(string: $0) }
            let linkStrs = dict["links"] as? [String] ?? []
            let links = linkStrs.compactMap { URL(string: $0) }
            let imageStrs = dict["images"] as? [String] ?? []
            let imageURLs = imageStrs.compactMap { URL(string: $0) }
            let requestId = (dict["requestId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            let forceDetailed = dict["forceDetailed"] as? Bool ?? false
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !imageURLs.isEmpty else { return }
            DispatchQueue.main.async {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                self.onFactCheck(FactCheckRequest(
                    text: text,
                    author: author,
                    tweetURL: tweetURL,
                    externalLinks: links,
                    imageURLs: imageURLs,
                    requestId: requestId,
                    forceDetailed: forceDetailed
                ))
            }
            return
        }
        if message.name == "robinSentry" {
            guard let dict = message.body as? [String: Any],
                  let msg = dict["message"] as? String, !msg.isEmpty else { return }
            let levelStr = (dict["level"] as? String ?? "warning").lowercased()
            let extra = dict["extra"] as? [String: Any] ?? [:]
            let tag = (extra["tag"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let fingerprintKey = tag.isEmpty ? msg : tag
            NSLog("XWebFeed DOM Diagnostic [%@]: %@ %@", levelStr, msg, extra)
            let level: SentryLevel = levelStr == "error" ? .error : .warning
            SentrySDK.capture(message: msg) { scope in
                scope.setLevel(level)
                scope.setTag(value: "dom_diagnostic", key: "source")
                if !tag.isEmpty {
                    scope.setTag(value: tag, key: "dom_diagnostic_tag")
                }
                scope.setFingerprint(["dom_diagnostic", fingerprintKey])
                for (k, v) in extra {
                    scope.setExtra(value: v, key: k)
                }
            }
            return
        }
        if message.name == "mtBoot" {
            let nonce = message.body as? String ?? ""
            if rejectBootUntilFreshNonce {
                if !liveBootNonce.isEmpty, nonce == liveBootNonce {
                    rejectBootUntilFreshNonce = false
                    pendingBootNonce = nil
                    revealBootCover()
                    return
                }
                // Only stash while the new document's nonce is unknown.
                // A late message from the welcome page must not replace it.
                if liveBootNonce.isEmpty, !nonce.isEmpty {
                    pendingBootNonce = nonce
                }
                return
            }
            revealBootCover()
            return
        }
        if message.name == "mtRetry" {
            let nonce = message.body as? String ?? ""
            if (!nonce.isEmpty && nonce == lastRetriedBootNonce) ||
                (rejectBootUntilFreshNonce && !liveBootNonce.isEmpty && nonce != liveBootNonce)
            {
                return
            }
            if onWelcomeRetry() {
                // Drop in-flight nonce reads from the welcome document.
                lastRetriedBootNonce = nonce
                nonceFetchGen += 1
                rejectBootUntilFreshNonce = true
                liveBootNonce = ""
                pendingBootNonce = nil
            } else {
                rejectBootUntilFreshNonce = false
                pendingBootNonce = nil
                message.webView?.evaluateJavaScript(
                    "window.__ROBIN_REVEAL_BOOT__ && window.__ROBIN_REVEAL_BOOT__();",
                    completionHandler: nil
                )
                revealBootCover(cleanBoot: false)
            }
            return
        }
        if message.name == "mtInteract" {
            onInteract()
            return
        }
        guard message.name == "mtScroll" else { return }
        let y: CGFloat
        if let n = message.body as? NSNumber {
            y = CGFloat(truncating: n)
        } else if let d = message.body as? Double {
            y = CGFloat(d)
        } else if let i = message.body as? Int {
            y = CGFloat(i)
        } else {
            return
        }
        onScroll(y)
    }

    private func revealBootCover(cleanBoot: Bool = true) {
        #if DEBUG
        robinBootLog("revealBootCover cleanBoot=\(cleanBoot) showBootCoverWas=\(showBootCover)")
        #endif
        showBootCover = false
        suppressNextHomeBootCover = false
        if cleanBoot {
            XFilterBundleStore.shared.recordBootSuccess()
            onCleanBoot()
        }
    }

    /// Learn the new document's boot nonce so a late mtBoot from the welcome page cannot drop the cover.
    private func noteBootNonce(on webView: WKWebView) {
        guard webView !== authPopupWebView else { return }
        // Do not bump the generation here. Subframe didFinish also calls this,
        // and the script runs in the main frame. Only a welcome retry invalidates
        // an in-flight read (it bumps nonceFetchGen before loading).
        let gen = nonceFetchGen
        webView.evaluateJavaScript("window.__ROBIN_BOOT_NONCE__ || ''") { [weak self] result, _ in
            Task { @MainActor in
                guard let self, gen == self.nonceFetchGen else { return }
                let nonce = result as? String ?? ""
                guard !nonce.isEmpty else { return }
                self.liveBootNonce = nonce
                if self.rejectBootUntilFreshNonce, self.pendingBootNonce == nonce {
                    self.pendingBootNonce = nil
                    self.rejectBootUntilFreshNonce = false
                    self.revealBootCover()
                }
            }
        }
    }

    func seedPendingMainFrameURL(_ url: URL) {
        pendingMainFrameURL = url
    }

    func replayEarlyCommit(on webView: WKWebView) {
        if isFeedHome(webView.url) || isFeedHome(pendingMainFrameURL) {
            onHomeCommit()
        }
        noteBootNonce(on: webView)
    }

    func replayEarlyFinish(on webView: WKWebView) {
        syncNavigationState(webView)
        progress = 1
        noteBootNonce(on: webView)
        webView.evaluateJavaScript(XWebFeedView.scrollProbeJS, completionHandler: nil)
        scheduleLayoutDiagnostics(on: webView)
    }

    func observe(_ webView: WKWebView) {
        progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
            Task { @MainActor in
                self?.progress = wv.estimatedProgress
            }
        }
        backObservation = webView.observe(\.canGoBack, options: [.new]) { [weak self] wv, _ in
            Task { @MainActor in
                self?.syncNavigationState(wv)
            }
        }
        urlObservation = webView.observe(\.url, options: [.new]) { [weak self] wv, _ in
            Task { @MainActor in
                self?.syncNavigationState(wv)
            }
        }
        // Nested X scroll is reported via mtScroll JS probe — WKWebView
        // contentOffset often stays at 0 and would falsely re-show the header.
    }

    private func canGoBackSafely(_ webView: WKWebView) -> Bool {
        guard webView.canGoBack else { return false }
        guard !isFeedHome(webView.url) else { return false }
        if let backURL = webView.backForwardList.backItem?.url, isAuthFlow(backURL) {
            return false
        }
        return true
    }

    private func syncNavigationState(_ webView: WKWebView) {
        // Ignore popup navigations for the main chrome bindings.
        if webView === authPopupWebView { return }
        pageURL = webView.url
        // On the Following feed, disable edge-swipe back so login history
        // sitting in WKBackForwardList cannot steal the gesture.
        webView.allowsBackForwardNavigationGestures = !isFeedHome(webView.url)
        rightEdgeBackGesture?.isEnabled = canGoBackSafely(webView)
    }

    @objc func handleRightEdgeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard let webView = gesture.view as? WKWebView else { return }
        let translationX = gesture.translation(in: webView).x
        let dragDistance = max(0, -translationX)
        let velocityX = gesture.velocity(in: webView).x
        let threshold = XWebFeedView.rightEdgeSwipeThreshold
        let isReady = dragDistance >= threshold || velocityX <= -500

        switch gesture.state {
        case .began:
            rightEdgeDidTriggerHaptic = false
            rightEdgeFeedback.prepare()
            onRightEdgeSwipeChange(dragDistance, isReady)
        case .changed:
            if isReady && !rightEdgeDidTriggerHaptic {
                rightEdgeDidTriggerHaptic = true
                rightEdgeFeedback.impactOccurred()
            } else if !isReady && rightEdgeDidTriggerHaptic && dragDistance < threshold * 0.8 {
                rightEdgeDidTriggerHaptic = false
            }
            onRightEdgeSwipeChange(dragDistance, isReady)
        case .ended:
            let shouldGoBack = isReady && canGoBackSafely(webView)
            onRightEdgeSwipeChange(0, false)
            rightEdgeDidTriggerHaptic = false
            if shouldGoBack {
                onInteract()
                webView.goBack()
            }
        case .cancelled, .failed:
            onRightEdgeSwipeChange(0, false)
            rightEdgeDidTriggerHaptic = false
        default:
            break
        }
    }

    @objc func handleFactCheckLongPress(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began,
              let webView = gesture.view as? WKWebView else { return }
        let loc = gesture.location(in: webView)
        let zoom = max(webView.scrollView.zoomScale, 0.01)
        let x = Double(loc.x / zoom)
        let y = Double(loc.y / zoom)
        let js = String(
            format: "window.__ROBIN_NATIVE_LONG_PRESS__ && window.__ROBIN_NATIVE_LONG_PRESS__(%.2f, %.2f);",
            locale: Locale(identifier: "en_US_POSIX"),
            x,
            y
        )
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === rightEdgeBackGesture {
            guard let webView = gestureRecognizer.view as? WKWebView else { return true }
            return canGoBackSafely(webView)
        }
        if gestureRecognizer === factCheckLongPressGesture {
            guard let webView = gestureRecognizer.view as? WKWebView else { return false }
            guard !showBootCover else { return false }
            guard !webView.scrollView.isDragging, !webView.scrollView.isDecelerating else {
                return false
            }
            guard let url = webView.url, isXSiteURL(url), !isAuthFlow(url) else {
                return false
            }
            return true
        }
        return true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        if gestureRecognizer === factCheckLongPressGesture {
            if otherGestureRecognizer === rightEdgeBackGesture { return false }
            if otherGestureRecognizer is UIPanGestureRecognizer || otherGestureRecognizer is UIPinchGestureRecognizer {
                return false
            }
            // Allow simultaneous recognition with WKContentView's internal touch/highlight/text
            // recognizers so WebKit does not fail this recognizer before 750ms.
            return true
        }
        return false
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        guard gestureRecognizer === rightEdgeBackGesture,
              let webView = gestureRecognizer.view as? WKWebView else {
            return false
        }
        if otherGestureRecognizer === webView.scrollView.panGestureRecognizer {
            return true
        }
        if let edge = otherGestureRecognizer as? UIScreenEdgePanGestureRecognizer,
           edge.edges.contains(.right) {
            return true
        }
        return false
    }

    /// Log feed layout once after load so Mac blank screens are diagnosable in Console.
    private func scheduleLayoutDiagnostics(on webView: WKWebView) {
        guard ProcessInfo.processInfo.isiOSAppOnMac else { return }
        let delays: [Double] = [1.0, 3.0, 6.0]
        for delay in delays {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak webView] in
                guard let webView else { return }
                webView.evaluateJavaScript(
                    """
                    (function(){
                      var col = document.querySelector('[data-testid="primaryColumn"]');
                      var r = col && col.getBoundingClientRect();
                      return {
                        boot: document.documentElement.getAttribute('data-mt-boot-ready'),
                        iw: window.innerWidth,
                        vh: window.innerHeight,
                        articles: document.querySelectorAll('article[data-testid="tweet"]').length,
                        primary: !!col,
                        primaryW: r ? Math.round(r.width) : 0,
                        primaryH: r ? Math.round(r.height) : 0,
                        sidebar: !!document.querySelector('[data-testid="sidebarColumn"]'),
                        topNav: !!document.querySelector('[data-testid="TopNavBar"]'),
                        scrollSnap: !!document.querySelector("[data-testid='ScrollSnap-List']"),
                        bodyVis: document.body ? getComputedStyle(document.body).visibility : null,
                        forceFollowing: !!(window.__ROBIN_SETTINGS__||{}).forceFollowing,
                        home: document.documentElement.getAttribute('data-mt-home')
                      };
                    })()
                    """
                ) { result, error in
                    if let error {
                        NSLog("XWebFeed layoutDiag error: \(error.localizedDescription)")
                    } else {
                        NSLog("XWebFeed layoutDiag: \(String(describing: result))")
                    }
                }
            }
        }
    }

    func webView(
        _ webView: WKWebView,
        didStartProvisionalNavigation navigation: WKNavigation!
    ) {
        guard webView !== authPopupWebView else { return }
        #if DEBUG
        robinBootLog("didStartProvisionalNavigation url=\(webView.url?.absoluteString ?? "nil") pending=\(pendingMainFrameURL?.absoluteString ?? "nil")")
        #endif
        // Full document loads to home re-run bootstrap; cover until mtBoot.
        // Prefer pendingMainFrameURL — webView.url is often still the prior page
        // when going back from a status URL to /home.
        if isFeedHome(pendingMainFrameURL) || isFeedHome(webView.url) {
            if suppressNextHomeBootCover {
                // Warm reload: keep suppress until mtBoot. X may fire more than
                // one provisional home navigation (redirects); clearing early
                // would re-show the spinner over the feed.
            } else {
                showBootCover = true
            }
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard webView !== authPopupWebView else { return }
        #if DEBUG
        robinBootLog("didCommit url=\(webView.url?.absoluteString ?? "nil")")
        #endif
        if isFeedHome(webView.url) || isFeedHome(pendingMainFrameURL) {
            onHomeCommit()
        }
        noteBootNonce(on: webView)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        #if DEBUG
        if webView !== authPopupWebView {
            robinBootLog("didFinish url=\(webView.url?.absoluteString ?? "nil")")
        }
        #endif
        syncNavigationState(webView)
        if webView !== authPopupWebView {
            progress = 1
            noteBootNonce(on: webView)
            webView.evaluateJavaScript(XWebFeedView.scrollProbeJS, completionHandler: nil)
            scheduleLayoutDiagnostics(on: webView)
        }
        // Delayed SSO popup: about:blank → accounts.google.com — show sheet now.
        if webView === authPopupWebView,
           authPopupPresenter == nil,
           let url = webView.url,
           isOAuthPopupURL(url),
           let source = pendingAuthPopupSource
        {
            pendingAuthPopupSource = nil
            presentAuthPopup(webView, from: source)
        }
        if webView === authPopupWebView,
           let path = webView.url?.path.lowercased(),
           path == "/gsi/transform" || path == "/gis/transform" || path.hasSuffix("/transform")
        {
            // GIS transform posted token to opener and should close immediately.
            // Auto-dismiss as a safety net if window.close was delayed or dropped.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                guard let self = self, self.authPopupWebView === webView else { return }
                NSLog("XWebFeed GIS transform fallback dismissing auth popup")
                self.dismissAuthPopup()
            }
        }
        // Only re-apply filter settings on X hosts (not mid-OAuth).
        if let host = webView.url?.host?.lowercased(),
           host == "x.com" || host.hasSuffix(".x.com")
            || host == "twitter.com" || host.hasSuffix(".twitter.com")
        {
            if webView === authPopupWebView {
                // SSO finished and landed back on X — close the popup so cookies
                // apply to the opener via the shared data store.
                dismissAuthPopup()
                return
            }
            // Skip redundant full-pass re-injection on initial cold boot when the
            // document-start user script already applied identical settings/scale.
            let alreadyMatchedAtBoot =
                showBootCover
                && injectedSettings == liveSettings
                && injectedFontScale == liveFontScale
            if !alreadyMatchedAtBoot {
                XFilterInjector.applySettingsOnly(
                    to: webView,
                    settings: liveSettings,
                    fontScale: liveFontScale
                )
            }
        }
    }

    func webView(
        _ webView: WKWebView,
        didFail navigation: WKNavigation!,
        withError error: Error
    ) {
        if webView !== authPopupWebView,
           (error as NSError).code != NSURLErrorCancelled
        {
            rejectBootUntilFreshNonce = false
        }
        print("XWebFeed didFail: \(error.localizedDescription)")
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        if webView !== authPopupWebView,
           (error as NSError).code != NSURLErrorCancelled
        {
            rejectBootUntilFreshNonce = false
        }
        print("XWebFeed didFailProvisional: \(error.localizedDescription)")
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow, preferences)
            return
        }
        // Block swipe/back into the login / SSO stack after a successful session.
        if webView !== authPopupWebView,
           navigationAction.navigationType == .backForward,
           isAuthFlow(url)
        {
            decisionHandler(.cancel, preferences)
            return
        }

        let scheme = (url.scheme ?? "").lowercased()
        let host = url.host?.lowercased() ?? ""
        let isX = host == "x.com" || host.hasSuffix(".x.com")
            || host == "twitter.com" || host.hasSuffix(".twitter.com")
        preferences.preferredContentMode = isX ? .mobile : .recommended

        // X mobile shell uses x-safari-https://… to bounce into Safari. Rewrite in-place
        // for allowlisted hosts; hand off other destinations to SFSafariViewController.
        if scheme == "x-safari-https" || scheme == "x-safari-http" {
            if let rewritten = url.rewrittenSafariSchemeURL() {
                if webView !== authPopupWebView, !isAllowedWebViewURL(rewritten) {
                    NSLog("XWebFeed safari-scheme → Safari sheet: %@", rewritten.absoluteString)
                    openInAppBrowser(rewritten, from: webView)
                    decisionHandler(.cancel, preferences)
                    return
                }
                NSLog("XWebFeed rewrite %@ → %@", url.absoluteString, rewritten.absoluteString)
                decisionHandler(.cancel, preferences)
                webView.load(URLRequest(url: rewritten))
                return
            }
        }

        // New-window requests (targetFrame == nil) are handled in createWebViewWith.
        let isMainFrame = navigationAction.targetFrame?.isMainFrame == true

        // Article / web links leave the X shell → in-app Safari sheet. Keep x.com / OAuth popup in-app.
        if webView !== authPopupWebView, isMainFrame, scheme == "http" || scheme == "https", !isAllowedWebViewURL(url) {
            NSLog("XWebFeed open external: %@", url.absoluteString)
            openInAppBrowser(url, from: webView)
            decisionHandler(.cancel, preferences)
            return
        }

        // Stay inside the WebView for allowlisted http(s) / about / blob.
        // Cancel twitter:// / x:// / itms-apps:// nags.
        if scheme == "http" || scheme == "https" || scheme == "about" || scheme == "blob" {
            if webView !== authPopupWebView, isMainFrame {
                pendingMainFrameURL = url
            }
            decisionHandler(.allow, preferences)
            return
        }
        NSLog("XWebFeed blocked external scheme: %@", url.absoluteString)
        decisionHandler(.cancel, preferences)
    }

    // MARK: - WKUIDelegate (Google/Apple SSO needs a real window.open target)

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard navigationAction.targetFrame == nil else { return nil }

        let requestURL = navigationAction.request.url
        NSLog(
            "XWebFeed createWebView url=%@ userGesture=%@",
            requestURL?.absoluteString ?? "nil",
            navigationAction.navigationType == .linkActivated ? "link" : "other"
        )

        // Ignore "open in X app" / App Store window.open nags (they used to bounce to Safari).
        if let url = requestURL {
            let scheme = (url.scheme ?? "").lowercased()
            if scheme == "x-safari-https" || scheme == "x-safari-http" {
                if let rewritten = url.rewrittenSafariSchemeURL() {
                    if !isAllowedWebViewURL(rewritten) {
                        openInAppBrowser(rewritten, from: webView)
                    } else {
                        webView.load(URLRequest(url: rewritten))
                    }
                }
                return nil
            }
            if scheme != "http", scheme != "https", scheme != "about", scheme != "blob", !scheme.isEmpty {
                NSLog("XWebFeed ignored popup scheme: %@", url.absoluteString)
                return nil
            }
            // window.open from link taps: X uses https://t.co/… (not about:blank).
            // Only Google/Apple OAuth needs a real child WebView; everything else → Safari sheet.
            if scheme == "http" || scheme == "https" {
                if isOAuthPopupURL(url) {
                    // Fall through to auth popup below.
                } else if isXSiteURL(url) {
                    NSLog("XWebFeed popup → main webview: %@", url.absoluteString)
                    webView.load(URLRequest(url: url))
                    return nil
                } else {
                    // t.co + articles / external sites → SFSafariViewController.
                    NSLog("XWebFeed popup → Safari sheet: %@", url.absoluteString)
                    openInAppBrowser(url, from: webView)
                    return nil
                }
            }
        }

        let popup = makeAuthPopupWebView(configuration: configuration)
        authPopupWebView = popup
        // about:blank first is common; show the sheet only once we hit Google/Apple (or
        // an immediate https OAuth URL). Avoid presenting for tracker popups on launch.
        if let url = requestURL, isOAuthPopupURL(url) {
            presentAuthPopup(popup, from: webView)
        } else {
            pendingAuthPopupSource = webView
        }
        return popup
    }

    func webViewDidClose(_ webView: WKWebView) {
        if webView === authPopupWebView {
            dismissAuthPopup()
        }
    }

    private func makeAuthPopupWebView(configuration: WKWebViewConfiguration) -> WKWebView {
        // Use WebKit's configuration so the popup shares process / cookies / window.opener.
        // Do not inject filter scripts into the OAuth window.
        configuration.websiteDataStore = .default()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.defaultWebpagePreferences.preferredContentMode = .recommended
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true

        let popup = WKWebView(frame: .zero, configuration: configuration)
        popup.navigationDelegate = self
        popup.uiDelegate = self
        popup.allowsBackForwardNavigationGestures = true
        // Stock UA — Google often rejects embedded / spoofed mobile UAs.
        popup.customUserAgent = nil
        return popup
    }

    private func presentAuthPopup(_ popup: WKWebView, from source: WKWebView) {
        if authPopupPresenter != nil, authPopupWebView === popup { return }
        dismissAuthPopupKeeping(popup)
        authPopupWebView = popup

        let host = AuthPopupViewController(webView: popup) { [weak self] in
            self?.dismissAuthPopup()
        }
        host.modalPresentationStyle = .pageSheet
        if let sheet = host.sheetPresentationController {
            sheet.detents = [.large()]
            sheet.prefersGrabberVisible = true
        }
        authPopupPresenter = host

        guard let presenter = source.window?.rootViewController?.topMostPresenter() else {
            NSLog("XWebFeed: no presenter for auth popup")
            return
        }
        presenter.present(host, animated: true)
    }

    private func dismissAuthPopupKeeping(_ keep: WKWebView?) {
        let popup = authPopupWebView
        let presenter = authPopupPresenter
        authPopupPresenter = nil
        pendingAuthPopupSource = nil
        if popup !== keep {
            authPopupWebView = nil
            popup?.navigationDelegate = nil
            popup?.uiDelegate = nil
            popup?.stopLoading()
        }
        presenter?.dismiss(animated: true)
    }

    private func dismissAuthPopup() {
        dismissAuthPopupKeeping(nil)
    }
}

/// Modal host for Google/Apple `window.open` OAuth.
private final class AuthPopupViewController: UIViewController {
    private let webView: WKWebView
    private let onClose: () -> Void

    init(webView: WKWebView, onClose: @escaping () -> Void) {
        self.webView = webView
        self.onClose = onClose
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)

        let close = UIButton(type: .system)
        close.translatesAutoresizingMaskIntoConstraints = false
        close.setTitle("Close", for: .normal)
        close.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        close.configuration = {
            var config = UIButton.Configuration.filled()
            config.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 12, bottom: 5, trailing: 12)
            config.cornerStyle = .capsule
            config.baseForegroundColor = .white
            config.baseBackgroundColor = .systemBlue
            config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
                var outgoing = incoming
                outgoing.font = .systemFont(ofSize: 14, weight: .semibold)
                return outgoing
            }
            return config
        }()
        close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

        let header = UIView()
        header.translatesAutoresizingMaskIntoConstraints = false
        header.addSubview(close)
        view.addSubview(header)

        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            header.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            header.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            close.topAnchor.constraint(equalTo: header.topAnchor, constant: 10),
            close.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -12),
            close.bottomAnchor.constraint(equalTo: header.bottomAnchor, constant: -6),
            close.heightAnchor.constraint(equalToConstant: 28),

            webView.topAnchor.constraint(equalTo: header.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    @objc private func closeTapped() {
        onClose()
    }
}

private extension UIViewController {
    func topMostPresenter() -> UIViewController {
        if let presented = presentedViewController {
            return presented.topMostPresenter()
        }
        if let nav = self as? UINavigationController, let visible = nav.visibleViewController {
            return visible.topMostPresenter()
        }
        if let tab = self as? UITabBarController, let selected = tab.selectedViewController {
            return selected.topMostPresenter()
        }
        return self
    }
}

private extension URL {
    /// `x-safari-https://host/path` → `https://host/path` (keeps query/fragment).
    func rewrittenSafariSchemeURL() -> URL? {
        let scheme = (self.scheme ?? "").lowercased()
        guard scheme == "x-safari-https" || scheme == "x-safari-http" else { return nil }
        var comps = URLComponents(url: self, resolvingAgainstBaseURL: false)
        comps?.scheme = scheme == "x-safari-https" ? "https" : "http"
        return comps?.url
    }
}
