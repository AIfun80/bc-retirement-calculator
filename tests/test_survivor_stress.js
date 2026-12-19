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

// 1. Defaults & profileFields
check('UI defaults and profileFields registration', () => {
  const h = buildHarness();
  assert.strictEqual(h.el('survivorScenario').value, 'none');
  assert.strictEqual(h.el('survivorSpendPct').value, '0.85');
  const fields = h.get('profileFields');
  assert(fields.includes('survivorScenario'), 'survivorScenario in profileFields');
  assert(fields.includes('survivorSpendPct'), 'survivorSpendPct in profileFields');
});

// 2. Single Tax Cliff (no Spousal Tax Credit, no Pension Income Splitting)
check('Single survivor tax disables spousal credit and pension splitting', () => {
  const h = buildHarness();
  const calc = h.get('calculateCoupleTax');
  const tCoupleZeroSpouse = calc(0, 90000, 75, 73, 0, 20000, 0, 30000, 0, 8760, true, true);
  const tSingleSurvivor = calc(0, 90000, 75, 73, 0, 20000, 0, 30000, 0, 8760, false, true);
  // Couple splits 50% of 50k eligible pension (25k to spouse) + uses spousal credit -> massively lower tax!
  assert(tSingleSurvivor.totalTax > tCoupleZeroSpouse.totalTax + 5000,
    `Single survivor tax (${tSingleSurvivor.totalTax}) should far exceed splitting couple (${tCoupleZeroSpouse.totalTax})`);
  // Verify exact single tax equals calculateIndividualBcTax with spouseTaxableIncome=999999
  const tIndiv = h.get('calculateIndividualBcTax')(90000, true, 50000, 8760, 999999);
  assert.strictEqual(tSingleSurvivor.totalTax, tIndiv);
});

// 3. Tax-free Spousal Rollover, DB 60%, OAS Drop, CPP Combined Cap & Age Labels
check('P1 passes at 75: asset rollover, 60% DB survivor, OAS loss, CPP cap, zero P1 bal', () => {
  const hBase = buildHarness({ survivorScenario: 'none', p1CurrentAge: '46', p2CurrentAge: '44' });
  const hSurv = buildHarness({ survivorScenario: 'p1_75', survivorSpendPct: '0.85', p1CurrentAge: '46', p2CurrentAge: '44' });

  const rBase = hBase.get('runSimulation')(105000, cfg, false);
  const rSurv = hSurv.get('runSimulation')(105000, cfg, false);

  const retBase = rBase.schedule.filter(r => r.badge !== 'tag-accum');
  const retSurv = rSurv.schedule.filter(r => r.badge !== 'tag-accum');

  // At P1=74 / P2=72 (pre-death), both runs must be identical
  const row74Base = retBase.find(r => r.ageLabel === '74 / 72');
  const row74Surv = retSurv.find(r => r.ageLabel === '74 / 72');
  assert(row74Base && row74Surv, 'Expected 74 / 72 row');
  assert(Math.abs(row74Base.totalBal - row74Surv.totalBal) < 1, 'Before death age 75 balances must match exactly');

  // At P1=75 (death year): ageLabel should show '— / 73', P1 bal === 0, survivor flag & stage tag active
  const row75Surv = retSurv.find(r => r.ageLabel === '\u2014 / 73');
  assert(row75Surv, 'Expected survivor row ageLabel "— / 73"');
  assert.strictEqual(row75Surv.p1Bal, 0, 'Deceased P1 portfolio must roll over to 0');
  assert(row75Surv.p2Bal > row74Surv.p2Bal, 'Survivor P2 balance should jump from tax-free spousal rollover');
  assert.strictEqual(row75Surv.isSurvivor, true);
  assert(row75Surv.stage.includes('[Survivor]'), `Expected [Survivor] tag in stage: ${row75Surv.stage}`);

  // Guaranteed DB+Gov income drops materially (loss of P1 OAS + 40% DB + CPP cap)
  const row75Base = retBase.find(r => r.ageLabel === '75 / 73');
  assert((row75Surv.numDb + row75Surv.numGov) < (row75Base.numDb + row75Base.numGov) - 10000,
    `Survivor guaranteed (${row75Surv.numDb + row75Surv.numGov}) must drop sharply from couple guaranteed (${row75Base.numDb + row75Base.numGov})`);

  // Spending scales cleanly by stage ratio (Slow-Go/No-Go at 75 = 65%) * survivorSpendPct (0.85) = 58,012.50
  assert(Math.abs(row75Surv.numNet - (row75Base.numNet * 0.85)) < 5, `Expected 85% of base stage spending (${row75Base.numNet * 0.85}), got ${row75Surv.numNet}`);
});

// 4. 100% Survivor Spending Strict Stress lowers sustainable ceiling vs 85% and Base Case
check('100% strict survivor spending lowers sustainable ceiling meaningfully vs 85% and base', () => {
  const hNone = buildHarness({ survivorScenario: 'none', p1CurrentAge: '46', p2CurrentAge: '44' });
  const h85 = buildHarness({ survivorScenario: 'p1_75', survivorSpendPct: '0.85', p1CurrentAge: '46', p2CurrentAge: '44' });
  const h100 = buildHarness({ survivorScenario: 'p1_75', survivorSpendPct: '1.00', p1CurrentAge: '46', p2CurrentAge: '44' });

  const cNone = hNone.get('solveMaxIncomeForCppConfig')(cfg);
  const c85 = h85.get('solveMaxIncomeForCppConfig')(cfg);
  const c100 = h100.get('solveMaxIncomeForCppConfig')(cfg);
  console.log(`  Ceilings (P1 dies 75): Base = $${Math.round(cNone).toLocaleString()}, 85% = $${Math.round(c85).toLocaleString()}, 100% = $${Math.round(c100).toLocaleString()}`);
  assert(c100 < cNone - 4000, `Strict 100% single survivor (${c100}) should cut ceiling noticeably vs couple (${cNone})`);
  assert(c100 < c85 - 2000, `Strict 100% survivor (${c100}) should be below 85% survivor (${c85})`);
});

// 5. Partner 2 passing early at 65 keeps Partner 1 DB at 100% and eliminates P2 assets
check('Partner 2 passing at 65 keeps P1 DB intact, stops P2 OAS, rolls assets to P1', () => {
  const h = buildHarness({ survivorScenario: 'p2_65', survivorSpendPct: '0.85', p1CurrentAge: '46', p2CurrentAge: '44' });
  const res = h.get('runSimulation')(95000, cfg, false);
  const ret = res.schedule.filter(r => r.badge !== 'tag-accum');
  // P2 reaches 65 when P1 is 67
  const row67 = ret.find(r => r.ageLabel === '67 / \u2014');
  assert(row67, 'Expected row "67 / —" when P2 dies at 65');
  assert.strictEqual(row67.p2Bal, 0, 'Deceased P2 portfolio must roll over to P1');
  assert(row67.p1Bal > 0, 'Surviving P1 should hold rolled assets');
  // P1 DB lifetime ($2,500/mo = $30,000/yr) stays 100% intact for P1
  assert(Math.abs(row67.numDb - 30000) < 5, `P1 DB should stay $30,000 when P2 dies, got ${row67.numDb}`);
});

// 6. Single-survivor TFSA cap cuts to $7,000/yr (deceased stops accruing TFSA room)
check('Deceased spouse stops accruing $7,000/yr CRA TFSA room (overflow hits Non-Reg)', () => {
  const hLow = buildHarness({ survivorScenario: 'p1_65', rrspToTfsaMode: 'cap_only', p1CurrentAge: '46', p2CurrentAge: '44' });
  // Run low spending ($45k/yr) so guaranteed + RRIF surplus flows into TFSA/Non-Reg
  const rSurv = hLow.get('runSimulation')(45000, cfg, false);
  const hCouple = buildHarness({ survivorScenario: 'none', rrspToTfsaMode: 'cap_only', p1CurrentAge: '46', p2CurrentAge: '44' });
  const rCouple = hCouple.get('runSimulation')(45000, cfg, false);
  // Single survivor loses $7k/yr TFSA room for 30 yrs -> accumulates more taxable Non-Reg overflow vs surviving couple or higher proportion
  assert(rSurv.finalNonRegBal > 0, 'Single survivor should trigger Non-Reg overflow above single $7k/yr TFSA cap');
  assert(rSurv.finalBal < rCouple.finalBal, 'Single-tax + lost OAS + single TFSA cap reduces terminal estate');
});

// 7. JSON round-trip persistence
check('JSON profile save/load preserves survivorScenario and survivorSpendPct', () => {
  const h = buildHarness({ survivorScenario: 'p1_80', survivorSpendPct: '1.00' });
  const data = h.get('getProfileData')();
  assert.strictEqual(data.survivorScenario, 'p1_80');
  assert.strictEqual(data.survivorSpendPct, '1.00');

  const hFresh = buildHarness();
  hFresh.get('applyProfileData')(data);
  assert.strictEqual(hFresh.el('survivorScenario').value, 'p1_80');
  assert.strictEqual(hFresh.el('survivorSpendPct').value, '1.00');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
