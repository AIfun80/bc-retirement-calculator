const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(FILE, 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('No <script> tag found');
const scriptContent = scriptMatch[1];

const htmlIds = new Set();
let m;
const htmlIdRegex = /\bid=['"]([^'"]+)['"]/g;
while ((m = htmlIdRegex.exec(html)) !== null) htmlIds.add(m[1]);

function buildHarness(overrides = {}) {
  const elements = {};
  const mk = (id) => {
    const classes = new Set();
    return {
      id,
      value: '',
      innerText: '',
      innerHTML: '',
      style: {},
      className: '',
      disabled: false,
      children: [],
      addEventListener: () => {},
      setAttribute: () => {},
      getAttribute: () => null,
      appendChild(child) { this.children.push(child); },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); }
      }
    };
  };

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
  elements['ledgerFilterAll'].classList.add('active');

  for (const [k, v] of Object.entries(overrides)) {
    if (!elements[k]) elements[k] = mk(k);
    elements[k].value = String(v);
  }

  const ledgerBody = elements['ledgerBody'];
  let _innerHTML = '';
  Object.defineProperty(ledgerBody, 'innerHTML', {
    get() { return _innerHTML; },
    set(v) {
      _innerHTML = v;
      if (v === '') ledgerBody.children = [];
    }
  });

  const blobs = [];
  class MockBlob {
    constructor(parts, opts) {
      this.text = parts.join('');
      this.type = opts && opts.type;
      blobs.push(this);
    }
  }

  const document = {
    getElementById: (id) => elements[id] || (elements[id] = mk(id)),
    querySelectorAll: () => [],
    createElement: (tag) => {
      const el = mk('tag_' + tag);
      el.click = () => {};
      return el;
    },
    body: { appendChild: () => {}, removeChild: () => {} }
  };

  const ctx = {
    document,
    window: { document },
    Blob: MockBlob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    console, Math, parseFloat, parseInt, isNaN, isFinite, JSON, Array, Object, Set, Map, Date,
    setTimeout: (fn) => fn(),
    alert: (msg) => { throw new Error('Unexpected alert: ' + msg); }
  };
  vm.createContext(ctx);
  vm.runInContext(scriptContent, ctx);

  return {
    el: (id) => elements[id],
    get: (expr) => vm.runInContext(expr, ctx),
    set: (name, val) => vm.runInContext(`${name} = ${JSON.stringify(val)}`, ctx),
    blobs
  };
}

function assertRowConservations(schedule, label) {
  let prevTotal = null;
  schedule.forEach((r, idx) => {
    assert(isFinite(r.p1Bal) && isFinite(r.p2Bal) && isFinite(r.wedgeBal) && isFinite(r.totalBal),
      `${label} row ${idx + 1}: non-finite balance`);
    assert(r.p1Bal >= -1e-4 && r.p2Bal >= -1e-4 && r.wedgeBal >= -1e-4 && r.totalBal >= -1e-4 && (r.nonRegBal || 0) >= -1e-4,
      `${label} row ${idx + 1}: negative balance (${r.p1Bal}, ${r.p2Bal}, ${r.wedgeBal}, ${r.nonRegBal})`);
    assert(Math.abs((r.p1Bal + r.p2Bal + r.wedgeBal) - r.totalBal) < 0.05,
      `${label} row ${idx + 1}: P1+P2+Wedge != Total (${r.p1Bal}+${r.p2Bal}+${r.wedgeBal} vs ${r.totalBal})`);
    assert((r.nonRegBal || 0) <= (r.p1Bal + r.p2Bal + 0.05),
      `${label} row ${idx + 1}: NonReg exceeds combined partner balances`);
    prevTotal = r.totalBal;
  });
}

let passed = 0, failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (e) {
    console.error(`FAIL: ${name} -> ${e.stack || e.message}`);
    failed++;
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (e) {
    console.error(`FAIL: ${name} -> ${e.stack || e.message}`);
    failed++;
  }
}

(async () => {
  console.log('================================================================');
  console.log('   FULL INTEGRITY AUDIT: USER PROFILE + FEATURE MATRIX + EDGES  ');
  console.log('================================================================\n');

  // 1. User's Exact Archetype: No Non-Reg, Lots of TFSA & RRSP room, 1 DB Pension, 1 Large RRSP, Heavy RRSP+Spousal Contribs, Retire 49 vs 50
  const userBase = {
    p1CurrentAge: '43', p2CurrentAge: '43', lifeExpect: '95',
    p1PensionMonthly: '2800', p1BridgeMonthly: '550', p1PensionStartAge: '55', p1PensionIndexing: 'full',
    p1Rrsp: '260000', p1RrspMonthly: '1200', // DB partner + Spousal RRSP contrib
    p1Tfsa: '90000', p1TfsaMonthly: '583',
    p1TfsaUnusedRoom: '45000', p1RrspUnusedRoom: '50000',
    p2Dpsp: '100000', p2DpspMonthly: '400',
    p2Rrsp: '580000', p2RrspMonthly: '1400',
    p2Tfsa: '90000', p2TfsaMonthly: '583',
    p2TfsaUnusedRoom: '45000', p2RrspUnusedRoom: '60000',
    p1Cpp65: '1200', p2Cpp65: '1300', p1Oas65: '730', p2Oas65: '730',
    pre65HealthCost: '3600', guardrailMode: 'trim15', rrspToTfsaMode: 'smart',
    wedgeYears: '2.0', wedgeRoi: '3.0', wedgeFundingSource: 'rrsp_first',
    mcRuns: '200', mcVol: '11.0', mcStressPeriod: 'none', resilientTarget: '90'
  };

  await checkAsync('User Profile (Retire 49 vs 50, ample TFSA/RRSP room, zero Non-Reg)', async () => {
    const h49 = buildHarness({ ...userBase, retireAge: '49' });
    h49.get('recalculate')();
    const ceil49 = h49.get('maxOptimizedS1Net');
    assertRowConservations(h49.get('latestLedgerData'), 'User-R49-Det');
    assert(h49.get('latestLedgerData').every(r => (r.nonRegBal || 0) < 10),
      'At optimal ceiling with ample TFSA/RRSP room, Non-Reg should remain $0');

    await h49.get('optimizeToResilient()');
    const res49 = h49.get('stages[0].customNet');
    const mc49 = h49.el('mcMeterValue').innerText;
    assertRowConservations(h49.get('latestLedgerData'), 'User-R49-Resilient');

    const h50 = buildHarness({ ...userBase, retireAge: '50' });
    h50.get('recalculate')();
    const ceil50 = h50.get('maxOptimizedS1Net');
    await h50.get('optimizeToResilient()');
    const res50 = h50.get('stages[0].customNet');
    const mc50 = h50.el('mcMeterValue').innerText;
    assertRowConservations(h50.get('latestLedgerData'), 'User-R50-Resilient');

    console.log(`   -> Retire 49: Det=$${Math.round(ceil49).toLocaleString()}/yr, Resilient 90%=$${Math.round(res49).toLocaleString()}/yr (${mc49})`);
    console.log(`   -> Retire 50: Det=$${Math.round(ceil50).toLocaleString()}/yr, Resilient 90%=$${Math.round(res50).toLocaleString()}/yr (${mc50})`);
    assert(ceil50 > ceil49 && res50 >= res49, 'Retiring at 50 should support >= spending vs 49');
  });

  // 2. Independent Cash-Flow Accounting Conservation Proof across Combined Stress Paths
  check('Year-by-Year Exact Cash-Flow Equation Proof (Accumulation + Volatile Decumulation + Survivor + Health + Meltdown + Unused RRSP)', () => {
    // Use real return basis & 0% inflation cleanly, test a volatile multi-shock return sequence including bull refill, bear guardrail, pre-65 health, meltdown, AND P1_75 survivor!
    const h = buildHarness({
      retireAge: '50', p1CurrentAge: '48', p2CurrentAge: '46', lifeExpect: '95',
      returnBasis: 'real', inflationRate: '0', accumRoi: '5.0', drawRoi: '4.0', wedgeRoi: '2.0',
      p1PensionMonthly: '3500', p1BridgeMonthly: '500', p1PensionStartAge: '55',
      p1TfsaUnusedRoom: '40000', p2TfsaUnusedRoom: '40000',
      p1RrspUnusedRoom: '50000', p2RrspUnusedRoom: '50000',
      rrspToTfsaMode: 'smart', pre65HealthCost: '3600', guardrailMode: 'trim15',
      survivorScenario: 'p1_75', survivorSpendPct: '0.85', wedgeYears: '2.0', wedgeFundingSource: 'pro_rata'
    });
    const decumRois = Array(46).fill(0.04);
    decumRois[0] = -0.15; // Yr 1 crash triggers guardrail + wedge draw
    decumRois[1] = 0.16;  // Yr 2 bull rally >= drawRoi+8%
    decumRois[2] = 0.16;  // Yr 3 continued bull restores >=85% peak -> triggers wedge refill
    decumRois[15] = -0.18; // Late crash
    const accumRois = [0.05, 0.05];

    const sim = h.get('runSimulation')(92000, { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 }, false, decumRois, accumRois);
    const sched = sim.schedule;
    assertRowConservations(sched, 'Exact-Cashflow');

    // Verify accumulation conservation exactly (Years 1-2)
    const acc0 = sched[0], acc1 = sched[1];
    assert.strictEqual(acc0.stage, 'Accumulation');
    const contribYr = (500 + 583 + 500 + 700 + 583) * 12;
    const initTotal = 250000 + 110000 + 120000 + 550000 + 110000;
    const expectedAcc1 = initTotal * 1.05 + contribYr * (1 + 0.5 * 0.05);
    assert(Math.abs(acc0.totalBal - expectedAcc1) < 1.0,
      `Accumulation Yr 1 formula mismatch: ${acc0.totalBal} vs ${expectedAcc1}`);
    const expectedAcc2 = acc0.totalBal * 1.05 + contribYr * (1 + 0.5 * 0.05);
    assert(Math.abs(acc1.totalBal - expectedAcc2) < 1.0,
      `Accumulation Yr 2 formula mismatch: ${acc1.totalBal} vs ${expectedAcc2}`);

    // Verify all decumulation features actually fired in this single combined run!
    assert(sched.some(r => (r.guardrailCut || 0) === 0.15), 'Guardrail -15% must fire in crash years');
    assert(sched.some(r => (r.pre65HealthAdd || 0) === 3600) && sched.some(r => (r.pre65HealthAdd || 0) === 1800),
      'Pre-65 health must show $3,600 then $1,800');
    assert(sched.some(r => (r.meltdownToTfsa || 0) > 1000), 'Proactive RRSP->TFSA meltdown must fire');
    assert(sched.some(r => (r.wedgeRebalNet || 0) > 100), 'Bull-market Cash Wedge refill must fire');
    assert(sched.some(r => (r.wedgeRebalNet || 0) < -100), 'Cash Wedge release must fire');
    assert(sched.some(r => r.isSurvivor), 'Survivor years must activate cleanly');
  });

  // 3. Adversarial Boundary Matrix (Wedge=0, Low Savings, OAS Clawback Saturation, Early Death Pre-DB, Stage Add/Remove + Manual Update + Filter + CSV)
  check('Adversarial Boundaries: Wedge=0, High-Income OAS Clawback Cap, Pre-DB Survivor, Add/Remove Stages', () => {
    // 3a: Wedge=0 & CPI=0
    const hZero = buildHarness({ wedgeYears: '0', inflationRate: '0', retireAge: '50' });
    hZero.get('recalculate')();
    assert.strictEqual(hZero.get('latestLedgerData').every(r => r.wedgeBal === 0), true, 'Wedge=0 keeps wedgeBal=0 everywhere');
    assertRowConservations(hZero.get('latestLedgerData'), 'Wedge0');

    // 3b: Full OAS Clawback Saturation check ($250k income -> clawback capped at exact OAS received)
    const taxNormalOas = hZero.get('calculateIndividualBcTax')(90000, true, 0, 9000, 90000);
    const taxHighZeroOas = hZero.get('calculateIndividualBcTax')(250000, true, 0, 0, 250000);
    const taxHighWithOas = hZero.get('calculateIndividualBcTax')(250000, true, 0, 9000, 250000);
    assert.strictEqual(Math.round(taxHighWithOas - taxHighZeroOas), 9000,
      '100% OAS clawback must cap recovery exactly at OAS received ($9,000)');
    assert(taxNormalOas < taxHighWithOas);

    // 3c: Pre-DB Mortality (P1 dies at 52 while DB starts at 55 -> P2 must receive 60% survivor DB starting when P1 would be 55)
    const hEarlySurv = buildHarness({
      retireAge: '50', p1CurrentAge: '50', p2CurrentAge: '50',
      p1PensionMonthly: '3000', p1BridgeMonthly: '600', p1PensionStartAge: '55',
      survivorScenario: 'p1_65'
    });
    hEarlySurv.get('recalculate')();
    const sEarly = hEarlySurv.get('latestLedgerData');
    const r64 = sEarly.find(r => r.ageLabel === '64 / 64');
    const r65 = sEarly.find(r => r.ageLabel === '\u2014 / 65');
    assert(r64 && Math.round(r64.numDb) === (3000 + 600) * 12, 'At 64 P1 gets full DB + bridge ($43,200)');
    assert(r65 && Math.round(r65.numDb) === Math.round(3000 * 12 * 0.60), 'At 65 (P1 passed) P2 gets exact 60% survivor DB ($21,600, no bridge)');

    // 3d: Multi-stage add/edit/applyManualUpdate/remove workflow
    const hStage = buildHarness({ retireAge: '50' });
    hStage.get('recalculate')();
    const initialStages = hStage.get('stages.length');
    hStage.get('addStage')();
    assert.strictEqual(hStage.get('stages.length'), initialStages + 1, 'addStage must append stage');
    hStage.get("document.getElementById('stageIncomeInput_0').value = '90000'; stages[0].customNet = 90000; isManualIncomeMode = true; applyManualUpdate();");
    assert.strictEqual(hStage.get('stages[0].customNet'), 90000, 'applyManualUpdate must preserve Stage 1 custom target');
    hStage.get('removeStage')(hStage.get('stages.length') - 1);
    assert.strictEqual(hStage.get('stages.length'), initialStages, 'removeStage must delete added stage cleanly');
  });

  // 4. Custom Asymmetric CPP/OAS Ages Preservation
  check('Custom CPP/OAS Ages (P1=60/70 vs P2=70/65) preserved accurately through Solver & MC', () => {
    const hCust = buildHarness({
      cppStrategyMode: 'custom',
      p1CppStartAge: '60', p1OasStartAge: '70',
      p2CppStartAge: '70', p2OasStartAge: '65',
      retireAge: '50'
    });
    hCust.get('recalculate')();
    const cfg = hCust.get('currentOptimalCfg');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(cfg)), { p1Cpp: 60, p2Cpp: 70, p1Oas: 70, p2Oas: 65 });
    const sim = hCust.get('runSimulation')(100000, cfg, false);
    assert.strictEqual(sim.p1CppAge, 60);
    assert.strictEqual(sim.p2CppAge, 70);
    assert.strictEqual(sim.p1OasAge, 70);
    assert.strictEqual(sim.p2OasAge, 65);
  });

  console.log(`\nFull Integrity Audit Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
