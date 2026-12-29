#!/usr/bin/env node
/**
 * Regression tests for X header chrome and Compose FAB hiding across both
 * legacy X mobile DOM (TopNavBar / role="banner" / FloatingActionButton_compose)
 * and X's newer Tailwind mobile shell (main header.x-page-header-surface /
 * sticky button[aria-label="Post"]).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO_ROOT = path.resolve(__dirname, "..");
const CSS_PATH = path.join(REPO_ROOT, "ios/Robin/Resources/x-filter/filter-core.css");
const JS_PATH = path.join(REPO_ROOT, "ios/Robin/Resources/x-filter/filter-core.js");
const ANDROID_CSS_PATH = path.join(REPO_ROOT, "android/app/src/main/assets/x-filter/filter-core.css");
const ANDROID_JS_PATH = path.join(REPO_ROOT, "android/app/src/main/assets/x-filter/filter-core.js");

function createMockElement(tagName, attrs = {}, opts = {}) {
  const attributes = { ...attrs };
  const classSet = new Set(
    String(attrs.class || "")
      .split(/\s+/)
      .filter(Boolean)
  );
  const children = [];
  let parentElement = null;
  let rect = opts.rect || { top: 0, bottom: 50, left: 0, right: 390, width: 390, height: 50 };
  const computed = { position: "static", pointerEvents: "auto", display: "block", ...(opts.computed || {}) };
  const styleProps = {};
  const stylePrios = {};

  const el = {
    tagName: tagName.toUpperCase(),
    nodeType: 1,
    get children() {
      return children;
    },
    get childNodes() {
      return children;
    },
    get parentElement() {
      return parentElement;
    },
    set parentElement(p) {
      parentElement = p;
    },
    get offsetHeight() {
      return styleProps.display === "none" ? 0 : rect.height;
    },
    textContent: opts.textContent || "",
    get innerText() {
      return opts.textContent || "";
    },
    style: {
      setProperty(prop, val, prio = "") {
        styleProps[prop] = String(val);
        stylePrios[prop] = String(prio || "");
      },
      removeProperty(prop) {
        delete styleProps[prop];
        delete stylePrios[prop];
      },
      getPropertyValue(prop) {
        return styleProps[prop] || "";
      },
      getPropertyPriority(prop) {
        return stylePrios[prop] || "";
      },
      get display() {
        return styleProps.display || "";
      },
      set display(v) {
        styleProps.display = String(v);
      },
    },
    classList: {
      add(...cs) {
        cs.forEach((c) => classSet.add(c));
      },
      remove(...cs) {
        cs.forEach((c) => classSet.delete(c));
      },
      contains(c) {
        return classSet.has(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) {
            classSet.delete(c);
            return false;
          }
          classSet.add(c);
          return true;
        }
        if (force) classSet.add(c);
        else classSet.delete(c);
        return !!force;
      },
    },
    getAttribute(name) {
      if (name === "class") return Array.from(classSet).join(" ");
      return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null;
    },
    setAttribute(name, val) {
      attributes[name] = String(val);
      if (name === "class") {
        classSet.clear();
        String(val)
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classSet.add(c));
      }
    },
    removeAttribute(name) {
      delete attributes[name];
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name);
    },
    appendChild(child) {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = el;
      children.push(child);
      return child;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    matches(selector) {
      return matchesSimpleSelector(el, selector);
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (matchesSimpleSelector(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    getBoundingClientRect() {
      return rect;
    },
    setMockRect(r) {
      rect = r;
    },
    get _computed() {
      return computed;
    },
    querySelector(selector) {
      return queryAll(el, selector)[0] || null;
    },
    querySelectorAll(selector) {
      return queryAll(el, selector);
    },
  };
  return el;
}

function matchesSingleToken(el, token) {
  token = token.trim();
  if (!token) return false;
  let rest = token;

  // Attribute selectors: [attr] or [attr="val"] or [attr*="val"]
  const attrMatches = [];
  rest = rest.replace(/\[([^\]]+)\]/g, (_, inner) => {
    attrMatches.push(inner);
    return "";
  });

  // Class selectors: .cls
  const classes = [];
  rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls) => {
    classes.push(cls);
    return "";
  });

  // ID selector: #id
  let expectedId = null;
  rest = rest.replace(/#([a-zA-Z0-9_-]+)/g, (_, id) => {
    expectedId = id;
    return "";
  });

  // Tag name
  const tag = rest.trim().toUpperCase();
  if (tag && el.tagName !== tag) return false;
  if (expectedId !== null && el.getAttribute("id") !== expectedId) return false;

  for (const cls of classes) {
    if (!el.classList.contains(cls)) return false;
  }

  for (const raw of attrMatches) {
    const m = raw.match(/^([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]*)")?$/);
    if (!m) return false;
    const [, name, op, val] = m;
    const actual = el.getAttribute(name);
    if (!op) {
      if (actual === null) return false;
    } else if (op === "=") {
      if (actual !== val) return false;
    } else if (op === "*=") {
      if (actual === null || !actual.includes(val)) return false;
    }
  }
  return true;
}

function matchesSimpleSelector(el, selectorList) {
  const parts = selectorList.split(",").map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const chain = part.split(/\s+/).filter(Boolean);
    if (chain.length === 1) {
      if (matchesSingleToken(el, chain[0])) return true;
    } else if (chain.length === 2) {
      if (!matchesSingleToken(el, chain[1])) continue;
      let anc = el.parentElement;
      while (anc) {
        if (matchesSingleToken(anc, chain[0])) return true;
        anc = anc.parentElement;
      }
    }
  }
  return false;
}

function queryAll(root, selectorList) {
  const results = [];
  const seen = new Set();
  function walk(node) {
    for (const child of node.children) {
      if (!seen.has(child) && matchesSimpleSelector(child, selectorList)) {
        seen.add(child);
        results.push(child);
      }
      walk(child);
    }
  }
  walk(root);
  return results;
}

function createSandbox(settingsOverrides = {}) {
  const docEl = createMockElement("html");
  const headEl = createMockElement("head");
  const bodyEl = createMockElement("body");
  docEl.appendChild(headEl);
  docEl.appendChild(bodyEl);

  const timers = [];
  const doc = {
    documentElement: docEl,
    head: headEl,
    body: bodyEl,
    hidden: false,
    readyState: "complete",
    createElement: (tag) => createMockElement(tag),
    getElementById: () => null,
    querySelector: (sel) => queryAll(docEl, sel)[0] || null,
    querySelectorAll: (sel) => queryAll(docEl, sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  let now = 1_700_000_000_000;
  const FakeDate = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  };

  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Date: FakeDate,
    location: {
      hostname: "x.com",
      pathname: "/home",
      href: "https://x.com/home",
      search: "",
    },
    history: {
      pushState() {},
      replaceState() {},
    },
    navigator: { onLine: true, userAgent: "iPhone" },
    innerWidth: 390,
    innerHeight: 844,
    scrollY: 0,
    document: doc,
    Node: { ELEMENT_NODE: 1 },
    Element: function () {},
    WeakSet,
    WeakMap,
    Map,
    Set,
    RegExp,
    JSON,
    Math,
    URL,
    Promise,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    performance: { now: () => now - 1_700_000_000_000, mark() {}, measure() {} },
    getComputedStyle: (el) => el._computed || { position: "static", pointerEvents: "auto" },
    requestAnimationFrame: (cb) => {
      cb();
      return 1;
    },
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, at: now + (ms || 0), cancelled: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cancelled = true;
    },
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addListener() {}, removeListener() {} }),
    __ROBIN_SETTINGS__: {
      forceFollowing: true,
      hideForYouTab: true,
      hidePromoted: true,
      preferLatest: true,
      hideWhoToFollow: true,
      hideLiveContent: true,
      hideOpenAppNags: true,
      hidePageHeader: false,
      hideKeywords: [],
      allowedLanguages: [],
      forYouQualityFilter: "off",
      ...settingsOverrides,
    },
    webkit: { messageHandlers: { mtBoot: { postMessage() {} } } },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const jsCode = fs.readFileSync(JS_PATH, "utf8");
  vm.runInNewContext(jsCode, sandbox);

  return {
    sandbox,
    docEl,
    bodyEl,
    advanceBy(ms) {
      const target = now + ms;
      while (true) {
        const next = timers
          .filter((t) => !t.cancelled && t.at <= target)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        next.cancelled = true;
        now = next.at;
        next.fn();
      }
      now = target;
    },
  };
}

function runTests() {
  const iosCss = fs.readFileSync(CSS_PATH, "utf8");
  const iosJs = fs.readFileSync(JS_PATH, "utf8");
  const androidCss = fs.readFileSync(ANDROID_CSS_PATH, "utf8");
  const androidJs = fs.readFileSync(ANDROID_JS_PATH, "utf8");

  // 1. iOS and Android x-filter assets must stay identical
  assert.strictEqual(iosCss, androidCss, "iOS and Android filter-core.css must match");
  assert.strictEqual(iosJs, androidJs, "iOS and Android filter-core.js must match");

  // 2. CSS rules cover both legacy TopNavBar/banner and new Tailwind mobile header + FAB
  assert.ok(
    iosCss.includes("main header.x-page-header-surface"),
    "filter-core.css must target X's new main header.x-page-header-surface"
  );
  assert.ok(
    iosCss.includes('button[aria-label="Post"].pointer-events-auto.size-12'),
    "filter-core.css must hide X's new mobile Compose FAB button"
  );
  assert.ok(
    iosCss.includes('div.pointer-events-none.sticky:has(> button[aria-label="Post"])'),
    "filter-core.css must hide X's sticky Compose FAB wrapper"
  );

  // 3. New X mobile header: X logo / Subscribe row hidden after boot while tablist stays visible
  {
    const sb = createSandbox({ hidePageHeader: false });
    const main = createMockElement("main");
    const header = createMockElement("header", { class: "x-page-header-surface sticky top-0" });
    const srH1 = createMockElement("h1", {}, { rect: { top: 0, bottom: 1, left: 0, right: 1, width: 1, height: 1 } });
    const logoRow = createMockElement("div", {}, { rect: { top: 0, bottom: 53, left: 0, right: 390, width: 390, height: 53 } });
    const subscribeLink = createMockElement("a", { href: "/i/premium_sign_up" }, { textContent: "Subscribe" });
    logoRow.appendChild(subscribeLink);

    const tabsWrap = createMockElement("div", {}, { rect: { top: 53, bottom: 109, left: 0, right: 390, width: 390, height: 56 } });
    const tablist = createMockElement("div", { role: "tablist" });
    tabsWrap.appendChild(tablist);

    header.appendChild(srH1);
    header.appendChild(logoRow);
    header.appendChild(tabsWrap);
    main.appendChild(header);
    sb.bodyEl.appendChild(main);

    // Trigger boot timeout where X never sent HomeTimeline / ranked signal
    sb.advanceBy(6000);

    assert.strictEqual(
      sb.docEl.getAttribute("data-mt-boot-ready"),
      "1",
      "Boot should be marked ready after timeout"
    );
    assert.strictEqual(
      sb.docEl.getAttribute("data-mt-defer-feed-chrome"),
      null,
      "data-mt-defer-feed-chrome must clear after revealBoot() even when homeRanked stays null"
    );
    assert.strictEqual(
      logoRow.getAttribute("data-mt-robin-hide"),
      "1",
      "X logo / Subscribe row in new header must be hidden"
    );
    assert.strictEqual(
      logoRow.style.display,
      "none",
      "X logo / Subscribe row must have display: none"
    );
    assert.strictEqual(
      srH1.getAttribute("data-mt-robin-hide"),
      "1",
      "Non-tablist sibling h1 in new header must be hidden"
    );
    assert.strictEqual(
      header.getAttribute("data-mt-robin-hide"),
      null,
      "Header root containing tablist must remain visible"
    );
    assert.strictEqual(
      tabsWrap.getAttribute("data-mt-robin-hide"),
      null,
      "Tablist wrapper must remain visible when hidePageHeader=false"
    );
  }

  // 4. Legacy TopNavBar still peels off avatar/logo/Subscribe while keeping tablist
  {
    const sb = createSandbox({ hidePageHeader: false });
    const bar = createMockElement("div", { "data-testid": "TopNavBar" });
    const logoRow = createMockElement("div", {}, { rect: { top: 0, bottom: 53, left: 0, right: 390, width: 390, height: 53 } });
    const tabsWrap = createMockElement("div", {}, { rect: { top: 53, bottom: 100, left: 0, right: 390, width: 390, height: 47 } });
    const tablist = createMockElement("div", { "data-testid": "ScrollSnap-List", role: "tablist" });
    tabsWrap.appendChild(tablist);
    bar.appendChild(logoRow);
    bar.appendChild(tabsWrap);
    sb.bodyEl.appendChild(bar);

    sb.advanceBy(6000);

    assert.strictEqual(logoRow.getAttribute("data-mt-robin-hide"), "1", "Legacy TopNavBar logo row must be hidden");
    assert.strictEqual(tabsWrap.getAttribute("data-mt-robin-hide"), null, "Legacy TopNavBar tab row must remain visible");
  }

  // 5. New X Compose FAB is hidden while inline composer "Post" submit button is preserved
  {
    const sb = createSandbox({ hidePageHeader: false });
    const stickyWrap = createMockElement(
      "div",
      { class: "pointer-events-none sticky" },
      { computed: { position: "sticky", pointerEvents: "none" } }
    );
    const fabBtn = createMockElement(
      "button",
      { "aria-label": "Post", class: "pointer-events-auto size-12" },
      { rect: { top: 712, bottom: 760, left: 326, right: 374, width: 48, height: 48 } }
    );
    stickyWrap.appendChild(fabBtn);

    const inlineForm = createMockElement("div", {}, { computed: { position: "static", pointerEvents: "auto" } });
    const inlineSubmit = createMockElement(
      "button",
      { "aria-label": "Post" },
      { rect: { top: 120, bottom: 156, left: 290, right: 360, width: 70, height: 36 } }
    );
    inlineForm.appendChild(inlineSubmit);

    sb.bodyEl.appendChild(stickyWrap);
    sb.bodyEl.appendChild(inlineForm);

    sb.advanceBy(6000);

    assert.strictEqual(
      stickyWrap.getAttribute("data-mt-robin-hide"),
      "1",
      "New X mobile Compose FAB sticky wrapper must be hidden"
    );
    assert.strictEqual(
      inlineForm.getAttribute("data-mt-robin-hide"),
      null,
      "Inline composer wrapper must NOT be hidden"
    );
    assert.strictEqual(
      inlineSubmit.getAttribute("data-mt-robin-hide"),
      null,
      "Inline composer Post button must NOT be hidden"
    );
  }

  // 6. Wide-screen full width: no 840px cap in CSS or JS
  assert.ok(
    !iosCss.includes("840px"),
    "filter-core.css must not cap primaryColumn at 840px"
  );
  assert.ok(
    !iosJs.includes("840px"),
    "filter-core.js must not cap primaryColumn at 840px"
  );
  assert.ok(
    iosCss.includes("--x-timeline-max-width: 100% !important;") &&
      iosCss.includes("--x-main-column-width: 100% !important;") &&
      iosCss.includes('[class*="x-timeline-max-width"]') &&
      iosCss.includes('[class*="x-main-column-width"]'),
    "filter-core.css must widen x-web timeline/column width caps across all home tabs (including topics)"
  );
  assert.ok(
    iosCss.includes("@media (min-width: 768px)") &&
      iosCss.includes("padding-left: clamp(16px, 2.5vw, 36px) !important;") &&
      iosCss.includes("padding-right: clamp(16px, 2.5vw, 36px) !important;"),
    "filter-core.css must add gentle horizontal padding on wide screens"
  );

  // 7. Legacy primaryColumn expands to full width with zero horizontal margins
  {
    const sb = createSandbox({ hidePageHeader: false });
    const main = createMockElement("main", { role: "main" });
    const col = createMockElement(
      "div",
      { "data-testid": "primaryColumn" },
      {
        rect: { top: 0, bottom: 900, left: 200, right: 800, width: 600, height: 900 },
        computed: { display: "flex", position: "relative", maxWidth: "600px", width: "600px", borderLeftWidth: "1px", borderRightWidth: "1px" },
      }
    );
    main.appendChild(col);
    sb.bodyEl.appendChild(main);
    sb.advanceBy(6000);

    assert.strictEqual(col.style.getPropertyValue("max-width"), "none", "primaryColumn max-width must be none");
    assert.strictEqual(col.style.getPropertyValue("width"), "100%", "primaryColumn width must be 100%");
    assert.strictEqual(col.style.getPropertyValue("margin-left"), "0", "primaryColumn margin-left must be 0");
    assert.strictEqual(col.style.getPropertyValue("margin-right"), "0", "primaryColumn margin-right must be 0");
    assert.strictEqual(col.style.getPropertyValue("border-left"), "none", "primaryColumn border-left must be none");
    assert.strictEqual(col.style.getPropertyValue("border-right"), "none", "primaryColumn border-right must be none");
  }

  // 8. x-web wide-screen layout: expand max-width wrapper, hide side rails, preserve dialogs, restore on leave-home
  {
    const sb = createSandbox({ hidePageHeader: false });
    const row = createMockElement(
      "div",
      {},
      {
        rect: { top: 0, bottom: 900, left: 0, right: 1200, width: 1200, height: 900 },
        computed: { display: "flex", flexDirection: "row", position: "static" },
      }
    );
    const leftRail = createMockElement(
      "header",
      {},
      {
        rect: { top: 0, bottom: 900, left: 0, right: 275, width: 275, height: 900 },
        computed: { display: "flex", position: "sticky" },
      }
    );
    leftRail.appendChild(createMockElement("a", { href: "/home" }));

    const main = createMockElement(
      "main",
      {},
      {
        rect: { top: 0, bottom: 900, left: 275, right: 875, width: 600, height: 900 },
        computed: { display: "block", position: "relative", maxWidth: "600px", width: "600px", borderLeftWidth: "1px", borderRightWidth: "1px" },
      }
    );
    main.style.setProperty("max-width", "600px");

    const feedWrap = createMockElement(
      "div",
      {},
      {
        rect: { top: 0, bottom: 900, left: 275, right: 875, width: 600, height: 900 },
        computed: { display: "block", position: "relative", maxWidth: "600px", width: "600px" },
      }
    );
    const art = createMockElement("article");
    art.appendChild(createMockElement("a", { href: "/user/status/12345" }));
    feedWrap.appendChild(art);
    main.appendChild(feedWrap);

    const rightRail = createMockElement(
      "aside",
      {},
      {
        rect: { top: 0, bottom: 900, left: 875, right: 1200, width: 325, height: 900 },
        computed: { display: "block", position: "relative" },
      }
    );
    const dialog = createMockElement(
      "div",
      { role: "dialog" },
      {
        rect: { top: 0, bottom: 900, left: 900, right: 1200, width: 300, height: 900 },
        computed: { display: "block", position: "relative" },
      }
    );

    row.appendChild(leftRail);
    row.appendChild(main);
    row.appendChild(rightRail);
    row.appendChild(dialog);
    sb.bodyEl.appendChild(row);

    sb.advanceBy(6000);

    assert.strictEqual(feedWrap.style.getPropertyValue("max-width"), "none", "x-web feed wrapper max-width must be none");
    assert.strictEqual(feedWrap.style.getPropertyValue("width"), "100%", "x-web feed wrapper width must be 100%");
    assert.strictEqual(main.style.getPropertyValue("max-width"), "none", "x-web main max-width must be none");
    assert.strictEqual(main.style.getPropertyValue("width"), "100%", "x-web main width must be 100%");
    assert.strictEqual(main.style.getPropertyValue("border-left"), "none", "x-web main border-left must be none");
    assert.strictEqual(leftRail.getAttribute("data-mt-robin-hide"), "1", "x-web left X logo rail must be hidden");
    assert.strictEqual(rightRail.getAttribute("data-mt-robin-hide"), "1", "x-web right aside rail must be hidden");
    assert.strictEqual(dialog.getAttribute("data-mt-robin-hide"), null, "dialog sibling must never be hidden");

    // Leave /home to a non-feed/non-status route -> original inline max-width is restored
    sb.sandbox.location.pathname = "/settings";
    sb.sandbox.location.href = "https://x.com/settings";
    sb.sandbox.__ROBIN_ON_SETTINGS__();
    assert.strictEqual(main.style.getPropertyValue("max-width"), "600px", "leaving /home to /settings must restore original inline max-width");
    assert.strictEqual(main.getAttribute("data-mt-robin-expand"), null, "leaving /home to /settings must clear data-mt-robin-expand");
  }

  // 9. CSS Grid layout container with single visible feed child expands grid-template-columns
  {
    const sb = createSandbox({ hidePageHeader: false });
    const grid = createMockElement(
      "div",
      {},
      {
        rect: { top: 0, bottom: 900, left: 0, right: 1200, width: 1200, height: 900 },
        computed: { display: "grid", position: "static" },
      }
    );
    const main = createMockElement(
      "main",
      {},
      {
        rect: { top: 0, bottom: 900, left: 300, right: 900, width: 600, height: 900 },
        computed: { display: "block", position: "relative", maxWidth: "600px", width: "600px" },
      }
    );
    const art = createMockElement("article");
    main.appendChild(art);
    grid.appendChild(main);
    sb.bodyEl.appendChild(grid);

    sb.advanceBy(6000);

    assert.strictEqual(
      grid.style.getPropertyValue("grid-template-columns"),
      "minmax(0, 1fr)",
      "single-column grid container must expand to minmax(0, 1fr)"
    );
    assert.strictEqual(
      main.style.getPropertyValue("grid-column"),
      "1 / -1",
      "single visible grid child must span 1 / -1 to override col-start-2"
    );
  }

  // 10. Post detail (/user/status/id) sets data-mt-status="1", hides side rails, expands main, keeps Post header
  {
    assert.ok(
      iosCss.includes('html[data-mt-status="1"] [class*="x-timeline-max-width"]') &&
        iosCss.includes('html[data-mt-status="1"] [class*="x-main-column-width"]') &&
        iosCss.includes('html[data-mt-status="1"] header[role="banner"]:has(nav[aria-label="Primary"])'),
      "filter-core.css must widen post detail pages and hide only the primary-nav left rail"
    );

    const sb = createSandbox({ hidePageHeader: false });
    sb.sandbox.location.pathname = "/adiprasad27/status/1234567890";
    sb.sandbox.location.href = "https://x.com/adiprasad27/status/1234567890";
    const row = createMockElement(
      "div",
      {},
      {
        rect: { top: 0, bottom: 900, left: 0, right: 1200, width: 1200, height: 900 },
        computed: { display: "flex", flexDirection: "row", position: "static" },
      }
    );
    const leftRail = createMockElement(
      "header",
      {},
      {
        rect: { top: 0, bottom: 900, left: 0, right: 275, width: 275, height: 900 },
        computed: { display: "flex", position: "sticky" },
      }
    );
    leftRail.appendChild(createMockElement("a", { href: "/home" }));

    const main = createMockElement(
      "main",
      {},
      {
        rect: { top: 0, bottom: 900, left: 275, right: 875, width: 600, height: 900 },
        computed: { display: "block", position: "relative", maxWidth: "600px", width: "600px" },
      }
    );
    const postHeader = createMockElement("header", { class: "x-page-header-surface" });
    const art = createMockElement("article");
    art.appendChild(createMockElement("a", { href: "/adiprasad27/status/1234567890" }));
    main.appendChild(postHeader);
    main.appendChild(art);

    const rightRail = createMockElement(
      "aside",
      {},
      {
        rect: { top: 0, bottom: 900, left: 875, right: 1200, width: 325, height: 900 },
        computed: { display: "block", position: "relative" },
      }
    );
    row.appendChild(leftRail);
    row.appendChild(main);
    row.appendChild(rightRail);
    sb.bodyEl.appendChild(row);

    sb.advanceBy(6000);

    assert.strictEqual(sb.docEl.getAttribute("data-mt-status"), "1", "status route must set data-mt-status=1");
    assert.strictEqual(sb.docEl.getAttribute("data-mt-home"), null, "status route must not set data-mt-home");
    assert.strictEqual(leftRail.style.getPropertyValue("display"), "none", "status route must hide left nav rail");
    assert.strictEqual(rightRail.style.getPropertyValue("display"), "none", "status route must hide right rail");
    assert.strictEqual(main.style.getPropertyValue("max-width"), "none", "status route main must expand max-width");
    assert.strictEqual(main.style.getPropertyValue("width"), "100%", "status route main must expand width to 100%");
    assert.notStrictEqual(postHeader.style.getPropertyValue("display"), "none", "status route must keep < Post header visible");
  }

  // 10. hideOpenAppNags must never hide tweets, tweetText, cards, or primaryColumn
  // when a post contains an apps.apple.com link (e.g. revealed after tapping Show more),
  // while still hiding real X open-app dialogs outside the feed.
  {
    const sb = createSandbox({ pathname: "/home", href: "https://x.com/home" });
    const primary = createMockElement("div", { "data-testid": "primaryColumn" });
    const cell = createMockElement("div", { "data-testid": "cellInnerDiv" });
    const art = createMockElement("article", { "data-testid": "tweet" });
    const tweetText = createMockElement("div", { "data-testid": "tweetText" });
    const appLink = createMockElement(
      "a",
      { href: "https://apps.apple.com/us/app/cool-app/id123456789" },
      { textContent: "Get the app on apps.apple.com" }
    );
    tweetText.appendChild(appLink);
    art.appendChild(tweetText);
    const xSelfLinkInPost = createMockElement(
      "a",
      { href: "https://apps.apple.com/us/app/x/id333903271" },
      { textContent: "Open in app" }
    );
    art.appendChild(xSelfLinkInPost);
    cell.appendChild(art);
    primary.appendChild(cell);

    // x-web style post without cellInnerDiv/tweetText sitting directly inside primaryColumn
    const xwebArt = createMockElement("article");
    const xwebStatus = createMockElement("a", { href: "/user/status/999" });
    const xwebAppLink = createMockElement(
      "a",
      { href: "https://apps.apple.com/us/app/x/id333903271" },
      { textContent: "Open app" }
    );
    xwebArt.appendChild(xwebStatus);
    xwebArt.appendChild(xwebAppLink);
    primary.appendChild(xwebArt);

    // Real open-app nag dialog outside the feed
    const nagDialog = createMockElement("div", { role: "dialog" });
    const nagLink = createMockElement(
      "a",
      { href: "https://apps.apple.com/us/app/x/id333903271" },
      { textContent: "Open app" }
    );
    nagDialog.appendChild(nagLink);

    // Real bottom-bar X nag outside the feed using twitter:// scheme
    const nagBar = createMockElement("div", { "data-testid": "BottomBar" });
    const nagScheme = createMockElement(
      "a",
      { href: "twitter://timeline" },
      { textContent: "Open in app" }
    );
    nagBar.appendChild(nagScheme);

    // Real non-X Play Store link inside a card wrapper must stay visible
    const cardCell = createMockElement("div", { "data-testid": "cellInnerDiv" });
    const cardWrap = createMockElement("div", { "data-testid": "card.wrapper" });
    const cardLink = createMockElement(
      "a",
      { href: "https://apps.apple.com/us/app/my-app/id987654321" },
      { textContent: "Get my app" }
    );
    cardWrap.appendChild(cardLink);
    cardCell.appendChild(cardWrap);
    primary.appendChild(cardCell);

    sb.bodyEl.appendChild(primary);
    sb.bodyEl.appendChild(nagDialog);
    sb.bodyEl.appendChild(nagBar);

    sb.advanceBy(6000);

    assert.notStrictEqual(primary.style.getPropertyValue("display"), "none", "primaryColumn must not be hidden by apps.apple.com link in post");
    assert.notStrictEqual(cell.style.getPropertyValue("display"), "none", "cellInnerDiv must not be hidden by apps.apple.com link in post");
    assert.notStrictEqual(tweetText.style.getPropertyValue("display"), "none", "tweetText must not be hidden by apps.apple.com link in post");
    assert.notStrictEqual(xwebArt.style.getPropertyValue("display"), "none", "x-web article must not be hidden by apps.apple.com link in post");
    assert.notStrictEqual(cardWrap.style.getPropertyValue("display"), "none", "card.wrapper must not be hidden by apps.apple.com link in post");
    assert.notStrictEqual(cardCell.style.getPropertyValue("display"), "none", "card cellInnerDiv must not be hidden by apps.apple.com link in post");
    assert.strictEqual(nagDialog.style.getPropertyValue("display"), "none", "real X open-app dialog must still be hidden");
    assert.strictEqual(nagBar.style.getPropertyValue("display"), "none", "real twitter:// nag bar must still be hidden");
  }

  // 11. Hide floating new-posts popup reminders ("Show N posts", "See new posts", classic pillLabel)
  {
    assert.ok(
      iosCss.includes('html:not([data-mt-reveal-feed-chrome="1"]) [data-mt-new-posts-hide="1"]') &&
        iosCss.includes('[data-testid="pillLabel"]') &&
        iosCss.includes('[aria-label^="New posts are available"]'),
      "filter-core.css must hide floating new-posts popup reminders"
    );

    const sb = createSandbox({ hidePageHeader: false });
    // Simulate scrolled down (so autoClickNewPostsPill does not auto-click)
    sb.docEl.scrollTop = 600;
    sb.sandbox.scrollY = 600;

    const main = createMockElement("main", { role: "main" });
    const header = createMockElement(
      "header",
      { class: "x-page-header-surface sticky top-0" },
      { computed: { position: "sticky" } }
    );
    const tablist = createMockElement("div", { role: "tablist" });
    const followingTab = createMockElement("a", { role: "tab" }, { textContent: "Following" });
    const techTab = createMockElement("a", { role: "tab" }, { textContent: "Tech" });
    tablist.appendChild(followingTab);
    tablist.appendChild(techTab);
    header.appendChild(tablist);
    main.appendChild(header);

    // x-web floating pill: fixed pointer-events-none wrapper -> inner wrapper -> button "Show 26 posts"
    const fixedWrap = createMockElement(
      "div",
      { class: "pointer-events-none fixed inset-x-0 top-14 z-30 flex justify-center" },
      { computed: { position: "fixed", pointerEvents: "none" } }
    );
    const innerWrap = createMockElement(
      "div",
      { class: "pointer-events-auto" },
      { computed: { position: "static", pointerEvents: "auto" } }
    );
    const showPostsBtn = createMockElement(
      "button",
      { type: "button", class: "rounded-full" },
      { textContent: "Show 26 posts" }
    );
    innerWrap.appendChild(showPostsBtn);
    fixedWrap.appendChild(innerWrap);
    main.appendChild(fixedWrap);

    // Classic X pill with role="status" + pillLabel + aria-label
    const classicStatus = createMockElement(
      "div",
      { role: "status", "aria-live": "polite" },
      { computed: { position: "fixed" } }
    );
    const classicBtn = createMockElement(
      "div",
      {
        role: "button",
        "aria-label": "New posts are available. Push the period key to go to the them.",
      },
      { textContent: "posted" }
    );
    const classicPillLabel = createMockElement(
      "div",
      { "data-testid": "pillLabel" },
      { textContent: "posted" }
    );
    classicBtn.appendChild(classicPillLabel);
    classicStatus.appendChild(classicBtn);
    sb.bodyEl.appendChild(classicStatus);

    // Variant buttons: aria-label masking textContent, comma counts, singular/plural, Japanese, Chinese
    const maskedAriaBtn = createMockElement(
      "button",
      { "aria-label": "Scroll to top" },
      { textContent: "Show 1,234 posts", computed: { position: "fixed" } }
    );
    const singlePostBtn = createMockElement(
      "button",
      {},
      { textContent: "Show 1 post", computed: { position: "sticky" } }
    );
    const seeNewBtn = createMockElement(
      "button",
      {},
      { textContent: "See new posts", computed: { position: "fixed" } }
    );
    const jpBtn = createMockElement(
      "button",
      {},
      { textContent: "ポストを26件表示", computed: { position: "fixed" } }
    );
    const zhBtn = createMockElement(
      "button",
      {},
      { textContent: "顯示 26 則貼文", computed: { position: "fixed" } }
    );
    sb.bodyEl.appendChild(maskedAriaBtn);
    sb.bodyEl.appendChild(singlePostBtn);
    sb.bodyEl.appendChild(seeNewBtn);
    sb.bodyEl.appendChild(jpBtn);
    sb.bodyEl.appendChild(zhBtn);

    // Exclusions that must stay visible:
    // (a) Button inside a tweet article
    const art = createMockElement("article", { "data-testid": "tweet" });
    const inTweetBtn = createMockElement("button", {}, { textContent: "Show 26 posts" });
    art.appendChild(inTweetBtn);
    main.appendChild(art);

    // (b) Robin's own "Show filtered posts" recovery banner
    const filteredBanner = createMockElement("div", { id: "robin-all-filtered-banner" });
    const filteredBtn = createMockElement(
      "button",
      { class: "robin-all-filtered-btn" },
      { textContent: "Show filtered posts" }
    );
    filteredBanner.appendChild(filteredBtn);
    main.appendChild(filteredBanner);

    // (c) Reply/thread/compose controls
    const repliesBtn = createMockElement("button", {}, { textContent: "Show more replies" });
    const threadBtn = createMockElement("button", {}, { textContent: "Show this thread" });
    const newPostComposeBtn = createMockElement(
      "button",
      { "aria-label": "New post" },
      { textContent: "New post" }
    );
    main.appendChild(repliesBtn);
    main.appendChild(threadBtn);
    main.appendChild(newPostComposeBtn);

    // (d) Static inline cellInnerDiv must NOT be hidden with display:none
    const inlineCell = createMockElement("div", { "data-testid": "cellInnerDiv" });
    const inlineShowBtn = createMockElement(
      "div",
      { role: "button" },
      { textContent: "Show 26 posts", computed: { position: "static" } }
    );
    inlineCell.appendChild(inlineShowBtn);
    main.appendChild(inlineCell);

    sb.bodyEl.appendChild(main);
    sb.advanceBy(6000);

    assert.strictEqual(
      fixedWrap.getAttribute("data-mt-new-posts-hide"),
      "1",
      "x-web floating 'Show 26 posts' fixed wrapper must be hidden"
    );
    assert.strictEqual(
      fixedWrap.style.getPropertyValue("display"),
      "none",
      "x-web floating 'Show 26 posts' fixed wrapper must have display:none"
    );
    assert.strictEqual(
      tablist.style.getPropertyValue("display"),
      "",
      "category tablist must remain visible"
    );
    assert.strictEqual(
      classicStatus.getAttribute("data-mt-new-posts-hide"),
      "1",
      "classic X role=status pillLabel wrapper must be hidden"
    );
    assert.strictEqual(
      maskedAriaBtn.getAttribute("data-mt-new-posts-hide"),
      "1",
      "button with non-matching aria-label but 'Show 1,234 posts' text must be hidden"
    );
    assert.strictEqual(
      singlePostBtn.getAttribute("data-mt-new-posts-hide"),
      "1",
      "'Show 1 post' pill must be hidden"
    );
    assert.strictEqual(
      seeNewBtn.getAttribute("data-mt-new-posts-hide"),
      "1",
      "'See new posts' pill must be hidden"
    );
    assert.strictEqual(
      jpBtn.getAttribute("data-mt-new-posts-hide"),
      "1",
      "Japanese new-posts pill must be hidden"
    );
    assert.strictEqual(
      zhBtn.getAttribute("data-mt-new-posts-hide"),
      "1",
      "Chinese new-posts pill must be hidden"
    );

    assert.strictEqual(
      inTweetBtn.getAttribute("data-mt-new-posts-hide"),
      null,
      "button inside a tweet article must never be hidden"
    );
    assert.strictEqual(
      filteredBtn.getAttribute("data-mt-new-posts-hide"),
      null,
      "Robin's 'Show filtered posts' button must never be hidden"
    );
    assert.strictEqual(
      repliesBtn.getAttribute("data-mt-new-posts-hide"),
      null,
      "'Show more replies' must never be hidden"
    );
    assert.strictEqual(
      threadBtn.getAttribute("data-mt-new-posts-hide"),
      null,
      "'Show this thread' must never be hidden"
    );
    assert.strictEqual(
      newPostComposeBtn.getAttribute("data-mt-new-posts-hide"),
      null,
      "singular 'New post' compose button must never be hidden"
    );
    assert.strictEqual(
      inlineCell.getAttribute("data-mt-new-posts-hide"),
      null,
      "virtualized cellInnerDiv must never be display:none hidden"
    );

    // DOM recycling: if React reuses fixedWrap for an unrelated toast, it must unhide immediately
    showPostsBtn.textContent = "Link copied to clipboard";
    sb.sandbox.__ROBIN_ON_SETTINGS__();
    assert.strictEqual(
      fixedWrap.getAttribute("data-mt-new-posts-hide"),
      null,
      "recycled wrapper holding unrelated text must be unhidden"
    );
    assert.strictEqual(
      fixedWrap.style.getPropertyValue("display"),
      "",
      "recycled wrapper must clear display:none"
    );
  }

  // 12. Near-top autoClickNewPostsPill still clicks a hidden new-posts pill and synchronously restores the hide
  {
    const sb = createSandbox({ hidePageHeader: false });
    sb.docEl.scrollTop = 0;
    sb.sandbox.scrollY = 0;

    const main = createMockElement("main", { role: "main" });
    const wrap = createMockElement(
      "div",
      { class: "pointer-events-none fixed top-14" },
      { computed: { position: "fixed", pointerEvents: "none" } }
    );
    let clickCount = 0;
    let displayDuringClick = null;
    let revealAttrDuringClick = null;
    const pillBtn = createMockElement(
      "button",
      { type: "button" },
      { textContent: "Show 12 posts" }
    );
    pillBtn.click = () => {
      clickCount++;
      displayDuringClick = wrap.style.getPropertyValue("display");
      revealAttrDuringClick = sb.docEl.getAttribute("data-mt-reveal-feed-chrome");
    };
    wrap.appendChild(pillBtn);
    main.appendChild(wrap);
    sb.bodyEl.appendChild(main);

    sb.advanceBy(6000);
    // Confirm revealBoot hid the pill synchronously before lifting the boot cover
    assert.strictEqual(
      wrap.getAttribute("data-mt-new-posts-hide"),
      "1",
      "revealBoot must hide new-posts pill before lifting boot cover"
    );
    // Trigger a post-boot tick while near the top so autoClickNewPostsPill runs
    sb.sandbox.__ROBIN_ON_SETTINGS__();
    sb.advanceBy(100);

    assert.ok(clickCount >= 1, "near-top autoClickNewPostsPill must still click the hidden pill");
    assert.strictEqual(
      displayDuringClick,
      "",
      "clickNewPostsControl must temporarily clear display:none during the click"
    );
    assert.strictEqual(
      revealAttrDuringClick,
      "1",
      "clickNewPostsControl must set data-mt-reveal-feed-chrome=1 during the click"
    );
    assert.strictEqual(
      wrap.getAttribute("data-mt-new-posts-hide"),
      "1",
      "wrapper must restore data-mt-new-posts-hide=1 synchronously after click"
    );
    assert.strictEqual(
      wrap.style.getPropertyValue("display"),
      "none",
      "wrapper must restore display:none synchronously after click"
    );
    assert.strictEqual(
      sb.docEl.getAttribute("data-mt-reveal-feed-chrome"),
      null,
      "data-mt-reveal-feed-chrome must be cleared synchronously after click"
    );
  }

  // 16. CSS hides TopNavBar and main header.x-page-header-surface when mt-hide-page-header is set
  {
    assert.ok(
      iosCss.includes('html.mt-hide-page-header[data-mt-home="1"]:not([data-mt-defer-feed-chrome="1"]):not([data-mt-reveal-feed-chrome="1"]) [data-testid="TopNavBar"]'),
      "filter-core.css must hide TopNavBar under mt-hide-page-header"
    );
    assert.ok(
      iosCss.includes('html.mt-hide-page-header[data-mt-home="1"]:not([data-mt-defer-feed-chrome="1"]):not([data-mt-reveal-feed-chrome="1"]) main header.x-page-header-surface'),
      "filter-core.css must hide main header.x-page-header-surface under mt-hide-page-header"
    );
    assert.ok(
      iosCss.includes('html.mt-hide-page-header[data-mt-home="1"]:not([data-mt-defer-feed-chrome="1"]):not([data-mt-reveal-feed-chrome="1"]) main header:has([role="tablist"])'),
      "filter-core.css must hide main header containing tablist under mt-hide-page-header"
    );
  }

  // 17. New X Tailwind shell (no primaryColumn): hidePageHeader true -> false -> true lifecycle
  {
    const sb = createSandbox({ hidePageHeader: true });
    const main = createMockElement("main");
    const header = createMockElement("header", { class: "x-page-header-surface sticky top-0" });
    const logoRow = createMockElement("div", {}, { rect: { top: 0, bottom: 53, left: 0, right: 390, width: 390, height: 53 } });
    const subscribeLink = createMockElement("a", { href: "/i/premium_sign_up" }, { textContent: "Subscribe" });
    logoRow.appendChild(subscribeLink);

    const tabsWrap = createMockElement("div", {}, { rect: { top: 53, bottom: 109, left: 0, right: 390, width: 390, height: 56 } });
    const tablist = createMockElement("div", { role: "tablist" });
    tabsWrap.appendChild(tablist);

    header.appendChild(logoRow);
    header.appendChild(tabsWrap);
    main.appendChild(header);
    sb.bodyEl.appendChild(main);

    sb.advanceBy(6000);

    assert.strictEqual(
      header.getAttribute("data-mt-robin-hide"),
      "1",
      "x-page-header-surface must be hidden when hidePageHeader=true"
    );
    assert.strictEqual(
      header.style.display,
      "none",
      "x-page-header-surface must have display: none when hidePageHeader=true"
    );

    // Toggle Show Topics Tab ON (hidePageHeader -> false)
    sb.sandbox.__ROBIN_SETTINGS__ = { ...sb.sandbox.__ROBIN_SETTINGS__, hidePageHeader: false };
    sb.sandbox.__ROBIN_ON_SETTINGS__();
    sb.advanceBy(100);

    assert.strictEqual(
      header.getAttribute("data-mt-robin-hide"),
      null,
      "x-page-header-surface must be restored when hidePageHeader=false"
    );
    assert.strictEqual(
      tabsWrap.getAttribute("data-mt-robin-hide"),
      null,
      "tabsWrap must remain visible when hidePageHeader=false"
    );
    assert.strictEqual(
      logoRow.getAttribute("data-mt-robin-hide"),
      "1",
      "logo/Subscribe row must stay hidden when hidePageHeader=false"
    );

    // Toggle Show Topics Tab OFF again (hidePageHeader -> true)
    sb.sandbox.__ROBIN_SETTINGS__ = { ...sb.sandbox.__ROBIN_SETTINGS__, hidePageHeader: true };
    sb.sandbox.__ROBIN_ON_SETTINGS__();
    sb.advanceBy(100);

    assert.strictEqual(
      header.getAttribute("data-mt-robin-hide"),
      "1",
      "x-page-header-surface must be hidden again when hidePageHeader returns to true"
    );
  }

  // 18. Legacy TopNavBar with ScrollSnap-List tablist: hidePageHeader true -> false -> true lifecycle
  {
    const sb = createSandbox({ hidePageHeader: true });
    const bar = createMockElement("div", { "data-testid": "TopNavBar" });
    const logoRow = createMockElement("div", {}, { rect: { top: 0, bottom: 53, left: 0, right: 390, width: 390, height: 53 } });
    const tabsWrap = createMockElement("div", {}, { rect: { top: 53, bottom: 100, left: 0, right: 390, width: 390, height: 47 } });
    const tablist = createMockElement("div", { "data-testid": "ScrollSnap-List", role: "tablist" });
    tabsWrap.appendChild(tablist);
    bar.appendChild(logoRow);
    bar.appendChild(tabsWrap);
    sb.bodyEl.appendChild(bar);

    sb.advanceBy(6000);

    assert.strictEqual(
      bar.getAttribute("data-mt-robin-hide"),
      "1",
      "Legacy TopNavBar must be hidden when hidePageHeader=true"
    );

    sb.sandbox.__ROBIN_SETTINGS__ = { ...sb.sandbox.__ROBIN_SETTINGS__, hidePageHeader: false };
    sb.sandbox.__ROBIN_ON_SETTINGS__();
    sb.advanceBy(100);

    assert.strictEqual(
      bar.getAttribute("data-mt-robin-hide"),
      null,
      "Legacy TopNavBar must be restored when hidePageHeader=false"
    );
    assert.strictEqual(
      tabsWrap.getAttribute("data-mt-robin-hide"),
      null,
      "Legacy tab row must be visible when hidePageHeader=false"
    );
    assert.strictEqual(
      logoRow.getAttribute("data-mt-robin-hide"),
      "1",
      "Legacy logo row must stay hidden when hidePageHeader=false"
    );

    sb.sandbox.__ROBIN_SETTINGS__ = { ...sb.sandbox.__ROBIN_SETTINGS__, hidePageHeader: true };
    sb.sandbox.__ROBIN_ON_SETTINGS__();
    sb.advanceBy(100);

    assert.strictEqual(
      bar.getAttribute("data-mt-robin-hide"),
      "1",
      "Legacy TopNavBar must be hidden again when hidePageHeader returns to true"
    );
  }

  console.log("ALL CHROME HIDING TESTS PASSED!");
}

runTests();
