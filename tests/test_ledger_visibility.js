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
  // Pre-seed filter buttons' initial classes
  elements['ledgerFilterAll'].classList.add('active');

  for (const [k, v] of Object.entries(overrides)) {
    if (!elements[k]) elements[k] = mk(k);
    elements[k].value = String(v);
  }

  // Track innerHTML clears on ledgerBody cleanly
  const ledgerBody = elements['ledgerBody'];
  let _innerHTML = '';
  Object.defineProperty(ledgerBody, 'innerHTML', {
    get() { return _innerHTML; },
    set(v) {
      _innerHTML = v;
      if (v === '') ledgerBody.children = [];
    }
  });

  class MockBlob {
    constructor(parts) {
      MockBlob.lastText = parts.join('');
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
    console, Math, parseFloat, parseInt, isNaN, isFinite,
    setTimeout: (fn) => fn(),
    alert: () => {}
  };
  vm.createContext(ctx);
  vm.runInContext(scriptContent, ctx);

  return {
    el: (id) => elements[id],
    get: (expr) => vm.runInContext(expr, ctx),
    set: (name, val) => vm.runInContext(`${name} = ${JSON.stringify(val)}`, ctx),
    lastCsv: () => MockBlob.lastText
  };
}

let passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (e) {
    console.error(`FAIL: ${name} -> ${e.message}`);
    failed++;
  }
}

// Test 1: Markup & 18-column header + filter buttons + DOM ID completeness
test('Table headers (18 cols), filter buttons, and DOM ID completeness', () => {
  const thMatches = html.match(/<thead>[\s\S]*?<\/thead>/)[0].match(/<th\b/g);
  assert.strictEqual(thMatches.length, 18, `Expected 18 header columns, found ${thMatches.length}`);
  ['ledgerFilterAll', 'ledgerFilterRetire', 'ledgerFilterEvents'].forEach(id => {
    assert(htmlIds.has(id), `Missing filter button ID: ${id}`);
  });
  const idRegex = /document\.getElementById\(['"]([^'"]+)['"]\)/g;
  let m2;
  while ((m2 = idRegex.exec(scriptContent)) !== null) {
    assert(htmlIds.has(m2[1]), `Referenced DOM ID missing in HTML: ${m2[1]}`);
  }
});

// Test 2: Accumulation rows & Unused Room Override visibility
test('Accumulation ledger rows display Rem. Room (T / R) for unused TFSA & RRSP overrides', () => {
  const h = buildHarness({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '52',
    p1TfsaUnusedRoom: '50000', p2TfsaUnusedRoom: '20000',
    p1RrspUnusedRoom: '40000', p2RrspUnusedRoom: '15000',
    p1TfsaMonthly: '200', p2TfsaMonthly: '200'
  });
  h.get('recalculate')();
  const rows = h.el('ledgerBody').children;
  assert(rows.length > 7, 'Should render both accumulation and decumulation rows');
  const yr1Row = rows[0];
  assert(yr1Row.innerHTML.includes('Accumulation'), 'First row should be Accumulation');
  assert(yr1Row.innerHTML.includes('T: $79,200'), `Expected accumulated TFSA room T: $79,200 in: ${yr1Row.innerHTML}`);
  assert(yr1Row.innerHTML.includes('R: $55,000'), `Expected unused RRSP room R: $55,000 in: ${yr1Row.innerHTML}`);
});

// Test 3: Proactive RRSP->TFSA Meltdown, Non-Reg Balance & Non-Reg Draw visibility
test('Ledger exposes Melt->TFSA transfers, Non-Reg balance, and Non-Reg draws', () => {
  const h = buildHarness({
    retireAge: '52', p1CurrentAge: '52', p2CurrentAge: '52',
    p1Rrsp: '700000', p2Rrsp: '500000', p1Tfsa: '100000', p2Tfsa: '100000',
    p1TfsaUnusedRoom: '40000', rrspToTfsaMode: 'smart',
    p1PensionMonthly: '8000', p1PensionStartAge: '65'
  });
  h.set('isManualIncomeMode', true);
  h.get('stages').forEach(s => { s.customNet = 65000; });
  h.get('recalculate')();

  const sched = h.get('latestLedgerData');
  const domRows = h.el('ledgerBody').children;
  assert.strictEqual(domRows.length, sched.length);

  const meltIdx = sched.findIndex(r => (r.meltdownToTfsa || 0) >= 10);
  assert(meltIdx >= 0, 'Expected at least one year with proactive RRSP->TFSA meltdown');
  assert(domRows[meltIdx].innerHTML.includes('Melt&rarr;TFSA: +$'), 'Meltdown cell must render Melt->TFSA label');

  const nrIdx = sched.findIndex(r => (r.nonRegBal || 0) >= 1000 && (r.surplusToNonReg || 0) >= 10);
  assert(nrIdx >= 0, 'Expected excess pension surplus to overflow to Non-Reg');
  assert(domRows[nrIdx].innerHTML.includes('&rarr;Non-Reg: +$'), 'Reinvest cell must render ->Non-Reg overflow');
  assert(!domRows[nrIdx].innerHTML.includes('td-nonreg"><span style="color:#94a3b8;">$0</span>'), 'Non-Reg Bal cell must show non-zero balance');
});

// Test 4: High-bracket Unused RRSP Shelter (Surp->RRSP) & Dynamic Wedge Rebalance arrows
test('Ledger exposes Surp->RRSP high-bracket sheltering and Cash Wedge bull refill / release indicators', () => {
  const h = buildHarness({
    retireAge: '55', p1CurrentAge: '55', p2CurrentAge: '55',
    p1PensionMonthly: '21000', p1BridgeMonthly: '0', p1PensionStartAge: '55',
    p1RrspUnusedRoom: '80000', p2RrspUnusedRoom: '80000',
    rrspToTfsaMode: 'cap_only'
  });
  h.set('isManualIncomeMode', true);
  h.get('stages').forEach(s => { s.customNet = 60000; });
  h.get('recalculate')();

  const domRows = h.el('ledgerBody').children;
  assert(domRows[0].innerHTML.includes('Surp&rarr;RRSP: +$'), 'Expected Surp->RRSP shelter badge in Yr 1 high-bracket row');

  // Now check Cash Wedge release when DB/CPP/OAS kicks in and shrinks shortfall
  const hWedge = buildHarness({
    retireAge: '52', p1CurrentAge: '52', p2CurrentAge: '52', wedgeYears: '2'
  });
  hWedge.get('recalculate')();
  const relRowHtml = hWedge.el('ledgerBody').children.find(tr => tr.innerHTML.includes('release'));
  assert(relRowHtml, 'Expected Cash Wedge release arrow in ledger when pensions/CPP/OAS shrink shortfall');

  // Check bull market refill inside runSimulation directly -> feed to latestLedgerData + renderLedgerTable
  const hBull = buildHarness({
    retireAge: '50', wedgeYears: '2', wedgeFundingSource: 'tfsa_first', drawRoi: '5.5', wedgeRoi: '3.0'
  });
  const customRois = Array(50).fill(0.055);
  customRois[0] = -0.15; // Year 1 crash draws Cash Wedge heavily
  customRois[1] = 0.15;  // Bull rally #1
  customRois[2] = 0.15;  // Bull rally #2 restores >=85% peak and triggers wedge replenishment
  const simBull = hBull.get('runSimulation')(95000, { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 }, false, customRois);
  const refillRow = simBull.schedule.find(r => (r.wedgeRebalNet || 0) > 100);
  assert(refillRow, 'Expected positive wedgeRebalNet during bull rebound after crash');
  hBull.get(`latestLedgerData = ${JSON.stringify(simBull.schedule)}; renderLedgerTable();`);
  assert(hBull.el('ledgerBody').children.some(tr => tr.innerHTML.includes('refill')), 'Rendered Cash Wedge Bal cell must display bull refill arrow');
});

// Test 5: Pre-65 Health, Bear Guardrail & Survivor event pills + row highlight classes
test('Ledger renders +Health, Guardrail, and Survivor pills + row classes while keeping row.stage intact', () => {
  const h = buildHarness({
    retireAge: '55', p1CurrentAge: '55', p2CurrentAge: '55',
    pre65HealthCost: '3600', guardrailMode: 'trim15',
    survivorScenario: 'p1_75', survivorSpendPct: '0.85'
  });
  const decumRois = Array(45).fill(0.035);
  decumRois[0] = -0.20; // Yr 1 age 55 -> triggers guardrail -15% AND +Health $3,600
  const sim = h.get('runSimulation')(95000, { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 }, false, decumRois);
  h.get(`latestLedgerData = ${JSON.stringify(sim.schedule)}; renderLedgerTable();`);

  const rows = h.el('ledgerBody').children;
  const yr1Row = rows[0];
  assert(sim.schedule[0].stage.includes('[Guardrail -15%]'), 'Underlying row.stage must stay intact for downstream checks');
  assert(yr1Row.className.includes('row-guardrail'), 'Guardrail year must add row-guardrail class');
  assert(yr1Row.innerHTML.includes('tag-ev-health">+Health $3,600'), 'Must render +Health $3,600 badge');
  assert(yr1Row.innerHTML.includes('tag-ev-guard">Guardrail -15%'), 'Must render Guardrail -15% badge');
  assert(yr1Row.innerHTML.includes('+$3,600 hlth, -15% trim'), 'Net Spending cell must annotate health + trim');

  const survIdx = sim.schedule.findIndex(r => r.isSurvivor);
  assert(survIdx >= 0, 'Expected survivor years starting at age 75');
  assert(rows[survIdx].className.includes('row-survivor'), 'Survivor year must add row-survivor class');
  assert(rows[survIdx].innerHTML.includes('tag-ev-surv">Survivor'), 'Survivor year must render Survivor pill');
});

// Test 6: Filter pills (all / retire / events) & upgraded CSV export columns
test('Filter buttons filter ledger rows dynamically and exportLedgerCSV writes all new columns', () => {
  const h = buildHarness({
    retireAge: '52', p1CurrentAge: '45', p2CurrentAge: '45',
    pre65HealthCost: '2400', p1TfsaUnusedRoom: '25000'
  });
  h.get('recalculate')();
  const totalCount = h.el('ledgerBody').children.length;
  assert.strictEqual(totalCount, 51, `Expected 51 total years (7 accum + 44 decum), got ${totalCount}`);

  h.get("setLedgerFilter('retire')");
  const retireCount = h.el('ledgerBody').children.length;
  assert.strictEqual(retireCount, 44, `Expected 44 retirement rows, got ${retireCount}`);
  assert(h.el('ledgerFilterRetire').classList.contains('active'));
  assert(!h.el('ledgerFilterAll').classList.contains('active'));

  h.get("setLedgerFilter('events')");
  const eventsCount = h.el('ledgerBody').children.length;
  assert(eventsCount > 0 && eventsCount < retireCount, `Expected filtered active event rows (got ${eventsCount})`);
  assert(h.el('ledgerFilterEvents').classList.contains('active'));

  h.get('exportLedgerCSV')();
  const csv = h.lastCsv();
  const headerLine = csv.split('\n')[0];
  [
    'Non-Reg Draw',
    'RRSP->TFSA Meltdown',
    'Surplus->TFSA',
    'Surplus->RRSP (<=71 Shelter)',
    'Surplus->Non-Reg',
    'Cash Wedge Rebalance (+/-)',
    'Non-Reg Balance',
    'Rem TFSA Room',
    'Rem RRSP Room (<=71)',
    'Pre-65 Health Add-On',
    'Guardrail Cut (%)',
    'Survivor Mode'
  ].forEach(col => {
    assert(headerLine.includes(col), `CSV missing expected column header: ${col}`);
  });
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
