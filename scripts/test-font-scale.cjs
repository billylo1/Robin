#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const iosFilterPath = path.join(
  __dirname,
  "..",
  "ios",
  "Robin",
  "Resources",
  "x-filter",
  "filter-core.js"
);
const androidFilterPath = path.join(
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

const iosSrc = fs.readFileSync(iosFilterPath, "utf8");
const androidSrc = fs.readFileSync(androidFilterPath, "utf8");
assert.strictEqual(
  iosSrc,
  androidSrc,
  "iOS and Android filter-core.js copies must be identical"
);

function createMockStyle() {
  const map = new Map();
  return {
    zoom: "",
    fontSize: "",
    setProperty(k, v) {
      map.set(k, String(v));
      if (k === "font-size") this.fontSize = String(v);
    },
    getPropertyValue(k) {
      return map.get(k) || "";
    },
    removeProperty(k) {
      map.delete(k);
      if (k === "zoom") this.zoom = "";
    },
  };
}

function createHarness(initialFontScale) {
  const headChildren = [];
  const docElChildren = [];
  const listeners = new Map();

  function makeParent(list) {
    return {
      children: list,
      get lastElementChild() {
        return list.length ? list[list.length - 1] : null;
      },
      appendChild(node) {
        if (node.parentNode && node.parentNode.children) {
          const idx = node.parentNode.children.indexOf(node);
          if (idx !== -1) node.parentNode.children.splice(idx, 1);
        }
        node.parentNode = this;
        list.push(node);
        return node;
      },
    };
  }

  const head = makeParent(headChildren);
  const documentElement = Object.assign(makeParent(docElChildren), {
    style: createMockStyle(),
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {},
    getAttribute() {
      return null;
    },
    removeAttribute() {},
    querySelectorAll() {
      return [];
    },
  });

  const sheets = [];
  const nodesById = new Map();

  const document = {
    readyState: "loading",
    hidden: false,
    documentElement,
    head: null, // simulate early document-start before <head> exists
    body: null,
    styleSheets: sheets,
    getElementById(id) {
      return nodesById.get(id) || null;
    },
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        _id: "",
        textContent: "",
        parentNode: null,
        get id() {
          return this._id;
        },
        set id(v) {
          if (this._id) nodesById.delete(this._id);
          this._id = v;
          if (v) nodesById.set(v, this);
        },
      };
      return el;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
  };

  const sandbox = {
    window: null,
    document,
    location: {
      hostname: "x.com",
      pathname: "/home",
      href: "https://x.com/home",
    },
    history: {},
    navigator: { userAgent: "" },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    WeakSet,
    Set,
    Map,
    Date,
    Math,
    parseFloat,
    parseInt,
    Number,
    String,
    RegExp,
    Array,
    Object,
    JSON,
    console,
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
    setInterval() {
      return 1;
    },
    clearInterval() {},
    requestAnimationFrame() {
      return 1;
    },
    getComputedStyle() {
      // Simulate Chromium/WebKit default 16px before X sets <html style="font-size:15px">
      return { fontSize: "16px" };
    },
    addEventListener(evt, fn) {
      if (!listeners.has("win:" + evt)) listeners.set("win:" + evt, []);
      listeners.get("win:" + evt).push(fn);
    },
  };
  sandbox.window = sandbox;
  sandbox.__ROBIN_SETTINGS__ = { fontScale: initialFontScale };
  sandbox.__ROBIN_CSS_FONT_SCALE__ = true;

  vm.runInNewContext(iosSrc, sandbox);
  return { sandbox, document, head, documentElement, sheets, listeners };
}

// 1. Early boot (no <head>, no html.style.fontSize, getComputedStyle=16px):
//    must use deterministic 15px base, NOT 16px browser default!
const h = createHarness(1.2);
h.sandbox.__ROBIN_APPLY_FONT_SCALE__();

const styleEl = h.document.getElementById("robin-font-scale");
assert(styleEl, "robin-font-scale style element should be created");
assert(
  styleEl.textContent.includes("html{font-size:18px !important;}"),
  `Expected 15 * 1.2 = 18px (not 16 * 1.2 = 19.2px), got: ${styleEl.textContent}`
);
assert.strictEqual(
  h.documentElement.style.getPropertyValue("-webkit-text-size-adjust"),
  "100%",
  "-webkit-text-size-adjust must be locked to 100%"
);
assert.strictEqual(
  h.documentElement.style.getPropertyValue("text-size-adjust"),
  "100%",
  "text-size-adjust must be locked to 100%"
);

// 2. Once <head> and X's stylesheet mount, #robin-font-scale must move to end of <head>
//    and scale X's px rules.
h.document.head = h.head;
const rnwStyle = h.document.createElement("style");
rnwStyle.id = "react-native-stylesheet";
h.head.appendChild(rnwStyle);
h.sheets.push({
  ownerNode: rnwStyle,
  cssRules: [
    { selectorText: ".r-tweet", style: { fontSize: "15px", lineHeight: "20px" } },
  ],
});
h.sandbox.__ROBIN_APPLY_FONT_SCALE__();

assert.strictEqual(
  h.head.lastElementChild,
  styleEl,
  "robin-font-scale must be moved to last child of document.head"
);
assert(
  styleEl.textContent.includes(
    ".r-tweet{font-size:18px !important;line-height:24px !important;}"
  ),
  `Expected scaled px rule, got: ${styleEl.textContent}`
);

// 3. If X sets a custom base inline font-size (e.g. 14px from Display settings),
//    scaleCssTextMetrics must detect it and update html font-size.
h.documentElement.style.fontSize = "14px";
h.sandbox.__ROBIN_APPLY_FONT_SCALE__();
assert(
  styleEl.textContent.includes("html{font-size:16.8px !important;}"),
  `Expected 14 * 1.2 = 16.8px, got: ${styleEl.textContent}`
);

// 4. Setting scale back to 1 clears robin-font-scale cleanly.
h.sandbox.__ROBIN_SETTINGS__ = { fontScale: 1 };
h.sandbox.__ROBIN_APPLY_FONT_SCALE__();
assert.strictEqual(
  styleEl.textContent,
  "",
  "scale === 1 must clear robin-font-scale"
);

// 5. filter-core.css keeps iOS/Android in sync and guards tweet header
//    vertical alignment + header-to-body gap under font scaling.
const iosCssPath = path.join(
  __dirname,
  "..",
  "ios",
  "Robin",
  "Resources",
  "x-filter",
  "filter-core.css"
);
const androidCssPath = path.join(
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
const iosCss = fs.readFileSync(iosCssPath, "utf8");
const androidCss = fs.readFileSync(androidCssPath, "utf8");
assert.strictEqual(
  iosCss,
  androidCss,
  "iOS and Android filter-core.css copies must be identical"
);
assert(
  /article\s+\.x-middot-group:has\(>\s*\.-mb-5\)\s*\{[^}]*align-items:\s*flex-start\s*!important;/.test(
    iosCss
  ),
  "filter-core.css must top-align .x-middot-group headers containing .-mb-5"
);
assert(
  /article\s+\.flex\.flex-col\.gap-0\\\.5:has\(>\s*div\s*>\s*\.x-middot-group\s*>\s*\.-mb-5\)\s*\{[^}]*gap:\s*0\.25rem\s*!important;/.test(
    iosCss
  ),
  "filter-core.css must use a proportional rem gap between tweet header and body"
);

console.log("ALL FONT SCALE TESTS PASSED!");
