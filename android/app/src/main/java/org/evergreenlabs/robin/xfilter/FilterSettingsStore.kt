package org.evergreenlabs.robin.xfilter

import android.content.Context
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import org.json.JSONArray
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.filterSettingsDataStore by preferencesDataStore(name = "x_filter_settings")

/**
 * Persists filter toggles for WebView inject (replaces chrome.storage).
 */
class FilterSettingsStore(private val context: Context) {
    private object Keys {
        val forceFollowing = booleanPreferencesKey("forceFollowing")
        val hideForYouTab = booleanPreferencesKey("hideForYouTab")
        val hidePromoted = booleanPreferencesKey("hidePromoted")
        val preferLatest = booleanPreferencesKey("preferLatest")
        val hideWhoToFollow = booleanPreferencesKey("hideWhoToFollow")
        val hideLiveContent = booleanPreferencesKey("hideLiveContent")
        val hideOpenAppNags = booleanPreferencesKey("hideOpenAppNags")
        val hidePageHeader = booleanPreferencesKey("hidePageHeader")
        val hideKeywords = stringPreferencesKey("hideKeywords")
        val allowedLanguages = stringPreferencesKey("allowedLanguages")
        val forYouQualityFilter = stringPreferencesKey("forYouQualityFilter")
        val forYouQualityStrictness = stringPreferencesKey("forYouQualityStrictness")
    }

    val settings: Flow<FilterSettings> = context.filterSettingsDataStore.data.map { prefs ->
        prefs.toFilterSettings()
    }

    suspend fun update(transform: (FilterSettings) -> FilterSettings) {
        context.filterSettingsDataStore.edit { prefs ->
            val next = transform(prefs.toFilterSettings())
            prefs[Keys.forceFollowing] = next.forceFollowing
            prefs[Keys.hideForYouTab] = next.hideForYouTab
            prefs[Keys.hidePromoted] = next.hidePromoted
            prefs[Keys.preferLatest] = next.preferLatest
            prefs[Keys.hideWhoToFollow] = next.hideWhoToFollow
            prefs[Keys.hideLiveContent] = next.hideLiveContent
            prefs[Keys.hideOpenAppNags] = next.hideOpenAppNags
            prefs[Keys.hidePageHeader] = next.hidePageHeader
            prefs[Keys.hideKeywords] = JSONArray(next.hideKeywords).toString()
            prefs[Keys.allowedLanguages] = JSONArray(next.allowedLanguages).toString()
            prefs[Keys.forYouQualityFilter] = next.forYouQualityFilter.wireValue
            prefs[Keys.forYouQualityStrictness] = next.forYouQualityStrictness.wireValue
            prefs.remove(booleanPreferencesKey("hideComposeButton"))
        }
    }

    private fun Preferences.toFilterSettings(): FilterSettings {
        val d = FilterSettings.Default
        return FilterSettings(
            forceFollowing = this[Keys.forceFollowing] ?: d.forceFollowing,
            hideForYouTab = this[Keys.hideForYouTab] ?: d.hideForYouTab,
            hidePromoted = this[Keys.hidePromoted] ?: d.hidePromoted,
            preferLatest = this[Keys.preferLatest] ?: d.preferLatest,
            hideWhoToFollow = this[Keys.hideWhoToFollow] ?: d.hideWhoToFollow,
            hideLiveContent = this[Keys.hideLiveContent] ?: d.hideLiveContent,
            hideOpenAppNags = this[Keys.hideOpenAppNags] ?: d.hideOpenAppNags,
            hidePageHeader = this[Keys.hidePageHeader] ?: d.hidePageHeader,
            hideKeywords = FilterSettings.normalizedKeywords(decodeStringArray(this[Keys.hideKeywords])),
            allowedLanguages = FilterSettings.normalizedLanguages(decodeStringArray(this[Keys.allowedLanguages])),
            forYouQualityFilter = ForYouQualityFilterMode.fromWireValue(this[Keys.forYouQualityFilter]),
            forYouQualityStrictness = SmartFilterStrictness.fromWireValue(this[Keys.forYouQualityStrictness]),
        )
    }

    private fun decodeStringArray(raw: String?): List<String> {
        if (raw.isNullOrBlank()) return emptyList()
        return try {
            val arr = JSONArray(raw)
            buildList {
                for (i in 0 until arr.length()) {
                    val str = arr.optString(i)
                    if (str.isNotEmpty()) add(str)
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }
}
