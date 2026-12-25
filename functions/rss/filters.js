"use strict";

const KEYWORD_MAX = 40;
const KEYWORD_MAX_LEN = 80;
const LANG_MAX = 40;

const CJK_UNSPACED_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u30fc\u3005\u303b]/u;

const RE_KANA = /[\u3040-\u309f\u30a0-\u30ff]/;
const RE_CJK = /[\u4e00-\u9fff]/;
const RE_HANGUL = /[\uac00-\ud7af\u1100-\u11ff]/;
const RE_ARABIC = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/;
const RE_CYRILLIC = /[\u0400-\u04ff]/;
const RE_DEVANAGARI = /[\u0900-\u097f]/;
const RE_THAI = /[\u0e00-\u0e7f]/;
const RE_HEBREW = /[\u0590-\u05ff]/;
const RE_GREEK = /[\u0370-\u03ff]/;

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileKeyword(phrase) {
  if (typeof phrase !== "string") return null;
  const parts = phrase.split(/\s+/);
  let body = "";
  let firstPart = "";
  let lastPart = "";
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    if (!firstPart) firstPart = parts[i];
    lastPart = parts[i];
    if (body) body += "\\s+";
    body += escapeRegExp(parts[i]);
  }
  if (!body) return null;
  try {
    const firstChar = Array.from(firstPart)[0] || "";
    const lastChars = Array.from(lastPart);
    const lastChar = lastChars[lastChars.length - 1] || "";
    const left = CJK_UNSPACED_RE.test(firstChar) ? "" : "(?<![\\p{L}\\p{N}])";
    const right = CJK_UNSPACED_RE.test(lastChar) ? "" : "(?![\\p{L}\\p{N}])";
    return new RegExp(left + "(?:" + body + ")" + right, "iu");
  } catch (e) {
    return null;
  }
}

function detectLanguageFromText(text) {
  if (!text || typeof text !== "string") return null;
  if (RE_KANA.test(text)) return "ja";
  if (RE_HANGUL.test(text)) return "ko";
  if (RE_CJK.test(text)) return "zh";
  if (RE_ARABIC.test(text)) return "ar";
  if (RE_CYRILLIC.test(text)) return "ru";
  if (RE_DEVANAGARI.test(text)) return "hi";
  if (RE_THAI.test(text)) return "th";
  if (RE_HEBREW.test(text)) return "he";
  if (RE_GREEK.test(text)) return "el";
  return null;
}

function normalizeKeywords(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < raw.length && out.length < KEYWORD_MAX; i++) {
    if (typeof raw[i] !== "string") continue;
    const phrase = raw[i].replace(/\s+/g, " ").trim();
    if (!phrase || phrase.length > KEYWORD_MAX_LEN) continue;
    const key = phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(phrase);
  }
  return out;
}

function normalizeLanguages(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < raw.length && out.length < LANG_MAX; i++) {
    if (typeof raw[i] !== "string") continue;
    const code = raw[i].trim().toLowerCase().split("-")[0];
    if (!code || !/^[a-z]{2,3}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

function normalizeFeedFilters(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    hidePromoted: src.hidePromoted !== false,
    hideLiveContent: src.hideLiveContent !== false,
    hideKeywords: normalizeKeywords(src.hideKeywords),
    allowedLanguages: normalizeLanguages(src.allowedLanguages),
    includeReposts: src.includeReposts !== false,
    includeReplies: src.includeReplies !== false,
  };
}

function resolveTweetLang(tweet) {
  const rawLang = typeof tweet.lang === "string" ? tweet.lang.trim().toLowerCase().split("-")[0] : "";
  const textSample = [tweet.text || "", tweet.quoted && tweet.quoted.text ? tweet.quoted.text : ""]
    .join(" ")
    .trim();
  if (rawLang && rawLang !== "und" && rawLang !== "qme" && rawLang !== "qht" && rawLang !== "zxx" && rawLang !== "art") {
    // Match filter-core behavior: check script when X reports generic Latin/und or matches directly
    return rawLang;
  }
  return detectLanguageFromText(textSample);
}

function applyFeedFilters(tweets, rawFilters) {
  if (!Array.isArray(tweets) || tweets.length === 0) return [];
  const filters = normalizeFeedFilters(rawFilters);
  const keywordRegexes = filters.hideKeywords.map(compileKeyword).filter(Boolean);
  const allowedLangSet =
    filters.allowedLanguages.length > 0 ? new Set(filters.allowedLanguages) : null;

  return tweets.filter((tweet) => {
    if (!tweet || typeof tweet !== "object") return false;
    if (filters.hidePromoted && tweet.isPromoted) return false;
    if (filters.hideLiveContent && tweet.isLive) return false;
    if (!filters.includeReposts && tweet.isRetweet) return false;
    if (!filters.includeReplies && tweet.isReply) return false;

    if (keywordRegexes.length > 0) {
      const searchable = [
        tweet.text || "",
        tweet.quoted && tweet.quoted.text ? tweet.quoted.text : "",
      ]
        .join("\n")
        .trim();
      for (let i = 0; i < keywordRegexes.length; i++) {
        if (keywordRegexes[i].test(searchable)) {
          return false;
        }
      }
    }

    if (allowedLangSet) {
      const detected = resolveTweetLang(tweet);
      if (detected && !allowedLangSet.has(detected)) {
        return false;
      }
    }

    return true;
  });
}

module.exports = {
  compileKeyword,
  detectLanguageFromText,
  normalizeKeywords,
  normalizeLanguages,
  normalizeFeedFilters,
  applyFeedFilters,
};
