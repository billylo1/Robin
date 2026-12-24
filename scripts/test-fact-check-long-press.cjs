#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const iosFilterJsPath = path.join(
  __dirname,
  "..",
  "ios",
  "Robin",
  "Resources",
  "x-filter",
  "filter-core.js"
);
const androidFilterJsPath = path.join(
  __dirname,
  "..",
  "android",
  "app",
  "src",
  "main",
  "assets",
  "x-filter",
  "filter-core.js"
);
const iosFilterCssPath = path.join(
  __dirname,
  "..",
  "ios",
  "Robin",
  "Resources",
  "x-filter",
  "filter-core.css"
);
const androidFilterCssPath = path.join(
  __dirname,
  "..",
  "android",
  "app",
  "src",
  "main",
  "assets",
  "x-filter",
  "filter-core.css"
);

const iosJs = fs.readFileSync(iosFilterJsPath, "utf8");
const androidJs = fs.readFileSync(androidFilterJsPath, "utf8");
assert.strictEqual(
  iosJs,
  androidJs,
  "iOS and Android filter-core.js copies must be byte-for-byte identical"
);

const iosCss = fs.readFileSync(iosFilterCssPath, "utf8");
const androidCss = fs.readFileSync(androidFilterCssPath, "utf8");
assert.strictEqual(
  iosCss,
  androidCss,
  "iOS and Android filter-core.css copies must be byte-for-byte identical"
);

// Verify CSS suppresses native ~500ms callout/selection/drag on tweets while
// preserving text selection inside editable inputs.
assert(
  iosCss.includes('article[data-testid="tweet"]') &&
    iosCss.includes("-webkit-touch-callout: none !important;") &&
    iosCss.includes("-webkit-user-select: none !important;") &&
    iosCss.includes("user-select: none !important;") &&
    iosCss.includes("-webkit-user-drag: none !important;") &&
    iosCss.includes("-webkit-user-select: text !important;") &&
    iosCss.includes("user-select: text !important;"),
  "filter-core.css must suppress touch callout, user selection, and drag on tweets while allowing editable selection"
);

function matchesSimpleSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  const parts = selector.split(",").map((s) => s.trim());
  return parts.some((part) => {
    const tagMatch = /^([a-z0-9]+)/i.exec(part);
    if (tagMatch && el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) {
      return false;
    }
    const attrRegex = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRegex.exec(part)) !== null) {
      const attrName = m[1];
      const attrVal = m[2];
      const actual = el.getAttribute(attrName);
      if (attrVal === undefined) {
        if (actual == null) return false;
      } else if (actual !== attrVal) {
        return false;
      }
    }
    const classRegex = /\.([a-z0-9_-]+)/gi;
    let cm;
    while ((cm = classRegex.exec(part)) !== null) {
      if (!el.classList || !el.classList.contains(cm[1])) return false;
    }
    return true;
  });
}

function createMockElement(tagName, attrs = {}, parent = null) {
  const attrMap = new Map(
    Object.entries(attrs).map(([k, v]) => [k, String(v)])
  );
  const classSet = new Set();
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    parentElement: parent,
    parentNode: parent,
    children: [],
    isConnected: true,
    innerText: "",
    textContent: "",
    style: {
      setProperty() {},
      getPropertyValue() {
        return "";
      },
      removeProperty() {},
    },
    classList: {
      add(c) {
        classSet.add(c);
      },
      remove(c) {
        classSet.delete(c);
      },
      contains(c) {
        return classSet.has(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) {
          classSet.add(c);
        } else {
          classSet.delete(c);
        }
      },
    },
    getAttribute(k) {
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
    },
    removeAttribute(k) {
      attrMap.delete(k);
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 390, bottom: 120, width: 390, height: 120 };
    },
    get firstChild() {
      return this.children.length ? this.children[0] : null;
    },
    get nextSibling() {
      if (!this.parentNode || !this.parentNode.children) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    },
    get className() {
      return Array.from(classSet).join(" ");
    },
    set className(v) {
      classSet.clear();
      String(v || "")
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classSet.add(c));
    },
    appendChild(child) {
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentElement = this;
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!this._listeners) this._listeners = {};
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSimpleSelector(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(selector) {
      const results = this.querySelectorAll(selector);
      return results.length ? results[0] : null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (matchesSimpleSelector(child, selector)) out.push(child);
          walk(child);
        }
      };
      // Special-case descendant selectors used by extractTweetData
      if (selector === '[data-testid="tweetPhoto"] img, [data-testid="card.wrapper"] img') {
        return [];
      }
      if (selector === 'a[href*="t.co"], [data-testid="card.wrapper"] a[href]') {
        return [];
      }
      if (selector === 'a[href*="/status/"] time') {
        return [];
      }
      if (selector === 'a[href*="/status/"]') {
        const links = [];
        const walkLinks = (node) => {
          for (const child of node.children || []) {
            if (
              child.tagName === "A" &&
              (child.getAttribute("href") || "").includes("/status/")
            ) {
              links.push(child);
            }
            walkLinks(child);
          }
        };
        walkLinks(this);
        return links;
      }
      walk(this);
      return out;
    },
  };
  if (parent) parent.appendChild(el);
  return el;
}

function createTweet({ text = "Hello world", author = "Ada @ada", statusId = "1234567890" } = {}) {
  const article = createMockElement("article", { "data-testid": "tweet" });
  const userEl = createMockElement("div", { "data-testid": "User-Name" }, article);
  userEl.innerText = author;
  userEl.textContent = author;
  const textEl = createMockElement("div", { "data-testid": "tweetText" }, article);
  textEl.innerText = text;
  textEl.textContent = text;
  const linkEl = createMockElement(
    "a",
    { href: `/ada/status/${statusId}` },
    article
  );
  linkEl.innerText = "2m";
  return { article, textEl, userEl, linkEl };
}

function createHarness() {
  let now = 1000;
  let nextTimerId = 1;
  const timers = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const iosCalls = [];
  const androidCalls = [];

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() {
      return now;
    }
  }

  function fakeSetTimeout(fn, delay) {
    const id = nextTimerId++;
    const ms = Math.max(0, Number(delay) || 0);
    timers.set(id, { id, fn, runAt: now + ms, interval: null });
    return id;
  }

  function fakeClearTimeout(id) {
    timers.delete(id);
  }

  function fakeSetInterval(fn, delay) {
    const id = nextTimerId++;
    const ms = Math.max(1, Number(delay) || 1);
    timers.set(id, { id, fn, runAt: now + ms, interval: ms });
    return id;
  }

  function fakeClearInterval(id) {
    timers.delete(id);
  }

  function advanceBy(ms) {
    const target = now + ms;
    let safety = 0;
    while (safety++ < 500) {
      let next = null;
      for (const entry of timers.values()) {
        if (entry.runAt <= target) {
          if (!next || entry.runAt < next.runAt || (entry.runAt === next.runAt && entry.id < next.id)) {
            next = entry;
          }
        }
      }
      if (!next) break;
      now = next.runAt;
      if (next.interval != null) {
        next.runAt = now + next.interval;
        next.fn();
      } else {
        timers.delete(next.id);
        next.fn();
      }
    }
    now = target;
  }

  function addListener(map, type, fn) {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  }

  function makeEvent(type, props = {}) {
    const ev = Object.assign(
      {
        type,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
      },
      props
    );
    return ev;
  }

  function dispatchDoc(type, props = {}) {
    const ev = makeEvent(type, props);
    const list = docListeners.get(type) || [];
    for (const fn of list) fn.call(document, ev);
    return ev;
  }

  function dispatchWin(type, props = {}) {
    const ev = makeEvent(type, props);
    const list = winListeners.get(type) || [];
    for (const fn of list) fn.call(window, ev);
    return ev;
  }

  const head = createMockElement("head");
  const body = createMockElement("body");
  const documentElement = createMockElement("html");
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const location = {
    href: "https://x.com/home",
    pathname: "/home",
    search: "",
    hash: "",
    hostname: "x.com",
    origin: "https://x.com",
  };

  const history = {
    pushState(_state, _title, url) {
      if (url) {
        if (url.startsWith("http")) {
          const parsed = new URL(url);
          location.href = parsed.href;
          location.pathname = parsed.pathname;
          location.search = parsed.search;
          location.hash = parsed.hash;
        } else {
          const parsed = new URL(url, location.origin);
          location.href = parsed.href;
          location.pathname = parsed.pathname;
          location.search = parsed.search;
          location.hash = parsed.hash;
        }
      }
    },
    replaceState(_state, _title, url) {
      this.pushState(_state, _title, url);
    },
  };

  let hitTestResult = null;
  const document = {
    readyState: "complete",
    hidden: false,
    documentElement,
    head,
    body,
    styleSheets: [],
    elementFromPoint() {
      return hitTestResult;
    },
    getElementById() {
      return null;
    },
    createElement(tag) {
      return createMockElement(tag);
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(type, fn) {
      addListener(docListeners, type, fn);
    },
    removeEventListener() {},
  };

  const window = {
    __ROBIN_SETTINGS__: {
      forceFollowing: true,
      hideForYouTab: true,
      hidePromoted: true,
      preferLatest: true,
      hideWhoToFollow: true,
      hideLiveContent: true,
      hideOpenAppNags: true,
      hidePageHeader: true,
      forYouQualityFilter: "off",
      fontScale: 1,
    },
    location,
    history,
    document,
    innerHeight: 844,
    innerWidth: 390,
    scrollY: 0,
    pageYOffset: 0,
    webkit: {
      messageHandlers: {
        robinFactCheck: {
          postMessage(payload) {
            iosCalls.push(payload);
          },
        },
      },
    },
    RobinFactCheck: {
      factCheck(jsonStr) {
        androidCalls.push(JSON.parse(jsonStr));
      },
    },
    addEventListener(type, fn) {
      addListener(winListeners, type, fn);
    },
    removeEventListener() {},
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    requestAnimationFrame: (fn) => fakeSetTimeout(fn, 16),
    cancelAnimationFrame: fakeClearTimeout,
    getComputedStyle() {
      return { getPropertyValue: () => "", display: "block", position: "static" };
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    scrollTo() {},
  };

  const sandbox = {
    window,
    document,
    location,
    history,
    navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
    Date: FakeDate,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    getComputedStyle: window.getComputedStyle,
    MutationObserver: window.MutationObserver,
    URL,
    console,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
  };

  vm.createContext(sandbox);
  vm.runInContext(iosJs, sandbox, { filename: "filter-core.js" });

  return {
    window,
    document,
    location,
    history,
    iosCalls,
    androidCalls,
    advanceBy,
    dispatchDoc,
    dispatchWin,
    setHitTest: (el) => {
      hitTestResult = el;
    },
    now: () => now,
  };
}

// 1. Single tap (pointerdown + pointerup at 80ms) never triggers fact-check
{
  const h = createHarness();
  const { textEl } = createTweet();
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(80);
  h.dispatchDoc("pointerup", { target: textEl, clientX: 100, clientY: 200, pointerId: 1 });
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "Single tap must not trigger iOS fact-check");
  assert.strictEqual(h.androidCalls.length, 0, "Single tap must not trigger Android fact-check");
}

// 2. Single tap with missed pointerup cancelled by touchend never triggers
{
  const h = createHarness();
  const { textEl } = createTweet();
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(90);
  h.dispatchDoc("touchend", { target: textEl });
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "touchend must cancel pending fact-check timer");
  assert.strictEqual(h.androidCalls.length, 0);
}

// 3. Single tap with missed pointerup and touchend cancelled by click never triggers
{
  const h = createHarness();
  const { textEl } = createTweet();
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(120);
  const clickEv = h.dispatchDoc("click", { target: textEl });
  assert.strictEqual(clickEv.defaultPrevented, false, "Normal tap click must not be suppressed");
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "click must cancel pending fact-check timer");
  assert.strictEqual(h.androidCalls.length, 0);
}

// 4. Single tap with missed pointerup cancelled by SPA navigation never triggers
{
  const h = createHarness();
  const { textEl } = createTweet();
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(150);
  h.history.pushState({}, "", "/ada/status/1234567890");
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "SPA navigation must cancel pending fact-check timer");
  assert.strictEqual(h.androidCalls.length, 0);
}

// 5. Overlapping pointerdown without pointerup cancels first timer (no orphan misfire)
{
  const h = createHarness();
  const tweet1 = createTweet({ text: "First tweet", statusId: "111" });
  const tweet2 = createTweet({ text: "Second tweet", statusId: "222" });
  h.dispatchDoc("pointerdown", { target: tweet1.textEl, clientX: 100, clientY: 100, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(300);
  h.dispatchDoc("pointerdown", { target: tweet2.textEl, clientX: 100, clientY: 300, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(100);
  h.dispatchDoc("pointerup", { target: tweet2.textEl, clientX: 100, clientY: 300, pointerId: 2 });
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "Overlapping pointerdown must not leave an orphaned timer");
  assert.strictEqual(h.androidCalls.length, 0);
}

// 6. Multi-touch cancels active hold and never triggers
{
  const h = createHarness();
  const { textEl } = createTweet();
  // Case A: secondary pointerdown
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(200);
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 200, clientY: 250, pointerId: 2, button: 0, isPrimary: false });
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "Secondary pointerdown must cancel active hold");

  // Case B: touchstart with 2 touches
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 3, button: 0, isPrimary: true });
  h.advanceBy(200);
  h.dispatchDoc("touchstart", { touches: [{ clientX: 100, clientY: 200 }, { clientX: 200, clientY: 200 }] });
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "Two-finger touchstart must cancel active hold");
}

// 7. Short holds (500ms, 680ms) followed by pointerup do NOT trigger
{
  const h = createHarness();
  const { textEl } = createTweet();

  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(500);
  h.dispatchDoc("pointerup", { target: textEl, clientX: 100, clientY: 200, pointerId: 1 });
  h.advanceBy(500);
  assert.strictEqual(h.iosCalls.length, 0, "500ms hold must not trigger");

  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(680);
  h.dispatchDoc("pointerup", { target: textEl, clientX: 100, clientY: 200, pointerId: 2 });
  h.advanceBy(500);
  assert.strictEqual(h.iosCalls.length, 0, "680ms hold must not trigger");
}

// 8. Early contextmenu at 400ms suppresses default/propagation without triggering early
{
  const h = createHarness();
  const { textEl } = createTweet();

  // Release at 550ms -> nothing triggers
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(400);
  const cm1 = h.dispatchDoc("contextmenu", { target: textEl });
  assert.strictEqual(cm1.defaultPrevented, true, "Early contextmenu must be suppressed");
  assert.strictEqual(cm1.propagationStopped, true, "Early contextmenu propagation must be stopped");
  assert.strictEqual(h.iosCalls.length, 0, "Early contextmenu at 400ms must not trigger fact-check");
  h.advanceBy(150);
  h.dispatchDoc("pointerup", { target: textEl, clientX: 100, clientY: 200, pointerId: 1 });
  h.advanceBy(500);
  assert.strictEqual(h.iosCalls.length, 0, "Releasing at 550ms after early contextmenu must not trigger");

  // Hold through 750ms -> triggers once
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(400);
  const cm2 = h.dispatchDoc("contextmenu", { target: textEl });
  assert.strictEqual(cm2.defaultPrevented, true);
  assert.strictEqual(h.iosCalls.length, 0);
  h.advanceBy(349);
  assert.strictEqual(h.iosCalls.length, 0, "Must not trigger at 749ms");
  h.advanceBy(1);
  assert.strictEqual(h.iosCalls.length, 1, "Must trigger once at 750ms");
  assert.strictEqual(h.androidCalls.length, 1, "Must trigger Android bridge once at 750ms");
}

// 9. Genuine 750ms hold triggers once with correct payloads, suppresses post-hold click, allows next click
{
  const h = createHarness();
  const { article, textEl } = createTweet({ text: "Verify this claim", author: "Grace @grace", statusId: "998877" });
  const textNode = { nodeType: 3, parentElement: textEl };

  h.dispatchDoc("pointerdown", { target: textNode, clientX: 120, clientY: 220, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(750);

  assert.strictEqual(h.iosCalls.length, 1);
  assert.strictEqual(h.androidCalls.length, 1);
  assert.strictEqual(h.iosCalls[0].text, "Verify this claim");
  assert.strictEqual(h.iosCalls[0].author, "Grace @grace");
  assert.strictEqual(h.iosCalls[0].url, "https://x.com/i/status/998877");
  assert.strictEqual(JSON.stringify(h.androidCalls[0]), JSON.stringify(h.iosCalls[0]));
  assert.strictEqual(article.classList.contains("robin-factcheck-pulse"), true);

  // Post-hold synthetic click must be suppressed
  const synthClick = h.dispatchDoc("click", { target: textEl });
  assert.strictEqual(synthClick.defaultPrevented, true, "Post-hold synthetic click must be suppressed");
  assert.strictEqual(synthClick.propagationStopped, true);

  // Post-hold contextmenu within 800ms must be suppressed
  h.advanceBy(100);
  const postCm = h.dispatchDoc("contextmenu", { target: textEl });
  assert.strictEqual(postCm.defaultPrevented, true, "Post-hold contextmenu must be suppressed");

  // Subsequent fresh pointerdown + click must pass through normally
  h.advanceBy(50);
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 120, clientY: 220, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(50);
  h.dispatchDoc("pointerup", { target: textEl, clientX: 120, clientY: 220, pointerId: 2 });
  const freshClick = h.dispatchDoc("click", { target: textEl });
  assert.strictEqual(freshClick.defaultPrevented, false, "Fresh click after new pointerdown must pass through");

  // Pulse class removed after 600ms
  h.advanceBy(600);
  assert.strictEqual(article.classList.contains("robin-factcheck-pulse"), false);
}

// 10. Movement > 12px cancels hold; jitter <= 12px still fires at 750ms
{
  const h = createHarness();
  const { textEl } = createTweet();

  // pointermove > 12px cancels
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(200);
  h.dispatchDoc("pointermove", { target: textEl, clientX: 113, clientY: 200, pointerId: 1 });
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "pointermove > 12px must cancel hold");

  // touchmove > 12px cancels
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(200);
  h.dispatchDoc("touchmove", { touches: [{ clientX: 100, clientY: 213 }] });
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "touchmove > 12px must cancel hold");

  // jitter <= 12px still triggers
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 3, button: 0, isPrimary: true });
  h.advanceBy(200);
  h.dispatchDoc("pointermove", { target: textEl, clientX: 112, clientY: 188, pointerId: 3 });
  h.advanceBy(550);
  assert.strictEqual(h.iosCalls.length, 1, "Jitter <= 12px must still trigger at 750ms");
}

// 11. Pressing interactive controls or video players does NOT start a long-press timer
{
  const h = createHarness();
  const { article } = createTweet();
  const button = createMockElement("button", {}, article);
  const buttonIcon = createMockElement("svg", {}, button);
  const input = createMockElement("input", {}, article);
  const textarea = createMockElement("textarea", {}, article);
  const video = createMockElement("video", {}, article);
  const videoWrap = createMockElement("div", { "data-testid": "videoComponent" }, article);
  const videoPoster = createMockElement("img", {}, videoWrap);

  for (const target of [button, buttonIcon, input, textarea, video, videoPoster]) {
    h.dispatchDoc("pointerdown", { target, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
    h.advanceBy(1000);
  }
  assert.strictEqual(h.iosCalls.length, 0, "Interactive controls and videos must not trigger fact-check");
  assert.strictEqual(h.androidCalls.length, 0);
}

// 12. Disconnected article or hidden document does NOT fire fact-check
{
  const h = createHarness();
  const { article, textEl } = createTweet();

  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(300);
  article.isConnected = false;
  h.advanceBy(600);
  assert.strictEqual(h.iosCalls.length, 0, "Disconnected article must not trigger fact-check");

  article.isConnected = true;
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(300);
  h.document.hidden = true;
  h.dispatchDoc("visibilitychange");
  h.advanceBy(600);
  assert.strictEqual(h.iosCalls.length, 0, "Hidden document must cancel and not trigger fact-check");
}

// 13. Right-click (button: 2) does not start fact-check and contextmenu is not suppressed
{
  const h = createHarness();
  const { textEl } = createTweet();
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 2, isPrimary: true });
  const cm = h.dispatchDoc("contextmenu", { target: textEl });
  assert.strictEqual(cm.defaultPrevented, false, "Right-click contextmenu must not be suppressed");
  h.advanceBy(1000);
  assert.strictEqual(h.iosCalls.length, 0, "Right-click must not trigger fact-check");
}

// 14. Additional cancellations: blur and keydown
{
  const h = createHarness();
  const { textEl } = createTweet();

  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(300);
  h.dispatchWin("blur");
  h.advanceBy(600);
  assert.strictEqual(h.iosCalls.length, 0, "Window blur must cancel active hold");

  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(300);
  h.dispatchDoc("keydown", { key: "Escape", target: textEl });
  h.advanceBy(600);
  assert.strictEqual(h.iosCalls.length, 0, "keydown must cancel active hold");
}

// 15. iOS native long-press bridge recovers after WKContentView fires pointercancel/touchcancel at ~500ms
{
  const h = createHarness();
  const { article, textEl } = createTweet({ text: "iOS hold claim", author: "Linus @linus", statusId: "445566" });
  h.setHitTest(textEl);

  h.dispatchDoc("pointerdown", { target: textEl, clientX: 140, clientY: 320, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(500);
  // iOS WKContentView cancels web touches at ~500ms
  h.dispatchDoc("touchcancel", { target: textEl });
  h.dispatchDoc("pointercancel", { target: textEl, pointerId: 1 });
  h.advanceBy(250);
  assert.strictEqual(h.iosCalls.length, 0, "JS timer alone must stay cancelled after pointercancel/touchcancel");

  // Native 750ms UILongPressGestureRecognizer invokes __ROBIN_NATIVE_LONG_PRESS__(x, y)
  const triggered = h.window.__ROBIN_NATIVE_LONG_PRESS__(140, 320);
  assert.strictEqual(triggered, true, "Native long-press bridge must trigger fact-check on tweet");
  assert.strictEqual(h.iosCalls.length, 1);
  assert.strictEqual(h.iosCalls[0].text, "iOS hold claim");
  assert.strictEqual(h.iosCalls[0].url, "https://x.com/i/status/445566");
  assert.strictEqual(article.classList.contains("robin-factcheck-pulse"), true);

  // Subsequent synthetic click is suppressed
  const synthClick = h.dispatchDoc("click", { target: textEl });
  assert.strictEqual(synthClick.defaultPrevented, true, "Post-native-long-press click must be suppressed");
}

// 16. Native long-press bridge falls back to pending pointerdown article if elementFromPoint misses after OS cancel,
//     but NOT after pointerup/touchend or movement > 12px
{
  const h = createHarness();
  const { textEl } = createTweet({ text: "Fallback claim", statusId: "778899" });
  h.setHitTest(null);

  // OS cancel preserves pending fallback for native recognizer
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 120, clientY: 220, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(500);
  h.dispatchDoc("pointercancel", { target: textEl, pointerId: 1 });
  h.advanceBy(250);
  assert.strictEqual(h.window.__ROBIN_NATIVE_LONG_PRESS__(120, 220), true);
  assert.strictEqual(h.iosCalls.length, 1);

  // Advance past dedupe window; pointerup clears pending fallback so native call with null hit does not misfire
  h.advanceBy(600);
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 120, clientY: 220, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(100);
  h.dispatchDoc("pointerup", { target: textEl, pointerId: 2 });
  assert.strictEqual(h.window.__ROBIN_NATIVE_LONG_PRESS__(120, 220), false);
  assert.strictEqual(h.iosCalls.length, 1);
}

// 17. Deduplication: JS timer + native long-press bridge on the same press trigger only once
{
  const h = createHarness();
  const { textEl } = createTweet({ text: "Dedupe claim", statusId: "112233" });
  h.setHitTest(textEl);

  // Case A: JS timer fires at 750ms, native fires 10ms later -> 1 trigger total
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 1, button: 0, isPrimary: true });
  h.advanceBy(750);
  assert.strictEqual(h.iosCalls.length, 1);
  h.advanceBy(10);
  assert.strictEqual(h.window.__ROBIN_NATIVE_LONG_PRESS__(100, 200), false);
  assert.strictEqual(h.iosCalls.length, 1, "Native bridge must not double-trigger after JS timer");

  // Advance past dedupe window
  h.advanceBy(600);

  // Case B: Native fires at 745ms, JS timer would have fired 5ms later -> 1 trigger total
  h.dispatchDoc("pointerdown", { target: textEl, clientX: 100, clientY: 200, pointerId: 2, button: 0, isPrimary: true });
  h.advanceBy(745);
  assert.strictEqual(h.window.__ROBIN_NATIVE_LONG_PRESS__(100, 200), true);
  h.advanceBy(100);
  assert.strictEqual(h.iosCalls.length, 2, "JS timer must be cancelled / deduped after native bridge fires");
}

// 18. Native long-press bridge ignores excluded controls, non-tweet elements, and hidden documents
{
  const h = createHarness();
  const { article, textEl } = createTweet({ text: "Excluded test", statusId: "556677" });
  const button = createMockElement("button", {}, article);
  const buttonIcon = createMockElement("svg", {}, button);
  const videoWrap = createMockElement("div", { "data-testid": "videoComponent" }, article);
  const videoPoster = createMockElement("img", {}, videoWrap);
  const outsideDiv = createMockElement("div", {});

  for (const target of [button, buttonIcon, videoPoster, outsideDiv]) {
    h.setHitTest(target);
    assert.strictEqual(
      h.window.__ROBIN_NATIVE_LONG_PRESS__(100, 200),
      false,
      "Native bridge must ignore excluded controls and non-tweet elements"
    );
  }

  h.setHitTest(textEl);
  h.document.hidden = true;
  assert.strictEqual(
    h.window.__ROBIN_NATIVE_LONG_PRESS__(100, 200),
    false,
    "Native bridge must not trigger when document is hidden"
  );
  assert.strictEqual(h.iosCalls.length, 0);
}

// 19. Verify iOS WKWebView native long-press wiring in XWebFeedView.swift
{
  const iosWebFeedPath = path.join(__dirname, "..", "ios", "Robin", "Views", "XWebFeedView.swift");
  const swiftSrc = fs.readFileSync(iosWebFeedPath, "utf8");
  assert(
    swiftSrc.includes("wv.allowsLinkPreview = false") &&
      swiftSrc.includes("UILongPressGestureRecognizer") &&
      swiftSrc.includes("factCheckLongPress.minimumPressDuration = 0.75") &&
      swiftSrc.includes("factCheckLongPress.allowableMovement = 12") &&
      swiftSrc.includes("handleFactCheckLongPress") &&
      swiftSrc.includes("window.__ROBIN_NATIVE_LONG_PRESS__"),
    "XWebFeedView.swift must configure allowsLinkPreview = false and native 750ms UILongPressGestureRecognizer bridged to __ROBIN_NATIVE_LONG_PRESS__"
  );
}

// 20. Inline fast fact-check rendering on the top header line (loading -> result -> error -> dismiss)
{
  const h = createHarness();
  const { article, textEl } = createTweet({ text: "Inline test post", statusId: "998877" });
  const headerRow = createMockElement("div", {}, article);
  const middotGroup = createMockElement("div", {}, headerRow);
  middotGroup.classList.add("x-middot-group");
  const moreBtn = createMockElement("button", { "aria-label": "More" }, headerRow);
  // Move headerRow to the top of article before textEl
  article.children.pop();
  article.children.unshift(headerRow);
  const actionGroup = createMockElement("div", { role: "group" }, article);
  h.setHitTest(textEl);

  assert.strictEqual(h.window.__ROBIN_NATIVE_LONG_PRESS__(100, 100), true);
  assert.strictEqual(h.iosCalls.length, 1);
  const reqId = h.iosCalls[0].requestId;
  assert(typeof reqId === "string" && reqId.startsWith("fc_"), "Expected fc_* requestId on payload");

  // Unknown requestId is ignored
  assert.strictEqual(
    h.window.__ROBIN_SHOW_INLINE_FACT_CHECK__({ requestId: "fc_missing", state: "loading" }),
    false
  );

  // Loading state inserts .robin-inline-fc on the top header row after .x-middot-group and before More button
  assert.strictEqual(
    h.window.__ROBIN_SHOW_INLINE_FACT_CHECK__({ requestId: reqId, state: "loading", label: "Checking…" }),
    true
  );
  assert(headerRow.classList.contains("robin-inline-fc-row"), "Header row should receive robin-inline-fc-row");
  assert.strictEqual(
    article.children.filter((c) => c.classList.contains("robin-inline-fc")).length,
    0,
    "Badge must NOT be placed at article root above [role=group]"
  );
  assert.strictEqual(
    article.children.indexOf(headerRow) < article.children.indexOf(actionGroup),
    true
  );
  const bars = headerRow.children.filter((c) => c.classList.contains("robin-inline-fc"));
  assert.strictEqual(bars.length, 1);
  assert.strictEqual(headerRow.children.indexOf(bars[0]), headerRow.children.indexOf(middotGroup) + 1);
  assert(headerRow.children.indexOf(bars[0]) < headerRow.children.indexOf(moreBtn));
  assert.strictEqual(bars[0].getAttribute("data-state"), "loading");

  // Result state updates same bar in place with ONLY the clickable score pill (no inline breakdown)
  assert.strictEqual(
    h.window.__ROBIN_SHOW_INLINE_FACT_CHECK__({
      requestId: reqId,
      state: "result",
      score: 8.4,
      label: "Credible",
      sensational: 0.12,
      unsupported: 0.25,
      opinion: 0.72,
    }),
    true
  );
  assert.strictEqual(
    headerRow.children.filter((c) => c.classList.contains("robin-inline-fc")).length,
    1,
    "Updating inline result must reuse the existing bar"
  );
  const bar = bars[0];
  assert.strictEqual(bar.getAttribute("data-state"), "result");
  assert(bar.classList.contains("is-result"), "Result bar should have is-result class");
  assert.strictEqual(bar.children.length, 1, "Result bar should only contain the compact score button");
  const scoreBtn = bar.children[0];
  assert.strictEqual(scoreBtn.tagName, "BUTTON");
  assert.strictEqual(scoreBtn.textContent, "Fact check score: 8.4");
  assert(scoreBtn.getAttribute("title").includes("Credible"), "Tooltip should keep verdict context");
  assert(scoreBtn.getAttribute("title").includes("Opinion 72%"), "Tooltip should keep flags >= 50%");
  assert(!scoreBtn.getAttribute("title").includes("Sensational"), "Tooltip should omit flags below 50%");

  // Tapping the score pill triggers a detailed fact check (forceDetailed: true) immediately
  let stopped = false;
  let prevented = false;
  for (const fn of scoreBtn._listeners.click || []) {
    fn({ stopPropagation() { stopped = true; }, preventDefault() { prevented = true; } });
  }
  assert(stopped && prevented, "Score tap must preventDefault and stopPropagation");
  assert.strictEqual(h.iosCalls.length, 2, "Score tap must dispatch a detailed fact-check request");
  assert.strictEqual(h.iosCalls[1].forceDetailed, true, "Score tap must set forceDetailed: true");
  assert.strictEqual(h.iosCalls[1].requestId, undefined, "Detailed request must not overwrite inline pill");

  // Simulating SPA unmount + remount with same statusId restores the cached pill
  const remounted = createTweet({ text: "Inline test post", statusId: "998877" });
  const remountRow = createMockElement("div", {}, remounted.article);
  const remountMiddot = createMockElement("div", {}, remountRow);
  remountMiddot.classList.add("x-middot-group");
  remounted.article.children.pop();
  remounted.article.children.unshift(remountRow);
  const prevQsa = h.document.querySelectorAll;
  h.document.querySelectorAll = (sel) => (sel === "article" ? [remounted.article] : prevQsa(sel));
  h.window.__ROBIN_REAPPLY_INLINE_FACT_CHECKS__();
  h.document.querySelectorAll = prevQsa;
  const restoredBars = remountRow.children.filter((c) => c.classList.contains("robin-inline-fc"));
  assert.strictEqual(restoredBars.length, 1, "Remounted article must get its cached score pill back");
  assert.strictEqual(restoredBars[0].children[0].textContent, "Fact check score: 8.4");
  for (const fn of restoredBars[0].children[0]._listeners.click || []) {
    fn({ stopPropagation() {}, preventDefault() {} });
  }
  assert.strictEqual(h.iosCalls.length, 3, "Tapping restored pill must trigger detailed fact check");
  assert.strictEqual(h.iosCalls[2].forceDetailed, true);

  // Long-pressing twice while a loading/result pill is already present must be ignored
  // (no duplicate API call, no duplicate pill).
  h.advanceBy(1500);
  const callsBeforeRepeat = h.iosCalls.length;
  assert.strictEqual(h.window.__ROBIN_NATIVE_LONG_PRESS__(100, 100), false);
  assert.strictEqual(
    h.iosCalls.length,
    callsBeforeRepeat,
    "Second long-press on a scored post must NOT call the API again"
  );
  assert.strictEqual(
    headerRow.children.filter((c) => c.classList.contains("robin-inline-fc")).length,
    1,
    "Second long-press must not duplicate the pill"
  );

  // Nested div[role="article"] inside an outer <article> (x-web DOM shape) must also ignore repeat long-press
  const hNested = createHarness();
  const outerArt = createMockElement("article", {});
  const innerRoleArt = createMockElement("div", { role: "article" }, outerArt);
  const nestedRow = createMockElement("div", {}, innerRoleArt);
  const nestedMiddot = createMockElement("div", {}, nestedRow);
  nestedMiddot.classList.add("x-middot-group");
  const nestedText = createMockElement("div", { "data-testid": "tweetText" }, innerRoleArt);
  nestedText.innerText = "Nested quote post";
  const nestedLink = createMockElement("a", { href: "/bob/status/556677" }, innerRoleArt);
  nestedLink.innerText = "5m";
  hNested.setHitTest(nestedText);
  assert.strictEqual(hNested.window.__ROBIN_NATIVE_LONG_PRESS__(100, 100), true);
  const nReq1 = hNested.iosCalls[0].requestId;
  assert.strictEqual(
    hNested.window.__ROBIN_SHOW_INLINE_FACT_CHECK__({ requestId: nReq1, state: "result", score: 5.5, label: "Mixed" }),
    true
  );
  hNested.advanceBy(1500);
  assert.strictEqual(hNested.window.__ROBIN_NATIVE_LONG_PRESS__(100, 100), false);
  assert.strictEqual(hNested.iosCalls.length, 1, "Nested repeat long-press must not call the API again");
  assert.strictEqual(
    nestedRow.children.filter((c) => c.classList.contains("robin-inline-fc")).length,
    1,
    "Second long-press on nested div[role=article] must not duplicate the pill"
  );

  // Error state still allows long-press retry and renders a dismiss button that cleans up robin-inline-fc-row
  assert.strictEqual(
    h.window.__ROBIN_SHOW_INLINE_FACT_CHECK__({
      requestId: reqId,
      state: "error",
      message: "Fast check unavailable.",
    }),
    true
  );
  h.advanceBy(1500);
  assert.strictEqual(h.window.__ROBIN_NATIVE_LONG_PRESS__(100, 100), true, "Long-press should retry after error");
  assert.strictEqual(h.iosCalls.length, callsBeforeRepeat + 1);
  assert.strictEqual(
    headerRow.children.filter((c) => c.classList.contains("robin-inline-fc")).length,
    1
  );
  const dismissBtn = bar.children.find((c) => c.classList.contains("robin-inline-fc-dismiss"));
  assert(dismissBtn, "Error state should include a dismiss button");
  let errStopped = false;
  let errPrevented = false;
  for (const fn of dismissBtn._listeners.click || []) {
    fn({ stopPropagation() { errStopped = true; }, preventDefault() { errPrevented = true; } });
  }
  assert(errStopped && errPrevented, "Dismiss click must preventDefault and stopPropagation");
  assert.strictEqual(headerRow.children.filter((c) => c.classList.contains("robin-inline-fc")).length, 0);
  assert(!headerRow.classList.contains("robin-inline-fc-row"), "Dismiss should clean up robin-inline-fc-row");

  // Classic DOM fallback ([data-testid="User-Name"]) also places inline on the top line
  const h2 = createHarness();
  const classic = createTweet({ text: "Classic tweet", statusId: "112233" });
  const userRow = createMockElement("div", {}, classic.article);
  const userName = createMockElement("div", { "data-testid": "User-Name" }, userRow);
  const classicMore = createMockElement("button", { "aria-label": "More" }, userRow);
  classic.article.children.pop();
  classic.article.children.unshift(userRow);
  h2.setHitTest(classic.textEl);
  assert.strictEqual(h2.window.__ROBIN_NATIVE_LONG_PRESS__(100, 100), true);
  const reqId2 = h2.iosCalls[0].requestId;
  assert.strictEqual(
    h2.window.__ROBIN_SHOW_INLINE_FACT_CHECK__({ requestId: reqId2, state: "result", score: 2, label: "False" }),
    true
  );
  const classicBars = userRow.children.filter((c) => c.classList.contains("robin-inline-fc"));
  assert.strictEqual(classicBars.length, 1);
  assert.strictEqual(userRow.children.indexOf(classicBars[0]), userRow.children.indexOf(userName) + 1);
  assert(userRow.children.indexOf(classicBars[0]) < userRow.children.indexOf(classicMore));

  // Verify CSS parity for inline badge
  const iosCss = fs.readFileSync(
    path.join(__dirname, "..", "ios", "Robin", "Resources", "x-filter", "filter-core.css"),
    "utf8"
  );
  const androidCss = fs.readFileSync(
    path.join(__dirname, "..", "android", "app", "src", "main", "assets", "x-filter", "filter-core.css"),
    "utf8"
  );
  assert.strictEqual(iosCss, androidCss, "iOS and Android filter-core.css must match");
  assert(iosCss.includes(".robin-inline-fc"), "filter-core.css must style .robin-inline-fc");
  assert(iosCss.includes(".robin-inline-fc-row"), "filter-core.css must style .robin-inline-fc-row");
}

console.log("ALL FACT-CHECK LONG-PRESS TESTS PASSED!");
