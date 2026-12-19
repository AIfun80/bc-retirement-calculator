const fs = require('fs');
const vm = require('vm');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(FILE, 'utf8');

const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
const scriptContent = scriptMatch[1];

const htmlIds = new Set();
const htmlIdRegex = /\bid=['"]([^'"]+)['"]/g;
let m;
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

  for (const id of htmlIds) {
    if (!elements[id]) elements[id] = mk(id);
  }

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
    window: { showSaveFilePicker: null },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob: function(chunks, opts) {},
    Math: Math,
    parseInt: parseInt,
    parseFloat: parseFloat,
    isNaN: isNaN,
    isFinite: isFinite,
    console: console,
    setTimeout: (fn) => fn(),
    setInterval: () => {},
    alert: () => {}
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(scriptContent, context);

  return {
    ctx: sandbox,
    get: (fnName) => sandbox[fnName],
    el: (id) => elements[id]
  };
}

console.log('Testing retirement at 52, 50, and 49...');

[52, 50, 49].forEach(retAge => {
  const h = buildHarness({ retireAge: retAge });
  h.get('recalculate')();
  const ceiling = h.ctx.maxOptimizedS1Net;
  const cfg = h.ctx.currentOptimalCfg;
  console.log(`\n========================================`);
  console.log(`Retirement Age: ${retAge}`);
  console.log(`Deterministic Max Stage 1 Ceiling: $${Math.round(ceiling).toLocaleString()}/yr`);
  console.log(`Optimal CPP/OAS Config:`, cfg);
  console.log(`Bridge Duration:`, h.el('bridgeDurationText').innerText);

  // Monte Carlo evaluation at ceiling
  let wins = 0;
  const trials = 500;
  for (let i = 0; i < trials; i++) {
    let accumRois = [];
    for (let y = 0; y < (retAge - 45); y++) accumRois.push(h.get('gbmReturn')(h.get('toRealRate')(0.07, 0.021, 'nominal'), 0.11));
    let decumRois = [];
    for (let y = 0; y < (95 - retAge + 1); y++) decumRois.push(h.get('gbmReturn')(h.get('toRealRate')(0.055, 0.021, 'nominal'), 0.11));
    let sim = h.get('runSimulation')(ceiling, cfg, true, decumRois, accumRois);
    if (!sim.depleted && sim.finalBal >= 0) wins++;
  }
  console.log(`Monte Carlo Success at Ceiling: ${(wins/trials*100).toFixed(1)}%`);

  // Let's test a realistic target net spending e.g. $100k, $90k, $80k, $70k
  [100000, 90000, 80000, 70000].forEach(target => {
    let tWins = 0;
    for (let i = 0; i < trials; i++) {
      let accumRois = [];
      for (let y = 0; y < (retAge - 45); y++) accumRois.push(h.get('gbmReturn')(h.get('toRealRate')(0.07, 0.021, 'nominal'), 0.11));
      let decumRois = [];
      for (let y = 0; y < (95 - retAge + 1); y++) decumRois.push(h.get('gbmReturn')(h.get('toRealRate')(0.055, 0.021, 'nominal'), 0.11));
      let sim = h.get('runSimulation')(target, cfg, true, decumRois, accumRois);
      if (!sim.depleted && sim.finalBal >= 0) tWins++;
    }
    console.log(`  Target $${(target/1000)}k/yr -> Monte Carlo Win Rate: ${(tWins/trials*100).toFixed(1)}%`);
  });
});
