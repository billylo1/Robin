package org.evergreenlabs.robin

import android.content.Context
import org.evergreenlabs.robin.services.AppChrome
import org.evergreenlabs.robin.services.BenchmarkStore
import org.evergreenlabs.robin.services.FactCheckModelStore
import org.evergreenlabs.robin.services.FeedRefreshIntervalStore
import org.evergreenlabs.robin.services.FontScaleStore
import org.evergreenlabs.robin.services.RssFeedStore
import org.evergreenlabs.robin.xfilter.FilterSettingsStore
import org.evergreenlabs.robin.xfilter.XFilterBundleStore

/** Manual DI for WebView-shell singletons. */
object AppGraph {
    lateinit var chrome: AppChrome
        private set
    lateinit var fontScale: FontScaleStore
        private set
    lateinit var feedRefreshInterval: FeedRefreshIntervalStore
        private set
    lateinit var filterSettings: FilterSettingsStore
        private set
    lateinit var benchmark: BenchmarkStore
        private set
    lateinit var factCheckModel: FactCheckModelStore
        private set
    lateinit var xFilterBundle: XFilterBundleStore
        private set
    lateinit var rssFeed: RssFeedStore
        private set

    val isInitialized: Boolean get() = ::chrome.isInitialized

    fun init(context: Context) {
        if (isInitialized) return
        val app = context.applicationContext
        chrome = AppChrome()
        fontScale = FontScaleStore(app)
        feedRefreshInterval = FeedRefreshIntervalStore(app)
        filterSettings = FilterSettingsStore(app)
        benchmark = BenchmarkStore(app)
        factCheckModel = FactCheckModelStore(app)
        xFilterBundle = XFilterBundleStore(app)
        rssFeed = RssFeedStore(app)
    }
}
