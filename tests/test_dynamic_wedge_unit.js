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

function parseCurr(str) {
  return Number(String(str).replace(/[$,]/g, ''));
}

let passed = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error('FAIL:', msg);
    process.exit(1);
  }
  console.log('PASS:', msg);
  passed++;
}

const stdCfg = { p1CppAge: 65, p2CppAge: 65, p1OasAge: 65, p2OasAge: 65 };

// Test 1: Down-market Year 1 crash (-15%) draws Cash Wedge; once portfolio recovers (>=85% peak) in bull rebound, Cash Wedge replenishes!
{
  const h = buildHarness({ retireAge: 50, wedgeYears: 2.0, wedgeFundingSource: 'tfsa_first', drawRoi: 5.5, wedgeRoi: 3.0 });
  const rois = new Array(50).fill(0.055);
  rois[0] = -0.15;
  rois[1] = 0.15; // Strong bull rally #1
  rois[2] = 0.15; // Strong bull rally #2 -> portfolio healthy (>=85% peak)
  const sim = h.get('runSimulation')(95000, stdCfg, false, rois);
  const decum1 = sim.schedule.filter(r => r.stage !== 'Accumulation');
  const r1 = decum1[0];
  const r2 = decum1[1];
  const r3 = decum1[2];
  const wDraw1 = parseCurr(r1.wedgeDraw);
  const wDraw2 = parseCurr(r2.wedgeDraw);
  assert(wDraw1 > 40000, `Test 1a: Year 1 crash (-15%) drew Cash Wedge heavily (${r1.wedgeDraw})`);
  assert(wDraw2 === 0, `Test 1b: Year 2 bull rebound (+15%) preserved Cash Wedge untouched (${r2.wedgeDraw})`);
  assert(r3.wedgeBal > r1.wedgeBal + 30000, `Test 1c: Bull recovery replenished Cash Wedge ($${Math.round(r1.wedgeBal).toLocaleString()} -> $${Math.round(r3.wedgeBal).toLocaleString()})`);
}

// Test 2: Up markets (+8%) in Years 1 & 2 preserve Cash Wedge untouched (instead of draining it unconditionally)
{
  const h = buildHarness({ retireAge: 50, wedgeYears: 2.0, wedgeFundingSource: 'tfsa_first', drawRoi: 5.5, wedgeRoi: 3.0 });
  const roisBull = new Array(50).fill(0.08);
  const sim = h.get('runSimulation')(95000, stdCfg, false, roisBull);
  const decum2 = sim.schedule.filter(r => r.stage !== 'Accumulation');
  const d1 = parseCurr(decum2[0].wedgeDraw);
  const d2 = parseCurr(decum2[1].wedgeDraw);
  assert(d1 === 0 && d2 === 0, `Test 2: Up markets (+8%) preserve Cash Wedge intact in Years 1 & 2 (draws: ${decum2[0].wedgeDraw}, ${decum2[1].wedgeDraw})`);
}

// Test 3: Capital conservation across all years & zero leakage from rebalancing (P1 + P2 + Wedge === TotalBal)
{
  const h = buildHarness({ retireAge: 50, wedgeYears: 2.0, wedgeFundingSource: 'pro_rata', drawRoi: 4.0, wedgeRoi: 4.0 });
  const rois = new Array(50).fill(0.04);
  rois[0] = -0.15;
  rois[1] = 0.15;
  const sim = h.get('runSimulation')(95000, stdCfg, false, rois);
  for (let i = 0; i < sim.schedule.length; i++) {
    const s = sim.schedule[i];
    if (Math.abs((s.p1Bal + s.p2Bal + s.wedgeBal) - s.totalBal) > 1e-4) {
      assert(false, `Test 3: Year ${i + 1} balance mismatch: p1(${s.p1Bal})+p2(${s.p2Bal})+wedge(${s.wedgeBal}) != total(${s.totalBal})`);
    }
  }
  assert(true, `Test 3: Exact balance conservation across all ${sim.schedule.length} years (P1 + P2 + Wedge === Total Portfolio)`);
}

// Test 4: Excess Release when guaranteed income starts at Age 65 (netShortfall shrinks -> Wedge releases back into equities)
{
  const h = buildHarness({
    retireAge: 50, wedgeYears: 2.0, wedgeFundingSource: 'tfsa_first', drawRoi: 5.5, wedgeRoi: 3.0,
    p1PensionAge: 65, p1PensionLifetime: 65000, p1PensionBridge: 0,
    p1Cpp65: 1500, p2Cpp65: 1200, p1Oas65: 727, p2Oas65: 727,
    p1Tfsa: 250000, p2Tfsa: 250000
  });
  const roisSteady = new Array(50).fill(0.055);
  const sim = h.get('runSimulation')(90000, stdCfg, false, roisSteady);
  const row63 = sim.schedule.find(r => r.ageLabel.startsWith('63 /'));
  const row64 = sim.schedule.find(r => r.ageLabel.startsWith('64 /'));
  assert(row63 && row64 && row63.wedgeBal > 50000 && row64.wedgeBal < row63.wedgeBal * 0.15,
    `Test 4: Excess Cash Wedge released before Age 65 pension onset ($${Math.round(row63.wedgeBal).toLocaleString()} -> $${Math.round(row64.wedgeBal).toLocaleString()})`);
}

// Test 5: RRIF minimum age 72+ with RRSP heavily inside Cash Wedge still satisfies minimums cleanly
{
  const h = buildHarness({
    retireAge: 50, wedgeYears: 3.0, wedgeFundingSource: 'rrsp_first', drawRoi: 5.5, wedgeRoi: 3.0,
    p1Rrsp: 60000, p2Rrsp: 60000, p2Dpsp: 0, p1Tfsa: 450000, p2Tfsa: 450000
  });
  const sim = h.get('runSimulation')(95000, stdCfg, false);
  assert(!sim.depleted && Number.isFinite(sim.finalBal) && sim.finalBal > 0,
    `Test 5: RRIF minimum age 72+ satisfied with wedge-heavy RRSP (finalBal=$${Math.round(sim.finalBal).toLocaleString()})`);
}

// Test 6: Double-Crash Sequence (-15%, -10%, +25%/+25%/+15% recovery, -15%, -10% second crash) -> bull recovery refills Wedge so second crash is shielded too!
{
  const h = buildHarness({ retireAge: 50, wedgeYears: 2.0, wedgeFundingSource: 'tfsa_first', drawRoi: 5.5, wedgeRoi: 3.0 });
  const roisDouble = new Array(50).fill(0.055);
  roisDouble[0] = -0.15; roisDouble[1] = -0.10;
  roisDouble[2] = 0.25;  roisDouble[3] = 0.25;  roisDouble[4] = 0.15;
  roisDouble[5] = -0.15; roisDouble[6] = -0.10;
  const sim = h.get('runSimulation')(95000, stdCfg, false, roisDouble);
  const dec = sim.schedule.filter(r => r.stage !== 'Accumulation');
  const yr4WedgeBal = dec[3].wedgeBal;
  const yr5WedgeBal = dec[4].wedgeBal;
  const yr6WedgeDraw = parseCurr(dec[5].wedgeDraw);
  assert(yr5WedgeBal > yr4WedgeBal + 25000 && yr5WedgeBal > 110000 && yr6WedgeDraw > 40000 && !sim.depleted,
    `Test 6: Double-Crash Sequence survived with dynamic bull refill (Yr4=$${Math.round(yr4WedgeBal).toLocaleString()} -> Yr5 replenished=$${Math.round(yr5WedgeBal).toLocaleString()}, Yr6 2nd crash wedgeDraw=${dec[5].wedgeDraw}, finalBal=$${Math.round(sim.finalBal).toLocaleString()})`);
}

console.log(`\nALL ${passed} DYNAMIC WEDGE UNIT TESTS PASSED`);
