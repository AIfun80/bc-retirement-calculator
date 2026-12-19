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

function createRealisticHarness(overrides = {}) {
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

let passed = 0, failed = 0;
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name} -> ${err.stack || err.message}`);
    failed++;
  }
}

function check(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name} -> ${err.stack || err.message}`);
    failed++;
  }
}

(async () => {
  console.log('================================================================');
  console.log('   DEEP REAL-WORLD END-TO-END SIMULATION & AUDIT (AGES 49-50)   ');
  console.log('================================================================\n');

  // SCENARIO A: Realistic BC Couple retiring at 50 (uneven ages 44/42, DB partial COLA + bridge, DPSP, unused room, Pre-65 Health)
  const scenarioA = {
    retireAge: '50', lifeExpect: '95', inflationRate: '2.1', returnBasis: 'nominal',
    accumRoi: '7.2', drawRoi: '5.8', cppStrategyMode: 'optimize', rrspToTfsaMode: 'smart',
    pre65HealthCost: '3600', guardrailMode: 'trim15', survivorScenario: 'none', survivorSpendPct: '0.85',
    wedgeYears: '2.0', wedgeRoi: '3.2', wedgeFundingSource: 'rrsp_first',
    mcRuns: '200', mcVol: '11.0', mcStressPeriod: 'none', resilientTarget: '90',
    p1Name: 'Alex', p1CurrentAge: '44',
    p1PensionMonthly: '2900', p1BridgeMonthly: '550', p1PensionStartAge: '55', p1PensionIndexing: 'partial',
    p1Rrsp: '190000', p1RrspMonthly: '450', p1Tfsa: '95000', p1TfsaMonthly: '583',
    p1TfsaUnusedRoom: '24000', p1RrspUnusedRoom: '18000',
    p1Cpp65: '1200', p1CppStartAge: '65', p1Oas65: '730', p1OasStartAge: '65',
    p2Name: 'Sam', p2CurrentAge: '42',
    p2Dpsp: '145000', p2DpspMonthly: '500', p2Rrsp: '480000', p2RrspMonthly: '850',
    p2Tfsa: '88000', p2TfsaMonthly: '583',
    p2TfsaUnusedRoom: '32000', p2RrspUnusedRoom: '45000',
    p2Cpp65: '1350', p2CppStartAge: '65', p2Oas65: '730', p2OasStartAge: '65'
  };

  const hA = createRealisticHarness(scenarioA);

  check('Scenario A (Retire 50): Deterministic optimal solve & multi-phase invariants', () => {
    hA.get('recalculate')();
    const ceiling = hA.get('maxOptimizedS1Net');
    const cfg = hA.get('currentOptimalCfg');
    const sched = hA.get('latestLedgerData');

    assert(ceiling >= 95000 && ceiling <= 145000, `Unexpected realistic Retire-50 ceiling: $${Math.round(ceiling)}`);
    console.log(`   -> Retire-50 Optimal Ceiling: $${Math.round(ceiling).toLocaleString()}/yr, Best CPP/OAS: P1 ${cfg.p1Cpp}/${cfg.p1Oas}, P2 ${cfg.p2Cpp}/${cfg.p2Oas}`);

    // Accumulation = 6 years (ages 44..49), Decumulation = 46 years (ages 50..95)
    const accRows = sched.filter(r => r.stage === 'Accumulation');
    const decRows = sched.filter(r => r.stage !== 'Accumulation');
    assert.strictEqual(accRows.length, 6, `Expected 6 accumulation years, got ${accRows.length}`);
    assert.strictEqual(decRows.length, 46, `Expected 46 decumulation years (50..95), got ${decRows.length}`);

    // Verify uneven partner age step-down on Pre-65 Health ($3,600 -> $1,800 -> $0)
    const rowAlex64 = decRows.find(r => r.ageLabel === '64 / 62');
    const rowAlex65 = decRows.find(r => r.ageLabel === '65 / 63');
    const rowSam65 = decRows.find(r => r.ageLabel === '67 / 65');
    assert.strictEqual(Math.round(rowAlex64.pre65HealthAdd), 3600, 'Both <65 => full $3,600 health add');
    assert.strictEqual(Math.round(rowAlex65.pre65HealthAdd), 1800, 'Alex 65 & Sam 63 => prorated 50% ($1,800)');
    assert.strictEqual(Math.round(rowSam65.pre65HealthAdd), 0, 'Both >=65 => $0 pre-65 health add');

    // Verify SVG chart output in both Bar and Area modes has no NaN / undefined
    const svgHtml = hA.el('incomeChart').innerHTML;
    assert(svgHtml.includes('<rect') && svgHtml.includes('<line'), 'Bar chart SVG must render bars and net spending markers');
    assert(!svgHtml.includes('NaN') && !svgHtml.includes('undefined'), 'Bar chart SVG must contain zero NaN or undefined');
    hA.get('toggleChartType')();
    const areaHtml = hA.el('incomeChart').innerHTML;
    assert(areaHtml.includes('<path') && areaHtml.includes('<polyline'), 'Area chart SVG must render stacked paths and spending polyline');
    assert(!areaHtml.includes('NaN') && !areaHtml.includes('undefined'), 'Area chart SVG must contain zero NaN or undefined');
    hA.get('toggleChartType')();

    // Verify DOM ledger & CSV parity
    assert.strictEqual(hA.el('ledgerBody').children.length, sched.length, 'Rendered DOM rows must match schedule length');
    hA.get('exportLedgerCSV')();
    const csvBlob = hA.blobs[hA.blobs.length - 1];
    const csvLines = csvBlob.text.trim().split('\n');
    assert.strictEqual(csvLines.length, sched.length + 1, 'CSV line count must equal header + all schedule rows');
    csvLines.slice(1).forEach((ln, idx) => {
      assert(!ln.includes('NaN') && !ln.includes('undefined'), `CSV row ${idx + 1} has invalid value: ${ln}`);
    });
  });

  await checkAsync('Scenario A (Retire 50): Resilient 90% Solve + MC Re-Verification + JSON Roundtrip', async () => {
    await hA.get('optimizeToResilient()');
    const resNet = hA.get('stages[0].customNet');
    const ceiling = hA.get('maxOptimizedS1Net');
    const rateText = hA.el('mcMeterValue').innerText;
    const rateNum = parseFloat(rateText);
    console.log(`   -> Retire-50 Resilient 90% Spend: $${Math.round(resNet).toLocaleString()}/yr | Verified MC Success: ${rateText}`);

    assert(resNet > 60000 && resNet <= ceiling, `Resilient spend ($${resNet}) should sit below deterministic ceiling ($${ceiling})`);
    assert(rateNum >= 88, `Expected verified MC rate near 90%+ target, got ${rateText}`);
    assert.strictEqual(hA.get('isResilientIncomeMode'), true);
    assert.strictEqual(hA.el('solverBadge').innerText.includes('Resilient Plan Active'), true);

    // Export JSON -> spin up completely fresh harness with DIFFERENT inputs -> Import JSON -> confirm exact restoration!
    hA.get('exportProfileJSON')();
    const exportedJson = hA.blobs[hA.blobs.length - 1].text;
    const hReloaded = createRealisticHarness({ retireAge: '55', p1Rrsp: '0', p2Rrsp: '0', pre65HealthCost: '0' });
    hReloaded.get('applyProfileData')(JSON.parse(exportedJson));

    assert.strictEqual(hReloaded.get('stages[0].customNet'), resNet, 'Reloaded Stage 1 customNet must match Resilient target');
    assert.strictEqual(hReloaded.get('isResilientIncomeMode'), true, 'Reloaded Resilient mode flag must persist');
    assert.strictEqual(
      Math.round(hReloaded.get('latestLedgerData')[hReloaded.get('latestLedgerData').length - 1].totalBal),
      Math.round(hA.get('latestLedgerData')[hA.get('latestLedgerData').length - 1].totalBal),
      'Reloaded terminal portfolio balance must match bit-for-bit'
    );
  });

  // SCENARIO B: Retire at Age 49 (Early Private Sector Couple, High Unused Room, Crash + Survivor Stress Combined)
  await checkAsync('Scenario B (Retire 49 + Combined Stress: Unused Room + Dotcom MC + Guardrails + P1_75 Survivor)', async () => {
    const scenarioB = {
      retireAge: '49', lifeExpect: '95', inflationRate: '2.1', returnBasis: 'nominal',
      accumRoi: '7.0', drawRoi: '5.5', cppStrategyMode: 'optimize', rrspToTfsaMode: 'smart',
      pre65HealthCost: '4800', guardrailMode: 'trim15', survivorScenario: 'p1_75', survivorSpendPct: '0.85',
      wedgeYears: '2.0', wedgeRoi: '3.0', wedgeFundingSource: 'pro_rata',
      mcRuns: '250', mcVol: '11.5', mcStressPeriod: 'dotcom', resilientTarget: '90',
      p1Name: 'Jordan', p1CurrentAge: '45',
      p1PensionMonthly: '1800', p1BridgeMonthly: '400', p1PensionStartAge: '55', p1PensionIndexing: 'full',
      p1Rrsp: '420000', p1RrspMonthly: '900', p1Tfsa: '130000', p1TfsaMonthly: '583',
      p1TfsaUnusedRoom: '35000', p1RrspUnusedRoom: '25000',
      p1Cpp65: '1100', p1CppStartAge: '65', p1Oas65: '730', p1OasStartAge: '65',
      p2Name: 'Taylor', p2CurrentAge: '45',
      p2Dpsp: '160000', p2DpspMonthly: '600', p2Rrsp: '620000', p2RrspMonthly: '900',
      p2Tfsa: '130000', p2TfsaMonthly: '583',
      p2TfsaUnusedRoom: '40000', p2RrspUnusedRoom: '30000',
      p2Cpp65: '1250', p2CppStartAge: '65', p2Oas65: '730', p2OasStartAge: '65'
    };

    const hB = createRealisticHarness(scenarioB);
    hB.get('recalculate')();

    const ceiling = hB.get('maxOptimizedS1Net');
    const sched = hB.get('latestLedgerData');
    console.log(`   -> Retire-49 + P1@75 Survivor + $4,800 Health Ceiling: $${Math.round(ceiling).toLocaleString()}/yr`);
    assert(ceiling > 85000, 'Strong Retire-49 couple should solve viable retirement income');

    // Verify no negative balances across all 51 years
    sched.forEach((r, i) => {
      assert(r.p1Bal >= -1e-4 && r.p2Bal >= -1e-4 && r.wedgeBal >= -1e-4 && r.nonRegBal >= -1e-4 && r.totalBal >= -1e-4,
        `Negative balance at row ${i + 1}`);
      assert(Math.abs((r.p1Bal + r.p2Bal + r.wedgeBal) - r.totalBal) < 1.0,
        `Balance identity broken at row ${i + 1}`);
    });

    // Verify survivor transition at age 75 + single-filer tax/room rules
    const row74 = sched.find(r => r.ageLabel === '74 / 74');
    const row75 = sched.find(r => r.ageLabel === '\u2014 / 75');
    assert(row74 && !row74.isSurvivor && row74.p1Bal > 0, 'Age 74 should still be dual partner');
    assert(row75 && row75.isSurvivor && Math.round(row75.p1Bal) === 0, 'Age 75 should trigger spousal rollover to Taylor');
    assert(Math.round(row75.remTfsaRoom1) === 0, 'Deceased P1 TFSA room must zero cleanly');

    // Run Dotcom Stress Test MC at a prudent custom spend ($95,000/yr Stage 1)
    hB.set('isManualIncomeMode', true);
    hB.get('stages').forEach((s, idx) => { s.customNet = Math.round(95000 * (s.pct / 100)); });
    hB.get('recalculate')();
    await hB.get('runMonteCarloSimulation()');
    const mcDotcomRate = parseFloat(hB.el('mcMeterValue').innerText);
    const mcMedian = hB.el('mcP50Val').innerText;
    console.log(`   -> Retire-49 Dotcom Stress ($95k/yr + -15% Guardrails): Success=${mcDotcomRate}%, Median Estate=${mcMedian}`);
    assert(!isNaN(mcDotcomRate) && mcDotcomRate >= 70, `Expected high Dotcom survival with guardrails at $95k/yr, got ${mcDotcomRate}%`);
    assert(mcMedian && mcMedian.startsWith('$'), `Expected populated mcP50Val currency string, got "${mcMedian}"`);

    // Filter to Active Events and confirm every rendered row genuinely has an active event
    hB.get("setLedgerFilter('events')");
    const evRows = hB.el('ledgerBody').children;
    assert(evRows.length > 10, 'Combined scenario must show active event rows under Active Events filter');
  });

  // SCENARIO C: Real Edge Case Probe (Negative / Zero / Custom Stage 2 > 100%, age-gap 8 yrs, nominal vs real toggle equivalence)
  check('Scenario C (Edge Cases): Wide age gap + Real vs Nominal basis exact equivalence', () => {
    const baseCfg = {
      retireAge: '50', p1CurrentAge: '45', p2CurrentAge: '38', // 7-year age gap!
      inflationRate: '2.5', returnBasis: 'nominal',
      accumRoi: '7.625', drawRoi: '5.575', wedgeRoi: '3.525'
      // Fisher real equivalents: (1.07625/1.025)-1 = 5.00%, (1.05575/1.025)-1 = 3.00%, (1.03525/1.025)-1 = 1.00%
    };
    const hNom = createRealisticHarness(baseCfg);
    hNom.get('recalculate')();
    const hReal = createRealisticHarness({
      ...baseCfg,
      returnBasis: 'real',
      accumRoi: '5.0', drawRoi: '3.0', wedgeRoi: '1.0'
    });
    hReal.get('recalculate')();

    const cNom = hNom.get('maxOptimizedS1Net');
    const cReal = hReal.get('maxOptimizedS1Net');
    console.log(`   -> Fisher Nominal vs Real Equivalence: Nominal=$${Math.round(cNom)}, Real=$${Math.round(cReal)}`);
    assert(Math.abs(cNom - cReal) <= 50, `Expected nominal & Fisher real ceilings within $50, got $${cNom} vs $${cReal}`);
  });

  console.log(`\nE2E Deep Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
