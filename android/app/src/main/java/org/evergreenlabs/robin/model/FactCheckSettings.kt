package org.evergreenlabs.robin.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Thinking effort cap for fact-checking models. Intentionally omits `high`/`xhigh`
 * to keep latency and thinking-token spend low.
 */
@Serializable
enum class FactCheckThinkingLevel {
    NONE,
    MINIMAL,
    LOW,
    MEDIUM,
    ;

    companion object {
        fun normalize(raw: String?): FactCheckThinkingLevel =
            when (raw?.trim()?.lowercase()) {
                "none", "off" -> NONE
                "minimal" -> MINIMAL
                "medium" -> MEDIUM
                else -> LOW
            }
    }
}

@Serializable
data class FactCheckModelOption(
    val id: String,
    val label: String,
    val subtitle: String? = null,
    val thinkingLevel: FactCheckThinkingLevel = FactCheckThinkingLevel.LOW,
)

/**
 * Curated catalog of low-cost Gemini models for fact-checking.
 * Loaded from Firebase Remote Config (`fact_check_models`) so new low-cost models
 * appear without app updates, while a client-side guard blocks expensive tiers.
 */
data class FactCheckModelCatalog(
    val models: List<FactCheckModelOption>,
    val defaultModelId: String,
) {
    val defaultOption: FactCheckModelOption
        get() = models.firstOrNull { it.id == defaultModelId } ?: models.first()

    fun resolve(selectedId: String?): FactCheckModelOption {
        if (!selectedId.isNullOrBlank()) {
            val match = models.firstOrNull { it.id == selectedId }
            if (match != null) return match
        }
        return defaultOption
    }

    @Serializable
    private data class RawCatalog(
        val defaultModelId: String? = null,
        val models: List<RawModel>? = null,
    )

    @Serializable
    private data class RawModel(
        val id: String? = null,
        val label: String? = null,
        val subtitle: String? = null,
        val thinkingLevel: String? = null,
    )

    @Serializable
    private data class DefaultPayload(
        val defaultModelId: String,
        val models: List<DefaultPayloadModel>,
    )

    @Serializable
    private data class DefaultPayloadModel(
        val id: String,
        val label: String,
        val subtitle: String? = null,
        val thinkingLevel: String,
    )

    companion object {
        const val REMOTE_CONFIG_KEY = "fact_check_models"
        const val DEFAULT_MODEL_ID = "gemini-4-hydrogen"

        val DEFAULT_MODELS: List<FactCheckModelOption> = listOf(
            FactCheckModelOption(
                id = "gemini-4-hydrogen",
                label = "Gemini 4 Hydrogen",
                subtitle = "Fast, lowest cost",
                thinkingLevel = FactCheckThinkingLevel.LOW,
            ),
            FactCheckModelOption(
                id = "gemini-4-neon",
                label = "Gemini 4 Neon",
                subtitle = "Deeper analysis",
                thinkingLevel = FactCheckThinkingLevel.LOW,
            ),
        )

        val DEFAULT_MODEL: FactCheckModelOption = DEFAULT_MODELS.first()
        val DEFAULT_CATALOG = FactCheckModelCatalog(
            models = DEFAULT_MODELS,
            defaultModelId = DEFAULT_MODEL_ID,
        )

        private val json = Json {
            ignoreUnknownKeys = true
            isLenient = true
        }

        val DEFAULT_JSON: String by lazy {
            json.encodeToString(
                DefaultPayload(
                    defaultModelId = DEFAULT_MODEL_ID,
                    models = DEFAULT_MODELS.map { m ->
                        DefaultPayloadModel(
                            id = m.id,
                            label = m.label,
                            subtitle = m.subtitle,
                            thinkingLevel = m.thinkingLevel.name.lowercase(),
                        )
                    },
                ),
            )
        }

        private val VALID_ID_REGEX = Regex("^[a-z0-9][a-z0-9._-]{0,63}$")

        /**
         * Substrings/tokens identifying expensive frontier tiers or non-text models
         * that must never be exposed to end users even if added to Remote Config.
         */
        private val BLOCKED_MODEL_TOKENS = listOf(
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
        )

        /** Returns true only for valid, low-cost Gemini text model identifiers. */
        fun isAllowedLowCostModelId(rawId: String): Boolean {
            val id = rawId.trim().lowercase()
            if (!id.startsWith("gemini-") || !VALID_ID_REGEX.matches(id)) return false
            val tokens = id.split('-', '_', '.')
            for (blocked in BLOCKED_MODEL_TOKENS) {
                if (blocked.contains('-')) {
                    if (id.contains(blocked)) return false
                } else if (tokens.contains(blocked)) {
                    return false
                }
            }
            return true
        }

        fun parse(jsonString: String): FactCheckModelCatalog {
            val trimmed = jsonString.trim()
            if (trimmed.isEmpty()) return DEFAULT_CATALOG
            val raw = runCatching { json.decodeFromString<RawCatalog>(trimmed) }.getOrNull()
                ?: return DEFAULT_CATALOG
            val rawModels = raw.models ?: return DEFAULT_CATALOG

            val seen = HashSet<String>()
            val valid = mutableListOf<FactCheckModelOption>()
            for (entry in rawModels) {
                val rawId = entry.id?.trim() ?: continue
                if (!isAllowedLowCostModelId(rawId)) continue
                val normalizedId = rawId.lowercase()
                if (!seen.add(normalizedId)) continue

                val label = entry.label?.trim().orEmpty()
                if (label.isEmpty()) continue

                val subtitle = entry.subtitle?.trim()?.takeIf { it.isNotEmpty() }
                valid.add(
                    FactCheckModelOption(
                        id = normalizedId,
                        label = label,
                        subtitle = subtitle,
                        thinkingLevel = FactCheckThinkingLevel.normalize(entry.thinkingLevel),
                    ),
                )
            }

            if (valid.isEmpty()) return DEFAULT_CATALOG

            val requestedDefault = raw.defaultModelId?.trim()?.lowercase()
            val resolvedDefault = if (requestedDefault != null && valid.any { it.id == requestedDefault }) {
                requestedDefault
            } else {
                valid.first().id
            }

            return FactCheckModelCatalog(
                models = valid,
                defaultModelId = resolvedDefault,
            )
        }
    }
}
