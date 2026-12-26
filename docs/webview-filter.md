# WebView filter (Android + iOS)

Primary mobile UI is an in-app `x.com` session with an injected filter core (Following by default, optional For You; hide ads / page chrome), adapted from [minimal-twitter](https://github.com/typefully/minimal-twitter) (MIT).

Desktop remains a normal browser + extension (out of scope).

## Shared filter core

Keep these trees in sync (same JS/CSS behavior):

| Platform | Path |
|----------|------|
| Android | [`android/app/src/main/assets/x-filter/`](../android/app/src/main/assets/x-filter/) |
| iOS | [`ios/Robin/Resources/x-filter/`](../ios/Robin/Resources/x-filter/) |

Host sets `window.__ROBIN_SETTINGS__` before `filter-core.js` runs. CSS id: `robin-x-filter-css`.

## Platform hosts

| | Android | iOS |
|--|---------|-----|
| Screen | `XWebFeedScreen` | `XWebFeedView` |
| Inject | `XFilterInjector` + document-start (`androidx.webkit`) | `XFilterInjector` + `WKUserScript` `.atDocumentStart` |
| Settings | `FilterSettingsStore` (DataStore) | `FilterSettingsStore` (UserDefaults) |
| Text size | `FontScaleStore` → `html` zoom | `FontScaleStore` → `html` `-webkit-text-size-adjust` (WKWebView text ignores `zoom`); on iOS-app-on-Mac also scales X's fixed px `line-height` rules |
| Sign out | clear cookies / `WebStorage` → login URL | `WKWebsiteDataStore` → login URL |
| Layout | Mobile Chrome UA (best-effort) | iPhone Safari UA + `preferredContentMode = .mobile` + document-start mobile identity spoof; on device viewport uses `device-width` (desktop ≥1000px breakpoints forced off); on Mac (`isiOSAppOnMac`) layout identity is frozen at 390px so X mounts the mobile shell |
| Boot cover | Native overlay + `RobinBoot.ready()` | Native overlay + `mtBoot` script message |
| Benchmark | `BenchmarkStore` (SharedPreferences) + ADB broadcast | `RobinBenchmarkStore` (UserDefaults) + ScriptMessageHandler |

X may still try **desktop** chrome on wide WebViews. iOS injects a force-mobile script (mobile UA; blocks ≥1000px desktop breakpoints). Pointer / hover media queries are **not** spoofed — mice and trackpads on phones, iPads, and Mac must report real `(hover: hover)` / `(pointer: fine)` so mouseover and CSS `:hover` work. **Phones/iPads/wide screens** lay out to the full WebView width with no max-width cap (and collapse empty desktop side rails on `/home`). **Mac Designed-for-iPhone/iPad** freezes `innerWidth` / viewport at phone size — a wide Mac WebView otherwise mounts desktop/hybrid DOM while Robin hides those rails, which blanks the feed; if X's CSS still renders a wide-screen layout, filter-core expands the feed column wrappers to fill the window. On Android, Compose’s `AndroidView` interop can drop mouse hover; the feed screen synthesizes `ACTION_HOVER_*` into the WebView from Compose pointer events. On home, X’s avatar / logo / Subscribe row is always hidden — the native Robin header replaces it. That row and the category tab strip often share `TopNavBar` / `header[role="banner"]` (the strip mounts after first paint), so those containers are hidden only when they do not contain the tabs; otherwise JS removes the avatar row and leaves the strip. `hidePageHeader` gates the category tab list (`ScrollSnap-List`); Settings “Show Feed Tab” (default off) shows those tabs without bringing back the avatar row. Desktop left/right rails stay hidden and `primaryColumn` expands. Home tab forcing only clicks label-verified For You / Following controls.

### Boot gate (initial launch)

While filter-core settles the chosen home tab (Following or For You) / Latest / chrome hides, `html[data-mt-home="1"]:not([data-mt-boot-ready="1"]) body` keeps the page invisible with `opacity: 0 !important; visibility: hidden !important; pointer-events: none !important` (using `opacity: 0` in addition to `visibility: hidden` so descendants with explicit `visibility: visible`, such as X’s active tab underline bar, cannot bleed through). Bootstrap removes `data-mt-boot-ready` on every full navigation; `applySettingsOnly` must not. Both classic (`HomeLatestTimeline` / `article[data-testid="tweet"]`) and `x-web` Relay (`HomeLatestTimelineQuery` / `<article>` tweet containers) are recognized so boot reveals as soon as the first tweet mounts. While hidden before first tweet mount, incremental mutation ticks defer layout-measuring chrome/compose walks and `revealBoot()` applies chrome hides and full-width layout synchronously right before setting `data-mt-boot-ready="1"` and notifying the host (`webkit.messageHandlers.mtBoot` / `RobinBoot.ready()`). Hosts show a brief “Preparing feed…” cover over the WebView until that signal; on iOS, `XWebViewPreloader` starts `WKWebView` creation and `https://x.com/home` loading inside `AppDelegate.didFinishLaunchingWithOptions` in parallel with SDK init and SwiftUI layout, and user scripts inject `forMainFrameOnly: true`. Native boot-cover timeouts use an 8.5s cold-start cap that re-arms to 5.5s on home document commit (`didCommit` / `onPageCommitVisible`) so slow cold connects do not drop the cover before JS’s 5s hard reveal, and always invoke `window.__ROBIN_REVEAL_BOOT__()` on timeout so the cover never exposes a hidden page.

iOS arms the cover from the **pending main-frame URL** (captured in `decidePolicyFor`) as well as `webView.url`, because during back-to-home provisional navigation `webView.url` can still be the status page.

A cache-bypassing `/home` load sometimes commits X’s logged-in empty state (“Welcome to X!” / “Let’s go!”) instead of the timeline; a follow-up load returns the feed. Filter-core waits until the first home-timeline **response** body completes before clicking Following or Recent, so a tab click cannot abort that response into the empty state. `isWelcomeInterstitial()` checks `emptyState` testids, primary-column headings/CTAs (including `"Let's go!"` / `"Let’s go!"` and connect-people links), and onboarding dialogs over an empty `/home` timeline. The welcome interstitial is not treated as a settled feed. If that copy persists for ~1s with no posts (backed by a one-shot timer and boot-deadline coordination so slow loads do not flash the interstitial), filter-core asks the host (`mtRetry` / `RobinBoot.retry()`) to reload `/home` under the boot cover or warm reload state (up to 2 automatic retries per refresh: first with default cache, then after a ~500ms backoff with cache bypass). Clean feed boots and SPA leave/return transitions reset the retry state, and if both retries still see the interstitial, the host logs a Sentry warning, clears the nonce gate without poisoning subsequent boots, and calls `window.__ROBIN_REVEAL_BOOT__()` to lift the cover.

### Near-top auto-refresh (newer posts)

X’s mobile web does not reliably surface newer posts while Robin sits at the top of Following. Hosts auto-refresh when:

- The app returns to the foreground (`scenePhase` / `ON_RESUME`), or
- The user taps the Robin title while already near the top (`scrollY ≤ ~80`), or
- While foregrounded and near the top, a ~15s poll tick runs the same refresh path (no user action required)

Guards: feed home only, near top, not mid-load / boot cover, cooldown equal to the Settings **Auto-refresh** interval (Off / 30s / 1 min / 2 min / 5 min; default 5 min). Automatic triggers (poll, foreground return) also require the user to be idle: no touch, scroll, key, wheel, or pointer movement in the feed for ~20s (reported by the scroll probe via `mtInteract` / `RobinInteract`, plus a native touch listener on Android), and Settings not open. Title tap is user-initiated and skips the idle check. Off disables poll and foreground auto-refresh; title tap and the toolbar Refresh button still work.

Flow: warm hard-reload of `https://x.com/home` with cache bypass (`reloadIgnoringLocalCacheData` / `LOAD_NO_CACHE`). Soft “Show N posts” clicks stay in filter-core’s MutationObserver auto-click path — host-driven refresh no longer goes through `__ROBIN_SOFT_REFRESH_FEED__`, because SPA `reload()` often reused a cached document and left the same stale Following posts in place. Warm reloads bypass local cache and update in place under the top progress indicator without freezing image snapshots or animating crossfades.

While near the top of Following, filter-core also **auto-clicks** X’s own “Show N posts” pill as soon as it appears (MutationObserver tick, 2.5s throttle) — same affordance as desktop/mobile web, without waiting for a native refresh. That control often sits inside TopNavBar / sticky chrome that Robin hides; discovery ignores visibility and briefly clears those hides (`data-mt-reveal-feed-chrome`) for the click, then restores chrome.

Title tap while scrolled down still only scrolls to top. The toolbar Refresh button reloads the current view in place (staying on non-home routes via origin-bypass reload, and preserving any active non-default `/home` tab across `/home` reloads via short-lived `sessionStorage`, while Settings-driven reloads clear the preserved tab to apply the newly chosen default feed).

**Mac (iOS app on Mac):** keep polling while `.inactive` as well (window often stays visible without being key). Stop only on `.background` / disappear.

### Leave-home chrome cleanup

`hidePageHeaderFallback` / `hideComposeButtonFallback` mark nodes with `data-mt-robin-hide` when applying inline `display: none`. On SPA leave-home, `clearRobinHides()` removes those styles so a shared timeline ancestor is not left blank after back from a post.

Opening a post snapshots the feed scroll offset, and the tapped row’s distance from the top of the viewport, on pointer-down — before the tap scrolls that row upward. Returning to home puts the header-hide flags back immediately and pins that snapshot until the home tab row is gone again. Scroll-idle used to replace the snapshot with a raw scroll offset before that row was removed, so the posts landed about one tab-row higher. Scrolling the open post does not discard the snapshot. A real drag, wheel, or key on the feed cancels the pin.

### Caught-up marker (Instagram-style)

When browsing the Following timeline, filter-core tracks the most recent (topmost) post viewed during each session. On subsequent visits (after an app restart, feed refresh, or >15m idle backgrounding), an in-feed marker is placed right above that post, but only when newer posts sit above it. If the user opens the feed already caught up, the banner is not shown at the top:
- Checkmark icon with copy: **You're all caught up** / *You've seen all new posts from last time*.
- Clearly demarcates newly posted tweets from tweets already viewed in the previous visit.
- Seamlessly attached to the target post and virtualizes with the feed.
- If the exact post was deleted or removed, gracefully falls back to the first post older than the target timestamp.
- Automatically cleans up when navigating away from the home timeline.

### Long-press to fact-check

Long-pressing on any tweet article (`article[data-testid="tweet"]`) triggers an AI-powered credibility analysis:
- **Gesture timing**: 750ms hold timer initiated on primary `pointerdown` (with early native `contextmenu` events suppressed without prematurely triggering fact-check before 750ms). Automatically cancelled if the finger moves >12px (`pointermove`/`touchmove`), on `pointerup` / `pointercancel` / `touchend` / `touchcancel` / `click`, on multi-touch, scroll/wheel, `keydown`, `blur`, `visibilitychange` (hidden), or SPA navigation (`history.pushState`/`replaceState`/`popstate`). Ignored on interactive controls and media (`button`, `input`, `textarea`, `select`, `[contenteditable="true"]`, `video`, `audio`, `[data-testid="videoComponent"]`). Native text-selection, touch callout, and link/image dragging are suppressed on tweet articles so ~500ms OS gestures do not abort the 750ms hold (editable inputs keep text selection). On iOS, `WKWebView` also disables `allowsLinkPreview` and attaches a native 750ms `UILongPressGestureRecognizer` (`allowableMovement = 12`, simultaneous with `WKContentView` touch recognizers but not pan/pinch/edge-back gestures) that invokes `window.__ROBIN_NATIVE_LONG_PRESS__(x, y)` with 500ms deduplication so holds survive iOS `WKContentView`'s ~500ms `touchcancel`/`pointercancel`.
- **Visual feedback**: Injected CSS class `.robin-factcheck-pulse` performs a subtle breathing scale and opacity pulse on the target article for 600ms. Native context menu is suppressed for 800ms.
- **Tweet data extraction**: Extracts text (including nested quoted tweets via `data-testid="quoteTweet"`), author user name/handle, canonical tweet URL (`https://x.com/i/status/<statusId>`), and out-links (`t.co` and card URLs).
- **Native bridge**: Sends the structured JSON payload to the native platform via `window.webkit.messageHandlers.robinFactCheck.postMessage(payload)` on iOS and `window.RobinFactCheck.factCheck(jsonString)` on Android.
- **Native feedback & sheet**: Host fires medium haptic feedback on iOS (`UIImpactFeedbackGenerator`) / haptic vibration on Android, and presents a native fact-check sheet that contacts Gemini 3.8 Flash via Firebase AI Logic.

## Defaults

All filter toggles default **on**; page header hide **on** (default to hide in-webview category tabs; toggle “Show Feed Tab” in Settings to keep those tabs — avatar / logo / Subscribe stay hidden either way); X’s compose FAB is always hidden (native header New post); live / Spaces / broadcast promo hide **on** (`hideLiveContent`). Home feed defaults to **Following (by time)** (`forceFollowing`, `hideForYouTab`, `preferLatest` all true; `preferPopular` false). Settings offers three modes: Following (by time), Following (popular) (`forceFollowing` / `hideForYouTab` / `preferPopular` true, `preferLatest` false), and For You (clears `forceFollowing` / `hideForYouTab` / `preferLatest` / `preferPopular`). Font scale defaults to **1.0** (100%), max **2.0**.

`hideKeywords` is a device-local list of words and phrases (default empty, so nothing extra is hidden). A post is hidden when its tweet text, author display name/handle (`User-Name`), link/article card (`card.wrapper`, `twitterArticleReadView`), or repost header (`socialContext`) includes a keyword as a whole word or phrase (`cat` hides `the cat.` and does not hide `category` or `@catherine`; camelCase/digit compounds like `@AnthropicAI` and `Claude4` also match, and CJK phrases match inside unspaced sentences). The status permalink you opened stays visible; matching replies still hide.

`allowedLanguages` is a device-local list of ISO 639-1 language codes (default empty, which allows all languages). When one or more languages are specified (e.g. `['en', 'zh']`), posts in other languages are hidden with `data-mt-language-hide`. Detection uses X's DOM `lang` attribute on `tweetText` nodes with Unicode script fallback (e.g. CJK ideographs for Chinese, Kana for Japanese, Hangul for Korean) for `lang="und"` or untagged posts. Media-only posts, undetermined text, and focal post permalinks remain visible. Quote tweets with commentary in an allowed language remain visible.

`forYouQualityFilter` controls low-quality post filtering on the algorithmic **For You** (`HomeTimeline`) and category/list/community/topic (`GenericTimelineById`, `ListLatestTweetsTimeline`, `CommunityTweetsTimeline`, `TopicTimeline`) feeds on `/home` and `/i/(lists|communities|topics)` (`"off"` | `"local"` | `"ai"`, default `"ai"`). It is inert on the **Following** (`HomeLatestTimeline`) timeline and profile/search pages, keeps cached tab switches in sync immediately via DOM tab state, and never hides accounts the user follows, ads (handled separately by `hidePromoted`), or focal status permalinks:
- **Tier 0 (Local Cache)**: In-memory 24h tweet verdict LRU + persistent 14-day author-reputation cache for confirmed `accountWide` aggregator/bot handles and 2-strike repeat-offender promotions (`authorStrikes`).
- **Tier 1 (Local Heuristics, `<1 ms`, `\$0`)**: Synchronous checks on intercepted timeline metadata including `note_tweet.entity_set` (7+ hashtags with `< 350` chars non-hashtag prose, 8+ non-reply body `@mentions` as `mention_pod_spam`, 4+ hashtags with `by @`/`via @`/`credit:` attribution, explicit DM/comment/RT/`drop a <emoji>` bait CTAs, trivial `<= 28`-char hype replies without media/links, explicit bot/parody/promo bios including `ai bot`/`news bot`/`repost bot`/`auto-posting`), plus weighted bot-account scoring (`score >= 4`, exempting `Business`/`Government` verified orgs, and exempting established `>= 5000`-follower accounts unless they use a generic or `7+`-digit bot handle) combining auto-generated/long-digit handles (`+4` for generic/`7+` trailing digits/`>= 7` digits at `>= 50%` of handle, `+2` for 5–6 trailing digits), underscore display names paired with `3+` trailing digits (`+1`), missing/symbol/placeholder/single-token-numeric display names (`+2`), one-word non-CJK display names (`+1`, skipped when already penalized as no real name), default egg avatars (`+2`), empty bios (`+1`), follow-farm ratios (`+2`), high posting velocity (`+2`/`+3`), and fresh/near-zero audience (`+1` capped) under `"bot_handle"` / `"bot_profile"` / `"bot_account"`.
- **Tier 2 (Smart AI, default `gemini-decision-2`, configurable via Firebase Remote Config `feed_quality_decision_model` / `FEED_QUALITY_DECISION_MODEL`)**: Remaining unfollowed, uncached posts are batched (up to 20 per timeline page with head+tail text sampling and optional author velocity, `numeric_handle`, `default_avatar`, `one_word_name`, `no_bio`, and link domain signals) over `webkit.messageHandlers.robinFeedFilter` (iOS) / `RobinFeedFilter.classifyBatch` (Android) to the App-Check-verified `classifyForYouFeed` Cloud Function v2, which evaluates `choice` + `accountWide` (`noul`) plus factual credibility (`unfactual_claim`) and argument validity (`invalid_argument`) questions in a single forward pass via the Gemini Decisions API (`POST /v1beta/decisions`) without penalizing unfamiliar recent releases, opinions, or humor. A user-configurable `strictness` setting (`relaxed`, `balanced` default, `strict`) adjusts per-category `P(keep)` thresholds (e.g., `balanced`: `non_human_aggregator` / `engagement_bait` < 0.35, `ai_slop` < 0.22, `useless_comment` < 0.20, `unfactual_claim` >= 0.80, `invalid_argument` >= 0.85; `strict` raises `P(keep)` cutoffs and flags borderline `keep` choices via the highest non-keep category; `relaxed` lowers cutoffs and raises `noul` thresholds), adds a corresponding prompt hint for `relaxed`/`strict`, and clears the in-memory tweet cache on change. `retryIds` recovery keeps filtering resilient. Verdicts return via `window.__ROBIN_APPLY_FEED_FILTER__`, collapsing matched cells (`data-mt-quality-hide="1"`, `aria-hidden="true"`) to a virtualizer-safe `1px` box (`> * { display: none !important; }` in CSS) with a debounced double-`requestAnimationFrame` `window.scroller._update()` nudge so X's `VirtualScroller` repacks cleanly without blank gaps or corrupted scroll anchors. Scroll-jump protection skips cells completely or partially above the viewport (`top < 0`), skips in-viewport cells while scrolled (`scrollY > 4 && top < viewportH`) across both async verdicts and background DOM mutation ticks, and defers mid-fling updates until scrolling goes idle. A per-device cap of 25 AI batches/day falls back silently to Tier 1 local heuristics.

On home, `hidePromoted` (default `true`) removes promoted posts and ads via a 3-layer pipeline: (1) GraphQL response interception (`window.fetch` and `XMLHttpRequest` across `HomeTimeline`, `HomeLatestTimeline`, `TweetDetail`, `SearchTimeline`, `UserTweets`, etc.) prunes `promotedMetadata` / `promoted-tweet-*` / `Promoted` entries before React renders them and caches their tweet IDs; (2) DOM and React Fiber classification (`cellIsPromotedAd`) catches any remaining ad cells via cached GraphQL IDs, `placementTracking` wrappers around `<article>`, impression pixels, promoted/boosted icons, top-right `"Ad"`/`"Promoted"` header badges adjacent to `[data-testid="caret"]`, footer disclosures, and React fiber props, collapsing matched cells (`data-mt-ad-hide="1"`, `aria-hidden="true"`) to a virtualizer-safe `1px` box while keeping organic video tweets (inner `placementTracking`) and user's own `quick_promote_web` links intact; (3) first-paint CSS rules in `filter-core.css` collapse `[data-mt-ad-hide="1"]`, `placementTracking` wrappers, and impression-pixel cells to `1px`.

On home, `hideLiveContent` adds `mt-hide-live` on `html` and hides live / broadcast / Spaces / event promo chips (including magenta “+N · Event” banners inside tweets) plus dedicated live promo rows, while leaving normal tweet bodies intact.

`preferLatest` (Following by time) and `preferPopular` (Following popular) apply only in **Following** modes. Both watch the home feed request X sends: Following → Popular and Following → Recent both call the `HomeLatestTimeline` GraphQL op; only the `enableRanking` variable differs (`true` = Popular, `false` = Recent). `HomeTimeline` (For you) counts as ranked, and `preferPopular` waits specifically for `HomeLatestTimeline`'s own `enableRanking` signal so a ranked For You response cannot falsely satisfy Following Popular before Following loads. When the Following sort does not match the desired mode, filter-core follows Minimal Twitter’s click chain: open the Following sort control and choose **Recent** or **Popular** (desktop: Timeline options / Top Tweets / Latest Tweets). Until a matching request is confirmed, `data-mt-defer-feed-chrome` keeps `TopNavBar` visible so that control can be clicked. The chronological caught-up marker and repost-time labels only run in **Following (by time)**.

Recent is ordered by *activity* time. Reposts show the original post’s age and reply threads show their older parent first, so visible timestamps can look out of order even when the feed is chronological.

## Login / SSO

Google and Apple sign-in use `window.open`. Hosts present a **real in-app child WebView** (`WKUIDelegate.createWebViewWith` / `WebChromeClient.onCreateWindow`) so `window.opener` works — do **not** fold into the main frame or hand off to Safari/Chrome. Filter scripts stay off the OAuth window; stock user agent on the popup.

## External links

Main-frame http(s) navigations stay in the WebView only for allowlisted hosts (x.com / twitter.com + Google/Apple OAuth CDNs). **`t.co` is not allowlisted** — X opens tweet links via `window.open(https://t.co/…)`, and hosts present an **in-app system browser sheet** (`SFSafariViewController` / Chrome Custom Tabs) instead of spawning the OAuth child WebView. Done / back returns to the feed. Other destinations (articles, link previews) behave the same. Custom schemes (`twitter://`, `x://`, `intent://` nags) stay blocked or rewritten in-app as before.

## Over-the-air (OTA) signed bundle updates

`filter-core.js` and `filter-core.css` can be deployed without an App Store or Play Store build:

- **Hosting**: Immutable versioned bundles live at `https://robin-evergreen.web.app/x-filter/<version>.json` (`{ "version", "js", "css" }`, `Cache-Control: public, max-age=31536000, immutable`).
- **Manifest**: Firebase Remote Config parameter `x_filter_bundle` holds `{ "version", "minAppVersion", "url", "sha256", "sig", "killSwitch" }`.
- **Signing**: Manifests are signed offline using a P-256 ECDSA (`SHA256withECDSA`, ASN.1 DER, base64) key stored at `~/.sidekick-secrets/robin-xfilter-signing.pem`. Clients pin the public SPKI key (`scripts/xfilter-public-key.txt`) in both `XFilterBundleStore.swift` (CryptoKit) and `XFilterBundleStore.kt` (JCA) and enforce a strict `https://robin-evergreen.web.app/x-filter/*.json` allowlist, 2 MB cap, and 15s timeout.
- **Activation**: Background updates stage atomically to disk and take effect **on next app launch only** (zero mid-session churn). The bundled copy (versioned via `bundle-meta.json`) is always the immediate cold-start fallback and supersedes older OTA caches after an app upgrade.
- **Auto-rollback & kill switch**: If an OTA bundle hits the 5.5s boot-gate timeout twice consecutively without reporting clean boot (`mtBoot` / `RobinBoot.ready`), the client quarantines that version, clears the cached bundle, logs a Sentry warning, and reverts to the bundled copy on the next launch. For immediate remote rollback, run `node scripts/deploy-xfilter.cjs --kill-switch`.
- **Deploy**: Run `node scripts/deploy-xfilter.cjs` (supports `--dry-run`, `--version`, `--min-app-version`, `--sync-bundled`, `--kill-switch`). The script verifies iOS/Android parity, runs all JS filter unit tests, verifies the signing key matches both pinned native keys, signs the bundle, deploys Firebase Hosting, and publishes Remote Config.

## Performance Benchmarking

Robin includes built-in in-app benchmarking instrumentation across Android and iOS to measure and protect WebView rendering performance (initial load time, fast scroll settle time, and layout reflow counts).

See [performance-benchmark.md](performance-benchmark.md) for full baseline data, regression thresholds, and execution steps (via in-app Settings UI, automated ADB broadcast, or headless synthetic engine).

