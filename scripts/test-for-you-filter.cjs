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

  const elem = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    isConnected: true,
    style,
    childNodes: children,
    textContent: "",
    get children() {
      return children.filter((c) => c.nodeType === 1);
    },
    get parentElement() {
      return parentElement;
    },
    set parentElement(p) {
      parentElement = p;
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
    addEventListener() {},
    removeEventListener() {},
    clickCount: 0,
    onClick: null,
    click() {
      elem.clickCount += 1;
      if (typeof elem.onClick === "function") elem.onClick(elem);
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
  const displayName = name === null ? handle : name;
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
    getElementById: () => null,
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
    setTimeout: (cb, ms) => (ms <= 20 ? cb() : 0),
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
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

  return {
    windowObj,
    bodyEl,
    document,
    aiBatches,
    qualityStatuses,
    bootEvents,
    fetchResolvers,
    sessionMap,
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
      cssText.includes('[data-testid="cellInnerDiv"][data-mt-quality-hide="1"]') &&
        cssText.includes("height: 1px !important;") &&
        cssText.includes('[data-testid="cellInnerDiv"][data-mt-quality-hide="1"] > *') &&
        cssText.includes("display: none !important;"),
      "filter-core.css must define virtualizer-safe 1px collapse for cellInnerDiv and hide children"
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
    ];

    const humanEntries = [
      { id: "12101", handle: "jane_smith1992", name: "Jane Smith", bio: "", followers: 8, userCreatedAt: daysAgoDate(20) },
      { id: "12102", handle: "newbie_coder", name: "Sam Patel", bio: "Learning Swift", defaultProfileImage: true, followers: 5, statusesCount: 15, userCreatedAt: daysAgoDate(10) },
      { id: "12103", handle: "JaneDoe48291", name: "Jane Doe", bio: "Teacher in Austin", followers: 80, userCreatedAt: daysAgoDate(400) },
      { id: "12104", handle: "tanaka_dev", name: "田中太郎", bio: "", followers: 12, userCreatedAt: daysAgoDate(15) },
      { id: "12105", handle: "bigaccount99", name: "Big Account", bio: "", followers: 6000 },
      { id: "12106", handle: "corp_84729103", name: "", bio: "", followers: 200, verifiedType: "Business" },
      { id: "12107", handle: "JohnSmith84729103", name: "JohnSmith84729103", bio: "", followers: 12, following: true },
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
      "Only unfollowed human-looking accounts (not Tier 1 bots or followed accounts) should reach Tier 2"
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
        name: "Complete",
        bio: "Real engineer",
        defaultProfileImage: false,
        text: "Some other claim to evaluate.",
      }),
    ]);
    assert(reqWithFlags.input.includes("default_avatar"), "default_avatar flag must appear for default avatar posts");
    assert(reqWithFlags.input.includes("no_bio"), "no_bio flag must appear when bio is empty");
    assert(reqWithFlags.input.includes("numeric_handle"), "numeric_handle flag must appear for 5+ trailing digit handles");
    const lines = reqWithFlags.input.split("\n");
    const p0Header = lines.find((l) => l.startsWith("[P0]")) || "";
    const p1Header = lines.find((l) => l.startsWith("[P1]")) || "";
    assert(p0Header.includes("default_avatar") && p0Header.includes("no_bio") && p0Header.includes("numeric_handle"));
    assert(!p1Header.includes("default_avatar") && !p1Header.includes("no_bio") && !p1Header.includes("numeric_handle"));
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

  console.log("ALL FOR YOU QUALITY FILTER TESTS PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
