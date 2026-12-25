package org.evergreenlabs.robin.services

import android.content.Context
import android.webkit.WebView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.evergreenlabs.robin.Analytics
import org.evergreenlabs.robin.firebase.FlipboardMagazinesResponse
import org.evergreenlabs.robin.firebase.FlipboardSummary
import org.evergreenlabs.robin.firebase.RssCredentialVault
import org.evergreenlabs.robin.firebase.RssFeedFiltersPayload
import org.evergreenlabs.robin.firebase.RssFeedService
import org.evergreenlabs.robin.firebase.RssStoredCredentials
import org.evergreenlabs.robin.xfilter.FilterSettings

data class RssFeedUiState(
    val feedUrl: String? = null,
    val status: String = "active",
    val lastFetchedAtMs: Long? = null,
    val itemCount: Int? = null,
    val includeReposts: Boolean = true,
    val includeReplies: Boolean = true,
    val isBusy: Boolean = false,
    val errorMessage: String? = null,
    val flipboard: FlipboardSummary? = null,
    val isFlipboardBusy: Boolean = false,
    val flipboardErrorMessage: String? = null,
    val flipboardSyncNotice: String? = null,
) {
    val isActive: Boolean get() = !feedUrl.isNullOrBlank()
}

class RssFeedStore(context: Context) {
    companion object {
        private const val PREFS_NAME = "robin_rss_state_v1"
        private const val KEY_FEED_URL = "feed_url"
        private const val KEY_STATUS = "status"
        private const val KEY_LAST_FETCHED_MS = "last_fetched_ms"
        private const val KEY_ITEM_COUNT = "item_count"
        private const val KEY_INCLUDE_REPOSTS = "include_reposts"
        private const val KEY_INCLUDE_REPLIES = "include_replies"
        private const val KEY_FLIPBOARD_SUMMARY = "flipboard_summary"

        private val json = Json {
            ignoreUnknownKeys = true
            isLenient = true
        }
    }

    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var filterSyncJob: Job? = null

    private val _state = MutableStateFlow(loadInitialState())
    val state: StateFlow<RssFeedUiState> = _state.asStateFlow()

    private fun loadInitialState(): RssFeedUiState {
        val hasCreds = RssCredentialVault.load(appContext) != null
        val url = if (hasCreds) prefs.getString(KEY_FEED_URL, null) else null
        val lastMs = prefs.getLong(KEY_LAST_FETCHED_MS, 0L).takeIf { it > 0L }
        val itemCount = if (prefs.contains(KEY_ITEM_COUNT)) prefs.getInt(KEY_ITEM_COUNT, 0) else null
        val flipboard = if (url != null) {
            prefs.getString(KEY_FLIPBOARD_SUMMARY, null)?.let { raw ->
                runCatching { json.decodeFromString<FlipboardSummary>(raw) }.getOrNull()
            }
        } else {
            null
        }
        return RssFeedUiState(
            feedUrl = url,
            status = prefs.getString(KEY_STATUS, "active") ?: "active",
            lastFetchedAtMs = lastMs,
            itemCount = itemCount,
            includeReposts = prefs.getBoolean(KEY_INCLUDE_REPOSTS, true),
            includeReplies = prefs.getBoolean(KEY_INCLUDE_REPLIES, true),
            flipboard = flipboard,
        )
    }

    suspend fun createFeed(filterSettings: FilterSettings, webView: WebView?) {
        if (_state.value.isBusy) return
        _state.value = _state.value.copy(isBusy = true, errorMessage = null)
        try {
            val cookies = RssFeedService.extractXCookies()
                ?: throw IllegalStateException("Sign in to X first to create your Following RSS feed.")
            val gqlMeta = RssFeedService.readGqlMeta(webView)
            val current = _state.value
            val filters = RssFeedFiltersPayload.from(
                settings = filterSettings,
                includeReposts = current.includeReposts,
                includeReplies = current.includeReplies,
            )
            val resp = RssFeedService.createFeed(cookies, filters, gqlMeta)
            RssCredentialVault.save(
                appContext,
                RssStoredCredentials(feedToken = resp.feedToken, manageSecret = resp.manageSecret),
            )
            persistAndEmit(
                feedUrl = resp.feedUrl,
                status = resp.status ?: "active",
                lastFetchedAtMs = resp.lastFetchedAt,
                itemCount = resp.itemCount,
            )
            Analytics.track("rss_feed_created")
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                isBusy = false,
                errorMessage = e.message ?: "Failed to create RSS feed.",
            )
        }
    }

    suspend fun refreshSession(filterSettings: FilterSettings, webView: WebView?) {
        if (_state.value.isBusy) return
        val creds = RssCredentialVault.load(appContext)
        if (creds == null) {
            clearLocalState()
            _state.value = _state.value.copy(errorMessage = "No active RSS feed found on this device.")
            return
        }
        _state.value = _state.value.copy(isBusy = true, errorMessage = null)
        try {
            val cookies = RssFeedService.extractXCookies()
                ?: throw IllegalStateException("Sign in to X first to refresh your Following RSS feed.")
            val gqlMeta = RssFeedService.readGqlMeta(webView)
            val current = _state.value
            val filters = RssFeedFiltersPayload.from(
                settings = filterSettings,
                includeReposts = current.includeReposts,
                includeReplies = current.includeReplies,
            )
            val resp = RssFeedService.refreshFeed(creds, cookies, filters, gqlMeta)
            persistAndEmit(
                feedUrl = current.feedUrl,
                status = resp.status ?: "active",
                lastFetchedAtMs = resp.lastFetchedAt ?: current.lastFetchedAtMs,
                itemCount = resp.itemCount ?: current.itemCount,
            )
            Analytics.track("rss_feed_refreshed")
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                isBusy = false,
                errorMessage = e.message ?: "Failed to refresh RSS session.",
            )
        }
    }

    suspend fun rotateLink() {
        if (_state.value.isBusy) return
        val creds = RssCredentialVault.load(appContext) ?: run {
            clearLocalState()
            return
        }
        _state.value = _state.value.copy(isBusy = true, errorMessage = null)
        try {
            val resp = RssFeedService.rotateFeed(creds)
            RssCredentialVault.updateFeedToken(appContext, resp.feedToken)
            val current = _state.value
            persistAndEmit(
                feedUrl = resp.feedUrl,
                status = resp.status ?: current.status,
                lastFetchedAtMs = resp.lastFetchedAt ?: current.lastFetchedAtMs,
                itemCount = current.itemCount,
            )
            Analytics.track("rss_feed_rotated")
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                isBusy = false,
                errorMessage = e.message ?: "Failed to reset RSS link.",
            )
        }
    }

    suspend fun deleteFeed() {
        if (_state.value.isBusy) return
        _state.value = _state.value.copy(isBusy = true, errorMessage = null)
        val creds = RssCredentialVault.load(appContext)
        if (creds != null) {
            try {
                RssFeedService.deleteFeed(creds)
            } catch (e: Exception) {
                _state.value = _state.value.copy(
                    isBusy = false,
                    errorMessage = e.message ?: "Failed to delete RSS feed.",
                )
                return
            }
        }
        clearLocalState()
        Analytics.track("rss_feed_deleted")
    }

    suspend fun syncStatusIfActive() {
        val creds = RssCredentialVault.load(appContext) ?: return
        val currentUrl = _state.value.feedUrl ?: return
        runCatching {
            val resp = RssFeedService.fetchStatus(creds)
            persistAndEmit(
                feedUrl = currentUrl,
                status = resp.status ?: "active",
                lastFetchedAtMs = resp.lastFetchedAt ?: _state.value.lastFetchedAtMs,
                itemCount = resp.itemCount ?: _state.value.itemCount,
            )
            persistFlipboard(resp.flipboard)
        }
    }

    suspend fun fetchFlipboardMagazines(flipboardCookies: String?): FlipboardMagazinesResponse {
        val creds = RssCredentialVault.load(appContext)
            ?: throw IllegalStateException("No active RSS feed found on this device.")
        return RssFeedService.fetchFlipboardMagazines(creds, flipboardCookies)
    }

    suspend fun connectFlipboardMagazine(
        magazineTarget: String,
        flipboardCookies: String?,
    ) {
        val creds = RssCredentialVault.load(appContext)
            ?: throw IllegalStateException("No active RSS feed found on this device.")
        _state.value = _state.value.copy(
            isFlipboardBusy = true,
            flipboardErrorMessage = null,
            flipboardSyncNotice = null,
        )
        try {
            val resp = RssFeedService.connectFlipboardMagazine(
                creds = creds,
                flipboardCookies = flipboardCookies,
                magazineTarget = magazineTarget,
                syncNow = true,
            )
            persistFlipboard(resp.flipboard)
            val count = resp.flippedCount ?: 0
            val title = resp.flipboard?.magazineTitle ?: "magazine"
            val notice = if (count > 0) {
                "Added $count ${if (count == 1) "post" else "posts"} to $title."
            } else {
                "Connected to $title. New posts will sync automatically."
            }
            _state.value = _state.value.copy(
                isFlipboardBusy = false,
                flipboardSyncNotice = notice,
                flipboardErrorMessage = null,
            )
            Analytics.track("rss_flipboard_connected")
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                isFlipboardBusy = false,
                flipboardErrorMessage = e.message ?: "Failed to connect Flipboard magazine.",
            )
            throw e
        }
    }

    suspend fun syncFlipboardNow() {
        if (_state.value.isFlipboardBusy) return
        val creds = RssCredentialVault.load(appContext) ?: run {
            _state.value = _state.value.copy(
                flipboardErrorMessage = "No active RSS feed found on this device.",
            )
            return
        }
        _state.value = _state.value.copy(
            isFlipboardBusy = true,
            flipboardErrorMessage = null,
            flipboardSyncNotice = null,
        )
        try {
            val resp = RssFeedService.syncFlipboardNow(creds)
            persistFlipboard(resp.flipboard)
            val count = resp.flippedCount ?: 0
            val notice = if (count > 0) {
                "Added $count new ${if (count == 1) "post" else "posts"}."
            } else {
                "Magazine is already up to date."
            }
            _state.value = _state.value.copy(
                isFlipboardBusy = false,
                flipboardSyncNotice = notice,
                flipboardErrorMessage = null,
            )
            Analytics.track("rss_flipboard_synced")
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                isFlipboardBusy = false,
                flipboardErrorMessage = e.message ?: "Failed to sync Flipboard magazine.",
            )
        }
    }

    suspend fun disconnectFlipboard() {
        if (_state.value.isFlipboardBusy) return
        val creds = RssCredentialVault.load(appContext)
        _state.value = _state.value.copy(
            isFlipboardBusy = true,
            flipboardErrorMessage = null,
            flipboardSyncNotice = null,
        )
        if (creds != null) {
            try {
                RssFeedService.disconnectFlipboard(creds)
            } catch (e: Exception) {
                _state.value = _state.value.copy(
                    isFlipboardBusy = false,
                    flipboardErrorMessage = e.message ?: "Failed to disconnect Flipboard.",
                )
                return
            }
        }
        persistFlipboard(null)
        _state.value = _state.value.copy(
            isFlipboardBusy = false,
            flipboardErrorMessage = null,
            flipboardSyncNotice = null,
        )
        Analytics.track("rss_flipboard_disconnected")
    }

    fun setIncludeReposts(value: Boolean, filterSettings: FilterSettings) {
        prefs.edit().putBoolean(KEY_INCLUDE_REPOSTS, value).apply()
        _state.value = _state.value.copy(includeReposts = value)
        syncFiltersIfActive(filterSettings)
    }

    fun setIncludeReplies(value: Boolean, filterSettings: FilterSettings) {
        prefs.edit().putBoolean(KEY_INCLUDE_REPLIES, value).apply()
        _state.value = _state.value.copy(includeReplies = value)
        syncFiltersIfActive(filterSettings)
    }

    fun syncFiltersIfActive(filterSettings: FilterSettings) {
        val creds = RssCredentialVault.load(appContext) ?: return
        if (!_state.value.isActive) return
        val current = _state.value
        val payload = RssFeedFiltersPayload.from(
            settings = filterSettings,
            includeReposts = current.includeReposts,
            includeReplies = current.includeReplies,
        )
        filterSyncJob?.cancel()
        filterSyncJob = scope.launch {
            runCatching {
                val resp = RssFeedService.updateFilters(creds, payload)
                val count = resp.itemCount
                if (count != null) {
                    prefs.edit().putInt(KEY_ITEM_COUNT, count).apply()
                    _state.value = _state.value.copy(itemCount = count)
                }
            }
        }
    }

    fun revokeOnSignOut() {
        filterSyncJob?.cancel()
        val creds = RssCredentialVault.load(appContext)
        clearLocalState()
        if (creds != null) {
            scope.launch {
                runCatching { RssFeedService.deleteFeed(creds) }
            }
        }
    }

    private fun persistAndEmit(
        feedUrl: String?,
        status: String,
        lastFetchedAtMs: Long?,
        itemCount: Int?,
    ) {
        val edit = prefs.edit()
        if (feedUrl != null) edit.putString(KEY_FEED_URL, feedUrl) else edit.remove(KEY_FEED_URL)
        edit.putString(KEY_STATUS, status)
        if (lastFetchedAtMs != null && lastFetchedAtMs > 0L) {
            edit.putLong(KEY_LAST_FETCHED_MS, lastFetchedAtMs)
        }
        if (itemCount != null) {
            edit.putInt(KEY_ITEM_COUNT, itemCount)
        }
        edit.apply()

        _state.value = _state.value.copy(
            feedUrl = feedUrl,
            status = status,
            lastFetchedAtMs = lastFetchedAtMs,
            itemCount = itemCount,
            isBusy = false,
            errorMessage = null,
        )
    }

    private fun persistFlipboard(summary: FlipboardSummary?) {
        val edit = prefs.edit()
        if (summary != null) {
            edit.putString(KEY_FLIPBOARD_SUMMARY, json.encodeToString(summary))
        } else {
            edit.remove(KEY_FLIPBOARD_SUMMARY)
        }
        edit.apply()
        _state.value = _state.value.copy(flipboard = summary)
    }

    private fun clearLocalState() {
        RssCredentialVault.clear(appContext)
        prefs.edit()
            .remove(KEY_FEED_URL)
            .remove(KEY_STATUS)
            .remove(KEY_LAST_FETCHED_MS)
            .remove(KEY_ITEM_COUNT)
            .remove(KEY_FLIPBOARD_SUMMARY)
            .apply()
        _state.value = _state.value.copy(
            feedUrl = null,
            status = "active",
            lastFetchedAtMs = null,
            itemCount = null,
            isBusy = false,
            errorMessage = null,
            flipboard = null,
            isFlipboardBusy = false,
            flipboardErrorMessage = null,
            flipboardSyncNotice = null,
        )
    }
}
