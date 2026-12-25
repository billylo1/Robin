# Architecture

Robin is a native **Android** and **iOS** client that loads **x.com** in a WebView and injects shared filters so the timeline stays ad-light and defaults to Following (For You is optional in Settings). Robin uses a dedicated Firebase project (`robin-evergreen`) for fact-checking — supporting both fast credibility checks via the App-Check-verified `factCheckTweet` Cloud Function v2 (Gemini Decisions API, default `gemini-decision-2`) and detailed web-grounded fact checks via Firebase AI Logic (`gemini-4-helium`) — plus the stateless App-Check-verified `classifyForYouFeed` Cloud Function v2 (default `gemini-decision-2`, configurable via Firebase Remote Config `feed_quality_decision_model` or `FEED_QUALITY_DECISION_MODEL`) to filter low-quality For You posts with configurable strictness (`relaxed`, `balanced`, `strict`), and an opt-in **Following RSS Feed** bridge (`manageRssFeed` + `getRssFeed` Cloud Functions v2 + locked-down Firestore `rssFeeds` collection) that serves a private RSS 2.0 URL for the user's reverse-chronological Following feed without requiring Robin to stay open. By default there is no user account database — X sign-in is the WebView cookie session, and server-side encrypted cookie storage is only created if the user explicitly enables the Following RSS Feed.

## Goals

- Default to the **Following** / reverse-chronological timeline; Settings can switch to algorithmic **For You**.
- Hide promoted posts and other chrome that distracts from people you chose to follow.
- Long-press to fact-check any tweet using either **Gemini Decision 2** (fast credibility check via `factCheckTweet` Cloud Function) or **Gemini 4 Helium** (detailed Google Search–grounded fact check via Firebase AI Logic), plus Media Bias/Fact Check (MBFC) publisher credibility.
- Keep optional analytics / crash reporting off by default for forks (empty config ⇒ disabled).

## High-level flow

```mermaid
flowchart LR
  user[User]
  native[Android_or_iOS]
  webview[x.com_WebView]
  filter[x-filter_inject]
  gemini[Gemini_3_8_Flash]
  appcheck[Firebase_App_Check]

  user --> native
  native --> webview
  filter --> webview
  webview -- "long-press (750ms)" --> native
  native --> appcheck
  appcheck --> gemini
  native -- "Fact Check Request" --> gemini
  gemini -- "Structured Analysis & Search Sources" --> native
```

## Components

| Piece | Role |
|-------|------|
| [`android/`](../android/) | Jetpack Compose (minSdk 33): `XWebFeedScreen` WebView + `assets/x-filter` inject. Fact-check bottom sheet via `GenerativeAIService` (Gemini 3.8 Flash) with App Check (`PlayIntegrity` in release, debug token in debug). Settings for text size, filter toggles, and X sign-out (cookie clear). Optional Sentry / Aptabase. See [`docs/webview-filter.md`](webview-filter.md) |
| [`ios/`](../ios/) | SwiftUI (iOS 18+): `XWebFeedView` WKWebView + `Resources/x-filter` inject (parity with Android). Fact-check bottom sheet via `GenerativeAIService` (Gemini 3.8 Flash) with App Check (`AppAttest` / `DeviceCheck` in release, debug token in debug). Settings for text size, filter toggles, and X sign-out (`WKWebsiteDataStore`). Optional Sentry / Aptabase. See [`docs/webview-filter.md`](webview-filter.md) |
| Fact-Checking & AI Logic | Native long-press bridge extracts tweet text, quote tweets, attached images (up to 4), author, and embedded links. Queries `gemini-3.8-flash` via Firebase AI Logic with Google Search grounding and low thinking level for low latency. Evaluates credibility (1-10), verdict, 3-point summary, key findings with truth chips, independent corroborating sources, and local MBFC publisher rating |
| `x_filter_bundle` OTA | Signed `filter-core.{js,css}` bundles served from Firebase Hosting (`https://robin-evergreen.web.app/x-filter/<version>.json`) and pointed to by Remote Config `x_filter_bundle`. P-256 ECDSA verified on iOS (`XFilterBundleStore.swift`) and Android (`XFilterBundleStore.kt`), staged for next app launch only, with bundled fallback and 2-timeout boot-gate auto-rollback. Deploy via `node scripts/deploy-xfilter.cjs` |
| Following RSS Feed & Flipboard Sync (`functions/rss/`) | Opt-in private RSS 2.0 feed served at `https://<projectId>.web.app/rss/<token>.xml` via Firebase Hosting rewrite to `getRssFeed`. `manageRssFeed` (App-Check verified) encrypts the user's X WebView cookies (`auth_token`, `ct0`, optional `twid`/`kdt`) with AES-256-GCM (`RSS_ENCRYPTION_KEY` secret, AAD bound to `SHA-256(token)`) into `rssFeeds/{tokenHash}` (client Firestore rules deny all access). Supports 10-minute cached `HomeLatestTimeline` refreshes (`enableRanking: false`), OTA GraphQL `queryId` override via Remote Config `x_graphql_home_latest`, synced Robin filter parity (ads, live content, whole-word/CJK keywords, languages, reposts, replies), ETag/304, token rotation, sign-out revocation, and graceful session-expired RSS notices. Optionally connects a user-owned Flipboard magazine (via in-app Flipboard WebView sign-in, encrypted Flipboard cookies with `${tokenHash}:flipboard` AAD, `flipboardMagazines`/`flipboardConnect`/`flipboardSync`/`flipboardDisconnect` actions on `manageRssFeed`, and the `syncFlipboardMagazines` Cloud Scheduler job running every 30 minutes) to populate the magazine with filtered Following posts using deduplicated `shareWithCustomization` / `shareWithComment` flips |
| [`fastlane/`](../fastlane/) | Homebrew Fastlane: `android beta` (Play internal testing), `ios beta` (TestFlight), `beta_both`. Secrets stay in env / local paths — not in git |
| [`scripts/feed-credibility/`](../scripts/feed-credibility/) and [`web/feed-compare/`](../web/feed-compare/) | Local comparison of For You vs Following. A Chrome session reads both timelines (the public X API only has reverse-chronological Following). Posts are scored with the Simplifier credibility prompt. `node web/feed-compare/server.cjs` serves the UI on `127.0.0.1`. Not part of the shipped apps |
| [`scripts/benchmark-filter.cjs`](../scripts/benchmark-filter.cjs) | On-device filter benchmark. The in-app controls are debug-only. See [`docs/performance-benchmark.md`](performance-benchmark.md) |

### Fact Check & Generative AI Architecture

- **Model**: `gemini-3.8-flash` via Firebase AI Logic (`FirebaseAILogic` on iOS, `firebase-ai` on Android).
- **Thinking Level**: Low (`ThinkingLevel.LOW` / `thinkingLevel: .low`). Minimal is unsupported on 3.8 Flash.
- **Grounding**: Enabled with `Tool.googleSearch()` to search live web sources and fact-checking outlets.
- **Structured Outputs**: Strict JSON schema defining `credibilityScore` (1–10), `verdict`, `summaryPoints`, `keyFindings` (claim, status: confirmed/debunked/unverified/misleading/context_needed, explanation), and `independentSources` (title, url, domain, note).
- **App Check**: All generative AI requests are gated by Firebase App Check (`robin-evergreen`). Debug builds use registered debug tokens (`AppCheckDebugProviderFactory`), while production releases use Apple App Attest / DeviceCheck on iOS and Google Play Integrity on Android.
- **Publisher Credibility**: Local catalog lookup against Media Bias / Fact Check (MBFC) covering major news outlets, fact-checkers, state media, and questionable domains.

### Android native (Jetpack Compose)

- `XWebFeedScreen` — `x.com` WebView with injected `assets/x-filter` (force Following or For You from Settings, hide promoted posts; the X avatar, logo, and Subscribe row stay hidden when feed tabs are shown; boot cover via `RobinBoot.ready()`). In-feed Instagram-style caught-up marker indicates when the user has scrolled to the most recent post viewed in the previous visit. Long-press on any tweet article triggers native haptic vibration and displays `FactCheckSheet` modal bottom sheet (backed by a passive native 750ms `MotionEvent` long-press fallback via `__ROBIN_NATIVE_LONG_PRESS__` if WebView cancels web touches early). Top bar stays visible with a New post control (`/compose/post`); a back-to-top control appears near the top after scrolling. **Near-top auto-refresh:** on return to foreground, title tap while near top, and a foreground poll once the user has been idle ~20s — warm cache-bypassing load of `/home` directly in place with progress bar feedback (cooldown from Settings Auto-refresh; default 5 min, Off disables auto). “Show N posts” is auto-clicked by filter-core when X paints it. Settings: text size (feed only, default 100% / max 200%), home feed (Following by time, Following popular, or For You), show or hide feed tabs (Following, Tech, etc.), show or hide live content, hide posts that include a user keyword as a whole word (`cat` does not hide `category`), cookie sign-out, and a link to the source repository. X’s compose FAB is always hidden in favor of the header New post control. Google/Apple SSO uses an in-app popup WebView (`onCreateWindow`) with `window.opener` for GIS. Non-X web links open in Chrome Custom Tabs.
- See [webview-filter.md](webview-filter.md) and [mobile.md](mobile.md).

### iOS native (SwiftUI)

- `XWebFeedView` — `x.com` WKWebView with injected `Resources/x-filter` (force Following or For You from Settings, hide promoted posts; the X avatar, logo, and Subscribe row stay hidden when feed tabs are shown; Minimal Twitter MIT). Supports both left-edge and right-edge swipe-to-go-back (with haptic feedback and chevron indicator, guarded against going back from `/home` or into auth flows). In-feed Instagram-style caught-up marker indicates when the user has scrolled to the most recent post viewed in the previous visit. Long-press on any tweet article triggers native haptic feedback (`UIImpactFeedbackGenerator(.medium)`) and presents `FactCheckResultSheet` sheet (backed by a native 750ms `UILongPressGestureRecognizer` fallback via `__ROBIN_NATIVE_LONG_PRESS__` if `WKContentView` cancels web touches early). A native boot cover hides the WebView until filter-core settles and posts `mtBoot`. Native chrome stays visible with a New post control (`/compose/post`); a back-to-top control appears near the top after scrolling. **Near-top auto-refresh:** on return to foreground, title tap while near top, and a poll while foregrounded near the top once the user has been idle ~20s — warm cache-bypassing load of `/home` directly in place with progress bar feedback (cooldown from Settings Auto-refresh; default 5 min, Off disables auto). On Mac (`isiOSAppOnMac`), the poll also continues while `.inactive` (visible non-key window). “Show N posts” is auto-clicked by filter-core when X paints it. Settings gear: text size (`FontScaleStore` → feed `html` `-webkit-text-size-adjust` only, default 100% / max 200%), home feed (Following by time, Following popular, or For You), show or hide feed tabs (Following, Tech, etc.), show or hide live content, hide posts that include a user keyword as a whole word (`cat` does not hide `category`), X sign-out via `WKWebsiteDataStore`, and a link to the source repository. X’s compose FAB is always hidden in favor of the header New post control. Google/Apple SSO uses an in-app child `WKWebView` so `window.opener` works. Non-X web links open in `SFSafariViewController`.
- See [webview-filter.md](webview-filter.md) and [mobile.md](mobile.md).

## Configuration

| Setting | Where |
|---------|--------|
| Firebase project | `robin-evergreen` (Project ID: `robin-evergreen`) |
| Android Firebase config | `android/app/google-services.json` |
| iOS Firebase config | `ios/Robin/GoogleService-Info.plist` |
| Android SDK path | `android/local.properties` (`sdk.dir`) — gitignored |
| Android Sentry DSN | `android/local.properties` (`sentry.dsn`) or env `SENTRY_DSN` — never commit live values |
| Android Aptabase | `android/local.properties` (`aptabase.appKey`, `aptabase.host`) or env — empty ⇒ off |
| iOS Sentry / Aptabase | `ios/Config.xcconfig` — never commit live values |
| Play upload keystore | `android/keystore.properties` — gitignored |
| RSS cookie encryption secret | Firebase Functions Secret `RSS_ENCRYPTION_KEY` (32+ char / 32-byte base64 key, set via `firebase functions:secrets:set RSS_ENCRYPTION_KEY --project <projectId>`) — never committed |

## Out of scope

- Hosted SPA / Firebase Auth / multi-device timeline sync
- Shared / multi-member backend feeds
- Streaming / Account Activity APIs
