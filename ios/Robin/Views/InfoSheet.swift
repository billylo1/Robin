import SwiftUI
import UIKit
import WebKit

/// Settings for the WebView filter path.
/// Text size scales the X feed only, not this sheet.
struct InfoSheet: View {
    @Environment(FontScaleStore.self) private var fontScale
    @Environment(FeedRefreshIntervalStore.self) private var feedRefresh
    @Environment(FilterSettingsStore.self) private var filterStore
    @Environment(FactCheckModelStore.self) private var factCheckModel
    @Environment(RssFeedStore.self) private var rssFeed
    @Environment(AppChrome.self) private var chrome
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dismiss) private var dismiss

    var containerSize: CGSize = .zero
    var webView: WKWebView? = nil
    var onSignOut: () -> Void = {}

    @State private var keywordDraft = ""
    @State private var testFactCheckRequest: FactCheckRequest?
    @State private var copiedRssLink = false
    @State private var confirmCreateRss = false
    @State private var confirmRotateRss = false
    @State private var confirmDeleteRss = false
    @State private var showFlipboardConnect = false
    @State private var confirmDisconnectFlipboard = false

    private static let flipboardFeatureEnabled = false
    private static let minimalTwitterURL = URL(
        string: "https://github.com/typefully/minimal-twitter"
    )!
    private static let robinRepoURL = URL(
        string: "https://github.com/billylo1/Robin"
    )!

    var body: some View {
        NavigationStack {
            List {
                Section("User Interface") {
                    HStack {
                        Text("Text size")
                            .font(.body)
                        Spacer()
                        HStack(spacing: 8) {
                            adjustButton(
                                "A−",
                                enabled: fontScale.canDecrease,
                                accessibilityLabel: "Decrease text size"
                            ) {
                                fontScale.bump(-FontScale.step)
                            }

                            Text(fontScale.percentLabel)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                                .frame(width: Self.valueColumnWidth)
                                .accessibilityLabel("Text size \(fontScale.percentLabel)")

                            adjustButton(
                                "A+",
                                enabled: fontScale.canIncrease,
                                accessibilityLabel: "Increase text size"
                            ) {
                                fontScale.bump(FontScale.step)
                            }
                        }
                    }

                    HStack {
                        Text("Auto-refresh")
                            .font(.body)
                        Spacer()
                        HStack(spacing: 8) {
                            adjustButton(
                                "−",
                                enabled: feedRefresh.canDecrease,
                                accessibilityLabel: "Decrease auto-refresh interval"
                            ) {
                                feedRefresh.bump(-1)
                            }

                            Text(feedRefresh.label)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                                .frame(width: Self.valueColumnWidth)
                                .accessibilityLabel("Auto-refresh \(feedRefresh.label)")

                            adjustButton(
                                "+",
                                enabled: feedRefresh.canIncrease,
                                accessibilityLabel: "Increase auto-refresh interval"
                            ) {
                                feedRefresh.bump(1)
                            }
                        }
                    }
                }

                Section {
                    Picker(
                        "Home Feed",
                        selection: Binding(
                            get: { filterStore.settings.homeFeedMode },
                            set: { mode in
                                guard mode != filterStore.settings.homeFeedMode else { return }
                                filterStore.update { $0.homeFeedMode = mode }
                                chrome.infoPresented = false
                                dismiss()
                            }
                        )
                    ) {
                        ForEach(HomeFeedMode.allCases) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()

                    if filterStore.settings.homeFeedMode == .forYou || !filterStore.settings.hidePageHeader {
                        Picker(
                            "Filter Low-Quality Posts",
                            selection: Binding(
                                get: { filterStore.settings.forYouQualityFilter },
                                set: { mode in
                                    filterStore.update { $0.forYouQualityFilter = mode }
                                }
                            )
                        ) {
                            ForEach(ForYouQualityFilterMode.allCases) { mode in
                                Text(mode.label).tag(mode)
                            }
                        }

                        if filterStore.settings.forYouQualityFilter == .ai {
                            Picker(
                                "AI Filter Strictness",
                                selection: Binding(
                                    get: { filterStore.settings.forYouQualityStrictness },
                                    set: { strictness in
                                        filterStore.update { $0.forYouQualityStrictness = strictness }
                                    }
                                )
                            ) {
                                ForEach(SmartFilterStrictness.allCases) { level in
                                    Text(level.label).tag(level)
                                }
                            }
                        }
                    }
                } header: {
                    Text("Home Feed")
                } footer: {
                    if filterStore.settings.homeFeedMode == .forYou || !filterStore.settings.hidePageHeader {
                        if filterStore.settings.forYouQualityFilter == .ai {
                            Text("\(filterStore.settings.forYouQualityStrictness.summary) Following and followed accounts are never hidden.")
                        } else {
                            Text("Hides likely bots, non-human aggregators, engagement bait, AI slop, useless comments, and misleading or flawed claims on For You and category tabs. Following and followed accounts are never hidden.")
                        }
                    }
                }

                Section {
                    ForEach(factCheckModel.availableModels) { model in
                        let isSelected = model.id == factCheckModel.selectedModel.id
                        Button {
                            factCheckModel.selectModel(id: model.id)
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(model.label)
                                        .font(.body)
                                        .foregroundStyle(.primary)
                                    if let subtitle = model.subtitle, !subtitle.isEmpty {
                                        Text(subtitle)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                if isSelected {
                                    Image(systemName: "checkmark")
                                        .foregroundStyle(.tint)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                } header: {
                    Text("Fact Check Model")
                } footer: {
                    Text("Choose Gemini Decision 2 for fast credibility checks or Gemini 4 Helium for web-grounded detailed fact checking.")
                }

                Section("Filter") {
                    Toggle(
                        "Show Topics Tab",
                        isOn: invertedBinding(\.hidePageHeader)
                    )
                    Toggle(
                        "Show live content",
                        isOn: invertedBinding(\.hideLiveContent)
                    )
                    NavigationLink {
                        LanguageFilterView()
                    } label: {
                        HStack {
                            Text("Languages you read")
                            Spacer()
                            Text(languageSummary)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section("Hide posts containing these keywords") {
                    HStack {
                        TextField("Keyword or phrase", text: $keywordDraft)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .onSubmit { addKeyword() }
                        Button("Add") { addKeyword() }
                    }
                    ForEach(filterStore.settings.hideKeywords, id: \.self) { keyword in
                        HStack {
                            Text(keyword)
                                .font(.body)
                            Spacer()
                            Button(role: .destructive) {
                                filterStore.update { settings in
                                    settings.hideKeywords.removeAll {
                                        $0.caseInsensitiveCompare(keyword) == .orderedSame
                                    }
                                }
                            } label: {
                                Image(systemName: "minus.circle.fill")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Remove \(keyword)")
                        }
                    }
                }

                rssFeedSection

                if AppConfig.showDebugSettings {
                    Section("Performance Benchmark") {
                        let current = chrome.benchmark.latestResult ?? chrome.benchmark.baselineResult
                        let delta = current.deltaVs(baseline: chrome.benchmark.baselineResult)

                        HStack {
                            Text("Initial load")
                                .font(.body)
                            Spacer()
                            Text("\(current.initialLoadMs) ms")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                            if chrome.benchmark.latestResult != nil && chrome.benchmark.baselineResult.initialLoadMs > 0 {
                                let pct = String(format: "%+.1f%%", delta.initialPct)
                                Text("(\(pct))")
                                    .font(.caption)
                                    .foregroundStyle(delta.initialPct <= 5.0 ? .green : .red)
                            }
                        }

                        HStack {
                            Text("Scroll render settle")
                                .font(.body)
                            Spacer()
                            Text("\(current.scrollRenderCompletionMs) ms")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                            if chrome.benchmark.latestResult != nil && chrome.benchmark.baselineResult.scrollRenderCompletionMs > 0 {
                                let pct = String(format: "%+.1f%%", delta.scrollPct)
                                Text("(\(pct))")
                                    .font(.caption)
                                    .foregroundStyle(delta.scrollPct <= 5.0 ? .green : .red)
                            }
                        }

                        HStack {
                            Text("Status")
                                .font(.body)
                            Spacer()
                            Text(delta.isRegressed ? "Regression" : "Optimal")
                                .font(.subheadline)
                                .foregroundStyle(delta.isRegressed ? .red : .green)
                        }

                        HStack {
                            Button {
                                chrome.benchmark.runBenchmark()
                            } label: {
                                if chrome.benchmark.isRunning {
                                    HStack {
                                        ProgressView()
                                            .controlSize(.small)
                                        Text("Running…")
                                    }
                                } else {
                                    Text("Run Benchmark")
                                }
                            }
                            .disabled(chrome.benchmark.isRunning)

                            Spacer()

                            if let latest = chrome.benchmark.latestResult {
                                Button("Set as Baseline") {
                                    chrome.benchmark.setAsBaseline(latest)
                                }
                                .buttonStyle(.borderless)
                                .font(.caption)
                                .disabled(chrome.benchmark.isRunning)
                            }
                        }
                    }

                    Section("Fact Check (Debug Test)") {
                        Button("Test Fact-Check on Sample Tweet") {
                            testFactCheckRequest = FactCheckRequest(
                                text: "NASA's James Webb Space Telescope has confirmed atmospheric water vapor on a rocky exoplanet orbiting in the habitable zone of a nearby red dwarf star.",
                                author: "NASA Space Science @NASAWebb",
                                tweetURL: URL(string: "https://x.com/NASAWebb/status/1880000000000000000"),
                                externalLinks: [URL(string: "https://www.nasa.gov")!]
                            )
                        }
                    }
                }

                Section("Credits") {
                    Text("Feed filters adapted from Minimal Theme for Twitter / X by Typefully (MIT).")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Link("Minimal Theme on Github", destination: Self.minimalTwitterURL)
                        .font(.subheadline)
                }

                Section("About") {
                    Text("Version \(AppConfig.versionName) (\(AppConfig.versionCode))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Link("Robin on GitHub", destination: Self.robinRepoURL)
                        .font(.subheadline)
                }

                Section {
                    Button("Sign out", role: .destructive) {
                        onSignOut()
                        dismiss()
                    }
                }
            }
            .environment(\.defaultMinListRowHeight, Self.rowHeight)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .sheet(item: $testFactCheckRequest) { req in
                FactCheckSheet(
                    request: req,
                    initialModel: factCheckModel.selectedModel,
                    containerSize: containerSize
                )
                .environment(factCheckModel)
            }
            .sheet(isPresented: $showFlipboardConnect) {
                FlipboardConnectSheet()
                    .environment(rssFeed)
            }
            .task {
                await rssFeed.syncStatusIfActive()
            }
            .alert("Create Following RSS Feed?", isPresented: $confirmCreateRss) {
                Button("Create Feed") {
                    Task {
                        await rssFeed.createFeed(
                            filterSettings: filterStore.settings,
                            webView: webView
                        )
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Robin will encrypt and store your X session on its server so any RSS reader can fetch your Following feed even while Robin is closed. You can delete it at any time.")
            }
            .alert("Reset RSS Link?", isPresented: $confirmRotateRss) {
                Button("Reset Link", role: .destructive) {
                    Task {
                        await rssFeed.rotateLink()
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Your current RSS link will stop working immediately and a new private link will be generated.")
            }
            .alert("Delete Following RSS Feed?", isPresented: $confirmDeleteRss) {
                Button("Delete", role: .destructive) {
                    Task {
                        await rssFeed.deleteFeed()
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This permanently deletes your encrypted X session and disables your RSS link.")
            }
            .alert("Disconnect Flipboard Magazine?", isPresented: $confirmDisconnectFlipboard) {
                Button("Disconnect", role: .destructive) {
                    Task {
                        await rssFeed.disconnectFlipboard()
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Robin will stop adding posts to your Flipboard magazine and delete your stored Flipboard session. Your RSS link will keep working.")
            }
        }
        .modifier(WindowScaledSheetSizingModifier(
            containerSize: containerSize,
            isRegularOrMac: ProcessInfo.processInfo.isiOSAppOnMac || horizontalSizeClass == .regular
        ))
    }

    @ViewBuilder
    private var rssFeedSection: some View {
        Section {
            if let feedUrl = rssFeed.feedUrl, rssFeed.isActive {
                HStack {
                    Text("Status")
                    Spacer()
                    if rssFeed.status == "expired" {
                        Text("Session expired")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.orange)
                    } else {
                        Text("Active")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.green)
                    }
                }

                if let fetched = rssFeed.lastFetchedAt {
                    HStack {
                        Text("Last synced")
                        Spacer()
                        Text(fetched, style: .relative)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text(feedUrl)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                        .textSelection(.enabled)

                    HStack(spacing: 12) {
                        Button {
                            UIPasteboard.general.string = feedUrl
                            copiedRssLink = true
                            Task {
                                try? await Task.sleep(for: .seconds(2))
                                copiedRssLink = false
                            }
                        } label: {
                            Label(
                                copiedRssLink ? "Copied" : "Copy Link",
                                systemImage: copiedRssLink ? "checkmark" : "doc.on.doc"
                            )
                            .font(.subheadline)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)

                        if let shareURL = URL(string: feedUrl) {
                            ShareLink(item: shareURL) {
                                Label("Share", systemImage: "square.and.arrow.up")
                                    .font(.subheadline)
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                    }
                }
                .padding(.vertical, 4)

                Toggle(
                    "Include reposts",
                    isOn: Binding(
                        get: { rssFeed.includeReposts },
                        set: { rssFeed.setIncludeReposts($0, filterSettings: filterStore.settings) }
                    )
                )

                Toggle(
                    "Include replies",
                    isOn: Binding(
                        get: { rssFeed.includeReplies },
                        set: { rssFeed.setIncludeReplies($0, filterSettings: filterStore.settings) }
                    )
                )

                if Self.flipboardFeatureEnabled {
                    flipboardRows
                }

                Button {
                    Task {
                        await rssFeed.refreshSession(
                            filterSettings: filterStore.settings,
                            webView: webView
                        )
                    }
                } label: {
                    HStack {
                        Text("Refresh Session")
                        if rssFeed.isBusy {
                            Spacer()
                            ProgressView()
                        }
                    }
                }
                .disabled(rssFeed.isBusy)

                Button("Reset Link") {
                    confirmRotateRss = true
                }
                .disabled(rssFeed.isBusy)

                Button("Delete RSS Feed", role: .destructive) {
                    confirmDeleteRss = true
                }
                .disabled(rssFeed.isBusy)
            } else {
                Button {
                    confirmCreateRss = true
                } label: {
                    HStack {
                        Text("Create RSS Feed")
                        if rssFeed.isBusy {
                            Spacer()
                            ProgressView()
                        }
                    }
                }
                .disabled(rssFeed.isBusy)
            }

            if let error = rssFeed.errorMessage, !error.isEmpty {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        } header: {
            Text("Following RSS Feed")
        } footer: {
            if rssFeed.isActive {
                Text("Paste this private link into any RSS reader — no login or open app required. Your Robin keyword, language, and live-content filters apply automatically. Treat this URL as secret.")
            } else {
                Text("Generate a private RSS 2.0 link for your reverse-chronological Following feed that works in any RSS reader without opening Robin.")
            }
        }
    }

    @ViewBuilder
    private var flipboardRows: some View {
        if let fb = rssFeed.flipboard, fb.enabled {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Label("Flipboard Magazine", systemImage: "magazine")
                        .font(.body)
                    Spacer()
                    if fb.status == "expired" {
                        Label("Reconnect", systemImage: "exclamationmark.triangle.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.orange)
                    } else {
                        Label("Active", systemImage: "checkmark.circle.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.blue)
                    }
                }

                Text(fb.magazineTitle ?? "Connected Magazine")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)

                if let syncedMs = fb.lastSyncedAt, syncedMs > 0 {
                    let syncedDate = Date(timeIntervalSince1970: syncedMs / 1000.0)
                    HStack(spacing: 4) {
                        Text("Last synced")
                        Text(syncedDate, style: .relative)
                        if let total = fb.totalSyncedCount, total > 0 {
                            Text("• \(total) \(total == 1 ? "post" : "posts")")
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }

                HStack(spacing: 10) {
                    Button {
                        Task { await rssFeed.syncFlipboardNow() }
                    } label: {
                        if rssFeed.isFlipboardBusy {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Label("Sync Now", systemImage: "arrow.triangle.2.circlepath")
                                .font(.subheadline)
                        }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(rssFeed.isFlipboardBusy || rssFeed.isBusy)

                    Button(fb.status == "expired" ? "Reconnect" : "Change") {
                        showFlipboardConnect = true
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(rssFeed.isFlipboardBusy || rssFeed.isBusy)

                    Button("Disconnect", role: .destructive) {
                        confirmDisconnectFlipboard = true
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                    .disabled(rssFeed.isFlipboardBusy || rssFeed.isBusy)
                }
                .padding(.top, 2)

                if let notice = rssFeed.flipboardSyncNotice, !notice.isEmpty {
                    Text(notice)
                        .font(.caption)
                        .foregroundStyle(.blue)
                }

                if let fbError = rssFeed.flipboardErrorMessage, !fbError.isEmpty {
                    Text(fbError)
                        .font(.caption)
                        .foregroundStyle(.orange)
                }
            }
            .padding(.vertical, 4)
        } else {
            Button {
                showFlipboardConnect = true
            } label: {
                HStack {
                    Label("Populate a Flipboard Magazine…", systemImage: "magazine")
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .disabled(rssFeed.isBusy || rssFeed.isFlipboardBusy)
        }
    }

    /// Consistent row height across all settings rows.
    private static let rowHeight: CGFloat = 52

    /// Shared so the text-size and auto-refresh steppers sit in the same columns.
    private static let valueColumnWidth: CGFloat = 56

    /// Same chrome for text-size and auto-refresh so a short glyph cannot shrink the control.
    private func adjustButton(
        _ title: String,
        enabled: Bool,
        accessibilityLabel: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .lineLimit(1)
                .frame(width: 32)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .disabled(!enabled)
        .accessibilityLabel(accessibilityLabel)
    }

    private func addKeyword() {
        guard let next = FilterSettings.addingKeyword(
            filterStore.settings.hideKeywords,
            keywordDraft
        ) else { return }
        filterStore.update { $0.hideKeywords = next }
        keywordDraft = ""
    }

    /// Settings that store a “hide” flag but show a “Show …” toggle in the UI.
    private func invertedBinding(_ keyPath: WritableKeyPath<FilterSettings, Bool>) -> Binding<Bool> {
        Binding(
            get: { !filterStore.settings[keyPath: keyPath] },
            set: { newValue in
                filterStore.update { $0[keyPath: keyPath] = !newValue }
            }
        )
    }

    private var languageSummary: String {
        let langs = filterStore.settings.allowedLanguages
        if langs.isEmpty {
            return "All"
        }
        let names: [String] = langs.map { code in
            switch code {
            case "en": "English"
            case "zh": "Chinese"
            case "ja": "Japanese"
            case "es": "Spanish"
            case "ko": "Korean"
            case "fr": "French"
            case "de": "German"
            case "pt": "Portuguese"
            case "ar": "Arabic"
            case "ru": "Russian"
            default: code.uppercased()
            }
        }
        if names.count <= 2 {
            return names.joined(separator: ", ")
        }
        return "\(names.prefix(2).joined(separator: ", ")) +\(names.count - 2)"
    }
}

struct LanguageFilterView: View {
    @Environment(FilterSettingsStore.self) private var filterStore
    @State private var customCodeDraft = ""

    struct LanguageOption: Identifiable {
        let code: String
        let name: String
        var id: String { code }
    }

    private static let supportedLanguages: [LanguageOption] = [
        LanguageOption(code: "en", name: "English"),
        LanguageOption(code: "zh", name: "Chinese (中文)"),
        LanguageOption(code: "ja", name: "Japanese (日本語)"),
        LanguageOption(code: "es", name: "Spanish (Español)"),
        LanguageOption(code: "ko", name: "Korean (한국어)"),
        LanguageOption(code: "fr", name: "French (Français)"),
        LanguageOption(code: "de", name: "German (Deutsch)"),
        LanguageOption(code: "pt", name: "Portuguese (Português)"),
        LanguageOption(code: "ar", name: "Arabic (العربية)"),
        LanguageOption(code: "ru", name: "Russian (Русский)"),
        LanguageOption(code: "it", name: "Italian (Italiano)"),
        LanguageOption(code: "hi", name: "Hindi (हिन्दी)"),
        LanguageOption(code: "id", name: "Indonesian (Bahasa Indonesia)"),
        LanguageOption(code: "tr", name: "Turkish (Türkçe)"),
        LanguageOption(code: "nl", name: "Dutch (Nederlands)"),
        LanguageOption(code: "pl", name: "Polish (Polski)"),
        LanguageOption(code: "th", name: "Thai (ไทย)"),
        LanguageOption(code: "vi", name: "Vietnamese (Tiếng Việt)"),
        LanguageOption(code: "uk", name: "Ukrainian (Українська)"),
        LanguageOption(code: "tl", name: "Filipino (Tagalog)")
    ]

    var body: some View {
        List {
            Section {
                Button {
                    filterStore.update { $0.allowedLanguages = [] }
                } label: {
                    HStack {
                        Text("All languages (no filtering)")
                            .foregroundStyle(.primary)
                        Spacer()
                        if filterStore.settings.allowedLanguages.isEmpty {
                            Image(systemName: "checkmark")
                                .foregroundStyle(.tint)
                        }
                    }
                }
            } footer: {
                Text("When no languages are selected, posts in all languages are shown.")
            }

            Section("Languages you read") {
                ForEach(Self.supportedLanguages) { lang in
                    let isSelected = filterStore.settings.allowedLanguages.contains(lang.code)
                    Button {
                        filterStore.update { settings in
                            if isSelected {
                                settings.allowedLanguages.removeAll { $0 == lang.code }
                            } else {
                                settings.allowedLanguages.append(lang.code)
                            }
                        }
                    } label: {
                        HStack {
                            Text(lang.name)
                                .foregroundStyle(.primary)
                            Spacer()
                            if isSelected {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(.tint)
                            }
                        }
                    }
                }
            }

            Section("Other language code (ISO 639-1)") {
                HStack {
                    TextField("e.g. sv, he, el", text: $customCodeDraft)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("Add") {
                        let trimmed = customCodeDraft.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                        guard !trimmed.isEmpty else { return }
                        filterStore.update { settings in
                            if !settings.allowedLanguages.contains(trimmed) {
                                settings.allowedLanguages.append(trimmed)
                            }
                        }
                        customCodeDraft = ""
                    }
                }
                ForEach(customSelectedLanguages, id: \.self) { code in
                    HStack {
                        Text(code)
                        Spacer()
                        Button(role: .destructive) {
                            filterStore.update { settings in
                                settings.allowedLanguages.removeAll { $0 == code }
                            }
                        } label: {
                            Image(systemName: "minus.circle.fill")
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
        }
        .navigationTitle("Languages")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var customSelectedLanguages: [String] {
        let predefined = Set(Self.supportedLanguages.map(\.code))
        return filterStore.settings.allowedLanguages.filter { !predefined.contains($0) }
    }
}
