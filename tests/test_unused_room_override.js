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

// 1. UI defaults and profileFields registration
check('UI defaults (0) and profileFields registration for all 4 unused room overrides', () => {
  const h = buildHarness();
  ['p1TfsaUnusedRoom', 'p1RrspUnusedRoom', 'p2TfsaUnusedRoom', 'p2RrspUnusedRoom'].forEach(id => {
    assert.strictEqual(h.el(id).value, '0', `${id} defaults to 0`);
    assert(h.get('profileFields').includes(id), `${id} in profileFields`);
  });
});

// 2. Accumulation TFSA carry-forward math (accrual & catch-up draw down)
check('Pre-retirement accumulation accurately preserves unused TFSA carry-forward and consumes catch-up', () => {
  // Default $583/mo = $6996/yr -> leaves +$4/yr; over 5 years (45 -> 50) $40,000 + $20 = $40,020
  const hAccrue = buildHarness({ p1CurrentAge: '45', retireAge: '50', p1TfsaUnusedRoom: '40000', p1TfsaMonthly: '583' });
  const rAcc = hAccrue.get('runSimulation')(90000, cfg, false);
  assert.strictEqual(Math.round(rAcc.retireTfsaRoom1), 40020);

  // Catch-up contribution $1000/mo = $12000/yr ($5000/yr above $7000 cap) -> consumes $25k over 5 yrs -> $15,000 remaining
  const hCatch = buildHarness({ p1CurrentAge: '45', retireAge: '50', p1TfsaUnusedRoom: '40000', p1TfsaMonthly: '1000' });
  const rCatch = hCatch.get('runSimulation')(90000, cfg, false);
  assert.strictEqual(Math.round(rCatch.retireTfsaRoom1), 15000);
});

// 3. Unused TFSA room unlocks larger early-retirement RRSP -> TFSA meltdown & grows net wealth
check('Unused TFSA carry-forward boosts early RRSP->TFSA transfers and terminal wealth', () => {
  const baseOv = {
    retireAge: '50', p1CurrentAge: '50', p2CurrentAge: '50',
    p1PensionMonthly: '3000', p1PensionStartAge: '60',
    p1Rrsp: '650000', p2Rrsp: '850000', p2Dpsp: '0',
    p1Tfsa: '100000', p2Tfsa: '100000', rrspToTfsaMode: 'smart', drawRoi: '5.5'
  };
  const hZero = buildHarness({ ...baseOv, p1TfsaUnusedRoom: '0', p2TfsaUnusedRoom: '0' });
  const hRoom = buildHarness({ ...baseOv, p1TfsaUnusedRoom: '45000', p2TfsaUnusedRoom: '45000' });

  const rZero = hZero.get('runSimulation')(68000, cfg, false);
  const rRoom = hRoom.get('runSimulation')(68000, cfg, false);
  console.log(`  RRSP->TFSA shifted: $0 carry-fwd = $${Math.round(rZero.lifetimeRrspToTfsa).toLocaleString()} vs $90k carry-fwd = $${Math.round(rRoom.lifetimeRrspToTfsa).toLocaleString()}`);
  assert(rRoom.lifetimeRrspToTfsa > rZero.lifetimeRrspToTfsa + 35000, 'Expected much higher tax-free RRSP->TFSA transfer');
  assert(rRoom.finalBal > rZero.finalBal, 'Higher tax-free TFSA transfer must lift final estate');
});

// 4. Unused RRSP Room Override respects 26% marginal bracket guard AND shelters high-bracket <=71 pension surplus
check('Unused RRSP room guards low-bracket churn and shelters high-bracket <=71 surplus before Non-Reg', () => {
  // 4a: Low-bracket post-split ($5,500+$1,000 -> ~$39k each, 19.6% bracket) skips RRSP stuffing to avoid 72+ clawback
  const ovLow = {
    retireAge: '55', p1CurrentAge: '55', p2CurrentAge: '55',
    p1PensionMonthly: '5500', p1BridgeMonthly: '1000', p1PensionStartAge: '55',
    p1Rrsp: '100000', p2Rrsp: '100000', p2Dpsp: '0',
    p1Tfsa: '100000', p2Tfsa: '100000', rrspToTfsaMode: 'cap_only'
  };
  const hLowNo = buildHarness({ ...ovLow, p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0' });
  const hLowYes = buildHarness({ ...ovLow, p1RrspUnusedRoom: '50000', p2RrspUnusedRoom: '50000' });
  hLowNo.set('isManualIncomeMode', true);
  hLowNo.get('stages').forEach(s => { s.customNet = 40000; });
  hLowYes.set('isManualIncomeMode', true);
  hLowYes.get('stages').forEach(s => { s.customNet = 40000; });
  const rLowNo = hLowNo.get('runSimulation')(40000, cfg, false);
  const rLowYes = hLowYes.get('runSimulation')(40000, cfg, false);
  assert(Math.abs(rLowNo.lifetimeTax - rLowYes.lifetimeTax) < 1, '19.6%-bracket surplus should NOT be forced into RRSP');

  // 4b: High-bracket ($21,000/mo DB -> ~$126k each post-split, 38.29% >= 30% bracket): shelters surplus & cuts Yr1 tax
  const ovHigh = {
    retireAge: '55', p1CurrentAge: '55', p2CurrentAge: '55',
    p1PensionMonthly: '21000', p1BridgeMonthly: '0', p1PensionStartAge: '55',
    p1Rrsp: '50000', p2Rrsp: '50000', p2Dpsp: '0',
    p1Tfsa: '100000', p2Tfsa: '100000', rrspToTfsaMode: 'cap_only'
  };
  const hNo = buildHarness({ ...ovHigh, p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0' });
  const hYes = buildHarness({ ...ovHigh, p1RrspUnusedRoom: '100000', p2RrspUnusedRoom: '100000' });
  hNo.set('isManualIncomeMode', true);
  hNo.get('stages').forEach(s => { s.customNet = 60000; });
  hYes.set('isManualIncomeMode', true);
  hYes.get('stages').forEach(s => { s.customNet = 60000; });

  const rNo = hNo.get('runSimulation')(60000, cfg, false);
  const rYes = hYes.get('runSimulation')(60000, cfg, false);
  const yr1No = rNo.schedule.find(r => r.badge !== 'tag-accum');
  const yr1Yes = rYes.schedule.find(r => r.badge !== 'tag-accum');
  console.log(`  High-bracket Yr1 Tax: No RRSP room = $${Math.round(yr1No.numTax).toLocaleString()} vs RRSP room = $${Math.round(yr1Yes.numTax).toLocaleString()}; NonReg diff = -$${Math.round(rNo.finalNonRegBal - rYes.finalNonRegBal).toLocaleString()}`);
  assert(yr1Yes.numTax < yr1No.numTax - 8000, 'High-bracket unused RRSP shelter must cut immediate annual tax sharply');
  assert(rYes.finalNonRegBal < rNo.finalNonRegBal, 'More high-bracket surplus must stay tax-sheltered inside RRSP instead of Non-Reg');
});

// 5. CRA Age 71 RRSP contribution limit respected
check('Unused RRSP room cannot be used after age 71 (CRA cutoff)', () => {
  const ov72 = {
    retireAge: '72', p1CurrentAge: '72', p2CurrentAge: '72',
    p1PensionMonthly: '6000', p1PensionStartAge: '65',
    p1Rrsp: '200000', p2Rrsp: '200000', p2Dpsp: '0',
    rrspToTfsaMode: 'cap_only'
  };
  const h0 = buildHarness({ ...ov72, p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0' });
  const hBig = buildHarness({ ...ov72, p1RrspUnusedRoom: '80000', p2RrspUnusedRoom: '80000' });
  const r0 = h0.get('runSimulation')(40000, cfg, false);
  const rBig = hBig.get('runSimulation')(40000, cfg, false);
  assert(Math.abs(r0.lifetimeTax - rBig.lifetimeTax) < 1, 'After age 71, unused RRSP room must not trigger new RRSP deductions');
});

// 6. JSON round-trip persistence
check('JSON save/load preserves all 4 TFSA/RRSP unused room overrides', () => {
  const h = buildHarness({ p1TfsaUnusedRoom: '27500', p1RrspUnusedRoom: '18000', p2TfsaUnusedRoom: '34000', p2RrspUnusedRoom: '42000' });
  const data = h.get('getProfileData')();
  assert.strictEqual(data.p1TfsaUnusedRoom, '27500');
  assert.strictEqual(data.p1RrspUnusedRoom, '18000');
  assert.strictEqual(data.p2TfsaUnusedRoom, '34000');
  assert.strictEqual(data.p2RrspUnusedRoom, '42000');

  const hFresh = buildHarness();
  hFresh.get('applyProfileData')(data);
  assert.strictEqual(hFresh.el('p1TfsaUnusedRoom').value, '27500');
  assert.strictEqual(hFresh.el('p1RrspUnusedRoom').value, '18000');
  assert.strictEqual(hFresh.el('p2TfsaUnusedRoom').value, '34000');
  assert.strictEqual(hFresh.el('p2RrspUnusedRoom').value, '42000');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
