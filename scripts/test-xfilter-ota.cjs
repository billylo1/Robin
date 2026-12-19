#!/usr/bin/env node
"use strict";

const assert = require("assert");
const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const {
  canonicalSigningPayload,
  sha256Hex,
  signManifest,
  verifyManifestSignature,
  compareDotVersions,
  isAllowedBundleUrl,
  buildBundlePayload,
  extractPinnedKeyFromSwift,
  extractPinnedKeyFromKotlin,
} = require("./deploy-xfilter.cjs");

const REPO_ROOT = path.resolve(__dirname, "..");
const iosMetaPath = path.join(REPO_ROOT, "ios", "Robin", "Resources", "x-filter", "bundle-meta.json");
const androidMetaPath = path.join(
  REPO_ROOT,
  "android",
  "app",
  "src",
  "main",
  "assets",
  "x-filter",
  "bundle-meta.json"
);
const pubKeyPath = path.join(REPO_ROOT, "scripts", "xfilter-public-key.txt");
const swiftStorePath = path.join(REPO_ROOT, "ios", "Robin", "XFilter", "XFilterBundleStore.swift");
const ktStorePath = path.join(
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

// 1. bundle-meta.json parity
const iosMeta = fs.readFileSync(iosMetaPath, "utf8");
const androidMeta = fs.readFileSync(androidMetaPath, "utf8");
assert.strictEqual(iosMeta, androidMeta, "iOS and Android bundle-meta.json must match");
const parsedMeta = JSON.parse(iosMeta);
assert.match(parsedMeta.version, /^\d+(?:\.\d+)+$/, "bundle-meta.json version must be dotted numeric");

// 2. Pinned public key parity across scripts/, iOS, and Android
const expectedPubKey = fs.readFileSync(pubKeyPath, "utf8").trim();
assert.ok(expectedPubKey.length > 80, "Public key SPKI base64 looks too short");
const swiftKey = extractPinnedKeyFromSwift(swiftStorePath);
const ktKey = extractPinnedKeyFromKotlin(ktStorePath);
assert.strictEqual(swiftKey, expectedPubKey, "iOS pinned public key must match scripts/xfilter-public-key.txt");
assert.strictEqual(ktKey, expectedPubKey, "Android pinned public key must match scripts/xfilter-public-key.txt");

// 3. Signing & tamper rejection tests (ephemeral keypair)
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
const testPubSpki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const bundle = buildBundlePayload("2026.12.19.2", "window.__ROBIN_FILTER_INSTALLED__ = true;", "body{}");
const digest = sha256Hex(Buffer.from(bundle, "utf8"));
const sig = signManifest("2026.12.19.2", "0.2.49", digest, privateKey);

assert.strictEqual(
  canonicalSigningPayload("2026.12.19.2", "0.2.49", digest),
  `robin-xfilter-v1\n2026.12.19.2\n0.2.49\n${digest}`
);
assert.strictEqual(verifyManifestSignature("2026.12.19.2", "0.2.49", digest, sig, testPubSpki), true);
assert.strictEqual(verifyManifestSignature("2026.12.19.3", "0.2.49", digest, sig, testPubSpki), false);
assert.strictEqual(verifyManifestSignature("2026.12.19.2", "0.2.50", digest, sig, testPubSpki), false);
assert.strictEqual(
  verifyManifestSignature("2026.12.19.2", "0.2.49", digest.replace(/^./, (c) => (c === "0" ? "1" : "0")), sig, testPubSpki),
  false
);
assert.strictEqual(verifyManifestSignature("2026.12.19.2", "0.2.49", digest, "AAAA", testPubSpki), false);
assert.strictEqual(verifyManifestSignature("2026.12.19.2", "0.2.49", digest, sig, expectedPubKey), false);

// 4. Version comparison tests
assert.strictEqual(compareDotVersions("2026.12.19.2", "2026.12.19.1"), 1);
assert.strictEqual(compareDotVersions("2026.12.19.1", "2026.12.19.2"), -1);
assert.strictEqual(compareDotVersions("2026.12.19.10", "2026.12.19.2"), 1);
assert.strictEqual(compareDotVersions("0.2.49", "0.2.49"), 0);
assert.strictEqual(compareDotVersions("0.2.50", "0.2.49"), 1);
assert.strictEqual(compareDotVersions("0.2.9", "0.2.10"), -1);
assert.strictEqual(compareDotVersions("0.3", "0.2.99"), 1);
assert.strictEqual(compareDotVersions("1.0", "1.0.0"), 0);

// 5. URL allowlist tests
assert.strictEqual(isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/2026.12.19.1.json"), true);
assert.strictEqual(isAllowedBundleUrl("http://robin-evergreen.web.app/x-filter/2026.12.19.1.json"), false);
assert.strictEqual(isAllowedBundleUrl("https://evil.example/x-filter/2026.12.19.1.json"), false);
assert.strictEqual(isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/../secret.json"), false);
assert.strictEqual(isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/sub/2026.12.19.1.json"), false);
assert.strictEqual(isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/2026.12.19.1.json?v=1"), false);
assert.strictEqual(isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/2026.12.19.1.json#frag"), false);
assert.strictEqual(isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/2026.12.19.1.js"), false);

// 6. Dry-run deploy pipeline check
const dryRunOut = execFileSync(
  process.execPath,
  [path.join(REPO_ROOT, "scripts", "deploy-xfilter.cjs"), "--dry-run", "--version", "2026.12.19.1", "--min-app-version", "0.2.49"],
  { cwd: REPO_ROOT, encoding: "utf8" }
);
const manifestLine = dryRunOut
  .split("\n")
  .find((line) => line.startsWith("Manifest: "));
assert.ok(manifestLine, "deploy-xfilter.cjs --dry-run must print Manifest JSON");
const dryManifest = JSON.parse(manifestLine.slice("Manifest: ".length));
assert.strictEqual(dryManifest.version, "2026.12.19.1");
assert.strictEqual(dryManifest.minAppVersion, "0.2.49");
assert.strictEqual(dryManifest.killSwitch, false);
assert.match(dryManifest.sha256, /^[0-9a-f]{64}$/);
assert.strictEqual(
  verifyManifestSignature(
    dryManifest.version,
    dryManifest.minAppVersion,
    dryManifest.sha256,
    dryManifest.sig,
    expectedPubKey
  ),
  true,
  "Dry-run manifest signature must verify against pinned public key"
);

console.log("ALL X-FILTER OTA TESTS PASSED!");
