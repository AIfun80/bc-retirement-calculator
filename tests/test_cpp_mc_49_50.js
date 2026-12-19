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
  const sandbox = {
    document: {
      getElementById: (id) => elements[id] || mk(id),
      querySelectorAll: () => [],
      createElement: () => mk('dynamic'),
      body: { appendChild: () => {}, removeChild: () => {} }
    },
    window: {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob: function() {},
    Math, parseInt, parseFloat, isNaN, isFinite, console,
    setTimeout: (fn) => fn(), setInterval: () => {}, alert: () => {}
  };
  vm.runInContext(scriptContent + '\nwindow.__get = (n) => eval(n);', vm.createContext(sandbox));
  return { ctx: sandbox, get: sandbox.window.__get, el: (id) => elements[id] };
}

[50, 49].forEach(retAge => {
  const h = buildHarness({ retireAge: retAge });
  h.get('recalculate')();
  const detCfg = h.get('currentOptimalCfg');
  const detCeiling = h.get('maxOptimizedS1Net');
  console.log(`\n=== Retire Age ${retAge} ===`);
  console.log('Deterministic Auto-Optimize chose:', detCfg, 'Ceiling:', Math.round(detCeiling));

  // Compare MC win rates at $95,000 net spending for CPP 60/65 vs detCfg using identical random paths
  const trials = 500;
  const paths = [];
  for (let i = 0; i < trials; i++) {
    let accumRois = [];
    for (let y = 0; y < (retAge - 45); y++) accumRois.push(h.get('gbmReturn')(h.get('toRealRate')(0.07, 0.021, 'nominal'), 0.11));
    let decumRois = [];
    for (let y = 0; y < (95 - retAge + 1); y++) decumRois.push(h.get('gbmReturn')(h.get('toRealRate')(0.055, 0.021, 'nominal'), 0.11));
    paths.push({ accumRois, decumRois });
  }

  const configs = [
    { name: 'Det-Optimal (' + detCfg.p1Cpp + '/' + detCfg.p1Oas + ')', cfg: detCfg },
    { name: 'Early CPP 60 / OAS 65', cfg: { p1Cpp: 60, p2Cpp: 60, p1Oas: 65, p2Oas: 65 } },
    { name: 'Std 65 / 65', cfg: { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 } }
  ];

  configs.forEach(c => {
    let wins = 0;
    for (let i = 0; i < trials; i++) {
      const sim = h.get('runSimulation')(95000, c.cfg, true, paths[i].decumRois, paths[i].accumRois);
      if (!sim.depleted && sim.finalBal >= 0) wins++;
    }
    console.log(`  @ $95k/yr net -> ${c.name}: ${(wins/trials*100).toFixed(1)}% win rate`);
  });
});
