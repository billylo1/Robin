#!/usr/bin/env node
/**
 * Robin x-filter Watchdog & Safe Auto-Deploy
 *
 * Runs all filter regression test suites, checks iOS/Android asset parity,
 * compares local filter-core.{js,css} against the live Firebase Hosting OTA
 * bundle referenced by remoteconfig.template.json, and writes a structured
 * JSON report to scripts/.watchdog-report.json.
 *
 * Usage:
 *   node scripts/xfilter-watchdog.cjs [--auto-deploy] [--dry-run] [--skip-remote]
 *
 * Safety gates before --auto-deploy runs scripts/deploy-xfilter.cjs:
 *   1. All 9 filter unit test suites must pass 100%.
 *   2. iOS and Android x-filter assets must be byte-for-byte identical.
 *   3. Local filter-core.{js,css} must differ from the live OTA bundle.
 *   4. deploy-xfilter.cjs re-runs tests, ECDSA P-256 signs, deploys to
 *      Firebase Hosting + Remote Config, and the apps enforce a 2-timeout
 *      boot-gate auto-rollback in production.
 */

"use strict";

const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..");
const IOS_DIR = path.join(REPO_ROOT, "ios/Robin/Resources/x-filter");
const ANDROID_DIR = path.join(REPO_ROOT, "android/app/src/main/assets/x-filter");
const REMOTE_CONFIG_PATH = path.join(REPO_ROOT, "remoteconfig.template.json");
const REPORT_PATH = path.join(REPO_ROOT, "scripts/.watchdog-report.json");

const TEST_SUITES = [
  "test-fact-check-long-press.cjs",
  "test-font-scale.cjs",
  "test-ad-filter.cjs",
  "test-language-filter.cjs",
  "test-welcome-interstitial.cjs",
  "test-for-you-filter.cjs",
  "test-chrome-hiding.cjs",
  "test-dom-health.cjs",
  "test-xfilter-ota.cjs",
];

function sha256Hex(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex");
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 10000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error(`Timeout fetching ${url}`)));
    req.on("error", reject);
  });
}

function checkParity() {
  const files = ["filter-core.js", "filter-core.css"];
  const mismatches = [];
  for (const f of files) {
    const iosBuf = fs.readFileSync(path.join(IOS_DIR, f));
    const androidBuf = fs.readFileSync(path.join(ANDROID_DIR, f));
    if (!iosBuf.equals(androidBuf)) {
      mismatches.push(f);
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}

function runTests() {
  const passed = [];
  const failed = [];
  for (const test of TEST_SUITES) {
    const testPath = path.join(REPO_ROOT, "scripts", test);
    try {
      execFileSync(process.execPath, [testPath], {
        cwd: REPO_ROOT,
        stdio: "pipe",
      });
      passed.push(test);
    } catch (err) {
      failed.push({
        test,
        output: String(err.stderr || err.stdout || err.message).slice(0, 1500),
      });
    }
  }
  return { ok: failed.length === 0, passed, failed };
}

function readLocalManifest() {
  if (!fs.existsSync(REMOTE_CONFIG_PATH)) return null;
  const tpl = JSON.parse(fs.readFileSync(REMOTE_CONFIG_PATH, "utf8"));
  const raw = tpl?.parameters?.x_filter_bundle?.defaultValue?.value;
  if (!raw) return null;
  return JSON.parse(raw);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const autoDeploy = args.has("--auto-deploy");
  const dryRun = args.has("--dry-run");
  const skipRemote = args.has("--skip-remote");

  const report = {
    timestamp: new Date().toISOString(),
    parity: null,
    tests: null,
    live: null,
    actionTaken: "none",
  };

  console.log("1/3 Checking iOS/Android x-filter parity...");
  report.parity = checkParity();
  if (!report.parity.ok) {
    console.error("FAIL: x-filter mismatch between iOS and Android:", report.parity.mismatches.join(", "));
  } else {
    console.log("PASS: iOS and Android x-filter assets are identical.");
  }

  console.log(`2/3 Running ${TEST_SUITES.length} filter regression test suites...`);
  report.tests = runTests();
  if (!report.tests.ok) {
    console.error(`FAIL: ${report.tests.failed.length} test suite(s) failed:`);
    for (const f of report.tests.failed) {
      console.error(`  - ${f.test}`);
    }
  } else {
    console.log(`PASS: All ${report.tests.passed.length} test suites passed.`);
  }

  const localJs = fs.readFileSync(path.join(IOS_DIR, "filter-core.js"), "utf8");
  const localCss = fs.readFileSync(path.join(IOS_DIR, "filter-core.css"), "utf8");
  const localJsSha = sha256Hex(localJs);
  const localCssSha = sha256Hex(localCss);

  if (!skipRemote) {
    console.log("3/3 Comparing local filter-core.{js,css} against live OTA bundle...");
    const manifest = readLocalManifest();
    if (!manifest || !manifest.url) {
      report.live = { ok: false, error: "Missing x_filter_bundle manifest in remoteconfig.template.json" };
      console.warn("WARN:", report.live.error);
    } else {
      try {
        const remoteBundle = await fetchJson(manifest.url);
        const remoteJsSha = sha256Hex(remoteBundle.js || "");
        const remoteCssSha = sha256Hex(remoteBundle.css || "");
        const inSync = remoteJsSha === localJsSha && remoteCssSha === localCssSha;
        report.live = {
          ok: true,
          version: manifest.version,
          url: manifest.url,
          inSyncWithRepo: inSync,
          jsChanged: remoteJsSha !== localJsSha,
          cssChanged: remoteCssSha !== localCssSha,
        };
        if (inSync) {
          console.log(`OK: Live OTA ${manifest.version} matches local filter-core.{js,css}.`);
        } else {
          console.log(
            `DRIFT: Live OTA ${manifest.version} differs from local repo (jsChanged=${report.live.jsChanged}, cssChanged=${report.live.cssChanged}).`
          );
        }
      } catch (err) {
        report.live = { ok: false, version: manifest.version, error: err.message };
        console.warn("WARN: Could not fetch live OTA bundle:", err.message);
      }
    }
  } else {
    console.log("3/3 Skipping live OTA comparison (--skip-remote).");
    report.live = { skipped: true };
  }

  const allGatesPassed = report.parity.ok && report.tests.ok;
  const needsDeploy = Boolean(report.live && report.live.ok && !report.live.inSyncWithRepo);

  if (autoDeploy && needsDeploy) {
    if (!allGatesPassed) {
      report.actionTaken = "blocked";
      console.error("BLOCKED: Refusing to auto-deploy because parity or test gates failed.");
    } else if (dryRun) {
      report.actionTaken = "dry-run-deploy";
      console.log("DRY RUN: Would run node scripts/deploy-xfilter.cjs");
    } else {
      console.log("All gates passed and repo differs from live OTA — deploying via scripts/deploy-xfilter.cjs...");
      execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts/deploy-xfilter.cjs")], {
        cwd: REPO_ROOT,
        stdio: "inherit",
      });
      report.actionTaken = "deployed";
    }
  }

  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");

  if (!allGatesPassed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("WATCHDOG ERROR:", err.message);
  process.exit(1);
});
