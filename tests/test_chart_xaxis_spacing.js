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

function parseXAxisLabels(svgInner) {
  const labels = [];
  const rx = /<text x="([^"]+)" y="\d+" font-size="10\.5"[^>]*>(Age [^<]+)<\/text>/g;
  let match;
  while ((match = rx.exec(svgInner)) !== null) {
    labels.push({ x: parseFloat(match[1]), text: match[2] });
  }
  return labels;
}

const scenarios = [
  { p1: 43, p2: 43, retire: 49, lifeExp: 95, survivor: 'none' },
  { p1: 45, p2: 45, retire: 50, lifeExp: 95, survivor: 'none' },
  { p1: 45, p2: 45, retire: 52, lifeExp: 95, survivor: 'none' },
  { p1: 54, p2: 52, retire: 54, lifeExp: 95, survivor: 'none' }, // Previously collided Age 94 / Age 95!
  { p1: 50, p2: 50, retire: 50, lifeExp: 95, survivor: 'p1_75' }, // Survivor mortality fallback to P2 age at end
  { p1: 60, p2: 60, retire: 60, lifeExp: 95, survivor: 'none' },
  { p1: 75, p2: 75, retire: 75, lifeExp: 95, survivor: 'none' }
];

let passed = 0;
scenarios.forEach(s => {
  elements['p1CurrentAge'].value = String(s.p1);
  elements['p2CurrentAge'].value = String(s.p2);
  elements['retireAge'].value = String(s.retire);
  elements['lifeExpect'].value = String(s.lifeExp);
  elements['survivorScenario'].value = s.survivor;

  ctx.recalculate();

  // Check both Bar and Area modes produce identical non-overlapping X-axis ticks
  ctx.chartMode = 'bar';
  ctx.renderChart();
  const barLabels = parseXAxisLabels(elements['incomeChart'].innerHTML);

  ctx.chartMode = 'area';
  ctx.renderChart();
  const areaLabels = parseXAxisLabels(elements['incomeChart'].innerHTML);

  assert.deepStrictEqual(barLabels, areaLabels, `Bar and Area X-axis labels must match for retire=${s.retire}`);
  assert(barLabels.length >= 2, `Expected at least 2 axis labels for retire=${s.retire}`);
  assert.strictEqual(barLabels[barLabels.length - 1].text, `Age ${s.lifeExp}`, `Final label must be Age ${s.lifeExp}`);

  for (let i = 1; i < barLabels.length; i++) {
    const gap = barLabels[i].x - barLabels[i - 1].x;
    assert(gap >= 44, `Label collision at retire=${s.retire}: "${barLabels[i - 1].text}" (${barLabels[i - 1].x.toFixed(1)}) vs "${barLabels[i].text}" (${barLabels[i].x.toFixed(1)}) gap=${gap.toFixed(1)}px`);
  }
  passed++;
});

console.log(`ALL ${passed} CHART X-AXIS SPACING & PARITY TESTS PASSED!`);
