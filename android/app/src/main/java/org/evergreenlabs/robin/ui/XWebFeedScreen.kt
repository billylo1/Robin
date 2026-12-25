package org.evergreenlabs.robin.ui

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import org.json.JSONObject
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.sentry.Sentry
import io.sentry.SentryLevel
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.zIndex
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.drawable.toDrawable
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import org.evergreenlabs.robin.Analytics
import org.evergreenlabs.robin.AppGraph
import org.evergreenlabs.robin.R
import org.evergreenlabs.robin.ui.theme.RobinHeaderLight
import org.evergreenlabs.robin.ui.theme.RobinHeaderDark
import org.evergreenlabs.robin.ui.theme.RobinRed
import org.evergreenlabs.robin.ui.theme.RobinRedLight
import org.evergreenlabs.robin.xfilter.FilterSettings
import org.evergreenlabs.robin.xfilter.ForYouQualityFilterMode
import org.evergreenlabs.robin.xfilter.HomeFeedMode
import org.evergreenlabs.robin.xfilter.XFilterInjector
import org.evergreenlabs.robin.services.FeedRefreshIntervalStore
import java.net.URLDecoder
import java.util.Locale

private const val TAG = "XWebFeed"
private const val X_HOME = "https://x.com/home"
private const val NEAR_TOP_PX = 80
private const val SCROLL_TOP_BUTTON_PX = 400
private const val MAX_WELCOME_AUTO_RETRIES = 2
private const val WELCOME_RETRY_SECOND_BACKOFF_MS = 500L

private val OPEN_COMPOSE_JS = """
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
""".trimIndent()

/** Reports scrollY from nested X containers (window scroll often stays at 0). */
private val SCROLL_PROBE_JS = """
(function(){
  if (window.__ROBIN_SCROLL_PROBE__) return;
  window.__ROBIN_SCROLL_PROBE__ = true;
  var lastPosted = -1;
  var pending = 0;
  var idleTimer = 0;
  function postNow(y) {
    if (y === lastPosted) return;
    lastPosted = y;
    try {
      if (window.RobinScroll && window.RobinScroll.post) {
        window.RobinScroll.post(y);
      }
    } catch (e) {}
  }
  // RobinScroll.post is a synchronous bridge. Calling it every frame stalls
  // the renderer for the whole fling, so the timeline stays white until the
  // gesture ends. Post only when the back-to-top / near-top flags change,
  // then once more when scrolling pauses.
  function report(y) {
    pending = Math.max(0, Math.round(y || 0));
    var show = pending >= 400;
    var near = pending <= 80;
    var prevShow = lastPosted >= 400;
    var prevNear = lastPosted >= 0 && lastPosted <= 80;
    if (lastPosted < 0 || show !== prevShow || near !== prevNear) postNow(pending);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { postNow(pending); }, 160);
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
      if (window.RobinInteract && window.RobinInteract.post) {
        window.RobinInteract.post();
      }
    } catch (e) {}
  }
  ['pointerdown', 'touchstart', 'keydown', 'wheel', 'mousemove'].forEach(function (n) {
    window.addEventListener(n, interact, { capture: true, passive: true });
  });
})();
""".trimIndent()

private class ScrollBridge(private val onY: (Int) -> Unit) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun post(y: Int) {
        main.post { onY(y) }
    }
}

private class InteractBridge(private val onInteract: () -> Unit) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun post() {
        main.post { onInteract() }
    }
}

/** Called from filter-core when the boot gate lifts (`RobinBoot.ready(nonce)`) or the welcome empty state sticks (`RobinBoot.retry(nonce)`). */
private class BootBridge(
    private val onReady: (String) -> Unit,
    private val onRetry: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun ready(nonce: String) {
        main.post { onReady(nonce) }
    }

    @JavascriptInterface
    fun retry(nonce: String) {
        main.post { onRetry(nonce) }
    }
}

private class FeedQualityBridge(
    private val context: Context,
    private val scope: kotlinx.coroutines.CoroutineScope,
    private val isAiEnabled: () -> Boolean,
    private val getStrictness: () -> String,
    private val getWebView: () -> WebView?,
    private val onQualityStatus: (Boolean, Int, Boolean) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun updateStatus(active: Boolean, count: Int, revealed: Boolean) {
        main.post { onQualityStatus(active, count, revealed) }
    }

    @JavascriptInterface
    fun classifyBatch(jsonStr: String) {
        if (!isAiEnabled()) return
        val strictness = getStrictness()
        scope.launch {
            val resultJson = org.evergreenlabs.robin.firebase.FeedQualityService
                .classifyRawBatch(context, jsonStr, strictness) ?: return@launch
            main.post {
                val wv = getWebView() ?: return@post
                wv.evaluateJavascript(
                    "window.__ROBIN_APPLY_FEED_FILTER__ && window.__ROBIN_APPLY_FEED_FILTER__($resultJson);",
                    null,
                )
            }
        }
    }
}

private class FactCheckBridge(
    private val onFactCheck: (FactCheckRequest) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun factCheck(jsonStr: String) {
        main.post {
            runCatching {
                val json = JSONObject(jsonStr)
                val text = json.optString("text", "").trim()
                val author = json.optString("author").takeIf { it.isNotBlank() }
                val url = json.optString("url").takeIf { it.isNotBlank() }
                val linksArray = json.optJSONArray("links")
                val links = mutableListOf<String>()
                if (linksArray != null) {
                    for (i in 0 until linksArray.length()) {
                        val item = linksArray.optString(i)
                        if (!item.isNullOrBlank()) links.add(item)
                    }
                }
                val imagesArray = json.optJSONArray("images")
                val imageUrls = mutableListOf<String>()
                if (imagesArray != null) {
                    for (i in 0 until imagesArray.length()) {
                        val item = imagesArray.optString(i)
                        if (!item.isNullOrBlank()) imageUrls.add(item)
                    }
                }
                val requestId = json.optString("requestId").takeIf { it.isNotBlank() }
                val forceDetailed = json.optBoolean("forceDetailed", false)
                if (text.isEmpty() && imageUrls.isEmpty()) return@post
                Log.i(TAG, "FactCheckBridge: dispatching fact check (textLen=${text.length}, images=${imageUrls.size}, forceDetailed=$forceDetailed)")
                onFactCheck(
                    FactCheckRequest(
                        text = text,
                        author = author,
                        tweetURL = url,
                        externalLinks = links,
                        imageUrls = imageUrls,
                        requestId = requestId,
                        forceDetailed = forceDetailed,
                    )
                )
            }.onFailure { e ->
                Log.e(TAG, "FactCheckBridge: failed to dispatch fact check request", e)
            }
        }
    }
}

private class SentryBridge {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun postMessage(jsonStr: String) {
        main.post {
            runCatching {
                val json = JSONObject(jsonStr)
                val message = json.optString("message", "").trim()
                if (message.isEmpty()) return@runCatching
                val levelStr = json.optString("level", "warning").lowercase()
                val level = if (levelStr == "error") SentryLevel.ERROR else SentryLevel.WARNING
                val extra = json.optJSONObject("extra")
                val tag = extra?.optString("tag", "")?.trim().orEmpty()
                val fingerprintKey = tag.ifEmpty { message }
                Log.w("RobinSentry", "DOM Diagnostic [$levelStr]: $message ${extra ?: ""}")
                Sentry.captureMessage(message) { scope ->
                    scope.level = level
                    scope.setTag("source", "dom_diagnostic")
                    if (tag.isNotEmpty()) {
                        scope.setTag("dom_diagnostic_tag", tag)
                    }
                    scope.setFingerprint(listOf("dom_diagnostic", fingerprintKey))
                    extra?.keys()?.forEach { key ->
                        scope.setExtra(key, extra.opt(key)?.toString() ?: "")
                    }
                }
            }.onFailure { e ->
                Log.e("RobinSentry", "Failed to forward DOM diagnostic to Sentry", e)
            }
        }
    }
}

/**
 * After a welcome-state reload, ignore `ready` from the document we left.
 * Filter-core stamps each document with `window.__ROBIN_BOOT_NONCE__`.
 */
internal class BootNonceGate {
    var rejectUntilFresh: Boolean = false
    var liveNonce: String = ""
    var pendingNonce: String? = null
    var lastRetriedNonce: String = ""
    var fetchGen: Int = 0

    /** @return false when [nonce] was already retried or belongs to a document we already left. */
    fun canAcceptRetry(nonce: String): Boolean {
        if (nonce.isNotEmpty() && nonce == lastRetriedNonce) return false
        if (rejectUntilFresh && liveNonce.isNotEmpty() && nonce != liveNonce) return false
        return true
    }

    fun commitRetry(nonce: String) {
        lastRetriedNonce = nonce
        fetchGen++
        rejectUntilFresh = true
        liveNonce = ""
        pendingNonce = null
    }

    /** @return true when this boot should reveal the feed now. */
    fun onBoot(nonce: String): Boolean {
        if (!rejectUntilFresh) return true
        if (liveNonce.isNotEmpty() && nonce == liveNonce) {
            rejectUntilFresh = false
            pendingNonce = null
            return true
        }
        // Only stash while the new document's nonce is unknown.
        // A late message from the welcome page must not replace it.
        if (liveNonce.isEmpty() && nonce.isNotEmpty()) pendingNonce = nonce
        return false
    }

    /**
     * @return true when a boot message arrived before we learned [nonce] and it matches.
     */
    fun onDocumentNonce(gen: Int, nonce: String): Boolean {
        if (gen != fetchGen || nonce.isEmpty()) return false
        liveNonce = nonce
        if (rejectUntilFresh && pendingNonce == nonce) {
            pendingNonce = null
            rejectUntilFresh = false
            return true
        }
        return false
    }

    fun noteNavigationFinished(): Int = fetchGen

    fun clearReject() {
        rejectUntilFresh = false
        pendingNonce = null
    }
}

/** Called from filter-core when the benchmark run settles. */
private class BenchmarkBridge(private val onResult: (String) -> Unit) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun post(json: String) {
        main.post { onResult(json) }
    }
}

/** Mobile Chrome — keeps X on the TopNavBar layout (same CSS path as iOS). */
private const val MOBILE_CHROME_USER_AGENT =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

private fun isFeedHome(url: String?): Boolean {
    if (!isXHost(url)) return false
    return try {
        val path = android.net.Uri.parse(url).path.orEmpty()
        path.isEmpty() || path == "/" || path == "/home" || path.startsWith("/home/")
    } catch (_: Exception) {
        false
    }
}

private fun isReloadableUrl(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    return try {
        val uri = android.net.Uri.parse(url)
        val scheme = uri.scheme?.lowercase(Locale.US)
        (scheme == "http" || scheme == "https") && !uri.host.isNullOrBlank()
    } catch (_: Exception) {
        false
    }
}

/** Feed type / ordering / content filters that need a home reload to fully apply. */
private fun feedReloadFingerprint(s: FilterSettings): List<Boolean> = listOf(
    s.forceFollowing,
    s.preferLatest,
    s.hideLiveContent,
)

private fun isXHost(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    val host = android.net.Uri.parse(url).host?.lowercase(Locale.US).orEmpty()
    return host == "x.com" || host.endsWith(".x.com") ||
        host == "twitter.com" || host.endsWith(".twitter.com")
}

private val GOOGLE_OAUTH_CCTLD_REGEX = Regex("""^accounts\.google\.[a-z]{2,3}(\.[a-z]{2})?$""")

/** Matches google.com and regional Google ccTLDs used by OAuth SetSID (e.g. accounts.google.ca, accounts.google.co.uk). */
private fun isGoogleHost(host: String): Boolean {
    if (host == "google.com" || host.endsWith(".google.com")) return true
    if (GOOGLE_OAUTH_CCTLD_REGEX.matches(host)) return true
    return false
}

/** Google / Apple OAuth documents that belong in the in-app popup. */
private fun isOAuthPopupUrl(url: String?): Boolean {
    if (url.isNullOrBlank()) return false
    val host = android.net.Uri.parse(url).host?.lowercase(Locale.US).orEmpty()
    if (host.isEmpty()) return false
    if (isGoogleHost(host)) return true
    if (host == "appleid.apple.com" || host.endsWith(".apple.com")) return true
    if (host == "accounts.youtube.com" || host.endsWith(".youtube.com")) return true
    if (host.endsWith(".googleusercontent.com") || host.endsWith(".googleapis.com")) return true
    return false
}

/**
 * Hosts allowed inside the X WebView (feed + OAuth). Everything else opens
 * in the user’s default browser.
 *
 * Note: `t.co` is intentionally excluded — short links open in the default browser
 * (X opens them via window.open / createWebView).
 */
private fun isAllowedWebViewUrl(url: String): Boolean {
    val lower = url.lowercase(Locale.US)
    if (lower.startsWith("about:") || lower.startsWith("blob:")) return true
    val uri = try {
        android.net.Uri.parse(url)
    } catch (_: Exception) {
        return false
    }
    val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
    if (scheme != "http" && scheme != "https") return false
    val host = uri.host?.lowercase(Locale.US).orEmpty()
    if (host.isEmpty()) return false
    if (isGoogleHost(host)) return true
    val allowedExact = setOf(
        "x.com", "twitter.com", "api.x.com", "api.twitter.com",
        "mobile.twitter.com", "mobile.x.com",
        "accounts.google.com", "appleid.apple.com", "accounts.youtube.com",
    )
    if (host in allowedExact) return true
    val allowedSuffixes = listOf(
        ".x.com", ".twitter.com",
        ".google.com", ".googleapis.com", ".gstatic.com", ".youtube.com",
        ".apple.com", ".cdn-apple.com",
    )
    for (suffix in allowedSuffixes) {
        if (host.endsWith(suffix) || host == suffix.removePrefix(".")) return true
    }
    return false
}

/** Opens http(s) in a Custom Tab (falls back to the default browser). */
private fun openInDefaultBrowser(context: android.content.Context?, url: String) {
    if (context == null || url.isBlank()) return
    val uri = android.net.Uri.parse(url)
    try {
        val colorScheme = CustomTabColorSchemeParams.Builder()
            .setToolbarColor(RobinRed.toArgb())
            .build()
        val customTabs = CustomTabsIntent.Builder()
            .setDefaultColorSchemeParams(colorScheme)
            .setShareState(CustomTabsIntent.SHARE_STATE_ON)
            .setShowTitle(true)
            .build()
        customTabs.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        customTabs.launchUrl(context, uri)
    } catch (e: ActivityNotFoundException) {
        Log.w(TAG, "Custom Tabs unavailable; falling back to ACTION_VIEW: $url", e)
        try {
            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            context.startActivity(intent)
        } catch (e2: Exception) {
            Log.w(TAG, "openInDefaultBrowser failed: $url", e2)
        }
    } catch (e: Exception) {
        Log.w(TAG, "openInDefaultBrowser failed: $url", e)
    }
}

/**
 * X mobile shell uses `x-safari-https://…` to bounce into Chrome/Safari.
 * Rewrite to plain https (keeps path/query/fragment).
 */
private fun rewrittenSafariSchemeUrl(url: String): String? {
    val lower = url.lowercase(Locale.US)
    val from = when {
        lower.startsWith("x-safari-https:") -> "x-safari-https:"
        lower.startsWith("x-safari-http:") -> "x-safari-http:"
        else -> return null
    }
    val to = if (from.endsWith("https:")) "https:" else "http:"
    return to + url.substring(from.length)
}

/**
 * Parse `intent://…#Intent;…;end` into an https URL we can load in-app.
 * Prefer S.browser_fallback_url; else rebuild from scheme + host/path.
 */
private fun rewrittenIntentUrl(url: String): String? {
    if (!url.lowercase(Locale.US).startsWith("intent:")) return null
    try {
        val intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
        val fallback = intent.getStringExtra("browser_fallback_url")
            ?: intent.getStringExtra("S.browser_fallback_url")
        if (!fallback.isNullOrBlank() &&
            (fallback.startsWith("http://") || fallback.startsWith("https://"))
        ) {
            return fallback
        }
        val data = intent.data
        if (data != null) {
            val scheme = data.scheme?.lowercase(Locale.US).orEmpty()
            if (scheme == "http" || scheme == "https") return data.toString()
        }
        // intent://host/path#Intent;scheme=https;end → https://host/path
        val fragmentScheme = intent.scheme?.lowercase(Locale.US)
        if (fragmentScheme == "http" || fragmentScheme == "https") {
            val rest = url.removePrefix("intent:").substringBefore("#Intent")
            return "$fragmentScheme:$rest"
        }
    } catch (e: Exception) {
        Log.w(TAG, "intent parse failed: $url", e)
    }
    // Manual fallback_url scrape if Intent.parseUri missed encoded extras.
    val marker = "S.browser_fallback_url="
    val idx = url.indexOf(marker)
    if (idx >= 0) {
        val raw = url.substring(idx + marker.length).substringBefore(';')
        return try {
            URLDecoder.decode(raw, Charsets.UTF_8.name())
        } catch (_: Exception) {
            raw
        }
    }
    return null
}

/**
 * Returns a loadable http(s) URL if [url] is a bounce scheme, else null.
 * Caller should load the result in the WebView and return true from shouldOverride.
 */
private fun rewrittenInAppUrl(url: String): String? {
    rewrittenSafariSchemeUrl(url)?.let { return it }
    rewrittenIntentUrl(url)?.let { return it }
    return null
}

/**
 * Handle navigation inside a WebView: rewrite bounce schemes, keep allowlisted
 * http(s) in-app, hand off other web links to Custom Tabs, never hand
 * off to the X app for OAuth nags.
 * @return true if the navigation was consumed (override).
 */
private fun handleWebNavigation(
    view: WebView?,
    url: String?,
    isForMainFrame: Boolean = true,
    isAuthPopup: Boolean = false,
): Boolean {
    if (url.isNullOrBlank()) return false
    val lower = url.lowercase(Locale.US)

    rewrittenInAppUrl(url)?.let { rewritten ->
        if (!isAuthPopup && !isAllowedWebViewUrl(rewritten)) {
            Log.i(TAG, "rewrite → browser: $url → $rewritten")
            openInDefaultBrowser(view?.context, rewritten)
            return true
        }
        Log.i(TAG, "rewrite $url → $rewritten")
        view?.loadUrl(rewritten)
        return true
    }

    if (lower.startsWith("http://") || lower.startsWith("https://") ||
        lower.startsWith("about:") || lower.startsWith("blob:")
    ) {
        if (!isAuthPopup &&
            isForMainFrame &&
            (lower.startsWith("http://") || lower.startsWith("https://")) &&
            !isAllowedWebViewUrl(url)
        ) {
            Log.i(TAG, "open external: $url")
            openInDefaultBrowser(view?.context, url)
            return true
        }
        return false
    }

    Log.i(TAG, "blocked external scheme: $url")
    return true
}

/**
 * Embedded Android WebViews are not on Google Play Services' privileged browser allowlist
 * (`FOR_BROWSER` fails `FetchAllowlistedOriginOperation`, and without `CREDENTIAL_MANAGER_SET_ORIGIN`
 * throws a fatal `SecurityException` across JNI when `x.com` calls `navigator.credentials.get()`),
 * nor in `google.com` / `x.com`'s Digital Asset Links (`FOR_APP` fails `[50152] RP ID cannot be validated`).
 *
 * However, Chromium WebView still exposes `window.PublicKeyCredential` and resolves
 * `isUserVerifyingPlatformAuthenticatorAvailable()` to `true`, which tricks `accounts.google.com`
 * and `x.com` into initiating passkey challenges that cannot succeed in WebView.
 *
 * Suppress `PublicKeyCredential` at document start so both `x.com` and `accounts.google.com`
 * cleanly use password + standard 2FA (Google Prompt, Authenticator, SMS) without crashing or failing.
 */
private val SUPPRESS_WEBAUTHN_JS = """
(function(){
  try {
    if (window.PublicKeyCredential) {
      window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = function() {
        return Promise.resolve(false);
      };
      window.PublicKeyCredential.isConditionalMediationAvailable = function() {
        return Promise.resolve(false);
      };
      try { delete window.PublicKeyCredential; } catch (e) { window.PublicKeyCredential = undefined; }
    }
    if (navigator.credentials) {
      var origGet = navigator.credentials.get;
      if (origGet) {
        navigator.credentials.get = function(opts) {
          if (opts && opts.publicKey) {
            return Promise.reject(new DOMException('Passkeys are not supported in embedded WebView', 'NotSupportedError'));
          }
          return origGet.apply(this, arguments);
        };
      }
      var origCreate = navigator.credentials.create;
      if (origCreate) {
        navigator.credentials.create = function(opts) {
          if (opts && opts.publicKey) {
            return Promise.reject(new DOMException('Passkeys are not supported in embedded WebView', 'NotSupportedError'));
          }
          return origCreate.apply(this, arguments);
        };
      }
    }
  } catch (e) {}
})();
""".trimIndent()

/**
 * Blink's `DOMWindow::Close()` blocks `window.close()` when `BackForwardLength() > 1`
 * (which happens after multi-step Google login + 2FA in the popup), preventing
 * `WebChromeClient.onCloseWindow` from firing on `/gsi/transform`.
 * Hook `window.close` at document start so the popup always closes after posting the token.
 */
private val POPUP_CLOSE_HOOK_JS = """
(function(){
  if (window.__robin_close_hooked__) return;
  window.__robin_close_hooked__ = true;
  var origClose = window.close;
  window.close = function() {
    try {
      if (origClose) origClose.call(window);
    } catch (e) {}
    setTimeout(function() {
      try {
        if (window.RobinPopupCloser && window.RobinPopupCloser.close) {
          window.RobinPopupCloser.close();
        }
      } catch (e) {}
    }, 150);
  };
})();
""".trimIndent()

private fun installWebAuthnSuppression(webView: WebView) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
        try {
            WebViewCompat.addDocumentStartJavaScript(webView, SUPPRESS_WEBAUTHN_JS, setOf("*"))
        } catch (e: Exception) {
            Log.w(TAG, "Failed to install document-start WebAuthn suppression", e)
        }
    }
}

/**
 * Compose's AndroidView pointer interop often drops mouse hover after touch
 * (PointerInteropFilter stays NotDispatching). Synthesize ACTION_HOVER_* into
 * the WebView so mouseover / CSS :hover reach the page when a mouse or
 * trackpad is used with the phone/tablet app.
 */
private fun dispatchWebViewHover(webView: WebView, action: Int, position: Offset) {
    val now = SystemClock.uptimeMillis()
    val event = MotionEvent.obtain(now, now, action, position.x, position.y, 0)
    event.source = InputDevice.SOURCE_MOUSE
    try {
        webView.dispatchGenericMotionEvent(event)
    } finally {
        event.recycle()
    }
}

/** Forward Compose hover enter/move/exit into [webView] without consuming touch. */
private fun Modifier.webViewMouseHover(webView: WebView?): Modifier =
    pointerInput(webView) {
        if (webView == null) return@pointerInput
        awaitPointerEventScope {
            var hovering = false
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                // Buttons down ⇒ click/drag; let AndroidView touch interop own that stream.
                val anyPressed = event.changes.any { it.pressed }
                if (anyPressed) {
                    if (hovering) {
                        val p = event.changes.firstOrNull()?.position ?: Offset.Zero
                        dispatchWebViewHover(webView, MotionEvent.ACTION_HOVER_EXIT, p)
                        hovering = false
                    }
                    continue
                }
                when (event.type) {
                    PointerEventType.Enter, PointerEventType.Move -> {
                        val p = event.changes.firstOrNull()?.position ?: continue
                        val action =
                            if (hovering) MotionEvent.ACTION_HOVER_MOVE
                            else MotionEvent.ACTION_HOVER_ENTER
                        dispatchWebViewHover(webView, action, p)
                        hovering = true
                        // Consume so AndroidView's broken hover path does not double-fire.
                        event.changes.forEach { it.consume() }
                    }
                    PointerEventType.Exit -> {
                        if (!hovering) continue
                        val p = event.changes.firstOrNull()?.position ?: Offset.Zero
                        dispatchWebViewHover(webView, MotionEvent.ACTION_HOVER_EXIT, p)
                        hovering = false
                        event.changes.forEach { it.consume() }
                    }
                    else -> Unit
                }
            }
        }
    }

@Composable
private fun FeedBootCover(visible: Boolean) {
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(animationSpec = tween(durationMillis = 120)),
        exit = fadeOut(animationSpec = tween(durationMillis = 120)),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background),
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator()
                Spacer(modifier = Modifier.height(12.dp))
                Text(
                    text = stringResource(R.string.preparing_feed),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * Clears X cookies / site storage and opens the login flow.
 *
 * The boot cover already hides the live SPA. Do not navigate to about:blank —
 * that races with cookie wipe and can leave Android WebView stuck on a blank
 * document with a partial progress bar.
 */
private fun signOutOfX(webView: WebView?) {
    Analytics.track("sign_out")
    AppGraph.rssFeed.revokeOnSignOut()
    webView?.stopLoading()
    WebStorage.getInstance().deleteAllData()
    val cookies = CookieManager.getInstance()
    cookies.removeAllCookies {
        cookies.flush()
        webView?.post {
            webView.clearCache(true)
            webView.clearFormData()
            webView.clearHistory()
            // /i/flow/login skips filter bootstrap (auth passthrough).
            webView.loadUrl("https://x.com/i/flow/login")
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun XWebFeedScreen(
    modifier: Modifier = Modifier,
) {
    val chrome = AppGraph.chrome
    val filterStore = AppGraph.filterSettings
    val filterSettings by filterStore.settings.collectAsStateWithLifecycle(
        initialValue = FilterSettings.Default,
    )
    val fontScale by AppGraph.fontScale.scale.collectAsStateWithLifecycle()
    val refreshIntervalSeconds by AppGraph.feedRefreshInterval.seconds.collectAsStateWithLifecycle()
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var progress by remember { mutableFloatStateOf(0f) }
    var canGoBack by remember { mutableStateOf(false) }
    var pageUrl by remember { mutableStateOf<String?>(null) }
    var showScrollTop by remember { mutableStateOf(false) }
    // Plain holders: writing Compose snapshot state on every scroll pixel
    // recomposes the screen and stalls WebView tile raster, which shows up
    // as multi-second blank regions further down the feed.
    val scrollYPx = remember { intArrayOf(0) }
    /** Covers the WebView until filter-core calls RobinBoot.ready() (or timeout). */
    val showBootCoverState = remember { mutableStateOf(true) }
    var showBootCover by showBootCoverState
    val suppressNextHomeBootCoverState = remember { mutableStateOf(false) }
    var lastFeedRefreshAtMs by remember { mutableLongStateOf(0L) }
    var wasPaused by remember { mutableStateOf(false) }
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    var warmReloadJob by remember { mutableStateOf<Job?>(null) }
    var welcomeRetryJob by remember { mutableStateOf<Job?>(null) }
    val reloadGen = remember { intArrayOf(0) }
    val lastInteractionAtMs = remember { longArrayOf(System.currentTimeMillis()) }
    var isResumed by remember {
        mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
    }
    val infoPresented by chrome.infoPresented.collectAsStateWithLifecycle()
    // WebViewClient is created once in factory — keep latest values for page-load re-apply.
    val liveFilterSettings = remember { mutableStateOf(filterSettings) }
    val liveFontScale = remember { mutableFloatStateOf(fontScale) }
    liveFilterSettings.value = filterSettings
    liveFontScale.floatValue = fontScale
    /** Snapshot of feed-affecting settings when Settings opened. */
    var filterSettingsWhenInfoOpened by remember { mutableStateOf<FilterSettings?>(null) }
    /** True after Settings changed Following / ordering / feed filters until home reloads. */
    var pendingFeedSettingsReload by remember { mutableStateOf(false) }
    /** Automatic /home retries per refresh when X paints the "Welcome to X!" / "Let's go!" empty state. */
    var welcomeAutoRetryCount by remember { mutableIntStateOf(0) }
    var activeFactCheck by remember { mutableStateOf<FactCheckRequest?>(null) }
    var qualityFilterActive by remember { mutableStateOf(false) }
    var qualityFilteredCount by remember { mutableIntStateOf(0) }
    var revealFilteredSlop by remember { mutableStateOf(false) }
    /** Bumped to restart the boot-cover timeout without toggling visibility. */
    var coverDeadline by remember { mutableIntStateOf(0) }
    val welcomeRetryHolder = remember { mutableStateOf<(() -> Boolean)?>(null) }
    val revealBootHolder = remember { mutableStateOf<((Boolean) -> Unit)?>(null) }
    val bootNonceGate = remember { BootNonceGate() }
    // HTML5 video fullscreen (X often enters fullscreen on tap). Without
    // onShowCustomView the WebView refuses fullscreen and the poster stays up.
    val isVideoFullscreenState = remember { mutableStateOf(false) }
    var isVideoFullscreen by isVideoFullscreenState
    val videoFullscreen = remember {
        VideoFullscreenController(onFullscreenChanged = { isVideoFullscreenState.value = it })
    }

    fun scrollWebToTop() {
        val wv = webViewRef ?: return
        wv.scrollTo(0, 0)
        wv.evaluateJavascript(
            """
            (function(){
              var roots = [];
              function add(el) { if (el) roots.push(el); }
              add(document.scrollingElement);
              add(document.documentElement);
              add(document.body);
              add(document.querySelector('main[role="main"]'));
              var col = document.querySelector('[data-testid="primaryColumn"]');
              var ancestor = col;
              for (var a = 0; a < 8 && ancestor; a++) {
                add(ancestor);
                ancestor = ancestor.parentElement;
              }
              var stack = col ? [col] : [];
              var seen = 0;
              while (stack.length && seen < 60) {
                var node = stack.pop();
                seen++;
                if (!node || node.nodeType !== 1) continue;
                if (node.getAttribute && node.getAttribute('data-testid') === 'tweet') continue;
                add(node);
                var kids = node.children;
                for (var i = 0; i < kids.length && i < 8; i++) stack.push(kids[i]);
              }
              for (var r = 0; r < roots.length; r++) {
                var el = roots[r];
                if (el && el.scrollTop > 0) {
                  if (el.scrollTo) el.scrollTo({ top: 0, behavior: 'smooth' });
                  else el.scrollTop = 0;
                }
              }
            })();
            """.trimIndent(),
            null,
        )
        scrollYPx[0] = 0
        showScrollTop = false
    }

    fun noteUserInteraction() {
        lastInteractionAtMs[0] = System.currentTimeMillis()
    }

    fun cancelWarmReload() {
        warmReloadJob?.cancel()
        warmReloadJob = null
        suppressNextHomeBootCoverState.value = false
    }

    fun cancelWelcomeRetry() {
        welcomeRetryJob?.cancel()
        welcomeRetryJob = null
    }

    fun hardReloadFeed(
        warm: Boolean,
        markRefresh: Boolean = true,
        targetUrl: String = X_HOME,
        preserveHomeTab: Boolean = false,
    ) {
        val wv = webViewRef ?: return
        val gen = ++reloadGen[0]
        if (markRefresh) lastFeedRefreshAtMs = System.currentTimeMillis()
        welcomeAutoRetryCount = 0
        qualityFilteredCount = 0
        revealFilteredSlop = false
        warmReloadJob?.cancel()
        warmReloadJob = null
        cancelWelcomeRetry()

        fun doLoad() {
            if (gen != reloadGen[0]) return
            // reload() can reuse a cached document; force a network load.
            val previous = wv.settings.cacheMode
            wv.settings.cacheMode = WebSettings.LOAD_NO_CACHE
            wv.loadUrl(targetUrl)
            wv.post { wv.settings.cacheMode = previous }
        }

        fun startLoad() {
            if (gen != reloadGen[0]) return
            if (warm && wv.width > 0 && wv.height > 0) {
                suppressNextHomeBootCoverState.value = true
                warmReloadJob = scope.launch {
                    doLoad()
                    delay(5_500)
                    suppressNextHomeBootCoverState.value = false
                }
            } else {
                suppressNextHomeBootCoverState.value = false
                doLoad()
            }
        }

        if (!showBootCover) {
            val preserveLiteral = if (preserveHomeTab) "true" else "false"
            wv.evaluateJavascript(
                "window.__ROBIN_PREPARE_RELOAD__ && window.__ROBIN_PREPARE_RELOAD__($preserveLiteral);",
            ) {
                startLoad()
            }
        } else {
            startLoad()
        }
    }

    fun reloadCurrentView() {
        noteUserInteraction()
        val wv = webViewRef ?: return
        val currentUrl = wv.url?.takeIf(::isReloadableUrl) ?: pageUrl?.takeIf(::isReloadableUrl)
        if (currentUrl == null) {
            hardReloadFeed(warm = !showBootCover, preserveHomeTab = false)
            return
        }
        if (isFeedHome(currentUrl)) {
            hardReloadFeed(
                warm = !showBootCover,
                markRefresh = true,
                targetUrl = currentUrl,
                preserveHomeTab = true,
            )
            return
        }
        reloadGen[0]++
        welcomeAutoRetryCount = 0
        qualityFilteredCount = 0
        revealFilteredSlop = false
        cancelWarmReload()
        cancelWelcomeRetry()
        val previous = wv.settings.cacheMode
        wv.settings.cacheMode = WebSettings.LOAD_NO_CACHE
        if (isReloadableUrl(wv.url)) {
            wv.reload()
        } else {
            wv.loadUrl(currentUrl)
        }
        wv.post { wv.settings.cacheMode = previous }
    }

    /**
     * /home sometimes commits X's "Welcome to X!" / "Let's go!" empty state.
     * Retry under the cover or warm reload state (first with default cache, then
     * after a brief backoff with cache bypass). Returns true if a retry started.
     */
    fun retryWelcomeLoad(): Boolean {
        val wv = webViewRef ?: return false
        if (welcomeAutoRetryCount >= MAX_WELCOME_AUTO_RETRIES) {
            val attempts = welcomeAutoRetryCount
            Log.w(TAG, "welcome interstitial persisted after $attempts retries")
            Sentry.captureMessage("X DOM: Welcome / Let's go interstitial persisted after auto-retries") { scope ->
                scope.level = SentryLevel.WARNING
                scope.setTag("source", "welcome_interstitial_exhausted")
                scope.setExtra("retriesAttempted", attempts.toString())
            }
            return false
        }
        welcomeAutoRetryCount++
        val attempt = welcomeAutoRetryCount
        val bypassCache = attempt >= 2
        Log.i(TAG, "welcome interstitial — reloading home (attempt=$attempt, bypassCache=$bypassCache)")
        warmReloadJob?.cancel()
        warmReloadJob = null
        cancelWelcomeRetry()
        if (suppressNextHomeBootCoverState.value) {
            warmReloadJob = scope.launch {
                delay(5_500)
                suppressNextHomeBootCoverState.value = false
            }
        } else {
            cancelWarmReload()
            if (!showBootCover) showBootCover = true
            wv.alpha = 0f
            coverDeadline++
        }
        if (bypassCache) {
            welcomeRetryJob = scope.launch {
                delay(WELCOME_RETRY_SECOND_BACKOFF_MS)
                val currentWv = webViewRef ?: return@launch
                val previous = currentWv.settings.cacheMode
                currentWv.settings.cacheMode = WebSettings.LOAD_NO_CACHE
                currentWv.loadUrl(X_HOME)
                currentWv.post { currentWv.settings.cacheMode = previous }
            }
        } else {
            val previous = wv.settings.cacheMode
            wv.settings.cacheMode = WebSettings.LOAD_DEFAULT
            wv.loadUrl(X_HOME)
            wv.post { wv.settings.cacheMode = previous }
        }
        return true
    }

    fun flushPendingFeedSettingsReloadIfNeeded() {
        if (!pendingFeedSettingsReload) return
        if (infoPresented) return
        if (!isFeedHome(pageUrl)) return
        cancelWarmReload()
        pendingFeedSettingsReload = false
        hardReloadFeed(warm = false, markRefresh = false, preserveHomeTab = false)
    }

    fun canRefreshFeedNow(): Boolean {
        if (showBootCover) return false
        if (warmReloadJob != null) return false
        if (!isFeedHome(pageUrl)) return false
        if (scrollYPx[0] > NEAR_TOP_PX) return false
        if (progress in 0f..<1f && progress > 0f) return false
        if (refreshIntervalSeconds > 0) {
            val now = System.currentTimeMillis()
            if (lastFeedRefreshAtMs > 0L &&
                now - lastFeedRefreshAtMs < refreshIntervalSeconds * 1000L
            ) {
                return false
            }
        }
        return webViewRef != null
    }

    /** Automatic refreshes wait until the user has left the feed alone. */
    fun userIsIdle(): Boolean {
        if (infoPresented) return false
        return System.currentTimeMillis() - lastInteractionAtMs[0] >= FeedRefreshIntervalStore.IDLE_MS
    }

    fun requestNearTopAutoRefresh(userInitiated: Boolean = false) {
        if (!userInitiated && refreshIntervalSeconds <= 0) return
        if (!canRefreshFeedNow()) return
        if (!userInitiated && !userIsIdle()) return
        // Pill auto-click already handles “Show N posts” when X paints it.
        // Host-driven refresh must force a network fetch.
        hardReloadFeed(warm = true, preserveHomeTab = true)
    }

    /** Back-to-top only — native header stays visible. */
    fun onWebScroll(scrollY: Int) {
        scrollYPx[0] = scrollY
        val show = scrollY >= SCROLL_TOP_BUTTON_PX
        if (show != showScrollTop) showScrollTop = show
        noteUserInteraction()
    }

    fun onTitleTap() {
        if (scrollYPx[0] <= NEAR_TOP_PX) {
            requestNearTopAutoRefresh(userInitiated = true)
        } else {
            scrollWebToTop()
        }
    }

    var previousHomeFeedMode by remember { mutableStateOf<HomeFeedMode?>(null) }
    LaunchedEffect(filterSettings, fontScale) {
        val prev = previousHomeFeedMode
        previousHomeFeedMode = filterSettings.homeFeedMode
        val resetPickedTab = prev != null && prev != filterSettings.homeFeedMode
        webViewRef?.let {
            XFilterInjector.install(
                it,
                it.context.applicationContext,
                filterSettings,
                fontScale,
            )
            XFilterInjector.applySettingsOnly(
                it,
                filterSettings,
                fontScale,
                resetPickedTab = resetPickedTab,
            )
        }
    }

    LaunchedEffect(infoPresented) {
        if (infoPresented) return@LaunchedEffect
        val opened = filterSettingsWhenInfoOpened
        if (opened != null &&
            feedReloadFingerprint(filterSettings) != feedReloadFingerprint(opened)
        ) {
            filterSettingsWhenInfoOpened = null
            pendingFeedSettingsReload = true
        } else if (opened != null) {
            filterSettingsWhenInfoOpened = null
        }
        flushPendingFeedSettingsReloadIfNeeded()
    }

    LaunchedEffect(filterSettings) {
        if (infoPresented) return@LaunchedEffect
        val opened = filterSettingsWhenInfoOpened ?: return@LaunchedEffect
        if (feedReloadFingerprint(filterSettings) != feedReloadFingerprint(opened)) {
            filterSettingsWhenInfoOpened = null
            pendingFeedSettingsReload = true
            flushPendingFeedSettingsReloadIfNeeded()
        }
    }

    LaunchedEffect(pageUrl, showBootCover, pendingFeedSettingsReload) {
        flushPendingFeedSettingsReloadIfNeeded()
    }

    LaunchedEffect(filterSettings.forYouQualityFilter) {
        if (filterSettings.forYouQualityFilter == ForYouQualityFilterMode.Off) {
            qualityFilterActive = false
            qualityFilteredCount = 0
            revealFilteredSlop = false
        }
    }

    var lastSyncedRssFilters by remember { mutableStateOf<FilterSettings?>(null) }
    LaunchedEffect(filterSettings) {
        val prev = lastSyncedRssFilters
        lastSyncedRssFilters = filterSettings
        if (prev != null && prev != filterSettings) {
            AppGraph.rssFeed.syncFiltersIfActive(filterSettings)
        }
    }

    LaunchedEffect(filterSettings.forYouQualityStrictness) {
        org.evergreenlabs.robin.firebase.FeedQualityService.clearTweetCache()
    }

    fun toggleRevealFilteredSlop() {
        val next = !revealFilteredSlop
        revealFilteredSlop = next
        noteUserInteraction()
        webViewRef?.evaluateJavascript(
            "window.__ROBIN_SET_REVEAL_SLOP__ && window.__ROBIN_SET_REVEAL_SLOP__($next);",
            null,
        )
    }

    // Slightly longer than filter-core's 5s hard reveal (re-armed on page commit).
    // coverDeadline restarts the wait when a welcome-state retry or home commit occurs.
    LaunchedEffect(showBootCover, coverDeadline) {
        if (!showBootCover) {
            webViewRef?.alpha = 1f
            return@LaunchedEffect
        }
        val timeoutMs = if (coverDeadline == 0) 8_500L else 5_500L
        delay(timeoutMs)
        if (showBootCover) {
            // Always lift the CSS boot gate before dropping the native cover so
            // a timeout never exposes a blank hidden page or leaking chrome bar.
            webViewRef?.evaluateJavascript(
                "window.__ROBIN_REVEAL_BOOT__ && window.__ROBIN_REVEAL_BOOT__();",
                null,
            )
            showBootCover = false
            webViewRef?.alpha = 1f
            if (AppGraph.isInitialized) {
                AppGraph.xFilterBundle.recordBootFailure()
            }
        }
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE -> {
                    wasPaused = true
                    isResumed = false
                    cancelWarmReload()
                    cancelWelcomeRetry()
                }
                Lifecycle.Event.ON_RESUME -> {
                    isResumed = true
                    if (wasPaused) {
                        wasPaused = false
                        webViewRef?.let {
                            XFilterInjector.applySettingsOnly(
                                it,
                                liveFilterSettings.value,
                                liveFontScale.floatValue,
                            )
                        }
                        requestNearTopAutoRefresh()
                    }
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            warmReloadJob?.cancel()
            warmReloadJob = null
            cancelWelcomeRetry()
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    val activeBenchmarkCallback = remember {
        mutableStateOf<((org.evergreenlabs.robin.services.BenchmarkResult?) -> Unit)?>(null)
    }

    DisposableEffect(webViewRef) {
        val wv = webViewRef
        if (wv != null) {
            AppGraph.benchmark.registerRunner { onComplete ->
                activeBenchmarkCallback.value = onComplete
                wv.evaluateJavascript(
                    "if (typeof window.__ROBIN_RUN_BENCHMARK__ === 'function') window.__ROBIN_RUN_BENCHMARK__();",
                    null,
                )
            }
        } else {
            AppGraph.benchmark.registerRunner(null)
        }
        onDispose {
            AppGraph.benchmark.registerRunner(null)
        }
    }

    // While foregrounded near the top, periodically self-refresh (same path as resume/title).
    LaunchedEffect(isResumed, refreshIntervalSeconds) {
        if (!isResumed || refreshIntervalSeconds <= 0) return@LaunchedEffect
        while (true) {
            delay(FeedRefreshIntervalStore.POLL_TICK_MS)
            requestNearTopAutoRefresh()
        }
    }

    fun revealBoot(cleanBoot: Boolean = true) {
        showBootCover = false
        suppressNextHomeBootCoverState.value = false
        if (cleanBoot) {
            welcomeAutoRetryCount = 0
            if (AppGraph.isInitialized) {
                AppGraph.xFilterBundle.recordBootSuccess()
            }
        }
        webViewRef?.alpha = 1f
        warmReloadJob?.cancel()
        warmReloadJob = null
    }
    welcomeRetryHolder.value = { retryWelcomeLoad() }
    revealBootHolder.value = { cleanBoot -> revealBoot(cleanBoot) }

    BackHandler(enabled = isVideoFullscreen) {
        videoFullscreen.dismiss()
    }
    BackHandler(enabled = !isVideoFullscreen && canGoBack) {
        webViewRef?.goBack()
    }

    val headerBg = if (isSystemInDarkTheme()) RobinHeaderDark else RobinHeaderLight
    val headerAccent = if (isSystemInDarkTheme()) RobinRedLight else RobinRed
    Column(modifier = modifier.fillMaxSize()) {
        // Compact custom header (TopAppBar paints through status bars and reads too tall).
        Column(
            modifier = Modifier
                .zIndex(1f)
                .background(headerBg),
        ) {
            Spacer(Modifier.windowInsetsTopHeight(WindowInsets.statusBars))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(
                    onClick = { onTitleTap() },
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                    modifier = Modifier
                        .weight(1f)
                        .height(40.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Image(
                            painter = painterResource(R.drawable.ic_robin_mark),
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .size(24.dp)
                                .clip(RoundedCornerShape(5.dp)),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = stringResource(R.string.x_web_feed_title),
                            color = headerAccent,
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (
                        filterSettings.forYouQualityFilter != ForYouQualityFilterMode.Off &&
                        qualityFilterActive &&
                        (qualityFilteredCount > 0 || revealFilteredSlop)
                    ) {
                        val cdText = if (revealFilteredSlop) {
                            stringResource(R.string.hide_filtered_posts, qualityFilteredCount)
                        } else {
                            stringResource(R.string.show_filtered_posts, qualityFilteredCount)
                        }
                        Surface(
                            onClick = { toggleRevealFilteredSlop() },
                            shape = RoundedCornerShape(50),
                            color = if (revealFilteredSlop) {
                                headerAccent.copy(alpha = 0.15f)
                            } else {
                                MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)
                            },
                            border = if (revealFilteredSlop) {
                                BorderStroke(1.dp, headerAccent.copy(alpha = 0.55f))
                            } else {
                                null
                            },
                            modifier = Modifier.semantics {
                                contentDescription = cdText
                            },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(
                                    imageVector = if (revealFilteredSlop) {
                                        Icons.Outlined.Visibility
                                    } else {
                                        Icons.Outlined.VisibilityOff
                                    },
                                    contentDescription = null,
                                    tint = if (revealFilteredSlop) {
                                        headerAccent
                                    } else {
                                        MaterialTheme.colorScheme.onSurfaceVariant
                                    },
                                    modifier = Modifier.size(16.dp),
                                )
                                Text(
                                    text = "$qualityFilteredCount",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (revealFilteredSlop) {
                                        headerAccent
                                    } else {
                                        MaterialTheme.colorScheme.onSurfaceVariant
                                    },
                                )
                            }
                        }
                    }
                    if (showScrollTop) {
                        IconButton(
                            onClick = { scrollWebToTop() },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.KeyboardArrowUp,
                                contentDescription = stringResource(R.string.back_to_top),
                                tint = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                    IconButton(
                        onClick = {
                            Analytics.track("compose_opened")
                            noteUserInteraction()
                            webViewRef?.evaluateJavascript(OPEN_COMPOSE_JS, null)
                        },
                        modifier = Modifier.size(40.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Edit,
                            contentDescription = stringResource(R.string.new_post),
                            tint = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    IconButton(
                        onClick = { reloadCurrentView() },
                        modifier = Modifier.size(40.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = stringResource(R.string.refresh),
                            tint = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    IconButton(
                        onClick = {
                            Analytics.track("settings_opened")
                            filterSettingsWhenInfoOpened = filterSettings
                            chrome.setInfoPresented(true)
                        },
                        modifier = Modifier.size(40.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Settings,
                            contentDescription = stringResource(R.string.settings),
                            tint = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .clipToBounds(),
        ) {
            AndroidView(
                modifier = Modifier
                    .fillMaxSize()
                    .clipToBounds()
                    .webViewMouseHover(webViewRef),
                factory = { ctx ->
                WebView(ctx).apply {
                    // Prevent black surface flash during cold start before first visual paint.
                    alpha = if (showBootCover) 0f else 1f
                    setBackgroundColor(android.graphics.Color.TRANSPARENT)
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    if (org.evergreenlabs.robin.BuildConfig.DEBUG) {
                        WebView.setWebContentsDebuggingEnabled(true)
                    }
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.cacheMode = WebSettings.LOAD_DEFAULT
                    settings.mediaPlaybackRequiresUserGesture = false
                    // Google/Apple SSO uses window.open — must allow and handle it.
                    settings.setSupportMultipleWindows(true)
                    settings.javaScriptCanOpenWindowsAutomatically = true
                    // Mobile Chrome UA so X serves TopNavBar layout (same CSS path as iOS).
                    settings.userAgentString = MOBILE_CHROME_USER_AGENT
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = true
                    settings.textZoom = 100
                    installWebAuthnSuppression(this)

                    CookieManager.getInstance().setAcceptCookie(true)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)

                    addJavascriptInterface(ScrollBridge { onWebScroll(it) }, "RobinScroll")
                    addJavascriptInterface(InteractBridge { noteUserInteraction() }, "RobinInteract")
                    val longPressHandler = Handler(Looper.getMainLooper())
                    var longPressDownX = 0f
                    var longPressDownY = 0f
                    var longPressActive = false
                    val longPressDensity = context.resources.displayMetrics.density.coerceAtLeast(1f)
                    val longPressMaxMovePx = 12f * longPressDensity
                    val longPressRunnable = Runnable {
                        if (!longPressActive) return@Runnable
                        longPressActive = false
                        if (showBootCoverState.value) return@Runnable
                        val currentUrl = url ?: return@Runnable
                        val lowerUrl = currentUrl.lowercase(Locale.US)
                        if (!isXHost(currentUrl) || lowerUrl.contains("/i/flow/") || lowerUrl.contains("/i/jf/")) {
                            return@Runnable
                        }
                        val cssX = (longPressDownX / longPressDensity).toDouble()
                        val cssY = (longPressDownY / longPressDensity).toDouble()
                        val js = String.format(
                            Locale.US,
                            "window.__ROBIN_NATIVE_LONG_PRESS__ && window.__ROBIN_NATIVE_LONG_PRESS__(%.2f, %.2f);",
                            cssX,
                            cssY,
                        )
                        evaluateJavascript(js, null)
                    }
                    fun cancelNativeLongPress() {
                        if (longPressActive) {
                            longPressActive = false
                            longPressHandler.removeCallbacks(longPressRunnable)
                        }
                    }
                    addOnAttachStateChangeListener(object : android.view.View.OnAttachStateChangeListener {
                        override fun onViewAttachedToWindow(v: android.view.View) {}
                        override fun onViewDetachedFromWindow(v: android.view.View) {
                            cancelNativeLongPress()
                        }
                    })
                    setOnTouchListener { _, event ->
                        when (event.actionMasked) {
                            MotionEvent.ACTION_DOWN -> {
                                noteUserInteraction()
                                cancelNativeLongPress()
                                if (event.pointerCount == 1) {
                                    longPressDownX = event.x
                                    longPressDownY = event.y
                                    longPressActive = true
                                    longPressHandler.postDelayed(longPressRunnable, 750L)
                                }
                            }
                            MotionEvent.ACTION_MOVE -> {
                                if (longPressActive) {
                                    if (event.pointerCount > 1 ||
                                        kotlin.math.abs(event.x - longPressDownX) > longPressMaxMovePx ||
                                        kotlin.math.abs(event.y - longPressDownY) > longPressMaxMovePx
                                    ) {
                                        cancelNativeLongPress()
                                    }
                                }
                            }
                            MotionEvent.ACTION_POINTER_DOWN,
                            MotionEvent.ACTION_UP,
                            MotionEvent.ACTION_CANCEL -> cancelNativeLongPress()
                        }
                        false
                    }
                    setOnHoverListener { _, event ->
                        if (event.actionMasked == MotionEvent.ACTION_HOVER_MOVE ||
                            event.actionMasked == MotionEvent.ACTION_HOVER_ENTER
                        ) {
                            noteUserInteraction()
                        }
                        false
                    }
                    addJavascriptInterface(
                        BootBridge(
                            onReady = { nonce ->
                                if (bootNonceGate.onBoot(nonce)) revealBootHolder.value?.invoke(true)
                            },
                            onRetry = { nonce ->
                                if (bootNonceGate.canAcceptRetry(nonce)) {
                                    val started = welcomeRetryHolder.value?.invoke() == true
                                    if (started) {
                                        bootNonceGate.commitRetry(nonce)
                                    } else {
                                        bootNonceGate.clearReject()
                                        webViewRef?.evaluateJavascript(
                                            "window.__ROBIN_REVEAL_BOOT__ && window.__ROBIN_REVEAL_BOOT__();",
                                            null,
                                        )
                                        revealBootHolder.value?.invoke(false)
                                    }
                                }
                            },
                        ),
                        "RobinBoot",
                    )
                    addJavascriptInterface(
                        FactCheckBridge { request ->
                            runCatching {
                                val v = context.getSystemService(Vibrator::class.java)
                                v?.vibrate(VibrationEffect.createOneShot(50, VibrationEffect.DEFAULT_AMPLITUDE))
                            }.onFailure { e ->
                                Log.w(TAG, "Haptic vibration failed", e)
                            }
                            val selectedModel = AppGraph.factCheckModel.selectedModel.value
                            val reqId = request.requestId
                            if (!request.forceDetailed && selectedModel.isDecisionModel && !reqId.isNullOrBlank()) {
                                val targetWebView = webViewRef
                                val sendInline: (JSONObject) -> Unit = { payload ->
                                    targetWebView?.post {
                                        targetWebView.evaluateJavascript(
                                            "window.__ROBIN_SHOW_INLINE_FACT_CHECK__ && window.__ROBIN_SHOW_INLINE_FACT_CHECK__($payload);",
                                            null,
                                        )
                                    }
                                }
                                sendInline(
                                    JSONObject()
                                        .put("requestId", reqId)
                                        .put("state", "loading")
                                        .put("label", "Checking credibility with ${selectedModel.label}…"),
                                )
                                scope.launch {
                                    try {
                                        val outcome = org.evergreenlabs.robin.firebase.GenerativeAIService.factCheckTweet(
                                            text = request.text,
                                            author = request.author,
                                            tweetURL = request.tweetURL,
                                            externalLinks = request.externalLinks,
                                            imageUrls = request.imageUrls,
                                            model = selectedModel,
                                        )
                                        val res = outcome.result
                                        val payload = JSONObject()
                                            .put("requestId", reqId)
                                            .put("state", "result")
                                            .put("score", res.decisionScore ?: res.score.toDouble())
                                            .put("label", res.verdict)
                                        res.decisionSensational?.let { payload.put("sensational", it) }
                                        res.decisionUnsupported?.let { payload.put("unsupported", it) }
                                        res.decisionOpinion?.let { payload.put("opinion", it) }
                                        sendInline(payload)
                                    } catch (e: Exception) {
                                        sendInline(
                                            JSONObject()
                                                .put("requestId", reqId)
                                                .put("state", "error")
                                                .put("message", e.message ?: "Fast check unavailable."),
                                        )
                                    }
                                }
                            } else {
                                activeFactCheck = request
                            }
                        },
                        "RobinFactCheck",
                    )
                    addJavascriptInterface(
                        BenchmarkBridge { raw ->
                            val result = org.evergreenlabs.robin.services.BenchmarkResult.fromJsonString(raw)
                            if (result != null) {
                                AppGraph.benchmark.recordRun(result)
                                android.util.Log.i(
                                    "RobinBenchmark",
                                    "In-App Benchmark Complete: initialLoad=${result.initialLoadMs}ms, " +
                                        "scrollRenderCompletion=${result.scrollRenderCompletionMs}ms, bootReady=${result.bootReady}",
                                )
                            }
                            val cb = activeBenchmarkCallback.value
                            activeBenchmarkCallback.value = null
                            cb?.invoke(result)
                        },
                        "RobinBenchmark",
                    )
                    addJavascriptInterface(
                        SentryBridge(),
                        "RobinSentry",
                    )
                    addJavascriptInterface(
                        FeedQualityBridge(
                            context = context.applicationContext,
                            scope = scope,
                            isAiEnabled = {
                                liveFilterSettings.value.forYouQualityFilter ==
                                    ForYouQualityFilterMode.AI
                            },
                            getStrictness = {
                                liveFilterSettings.value.forYouQualityStrictness.wireValue
                            },
                            getWebView = { webViewRef },
                            onQualityStatus = { active, count, revealed ->
                                qualityFilterActive = active
                                qualityFilteredCount = count
                                revealFilteredSlop = revealed
                            },
                        ),
                        "RobinFeedFilter",
                    )

                    webChromeClient = object : WebChromeClient() {
                        override fun onProgressChanged(view: WebView?, newProgress: Int) {
                            progress = newProgress / 100f
                        }

                        override fun onShowCustomView(
                            view: View?,
                            callback: CustomViewCallback?,
                        ) {
                            videoFullscreen.show(ctx, view, callback)
                        }

                        override fun onHideCustomView() {
                            videoFullscreen.hide()
                        }

                        override fun onCreateWindow(
                            view: WebView?,
                            isDialog: Boolean,
                            isUserGesture: Boolean,
                            resultMsg: Message?,
                        ): Boolean {
                            // Real popup WebView so Google/Apple keep window.opener (no external browser).
                            val host = view ?: return false
                            val context = host.context

                            // Ignore "open in X app" / Chrome bounce window.open nags (parity with iOS).
                            val hitUrl = host.hitTestResult.extra
                            if (!hitUrl.isNullOrBlank()) {
                                rewrittenInAppUrl(hitUrl)?.let { rewritten ->
                                    if (!isAllowedWebViewUrl(rewritten)) {
                                        Log.i(TAG, "popup nag → browser: $rewritten")
                                        openInDefaultBrowser(context, rewritten)
                                    } else {
                                        Log.i(TAG, "popup nag rewrite → $rewritten")
                                        host.loadUrl(rewritten)
                                    }
                                    return false
                                }
                                val scheme = android.net.Uri.parse(hitUrl).scheme?.lowercase(Locale.US).orEmpty()
                                if (scheme.isNotEmpty() &&
                                    scheme != "http" && scheme != "https" &&
                                    scheme != "about" && scheme != "blob"
                                ) {
                                    Log.i(TAG, "ignored popup scheme: $hitUrl")
                                    return false
                                }
                                // window.open from link taps: X uses https://t.co/…
                                // Only Google/Apple OAuth needs a real child WebView.
                                if (scheme == "http" || scheme == "https") {
                                    when {
                                        isOAuthPopupUrl(hitUrl) -> { /* fall through */ }
                                        isXHost(hitUrl) -> {
                                            Log.i(TAG, "popup → main webview: $hitUrl")
                                            host.loadUrl(hitUrl)
                                            return false
                                        }
                                        else -> {
                                            Log.i(TAG, "popup → external browser: $hitUrl")
                                            openInDefaultBrowser(context, hitUrl)
                                            return false
                                        }
                                    }
                                }
                            }

                            val density = context.resources.displayMetrics.density
                            fun dp(v: Int) = (v * density).toInt()

                            val popup = WebView(context).apply {
                                settings.javaScriptEnabled = true
                                settings.domStorageEnabled = true
                                settings.javaScriptCanOpenWindowsAutomatically = true
                                settings.setSupportMultipleWindows(false)
                                // Stock UA — Google often rejects embedded/spoofed mobile UAs.
                                settings.userAgentString = WebSettings.getDefaultUserAgent(context)
                                CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
                                installWebAuthnSuppression(this)
                                if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                                    try {
                                        WebViewCompat.addDocumentStartJavaScript(this, POPUP_CLOSE_HOOK_JS, setOf("*"))
                                    } catch (e: Exception) {
                                        Log.w(TAG, "Failed to install document-start popup close hook", e)
                                    }
                                }
                            }
                            val dialog = Dialog(context, android.R.style.Theme_DeviceDefault_Light_NoActionBar)
                            val root = LinearLayout(context).apply {
                                orientation = LinearLayout.VERTICAL
                                setBackgroundColor(Color.WHITE)
                                layoutParams = ViewGroup.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                )
                            }
                            // Compact Close on the right (matches iOS AuthPopupViewController).
                            val toolbar = FrameLayout(context).apply {
                                setPadding(dp(12), dp(10), dp(12), dp(6))
                            }
                            val close = TextView(context).apply {
                                text = "Close"
                                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                                setTypeface(typeface, Typeface.BOLD)
                                setTextColor(Color.WHITE)
                                background = android.graphics.drawable.GradientDrawable().apply {
                                    setColor(0xFF2196F3.toInt())
                                    cornerRadius = 999f * density
                                }
                                setPadding(dp(12), dp(5), dp(12), dp(5))
                                gravity = Gravity.CENTER
                            }
                            toolbar.addView(
                                close,
                                FrameLayout.LayoutParams(
                                    FrameLayout.LayoutParams.WRAP_CONTENT,
                                    dp(28),
                                    Gravity.END or Gravity.CENTER_VERTICAL,
                                ),
                            )
                            root.addView(
                                toolbar,
                                LinearLayout.LayoutParams(
                                    LinearLayout.LayoutParams.MATCH_PARENT,
                                    LinearLayout.LayoutParams.WRAP_CONTENT,
                                ),
                            )
                            root.addView(
                                popup,
                                LinearLayout.LayoutParams(
                                    LinearLayout.LayoutParams.MATCH_PARENT,
                                    0,
                                    1f,
                                ),
                            )
                            var ssoFinished = false
                            var sawOAuthProvider = false
                            var popupDestroyed = false
                            fun destroyPopupQuietly() {
                                if (popupDestroyed) return
                                popupDestroyed = true
                                // Keep the child WebView alive briefly after dialog dismiss so
                                // in-flight postMessage / BroadcastChannel to opener completes.
                                host.postDelayed({
                                    try {
                                        popup.stopLoading()
                                        popup.destroy()
                                    } catch (_: Exception) {
                                    }
                                }, 400)
                            }
                            fun hasXSessionCookie(): Boolean {
                                val raw = CookieManager.getInstance().getCookie("https://x.com").orEmpty()
                                return raw.contains("auth_token=") || raw.contains("twid=")
                            }
                            /** After GIS window.close, wait for opener JS to set the X session or complete 2FA. */
                            fun pollForSessionThenGoHome() {
                                var attempts = 0
                                val poll = object : Runnable {
                                    override fun run() {
                                        CookieManager.getInstance().flush()
                                        if (hasXSessionCookie()) {
                                            Log.i(TAG, "session cookie ready — loading home")
                                            host.loadUrl(X_HOME)
                                            return
                                        }
                                        // Opener may have already navigated to the feed.
                                        if (isFeedHome(host.url)) {
                                            Log.i(TAG, "host already on feed after GIS")
                                            return
                                        }
                                        attempts++
                                        if (attempts < 120) {
                                            host.postDelayed(this, 500)
                                        } else {
                                            Log.w(
                                                TAG,
                                                "no X session after GIS; host=${host.url}",
                                            )
                                        }
                                    }
                                }
                                host.postDelayed(poll, 500)
                            }
                            /**
                             * Google Identity Services (`gis_transform`) posts the id_token to
                             * `window.opener` then `window.close()`. Navigating/reloading the
                             * host WebView here aborts that handshake.
                             *
                             * The popup Dialog must be shown *before* WebViewTransport delivery so
                             * the child is window-attached and `window.opener` is non-null (same
                             * lesson as the original in-app child WebView / iOS AuthPopup fix).
                             */
                            fun finishSso(reason: String) {
                                if (ssoFinished) return
                                ssoFinished = true
                                CookieManager.getInstance().flush()
                                val hasSession = hasXSessionCookie()
                                Log.i(
                                    TAG,
                                    "SSO finish ($reason) hasSession=$hasSession host=${host.url} " +
                                        "cookies=${CookieManager.getInstance().getCookie("https://x.com")?.take(100)}",
                                )
                                if (dialog.isShowing) {
                                    dialog.dismiss()
                                } else {
                                    destroyPopupQuietly()
                                }
                                when {
                                    hasSession -> host.post { host.loadUrl(X_HOME) }
                                    reason == "popup-x-host" -> host.post { host.loadUrl(X_HOME) }
                                    else -> pollForSessionThenGoHome()
                                }
                            }
                            fun dismissAuthUi() {
                                if (ssoFinished) return
                                if (dialog.isShowing) {
                                    dialog.dismiss()
                                } else {
                                    destroyPopupQuietly()
                                }
                            }
                            fun onPopupUrl(url: String?, finished: Boolean) {
                                if (url.isNullOrBlank() || ssoFinished) return
                                Log.i(TAG, "popup ${if (finished) "finish" else "start"} $url")
                                if (isOAuthPopupUrl(url)) {
                                    sawOAuthProvider = true
                                }
                                if (finished && sawOAuthProvider) {
                                    if (isXHost(url)) {
                                        finishSso("popup-x-host")
                                    } else {
                                        val path = try {
                                            android.net.Uri.parse(url).path.orEmpty().lowercase(Locale.US)
                                        } catch (_: Exception) {
                                            ""
                                        }
                                        if (path == "/gsi/transform" || path == "/gis/transform" || path.endsWith("/transform")) {
                                            // GIS transform posts the token to opener and calls window.close.
                                            // Auto-dismiss as a safety net if window.close was blocked or delayed.
                                            host.postDelayed({
                                                if (!ssoFinished) {
                                                    Log.i(TAG, "GIS transform fallback auto-closing auth popup")
                                                    finishSso("gis-transform-fallback")
                                                }
                                            }, 1200)
                                        }
                                    }
                                }
                            }
                            popup.addJavascriptInterface(
                                object {
                                    @JavascriptInterface
                                    fun close() {
                                        host.post {
                                            Log.i(TAG, "popup JS bridge close invoked sawOAuth=$sawOAuthProvider")
                                            if (sawOAuthProvider) {
                                                finishSso("js-bridge.close")
                                            } else {
                                                dismissAuthUi()
                                            }
                                        }
                                    }
                                },
                                "RobinPopupCloser",
                            )
                            fun injectPopupHooksFallback(v: WebView?) {
                                v?.evaluateJavascript(SUPPRESS_WEBAUTHN_JS, null)
                                v?.evaluateJavascript(POPUP_CLOSE_HOOK_JS, null)
                            }
                            popup.webChromeClient = object : WebChromeClient() {
                                override fun onCloseWindow(window: WebView?) {
                                    Log.i(TAG, "popup onCloseWindow sawOAuth=$sawOAuthProvider")
                                    if (sawOAuthProvider) {
                                        finishSso("window.close")
                                    } else {
                                        dismissAuthUi()
                                    }
                                }
                            }
                            popup.webViewClient = object : WebViewClient() {
                                override fun shouldOverrideUrlLoading(
                                    v: WebView?,
                                    request: WebResourceRequest?,
                                ): Boolean = handleWebNavigation(
                                    v,
                                    request?.url?.toString(),
                                    request?.isForMainFrame ?: true,
                                    isAuthPopup = true,
                                )

                                override fun onPageStarted(v: WebView?, url: String?, favicon: Bitmap?) {
                                    injectPopupHooksFallback(v)
                                    onPopupUrl(url, finished = false)
                                }

                                override fun onPageFinished(v: WebView?, url: String?) {
                                    injectPopupHooksFallback(v)
                                    onPopupUrl(url, finished = true)
                                }
                            }
                            close.setOnClickListener {
                                if (sawOAuthProvider) {
                                    finishSso("close-button")
                                } else {
                                    dismissAuthUi()
                                }
                            }
                            dialog.setContentView(root)
                            dialog.setOnDismissListener {
                                destroyPopupQuietly()
                            }
                            dialog.window?.setLayout(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT,
                            )
                            dialog.window?.setBackgroundDrawable(Color.WHITE.toDrawable())
                            // Show before transport so the child WebView is attached — required
                            // for window.opener (GIS posts the id_token to the opener).
                            dialog.show()

                            val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                            transport.webView = popup
                            resultMsg.sendToTarget()
                            return true
                        }
                    }
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?,
                        ): Boolean = handleWebNavigation(
                            view,
                            request?.url?.toString(),
                            request?.isForMainFrame ?: true,
                        )

                        override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                            pageUrl = url
                            view?.evaluateJavascript(SUPPRESS_WEBAUTHN_JS, null)
                            if (isFeedHome(url)) {
                                if (suppressNextHomeBootCoverState.value) {
                                    // Warm reload: keep suppress until RobinBoot.ready().
                                    // X often fires multiple onPageStarted (redirects);
                                    // clearing on the first one re-shows the spinner cover.
                                } else {
                                    showBootCoverState.value = true
                                }
                            }
                            if (isXHost(url)) {
                                view?.let { XFilterInjector.evaluateIfNeeded(it) }
                            }
                        }

                        override fun onReceivedError(
                            view: WebView?,
                            request: WebResourceRequest?,
                            error: WebResourceError?,
                        ) {
                            if (request?.isForMainFrame == true) bootNonceGate.clearReject()
                        }

                        override fun onPageCommitVisible(view: WebView?, url: String?) {
                            super.onPageCommitVisible(view, url)
                            if (showBootCoverState.value && isFeedHome(url)) {
                                coverDeadline++
                            }
                            view?.let {
                                val nonceGen = bootNonceGate.noteNavigationFinished()
                                it.evaluateJavascript("window.__ROBIN_BOOT_NONCE__||''") { raw ->
                                    val nonce = raw?.trim()?.removeSurrounding("\"") ?: ""
                                    if (bootNonceGate.onDocumentNonce(nonceGen, nonce)) {
                                        revealBootHolder.value?.invoke(true)
                                    }
                                }
                            }
                            if (!showBootCover) {
                                view?.alpha = 1f
                            }
                        }

                        override fun onPageFinished(view: WebView?, url: String?) {
                            pageUrl = url
                            view?.let {
                                val nonceGen = bootNonceGate.noteNavigationFinished()
                                it.evaluateJavascript("window.__ROBIN_BOOT_NONCE__||''") { raw ->
                                    val nonce = raw?.trim()?.removeSurrounding("\"") ?: ""
                                    if (bootNonceGate.onDocumentNonce(nonceGen, nonce)) {
                                        revealBootHolder.value?.invoke(true)
                                    }
                                }
                                it.evaluateJavascript(SCROLL_PROBE_JS, null)
                                if (isXHost(url)) {
                                    XFilterInjector.evaluateIfNeeded(it)
                                    XFilterInjector.applySettingsOnly(
                                        it,
                                        liveFilterSettings.value,
                                        liveFontScale.floatValue,
                                    )
                                }
                                // After login, drop history so system back cannot return to login.
                                if (isFeedHome(url)) {
                                    it.clearHistory()
                                } else {
                                    it.alpha = 1f
                                    showBootCover = false
                                }
                                canGoBack = it.canGoBack()
                            }
                            progress = 1f
                        }

                        override fun doUpdateVisitedHistory(
                            view: WebView?,
                            url: String?,
                            isReload: Boolean,
                        ) {
                            super.doUpdateVisitedHistory(view, url, isReload)
                            pageUrl = url ?: view?.url
                            canGoBack = view?.canGoBack() == true
                        }
                    }

                    XFilterInjector.install(
                        this,
                        ctx.applicationContext,
                        liveFilterSettings.value,
                        AppGraph.fontScale.scale.value,
                    )
                    loadUrl(X_HOME)
                    webViewRef = this
                }
            },
                update = { view ->
                    webViewRef = view
                    canGoBack = view.canGoBack()
                    pageUrl = view.url
                    view.alpha = if (showBootCover) 0f else 1f
                    // Settings / font scale are applied via LaunchedEffect — avoid
                    // re-toggling zoom/classes on every recomposition (paint churn).
                },
                onRelease = { view ->
                    videoFullscreen.hide()
                    view.stopLoading()
                    view.destroy()
                    if (webViewRef === view) webViewRef = null
                },
            )

            if (progress in 0f..<1f && !showBootCover) {
                LinearProgressIndicator(
                    progress = { progress },
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.TopCenter),
                )
            }

            FeedBootCover(visible = showBootCover)
        }
    }

    if (infoPresented) {
        InfoSheet(
            onDismiss = { chrome.setInfoPresented(false) },
            webView = webViewRef,
            onSignOut = {
                cancelWarmReload()
                cancelWelcomeRetry()
                welcomeAutoRetryCount = 0
                showBootCoverState.value = true
                signOutOfX(webViewRef)
            },
        )
    }

    activeFactCheck?.let { req ->
        val selected = AppGraph.factCheckModel.selectedModel.value
        val sheetModel = if (req.forceDetailed && selected.isDecisionModel) {
            AppGraph.factCheckModel.availableModels.value.firstOrNull { !it.isDecisionModel } ?: selected
        } else {
            selected
        }
        FactCheckSheet(
            request = req,
            initialModel = sheetModel,
            onDismiss = { activeFactCheck = null },
        )
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/**
 * Hosts WebView HTML5 fullscreen video (CustomView from [WebChromeClient.onShowCustomView]).
 * X mobile often requests fullscreen on poster tap; without this host the page is told
 * fullscreen is unsupported and playback never leaves the still image.
 */
private class VideoFullscreenController(
    private val onFullscreenChanged: (Boolean) -> Unit,
) {
    private var customView: View? = null
    private var callback: WebChromeClient.CustomViewCallback? = null
    private var activity: Activity? = null

    fun show(context: Context, view: View?, cb: WebChromeClient.CustomViewCallback?) {
        if (view == null) {
            cb?.onCustomViewHidden()
            return
        }
        if (customView != null) {
            // Already fullscreen — reject the new request.
            cb?.onCustomViewHidden()
            return
        }
        val host = context.findActivity()
        if (host == null) {
            cb?.onCustomViewHidden()
            return
        }
        customView = view
        callback = cb
        activity = host
        host.window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        host.addContentView(
            view,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.CENTER,
            ),
        )
        onFullscreenChanged(true)
    }

    fun hide() {
        val view = customView ?: return
        (view.parent as? ViewGroup)?.removeView(view)
        customView = null
        callback = null
        activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        activity = null
        onFullscreenChanged(false)
    }

    /** User pressed back — ask the page to exit fullscreen (triggers [hide] via onHideCustomView). */
    fun dismiss() {
        val cb = callback
        if (cb != null) {
            cb.onCustomViewHidden()
        } else {
            hide()
        }
    }
}
