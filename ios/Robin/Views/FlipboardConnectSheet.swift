import SwiftUI
import WebKit

/// Two-step modal sheet for signing in to Flipboard and selecting an owned magazine
/// to populate with the user's X Following feed.
struct FlipboardConnectSheet: View {
    @Environment(RssFeedStore.self) private var rssFeed
    @Environment(\.dismiss) private var dismiss

    enum Step {
        case loading
        case signIn
        case pickMagazine
    }

    @State private var step: Step = .loading
    @State private var user: FlipboardUser?
    @State private var magazines: [FlipboardMagazine] = []
    @State private var capturedCookies: String?
    @State private var errorMessage: String?
    @State private var isConnecting = false
    @State private var webViewReloadID = UUID()

    var body: some View {
        NavigationStack {
            Group {
                switch step {
                case .loading:
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Loading your Flipboard magazines…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                case .signIn:
                    VStack(spacing: 0) {
                        if let error = errorMessage, !error.isEmpty {
                            Text(error)
                                .font(.caption)
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.orange.opacity(0.12))
                        }

                        FlipboardLoginWebView(
                            reloadID: webViewReloadID,
                            onSessionDetected: { cookies in
                                Task { await loadMagazines(cookies: cookies, fallbackToSignIn: false) }
                            }
                        )
                    }

                case .pickMagazine:
                    magazineList
                }
            }
            .navigationTitle(step == .signIn ? "Sign in to Flipboard" : "Select Magazine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(isConnecting)
                }
                if step == .pickMagazine {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Switch Account") {
                            Task {
                                await RssFeedService.clearFlipboardCookies()
                                capturedCookies = nil
                                errorMessage = nil
                                webViewReloadID = UUID()
                                step = .signIn
                            }
                        }
                        .disabled(isConnecting)
                    }
                }
            }
            .task {
                await initialLoad()
            }
        }
    }

    @ViewBuilder
    private var magazineList: some View {
        List {
            if let screenname = user?.screenname, !screenname.isEmpty {
                Section {
                    HStack {
                        Label("Signed in as @\(screenname)", systemImage: "person.crop.circle.badge.checkmark")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            if magazines.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("No Flipboard magazines found")
                            .font(.headline)
                        Text("Create a magazine in Flipboard first, then tap Refresh List.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Button("Refresh List") {
                            Task {
                                await loadMagazines(cookies: capturedCookies, fallbackToSignIn: true)
                            }
                        }
                        .buttonStyle(.bordered)
                    }
                    .padding(.vertical, 6)
                }
            } else {
                Section {
                    ForEach(magazines) { mag in
                        let isSelected = rssFeed.flipboard?.magazineTarget == mag.magazineTarget
                        Button {
                            Task { await selectMagazine(mag) }
                        } label: {
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(mag.title)
                                        .font(.body)
                                        .foregroundStyle(.primary)
                                    HStack(spacing: 8) {
                                        Label(
                                            mag.visibility == "private" ? "Private" : "Public",
                                            systemImage: mag.visibility == "private" ? "lock.fill" : "globe"
                                        )
                                        .font(.caption)
                                        .foregroundStyle(.secondary)

                                        if let count = mag.itemCount {
                                            Text("• \(count) \(count == 1 ? "item" : "items")")
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                }
                                Spacer()
                                if isConnecting {
                                    ProgressView()
                                        .controlSize(.small)
                                } else if isSelected {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(.blue)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(isConnecting)
                    }
                } header: {
                    Text("Your Magazines")
                } footer: {
                    Text("Robin will populate the selected magazine with posts from your X Following feed and sync new posts automatically every 30 minutes.")
                }
            }

            if let error = errorMessage, !error.isEmpty {
                Section {
                    Text(error)
                        .font(.caption)
                        .foregroundStyle(.orange)
                }
            }
        }
    }

    private func initialLoad() async {
        // 1. Try existing Flipboard WebView cookies if present, or stored server cookies.
        let localCookies = await RssFeedService.extractFlipboardCookies()
        if localCookies != nil || rssFeed.flipboard?.enabled == true {
            await loadMagazines(cookies: localCookies, fallbackToSignIn: true)
        } else {
            step = .signIn
        }
    }

    private func loadMagazines(cookies: String?, fallbackToSignIn: Bool) async {
        step = .loading
        errorMessage = nil
        do {
            let resp = try await rssFeed.fetchFlipboardMagazines(flipboardCookies: cookies)
            user = resp.user
            magazines = resp.magazines
            capturedCookies = cookies
            step = .pickMagazine
        } catch {
            if fallbackToSignIn {
                errorMessage = nil
                step = .signIn
            } else {
                errorMessage = error.localizedDescription
                step = .signIn
            }
        }
    }

    private func selectMagazine(_ mag: FlipboardMagazine) async {
        guard !isConnecting else { return }
        isConnecting = true
        errorMessage = nil
        defer { isConnecting = false }

        do {
            try await rssFeed.connectFlipboardMagazine(
                magazineTarget: mag.magazineTarget,
                flipboardCookies: capturedCookies
            )
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct FlipboardLoginWebView: UIViewRepresentable {
    let reloadID: UUID
    let onSessionDetected: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onSessionDetected: onSessionDetected)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        config.websiteDataStore.httpCookieStore.add(context.coordinator)
        context.coordinator.cookieStore = config.websiteDataStore.httpCookieStore
        context.coordinator.lastReloadID = reloadID
        webView.load(URLRequest(url: URL(string: "https://flipboard.com/login")!))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.lastReloadID != reloadID {
            context.coordinator.lastReloadID = reloadID
            context.coordinator.didDeliverSession = false
            webView.load(URLRequest(url: URL(string: "https://flipboard.com/login")!))
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.cookieStore?.remove(coordinator)
        webView.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKHTTPCookieStoreObserver {
        let onSessionDetected: (String) -> Void
        weak var cookieStore: WKHTTPCookieStore?
        var lastReloadID: UUID?
        var didDeliverSession = false

        init(onSessionDetected: @escaping (String) -> Void) {
            self.onSessionDetected = onSessionDetected
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            checkForSession(currentURL: webView.url)
        }

        func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
            checkForSession(currentURL: nil)
        }

        private func checkForSession(currentURL: URL?) {
            guard !didDeliverSession else { return }
            Task { @MainActor in
                guard !self.didDeliverSession else { return }
                let hasUserId = await RssFeedService.hasFlipboardLoginCookie()
                let isPostLoginPage: Bool = {
                    guard let host = currentURL?.host?.lowercased(),
                          host == "flipboard.com" || host.hasSuffix(".flipboard.com") else {
                        return false
                    }
                    let path = currentURL?.path.lowercased() ?? ""
                    return !path.contains("login") && !path.contains("signin") && !path.contains("join")
                }()

                guard hasUserId || isPostLoginPage else { return }
                guard let cookieHeader = await RssFeedService.extractFlipboardCookies() else { return }
                self.didDeliverSession = true
                self.onSessionDetected(cookieHeader)
            }
        }
    }
}
