const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { load } = require('./harness.js');

const ROOT = path.resolve(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');

const DEFAULT_CFG = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };

// Extends harness.load() with Blob capture, row child tracking, and anchor click support for CSV/ledger tests.
function loadExtended(overrides = {}) {
  const h = load(overrides);
  const blobs = [];
  const createdRows = [];

  class MockBlob {
    constructor(parts, opts) {
      this.text = parts.join('');
      this.type = opts && opts.type ? opts.type : '';
      blobs.push(this);
    }
  }
  h.ctx.Blob = MockBlob;

  const ledgerBody = h.elements.ledgerBody;
  let _innerHTML = ledgerBody.innerHTML || '';
  ledgerBody.children = [];
  Object.defineProperty(ledgerBody, 'innerHTML', {
    get() { return _innerHTML; },
    set(v) {
      _innerHTML = v;
      if (v === '') ledgerBody.children = [];
    }
  });
  ledgerBody.appendChild = (c) => { ledgerBody.children.push(c); };

  const origCreateElement = h.ctx.document.createElement;
  h.ctx.document.createElement = (tag) => {
    const el = origCreateElement(tag);
    el.click = () => {};
    if (tag === 'tr') createdRows.push(el);
    return el;
  };

  return { ...h, blobs, createdRows };
}

function assertConservation(schedule, label) {
  schedule.forEach((r, idx) => {
    assert(Number.isFinite(r.p1Bal) && Number.isFinite(r.p2Bal) && Number.isFinite(r.wedgeBal || 0) && Number.isFinite(r.totalBal),
      `${label} row ${idx + 1}: non-finite balance`);
    assert(r.p1Bal >= -1e-4 && r.p2Bal >= -1e-4 && (r.wedgeBal || 0) >= -1e-4 && r.totalBal >= -1e-4 && (r.locDebt || 0) >= -1e-4,
      `${label} row ${idx + 1}: negative balance`);
    const netCheck = (r.p1Bal + r.p2Bal + (r.wedgeBal || 0)) - (r.locDebt || 0);
    assert(Math.abs(netCheck - r.totalBal) < 1.0,
      `${label} row ${idx + 1}: conservation mismatch (${netCheck} vs ${r.totalBal})`);
  });
}

function parseCsvRow(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

console.log('=== Test Suite: Extended Edge, Scenario, Statutory & Schema Audit ===');

// 1. Generic Synthetic Scenarios (Fixture A & B), JSON Round-Trip & CSV Export Integrity
{
  const scenarioFixtureA = {
    version: '8.1.0',
    retireAge: '49',
    lifeExpect: '95',
    inflationRate: '2.1',
    returnBasis: 'nominal',
    accumRoi: '6.5',
    drawRoi: '5.5',
    cppStrategyMode: 'optimize',
    rrspToTfsaMode: 'smart',
    pre65HealthCost: '3600',
    guardrailMode: 'trim10',
    survivorScenario: 'none',
    survivorSpendPct: '0.85',
    wedgeYears: '0.5',
    wedgeRoi: '2.5',
    wedgeFundingSource: 'tfsa_first',
    locMode: 'standby',
    locInterestRate: '4.2',
    locLtvPct: '30',
    p1Name: 'Partner A',
    p1CurrentAge: '46',
    p1PensionMonthly: '1000',
    p1BridgeMonthly: '350',
    p1PensionStartAge: '55',
    p1PensionIndexing: 'full',
    p1Rrsp: '125000',
    p1RrspMonthly: '2500',
    p1Tfsa: '130000',
    p1TfsaMonthly: '583',
    p1TfsaUnusedRoom: '0',
    p1RrspUnusedRoom: '0',
    p1Cpp65: '1150',
    p1Oas65: '730',
    p2Name: 'Partner B',
    p2CurrentAge: '45',
    p2Dpsp: '140000',
    p2DpspMonthly: '500',
    p2Rrsp: '360000',
    p2RrspMonthly: '1100',
    p2Tfsa: '320000',
    p2TfsaMonthly: '1000',
    p2TfsaUnusedRoom: '0',
    p2RrspUnusedRoom: '0',
    p2Cpp65: '1350',
    p2Oas65: '730',
    stages: [
      { name: 'Active Bridge & Go-Go', duration: 10, pct: 100, customNet: null },
      { name: 'Slow-Go Phase', duration: 10, pct: 80, customNet: null },
      { name: 'No-Go / Care Phase', duration: 0, pct: 65, customNet: null }
    ]
  };
  const hDec = loadExtended();
  hDec.ctx.applyProfileData(scenarioFixtureA);

  const decSched = hDec.get('latestLedgerData');
  assert(decSched.length > 10, 'Fixture A scenario must populate ledger');
  assertConservation(decSched, 'FixtureA');

  const decSim = hDec.ctx.runSimulation(hDec.get('maxOptimizedS1Net'), hDec.get('currentOptimalCfg'), false);
  assert.strictEqual(decSim.locActive, false, 'Fixture A has wedgeYears=0.5 so Standby LOC must be inactive');
  assert(hDec.elements.locStatusHint.innerText.includes('Inactive'), 'Fixture A LOC status hint must state Inactive');

  // Toggle wedgeYears to 0 -> Standby LOC must activate at 30% LTV of TFSA+NR collateral
  hDec.elements.wedgeYears.value = '0';
  hDec.ctx.recalculate();
  const decSimLoc = hDec.ctx.runSimulation(hDec.get('maxOptimizedS1Net'), hDec.get('currentOptimalCfg'), false);
  assert.strictEqual(decSimLoc.locActive, true, 'Setting wedgeYears=0 must activate Standby LOC');
  assert(decSimLoc.peakNonReg > 15000,
    `Expected Fixture A pre-retirement TFSA overflow ($5k/yr x 3 yrs) into Non-Reg > $15k, got ${decSimLoc.peakNonReg}`);
  assert(Math.abs(decSimLoc.initLocLimit - ((decSimLoc.peakTFSA + decSimLoc.peakNonReg) * 0.30)) < 1.0,
    `Expected initLocLimit = 30% of TFSA+NR (${(decSimLoc.peakTFSA + decSimLoc.peakNonReg) * 0.30}), got ${decSimLoc.initLocLimit}`);

  // Fixture B: wedgeYears=0, locMode='standby', cppStrategyMode='early60'
  const scenarioFixtureB = { ...scenarioFixtureA, wedgeYears: '0', cppStrategyMode: 'early60', guardrailMode: 'none' };
  const hNov = loadExtended();
  hNov.ctx.applyProfileData(scenarioFixtureB);
  const novSched = hNov.get('latestLedgerData');
  assertConservation(novSched, 'FixtureB');
  const novSim = hNov.ctx.runSimulation(hNov.get('maxOptimizedS1Net'), hNov.get('currentOptimalCfg'), false);
  assert.strictEqual(novSim.locActive, true, 'Fixture B must have Standby LOC active');
  assert.strictEqual(novSim.p1CppAge, 60);
  assert.strictEqual(novSim.p2CppAge, 60);
  assert.strictEqual(novSim.p1OasAge, 65);
  assert.strictEqual(novSim.p2OasAge, 65);

  // JSON round-trip on Fixture A
  const hRt1 = loadExtended();
  hRt1.ctx.applyProfileData(scenarioFixtureA);
  const simRt1 = hRt1.ctx.runSimulation(hRt1.get('maxOptimizedS1Net'), hRt1.get('currentOptimalCfg'), false);
  const exported = JSON.parse(JSON.stringify(hRt1.ctx.getProfileData()));
  const hRt2 = loadExtended();
  hRt2.ctx.applyProfileData(exported);
  const simRt2 = hRt2.ctx.runSimulation(hRt2.get('maxOptimizedS1Net'), hRt2.get('currentOptimalCfg'), false);
  assert.strictEqual(simRt2.totalPeak, simRt1.totalPeak, 'Round-trip totalPeak must be bit-identical');
  assert.strictEqual(simRt2.finalBal, simRt1.finalBal, 'Round-trip finalBal must be bit-identical');
  assert.strictEqual(simRt2.lifetimeTax, simRt1.lifetimeTax, 'Round-trip lifetimeTax must be bit-identical');
  assert.strictEqual(simRt2.schedule.length, simRt1.schedule.length, 'Round-trip schedule length must match');

  // CSV Export integrity on Fixture A
  hRt1.ctx.exportLedgerCSV();
  assert(hRt1.blobs.length === 1 && hRt1.blobs[0].type.includes('csv'), 'CSV export must emit a CSV Blob');
  const csvText = hRt1.blobs[0].text;
  assert.strictEqual(csvText.charCodeAt(0), 0xFEFF, 'CSV export must start with UTF-8 BOM');
  assert(!csvText.includes('NaN') && !csvText.includes('undefined'), 'CSV must not contain NaN or undefined');
  const lines = csvText.slice(1).split('\n').filter(Boolean);
  const headerCols = parseCsvRow(lines[0]);
  assert.strictEqual(headerCols.length, 33, `CSV header must have 33 columns, got ${headerCols.length}`);
  assert.strictEqual(lines.length - 1, hRt1.get('latestLedgerData').length, 'CSV data row count must match ledger');
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvRow(lines[i]);
    assert.strictEqual(cols.length, 33, `CSV row ${i} must have 33 fields, got ${cols.length}`);
  }
  console.log('PASS [1]: Synthetic JSON scenarios (Fixture A & B), JSON round-trip, & 33-col CSV export verified');
}

// 2. 2026 BC + Federal Tax Engine Exhaustive Monotonicity, Kinks & ITA 60.03 Pension Splitting
{
  const h = loadExtended();
  const indTax = h.ctx.calculateIndividualBcTax;
  const coupleTax = h.ctx.calculateCoupleTax;

  // Sweep $0..$350,000 in $1,000 increments across 4 combinations
  const combos = [
    [false, 0, 0],
    [true, 0, 0],
    [true, 9600, 0],
    [true, 9600, 3000]
  ];
  combos.forEach(([over65, oas, elig]) => {
    let prev = -1;
    for (let inc = 0; inc <= 350000; inc += 1000) {
      const t = indTax(inc, over65, elig, oas, 999999);
      assert(Number.isFinite(t) && t >= 0, `Invalid tax ${t} at inc=${inc}`);
      if (prev >= 0) {
        assert(t >= prev - 1e-9, `Non-monotonic tax at inc=${inc}: ${t} < ${prev}`);
        assert((t - prev) <= 1000 * 0.69 + 1e-6, `Marginal step > 69% at inc=${inc}: ${t - prev}`);
      }
      prev = t;
    }
  });

  // Exact kinks: $13,216 BC BPA -> $0 tax; $16,452 Fed BPA -> $0 Fed tax, BC only
  assert.strictEqual(indTax(13216, false, 0, 0, 999999), 0, 'Tax at BC BPA ($13,216) must be $0');
  const expectedAtFedBpa = (16452 - 13216) * 0.056;
  assert(Math.abs(indTax(16452, false, 0, 0, 999999) - expectedAtFedBpa) < 0.01, 'Tax at Fed BPA ($16,452) must equal BC-only portion');

  // Spousal credit phase-out at spouse = $0, $11,317, $16,452, $20,000
  const tSp0 = indTax(40000, false, 0, 0, 0);
  const tSp11317 = indTax(40000, false, 0, 0, 11317);
  const tSp16452 = indTax(40000, false, 0, 0, 16452);
  const tSp20000 = indTax(40000, false, 0, 0, 20000);
  assert(Math.abs((tSp11317 - tSp0) - (11317 * 0.056 + 11317 * 0.14)) < 0.02, 'Spouse $0->$11,317 phases out both BC+Fed spousal credits');
  assert(Math.abs((tSp16452 - tSp11317) - ((16452 - 11317) * 0.14)) < 0.02, 'Spouse $11,317->$16,452 phases out remaining Fed spousal credit');
  assert.strictEqual(tSp20000, tSp16452, 'Spouse >= $16,452 has zero spousal credit change');

  // Age 65+ credit boundaries ($40,000 BC, $44,325 Fed)
  const expected65At40k = indTax(40000, false, 0, 0, 999999) - (8790 * 0.14 + 5600 * 0.056);
  assert(Math.abs(indTax(40000, true, 0, 0, 999999) - expected65At40k) < 0.02, 'Full Age 65+ credits at $40,000');
  const expected65At44325 = indTax(44325, false, 0, 0, 999999) - (8790 * 0.14 + (5600 - 4325 * 0.075) * 0.056);
  assert(Math.abs(indTax(44325, true, 0, 0, 999999) - expected65At44325) < 0.02, 'BC age credit partially clawed back at $44,325, Fed still full');

  // ITA 60.03 asymmetric age pension splitting: RRIF vs DB when P1=66 and P2=60 at $70k (both split 50/50 -> $35k/$35k)
  const unsplit66 = indTax(70000, true, 70000, 0, 0);
  const splitRrif = coupleTax(70000, 0, 66, 60, 0, 0, 70000, 0, 0, 0, true, true);
  const splitDb = coupleTax(70000, 0, 66, 60, 70000, 0, 0, 0, 0, 0, true, true);
  assert(splitRrif.totalTax < unsplit66, 'RRIF splitting at 66/60 must still lower tax');
  const pensionCreditVal = 2000 * 0.14 + 1000 * 0.056; // $336
  assert(Math.abs((splitRrif.totalTax - splitDb.totalTax) - pensionCreditVal) < 0.02,
    `P2 (<65) must get $336 pension credit on split DB but NOT on split RRIF (diff=${splitRrif.totalTax - splitDb.totalTax})`);

  // Dead couple & survivor single-tax checks
  assert.deepStrictEqual(JSON.parse(JSON.stringify(coupleTax(50000, 50000, 70, 70, 20000, 0, 10000, 10000, 8000, 8000, false, false))),
    { totalTax: 0, inc1: 0, inc2: 0 });
  const survTax = coupleTax(50000, 0, 70, 70, 0, 0, 50000, 0, 8000, 0, true, false);
  const expectedSingleSurv = indTax(50000, true, 50000, 8000, 999999);
  assert(Math.abs(survTax.totalTax - expectedSingleSurv) < 0.01, 'Survivor mode must remove spousal credit & splitting');
  console.log('PASS [2]: Tax monotonicity (0..350k), BPA/spousal/age kinks, ITA 60.03 splitting, & survivor tax verified');
}

// 3. CPP General Dropout, Actuarial Adjustment & OAS Deferral / Age-75 Boost
{
  const h = loadExtended();
  const cpp = h.ctx.computeAdjustedCpp;
  const oas = h.ctx.getOasFactor;

  assert(Math.abs(cpp(1200, 65, 60) - 1200 * 0.64) < 1e-6);
  assert(Math.abs(cpp(1200, 65, 65) - 1200) < 1e-6);
  assert(Math.abs(cpp(1200, 65, 70) - 1200 * 1.42) < 1e-6);
  assert(Math.abs(cpp(1200, 58, 65) - 1200) < 1e-6, '17% dropout absorbs 7 zero years');
  assert(cpp(1200, 49, 65) < 1200, 'Retiring at 49 dilutes CPP');
  assert(Math.abs(cpp(1200, 20, 65) - 1200 * 0.20) < 1e-6, '20% dilution floor hit at age 20');

  let prevR = 0;
  for (let ra = 20; ra <= 65; ra++) {
    const v = cpp(1200, ra, 65);
    assert(v >= prevR - 1e-9, `CPP not monotonic wrt retireAge at ${ra}`);
    prevR = v;
  }
  let prevS = 0;
  for (let sa = 60; sa <= 70; sa++) {
    const v = cpp(1200, 50, sa);
    assert(v >= prevS - 1e-9, `CPP not monotonic wrt startAge at ${sa}`);
    prevS = v;
  }

  assert.strictEqual(oas(65, 65), 1.0);
  assert(Math.abs(oas(70, 70) - 1.36) < 1e-9);
  assert(Math.abs(oas(65, 75) - 1.10) < 1e-9);
  assert(Math.abs(oas(70, 75) - 1.496) < 1e-9);
  assert.strictEqual(oas(60, 65), 1.0, 'OAS startAge clamps min 65');
  assert(Math.abs(oas(75, 75) - 1.496) < 1e-9, 'OAS startAge clamps max 70');
  console.log('PASS [3]: CPP dropout/floor/monotonicity & OAS deferral/age-75 boost verified');
}

// 4. Statutory CRA RRIF Minimum Schedule (ITR 7308) & Forced RRIF-to-LOC-First Reinvestment
{
  const h = loadExtended();
  const rrif = h.ctx.getRrifMinRate;
  const expectedRates = {
    71: 0.0528, 72: 0.0540, 73: 0.0553, 74: 0.0567, 75: 0.0582, 76: 0.0598,
    77: 0.0617, 78: 0.0636, 79: 0.0658, 80: 0.0682, 81: 0.0708, 82: 0.0738,
    83: 0.0771, 84: 0.0808, 85: 0.0851, 86: 0.0899, 87: 0.0955, 88: 0.1021,
    89: 0.1099, 90: 0.1192, 91: 0.1306, 92: 0.1449, 93: 0.1634, 94: 0.1879, 95: 0.2000
  };
  assert.strictEqual(rrif(70), 0);
  assert.strictEqual(rrif(100), 0.2000);
  let prev = 0;
  for (let age = 71; age <= 95; age++) {
    const rate = rrif(age);
    assert.strictEqual(rate, expectedRates[age], `RRIF rate mismatch at Jan-1 age ${age}`);
    assert(rate > prev, `RRIF rate must strictly increase at ${age}`);
    prev = rate;
  }

  // Verify mandatory RRIF triggers at attained age 72 (not 71) and repays Standby LOC BEFORE TFSA/Non-Reg
  const hLoc = loadExtended({
    p1CurrentAge: '70', p2CurrentAge: '70', retireAge: '70', lifeExpect: '74',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35',
    rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '3500', p1PensionStartAge: '65', p1BridgeMonthly: '0',
    p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1Rrsp: '500000', p2Rrsp: '0', p2Dpsp: '0', p1Tfsa: '400000', p2Tfsa: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0',
    p1TfsaUnusedRoom: '50000', p2TfsaUnusedRoom: '0'
  });
  hLoc.set('isManualIncomeMode', true);
  hLoc.set('stages', [
    { name: 'Crash Yr', duration: 1, pct: 100, customNet: 90000 },
    { name: 'Low Spend', duration: 0, pct: 40, customNet: 36000 }
  ]);
  // Yr 1 (age 70): -15% crash borrows via Standby LOC.
  // Yr 2 (age 71): +2% (< drawRoi 5%, so no recovery paydown) and NO mandatory RRIF yet.
  // Yr 3 (age 72): +2% (< drawRoi 5%), mandatory RRIF 5.40% fires -> surplus repays LOC BEFORE TFSA!
  const sim = hLoc.ctx.runSimulation(90000, DEFAULT_CFG, false, [-0.15, 0.02, 0.02, 0.02, 0.02]);
  const r70 = sim.schedule[0];
  const r71 = sim.schedule[1];
  const r72 = sim.schedule[2];
  assert(r70.locDraw > 40000, `Age 70 crash must borrow via Standby LOC, got ${r70.locDraw}`);
  assert(r71.numR1 < 500, `Age 71 must NOT force RRIF minimum yet, got ${r71.numR1}`);
  assert(r72.numR1 > 20000, `Age 72 must force 5.40% RRIF minimum, got ${r72.numR1}`);
  assert(r72.locRepay > 10000, `Age 72 RRIF surplus must repay LOC debt first, got locRepay=${r72.locRepay}`);
  assert.strictEqual(r72.surplusToTfsa, 0, 'With unpaid LOC remaining, RRIF surplus must go 100% to LOC before TFSA');
  console.log('PASS [4]: All 25 CRA ITR 7308 RRIF rates & age-72 RRIF->LOC-first repayment verified');
}

// 5. DB Pension COLA Indexing (full vs partial vs none) & Bridge Expiry at Age 65
{
  const runIdx = (mode) => {
    const h = loadExtended({
      p1CurrentAge: '55', p2CurrentAge: '55', retireAge: '55', lifeExpect: '75',
      returnBasis: 'real', inflationRate: '3.0', accumRoi: '5.0', drawRoi: '5.0',
      p1PensionMonthly: '2000', p1BridgeMonthly: '500', p1PensionStartAge: '55', p1PensionIndexing: mode,
      p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0'
    });
    return h.ctx.runSimulation(60000, DEFAULT_CFG, false).schedule;
  };
  const sFull = runIdx('full');
  const sPart = runIdx('partial');
  const sNone = runIdx('none');

  // Age 64 (idx 9): includes $6,000 bridge ($30,000 base); Age 65 (idx 10): bridge stops ($24,000 base, yrsDb=10)
  assert(Math.abs(sFull[9].numDb - 30000) < 1, 'Age 64 full-indexed DB includes bridge ($30,000)');
  assert(Math.abs(sFull[10].numDb - 24000) < 1, 'Age 65 full-indexed DB drops bridge ($24,000)');
  assert(Math.abs(sPart[10].numDb - (24000 / Math.pow(1.012, 10))) < 1, 'Age 65 partial (60% CPI) DB matches formula');
  assert(Math.abs(sNone[10].numDb - (24000 / Math.pow(1.03, 10))) < 1, 'Age 65 unindexed DB matches formula');
  console.log('PASS [5]: DB pension full/partial/none COLA indexing & age-65 bridge expiry verified');
}

// 6. RRSP-to-TFSA Proactive Meltdown Modes (smart vs bpa vs cap_only)
{
  const baseMelt = {
    p1CurrentAge: '55', p2CurrentAge: '55', retireAge: '55', lifeExpect: '85',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
    wedgeYears: '0', locMode: 'off',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1PensionStartAge: '55',
    p1Cpp65: '1200', p2Cpp65: '1200', p1Oas65: '730', p2Oas65: '730',
    p1Rrsp: '400000', p2Rrsp: '1200000', p2Dpsp: '0', p1Tfsa: '100000', p2Tfsa: '100000',
    p1TfsaUnusedRoom: '50000', p2TfsaUnusedRoom: '50000',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0'
  };
  const rCap = loadExtended({ ...baseMelt, rrspToTfsaMode: 'cap_only' }).ctx.runSimulation(10000, DEFAULT_CFG, false);
  const rBpa = loadExtended({ ...baseMelt, rrspToTfsaMode: 'bpa' }).ctx.runSimulation(10000, DEFAULT_CFG, false);
  const rSmart = loadExtended({ ...baseMelt, rrspToTfsaMode: 'smart' }).ctx.runSimulation(10000, DEFAULT_CFG, false);

  assert.strictEqual(rCap.lifetimeRrspToTfsa, 0, 'cap_only must have 0 proactive meltdown');
  assert(rBpa.lifetimeRrspToTfsa > 10000, `bpa mode must shift BPA headroom, got ${rBpa.lifetimeRrspToTfsa}`);
  assert(rSmart.lifetimeRrspToTfsa > rBpa.lifetimeRrspToTfsa,
    `smart mode (${rSmart.lifetimeRrspToTfsa}) must shift more than bpa (${rBpa.lifetimeRrspToTfsa}) when future RRIF > $58,523`);

  // Smart mode suspends above-BPA meltdown in down markets (<1% ROI)
  const rSmartDown = loadExtended({ ...baseMelt, rrspToTfsaMode: 'smart' }).ctx.runSimulation(10000, DEFAULT_CFG, false, [-0.05]);
  assert(rSmartDown.schedule[0].meltdownToTfsa <= 33000 && rSmartDown.schedule[0].meltdownToTfsa < rSmart.schedule[0].meltdownToTfsa,
    `smart mode must suspend above-BPA meltdown in down market (down=${rSmartDown.schedule[0].meltdownToTfsa} vs up=${rSmart.schedule[0].meltdownToTfsa})`);

  // Unseasoned Spousal RRSP must never be melted into TFSA inside 3-year attribution window
  const hSpMelt = loadExtended({
    p1CurrentAge: '55', p2CurrentAge: '55', retireAge: '55', lifeExpect: '58',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'smart',
    p1Rrsp: '0', p1SpousalRrsp: '400000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0',
    p2Rrsp: '0', p2Dpsp: '0', p1Tfsa: '200000', p2Tfsa: '200000', p1TfsaUnusedRoom: '50000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0'
  });
  const sSpMelt = hSpMelt.ctx.runSimulation(20000, DEFAULT_CFG, false);
  assert.strictEqual(sSpMelt.schedule[0].meltdownToTfsa, 0, 'Yr 1 inside 3-yr window must not melt Spousal RRSP');
  assert.strictEqual(sSpMelt.schedule[1].meltdownToTfsa, 0, 'Yr 2 inside 3-yr window must not melt Spousal RRSP');
  assert(sSpMelt.schedule[2].meltdownToTfsa > 1000, 'Yr 3 seasoned Spousal RRSP can melt to TFSA');
  console.log('PASS [6]: Meltdown modes (cap_only/bpa/smart), down-market pause, & spousal attribution block verified');
}

// 7. Guardrail Drawdown Memory, Prosperity Cushion Bypass & Pre-65 Health Protection
{
  const hG = loadExtended({
    p1CurrentAge: '64', p2CurrentAge: '60', retireAge: '64', lifeExpect: '69',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
    guardrailMode: 'trim15', pre65HealthCost: '4800', wedgeYears: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1Rrsp: '500000', p2Rrsp: '500000', p2Dpsp: '0', p1Tfsa: '200000', p2Tfsa: '200000'
  });
  const sG = hG.ctx.runSimulation(100000, DEFAULT_CFG, false, [-0.25, 0.05, 0.30, 0.05, 0.05, 0.05]);
  // Yr 1 (64/60): -25% crash -> -15% trim on $100k = $85k + $4,800 untouched health = $89,800
  assert.strictEqual(sG.schedule[0].guardrailCut, 0.15);
  assert.strictEqual(sG.schedule[0].pre65HealthAdd, 4800);
  assert(Math.abs(sG.schedule[0].numNet - 89800) < 1, `Yr 1 expected $89,800, got ${sG.schedule[0].numNet}`);
  // Yr 2 (65/61): +5% positive return, but marketIndex (0.7875 < 0.85) -> guardrail STILL fires! P1=65 so health=50% ($2,400)
  assert.strictEqual(sG.schedule[1].guardrailCut, 0.15, 'Drawdown memory (<85% peak) must keep guardrail active on +5% bounce');
  assert.strictEqual(sG.schedule[1].pre65HealthAdd, 2400, 'Asymmetric 65/61 must prorate pre-65 health to 50% ($2,400)');
  // Yr 6 (69/65): both >= 65 -> health = $0
  assert.strictEqual(sG.schedule[5].pre65HealthAdd, 0, 'Both partners >=65 must drop pre-65 health to $0');

  // Prosperity cushion bypass: Yr 1 +30% puts prevYearEndBal >= totalPeak * 1.15, so Yr 2 -5% must NOT trigger guardrail
  const sPros = hG.ctx.runSimulation(80000, DEFAULT_CFG, false, [0.30, -0.05, 0.05, 0.05, 0.05, 0.05]);
  assert.strictEqual(sPros.schedule[1].guardrailCut, 0, 'Prosperity cushion (>=115% peak) must bypass guardrail in mild -5% dip');
  console.log('PASS [7]: Guardrail drawdown memory, prosperity cushion bypass, & asymmetric pre-65 health verified');
}

// 8. All 6 cppStrategyMode Modes & toRealRate Fisher Formula
{
  const expectations = [
    ['early60', { p1Cpp: 60, p2Cpp: 60, p1Oas: 65, p2Oas: 65 }],
    ['std65', { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 }],
    ['delay70', { p1Cpp: 70, p2Cpp: 70, p1Oas: 65, p2Oas: 65 }],
    ['delayBoth70', { p1Cpp: 70, p2Cpp: 70, p1Oas: 70, p2Oas: 70 }],
    ['custom', { p1Cpp: 62, p2Cpp: 68, p1Oas: 66, p2Oas: 69 }]
  ];
  expectations.forEach(([mode, exp]) => {
    const h = loadExtended({
      cppStrategyMode: mode,
      p1CppStartAge: '62', p2CppStartAge: '68', p1OasStartAge: '66', p2OasStartAge: '69'
    });
    h.ctx.recalculate();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(h.get('currentOptimalCfg'))), exp, `Mode ${mode} mismatch`);
  });
  const hOpt = loadExtended({ cppStrategyMode: 'optimize' });
  hOpt.ctx.recalculate();
  assert(hOpt.get('maxOptimizedS1Net') > 50000, 'optimize mode must solve positive ceiling');

  const tr = hOpt.ctx.toRealRate;
  assert(Math.abs(tr(0.07, 0.021, 'nominal') - ((1.07 / 1.021) - 1)) < 1e-12);
  assert(Math.abs(tr(-0.05, 0.03, 'nominal') - ((0.95 / 1.03) - 1)) < 1e-12);
  assert.strictEqual(tr(0.05, 0.03, 'real'), 0.05);
  assert.strictEqual(tr(0.05, 0, 'nominal'), 0.05);
  console.log('PASS [8]: All 6 cppStrategyMode modes & toRealRate Fisher conversions verified');
}

// 9. Monte Carlo Path Builder & gbmReturn Zero-Volatility Determinism
{
  const h = loadExtended();
  assert(Math.abs(h.ctx.gbmReturn(0.04, 0) - 0.04) < 1e-12, 'gbmReturn with vol=0 must be exact');
  const pNone = h.ctx.buildMcPath(2, 4, 0.05, 0.03, 0, 'none');
  assert.strictEqual(pNone.accumRois.length, 2);
  assert.strictEqual(pNone.decumRois.length, 4);
  pNone.accumRois.forEach(r => assert(Math.abs(r - 0.05) < 1e-12));
  pNone.decumRois.forEach(r => assert(Math.abs(r - 0.03) < 1e-12));

  // Verify bear3 & dotcom shock indices over averaged samples
  let b0 = 0, b1 = 0, b2 = 0, d0 = 0, d1 = 0, d2 = 0;
  const N = 60;
  for (let i = 0; i < N; i++) {
    const pb = h.ctx.buildMcPath(0, 4, 0.05, 0.04, 0, 'bear3');
    b0 += pb.decumRois[0]; b1 += pb.decumRois[1]; b2 += pb.decumRois[2];
    const pd = h.ctx.buildMcPath(0, 4, 0.05, 0.04, 0, 'dotcom');
    d0 += pd.decumRois[0]; d1 += pd.decumRois[1]; d2 += pd.decumRois[2];
  }
  assert(b0 / N < -0.05 && b1 / N < -0.02 && Math.abs(b2 / N - 0.04) < 1e-9, 'bear3 shocks yr 1-2 only');
  assert(d0 / N < -0.08 && d1 / N < -0.04 && d2 / N < 0.01, 'dotcom shocks yr 1-3');
  console.log('PASS [9]: gbmReturn zero-vol determinism & buildMcPath shock scenarios verified');
}

// 10. Zero-Asset / Zero-Input Safety & Extreme Underwater -65% LOC Crash
{
  const zeroOverrides = {
    p1Rrsp: '0', p1RrspMonthly: '0', p1SpousalRrsp: '0', p1SpousalRrspMonthly: '0',
    p1Tfsa: '0', p1TfsaMonthly: '0', p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p1Oas65: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0', p2Cpp65: '0', p2Oas65: '0',
    inflationRate: '0', accumRoi: '0', drawRoi: '0', wedgeYears: '0', wedgeRoi: '0', mcVol: '0', locInterestRate: '0'
  };
  const hZ = loadExtended(zeroOverrides);
  hZ.ctx.recalculate();
  const sZ = hZ.ctx.runSimulation(50000, DEFAULT_CFG, false);
  assert.strictEqual(sZ.depleted, true);
  assert.strictEqual(sZ.finalBal, 0);
  sZ.schedule.forEach(r => assert(Number.isFinite(r.totalBal) && r.totalBal >= 0));

  // Extreme -65% crash with active Standby LOC (50% LTV)
  const hCrash = loadExtended({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '60', lifeExpect: '63',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p1Tfsa: '300000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '50'
  });
  const sCrash = hCrash.ctx.runSimulation(140000, DEFAULT_CFG, false, [-0.10, -0.65, 0.05, 0.05]);
  assert.strictEqual(sCrash.depleted, true, 'Underwater -65% crash should deplete cleanly');
  assertConservation(sCrash.schedule, 'UnderwaterCrash');
  console.log('PASS [10]: Zero-asset baseline & extreme -65% underwater LOC crash stability verified');
}

// 11. HTML/DOM Structural & Schema Invariants (18 columns + profileFields coverage)
{
  const theadMatch = html.match(/<thead>([\s\S]*?)<\/thead>/);
  assert(theadMatch, 'Missing <thead> in ledger table');
  const thCount = (theadMatch[1].match(/<th\b/g) || []).length;
  assert.strictEqual(thCount, 18, `Ledger <thead> must have exactly 18 <th> elements, got ${thCount}`);

  const h = loadExtended({ p1SpousalRrsp: '50000', p1SpousalRrspMonthly: '500' });
  h.ctx.recalculate();
  ['all', 'retire', 'events'].forEach(mode => {
    h.ctx.setLedgerFilter(mode);
    const rows = h.elements.ledgerBody.children;
    assert(rows.length > 0, `Filter ${mode} must produce rows`);
    rows.forEach((tr, i) => {
      const tdCount = (tr.innerHTML.match(/<td\b/g) || []).length;
      assert.strictEqual(tdCount, 18, `Filter ${mode} row ${i} must have 18 <td> cells, got ${tdCount}`);
    });
  });

  // Empty filter state renders colspan="18"
  h.set('latestLedgerData', []);
  h.ctx.setLedgerFilter('events');
  assert(h.elements.ledgerBody.children[0].innerHTML.includes('colspan="18"'), 'Empty filter row must span 18 columns');

  // Every static <input>/<select> in HTML body (except importFile) must be in profileFields, and every profileField validated
  const bodyHtml = html.split('<script>')[0];
  const pf = new Set(h.get('profileFields'));
  const numLim = h.get('IMPORT_NUMERIC_LIMITS');
  const enumLim = h.get('IMPORT_ENUM_ALLOWLISTS');
  const nonProfileControls = new Set(['importFile', 'cryptoPassInput', 'cryptoPassConfirm']);
  for (const m of bodyHtml.matchAll(/<(input|select)\b[^>]*\bid=["']([^"']+)["']/g)) {
    if (!nonProfileControls.has(m[2])) {
      assert(pf.has(m[2]), `Static control #${m[2]} missing from profileFields`);
    }
  }
  for (const id of pf) {
    if (id === 'p1Name' || id === 'p2Name' || id === 'survivorSpendPct') continue;
    assert(Boolean(numLim[id] || enumLim[id]), `profileFields entry '${id}' lacks import validation rule`);
  }
  console.log('PASS [11]: 18-column ledger/filter/colspan invariant & profileFields schema coverage verified');
}

// 12. Surplus Guaranteed Income -> Unused RRSP Deduction Room (<= 71) Tax-Shelter Flow
{
  const h = loadExtended({
    p1CurrentAge: '66', p2CurrentAge: '66', retireAge: '66', lifeExpect: '74',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '4.0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '12000', p1PensionStartAge: '65', p1BridgeMonthly: '0',
    p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p1Tfsa: '0', p2Tfsa: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0',
    p1TfsaUnusedRoom: '0', p2TfsaUnusedRoom: '0', p1RrspUnusedRoom: '40000', p2RrspUnusedRoom: '0'
  });
  const sim = h.ctx.runSimulation(60000, DEFAULT_CFG, false);
  const r66 = sim.schedule[0]; // Age 66
  const r72 = sim.schedule.find(r => r.ageLabel === '72 / 72');
  assert(r66.surplusToRrsp > 10000, `Age 66 surplus must shelter into unused RRSP room, got ${r66.surplusToRrsp}`);
  assert(r66.remRrspRoom1 < 40000 - 10000, `remRrspRoom1 must decrease from $40,000, got ${r66.remRrspRoom1}`);
  // Compare tax vs zero-RRSP-room baseline
  const hNoRoom = loadExtended({
    p1CurrentAge: '66', p2CurrentAge: '66', retireAge: '66', lifeExpect: '74',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '4.0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '12000', p1PensionStartAge: '65', p1BridgeMonthly: '0',
    p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p1Tfsa: '0', p2Tfsa: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0',
    p1TfsaUnusedRoom: '0', p2TfsaUnusedRoom: '0', p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0'
  });
  const simNoRoom = hNoRoom.ctx.runSimulation(60000, DEFAULT_CFG, false);
  const taxSaved = simNoRoom.schedule[0].numTax - r66.numTax;
  assert(taxSaved >= r66.surplusToRrsp * 0.30 - 1, `Tax saved (${taxSaved}) must be >= 30% of RRSP shelter (${r66.surplusToRrsp})`);
  assert(r72 && r72.surplusToRrsp === 0 && r72.remRrspRoom1 === 0, 'At age 72+, RRSP sheltering and room must cease');
  console.log('PASS [12]: Surplus->Unused RRSP (<=71) tax-shelter >=30% check & age-72 cutoff verified');
}

// 13. Secondary RRSP Fallback Exact Net-of-Tax Solver (High-Bracket & Standby LOC Down-Market)
{
  // High-bracket fallback: $260k net spend over 2 yrs (65-66), $500k/$500k RRSP, $10k TFSA, age 65, OAS $730/mo each
  const hHigh = loadExtended({
    p1CurrentAge: '65', p2CurrentAge: '65', retireAge: '65', lifeExpect: '66',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '730', p2Oas65: '730',
    p1Rrsp: '500000', p2Rrsp: '500000', p2Dpsp: '0', p1Tfsa: '10000', p2Tfsa: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0'
  });
  const simHigh = hHigh.ctx.runSimulation(260000, DEFAULT_CFG, false);
  const r0 = simHigh.schedule[0];
  assert.strictEqual(simHigh.depleted, false, 'High-bracket secondary RRSP fallback must not falsely deplete');
  assert(Math.abs(r0.numNet - 260000) < 2, `Expected net $260,000, got ${r0.numNet}`);
  const netReconHigh = (r0.numDb + r0.numGov + r0.numR1 + r0.numR2 + r0.numT1 + r0.numT2 + r0.numLoc + r0.numWedge) - r0.numTax;
  assert(Math.abs(netReconHigh - r0.numNet) < 2, `Zero cash leak/deficit expected, got ${netReconHigh} vs ${r0.numNet}`);

  // Standby LOC down-market fallback: $120k net spend, $300k/$300k RRSP, $15k TFSA, -10% crash
  const hLocFb = loadExtended({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '60', lifeExpect: '62',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35',
    rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1Rrsp: '300000', p2Rrsp: '300000', p2Dpsp: '0', p1Tfsa: '15000', p2Tfsa: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0'
  });
  const simLocFb = hLocFb.ctx.runSimulation(120000, DEFAULT_CFG, false, [-0.10, 0.05, 0.05]);
  const rLoc0 = simLocFb.schedule[0];
  assert.strictEqual(simLocFb.depleted, false);
  assert(Math.abs(rLoc0.numNet - 120000) < 2, `Expected net $120,000, got ${rLoc0.numNet}`);
  const netReconLoc = (rLoc0.numR1 + rLoc0.numR2 + rLoc0.numT1 + rLoc0.numT2 + rLoc0.numLoc + rLoc0.numWedge) - rLoc0.numTax;
  assert(Math.abs(netReconLoc - rLoc0.numNet) < 2, `Down-market LOC fallback must have zero cash leak (${netReconLoc} vs ${rLoc0.numNet})`);
  console.log('PASS [13]: Exact secondary RRSP net-of-tax solver eliminates high-bracket false depletion & LOC leak');
}

// 14. Bracket-Cap Zero-Headroom Guard (Down-Market Standby LOC & Normal-Market OAS Cap)
{
  // Down-market Standby LOC zero-headroom: P1 DB $4,200/mo ($50,400 > $50,363), P2 RRSP $0, -15% crash
  const hZeroLoc = loadExtended({
    p1CurrentAge: '70', p2CurrentAge: '70', retireAge: '70', lifeExpect: '72',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35',
    rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '4200', p1PensionStartAge: '65', p1BridgeMonthly: '0',
    p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1Rrsp: '500000', p2Rrsp: '0', p2Dpsp: '0', p1Tfsa: '400000', p2Tfsa: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0'
  });
  const simZeroLoc = hZeroLoc.ctx.runSimulation(90000, DEFAULT_CFG, false, [-0.15, 0.05, 0.05]);
  assert(simZeroLoc.schedule[0].numR1 < 1, `Zero headroom above $50,363 must skip RRSP draw, got ${simZeroLoc.schedule[0].numR1}`);
  assert(simZeroLoc.schedule[0].locDraw > 40000, `Shortfall must draw Standby LOC (>40k), got ${simZeroLoc.schedule[0].locDraw}`);

  // Normal-market OAS-cap zero-headroom: P1 DB $8,500/mo ($102,000) + OAS ($8,760) > $95,323, P2 RRSP $0, +5% return
  const hZeroOas = loadExtended({
    p1CurrentAge: '65', p2CurrentAge: '65', retireAge: '65', lifeExpect: '67',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '8500', p1PensionStartAge: '65', p1BridgeMonthly: '0',
    p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '730', p2Oas65: '0',
    p1Rrsp: '500000', p2Rrsp: '0', p2Dpsp: '0', p1Tfsa: '200000', p2Tfsa: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2DpspMonthly: '0'
  });
  const simZeroOas = hZeroOas.ctx.runSimulation(120000, DEFAULT_CFG, false, [0.05, 0.05, 0.05]);
  assert(simZeroOas.schedule[0].numR1 < 1, `Zero headroom above $95,323 must skip RRSP draw, got ${simZeroOas.schedule[0].numR1}`);
  assert(simZeroOas.schedule[0].numT1 > 20000, `Shortfall above $95,323 must draw TFSA (>20k), got ${simZeroOas.schedule[0].numT1}`);
  console.log('PASS [14]: Zero-headroom bracket cap enforces Standby LOC & TFSA shielding without RRSP bypass');
}

// 15. Legacy JSON Import Stale-Field Reset vs Partial Patch Preservation
{
  const legacyFullScenario = {
    version: '8.1.0',
    retireAge: '49',
    lifeExpect: '95',
    p1Name: 'Partner A',
    p2Name: 'Partner B',
    stages: [
      { name: 'Active Bridge & Go-Go', duration: 10, pct: 100, customNet: null },
      { name: 'Slow-Go Phase', duration: 10, pct: 80, customNet: null },
      { name: 'No-Go / Care Phase', duration: 0, pct: 65, customNet: null }
    ]
  };
  const hStale = loadExtended({
    p1SpousalRrsp: '150000',
    p1SpousalRrspMonthly: '600',
    p1SpousalContribStopAge: '55'
  });
  hStale.ctx.applyProfileData(legacyFullScenario);
  assert.strictEqual(hStale.elements.p1SpousalRrsp.value, '0', 'Omitted p1SpousalRrsp must reset to default 0 on legacy JSON import');
  assert.strictEqual(hStale.elements.p1SpousalRrspMonthly.value, '0', 'Omitted p1SpousalRrspMonthly must reset to default 0');
  assert.strictEqual(hStale.elements.p1SpousalContribStopAge.value, '0', 'Omitted p1SpousalContribStopAge must reset to default 0');

  // Partial patch without resetOmitted preserves existing fields
  const hPatch = loadExtended({ p1SpousalRrsp: '75000' });
  hPatch.ctx.applyProfileData({ p1Rrsp: '300000' });
  assert.strictEqual(hPatch.elements.p1SpousalRrsp.value, '75000', 'Partial patch must preserve omitted p1SpousalRrsp');
  assert.strictEqual(hPatch.elements.p1Rrsp.value, '300000', 'Partial patch must update provided p1Rrsp');
  console.log('PASS [15]: Legacy full-scenario import resets omitted fields while partial patches preserve them');
}

// 16. Strict <select> Enum Allowlist Validation & PROFILE_FIELD_DEFAULTS Completeness
{
  const h = loadExtended();
  h.ctx.applyProfileData({ pre65HealthCost: '3000', resilientTarget: '70' });
  assert.strictEqual(h.elements.pre65HealthCost.value, '0', 'Non-option pre65HealthCost "3000" must be rejected');
  assert.strictEqual(h.elements.resilientTarget.value, '90', 'Non-option resilientTarget "70" must be rejected');

  h.ctx.applyProfileData({ pre65HealthCost: 3600, resilientTarget: 95 });
  assert.strictEqual(h.elements.pre65HealthCost.value, '3600', 'Valid pre65HealthCost option 3600 must be accepted');
  assert.strictEqual(h.elements.resilientTarget.value, '95', 'Valid resilientTarget option 95 must be accepted');

  const bodyHtml = html.split('<script>')[0];
  const enumLim = h.get('IMPORT_ENUM_ALLOWLISTS');
  const numLim = h.get('IMPORT_NUMERIC_LIMITS');
  for (const m of bodyHtml.matchAll(/<select\b[^>]*\bid=["']([^"']+)["']/g)) {
    if (m[1] === 'survivorSpendPct') continue;
    assert(Boolean(enumLim[m[1]]), `<select> #${m[1]} must be in IMPORT_ENUM_ALLOWLISTS`);
    assert(!numLim[m[1]], `<select> #${m[1]} must NOT be in IMPORT_NUMERIC_LIMITS`);
  }
  const pf = h.get('profileFields');
  const defs = h.get('PROFILE_FIELD_DEFAULTS');
  assert.strictEqual(Object.keys(defs).length, pf.length, 'PROFILE_FIELD_DEFAULTS must match profileFields length');
  pf.forEach(id => assert(Object.prototype.hasOwnProperty.call(defs, id), `PROFILE_FIELD_DEFAULTS missing '${id}'`));
  console.log('PASS [16]: <select> enum allowlist validation & PROFILE_FIELD_DEFAULTS parity verified');
}

console.log('\nALL 16 EXTENDED EDGE AUDIT TEST GROUPS PASSED!');
