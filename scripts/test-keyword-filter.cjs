/**
 * Regression tests for keyword filtering in Robin filter-core.js.
 * Validates multi-keyword lists, author/handle matching, link/article cards,
 * repost socialContext, media-only cells, camelCase/digit compounds
 * (@AnthropicAI, Claude4), CJK unspaced matching, whole-word boundaries,
 * late-hydrating quoted tweets/cards after scroll, and focal status bypass.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function createMockElement(tagName, attrs = {}) {
  const attributes = { ...attrs };
  const classListSet = new Set();
  const children = [];
  let parentElement = null;
  const styleProperties = {};
  const stylePriorities = {};

  const style = {
    getPropertyValue: (prop) => styleProperties[prop] || '',
    getPropertyPriority: (prop) => stylePriorities[prop] || '',
    setProperty(prop, val, priority = '') {
      styleProperties[prop] = String(val);
      stylePriorities[prop] = String(priority);
    },
    removeProperty(prop) {
      const old = styleProperties[prop] || '';
      delete styleProperties[prop];
      delete stylePriorities[prop];
      return old;
    },
    get display() {
      return styleProperties['display'] || '';
    }
  };

  const elem = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    isConnected: true,
    style,
    childNodes: children,
    get children() { return children.filter(c => c.nodeType === 1); },
    get firstElementChild() { return this.children[0] || null; },
    get childElementCount() { return this.children.length; },
    get parentElement() { return parentElement; },
    set parentElement(p) { parentElement = p; },
    get classList() {
      return {
        contains: (c) => classListSet.has(c),
        add: (c) => classListSet.add(c),
        remove: (c) => classListSet.delete(c),
        toggle: (c, force) => {
          if (force !== undefined) {
            if (force) classListSet.add(c); else classListSet.delete(c);
            return force;
          }
          if (classListSet.has(c)) { classListSet.delete(c); return false; }
          classListSet.add(c); return true;
        }
      };
    },
    getAttribute: (name) => (attributes[name] !== undefined ? attributes[name] : null),
    setAttribute: (name, val) => { attributes[name] = String(val); },
    removeAttribute: (name) => { delete attributes[name]; },
    hasAttribute: (name) => attributes[name] !== undefined,
    appendChild(child) {
      child.parentElement = elem;
      children.push(child);
      return child;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === elem) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    getElementsByTagName(tag) {
      const upper = String(tag).toUpperCase();
      return queryAll(elem, '*').filter(el => upper === '*' || el.tagName === upper);
    },
    querySelectorAll: (selector) => queryAll(elem, selector),
    querySelector: (selector) => queryAll(elem, selector)[0] || null,
    closest(selector) {
      let cur = elem;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    matches: (selector) => matchesSelector(elem, selector),
    get textContent() {
      let text = '';
      for (const c of children) {
        if (c.nodeType === 3) text += c.nodeValue;
        else if (c.nodeType === 1) text += c.textContent;
      }
      return text;
    }
  };
  return elem;
}

function createTextNode(text) {
  return { nodeType: 3, nodeValue: text, childNodes: [] };
}

function matchesSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  if (sel === '*') return true;
  const parts = sel.split(',').map(s => s.trim());
  for (const part of parts) {
    if (matchSingle(el, part)) return true;
  }
  return false;
}

function matchSingle(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  const attrRegex = /\[([a-zA-Z0-9_.-]+)(?:=(["][^"]*["]|['][^']*[']|[^\]]*))?\]/g;
  let match;
  let hasAttr = false;
  while ((match = attrRegex.exec(sel)) !== null) {
    hasAttr = true;
    const attrName = match[1];
    let expectedVal = match[2];
    if (expectedVal !== undefined) {
      if ((expectedVal.startsWith('"') && expectedVal.endsWith('"')) ||
          (expectedVal.startsWith("'") && expectedVal.endsWith("'"))) {
        expectedVal = expectedVal.slice(1, -1);
      }
      if (el.getAttribute(attrName) !== expectedVal) return false;
    } else if (!el.hasAttribute(attrName)) {
      return false;
    }
  }
  const withoutAttrs = sel.replace(attrRegex, '');
  const classes = withoutAttrs.match(/\.([a-zA-Z0-9_-]+)/g);
  if (classes) {
    for (const c of classes) {
      if (!el.classList.contains(c.slice(1))) return false;
    }
  }
  const idMatch = withoutAttrs.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch && el.getAttribute('id') !== idMatch[1]) return false;
  const mTag = withoutAttrs.match(/^([a-zA-Z0-9]+)/);
  if (mTag && el.tagName !== mTag[1].toUpperCase()) return false;
  return Boolean(classes || idMatch || mTag || hasAttr);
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

const documentElement = createMockElement('html');
const head = createMockElement('head');
const body = createMockElement('body');
documentElement.appendChild(head);
documentElement.appendChild(body);

const scrollListeners = [];
const mutationCallbacks = [];
const mockDocument = {
  documentElement,
  head,
  body,
  hidden: false,
  getElementById: () => null,
  querySelector: (sel) => queryAll(documentElement, sel)[0] || null,
  querySelectorAll: (sel) => queryAll(documentElement, sel),
  createElement: (tag) => createMockElement(tag),
  addEventListener: () => {},
  removeEventListener: () => {}
};

const mockWindow = {
  document: mockDocument,
  location: { pathname: '/home', href: 'https://x.com/home' },
  history: { pushState: () => {}, replaceState: () => {} },
  addEventListener: (ev, cb) => {
    if (ev === 'scroll') scrollListeners.push(cb);
  },
  removeEventListener: () => {},
  MutationObserver: class {
    constructor(cb) {
      this._cb = cb;
      mutationCallbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  },
  WeakSet,
  WeakMap,
  Set,
  Map,
  Object,
  Array,
  Math,
  String,
  RegExp,
  Date,
  parseInt,
  parseFloat,
  setTimeout: (cb) => { cb(); return 1; },
  clearTimeout: () => {},
  setInterval: () => 1,
  clearInterval: () => {},
  getComputedStyle: () => ({ position: 'static', getPropertyValue: () => '' }),
  requestAnimationFrame: (cb) => cb(),
  innerWidth: 390,
  innerHeight: 844,
  __ROBIN_SETTINGS__: {
    allowedLanguages: [],
    hideKeywords: []
  }
};

const filterCoreCode = fs.readFileSync(
  path.join(__dirname, '../ios/Robin/Resources/x-filter/filter-core.js'),
  'utf8'
);
const context = vm.createContext({
  window: mockWindow,
  document: mockDocument,
  location: mockWindow.location,
  history: mockWindow.history,
  navigator: { userAgent: 'Mozilla/5.0' },
  MutationObserver: mockWindow.MutationObserver,
  requestAnimationFrame: mockWindow.requestAnimationFrame,
  setTimeout: mockWindow.setTimeout,
  clearTimeout: mockWindow.clearTimeout,
  setInterval: mockWindow.setInterval,
  clearInterval: mockWindow.clearInterval,
  getComputedStyle: mockWindow.getComputedStyle,
  console
});
mockWindow.window = mockWindow;
vm.runInContext(filterCoreCode, context);

function makeCell({ id, author, text, card, socialContext, articleReadView, lang }) {
  const cell = createMockElement('div', { 'data-testid': 'cellInnerDiv' });
  const article = createMockElement('article', { 'data-testid': 'tweet' });
  const link = createMockElement('a', { href: `/user/status/${id}` });
  article.appendChild(link);
  if (socialContext) {
    const sc = createMockElement('div', { 'data-testid': 'socialContext' });
    sc.appendChild(createTextNode(socialContext));
    article.appendChild(sc);
  }
  if (author) {
    const un = createMockElement('div', { 'data-testid': 'User-Name' });
    un.appendChild(createTextNode(author));
    article.appendChild(un);
  }
  if (text !== undefined) {
    const tt = createMockElement('div', { 'data-testid': 'tweetText', ...(lang ? { lang } : {}) });
    tt.appendChild(createTextNode(text));
    article.appendChild(tt);
  }
  if (card) {
    const cw = createMockElement('div', { 'data-testid': 'card.wrapper' });
    cw.appendChild(createTextNode(card));
    article.appendChild(cw);
  }
  if (articleReadView) {
    const ar = createMockElement('div', { 'data-testid': 'twitterArticleReadView' });
    ar.appendChild(createTextNode(articleReadView));
    article.appendChild(ar);
  }
  cell.appendChild(article);
  body.appendChild(cell);
  return { cell, article };
}

function isHidden(cell) {
  return cell.getAttribute('data-mt-keyword-hide') === '1' && cell.style.display === 'none';
}

function assert(cond, msg) {
  if (!cond) {
    console.error('FAIL:', msg);
    process.exit(1);
  }
}

// 1. Multi-keyword list: trump, anthropic, claude
const cTrump = makeCell({ id: '1', author: 'News @news', text: 'Trump announced a policy today.' });
const cAnthropicBody = makeCell({ id: '2', author: 'Dev @dev', text: 'Anthropic released a new paper.' });
const cClaudeBody = makeCell({ id: '3', author: 'Dev @dev', text: 'Claude is helping me debug.' });
const cAuthorOnly = makeCell({ id: '4', author: 'Anthropic @AnthropicAI', text: 'We are excited to share our latest research on interpretability.' });
const cMentionCompound = makeCell({ id: '5', author: 'User @user', text: 'Huge shoutout to @AnthropicAI for shipping this!' });
const cHashtagDigit = makeCell({ id: '6', author: 'User @user', text: 'Testing #Claude4 and ClaudeCode today.' });
const cCardOnly = makeCell({ id: '7', author: 'Tech @tech', card: 'Anthropic raises new funding round - anthropic.com' });
const cCardWithShortBody = makeCell({ id: '8', author: 'Tech @tech', text: 'Whoa, interesting read.', card: 'Inside Anthropic safety testing' });
const cRepost = makeCell({ id: '9', author: 'Researcher @res', socialContext: 'Anthropic reposted', text: 'New benchmark results are out!' });
const cArticle = makeCell({ id: '10', author: 'Writer @w', text: 'Long post:', articleReadView: 'Why Claude matters for coding' });
const cNeutral = makeCell({ id: '11', author: 'Chef @chef', text: 'Baking sourdough bread this morning.' });
const cFalsePositive = makeCell({ id: '12', author: 'Catherine @catherine', text: 'Exploring a new category of recipes.' });
const cCjk = makeCell({ id: '13', author: 'Reporter @rep', text: '今天讨论政治问题很重要。' });
const cLateHydrate = makeCell({ id: '14', author: 'Commentator @com', text: 'Big if true.' });

mockWindow.__ROBIN_SETTINGS__ = {
  hideKeywords: ['trump', 'anthropic', 'claude', 'cat', '政治'],
  allowedLanguages: []
};
mockWindow.__ROBIN_ON_SETTINGS__();

assert(isHidden(cTrump.cell), '1st keyword (trump) should hide');
assert(isHidden(cAnthropicBody.cell), '2nd keyword (anthropic) in body should hide');
assert(isHidden(cClaudeBody.cell), '3rd keyword (claude) in body should hide');
assert(isHidden(cAuthorOnly.cell), 'Author name/handle (Anthropic @AnthropicAI) should hide even when body has no keyword');
assert(isHidden(cMentionCompound.cell), '@AnthropicAI camelCase mention in body should hide');
assert(isHidden(cHashtagDigit.cell), '#Claude4 / ClaudeCode compound tokens should hide');
assert(isHidden(cCardOnly.cell), 'Card-only post (no tweetText) matching keyword should hide');
assert(isHidden(cCardWithShortBody.cell), 'Post with unrelated tweetText + matching card.wrapper should hide');
assert(isHidden(cRepost.cell), 'Repost socialContext ("Anthropic reposted") should hide');
assert(isHidden(cArticle.cell), 'twitterArticleReadView matching keyword should hide');
assert(!isHidden(cNeutral.cell), 'Unrelated post should stay visible');
assert(!isHidden(cFalsePositive.cell), 'Whole-word boundary preserved: "cat" must not match "category" or "@catherine"');
assert(isHidden(cCjk.cell), 'CJK keyword ("政治") should match inside unspaced sentence');
assert(!isHidden(cLateHydrate.cell), 'Cell without matching quote/card should initially stay visible');

// 2. Late-hydrating quoted tweet / card inside an already-processed cell
const quotedText = createMockElement('div', { 'data-testid': 'tweetText' });
quotedText.appendChild(createTextNode('Anthropic just published a new model card.'));
cLateHydrate.article.appendChild(quotedText);
for (const cb of scrollListeners) cb({ target: mockWindow });
assert(isHidden(cLateHydrate.cell), 'Late-hydrating quoted tweet inside existing cell must trigger re-filter after scroll');

// 3. Focal status bypass
mockWindow.location.pathname = '/user/status/2';
mockWindow.location.href = 'https://x.com/user/status/2';
mockWindow.__ROBIN_ON_SETTINGS__();
assert(!isHidden(cAnthropicBody.cell), 'Focal status matching keyword must remain visible');

// 4. Language filter still uses tweetText only (English handle does not override Spanish body)
mockWindow.location.pathname = '/home';
mockWindow.location.href = 'https://x.com/home';
const cSpanish = makeCell({
  id: '15',
  author: 'English Name @englishhandle',
  text: 'Hola amigos, buenos días a todos en el mundo.',
  lang: 'es'
});
mockWindow.__ROBIN_SETTINGS__ = {
  hideKeywords: [],
  allowedLanguages: ['en']
};
mockWindow.__ROBIN_ON_SETTINGS__();
assert(cSpanish.cell.getAttribute('data-mt-language-hide') === '1', 'Spanish post with English author handle should still be hidden by language filter');

// 5. X's x-web DOM without cellInnerDiv, tweetText, or User-Name data-testids
// Clear classic cellInnerDiv nodes so findTimelineCells exercises the x-web fallback
body.childNodes.length = 0;

function makeXWebArticle({ id, author, text, quotedText }) {
  const article = createMockElement('article');
  const link = createMockElement('a', { href: `/marwanelr/status/${id}` });
  link.appendChild(createTextNode('1h'));
  article.appendChild(link);
  const header = createMockElement('div');
  header.appendChild(createTextNode(author));
  article.appendChild(header);
  const bodyEl = createMockElement('div');
  bodyEl.appendChild(createTextNode(text));
  article.appendChild(bodyEl);
  if (quotedText) {
    const q = createMockElement('article');
    const qLink = createMockElement('a', { href: `/quoted/status/${id}99` });
    q.appendChild(qLink);
    q.appendChild(createTextNode(quotedText));
    article.appendChild(q);
  }
  body.appendChild(article);
  return article;
}

function makeXWebDivOnly({ id, text }) {
  const wrap = createMockElement('div');
  const link = createMockElement('a', { href: `/someone/status/${id}` });
  link.appendChild(createTextNode('2h'));
  wrap.appendChild(link);
  const p = createMockElement('div');
  p.appendChild(createTextNode(text));
  wrap.appendChild(p);
  body.appendChild(wrap);
  return wrap;
}

const xwAnthropic = makeXWebArticle({
  id: '201',
  author: 'Marwane @marwanelr · 1h',
  text: 'Anthropic loves doing 3 things in life: #DeClaude'
});
const xwQuotedAnthropic = makeXWebArticle({
  id: '202',
  author: 'Daniel @daniel · 5h',
  text: 'I feel the same.',
  quotedText: 'Anthropic just shipped a new update.'
});
const xwClean = makeXWebArticle({
  id: '203',
  author: 'Alec @AlecTPhD · 5h',
  text: 'people are waking up. strap in.'
});

mockWindow.__ROBIN_SETTINGS__ = {
  hideKeywords: ['trump', 'anthropic', 'claude', 'insane'],
  allowedLanguages: []
};
mockWindow.__ROBIN_ON_SETTINGS__();

assert(isHidden(xwAnthropic), 'x-web <article> without data-testids matching "Anthropic" must hide');
assert(isHidden(xwQuotedAnthropic), 'x-web <article> with quoted <article> matching "Anthropic" must hide outer post');
assert(!isHidden(xwClean), 'x-web <article> without matching keywords must stay visible');

// 6. x-web DOM with NO <article> tags at all (only div + a[href*="/status/"])
body.childNodes.length = 0;
const xwDivAnthropic = makeXWebDivOnly({ id: '301', text: 'Anthropic loves doing 3 things in life:' });
const xwDivClean = makeXWebDivOnly({ id: '302', text: 'Baking bread today.' });
mockWindow.__ROBIN_ON_SETTINGS__();
assert(isHidden(xwDivAnthropic), 'x-web div-only tweet without <article> matching "Anthropic" must hide');
assert(!isHidden(xwDivClean), 'x-web div-only tweet without matching keyword must stay visible');

// 7. Recycled x-web <article> updated in place via characterData / href attribute mutation
body.childNodes.length = 0;
const xwRecycled = makeXWebArticle({
  id: '401',
  author: 'Chef @chef · 1h',
  text: 'Sourdough recipe.'
});
mockWindow.__ROBIN_ON_SETTINGS__();
assert(!isHidden(xwRecycled), 'Recycled x-web article should initially stay visible');

// Mutate existing text node in place (React text update) without childList add
const bodyDiv = xwRecycled.children[2];
const textNode = bodyDiv.childNodes[0];
textNode.parentElement = bodyDiv;
textNode.nodeValue = 'anthropic\u2019s cryptographic dump is just';
for (const cb of mutationCallbacks) {
  cb([{ type: 'characterData', target: textNode, addedNodes: [] }]);
}
assert(isHidden(xwRecycled), 'Recycled x-web article mutated via characterData must be hidden immediately');

console.log('ALL KEYWORD FILTER TESTS PASSED!');
