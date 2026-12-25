"use strict";

const crypto = require("crypto");

const TOKEN_BYTES = 32;
const IV_BYTES = 12;
const KEY_BYTES = 32;
const MIN_SECRET_LENGTH = 32;

function generateToken(bytes = TOKEN_BYTES) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function hashToken(token) {
  if (typeof token !== "string" || !token) {
    throw new Error("Token must be a non-empty string");
  }
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

function verifyTokenHash(token, expectedHexHash) {
  if (
    typeof token !== "string" ||
    !token ||
    typeof expectedHexHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(expectedHexHash)
  ) {
    return false;
  }
  const actualBuf = Buffer.from(hashToken(token), "hex");
  const expectedBuf = Buffer.from(expectedHexHash.toLowerCase(), "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function deriveKey(secretString) {
  if (typeof secretString !== "string") {
    throw new Error("RSS_ENCRYPTION_KEY is not configured");
  }
  const trimmed = secretString.trim();
  if (trimmed.length < MIN_SECRET_LENGTH) {
    throw new Error("RSS_ENCRYPTION_KEY must be at least 32 characters");
  }
  if (/^[a-f0-9]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === KEY_BYTES && b64.toString("base64").replace(/=+$/, "") === trimmed.replace(/=+$/, "")) {
    return b64;
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest();
}

function encryptCookies(cookiesObj, secretString, aadString) {
  if (!cookiesObj || typeof cookiesObj !== "object") {
    throw new Error("Cookies payload must be an object");
  }
  if (typeof aadString !== "string" || !aadString) {
    throw new Error("AAD string is required for cookie encryption");
  }
  const key = deriveKey(secretString);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aadString, "utf8"));
  const plaintext = Buffer.from(JSON.stringify(cookiesObj), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iv: iv.toString("base64"),
    ct: ciphertext.toString("base64"),
    tag: tag.toString("base64"),
  };
}

function decryptCookies(envelope, secretString, aadString) {
  if (
    !envelope ||
    typeof envelope !== "object" ||
    envelope.v !== 1 ||
    typeof envelope.iv !== "string" ||
    typeof envelope.ct !== "string" ||
    typeof envelope.tag !== "string"
  ) {
    throw new Error("Invalid encrypted cookie envelope");
  }
  if (typeof aadString !== "string" || !aadString) {
    throw new Error("AAD string is required for cookie decryption");
  }
  const key = deriveKey(secretString);
  const iv = Buffer.from(envelope.iv, "base64");
  const ct = Buffer.from(envelope.ct, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(aadString, "utf8"));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8"));
}

module.exports = {
  generateToken,
  hashToken,
  verifyTokenHash,
  deriveKey,
  encryptCookies,
  decryptCookies,
};
