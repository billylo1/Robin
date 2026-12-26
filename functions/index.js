"use strict";

const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp, getApps } = require("firebase-admin/app");
const { getAppCheck } = require("firebase-admin/app-check");
const { getRemoteConfig } = require("firebase-admin/remote-config");

if (!getApps().length) {
  initializeApp();
}

const geminiApiKey = defineSecret("GEMINI_API_KEY");

const DEFAULT_DECISION_MODEL = "gemini-decision-2";
const REMOTE_CONFIG_DECISION_MODEL_KEY = "feed_quality_decision_model";
const REMOTE_CONFIG_CACHE_TTL_MS = 5 * 60 * 1000;
const REMOTE_CONFIG_ERROR_COOLDOWN_MS = 60 * 1000;
const REMOTE_CONFIG_TIMEOUT_MS = 2000;
const DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";
const MAX_POSTS_PER_BATCH = 20;
const KEEP_PROB_HIDE_THRESHOLD = 0.35;
const ACCOUNT_WIDE_THRESHOLD = 0.85;
const UNFACTUAL_HIDE_THRESHOLD = 0.80;
const INVALID_ARGUMENT_HIDE_THRESHOLD = 0.85;
const CATEGORY_KEEP_THRESHOLDS = {
  non_human_aggregator: 0.35,
  engagement_bait: 0.35,
  ai_slop: 0.22,
  useless_comment: 0.20,
};
const DEFAULT_STRICTNESS = "balanced";
const STRICTNESS_PROFILES = {
  relaxed: {
    categoryKeepThresholds: {
      non_human_aggregator: 0.20,
      engagement_bait: 0.20,
      ai_slop: 0.12,
      useless_comment: 0.10,
    },
    accountWideThreshold: 0.92,
    unfactualHideThreshold: 0.90,
    invalidArgumentHideThreshold: 0.92,
    defaultThreshold: 0.15,
  },
  balanced: {
    categoryKeepThresholds: { ...CATEGORY_KEEP_THRESHOLDS },
    accountWideThreshold: ACCOUNT_WIDE_THRESHOLD,
    unfactualHideThreshold: UNFACTUAL_HIDE_THRESHOLD,
    invalidArgumentHideThreshold: INVALID_ARGUMENT_HIDE_THRESHOLD,
    defaultThreshold: 0.30,
  },
  strict: {
    categoryKeepThresholds: {
      non_human_aggregator: 0.55,
      engagement_bait: 0.55,
      ai_slop: 0.50,
      useless_comment: 0.45,
    },
    accountWideThreshold: ACCOUNT_WIDE_THRESHOLD,
    unfactualHideThreshold: 0.65,
    invalidArgumentHideThreshold: 0.68,
    defaultThreshold: 0.50,
  },
};

function normalizeStrictness(raw) {
  if (typeof raw !== "string") return DEFAULT_STRICTNESS;
  const val = raw.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(STRICTNESS_PROFILES, val)
    ? val
    : DEFAULT_STRICTNESS;
}

function highestNonKeepCategory(probs) {
  if (!probs || typeof probs !== "object") return "keep";
  let best = "keep";
  let bestProb = 0;
  for (const key of Object.keys(CATEGORY_KEEP_THRESHOLDS)) {
    const val = probs[key];
    if (typeof val === "number" && val > bestProb) {
      bestProb = val;
      best = key;
    }
  }
  return best;
}

const CATEGORY_CRITERIA = {
  keep:
    "Original human author sharing firsthand thoughts, work, engineering demos, research, paper/news analysis with real substance or sources, personal stories, or grounded commentary (including enthusiastic praise or questions when accompanied by real technical or domain substance).",
  non_human_aggregator:
    "Content mill, automated news/clip repost farm, scraper ('by @...', 'via @...'), high-volume repost/curated-clip account, bot/spam account (e.g., auto-generated numeric handles, missing/nonsensical or one-word non-person display names, default avatars, or automated posting velocity), or parody account primarily repackaging noise without original human analysis.",
  engagement_bait:
    "Clickbait or rage-bait hook, DM/comment/bookmark/follow farming ('Comment X and I'll DM', 'Wrong answers only', sensationalist viral hooks designed solely to farm clicks or outrage).",
  useless_comment:
    "Zero-substance hype reply, empty quote-tweet, or pure filler reaction ('This.', '100%', 'LFG', 'Huge if true') that adds no real information, domain context, or perspective.",
  ai_slop:
    "Formulaic, obviously LLM-generated engagement copy, recycled LinkedIn-style hustle/corporate platitudes, or generic summary threads lacking genuine human voice or firsthand specificity.",
};

function clampText(value, maxLen) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function sampleText(value, maxLen, headLen, tailLen) {
  if (typeof value !== "string") return "";
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const head = clean.slice(0, headLen).trimEnd();
  const tail = clean.slice(clean.length - tailLen).trimStart();
  return `${head} [...] ${tail}`;
}

function sanitizeDomains(raw) {
  if (!Array.isArray(raw)) return [];
  const excluded = new Set(["t.co", "x.com", "twitter.com", "pic.twitter.com", "pic.x.com"]);
  const out = [];
  for (let i = 0; i < raw.length && out.length < 3; i++) {
    const d = clampText(String(raw[i] || "").toLowerCase(), 60).replace(/^www\./, "");
    if (!d || excluded.has(d) || out.includes(d)) continue;
    out.push(d);
  }
  return out;
}

const RE_HAS_LETTER = (() => {
  try {
    return new RegExp("\\p{L}", "u");
  } catch (e) {
    return /[A-Za-z]/;
  }
})();
const RE_UNSPACED_SCRIPT =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;

function isOneWordName(name) {
  const trimmed = String(name || "").replace(/\s+/g, " ").trim();
  if (!trimmed) return false;
  if (!RE_HAS_LETTER.test(trimmed)) return false;
  if (RE_UNSPACED_SCRIPT.test(trimmed)) return false;
  const letterWords = trimmed
    .split(" ")
    .filter((token) => RE_HAS_LETTER.test(token));
  return letterWords.length === 1;
}

function sanitizePost(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = clampText(String(raw.id || ""), 40);
  if (!id || !/^\d+$/.test(id)) return null;
  return {
    id,
    handle: clampText(String(raw.handle || ""), 50),
    name: clampText(String(raw.name || ""), 80),
    bio: clampText(String(raw.bio || ""), 120),
    isBlue: Boolean(raw.isBlue),
    followers: Number.isFinite(raw.followers) ? Math.max(0, Math.floor(raw.followers)) : null,
    friends: Number.isFinite(raw.friends) ? Math.max(0, Math.floor(raw.friends)) : null,
    isReply: Boolean(raw.isReply),
    isRetweet: Boolean(raw.isRetweet),
    isQuote: Boolean(raw.isQuote),
    hasMedia: Boolean(raw.hasMedia),
    hashtagCount: Number.isFinite(raw.hashtagCount) ? Math.max(0, Math.floor(raw.hashtagCount)) : 0,
    mentionCount: Number.isFinite(raw.mentionCount) ? Math.max(0, Math.floor(raw.mentionCount)) : 0,
    charCount: Number.isFinite(raw.charCount) ? Math.max(0, Math.floor(raw.charCount)) : null,
    urlDomains: sanitizeDomains(raw.urlDomains),
    statusesPerDay: Number.isFinite(raw.statusesPerDay)
      ? Math.max(0, Math.round(raw.statusesPerDay * 10) / 10)
      : null,
    accountAgeDays: Number.isFinite(raw.accountAgeDays)
      ? Math.max(0, Math.floor(raw.accountAgeDays))
      : null,
    defaultProfileImage: Boolean(raw.defaultProfileImage),
    text: sampleText(String(raw.text || ""), 460, 290, 160),
    quotedText: sampleText(String(raw.quotedText || ""), 180, 110, 60),
  };
}

const decisionModelCache = {
  model: null,
  lastValidModel: null,
  expiresAt: 0,
  inFlight: null,
};

function resetDecisionModelCache() {
  decisionModelCache.model = null;
  decisionModelCache.lastValidModel = null;
  decisionModelCache.expiresAt = 0;
  decisionModelCache.inFlight = null;
}

function normalizeDecisionModelId(raw) {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 64) return null;
  if (!/^gemini-decision-[a-z0-9][a-z0-9._-]{0,47}$/.test(normalized)) return null;
  return normalized;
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

async function resolveDecisionModel(options = {}) {
  const {
    env = process.env,
    now = () => Date.now(),
    fetchTemplate = () => getRemoteConfig().getTemplate(),
    ttlMs = REMOTE_CONFIG_CACHE_TTL_MS,
    errorCooldownMs = REMOTE_CONFIG_ERROR_COOLDOWN_MS,
    timeoutMs = REMOTE_CONFIG_TIMEOUT_MS,
  } = options;

  const envRaw =
    (env && (env.FEED_QUALITY_DECISION_MODEL || env.DECISION_MODEL)) || "";
  if (typeof envRaw === "string" && envRaw.trim()) {
    const envValid = normalizeDecisionModelId(envRaw);
    if (envValid) return envValid;
    console.warn(
      `Ignoring invalid decision model env override: ${envRaw.trim().slice(0, 64)}`
    );
  }

  if (now() < decisionModelCache.expiresAt && decisionModelCache.model) {
    return decisionModelCache.model;
  }

  if (!decisionModelCache.inFlight) {
    decisionModelCache.inFlight = (async () => {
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

        const rawParam = extractRemoteConfigParam(
          template,
          REMOTE_CONFIG_DECISION_MODEL_KEY
        );
        let resolved = DEFAULT_DECISION_MODEL;
        if (typeof rawParam === "string" && rawParam.trim()) {
          const valid = normalizeDecisionModelId(rawParam);
          if (valid) {
            resolved = valid;
            decisionModelCache.lastValidModel = valid;
          } else {
            console.warn(
              `Ignoring invalid Remote Config ${REMOTE_CONFIG_DECISION_MODEL_KEY}: ${rawParam.trim().slice(0, 64)}`
            );
          }
        }
        decisionModelCache.model = resolved;
        decisionModelCache.expiresAt = now() + ttlMs;
        return resolved;
      } catch (err) {
        console.warn(
          "Remote Config decision model lookup failed; using fallback:",
          err && err.message ? err.message : err
        );
        const fallback =
          decisionModelCache.lastValidModel || DEFAULT_DECISION_MODEL;
        decisionModelCache.model = fallback;
        decisionModelCache.expiresAt = now() + errorCooldownMs;
        return fallback;
      } finally {
        if (timer !== null) {
          clearTimeout(timer);
        }
      }
    })().finally(() => {
      decisionModelCache.inFlight = null;
    });
  }

  return decisionModelCache.inFlight;
}

function buildDecisionRequest(
  posts,
  model = DEFAULT_DECISION_MODEL,
  strictness = DEFAULT_STRICTNESS
) {
  const resolvedStrictness = normalizeStrictness(strictness);
  const lines = [
    "You are evaluating X (Twitter) posts from an algorithmic 'For You' feed for author quality, factual credibility, and argument validity.",
    "Prioritize real human posts from individual authors sharing original thoughts, work, ideas, demos, legitimate opinions, skeptical questions, or humor/satire.",
    "Flag non-human aggregators/repost farms, engagement bait, useless zero-substance comments, AI slop, demonstrably unfactual/misleading claims, and clearly fallacious or bad-faith arguments.",
    "Treat a one-word display name (flagged one_word_name, without a full human first and last name) as a strong indicator of a non-individual account—such as a brand, faceless tech/AI/news page, aggregator, or pseudonymous hype account. Default to flagging one_word_name accounts as 'non_human_aggregator' unless the post is unmistakably a firsthand personal update or original engineering demo from a real identifiable individual.",
    "Do NOT penalize unfamiliar recent news, new tech/paper releases, personal anecdotes, or reasonable debates as unfactual or invalid.",
  ];
  if (resolvedStrictness === "strict") {
    lines.push(
      "Strictness mode: STRICT. Be more selective about reader value: prefer flagging generic summaries, recycled takes, fluff, promo-heavy copy, low-effort replies, and borderline AI slop that do not add concrete insight, firsthand experience, or original substance."
    );
  } else if (resolvedStrictness === "relaxed") {
    lines.push(
      "Strictness mode: RELAXED. Only flag clear bots, spam, engagement bait, or blatantly worthless noise; keep borderline posts."
    );
  }
  lines.push("");
  const questions = {};

  for (let i = 0; i < posts.length; i++) {
    const p = posts[i];
    const tag = `P${i}`;
    const flags = [];
    if (p.isBlue) flags.push("blue");
    if (p.isReply) flags.push("reply");
    if (p.isRetweet) flags.push("repost");
    if (p.isQuote) flags.push("quote");
    if (p.hasMedia) flags.push("media");
    if (p.hashtagCount > 0) flags.push(`hashtags=${p.hashtagCount}`);
    if (p.mentionCount > 0) flags.push(`mentions=${p.mentionCount}`);
    if (p.charCount !== null && p.charCount !== undefined) flags.push(`chars=${p.charCount}`);
    if (p.followers !== null && p.followers !== undefined) flags.push(`followers=${p.followers}`);
    if (p.friends !== null && p.friends !== undefined) flags.push(`following=${p.friends}`);
    if (p.statusesPerDay !== null && p.statusesPerDay !== undefined) {
      flags.push(`posts/day=${p.statusesPerDay}`);
    }
    if (p.accountAgeDays !== null && p.accountAgeDays !== undefined && p.accountAgeDays < 365) {
      flags.push(`age=${p.accountAgeDays}d`);
    }
    if (
      p.handle &&
      (/\d{5,}$/.test(p.handle) ||
        /^(?:user|account|guest|member|twitter|xuser|anon|bot)[_-]?\d{4,}$/i.test(p.handle))
    ) {
      flags.push("numeric_handle");
    }
    if (p.defaultProfileImage) flags.push("default_avatar");
    const oneWord = isOneWordName(p.name);
    if (oneWord) flags.push("one_word_name");
    if (!p.bio) flags.push("no_bio");
    if (Array.isArray(p.urlDomains) && p.urlDomains.length > 0) {
      flags.push(`links=${p.urlDomains.join(",")}`);
    }

    lines.push(`[${tag}] @${p.handle || "unknown"} (${p.name || ""}) [${flags.join(", ")}]`);
    if (p.bio) lines.push(`Bio: ${p.bio}`);
    if (p.text) lines.push(`Text: ${p.text}`);
    if (p.quotedText) lines.push(`Quoted: ${p.quotedText}`);
    lines.push("");

    questions[`p${i}_class`] = {
      type: "choice",
      instructions: oneWord
        ? `Classify post [${tag}] by @${p.handle || "unknown"} (one-word display name; no full human first and last name). Choose 'non_human_aggregator' unless it is unmistakably a genuine firsthand post by an individual human rather than a brand, tech/news page, aggregator, or pseudonymous account.`
        : `Classify post [${tag}] by @${p.handle || "unknown"}. Choose 'keep' unless it is clearly low-quality noise.`,
      criteria: CATEGORY_CRITERIA,
    };
    questions[`p${i}_account_wide`] = {
      type: "noul",
      instructions: `Is the author of post [${tag}] (@${p.handle || "unknown"}) clearly a non-human account, automated bot (e.g., auto-generated numeric handle, missing/nonsensical or one-word non-person display name, default avatar, or automated posting rate), viral clip/news aggregator, or repost content-mill (NOT an individual human author sharing real firsthand thoughts/work) whose future posts should always be hidden?`,
    };
    questions[`p${i}_unfactual`] = {
      type: "noul",
      instructions: `Does post [${tag}] make a demonstrably false, pseudoscientific, fabricated, scammy, or grossly misleading factual claim? Answer NO for unfamiliar recent news/releases, personal anecdotes, legitimate opinions/debates, skeptical questions, or obvious jokes/sarcasm; answer YES only when the factual claim itself is clearly false, debunked, or deceptive.`,
    };
    questions[`p${i}_bad_argument`] = {
      type: "noul",
      instructions: `Does post [${tag}] rely on a clearly invalid, logically fallacious, or intellectually dishonest argument (e.g., sweeping hasty generalization, blatant strawman, absurd non-sequitur, fabricated statistics, or manipulative fear/miracle-cure logic)? Answer NO for casual updates, demos, obvious jokes/hyperbole, skeptical questions, or reasonable opinionated takes; answer YES only for clearly flawed, bad-faith, or manipulative reasoning.`,
    };
  }

  const resolvedModel = normalizeDecisionModelId(model) || DEFAULT_DECISION_MODEL;

  return {
    model: resolvedModel,
    input: lines.join("\n"),
    questions,
  };
}

function parseDecisionVerdicts(
  posts,
  apiResponse,
  strictness = DEFAULT_STRICTNESS
) {
  const resolvedStrictness = normalizeStrictness(strictness);
  const profile = STRICTNESS_PROFILES[resolvedStrictness];
  const answers = (apiResponse && apiResponse.answers) || {};
  const hidden = [];

  for (let i = 0; i < posts.length; i++) {
    const p = posts[i];
    const cls = answers[`p${i}_class`];
    const acct = answers[`p${i}_account_wide`];
    const unfactual = answers[`p${i}_unfactual`];
    const badArg = answers[`p${i}_bad_argument`];
    if (!cls && !unfactual && !badArg) continue;

    const choice = (cls && cls.choice) || "keep";
    const probs = (cls && (cls.probabilities || cls.scores)) || {};
    const keepProb =
      typeof probs.keep === "number"
        ? probs.keep
        : choice === "keep"
        ? 1
        : 0;
    const effectiveChoice =
      choice !== "keep"
        ? choice
        : resolvedStrictness === "strict"
        ? highestNonKeepCategory(probs)
        : "keep";
    const threshold =
      Object.prototype.hasOwnProperty.call(
        profile.categoryKeepThresholds,
        effectiveChoice
      )
        ? profile.categoryKeepThresholds[effectiveChoice]
        : profile.defaultThreshold;
    const oneWord = isOneWordName(p.name);
    const acctProb = acct && typeof acct.noul === "number" ? acct.noul : 0;
    const oneWordHide = Boolean(oneWord && resolvedStrictness !== "relaxed");
    const slopHide = Boolean(
      (cls && effectiveChoice && effectiveChoice !== "keep" && keepProb < threshold) ||
        oneWordHide
    );
    const hideReason =
      effectiveChoice && effectiveChoice !== "keep"
        ? effectiveChoice
        : "non_human_aggregator";
    const unfactualProb = unfactual && typeof unfactual.noul === "number" ? unfactual.noul : 0;
    const badArgProb = badArg && typeof badArg.noul === "number" ? badArg.noul : 0;

    if (slopHide) {
      const acctThreshold = oneWord
        ? resolvedStrictness === "strict"
          ? 0.55
          : 0.70
        : profile.accountWideThreshold;
      const accountWide = Boolean(
        choice === "non_human_aggregator" &&
          acctProb >= acctThreshold
      );
      hidden.push({
        id: p.id,
        handle: p.handle,
        reason: hideReason,
        accountWide,
      });
    } else if (unfactualProb >= profile.unfactualHideThreshold) {
      hidden.push({
        id: p.id,
        handle: p.handle,
        reason: "unfactual_claim",
        accountWide: false,
      });
    } else if (badArgProb >= profile.invalidArgumentHideThreshold) {
      hidden.push({
        id: p.id,
        handle: p.handle,
        reason: "invalid_argument",
        accountWide: false,
      });
    }
  }

  return hidden;
}

exports.classifyForYouFeed = onRequest(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 15,
    maxInstances: 50,
    secrets: [geminiApiKey],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    const appCheckToken = req.header("X-Firebase-AppCheck");
    if (!appCheckToken) {
      res.status(401).json({ error: "Missing App Check token" });
      return;
    }

    try {
      await getAppCheck().verifyToken(appCheckToken);
    } catch (err) {
      res.status(401).json({ error: "Invalid App Check token" });
      return;
    }

    const rawPosts = req.body && Array.isArray(req.body.posts) ? req.body.posts : null;
    if (!rawPosts || rawPosts.length === 0) {
      res.status(200).json({ hidden: [] });
      return;
    }

    const posts = [];
    for (let i = 0; i < rawPosts.length && posts.length < MAX_POSTS_PER_BATCH; i++) {
      const clean = sanitizePost(rawPosts[i]);
      if (clean && (clean.text || clean.quotedText)) {
        posts.push(clean);
      }
    }

    if (posts.length === 0) {
      res.status(200).json({ hidden: [] });
      return;
    }

    const apiKey = geminiApiKey.value();
    if (!apiKey) {
      res.status(503).json({ error: "Service not configured" });
      return;
    }

    const strictness = normalizeStrictness(req.body && req.body.strictness);
    const oneWordHidden = [];
    const postsToClassify = [];
    for (const p of posts) {
      if (strictness !== "relaxed" && isOneWordName(p.name)) {
        oneWordHidden.push({
          id: p.id,
          handle: p.handle,
          reason: "non_human_aggregator",
          accountWide: false,
        });
      } else {
        postsToClassify.push(p);
      }
    }

    if (postsToClassify.length === 0) {
      res.status(200).json({ hidden: oneWordHidden });
      return;
    }

    try {
      const decisionModel = await resolveDecisionModel();
      const payload = buildDecisionRequest(postsToClassify, decisionModel, strictness);
      const upstream = await fetch(DECISIONS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(payload),
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => "");
        console.error(
          `Decisions API (${decisionModel}) error ${upstream.status}: ${errText.slice(0, 300)}`
        );
        res.status(502).json({ error: "Upstream decision service error", hidden: oneWordHidden });
        return;
      }

      const data = await upstream.json();
      const aiHidden = parseDecisionVerdicts(postsToClassify, data, strictness);
      const allHidden = oneWordHidden.concat(aiHidden);
      console.log(
        `classifyForYouFeed strictness=${strictness} total=${posts.length} oneWordHidden=${oneWordHidden.length} aiHidden=${aiHidden.length}`
      );
      res.status(200).json({ hidden: allHidden });
    } catch (err) {
      console.error("classifyForYouFeed failed:", err && err.message ? err.message : err);
      res.status(500).json({ error: "Classification failed", hidden: oneWordHidden });
    }
  }
);

const FACT_CHECK_DECISION_LABELS = [
  "Fabricated or dangerously misleading",
  "Almost entirely false",
  "Mostly false",
  "Largely unreliable",
  "Questionable; major problems",
  "Mixed; significant unsupported claims",
  "Somewhat credible; some unsupported claims",
  "Generally credible",
  "Credible",
  "Highly credible",
  "Exceptionally well sourced and accurate",
];

const FACT_CHECK_DECISION_PROMPTS = {
  credibility:
    "Rate the overall credibility of the text: factual accuracy, sourcing, balance, and absence of manipulation.",
  sensational:
    "Does the text use sensational, emotionally manipulative, or clickbait language?",
  unsupported:
    "Does the text make strong factual claims without citing evidence or sources?",
  opinion:
    "Is the text primarily opinion or commentary rather than reporting of facts?",
};

function buildFactCheckDecisionRequest(body, modelId) {
  const text = clampText(body && body.text, 3200);
  const author = clampText(body && body.author, 160);
  const rawLinks = body && Array.isArray(body.externalLinks) ? body.externalLinks : [];
  const links = rawLinks
    .filter((u) => typeof u === "string" && /^https?:\/\//i.test(u.trim()))
    .slice(0, 5)
    .map((u) => clampText(u, 300));
  const parts = [];
  if (author) parts.push(`Author: ${author}`);
  if (text) parts.push(`Post:\n${text}`);
  if (links.length) parts.push(`Links:\n${links.join("\n")}`);
  const input = parts.join("\n\n").slice(0, 4000);
  return {
    model: normalizeDecisionModelId(modelId) || DEFAULT_DECISION_MODEL,
    input,
    questions: {
      credibility: {
        type: "score",
        instructions: FACT_CHECK_DECISION_PROMPTS.credibility,
        criteria: FACT_CHECK_DECISION_LABELS,
      },
      sensational: {
        type: "noul",
        instructions: FACT_CHECK_DECISION_PROMPTS.sensational,
      },
      unsupported: {
        type: "noul",
        instructions: FACT_CHECK_DECISION_PROMPTS.unsupported,
      },
      opinion: {
        type: "noul",
        instructions: FACT_CHECK_DECISION_PROMPTS.opinion,
      },
    },
  };
}

function clampUnitProb(val) {
  if (typeof val !== "number" || !Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function parseFactCheckDecisionResponse(data) {
  const a = (data && data.answers) || {};
  const rawScore = a.credibility && typeof a.credibility.score === "number"
    ? a.credibility.score
    : null;
  if (rawScore === null || !Number.isFinite(rawScore)) {
    throw new Error("Decisions API returned no credibility score");
  }
  const score = Math.max(0, Math.min(10, Math.round(rawScore * 10) / 10));
  const labelIndex = Math.max(
    0,
    Math.min(FACT_CHECK_DECISION_LABELS.length - 1, Math.round(score))
  );
  return {
    score,
    label: FACT_CHECK_DECISION_LABELS[labelIndex],
    sensational: clampUnitProb(a.sensational && a.sensational.noul),
    unsupported: clampUnitProb(a.unsupported && a.unsupported.noul),
    opinion: clampUnitProb(a.opinion && a.opinion.noul),
  };
}

exports.factCheckTweet = onRequest(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 15,
    maxInstances: 50,
    secrets: [geminiApiKey],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    const appCheckToken = req.header("X-Firebase-AppCheck");
    if (!appCheckToken) {
      res.status(401).json({ error: "Missing App Check token" });
      return;
    }

    try {
      await getAppCheck().verifyToken(appCheckToken);
    } catch (err) {
      res.status(401).json({ error: "Invalid App Check token" });
      return;
    }

    const rawText = clampText(req.body && req.body.text, 3200);
    if (!rawText) {
      res.status(400).json({ error: "Post text is required for fast check" });
      return;
    }

    const requestedModel = req.body && req.body.model;
    let modelId = DEFAULT_DECISION_MODEL;
    if (typeof requestedModel === "string" && requestedModel.trim()) {
      const normalized = normalizeDecisionModelId(requestedModel);
      if (!normalized) {
        res.status(400).json({ error: "Invalid decision model" });
        return;
      }
      modelId = normalized;
    }

    const apiKey = geminiApiKey.value();
    if (!apiKey) {
      res.status(503).json({ error: "Service not configured" });
      return;
    }

    try {
      const payload = buildFactCheckDecisionRequest(req.body, modelId);
      const upstream = await fetch(DECISIONS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(payload),
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => "");
        console.error(
          `factCheckTweet Decisions API (${modelId}) error ${upstream.status}: ${errText.slice(0, 300)}`
        );
        res.status(502).json({ error: "Upstream decision service error" });
        return;
      }

      const data = await upstream.json();
      const parsed = parseFactCheckDecisionResponse(data);
      res.status(200).json({ model: modelId, ...parsed });
    } catch (err) {
      console.error("factCheckTweet failed:", err && err.message ? err.message : err);
      res.status(500).json({ error: "Fact check failed" });
    }
  }
);

const { manageRssFeed, getRssFeed } = require("./rss/handlers");

exports.manageRssFeed = manageRssFeed;
exports.getRssFeed = getRssFeed;

exports._internal = {
  DEFAULT_DECISION_MODEL,
  REMOTE_CONFIG_DECISION_MODEL_KEY,
  DEFAULT_STRICTNESS,
  STRICTNESS_PROFILES,
  normalizeStrictness,
  normalizeDecisionModelId,
  resolveDecisionModel,
  resetDecisionModelCache,
  buildDecisionRequest,
  parseDecisionVerdicts,
  FACT_CHECK_DECISION_LABELS,
  FACT_CHECK_DECISION_PROMPTS,
  buildFactCheckDecisionRequest,
  parseFactCheckDecisionResponse,
  sanitizePost,
  sampleText,
  CATEGORY_CRITERIA,
  CATEGORY_KEEP_THRESHOLDS,
  KEEP_PROB_HIDE_THRESHOLD,
  ACCOUNT_WIDE_THRESHOLD,
  UNFACTUAL_HIDE_THRESHOLD,
  INVALID_ARGUMENT_HIDE_THRESHOLD,
};
