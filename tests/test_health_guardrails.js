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
  const getOrMake = (id) => elements[id] || (elements[id] = mk(id));
  const sandbox = {
    document: {
      getElementById: getOrMake,
      querySelectorAll: () => [],
      createElement: () => mk('d'),
      body: { appendChild: () => {}, removeChild: () => {} }
    },
    window: {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob: function() {},
    Math, parseInt, parseFloat, isNaN, isFinite, console, JSON, Array, Object,
    setTimeout: (fn) => fn(), clearTimeout: () => {}, setInterval: () => {}, alert: () => {}
  };
  vm.runInContext(scriptContent + '\nwindow.__get = (n) => eval(n);\nwindow.__set = (n, v) => eval(`(${n} = ${JSON.stringify(v)})`);', vm.createContext(sandbox));
  return { get: sandbox.window.__get, set: sandbox.window.__set, el: getOrMake };
}

let passed = 0, failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log('PASS:', name);
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '-', e.message);
    failed++;
  }
}

const cfg = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };

// 1. Default DOM & profileFields registration
check('UI defaults and profileFields registration', () => {
  const h = buildHarness();
  assert.strictEqual(h.el('pre65HealthCost').value, '0');
  assert.strictEqual(h.el('guardrailMode').value, 'none');
  const fields = h.get('profileFields');
  assert(fields.includes('pre65HealthCost'), 'pre65HealthCost in profileFields');
  assert(fields.includes('guardrailMode'), 'guardrailMode in profileFields');
});

// 2. Pre-65 Health/Dental exact proration & age-65 dropoff + Cash Wedge impact
check('Pre-65 Health/Dental exact proration and age-65 stepdown', () => {
  const h0 = buildHarness({ pre65HealthCost: '0', p1CurrentAge: '46', p2CurrentAge: '44' });
  const h36 = buildHarness({ pre65HealthCost: '3600', p1CurrentAge: '46', p2CurrentAge: '44' });
  const res0 = h0.get('runSimulation')(100000, cfg, false);
  const res36 = h36.get('runSimulation')(100000, cfg, false);

  const ret0 = res0.schedule.filter(r => r.badge !== 'tag-accum');
  const ret36 = res36.schedule.filter(r => r.badge !== 'tag-accum');
  const row0 = ret0[0];
  const row36 = ret36[0];
  assert(Math.abs((row36.numNet - row0.numNet) - 3600) < 5, `Yr1 health add expected ~3600, got ${row36.numNet - row0.numNet}`);
  assert.strictEqual(Math.round(row36.pre65HealthAdd), 3600);

  // Partner 1 default age 46, Partner 2 default age 44 -> when P1 reaches 65, P2 is 63 -> exactly half (+1800)
  const halfRow36 = ret36.find(r => r.ageLabel === '65 / 63');
  const halfRow0 = ret0.find(r => r.ageLabel === '65 / 63');
  assert(halfRow36 && halfRow0, 'Expected age 65 / 63 row');
  assert(Math.abs((halfRow36.numNet - halfRow0.numNet) - 1800) < 5, `Half health add expected ~1800, got ${halfRow36.numNet - halfRow0.numNet}`);
  assert.strictEqual(Math.round(halfRow36.pre65HealthAdd), 1800);

  // When both >=65 (67 / 65) -> 0
  const post65Row36 = ret36.find(r => r.ageLabel === '67 / 65');
  const post65Row0 = ret0.find(r => r.ageLabel === '67 / 65');
  assert(post65Row36 && post65Row0, 'Expected age 67 / 65 row');
  assert(Math.abs(post65Row36.numNet - post65Row0.numNet) < 5, `Post-65 health add expected 0, got ${post65Row36.numNet - post65Row0.numNet}`);
  assert.strictEqual(post65Row36.pre65HealthAdd, 0);

  // Cash Wedge increases appropriately when pre-65 health raises shortfall
  assert(res36.initialWedge > res0.initialWedge, 'Initial Cash Wedge should reflect pre-65 health cost');
});

// 3. Health toggle lowers max sustainable ceiling appropriately
check('Pre-65 Health/Dental adjusts deterministic sustainable ceiling', () => {
  const h0 = buildHarness({ pre65HealthCost: '0' });
  const h48 = buildHarness({ pre65HealthCost: '4800' });
  const max0 = h0.get('solveMaxIncomeForCppConfig')(cfg);
  const max48 = h48.get('solveMaxIncomeForCppConfig')(cfg);
  assert(max48 < max0 - 1500 && max48 > max0 - 5000, `Expected max48 (${max48}) lower than max0 (${max0}) by amortized health cost`);
});

// 4. Guardrails never trigger in steady deterministic run
check('Guardrails stay silent in steady deterministic runs', () => {
  const h = buildHarness({ guardrailMode: 'trim15', pre65HealthCost: '3600' });
  const res = h.get('runSimulation')(100000, cfg, false);
  const retRows = res.schedule.filter(r => r.badge !== 'tag-accum');
  assert.strictEqual(res.guardrailTriggerYears, 0, 'Steady deterministic run must have 0 guardrail triggers');
  assert(retRows.every(r => r.guardrailCut === 0 && !r.stage.includes('Guardrail')), 'No retirement row should be tagged Guardrail');
});

// 5. Guardrails cut discretionary spending in bear/trough years, leave health essential intact, and restore after recovery
check('Guardrails trim crash & sub-85% trough years, protect Pre-65 Health, and restore on recovery', () => {
  const h = buildHarness({ guardrailMode: 'trim15', pre65HealthCost: '3600' });
  // Yr1: -22% (negative return), Yr2: -15% (negative return), Yr3: +2% (marketHealth < 0.85),
  // Yr4: +55% (marketHealth recovers above 0.85 after Yr4 return), Yr5+: +4% (restores 100%)
  const rois = [-0.22, -0.15, 0.02, 0.55, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04];
  const res = h.get('runSimulation')(100000, cfg, false, rois);
  const retRows = res.schedule.filter(r => r.badge !== 'tag-accum');

  const y1 = retRows[0];
  assert.strictEqual(y1.guardrailCut, 0.15);
  assert(y1.stage.includes('[Guardrail -15%]'), `Expected tag in Yr1 stage: ${y1.stage}`);
  assert(Math.abs(y1.numNet - 88600) < 5, `Yr1 net expected 88600 (85k + 3.6k health), got ${y1.numNet}`);

  assert.strictEqual(retRows[2].guardrailCut, 0.15, 'Yr3 still inside sub-85% trough -> guardrail stays active');

  const y5 = retRows[4];
  assert.strictEqual(y5.guardrailCut, 0, 'Yr5 after rebound should restore 100% spending');
  assert(Math.abs(y5.numNet - 103600) < 5, `Yr5 restored net expected 103600, got ${y5.numNet}`);
});

// 6. Prosperity override suppresses guardrails when portfolio >= 115% peak
check('Prosperity cushion (>=115% retirement peak) suppresses minor dip guardrails', () => {
  const h = buildHarness({ guardrailMode: 'trim15' });
  const rois = [0.60, -0.02, 0.04, 0.04, 0.04];
  const res = h.get('runSimulation')(100000, cfg, false, rois);
  const retRows = res.schedule.filter(r => r.badge !== 'tag-accum');
  assert.strictEqual(retRows[0].guardrailCut, 0);
  assert.strictEqual(retRows[1].guardrailCut, 0, 'Yr2 minor dip after 60% boom should not trigger guardrail');
});

// 7. Bear/Dotcom Monte Carlo survival lift with Guardrails enabled
check('Bear/Dotcom Monte Carlo survival improves meaningfully with Guardrails enabled', () => {
  const hNone = buildHarness({ guardrailMode: 'none', mcStressPeriod: 'dotcom', mcRuns: '100' });
  const hTrim = buildHarness({ guardrailMode: 'trim15', mcStressPeriod: 'dotcom', mcRuns: '100' });
  const s = hNone.get('getMcSettings')();

  const paths = [];
  for (let i = 0; i < 100; i++) {
    paths.push(hNone.get('buildMcPath')(s.yearsToRetire, s.totalRetireYears, s.accumRoi, s.drawRoi, s.vol, 'dotcom'));
  }

  let winsNone = 0, winsTrim = 0;
  let avgGuardYrs = 0;
  for (let i = 0; i < 100; i++) {
    const rN = hNone.get('runSimulation')(115000, cfg, true, paths[i].decumRois, paths[i].accumRois);
    const rT = hTrim.get('runSimulation')(115000, cfg, true, paths[i].decumRois, paths[i].accumRois);
    if (!rN.depleted && rN.finalBal >= 0) winsNone++;
    if (!rT.depleted && rT.finalBal >= 0) winsTrim++;
    avgGuardYrs += rT.guardrailTriggerYears;
  }
  avgGuardYrs /= 100;
  console.log(`  Dotcom @ $115k/yr: No Guardrails = ${winsNone.toFixed(1)}% vs -15% Guardrails = ${winsTrim.toFixed(1)}% (avg ${avgGuardYrs.toFixed(1)} yrs trimmed)`);
  assert(winsTrim > winsNone + 4, `Expected -15% guardrails (${winsTrim}) to beat none (${winsNone}) on $115k Dotcom stress`);
  assert(avgGuardYrs >= 5 && avgGuardYrs < 40, `Expected selective guardrail trigger frequency across 46yr horizon (restoring on recovery), got ${avgGuardYrs}`);
});

// 8. JSON profile export / import round-trip preserves pre65HealthCost & guardrailMode
check('JSON profile save/load preserves pre65HealthCost & guardrailMode', () => {
  const h = buildHarness({ pre65HealthCost: '3600', guardrailMode: 'trim10' });
  const data = h.get('getProfileData')();
  assert.strictEqual(data.pre65HealthCost, '3600');
  assert.strictEqual(data.guardrailMode, 'trim10');

  const hFresh = buildHarness();
  hFresh.get('applyProfileData')(data);
  assert.strictEqual(hFresh.el('pre65HealthCost').value, '3600');
  assert.strictEqual(hFresh.el('guardrailMode').value, 'trim10');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
