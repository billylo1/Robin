#!/usr/bin/env node
"use strict";

const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const REPO_ROOT = path.resolve(__dirname, "..");
const IOS_XFILTER_DIR = path.join(REPO_ROOT, "ios", "Robin", "Resources", "x-filter");
const ANDROID_XFILTER_DIR = path.join(
  REPO_ROOT,
  "android",
  "app",
  "src",
  "main",
  "assets",
  "x-filter"
);
const HOSTING_XFILTER_DIR = path.join(REPO_ROOT, "hosting", "public", "x-filter");
const REMOTE_CONFIG_PATH = path.join(REPO_ROOT, "remoteconfig.template.json");
const PUBLIC_KEY_PATH = path.join(REPO_ROOT, "scripts", "xfilter-public-key.txt");
const IOS_PROJECT_YML_PATH = path.join(REPO_ROOT, "ios", "project.yml");
const IOS_BUNDLE_STORE_PATH = path.join(
  REPO_ROOT,
  "ios",
  "Robin",
  "XFilter",
  "XFilterBundleStore.swift"
);
const ANDROID_BUNDLE_STORE_PATH = path.join(
  REPO_ROOT,
  "android",
  "app",
  "src",
  "main",
  "java",
  "org",
  "evergreenlabs",
  "robin",
  "xfilter",
  "XFilterBundleStore.kt"
);

const DEFAULT_KEY_PATH = path.join(
  os.homedir(),
  ".sidekick-secrets",
  "robin-xfilter-signing.pem"
);
const BUNDLE_URL_PREFIX = "https://robin-evergreen.web.app/x-filter/";
const REMOTE_CONFIG_KEY = "x_filter_bundle";
const FIREBASE_PROJECT = "robin-evergreen";
const MAX_HOSTED_BUNDLES = 10;
const FILTER_TESTS = [
  "test-fact-check-long-press.cjs",
  "test-font-scale.cjs",
  "test-ad-filter.cjs",
  "test-keyword-filter.cjs",
  "test-language-filter.cjs",
  "test-read-more-toast.cjs",
  "test-welcome-interstitial.cjs",
  "test-for-you-filter.cjs",
  "test-following-order.cjs",
  "test-chrome-hiding.cjs",
  "test-dom-health.cjs",
];

function canonicalSigningPayload(version, minAppVersion, sha256) {
  return `robin-xfilter-v1\n${version}\n${minAppVersion}\n${sha256}`;
}

function sha256Hex(bufOrString) {
  return crypto.createHash("sha256").update(bufOrString).digest("hex");
}

function signManifest(version, minAppVersion, sha256, privateKey) {
  const payload = Buffer.from(
    canonicalSigningPayload(version, minAppVersion, sha256),
    "utf8"
  );
  const sig = crypto.sign("sha256", payload, privateKey);
  return sig.toString("base64");
}

function verifyManifestSignature(
  version,
  minAppVersion,
  sha256,
  sigBase64,
  publicKeySpkiBase64
) {
  try {
    const pubDer = Buffer.from(publicKeySpkiBase64.trim(), "base64");
    const publicKey = crypto.createPublicKey({
      key: pubDer,
      format: "der",
      type: "spki",
    });
    const payload = Buffer.from(
      canonicalSigningPayload(version, minAppVersion, sha256),
      "utf8"
    );
    const sig = Buffer.from(sigBase64, "base64");
    return crypto.verify("sha256", payload, publicKey, sig);
  } catch {
    return false;
  }
}

function compareDotVersions(a, b) {
  const parse = (v) =>
    String(v || "")
      .trim()
      .split(".")
      .map((part) => (/^\d+$/.test(part) ? parseInt(part, 10) : NaN));
  const pa = parse(a);
  const pb = parse(b);
  if (pa.length === 0 || pb.length === 0) return 0;
  if (pa.some(Number.isNaN) || pb.some(Number.isNaN)) return 0;
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i++) {
    const va = i < pa.length ? pa[i] : 0;
    const vb = i < pb.length ? pb[i] : 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

function isAllowedBundleUrl(urlString) {
  if (typeof urlString !== "string") return false;
  if (!urlString.startsWith(BUNDLE_URL_PREFIX)) return false;
  if (!urlString.endsWith(".json")) return false;
  if (urlString.includes("..") || urlString.includes("?") || urlString.includes("#")) {
    return false;
  }
  const rest = urlString.slice(BUNDLE_URL_PREFIX.length);
  return /^[A-Za-z0-9._-]+\.json$/.test(rest);
}

function buildBundlePayload(version, js, css) {
  return JSON.stringify({ version, js, css });
}

function parseArgs(argv) {
  const opts = {
    version: null,
    minAppVersion: null,
    dryRun: false,
    syncBundled: false,
    killSwitch: false,
    keyPath: DEFAULT_KEY_PATH,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--sync-bundled") opts.syncBundled = true;
    else if (arg === "--kill-switch") opts.killSwitch = true;
    else if (arg === "--version" && argv[i + 1]) opts.version = argv[++i];
    else if (arg === "--min-app-version" && argv[i + 1]) opts.minAppVersion = argv[++i];
    else if (arg === "--key" && argv[i + 1]) opts.keyPath = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  return opts;
}

function readMarketingVersion() {
  const yml = fs.readFileSync(IOS_PROJECT_YML_PATH, "utf8");
  const m = /MARKETING_VERSION:\s*"?([0-9]+(?:\.[0-9]+)+)"?/.exec(yml);
  if (!m) throw new Error("Could not read MARKETING_VERSION from ios/project.yml");
  return m[1];
}

function resolveNextVersion() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const mo = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const prefix = `${y}.${mo}.${d}.`;
  let maxN = 0;

  const checkVersion = (v) => {
    if (typeof v === "string" && v.startsWith(prefix)) {
      const n = parseInt(v.slice(prefix.length), 10);
      if (Number.isInteger(n) && n > maxN) maxN = n;
    }
  };

  try {
    const meta = JSON.parse(
      fs.readFileSync(path.join(IOS_XFILTER_DIR, "bundle-meta.json"), "utf8")
    );
    checkVersion(meta.version);
  } catch {}

  try {
    const rc = JSON.parse(fs.readFileSync(REMOTE_CONFIG_PATH, "utf8"));
    const raw = rc?.parameters?.[REMOTE_CONFIG_KEY]?.defaultValue?.value;
    if (raw) {
      const manifest = JSON.parse(raw);
      checkVersion(manifest.version);
    }
  } catch {}

  return `${prefix}${maxN + 1}`;
}

function extractPinnedKeyFromSwift(swiftPath) {
  const src = fs.readFileSync(swiftPath, "utf8");
  const m = /pinnedPublicKeySPKIBase64\s*=\s*"([^"]+)"/.exec(src);
  if (!m) throw new Error(`Could not find pinnedPublicKeySPKIBase64 in ${swiftPath}`);
  return m[1].trim();
}

function extractPinnedKeyFromKotlin(ktPath) {
  const src = fs.readFileSync(ktPath, "utf8");
  const m = /PINNED_PUBLIC_KEY_SPKI_BASE64\s*=\s*"([^"]+)"/.exec(src);
  if (!m) throw new Error(`Could not find PINNED_PUBLIC_KEY_SPKI_BASE64 in ${ktPath}`);
  return m[1].trim();
}

function assertIosAndroidParity() {
  for (const file of ["filter-core.js", "filter-core.css"]) {
    const iosBuf = fs.readFileSync(path.join(IOS_XFILTER_DIR, file));
    const androidBuf = fs.readFileSync(path.join(ANDROID_XFILTER_DIR, file));
    if (!iosBuf.equals(androidBuf)) {
      throw new Error(
        `iOS and Android ${file} differ! Reconcile them or pass --sync-bundled (copies iOS -> Android).`
      );
    }
  }
}

function runFilterTests() {
  for (const testFile of FILTER_TESTS) {
    const fullPath = path.join(REPO_ROOT, "scripts", testFile);
    console.log(`Running ${testFile}...`);
    execFileSync(process.execPath, [fullPath], { stdio: "inherit" });
  }
}

function writeRemoteConfigManifest(manifestObj) {
  const rc = JSON.parse(fs.readFileSync(REMOTE_CONFIG_PATH, "utf8"));
  if (!rc.parameters) rc.parameters = {};
  rc.parameters[REMOTE_CONFIG_KEY] = {
    defaultValue: {
      value: JSON.stringify(manifestObj),
    },
    description:
      "Signed OTA x-filter bundle manifest JSON (version, minAppVersion, url, sha256, sig, killSwitch) served from https://robin-evergreen.web.app/x-filter/.",
    valueType: "STRING",
  };
  fs.writeFileSync(REMOTE_CONFIG_PATH, JSON.stringify(rc, null, 2) + "\n", "utf8");
}

function pruneOldHostedBundles() {
  const files = fs
    .readdirSync(HOSTING_XFILTER_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort((a, b) => compareDotVersions(b.replace(/\.json$/, ""), a.replace(/\.json$/, "")));
  for (const stale of files.slice(MAX_HOSTED_BUNDLES)) {
    fs.unlinkSync(path.join(HOSTING_XFILTER_DIR, stale));
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.killSwitch) {
    const killManifest = { killSwitch: true };
    console.log("Kill-switch manifest:", JSON.stringify(killManifest));
    if (opts.dryRun) return;
    writeRemoteConfigManifest(killManifest);
    execFileSync(
      "npx",
      [
        "-y",
        "firebase-tools@latest",
        "deploy",
        "--only",
        "remoteconfig",
        "--project",
        FIREBASE_PROJECT,
        "--non-interactive",
      ],
      { cwd: REPO_ROOT, stdio: "inherit" }
    );
    console.log("Published x_filter_bundle killSwitch=true to Remote Config.");
    return;
  }

  const version = opts.version || resolveNextVersion();
  if (!/^\d+(?:\.\d+)+$/.test(version)) {
    throw new Error(`Invalid --version "${version}" (expected dotted numeric like 2026.12.19.1)`);
  }
  const minAppVersion = opts.minAppVersion || readMarketingVersion();
  if (!/^\d+(?:\.\d+)+$/.test(minAppVersion)) {
    throw new Error(`Invalid --min-app-version "${minAppVersion}"`);
  }

  if (opts.syncBundled) {
    for (const file of ["filter-core.js", "filter-core.css"]) {
      fs.copyFileSync(path.join(IOS_XFILTER_DIR, file), path.join(ANDROID_XFILTER_DIR, file));
    }
    const metaJson = JSON.stringify({ version }, null, 2) + "\n";
    fs.writeFileSync(path.join(IOS_XFILTER_DIR, "bundle-meta.json"), metaJson, "utf8");
    fs.writeFileSync(path.join(ANDROID_XFILTER_DIR, "bundle-meta.json"), metaJson, "utf8");
    console.log(`Synced bundled assets and bundle-meta.json to version ${version}`);
  } else {
    assertIosAndroidParity();
  }

  runFilterTests();

  const expectedPubKey = fs.readFileSync(PUBLIC_KEY_PATH, "utf8").trim();
  const swiftPubKey = extractPinnedKeyFromSwift(IOS_BUNDLE_STORE_PATH);
  const ktPubKey = extractPinnedKeyFromKotlin(ANDROID_BUNDLE_STORE_PATH);
  if (swiftPubKey !== expectedPubKey || ktPubKey !== expectedPubKey) {
    throw new Error(
      "Pinned public key mismatch between scripts/xfilter-public-key.txt, XFilterBundleStore.swift, and XFilterBundleStore.kt"
    );
  }

  if (!fs.existsSync(opts.keyPath)) {
    throw new Error(`Signing private key not found at ${opts.keyPath}`);
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(opts.keyPath));
  const derivedPubSpki = crypto
    .createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .toString("base64");
  if (derivedPubSpki !== expectedPubKey) {
    throw new Error(
      "Signing private key does not match the public key pinned in scripts/xfilter-public-key.txt!"
    );
  }

  const js = fs.readFileSync(path.join(IOS_XFILTER_DIR, "filter-core.js"), "utf8");
  const css = fs.readFileSync(path.join(IOS_XFILTER_DIR, "filter-core.css"), "utf8");
  if (!js.includes("__ROBIN_FILTER_INSTALLED__")) {
    throw new Error("filter-core.js sanity check failed: missing __ROBIN_FILTER_INSTALLED__");
  }

  const bundleJson = buildBundlePayload(version, js, css);
  const bundleBuf = Buffer.from(bundleJson, "utf8");
  const gzipBuf = zlib.gzipSync(bundleBuf);
  const sha256 = sha256Hex(bundleBuf);
  const url = `${BUNDLE_URL_PREFIX}${version}.json`;
  if (!isAllowedBundleUrl(url)) {
    throw new Error(`Disallowed bundle URL: ${url}`);
  }

  const sig = signManifest(version, minAppVersion, sha256, privateKey);
  if (!verifyManifestSignature(version, minAppVersion, sha256, sig, expectedPubKey)) {
    throw new Error("Self-verification of ECDSA P-256 signature failed!");
  }

  const manifest = {
    version,
    minAppVersion,
    url,
    sha256,
    sig,
    killSwitch: false,
  };

  console.log(`Bundle version: ${version}`);
  console.log(`Min app version: ${minAppVersion}`);
  console.log(`Raw size: ${bundleBuf.length} bytes (${gzipBuf.length} bytes gzipped)`);
  console.log(`SHA-256: ${sha256}`);
  console.log(`Manifest: ${JSON.stringify(manifest)}`);

  if (opts.dryRun) {
    console.log("Dry run complete — no files written and no deploy performed.");
    return;
  }

  fs.mkdirSync(HOSTING_XFILTER_DIR, { recursive: true });
  const outBundlePath = path.join(HOSTING_XFILTER_DIR, `${version}.json`);
  fs.writeFileSync(outBundlePath, bundleBuf);
  pruneOldHostedBundles();

  execFileSync(
    "npx",
    [
      "-y",
      "firebase-tools@latest",
      "deploy",
      "--only",
      "hosting",
      "--project",
      FIREBASE_PROJECT,
      "--non-interactive",
    ],
    { cwd: REPO_ROOT, stdio: "inherit" }
  );

  writeRemoteConfigManifest(manifest);
  execFileSync(
    "npx",
    [
      "-y",
      "firebase-tools@latest",
      "deploy",
      "--only",
      "remoteconfig",
      "--project",
      FIREBASE_PROJECT,
      "--non-interactive",
    ],
    { cwd: REPO_ROOT, stdio: "inherit" }
  );

  console.log(`Deployed x-filter bundle ${version} to ${url} and updated Remote Config.`);
}

module.exports = {
  BUNDLE_URL_PREFIX,
  canonicalSigningPayload,
  sha256Hex,
  signManifest,
  verifyManifestSignature,
  compareDotVersions,
  isAllowedBundleUrl,
  buildBundlePayload,
  extractPinnedKeyFromSwift,
  extractPinnedKeyFromKotlin,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
