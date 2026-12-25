import Foundation

/// Home feed mode for Settings (maps to `forceFollowing`, `hideForYouTab`, `preferLatest`).
enum HomeFeedMode: String, CaseIterable, Identifiable, Sendable {
    case followingByTime
    case followingPopular
    case forYou

    var id: String { rawValue }

    var label: String {
        switch self {
        case .followingByTime: "Following (by time)"
        case .followingPopular: "Following (popular)"
        case .forYou: "For You"
        }
    }
}

/// Quality filter mode for the algorithmic "For You" feed.
enum ForYouQualityFilterMode: String, CaseIterable, Identifiable, Sendable {
    case off
    case local
    case ai

    var id: String { rawValue }

    var label: String {
        switch self {
        case .off: "Off"
        case .local: "Fast (Local)"
        case .ai: "Smart (AI)"
        }
    }
}

/// Strictness level for the Smart (AI) quality filter.
enum SmartFilterStrictness: String, CaseIterable, Identifiable, Sendable {
    case relaxed
    case balanced
    case strict

    var id: String { rawValue }

    var label: String {
        switch self {
        case .relaxed: "Relaxed"
        case .balanced: "Balanced"
        case .strict: "Strict"
        }
    }

    var summary: String {
        switch self {
        case .relaxed: "Hides only obvious bots, spam, and blatant bait."
        case .balanced: "Hides clear slop, bait, and useless comments while keeping grounded commentary."
        case .strict: "Aggressively filters fluff, generic summaries, weak arguments, and borderline slop."
        }
    }
}

/// Defaults for the injected x-filter core (no chrome.storage).
/// Host serializes these onto `window.__ROBIN_SETTINGS__` before filter-core.js.
struct FilterSettings: Equatable, Sendable {
    /// When true, stick to Following and hide For You. When false, stick to For You.
    var forceFollowing: Bool = true
    var hideForYouTab: Bool = true
    var hidePromoted: Bool = true
    var preferLatest: Bool = true
    var hideWhoToFollow: Bool = true
    /// Hide live / Spaces / broadcast promo rows in the Following feed.
    var hideLiveContent: Bool = true
    var hideOpenAppNags: Bool = true
    /// Hide home category tabs (default true). X avatar / logo / Subscribe are always hidden on home; native bar replaces them.
    var hidePageHeader: Bool = true
    /// Whole-word or phrase hides. Empty hides nothing. `cat` does not match `category`.
    var hideKeywords: [String] = []
    /// Allowed post languages (e.g. ["en", "zh"]). Empty allows all languages.
    var allowedLanguages: [String] = []
    /// Hide non-human / aggregator / engagement-bait / useless posts on For You.
    var forYouQualityFilter: ForYouQualityFilterMode = .ai
    /// How aggressively Smart (AI) filters slop and low-value posts.
    var forYouQualityStrictness: SmartFilterStrictness = .balanced

    static let keywordMaxCount = 40
    static let keywordMaxLength = 80

    static let `default` = FilterSettings()

    /// Lowercase, trim, dedupe language codes (e.g. "en", "zh").
    static func normalizedLanguages(_ raw: [String]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for item in raw {
            let code = item.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !code.isEmpty, !seen.contains(code) else { continue }
            seen.insert(code)
            out.append(code)
        }
        return out
    }

    /// Trim, collapse whitespace, drop blanks and over-long phrases, dedupe ignoring case.
    static func normalizedKeywords(_ raw: [String]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for item in raw {
            if out.count >= keywordMaxCount { break }
            let phrase = item.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            if phrase.isEmpty || phrase.count > keywordMaxLength { continue }
            let key = phrase.lowercased()
            if seen.contains(key) { continue }
            seen.insert(key)
            out.append(phrase)
        }
        return out
    }

    /// Nil when the phrase is blank, too long, a duplicate, or the list is full.
    static func addingKeyword(_ existing: [String], _ addition: String) -> [String]? {
        let phrase = addition.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if phrase.isEmpty || phrase.count > keywordMaxLength { return nil }
        if existing.count >= keywordMaxCount { return nil }
        if existing.contains(where: { $0.caseInsensitiveCompare(phrase) == .orderedSame }) {
            return nil
        }
        return existing + [phrase]
    }

    /// True when Following should default to Popular (ranked) order.
    var preferPopular: Bool {
        forceFollowing && !preferLatest
    }

    /// Home feed mode for Settings UI (default: Following by time).
    var homeFeedMode: HomeFeedMode {
        get {
            if !forceFollowing { return .forYou }
            return preferLatest ? .followingByTime : .followingPopular
        }
        set {
            switch newValue {
            case .followingByTime:
                forceFollowing = true
                hideForYouTab = true
                preferLatest = true
            case .followingPopular:
                forceFollowing = true
                hideForYouTab = true
                preferLatest = false
            case .forYou:
                forceFollowing = false
                hideForYouTab = false
                preferLatest = false
            }
        }
    }

    /// JSON object literal for embedding in injected JavaScript.
    func toJSONObjectLiteral(fontScale: Double = 1) -> String {
        let keywords = hideKeywords.map(Self.jsonStringLiteral).joined(separator: ",")
        let languages = allowedLanguages.map(Self.jsonStringLiteral).joined(separator: ",")
        return """
        {"forceFollowing":\(forceFollowing),"hideForYouTab":\(hideForYouTab),"hidePromoted":\(hidePromoted),"preferLatest":\(preferLatest),"preferPopular":\(preferPopular),"hideWhoToFollow":\(hideWhoToFollow),"hideLiveContent":\(hideLiveContent),"hideOpenAppNags":\(hideOpenAppNags),"hidePageHeader":\(hidePageHeader),"hideKeywords":[\(keywords)],"allowedLanguages":[\(languages)],"forYouQualityFilter":"\(forYouQualityFilter.rawValue)","forYouQualityStrictness":"\(forYouQualityStrictness.rawValue)","fontScale":\(fontScale)}
        """
    }

    /// JS string literal. U+2028/U+2029 are line terminators in JavaScript source.
    private static func jsonStringLiteral(_ raw: String) -> String {
        var out = "\""
        for scalar in raw.unicodeScalars {
            switch scalar {
            case "\\":
                out += "\\\\"
            case "\"":
                out += "\\\""
            case "\n":
                out += "\\n"
            case "\r":
                out += "\\r"
            case "\t":
                out += "\\t"
            case "\u{2028}":
                out += "\\u2028"
            case "\u{2029}":
                out += "\\u2029"
            default:
                if scalar.value < 0x20 {
                    out += String(format: "\\u%04x", scalar.value)
                } else {
                    out.unicodeScalars.append(scalar)
                }
            }
        }
        out += "\""
        return out
    }
}
