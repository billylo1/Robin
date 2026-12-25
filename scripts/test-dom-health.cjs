#!/usr/bin/env node
/**
 * Unit tests for DOM health diagnostics, tab localization, hidden-header tab
 * detection, and localized welcome interstitial recovery in Robin filter-core.js.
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
  let rect = { top: 60, bottom: 100, left: 0, right: 180, width: 180, height: 40 };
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
    set display(v) {
      styleProperties.display = String(v);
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
    if ((el.id || el.getAttribute("id") || "") !== idMatch[1]) return false;
  }
  const classRe = /\.([a-zA-Z0-9_-]+)/g;
  let clsMatch;
  while ((clsMatch = classRe.exec(withoutAttrs)) !== null) {
    if (!el.classList.contains(clsMatch[1])) return false;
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

function splitTopLevelCommas(sel) {
  const out = [];
  let cur = "";
  let depth = 0;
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
    if (ch === "[") depth++;
    else if (ch === "]" && depth > 0) depth--;
    if (depth === 0 && ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function splitDescendantSelector(sel) {
  const tokens = [];
  let cur = "";
  let depth = 0;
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
    if (ch === "[") depth++;
    else if (ch === "]" && depth > 0) depth--;
    if (depth === 0 && /\s/.test(ch)) {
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

function matchesSelector(el, sel) {
  return splitTopLevelCommas(sel).some((part) => {
    const desc = splitDescendantSelector(part);
    if (desc.length === 2) {
      if (!matchesSingle(el, desc[1])) return false;
      let anc = el.parentElement;
      while (anc) {
        if (matchesSingle(anc, desc[0])) return true;
        anc = anc.parentElement;
      }
      return false;
    }
    return matchesSingle(el, part);
  });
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

function createSandbox(opts = {}) {
  const {
    settings = { forceFollowing: true, preferLatest: false, hidePageHeader: true },
    pathname = "/home",
    hidden = false,
    online = true,
    readyState = "complete",
  } = opts;

  const htmlEl = createMockElement("html", { lang: "en" });
  const headEl = createMockElement("head");
  const bodyEl = createMockElement("body");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const sentryEvents = [];
  const retryEvents = [];
  const bootEvents = [];
  const docListeners = {};
  let mutationCb = null;

  let fakeNow = 1_700_000_000_000;
  let nextTimerId = 1;
  const timers = new Map();

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(fakeNow);
      else super(...args);
    }
    static now() {
      return fakeNow;
    }
  }

  function scheduleTimer(cb, ms, isInterval) {
    const id = nextTimerId++;
    const delay = Math.max(0, Number(ms) || 0);
    timers.set(id, { id, fireAt: fakeNow + delay, delay, isInterval, cb });
    return id;
  }

  function advanceBy(ms) {
    const target = fakeNow + ms;
    let safety = 0;
    while (safety++ < 500) {
      let next = null;
      for (const t of timers.values()) {
        if (t.fireAt <= target && (!next || t.fireAt < next.fireAt)) {
          next = t;
        }
      }
      if (!next) break;
      fakeNow = next.fireAt;
      if (next.isInterval) {
        next.fireAt = fakeNow + Math.max(1, next.delay);
      } else {
        timers.delete(next.id);
      }
      if (typeof next.cb === "function") next.cb();
    }
    fakeNow = target;
  }

  const document = {
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    hidden,
    readyState,
    createElement: (t) => createMockElement(t),
    getElementById: (id) => htmlEl.querySelector(`#${id}`),
    querySelector: (s) => htmlEl.querySelector(s),
    querySelectorAll: (s) => htmlEl.querySelectorAll(s),
    addEventListener(type, cb) {
      (docListeners[type] = docListeners[type] || []).push(cb);
    },
    removeEventListener() {},
  };

  const windowObj = {
    Date: FakeDate,
    document,
    location: {
      pathname,
      href: `https://x.com${pathname}`,
      search: "",
      hash: "",
    },
    history: { pushState() {}, replaceState() {} },
    navigator: { userAgent: "", onLine: online },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    XMLHttpRequest: (function () {
      function MockXHR() {
        this._listeners = {};
        this.readyState = 0;
        this.status = 0;
        this.responseType = "";
        this._responseText = "";
      }
      Object.defineProperty(MockXHR.prototype, "responseText", {
        configurable: true,
        get: function () { return this._responseText; },
        set: function (v) { this._responseText = v; },
      });
      Object.defineProperty(MockXHR.prototype, "response", {
        configurable: true,
        get: function () { return this._responseText; },
      });
      MockXHR.prototype.open = function () {};
      MockXHR.prototype.send = function () {};
      MockXHR.prototype.addEventListener = function (type, cb) {
        (this._listeners[type] = this._listeners[type] || []).push(cb);
      };
      MockXHR.prototype._fireLoad = function () {
        for (const cb of this._listeners.load || []) cb();
      };
      return MockXHR;
    })(),
    getComputedStyle: () => ({ display: "block", visibility: "visible", position: "static" }),
    __ROBIN_SETTINGS__: settings,
    RobinSentry: {
      postMessage: (json) => sentryEvents.push(JSON.parse(json)),
    },
    webkit: {
      messageHandlers: {
        mtBoot: { postMessage: (n) => bootEvents.push(n) },
        mtRetry: { postMessage: (n) => retryEvents.push(n) },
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
    setTimeout: (cb, ms) => scheduleTimer(cb, ms, false),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (cb, ms) => scheduleTimer(cb, ms, true),
    clearInterval: (id) => timers.delete(id),
    addEventListener() {},
    removeEventListener() {},
    scrollY: 0,
    innerHeight: 800,
    innerWidth: 390,
    performance: { now: () => fakeNow },
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.globalThis = windowObj;

  const src = fs.readFileSync(
    path.resolve(__dirname, "../android/app/src/main/assets/x-filter/filter-core.js"),
    "utf8"
  );
  vm.runInNewContext(src, windowObj);

  function triggerMutation(target) {
    if (mutationCb) mutationCb([{ type: "childList", addedNodes: [target], target }]);
  }

  function fireVisibilityChange(isHidden) {
    document.hidden = isHidden;
    for (const cb of docListeners.visibilitychange || []) cb();
  }

  return {
    windowObj,
    htmlEl,
    bodyEl,
    document,
    sentryEvents,
    retryEvents,
    bootEvents,
    triggerMutation,
    advanceBy,
    fireVisibilityChange,
  };
}

function addTabs(parent, forYouLabel, followingLabel, rect = null) {
  const tablist = createMockElement("div", {
    "data-testid": "ScrollSnap-List",
    role: "tablist",
  });
  const forYou = createMockElement("div", { role: "tab", "aria-selected": "false" });
  forYou.textContent = forYouLabel;
  const following = createMockElement("div", { role: "tab", "aria-selected": "true" });
  following.textContent = followingLabel;
  if (rect) {
    forYou.setMockRect(rect);
    following.setMockRect(rect);
  }
  tablist.appendChild(forYou);
  tablist.appendChild(following);
  parent.appendChild(tablist);
  return tablist;
}

function addTweet(parent, text = "Hello") {
  const cell = createMockElement("div", { "data-testid": "cellInnerDiv" });
  const article = createMockElement("article", { "data-testid": "tweet" });
  const t = createMockElement("div", { "data-testid": "tweetText" });
  t.textContent = text;
  article.appendChild(t);
  cell.appendChild(article);
  parent.appendChild(cell);
  return cell;
}

function runTests() {
  // 1. iOS and Android filter-core.js parity
  const iosPath = path.resolve(__dirname, "../ios/Robin/Resources/x-filter/filter-core.js");
  const androidPath = path.resolve(
    __dirname,
    "../android/app/src/main/assets/x-filter/filter-core.js"
  );
  assert.strictEqual(
    fs.readFileSync(iosPath, "utf8"),
    fs.readFileSync(androidPath, "utf8"),
    "iOS and Android filter-core.js must be identical"
  );

  // 2. Tabs hidden by Robin's own mt-hide-page-header (height=0) must NOT report home_tabs_missing
  {
    const sb = createSandbox({
      settings: { forceFollowing: true, preferLatest: false, hidePageHeader: true },
    });
    sb.htmlEl.classList.add("mt-hide-page-header");
    sb.htmlEl.removeAttribute("data-mt-defer-feed-chrome");
    addTabs(sb.bodyEl, "For you", "Following", {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
      width: 0,
      height: 0,
    });
    addTweet(sb.bodyEl, "Loaded tweet");
    sb.advanceBy(15000);
    const tabsMissing = sb.sentryEvents.filter((e) => e.extra.tag === "home_tabs_missing");
    assert.strictEqual(
      tabsMissing.length,
      0,
      "mt-hide-page-header hiding tabs must not trigger home_tabs_missing"
    );
  }

  // 3. Localized pt_BR and zh_CN tabs are recognized (no home_tabs_missing)
  for (const [fy, fl] of [
    ["Para você", "Seguindo"],
    ["为你推荐", "正在关注"],
  ]) {
    const sb = createSandbox({
      settings: { forceFollowing: true, preferLatest: false, hidePageHeader: false },
    });
    addTabs(sb.bodyEl, fy, fl);
    addTweet(sb.bodyEl, "Post");
    sb.advanceBy(15000);
    assert.strictEqual(
      sb.sentryEvents.length,
      0,
      `Localized tabs (${fy} / ${fl}) must not trigger DOM warnings`
    );
  }

  // 4. Backgrounded or offline tabs must suppress all home DOM diagnostics
  for (const opts of [{ hidden: true }, { online: false }]) {
    const sb = createSandbox(opts);
    sb.advanceBy(20000);
    assert.strictEqual(
      sb.sentryEvents.length,
      0,
      `No DOM warnings should fire when ${JSON.stringify(opts)}`
    );
  }

  // 5. Auth / onboarding route suppresses compose_missing_button and DOM warnings
  {
    const sb = createSandbox({ pathname: "/i/jf/onboarding/web" });
    sb.windowObj.__ROBIN_OPEN_COMPOSE__();
    sb.advanceBy(15000);
    assert.strictEqual(
      sb.sentryEvents.length,
      0,
      "Auth/onboarding path must suppress compose_missing_button and DOM diagnostics"
    );
  }

  // 6. Localized pt_BR welcome interstitial triggers mtRetry and suppresses empty feed warnings
  {
    const sb = createSandbox({
      settings: { forceFollowing: true, preferLatest: false, hidePageHeader: false },
    });
    addTabs(sb.bodyEl, "Para você", "Seguindo");
    const primary = createMockElement("div", { "data-testid": "primaryColumn" });
    const h = createMockElement("h1");
    h.textContent = "Bem-vindo ao X!";
    const cta = createMockElement("a", { href: "/i/connect_people", role: "link" });
    cta.textContent = "Vamos lá!";
    primary.appendChild(h);
    primary.appendChild(cta);
    sb.bodyEl.appendChild(primary);

    sb.triggerMutation(primary);
    sb.advanceBy(1200);
    assert.strictEqual(sb.retryEvents.length, 1, "pt_BR welcome screen should trigger mtRetry");
    sb.advanceBy(15000);
    assert.strictEqual(
      sb.sentryEvents.length,
      0,
      "pt_BR welcome screen must not fire boot_timeout_empty_feed or timeline_empty_cells"
    );
  }

  // 7. Transient empty state after boot (e.g. tab switch / pull-to-refresh) does not report
  {
    const sb = createSandbox();
    addTabs(sb.bodyEl, "For you", "Following");
    const cell = addTweet(sb.bodyEl, "Initial post");
    sb.triggerMutation(cell);
    sb.advanceBy(4000);
    assert.strictEqual(sb.bootEvents.length, 1, "Boot should reveal with tweet");

    cell.remove();
    sb.advanceBy(2500);
    addTweet(sb.bodyEl, "Refreshed post");
    sb.advanceBy(10000);
    const empty = sb.sentryEvents.filter((e) => e.extra.tag === "timeline_empty_cells");
    assert.strictEqual(empty.length, 0, "Transient 2.5s empty state must not trigger alert");
  }

  // 8. Visible progressbar suppresses boot_timeout_empty_feed and timeline_empty_cells
  {
    const sb = createSandbox();
    addTabs(sb.bodyEl, "For you", "Following");
    const spinner = createMockElement("div", { role: "progressbar" });
    spinner.setMockRect({ top: 200, bottom: 232, left: 180, right: 212, width: 32, height: 32 });
    sb.bodyEl.appendChild(spinner);
    sb.advanceBy(20000);
    assert.strictEqual(
      sb.sentryEvents.length,
      0,
      "Visible progressbar should suppress empty-feed warnings"
    );
  }

  // 9. Sustained genuine empty /home (foreground, online, complete, no spinner/login/welcome) reports once with enriched extras
  {
    const sb = createSandbox();
    addTabs(sb.bodyEl, "For you", "Following");
    sb.advanceBy(20000);
    const bootEvt = sb.sentryEvents.find((e) => e.extra.tag === "boot_timeout_empty_feed");
    const cellEvt = sb.sentryEvents.find((e) => e.extra.tag === "timeline_empty_cells");
    assert.ok(bootEvt, "Sustained empty boot should report boot_timeout_empty_feed");
    assert.ok(cellEvt, "Sustained empty DOM should report timeline_empty_cells");
    assert.strictEqual(bootEvt.extra.tabsFound, true);
    assert.strictEqual(bootEvt.extra.docHidden, false);
    assert.strictEqual(bootEvt.extra.online, true);
    assert.strictEqual(bootEvt.extra.readyState, "complete");
    assert.strictEqual(cellEvt.extra.hasProgressBar, false);
  }

  // 10. Visibility change to hidden resets sustained timer so background time does not trip it
  {
    const sb = createSandbox();
    addTabs(sb.bodyEl, "For you", "Following");
    const cell = addTweet(sb.bodyEl, "Tweet");
    sb.triggerMutation(cell);
    sb.advanceBy(4000);
    cell.remove();
    sb.advanceBy(4000); // 4s empty (< 5s threshold)
    sb.fireVisibilityChange(true);
    sb.advanceBy(10000); // backgrounded
    sb.fireVisibilityChange(false);
    sb.advanceBy(1000); // only 1s empty since returning to foreground
    const empty = sb.sentryEvents.filter((e) => e.extra.tag === "timeline_empty_cells");
    assert.strictEqual(empty.length, 0, "Background time must not count toward sustained empty");
  }

  // 11. x-web Relay HomeLatestTimelineQuery + <article> without data-testid="tweet" reveals boot immediately without 5s timeout or Sentry alerts
  {
    const sb = createSandbox({
      settings: { forceFollowing: true, preferLatest: true, hidePageHeader: true },
    });
    addTabs(sb.bodyEl, "For you", "Following");
    const main = createMockElement("main");
    const art = createMockElement("article");
    const link = createMockElement("a", { href: "/alice/status/999999" });
    link.textContent = "1m";
    art.appendChild(link);
    main.appendChild(art);
    sb.bodyEl.appendChild(main);

    // Simulate XHR completion for x-web's Relay HomeLatestTimelineQuery
    const xhr = new sb.windowObj.XMLHttpRequest();
    xhr.open("POST", "https://x.com/i/api/graphql/npRVtzkWXZcJd8ynGJ61-A/HomeLatestTimelineQuery");
    xhr.send(JSON.stringify({ variables: { enableRanking: false } }));
    xhr.readyState = 4;
    xhr.status = 200;
    xhr._responseText = JSON.stringify({ data: { home: { home_timeline_urt: { instructions: [] } } } });
    xhr._fireLoad();
    sb.triggerMutation(main);
    sb.advanceBy(200);

    assert.strictEqual(sb.windowObj.__ROBIN_HOME_OP__, "HomeLatestTimeline", "HomeLatestTimelineQuery must normalize to HomeLatestTimeline");
    assert.strictEqual(sb.windowObj.__ROBIN_LATEST_OK__, true, "HomeLatestTimelineQuery with enableRanking:false must set __ROBIN_LATEST_OK__");
    assert.strictEqual(sb.bootEvents.length, 1, "x-web <article> + HomeLatestTimelineQuery must reveal boot immediately (<200ms), not wait for 5s timeout");
    assert.strictEqual(sb.htmlEl.getAttribute("data-mt-boot-ready"), "1", "data-mt-boot-ready must be set on reveal");

    // Advance past DOM health window and confirm no false-positive Sentry alerts
    sb.advanceBy(15000);
    assert.strictEqual(sb.sentryEvents.length, 0, "x-web articles must not trigger boot_timeout_empty_feed or timeline_empty_cells");
  }

  // 12. CSS boot gate uses opacity: 0 !important on both iOS and Android to prevent visibility:visible leaks (e.g., active tab indicator bar)
  {
    const iosCss = fs.readFileSync(
      path.join(__dirname, "..", "ios", "Robin", "Resources", "x-filter", "filter-core.css"),
      "utf8"
    );
    const androidCss = fs.readFileSync(
      path.join(__dirname, "..", "android", "app", "src", "main", "assets", "x-filter", "filter-core.css"),
      "utf8"
    );
    assert.strictEqual(iosCss, androidCss, "iOS and Android filter-core.css must stay in sync");
    assert.ok(
      /html\[data-mt-home="1"\]:not\(\[data-mt-boot-ready="1"\]\)\s+body\s*\{[^}]*opacity:\s*0\s*!important/s.test(iosCss),
      "CSS boot gate must set opacity: 0 !important on body so visibility:visible descendants cannot leak"
    );
  }

  console.log("ALL DOM HEALTH TESTS PASSED!");
}

runTests();
