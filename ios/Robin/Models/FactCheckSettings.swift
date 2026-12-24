import FirebaseCore
import FirebaseRemoteConfig
import Foundation
import OSLog

/// Thinking effort cap for fact-checking models. Intentionally omits `high`/`xhigh`
/// to keep latency and thinking-token spend low.
enum FactCheckThinkingLevel: String, Codable, Hashable, Sendable {
    case none
    case minimal
    case low
    case medium

    init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self)) ?? ""
        self = Self.normalize(raw)
    }

    static func normalize(_ raw: String?) -> FactCheckThinkingLevel {
        switch raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "none", "off":
            return .none
        case "minimal":
            return .minimal
        case "medium":
            return .medium
        default:
            return .low
        }
    }
}

struct FactCheckModelOption: Identifiable, Hashable, Codable, Sendable {
    var id: String
    var label: String
    var subtitle: String?
    var thinkingLevel: FactCheckThinkingLevel

    var isDecisionModel: Bool {
        FactCheckModelCatalog.isDecisionModelId(id)
    }

    init(
        id: String,
        label: String,
        subtitle: String? = nil,
        thinkingLevel: FactCheckThinkingLevel = .low
    ) {
        self.id = id
        self.label = label
        self.subtitle = subtitle
        self.thinkingLevel = thinkingLevel
    }
}

/// Curated catalog of low-cost Gemini models for fact-checking.
/// Loaded from Firebase Remote Config (`fact_check_models`) so new low-cost models
/// appear without app updates, while a client-side guard blocks expensive tiers.
struct FactCheckModelCatalog: Equatable, Sendable {
    static let remoteConfigKey = "fact_check_models"

    static let defaultModels: [FactCheckModelOption] = [
        FactCheckModelOption(
            id: "gemini-decision-2",
            label: "Gemini Decision 2",
            subtitle: "Fast check",
            thinkingLevel: .none
        ),
        FactCheckModelOption(
            id: "gemini-4-helium",
            label: "Gemini 4 Helium",
            subtitle: "Detailed fact check",
            thinkingLevel: .low
        ),
    ]

    static let defaultModelId = "gemini-decision-2"
    static let defaultModel: FactCheckModelOption = defaultModels[0]
    static let defaultCatalog = FactCheckModelCatalog(
        models: defaultModels,
        defaultModelId: defaultModelId
    )

    static let defaultJSON: String = {
        struct Payload: Encodable {
            let defaultModelId: String
            let models: [FactCheckModelOption]
        }
        let encoder = JSONEncoder()
        let payload = Payload(defaultModelId: defaultModelId, models: defaultModels)
        guard let data = try? encoder.encode(payload),
              let json = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return json
    }()

    /// Substrings/tokens identifying expensive frontier tiers or non-text models
    /// that must never be exposed to end users even if added to Remote Config.
    private static let blockedModelTokens: [String] = [
        "carbon",
        "argon",
        "ultra",
        "pro",
        "deep-research",
        "max",
        "veo",
        "imagen",
        "lyria",
        "robotics",
        "tts",
        "live",
        "embedding",
        "image",
        "genie",
        "decision",
    ]

    let models: [FactCheckModelOption]
    let defaultModelId: String

    var defaultOption: FactCheckModelOption {
        models.first(where: { $0.id == defaultModelId }) ?? models[0]
    }

    func resolve(selectedId: String?) -> FactCheckModelOption {
        if let selectedId,
           let match = models.first(where: { $0.id == selectedId }) {
            return match
        }
        return defaultOption
    }

    /// Returns true for valid Gemini Decisions API model identifiers (`gemini-decision-*`).
    static func isDecisionModelId(_ rawId: String) -> Bool {
        let id = rawId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard id.range(of: #"^gemini-decision-[a-z0-9][a-z0-9._-]{0,47}$"#, options: .regularExpression) != nil else {
            return false
        }
        return true
    }

    /// Returns true for any model allowed in the fact-check picker (Decisions API or low-cost text).
    static func isAllowedFactCheckModelId(_ rawId: String) -> Bool {
        isDecisionModelId(rawId) || isAllowedLowCostModelId(rawId)
    }

    /// Returns true only for valid, low-cost Gemini text model identifiers.
    static func isAllowedLowCostModelId(_ rawId: String) -> Bool {
        let id = rawId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard id.hasPrefix("gemini-"), id.count <= 64 else { return false }
        let allowedChars = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789.-_")
        guard id.unicodeScalars.allSatisfy({ allowedChars.contains($0) }) else { return false }

        let tokens = id.split { $0 == "-" || $0 == "_" || $0 == "." }.map(String.init)
        for blocked in blockedModelTokens {
            if blocked.contains("-") {
                if id.contains(blocked) { return false }
            } else if tokens.contains(blocked) {
                return false
            }
        }
        return true
    }

    private struct RawCatalog: Decodable {
        var defaultModelId: String?
        var models: [RawModel]?
    }

    private struct RawModel: Decodable {
        var id: String?
        var label: String?
        var subtitle: String?
        var thinkingLevel: String?
    }

    static func parse(jsonString: String) -> FactCheckModelCatalog {
        let trimmed = jsonString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let data = trimmed.data(using: .utf8),
              let raw = try? JSONDecoder().decode(RawCatalog.self, from: data),
              let rawModels = raw.models else {
            return defaultCatalog
        }

        var seen = Set<String>()
        var valid: [FactCheckModelOption] = []

        for entry in rawModels {
            guard let rawId = entry.id?.trimmingCharacters(in: .whitespacesAndNewlines),
                  isAllowedFactCheckModelId(rawId) else {
                continue
            }
            let normalizedId = rawId.lowercased()
            guard seen.insert(normalizedId).inserted else { continue }

            let label = entry.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !label.isEmpty else { continue }

            let subtitle = entry.subtitle?.trimmingCharacters(in: .whitespacesAndNewlines)
            valid.append(
                FactCheckModelOption(
                    id: normalizedId,
                    label: label,
                    subtitle: (subtitle?.isEmpty == false) ? subtitle : nil,
                    thinkingLevel: FactCheckThinkingLevel.normalize(entry.thinkingLevel)
                )
            )
        }

        guard !valid.isEmpty else { return defaultCatalog }

        let requestedDefault = raw.defaultModelId?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        let resolvedDefaultId: String
        if let requestedDefault, valid.contains(where: { $0.id == requestedDefault }) {
            resolvedDefaultId = requestedDefault
        } else {
            resolvedDefaultId = valid[0].id
        }

        return FactCheckModelCatalog(models: valid, defaultModelId: resolvedDefaultId)
    }
}

@Observable
@MainActor
final class FactCheckModelStore {
    private static let storageKey = "robin:factCheckModelId"
    private let log = Logger(subsystem: "org.evergreenlabs.robin", category: "FactCheckModels")

    private(set) var catalog: FactCheckModelCatalog = .defaultCatalog
    var selectedModelId: String {
        didSet {
            UserDefaults.standard.set(selectedModelId, forKey: Self.storageKey)
        }
    }

    private var hasStartedRemoteSync = false
    private var configUpdateRegistration: ConfigUpdateListenerRegistration?

    var availableModels: [FactCheckModelOption] { catalog.models }

    var selectedModel: FactCheckModelOption {
        catalog.resolve(selectedId: selectedModelId)
    }

    init() {
        let stored = UserDefaults.standard.string(forKey: Self.storageKey)
        selectedModelId = stored ?? FactCheckModelCatalog.defaultModelId
    }

    func selectModel(id: String) {
        let resolved = catalog.resolve(selectedId: id)
        selectedModelId = resolved.id
    }

    /// Configures Firebase Remote Config defaults, loads any previously activated catalog,
    /// fetches updates in the background, and listens for live updates.
    func startRemoteConfigSync() {
        guard !hasStartedRemoteSync else { return }
        guard FirebaseApp.app() != nil else {
            log.warning("FirebaseApp not configured; using bundled fact-check model defaults")
            return
        }
        hasStartedRemoteSync = true

        let remoteConfig = RemoteConfig.remoteConfig()
        let settings = RemoteConfigSettings()
        #if DEBUG
        settings.minimumFetchInterval = 60
        #else
        settings.minimumFetchInterval = 3600
        #endif
        remoteConfig.configSettings = settings
        remoteConfig.setDefaults([
            FactCheckModelCatalog.remoteConfigKey: FactCheckModelCatalog.defaultJSON as NSObject,
            XFilterBundleStore.remoteConfigKey: "" as NSObject,
        ])

        applyRemoteConfig(remoteConfig)

        Task { [weak self] in
            do {
                let status = try await remoteConfig.fetchAndActivate()
                guard let self else { return }
                if status == .successFetchedFromRemote || status == .successUsingPreFetchedData {
                    self.applyRemoteConfig(remoteConfig)
                }
            } catch {
                self?.log.debug("Remote Config fetch skipped/failed: \(error.localizedDescription)")
            }
        }

        configUpdateRegistration = remoteConfig.addOnConfigUpdateListener { [weak self] update, error in
            if let error {
                self?.log.debug("Remote Config realtime listener error: \(error.localizedDescription)")
                return
            }
            guard let update,
                  update.updatedKeys.contains(FactCheckModelCatalog.remoteConfigKey)
                  || update.updatedKeys.contains(XFilterBundleStore.remoteConfigKey)
            else {
                return
            }
            remoteConfig.activate { _, activateError in
                if let activateError {
                    self?.log.debug("Remote Config activate failed: \(activateError.localizedDescription)")
                    return
                }
                Task { @MainActor [weak self] in
                    self?.applyRemoteConfig(remoteConfig)
                }
            }
        }
    }

    private func applyRemoteConfig(_ remoteConfig: RemoteConfig) {
        let jsonString = remoteConfig.configValue(forKey: FactCheckModelCatalog.remoteConfigKey).stringValue
        let parsed = FactCheckModelCatalog.parse(jsonString: jsonString)
        catalog = parsed
        let resolved = parsed.resolve(selectedId: selectedModelId)
        if resolved.id != selectedModelId {
            selectedModelId = resolved.id
        }
        let bundleManifestJSON = remoteConfig.configValue(forKey: XFilterBundleStore.remoteConfigKey).stringValue
        XFilterBundleStore.shared.handleRemoteConfigManifest(bundleManifestJSON)
    }
}
