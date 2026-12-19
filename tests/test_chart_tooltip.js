const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(FILE, 'utf8');
const scriptContent = html.match(/<script>([\s\S]*?)<\/script>/)[1];

const htmlIds = new Set();
let m;
const htmlIdRegex = /\bid=['"]([^'"]+)['"]/g;
while ((m = htmlIdRegex.exec(html)) !== null) htmlIds.add(m[1]);

const elements = {};
const mk = (id) => ({
  id, value: '', innerText: '', innerHTML: '', style: {}, className: '', disabled: false, children: [],
  offsetWidth: 260, offsetHeight: 150,
  addEventListener: () => {}, setAttribute: () => {}, getAttribute: () => null,
  appendChild(c) { this.children.push(c); },
  classList: { add: () => {}, remove: () => {}, contains: () => false }
});

for (const mm of html.matchAll(/<input[^>]*id=['"]([^'"]+)['"][^>]*value=['"]([^'"]*)['"]/g)) {
  elements[mm[1]] = Object.assign(mk(mm[1]), { value: mm[2] });
}
for (const mm of html.matchAll(/<select[^>]*id=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/select>/g)) {
  const o = mm[2].match(/<option[^>]*value=['"]([^'"]*)['"][^>]*selected/) || mm[2].match(/<option[^>]*value=['"]([^'"]*)['"]/);
  elements[mm[1]] = Object.assign(mk(mm[1]), { value: o ? o[1] : '' });
}
for (const id of htmlIds) if (!elements[id]) elements[id] = mk(id);

const wrapper = {
  getBoundingClientRect: () => ({ left: 120, top: 900, width: 1000, height: 420 })
};
elements['chartTooltip'].offsetParent = wrapper;

const document = {
  getElementById: (id) => elements[id] || (elements[id] = mk(id)),
  querySelectorAll: () => [],
  createElement: (tag) => mk('tag_' + tag),
  body: { appendChild: () => {}, removeChild: () => {} }
};

const ctx = {
  document, window: { document }, Blob: class {}, URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
  console, Math, parseFloat, parseInt, isNaN, isFinite, JSON, Array, Object, Set, Map, Date,
  setTimeout: (fn) => fn(), alert: () => {}
};
vm.createContext(ctx);
vm.runInContext(scriptContent, ctx);

ctx.recalculate();
const svg = elements['incomeChart'];
const tip = elements['chartTooltip'];

const hoverNode = {
  classList: { contains: (c) => c === 'chart-hover-node' },
  getAttribute: (a) => a === 'data-idx' ? '3' : null
};

// 1. Mid-chart cursor (pageY huge due to scroll, clientX/clientY relative to viewport)
svg.onmousemove({ target: hoverNode, clientX: 400, clientY: 1050, pageX: 400, pageY: 2800 });
assert.strictEqual(tip.style.display, 'block');
assert.strictEqual(tip.style.left, '294px', 'Expected relX (400-120=280) + 14 = 294px regardless of page scroll');
assert.strictEqual(tip.style.top, '126px', 'Expected relY (1050-900=150) - 24 = 126px relative to wrapper');

// 2. Right-edge flip (cursor near x = 1070 -> relX = 950 -> 950 + 14 + 260 > 992 -> flip left: 950 - 260 - 14 = 676px)
svg.onmousemove({ target: hoverNode, clientX: 1070, clientY: 1050 });
assert.strictEqual(tip.style.left, '676px', 'Tooltip must flip left near chart right edge');

// 3. Bottom-edge clamp (cursor near y = 1300 -> relY = 400 -> 400 - 24 + 150 > 412 -> clamp to 420 - 150 - 8 = 262px)
svg.onmousemove({ target: hoverNode, clientX: 400, clientY: 1300 });
assert.strictEqual(tip.style.top, '262px', 'Tooltip must clamp inside bottom boundary of wrapper');

// 4. Empty SVG background hides tooltip cleanly
svg.onmousemove({ target: { classList: { contains: () => false }, getAttribute: () => null }, clientX: 300, clientY: 1000 });
assert.strictEqual(tip.style.display, 'none', 'Moving off bars onto empty SVG whitespace must hide tooltip');

console.log('ALL 4 CHART TOOLTIP POSITIONING TESTS PASSED!');
