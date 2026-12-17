#!/usr/bin/env node
/**
 * Unit tests for X "Welcome to X!" / "Let's go!" interstitial detection & auto-recovery
 * in Robin filter-core.js.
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
  let onClickHook = null;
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
    setOnClick(fn) {
      onClickHook = fn;
    },
    click() {
      if (onClickHook) onClickHook();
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

function createSandbox(settings = {}, pathname = "/home") {
  const htmlEl = createMockElement("html");
  const headEl = createMockElement("head");
  const bodyEl = createMockElement("body");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const bootEvents = [];
  const retryEvents = [];
  const fetchQueue = [];
  const localMap = new Map();
  const sessionMap = new Map();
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
    timers.set(id, {
      id,
      fireAt: fakeNow + delay,
      delay,
      isInterval,
      cb,
    });
    return id;
  }

  function advanceBy(ms) {
    const target = fakeNow + ms;
    while (true) {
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
    readyState: "complete",
    createElement: (t) => createMockElement(t),
    getElementById: (id) => htmlEl.querySelector(`#${id}`),
    querySelector: (s) => htmlEl.querySelector(s),
    querySelectorAll: (s) => htmlEl.querySelectorAll(s),
    addEventListener() {},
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
    XMLHttpRequest: class {
      get responseText() {
        return "";
      }
      get response() {
        return "";
      }
      open() {}
      send() {}
      addEventListener() {}
    },
    fetch(url) {
      return new Promise((resolve) => {
        fetchQueue.push({ url, resolve });
      });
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
    path.resolve(__dirname, "../ios/Robin/Resources/x-filter/filter-core.js"),
    "utf8"
  );
  vm.runInNewContext(src, windowObj);

  function triggerMutation(target) {
    if (mutationCb) {
      mutationCb([{ type: "childList", addedNodes: [target], target }]);
    }
  }

  function flushPromises() {
    return new Promise((resolve) => setImmediate(resolve));
  }

  return {
    windowObj,
    htmlEl,
    bodyEl,
    bootEvents,
    retryEvents,
    fetchQueue,
    triggerMutation,
    advanceBy,
    flushPromises,
  };
}

function addTweet(parent, text = "Hello world") {
  const cell = createMockElement("div", { "data-testid": "cellInnerDiv" });
  const article = createMockElement("article", { "data-testid": "tweet" });
  const t = createMockElement("div", { "data-testid": "tweetText" });
  t.textContent = text;
  article.appendChild(t);
  cell.appendChild(article);
  parent.appendChild(cell);
  return cell;
}

async function runTests() {
  // 1. Byte-for-byte parity between iOS and Android filter-core.js
  {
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
  }

  // 2. Classic emptyState ("Welcome to X!" + "Let's go!") triggers mtRetry via timer with NO extra DOM mutations
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    const empty = createMockElement("div", { "data-testid": "emptyState" });
    const h = createMockElement("span", { "data-testid": "empty_state_header_text" });
    h.textContent = "Welcome to X!";
    const b = createMockElement("span", { "data-testid": "empty_state_body_text" });
    b.textContent = "This is the best place to see what's happening in your world.";
    const cta = createMockElement("span", { "data-testid": "empty_state_button_text" });
    cta.textContent = "Let's go!";
    empty.appendChild(h);
    empty.appendChild(b);
    empty.appendChild(cta);
    sb.bodyEl.appendChild(empty);

    // Single DOM mutation, then total silence on the static screen
    sb.triggerMutation(empty);
    assert.strictEqual(sb.retryEvents.length, 0, "Should wait ~1s before retrying");
    assert.strictEqual(sb.bootEvents.length, 0, "Must not reveal welcome interstitial");

    sb.advanceBy(1050);
    assert.strictEqual(
      sb.retryEvents.length,
      1,
      "One-shot timer should fire mtRetry with zero further mutations"
    );
    assert.strictEqual(sb.retryEvents[0], sb.windowObj.__ROBIN_BOOT_NONCE__);
    assert.strictEqual(sb.bootEvents.length, 0, "Must keep boot cover up after retry fires");
  }

  // 3. Primary-column "Let’s go!" CTA (smart apostrophe) without emptyState testid or heading tags
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    const primary = createMockElement("div", { "data-testid": "primaryColumn" });
    const card = createMockElement("div");
    const link = createMockElement("a", { href: "/i/connect_people", role: "link" });
    const span = createMockElement("span");
    span.textContent = "Let\u2019s go!";
    link.appendChild(span);
    card.appendChild(link);
    primary.appendChild(card);
    sb.bodyEl.appendChild(primary);

    sb.triggerMutation(primary);
    sb.advanceBy(1050);
    assert.strictEqual(
      sb.retryEvents.length,
      1,
      "Primary-column smart-apostrophe Let’s go! CTA should trigger mtRetry"
    );
  }

  // 4. Welcome heading beyond index 8 (e.g. 10 earlier headings) still triggers mtRetry
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    const primary = createMockElement("div", { "data-testid": "primaryColumn" });
    for (let i = 0; i < 10; i++) {
      const h = createMockElement("h2");
      h.textContent = `Section ${i}`;
      primary.appendChild(h);
    }
    const welcomeH = createMockElement("h1");
    welcomeH.textContent = "Welcome to X!";
    primary.appendChild(welcomeH);
    sb.bodyEl.appendChild(primary);

    sb.triggerMutation(primary);
    sb.advanceBy(1050);
    assert.strictEqual(
      sb.retryEvents.length,
      1,
      "Welcome heading past index 8 should trigger mtRetry"
    );
  }

  // 5. Onboarding [role="dialog"] with "Welcome to X!" + "Let's go!" and 0 tweets triggers mtRetry
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    const dialog = createMockElement("div", { role: "dialog" });
    dialog.textContent = "Welcome to X! Find people and topics to follow. Let's go!";
    sb.bodyEl.appendChild(dialog);

    sb.triggerMutation(dialog);
    sb.advanceBy(1050);
    assert.strictEqual(
      sb.retryEvents.length,
      1,
      "Onboarding dialog over empty /home should trigger mtRetry"
    );
  }

  // 6. False-positive guards
  {
    // 6a. Tweets present -> never trigger even if a "Let's go!" button exists
    const sbTweets = createSandbox({ forceFollowing: true, preferLatest: false });
    addTweet(sbTweets.bodyEl, "Post 1");
    const cta = createMockElement("button");
    cta.textContent = "Let's go!";
    sbTweets.bodyEl.appendChild(cta);
    sbTweets.triggerMutation(sbTweets.bodyEl);
    sbTweets.advanceBy(2000);
    assert.strictEqual(sbTweets.retryEvents.length, 0, "Must not retry when tweets are present");

    // 6b. Login CTA present -> never trigger
    const sbLogin = createSandbox({ forceFollowing: true, preferLatest: false });
    const loginBtn = createMockElement("a", { href: "/i/flow/login", "data-testid": "loginButton" });
    loginBtn.textContent = "Sign in";
    const empty = createMockElement("div", { "data-testid": "emptyState" });
    empty.textContent = "Welcome to X! Let's go!";
    sbLogin.bodyEl.appendChild(loginBtn);
    sbLogin.bodyEl.appendChild(empty);
    sbLogin.triggerMutation(sbLogin.bodyEl);
    sbLogin.advanceBy(2000);
    assert.strictEqual(sbLogin.retryEvents.length, 0, "Must not retry when login CTA is present");

    // 6c. "Let's go" inside excluded chrome [role="tablist"] -> never trigger
    const sbTab = createSandbox({ forceFollowing: true, preferLatest: false });
    const primary = createMockElement("div", { "data-testid": "primaryColumn" });
    const tablist = createMockElement("div", { role: "tablist" });
    const tab = createMockElement("a", { role: "tab" });
    tab.textContent = "Let's go";
    tablist.appendChild(tab);
    primary.appendChild(tablist);
    sbTab.bodyEl.appendChild(primary);
    sbTab.triggerMutation(primary);
    sbTab.advanceBy(2000);
    assert.strictEqual(sbTab.retryEvents.length, 0, "Must ignore Let's go inside tablist");

    // 6d. Non-home path -> never trigger
    const sbNonHome = createSandbox({ forceFollowing: true, preferLatest: false }, "/explore");
    const emptyExplore = createMockElement("div", { "data-testid": "emptyState" });
    emptyExplore.textContent = "Welcome to X! Let's go!";
    sbNonHome.bodyEl.appendChild(emptyExplore);
    sbNonHome.triggerMutation(emptyExplore);
    sbNonHome.advanceBy(2000);
    assert.strictEqual(sbNonHome.retryEvents.length, 0, "Must not retry off /home");

    // 6e. Unrelated dialog -> never trigger
    const sbDialog = createSandbox({ forceFollowing: true, preferLatest: false });
    const dlg = createMockElement("div", { role: "dialog" });
    dlg.textContent = "Keyboard shortcuts — Let's go";
    sbDialog.bodyEl.appendChild(dlg);
    sbDialog.triggerMutation(dlg);
    sbDialog.advanceBy(2000);
    assert.strictEqual(sbDialog.retryEvents.length, 0, "Must not retry on unrelated dialog");

    // 6f. Transient welcome cleared by tweets arriving before 1000ms -> cancel retry
    const sbTransient = createSandbox({ forceFollowing: true, preferLatest: false });
    const emptyT = createMockElement("div", { "data-testid": "emptyState" });
    emptyT.textContent = "Welcome to X! Let's go!";
    sbTransient.bodyEl.appendChild(emptyT);
    sbTransient.triggerMutation(emptyT);
    sbTransient.advanceBy(500);
    emptyT.remove();
    const cell = addTweet(sbTransient.bodyEl, "Timeline hydrated");
    sbTransient.triggerMutation(cell);
    sbTransient.advanceBy(1500);
    assert.strictEqual(
      sbTransient.retryEvents.length,
      0,
      "Transient welcome cleared before 1s must not retry"
    );
  }

  // 7. Slow-load boot-deadline: welcome painted at 4400ms forces retry at BOOT_HARD_MS (5000ms) instead of revealing
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    sb.advanceBy(4400);
    assert.strictEqual(sb.bootEvents.length, 0);

    const empty = createMockElement("div", { "data-testid": "emptyState" });
    empty.textContent = "Welcome to X! Let's go!";
    sb.bodyEl.appendChild(empty);
    sb.triggerMutation(empty);

    // Advance to BOOT_HARD_MS (5000ms) -> 600ms after welcome first appeared (<1000ms)
    sb.advanceBy(600);
    assert.strictEqual(
      sb.retryEvents.length,
      1,
      "BOOT_HARD_MS should force mtRetry immediately when welcome interstitial is up"
    );
    assert.strictEqual(
      sb.bootEvents.length,
      0,
      "Must hold boot cover at BOOT_HARD_MS while welcome retry loads"
    );
  }

  // 8. SPA leave-home -> return-to-home resets welcomeRetrySent so recovery works again
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    const empty1 = createMockElement("div", { "data-testid": "emptyState" });
    empty1.textContent = "Welcome to X! Let's go!";
    sb.bodyEl.appendChild(empty1);
    sb.triggerMutation(empty1);
    sb.advanceBy(1050);
    assert.strictEqual(sb.retryEvents.length, 1);

    // Leave /home to a profile, then return to /home via SPA navigation
    sb.windowObj.history.pushState({}, "", "/elonmusk");
    sb.windowObj.history.pushState({}, "", "/home");

    sb.triggerMutation(empty1);
    sb.advanceBy(1050);
    assert.strictEqual(
      sb.retryEvents.length,
      2,
      "Returning to /home via SPA should reset welcomeRetrySent"
    );
  }

  // 9. window.__ROBIN_REVEAL_BOOT__() sets data-mt-boot-ready="1" without firing mtBoot
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    assert.strictEqual(sb.htmlEl.getAttribute("data-mt-boot-ready"), null);
    sb.windowObj.__ROBIN_REVEAL_BOOT__();
    assert.strictEqual(sb.htmlEl.getAttribute("data-mt-boot-ready"), "1");
    assert.strictEqual(sb.bootEvents.length, 0, "__ROBIN_REVEAL_BOOT__ must not emit mtBoot");
  }

  // 10. window.fetch home response does not set homeResponseSeen before clone().text() resolves
  {
    const sb = createSandbox({ forceFollowing: true, preferLatest: false });
    const tablist = createMockElement("div", {
      "data-testid": "ScrollSnap-List",
      role: "tablist",
    });
    const forYouTab = createMockElement("div", { role: "tab", "aria-selected": "true" });
    forYouTab.textContent = "For you";
    forYouTab.setMockRect({ top: 60, bottom: 100, left: 0, right: 180, width: 180, height: 40 });
    const followingTab = createMockElement("div", { role: "tab", "aria-selected": "false" });
    followingTab.textContent = "Following";
    followingTab.setMockRect({ top: 60, bottom: 100, left: 180, right: 360, width: 180, height: 40 });
    let followingClicks = 0;
    followingTab.setOnClick(() => {
      followingClicks++;
    });
    tablist.appendChild(forYouTab);
    tablist.appendChild(followingTab);
    sb.bodyEl.appendChild(tablist);

    const p = sb.windowObj.fetch(
      "https://x.com/i/api/graphql/abc/HomeTimeline?variables=%7B%22enableRanking%22%3Atrue%7D"
    );
    assert.strictEqual(sb.fetchQueue.length, 1);

    let resolveBodyText;
    const fakeRes = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => "application/json", delete() {} },
      url: "https://x.com/i/api/graphql/abc/HomeTimeline",
      clone() {
        return {
          text() {
            return new Promise((r) => {
              resolveBodyText = r;
            });
          },
        };
      },
    };

    sb.fetchQueue[0].resolve(fakeRes);
    await sb.flushPromises();

    // Headers arrived, body text still pending: forceFollowing must NOT click yet
    sb.triggerMutation(tablist);
    assert.strictEqual(
      followingClicks,
      0,
      "forceFollowing must wait until fetch clone().text() completes"
    );

    resolveBodyText(JSON.stringify({ data: { home: { home_timeline_urt: { instructions: [] } } } }));
    await p;
    await sb.flushPromises();

    sb.triggerMutation(tablist);
    assert.strictEqual(
      followingClicks,
      1,
      "forceFollowing should click Following once fetch body completes"
    );
  }

  console.log("ALL WELCOME INTERSTITIAL TESTS PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
