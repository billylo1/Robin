import Foundation
import WebKit

/// Loads Resources/x-filter and injects settings + CSS + JS into a WKWebView.
enum XFilterInjector {
    private static let cssResource = "filter-core"
    private static let jsResource = "filter-core"
    private static let subdirectory = "x-filter"

    static func buildBootstrapScript(
        settings: FilterSettings = .default,
        fontScale: Double = 1
    ) -> String {
        let assets = XFilterBundleStore.shared.activeAssets
        let css = assets.css
        let js = assets.js
        let cssJSON = jsonStringLiteral(css)
        let settingsJSON = settings.toJSONObjectLiteral(fontScale: fontScale)
        return """
        (function(){
          try {
            // Never touch Google/Apple (or other) auth documents — spoofing breaks SSO.
            var h = (location.hostname || '').toLowerCase();
            var onX = h === 'x.com' || h.endsWith('.x.com')
              || h === 'twitter.com' || h.endsWith('.twitter.com');
            if (!onX) return;

            // Login / SSO flows break under viewport spoof + boot gate — leave them alone.
            var path = (location.pathname || '').toLowerCase();
            var href = (location.href || '').toLowerCase();
            if (path.indexOf('/i/flow/') === 0 || href.indexOf('/i/flow/') !== -1 ||
                path.indexOf('/i/jf/') === 0 || href.indexOf('/i/jf/') !== -1) {
              try {
                document.documentElement.setAttribute('data-mt-boot-ready', '1');
              } catch (eAuth) {}
              return;
            }

            // Mobile identity for X's shell (UA + width). Hover/pointer stay real so
            // mice work. Phones/iPads use real width; Mac freezes layout at 390 —
            // see forceMobileLayoutScript. Tab forcing only clicks label-verified tabs.
            \(Self.forceMobileLayoutScript)
            \(Self.homeLatestGqlCaptureScript)
            window.__ROBIN_SETTINGS__ = \(settingsJSON);
            // Scale text metrics deterministically via CSS (font-size + line-height)
            // and lock text-size-adjust to 100% so WebKit's TextAutosizer cannot
            // randomly inflate text across restarts, resizes, or resumes.
            window.__ROBIN_CSS_FONT_SCALE__ = true;
            if (!document.getElementById('robin-x-filter-css')) {
              var s = document.createElement('style');
              s.id = 'robin-x-filter-css';
              s.textContent = \(cssJSON);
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
              root.style.removeProperty('zoom');
              root.style.setProperty('-webkit-text-size-adjust', '100%', 'important');
              root.style.setProperty('text-size-adjust', '100%', 'important');
              // Following sort (Recent or Popular) needs TopNavBar; defer CSS hide until filter confirms it.
              if (home && cfg.forceFollowing && (cfg.preferLatest || cfg.preferPopular)) {
                root.setAttribute('data-mt-defer-feed-chrome', '1');
              }
            }
          } catch (e) {}
          \(js)
        })();
        """
    }

    /// Document-start: mobile UA + width spoof so X prefers the mobile shell.
    /// Pointer / hover media queries stay honest so mice and trackpads still get
    /// mouseover. On Mac (Designed for iPhone/iPad), freeze layout identity at
    /// phone width — a wide WebView otherwise mounts desktop/hybrid DOM while
    /// Robin hides those rails, producing a blank primary column. On device, use
    /// real `device-width` so landscape / tablet feeds can widen (desktop ≥1000px
    /// breakpoints stay off).
    private static var forceMobileLayoutScript: String {
        let freezeMac = ProcessInfo.processInfo.isiOSAppOnMac
        return """
        (function(){
          if (window.__ROBIN_FORCE_MOBILE__) return;
          window.__ROBIN_FORCE_MOBILE__ = true;
          try {
            function def(obj, prop, val) {
              try {
                Object.defineProperty(obj, prop, {
                  get: function(){ return val; },
                  configurable: true
                });
              } catch (e) {}
            }
            def(navigator, 'maxTouchPoints', 5);
            def(navigator, 'platform', 'iPhone');
            var ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
            def(navigator, 'userAgent', ua);
            def(navigator, 'appVersion', ua);
            var freezeMac = \(freezeMac);
            var W = 390;
            var H = 844;
            function layoutW() {
              if (freezeMac) return W;
              try {
                if (window.visualViewport && visualViewport.width)
                  return Math.round(visualViewport.width);
              } catch (e0) {}
              return Math.round(
                window.innerWidth ||
                (document.documentElement && document.documentElement.clientWidth) ||
                W
              );
            }
            if (freezeMac) {
              def(window, 'innerWidth', W);
              def(window, 'innerHeight', H);
              def(window, 'outerWidth', W);
              def(window, 'outerHeight', H);
              try {
                def(screen, 'width', W);
                def(screen, 'height', H);
                def(screen, 'availWidth', W);
                def(screen, 'availHeight', H);
              } catch (e1) {}
            }
            var orig = window.matchMedia.bind(window);
            window.matchMedia = function(query) {
              var q = String(query || '').toLowerCase();
              function mql(matches) {
                return {
                  matches: matches,
                  media: query,
                  onchange: null,
                  addListener: function(){},
                  removeListener: function(){},
                  addEventListener: function(){},
                  removeEventListener: function(){},
                  dispatchEvent: function(){ return false; }
                };
              }
              var lw = layoutW();
              var max = q.match(/max-width:\\s*(\\d+)/);
              if (max) return mql(lw <= parseInt(max[1], 10));
              var min = q.match(/min-width:\\s*(\\d+)/);
              if (min) {
                var minW = parseInt(min[1], 10);
                // Never claim desktop shell breakpoints; keep mobile/tablet chrome.
                if (minW >= 1000) return mql(false);
                return mql(lw >= minW);
              }
              // Do not spoof pointer/hover. Mice and trackpads are valid on phones,
              // iPads, and Mac — X needs the real capability so mouseover / :hover work.
              // Mobile shell is enforced via UA + width breakpoints above, not by lying
              // about (hover: none) / (pointer: coarse).
              try { return orig(query); } catch (e) { return mql(false); }
            };
            var desiredViewport = freezeMac
              ? ('width=' + W + ', initial-scale=1, maximum-scale=1, user-scalable=no')
              : 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no';
            function ensureViewport() {
              var head = document.head || document.documentElement;
              if (!head) return;
              var meta = document.querySelector('meta[name="viewport"]');
              if (!meta) {
                meta = document.createElement('meta');
                meta.setAttribute('name', 'viewport');
                meta.setAttribute('content', desiredViewport);
                head.appendChild(meta);
              } else if (meta.getAttribute('content') !== desiredViewport) {
                meta.setAttribute('content', desiredViewport);
              }
            }
            ensureViewport();
            var vpHeadObserved = false;
            var vpObserver = new MutationObserver(function() {
              ensureViewport();
              if (document.head && !vpHeadObserved) {
                vpHeadObserved = true;
                vpObserver.observe(document.head, { childList: true });
              }
            });
            vpObserver.observe(document.documentElement, { childList: true });
            if (document.head) {
              vpHeadObserved = true;
              vpObserver.observe(document.head, { childList: true });
            }
          } catch (e) {}
        })();
        """
    }

    /// Captures non-secret HomeLatestTimeline GraphQL metadata (queryId, operationName,
    /// features, static Relay variables, fieldToggles, method) independently of OTA
    /// x-filter bundle versions so Following RSS Feed creation always sends the live
    /// X GraphQL signature.
    private static var homeLatestGqlCaptureScript: String {
        """
        (function(){
          if (window.__ROBIN_GQL_CAPTURE_INSTALLED__) return;
          window.__ROBIN_GQL_CAPTURE_INSTALLED__ = true;
          var RE = /(https?:\\/\\/(?:api\\.)?(?:x|twitter)\\.com(?:\\/i\\/api)?\\/graphql|\\/i\\/api\\/graphql)\\/([A-Za-z0-9_-]{8,64})\\/(HomeLatestTimeline(?:Query)?)\\b/;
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
        """
    }

    /// Document-start user script for x.com / twitter.com navigations in this web view.
    static func makeUserScript(
        settings: FilterSettings = .default,
        fontScale: Double = 1
    ) -> WKUserScript {
        WKUserScript(
            source: buildBootstrapScript(settings: settings, fontScale: fontScale),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
    }

    static func applySettingsOnly(
        to webView: WKWebView,
        settings: FilterSettings,
        fontScale: Double = 1,
        resetPickedTab: Bool = false
    ) {
        let json = settings.toJSONObjectLiteral(fontScale: fontScale)
        let resetPickedTabJS = resetPickedTab
            ? """
            window.__ROBIN_USER_PICKED_TAB__ = 0;
            window.__ROBIN_LATEST_OK__ = false;
            try { sessionStorage.removeItem('robin_reload_home_tab'); } catch (eTab) {}
            """
            : ""
        let script = """
        window.__ROBIN_SETTINGS__ = \(json);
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
          \(resetPickedTabJS)
          var cfg = window.__ROBIN_SETTINGS__ || {};
          var s = document.getElementById('robin-x-filter-css');
          if (s) s.disabled = !cfg.hidePromoted;
          var root = document.documentElement;
          if (!root) return;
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
          window.__ROBIN_CSS_FONT_SCALE__ = true;
          root.style.removeProperty('zoom');
          root.style.setProperty('-webkit-text-size-adjust', '100%', 'important');
          root.style.setProperty('text-size-adjust', '100%', 'important');
          if (window.__ROBIN_APPLY_FONT_SCALE__) window.__ROBIN_APPLY_FONT_SCALE__();
        })();
        if (typeof window.__ROBIN_ON_SETTINGS__ === 'function') window.__ROBIN_ON_SETTINGS__();
        """
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    static func loadResource(named name: String, extension ext: String) -> String {
        let url =
            Bundle.main.url(forResource: name, withExtension: ext, subdirectory: subdirectory)
            ?? Bundle.main.url(forResource: name, withExtension: ext)
        guard let url, let data = try? Data(contentsOf: url),
              let text = String(data: data, encoding: .utf8)
        else {
            assertionFailure("Missing x-filter resource \(name).\(ext)")
            return ""
        }
        return text
    }

    private static func jsonStringLiteral(_ raw: String) -> String {
        if let data = try? JSONEncoder().encode(raw),
           let str = String(data: data, encoding: .utf8)
        {
            return str
        }
        var out = "\""
        for ch in raw {
            switch ch {
            case "\\": out += "\\\\"
            case "\"": out += "\\\""
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if ch.unicodeScalars.first!.value < 0x20 {
                    out += String(format: "\\u%04x", ch.unicodeScalars.first!.value)
                } else {
                    out.append(ch)
                }
            }
        }
        out += "\""
        return out
    }
}
