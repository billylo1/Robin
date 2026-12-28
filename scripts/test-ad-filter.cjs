#!/usr/bin/env node
/**
 * Unit tests for 3-layer Ad / Promoted Post filtering in Robin filter-core.js & filter-core.css.
 * Validates:
 * 1. Layer 1 GraphQL pruning & ID capture via fetch and XMLHttpRequest (Home, TweetDetail, Search, UserTweets)
 * 2. Layer 2 DOM & React Fiber ad detection across modern X ad formats + localized labels
 * 3. False-positive guards (organic video placementTracking inside article, "Ad"/"Promoted" in text/username,
 *    user's own quick_promote_web link, paid partnerships, focal status bypass)
 * 4. Lifecycle & integration (cell recycling, reveal-slop exclusion, isArticleHidden via trackViewedPosts)
 * 5. Layer 3 CSS rules present and synced across iOS and Android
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
    get firstElementChild() {
      const ch = elem.children;
      return ch.length ? ch[0] : null;
    },
    get childElementCount() {
      return elem.children.length;
    },
    get parentElement() {
      return parentElement;
    },
    set parentElement(p) {
      parentElement = p;
    },
    get previousElementSibling() {
      if (!parentElement) return null;
      const ch = parentElement.children;
      const idx = ch.indexOf(elem);
      return idx > 0 ? ch[idx - 1] : null;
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
    getElementsByTagName(tag) {
      const upper = String(tag || "").toUpperCase();
      const out = [];
      function walk(node) {
        for (const c of node.children || []) {
          if (upper === "*" || c.tagName === upper) out.push(c);
          walk(c);
        }
      }
      walk(elem);
      return out;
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
    click() {},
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

function splitDescendantSelector(sel) {
  const tokens = [];
  let cur = "";
  let bracketDepth = 0;
  let quote = "";
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "[") bracketDepth++;
    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
    if (bracketDepth === 0 && /\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function splitTopLevelCommas(sel) {
  const out = [];
  let cur = "";
  let bracketDepth = 0;
  let quote = "";
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "[") bracketDepth++;
    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
    if (bracketDepth === 0 && ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function matchesSelector(el, sel) {
  return splitTopLevelCommas(sel).some((part) => matchesSingle(el, part));
}

function queryAll(root, selector) {
  const results = [];
  const parts = splitTopLevelCommas(selector);
  function walk(node) {
    for (const child of node.children || []) {
      for (const p of parts) {
        const desc = splitDescendantSelector(p);
        if (desc.length === 2) {
          const [parentSel, childSel] = desc;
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

function createTweetCell(handle, id, text, opts = {}) {
  const cell = createMockElement("div", { "data-testid": "cellInnerDiv" });
  const article = createMockElement("article", { "data-testid": "tweet" });

  // Author header row
  const headerRow = createMockElement("div");
  const userName = createMockElement("div", { "data-testid": "User-Name" });
  const authorSpan = createMockElement("span");
  authorSpan.textContent = opts.displayName || handle;
  const handleSpan = createMockElement("span");
  handleSpan.textContent = `@${handle}`;
  userName.appendChild(authorSpan);
  userName.appendChild(handleSpan);
  const link = createMockElement("a", { href: `/${handle}/status/${id}` });
  const time = createMockElement("time", {
    datetime: opts.datetime || "2026-12-01T12:00:00.000Z",
  });
  link.appendChild(time);
  userName.appendChild(link);
  headerRow.appendChild(userName);

  const rightCluster = createMockElement("div");
  if (opts.rightBadge) {
    rightCluster.appendChild(opts.rightBadge);
  }
  if (!opts.noCaret) {
    const caret = createMockElement("button", {
      "data-testid": "caret",
      "aria-label": "More",
    });
    rightCluster.appendChild(caret);
  }
  headerRow.appendChild(rightCluster);
  article.appendChild(headerRow);

  const textDiv = createMockElement("div", { "data-testid": "tweetText", lang: "en" });
  textDiv.textContent = text;
  article.appendChild(textDiv);

  if (opts.wrapInPlacementTracking) {
    const pt = createMockElement("div", { "data-testid": "placementTracking" });
    pt.appendChild(article);
    cell.appendChild(pt);
  } else {
    cell.appendChild(article);
  }

  return { cell, article, headerRow, rightCluster, textDiv };
}

function createSandbox(settings, pathname = "/home") {
  const htmlEl = createMockElement("html");
  const headEl = createMockElement("head");
  const bodyEl = createMockElement("body");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const aiBatches = [];
  const qualityStatuses = [];
  const bootEvents = [];
  const fetchQueue = [];
  const localMap = new Map();
  const sessionMap = new Map();
  let mutationCb = null;

  class ProtoMockXHR {
    constructor() {
      this._readyState = 0;
      this._responseType = "";
      this._rawText = "";
      this._rawJson = null;
      this._listeners = {};
    }
    get readyState() {
      return this._readyState;
    }
    get responseType() {
      return this._responseType;
    }
    set responseType(v) {
      this._responseType = v;
    }
    get responseText() {
      return this._rawText;
    }
    get response() {
      return this._responseType === "json" ? this._rawJson : this._rawText;
    }
    open(method, url) {
      this._url = url;
    }
    send() {}
    addEventListener(evt, cb) {
      this._listeners[evt] = this._listeners[evt] || [];
      this._listeners[evt].push(cb);
    }
    emitLoad(rawPayload) {
      this._readyState = 4;
      if (this._responseType === "json") {
        this._rawJson =
          typeof rawPayload === "string" ? JSON.parse(rawPayload) : rawPayload;
      } else {
        this._rawText =
          typeof rawPayload === "string" ? rawPayload : JSON.stringify(rawPayload);
      }
      for (const cb of this._listeners.load || []) cb();
    }
  }

  const document = {
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    readyState: "complete",
    createElement: (t) => createMockElement(t),
    getElementById: (id) => htmlEl.querySelector(`#${id}`),
    querySelector: (s) => htmlEl.querySelector(s),
    querySelectorAll: (s) => htmlEl.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {},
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
      pushState(_s, _t, u) {
        if (u) {
          const parsed = new URL(String(u), "https://x.com");
          windowObj.location.pathname = parsed.pathname;
          windowObj.location.href = parsed.href;
        }
      },
      replaceState(_s, _t, u) {
        if (u) {
          const parsed = new URL(String(u), "https://x.com");
          windowObj.location.pathname = parsed.pathname;
          windowObj.location.href = parsed.href;
        }
      },
    },
    navigator: { userAgent: "" },
    localStorage: {
      getItem: (k) => (localMap.has(String(k)) ? localMap.get(String(k)) : null),
      setItem: (k, v) => localMap.set(String(k), String(v)),
      removeItem: (k) => localMap.delete(String(k)),
    },
    sessionStorage: {
      getItem: (k) => (sessionMap.has(String(k)) ? sessionMap.get(String(k)) : null),
      setItem: (k, v) => sessionMap.set(String(k), String(v)),
      removeItem: (k) => sessionMap.delete(String(k)),
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible", position: "static" }),
    __ROBIN_SETTINGS__: settings,
    XMLHttpRequest: ProtoMockXHR,
    fetch(url) {
      return new Promise((resolve) => {
        fetchQueue.push({ url, resolve });
      });
    },
    webkit: {
      messageHandlers: {
        mtBoot: { postMessage: (n) => bootEvents.push(n) },
        robinFeedFilter: { postMessage: (p) => aiBatches.push(p) },
        robinFeedQualityStatus: { postMessage: (p) => qualityStatuses.push(p) },
      },
    },
    MutationObserver: class {
      constructor(cb) {
        mutationCb = cb;
      }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb) => cb(),
    setTimeout: (cb, ms) => {
      if (ms <= 20) cb();
      return 1;
    },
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

  function triggerMutation(target) {
    if (mutationCb) {
      mutationCb([{ type: "childList", addedNodes: [target], target }]);
    }
  }

  function makeFetchResponse(obj) {
    const raw = JSON.stringify(obj);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => "application/json" },
      text: async () => raw,
      json: async () => JSON.parse(raw),
      clone() {
        return makeFetchResponse(obj);
      },
    };
  }

  return {
    windowObj,
    htmlEl,
    headEl,
    bodyEl,
    aiBatches,
    qualityStatuses,
    localMap,
    fetchQueue,
    makeFetchResponse,
    triggerMutation,
  };
}

function makeTweetEntry({ entryId, id, handle = "someone", name = "Organic User", text = "Post text", promotedMeta = false, tweetPromoted = false, tweetDisplayType = null, itemType = null, clientEventComponent = null, injectionType = null }) {
  const result = {
    __typename: "Tweet",
    rest_id: id,
    ...(tweetPromoted ? { promotedMetadata: { impressionId: "tw-imp" } } : {}),
    core: {
      user_results: {
        result: {
          core: { screen_name: handle, name },
          legacy: { screen_name: handle, name, following: false },
        },
      },
    },
    legacy: {
      full_text: text,
      entities: { hashtags: [], urls: [] },
    },
  };
  const itemContent = {
    ...(promotedMeta ? { promotedMetadata: { impressionId: "ic-imp" } } : {}),
    ...(tweetDisplayType ? { tweetDisplayType } : {}),
    ...(itemType ? { itemType } : {}),
    tweet_results: { result },
  };
  return {
    entryId: entryId || `tweet-${id}`,
    content: {
      ...(clientEventComponent || injectionType
        ? {
            clientEventInfo: {
              ...(clientEventComponent ? { component: clientEventComponent } : {}),
              ...(injectionType ? { details: { timelinesDetails: { injectionType } } } : {}),
            },
          }
        : {}),
      itemContent,
    },
  };
}

async function runTests() {
  // -------------------------------------------------------------------------
  // 1. Layer 1: GraphQL fetch pruning across endpoints & ad formats
  // -------------------------------------------------------------------------
  {
    const env = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      hidePromoted: true,
      forYouQualityFilter: "ai",
    });

    // 1a. HomeTimeline: keeps organic + cursor, prunes promotedMetadata, entryId promoted-tweet-*, and tweetDisplayType="Promoted"
    const p1 = env.windowObj.fetch("https://x.com/i/api/graphql/xyz/HomeTimeline?variables=%7B%7D");
    const homePayload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                type: "TimelineAddEntries",
                entries: [
                  makeTweetEntry({ id: "101", handle: "organic1", text: "Organic hello world" }),
                  makeTweetEntry({ entryId: "promoted-tweet-201", id: "201", handle: "ad1", text: "Buy widget", promotedMeta: true }),
                  makeTweetEntry({ entryId: "tweet-202", id: "202", handle: "ad2", text: "No entryId prefix", tweetDisplayType: "Promoted" }),
                  makeTweetEntry({ entryId: "tweet-203", id: "203", handle: "ad3", text: "Client event ad", clientEventComponent: "promoted_tweet" }),
                  { entryId: "cursor-bottom-1", content: { cursorType: "Bottom", value: "CURSOR_VAL" } },
                ],
              },
            ],
          },
        },
      },
    };
    env.fetchQueue[0].resolve(env.makeFetchResponse(homePayload));
    const res1 = await p1;
    const json1 = await res1.json();
    const entries1 = json1.data.home.home_timeline_urt.instructions[0].entries;
    assert.strictEqual(entries1.length, 2, "HomeTimeline must prune all 3 ads and keep organic + cursor");
    assert.strictEqual(entries1[0].entryId, "tweet-101");
    assert.strictEqual(entries1[1].entryId, "cursor-bottom-1");

    // Promoted tweets must NOT be sent to AI quality batches
    const sentIds = env.aiBatches.flatMap((b) => b.posts.map((p) => p.id));
    assert(sentIds.includes("101"), "Organic tweet should still be classified by quality filter");
    assert(!sentIds.includes("201") && !sentIds.includes("202") && !sentIds.includes("203"), "Promoted ads must never be sent to AI quality filter");

    // Layer 1 also cached IDs 201, 202, 203 for DOM fallback even if rendered without DOM ad badges
    const cell202 = createTweetCell("ad2", "202", "Rendered without DOM badge");
    env.bodyEl.appendChild(cell202.cell);
    env.triggerMutation(cell202.cell);
    assert.strictEqual(cell202.cell.getAttribute("data-mt-ad-hide"), "1", "Cached GraphQL promoted ID must hide DOM cell even without DOM badges");

    // 1b. HomeLatestTimeline (Following): prunes ads too
    const p2 = env.windowObj.fetch("https://x.com/i/api/graphql/xyz/HomeLatestTimeline?variables=%7B%7D");
    env.fetchQueue[1].resolve(
      env.makeFetchResponse({
        data: {
          home: {
            home_timeline_urt: {
              instructions: [
                {
                  type: "TimelineAddEntries",
                  entries: [
                    makeTweetEntry({ id: "102", handle: "friend", text: "Friend post" }),
                    makeTweetEntry({ entryId: "promotedTweet-204", id: "204", handle: "sponsor", text: "Ad in following" }),
                  ],
                },
              ],
            },
          },
        },
      })
    );
    const json2 = await (await p2).json();
    assert.strictEqual(json2.data.home.home_timeline_urt.instructions[0].entries.length, 1);
    assert.strictEqual(json2.data.home.home_timeline_urt.instructions[0].entries[0].entryId, "tweet-102");

    // 1c. TweetDetail: partial module keeps organic reply and drops promoted reply; all-ad module drops whole module entry
    const p3 = env.windowObj.fetch("https://x.com/i/api/graphql/xyz/TweetDetail?variables=%7B%7D");
    env.fetchQueue[2].resolve(
      env.makeFetchResponse({
        data: {
          threaded_conversation_with_injections_v2: {
            instructions: [
              {
                type: "TimelineAddEntries",
                entries: [
                  {
                    entryId: "conversationthread-1",
                    content: {
                      items: [
                        { entryId: "tweet-301", item: makeTweetEntry({ id: "301", handle: "reply_ok", text: "Nice post" }).content },
                        { entryId: "promoted-tweet-302", item: makeTweetEntry({ id: "302", handle: "reply_ad", text: "Reply ad", promotedMeta: true }).content },
                      ],
                    },
                  },
                  {
                    entryId: "conversationthread-ad-only",
                    content: {
                      items: [
                        { entryId: "promoted-tweet-303", item: makeTweetEntry({ id: "303", handle: "reply_ad2", text: "Only ad", promotedMeta: true }).content },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        },
      })
    );
    const json3 = await (await p3).json();
    const tdEntries = json3.data.threaded_conversation_with_injections_v2.instructions[0].entries;
    assert.strictEqual(tdEntries.length, 1, "All-ad module entry must be removed from TweetDetail");
    assert.strictEqual(tdEntries[0].content.items.length, 1, "Promoted item inside mixed module must be pruned");
    assert.strictEqual(tdEntries[0].content.items[0].entryId, "tweet-301");

    // 1d. SearchTimeline & UserTweets & TimelineAddEntry single-entry instruction
    const p4 = env.windowObj.fetch("https://x.com/i/api/graphql/xyz/SearchTimeline?variables=%7B%7D");
    env.fetchQueue[3].resolve(
      env.makeFetchResponse({
        data: {
          search_by_raw_query: {
            search_timeline: {
              timeline: {
                instructions: [
                  {
                    type: "TimelineAddEntries",
                    entries: [
                      makeTweetEntry({ id: "401", handle: "search_ok", text: "Search hit" }),
                      makeTweetEntry({ id: "402", handle: "search_ad", text: "Search ad", tweetPromoted: true }),
                    ],
                  },
                  {
                    type: "TimelineAddEntry",
                    entry: makeTweetEntry({ id: "403", handle: "single_ad", text: "Single add ad", injectionType: "Promoted" }),
                  },
                ],
              },
            },
          },
        },
      })
    );
    const json4 = await (await p4).json();
    assert.strictEqual(json4.data.search_by_raw_query.search_timeline.timeline.instructions.length, 1);
    assert.strictEqual(json4.data.search_by_raw_query.search_timeline.timeline.instructions[0].entries.length, 1);
  }

  // 1e. hidePromoted: false preserves GraphQL entries untouched
  {
    const env = createSandbox({ hidePromoted: false });
    const p = env.windowObj.fetch("https://x.com/i/api/graphql/xyz/HomeTimeline?variables=%7B%7D");
    env.fetchQueue[0].resolve(
      env.makeFetchResponse({
        data: {
          home: {
            home_timeline_urt: {
              instructions: [
                {
                  type: "TimelineAddEntries",
                  entries: [
                    makeTweetEntry({ id: "501", handle: "ad", text: "Ad", promotedMeta: true }),
                  ],
                },
              ],
            },
          },
        },
      })
    );
    const json = await (await p).json();
    assert.strictEqual(json.data.home.home_timeline_urt.instructions[0].entries.length, 1, "hidePromoted: false must NOT prune GraphQL entries");
  }

  // -------------------------------------------------------------------------
  // 2. Layer 1: XMLHttpRequest pruning (responseText + responseType="json")
  // -------------------------------------------------------------------------
  {
    const env = createSandbox({ hidePromoted: true });
    const xhrText = new env.windowObj.XMLHttpRequest();
    let seenInLoad = "";
    xhrText.addEventListener("load", () => {
      seenInLoad = xhrText.responseText;
    });
    xhrText.open("POST", "https://x.com/i/api/graphql/xyz/UserTweets");
    xhrText.send();
    xhrText.emitLoad({
      data: {
        user: {
          result: {
            timeline_v2: {
              timeline: {
                instructions: [
                  {
                    type: "TimelineAddEntries",
                    entries: [
                      makeTweetEntry({ id: "601", handle: "user_ok", text: "Organic user tweet" }),
                      makeTweetEntry({ entryId: "promoted-tweet-602", id: "602", handle: "user_ad", text: "Profile ad", promotedMeta: true }),
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    });
    const parsedXhr = JSON.parse(seenInLoad);
    assert.strictEqual(parsedXhr.data.user.result.timeline_v2.timeline.instructions[0].entries.length, 1, "XHR responseText must be pruned");
    assert.strictEqual(JSON.parse(xhrText.response).data.user.result.timeline_v2.timeline.instructions[0].entries.length, 1, "XHR response must also be pruned");

    // responseType = "json"
    const xhrJson = new env.windowObj.XMLHttpRequest();
    xhrJson.responseType = "json";
    xhrJson.open("GET", "https://x.com/i/api/graphql/xyz/HomeTimeline");
    xhrJson.send();
    xhrJson.emitLoad({
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                type: "TimelineAddEntries",
                entries: [
                  makeTweetEntry({ id: "603", handle: "ok", text: "Normal" }),
                  makeTweetEntry({ id: "604", handle: "ad", text: "JSON ad", itemType: "TimelinePromotedTweet" }),
                ],
              },
            ],
          },
        },
      },
    });
    assert.strictEqual(xhrJson.response.data.home.home_timeline_urt.instructions[0].entries.length, 1, "XHR responseType=json must be pruned");
  }

  // -------------------------------------------------------------------------
  // 3. Layer 2: DOM & React Fiber ad classification + False-Positive Guards
  // -------------------------------------------------------------------------
  {
    const env = createSandbox({
      forceFollowing: false,
      hideForYouTab: false,
      preferLatest: false,
      hidePromoted: true,
      forYouQualityFilter: "ai",
    });

    // 3a. placementTracking wrapper
    const adPlacement = createTweetCell("brand1", "701", "Shop now", { wrapInPlacementTracking: true });
    env.bodyEl.appendChild(adPlacement.cell);

    // 3b. Impression pixel
    const adPixel = createTweetCell("brand2", "702", "Try our SaaS");
    adPixel.cell.appendChild(createMockElement("div", { "data-testid": "702-impression-pixel" }));
    env.bodyEl.appendChild(adPixel.cell);

    // 3c. Top-right single-span "Ad" badge adjacent to caret
    const adBadge = createMockElement("div");
    const adBadgeSpan = createMockElement("span");
    adBadgeSpan.textContent = "Ad";
    adBadge.appendChild(adBadgeSpan);
    const adTopRight = createTweetCell("brand3", "703", "Cloud hosting", { rightBadge: adBadge });
    env.bodyEl.appendChild(adTopRight.cell);

    // 3d. Split-letter obfuscated "Ad" badge + zero-width char
    const splitBadge = createMockElement("div");
    const spA = createMockElement("span");
    spA.textContent = "A\u200B";
    const spD = createMockElement("span");
    spD.textContent = "d";
    splitBadge.appendChild(spA);
    splitBadge.appendChild(spD);
    const adSplit = createTweetCell("brand4", "704", "Obfuscated badge", { rightBadge: splitBadge });
    env.bodyEl.appendChild(adSplit.cell);

    // 3e. Localized top-right badge ("プロモーション", "広告", "Sponsorisé")
    for (const [idx, label] of ["プロモーション", "広告", "Sponsorisé"].entries()) {
      const b = createMockElement("span");
      b.textContent = label;
      const c = createTweetCell(`intl${idx}`, String(705 + idx), "Localized ad", { rightBadge: b });
      env.bodyEl.appendChild(c.cell);
      c._expectAd = true;
      env[`_intl${idx}`] = c.cell;
    }

    // 3f. Newer X disclosure link directly preceding button > svg > use[href="#icon-more-dots-hor"]
    const adMoreDots = createTweetCell("brand5", "708", "Newer more-dots ad", { noCaret: true });
    const discLink = createMockElement("a", { href: "/brand5" });
    discLink.textContent = "Ad";
    const moreBtn = createMockElement("button");
    const moreSvg = createMockElement("svg");
    const moreUse = createMockElement("use", { href: "#icon-more-dots-hor" });
    moreSvg.appendChild(moreUse);
    moreBtn.appendChild(moreSvg);
    adMoreDots.rightCluster.appendChild(discLink);
    adMoreDots.rightCluster.appendChild(moreBtn);
    env.bodyEl.appendChild(adMoreDots.cell);

    // 3g. Footer "Promoted by Acme" disclosure inside article
    const adFooter = createTweetCell("brand6", "709", "Great coffee");
    const footerRow = createMockElement("div");
    const footerSpan = createMockElement("span");
    footerSpan.textContent = "Promoted by Acme";
    footerRow.appendChild(footerSpan);
    adFooter.article.appendChild(footerRow);
    env.bodyEl.appendChild(adFooter.cell);

    // 3h. Promoted SVG path
    const adSvg = createTweetCell("brand7", "710", "Icon ad");
    const svgEl = createMockElement("svg");
    const svgPath = createMockElement("path", {
      d: "M19.498 3h-15c-1.381 0-2.5 1.12-2.5 2.5v13c0 1.38 1.119 2.5 2.5 2.5h15c1.381 0 2.5-1.12 2.5-2.5v-13c0-1.38-1.119-2.5-2.5-2.5z",
    });
    svgEl.appendChild(svgPath);
    adSvg.article.appendChild(svgEl);
    env.bodyEl.appendChild(adSvg.cell);

    // 3i. icon-promoted-square-fill
    const adSquareIcon = createTweetCell("brand8", "711", "Square icon ad");
    const sqSvg = createMockElement("svg", { "data-icon": "icon-promoted-square-fill" });
    adSquareIcon.article.appendChild(sqSvg);
    env.bodyEl.appendChild(adSquareIcon.cell);

    // 3j. Boosted disclosure (icon-rocket in article header button/span)
    const adBoosted = createTweetCell("brand9", "712", "Boosted post");
    const boostBtn = createMockElement("button");
    const boostIcon = createMockElement("svg", { "data-icon": "icon-rocket" });
    boostBtn.appendChild(boostIcon);
    adBoosted.article.appendChild(boostBtn);
    env.bodyEl.appendChild(adBoosted.cell);

    // 3k. Non-article "Promoted Post" cell
    const nonArticleCell = createMockElement("div", { "data-testid": "cellInnerDiv" });
    const h2 = createMockElement("h2");
    h2.textContent = "Promoted Post";
    nonArticleCell.appendChild(h2);
    env.bodyEl.appendChild(nonArticleCell);

    // 3l. React Fiber fallback
    const adFiber = createTweetCell("brand10", "713", "Stealth DOM ad");
    adFiber.article.__reactFiber$test123 = {
      memoizedProps: { promotion: { type: "promoted" } },
      return: null,
    };
    env.bodyEl.appendChild(adFiber.cell);

    // --- FALSE-POSITIVE GUARDS ---
    // 3m. Organic video tweet with placementTracking *inside* <article>
    const organicVideo = createTweetCell("videomaker", "801", "Look at this cool video");
    const videoPlayerPt = createMockElement("div", { "data-testid": "placementTracking" });
    const videoTag = createMockElement("video");
    videoPlayerPt.appendChild(videoTag);
    organicVideo.article.appendChild(videoPlayerPt);
    env.bodyEl.appendChild(organicVideo.cell);

    // 3n. Organic tweet mentioning "Ad" / "Promoted" in text AND author named "Promoted"
    const organicWordAd = createTweetCell("promoted_news", "802", "Ad agencies promoted this campaign", {
      displayName: "Promoted",
    });
    env.bodyEl.appendChild(organicWordAd.cell);

    // 3o. User's own tweet with quick_promote_web button
    const ownTweet = createTweetCell("billylo", "803", "My own post");
    const promoteBtn = createMockElement("a", { href: "/i/quick_promote_web/intent/803" });
    promoteBtn.textContent = "Promote";
    ownTweet.article.appendChild(promoteBtn);
    env.bodyEl.appendChild(ownTweet.cell);

    // 3p. Organic creator paid partnership disclosure (must NOT be hidden as ad)
    const paidPartnership = createTweetCell("creator", "804", "Sponsored review in partnership with X");
    const ppLink = createMockElement("a", {
      href: "https://help.x.com/en/rules-and-policies/paid-partnerships-policy",
    });
    const ppIcon = createMockElement("svg", { "data-icon": "icon-promoted-square-fill" });
    ppLink.appendChild(ppIcon);
    paidPartnership.article.appendChild(ppLink);
    env.bodyEl.appendChild(paidPartnership.cell);

    // Trigger full pass
    env.windowObj.__ROBIN_ON_SETTINGS__();

    assert.strictEqual(adPlacement.cell.getAttribute("data-mt-ad-hide"), "1", "placementTracking wrapper ad must hide");
    assert.strictEqual(adPixel.cell.getAttribute("data-mt-ad-hide"), "1", "impression-pixel ad must hide");
    assert.strictEqual(adTopRight.cell.getAttribute("data-mt-ad-hide"), "1", "top-right Ad badge must hide");
    assert.strictEqual(adSplit.cell.getAttribute("data-mt-ad-hide"), "1", "split/zero-width Ad badge must hide");
    assert.strictEqual(env._intl0.getAttribute("data-mt-ad-hide"), "1", "Japanese プロモーション ad must hide");
    assert.strictEqual(env._intl1.getAttribute("data-mt-ad-hide"), "1", "Japanese 広告 ad must hide");
    assert.strictEqual(env._intl2.getAttribute("data-mt-ad-hide"), "1", "French Sponsorisé ad must hide");
    assert.strictEqual(adMoreDots.cell.getAttribute("data-mt-ad-hide"), "1", "a[href]+button more-dots ad must hide");
    assert.strictEqual(adFooter.cell.getAttribute("data-mt-ad-hide"), "1", "Promoted by footer ad must hide");
    assert.strictEqual(adSvg.cell.getAttribute("data-mt-ad-hide"), "1", "Promoted SVG path ad must hide");
    assert.strictEqual(adSquareIcon.cell.getAttribute("data-mt-ad-hide"), "1", "icon-promoted-square-fill ad must hide");
    assert.strictEqual(adBoosted.cell.getAttribute("data-mt-ad-hide"), "1", "Boosted icon-rocket ad must hide");
    assert.strictEqual(nonArticleCell.getAttribute("data-mt-ad-hide"), "1", "Non-article Promoted Post heading must hide");
    assert.strictEqual(adFiber.cell.getAttribute("data-mt-ad-hide"), "1", "React Fiber promoted ad must hide");

    assert.strictEqual(organicVideo.cell.getAttribute("data-mt-ad-hide"), null, "Organic video with inner placementTracking MUST stay visible");
    assert.strictEqual(organicWordAd.cell.getAttribute("data-mt-ad-hide"), null, "Organic tweet with 'Ad'/'Promoted' in text/name MUST stay visible");
    assert.strictEqual(ownTweet.cell.getAttribute("data-mt-ad-hide"), null, "User's own tweet with quick_promote_web MUST stay visible");
    assert.strictEqual(paidPartnership.cell.getAttribute("data-mt-ad-hide"), null, "Paid partnership policy link MUST NOT trigger ad hide");

    // -----------------------------------------------------------------------
    // 4. Reveal-slop exclusion & cell recycling
    // -----------------------------------------------------------------------
    env.windowObj.__ROBIN_SET_REVEAL_SLOP__(true);
    assert.strictEqual(adTopRight.cell.getAttribute("data-mt-ad-hide"), "1", "Reveal slop toggle must NOT reveal ads");
    assert.strictEqual(adTopRight.cell.getAttribute("data-mt-quality-revealed"), null, "Ads must never get data-mt-quality-revealed");

    // Recycle adTopRight into an organic tweet
    adBadge.remove();
    adTopRight.article.querySelector('a[href*="/status/"]').setAttribute("href", "/human/status/901");
    adTopRight.textDiv.textContent = "Recycled into normal human tweet";
    env.triggerMutation(adTopRight.cell);
    assert.strictEqual(adTopRight.cell.getAttribute("data-mt-ad-hide"), null, "Recycled ad cell turned organic must unhide");

    // Recycle adPixel into an empty loading spinner cell (no article)
    while (adPixel.cell.childNodes.length) adPixel.cell.childNodes[0].remove();
    const spinner = createMockElement("div", { role: "progressbar" });
    adPixel.cell.appendChild(spinner);
    env.triggerMutation(adPixel.cell);
    assert.strictEqual(adPixel.cell.getAttribute("data-mt-ad-hide"), null, "Recycled ad cell turned spinner must unhide");

    // Toggling hidePromoted off unhides DOM ads
    env.windowObj.__ROBIN_SETTINGS__ = { ...env.windowObj.__ROBIN_SETTINGS__, hidePromoted: false };
    env.windowObj.__ROBIN_ON_SETTINGS__();
    assert.strictEqual(adFooter.cell.getAttribute("data-mt-ad-hide"), null, "hidePromoted: false must unhide ad cells");
  }

  // -------------------------------------------------------------------------
  // 5. Focal status bypass & isArticleHidden (via trackViewedPosts)
  // -------------------------------------------------------------------------
  {
    const focalEnv = createSandbox({ hidePromoted: true }, "/brand/status/777");
    const focalCell = createTweetCell("brand", "777", "Focused ad permalink", { wrapInPlacementTracking: true });
    focalEnv.bodyEl.appendChild(focalCell.cell);
    focalEnv.windowObj.__ROBIN_ON_SETTINGS__();
    assert.strictEqual(focalCell.cell.getAttribute("data-mt-ad-hide"), null, "Focal status permalink must not be hidden");

    // trackViewedPosts skips hidden ad cell and picks organic video tweet below it
    const homeEnv = createSandbox({
      forceFollowing: true,
      hideForYouTab: true,
      preferLatest: true,
      hidePromoted: true,
    });
    const topAd = createTweetCell("topad", "1001", "Top ad", { wrapInPlacementTracking: true });
    topAd.cell.setMockRect({ top: 100, bottom: 250, left: 0, right: 390, width: 390, height: 150 });
    topAd.article.setMockRect({ top: 100, bottom: 250, left: 0, right: 390, width: 390, height: 150 });

    const topOrganicVideo = createTweetCell("realuser", "1002", "Real video post");
    const innerPt = createMockElement("div", { "data-testid": "placementTracking" });
    topOrganicVideo.article.appendChild(innerPt);
    topOrganicVideo.cell.setMockRect({ top: 260, bottom: 420, left: 0, right: 390, width: 390, height: 160 });
    topOrganicVideo.article.setMockRect({ top: 260, bottom: 420, left: 0, right: 390, width: 390, height: 160 });

    const tabList = createMockElement("div", { "data-testid": "ScrollSnap-List", role: "tablist" });
    const followingTab = createMockElement("div", { role: "tab", "aria-selected": "true", "aria-label": "Following" });
    followingTab.textContent = "Following";
    tabList.appendChild(followingTab);
    homeEnv.bodyEl.appendChild(tabList);

    homeEnv.bodyEl.appendChild(topAd.cell);
    homeEnv.bodyEl.appendChild(topOrganicVideo.cell);

    // Emit HomeLatestTimeline response to lift boot gate and trigger tick -> trackViewedPosts
    const xhr = new homeEnv.windowObj.XMLHttpRequest();
    xhr.open("GET", "https://x.com/i/api/graphql/abc/HomeLatestTimeline?variables=%7B%22enableRanking%22%3Afalse%7D");
    xhr.send();
    xhr.emitLoad({
      data: {
        home: {
          home_timeline_urt: {
            instructions: [{ type: "TimelineAddEntries", entries: [] }],
          },
        },
      },
    });
    // First full pass sets __ROBIN_LATEST_OK__ and reveals boot; second pass runs trackViewedPosts with bootRevealed=true
    homeEnv.windowObj.__ROBIN_ON_SETTINGS__();
    homeEnv.windowObj.__ROBIN_ON_SETTINGS__();
    // Mark boot ready by calling filter-core's boot path via full pass
    assert.strictEqual(topAd.cell.getAttribute("data-mt-ad-hide"), "1", "Top ad hidden on Following");
    assert.strictEqual(topOrganicVideo.cell.getAttribute("data-mt-ad-hide"), null, "Organic video visible on Following");
    assert.strictEqual(
      homeEnv.localMap.get("robin_current_viewed_status_id"),
      "1002",
      "isArticleHidden must skip ad cell and treat organic video tweet (with inner placementTracking) as visible"
    );
  }

  // -------------------------------------------------------------------------
  // 6. Layer 3: CSS rules & iOS/Android parity
  // -------------------------------------------------------------------------
  {
    const iosCss = fs.readFileSync(path.resolve(__dirname, "../ios/Robin/Resources/x-filter/filter-core.css"), "utf8");
    const androidCss = fs.readFileSync(path.resolve(__dirname, "../android/app/src/main/assets/x-filter/filter-core.css"), "utf8");
    const iosJs = fs.readFileSync(path.resolve(__dirname, "../ios/Robin/Resources/x-filter/filter-core.js"), "utf8");
    const androidJs = fs.readFileSync(path.resolve(__dirname, "../android/app/src/main/assets/x-filter/filter-core.js"), "utf8");

    assert.strictEqual(iosCss, androidCss, "iOS and Android filter-core.css must be identical");
    assert.strictEqual(iosJs, androidJs, "iOS and Android filter-core.js must be identical");
    assert(iosCss.includes('[data-testid="cellInnerDiv"][data-mt-ad-hide="1"]'), "CSS must collapse data-mt-ad-hide cells to 1px");
    assert(iosCss.includes('[data-testid="cellInnerDiv"]:has([data-testid="placementTracking"] article)'), "CSS must collapse placementTracking ad cells to 1px");
    assert(iosCss.includes('[data-testid="cellInnerDiv"]:has([data-testid$="-impression-pixel"])'), "CSS must collapse impression-pixel ad cells to 1px");
  }

  console.log("ALL AD FILTER TESTS PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
