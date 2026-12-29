/**
 * Regression tests for the "Read more..." / "Show more" hidden-post toast
 * in Robin filter-core.js.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const FILTER_CORE_PATH = path.resolve(
  __dirname,
  "..",
  "ios",
  "Robin",
  "Resources",
  "x-filter",
  "filter-core.js"
);
const filterCoreSrc = fs.readFileSync(FILTER_CORE_PATH, "utf8");

function matchesSingleSelector(el, rawSel) {
  if (!el || el.nodeType !== 1) return false;
  const sel = rawSel.trim();
  if (!sel) return false;
  if (sel.startsWith("#")) return el.getAttribute("id") === sel.slice(1);
  if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));

  let rest = sel;
  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:([*^$]?=)["']?([^"'\]]*)["']?)?\]/g;
  let m;
  while ((m = attrRe.exec(rest)) !== null) {
    const [, attr, op, val] = m;
    const actual = el.getAttribute(attr);
    if (actual === null) return false;
    if (op === "=" && actual !== val) return false;
    if (op === "*=" && !actual.includes(val)) return false;
    if (op === "^=" && !actual.startsWith(val)) return false;
    if (op === "$=" && !actual.endsWith(val)) return false;
  }
  rest = rest.replace(attrRe, "");
  const classRe = /\.([a-zA-Z0-9_-]+)/g;
  while ((m = classRe.exec(rest)) !== null) {
    if (!el.classList.contains(m[1])) return false;
  }
  return true;
}

function matchesSelector(el, selector) {
  if (!selector) return false;
  return selector.split(",").some((part) => matchesSingleSelector(el, part));
}

function queryAll(root, selector) {
  const results = [];
  function walk(node) {
    if (!node || node.nodeType !== 1) return;
    for (const child of node.childNodes) {
      if (child.nodeType === 1) {
        if (matchesSelector(child, selector)) results.push(child);
        walk(child);
      }
    }
  }
  walk(root);
  return results;
}

function createMockElement(tagName, attrs = {}, text = "") {
  const attributes = { ...attrs };
  const classListSet = new Set();
  const children = [];
  const listeners = {};
  let parentElement = null;
  const styleProps = {};

  if (attributes.class) {
    attributes.class
      .split(/\s+/)
      .filter(Boolean)
      .forEach((c) => classListSet.add(c));
  }

  const stylePriorities = {};
  const style = {
    getPropertyValue: (p) => styleProps[p] || "",
    getPropertyPriority: (p) => stylePriorities[p] || "",
    setProperty: (p, v, prio = "") => {
      styleProps[p] = String(v);
      stylePriorities[p] = String(prio);
    },
    removeProperty: (p) => {
      const old = styleProps[p] || "";
      delete styleProps[p];
      delete stylePriorities[p];
      return old;
    },
    get display() {
      return styleProps.display || "";
    },
  };

  const el = {
    nodeType: 1,
    tagName: String(tagName).toUpperCase(),
    isConnected: true,
    style,
    childNodes: children,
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
    get id() {
      return attributes.id || "";
    },
    set id(v) {
      attributes.id = String(v);
    },
    get className() {
      return Array.from(classListSet).join(" ");
    },
    set className(v) {
      classListSet.clear();
      String(v || "")
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classListSet.add(c));
      attributes.class = el.className;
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
    getAttribute: (name) =>
      attributes[name] !== undefined ? attributes[name] : null,
    setAttribute: (name, val) => {
      attributes[name] = String(val);
      if (name === "class") el.className = val;
    },
    removeAttribute: (name) => {
      delete attributes[name];
      if (name === "class") classListSet.clear();
    },
    hasAttribute: (name) => attributes[name] !== undefined,
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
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
      if (parentElement) parentElement.removeChild(el);
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    querySelectorAll: (sel) => queryAll(el, sel),
    querySelector: (sel) => queryAll(el, sel)[0] || null,
    matches: (sel) => matchesSelector(el, sel),
    closest(sel) {
      let cur = el;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatchEvent(ev) {
      const list = listeners[ev.type] || [];
      for (const fn of list) fn({ ...ev, target: ev.target || el });
    },
    getBoundingClientRect: () => ({
      top: 120,
      bottom: 320,
      left: 0,
      right: 390,
      width: 390,
      height: 200,
    }),
    get textContent() {
      let out = "";
      for (const c of children) {
        if (c.nodeType === 3) out += c.nodeValue;
        else out += c.textContent;
      }
      return out;
    },
    set textContent(val) {
      children.length = 0;
      if (val !== "" && val !== null && val !== undefined) {
        children.push({
          nodeType: 3,
          nodeValue: String(val),
          parentElement: el,
        });
      }
    },
  };

  if (text) el.textContent = text;
  return el;
}

function createEnv(initialSettings) {
  let fakeNow = 1_700_000_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const docListeners = {};
  const observers = [];

  const html = createMockElement("html");
  const head = createMockElement("head");
  const body = createMockElement("body");
  html.appendChild(head);
  html.appendChild(body);

  const primary = createMockElement("div", { "data-testid": "primaryColumn" });
  body.appendChild(primary);

  const doc = {
    documentElement: html,
    head,
    body,
    readyState: "complete",
    createElement: (tag) => createMockElement(tag),
    createTextNode: (t) => ({ nodeType: 3, nodeValue: String(t) }),
    getElementById: (id) =>
      queryAll(html, `#${id}`)[0] || null,
    querySelector: (sel) => queryAll(html, sel)[0] || null,
    querySelectorAll: (sel) => queryAll(html, sel),
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      const idx = docListeners[type].indexOf(fn);
      if (idx !== -1) docListeners[type].splice(idx, 1);
    },
    dispatchClick(target) {
      const list = docListeners.click || [];
      const ev = { type: "click", target };
      for (const fn of list) fn(ev);
    },
  };

  function FakeDate(...args) {
    if (!(this instanceof FakeDate)) return new Date(fakeNow).toString();
    return args.length ? new Date(...args) : new Date(fakeNow);
  }
  FakeDate.now = () => fakeNow;

  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { fn, runAt: fakeNow + ms });
    return id;
  };
  const clearTimeoutFn = (id) => {
    timers.delete(id);
  };

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.connected = false;
      observers.push(this);
    }
    observe() {
      this.connected = true;
    }
    disconnect() {
      this.connected = false;
    }
  }

  const windowObj = {
    __ROBIN_SETTINGS__: initialSettings,
    __ROBIN_QUALITY_FEED_ACTIVE__: true,
    location: {
      pathname: "/home",
      href: "https://x.com/home",
      search: "",
    },
    document: doc,
    innerHeight: 800,
    innerWidth: 390,
    scrollY: 0,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({
      display: "block",
      position: "static",
      visibility: "visible",
    }),
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    requestAnimationFrame: (cb) => setTimeoutFn(cb, 0),
    cancelAnimationFrame: clearTimeoutFn,
    MutationObserver: FakeMutationObserver,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };

  const sandbox = {
    window: windowObj,
    document: doc,
    location: windowObj.location,
    history: { pushState() {}, replaceState() {} },
    navigator: { userAgent: "Mozilla/5.0" },
    Date: FakeDate,
    Intl,
    MutationObserver: FakeMutationObserver,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: windowObj.requestAnimationFrame,
    cancelAnimationFrame: windowObj.cancelAnimationFrame,
    console,
    URL,
    Set,
    Map,
    WeakSet,
    WeakMap,
  };
  windowObj.window = windowObj;

  vm.createContext(sandbox);
  vm.runInContext(filterCoreSrc, sandbox);

  function flushTimeouts(ms = 0) {
    fakeNow += ms;
    let ran = true;
    let guard = 0;
    while (ran && guard < 200) {
      ran = false;
      guard++;
      for (const [id, t] of Array.from(timers.entries())) {
        if (t.runAt <= fakeNow) {
          timers.delete(id);
          t.fn();
          ran = true;
        }
      }
    }
  }

  function mutateCell(cell) {
    for (const obs of observers) {
      if (obs.connected) {
        obs.cb([{ type: "childList", addedNodes: [cell], target: cell }]);
      }
    }
    flushTimeouts(50);
  }

  function getToast() {
    return doc.getElementById("robin-filter-toast");
  }

  return {
    windowObj,
    doc,
    primary,
    advanceTime: (ms) => {
      fakeNow += ms;
    },
    flushTimeouts,
    mutateCell,
    getToast,
  };
}

function buildTweetCell({ id, handle, text, lang = "en", showMoreTestId = false, showMoreLabel = "" }) {
  const cell = createMockElement("div", { "data-testid": "cellInnerDiv" });
  const article = createMockElement("article", { "data-testid": "tweet" });
  const statusLink = createMockElement("a", { href: `/${handle}/status/${id}` });
  statusLink.appendChild(createMockElement("time", {}, "2m"));
  article.appendChild(statusLink);

  const tweetText = createMockElement("div", { "data-testid": "tweetText", lang }, text);
  article.appendChild(tweetText);

  let showMoreEl = null;
  if (showMoreTestId) {
    showMoreEl = createMockElement(
      "button",
      { "data-testid": "tweet-text-show-more-link", type: "button" },
      "Show more"
    );
    article.appendChild(showMoreEl);
  } else if (showMoreLabel) {
    showMoreEl = createMockElement("button", { type: "button" }, showMoreLabel);
    article.appendChild(showMoreEl);
  }

  cell.appendChild(article);
  return { cell, article, tweetText, showMoreEl };
}

function runTests() {
  // 1. Classic [data-testid="tweet-text-show-more-link"] click -> keyword hide shows toast
  {
    const env = createEnv({
      hideKeywords: ["crypto scam"],
      hidePromoted: false,
      forYouQualityFilter: "off",
    });
    const t = buildTweetCell({
      id: "1001",
      handle: "alice",
      text: "Check out this huge announcement...",
      showMoreTestId: true,
    });
    env.primary.appendChild(t.cell);
    env.flushTimeouts(100);
    assert.strictEqual(env.getToast(), null, "1: No toast before expanding");

    env.doc.dispatchClick(t.showMoreEl);
    t.tweetText.textContent = "Check out this huge crypto scam giveaway today!";
    env.mutateCell(t.cell);

    assert.strictEqual(t.cell.getAttribute("data-mt-keyword-hide"), "1", "1: Post should be hidden");
    const toast = env.getToast();
    assert.ok(toast, "1: Toast should appear after expanding and hiding by keyword");
    assert.ok(
      toast.textContent.includes('matched muted keyword "crypto scam"'),
      `1: Unexpected toast message: ${toast.textContent}`
    );
  }

  // 2. x-web "Read more..." button -> language hide shows toast with language name
  {
    const env = createEnv({
      allowedLanguages: ["en"],
      hidePromoted: false,
      forYouQualityFilter: "off",
    });
    const t = buildTweetCell({
      id: "1002",
      handle: "bob",
      text: "Preview...",
      lang: "en",
      showMoreLabel: "Read more...",
    });
    env.primary.appendChild(t.cell);
    env.flushTimeouts(100);

    env.doc.dispatchClick(t.showMoreEl);
    t.tweetText.setAttribute("lang", "ja");
    t.tweetText.textContent = "これは日本語の長い投稿です。";
    env.mutateCell(t.cell);

    assert.strictEqual(t.cell.getAttribute("data-mt-language-hide"), "1", "2: Post should be hidden");
    const toast = env.getToast();
    assert.ok(toast, "2: Toast should appear after expanding and hiding by language");
    assert.ok(
      toast.textContent.includes("Japanese is outside your allowed languages"),
      `2: Unexpected toast message: ${toast.textContent}`
    );
  }

  // 3. "Show more" click -> quality filter hide shows toast with reason label
  {
    const env = createEnv({
      forYouQualityFilter: "ai",
      forYouQualityStrictness: "balanced",
      hidePromoted: false,
    });
    env.windowObj.__ROBIN_QUALITY_FEED_ACTIVE__ = true;
    const t = buildTweetCell({
      id: "1003",
      handle: "charlie",
      text: "Short preview...",
      showMoreLabel: "Show more",
    });
    env.primary.appendChild(t.cell);
    env.flushTimeouts(100);

    env.doc.dispatchClick(t.showMoreEl);
    env.windowObj.__ROBIN_APPLY_FEED_FILTER__({
      hidden: [{ id: "1003", reason: "ai_slop" }],
      keptIds: [],
      retryIds: [],
    });
    env.flushTimeouts(100);

    assert.strictEqual(t.cell.getAttribute("data-mt-quality-hide"), "1", "3: Post should be hidden by quality filter");
    const toast = env.getToast();
    assert.ok(toast, "3: Toast should appear after expanding and hiding by quality filter");
    assert.ok(
      toast.textContent.includes("Post hidden \u2014 AI slop"),
      `3: Unexpected toast message: ${toast.textContent}`
    );
  }

  // 4. "Read more..." click -> promoted/ad hide shows toast
  {
    const env = createEnv({
      hidePromoted: true,
      forYouQualityFilter: "off",
    });
    const t = buildTweetCell({
      id: "1004",
      handle: "sponsor_acct",
      text: "Great product...",
      showMoreLabel: "Read more...",
    });
    env.primary.appendChild(t.cell);
    env.flushTimeouts(100);

    env.doc.dispatchClick(t.showMoreEl);
    const adBadge = createMockElement("span", {}, "Promoted");
    t.article.appendChild(adBadge);
    env.mutateCell(t.cell);

    assert.strictEqual(t.cell.getAttribute("data-mt-ad-hide"), "1", "4: Post should be hidden as promoted");
    const toast = env.getToast();
    assert.ok(toast, "4: Toast should appear after expanding and hiding as promoted");
    assert.ok(
      toast.textContent.includes("Post hidden \u2014 promoted post"),
      `4: Unexpected toast message: ${toast.textContent}`
    );
  }

  // 5. Hiding a post WITHOUT clicking Read more / Show more does NOT show toast
  {
    const env = createEnv({
      hideKeywords: ["spoiler"],
      hidePromoted: false,
      forYouQualityFilter: "off",
    });
    const t = buildTweetCell({
      id: "1005",
      handle: "dana",
      text: "Big spoiler right here",
    });
    env.primary.appendChild(t.cell);
    env.mutateCell(t.cell);

    assert.strictEqual(t.cell.getAttribute("data-mt-keyword-hide"), "1", "5: Post should still be hidden");
    assert.strictEqual(env.getToast(), null, "5: Toast must NOT appear without Read more click");
  }

  // 6. Clicking Read more on Post A and hiding Post B does NOT show toast
  {
    const env = createEnv({
      hideKeywords: ["secret"],
      hidePromoted: false,
      forYouQualityFilter: "off",
    });
    const postA = buildTweetCell({
      id: "1006",
      handle: "user_a",
      text: "Safe post...",
      showMoreLabel: "Read more...",
    });
    const postB = buildTweetCell({
      id: "1007",
      handle: "user_b",
      text: "Safe for now",
    });
    env.primary.appendChild(postA.cell);
    env.primary.appendChild(postB.cell);
    env.flushTimeouts(100);

    env.doc.dispatchClick(postA.showMoreEl);
    postB.tweetText.textContent = "This contains a secret keyword";
    env.mutateCell(postB.cell);

    assert.strictEqual(postB.cell.getAttribute("data-mt-keyword-hide"), "1", "6: Post B should be hidden");
    assert.strictEqual(env.getToast(), null, "6: Toast must NOT appear when a different post is hidden");
  }

  // 7. Expired window (> 10s after clicking Read more) does NOT show toast
  {
    const env = createEnv({
      hideKeywords: ["expired"],
      hidePromoted: false,
      forYouQualityFilter: "off",
    });
    const t = buildTweetCell({
      id: "1008",
      handle: "eve",
      text: "Initial...",
      showMoreLabel: "Read more...",
    });
    env.primary.appendChild(t.cell);
    env.flushTimeouts(100);

    env.doc.dispatchClick(t.showMoreEl);
    env.advanceTime(10500);
    t.tweetText.textContent = "Now contains expired keyword";
    env.mutateCell(t.cell);

    assert.strictEqual(t.cell.getAttribute("data-mt-keyword-hide"), "1", "7: Post should still be hidden");
    assert.strictEqual(env.getToast(), null, "7: Toast must NOT appear after 10s window expires");
  }

  // 8. Click dismisses toast immediately; auto-dismiss removes it after 4.5s
  {
    const env = createEnv({
      hideKeywords: ["mutedword"],
      hidePromoted: false,
      forYouQualityFilter: "off",
    });
    const t1 = buildTweetCell({
      id: "1009",
      handle: "frank",
      text: "Preview...",
      showMoreTestId: true,
    });
    env.primary.appendChild(t1.cell);
    env.flushTimeouts(100);

    env.doc.dispatchClick(t1.showMoreEl);
    t1.tweetText.textContent = "Contains mutedword now";
    env.mutateCell(t1.cell);

    const toast1 = env.getToast();
    assert.ok(toast1, "8a: Toast should be visible");
    toast1.dispatchEvent({ type: "click" });
    assert.strictEqual(env.getToast(), null, "8a: Clicking toast should dismiss it immediately");

    const t2 = buildTweetCell({
      id: "1010",
      handle: "grace",
      text: "Preview...",
      showMoreTestId: true,
    });
    env.primary.appendChild(t2.cell);
    env.flushTimeouts(100);

    env.doc.dispatchClick(t2.showMoreEl);
    t2.tweetText.textContent = "Contains mutedword again";
    env.mutateCell(t2.cell);

    assert.ok(env.getToast(), "8b: Second toast should be visible");
    env.flushTimeouts(4000);
    assert.ok(env.getToast(), "8b: Second toast should still be visible at 4.0s");
    env.flushTimeouts(600);
    assert.strictEqual(env.getToast(), null, "8b: Second toast should auto-dismiss after 4.5s");
  }

  console.log("ALL READ-MORE TOAST TESTS PASSED!");
}

runTests();
