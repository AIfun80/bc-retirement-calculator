const fs = require('fs');
const vm = require('vm');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(FILE, 'utf8');
const scriptContent = html.match(/<script>([\s\S]*?)<\/script>/)[1];

const htmlIds = new Set();
let m;
const htmlIdRegex = /\bid=['"]([^'"]+)['"]/g;
while ((m = htmlIdRegex.exec(html)) !== null) htmlIds.add(m[1]);

function buildHarness(overrides = {}) {
  const elements = {};
  const mk = (id) => ({
    id, value: '', innerText: '', innerHTML: '', style: {}, className: '', disabled: false,
    addEventListener: () => {}, setAttribute: () => {}, getAttribute: () => null, appendChild: () => {},
    classList: { add: () => {}, remove: () => {}, contains: () => false }
  });
  let match;
  const inRe = /<input[^>]*id=['"]([^'"]+)['"][^>]*value=['"]([^'"]*)['"]/g;
  while ((match = inRe.exec(html)) !== null) {
    elements[match[1]] = mk(match[1]);
    elements[match[1]].value = match[2];
  }
  const selRe = /<select[^>]*id=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/select>/g;
  while ((match = selRe.exec(html)) !== null) {
    const el = mk(match[1]);
    const optMatch = match[2].match(/<option[^>]*value=['"]([^'"]*)['"][^>]*selected/) || match[2].match(/<option[^>]*value=['"]([^'"]*)['"]/);
    if (optMatch) el.value = optMatch[1];
    elements[match[1]] = el;
  }
  for (const id of htmlIds) if (!elements[id]) elements[id] = mk(id);
  for (const [k, v] of Object.entries(overrides)) {
    if (!elements[k]) elements[k] = mk(k);
    elements[k].value = String(v);
  }
  const getOrMake = (id) => {
    if (!elements[id]) elements[id] = mk(id);
    return elements[id];
  };
  const sandbox = {
    document: {
      getElementById: getOrMake,
      querySelectorAll: () => [],
      createElement: () => mk('dynamic'),
      body: { appendChild: () => {}, removeChild: () => {} }
    },
    window: {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob: function() {},
    Math, parseInt, parseFloat, isNaN, isFinite, console,
    setTimeout: (fn) => fn(), clearTimeout: () => {}, setInterval: () => {}, alert: () => {}
  };
  vm.runInContext(scriptContent + '\nwindow.__get = (n) => eval(n);', vm.createContext(sandbox));
  return { get: sandbox.window.__get, el: getOrMake };
}

// Deterministic seeded PRNG for apples-to-apples before/after comparison
function makeRng(seed = 123456) {
  let s = seed >>> 0;
  return function() {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const scenarios = [
  { label: 'Retire 50 @ $95k, Wedge 2.0y, Early 60/65, GBM', overrides: { retireAge: 50, wedgeYears: 2.0, cppStrategyMode: 'early60', mcStressPeriod: 'none' }, net: 95000 },
  { label: 'Retire 50 @ $95k, Wedge 2.5y, Early 60/65, Bear Shock', overrides: { retireAge: 50, wedgeYears: 2.5, cppStrategyMode: 'early60', mcStressPeriod: 'bear3' }, net: 95000 },
  { label: 'Retire 49 @ $90k, Wedge 2.5y, Early 60/65, Dotcom', overrides: { retireAge: 49, wedgeYears: 2.5, cppStrategyMode: 'early60', mcStressPeriod: 'dotcom' }, net: 90000 },
  { label: 'Retire 50 @ $95k, Wedge 2.0y, TFSA-First, Bear Shock', overrides: { retireAge: 50, wedgeYears: 2.0, wedgeFundingSource: 'tfsa_first', cppStrategyMode: 'early60', mcStressPeriod: 'bear3' }, net: 95000 }
];

scenarios.forEach((sc, idx) => {
  const h = buildHarness(sc.overrides);
  h.get('recalculate')();
  const cfg = h.get('currentOptimalCfg');
  const s = h.get('getMcSettings')();
  const rng = makeRng(9001 + idx);
  const origRandom = Math.random;
  Math.random = rng;
  const trials = 300;
  let wins = 0;
  const wealths = [];
  for (let t = 0; t < trials; t++) {
    const p = h.get('buildMcPath')(s.yearsToRetire, s.totalRetireYears, s.accumRoi, s.drawRoi, s.vol, s.stressMode);
    const sim = h.get('runSimulation')(sc.net, cfg, true, p.decumRois, p.accumRois);
    wealths.push(sim.finalBal);
    if (!sim.depleted && sim.finalBal >= 0) wins++;
  }
  Math.random = origRandom;
  wealths.sort((a, b) => a - b);
  const p50 = wealths[Math.floor(wealths.length * 0.5)];
  console.log(`${sc.label} => Win Rate: ${(wins/trials*100).toFixed(1)}% | Median Wealth: $${Math.round(p50).toLocaleString()}`);
});
