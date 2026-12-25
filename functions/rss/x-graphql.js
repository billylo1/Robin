"use strict";

const { getRemoteConfig } = require("firebase-admin/remote-config");

const X_WEB_BEARER =
  "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
const X_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

const REMOTE_CONFIG_GQL_KEY = "x_graphql_home_latest";
const REMOTE_CONFIG_CACHE_TTL_MS = 5 * 60 * 1000;
const REMOTE_CONFIG_ERROR_COOLDOWN_MS = 60 * 1000;
const REMOTE_CONFIG_TIMEOUT_MS = 2000;
const MAX_CACHED_TWEETS = 60;

const DEFAULT_HOME_LATEST_GQL = {
  queryId: "s0L35V62426A18y3_r5b1w",
  features: {
    rweb_video_screen_enabled: false,
    profile_label_improvements_pcf_label_in_post_enabled: true,
    rweb_tipjar_consumption_enabled: true,
    responsive_web_graphql_exclude_directive_enabled: true,
    verified_phone_label_enabled: false,
    creator_subscriptions_tweet_preview_api_enabled: true,
    responsive_web_graphql_timeline_navigation_enabled: true,
    responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
    premium_content_api_read_enabled: false,
    communities_web_enable_tweet_community_results_fetch: true,
    c9s_tweet_anatomy_moderator_badge_enabled: true,
    responsive_web_grok_analyze_button_fetch_trends_enabled: false,
    responsive_web_grok_analyze_post_followups_enabled: true,
    responsive_web_jetfuel_frame: false,
    responsive_web_grok_share_attachment_enabled: true,
    articles_preview_enabled: true,
    responsive_web_edit_tweet_api_enabled: true,
    graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
    view_counts_everywhere_api_enabled: true,
    longform_notetweets_consumption_enabled: true,
    responsive_web_twitter_article_tweet_consumption_enabled: true,
    tweet_awards_web_tipping_enabled: false,
    responsive_web_grok_show_grok_translated_post: false,
    responsive_web_grok_analysis_button_from_backend: true,
    creator_subscriptions_quote_tweet_preview_api_enabled: false,
    freedom_of_speech_not_reach_fetch_enabled: true,
    standardized_nudges_misinfo: true,
    tweet_with_visibility_results_prefer_gql_limited_actions_enabled: true,
    rweb_video_timestamps_enabled: true,
    longform_notetweets_rich_text_read_enabled: true,
    longform_notetweets_inline_media_enabled: true,
    responsive_web_grok_image_annotation_enabled: true,
    responsive_web_enhance_cards_enabled: false,
  },
};

const AUTH_ERROR_CODES = new Set([32, 64, 89, 239, 326]);
const ALLOWED_COOKIE_NAMES = ["auth_token", "ct0", "twid", "kdt"];

const gqlConfigCache = {
  value: null,
  expiresAt: 0,
  inFlight: null,
};

function sanitizeCookieValue(raw, maxLen = 512) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(/[\r\n;]/g, "").trim();
  if (!cleaned || cleaned.length > maxLen) return "";
  return cleaned;
}

function sanitizeCookies(raw) {
  if (!raw || typeof raw !== "object") return null;
  const authToken = sanitizeCookieValue(raw.auth_token || raw.authToken, 256);
  const ct0 = sanitizeCookieValue(raw.ct0, 256);
  if (!authToken || !ct0) return null;
  const out = { auth_token: authToken, ct0 };
  const twid = sanitizeCookieValue(raw.twid, 128);
  const kdt = sanitizeCookieValue(raw.kdt, 256);
  if (twid) out.twid = twid;
  if (kdt) out.kdt = kdt;
  return out;
}

function buildCookieHeader(cookies) {
  const parts = [];
  for (const name of ALLOWED_COOKIE_NAMES) {
    if (cookies[name]) {
      parts.push(`${name}=${cookies[name]}`);
    }
  }
  return parts.join("; ");
}

const ALLOWED_ENDPOINT_BASES = new Set([
  "https://x.com/i/api/graphql",
  "https://api.x.com/graphql",
  "https://twitter.com/i/api/graphql",
  "https://api.twitter.com/graphql",
]);

function sanitizeEndpointBase(raw) {
  if (typeof raw !== "string") return "https://x.com/i/api/graphql";
  const cleaned = raw.trim().replace(/\/+$/, "");
  return ALLOWED_ENDPOINT_BASES.has(cleaned) ? cleaned : "https://x.com/i/api/graphql";
}

function sanitizeOperationName(raw) {
  if (typeof raw !== "string") return "HomeLatestTimeline";
  const cleaned = raw.trim();
  if (cleaned === "HomeLatestTimeline" || cleaned === "HomeLatestTimelineQuery") {
    return cleaned;
  }
  return "HomeLatestTimeline";
}

function sanitizeBooleanMap(raw, maxEntries = 160, maxKeyLen = 160) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= maxEntries) break;
    if (typeof k === "string" && k.length > 0 && k.length <= maxKeyLen && typeof v === "boolean") {
      out[k] = v;
      count++;
    }
  }
  return count > 0 ? out : null;
}

const TRANSIENT_VARIABLE_KEYS = new Set(["cursor", "seenTweetIds", "count"]);

function sanitizeVariables(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 160) break;
    if (typeof k !== "string" || !k || k.length > 180 || TRANSIENT_VARIABLE_KEYS.has(k)) continue;
    if (typeof v === "boolean") {
      out[k] = v;
      count++;
    } else if (typeof v === "number" && Number.isFinite(v)) {
      out[k] = v;
      count++;
    } else if (typeof v === "string" && v.length <= 64) {
      out[k] = v;
      count++;
    }
  }
  return count > 0 ? out : null;
}

function sanitizeGqlMeta(raw) {
  if (!raw || typeof raw !== "object") return null;
  const queryId =
    typeof raw.queryId === "string" ? raw.queryId.trim() : "";
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(queryId)) return null;
  const operationName = sanitizeOperationName(raw.operationName);
  const rawMethod = typeof raw.method === "string" ? raw.method.trim().toUpperCase() : "";
  const method = rawMethod === "GET" || rawMethod === "POST" ? rawMethod : "POST";
  const endpointBase = sanitizeEndpointBase(raw.endpointBase);
  const features = sanitizeBooleanMap(raw.features, 160, 160);
  const variables = sanitizeVariables(raw.variables);
  const fieldToggles = sanitizeBooleanMap(raw.fieldToggles, 64, 140);
  const result = {
    queryId,
    operationName,
    method,
    endpointBase,
    features: features || { ...DEFAULT_HOME_LATEST_GQL.features },
  };
  if (variables) result.variables = variables;
  if (fieldToggles) result.fieldToggles = fieldToggles;
  return result;
}

function extractRemoteConfigParam(template, key) {
  if (!template || typeof template !== "object") return null;
  const topVal = template.parameters && template.parameters[key]?.defaultValue?.value;
  if (typeof topVal === "string") return topVal;
  if (template.parameterGroups && typeof template.parameterGroups === "object") {
    for (const group of Object.values(template.parameterGroups)) {
      const groupVal = group && group.parameters && group.parameters[key]?.defaultValue?.value;
      if (typeof groupVal === "string") return groupVal;
    }
  }
  return null;
}

async function resolveRemoteGqlConfig(options = {}) {
  const {
    now = () => Date.now(),
    fetchTemplate = () => getRemoteConfig().getTemplate(),
    ttlMs = REMOTE_CONFIG_CACHE_TTL_MS,
    errorCooldownMs = REMOTE_CONFIG_ERROR_COOLDOWN_MS,
    timeoutMs = REMOTE_CONFIG_TIMEOUT_MS,
  } = options;

  if (now() < gqlConfigCache.expiresAt) {
    return gqlConfigCache.value;
  }

  if (!gqlConfigCache.inFlight) {
    gqlConfigCache.inFlight = (async () => {
      let timer = null;
      try {
        const template = await Promise.race([
          Promise.resolve().then(() => fetchTemplate()),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Remote Config timed out after ${timeoutMs}ms`)),
              timeoutMs
            );
          }),
        ]);
        const rawParam = extractRemoteConfigParam(template, REMOTE_CONFIG_GQL_KEY);
        let parsed = null;
        if (typeof rawParam === "string" && rawParam.trim()) {
          try {
            parsed = sanitizeGqlMeta(JSON.parse(rawParam));
          } catch (_) {
            parsed = null;
          }
        }
        gqlConfigCache.value = parsed;
        gqlConfigCache.expiresAt = now() + ttlMs;
        return parsed;
      } catch (_) {
        gqlConfigCache.expiresAt = now() + errorCooldownMs;
        return gqlConfigCache.value;
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    })().finally(() => {
      gqlConfigCache.inFlight = null;
    });
  }

  return gqlConfigCache.inFlight;
}

function buildCandidateGqlConfigs(clientGqlMeta, sharedGqlMeta, remoteGqlMeta) {
  const ordered = [
    sanitizeGqlMeta(clientGqlMeta),
    sanitizeGqlMeta(sharedGqlMeta),
    sanitizeGqlMeta(remoteGqlMeta),
    DEFAULT_HOME_LATEST_GQL,
  ].filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const cfg of ordered) {
    if (seen.has(cfg.queryId)) continue;
    seen.add(cfg.queryId);
    out.push(cfg);
  }
  return out;
}

function parseHomeLatestFromBundleJs(jsText) {
  if (typeof jsText !== "string" || !jsText) return null;
  const idx = jsText.indexOf("HomeLatestTimeline");
  if (idx === -1) return null;
  const windowStr = jsText.slice(Math.max(0, idx - 260), Math.min(jsText.length, idx + 2500));
  const qm =
    /queryId\s*:\s*["']([A-Za-z0-9_-]{8,64})["']/.exec(windowStr) ||
    /["']([A-Za-z0-9_-]{16,64})["']\s*,\s*operationName\s*:\s*["']HomeLatestTimeline["']/.exec(
      windowStr
    ) ||
    /\/graphql\/([A-Za-z0-9_-]{8,64})\/HomeLatestTimeline/.exec(windowStr);
  if (!qm || !qm[1]) return null;
  const features = { ...DEFAULT_HOME_LATEST_GQL.features };
  const fm = /featureSwitches\s*:\s*\[([^\]]{1,4000})\]/.exec(windowStr);
  if (fm && fm[1]) {
    const names = fm[1].match(/["']([a-zA-Z0-9_]+)["']/g) || [];
    for (const rawName of names) {
      const key = rawName.slice(1, -1);
      if (!(key in features)) features[key] = true;
    }
  }
  return { queryId: qm[1], method: "POST", features };
}

async function discoverHomeLatestGqlFromX({ cookies, fetchImpl = fetch }) {
  try {
    const homeRes = await fetchImpl("https://x.com/home", {
      method: "GET",
      headers: {
        cookie: buildCookieHeader(cookies),
        "user-agent": X_USER_AGENT,
        accept: "text/html,application/xhtml+xml",
      },
    });
    if (!homeRes || !homeRes.ok) return null;
    const html = await homeRes.text();
    const scriptUrls = Array.from(
      new Set(html.match(/https:\/\/abs\.twimg\.com\/[^\s"'<>]+\.js/g) || [])
    );
    const prioritized = scriptUrls.sort((a, b) => {
      const score = (u) =>
        u.includes("main.") || u.includes("entry-client") || u.includes("api.") ? 0 : 1;
      return score(a) - score(b);
    });
    const toScan = prioritized.slice(0, 8);
    const extraChunks = [];
    for (const url of toScan) {
      const res = await fetchImpl(url, { headers: { "user-agent": X_USER_AGENT } }).catch(
        () => null
      );
      if (!res || !res.ok) continue;
      const js = await res.text();
      const found = parseHomeLatestFromBundleJs(js);
      if (found) return found;
      const baseDir = url.slice(0, url.lastIndexOf("/") + 1);
      const refs = js.match(/(?:assets\/)?[a-zA-Z0-9._-]+\.js/g) || [];
      for (const r of refs) {
        if (extraChunks.length >= 12) break;
        if (r.includes("api.") || r.includes("endpoints") || r.includes("Home")) {
          const full = r.startsWith("http") ? r : baseDir + r.replace(/^\/+/, "");
          if (!toScan.includes(full) && !extraChunks.includes(full)) extraChunks.push(full);
        }
      }
    }
    for (const url of extraChunks) {
      const res = await fetchImpl(url, { headers: { "user-agent": X_USER_AGENT } }).catch(
        () => null
      );
      if (!res || !res.ok) continue;
      const js = await res.text();
      const found = parseHomeLatestFromBundleJs(js);
      if (found) return found;
    }
  } catch (_) {}
  return null;
}

function extractRotatedCt0(response) {
  if (!response || !response.headers) return null;
  let cookies = [];
  if (typeof response.headers.getSetCookie === "function") {
    cookies = response.headers.getSetCookie();
  } else {
    const raw = response.headers.get("set-cookie");
    if (raw) cookies = [raw];
  }
  for (const header of cookies) {
    const m = /(?:^|[,\s])ct0=([^;\s,]+)/i.exec(String(header || ""));
    if (m && m[1]) {
      const cleaned = sanitizeCookieValue(m[1], 256);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

function unwrapTweet(r) {
  if (!r || typeof r !== "object") return null;
  if (r.tweet && typeof r.tweet === "object") return r.tweet;
  return r;
}

function isPromotedItemContent(ic) {
  if (!ic || typeof ic !== "object") return false;
  if (ic.promotedMetadata || ic.promoted_metadata) return true;
  if (ic.tweetDisplayType === "Promoted" || ic.tweet_display_type === "Promoted") return true;
  if (ic.itemType === "TimelinePromotedTweet" || ic.__typename === "TimelinePromotedTweet") {
    return true;
  }
  const tr = ic.tweet_results;
  if (tr && (tr.promotedMetadata || tr.promoted_metadata)) return true;
  const t = unwrapTweet(tr && tr.result);
  if (t && (t.promotedMetadata || t.promoted_metadata)) return true;
  return false;
}

function isPromotedEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (
    typeof entry.entryId === "string" &&
    /^(?:promoted[-_]|promotedTweet[-_])/i.test(entry.entryId)
  ) {
    return true;
  }
  const c = entry.content;
  if (!c || typeof c !== "object") return false;
  if (c.promotedMetadata || c.promoted_metadata) return true;
  if (isPromotedItemContent(c.itemContent) || isPromotedItemContent(c.content)) return true;
  const cei = c.clientEventInfo;
  if (
    cei &&
    (cei.component === "promoted_tweet" ||
      (cei.details &&
        cei.details.timelinesDetails &&
        cei.details.timelinesDetails.injectionType === "Promoted"))
  ) {
    return true;
  }
  return false;
}

function extractUserMeta(tweetObj) {
  const userResult =
    tweetObj &&
    tweetObj.core &&
    tweetObj.core.user_results &&
    tweetObj.core.user_results.result;
  if (!userResult || typeof userResult !== "object") {
    return { handle: "", name: "", avatar: "" };
  }
  const core = userResult.core || {};
  const legacy = userResult.legacy || {};
  const avatarObj = userResult.avatar || {};
  const handle = String(core.screen_name || legacy.screen_name || "").trim();
  const name = String(core.name || legacy.name || handle).trim();
  const avatar = String(avatarObj.image_url || legacy.profile_image_url_https || "").trim();
  return { handle, name, avatar };
}

function expandTweetText(rawText, urlEntities, mediaEntities, options = {}) {
  let text = typeof rawText === "string" ? rawText : "";
  if (!text) return "";

  const { displayTextRange = null, stripShortUrls = [], stripTrailingMediaTco = false } = options;

  // Strip trailing t.co URLs that X places outside display_text_range (e.g. Relay media/quote links).
  if (
    Array.isArray(displayTextRange) &&
    displayTextRange.length >= 2 &&
    typeof displayTextRange[1] === "number" &&
    displayTextRange[1] >= 0 &&
    displayTextRange[1] < text.length
  ) {
    const head = text.slice(0, displayTextRange[1]);
    const tail = text.slice(displayTextRange[1]);
    if (/^\s*(?:https?:\/\/t\.co\/[A-Za-z0-9]+\s*)+$/.test(tail)) {
      text = head;
    }
  }

  const removableShortUrls = new Set();
  if (Array.isArray(mediaEntities)) {
    for (const m of mediaEntities) {
      if (m && typeof m.url === "string") removableShortUrls.add(m.url);
      if (m && typeof m.short_url === "string") removableShortUrls.add(m.short_url);
    }
  }
  if (Array.isArray(stripShortUrls)) {
    for (const u of stripShortUrls) {
      if (typeof u === "string" && u) removableShortUrls.add(u);
    }
  }

  if (Array.isArray(urlEntities)) {
    for (const u of urlEntities) {
      if (!u || typeof u.url !== "string") continue;
      if (removableShortUrls.has(u.url)) continue;
      const expanded =
        typeof u.expanded_url === "string" && u.expanded_url
          ? u.expanded_url
          : typeof u.display_url === "string"
          ? u.display_url
          : u.url;
      text = text.split(u.url).join(expanded);
    }
  }

  for (const shortUrl of removableShortUrls) {
    text = text.split(shortUrl).join("");
  }

  if (stripTrailingMediaTco) {
    text = text.replace(/(?:\s+https?:\/\/t\.co\/[A-Za-z0-9]+)+\s*$/, "");
  }

  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function extractTweetTimeMs(tweetObj) {
  if (!tweetObj || typeof tweetObj !== "object") return NaN;
  const detailsMs = tweetObj.details && tweetObj.details.created_at_ms;
  if (typeof detailsMs === "number" && Number.isFinite(detailsMs) && detailsMs > 0) {
    return detailsMs;
  }
  if (typeof detailsMs === "string" && /^\d+$/.test(detailsMs)) {
    const n = Number(detailsMs);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const legacyCreated = tweetObj.legacy && tweetObj.legacy.created_at;
  if (typeof legacyCreated === "string" && legacyCreated) {
    return Date.parse(legacyCreated);
  }
  return NaN;
}

function extractRawMediaEntities(tweetObj) {
  if (!tweetObj || typeof tweetObj !== "object") return [];
  const legacy = tweetObj.legacy || {};
  if (Array.isArray(tweetObj.media_entities2) && tweetObj.media_entities2.length > 0) {
    return tweetObj.media_entities2;
  }
  if (
    legacy.extended_entities &&
    Array.isArray(legacy.extended_entities.media) &&
    legacy.extended_entities.media.length > 0
  ) {
    return legacy.extended_entities.media;
  }
  if (legacy.entities && Array.isArray(legacy.entities.media) && legacy.entities.media.length > 0) {
    return legacy.entities.media;
  }
  return [];
}

function extractMediaList(tweetObj) {
  const rawMedia = extractRawMediaEntities(tweetObj);
  if (!Array.isArray(rawMedia) || rawMedia.length === 0) return [];
  const out = [];
  for (const m of rawMedia) {
    if (!m || typeof m !== "object") continue;
    const rawUrl =
      (typeof m.media_url_https === "string" && m.media_url_https) ||
      (typeof m.media_url === "string" && m.media_url) ||
      (m.media_info &&
        typeof m.media_info.original_img_url === "string" &&
        m.media_info.original_img_url) ||
      (m.media_info &&
        m.media_info.preview_image &&
        typeof m.media_info.preview_image.original_img_url === "string" &&
        m.media_info.preview_image.original_img_url) ||
      "";
    const url = rawUrl.trim();
    if (!url || !/^https:\/\//i.test(url)) continue;
    const rawType = String(m.type || m.media_type || (m.media_info && m.media_info.__typename) || "").toLowerCase();
    const type = rawType.includes("video")
      ? "video"
      : rawType.includes("gif")
      ? "animated_gif"
      : "photo";
    const rawAlt =
      (typeof m.ext_alt_text === "string" && m.ext_alt_text) ||
      (typeof m.alt_text === "string" && m.alt_text) ||
      "";
    const alt = rawAlt.trim().slice(0, 300);
    out.push({ type, url, alt });
    if (out.length >= 4) break;
  }
  return out;
}

function isLiveTweet(tweetObj, urlEntities) {
  const cardName =
    tweetObj &&
    tweetObj.card &&
    tweetObj.card.legacy &&
    typeof tweetObj.card.legacy.name === "string"
      ? tweetObj.card.legacy.name.toLowerCase()
      : "";
  if (
    cardName &&
    /(?:audiospace|broadcast|live_event|periscope|live_video)/.test(cardName)
  ) {
    return true;
  }
  if (Array.isArray(urlEntities)) {
    for (const u of urlEntities) {
      const exp = String((u && (u.expanded_url || u.url)) || "").toLowerCase();
      if (
        exp.includes("x.com/i/spaces/") ||
        exp.includes("twitter.com/i/spaces/") ||
        exp.includes("x.com/i/broadcasts/") ||
        exp.includes("twitter.com/i/broadcasts/")
      ) {
        return true;
      }
    }
  }
  return false;
}

function extractQuoteTweet(tweetObj) {
  const q = unwrapTweet(
    (tweetObj && tweetObj.quoted_status_result && tweetObj.quoted_status_result.result) ||
      (tweetObj && tweetObj.quoted_tweet_results && tweetObj.quoted_tweet_results.result)
  );
  if (!q || !q.rest_id) return null;
  const legacy = q.legacy || {};
  const details = q.details || {};
  const user = extractUserMeta(q);
  const noteResult =
    q.note_tweet && q.note_tweet.note_tweet_results && q.note_tweet.note_tweet_results.result;
  const rawText =
    (noteResult && typeof noteResult.text === "string" && noteResult.text) ||
    (typeof details.full_text === "string" && details.full_text) ||
    legacy.full_text ||
    "";
  const urls = [
    ...((noteResult && noteResult.entity_set && noteResult.entity_set.urls) || []),
    ...(Array.isArray(q.url_entities) ? q.url_entities : []),
    ...((legacy.entities && legacy.entities.urls) || []),
  ];
  const mediaEntities = extractRawMediaEntities(q);
  const qDisplayRange =
    (noteResult ? null : details.display_text_range || legacy.display_text_range) || null;
  const qPermalinkUrl =
    legacy.quoted_status_permalink && typeof legacy.quoted_status_permalink.url === "string"
      ? legacy.quoted_status_permalink.url
      : "";
  const text = expandTweetText(rawText, urls, mediaEntities, {
    displayTextRange: qDisplayRange,
    stripShortUrls: qPermalinkUrl ? [qPermalinkUrl] : [],
    stripTrailingMediaTco: mediaEntities.length > 0,
  });
  const url = user.handle
    ? `https://x.com/${user.handle}/status/${q.rest_id}`
    : `https://x.com/i/status/${q.rest_id}`;
  return {
    id: String(q.rest_id),
    authorHandle: user.handle,
    authorName: user.name,
    text,
    url,
  };
}

function parseItemContentToTweet(itemContent, entryPromoted) {
  if (!itemContent || typeof itemContent !== "object") return null;
  const isPromoted = Boolean(entryPromoted || isPromotedItemContent(itemContent));
  const outer = unwrapTweet(
    itemContent.tweet_results && itemContent.tweet_results.result
  );
  if (!outer || !outer.rest_id) return null;
  const outerLegacy = outer.legacy || {};
  const rtInner = unwrapTweet(
    (outerLegacy.retweeted_status_result && outerLegacy.retweeted_status_result.result) ||
      (outerLegacy.retweeted_status_results && outerLegacy.retweeted_status_results.result) ||
      (outer.retweeted_status_results && outer.retweeted_status_results.result)
  );

  const isRetweet = Boolean(rtInner && rtInner.rest_id);
  const target = isRetweet ? rtInner : outer;
  const targetLegacy = target.legacy || {};
  const targetDetails = target.details || {};
  const outerUser = extractUserMeta(outer);
  const author = extractUserMeta(target);

  if (!author.handle && !target.rest_id) return null;

  const noteResult =
    target.note_tweet &&
    target.note_tweet.note_tweet_results &&
    target.note_tweet.note_tweet_results.result;
  const rawText =
    (noteResult && typeof noteResult.text === "string" && noteResult.text) ||
    (typeof targetDetails.full_text === "string" && targetDetails.full_text) ||
    targetLegacy.full_text ||
    "";
  const urlEntities = [
    ...((noteResult && noteResult.entity_set && noteResult.entity_set.urls) || []),
    ...(Array.isArray(target.url_entities) ? target.url_entities : []),
    ...((targetLegacy.entities && targetLegacy.entities.urls) || []),
  ];
  const mediaEntities = extractRawMediaEntities(target);
  const media = extractMediaList(target);
  const quoted = extractQuoteTweet(target);
  const targetDisplayRange =
    (noteResult ? null : targetDetails.display_text_range || targetLegacy.display_text_range) ||
    null;
  const quotePermalinkUrl =
    quoted &&
    targetLegacy.quoted_status_permalink &&
    typeof targetLegacy.quoted_status_permalink.url === "string"
      ? targetLegacy.quoted_status_permalink.url
      : "";
  const text = expandTweetText(rawText, urlEntities, mediaEntities, {
    displayTextRange: targetDisplayRange,
    stripShortUrls: quotePermalinkUrl ? [quotePermalinkUrl] : [],
    stripTrailingMediaTco: media.length > 0 || Boolean(quoted),
  });

  const outerTime = extractTweetTimeMs(outer);
  const targetTime = extractTweetTimeMs(target);
  const publishedAtMs = !Number.isNaN(outerTime)
    ? outerTime
    : !Number.isNaN(targetTime)
    ? targetTime
    : Date.now();
  const createdAtMs = !Number.isNaN(targetTime) ? targetTime : publishedAtMs;

  const id = String(target.rest_id);
  const url = author.handle
    ? `https://x.com/${author.handle}/status/${id}`
    : `https://x.com/i/status/${id}`;

  const isReply = Boolean(
    targetLegacy.in_reply_to_status_id_str ||
      targetLegacy.in_reply_to_user_id_str ||
      (targetLegacy.conversation_id_str &&
        target.rest_id &&
        String(targetLegacy.conversation_id_str) !== String(target.rest_id))
  );

  return {
    id,
    url,
    authorHandle: author.handle,
    authorName: author.name || author.handle || "X user",
    text,
    lang: typeof targetLegacy.lang === "string" ? targetLegacy.lang : "",
    createdAtMs,
    publishedAtMs,
    isRetweet,
    repostedByHandle: isRetweet ? outerUser.handle : "",
    repostedByName: isRetweet ? outerUser.name : "",
    isReply,
    isPromoted,
    isLive: isLiveTweet(target, urlEntities) || (isRetweet && isLiveTweet(outer, [])),
    media,
    quoted,
  };
}

function summarizeJsonShape(obj, depth = 0) {
  if (depth > 6 || !obj || typeof obj !== "object") return typeof obj;
  if (Array.isArray(obj)) {
    return obj.length > 0 ? [summarizeJsonShape(obj[0], depth + 1), `len=${obj.length}`] : [];
  }
  const out = {};
  for (const k of Object.keys(obj).slice(0, 28)) {
    out[k] = summarizeJsonShape(obj[k], depth + 1);
  }
  return out;
}

function findInstructionsArray(parsed) {
  if (!parsed || typeof parsed !== "object") return [];
  const d = parsed.data;
  if (!d || typeof d !== "object") return [];
  const direct =
    (d.home && d.home.home_timeline_urt && d.home.home_timeline_urt.instructions) ||
    (d.home && d.home.home_latest_timeline && d.home.home_latest_timeline.instructions) ||
    (d.viewer && d.viewer.home_timeline_urt && d.viewer.home_timeline_urt.instructions) ||
    (d.viewer &&
      d.viewer.home &&
      d.viewer.home.home_timeline_urt &&
      d.viewer.home.home_timeline_urt.instructions);
  if (Array.isArray(direct)) return direct;
  // Shallow recursive search for an `instructions` array inside `data` (handles Relay key renames).
  const queue = [d];
  const seen = new Set();
  while (queue.length > 0 && seen.size < 40) {
    const cur = queue.shift();
    if (!cur || typeof cur !== "object" || seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur.instructions)) return cur.instructions;
    for (const v of Object.values(cur)) {
      if (v && typeof v === "object" && !Array.isArray(v)) queue.push(v);
    }
  }
  return [];
}

function parseHomeLatestResponse(parsed) {
  const instructions = findInstructionsArray(parsed);

  const byId = new Map();

  function addParsed(tweet) {
    if (!tweet || !tweet.id) return;
    if (!tweet.text && (!tweet.media || tweet.media.length === 0) && !tweet.quoted) {
      return;
    }
    const existing = byId.get(tweet.id);
    if (!existing || tweet.publishedAtMs > existing.publishedAtMs) {
      byId.set(tweet.id, tweet);
    }
  }

  for (const ins of instructions) {
    if (!ins || typeof ins !== "object") continue;
    const entries = Array.isArray(ins.entries) ? ins.entries : [];
    for (const entry of entries) {
      const entryPromoted = isPromotedEntry(entry);
      const content = entry && entry.content;
      if (!content || typeof content !== "object") continue;

      if (content.itemContent) {
        addParsed(parseItemContentToTweet(content.itemContent, entryPromoted));
      }
      if (Array.isArray(content.items)) {
        for (const mod of content.items) {
          const ic = mod && mod.item && mod.item.itemContent;
          const modPromoted =
            entryPromoted ||
            Boolean(mod && mod.item && (mod.item.promotedMetadata || mod.item.promoted_metadata));
          if (ic) {
            addParsed(parseItemContentToTweet(ic, modPromoted));
          }
        }
      }
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => b.publishedAtMs - a.publishedAtMs)
    .slice(0, MAX_CACHED_TWEETS);
}

class XGraphQLError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "XGraphQLError";
    this.code = code;
    this.status = status;
  }
}

async function executeHomeLatestRequest({
  cookies,
  gqlConfig,
  method,
  endpointBaseOverride = null,
  count = 40,
  fetchImpl = fetch,
}) {
  const endpointBase = sanitizeEndpointBase(endpointBaseOverride || gqlConfig.endpointBase);
  const operationName = sanitizeOperationName(gqlConfig.operationName);
  const baseEndpoint = `${endpointBase}/${encodeURIComponent(
    gqlConfig.queryId
  )}/${operationName}`;
  const capturedVars =
    gqlConfig.variables && typeof gqlConfig.variables === "object" ? gqlConfig.variables : {};
  const variables =
    operationName === "HomeLatestTimelineQuery"
      ? {
          ...capturedVars,
          count,
          enableRanking: false,
          requestContext: "launch",
          seenTweetIds: [],
        }
      : {
          ...capturedVars,
          count,
          includePromotedContent: false,
          latestControlAvailable: true,
          enableRanking: false,
          requestContext: "launch",
        };
  const features = gqlConfig.features || DEFAULT_HOME_LATEST_GQL.features;
  const fieldToggles =
    gqlConfig.fieldToggles && typeof gqlConfig.fieldToggles === "object"
      ? gqlConfig.fieldToggles
      : null;
  const headers = {
    authorization: X_WEB_BEARER,
    "x-csrf-token": cookies.ct0,
    "x-twitter-auth-type": "OAuth2Session",
    "x-twitter-active-user": "yes",
    "x-twitter-client-language": "en",
    cookie: buildCookieHeader(cookies),
    referer: "https://x.com/home",
    origin: "https://x.com",
    "user-agent": X_USER_AGENT,
  };

  let response;
  if (method === "GET") {
    const qsParams = {
      variables: JSON.stringify(variables),
      features: JSON.stringify(features),
    };
    if (fieldToggles) qsParams.fieldToggles = JSON.stringify(fieldToggles);
    const qs = new URLSearchParams(qsParams);
    response = await fetchImpl(`${baseEndpoint}?${qs.toString()}`, {
      method: "GET",
      headers,
    });
  } else {
    headers["content-type"] = "application/json";
    const postPayload = { variables, features, queryId: gqlConfig.queryId };
    if (fieldToggles) postPayload.fieldToggles = fieldToggles;
    response = await fetchImpl(baseEndpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(postPayload),
    });
  }

  const rotatedCt0 = extractRotatedCt0(response);

  if (response.status === 401 || response.status === 403) {
    throw new XGraphQLError(
      "SESSION_EXPIRED",
      `X rejected session with HTTP ${response.status}`,
      response.status
    );
  }
  if (response.status === 404 || response.status === 405) {
    throw new XGraphQLError(
      "QUERY_NOT_FOUND",
      `X GraphQL ${method} ${endpointBase}/${gqlConfig.queryId}/${operationName} returned ${response.status}`,
      response.status
    );
  }
  if (response.status === 429) {
    throw new XGraphQLError("RATE_LIMITED", "X rate limited timeline fetch", 429);
  }
  if (!response.ok) {
    let snippet = "";
    try {
      snippet = (await response.text()).slice(0, 240);
    } catch (_) {}
    throw new XGraphQLError(
      "UPSTREAM_ERROR",
      `X returned HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`,
      response.status
    );
  }

  let data;
  try {
    data = await response.json();
  } catch (err) {
    throw new XGraphQLError("INVALID_RESPONSE", "X returned non-JSON body", response.status);
  }

  if (
    Array.isArray(data && data.errors) &&
    data.errors.length > 0 &&
    !(data && data.data && (data.data.home || data.data.viewer))
  ) {
    const authErr = data.errors.find((e) => e && AUTH_ERROR_CODES.has(Number(e.code)));
    if (authErr) {
      throw new XGraphQLError(
        "SESSION_EXPIRED",
        `X GraphQL auth error ${authErr.code}`,
        401
      );
    }
    throw new XGraphQLError(
      "UPSTREAM_ERROR",
      `X GraphQL error: ${data.errors[0].message || "unknown"}`,
      502
    );
  }

  const tweets = parseHomeLatestResponse(data);
  const usedGqlMeta = {
    queryId: gqlConfig.queryId,
    operationName,
    method,
    endpointBase,
    features,
  };
  if (gqlConfig.variables) usedGqlMeta.variables = gqlConfig.variables;
  if (fieldToggles) usedGqlMeta.fieldToggles = fieldToggles;
  return {
    tweets,
    rotatedCt0: rotatedCt0 && rotatedCt0 !== cookies.ct0 ? rotatedCt0 : null,
    usedGqlMeta,
  };
}

async function fetchHomeLatestWithConfig({
  cookies,
  gqlConfig,
  count = 40,
  fetchImpl = fetch,
}) {
  const primary = gqlConfig.method === "GET" ? "GET" : "POST";
  const secondary = primary === "POST" ? "GET" : "POST";
  try {
    return await executeHomeLatestRequest({
      cookies,
      gqlConfig,
      method: primary,
      count,
      fetchImpl,
    });
  } catch (err) {
    if (err instanceof XGraphQLError && (err.status === 404 || err.status === 405)) {
      return await executeHomeLatestRequest({
        cookies,
        gqlConfig,
        method: secondary,
        count,
        fetchImpl,
      });
    }
    throw err;
  }
}

async function fetchHomeLatestTimeline({
  cookies,
  clientGqlMeta = null,
  sharedGqlMeta = null,
  remoteGqlMeta = undefined,
  count = 40,
  fetchImpl = fetch,
  allowDiscovery = true,
}) {
  const resolvedRemote =
    remoteGqlMeta === undefined ? await resolveRemoteGqlConfig() : remoteGqlMeta;
  const candidates = buildCandidateGqlConfigs(clientGqlMeta, sharedGqlMeta, resolvedRemote);
  let lastError = null;
  for (let i = 0; i < candidates.length; i++) {
    try {
      return await fetchHomeLatestWithConfig({
        cookies,
        gqlConfig: candidates[i],
        count,
        fetchImpl,
      });
    } catch (err) {
      lastError = err;
      if (err instanceof XGraphQLError && err.code === "QUERY_NOT_FOUND") {
        continue;
      }
      throw err;
    }
  }

  if (allowDiscovery && lastError instanceof XGraphQLError && lastError.code === "QUERY_NOT_FOUND") {
    const discovered = await discoverHomeLatestGqlFromX({ cookies, fetchImpl });
    if (discovered && !candidates.some((c) => c.queryId === discovered.queryId)) {
      return await fetchHomeLatestWithConfig({
        cookies,
        gqlConfig: discovered,
        count,
        fetchImpl,
      });
    }
  }

  throw lastError || new XGraphQLError("UPSTREAM_ERROR", "No GraphQL config succeeded", 502);
}

module.exports = {
  X_WEB_BEARER,
  REMOTE_CONFIG_GQL_KEY,
  DEFAULT_HOME_LATEST_GQL,
  MAX_CACHED_TWEETS,
  XGraphQLError,
  sanitizeCookies,
  sanitizeGqlMeta,
  buildCookieHeader,
  buildCandidateGqlConfigs,
  parseHomeLatestFromBundleJs,
  discoverHomeLatestGqlFromX,
  resolveRemoteGqlConfig,
  parseHomeLatestResponse,
  fetchHomeLatestTimeline,
};
