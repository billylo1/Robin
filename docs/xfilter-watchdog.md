# x-filter Automated Regression Tests & Watchdog

## Overview

X changes its mobile web markup without warning (for example, introducing `<header class="x-page-header-surface">` without `data-testid="TopNavBar"` or a sticky `<button aria-label="Post">` Compose FAB). Robin defends against silent breakage with three layers:

1. **Regression test suite** (`scripts/test-*.cjs`, including `scripts/test-chrome-hiding.cjs` and `scripts/test-dom-health.cjs`).
2. **Watchdog & safe auto-deploy** (`scripts/xfilter-watchdog.cjs`).
3. **Signed OTA delivery + boot-gate rollback** (`scripts/deploy-xfilter.cjs` + `XFilterBundleStore`).

## Commands

Run all 9 filter test suites, check iOS/Android asset parity, and compare local `filter-core.{js,css}` against the live Firebase Hosting OTA bundle:

```bash
node scripts/xfilter-watchdog.cjs
```

Preview whether an OTA deploy would trigger (no deploy performed):

```bash
node scripts/xfilter-watchdog.cjs --auto-deploy --dry-run
```

Automatically sign and deploy a new OTA bundle when local `filter-core.{js,css}` differs from the live bundle **and** every safety gate passes:

```bash
node scripts/xfilter-watchdog.cjs --auto-deploy
```

The structured result is written to `scripts/.watchdog-report.json` (gitignored).

## Safety gates before auto-deploy

1. All 9 test suites in `scripts/xfilter-watchdog.cjs` pass 100%.
2. `ios/Robin/Resources/x-filter/filter-core.{js,css}` and `android/app/src/main/assets/x-filter/filter-core.{js,css}` are byte-for-byte identical.
3. Local `filter-core.{js,css}` SHA-256 differs from the live bundle referenced by `remoteconfig.template.json`.
4. `scripts/deploy-xfilter.cjs` re-runs the 8 non-recursive filter tests, ECDSA P-256 signs the manifest, uploads to Firebase Hosting, and updates Remote Config.
5. On devices, `XFilterBundleStore` stages OTA updates for the next launch only and automatically quarantines any bundle that hits 2 consecutive boot timeouts.

## Scheduling live-DOM checks

The mock-DOM suites run in under 1 second and catch regressions in our rules and state machine. To catch *new* X markup changes in the wild, run a scheduled check (e.g. via `/schedule` or `launchd`) that:

1. Launches Robin on a booted iOS simulator or Android emulator (logged into the test account).
2. Inspects the live DOM for:
   - Hidden X logo, Subscribe button, and Compose FAB.
   - Visible `[role="tablist"]` when "Show Topics Tab" is on.
   - Visible tweets (`article[data-testid="tweet"]`).
   - `data-mt-defer-feed-chrome` cleared after boot.
3. When a selector drifts, updates `filter-core.{css,js}` (both iOS and Android), adds a regression case to `scripts/test-chrome-hiding.cjs`, verifies visually via screenshot, and runs `node scripts/xfilter-watchdog.cjs --auto-deploy`.
