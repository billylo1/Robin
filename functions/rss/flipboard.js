"use strict";

const FLIPBOARD_ORIGIN = "https://flipboard.com";
const USER_INFO_URL = `${FLIPBOARD_ORIGIN}/api/flipboard/userInfo?states=user`;
const TOKEN_URL = `${FLIPBOARD_ORIGIN}/api/token`;
const SHARE_WITH_CUSTOMIZATION_URL = `${FLIPBOARD_ORIGIN}/api/social/shareWithCustomization`;
const SHARE_WITH_COMMENT_URL = `${FLIPBOARD_ORIGIN}/api/social/shareWithComment`;
const CUSTOMIZE_ARTICLE_URL = `${FLIPBOARD_ORIGIN}/api/curator/customizeArticle`;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MAX_COOKIE_HEADER_BYTES = 8192;
const MAX_COOKIE_COUNT = 50;
const MAX_FLIPPED_IDS_STORED = 300;
const DEFAULT_MAX_PER_SYNC = 30;
const REQUEST_TIMEOUT_MS = 15000;
const CUSTOMIZATION_RETRY_BACKOFF_MS = [700, 1600];

class FlipboardError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "FlipboardError";
    this.code = code;
    this.status = status;
  }
}

function isValidCookieName(name) {
  return typeof name === "string" && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(name);
}

function isValidCookieValue(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    !/[\r\n;\x00-\x1f\x7f]/.test(value)
  );
}

/**
 * Normalizes Flipboard session cookies from either a Cookie header string or a key/value object.
 * Returns { cookieMap, cookieHeader } or null if empty/invalid.
 */
function sanitizeFlipboardCookies(raw) {
  if (!raw) return null;

  const cookieMap = {};
  let count = 0;

  if (typeof raw === "string") {
    if (!raw.trim() || Buffer.byteLength(raw, "utf8") > MAX_COOKIE_HEADER_BYTES) {
      return null;
    }
    for (const part of raw.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const rawVal = part.slice(idx + 1);
      if (/[\r\n\x00-\x1f\x7f]/.test(rawVal)) continue;
      const value = rawVal.trim();
      if (!isValidCookieName(name) || !isValidCookieValue(value)) continue;
      if (!(name in cookieMap)) {
        if (count >= MAX_COOKIE_COUNT) break;
        count++;
      }
      cookieMap[name] = value;
    }
  } else if (typeof raw === "object" && !Array.isArray(raw)) {
    const source =
      typeof raw.cookieHeader === "string"
        ? sanitizeFlipboardCookies(raw.cookieHeader)
        : null;
    if (source) return source;

    const mapSource =
      raw.cookieMap && typeof raw.cookieMap === "object" && !Array.isArray(raw.cookieMap)
        ? raw.cookieMap
        : raw;

    for (const [rawName, rawValue] of Object.entries(mapSource)) {
      const name = String(rawName || "").trim();
      const rawValStr = String(rawValue == null ? "" : rawValue);
      if (/[\r\n\x00-\x1f\x7f]/.test(rawValStr)) continue;
      const value = rawValStr.trim();
      if (!isValidCookieName(name) || !isValidCookieValue(value)) continue;
      if (!(name in cookieMap)) {
        if (count >= MAX_COOKIE_COUNT) break;
        count++;
      }
      cookieMap[name] = value;
    }
  } else {
    return null;
  }

  const entries = Object.entries(cookieMap);
  if (entries.length === 0) return null;

  const cookieHeader = entries.map(([k, v]) => `${k}=${v}`).join("; ");
  if (Buffer.byteLength(cookieHeader, "utf8") > MAX_COOKIE_HEADER_BYTES) {
    return null;
  }

  return { cookieMap, cookieHeader };
}

function mergeSetCookies(cookieMap, response) {
  const merged = { ...(cookieMap || {}) };
  let setCookies = [];
  if (response && response.headers) {
    if (typeof response.headers.getSetCookie === "function") {
      setCookies = response.headers.getSetCookie();
    } else if (typeof response.headers.get === "function") {
      const single = response.headers.get("set-cookie");
      if (single) setCookies = [single];
    }
  }
  for (const raw of setCookies) {
    if (typeof raw !== "string") continue;
    const firstPart = raw.split(";")[0];
    const eq = firstPart.indexOf("=");
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const value = firstPart.slice(eq + 1).trim();
    if (isValidCookieName(name) && isValidCookieValue(value)) {
      merged[name] = value;
    }
  }
  const cookieHeader = Object.entries(merged)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return { cookieMap: merged, cookieHeader };
}

function buildHeaders(cookieHeader, extra = {}) {
  return {
    "User-Agent": DEFAULT_USER_AGENT,
    Accept: "application/json, text/plain, */*",
    "X-Requested-With": "XMLHttpRequest",
    Referer: `${FLIPBOARD_ORIGIN}/`,
    Origin: FLIPBOARD_ORIGIN,
    Cookie: cookieHeader,
    ...extra,
  };
}

function encodeFormBody(params) {
  const parts = [];
  for (const [key, rawVal] of Object.entries(params || {})) {
    if (rawVal === undefined || rawVal === null) continue;
    const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
    for (const val of vals) {
      if (val === undefined || val === null) continue;
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(val))}`);
    }
  }
  return parts.join("&");
}

function normalizeMagazine(raw) {
  if (!raw || typeof raw !== "object") return null;
  const target = String(raw.magazineTarget || raw.joinTarget || "").trim();
  if (!target) return null;
  const id = String(raw.remoteid || raw.id || target).trim();
  const title = String(raw.title || "Untitled Magazine").replace(/\s+/g, " ").trim().slice(0, 140);
  const visibility = String(raw.magazineVisibility || "public").trim().toLowerCase();
  const rawCount = raw.itemCount ?? raw.articleCount ?? raw.totalItems;
  const itemCount = Number.isFinite(Number(rawCount)) ? Math.max(0, Math.floor(Number(rawCount))) : null;
  const url =
    typeof raw.url === "string" && /^https?:\/\//i.test(raw.url)
      ? raw.url
      : typeof raw.permalink === "string" && /^https?:\/\//i.test(raw.permalink)
      ? raw.permalink
      : null;

  return {
    id,
    title: title || "Untitled Magazine",
    magazineTarget: target,
    visibility: visibility === "private" ? "private" : "public",
    itemCount,
    url,
  };
}

function isAuthErrorPayload(status, data) {
  if (status === 401 || status === 403) return true;
  if (!data || typeof data !== "object") return false;
  const msg = String(data.errormessage || data.error || data.message || "").toLowerCase();
  if (
    msg.includes("unauthorized") ||
    msg.includes("not logged in") ||
    msg.includes("not authenticated") ||
    msg.includes("invalid session") ||
    msg.includes("login required") ||
    msg.includes("forbidden")
  ) {
    return true;
  }
  return false;
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFlipboardUserAndMagazines({ cookies, fetchImpl = fetch }) {
  const clean = sanitizeFlipboardCookies(cookies);
  if (!clean) {
    throw new FlipboardError("SESSION_EXPIRED", "Flipboard session cookies are missing or invalid.");
  }

  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, USER_INFO_URL, {
      method: "GET",
      headers: buildHeaders(clean.cookieHeader),
    });
  } catch (err) {
    throw new FlipboardError("NETWORK_ERROR", `Failed to reach Flipboard: ${err.message || err}`);
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }

  if (isAuthErrorPayload(res.status, data)) {
    throw new FlipboardError("SESSION_EXPIRED", "Flipboard session expired. Please sign in again.", res.status);
  }
  if (!res.ok || !data || data.success !== true || !data.userInfo) {
    const errMsg = (data && (data.errormessage || data.error)) || `HTTP ${res.status}`;
    if (String(errMsg).includes("SERVER_UNABLE_TO_SERVICE_YOUR_REQUEST")) {
      throw new FlipboardError("SESSION_EXPIRED", "Flipboard sign-in is required.", res.status);
    }
    throw new FlipboardError("UPSTREAM_ERROR", `Flipboard userInfo failed: ${errMsg}`, res.status);
  }

  const userInfo = data.userInfo;
  const services = Array.isArray(userInfo.myServices) ? userInfo.myServices : [];
  const flipboardService = services.find((s) => s && s.service === "flipboard");
  if (!flipboardService) {
    throw new FlipboardError("SESSION_EXPIRED", "Not signed in to a Flipboard account.");
  }

  const rawMagazines = Array.isArray(userInfo.magazines) ? userInfo.magazines : [];
  const magazines = [];
  const seenTargets = new Set();
  for (const rawMag of rawMagazines) {
    const mag = normalizeMagazine(rawMag);
    if (!mag || seenTargets.has(mag.magazineTarget)) continue;
    seenTargets.add(mag.magazineTarget);
    magazines.push(mag);
  }

  const updatedCookies = mergeSetCookies(clean.cookieMap, res);
  return {
    user: {
      userid: String(userInfo.userid || ""),
      screenname: String(flipboardService.screenname || userInfo.name || "").trim(),
      name: String(userInfo.name || flipboardService.screenname || "").trim(),
    },
    magazines,
    cookies: updatedCookies,
  };
}

async function fetchFlipboardCsrfToken({ cookies, fetchImpl = fetch }) {
  const clean = sanitizeFlipboardCookies(cookies);
  if (!clean) {
    throw new FlipboardError("SESSION_EXPIRED", "Flipboard session cookies are missing.");
  }

  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, TOKEN_URL, {
      method: "GET",
      headers: buildHeaders(clean.cookieHeader),
    });
  } catch (err) {
    throw new FlipboardError("NETWORK_ERROR", `Failed to fetch Flipboard CSRF token: ${err.message || err}`);
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }

  if (isAuthErrorPayload(res.status, data)) {
    throw new FlipboardError("SESSION_EXPIRED", "Flipboard session expired.", res.status);
  }
  if (!res.ok || !data || !data.token) {
    throw new FlipboardError("UPSTREAM_ERROR", `Flipboard CSRF token request failed (HTTP ${res.status})`, res.status);
  }

  const updatedCookies = mergeSetCookies(clean.cookieMap, res);
  return {
    csrfToken: String(data.token),
    cookies: updatedCookies,
  };
}

function truncateAtWord(text, maxLen) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLen * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,;:—–\-([{"'`]+$/, "").trimEnd()}…`;
}

function cleanTweetTextForFlip(raw) {
  let text = String(raw || "");
  // Strip any leading RT prefix or leading reply @mentions
  text = text.replace(/^\s*RT\s+@[\w_]+:?\s*/i, "");
  text = text.replace(/^(?:\s*@[\w_]+)+\s+/g, "");
  // Remove raw URLs so magazine cards read as clean prose
  text = text.replace(/\bhttps?:\/\/[^\s<>()]+/gi, "");
  // Clean up dangling colons/pipes/separators left behind before removed URLs
  text = text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").replace(/[:|—–\-]\s*$/, "").trim())
    .filter(Boolean)
    .join("\n");
  return text.trim();
}

function buildFlipTitle(tweet) {
  const cleaned = cleanTweetTextForFlip(tweet && tweet.text);
  if (cleaned) {
    const firstLine = cleaned.split("\n")[0].trim();
    // Prefer a clean first sentence when it fits nicely as a headline
    const sentenceMatch = /^(.{24,95}?[.!?。！？])(?:\s|$)/.exec(firstLine);
    if (sentenceMatch && sentenceMatch[1]) {
      return sentenceMatch[1].trim();
    }
    return truncateAtWord(firstLine, 88);
  }

  const quotedClean = cleanTweetTextForFlip(tweet && tweet.quoted && tweet.quoted.text);
  if (quotedClean) {
    return truncateAtWord(quotedClean, 88);
  }

  const authorName = String((tweet && tweet.authorName) || "").trim();
  const hasMedia = Array.isArray(tweet && tweet.media) && tweet.media.length > 0;
  const mediaKind =
    hasMedia && tweet.media[0].type === "video"
      ? "video"
      : hasMedia && tweet.media[0].type === "animated_gif"
      ? "GIF"
      : hasMedia
      ? "photo"
      : "post";
  return authorName ? `${authorName} shared a ${mediaKind}` : `Shared a ${mediaKind}`;
}

function buildFlipComment(tweet, title) {
  const cleaned = cleanTweetTextForFlip(tweet && tweet.text);
  let body = cleaned.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();

  // Only strip the headline from the body when the headline is a complete sentence
  // (never when truncated with "…"), so the body never starts mid-sentence.
  const trimmedTitle = String(title || "").trim();
  const isCompleteSentenceTitle =
    trimmedTitle.length > 0 &&
    !trimmedTitle.endsWith("…") &&
    /[.!?。！？]$/.test(trimmedTitle);
  if (body && isCompleteSentenceTitle && body.startsWith(trimmedTitle)) {
    const remainder = body
      .slice(trimmedTitle.length)
      .replace(/^[\s:—–\-]+/, "")
      .trim();
    if (remainder.length >= 24) {
      body = remainder;
    }
  }

  const quotedClean = cleanTweetTextForFlip(tweet && tweet.quoted && tweet.quoted.text)
    .replace(/\n+/g, " ")
    .trim();
  if (!body && quotedClean) {
    body = quotedClean;
  } else if (body && quotedClean && body.length < 220) {
    body = `${body} “${truncateAtWord(quotedClean, 140)}”`;
  }

  const authorName = String((tweet && tweet.authorName) || "").trim();
  const byline = authorName ? ` — ${authorName}` : "";
  const maxBodyLen = Math.max(80, 380 - byline.length);
  const finalBody = body ? truncateAtWord(body, maxBodyLen) : "";
  if (!finalBody) {
    return trimmedTitle || authorName || "";
  }
  return `${finalBody}${byline}`;
}

function isTransientCustomizationError(res) {
  if (!res) return false;
  if (res.status >= 500 && res.status <= 504) return true;
  const msg = String(
    (res.data && (res.data.errormessage || res.data.error || res.data.message)) || ""
  ).toLowerCase();
  return msg.includes("try again later") || msg.includes("temporarily");
}

function waitBackoff(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractFirstImageUrl(tweet) {
  if (!tweet || !Array.isArray(tweet.media)) return null;
  for (const m of tweet.media) {
    if (m && typeof m.url === "string" && /^https:\/\//i.test(m.url)) {
      return m.url;
    }
  }
  return null;
}

async function postFlipEndpoint({ url, cookieHeader, params, fetchImpl }) {
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "POST",
    headers: buildHeaders(cookieHeader, {
      "Content-Type": "application/x-www-form-urlencoded",
    }),
    body: encodeFormBody(params),
  });

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }

  if (res.status === 429) {
    throw new FlipboardError("RATE_LIMITED", "Flipboard rate limit reached.", 429);
  }
  if (isAuthErrorPayload(res.status, data)) {
    throw new FlipboardError("SESSION_EXPIRED", "Flipboard session expired. Please sign in again.", res.status);
  }

  const ok = res.ok && data && data.success === true;
  return { ok, status: res.status, data };
}

async function flipTweetToMagazine({
  cookies,
  csrfToken,
  magazineTarget,
  tweet,
  fetchImpl = fetch,
  backoffFn = waitBackoff,
}) {
  const clean = sanitizeFlipboardCookies(cookies);
  if (!clean) {
    throw new FlipboardError("SESSION_EXPIRED", "Flipboard session cookies are missing.");
  }
  if (!magazineTarget || typeof magazineTarget !== "string") {
    throw new FlipboardError("INVALID_MAGAZINE", "A Flipboard magazine target is required.");
  }
  if (!tweet || !tweet.url) {
    throw new FlipboardError("INVALID_ITEM", "Tweet URL is required.");
  }

  const title = buildFlipTitle(tweet);
  const comment = buildFlipComment(tweet, title);
  const image = extractFirstImageUrl(tweet);
  const customizations = { title };
  if (image) {
    customizations.image = image;
  }

  const customParams = {
    target: [magazineTarget],
    url: tweet.url,
    text: comment,
    title,
    hasCustomTitle: true,
    hasCustomImage: Boolean(image),
    isFlipExtension: true,
    customizations: JSON.stringify(customizations),
    _csrf: csrfToken,
  };
  if (image) {
    customParams.image = image;
  }

  let customRes = null;
  for (let attempt = 0; attempt <= CUSTOMIZATION_RETRY_BACKOFF_MS.length; attempt++) {
    customRes = await postFlipEndpoint({
      url: SHARE_WITH_CUSTOMIZATION_URL,
      cookieHeader: clean.cookieHeader,
      params: customParams,
      fetchImpl,
    });
    if (customRes.ok) {
      return { ok: true, endpoint: "shareWithCustomization" };
    }
    if (!isTransientCustomizationError(customRes) || attempt === CUSTOMIZATION_RETRY_BACKOFF_MS.length) {
      break;
    }
    await backoffFn(CUSTOMIZATION_RETRY_BACKOFF_MS[attempt]);
  }

  console.warn(
    `Flipboard shareWithCustomization failed after retries (HTTP ${customRes.status}, err=${
      (customRes.data && (customRes.data.errormessage || customRes.data.error)) || "unknown"
    }); falling back to shareWithComment`
  );

  // Fallback to standard shareWithComment if customization endpoint still rejects payload.
  const commentParams = {
    target: [magazineTarget],
    url: tweet.url,
    text: comment,
    title,
    isFlipExtension: true,
    _csrf: csrfToken,
  };
  const fallbackRes = await postFlipEndpoint({
    url: SHARE_WITH_COMMENT_URL,
    cookieHeader: clean.cookieHeader,
    params: commentParams,
    fetchImpl,
  });

  if (fallbackRes.ok) {
    const itemOid =
      fallbackRes.data &&
      fallbackRes.data.targetResponses &&
      fallbackRes.data.targetResponses[magazineTarget] &&
      fallbackRes.data.targetResponses[magazineTarget].id;
    if (itemOid) {
      try {
        await postFlipEndpoint({
          url: CUSTOMIZE_ARTICLE_URL,
          cookieHeader: clean.cookieHeader,
          params: {
            target: magazineTarget,
            oid: itemOid,
            customizations: JSON.stringify(customizations),
            _csrf: csrfToken,
          },
          fetchImpl,
        });
      } catch (_) {}
    }
    return { ok: true, endpoint: "shareWithComment" };
  }

  const errMsg =
    (fallbackRes.data && (fallbackRes.data.errormessage || fallbackRes.data.error)) ||
    (customRes.data && (customRes.data.errormessage || customRes.data.error)) ||
    `HTTP ${fallbackRes.status}`;
  throw new FlipboardError("FLIP_FAILED", `Failed to flip post ${tweet.id || ""}: ${errMsg}`, fallbackRes.status);
}

/**
 * Syncs unflipped tweets into the selected Flipboard magazine (oldest-first within the batch
 * so the newest post appears at the top of the magazine).
 */
async function syncTweetsToFlipboardMagazine({
  cookies,
  magazineTarget,
  tweets = [],
  alreadyFlippedIds = [],
  maxPerSync = DEFAULT_MAX_PER_SYNC,
  fetchImpl = fetch,
}) {
  const seen = new Set(
    Array.isArray(alreadyFlippedIds)
      ? alreadyFlippedIds.map((id) => String(id || "").trim()).filter(Boolean)
      : []
  );

  const candidates = [];
  for (const tweet of Array.isArray(tweets) ? tweets : []) {
    if (!tweet || !tweet.id || !tweet.url) continue;
    const idStr = String(tweet.id);
    if (seen.has(idStr)) continue;
    candidates.push(tweet);
    if (candidates.length >= maxPerSync) break;
  }

  if (candidates.length === 0) {
    return {
      flippedCount: 0,
      failedCount: 0,
      newlyFlippedIds: [],
      updatedFlippedIds: Array.from(seen).slice(-MAX_FLIPPED_IDS_STORED),
      sessionExpired: false,
      rateLimited: false,
      lastError: null,
    };
  }

  let tokenBundle;
  try {
    tokenBundle = await fetchFlipboardCsrfToken({ cookies, fetchImpl });
  } catch (err) {
    if (err instanceof FlipboardError && err.code === "SESSION_EXPIRED") {
      return {
        flippedCount: 0,
        failedCount: candidates.length,
        newlyFlippedIds: [],
        updatedFlippedIds: Array.from(seen).slice(-MAX_FLIPPED_IDS_STORED),
        sessionExpired: true,
        rateLimited: false,
        lastError: err.message,
      };
    }
    throw err;
  }

  // Flip oldest-first so the newest post lands at the top of the magazine.
  const ordered = candidates.slice().reverse();
  const newlyFlippedIds = [];
  let failedCount = 0;
  let sessionExpired = false;
  let rateLimited = false;
  let lastError = null;

  for (const tweet of ordered) {
    try {
      await flipTweetToMagazine({
        cookies: tokenBundle.cookies,
        csrfToken: tokenBundle.csrfToken,
        magazineTarget,
        tweet,
        fetchImpl,
      });
      const idStr = String(tweet.id);
      newlyFlippedIds.push(idStr);
      seen.add(idStr);
    } catch (err) {
      if (err instanceof FlipboardError && err.code === "SESSION_EXPIRED") {
        sessionExpired = true;
        lastError = err.message;
        break;
      }
      if (err instanceof FlipboardError && err.code === "RATE_LIMITED") {
        rateLimited = true;
        lastError = err.message;
        break;
      }
      failedCount++;
      lastError = err && err.message ? err.message : "Flip failed";
    }
  }

  const updatedFlippedIds = Array.from(seen).slice(-MAX_FLIPPED_IDS_STORED);
  return {
    flippedCount: newlyFlippedIds.length,
    failedCount,
    newlyFlippedIds,
    updatedFlippedIds,
    sessionExpired,
    rateLimited,
    lastError,
  };
}

module.exports = {
  FlipboardError,
  FLIPBOARD_ORIGIN,
  USER_INFO_URL,
  TOKEN_URL,
  SHARE_WITH_CUSTOMIZATION_URL,
  SHARE_WITH_COMMENT_URL,
  MAX_FLIPPED_IDS_STORED,
  DEFAULT_MAX_PER_SYNC,
  sanitizeFlipboardCookies,
  mergeSetCookies,
  encodeFormBody,
  normalizeMagazine,
  cleanTweetTextForFlip,
  buildFlipTitle,
  buildFlipComment,
  fetchFlipboardUserAndMagazines,
  fetchFlipboardCsrfToken,
  flipTweetToMagazine,
  syncTweetsToFlipboardMagazine,
};
