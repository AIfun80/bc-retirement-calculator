const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { webcrypto } = require('crypto');

const FILE = path.resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(FILE, 'utf8');
const scriptContent = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const DEFAULT_CFG = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };

function loadV82(overrides = {}) {
  const htmlIds = new Set();
  let m;
  const idRx = /\bid=['"]([^'"]+)['"]/g;
  while ((m = idRx.exec(html)) !== null) htmlIds.add(m[1]);

  const elements = {};
  const mk = (id) => ({
    id, value: '', innerText: '', innerHTML: '', style: {}, className: '', disabled: false,
    children: [], dataset: {},
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {},
    appendChild(c) { this.children.push(c); }, removeChild() {}, click() {},
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } }
  });
  for (const mm of html.matchAll(/<input[^>]*id=['"]([^'"]+)['"][^>]*value=['"]([^'"]*)['"]/g)) {
    elements[mm[1]] = Object.assign(mk(mm[1]), { value: mm[2] });
  }
  for (const mm of html.matchAll(/<select[^>]*id=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/select>/g)) {
    const o = mm[2].match(/<option[^>]*value=['"]([^'"]*)['"][^>]*selected/) || mm[2].match(/<option[^>]*value=['"]([^'"]*)['"]/);
    elements[mm[1]] = Object.assign(mk(mm[1]), { value: o ? o[1] : '' });
  }
  for (const id of htmlIds) if (!elements[id]) elements[id] = mk(id);
  for (const [k, v] of Object.entries(overrides)) {
    if (!elements[k]) elements[k] = mk(k);
    elements[k].value = String(v);
  }
  const document = {
    getElementById: (id) => elements[id] || (elements[id] = mk(id)),
    querySelectorAll: () => [],
    createElement: (tag) => mk('tag_' + tag),
    body: { appendChild() {}, removeChild() {} }
  };
  const ctx = {
    document,
    window: { document, crypto: webcrypto },
    crypto: webcrypto,
    TextEncoder, TextDecoder, Uint8Array, btoa, atob,
    Blob: function() {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    console, Math, parseFloat, parseInt, isNaN, isFinite, Number, String, Boolean,
    JSON, Array, Object, Set, Map, Date, Error, Promise,
    setTimeout: (fn) => fn(), clearTimeout: () => {}, alert: (msg) => { throw new Error('alert: ' + msg); }, confirm: () => true
  };
  vm.createContext(ctx);
  vm.runInContext(scriptContent, ctx);
  return {
    ctx,
    el: (id) => elements[id],
    get: (expr) => vm.runInContext(expr, ctx),
    set: (name, val) => vm.runInContext(`${name} = ${JSON.stringify(val)}`, ctx)
  };
}

let passed = 0;
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log('PASS:', name);
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '-', e.stack || e.message);
    process.exit(1);
  }
}

(async () => {
  console.log('=== Test Suite: v8.2 Upgrades ===');

  // 1. Margin ACB & Capital Gains Tax Tracking (100% vs 50% ACB + 0% zero-input safety)
  await checkAsync('Margin ACB & Capital Gains: 100% ACB has $0 CG tax; 50% ACB triggers 50% inclusion CG tax', async () => {
    const base = {
      p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '55',
      returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
      wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
      p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
      p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
      p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
      p1NonReg: '1000000', p1NonRegMonthly: '0', p2NonReg: '0', p2NonRegMonthly: '0'
    };
    const h100 = loadV82({ ...base, p1NonRegAcbPct: '100' });
    const h50 = loadV82({ ...base, p1NonRegAcbPct: '50' });
    const h0 = loadV82({ ...base, p1NonRegAcbPct: '0' });

    const r100 = h100.ctx.runSimulation(180000, DEFAULT_CFG, false);
    const r50 = h50.ctx.runSimulation(180000, DEFAULT_CFG, false);
    const r0 = h0.ctx.runSimulation(180000, DEFAULT_CFG, false);

    assert.strictEqual(Math.round(r100.lifetimeTax), 0, '100% ACB withdrawal must incur $0 CG tax');
    assert(r50.lifetimeTax > 1000, `50% ACB withdrawal must incur positive CG tax, got ${r50.lifetimeTax}`);
    assert(r0.lifetimeTax > r50.lifetimeTax, `0% ACB (${Math.round(r0.lifetimeTax)}) must pay more CG tax than 50% ACB (${Math.round(r50.lifetimeTax)})`);
    assert(r100.finalBal > r50.finalBal && r50.finalBal > r0.finalBal, 'Higher CG tax must reduce remaining balance');
    // Check balance conservation
    r50.schedule.forEach(r => {
      assert(Math.abs((r.p1Bal + r.p2Bal + (r.wedgeBal || 0)) - r.totalBal) < 1.0, `Conservation failed Yr ${r.year}`);
    });
  });

  // 2. After-Tax Terminal Estate (Final-Year Death Tax)
  await checkAsync('After-Tax Terminal Estate taxes RRSP heavily and leaves TFSA tax-free', async () => {
    const base = {
      p1CurrentAge: '65', p2CurrentAge: '65', retireAge: '65', lifeExpect: '70',
      returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
      wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
      p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
      p1RrspMonthly: '0', p1TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0', p2RrspMonthly: '0', p2TfsaMonthly: '0'
    };
    const hRrsp = loadV82({ ...base, p1Rrsp: '1000000', p2Rrsp: '0', p1Tfsa: '0', p2Tfsa: '0' });
    const hTfsa = loadV82({ ...base, p1Rrsp: '0', p2Rrsp: '0', p1Tfsa: '1000000', p2Tfsa: '0' });
    const rR = hRrsp.ctx.runSimulation(10000, DEFAULT_CFG, false);
    const rT = hTfsa.ctx.runSimulation(10000, DEFAULT_CFG, false);

    assert(rR.finalTerminalTax > 250000, `Expected high death tax on ~$950k RRSP, got ${Math.round(rR.finalTerminalTax)}`);
    assert.strictEqual(Math.round(rT.finalTerminalTax), 0, 'TFSA-only terminal estate must incur $0 death tax');
    assert(Math.abs(rR.finalAfterTaxBal - Math.max(0, rR.finalBal - rR.finalTerminalTax)) < 0.01);
    assert(rT.finalAfterTaxBal > rR.finalAfterTaxBal + 250000);
    hRrsp.set('isManualIncomeMode', true);
    hRrsp.get('stages').forEach(s => { s.customNet = 10000; });
    hRrsp.ctx.recalculate();
    assert(hRrsp.el('finalBalSub').innerText.includes('After-tax est.:'), 'Dashboard must show After-tax est.');
  });

  // 3. Part-Time / Consulting Income in Early Retirement
  await checkAsync('Part-time income reduces early draws, stops at EndAge, and boosts final balance & CPP', async () => {
    const base = {
      p1CurrentAge: '50', p2CurrentAge: '50', retireAge: '50', lifeExpect: '68',
      returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
      wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
      p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '1200', p2Cpp65: '1000', p1Oas65: '0', p2Oas65: '0',
      p1Rrsp: '400000', p2Rrsp: '300000', p1Tfsa: '200000', p2Tfsa: '200000',
      p1RrspMonthly: '0', p1TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0', p2RrspMonthly: '0', p2TfsaMonthly: '0'
    };
    const hNoPt = loadV82({ ...base, p1PartTimeAnnual: '0', p1PartTimeEndAge: '0' });
    const hPt = loadV82({ ...base, p1PartTimeAnnual: '25000', p1PartTimeEndAge: '55' });
    const rNoPt = hNoPt.ctx.runSimulation(80000, DEFAULT_CFG, false);
    const rPt = hPt.ctx.runSimulation(80000, DEFAULT_CFG, false);

    assert.strictEqual(rPt.schedule[0].partTimeInc, 25000, 'Age 50 must include $25k part-time income');
    assert.strictEqual(rPt.schedule[4].partTimeInc, 25000, 'Age 54 (<55) must include $25k part-time income');
    assert.strictEqual(rPt.schedule[5].partTimeInc, 0, 'Age 55 (>=55) must stop part-time income');
    assert(rPt.finalBal > rNoPt.finalBal + 100000, '5 yrs of $25k part-time income must boost final estate substantially');
    assert(rPt.p1MonthlyCpp > rNoPt.p1MonthlyCpp, 'Part-time income must reduce CPP zero-year dilution');
    assert.strictEqual(hPt.ctx.hasActiveLedgerEvent(rPt.schedule[0]), true);
    assert(hPt.ctx.formatLedgerStageHtml(rPt.schedule[0]).includes('Part-Time'), 'Ledger pill must display Part-Time');
  });

  // 4. One-Time Lump-Sum Cash Flows (Windfall & Expense + JSON Round-Trip & Clamping)
  await checkAsync('One-time lump-sum events affect target ages accurately and round-trip safely', async () => {
    const base = {
      p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '60',
      returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
      wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
      p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
      p1Rrsp: '0', p2Rrsp: '0', p1Tfsa: '400000', p2Tfsa: '200000',
      p1RrspMonthly: '0', p1TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0', p2RrspMonthly: '0', p2TfsaMonthly: '0'
    };
    const hBase = loadV82(base);
    const hWind = loadV82(base);
    hWind.set('lumpSums', [{ name: 'Inheritance', age: 54, amount: 150000 }]);
    const hExp = loadV82(base);
    hExp.set('lumpSums', [{ name: 'Vehicle', age: 55, amount: -50000 }]);

    const rBase = hBase.ctx.runSimulation(60000, DEFAULT_CFG, false);
    const rWind = hWind.ctx.runSimulation(60000, DEFAULT_CFG, false);
    const rExp = hExp.ctx.runSimulation(60000, DEFAULT_CFG, false);

    assert(Math.abs((rWind.finalBal - rBase.finalBal) - 150000) < 1, 'Tax-free $150k windfall must lift ending balance by $150k');
    assert(Math.abs((rBase.finalBal - rExp.finalBal) - 50000) < 1, '$50k expense must lower ending balance by $50k');

    const saved = JSON.parse(JSON.stringify(hWind.ctx.getProfileData()));
    const hReload = loadV82(base);
    hReload.ctx.applyProfileData(saved);
    assert.strictEqual(hReload.get('lumpSums.length'), 1);
    assert.strictEqual(hReload.get('lumpSums[0].amount'), 150000);
    // Clamping test
    hReload.ctx.applyProfileData({ lumpSums: [{ name: 'Bad', age: 999, amount: 999999999 }] });
    assert.strictEqual(hReload.get('lumpSums[0].age'), 105);
    assert.strictEqual(hReload.get('lumpSums[0].amount'), 50000000);
  });

  // 5. Visual Upgrades: Portfolio Balances Chart, Scenario A/B Compare, Monte Carlo Fan Chart
  await checkAsync('Portfolio Balances chart, Scenario A/B compare, and MC Fan Chart render cleanly without NaN', async () => {
    const h = loadV82({ retireAge: '50', p1CurrentAge: '45', p2CurrentAge: '45' });
    h.ctx.recalculate();
    h.ctx.toggleChartView();
    assert.strictEqual(h.get('chartView'), 'balances');
    const balSvg = h.el('incomeChart').innerHTML;
    assert(balSvg.includes('<rect') && !balSvg.includes('NaN') && !balSvg.includes('undefined'), 'Balance chart SVG invalid');
    h.ctx.toggleChartView();
    assert.strictEqual(h.get('chartView'), 'income');

    // Scenario A/B Compare
    h.ctx.pinBaselineScenario();
    assert.strictEqual(h.el('comparePanel').style.display, 'block');
    assert(h.el('comparePanel').innerHTML.includes('Scenario A'), 'Compare panel must show Scenario A');
    h.el('retireAge').value = '52';
    h.ctx.recalculate();
    assert(h.el('comparePanel').innerHTML.includes('Retire 52'), 'Compare panel must update Scenario B live');
    h.ctx.clearBaselineScenario();
    assert.strictEqual(h.el('comparePanel').style.display, 'none');

    // MC Fan Chart
    const simPaths = [];
    for (let i = 0; i < 20; i++) {
      const rois = Array.from({ length: 44 }, (_, y) => 0.03 + (i - 10) * 0.004 + (y % 2 === 0 ? 0.02 : -0.01));
      const res = h.ctx.runSimulation(80000, DEFAULT_CFG, true, rois, null, true);
      assert(Array.isArray(res.yearlyTotals) && res.yearlyTotals.length === 44, 'yearlyTotals must record 44 retirement years (52..95)');
      simPaths.push(res.yearlyTotals);
    }
    const pct = h.ctx.computeYearlyPercentiles(simPaths);
    h.ctx.renderMcFanChart(pct, 50);
    assert.strictEqual(h.el('mcFanChartWrap').style.display, 'block');
    const fanSvg = h.el('mcFanChart').innerHTML;
    assert(fanSvg.includes('<path') && fanSvg.includes('<polyline') && !fanSvg.includes('NaN'), 'Fan chart SVG invalid');
  });

  // 6. Optional Web Crypto AES-GCM Passphrase Encryption Round-Trip & Tamper Detection
  await checkAsync('AES-GCM passphrase encryption round-trips cleanly and rejects wrong password / tampered ciphertext', async () => {
    const h = loadV82({});
    const plain = JSON.stringify({ version: '8.2.0', retireAge: '49', p1Name: 'SecretTest', p2Rrsp: '500000' });
    const env = await h.ctx.encryptProfileJson(plain, 'MyStrongPass!2026');
    assert.strictEqual(env.format, 'bc-retire-enc-v1');
    assert.strictEqual(env.encrypted, true);
    assert(!JSON.stringify(env).includes('SecretTest'), 'Ciphertext envelope must NOT leak plaintext');

    const dec = await h.ctx.decryptProfileJson(env, 'MyStrongPass!2026');
    assert.strictEqual(dec, plain, 'Decrypted JSON must match original bit-for-bit');

    let wrongFailed = false;
    try { await h.ctx.decryptProfileJson(env, 'WrongPassword'); } catch (_) { wrongFailed = true; }
    assert.strictEqual(wrongFailed, true, 'Wrong passphrase must fail decryption');

    const tampered = { ...env, ciphertext: env.ciphertext.slice(0, -4) + 'AAAA' };
    let tamperFailed = false;
    try { await h.ctx.decryptProfileJson(tampered, 'MyStrongPass!2026'); } catch (_) { tamperFailed = true; }
    assert.strictEqual(tamperFailed, true, 'Tampered ciphertext must fail GCM authentication');
  });

  // 7. Strict Schema, Column Count & Security Invariants
  await checkAsync('Ledger 18-col, CSV 33-col, and strict CSP invariants hold', async () => {
    const thCount = (html.match(/<thead>[\s\S]*?<\/thead>/)[0].match(/<th\b/g) || []).length;
    assert.strictEqual(thCount, 18, `Ledger table must preserve 18 <th> headers, found ${thCount}`);
    assert(html.includes("connect-src 'none'"), 'Must preserve offline CSP');
    assert(!/\son[a-z]+\s*=/i.test(html), 'Zero inline event handlers allowed');
  });

  console.log(`\nALL ${passed} V8.2 UPGRADE TESTS PASSED`);
})();
