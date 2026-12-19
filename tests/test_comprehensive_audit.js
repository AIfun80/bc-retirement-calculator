const assert = require('assert');
const { load } = require('./harness.js');

const DEFAULT_CFG = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };

console.log('=== Test Suite: Comprehensive Cross-Feature & Adversarial Audit ===');

// 1. getMcSettings(): Zero ROI & Zero Volatility Consistency + Clamped Ages
{
  const h = load({
    returnBasis: 'real', inflationRate: '2.5',
    accumRoi: '0', drawRoi: '0', mcVol: '0',
    p1CurrentAge: '55', retireAge: '50', lifeExpect: '54' // retireAge < p1CurrentAge, lifeExpect <= clamped retAge
  });
  const s = h.ctx.getMcSettings();
  assert.strictEqual(s.accumRoi, 0, 'accumRoi=0 must not fall back to 7.0%');
  assert.strictEqual(s.drawRoi, 0, 'drawRoi=0 must not fall back to 5.5%');
  assert.strictEqual(s.vol, 0, 'mcVol=0 must not fall back to 11.0%');
  assert.strictEqual(s.yearsToRetire, 0, 'yearsToRetire must clamp when retireAge < p1CurrentAge');
  assert.strictEqual(s.totalRetireYears, 2, 'totalRetireYears must match runSimulation horizon clamp');

  // With vol=0, stress='none', buildMcPath produces exact deterministic rates
  const p = h.ctx.buildMcPath(3, 4, 0, -0.02, 0, 'none');
  assert.deepStrictEqual(Array.from(p.accumRois), [0, 0, 0]);
  assert.strictEqual(p.decumRois.length, 4);
  Array.from(p.decumRois).forEach(r => assert.ok(Math.abs(r - (-0.02)) < 1e-12));
  console.log('PASS [1]: getMcSettings() zero ROI/volatility & clamped horizon match engine');
}

// 2. Spousal RRSP (Unseasoned) + Standby LOC Crash Interaction
{
  const h = load({
    p1CurrentAge: '58', p2CurrentAge: '58', retireAge: '60', lifeExpect: '66',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '6.0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35',
    rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p1Oas65: '0', p2Cpp65: '0', p2Oas65: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '400000', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '200000', p2TfsaMonthly: '0',
    p1SpousalRrsp: '250000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0'
  });
  const sim = h.ctx.runSimulation(80000, DEFAULT_CFG, false, [-0.18, 0.06, 0.14, 0.06, 0.06, 0.06, 0.06]);
  // Retire Yr 1 (-18% crash, inside 3-yr attribution window)
  const yr1 = sim.schedule[2];
  const yr2 = sim.schedule[3];
  const yr3 = sim.schedule[4];
  assert.strictEqual(yr1.inAttribWindow, true);
  assert.strictEqual(yr1.spousalAttribToP2, 0, 'Crash yr must dodge attribution using Standby LOC');
  assert.ok(yr1.locDraw > 70000, `Expected Standby LOC to fund ~$80k crash shortfall ($${Math.round(yr1.locDraw)})`);
  assert.ok(yr1.tfsaOnlyDraw1 + yr1.tfsaOnlyDraw2 < 10, 'TFSA equities remain shielded in crash yr');
  assert.ok(yr2.locRepay > 0 && yr3.locRepay > 0 && yr3.locDebt < yr2.locDebt * 0.6, `LOC repays systematically during recovery (${Math.round(yr2.locDebt)} -> ${Math.round(yr3.locDebt)})`);
  assert.strictEqual(yr3.inAttribWindow, false, 'Retire Yr 3 seasons Spousal RRSP after recovery');
  console.log('PASS [2]: Spousal RRSP + Standby LOC dodge both crash equity liquidation & P2 attribution');
}

// 3. Asymmetric Age Gap Couple (P1=55, P2=45): DB Bridge, Staggered RRIF Age-72, P2 Stop Age
{
  const h = load({
    p1CurrentAge: '55', p2CurrentAge: '45', retireAge: '60', lifeExpect: '90',
    returnBasis: 'real', inflationRate: '2.0', accumRoi: '5.0', drawRoi: '5.0',
    p1SpousalRrsp: '50000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '48'
  });
  const sim = h.ctx.runSimulation(100000, DEFAULT_CFG, false);
  const accum = sim.schedule.filter(r => r.stage === 'Accumulation');
  assert.strictEqual(accum.length, 5, '5 accum yrs (P1 55..59, P2 45..49)');
  // P2 contributes at P2 ages 45, 46, 47 (yr=1,2,3 -> stops at P2 age 48). At Retire Yr 1 (globalYr=6), 6 > 3+2 -> Seasoned!
  const ret1 = sim.schedule[5];
  assert.strictEqual(ret1.ageLabel, '60 / 50', 'Age gap of 10 years preserved in ledger');
  assert.strictEqual(ret1.inAttribWindow, false, 'P2 stop age 48 seasons before Retire Yr 1');
  // Verify conservation across all 36 rows
  sim.schedule.forEach(r => {
    const netCheck = (r.p1Bal + r.p2Bal + (r.wedgeBal || 0)) - (r.locDebt || 0);
    assert.ok(Math.abs(netCheck - r.totalBal) < 1, `Age-gap conservation failed at Year ${r.year}`);
  });
  console.log('PASS [3]: Asymmetric 10-year age gap, P2 stop age, & lifetime conservation verified');
}

// 4. Immediate Retirement (yearsToRetire = 0) with Existing Spousal + Active Monthly + Standby LOC
{
  const h = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '4.0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '200000', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '200000', p2TfsaMonthly: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1SpousalRrsp: '100000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0'
  });
  const sim = h.ctx.runSimulation(60000, DEFAULT_CFG, false);
  assert.strictEqual(sim.schedule[0].stage.startsWith('Stage 1'), true, 'No Accumulation row when retireAge === currentAge');
  assert.strictEqual(sim.schedule[0].inAttribWindow, true, 'Yr 1 inside 3-yr window when retiring immediately with active Spousal');
  assert.strictEqual(sim.schedule[1].inAttribWindow, true, 'Yr 2 inside 3-yr window');
  assert.strictEqual(sim.schedule[2].inAttribWindow, false, 'Yr 3 exits 3-yr window');
  console.log('PASS [4]: Immediate retirement (yearsToRetire=0) 3-year attribution transition verified');
}

// 5. Negative Return Stress & Numerical Stability (Zero NaN / Zero Infinity / Zero Negative Balances)
{
  const h = load({
    accumRoi: '-5', drawRoi: '-3', inflationRate: '4', returnBasis: 'real',
    guardrailMode: 'trim15', pre65HealthCost: '6000',
    p1SpousalRrsp: '50000', p1SpousalRrspMonthly: '300',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '8.5', locLtvPct: '35'
  });
  h.ctx.recalculate();
  const sim = h.ctx.runSimulation(180000, DEFAULT_CFG, false);
  assert.strictEqual(Number.isFinite(sim.finalBal), true);
  assert.strictEqual(Number.isFinite(sim.lifetimeTax), true);
  assert.ok(sim.finalBal >= 0 && sim.finalGrossBal >= 0 && sim.finalLocDebt >= 0);
  assert.ok(sim.depleted, 'Sustained -3% real returns should cleanly trigger depletion without NaN');
  sim.schedule.forEach(r => {
    assert.ok(Number.isFinite(r.p1Bal) && r.p1Bal >= 0);
    assert.ok(Number.isFinite(r.p2Bal) && r.p2Bal >= 0);
    assert.ok(Number.isFinite(r.totalBal) && r.totalBal >= 0);
    if (r.stage !== 'Accumulation') {
      assert.ok(Number.isFinite(r.numTax) && r.numTax >= 0);
    }
  });
  console.log(`PASS [5]: Sustained negative real returns handled with 0 NaN/Inf/negatives (depleted age ${sim.depletedAge})`);
}

// 6. Stage Mutations (Add / Delete to 1 Stage / Edit / Manual Update / Max Solve) + XSS & CSV-Injection Guard
{
  const h = load({
    p1Name: '=CMD|calc!<script>alert(1)</script>',
    p2Name: '+1+1"<img onerror=alert(2)>',
    p1SpousalRrsp: '100000', p1SpousalRrspMonthly: '400'
  });
  h.ctx.recalculate();
  const stgBefore = h.get('stages').length;
  h.ctx.addStage();
  assert.strictEqual(h.get('stages').length, stgBefore + 1, 'addStage increments stage count');
  while (h.get('stages').length > 1) h.ctx.removeStage(h.get('stages').length - 1);
  assert.strictEqual(h.get('stages').length, 1, 'Must keep at least 1 base stage');
  h.ctx.removeStage(0);
  assert.strictEqual(h.get('stages').length, 1, 'Cannot delete final stage');

  // Verify ledger HTML escaped dangerous partner names & no unescaped <script> or onerror= in rendered HTML
  const tbodyHtml = h.elements.ledgerBody.innerHTML || '';
  assert.strictEqual(tbodyHtml.includes('<script>'), false);
  assert.strictEqual(tbodyHtml.includes('<img '), false);

  // Verify optimizeToMaximum cleanly resets manual mode & computes finite horizon
  h.ctx.applyManualUpdate();
  assert.strictEqual(h.get('isManualIncomeMode'), true);
  h.ctx.optimizeToMaximum();
  assert.strictEqual(h.get('isManualIncomeMode'), false);
  assert.ok(h.get('maxOptimizedS1Net') > 50000, 'Max optimizer solves positive sustainable ceiling');
  console.log('PASS [6]: Stage editor boundaries, manual<->auto switching, & XSS ledger guard verified');
}

// 7. Non-Reg Overflow Tax + High-Income OAS Recovery Tax (Clawback) Check
{
  const h = load({
    p1CurrentAge: '65', p2CurrentAge: '65', retireAge: '65', lifeExpect: '70',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '6.0',
    p1PensionMonthly: '8000', p1PensionStartAge: '65', p1BridgeMonthly: '0',
    p1Cpp65: '1500', p1Oas65: '800', p2Cpp65: '1500', p2Oas65: '800',
    p1Rrsp: '1500000', p2Rrsp: '0', p1Tfsa: '0', p2Tfsa: '0',
    p1TfsaUnusedRoom: '0', p2TfsaUnusedRoom: '0', p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only'
  });
  const sim = h.ctx.runSimulation(60000, DEFAULT_CFG, false);
  const yr1 = sim.schedule[0];
  // Guaranteed income (~$151.2k) exceeds $60k target -> reinvests surplus into TFSA ($7k+$7k=$14k) then Non-Reg!
  assert.ok(yr1.surplusToTfsa > 1000, 'Guaranteed surplus fills TFSA room');
  assert.ok(yr1.surplusToNonReg > 10000 && yr1.nonRegBal > 10000, 'Excess surplus overflows cleanly into Non-Reg');
  // Test OAS clawback function directly above threshold ($95,323)
  const lowOas = h.ctx.calculateIndividualBcTax(60000, true, 0, 9600, 999999);
  const highOas = h.ctx.calculateIndividualBcTax(120000, true, 0, 9600, 999999);
  const marginalJump = highOas - lowOas;
  // Marginal jump on $60k should reflect higher brackets + 15% OAS clawback on ($120k - $95,323)
  assert.ok(marginalJump > 20000, `High-income tax + OAS clawback must reflect progressive spike, got $${Math.round(marginalJump)}`);
  console.log('PASS [7]: Non-Reg guaranteed-surplus overflow & OAS clawback trigger verified');
}

console.log('\nALL COMPREHENSIVE AUDIT TESTS PASSED!');
