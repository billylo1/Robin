#!/usr/bin/env node
/**
 * Unit tests for For You Quality Filter in Robin filter-core.js.
 * Validates GraphQL HomeTimeline parsing, followed-account & Following-tab exemptions,
 * Tier 1 local heuristics, Tier 2 native bridge batching, __ROBIN_APPLY_FEED_FILTER__,
 * accountWide caching, and scroll-jump protection.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function createMockElement(tagName, attrs = {}) {
  const attributes = { ...attrs };
  const classListSet = new Set();
  const children = [];
  let parentElement = null;
  let rect = { top: 100, bottom: 250, left: 0, right: 390, width: 390, height: 150 };
  const styleProperties = {};
  const stylePriorities = {};

  const style = {
    getPropertyValue: (p) => styleProperties[p] || "",
    getPropertyPriority: (p) => stylePriorities[p] || "",
    setProperty(p, v, pr = "") {
      styleProperties[p] = String(v);
      stylePriorities[p] = String(pr);
    },
    removeProperty(p) {
      delete styleProperties[p];
      delete stylePriorities[p];
    },
    get display() {
      return styleProperties.display || "";
    },
  };

  let ownText = null;
  const elem = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    isConnected: true,
    style,
    childNodes: children,
    get textContent() {
      if (ownText !== null) return ownText;
      let out = "";
      for (const c of children) {
        out += c.nodeType === 3 ? c.nodeValue || "" : c.textContent || "";
      }
      return out;
    },
    set textContent(v) {
      ownText = v === null || v === undefined ? "" : String(v);
    },
    get children() {
      return children.filter((c) => c.nodeType === 1);
    },
    get parentElement() {
      return parentElement;
    },
    set parentElement(p) {
      parentElement = p;
    },
    get parentNode() {
      return parentElement;
    },
    classList: {
      contains: (c) => classListSet.has(c),
      add: (c) => classListSet.add(c),
      remove: (c) => classListSet.delete(c),
      toggle: (c, force) => {
        if (force !== undefined) {
          if (force) classListSet.add(c);
          else classListSet.delete(c);
          return force;
        }
        if (classListSet.has(c)) {
          classListSet.delete(c);
          return false;
        }
        classListSet.add(c);
        return true;
      },
    },
    getAttribute: (n) => (attributes[n] !== undefined ? attributes[n] : null),
    setAttribute: (n, v) => {
      attributes[n] = String(v);
    },
    removeAttribute: (n) => {
      delete attributes[n];
    },
    hasAttribute: (n) => attributes[n] !== undefined,
    appendChild(child) {
      child.parentElement = elem;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentElement = elem;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx === -1) children.push(child);
      else children.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    },
    remove() {
      if (parentElement) {
        const idx = parentElement.childNodes.indexOf(elem);
        if (idx !== -1) parentElement.childNodes.splice(idx, 1);
        parentElement = null;
      }
    },
    setMockRect(r) {
      rect = r;
    },
    getBoundingClientRect: () => rect,
    matches(sel) {
      return matchesSelector(elem, sel);
    },
    querySelectorAll(sel) {
      return queryAll(elem, sel);
    },
    querySelector(sel) {
      const r = queryAll(elem, sel);
      return r.length ? r[0] : null;
    },
    closest(sel) {
      let cur = elem;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === elem) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    _listeners: {},
    addEventListener(type, fn) {
      if (typeof fn !== "function") return;
      elem._listeners[type] = elem._listeners[type] || [];
      elem._listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!elem._listeners[type]) return;
      elem._listeners[type] = elem._listeners[type].filter((h) => h !== fn);
    },
    clickCount: 0,
    onClick: null,
    click() {
      elem.clickCount += 1;
      if (typeof elem.onClick === "function") elem.onClick(elem);
      for (const h of elem._listeners.click || []) {
        h({ preventDefault() {}, stopPropagation() {} });
      }
    },
  };
  return elem;
}

function matchesSingle(el, sel) {
  sel = sel.trim();
  if (!sel) return false;
  const withoutAttrs = sel.replace(/\[[^\]]*\]/g, "");
  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(withoutAttrs);
  if (tagMatch && el.tagName !== tagMatch[1].toUpperCase()) return false;
  const idRe = /#([a-zA-Z0-9_-]+)/g;
  let idMatch;
  while ((idMatch = idRe.exec(withoutAttrs)) !== null) {
    const elId = el.id || el.getAttribute("id") || "";
    if (elId !== idMatch[1]) return false;
  }
  const classRe = /\.([a-zA-Z0-9_-]+)/g;
  let clsMatch;
  while ((clsMatch = classRe.exec(withoutAttrs)) !== null) {
    const cls = clsMatch[1];
    const hasCls =
      (el.classList && el.classList.contains(cls)) ||
      String(el.className || "").split(/\s+/).includes(cls);
    if (!hasCls) return false;
  }
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:([*^$]?)=["']?([^"'\]]*)["']?)?\]/g;
  let m;
  while ((m = attrRe.exec(sel)) !== null) {
    const [, name, op, val] = m;
    const actual = el.getAttribute(name);
    if (actual === null) return false;
    if (op === undefined && val === undefined) continue;
    if (op === "" && actual !== val) return false;
    if (op === "*" && !actual.includes(val)) return false;
    if (op === "^" && !actual.startsWith(val)) return false;
    if (op === "$" && !actual.endsWith(val)) return false;
  }
  return true;
}

function matchesSelector(el, sel) {
  return sel.split(",").some((part) => matchesSingle(el, part));
}

function queryAll(root, selector) {
  const results = [];
  const parts = selector.split(",").map((s) => s.trim());
  function walk(node) {
    for (const child of node.children || []) {
      for (const p of parts) {
        if (p.includes(" ")) {
          const [parentSel, childSel] = p.split(/\s+/);
          if (matchesSingle(child, childSel)) {
            let anc = child.parentElement;
            while (anc && anc !== root.parentElement) {
              if (matchesSingle(anc, parentSel)) {
                results.push(child);
                break;
              }
              anc = anc.parentElement;
            }
          }
        } else if (matchesSingle(child, p)) {
          results.push(child);
        }
      }
      walk(child);
    }
  }
  walk(root);
  return results;
}

function createTweetCell(handle, id, text) {
  const cell = createMockElement("div", { "data-testid": "cellInnerDiv" });
  const article = createMockElement("article", { "data-testid": "tweet" });
  const link = createMockElement("a", { href: `/${handle}/status/${id}` });
  const time = createMockElement("time");
  link.appendChild(time);
  const textDiv = createMockElement("div", { "data-testid": "tweetText", lang: "en" });
  textDiv.textContent = text;
  article.appendChild(link);
  article.appendChild(textDiv);
  cell.appendChild(article);
  return cell;
}

function makeGraphQLEntry({
  id,
  handle,
  name = null,
  text,
  bio = "",
  following = false,
  followers = 5000,
  friends = 200,
  defaultProfileImage = false,
  verifiedType = null,
  hashtags = [],
  promoted = false,
  hasMedia = false,
  hasUrls = false,
  urls = null,
  inReplyTo = null,
  noteTweet = null,
  statusesCount = 500,
  userCreatedAt = "Mon Jan 01 00:00:00 +0000 2024",
}) {
  const displayName = name === null ? "Test Author" : name;
  const result = {
    __typename: "Tweet",
    rest_id: id,
    core: {
      user_results: {
        result: {
          is_blue_verified: true,
          relationship_perspectives: { following },
          core: { screen_name: handle, name: displayName, created_at: userCreatedAt },
          legacy: {
            screen_name: handle,
            name: displayName,
            description: bio,
            followers_count: followers,
            friends_count: friends,
            statuses_count: statusesCount,
            default_profile_image: defaultProfileImage,
            ...(verifiedType ? { verified_type: verifiedType } : {}),
            created_at: userCreatedAt,
          },
        },
      },
    },
    legacy: {
      full_text: text,
      created_at: "Sat Oct 03 19:23:05 +0000 2026",
      ...(inReplyTo ? { in_reply_to_status_id_str: inReplyTo } : {}),
      entities: {
        hashtags: hashtags.map((h) => ({ text: h })),
        urls: urls || (hasUrls ? [{ expanded_url: "https://example.com" }] : []),
        media: hasMedia ? [{ type: "photo" }] : [],
      },
    },
  };
  if (noteTweet) {
    result.note_tweet = {
      note_tweet_results: {
        result: noteTweet,
      },
    };
  }
  return {
    content: {
      itemContent: {
        ...(promoted ? { promotedMetadata: { impressionId: "ad-1" } } : {}),
        tweet_results: {
          result,
        },
      },
    },
  };
}

function createSandbox(settings, pathname = "/home", sharedSessionMap = null) {
  const htmlEl = createMockElement("html");
  const headEl = createMockElement("head");
  const bodyEl = createMockElement("body");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const aiBatches = [];
  const qualityStatuses = [];
  const bootEvents = [];
  const fetchResolvers = [];
  const docListeners = {};
  const windowListeners = {};
  let nextTimerId = 1;
  const pendingTimers = new Map();
  const sessionMap = sharedSessionMap instanceof Map ? sharedSessionMap : new Map();

  class MockXHR {
    open(method, url) {
      this._url = url;
    }
    send() {}
    addEventListener(evt, cb) {
      this._onLoad = cb;
    }
  }

  const document = {
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    readyState: "complete",
    createElement: (t) => createMockElement(t),
    getElementById: (id) => {
      function find(node) {
        if (!node || !node.children) return null;
        for (const c of node.children) {
          if (c.id === id) return c;
          const nested = find(c);
          if (nested) return nested;
        }
        return null;
      }
      return find(htmlEl);
    },
    querySelector: (s) => htmlEl.querySelector(s),
    querySelectorAll: (s) => htmlEl.querySelectorAll(s),
    addEventListener(evt, cb) {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(cb);
    },
    dispatchMockEvent(evt, evObj) {
      for (const cb of docListeners[evt] || []) {
        cb(evObj);
      }
    },
  };

  const windowObj = {
    document,
    location: {
      pathname,
      href: `https://x.com${pathname}`,
      search: "",
      hash: "",
    },
    history: {
      pushState(_state, _title, nextUrl) {
        if (nextUrl) {
          const u = new URL(String(nextUrl), "https://x.com");
          windowObj.location.pathname = u.pathname;
          windowObj.location.href = u.href;
        }
      },
      replaceState(_state, _title, nextUrl) {
        if (nextUrl) {
          const u = new URL(String(nextUrl), "https://x.com");
          windowObj.location.pathname = u.pathname;
          windowObj.location.href = u.href;
        }
      },
    },
    navigator: { userAgent: "" },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: {
      getItem: (k) => (sessionMap.has(String(k)) ? sessionMap.get(String(k)) : null),
      setItem: (k, v) => {
        sessionMap.set(String(k), String(v));
      },
      removeItem: (k) => {
        sessionMap.delete(String(k));
      },
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible", position: "static" }),
    __ROBIN_SETTINGS__: settings,
    XMLHttpRequest: MockXHR,
    fetch(url) {
      return new Promise((resolve) => {
        fetchResolvers.push({ url, resolve });
      });
    },
    webkit: {
      messageHandlers: {
        mtBoot: {
          postMessage(nonce) {
            bootEvents.push(nonce);
          },
        },
        robinFeedFilter: {
          postMessage(payload) {
            aiBatches.push(payload);
          },
        },
        robinFeedQualityStatus: {
          postMessage(payload) {
            qualityStatuses.push({
              active: Boolean(payload.active),
              count: Number(payload.count),
              revealed: Boolean(payload.revealed),
            });
          },
        },
      },
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb) => cb(),
    setTimeout: (cb, ms) => {
      if (ms <= 20) {
        cb();
        return 0;
      }
      const id = nextTimerId++;
      pendingTimers.set(id, { cb, ms });
      return id;
    },
    clearTimeout(id) {
      pendingTimers.delete(id);
    },
    setInterval: () => 0,
    clearInterval() {},
    addEventListener(evt, cb) {
      windowListeners[evt] = windowListeners[evt] || [];
      windowListeners[evt].push(cb);
    },
    removeEventListener(evt, cb) {
      if (!windowListeners[evt]) return;
      windowListeners[evt] = windowListeners[evt].filter((fn) => fn !== cb);
    },
    dispatchEvent(ev) {
      const type = typeof ev === "string" ? ev : ev && ev.type;
      const evObj = typeof ev === "string" ? { type } : ev;
      for (const cb of windowListeners[type] || []) {
        cb(evObj);
      }
    },
    scrollY: 0,
    innerHeight: 800,
    innerWidth: 390,
    performance: { now: () => Date.now() },
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.globalThis = windowObj;

  const src = fs.readFileSync(
    path.resolve(__dirname, "../ios/Robin/Resources/x-filter/filter-core.js"),
    "utf8"
  );
  vm.runInNewContext(src, windowObj);

  function flushTimeouts(maxMs = 500) {
    const entries = Array.from(pendingTimers.entries()).filter(([, t]) => t.ms <= maxMs);
    for (const [id, t] of entries) {
      pendingTimers.delete(id);
      t.cb();
    }
  }

  return {
    windowObj,
    bodyEl,
    document,
    aiBatches,
    qualityStatuses,
    bootEvents,
    fetchResolvers,
    sessionMap,
    flushTimeouts,
  };
}

async function runTests() {
  // 1. HomeTimeline (For You) with Smart AI mode
  const { windowObj, bodyEl, aiBatches, fetchResolvers } = createSandbox({
    forceFollowing: false,
    hideForYouTab: false,
    preferLatest: false,
    forYouQualityFilter: "ai",
  });

  const cellFollowed = createTweetCell("friend", "1001", "This.");
  const cellHashtagAttr = createTweetCell(
    "Ronald_vanLoon",
    "1002",
    "#AI demo by @orig #ML #Tech #Auto #Data"
  );
  const cellBaitCta = createTweetCell(
    "hustle_bro",
    "1003",
    'Comment "AI" and I\'ll DM you the secret prompt!'
  );
  const cellUselessShort = createTweetCell("hype_reply", "1004", "This.");
  const cellCreator5Tags = createTweetCell(
    "cre8ivepark",
    "1005",
    "My weekend spatial viz #a #b #c #d #e"
  );
  const cellAggregatorAI = createTweetCell(
    "Rainmaker1973",
    "1006",
    "The Butterfly Mendocino Motor by Semyon Nazarov"
  );
  const cellAboveViewport = createTweetCell(
    "slop_above",
    "1007",
    "Formulaic AI slop above viewport"
  );
  cellAboveViewport.setMockRect({ top: -300, bottom: -50, left: 0, right: 390, width: 390, height: 250 });

  for (const c of [
    cellFollowed,
    cellHashtagAttr,
    cellBaitCta,
    cellUselessShort,
    cellCreator5Tags,
    cellAggregatorAI,
    cellAboveViewport,
  ]) {
    bodyEl.appendChild(c);
  }

  // Trigger a mocked HomeTimeline GraphQL fetch
  const fetchPromise = windowObj.fetch(
    "https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D"
  );
  const gqlPayload = {
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              entries: [
                makeGraphQLEntry({ id: "1001", handle: "friend", text: "This.", following: true }),
                makeGraphQLEntry({
                  id: "1002",
                  handle: "Ronald_vanLoon",
                  text: "#AI demo by @orig #ML #Tech #Auto #Data",
                  hashtags: ["AI", "ML", "Tech", "Auto", "Data"],
                }),
                makeGraphQLEntry({
                  id: "1003",
                  handle: "hustle_bro",
                  text: 'Comment "AI" and I\'ll DM you the secret prompt!',
                }),
                makeGraphQLEntry({ id: "1004", handle: "hype_reply", text: "This." }),
                makeGraphQLEntry({
                  id: "1005",
                  handle: "cre8ivepark",
                  text: "My weekend spatial viz #a #b #c #d #e",
                  hashtags: ["a", "b", "c", "d", "e"],
                }),
                makeGraphQLEntry({
                  id: "1006",
                  handle: "Rainmaker1973",
                  text: "The Butterfly Mendocino Motor by Semyon Nazarov",
                }),
                makeGraphQLEntry({
                  id: "1007",
                  handle: "slop_above",
                  text: "Formulaic AI slop above viewport",
                }),
              ],
            },
          ],
        },
      },
    },
  };

  fetchResolvers[0].resolve({
    clone: () => ({
      text: async () => JSON.stringify(gqlPayload),
    }),
  });
  await fetchPromise;
  await new Promise((r) => setImmediate(r));

  // Verify Tier 1 results & exemptions
  assert.strictEqual(cellFollowed.getAttribute("data-mt-quality-hide"), null, "Followed account must never be hidden");
  assert.strictEqual(cellHashtagAttr.getAttribute("data-mt-quality-hide"), "1", "4+ hashtags + by @ should hide in Tier 1");
  assert.strictEqual(cellBaitCta.getAttribute("data-mt-quality-hide"), "1", "Comment X and I'll DM should hide in Tier 1");
  assert.strictEqual(cellUselessShort.getAttribute("data-mt-quality-hide"), "1", "Useless short 'This.' should hide in Tier 1");
  assert.strictEqual(cellCreator5Tags.getAttribute("data-mt-quality-hide"), null, "5 hashtags without attribution should NOT hide in Tier 1");

  // Verify Tier 2 batch only sent the 3 ambiguous unfollowed posts (1005, 1006, 1007)
  assert.strictEqual(aiBatches.length, 1, "Expected 1 batched AI call");
  const sentIds = Array.from(aiBatches[0].posts, (p) => p.id);
  assert.deepStrictEqual(sentIds, ["1005", "1006", "1007"], "Tier 2 batch should exclude followed & Tier-1-hidden posts");

  // Apply native Tier 2 response
  windowObj.__ROBIN_APPLY_FEED_FILTER__({
    keptIds: ["1005"],
    hidden: [
      { id: "1006", handle: "Rainmaker1973", reason: "non_human_aggregator", accountWide: true },
      { id: "1007", handle: "slop_above", reason: "ai_slop", accountWide: false },
    ],
  });

  assert.strictEqual(cellCreator5Tags.getAttribute("data-mt-quality-hide"), null, "AI-kept post must stay visible");
  assert.strictEqual(cellAggregatorAI.getAttribute("data-mt-quality-hide"), "1", "AI-hidden post in viewport must be hidden");
  assert.strictEqual(cellAggregatorAI.style.display, "", "Hidden cell must keep layout box for X VirtualScroller");
  assert.strictEqual(cellAggregatorAI.getAttribute("aria-hidden"), "true", "Hidden cell must have aria-hidden=true");
  assert.strictEqual(cellAboveViewport.getAttribute("data-mt-quality-hide"), null, "Above-viewport cell must not collapse immediately (scroll-jump protection)");

  // Verify accountWide cache hides a brand-new post from Rainmaker1973 immediately without another AI call
  const cellRainmaker2 = createTweetCell("Rainmaker1973", "1008", "Another viral physics clip");
  bodyEl.appendChild(cellRainmaker2);
  const fetchPromise2 = windowObj.fetch(
    "https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D"
  );
  fetchResolvers[1].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            home: {
              home_timeline_urt: {
                instructions: [
                  {
                    entries: [
                      makeGraphQLEntry({
                        id: "1008",
                        handle: "Rainmaker1973",
                        text: "Another viral physics clip",
                      }),
                    ],
                  },
                ],
              },
            },
          },
        }),
    }),
  });
  await fetchPromise2;
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(
    aiBatches.filter((b) => b.posts && b.posts.length > 0).length,
    1,
    "Account-wide cached handle should not trigger a second AI call"
  );
  assert.strictEqual(cellRainmaker2.getAttribute("data-mt-quality-hide"), "1", "Account-wide cached handle should hide immediately");

  // 2. Verify Following feed (HomeLatestTimeline) never hides or calls AI
  const followingEnv = createSandbox({
    forceFollowing: true,
    hideForYouTab: true,
    preferLatest: true,
    forYouQualityFilter: "ai",
  });
  const followingCell = createTweetCell("hype_reply", "2001", "This.");
  followingEnv.bodyEl.appendChild(followingCell);
  const fp = followingEnv.windowObj.fetch(
    "https://x.com/i/api/graphql/abc123/HomeLatestTimeline?variables=%7B%22enableRanking%22%3Afalse%7D"
  );
  followingEnv.fetchResolvers[0].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            home: {
              home_timeline_urt: {
                instructions: [
                  {
                    entries: [makeGraphQLEntry({ id: "2001", handle: "hype_reply", text: "This." })],
                  },
                ],
              },
            },
          },
        }),
    }),
  });
  await fp;
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(followingEnv.aiBatches.length, 0, "Following timeline must never invoke For You AI filter");
  assert.strictEqual(followingCell.getAttribute("data-mt-quality-hide"), null, "Following timeline must never apply quality hide");

  // 3. Verify category / list tabs (GenericTimelineById / ListLatestTweetsTimeline) ARE filtered
  const catEnv = createSandbox({
    forceFollowing: true,
    hideForYouTab: true,
    preferLatest: true,
    hidePageHeader: false,
    forYouQualityFilter: "ai",
  });
  const catCell = createTweetCell("cat_spammer", "3001", "This.");
  catEnv.bodyEl.appendChild(catCell);
  const cp = catEnv.windowObj.fetch(
    "https://x.com/i/api/graphql/xyz789/GenericTimelineById?variables=%7B%7D"
  );
  catEnv.fetchResolvers[0].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            timeline: {
              timeline: {
                instructions: [
                  {
                    entries: [makeGraphQLEntry({ id: "3001", handle: "cat_spammer", text: "This." })],
                  },
                ],
              },
            },
          },
        }),
    }),
  });
  await cp;
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(catCell.getAttribute("data-mt-quality-hide"), "1", "Category tab (GenericTimelineById) should filter low-quality posts");

  // 4. Long firsthand post with 10 trailing hashtags + mention-pod spam vs reply thread + note_tweet entity_set
  const longEnv = createSandbox({
    forceFollowing: false,
    hideForYouTab: false,
    preferLatest: false,
    forYouQualityFilter: "ai",
  });
  const longProse =
    "Continuing my weekend explorations in spatial data visualization for Deep Space Missions. " +
    "The real challenge is balancing NASA JPL Horizons ephemeris accuracy with readable orbital paths across " +
    "nine robotic probes so visitors can scrub decades of exploration chronologically in a small room and compare " +
    "Cassini, Voyager, Rosetta, OSIRIS-REx, and New Horizons trajectories side by side without clipping any landmarks. ";
  const longCreatorText =
    longProse +
    "#CosmicXR #DeepSpace #XR #Spatial #NASA #JPL #DataViz #Design #Science #Space";
  const mentionPodText =
    "New Raspberry Pi prototype detects track defects using edge AI @user1 @user2 @user3 @user4 @user5 @user6 @user7 @user8";
  const replyWithMentionsText =
    "@alice @bob @carol @dave @eve @frank @grace @heidi Agree on using an explicit backoff timer here.";
  const noteTailCtaText =
    "Here is a 500-character technical overview explaining why deterministic harness evaluation outperforms loose LLM prompting in production systems. " +
    "We logged latency, token budgets, structured outputs, and error recovery across five thousand synthetic runs without seeing drift or regressions. " +
    "Many teams miss the basic setup details for caching repeatable prompts safely across mobile clients and edge Cloud Functions. " +
    'Full architecture checklist ready — Comment "GUIDE" and I\'ll DM you the PDF!';
  const noteWithDomainsText =
    "We open-sourced our reproducible spatial trajectory benchmark along with weights, dataset generator, and evaluation harness for robotics research teams to verify independently on commodity GPUs. " +
    "Full paper and benchmark scripts linked at the bottom so anyone can replicate every table from Section 4 in under ten minutes. " +
    "Source: arxiv.org/abs/2609.02882 and github.com/example/spatial-bench";

  const longCreatorCell = createTweetCell("cre8ivepark", "4001", longCreatorText);
  const mentionPodCell = createTweetCell("bamitav", "4002", mentionPodText);
  const replyCell = createTweetCell("eng_reply", "4003", replyWithMentionsText);
  const noteCtaCell = createTweetCell("hustle_note", "4004", noteTailCtaText);
  const noteDomainsCell = createTweetCell("research_lab", "4005", noteWithDomainsText);
  for (const c of [longCreatorCell, mentionPodCell, replyCell, noteCtaCell, noteDomainsCell]) {
    longEnv.bodyEl.appendChild(c);
  }

  const lp = longEnv.windowObj.fetch("https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D");
  longEnv.fetchResolvers[0].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            home: {
              home_timeline_urt: {
                instructions: [
                  {
                    entries: [
                      makeGraphQLEntry({
                        id: "4001",
                        handle: "cre8ivepark",
                        text: longCreatorText,
                        hashtags: ["CosmicXR", "DeepSpace", "XR", "Spatial", "NASA", "JPL", "DataViz", "Design", "Science", "Space"],
                      }),
                      makeGraphQLEntry({
                        id: "4002",
                        handle: "bamitav",
                        text: mentionPodText,
                      }),
                      makeGraphQLEntry({
                        id: "4003",
                        handle: "eng_reply",
                        text: replyWithMentionsText,
                        inReplyTo: "999",
                      }),
                      makeGraphQLEntry({
                        id: "4004",
                        handle: "hustle_note",
                        text: noteTailCtaText.slice(0, 260),
                        noteTweet: {
                          text: noteTailCtaText,
                          entity_set: { hashtags: [], urls: [] },
                        },
                      }),
                      makeGraphQLEntry({
                        id: "4005",
                        handle: "research_lab",
                        text: noteWithDomainsText.slice(0, 260),
                        noteTweet: {
                          text: noteWithDomainsText,
                          entity_set: {
                            hashtags: [],
                            urls: [
                              { expanded_url: "https://arxiv.org/abs/2609.02882" },
                              { expanded_url: "https://www.github.com/example/spatial-bench" },
                              { expanded_url: "https://t.co/short" },
                            ],
                          },
                        },
                        statusesCount: 3650,
                      }),
                    ],
                  },
                ],
              },
            },
          },
        }),
    }),
  });
  await lp;
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(longCreatorCell.getAttribute("data-mt-quality-hide"), null, "Long firsthand post with trailing hashtags must NOT hide in Tier 1");
  assert.strictEqual(mentionPodCell.getAttribute("data-mt-quality-hide"), "1", "Non-reply >=8 @mention pod must hide in Tier 1");
  assert.strictEqual(replyCell.getAttribute("data-mt-quality-hide"), null, "Reply thread with 8 leading @mentions must NOT hide as mention pod");
  assert.strictEqual(noteCtaCell.getAttribute("data-mt-quality-hide"), "1", "Long note_tweet ending in DM CTA must hide in Tier 1");

  const longSent = Array.from(longEnv.aiBatches[0].posts);
  assert.deepStrictEqual(
    longSent.map((p) => p.id),
    ["4001", "4003", "4005"],
    "Long creator post, normal reply, and research note should reach Tier 2"
  );
  const sentCreator = longSent.find((p) => p.id === "4001");
  assert(sentCreator.text.includes(" [...] "), "Long text >460 chars must be head+tail sampled");
  assert(sentCreator.text.includes("#Space"), "Tail hashtags should be preserved in sampled text");
  assert(sentCreator.charCount > 460, "charCount should reflect full unsampled length");
  assert.strictEqual(sentCreator.hashtagCount, 10, "hashtagCount should preserve all 10 hashtags");

  const sentResearch = longSent.find((p) => p.id === "4005");
  assert.deepStrictEqual(Array.from(sentResearch.urlDomains), ["arxiv.org", "github.com"], "Should extract clean urlDomains from note_tweet.entity_set excluding t.co");
  assert(sentResearch.text.includes("github.com/example/spatial-bench"), "Tail citation should survive head+tail sampling");
  assert.strictEqual(typeof sentResearch.statusesPerDay, "number", "statusesPerDay should be populated");

  // 5. Cached tab switch on /home updates quality hide state immediately without new GraphQL fetch
  const tabEnv = createSandbox({
    forceFollowing: false,
    hideForYouTab: false,
    preferLatest: false,
    forYouQualityFilter: "ai",
  });
  const tabList = createMockElement("div", { role: "tablist" });
  const tabForYou = createMockElement("div", { role: "tab", "aria-selected": "true" });
  tabForYou.textContent = "For you";
  const tabFollowing = createMockElement("div", { role: "tab", "aria-selected": "false" });
  tabFollowing.textContent = "Following";
  tabList.appendChild(tabForYou);
  tabList.appendChild(tabFollowing);
  tabEnv.bodyEl.appendChild(tabList);

  const tabCell = createTweetCell("slop_tab", "5001", "This.");
  tabEnv.bodyEl.appendChild(tabCell);
  const tp = tabEnv.windowObj.fetch("https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D");
  tabEnv.fetchResolvers[0].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            home: {
              home_timeline_urt: {
                instructions: [
                  { entries: [makeGraphQLEntry({ id: "5001", handle: "slop_tab", text: "This." })] },
                ],
              },
            },
          },
        }),
    }),
  });
  await tp;
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(tabCell.getAttribute("data-mt-quality-hide"), "1", "Initially hidden on For you tab");

  // Simulate React switching to Following tab without firing a GraphQL response
  tabForYou.setAttribute("aria-selected", "false");
  tabFollowing.setAttribute("aria-selected", "true");
  tabEnv.document.dispatchMockEvent("click", { target: tabFollowing });
  assert.strictEqual(tabCell.getAttribute("data-mt-quality-hide"), null, "Switching to Following tab must unhide quality cells immediately");

  // Simulate switching back to cached For you tab
  tabFollowing.setAttribute("aria-selected", "false");
  tabForYou.setAttribute("aria-selected", "true");
  tabEnv.document.dispatchMockEvent("click", { target: tabForYou });
  assert.strictEqual(tabCell.getAttribute("data-mt-quality-hide"), "1", "Switching back to For you tab must re-hide cached quality cells immediately");

  // 6. Non-quality paths (/elonmusk) never dispatch AI or hide; /i/communities/123 both dispatches and hides
  const profileEnv = createSandbox(
    { forceFollowing: false, hideForYouTab: false, forYouQualityFilter: "ai" },
    "/elonmusk"
  );
  const profCell = createTweetCell("prof_user", "6001", "This.");
  profileEnv.bodyEl.appendChild(profCell);
  const pp = profileEnv.windowObj.fetch("https://x.com/i/api/graphql/xyz/GenericTimelineById?variables=%7B%7D");
  profileEnv.fetchResolvers[0].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            timeline: {
              timeline: {
                instructions: [
                  { entries: [makeGraphQLEntry({ id: "6001", handle: "prof_user", text: "This." })] },
                ],
              },
            },
          },
        }),
    }),
  });
  await pp;
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(profileEnv.aiBatches.length, 0, "Non-quality path (/elonmusk) must never dispatch AI batches");
  assert.strictEqual(profCell.getAttribute("data-mt-quality-hide"), null, "Non-quality path must never hide cells");

  const commEnv = createSandbox(
    { forceFollowing: false, hideForYouTab: false, forYouQualityFilter: "ai" },
    "/i/communities/123"
  );
  const commCellLocal = createTweetCell("comm_hype", "6002", "This.");
  const commCellAi = createTweetCell("comm_bot", "6003", "Viral reposted clip from someone else");
  commEnv.bodyEl.appendChild(commCellLocal);
  commEnv.bodyEl.appendChild(commCellAi);
  const cmp = commEnv.windowObj.fetch("https://x.com/i/api/graphql/xyz/CommunityTweetsTimeline?variables=%7B%7D");
  commEnv.fetchResolvers[0].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            communityResults: {
              result: {
                ranked_community_timeline: {
                  timeline: {
                    instructions: [
                      {
                        entries: [
                          makeGraphQLEntry({ id: "6002", handle: "comm_hype", text: "This." }),
                          makeGraphQLEntry({ id: "6003", handle: "comm_bot", text: "Viral reposted clip from someone else" }),
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
        }),
    }),
  });
  await cmp;
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(commCellLocal.getAttribute("data-mt-quality-hide"), "1", "/i/communities/123 must hide Tier 1 slop");
  assert.strictEqual(commEnv.aiBatches.length, 1, "/i/communities/123 must dispatch Tier 2 batch");
  commEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
    keptIds: [],
    hidden: [{ id: "6003", handle: "comm_bot", reason: "non_human_aggregator", accountWide: false }],
  });
  assert.strictEqual(commCellAi.getAttribute("data-mt-quality-hide"), "1", "/i/communities/123 must apply Tier 2 AI hide verdicts");

  // 7. retryIds clears qualityQueuedById so skipped/failed posts can re-dispatch
  commEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
    keptIds: [],
    hidden: [],
    retryIds: ["6004"],
  });
  const retryFetch1 = commEnv.windowObj.fetch("https://x.com/i/api/graphql/xyz/CommunityTweetsTimeline?variables=%7B%7D");
  commEnv.fetchResolvers[1].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            communityResults: {
              result: {
                ranked_community_timeline: {
                  timeline: {
                    instructions: [
                      { entries: [makeGraphQLEntry({ id: "6004", handle: "author_retry", text: "Borderline post awaiting retry" })] },
                    ],
                  },
                },
              },
            },
          },
        }),
    }),
  });
  await retryFetch1;
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(commEnv.aiBatches.length, 2, "6004 queued on initial fetch");

  commEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({ keptIds: [], hidden: [], retryIds: ["6004"] });
  const retryFetch2 = commEnv.windowObj.fetch("https://x.com/i/api/graphql/xyz/CommunityTweetsTimeline?variables=%7B%7D");
  commEnv.fetchResolvers[2].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            communityResults: {
              result: {
                ranked_community_timeline: {
                  timeline: {
                    instructions: [
                      { entries: [makeGraphQLEntry({ id: "6004", handle: "author_retry", text: "Borderline post awaiting retry" })] },
                    ],
                  },
                },
              },
            },
          },
        }),
    }),
  });
  await retryFetch2;
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(commEnv.aiBatches.length, 3, "retryIds must allow 6004 to be re-dispatched");

  // 8. Direct unit tests on functions/index.js _internal
  const fnInternal = require("../functions/index.js")._internal;
  assert.strictEqual(fnInternal.sampleText("  hello   world  ", 40, 20, 10), "hello world");
  const headTail = fnInternal.sampleText("HEAD " + "x".repeat(60) + " TAIL", 30, 10, 10);
  assert(headTail.startsWith("HEAD "), "sampleText preserves head");
  assert(headTail.includes(" [...] "), "sampleText inserts [...] separator");
  assert(headTail.endsWith(" TAIL"), "sampleText preserves tail");

  const legacySanitized = fnInternal.sanitizePost({
    id: "7001",
    handle: "legacy_client",
    text: "Hello world",
    followers: 100,
    friends: 50,
  });
  assert.strictEqual(legacySanitized.mentionCount, 0);
  assert.deepStrictEqual(legacySanitized.urlDomains, []);

  const enrichedSanitized = fnInternal.sanitizePost({
    id: "7002",
    handle: "new_client",
    text: "Check our benchmark",
    mentionCount: 2,
    charCount: 512,
    urlDomains: ["www.arXiv.org", "t.co", "github.com", "x.com", "docs.rs"],
    statusesPerDay: 14.37,
    accountAgeDays: 90,
  });
  assert.deepStrictEqual(enrichedSanitized.urlDomains, ["arxiv.org", "github.com", "docs.rs"]);
  assert.strictEqual(enrichedSanitized.statusesPerDay, 14.4);
  const reqPayload = fnInternal.buildDecisionRequest([enrichedSanitized]);
  assert.strictEqual(fnInternal.DEFAULT_DECISION_MODEL, "gemini-decision-2");
  assert.strictEqual(reqPayload.model, "gemini-decision-2");
  assert.strictEqual(
    fnInternal.buildDecisionRequest([enrichedSanitized], "gemini-decision-1").model,
    "gemini-decision-1"
  );
  assert.strictEqual(
    fnInternal.buildDecisionRequest([enrichedSanitized], "gemini-4-carbon").model,
    "gemini-decision-2"
  );
  assert(reqPayload.input.includes("mentions=2"));
  assert(reqPayload.input.includes("chars=512"));
  assert(reqPayload.input.includes("posts/day=14.4"));
  assert(reqPayload.input.includes("age=90d"));
  assert(reqPayload.input.includes("links=arxiv.org,github.com,docs.rs"));
  assert(reqPayload.questions.p0_class && reqPayload.questions.p0_class.type === "choice");
  assert(reqPayload.questions.p0_account_wide && reqPayload.questions.p0_account_wide.type === "noul");
  assert(reqPayload.questions.p0_unfactual && reqPayload.questions.p0_unfactual.type === "noul");
  assert(reqPayload.questions.p0_bad_argument && reqPayload.questions.p0_bad_argument.type === "noul");

  const verdictPosts = [
    { id: "8001", handle: "ai_borderline" },
    { id: "8002", handle: "ai_clear" },
    { id: "8003", handle: "useless_borderline" },
    { id: "8004", handle: "agg_low_noul" },
    { id: "8005", handle: "agg_high_noul" },
    { id: "8006", handle: "split_prob_agg" },
    { id: "8007", handle: "keep_but_hoax" },
    { id: "8008", handle: "keep_but_fallacy" },
    { id: "8009", handle: "keep_borderline_cred" },
    { id: "8010", handle: "agg_and_hoax" },
  ];
  const verdicts = fnInternal.parseDecisionVerdicts(verdictPosts, {
    answers: {
      p0_class: { choice: "ai_slop", confidence: 0.65, probabilities: { keep: 0.28, ai_slop: 0.65 } },
      p0_account_wide: { noul: 0.90 },
      p1_class: { choice: "ai_slop", confidence: 0.72, probabilities: { keep: 0.18, ai_slop: 0.72 } },
      p1_account_wide: { noul: 0.95 },
      p2_class: { choice: "useless_comment", confidence: 0.60, probabilities: { keep: 0.25, useless_comment: 0.60 } },
      p2_account_wide: { noul: 0.10 },
      p3_class: { choice: "non_human_aggregator", confidence: 0.68, probabilities: { keep: 0.20, non_human_aggregator: 0.68 } },
      p3_account_wide: { noul: 0.82 },
      p4_class: { choice: "non_human_aggregator", confidence: 0.80, probabilities: { keep: 0.10, non_human_aggregator: 0.80 } },
      p4_account_wide: { noul: 0.90 },
      p5_class: { choice: "non_human_aggregator", confidence: 0.42, probabilities: { keep: 0.27, non_human_aggregator: 0.42, ai_slop: 0.25 } },
      p5_account_wide: { noul: 0.78 },
      p6_class: { choice: "keep", probabilities: { keep: 0.90 } },
      p6_account_wide: { noul: 0.20 },
      p6_unfactual: { noul: 0.92 },
      p6_bad_argument: { noul: 0.60 },
      p7_class: { choice: "keep", probabilities: { keep: 0.85 } },
      p7_account_wide: { noul: 0.15 },
      p7_unfactual: { noul: 0.40 },
      p7_bad_argument: { noul: 0.91 },
      p8_class: { choice: "keep", probabilities: { keep: 0.78 } },
      p8_account_wide: { noul: 0.05 },
      p8_unfactual: { noul: 0.72 },
      p8_bad_argument: { noul: 0.79 },
      p9_class: { choice: "non_human_aggregator", probabilities: { keep: 0.10, non_human_aggregator: 0.80 } },
      p9_account_wide: { noul: 0.90 },
      p9_unfactual: { noul: 0.95 },
      p9_bad_argument: { noul: 0.88 },
    },
  });
  assert.deepStrictEqual(
    verdicts,
    [
      { id: "8002", handle: "ai_clear", reason: "ai_slop", accountWide: false },
      { id: "8004", handle: "agg_low_noul", reason: "non_human_aggregator", accountWide: false },
      { id: "8005", handle: "agg_high_noul", reason: "non_human_aggregator", accountWide: true },
      { id: "8006", handle: "split_prob_agg", reason: "non_human_aggregator", accountWide: false },
      { id: "8007", handle: "keep_but_hoax", reason: "unfactual_claim", accountWide: false },
      { id: "8008", handle: "keep_but_fallacy", reason: "invalid_argument", accountWide: false },
      { id: "8010", handle: "agg_and_hoax", reason: "non_human_aggregator", accountWide: true },
    ],
    "Per-category thresholds, credibility/validity overrides, and aggregator precedence must match spec"
  );

  // 8b. Decision model validation, Remote Config resolution, caching & fallbacks, and [0, 1] noul bounds
  assert.strictEqual(fnInternal.normalizeDecisionModelId("gemini-decision-2"), "gemini-decision-2");
  assert.strictEqual(fnInternal.normalizeDecisionModelId("  GEMINI-DECISION-1 "), "gemini-decision-1");
  assert.strictEqual(
    fnInternal.normalizeDecisionModelId("gemini-decision-3-preview"),
    "gemini-decision-3-preview"
  );
  assert.strictEqual(fnInternal.normalizeDecisionModelId("gemini-4-hydrogen"), null);
  assert.strictEqual(fnInternal.normalizeDecisionModelId("gemini-4-carbon"), null);
  assert.strictEqual(fnInternal.normalizeDecisionModelId(""), null);
  assert.strictEqual(fnInternal.normalizeDecisionModelId("gemini-decision-2/evil"), null);
  assert.strictEqual(
    fnInternal.normalizeDecisionModelId(`gemini-decision-${"a".repeat(60)}`),
    null
  );

  // Env override precedence (FEED_QUALITY_DECISION_MODEL & DECISION_MODEL)
  fnInternal.resetDecisionModelCache();
  let fetchCalls = 0;
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: { FEED_QUALITY_DECISION_MODEL: "gemini-decision-1" },
      fetchTemplate: async () => {
        fetchCalls++;
        return {};
      },
    }),
    "gemini-decision-1"
  );
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: { DECISION_MODEL: "GEMINI-DECISION-3-PREVIEW" },
      fetchTemplate: async () => {
        fetchCalls++;
        return {};
      },
    }),
    "gemini-decision-3-preview"
  );
  assert.strictEqual(fetchCalls, 0, "Valid env override must skip Remote Config lookup");

  // Invalid env override falls through to Remote Config
  fnInternal.resetDecisionModelCache();
  let clock = 1000;
  fetchCalls = 0;
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: { FEED_QUALITY_DECISION_MODEL: "gemini-4-carbon" },
      now: () => clock,
      ttlMs: 5000,
      fetchTemplate: async () => {
        fetchCalls++;
        return {
          parameters: {
            [fnInternal.REMOTE_CONFIG_DECISION_MODEL_KEY]: {
              defaultValue: { value: "gemini-decision-1" },
            },
          },
        };
      },
    }),
    "gemini-decision-1"
  );
  assert.strictEqual(fetchCalls, 1);

  // Subsequent calls within TTL hit cache without re-fetching
  clock = 4000;
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: {},
      now: () => clock,
      ttlMs: 5000,
      fetchTemplate: async () => {
        fetchCalls++;
        return {};
      },
    }),
    "gemini-decision-1"
  );
  assert.strictEqual(fetchCalls, 1);

  // After TTL expires, re-fetches (including parameterGroups lookup)
  clock = 7000;
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: {},
      now: () => clock,
      ttlMs: 5000,
      fetchTemplate: async () => {
        fetchCalls++;
        return {
          parameterGroups: {
            feedQuality: {
              parameters: {
                [fnInternal.REMOTE_CONFIG_DECISION_MODEL_KEY]: {
                  defaultValue: { value: "gemini-decision-2" },
                },
              },
            },
          },
        };
      },
    }),
    "gemini-decision-2"
  );
  assert.strictEqual(fetchCalls, 2);

  // Invalid Remote Config value falls back to DEFAULT_DECISION_MODEL
  fnInternal.resetDecisionModelCache();
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: {},
      now: () => 1000,
      fetchTemplate: async () => ({
        parameters: {
          [fnInternal.REMOTE_CONFIG_DECISION_MODEL_KEY]: {
            defaultValue: { value: "gemini-4-carbon" },
          },
        },
      }),
    }),
    "gemini-decision-2"
  );

  // Remote Config error falls back to lastValidModel (or DEFAULT_DECISION_MODEL) with cooldown
  fnInternal.resetDecisionModelCache();
  clock = 1000;
  fetchCalls = 0;
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: {},
      now: () => clock,
      errorCooldownMs: 3000,
      fetchTemplate: async () => {
        fetchCalls++;
        throw new Error("network down");
      },
    }),
    "gemini-decision-2"
  );
  assert.strictEqual(fetchCalls, 1);
  clock = 2500;
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: {},
      now: () => clock,
      errorCooldownMs: 3000,
      fetchTemplate: async () => {
        fetchCalls++;
        return {};
      },
    }),
    "gemini-decision-2"
  );
  assert.strictEqual(fetchCalls, 1, "Error cooldown must suppress immediate retries");

  // Warm cache preserves lastValidModel across subsequent Remote Config errors
  fnInternal.resetDecisionModelCache();
  clock = 1000;
  await fnInternal.resolveDecisionModel({
    env: {},
    now: () => clock,
    ttlMs: 2000,
    fetchTemplate: async () => ({
      parameters: {
        [fnInternal.REMOTE_CONFIG_DECISION_MODEL_KEY]: {
          defaultValue: { value: "gemini-decision-1" },
        },
      },
    }),
  });
  clock = 4000;
  assert.strictEqual(
    await fnInternal.resolveDecisionModel({
      env: {},
      now: () => clock,
      fetchTemplate: async () => {
        throw new Error("rc error");
      },
    }),
    "gemini-decision-1"
  );

  // Exact 0.0 and 1.0 noul boundaries (supported by gemini-decision-2)
  const boundaryVerdicts = fnInternal.parseDecisionVerdicts(
    [
      { id: "8101", handle: "exact_zero" },
      { id: "8102", handle: "exact_one" },
    ],
    {
      answers: {
        p0_class: { choice: "keep", probabilities: { keep: 1.0 } },
        p0_account_wide: { noul: 0.0 },
        p0_unfactual: { noul: 0.0 },
        p0_bad_argument: { noul: 0.0 },
        p1_class: { choice: "keep", probabilities: { keep: 0.9 } },
        p1_account_wide: { noul: 0.0 },
        p1_unfactual: { noul: 1.0 },
        p1_bad_argument: { noul: 0.0 },
      },
    }
  );
  assert.deepStrictEqual(boundaryVerdicts, [
    { id: "8102", handle: "exact_one", reason: "unfactual_claim", accountWide: false },
  ]);

  // 9. Show/hide filtered slop toggle, reason labels, count status, tab switch & route transitions
  const revEnv = createSandbox({
    forceFollowing: false,
    hideForYouTab: false,
    preferLatest: false,
    forYouQualityFilter: "ai",
  });
  const revTabList = createMockElement("div", { role: "tablist" });
  const revTabForYou = createMockElement("div", { role: "tab", "aria-selected": "true" });
  revTabForYou.textContent = "For you";
  const revTabFollowing = createMockElement("div", { role: "tab", "aria-selected": "false" });
  revTabFollowing.textContent = "Following";
  revTabList.appendChild(revTabForYou);
  revTabList.appendChild(revTabFollowing);
  revEnv.bodyEl.appendChild(revTabList);

  const revBaitCell = createTweetCell("bait_9", "9001", 'Comment "AI" and I\'ll DM you!');
  const revAggCell = createTweetCell("agg_9", "9002", "Repacked clip via aggregator");
  const revHumanCell = createTweetCell("human_9", "9003", "Building an open-source iOS feed reader.");
  const revHoaxCell = createTweetCell("hoax_9", "9004", "Baking soda kills 100% of cancer in 7 days.");
  const revFallacyCell = createTweetCell("fallacy_9", "9005", "All remote engineers produce zero output.");
  revEnv.bodyEl.appendChild(revBaitCell);
  revEnv.bodyEl.appendChild(revAggCell);
  revEnv.bodyEl.appendChild(revHumanCell);
  revEnv.bodyEl.appendChild(revHoaxCell);
  revEnv.bodyEl.appendChild(revFallacyCell);

  const rp = revEnv.windowObj.fetch("https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D");
  revEnv.fetchResolvers[0].resolve({
    clone: () => ({
      text: async () =>
        JSON.stringify({
          data: {
            home: {
              home_timeline_urt: {
                instructions: [
                  {
                    entries: [
                      makeGraphQLEntry({ id: "9001", handle: "bait_9", text: 'Comment "AI" and I\'ll DM you!' }),
                      makeGraphQLEntry({ id: "9002", handle: "agg_9", text: "Repacked clip via aggregator" }),
                      makeGraphQLEntry({ id: "9003", handle: "human_9", text: "Building an open-source iOS feed reader." }),
                      makeGraphQLEntry({ id: "9004", handle: "hoax_9", text: "Baking soda kills 100% of cancer in 7 days." }),
                      makeGraphQLEntry({ id: "9005", handle: "fallacy_9", text: "All remote engineers produce zero output." }),
                    ],
                  },
                ],
              },
            },
          },
        }),
    }),
  });
  await rp;
  await new Promise((r) => setImmediate(r));

  revEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
    keptIds: ["9003"],
    hidden: [
      { id: "9002", handle: "agg_9", reason: "non_human_aggregator", accountWide: false },
      { id: "9004", handle: "hoax_9", reason: "unfactual_claim", accountWide: false },
      { id: "9005", handle: "fallacy_9", reason: "invalid_argument", accountWide: false },
    ],
  });

  assert.deepStrictEqual(
    revEnv.qualityStatuses[revEnv.qualityStatuses.length - 1],
    { active: true, count: 4, revealed: false },
    "Status handler must report active=true, count=4, revealed=false after Tier 1 + Tier 2 hides"
  );

  // Toggle reveal ON
  revEnv.windowObj.__ROBIN_SET_REVEAL_SLOP__(true);
  assert.strictEqual(revBaitCell.getAttribute("data-mt-quality-hide"), null, "Reveal ON removes quality hide attr on Tier 1 cell");
  assert.strictEqual(revBaitCell.getAttribute("aria-hidden"), null, "Reveal ON removes aria-hidden on Tier 1 cell");
  assert.strictEqual(revBaitCell.style.display, "", "Reveal ON restores display on Tier 1 cell");
  assert.strictEqual(revBaitCell.getAttribute("data-mt-quality-revealed"), "1");
  assert.strictEqual(revBaitCell.getAttribute("data-mt-quality-label"), "Filtered \u00b7 Engagement bait");

  assert.strictEqual(revAggCell.getAttribute("data-mt-quality-hide"), null, "Reveal ON removes quality hide attr on AI cell");
  assert.strictEqual(revAggCell.style.display, "", "Reveal ON restores display on AI cell");
  assert.strictEqual(revAggCell.getAttribute("data-mt-quality-revealed"), "1");
  assert.strictEqual(revAggCell.getAttribute("data-mt-quality-label"), "Filtered \u00b7 Aggregator");
  assert.strictEqual(revHoaxCell.getAttribute("data-mt-quality-label"), "Filtered \u00b7 Unfactual / misleading");
  assert.strictEqual(revFallacyCell.getAttribute("data-mt-quality-label"), "Filtered \u00b7 Flawed argument");
  assert.strictEqual(revHumanCell.getAttribute("data-mt-quality-revealed"), null, "Human post must not be marked revealed");
  assert.deepStrictEqual(
    revEnv.qualityStatuses[revEnv.qualityStatuses.length - 1],
    { active: true, count: 4, revealed: true },
    "Status handler must report revealed=true when toggled ON"
  );

  // Toggle reveal OFF
  revEnv.windowObj.__ROBIN_SET_REVEAL_SLOP__(false);
  assert.strictEqual(revBaitCell.getAttribute("data-mt-quality-hide"), "1");
  assert.strictEqual(revBaitCell.style.display, "");
  assert.strictEqual(revBaitCell.getAttribute("aria-hidden"), "true");
  assert.strictEqual(revBaitCell.getAttribute("data-mt-quality-revealed"), null);
  assert.strictEqual(revBaitCell.getAttribute("data-mt-quality-label"), null);
  assert.strictEqual(revAggCell.getAttribute("data-mt-quality-hide"), "1");
  assert.strictEqual(revAggCell.style.display, "");
  assert.strictEqual(revAggCell.getAttribute("aria-hidden"), "true");
  assert.deepStrictEqual(
    revEnv.qualityStatuses[revEnv.qualityStatuses.length - 1],
    { active: true, count: 4, revealed: false },
    "Status handler must report revealed=false when toggled OFF"
  );

  // Route navigation to status permalink hides button (active=false), back to /home restores count
  revEnv.windowObj.history.pushState({}, "", "/human_9/status/999");
  assert.deepStrictEqual(
    revEnv.qualityStatuses[revEnv.qualityStatuses.length - 1],
    { active: false, count: 0, revealed: false },
    "Status permalink must deactivate quality status"
  );
  revEnv.windowObj.history.pushState({}, "", "/home");
  assert.deepStrictEqual(
    revEnv.qualityStatuses[revEnv.qualityStatuses.length - 1],
    { active: true, count: 4, revealed: false },
    "Returning to /home must restore active=true and filtered count"
  );

  // Tab switch to Following resets status to inactive / count 0
  revTabForYou.setAttribute("aria-selected", "false");
  revTabFollowing.setAttribute("aria-selected", "true");
  revEnv.document.dispatchMockEvent("click", { target: revTabFollowing });
  assert.deepStrictEqual(
    revEnv.qualityStatuses[revEnv.qualityStatuses.length - 1],
    { active: false, count: 0, revealed: false },
    "Switching to Following tab must reset quality status"
  );

  // 9. Preserve non-default /home tabs across explicit reloads
  function makeHomeTabStrip(selectedLabel) {
    const tablist = createMockElement("div", {
      "data-testid": "ScrollSnap-List",
      role: "tablist",
    });
    const labels = ["For you", "Following", "AI News"];
    const tabEls = {};
    for (const lbl of labels) {
      const tab = createMockElement("div", {
        role: "tab",
        "aria-selected": lbl === selectedLabel ? "true" : "false",
      });
      tab.textContent = lbl;
      tab.onClick = () => {
        for (const k of labels) {
          tabEls[k].setAttribute("aria-selected", k === lbl ? "true" : "false");
        }
      };
      tabEls[lbl] = tab;
      tablist.appendChild(tab);
    }
    return { tablist, tabEls };
  }

  // 9a. Pinned list tab ("AI News") with forceFollowing=true is preserved across reload
  {
    const sharedSession = new Map();
    const envBefore = createSandbox(
      {
        forceFollowing: true,
        hideForYouTab: true,
        hidePageHeader: false,
        preferLatest: true,
        forYouQualityFilter: "ai",
      },
      "/home",
      sharedSession
    );
    const { tablist, tabEls } = makeHomeTabStrip("AI News");
    envBefore.bodyEl.appendChild(tablist);
    const prepared = envBefore.windowObj.__ROBIN_PREPARE_RELOAD__(true);
    assert.strictEqual(prepared, true, "__ROBIN_PREPARE_RELOAD__(true) must persist non-default home tab");
    assert(sharedSession.has("robin_reload_home_tab"), "sessionStorage must hold robin_reload_home_tab");

    const envAfter = createSandbox(
      {
        forceFollowing: true,
        hideForYouTab: true,
        hidePageHeader: false,
        preferLatest: true,
        forYouQualityFilter: "ai",
      },
      "/home",
      sharedSession
    );
    const afterStrip = makeHomeTabStrip("Following");
    envAfter.bodyEl.appendChild(afterStrip.tablist);
    const baitCellAfter = createTweetCell("hustle_10", "10001", 'Comment "AI" and I\'ll DM you!');
    envAfter.bodyEl.appendChild(baitCellAfter);

    const fetchPromise = envAfter.windowObj.fetch(
      "https://x.com/i/api/graphql/xyz/HomeTimeline?variables=%7B%22enableRanking%22%3Atrue%7D"
    );
    envAfter.fetchResolvers[0].resolve({
      clone() {
        return {
          text: async () =>
            JSON.stringify({
              data: {
                home: {
                  home_timeline_urt: {
                    instructions: [
                      {
                        entries: [
                          makeGraphQLEntry({
                            id: "10001",
                            handle: "hustle_10",
                            text: 'Comment "AI" and I\'ll DM you!',
                          }),
                        ],
                      },
                    ],
                  },
                },
              },
            }),
        };
      },
    });
    await fetchPromise;
    // Simulate MutationObserver / rAF ticks after HomeTimeline response and tab switch
    envAfter.windowObj.__ROBIN_ON_SETTINGS__();
    envAfter.windowObj.__ROBIN_ON_SETTINGS__();
    await new Promise((r) => setTimeout(r, 40));

    assert.strictEqual(
      afterStrip.tabEls["AI News"].getAttribute("aria-selected"),
      "true",
      "Reload must restore the AI News tab instead of forcing Following"
    );
    assert.strictEqual(
      afterStrip.tabEls["Following"].clickCount,
      0,
      "forceFollowing must not click Following while restoring AI News"
    );
    assert(
      envAfter.windowObj.__ROBIN_USER_PICKED_TAB__ > 0,
      "Restored home tab must mark __ROBIN_USER_PICKED_TAB__"
    );
    assert.strictEqual(
      envAfter.windowObj.__ROBIN_QUALITY_FEED_ACTIVE__,
      true,
      "Quality filtering must remain active on restored non-Following tab"
    );
    assert.strictEqual(
      sharedSession.has("robin_reload_home_tab"),
      false,
      "robin_reload_home_tab must be cleared once the target tab is selected"
    );
    assert(
      envAfter.bootEvents.length >= 1,
      "Boot cover must lift cleanly after restoring non-default home tab"
    );
  }

  // 9b. forceFollowing=false with Following selected restores Following instead of forcing For you
  {
    const sharedSession = new Map();
    const envBefore = createSandbox(
      {
        forceFollowing: false,
        hideForYouTab: false,
        hidePageHeader: false,
        preferLatest: false,
        forYouQualityFilter: "ai",
      },
      "/home",
      sharedSession
    );
    const { tablist } = makeHomeTabStrip("Following");
    envBefore.bodyEl.appendChild(tablist);
    assert.strictEqual(
      envBefore.windowObj.__ROBIN_PREPARE_RELOAD__(true),
      true,
      "Following tab when forceFollowing=false must be preserved"
    );

    const envAfter = createSandbox(
      {
        forceFollowing: false,
        hideForYouTab: false,
        hidePageHeader: false,
        preferLatest: false,
        forYouQualityFilter: "ai",
      },
      "/home",
      sharedSession
    );
    const afterStrip = makeHomeTabStrip("For you");
    envAfter.bodyEl.appendChild(afterStrip.tablist);

    const fetchPromise = envAfter.windowObj.fetch(
      "https://x.com/i/api/graphql/xyz/HomeTimeline?variables=%7B%22enableRanking%22%3Atrue%7D"
    );
    envAfter.fetchResolvers[0].resolve({
      clone() {
        return { text: async () => JSON.stringify({ data: { home: { home_timeline_urt: { instructions: [] } } } }) };
      },
    });
    await fetchPromise;
    // Simulate MutationObserver / rAF ticks after HomeTimeline response and tab switch
    envAfter.windowObj.__ROBIN_ON_SETTINGS__();
    envAfter.windowObj.__ROBIN_ON_SETTINGS__();
    await new Promise((r) => setTimeout(r, 40));

    assert.strictEqual(
      afterStrip.tabEls["Following"].getAttribute("aria-selected"),
      "true",
      "Reload must restore Following when user was on Following under forceFollowing=false"
    );
    assert.strictEqual(
      afterStrip.tabEls["For you"].clickCount,
      0,
      "forceForYou must not override restored Following tab"
    );
  }

  // 9c. Default tab already selected returns false and leaves sessionStorage clean
  {
    const sharedSession = new Map();
    const envDefault = createSandbox(
      { forceFollowing: true, hideForYouTab: true, preferLatest: true },
      "/home",
      sharedSession
    );
    const { tablist } = makeHomeTabStrip("Following");
    envDefault.bodyEl.appendChild(tablist);
    assert.strictEqual(
      envDefault.windowObj.__ROBIN_PREPARE_RELOAD__(true),
      false,
      "Already-default Following tab must return false"
    );
    assert.strictEqual(
      sharedSession.has("robin_reload_home_tab"),
      false,
      "Default tab must not store robin_reload_home_tab"
    );
  }

  // 9d. __ROBIN_PREPARE_RELOAD__(false) clears any preserved tab (Settings reload)
  {
    const sharedSession = new Map();
    const envSettings = createSandbox(
      { forceFollowing: true, hidePageHeader: false, preferLatest: true },
      "/home",
      sharedSession
    );
    const { tablist } = makeHomeTabStrip("AI News");
    envSettings.bodyEl.appendChild(tablist);
    assert.strictEqual(envSettings.windowObj.__ROBIN_PREPARE_RELOAD__(true), true);
    assert.strictEqual(sharedSession.has("robin_reload_home_tab"), true);
    assert.strictEqual(envSettings.windowObj.__ROBIN_PREPARE_RELOAD__(false), false);
    assert.strictEqual(
      sharedSession.has("robin_reload_home_tab"),
      false,
      "Settings-triggered reload (preserveHomeTab=false) must clear robin_reload_home_tab"
    );
  }

  // 9e. Non-home route clears any stale robin_reload_home_tab
  {
    const sharedSession = new Map([
      ["robin_reload_home_tab", JSON.stringify({ label: "ai news", ts: Date.now() })],
    ]);
    const envNonHome = createSandbox(
      { forceFollowing: true, hidePageHeader: false },
      "/alice/status/123",
      sharedSession
    );
    assert.strictEqual(
      envNonHome.windowObj.__ROBIN_PREPARE_RELOAD__(true),
      false,
      "Non-home route must return false from __ROBIN_PREPARE_RELOAD__"
    );
    assert.strictEqual(
      sharedSession.has("robin_reload_home_tab"),
      false,
      "Non-home route must clear stale robin_reload_home_tab"
    );
  }

  // 10. Virtualizer-safe CSS & strict scroll-jump protection
  {
    const cssText = fs.readFileSync(
      path.resolve(__dirname, "../ios/Robin/Resources/x-filter/filter-core.css"),
      "utf8"
    );
    assert(
      cssText.includes('[data-testid="cellInnerDiv"][data-mt-quality-hide="1"]:has(article[data-testid="tweet"])') &&
        cssText.includes('[data-testid="cellInnerDiv"][data-mt-who-hide="1"]') &&
        cssText.includes('[data-testid="cellInnerDiv"][data-mt-live-hide="1"]') &&
        cssText.includes("height: 1px !important;") &&
        cssText.includes('[data-testid="cellInnerDiv"][data-mt-quality-hide="1"]:has(article[data-testid="tweet"]) > *') &&
        cssText.includes('[data-testid="cellInnerDiv"][data-mt-quality-hide="1"]:has(article[data-testid="tweet"]) article') &&
        cssText.includes("display: none !important;"),
      "filter-core.css must define virtualizer-safe 1px collapse for cellInnerDiv + direct child and hide nested content"
    );

    const scrollEnv = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      forYouQualityFilter: "ai",
    });
    let scrollerUpdates = 0;
    const rafQueue = [];
    scrollEnv.windowObj.scroller = {
      _update() {
        scrollerUpdates += 1;
      },
    };
    scrollEnv.windowObj.requestAnimationFrame = (cb) => rafQueue.push(cb);
    function flushRaf() {
      let guard = 0;
      while (rafQueue.length && guard < 10) {
        guard += 1;
        const batch = rafQueue.splice(0, rafQueue.length);
        for (const fn of batch) fn();
      }
    }

    const partialTopCell = createTweetCell("slop_partial", "11001", "Partially above viewport slop");
    partialTopCell.setMockRect({ top: -120, bottom: 140, left: 0, right: 390, width: 390, height: 260 });

    const inViewCell = createTweetCell("slop_inview", "11002", "In viewport slop while scrolled");
    inViewCell.setMockRect({ top: 100, bottom: 350, left: 0, right: 390, width: 390, height: 250 });

    const belowCell1 = createTweetCell("slop_below1", "11003", "Strictly below viewport slop 1");
    belowCell1.setMockRect({ top: 950, bottom: 1200, left: 0, right: 390, width: 390, height: 250 });

    const belowCell2 = createTweetCell("slop_below2", "11004", "Strictly below viewport slop 2");
    belowCell2.setMockRect({ top: 1250, bottom: 1500, left: 0, right: 390, width: 390, height: 250 });

    for (const c of [partialTopCell, inViewCell, belowCell1, belowCell2]) {
      scrollEnv.bodyEl.appendChild(c);
    }

    // Boot HomeTimeline first while at scrollY = 0
    const sp = scrollEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D"
    );
    scrollEnv.fetchResolvers[0].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        makeGraphQLEntry({ id: "11001", handle: "slop_partial", text: "Partially above viewport slop" }),
                        makeGraphQLEntry({ id: "11002", handle: "slop_inview", text: "In viewport slop while scrolled" }),
                        makeGraphQLEntry({ id: "11003", handle: "slop_below1", text: "Strictly below viewport slop 1" }),
                        makeGraphQLEntry({ id: "11004", handle: "slop_below2", text: "Strictly below viewport slop 2" }),
                      ],
                    },
                  ],
                },
              },
            },
          }),
      }),
    });
    await sp;
    await new Promise((r) => setImmediate(r));

    // User has scrolled down to scrollY = 500 before async verdicts return
    scrollEnv.windowObj.scrollY = 500;
    scrollEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      keptIds: [],
      hidden: [
        { id: "11001", handle: "slop_partial", reason: "ai_slop", accountWide: false },
        { id: "11002", handle: "slop_inview", reason: "ai_slop", accountWide: false },
        { id: "11003", handle: "slop_below1", reason: "ai_slop", accountWide: false },
        { id: "11004", handle: "slop_below2", reason: "ai_slop", accountWide: false },
      ],
    });

    assert.strictEqual(
      partialTopCell.getAttribute("data-mt-quality-hide"),
      null,
      "Partially-above-viewport cell must not collapse on async verdict"
    );
    assert.strictEqual(
      inViewCell.getAttribute("data-mt-quality-hide"),
      null,
      "In-viewport cell while scrolled (scrollY > 4) must not collapse on async verdict"
    );
    assert.strictEqual(
      belowCell1.getAttribute("data-mt-quality-hide"),
      "1",
      "Strictly below-viewport cell 1 must collapse cleanly"
    );
    assert.strictEqual(
      belowCell2.getAttribute("data-mt-quality-hide"),
      "1",
      "Strictly below-viewport cell 2 must collapse cleanly"
    );
    assert.strictEqual(scrollerUpdates, 0, "Scroller nudge must wait for double rAF");
    flushRaf();
    assert.strictEqual(
      scrollerUpdates,
      1,
      "Multiple hides in one pass must debounce to a single window.scroller._update() call"
    );

    // Move already-hidden belowCell1 above viewport, then force a background tick()/filterCell() pass
    belowCell1.setMockRect({ top: -300, bottom: -299, left: 0, right: 390, width: 390, height: 1 });
    scrollEnv.windowObj.__ROBIN_ON_SETTINGS__();
    flushRaf();

    assert.strictEqual(
      partialTopCell.getAttribute("data-mt-quality-hide"),
      null,
      "Partially-above-viewport cell must remain uncollapsed during background tick()/filterCell()"
    );
    assert.strictEqual(
      inViewCell.getAttribute("data-mt-quality-hide"),
      null,
      "In-viewport cell while scrolled must remain uncollapsed during background tick()/filterCell()"
    );
    assert.strictEqual(
      belowCell1.getAttribute("data-mt-quality-hide"),
      "1",
      "Already-hidden cell must stay hidden even after scrolling above viewport during tick()"
    );

    // Explicit user reveal toggles still reveal all filtered cells (including previously hidden) and nudge scroller
    const prevUpdates = scrollerUpdates;
    scrollEnv.windowObj.__ROBIN_SET_REVEAL_SLOP__(true);
    flushRaf();
    assert(
      scrollerUpdates > prevUpdates,
      "__ROBIN_SET_REVEAL_SLOP__(true) restoring hidden cells must nudge window.scroller._update()"
    );
  }

  // 11. Bot-account heuristic rules (Tier 1) & Tier 2 flags
  {
    const daysAgoDate = (days) => new Date(Date.now() - days * 86400000).toUTCString();
    const botEnv = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      forYouQualityFilter: "ai",
    });

    const botEntries = [
      { id: "12001", handle: "JohnSmith84729103", name: "JohnSmith84729103", bio: "", followers: 12, expectedReason: "bot_handle" },
      { id: "12002", handle: "Sarah94827163", name: "Sarah Miller", defaultProfileImage: true, bio: "", followers: 40, expectedReason: "bot_handle" },
      { id: "12003", handle: "Alex48291057", name: "Alex", bio: "", followers: 100, expectedReason: "bot_handle" },
      { id: "12004", handle: "crypto_48291", name: "🚀🚀🚀", bio: "", followers: 30, expectedReason: "bot_handle" },
      { id: "12005", handle: "user_928371", name: "User 928371", bio: "Tech fan", followers: 40, expectedReason: "bot_handle" },
      { id: "12006", handle: "normalhandle", name: "🔥🔥", defaultProfileImage: true, bio: "", followers: 50, expectedReason: "bot_profile" },
      { id: "12007", handle: "followback_x", name: "Mike", friends: 1200, followers: 18, bio: "", userCreatedAt: daysAgoDate(15), expectedReason: "bot_account" },
      { id: "12008", handle: "spammer99", name: "Crypto Signals", statusesCount: 1500, userCreatedAt: daysAgoDate(10), bio: "", followers: 5, expectedReason: "bot_account" },
      { id: "12009", handle: "myz1627404", name: "Charles_My", bio: "Tech & AI", followers: 12000, defaultProfileImage: false, expectedReason: "bot_handle" },
      { id: "12010", handle: "techpulse_daily", name: "TechPulse", defaultProfileImage: true, bio: "", followers: 50, expectedReason: "bot_account" },
      { id: "12011", handle: "mr_salio", name: "Salio", bio: "3D & AI experiments", followers: 18000, defaultProfileImage: false, expectedReason: "one_word_name" },
    ];

    const humanEntries = [
      { id: "12101", handle: "jane_smith1992", name: "Jane Smith", bio: "", followers: 8, userCreatedAt: daysAgoDate(20) },
      { id: "12102", handle: "newbie_coder", name: "Sam Patel", bio: "Learning Swift", defaultProfileImage: true, followers: 5, statusesCount: 15, userCreatedAt: daysAgoDate(10) },
      { id: "12103", handle: "JaneDoe48291", name: "Jane Doe", bio: "Teacher in Austin", followers: 80, userCreatedAt: daysAgoDate(400) },
      { id: "12104", handle: "tanaka_dev", name: "田中太郎", bio: "", followers: 12, userCreatedAt: daysAgoDate(15) },
      { id: "12105", handle: "bigaccount99", name: "Big Account", bio: "", followers: 6000 },
      { id: "12106", handle: "corp_84729103", name: "", bio: "", followers: 200, verifiedType: "Business" },
      { id: "12107", handle: "JohnSmith84729103", name: "JohnSmith84729103", bio: "", followers: 12, following: true },
      { id: "12109", handle: "followed_salio", name: "Salio", bio: "Followed one-word creator", followers: 5000, following: true },
    ];

    const botCells = new Map();
    const humanCells = new Map();
    const gqlEntries = [];
    for (const b of botEntries) {
      const cell = createTweetCell(b.handle, b.id, "Interesting market update on AI trends today.");
      botEnv.bodyEl.appendChild(cell);
      botCells.set(b.id, { cell, ...b });
      gqlEntries.push(makeGraphQLEntry({ ...b, text: "Interesting market update on AI trends today." }));
    }
    for (const h of humanEntries) {
      const cell = createTweetCell(h.handle, h.id, "Writing some unit tests for my side project this weekend.");
      botEnv.bodyEl.appendChild(cell);
      humanCells.set(h.id, { cell, ...h });
      gqlEntries.push(makeGraphQLEntry({ ...h, text: "Writing some unit tests for my side project this weekend." }));
    }

    const bp = botEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D"
    );
    botEnv.fetchResolvers[0].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: { home: { home_timeline_urt: { instructions: [{ entries: gqlEntries }] } } },
          }),
      }),
    });
    await bp;
    await new Promise((r) => setImmediate(r));

    for (const [id, item] of botCells.entries()) {
      assert.strictEqual(
        item.cell.getAttribute("data-mt-quality-hide"),
        "1",
        `Bot account @${item.handle} (${id}) must be caught & hidden in Tier 1`
      );
    }

    // Bots must NOT be sent to Tier 2 AI; non-followed humans go to Tier 2 unflagged by Tier 1
    assert.strictEqual(botEnv.aiBatches.length, 1);
    const aiIds = Array.from(botEnv.aiBatches[0].posts, (p) => p.id);
    assert.deepStrictEqual(
      aiIds,
      ["12101", "12102", "12103", "12104", "12105", "12106"],
      "Only unfollowed human-looking multi-word/CJK accounts should reach Tier 2 in balanced/strict modes"
    );
    for (const h of humanEntries) {
      assert.strictEqual(
        humanCells.get(h.id).cell.getAttribute("data-mt-quality-hide"),
        null,
        `Real/exempt account @${h.handle} (${h.id}) must NOT be locally hidden`
      );
    }

    // Verify reveal badge displays "Filtered · Likely bot account" for bot reasons
    botEnv.windowObj.__ROBIN_SET_REVEAL_SLOP__(true);
    for (const id of ["12001", "12006", "12007"]) {
      assert.strictEqual(
        botCells.get(id).cell.getAttribute("data-mt-quality-label"),
        "Filtered \u00b7 Likely bot account"
      );
    }

    // Tier 2 functions/index.js flags: default_avatar & no_bio emitted only when true/empty
    const reqWithFlags = fnInternal.buildDecisionRequest([
      fnInternal.sanitizePost({
        id: "13001",
        handle: "edge_case48291",
        name: "Edge",
        bio: "",
        defaultProfileImage: true,
        text: "Some ambiguous claim to evaluate.",
      }),
      fnInternal.sanitizePost({
        id: "13002",
        handle: "complete_profile",
        name: "Complete Person",
        bio: "Real engineer",
        defaultProfileImage: false,
        text: "Some other claim to evaluate.",
      }),
      fnInternal.sanitizePost({
        id: "13003",
        handle: "tanaka_dev",
        name: "田中太郎",
        bio: "Developer in Tokyo",
        defaultProfileImage: false,
        text: "Weekend coding notes.",
      }),
    ]);
    assert(reqWithFlags.input.includes("default_avatar"), "default_avatar flag must appear for default avatar posts");
    assert(reqWithFlags.input.includes("no_bio"), "no_bio flag must appear when bio is empty");
    assert(reqWithFlags.input.includes("numeric_handle"), "numeric_handle flag must appear for 5+ trailing digit handles");
    assert(reqWithFlags.input.includes("one_word_name"), "one_word_name flag must appear for single-word display names");
    const lines = reqWithFlags.input.split("\n");
    const p0Header = lines.find((l) => l.startsWith("[P0]")) || "";
    const p1Header = lines.find((l) => l.startsWith("[P1]")) || "";
    const p2Header = lines.find((l) => l.startsWith("[P2]")) || "";
    assert(p0Header.includes("default_avatar") && p0Header.includes("no_bio") && p0Header.includes("numeric_handle") && p0Header.includes("one_word_name"));
    assert(!p1Header.includes("default_avatar") && !p1Header.includes("no_bio") && !p1Header.includes("numeric_handle") && !p1Header.includes("one_word_name"));
    assert(!p2Header.includes("one_word_name"), "CJK unspaced names must not be flagged as one_word_name");

    // One-word name with trailing emoji ("TechDaily 🚀") must also be flagged and hidden in balanced mode on moderate aggregator signal
    const emojiOneWordPost = fnInternal.sanitizePost({
      id: "13004",
      handle: "techdaily_ai",
      name: "TechDaily 🚀",
      bio: "Daily AI & tech news",
      text: "Big new benchmark drop today.",
    });
    const emojiReq = fnInternal.buildDecisionRequest([emojiOneWordPost]);
    assert(emojiReq.input.includes("one_word_name"), "One-word name with emoji must be flagged as one_word_name");
    const oneWordVerdicts = fnInternal.parseDecisionVerdicts(
      [emojiOneWordPost],
      {
        answers: {
          p0_class: {
            choice: "keep",
            probabilities: { keep: 0.58, non_human_aggregator: 0.34 },
          },
          p0_account_wide: { noul: 0.72 },
        },
      },
      "balanced"
    );
    assert.strictEqual(oneWordVerdicts.length, 1, "One-word account with moderate aggregator prob must be hidden in balanced mode");
    assert.strictEqual(oneWordVerdicts[0].reason, "non_human_aggregator");
    assert.strictEqual(oneWordVerdicts[0].accountWide, false, "Promoted keep choice must not trigger accountWide ban");
  }

  // 12. offsetTimelineBelowTabs must not accumulate padding on hidden/zero-rect top posts or scrolled feeds
  {
    const tabEnv = createSandbox(
      {
        forceFollowing: false,
        hideForYouTab: false,
        hidePageHeader: false,
        preferLatest: false,
        forYouQualityFilter: "ai",
      },
      "/home"
    );

    const primaryCol = createMockElement("div", { "data-testid": "primaryColumn" });
    const headerWrap = createMockElement("div");
    const tablist = createMockElement("div", {
      "data-testid": "ScrollSnap-List",
      role: "tablist",
    });
    tablist.setMockRect({ top: 0, bottom: 53, left: 0, right: 390, width: 390, height: 53 });
    headerWrap.appendChild(tablist);

    const timelineWrap = createMockElement("div");
    const cell1 = createTweetCell("spam_bot", "20001", "Hidden top post");
    const article1 = cell1.querySelector('article[data-testid="tweet"]');
    const cell2 = createTweetCell("real_user", "20002", "Visible second post");
    const article2 = cell2.querySelector('article[data-testid="tweet"]');

    timelineWrap.appendChild(cell1);
    timelineWrap.appendChild(cell2);
    primaryCol.appendChild(headerWrap);
    primaryCol.appendChild(timelineWrap);
    tabEnv.bodyEl.appendChild(primaryCol);

    // 12a. Hidden/zero-rect quality-filtered top tweet must not trigger padding
    cell1.setAttribute("data-mt-quality-hide", "1");
    article1.setMockRect({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
    article2.setMockRect({ top: 53, bottom: 200, left: 0, right: 390, width: 390, height: 147 });
    for (let i = 0; i < 4; i++) {
      tabEnv.windowObj.__ROBIN_ON_SETTINGS__();
    }
    assert.strictEqual(
      timelineWrap.getAttribute("data-mt-tab-pad"),
      null,
      "Quality-hidden zero-rect top tweet must not cause tab padding"
    );
    assert.strictEqual(timelineWrap.style.getPropertyValue("padding-top"), "");

    // 12b. Zero-rect top tweet without quality attr (e.g. display:none ad) must not trigger padding
    cell1.removeAttribute("data-mt-quality-hide");
    article1.setMockRect({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
    for (let i = 0; i < 3; i++) {
      tabEnv.windowObj.__ROBIN_ON_SETTINGS__();
    }
    assert.strictEqual(
      timelineWrap.getAttribute("data-mt-tab-pad"),
      null,
      "Zero-rect top tweet (e.g. hidden ad) must not cause tab padding"
    );
    assert.strictEqual(timelineWrap.style.getPropertyValue("padding-top"), "");

    // 12c. Scrolled feed (scrollY > 4) must not add padding when a visible tweet is under sticky tabs
    tabEnv.windowObj.scrollY = 400;
    article2.setMockRect({ top: 12, bottom: 160, left: 0, right: 390, width: 390, height: 148 });
    tabEnv.windowObj.__ROBIN_ON_SETTINGS__();
    assert.strictEqual(
      timelineWrap.getAttribute("data-mt-tab-pad"),
      null,
      "Scrolled feed must not add tab padding"
    );
    assert.strictEqual(timelineWrap.style.getPropertyValue("padding-top"), "");

    // 12d. Legitimate overlap at scrollY = 0 pads once and caps at tr.bottom (even without mock rect move)
    tabEnv.windowObj.scrollY = 0;
    article2.setMockRect({ top: 0, bottom: 150, left: 0, right: 390, width: 390, height: 150 });
    for (let i = 0; i < 5; i++) {
      tabEnv.windowObj.__ROBIN_ON_SETTINGS__();
    }
    assert.strictEqual(
      timelineWrap.getAttribute("data-mt-tab-pad"),
      "53",
      "Legitimate overlap at scrollY=0 must pad once and cap at tr.bottom"
    );
    assert.strictEqual(timelineWrap.style.getPropertyValue("padding-top"), "53px");

    // 12e. Hiding tabs (hidePageHeader: true) clears any applied tab padding
    tabEnv.windowObj.__ROBIN_SETTINGS__ = {
      ...tabEnv.windowObj.__ROBIN_SETTINGS__,
      hidePageHeader: true,
    };
    tabEnv.windowObj.__ROBIN_ON_SETTINGS__();
    assert.strictEqual(
      timelineWrap.getAttribute("data-mt-tab-pad"),
      null,
      "Hiding page header tabs must clear data-mt-tab-pad"
    );
    assert.strictEqual(timelineWrap.style.getPropertyValue("padding-top"), "");
  }

  // 13. Multi-page scrolling & X VirtualScroller DOM recycling
  {
    const recEnv = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      hideWhoToFollow: true,
      hideLiveContent: true,
      forYouQualityFilter: "ai",
    });

    const rafQueue = [];
    let scrollerUpdates = 0;
    recEnv.windowObj.scroller = {
      _update() {
        scrollerUpdates += 1;
      },
    };
    recEnv.windowObj.requestAnimationFrame = (cb) => rafQueue.push(cb);
    function flushRaf() {
      let guard = 0;
      while (rafQueue.length && guard < 12) {
        guard += 1;
        const batch = rafQueue.splice(0, rafQueue.length);
        for (const fn of batch) fn();
      }
    }

    const tablist = createMockElement("div", {
      "data-testid": "ScrollSnap-List",
      role: "tablist",
    });
    const tabForYou = createMockElement("div", { role: "tab", "aria-selected": "true" });
    tabForYou.textContent = "For you";
    const tabFollowing = createMockElement("div", { role: "tab", "aria-selected": "false" });
    tabFollowing.textContent = "Following";
    tablist.appendChild(tabForYou);
    tablist.appendChild(tabFollowing);
    recEnv.bodyEl.appendChild(tablist);

    const timelineSection = createMockElement("section");
    recEnv.bodyEl.appendChild(timelineSection);

    function createTweetArticle(handle, id, text) {
      const article = createMockElement("article", { "data-testid": "tweet" });
      const link = createMockElement("a", { href: `/${handle}/status/${id}` });
      const time = createMockElement("time");
      link.appendChild(time);
      const textDiv = createMockElement("div", { "data-testid": "tweetText", lang: "en" });
      textDiv.textContent = text;
      article.appendChild(link);
      article.appendChild(textDiv);
      return article;
    }

    function replaceCellChildren(cell, newChild) {
      while (cell.childNodes.length) {
        cell.childNodes[0].remove();
      }
      if (newChild) cell.appendChild(newChild);
    }

    // Build 4 initial cells on page 1
    const slot0 = createTweetCell("slop_1", "21001", "This.");
    slot0.setMockRect({ top: 900, bottom: 1150, left: 0, right: 390, width: 390, height: 250 });
    const slot1 = createTweetCell("slop_2", "21002", "Facts.");
    slot1.setMockRect({ top: 1200, bottom: 1450, left: 0, right: 390, width: 390, height: 250 });
    const slot2 = createTweetCell("good_1", "21003", "Detailed engineering notes on virtual scrolling.");
    slot2.setMockRect({ top: 1500, bottom: 1750, left: 0, right: 390, width: 390, height: 250 });
    const slot3 = createTweetCell("good_2", "21004", "Another solid technical writeup about WebKit.");
    slot3.setMockRect({ top: 1800, bottom: 2050, left: 0, right: 390, width: 390, height: 250 });

    for (const s of [slot0, slot1, slot2, slot3]) timelineSection.appendChild(s);

    async function pushTimelinePage(entries) {
      const idx = recEnv.fetchResolvers.length;
      const p = recEnv.windowObj.fetch("https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D");
      recEnv.fetchResolvers[idx].resolve({
        clone: () => ({
          text: async () =>
            JSON.stringify({
              data: {
                home: {
                  home_timeline_urt: {
                    instructions: [{ entries }],
                  },
                },
              },
            }),
        }),
      });
      await p;
      await new Promise((r) => setImmediate(r));
    }

    await pushTimelinePage([
      makeGraphQLEntry({ id: "21001", handle: "slop_1", text: "This." }),
      makeGraphQLEntry({ id: "21002", handle: "slop_2", text: "Facts." }),
      makeGraphQLEntry({ id: "21003", handle: "good_1", text: "Detailed engineering notes on virtual scrolling." }),
      makeGraphQLEntry({ id: "21004", handle: "good_2", text: "Another solid technical writeup about WebKit." }),
    ]);

    recEnv.windowObj.__ROBIN_ON_SETTINGS__();
    flushRaf();
    assert(recEnv.bootEvents.length >= 1, "Boot should settle after HomeTimeline + first pass");
    assert.strictEqual(slot0.getAttribute("data-mt-quality-hide"), "1", "Initial slop slot0 hidden");
    assert.strictEqual(slot1.getAttribute("data-mt-quality-hide"), "1", "Initial slop slot1 hidden");
    assert.strictEqual(slot2.getAttribute("data-mt-quality-hide"), null, "Initial good slot2 visible");

    // Pre-populate page 2 verdicts (known good + known slop)
    await pushTimelinePage([
      makeGraphQLEntry({ id: "21005", handle: "good_3", text: "Benchmarked memory usage across 200 posts." }),
      makeGraphQLEntry({ id: "21006", handle: "good_4", text: "Debugging scroll anchoring in Chromium." }),
      makeGraphQLEntry({ id: "21007", handle: "slop_3", text: "Agreed." }),
    ]);

    // 13a & 13b & 13c: Scroll down, recycle cells while scrolling (MutationObserver disconnected), then go idle
    const updatesBeforeRecycle = scrollerUpdates;
    recEnv.windowObj.scrollY = 1200;
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });

    // Recycle slot0 (previously quality-hidden) -> GOOD tweet via subtree replacement
    replaceCellChildren(slot0, createTweetArticle("good_3", "21005", "Benchmarked memory usage across 200 posts."));
    slot0.setMockRect({ top: 100, bottom: 350, left: 0, right: 390, width: 390, height: 250 });

    // Recycle slot1 (previously quality-hidden) -> GOOD tweet via IN-PLACE href + text mutation
    const slot1Link = slot1.querySelector('a[href*="/status/"]');
    slot1Link.setAttribute("href", "/good_4/status/21006");
    const slot1Text = slot1.querySelector('[data-testid="tweetText"]');
    slot1Text.textContent = "Debugging scroll anchoring in Chromium.";
    slot1.setMockRect({ top: 400, bottom: 650, left: 0, right: 390, width: 390, height: 250 });

    // Recycle slot2 (previously visible) -> SLOP tweet below viewport
    replaceCellChildren(slot2, createTweetArticle("slop_3", "21007", "Agreed."));
    slot2.setMockRect({ top: 950, bottom: 1200, left: 0, right: 390, width: 390, height: 250 });

    // Recycle slot3 -> first hide as slop, then recycle to loading spinner (no article)
    slot3.setAttribute("data-mt-quality-hide", "1");
    slot3.setAttribute("aria-hidden", "true");
    const spinner = createMockElement("div", { role: "progressbar" });
    replaceCellChildren(slot3, spinner);
    slot3.setMockRect({ top: 1250, bottom: 1320, left: 0, right: 390, width: 390, height: 70 });

    // Trigger scroll idle (120ms timer) and flush rAF
    recEnv.flushTimeouts(200);
    flushRaf();

    assert.strictEqual(slot0.getAttribute("data-mt-quality-hide"), null, "13a: Recycled hidden cell -> good tweet (subtree swap) must unhide");
    assert.strictEqual(slot0.getAttribute("data-mt-quality-id"), null, "13a: Stale data-mt-quality-id must be cleared");
    assert.strictEqual(slot0.getAttribute("aria-hidden"), null, "13a: Stale aria-hidden must be cleared");
    assert.strictEqual(slot1.getAttribute("data-mt-quality-hide"), null, "13a: Recycled hidden cell -> good tweet (in-place href/text) must unhide");
    assert.strictEqual(slot1.getAttribute("aria-hidden"), null, "13a: In-place recycled cell must clear aria-hidden");
    assert.strictEqual(slot2.getAttribute("data-mt-quality-hide"), "1", "13b: Recycled visible cell -> slop tweet below viewport must hide");
    assert.strictEqual(slot3.getAttribute("data-mt-quality-hide"), null, "13c: Recycled hidden cell -> loading spinner must unhide");
    assert.strictEqual(slot3.getAttribute("aria-hidden"), null, "13c: Loading spinner must not stay aria-hidden");
    assert(scrollerUpdates > updatesBeforeRecycle, "13a: Unhiding recycled cell must nudge window.scroller._update()");

    // 13d: Who-to-Follow & Live promo cells use virtualizer-safe attributes (no inline display:none) and unhide when recycled
    const whoCell = createMockElement("div", { "data-testid": "cellInnerDiv" });
    const whoH2 = createMockElement("h2");
    whoH2.textContent = "Who to follow";
    whoCell.appendChild(whoH2);
    whoCell.setMockRect({ top: 1400, bottom: 1650, left: 0, right: 390, width: 390, height: 250 });

    const liveCell = createMockElement("div", { "data-testid": "cellInnerDiv" });
    const spaceCard = createMockElement("div", { "data-testid": "SpaceCard" });
    spaceCard.textContent = "Live Space happening now";
    liveCell.appendChild(spaceCard);
    liveCell.setMockRect({ top: 1700, bottom: 1950, left: 0, right: 390, width: 390, height: 250 });

    timelineSection.appendChild(whoCell);
    timelineSection.appendChild(liveCell);
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });
    recEnv.flushTimeouts(200);
    flushRaf();

    assert.strictEqual(whoCell.getAttribute("data-mt-who-hide"), "1", "13d: Who to follow cell must use data-mt-who-hide=1");
    assert.strictEqual(whoCell.style.display, "", "13d: Who to follow cell must not set inline display:none");
    assert.strictEqual(liveCell.getAttribute("data-mt-live-hide"), "1", "13d: Live promo cell must use data-mt-live-hide=1");
    assert.strictEqual(liveCell.style.display, "", "13d: Live promo cell must not set inline display:none");
    assert.strictEqual(timelineSection.style.display, "", "13d: Parent <section> containing tweets must NEVER be hidden");

    // Recycle both whoCell and liveCell to normal tweets during scroll
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });
    replaceCellChildren(whoCell, createTweetArticle("good_5", "21008", "Normal tweet replacing Who to follow."));
    replaceCellChildren(liveCell, createTweetArticle("good_6", "21009", "Normal tweet replacing Live Space."));
    recEnv.flushTimeouts(200);
    flushRaf();

    assert.strictEqual(whoCell.getAttribute("data-mt-who-hide"), null, "13d: Recycled Who-to-follow cell -> normal tweet must unhide");
    assert.strictEqual(whoCell.getAttribute("aria-hidden"), null);
    assert.strictEqual(liveCell.getAttribute("data-mt-live-hide"), null, "13d: Recycled Live promo cell -> normal tweet must unhide");
    assert.strictEqual(liveCell.getAttribute("aria-hidden"), null);

    // 13e: 20-page continuous scroll + fixed 10-slot cell pool recycling stress test
    while (timelineSection.childNodes.length) {
      timelineSection.childNodes[0].remove();
    }
    const pool = [];
    for (let s = 0; s < 10; s++) {
      const c = createMockElement("div", { "data-testid": "cellInnerDiv" });
      timelineSection.appendChild(c);
      pool.push(c);
    }

    for (let page = 1; page <= 20; page++) {
      const pageEntries = [];
      const expectedKinds = [];
      for (let slot = 0; slot < 10; slot++) {
        const seq = (page - 1) * 10 + slot;
        const id = String(30000 + seq);
        let kind;
        if (slot === 9) kind = "spinner";
        else if (slot % 4 === 1) kind = "slop";
        else if (slot === 6 && page % 2 === 0) kind = "who";
        else if (slot === 7 && page % 3 === 0) kind = "live";
        else kind = "good";
        expectedKinds.push({ slot, id, kind });

        if (kind === "slop") {
          pageEntries.push(makeGraphQLEntry({ id, handle: `slop_u${seq}`, text: "This." }));
        } else if (kind === "good") {
          pageEntries.push(
            makeGraphQLEntry({
              id,
              handle: `good_u${seq}`,
              text: `Detailed architecture analysis #${seq} on virtual list rendering.`,
            })
          );
        }
      }

      await pushTimelinePage(pageEntries);
      recEnv.windowObj.scrollY = page * 1600;
      recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });

      for (const item of expectedKinds) {
        const cell = pool[item.slot];
        // Place all pool items below viewport (or spinner at bottom) so slop deterministically collapses
        const top = 900 + item.slot * 260;
        cell.setMockRect({ top, bottom: top + 240, left: 0, right: 390, width: 390, height: 240 });
        if (item.kind === "spinner") {
          replaceCellChildren(cell, createMockElement("div", { role: "progressbar" }));
        } else if (item.kind === "who") {
          const h = createMockElement("h2");
          h.textContent = "Who to follow";
          replaceCellChildren(cell, h);
        } else if (item.kind === "live") {
          const spEl = createMockElement("div", { "data-testid": "SpaceCard" });
          spEl.textContent = "Live Space";
          replaceCellChildren(cell, spEl);
        } else if (item.kind === "slop") {
          replaceCellChildren(cell, createTweetArticle(`slop_u${(page - 1) * 10 + item.slot}`, item.id, "This."));
        } else {
          const seq = (page - 1) * 10 + item.slot;
          replaceCellChildren(
            cell,
            createTweetArticle(
              `good_u${seq}`,
              item.id,
              `Detailed architecture analysis #${seq} on virtual list rendering.`
            )
          );
        }
      }

      recEnv.flushTimeouts(200);
      flushRaf();

      for (const item of expectedKinds) {
        const cell = pool[item.slot];
        if (item.kind === "good" || item.kind === "spinner") {
          assert.strictEqual(cell.getAttribute("data-mt-quality-hide"), null, `13e p${page}s${item.slot}: good/spinner must not have quality-hide`);
          assert.strictEqual(cell.getAttribute("data-mt-who-hide"), null, `13e p${page}s${item.slot}: good/spinner must not have who-hide`);
          assert.strictEqual(cell.getAttribute("data-mt-live-hide"), null, `13e p${page}s${item.slot}: good/spinner must not have live-hide`);
          assert.strictEqual(cell.style.display, "", `13e p${page}s${item.slot}: good/spinner must not have display:none`);
        } else if (item.kind === "slop") {
          assert.strictEqual(cell.getAttribute("data-mt-quality-hide"), "1", `13e p${page}s${item.slot}: slop must collapse`);
        } else if (item.kind === "who") {
          assert.strictEqual(cell.getAttribute("data-mt-who-hide"), "1", `13e p${page}s${item.slot}: who must hide`);
        } else if (item.kind === "live") {
          assert.strictEqual(cell.getAttribute("data-mt-live-hide"), "1", `13e p${page}s${item.slot}: live must hide`);
        }
      }
      assert.strictEqual(timelineSection.style.display, "", `13e p${page}: timeline section must remain visible`);
    }

    // 13f: nudgeVirtualScroller interrupted by active scroll retries when scroll goes idle
    const updatesBeforeInterrupt = scrollerUpdates;
    const interruptCell = pool[0];
    // Queue a nudge (schedules rAF), then immediately start scrolling before rAF runs
    interruptCell.removeAttribute("data-mt-quality-hide");
    replaceCellChildren(interruptCell, createTweetArticle("slop_u_int", "40001", "This."));
    interruptCell.setMockRect({ top: 950, bottom: 1200, left: 0, right: 390, width: 390, height: 250 });
    await pushTimelinePage([makeGraphQLEntry({ id: "40001", handle: "slop_u_int", text: "This." })]);
    // Ensure a rAF is pending from markQualityHide's nudgeVirtualScroller
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });
    // Flush rAF while scrolling === true -> sets scrollerNudgePendingAfterScroll = true
    flushRaf();
    assert.strictEqual(scrollerUpdates, updatesBeforeInterrupt, "13f: Nudge must defer while scrolling=true");
    // Now go idle -> should fire deferred nudgeVirtualScroller()
    recEnv.flushTimeouts(200);
    flushRaf();
    assert(scrollerUpdates > updatesBeforeInterrupt, "13f: Deferred nudge must execute once scroll goes idle");

    // 13g: Stray HomeLatestTimeline while on non-Following /home tab does not reset qualityCurrentFeedHiddenIds
    const countBeforeStray = recEnv.qualityStatuses[recEnv.qualityStatuses.length - 1].count;
    assert(countBeforeStray > 0, "13g: Expected non-zero quality hidden count before stray HomeLatestTimeline");
    const strayP = recEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/abc123/HomeLatestTimeline?variables=%7B%22enableRanking%22%3Afalse%7D"
    );
    const strayIdx = recEnv.fetchResolvers.length - 1;
    recEnv.fetchResolvers[strayIdx].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: { home: { home_timeline_urt: { instructions: [{ entries: [] }] } } },
          }),
      }),
    });
    await strayP;
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(
      recEnv.windowObj.__ROBIN_QUALITY_FEED_ACTIVE__,
      true,
      "13g: Stray HomeLatestTimeline on For You tab must not deactivate quality filter"
    );
    assert.strictEqual(
      recEnv.qualityStatuses[recEnv.qualityStatuses.length - 1].count,
      countBeforeStray,
      "13g: Stray HomeLatestTimeline on For You tab must not wipe hidden post count"
    );

    // 14a: Previously hidden post remounted above viewport on scroll-up MUST stay hidden
    const remountCell = pool[1];
    remountCell.removeAttribute("data-mt-quality-hide");
    remountCell.removeAttribute("data-mt-quality-id");
    replaceCellChildren(remountCell, createTweetArticle("slop_u_int", "40001", "This."));
    remountCell.setMockRect({ top: -220, bottom: -20, left: 0, right: 390, width: 390, height: 200 });
    recEnv.windowObj.scrollY = 1200;
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });
    recEnv.flushTimeouts(200);
    flushRaf();
    assert.strictEqual(
      remountCell.getAttribute("data-mt-quality-hide"),
      "1",
      "14a: Remounted previously-hidden quality post above viewport must stay hidden on scroll-up"
    );

    // 14b: Scroll-deferred visible post stays visible on-screen, then hides cleanly once below viewport
    const deferredCell = pool[2];
    deferredCell.removeAttribute("data-mt-quality-hide");
    deferredCell.removeAttribute("data-mt-quality-id");
    replaceCellChildren(deferredCell, createTweetArticle("late_slop", "40002", "Wait for AI verdict"));
    deferredCell.setMockRect({ top: 140, bottom: 360, left: 0, right: 390, width: 390, height: 220 });
    recEnv.windowObj.scrollY = 1200;
    recEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      hidden: [{ id: "40002", reason: "ai_slop" }],
      keptIds: [],
      retryIds: [],
    });
    assert.strictEqual(
      deferredCell.getAttribute("data-mt-quality-hide"),
      null,
      "14b: Late AI verdict for visible in-viewport cell must defer hiding while on-screen"
    );
    // Scroll back up so the deferred cell moves below viewport -> next scroll-idle hides it cleanly
    deferredCell.setMockRect({ top: 1050, bottom: 1270, left: 0, right: 390, width: 390, height: 220 });
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });
    recEnv.flushTimeouts(200);
    flushRaf();
    assert.strictEqual(
      deferredCell.getAttribute("data-mt-quality-hide"),
      "1",
      "14b: Deferred quality post must transition to hidden once scrolled below viewport"
    );

    // 14b2: Already-deferred visible post stays visible even if scrollY drops to 0 and text expands ("Show more")
    const deferredTopCell = pool[3];
    deferredTopCell.removeAttribute("data-mt-quality-hide");
    deferredTopCell.removeAttribute("data-mt-quality-id");
    replaceCellChildren(deferredTopCell, createTweetArticle("late_slop_top", "40003", "Short preview..."));
    deferredTopCell.setMockRect({ top: 120, bottom: 320, left: 0, right: 390, width: 390, height: 200 });
    recEnv.windowObj.scrollY = 500;
    recEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      hidden: [{ id: "40003", reason: "ai_slop" }],
      keptIds: [],
      retryIds: [],
    });
    assert.strictEqual(
      deferredTopCell.getAttribute("data-mt-quality-hide"),
      null,
      "14b2: Late AI verdict for visible cell must defer hiding"
    );
    // User scrolls to top (scrollY = 0) while post is still on-screen and taps Show more (DOM mutates)
    recEnv.windowObj.scrollY = 0;
    deferredTopCell.setMockRect({ top: 120, bottom: 520, left: 0, right: 390, width: 390, height: 400 });
    recEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      hidden: [{ id: "40003", reason: "ai_slop" }],
      keptIds: [],
      retryIds: [],
    });
    assert.strictEqual(
      deferredTopCell.getAttribute("data-mt-quality-hide"),
      null,
      "14b2: Already-deferred visible post must not collapse at scrollY=0 when expanded"
    );
    // Once scrolled below viewport it hides cleanly
    deferredTopCell.setMockRect({ top: 1050, bottom: 1450, left: 0, right: 390, width: 390, height: 400 });
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: recEnv.document.documentElement });
    recEnv.flushTimeouts(200);
    flushRaf();
    assert.strictEqual(
      deferredTopCell.getAttribute("data-mt-quality-hide"),
      "1",
      "14b2: Already-deferred post must hide once scrolled below viewport"
    );

    // 14c: Stray HomeLatestTimeline while tabs are temporarily unmounted must not clear active quality filter
    const tablistNode = recEnv.document.querySelector('[role="tablist"]');
    const tablistParent = tablistNode && tablistNode.parentElement;
    if (tablistParent) {
      tablistParent.children.splice(tablistParent.children.indexOf(tablistNode), 1);
      tablistNode.isConnected = false;
    }
    const countBeforeUnmountedStray =
      recEnv.qualityStatuses[recEnv.qualityStatuses.length - 1].count;
    const strayP2 = recEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/abc123/HomeLatestTimeline?variables=%7B%22enableRanking%22%3Afalse%7D"
    );
    recEnv.fetchResolvers[recEnv.fetchResolvers.length - 1].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: { home: { home_timeline_urt: { instructions: [{ entries: [] }] } } },
          }),
      }),
    });
    await strayP2;
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(
      recEnv.windowObj.__ROBIN_QUALITY_FEED_ACTIVE__,
      true,
      "14c: Stray HomeLatestTimeline with unmounted tabs must not deactivate quality filter"
    );
    assert.strictEqual(
      recEnv.qualityStatuses[recEnv.qualityStatuses.length - 1].count,
      countBeforeUnmountedStray,
      "14c: Stray HomeLatestTimeline with unmounted tabs must not wipe hidden post count"
    );
    if (tablistParent && tablistNode) {
      tablistNode.isConnected = true;
      tablistParent.appendChild(tablistNode);
    }

    // 14d: Horizontal-only scroll container must not trigger scrolling=true or block immediate filter updates
    const hScroller = createMockElement("div", { "data-testid": "ScrollSnap-List" });
    hScroller.scrollTop = 0;
    hScroller.scrollHeight = 53;
    hScroller.clientHeight = 53;
    recEnv.windowObj.dispatchEvent({ type: "scroll", target: hScroller });
    const immediateCell = pool[3];
    immediateCell.removeAttribute("data-mt-quality-hide");
    replaceCellChildren(immediateCell, createTweetArticle("horiz_slop", "40003", "Unrelated text"));
    immediateCell.setMockRect({ top: 1100, bottom: 1300, left: 0, right: 390, width: 390, height: 200 });
    recEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      hidden: [{ id: "40003", reason: "ai_slop" }],
      keptIds: [],
      retryIds: [],
    });
    assert.strictEqual(
      immediateCell.getAttribute("data-mt-quality-hide"),
      "1",
      "14d: Horizontal-only scroll must not put filter-core into scrolling=true deferral"
    );

    // 14e: Android CSS font scaling (__ROBIN_CSS_FONT_SCALE__) avoids root.style.zoom and scales px+rem rules
    recEnv.windowObj.__ROBIN_CSS_FONT_SCALE__ = true;
    recEnv.windowObj.__ROBIN_SETTINGS__ = {
      ...recEnv.windowObj.__ROBIN_SETTINGS__,
      fontScale: 1.5,
    };
    recEnv.document.styleSheets = [
      {
        ownerNode: { id: "react-native-stylesheet" },
        cssRules: [
          { selectorText: ".r-txt", style: { fontSize: "15px", lineHeight: "20px" } },
          { selectorText: "html", style: { fontSize: "15px" } },
        ],
      },
    ];
    recEnv.windowObj.__ROBIN_APPLY_FONT_SCALE__();
    assert.strictEqual(
      recEnv.document.documentElement.style.zoom || "",
      "",
      "14e: Android CSS font scaling must never set root.style.zoom"
    );
    const fontScaleStyle = recEnv.document.head.children.find(
      (el) => el.id === "robin-font-scale"
    );
    assert(fontScaleStyle, "14e: Expected #robin-font-scale style tag to be created");
    assert(
      fontScaleStyle.textContent.includes("html{font-size:22.5px !important;}"),
      "14e: Expected scaled root html font-size rule"
    );
    assert(
      fontScaleStyle.textContent.includes(".r-txt{font-size:22.5px !important;line-height:30px !important;}"),
      "14e: Expected scaled px font-size and line-height rule"
    );
  }

  // Test 15: Cloud Function strictness profiles (relaxed / balanced / strict)
  {
    const fn = require(path.resolve(__dirname, "../functions/index.js"))._internal;
    assert.strictEqual(fn.normalizeStrictness(undefined), "balanced");
    assert.strictEqual(fn.normalizeStrictness("unknown"), "balanced");
    assert.strictEqual(fn.normalizeStrictness(" STRICT "), "strict");
    assert.strictEqual(fn.normalizeStrictness("relaxed"), "relaxed");

    const samplePosts = [
      { id: "1", handle: "borderline_slop", text: "Here are 5 tips to boost productivity..." },
      { id: "2", handle: "borderline_keep", text: "AI is changing everything in 2026." },
      { id: "3", handle: "solid_human", text: "Just measured 18% lower latency after removing a lock." },
      { id: "4", handle: "mild_unfactual", text: "Drinking vinegar cures diabetes in 3 days." },
      { id: "5", handle: "mild_bad_arg", text: "One person crashed so nobody should drive." },
      { id: "6", handle: "edge_agg", text: "Via @someone: viral clip" },
    ];

    const strictReq = fn.buildDecisionRequest(samplePosts, undefined, "strict");
    const balancedReq = fn.buildDecisionRequest(samplePosts, undefined, "balanced");
    const relaxedReq = fn.buildDecisionRequest(samplePosts, undefined, "relaxed");
    assert(strictReq.input.includes("Strictness mode: STRICT"), "15: strict prompt hint missing");
    assert(relaxedReq.input.includes("Strictness mode: RELAXED"), "15: relaxed prompt hint missing");
    assert(!balancedReq.input.includes("Strictness mode:"), "15: balanced prompt should stay unchanged");

    const apiResponse = {
      answers: {
        p0_class: { choice: "ai_slop", probabilities: { keep: 0.38, ai_slop: 0.55 } },
        p1_class: { choice: "keep", probabilities: { keep: 0.42, ai_slop: 0.38, useless_comment: 0.20 } },
        p2_class: { choice: "keep", probabilities: { keep: 0.85, ai_slop: 0.10 } },
        p3_class: { choice: "keep", probabilities: { keep: 0.80 } },
        p3_unfactual: { noul: 0.72 },
        p4_class: { choice: "keep", probabilities: { keep: 0.80 } },
        p4_bad_argument: { noul: 0.74 },
        p5_class: { choice: "keep", probabilities: { keep: 0.48, non_human_aggregator: 0.45 } },
        p5_account_wide: { noul: 0.99 },
      },
    };

    const strictHidden = fn.parseDecisionVerdicts(samplePosts, apiResponse, "strict");
    const balancedHidden = fn.parseDecisionVerdicts(samplePosts, apiResponse, "balanced");
    const relaxedHidden = fn.parseDecisionVerdicts(samplePosts, apiResponse, "relaxed");

    const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
    const sMap = byId(strictHidden);
    const bMap = byId(balancedHidden);
    const rMap = byId(relaxedHidden);

    assert.strictEqual(sMap["1"]?.reason, "ai_slop", "15: strict hides borderline ai_slop");
    assert.strictEqual(bMap["1"], undefined, "15: balanced keeps borderline ai_slop (keep=0.38 >= 0.22)");
    assert.strictEqual(rMap["1"], undefined, "15: relaxed keeps borderline ai_slop");

    assert.strictEqual(sMap["2"]?.reason, "ai_slop", "15: strict hides borderline keep via highest non-keep category");
    assert.strictEqual(bMap["2"], undefined, "15: balanced keeps choice=keep");

    assert.strictEqual(sMap["3"], undefined, "15: strict still keeps strong human post");

    assert.strictEqual(sMap["4"]?.reason, "unfactual_claim", "15: strict hides unfactual=0.72 >= 0.65");
    assert.strictEqual(bMap["4"], undefined, "15: balanced keeps unfactual=0.72 < 0.80");

    assert.strictEqual(sMap["5"]?.reason, "invalid_argument", "15: strict hides bad_argument=0.74 >= 0.68");
    assert.strictEqual(bMap["5"], undefined, "15: balanced keeps bad_argument=0.74 < 0.85");

    assert.strictEqual(sMap["6"]?.reason, "non_human_aggregator", "15: strict hides borderline aggregator");
    assert.strictEqual(
      sMap["6"]?.accountWide,
      false,
      "15: effectiveChoice promotion must never trigger 14-day accountWide ban"
    );
  }

  // Test 16: factCheckTweet Decisions API request builder and response parser
  {
    const fn = require(path.resolve(__dirname, "../functions/index.js"))._internal;
    const req = fn.buildFactCheckDecisionRequest(
      {
        author: "The Money Guy @TheMoneyGuyX",
        text: "Freezing Experian, Equifax, and TransUnion stops a thief from opening a credit card.",
        externalLinks: ["https://example.com/guide", "javascript:alert(1)"],
      },
      "gemini-decision-2"
    );
    assert.strictEqual(req.model, "gemini-decision-2");
    assert(req.input.includes("Author: The Money Guy @TheMoneyGuyX"));
    assert(req.input.includes("https://example.com/guide"));
    assert(!req.input.includes("javascript:"));
    assert.strictEqual(req.questions.credibility.type, "score");
    assert.strictEqual(req.questions.credibility.criteria.length, 11);
    assert.strictEqual(req.questions.sensational.type, "noul");
    assert.strictEqual(req.questions.unsupported.type, "noul");
    assert.strictEqual(req.questions.opinion.type, "noul");

    const parsed = fn.parseFactCheckDecisionResponse({
      answers: {
        credibility: { score: 8.37 },
        sensational: { noul: 0.12 },
        unsupported: { noul: 1.5 },
        opinion: { noul: -0.2 },
      },
    });
    assert.strictEqual(parsed.score, 8.4);
    assert.strictEqual(parsed.label, "Credible");
    assert.strictEqual(parsed.sensational, 0.12);
    assert.strictEqual(parsed.unsupported, 1);
    assert.strictEqual(parsed.opinion, 0);

    // Invalid model falls back to default in request builder
    const fallbackReq = fn.buildFactCheckDecisionRequest({ text: "Hi" }, "gemini-4-helium");
    assert.strictEqual(fallbackReq.model, "gemini-decision-2");
  }

  // Test 17: VirtualScroller deep-scroll (scrollY > 4) + SVG-inside-User-Name one-word hiding
  {
    function createNamedTweetCell(handle, displayName, id, text, withVerifiedSvg = true) {
      const cell = createTweetCell(handle, id, text);
      const article = cell.querySelector('article[data-testid="tweet"]');
      const userNameDiv = createMockElement("div", { "data-testid": "User-Name" });
      const nameLink = createMockElement("a", { href: `/${handle}` });
      const nameSpan = createMockElement("span");
      nameSpan.appendChild({ nodeType: 3, nodeValue: displayName });
      nameLink.appendChild(nameSpan);
      if (withVerifiedSvg) {
        const svg = createMockElement("svg", { "data-testid": "icon-verified" });
        const svgTitle = createMockElement("title");
        svgTitle.appendChild({ nodeType: 3, nodeValue: "Verified account" });
        svg.appendChild(svgTitle);
        nameLink.appendChild(svg);
      }
      const handleLink = createMockElement("a", { href: `/${handle}` });
      handleLink.appendChild({ nodeType: 3, nodeValue: `@${handle}` });
      userNameDiv.appendChild(nameLink);
      userNameDiv.appendChild(handleLink);
      article.appendChild(userNameDiv);
      return cell;
    }

    const techEnv = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      hidePageHeader: false,
      preferLatest: false,
      forYouQualityFilter: "ai",
      forYouQualityStrictness: "strict",
    });

    // Mount Home tablist (boot on For you, then user clicks Tech)
    const techTablist = createMockElement("div", { role: "tablist", "data-testid": "ScrollSnap-List" });
    const tabForYou = createMockElement("div", { role: "tab", "aria-selected": "true" });
    tabForYou.textContent = "For you";
    const tabFollowing = createMockElement("div", { role: "tab", "aria-selected": "false" });
    tabFollowing.textContent = "Following";
    const tabTech = createMockElement("div", { role: "tab", "aria-selected": "false" });
    tabTech.textContent = "Tech";
    techTablist.appendChild(tabForYou);
    techTablist.appendChild(tabFollowing);
    techTablist.appendChild(tabTech);
    techEnv.bodyEl.appendChild(techTablist);

    const topBootCell = createNamedTweetCell("PengfeiTian", "Pengfei Tian", "90000", "Initial top tweet", true);
    techEnv.bodyEl.appendChild(topBootCell);
    const bootP = techEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/abc/HomeTimeline?variables=%7B%7D"
    );
    techEnv.fetchResolvers[0].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: { home: { home_timeline_urt: { instructions: [{ entries: [] }] } } },
          }),
      }),
    });
    await bootP;
    await new Promise((r) => setImmediate(r));
    techEnv.windowObj.__ROBIN_ON_SETTINGS__();
    assert(techEnv.bootEvents.length >= 1, "17: Boot must be revealed before user switches to Tech tab and scrolls");

    // User switches to Tech tab
    tabForYou.setAttribute("aria-selected", "false");
    tabTech.setAttribute("aria-selected", "true");

    // User switches to Tech tab: GenericTimelineById arrives while at scrollY = 0, BEFORE VirtualScroller mounts Salio/Aistasiia
    const gp = techEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/xyz/GenericTimelineById?variables=%7B%7D"
    );
    techEnv.fetchResolvers[1].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: {
              timeline: {
                timeline: {
                  instructions: [
                    {
                      entries: [
                        makeGraphQLEntry({
                          id: "90001",
                          handle: "Mr_Salio",
                          name: "Salio",
                          text: "Gemini 3D render test",
                        }),
                        makeGraphQLEntry({
                          id: "90002",
                          handle: "aistasiia",
                          name: "Aistasiia",
                          text: "Humanoid width engineering notes",
                        }),
                        makeGraphQLEntry({
                          id: "90003",
                          handle: "KasparsDancis",
                          name: "Kaspars Dancis",
                          text: "What if all models were open weight?",
                        }),
                      ],
                    },
                  ],
                },
              },
            },
          }),
      }),
    });
    await gp;
    await new Promise((r) => setImmediate(r));
    techEnv.windowObj.__ROBIN_ON_SETTINGS__();
    techEnv.flushTimeouts(6000);

    // User scrolls deep down the Tech feed (scrollY = 1200 > 4) and VirtualScroller mounts cells into viewport
    techEnv.windowObj.scrollY = 1200;

    // Salio partially scrolled past top edge during fling (top: -40, bottom: 520)
    const salioCell = createNamedTweetCell("Mr_Salio", "Salio", "90001", "Gemini 3D render test", true);
    salioCell.setMockRect({ top: -40, bottom: 520, left: 0, right: 390, width: 390, height: 560 });

    // Aistasiia inside viewport (top: 530, bottom: 790)
    const aistasiiaCell = createNamedTweetCell("aistasiia", "Aistasiia", "90002", "Humanoid width engineering notes", true);
    aistasiiaCell.setMockRect({ top: 530, bottom: 790, left: 0, right: 390, width: 390, height: 260 });

    // DOM-only hydrated one-word post (never seen in GraphQL, has Verified <svg><title>Verified account</title></svg>)
    const domOnlyOneWord = createNamedTweetCell("JFPuget", "JFPuget 🇫🇷🇺🇦🇨🇦", "90004", "Kaggle LB thoughts", true);
    domOnlyOneWord.setMockRect({ top: 200, bottom: 420, left: 0, right: 390, width: 390, height: 220 });

    // Full-name human author mounted in viewport
    const kasparsCell = createNamedTweetCell("KasparsDancis", "Kaspars Dancis", "90003", "What if all models were open weight?", true);
    kasparsCell.setMockRect({ top: 100, bottom: 300, left: 0, right: 390, width: 390, height: 200 });

    for (const c of [salioCell, aistasiiaCell, domOnlyOneWord, kasparsCell]) {
      techEnv.bodyEl.appendChild(c);
    }

    techEnv.windowObj.dispatchEvent({ type: "scroll", target: techEnv.document.documentElement });
    techEnv.flushTimeouts(300);

    assert.strictEqual(
      salioCell.getAttribute("data-mt-quality-hide"),
      "1",
      "17a: Partially-above-viewport newly mounted one-word cell (Salio) must hide immediately on scroll stop"
    );
    assert.strictEqual(
      aistasiiaCell.getAttribute("data-mt-quality-hide"),
      "1",
      "17b: In-viewport newly mounted one-word cell (Aistasiia) must hide immediately even when scrollY > 4"
    );
    assert.strictEqual(
      domOnlyOneWord.getAttribute("data-mt-quality-hide"),
      "1",
      "17c: DOM-only one-word cell with Verified SVG title must skip <svg> text and hide immediately at scrollY > 4"
    );
    assert.strictEqual(
      kasparsCell.getAttribute("data-mt-quality-hide"),
      null,
      "17d: Multi-word human author (Kaspars Dancis) must remain visible"
    );

    // Relaxed mode must NOT hide one-word accounts in Tier 1 or DOM fallback
    const relaxedEnv = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      forYouQualityFilter: "ai",
      forYouQualityStrictness: "relaxed",
    });
    const relaxedSalio = createNamedTweetCell("Mr_Salio", "Salio", "90099", "Relaxed mode check", true);
    relaxedEnv.bodyEl.appendChild(relaxedSalio);
    const rp = relaxedEnv.windowObj.fetch("https://x.com/i/api/graphql/xyz/HomeTimeline?variables=%7B%7D");
    relaxedEnv.fetchResolvers[0].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: {
              home: {
                home_timeline_urt: {
                  instructions: [
                    {
                      entries: [
                        makeGraphQLEntry({
                          id: "90099",
                          handle: "Mr_Salio",
                          name: "Salio",
                          text: "Relaxed mode check",
                        }),
                      ],
                    },
                  ],
                },
              },
            },
          }),
      }),
    });
    await rp;
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(
      relaxedSalio.getAttribute("data-mt-quality-hide"),
      null,
      "17e: Relaxed mode must not deterministically hide one-word accounts locally"
    );
  }

  // Test 18: Blank-viewport prevention (async AI scroll deferral, guarded scroller signals, bounded recovery banner, spinner CSS protection)
  {
    // 18a: Async AI verdict arriving while scrolling=true preserves isAsyncAiArrival after scroll-idle
    const deferEnv = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      forYouQualityFilter: "ai",
      forYouQualityStrictness: "balanced",
    });
    const deferRafQueue = [];
    deferEnv.windowObj.requestAnimationFrame = (cb) => {
      deferRafQueue.push(cb);
      return deferRafQueue.length;
    };
    const flushDeferRaf = () => {
      let guard = 0;
      while (deferRafQueue.length && guard < 20) {
        const batch = deferRafQueue.splice(0, deferRafQueue.length);
        for (const fn of batch) fn();
        guard++;
      }
    };
    let deferScrollerUpdates = 0;
    const deferDispatchedEvents = [];
    const origDispatch = deferEnv.windowObj.dispatchEvent;
    deferEnv.windowObj.dispatchEvent = (ev) => {
      deferDispatchedEvents.push(ev && ev.type);
      return origDispatch(ev);
    };
    deferEnv.windowObj.scroller = {
      _update: () => {
        deferScrollerUpdates++;
      },
    };
    deferEnv.windowObj.scrollY = 500;
    const deferTablist = createMockElement("div", { role: "tablist", "data-testid": "ScrollSnap-List" });
    const deferForYou = createMockElement("div", { role: "tab", "aria-selected": "true" });
    deferForYou.textContent = "For you";
    const deferFollowing = createMockElement("div", { role: "tab", "aria-selected": "false" });
    deferFollowing.textContent = "Following";
    deferTablist.appendChild(deferForYou);
    deferTablist.appendChild(deferFollowing);
    deferEnv.bodyEl.appendChild(deferTablist);
    const inViewCell = createTweetCell("acct_inview", "91001", "Already on screen");
    inViewCell.setMockRect({ top: 100, bottom: 320, left: 0, right: 390, width: 390, height: 220 });
    const belowCell = createTweetCell("acct_below", "91002", "Below viewport");
    belowCell.setMockRect({ top: 1200, bottom: 1420, left: 0, right: 390, width: 390, height: 220 });
    deferEnv.bodyEl.appendChild(inViewCell);
    deferEnv.bodyEl.appendChild(belowCell);
    const deferFetchP = deferEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/abc/HomeTimeline?variables=%7B%7D"
    );
    deferEnv.fetchResolvers[0].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: { home: { home_timeline_urt: { instructions: [{ entries: [] }] } } },
          }),
      }),
    });
    await deferFetchP;
    await new Promise((r) => setImmediate(r));
    deferEnv.windowObj.__ROBIN_QUALITY_FEED_ACTIVE__ = true;
    deferEnv.windowObj.__ROBIN_ON_SETTINGS__();
    deferEnv.flushTimeouts(50);
    flushDeferRaf();
    assert(deferEnv.bootEvents.length >= 1, "18a: Boot must be revealed");

    // Start scrolling -> AI verdict arrives mid-scroll -> scroll goes idle
    deferEnv.windowObj.dispatchEvent({ type: "scroll", target: deferEnv.document.documentElement });
    deferEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      hidden: [
        { id: "91001", reason: "ai_slop" },
        { id: "91002", reason: "ai_slop" },
      ],
      keptIds: [],
      retryIds: [],
    });
    assert.strictEqual(
      inViewCell.getAttribute("data-mt-quality-hide"),
      null,
      "18a: In-viewport cell must stay uncollapsed while scrolling"
    );
    deferEnv.flushTimeouts(200);
    flushDeferRaf();
    assert.strictEqual(
      inViewCell.getAttribute("data-mt-quality-hide"),
      null,
      "18a: Deferred async AI verdict must NOT collapse in-viewport cell on scroll-idle"
    );
    assert.strictEqual(
      belowCell.getAttribute("data-mt-quality-hide"),
      "1",
      "18a: Deferred async AI verdict must still collapse below-viewport cell on scroll-idle"
    );

    // 18b: nudgeVirtualScroller calls scroller._update() and dispatches guarded scroll event
    assert(deferScrollerUpdates >= 1, "18b: nudgeVirtualScroller must call window.scroller._update()");
    const scrollEventsBefore = deferDispatchedEvents.filter((t) => t === "scroll").length;
    assert(scrollEventsBefore >= 1, "18b: Expected guarded scroll event dispatch");

    // 18c: Blank-viewport recovery runs bounded nudges and shows #robin-all-filtered-banner
    const blankEnv = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      forYouQualityFilter: "ai",
      forYouQualityStrictness: "balanced",
    });
    const blankEvents = [];
    const origBlankDispatch = blankEnv.windowObj.dispatchEvent;
    blankEnv.windowObj.dispatchEvent = (ev) => {
      blankEvents.push(ev && ev.type);
      return origBlankDispatch(ev);
    };
    const primaryCol = createMockElement("div", { "data-testid": "primaryColumn" });
    const blankTablist = createMockElement("div", { role: "tablist", "data-testid": "ScrollSnap-List" });
    const blankForYou = createMockElement("div", { role: "tab", "aria-selected": "true" });
    blankForYou.textContent = "For you";
    const blankFollowing = createMockElement("div", { role: "tab", "aria-selected": "false" });
    blankFollowing.textContent = "Following";
    blankTablist.appendChild(blankForYou);
    blankTablist.appendChild(blankFollowing);
    blankEnv.bodyEl.appendChild(blankTablist);
    const listWrap = createMockElement("div");
    const onlyCell1 = createTweetCell("slop_a", "92001", "Slop A");
    onlyCell1.setMockRect({ top: 1000, bottom: 1200, left: 0, right: 390, width: 390, height: 200 });
    const onlyCell2 = createTweetCell("slop_b", "92002", "Slop B");
    onlyCell2.setMockRect({ top: 1220, bottom: 1420, left: 0, right: 390, width: 390, height: 200 });
    listWrap.appendChild(onlyCell1);
    listWrap.appendChild(onlyCell2);
    primaryCol.appendChild(listWrap);
    blankEnv.bodyEl.appendChild(primaryCol);
    const blankFetchP = blankEnv.windowObj.fetch(
      "https://x.com/i/api/graphql/abc/HomeTimeline?variables=%7B%7D"
    );
    blankEnv.fetchResolvers[0].resolve({
      clone: () => ({
        text: async () =>
          JSON.stringify({
            data: { home: { home_timeline_urt: { instructions: [{ entries: [] }] } } },
          }),
      }),
    });
    await blankFetchP;
    await new Promise((r) => setImmediate(r));
    blankEnv.windowObj.__ROBIN_QUALITY_FEED_ACTIVE__ = true;
    blankEnv.windowObj.__ROBIN_ON_SETTINGS__();
    assert(blankEnv.bootEvents.length >= 1, "18c: Boot must be revealed");

    // Hide all mounted cells -> no visible tweets left
    blankEnv.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      hidden: [
        { id: "92001", reason: "ai_slop" },
        { id: "92002", reason: "ai_slop" },
      ],
      keptIds: [],
      retryIds: [],
    });
    assert.strictEqual(onlyCell1.getAttribute("data-mt-quality-hide"), "1", "18c: Cell 1 hidden");
    assert.strictEqual(onlyCell2.getAttribute("data-mt-quality-hide"), "1", "18c: Cell 2 hidden");

    // Step through both bounded recovery timers (250ms, 750ms)
    blankEnv.flushTimeouts(300);
    assert(
      blankEvents.includes("scroll") && blankEvents.includes("resize"),
      "18c: Blank recovery must dispatch guarded scroll and resize signals"
    );
    blankEnv.flushTimeouts(800);
    const banner = blankEnv.document.getElementById("robin-all-filtered-banner");
    assert(banner, "18c: #robin-all-filtered-banner must appear when all cells remain filtered");
    const bannerBtn = banner.querySelector(".robin-all-filtered-btn");
    assert(bannerBtn, "18c: Recovery banner must include 'Show filtered posts' button");
    // Simulate clicking the button -> reveals posts & removes banner
    if (typeof bannerBtn.click === "function") {
      bannerBtn.click();
    } else if (bannerBtn._listeners && bannerBtn._listeners.click) {
      for (const h of bannerBtn._listeners.click) h({ preventDefault() {}, stopPropagation() {} });
    } else {
      blankEnv.windowObj.__ROBIN_SET_REVEAL_SLOP__(true);
    }
    assert.strictEqual(
      blankEnv.document.getElementById("robin-all-filtered-banner"),
      null,
      "18c: Recovery banner must be removed after revealing filtered posts"
    );
    assert.strictEqual(
      onlyCell1.getAttribute("data-mt-quality-revealed"),
      "1",
      "18c: Revealing filtered posts must mark cells as revealed"
    );

    // 18d: CSS protects recycled spinner cells and styles #robin-all-filtered-banner
    const cssText = fs.readFileSync(
      path.resolve(__dirname, "../ios/Robin/Resources/x-filter/filter-core.css"),
      "utf8"
    );
    assert(
      cssText.includes('[data-mt-who-hide="1"]:not(:has([role="progressbar"]))') &&
        cssText.includes('[data-mt-live-hide="1"]:not(:has([role="progressbar"]))') &&
        cssText.includes('[data-mt-ad-hide="1"]:not(:has([role="progressbar"]))'),
      "18d: filter-core.css must protect recycled spinner cells from who/live/ad collapse"
    );
    assert(
      cssText.includes("#robin-all-filtered-banner") &&
        cssText.includes(".robin-all-filtered-btn"),
      "18d: filter-core.css must style #robin-all-filtered-banner and its button"
    );
  }

  console.log("ALL FOR YOU QUALITY FILTER TESTS PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
