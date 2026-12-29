package org.evergreenlabs.robin.xfilter

import android.content.Context
import android.util.Log
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.BufferedReader
import java.io.InputStreamReader
import java.nio.charset.StandardCharsets
import org.evergreenlabs.robin.AppGraph
import org.evergreenlabs.robin.R

/**
 * Loads assets/x-filter and injects settings + CSS + JS into a WebView.
 */
object XFilterInjector {
    private const val TAG = "XFilterInjector"
    private const val CSS_ASSET = "x-filter/filter-core.css"
    private const val JS_ASSET = "x-filter/filter-core.js"

    fun buildBootstrapScript(
        context: Context,
        settings: FilterSettings = FilterSettings.Default,
        fontScale: Float = 1f,
    ): String {
        val css: String
        val js: String
        if (AppGraph.isInitialized) {
            val assets = AppGraph.xFilterBundle.activeAssets()
            css = assets.css
            js = assets.js
        } else {
            css = readAsset(context, CSS_ASSET)
            js = readAsset(context, JS_ASSET)
        }
        val cssJson = jsonStringLiteral(css)
        val settingsJson = settings.toJsonObjectLiteral(fontScale)
        return """
            (function(){
              try {
                var h = (location.hostname || '').toLowerCase();
                var onX = h === 'x.com' || h.endsWith('.x.com')
                  || h === 'twitter.com' || h.endsWith('.twitter.com');
                if (!onX) return;

                // Login / SSO flows break under boot gate + chrome hides — leave them alone.
                var path = (location.pathname || '').toLowerCase();
                var href = (location.href || '').toLowerCase();
                if (path.indexOf('/i/flow/') === 0 || href.indexOf('/i/flow/') !== -1 ||
                    path.indexOf('/i/jf/') === 0 || href.indexOf('/i/jf/') !== -1) {
                  try {
                    document.documentElement.setAttribute('data-mt-boot-ready', '1');
                  } catch (eAuth) {}
                  return;
                }

                window.__ROBIN_SETTINGS__ = $settingsJson;
                (function(){
                  if (window.__ROBIN_GQL_CAPTURE_INSTALLED__) return;
                  window.__ROBIN_GQL_CAPTURE_INSTALLED__ = true;
                  var RE = /(https?:\/\/(?:api\.)?(?:x|twitter)\.com(?:\/i\/api)?\/graphql|\/i\/api\/graphql)\/([A-Za-z0-9_-]{8,64})\/(HomeLatestTimeline(?:Query)?)\b/;
                  function cleanBooleans(obj) {
                    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
                    var out = {};
                    var n = 0;
                    var keys = Object.keys(obj);
                    for (var i = 0; i < keys.length; i++) {
                      if (typeof obj[keys[i]] === 'boolean') {
                        out[keys[i]] = obj[keys[i]];
                        n++;
                      }
                    }
                    return n > 0 ? out : null;
                  }
                  function cleanVariables(obj) {
                    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
                    var out = {};
                    var n = 0;
                    var keys = Object.keys(obj);
                    for (var i = 0; i < keys.length; i++) {
                      var k = keys[i];
                      if (k === 'cursor' || k === 'seenTweetIds' || k === 'count') continue;
                      var v = obj[k];
                      if (typeof v === 'boolean' || (typeof v === 'number' && isFinite(v)) || (typeof v === 'string' && v.length <= 64)) {
                        out[k] = v;
                        n++;
                      }
                    }
                    return n > 0 ? out : null;
                  }
                  function record(method, url, body) {
                    try {
                      var m = RE.exec(String(url || ''));
                      if (!m || !m[2] || !m[3]) return;
                      var base = m[1].indexOf('http') === 0 ? m[1] : (location.origin + m[1]);
                      var opName = m[3];
                      var feats = null;
                      var vars = null;
                      var toggles = null;
                      if (typeof body === 'string' && body) {
                        try {
                          var pb = JSON.parse(body);
                          if (pb && pb.features) feats = cleanBooleans(pb.features);
                          if (pb && pb.variables) vars = cleanVariables(pb.variables);
                          if (pb && pb.fieldToggles) toggles = cleanBooleans(pb.fieldToggles);
                        } catch (e1) {}
                      }
                      if (!feats) {
                        var fq = /[?&]features=([^&]*)/.exec(String(url || ''));
                        if (fq) {
                          try { feats = cleanBooleans(JSON.parse(decodeURIComponent(fq[1]))); } catch (e2) {}
                        }
                      }
                      if (!vars) {
                        var vq = /[?&]variables=([^&]*)/.exec(String(url || ''));
                        if (vq) {
                          try { vars = cleanVariables(JSON.parse(decodeURIComponent(vq[1]))); } catch (e2b) {}
                        }
                      }
                      if (!toggles) {
                        var tq = /[?&]fieldToggles=([^&]*)/.exec(String(url || ''));
                        if (tq) {
                          try { toggles = cleanBooleans(JSON.parse(decodeURIComponent(tq[1]))); } catch (e2c) {}
                        }
                      }
                      var prev = window.__ROBIN_HOME_LATEST_GQL__;
                      var same = prev && prev.queryId === m[2];
                      var meta = {
                        queryId: m[2],
                        operationName: opName,
                        method: String(method || (same ? prev.method : null) || 'POST').toUpperCase(),
                        endpointBase: base,
                        features: feats || (same ? prev.features : null),
                        variables: vars || (same ? prev.variables : null),
                        fieldToggles: toggles || (same ? prev.fieldToggles : null)
                      };
                      window.__ROBIN_HOME_LATEST_GQL__ = meta;
                      try { localStorage.setItem('robin:homeLatestGql', JSON.stringify(meta)); } catch (e3) {}
                    } catch (e) {}
                  }
                  try {
                    var origOpen = XMLHttpRequest.prototype.open;
                    XMLHttpRequest.prototype.open = function(method, url) {
                      this.__robinGqlMethod = method;
                      this.__robinGqlUrl = url;
                      if (RE.test(String(url || ''))) record(method, url, null);
                      return origOpen.apply(this, arguments);
                    };
                    var origSend = XMLHttpRequest.prototype.send;
                    XMLHttpRequest.prototype.send = function(body) {
                      if (this.__robinGqlUrl && RE.test(String(this.__robinGqlUrl))) {
                        record(this.__robinGqlMethod, this.__robinGqlUrl, body);
                      }
                      return origSend.apply(this, arguments);
                    };
                  } catch (eX) {}
                  try {
                    var origFetch = window.fetch;
                    if (origFetch) {
                      window.fetch = function(input, init) {
                        try {
                          var url = typeof input === 'string' ? input : (input && input.url);
                          if (RE.test(String(url || ''))) {
                            var method = (init && init.method) || (input && input.method) || 'GET';
                            record(method, url, init && init.body);
                          }
                        } catch (eF) {}
                        return origFetch.apply(this, arguments);
                      };
                    }
                  } catch (eF2) {}
                })();
                // Android Chromium's CSS zoom splits offsetHeight/ResizeObserver (unzoomed)
                // from scrollY/getBoundingClientRect (zoomed), causing X's VirtualScroller
                // to unmount visible tweets mid-viewport. Scale text metrics via CSS instead.
                window.__ROBIN_CSS_FONT_SCALE__ = true;
                if (!document.getElementById('robin-x-filter-css')) {
                  var s = document.createElement('style');
                  s.id = 'robin-x-filter-css';
                  s.textContent = $cssJson;
                  var p = document.head || document.documentElement;
                  if (p) {
                    p.appendChild(s);
                  } else {
                    document.addEventListener('DOMContentLoaded', function(){
                      var p2 = document.head || document.documentElement;
                      if (p2 && !document.getElementById('robin-x-filter-css')) p2.appendChild(s);
                    });
                  }
                }
                var root = document.documentElement;
                if (root) {
                  // Android WebView paint path (see filter-core.css). iOS does not set this.
                  root.classList.add('mt-android-webview');
                  var p = location.pathname || '';
                  var home = p === '/' || p === '/home' || p.indexOf('/home') === 0;
                  if (home) {
                    root.setAttribute('data-mt-home', '1');
                    // Full home navigations re-run bootstrap; mask until filter boot settles.
                    if (!window.__ROBIN_FILTER_INSTALLED__) {
                      root.removeAttribute('data-mt-boot-ready');
                    }
                  } else {
                    root.removeAttribute('data-mt-home');
                    root.setAttribute('data-mt-boot-ready', '1');
                  }
                  var cfg = window.__ROBIN_SETTINGS__ || {};
                  root.classList.toggle('mt-hide-page-header', !!cfg.hidePageHeader);
                  root.classList.toggle('mt-hide-for-you', !!cfg.hideForYouTab);
                  root.classList.add('mt-hide-compose');
                  if (home && cfg.forceFollowing && (cfg.preferLatest || cfg.preferPopular)) {
                    root.setAttribute('data-mt-defer-feed-chrome', '1');
                  }
                  root.style.removeProperty('zoom');
                  root.style.setProperty('-webkit-text-size-adjust', '100%', 'important');
                  root.style.setProperty('text-size-adjust', '100%', 'important');
                }
              } catch (e) {}
              $js
            })();
        """.trimIndent()
    }

    /**
     * Prefer document-start injection when the system WebView supports it;
     * otherwise fall back to evaluateJavascript on page events.
     */
    fun install(
        webView: WebView,
        context: Context,
        settings: FilterSettings = FilterSettings.Default,
        fontScale: Float = 1f,
    ) {
        val script = buildBootstrapScript(context, settings, fontScale)
        (webView.getTag(R.id.robin_x_filter_script_handler) as? ScriptHandler)?.let { prev ->
            runCatching { prev.remove() }
            webView.setTag(R.id.robin_x_filter_script_handler, null)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                val handler = WebViewCompat.addDocumentStartJavaScript(
                    webView,
                    script,
                    setOf(
                        "https://x.com",
                        "https://*.x.com",
                        "https://twitter.com",
                        "https://*.twitter.com",
                    ),
                )
                webView.setTag(R.id.robin_x_filter_script_handler, handler)
                Log.i(TAG, "Installed document-start x-filter script")
                webView.setTag(R.id.robin_x_filter_script, null)
                return
            } catch (e: Exception) {
                Log.w(TAG, "DOCUMENT_START_SCRIPT failed; will evaluate on load", e)
            }
        } else {
            Log.i(TAG, "DOCUMENT_START_SCRIPT unsupported; will evaluate on load")
        }
        webView.setTag(R.id.robin_x_filter_script, script)
    }

    fun applySettingsOnly(
        webView: WebView,
        settings: FilterSettings,
        fontScale: Float = 1f,
        resetPickedTab: Boolean = false,
    ) {
        val json = settings.toJsonObjectLiteral(fontScale)
        val resetPickedTabJs = if (resetPickedTab) {
            """
            window.__ROBIN_USER_PICKED_TAB__ = 0;
            window.__ROBIN_LATEST_OK__ = false;
            try { sessionStorage.removeItem('robin_reload_home_tab'); } catch (eTab) {}
            """.trimIndent()
        } else {
            ""
        }
        webView.evaluateJavascript(
            """
            window.__ROBIN_SETTINGS__ = $json;
            (function(){
              var href = (location.href || '').toLowerCase();
              var path = (location.pathname || '').toLowerCase();
              if (path.indexOf('/i/flow/') === 0 || href.indexOf('/i/flow/') !== -1 ||
                  path.indexOf('/i/jf/') === 0 || href.indexOf('/i/jf/') !== -1) {
                try {
                  document.documentElement.setAttribute('data-mt-boot-ready', '1');
                } catch (e) {}
                return;
              }
              $resetPickedTabJs
              window.__ROBIN_CSS_FONT_SCALE__ = true;
              var cfg = window.__ROBIN_SETTINGS__ || {};
              var s = document.getElementById('robin-x-filter-css');
              if (s) s.disabled = !cfg.hidePromoted;
              var root = document.documentElement;
              if (!root) return;
              root.classList.add('mt-android-webview');
              var p = location.pathname || '';
              var home = p === '/' || p === '/home' || p.indexOf('/home') === 0;
              if (home) root.setAttribute('data-mt-home', '1');
              else root.removeAttribute('data-mt-home');
              root.classList.toggle('mt-hide-page-header', !!cfg.hidePageHeader);
              root.classList.toggle('mt-hide-for-you', !!cfg.hideForYouTab);
              root.classList.add('mt-hide-compose');
              root.classList.toggle('mt-hide-live', !!cfg.hideLiveContent);
              if (home && cfg.forceFollowing && (cfg.preferLatest || cfg.preferPopular) && !window.__ROBIN_LATEST_OK__) {
                root.setAttribute('data-mt-defer-feed-chrome', '1');
              } else {
                root.removeAttribute('data-mt-defer-feed-chrome');
              }
              // Show Topics Tab: restore category tabs and any hidden ancestors.
              if (!cfg.hidePageHeader) {
                var hh = document.querySelectorAll('[data-testid="ScrollSnap-List"], [data-testid="ScrollSnap-SwipeableList"], [role="tablist"]');
                for (var i = 0; i < hh.length; i++) {
                  var el = hh[i];
                  while (el && el !== root) {
                    if (el.getAttribute && el.getAttribute('data-mt-robin-hide') === '1') {
                      el.style.removeProperty('display');
                      el.removeAttribute('data-mt-robin-hide');
                    }
                    el = el.parentElement;
                  }
                }
              }
              root.style.removeProperty('zoom');
              root.style.setProperty('-webkit-text-size-adjust', '100%', 'important');
              root.style.setProperty('text-size-adjust', '100%', 'important');
              if (window.__ROBIN_APPLY_FONT_SCALE__) window.__ROBIN_APPLY_FONT_SCALE__();
            })();
            if (typeof window.__ROBIN_ON_SETTINGS__ === 'function') window.__ROBIN_ON_SETTINGS__();
            """.trimIndent(),
            null,
        )
    }

    fun evaluateIfNeeded(webView: WebView) {
        val script = webView.getTag(R.id.robin_x_filter_script) as? String ?: return
        webView.evaluateJavascript(script, null)
    }

    private fun readAsset(context: Context, path: String): String {
        context.assets.open(path).use { input ->
            BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { reader ->
                return reader.readText()
            }
        }
    }

    private fun jsonStringLiteral(raw: String): String {
        val sb = StringBuilder(raw.length + 16)
        sb.append('"')
        for (ch in raw) {
            when (ch) {
                '\\' -> sb.append("\\\\")
                '"' -> sb.append("\\\"")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append("\\u%04x".format(ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }
}
