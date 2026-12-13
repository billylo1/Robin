package org.evergreenlabs.robin.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FactCheckModelCatalogTest {

    @Test
    fun defaultCatalogContainsHydrogenAndNeonWithHydrogenDefault() {
        val catalog = FactCheckModelCatalog.DEFAULT_CATALOG
        assertEquals("gemini-4-hydrogen", catalog.defaultModelId)
        assertEquals(listOf("gemini-4-hydrogen", "gemini-4-neon"), catalog.models.map { it.id })
        assertEquals("gemini-4-hydrogen", catalog.defaultOption.id)
    }

    @Test
    fun allowsLowCostAndFutureModels() {
        assertTrue(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-4-hydrogen"))
        assertTrue(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-4-neon"))
        assertTrue(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-4.5-hydrogen"))
        assertTrue(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-5-neon"))
        assertTrue(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-5-flash"))
        assertTrue(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-5-flash-lite"))
    }

    @Test
    fun blocksExpensiveAndNonTextModels() {
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-4-carbon"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-4-argon"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-3.5-pro"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-4-ultra"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-deep-research"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("veo-3"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("imagen-4"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("gpt-5"))
        assertFalse(FactCheckModelCatalog.isAllowedLowCostModelId("gemini-4-hydrogen/evil"))
    }

    @Test
    fun parseFiltersOutExpensiveModelsAndAllowsFutureLowCostModels() {
        val remoteJson = """
            {
              "defaultModelId": "gemini-4-carbon",
              "models": [
                {"id": "gemini-4-carbon", "label": "Gemini 4 Carbon", "thinkingLevel": "high"},
                {"id": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen", "subtitle": "Fast", "thinkingLevel": "low"},
                {"id": "gemini-4-neon", "label": "Gemini 4 Neon", "subtitle": "Balanced", "thinkingLevel": "low"},
                {"id": "gemini-5-helium", "label": "Gemini 5 Helium", "subtitle": "Future low-cost", "thinkingLevel": "minimal"}
              ]
            }
        """.trimIndent()

        val catalog = FactCheckModelCatalog.parse(remoteJson)
        assertEquals(
            listOf("gemini-4-hydrogen", "gemini-4-neon", "gemini-5-helium"),
            catalog.models.map { it.id },
        )
        // Blocked default falls back to first allowed model.
        assertEquals("gemini-4-hydrogen", catalog.defaultModelId)
        assertEquals(FactCheckThinkingLevel.MINIMAL, catalog.models[2].thinkingLevel)
    }

    @Test
    fun parseFallsBackToDefaultCatalogWhenAllModelsBlockedOrInvalid() {
        val allBlocked = """
            {
              "defaultModelId": "gemini-4-carbon",
              "models": [
                {"id": "gemini-4-carbon", "label": "Carbon"},
                {"id": "gemini-4-argon", "label": "Argon"}
              ]
            }
        """.trimIndent()
        assertEquals(FactCheckModelCatalog.DEFAULT_CATALOG, FactCheckModelCatalog.parse(allBlocked))
        assertEquals(FactCheckModelCatalog.DEFAULT_CATALOG, FactCheckModelCatalog.parse("not json"))
        assertEquals(FactCheckModelCatalog.DEFAULT_CATALOG, FactCheckModelCatalog.parse(""))
    }

    @Test
    fun resolveFallsBackToDefaultWhenSelectedModelRetired() {
        val catalog = FactCheckModelCatalog.DEFAULT_CATALOG
        assertEquals("gemini-4-neon", catalog.resolve("gemini-4-neon").id)
        assertEquals("gemini-4-hydrogen", catalog.resolve("gemini-3.8-flash").id)
        assertEquals("gemini-4-hydrogen", catalog.resolve(null).id)
    }
}
