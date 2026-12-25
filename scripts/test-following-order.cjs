/**
 * Unit tests for Following feed sort enforcement (Recent vs Popular) in filter-core.js.
 *
 * Covers:
 * 1. Byte-for-byte parity between iOS and Android filter-core.js
 * 2. Following (popular) confirms immediately when HomeLatestTimeline has enableRanking:true
 * 3. Following (popular) opens Sort by sheet and clicks Popular when HomeLatestTimeline has enableRanking:false
 * 4. Following (popular) does NOT falsely confirm from HomeTimeline (For You) enableRanking:true
 * 5. Following (by time) opens Sort by sheet and clicks Recent when HomeLatestTimeline has enableRanking:true
 * 6. Returning to Following tab from another tab does NOT reopen Sort by menu when already Popular
 * 7. Caught-up marker is disabled in Following (popular) mode and enabled in Following (by time) mode
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const IOS_FILTER_PATH = path.resolve(
  __dirname,
  "../ios/Robin/Resources/x-filter/filter-core.js"
);
const ANDROID_FILTER_PATH = path.resolve(
  __dirname,
  "../android/app/src/main/assets/x-filter/filter-core.js"
);
const filterCode = fs.readFileSync(IOS_FILTER_PATH, "utf8");

function createMockElement(tagName, attrs = {}) {
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    attributes: { ...attrs },
    children: [],
    parentElement: null,
    style: {
      _props: {},
      setProperty(k, v) {
        this._props[k] = v;
        this[k] = v;
      },
      removeProperty(k) {
        delete this._props[k];
        delete this[k];
      },
    },
    classList: {
      _set: new Set(),
      add(c) {
        this._set.add(c);
      },
      remove(c) {
        this._set.delete(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) {
          this._set.add(c);
        } else {
          this._set.delete(c);
        }
      },
      contains(c) {
        return this._set.has(c);
      },
    },
    _textContent: "",
    _innerHTML: "",
    offsetHeight: 120,
    _rect: { top: 40, bottom: 80, left: 0, right: 390, width: 390, height: 40 },
    _onClick: null,
    clickCount: 0,
    get id() {
      return this.attributes.id || "";
    },
    set id(v) {
      this.attributes.id = String(v);
    },
    get className() {
      return Array.from(this.classList._set).join(" ");
    },
    set className(v) {
      this.classList._set = new Set(String(v).split(/\s+/).filter(Boolean));
    },
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join(" ");
    },
    set textContent(v) {
      this._textContent = String(v);
    },
    get innerText() {
      return this.textContent;
    },
    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(v) {
      this._innerHTML = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k)
        ? this.attributes[k]
        : null;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    removeAttribute(k) {
      delete this.attributes[k];
    },
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k);
    },
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentElement = this;
      const idx = this.children.indexOf(ref);
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx !== -1) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur.tagName === "HTML") return true;
        cur = cur.parentElement;
      }
      return false;
    },
    getBoundingClientRect() {
      return { ...this._rect };
    },
    click() {
      this.clickCount++;
      if (typeof this._onClick === "function") this._onClick(this);
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    matches(sel) {
      return matchesSelector(this, sel);
    },
    querySelectorAll(sel) {
      return queryAll(this, sel);
    },
    querySelector(sel) {
      const all = queryAll(this, sel);
      return all.length ? all[0] : null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return el;
}

function matchesSingle(el, part) {
  let rem = part.trim();
  if (!rem) return false;
  if (rem.startsWith("#")) {
    const m = /^#([A-Za-z0-9_-]+)(.*)$/.exec(rem);
    if (!m || el.id !== m[1]) return false;
    rem = m[2];
    if (!rem) return true;
  }
  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rem);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rem = rem.slice(tagMatch[0].length);
  }
  while (rem.length > 0) {
    if (rem.startsWith(".")) {
      const cm = /^\.([A-Za-z0-9_-]+)/.exec(rem);
      if (!cm || !el.classList.contains(cm[1])) return false;
      rem = rem.slice(cm[0].length);
    } else if (rem.startsWith("[")) {
      const am = /^\[([a-zA-Z0-9_:-]+)(?:([*^$]?=)['"]?([^'"\]]*)['"]?)?\]/.exec(rem);
      if (!am) return false;
      const [, attr, op, val] = am;
      const actual = el.getAttribute(attr);
      if (!op) {
        if (actual === null) return false;
      } else if (op === "=") {
        if (actual !== val) return false;
      } else if (op === "*=") {
        if (actual === null || !actual.includes(val)) return false;
      } else if (op === "^=") {
        if (actual === null || !actual.startsWith(val)) return false;
      } else if (op === "$=") {
        if (actual === null || !actual.endsWith(val)) return false;
      }
      rem = rem.slice(am[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  const parts = String(selector || "").split(",");
  for (const raw of parts) {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    if (!matchesSingle(el, tokens[tokens.length - 1])) continue;
    let ok = true;
    let cur = el.parentElement;
    for (let i = tokens.length - 2; i >= 0; i--) {
      while (cur && !matchesSingle(cur, tokens[i])) cur = cur.parentElement;
      if (!cur) {
        ok = false;
        break;
      }
      cur = cur.parentElement;
    }
    if (ok) return true;
  }
  return false;
}

function queryAll(root, selector) {
  const results = [];
  function walk(node) {
    for (const child of node.children || []) {
      if (matchesSelector(child, selector)) results.push(child);
      walk(child);
    }
  }
  walk(root);
  return results;
}

function createSandbox(settings) {
  const htmlEl = createMockElement("html", { lang: "en", "data-mt-home": "1" });
  const headEl = createMockElement("head");
  const bodyEl = createMockElement("body");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const bootEvents = [];
  const docListeners = {};
  let mutationCb = null;
  let fakeNow = 1_700_000_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const storage = new Map();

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
    timers.set(id, { id, fireAt: fakeNow + Math.max(0, Number(ms) || 0), delay: Math.max(0, Number(ms) || 0), isInterval, cb });
    return id;
  }

  function advanceBy(ms) {
    const target = fakeNow + ms;
    let guard = 0;
    while (guard++ < 500) {
      let next = null;
      for (const t of timers.values()) {
        if (t.fireAt <= target && (!next || t.fireAt < next.fireAt)) next = t;
      }
      if (!next) break;
      fakeNow = next.fireAt;
      if (next.isInterval) next.fireAt = fakeNow + Math.max(10, next.delay);
      else timers.delete(next.id);
      next.cb();
    }
    fakeNow = target;
  }

  class MockXHR {
    constructor() {
      this._listeners = {};
      this.readyState = 0;
      this.status = 0;
      this._responseText = "";
    }
    get responseText() {
      return this._responseText;
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    send(body) {
      this._body = body;
    }
    addEventListener(evt, fn) {
      (this._listeners[evt] ||= []).push(fn);
    }
    _fireLoad() {
      for (const fn of this._listeners.load || []) fn();
      for (const fn of this._listeners.loadend || []) fn();
    }
  }

  const documentObj = {
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    readyState: "complete",
    hidden: false,
    visibilityState: "visible",
    styleSheets: [],
    createElement(tag) {
      return createMockElement(tag);
    },
    getElementById(id) {
      return queryAll(htmlEl, `#${id}`)[0] || null;
    },
    querySelector(sel) {
      return htmlEl.querySelector(sel);
    },
    querySelectorAll(sel) {
      return htmlEl.querySelectorAll(sel);
    },
    addEventListener(evt, fn) {
      (docListeners[evt] ||= []).push(fn);
    },
    removeEventListener() {},
    dispatchEvent() {},
    elementFromPoint() {
      return null;
    },
  };

  const localStorageObj = {
    getItem(k) {
      return storage.has(k) ? storage.get(k) : null;
    },
    setItem(k, v) {
      storage.set(k, String(v));
    },
    removeItem(k) {
      storage.delete(k);
    },
  };

  const windowObj = {
    __ROBIN_SETTINGS__: { ...settings },
    __ROBIN_BOOT_NONCE__: "nonce-test",
    innerWidth: 390,
    innerHeight: 844,
    scrollY: 0,
    location: {
      href: "https://x.com/home",
      origin: "https://x.com",
      pathname: "/home",
      hostname: "x.com",
    },
    history: {
      pushState() {},
      replaceState() {},
    },
    navigator: { onLine: true, userAgent: "iPhone" },
    document: documentObj,
    localStorage: localStorageObj,
    sessionStorage: localStorageObj,
    XMLHttpRequest: MockXHR,
    fetch: () => Promise.resolve({ ok: true, text: () => Promise.resolve("{}") }),
    getComputedStyle: () => ({ position: "static", display: "block", pointerEvents: "auto" }),
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (cb) => scheduleTimer(cb, 16, false),
    cancelAnimationFrame: (id) => timers.delete(id),
    setTimeout: (cb, ms) => scheduleTimer(cb, ms, false),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (cb, ms) => scheduleTimer(cb, ms, true),
    clearInterval: (id) => timers.delete(id),
    MutationObserver: class {
      constructor(cb) {
        mutationCb = cb;
      }
      observe() {}
      disconnect() {}
    },
    webkit: {
      messageHandlers: {
        mtBoot: {
          postMessage(msg) {
            bootEvents.push(msg);
          },
        },
      },
    },
    Date: FakeDate,
  };
  windowObj.window = windowObj;

  const ctx = vm.createContext({
    window: windowObj,
    document: documentObj,
    location: windowObj.location,
    history: windowObj.history,
    navigator: windowObj.navigator,
    localStorage: localStorageObj,
    sessionStorage: localStorageObj,
    XMLHttpRequest: MockXHR,
    MutationObserver: windowObj.MutationObserver,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    cancelAnimationFrame: windowObj.cancelAnimationFrame,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
    Date: FakeDate,
    console,
    URL,
    Event: class {},
    KeyboardEvent: class {},
    BigInt,
  });

  vm.runInContext(filterCode, ctx);

  function triggerMutation(node) {
    if (mutationCb) mutationCb([{ type: "childList", addedNodes: [node || bodyEl] }]);
  }

  function emitGql(op, variables) {
    const xhr = new windowObj.XMLHttpRequest();
    xhr.open(
      "POST",
      `https://x.com/i/api/graphql/abc123456789/${op}`
    );
    xhr.send(JSON.stringify({ variables }));
    xhr.readyState = 4;
    xhr.status = 200;
    xhr._responseText = JSON.stringify({
      data: { home: { home_timeline_urt: { instructions: [] } } },
    });
    xhr._fireLoad();
  }

  function dispatchDocClick(target) {
    for (const fn of docListeners.click || []) fn({ target });
  }

  return {
    htmlEl,
    bodyEl,
    windowObj,
    bootEvents,
    localStorageObj,
    advanceBy,
    triggerMutation,
    emitGql,
    dispatchDocClick,
  };
}

function addHomeTabs(bodyEl, selected) {
  const tablist = createMockElement("div", {
    "data-testid": "ScrollSnap-List",
    role: "tablist",
  });
  const forYou = createMockElement("div", {
    role: "tab",
    "aria-selected": selected === "forYou" ? "true" : "false",
  });
  forYou.textContent = "For you";

  const following = createMockElement("div", {
    role: "tab",
    "aria-selected": selected === "following" ? "true" : "false",
    "aria-haspopup": "menu",
  });
  following.textContent = "Following";

  const tech = createMockElement("div", {
    role: "tab",
    "aria-selected": selected === "tech" ? "true" : "false",
  });
  tech.textContent = "Tech";

  tablist.appendChild(forYou);
  tablist.appendChild(following);
  tablist.appendChild(tech);
  bodyEl.appendChild(tablist);
  return { tablist, forYou, following, tech };
}

function addTweet(bodyEl, statusId, isoTime) {
  const cell = createMockElement("div", { "data-testid": "cellInnerDiv" });
  const art = createMockElement("article", { "data-testid": "tweet" });
  const link = createMockElement("a", { href: `/alice/status/${statusId}` });
  const time = createMockElement("time", { datetime: isoTime });
  time.textContent = "1m";
  link.appendChild(time);
  art.appendChild(link);
  cell.appendChild(art);
  bodyEl.appendChild(cell);
  return { cell, art };
}

function addSortSheet(bodyEl, checkedOption) {
  const layers = createMockElement("div", { id: "layers" });
  const menu = createMockElement("div", { role: "menu" });
  const header = createMockElement("div");
  header.textContent = "Sort by";
  const popular = createMockElement("div", {
    role: "menuitemradio",
    "aria-checked": checkedOption === "popular" ? "true" : "false",
  });
  popular.textContent = "Popular";
  const recent = createMockElement("div", {
    role: "menuitemradio",
    "aria-checked": checkedOption === "recent" ? "true" : "false",
  });
  recent.textContent = "Recent";
  const cancel = createMockElement("div", { role: "button" });
  cancel.textContent = "Cancel";
  menu.appendChild(header);
  menu.appendChild(popular);
  menu.appendChild(recent);
  menu.appendChild(cancel);
  layers.appendChild(menu);
  bodyEl.appendChild(layers);
  return { layers, menu, popular, recent, cancel };
}

function runTests() {
  // 1. Byte-for-byte parity between iOS and Android filter-core.js
  assert.strictEqual(
    fs.readFileSync(IOS_FILTER_PATH, "utf8"),
    fs.readFileSync(ANDROID_FILTER_PATH, "utf8"),
    "iOS and Android filter-core.js must be identical"
  );

  // 2. Following (popular) confirms immediately when HomeLatestTimeline has enableRanking:true
  {
    const sb = createSandbox({
      forceFollowing: true,
      hideForYouTab: true,
      preferLatest: false,
      preferPopular: true,
      hidePageHeader: true,
    });
    const { following } = addHomeTabs(sb.bodyEl, "following");
    addTweet(sb.bodyEl, "2000000001", "2026-12-25T04:00:00.000Z");

    sb.emitGql("HomeLatestTimeline", { enableRanking: true });
    sb.triggerMutation();
    sb.advanceBy(200);

    assert.strictEqual(sb.windowObj.__ROBIN_LATEST_OK__, true);
    assert.strictEqual(following.clickCount, 0, "Should not open Sort by sheet when already Popular");
    assert.strictEqual(sb.bootEvents.length, 1, "Boot should reveal immediately");
  }

  // 3. Following (popular) opens Sort by sheet and clicks Popular when HomeLatestTimeline has enableRanking:false
  {
    const sb = createSandbox({
      forceFollowing: true,
      hideForYouTab: true,
      preferLatest: false,
      preferPopular: true,
      hidePageHeader: true,
    });
    const { following } = addHomeTabs(sb.bodyEl, "following");
    addTweet(sb.bodyEl, "2000000002", "2026-12-25T04:00:00.000Z");

    let sheet = null;
    following._onClick = () => {
      sheet = addSortSheet(sb.bodyEl, "recent");
      sheet.popular._onClick = () => {
        sheet.layers.remove();
        sb.emitGql("HomeLatestTimeline", { enableRanking: true });
      };
    };

    sb.emitGql("HomeLatestTimeline", { enableRanking: false });
    sb.triggerMutation();
    sb.advanceBy(200);

    assert.strictEqual(following.clickCount, 1, "Should click Following tab to open Sort by sheet");
    assert.ok(sheet, "Sort by sheet should have been opened");

    sb.triggerMutation();
    sb.advanceBy(200);

    assert.strictEqual(sheet.popular.clickCount, 1, "Should click Popular in Sort by sheet");
    assert.strictEqual(sheet.recent.clickCount, 0, "Should not click Recent in Popular mode");
    assert.strictEqual(sb.windowObj.__ROBIN_LATEST_OK__, true, "Should confirm after Popular request");
    assert.strictEqual(sb.bootEvents.length, 1, "Boot should reveal once Popular is confirmed");
  }

  // 4. Following (popular) does NOT falsely confirm from HomeTimeline (For You) enableRanking:true
  {
    const sb = createSandbox({
      forceFollowing: true,
      hideForYouTab: true,
      preferLatest: false,
      preferPopular: true,
      hidePageHeader: true,
    });
    const { forYou, following } = addHomeTabs(sb.bodyEl, "forYou");
    addTweet(sb.bodyEl, "2000000003", "2026-12-25T04:00:00.000Z");

    // Step 1: X initially loads For You (ranked). Clicking Following switches the tab,
    // but HomeLatestTimeline hasn't responded yet.
    let sheetOpened = false;
    let popularClicked = false;
    following._onClick = () => {
      forYou.setAttribute("aria-selected", "false");
      following.setAttribute("aria-selected", "true");
      following._onClick = () => {
        sheetOpened = true;
        const sheet = addSortSheet(sb.bodyEl, "recent");
        sheet.popular._onClick = () => {
          popularClicked = true;
          sheet.layers.remove();
          sb.emitGql("HomeLatestTimeline", { enableRanking: true });
        };
      };
    };

    sb.emitGql("HomeTimeline", { enableRanking: true });
    sb.triggerMutation();
    sb.advanceBy(100);

    // HomeTimeline is ranked (__ROBIN_HOME_RANKED__ === true), but HomeLatestTimeline
    // has NOT responded yet — must NOT falsely confirm Following Popular!
    assert.strictEqual(sb.windowObj.__ROBIN_HOME_RANKED__, true);
    assert.strictEqual(sb.windowObj.__ROBIN_FOLLOWING_RANKED__, null);
    assert.strictEqual(
      sb.windowObj.__ROBIN_LATEST_OK__,
      false,
      "HomeTimeline enableRanking:true must not falsely confirm Following Popular"
    );
    assert.strictEqual(sb.bootEvents.length, 0, "Boot must stay covered until Following Popular settles");

    // Step 2: Following responds with Recent (enableRanking: false); filter-core must
    // open Sort by and switch to Popular.
    sb.emitGql("HomeLatestTimeline", { enableRanking: false });
    sb.triggerMutation();
    sb.advanceBy(200);
    assert.strictEqual(sheetOpened, true, "Should open Sort by sheet after Following loads Recent");

    // Simulate DOM mutation from X mounting the Sort by sheet
    sb.triggerMutation();
    sb.advanceBy(200);

    assert.strictEqual(popularClicked, true, "Should click Popular in Sort by sheet");
    assert.strictEqual(sb.windowObj.__ROBIN_FOLLOWING_RANKED__, true);
    assert.strictEqual(sb.windowObj.__ROBIN_LATEST_OK__, true);
    assert.strictEqual(sb.bootEvents.length, 1, "Boot should reveal once Following switches to Popular");
  }

  // 5. Following (by time) still clicks Recent when HomeLatestTimeline has enableRanking:true
  {
    const sb = createSandbox({
      forceFollowing: true,
      hideForYouTab: true,
      preferLatest: true,
      preferPopular: false,
      hidePageHeader: true,
    });
    const { following } = addHomeTabs(sb.bodyEl, "following");
    addTweet(sb.bodyEl, "2000000004", "2026-12-25T04:00:00.000Z");

    let sheet = null;
    following._onClick = () => {
      sheet = addSortSheet(sb.bodyEl, "popular");
      sheet.recent._onClick = () => {
        sheet.layers.remove();
        sb.emitGql("HomeLatestTimeline", { enableRanking: false });
      };
    };

    sb.emitGql("HomeLatestTimeline", { enableRanking: true });
    sb.triggerMutation();
    sb.advanceBy(200);
    assert.strictEqual(following.clickCount, 1);

    sb.triggerMutation();
    sb.advanceBy(200);
    assert.strictEqual(sheet.recent.clickCount, 1, "Should click Recent in Following (by time) mode");
    assert.strictEqual(sheet.popular.clickCount, 0);
    assert.strictEqual(sb.windowObj.__ROBIN_LATEST_OK__, true);
    assert.strictEqual(sb.bootEvents.length, 1);
  }

  // 6. Returning to Following tab from a category tab does NOT reopen Sort by menu when already Popular
  {
    const sb = createSandbox({
      forceFollowing: true,
      hideForYouTab: true,
      preferLatest: false,
      preferPopular: true,
      hidePageHeader: false,
    });
    const { following, tech } = addHomeTabs(sb.bodyEl, "following");
    addTweet(sb.bodyEl, "2000000005", "2026-12-25T04:00:00.000Z");

    sb.emitGql("HomeLatestTimeline", { enableRanking: true });
    sb.triggerMutation();
    sb.advanceBy(200);
    assert.strictEqual(sb.windowObj.__ROBIN_LATEST_OK__, true);

    // User switches to Tech tab (which fetches another timeline), then returns to cached Following
    following.setAttribute("aria-selected", "false");
    tech.setAttribute("aria-selected", "true");
    sb.dispatchDocClick(tech);
    sb.advanceBy(200);

    tech.setAttribute("aria-selected", "false");
    following.setAttribute("aria-selected", "true");
    sb.dispatchDocClick(following);
    sb.advanceBy(400);

    assert.strictEqual(sb.windowObj.__ROBIN_LATEST_OK__, true);
    assert.strictEqual(
      following.clickCount,
      0,
      "Returning to Following when already Popular must not reopen Sort by sheet"
    );
  }

  // 7. Caught-up marker is suppressed in Following (popular) mode
  {
    const sb = createSandbox({
      forceFollowing: true,
      hideForYouTab: true,
      preferLatest: false,
      preferPopular: true,
      hidePageHeader: true,
    });
    addHomeTabs(sb.bodyEl, "following");
    sb.localStorageObj.setItem("robin_target_marker_id", "2000000010");
    sb.localStorageObj.setItem("robin_target_marker_time", String(Date.parse("2026-12-25T03:00:00.000Z")));
    addTweet(sb.bodyEl, "2000000020", "2026-12-25T04:00:00.000Z");
    addTweet(sb.bodyEl, "2000000010", "2026-12-25T03:00:00.000Z");

    sb.emitGql("HomeLatestTimeline", { enableRanking: true });
    sb.triggerMutation();
    sb.advanceBy(300);

    assert.strictEqual(
      sb.bodyEl.querySelector("#robin-caught-up-marker"),
      null,
      "Caught-up marker must not render in Following (popular) mode"
    );
  }

  console.log("ALL FOLLOWING ORDER TESTS PASSED!");
}

runTests();
