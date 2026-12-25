"use strict";

const crypto = require("crypto");

function escapeXml(raw) {
  return String(raw == null ? "" : raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeCdata(raw) {
  return String(raw == null ? "" : raw).replace(/\]\]>/g, "]]]]><![CDATA[>");
}

function formatRfc2822(ms) {
  const ts = Number.isFinite(ms) ? ms : Date.now();
  return new Date(ts).toUTCString();
}

function linkifyHtml(escapedText) {
  return escapedText.replace(
    /\bhttps?:\/\/[^\s<>"']+/gi,
    (url) => {
      const clean = url.replace(/[.,!?;:)\]]+$/, "");
      const trailing = url.slice(clean.length);
      return `<a href="${clean}" rel="noopener noreferrer">${clean}</a>${trailing}`;
    }
  );
}

function buildTweetTitle(tweet) {
  const authorTag = tweet.authorHandle ? `@${tweet.authorHandle}` : tweet.authorName || "X";
  const prefix =
    tweet.isRetweet && tweet.repostedByHandle
      ? `RT @${tweet.repostedByHandle} — ${authorTag}: `
      : `${authorTag}: `;
  const compact = String(tweet.text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!compact) {
    if (tweet.media && tweet.media.length > 0) {
      return `${prefix}[Media post]`;
    }
    if (tweet.quoted && tweet.quoted.text) {
      const q = tweet.quoted.text.replace(/\s+/g, " ").trim().slice(0, 80);
      return `${prefix}Quoted — ${q}`;
    }
    return `${prefix}[Post]`;
  }
  const snippet = compact.length > 100 ? `${compact.slice(0, 99).trimEnd()}…` : compact;
  return `${prefix}${snippet}`;
}

function buildTweetHtml(tweet) {
  const parts = [];
  if (tweet.isRetweet && tweet.repostedByHandle) {
    parts.push(
      `<p><em>Reposted by @${escapeXml(tweet.repostedByHandle)}</em></p>`
    );
  }
  if (tweet.text) {
    const htmlText = linkifyHtml(escapeXml(tweet.text)).replace(/\n/g, "<br/>");
    parts.push(`<p>${htmlText}</p>`);
  }
  if (Array.isArray(tweet.media) && tweet.media.length > 0) {
    for (const m of tweet.media) {
      if (!m || !m.url) continue;
      const altAttr = m.alt ? ` alt="${escapeXml(m.alt)}"` : ` alt="Post media"`;
      if (m.type === "video" || m.type === "animated_gif") {
        parts.push(
          `<p><a href="${escapeXml(tweet.url)}"><img src="${escapeXml(m.url)}"${altAttr}/></a><br/><em><a href="${escapeXml(tweet.url)}">Watch ${m.type === "animated_gif" ? "GIF" : "video"} on X</a></em></p>`
        );
      } else {
        parts.push(`<p><img src="${escapeXml(m.url)}"${altAttr}/></p>`);
      }
    }
  }
  if (tweet.quoted && (tweet.quoted.text || tweet.quoted.url)) {
    const qAuthor = tweet.quoted.authorHandle
      ? `${escapeXml(tweet.quoted.authorName || tweet.quoted.authorHandle)} (@${escapeXml(
          tweet.quoted.authorHandle
        )})`
      : escapeXml(tweet.quoted.authorName || "Quoted post");
    const qText = tweet.quoted.text
      ? linkifyHtml(escapeXml(tweet.quoted.text)).replace(/\n/g, "<br/>")
      : "";
    const qLink = tweet.quoted.url
      ? `<br/><a href="${escapeXml(tweet.quoted.url)}">View quoted post</a>`
      : "";
    parts.push(`<blockquote><p><strong>${qAuthor}</strong><br/>${qText}${qLink}</p></blockquote>`);
  }
  return parts.join("\n");
}

function buildExpiredItemXml(expiredAtMs) {
  const ts = Number.isFinite(expiredAtMs) ? expiredAtMs : Date.now();
  const guid = `urn:robin:rss:session-expired:${Math.floor(ts / 60000)}`;
  const html =
    "<p>Your X session for this Following RSS feed has expired or was signed out.</p>" +
    "<p>Open <strong>Robin</strong> &rarr; <strong>Settings</strong> &rarr; <strong>Following RSS Feed</strong> and tap <strong>Refresh Session</strong> to resume updates.</p>";
  return [
    "    <item>",
    "      <title>[Action Required] Reconnect your X session in Robin</title>",
    "      <link>https://x.com/home</link>",
    `      <guid isPermaLink="false">${escapeXml(guid)}</guid>`,
    `      <pubDate>${formatRfc2822(ts)}</pubDate>`,
    "      <dc:creator>Robin</dc:creator>",
    `      <description><![CDATA[${escapeCdata(html)}]]></description>`,
    "    </item>",
  ].join("\n");
}

function buildTweetItemXml(tweet) {
  const title = buildTweetTitle(tweet);
  const creator = tweet.authorHandle
    ? `${tweet.authorName || tweet.authorHandle} (@${tweet.authorHandle})`
    : tweet.authorName || "X";
  const html = buildTweetHtml(tweet);
  const lines = [
    "    <item>",
    `      <title>${escapeXml(title)}</title>`,
    `      <link>${escapeXml(tweet.url)}</link>`,
    `      <guid isPermaLink="true">${escapeXml(tweet.url)}</guid>`,
    `      <pubDate>${formatRfc2822(tweet.publishedAtMs)}</pubDate>`,
    `      <dc:creator>${escapeXml(creator)}</dc:creator>`,
    `      <description><![CDATA[${escapeCdata(html)}]]></description>`,
  ];
  if (Array.isArray(tweet.media) && tweet.media.length > 0 && tweet.media[0].url) {
    lines.push(
      `      <media:content url="${escapeXml(tweet.media[0].url)}" medium="image" />`
    );
  }
  lines.push("    </item>");
  return lines.join("\n");
}

function buildRssXml({
  feedUrl,
  title = "Robin — Following Feed",
  description = "Reverse-chronological X Following timeline generated by Robin.",
  tweets = [],
  sessionExpired = false,
  expiredAtMs = null,
  lastBuildMs = Date.now(),
}) {
  const itemsXml = [];
  if (sessionExpired) {
    itemsXml.push(buildExpiredItemXml(expiredAtMs || lastBuildMs));
  }
  for (const tweet of tweets) {
    itemsXml.push(buildTweetItemXml(tweet));
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">',
    "  <channel>",
    `    <title>${escapeXml(title)}</title>`,
    "    <link>https://x.com/home</link>",
    feedUrl
      ? `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />`
      : "",
    `    <description>${escapeXml(description)}</description>`,
    `    <lastBuildDate>${formatRfc2822(lastBuildMs)}</lastBuildDate>`,
    "    <ttl>10</ttl>",
    "    <generator>Robin</generator>",
    itemsXml.join("\n"),
    "  </channel>",
    "</rss>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function computeWeakEtag(xml) {
  const digest = crypto.createHash("sha256").update(String(xml || ""), "utf8").digest("hex");
  return `W/"${digest.slice(0, 24)}"`;
}

module.exports = {
  escapeXml,
  escapeCdata,
  formatRfc2822,
  buildTweetTitle,
  buildTweetHtml,
  buildRssXml,
  computeWeakEtag,
};
