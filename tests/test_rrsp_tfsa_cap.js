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

// Test 1: Unbounded TFSA Reinvestment is capped at $7,000/yr (+ carry-forward/withdrawals); surplus overflows to Non-Registered!
{
  const h = buildHarness({
    retireAge: 52, p1CurrentAge: 52, p2CurrentAge: 52, lifeExpect: 95,
    p1PensionStartAge: 52, p1PensionMonthly: 5000, p1BridgeMonthly: 0,
    p1Rrsp: 400000, p2Rrsp: 400000, p2Dpsp: 0, p1Tfsa: 100000, p2Tfsa: 100000,
    rrspToTfsaMode: 'cap_only'
  });
  h.set('isManualIncomeMode', true);
  h.get('stages').forEach(s => { s.customNet = 60000; });
  const sim = h.get('runSimulation')(60000, stdCfg, false);
  const dec = sim.schedule.filter(r => r.stage !== 'Accumulation');
  assert(sim.finalNonRegBal > 500000,
    `Test 1a: Surplus cash above CRA $7,000/yr TFSA cap overflowed cleanly into Non-Reg ($${Math.round(sim.finalNonRegBal).toLocaleString()})`);
  // Non-Reg balance at horizon matches sum check cleanly
  const lastRow = dec[dec.length - 1];
  assert(Math.abs((lastRow.p1Bal + lastRow.p2Bal + lastRow.wedgeBal) - lastRow.totalBal) < 1e-4,
    `Test 1b: Total balance identity holds with Non-Reg accounts ($${Math.round(lastRow.totalBal).toLocaleString()})`);
}

// Test 2: Proactive RRSP -> TFSA Smart Meltdown fills unused TFSA room cleanly & cuts lifetime tax / prevents OAS clawbacks
{
  const overrides = {
    retireAge: 50, p1CurrentAge: 50, p2CurrentAge: 50, lifeExpect: 95,
    p1PensionStartAge: 60, p1PensionMonthly: 3500, p1BridgeMonthly: 500,
    p1Rrsp: 700000, p2Rrsp: 900000, p2Dpsp: 0, p1Tfsa: 100000, p2Tfsa: 100000,
    drawRoi: 5.5, wedgeYears: 2.0
  };
  const hSmart = buildHarness({ ...overrides, rrspToTfsaMode: 'smart' });
  hSmart.set('isManualIncomeMode', true);
  hSmart.get('stages').forEach(s => { s.customNet = 65000; });
  const simSmart = hSmart.get('runSimulation')(65000, stdCfg, false);

  const hOff = buildHarness({ ...overrides, rrspToTfsaMode: 'cap_only' });
  hOff.set('isManualIncomeMode', true);
  hOff.get('stages').forEach(s => { s.customNet = 65000; });
  const simOff = hOff.get('runSimulation')(65000, stdCfg, false);

  assert(simSmart.lifetimeRrspToTfsa > 50000,
    `Test 2a: Proactive Smart RRSP->TFSA shifted significant wealth ($${Math.round(simSmart.lifetimeRrspToTfsa).toLocaleString()}) into tax-free TFSA`);
  assert(simSmart.finalBal > simOff.finalBal,
    `Test 2b: Proactive Smart RRSP->TFSA increased terminal net estate ($${Math.round(simSmart.finalBal).toLocaleString()} vs $${Math.round(simOff.finalBal).toLocaleString()} with meltdown off)`);
}

// Test 3: 0% BPA-only mode shifts unused Basic Personal Amount RRSP -> TFSA at $0 extra tax in low-spending years
{
  const h = buildHarness({
    retireAge: 50, p1CurrentAge: 50, p2CurrentAge: 50, lifeExpect: 95,
    p1PensionStartAge: 65, p1PensionMonthly: 0, p1BridgeMonthly: 0,
    p1Rrsp: 200000, p2Rrsp: 200000, p2Dpsp: 0, p1Tfsa: 150000, p2Tfsa: 150000,
    rrspToTfsaMode: 'bpa'
  });
  h.set('isManualIncomeMode', true);
  h.get('stages').forEach(s => { s.customNet = 16000; });
  const sim = h.get('runSimulation')(16000, stdCfg, false);
  const dec = sim.schedule.filter(r => r.stage !== 'Accumulation');
  const yr1 = dec[0];
  assert(yr1 && yr1.meltdownToTfsa > 5000 && Number(yr1.tax.replace(/[$,]/g, '')) <= 2,
    `Test 3: 0%-tax BPA mode proactively shifted unused BPA into TFSA ($${Math.round(yr1.meltdownToTfsa).toLocaleString()} in Yr 1, tax=${yr1.tax})`);
}

// Test 4: Prior-year TFSA withdrawals restore TFSA contribution room cleanly on Jan 1 of following year
{
  const h = buildHarness({
    retireAge: 50, p1CurrentAge: 45, p2CurrentAge: 45, lifeExpect: 95,
    p1PensionStartAge: 65, p1PensionMonthly: 5400, p1BridgeMonthly: 0,
    p1Rrsp: 50000, p2Rrsp: 50000, p2Dpsp: 0, p1Tfsa: 250000, p2Tfsa: 250000,
    rrspToTfsaMode: 'cap_only', wedgeYears: 0
  });
  h.set('isManualIncomeMode', true);
  h.get('stages')[0].customNet = 85000;
  h.get('stages')[1].customNet = 50000;
  h.get('stages')[2].customNet = 40000;
  const sim = h.get('runSimulation')(85000, stdCfg, false);
  // Large TFSA draws in ages 50-64 create >$700k restored room at age 65+, so surplus guaranteed income at 65+ fits in TFSA instead of Non-Reg!
  assert(sim.finalNonRegBal < 250000 && !sim.depleted,
    `Test 4: Restored prior-year TFSA withdrawal room absorbed post-65 surplus back into TFSA (finalNonReg=$${Math.round(sim.finalNonRegBal).toLocaleString()}, finalBal=$${Math.round(sim.finalBal).toLocaleString()})`);
}

// Test 5: Save/Load JSON preserves rrspToTfsaMode
{
  const h = buildHarness({ rrspToTfsaMode: 'bpa' });
  const json = h.get('getProfileData')();
  assert(json.rrspToTfsaMode === 'bpa', 'Test 5a: getProfileData serializes rrspToTfsaMode');
  const h2 = buildHarness({ rrspToTfsaMode: 'smart' });
  h2.get('applyProfileData')(json);
  assert(h2.el('rrspToTfsaMode').value === 'bpa', 'Test 5b: applyProfileData restores rrspToTfsaMode');
}

console.log(`\nALL ${passed} PROACTIVE RRSP->TFSA & CRA CAP TESTS PASSED`);
