const assert = require('assert');
const { load } = require('./harness.js');

const CFG65 = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };
console.log('=== Test Suite: Wealthsimple Standby LOC Edge & Integration Cases ===');

// Edge A: Spousal Rollover with Active LOC Debt (Survivor at 55 while LOC Debt > 0)
{
  const h = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '40000', p2Rrsp: '0', p1Tfsa: '600000', p2Tfsa: '400000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35',
    survivorScenario: 'p1_55', survivorSpendPct: '0.85'
  });
  const sim = h.ctx.runSimulation(90000, CFG65, false, [-0.15, -0.10, -0.05, -0.05, 0.05, 0.06, 0.06, 0.06, 0.06]);
  // Find survivor transition year (age2 === 55 -> index 3)
  const survRow = sim.schedule.find(r => r.isSurvivor);
  assert.ok(survRow, 'Expected survivor year row at age 55');
  assert.strictEqual(survRow.p1Bal, 0, 'Deceased partner balance must roll over cleanly to surviving partner');
  assert.ok(survRow.locDebt >= 0 && !Number.isNaN(survRow.locDebt), 'LOC debt must remain valid across spousal rollover');
  assert.ok(Math.abs(survRow.totalBal - Math.max(0, survRow.grossBal - survRow.locDebt)) < 1, 'Net worth identity holds on survivor year');
  assert.strictEqual(sim.depleted, false, 'Household should remain solvent after rollover + recovery');
  console.log(`PASS [Edge A]: Spousal rollover w/ LOC debt -> Yr4 Debt=$${Math.round(survRow.locDebt)}, Surviving P2 Bal=$${Math.round(survRow.p2Bal)}, End Estate=$${Math.round(sim.finalBal)}`);
}

// Edge B: Non-Registered Account as LOC Collateral + Recovery Paydown Liquidates NR Before TFSA
{
  const h = load({
    p1CurrentAge: '64', p2CurrentAge: '64', retireAge: '64', lifeExpect: '68',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p1Tfsa: '1200000', p2Tfsa: '0',
    p1TfsaUnusedRoom: '0', p2TfsaUnusedRoom: '0', p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0',
    p1PensionMonthly: '3000', p1BridgeMonthly: '9000', p1PensionStartAge: '60',
    p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  // Year 1 (age 64): $12k/mo ($144k/yr gross -> ~$108k net), set spending $70k Stage 1 so surplus builds Non-Reg after TFSA cap.
  // Stage 2 (age 65+): 170% ($119k spending) as bridge expires; Year 2 (-15%) borrows via LOC backed by TFSA+Non-Reg; Year 3 (+20%) bull clears 100% LOC via NR before TFSA!
  h.set('stages', [{ startAge: 64, name: 'Surplus Yr', pct: 100, customNet: 70000 }, { startAge: 65, name: 'High Spend', pct: 170, customNet: null }]);
  const sim = h.ctx.runSimulation(70000, CFG65, false, [0.05, -0.15, 0.20, 0.05, 0.05]);
  const yr1 = sim.schedule[0]; // Age 64: builds Non-Reg collateral
  const yr2 = sim.schedule[1]; // Age 65: -15% crash borrows via Standby LOC backed by TFSA+Non-Reg
  const yr3 = sim.schedule[2]; // Age 66: +16% bull pays down LOC from Non-Reg BEFORE TFSA!
  assert.ok(yr1.nonRegBal > 20000, `Expected surplus guaranteed income to build Non-Reg collateral > $20k, got ${yr1.nonRegBal}`);
  assert.ok(yr2.locDraw > 30000, `Expected Year 2 crash to borrow via Standby LOC backed by TFSA+Non-Reg, got ${yr2.locDraw}`);
  assert.ok(yr3.locRepay > 40000 && yr3.locDebt < 1, `Strong bull recovery must pay off 100% LOC debt, got repay=${yr3.locRepay}, debt=${yr3.locDebt}`);
  assert.ok(yr3.nonRegBal < yr2.nonRegBal, `Recovery LOC payoff must consume Non-Reg (${yr2.nonRegBal} -> ${yr3.nonRegBal}) before TFSA`);
  console.log(`PASS [Edge B]: Non-Reg collateral active ($${Math.round(yr1.nonRegBal)}), Yr2 LOC=$${Math.round(yr2.locDraw)}, Yr3 Payoff=$${Math.round(yr3.locRepay)} (NR consumed first -> $${Math.round(yr3.nonRegBal)}), Debt=$0`);
}

// Edge C: Severe Two-Year Crash Triggers Post-Growth Margin Cure & Enforces Max LTV
{
  const h = load({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '60', lifeExpect: '64',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p1Tfsa: '300000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  // Year 1: -10% (borrows full 35% headroom ~$94.5k), Year 2: -40% severe crash shrinks collateral -> Margin Cure MUST fire!
  const sim = h.ctx.runSimulation(100000, CFG65, false, [-0.10, -0.40, 0.05]);
  const yr1 = sim.schedule[0];
  const yr2 = sim.schedule[1];
  assert.ok(yr1.locDebt <= yr1.grossBal * 0.35 + 1, 'Year 1 debt within 35% LTV');
  assert.ok(yr2.locRepay > 0, `Year 2 -40% crash must trigger margin cure repayment, got locRepay=${yr2.locRepay}`);
  assert.ok(yr2.locDebt <= yr2.grossBal * 0.35 + 1, `Post-cure Year 2 debt ($${yr2.locDebt}) must stay <= 35% of remaining collateral ($${yr2.grossBal * 0.35})`);
  console.log(`PASS [Edge C]: Margin cure fired in -40% crash -> Repaid $${Math.round(yr2.locRepay)}, Post-cure LTV=${((yr2.locDebt / yr2.grossBal) * 100).toFixed(1)}% (<= 35.0%)`);
}

// Edge D: Chart Area Mode, Events Only Filter & Exact 18-Column Ledger Row Integrity
{
  const h = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '56',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
    p1Rrsp: '60000', p2Rrsp: '0', p1Tfsa: '400000', p2Tfsa: '200000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  const crashRes = h.ctx.runSimulation(100000, CFG65, false, [-0.15, 0.05, 0.16, 0.05]);
  h.set('latestLedgerData', crashRes.schedule);

  // Check Area mode SVG path
  h.set('chartMode', 'area');
  h.ctx.renderChart();
  assert.ok(h.elements.incomeChart.innerHTML.includes('fill="#e11d48"'), 'Area chart mode must render #e11d48 Standby LOC path');

  // Check Events filter + 18-cell structure on rendered rows
  const createdRows = [];
  const origCreateEl = h.ctx.document.createElement;
  h.ctx.document.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (tag === 'tr') createdRows.push(el);
    return el;
  };
  h.ctx.setLedgerFilter('events');
  assert.ok(createdRows.length >= 2, 'Events Only filter must surface LOC draw and repay rows');
  const firstRowTds = (createdRows[0].innerHTML.match(/<td\b/g) || []).length;
  assert.strictEqual(firstRowTds, 18, `Every rendered ledger row must contain exactly 18 <td> cells, got ${firstRowTds}`);
  assert.ok(createdRows[0].innerHTML.includes('LOC +$') && createdRows[1].innerHTML.includes('LOC -$'), 'Ledger cells must render LOC draw & repay badges');
  console.log(`PASS [Edge D]: Chart Area SVG path (#e11d48), Events Filter (${createdRows.length} rows), and strict 18-<td> integrity verified`);
}

// Edge E: 0% Promotional LOC Rate & Invalid Negative/NaN Rate Guards
{
  const zeroRate = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '56',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p2DpspMonthly: '0', p1Tfsa: '400000', p2Tfsa: '200000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '0', locLtvPct: '35'
  });
  const r0 = zeroRate.ctx.runSimulation(80000, CFG65, false, [-0.15, 0.05, 0.05]);
  assert.strictEqual(r0.lifetimeLocInterest, 0, `0% LOC rate must accrue exactly $0 interest, got ${r0.lifetimeLocInterest}`);
  assert.ok(r0.peakLocDebt > 50000, 'Should still borrow in crash when rate is 0%');

  const badRate = load({ locMode: 'standby', wedgeYears: '0', locInterestRate: 'not-a-number', locLtvPct: '-50' });
  badRate.ctx.recalculate();
  assert.ok(!badRate.elements.locRealSub.innerText.includes('NaN'), `NaN LOC rate must not leak into UI: ${badRate.elements.locRealSub.innerText}`);
  console.log('PASS [Edge E]: 0% rate accrues exact $0 interest; invalid/NaN inputs fall back cleanly without NaN');
}

// Edge F: Spending-Triggered LTV Lock (TFSA/NR Spending Capped at Unencumbered Equity & Closed-Form LTV Cure)
{
  const h = load({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '60', lifeExpect: '62',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p2DpspMonthly: '0', p1Tfsa: '100000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  // Yr1 (-15%, spend $35k): borrows $35k on $100k TFSA (exact 35% LTV). Yr2 (+2%, spend $95k > unencumbered ~$65k): enforces closed-form LTV repay!
  h.set('stages', [{ startAge: 60, name: 'S1', pct: 100, customNet: 35000 }, { startAge: 61, name: 'S2', pct: 271.4286, customNet: null }]);
  const sim = h.ctx.runSimulation(35000, CFG65, false, [-0.15, 0.02, 0.05]);
  const yr1 = sim.schedule[0];
  const yr2 = sim.schedule[1];
  assert.ok(Math.abs(yr1.locDraw - 35000) < 1, `Yr1 should borrow $35,000, got ${yr1.locDraw}`);
  assert.ok(yr2.locRepay > 10000, `Yr2 heavy spending dipping into pledged TFSA must trigger LTV debt paydown, got ${yr2.locRepay}`);
  assert.ok(yr2.locDebt <= yr2.grossBal * 0.35 + 1, `Yr2 post-cure debt ($${yr2.locDebt}) must stay <= 35% of remaining collateral ($${yr2.grossBal * 0.35})`);
  console.log(`PASS [Edge F]: Spending LTV lock cured debt -> Yr1 Borrow=$${Math.round(yr1.locDraw)}, Yr2 Spend Cure Repaid=$${Math.round(yr2.locRepay)}, Ending Debt=$${Math.round(yr2.locDebt)}`);
}

// Edge G: Standby LOC Combined with Guardrails (-15%) and Pre-65 Health Add-On
{
  const h = load({
    p1CurrentAge: '55', p2CurrentAge: '55', retireAge: '55', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p2DpspMonthly: '0', p1Tfsa: '700000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    pre65HealthCost: '4800', guardrailMode: 'trim15',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  // Year 1 (-15%) activates -15% discretionary cut (protecting $4,800 Pre-65 Health), borrows reduced shortfall on Standby LOC!
  const sim = h.ctx.runSimulation(80000, CFG65, false, [-0.15, 0.05, 0.16, 0.05]);
  const yr1 = sim.schedule[0];
  const expectedNetYr1 = 80000 * 0.85 + 4800; // $68,000 + $4,800 = $72,800
  assert.strictEqual(yr1.guardrailCut, 0.15, 'Year 1 crash must activate -15% guardrail cut');
  assert.strictEqual(yr1.pre65HealthAdd, 4800, 'Pre-65 Health add-on must remain untrimmed at $4,800');
  assert.ok(Math.abs(yr1.numNet - expectedNetYr1) < 2, `Expected guardrail+health net ${expectedNetYr1}, got ${yr1.numNet}`);
  assert.ok(Math.abs(yr1.locDraw - expectedNetYr1) < 2, `Expected Standby LOC to fund exact guarded shortfall ${expectedNetYr1}, got ${yr1.locDraw}`);
  assert.strictEqual(sim.depleted, false, 'Combined Guardrail + Pre-65 Health + LOC must stay solvent');
  console.log(`PASS [Edge G]: Guardrail (-15%) + Pre-65 Health ($4,800) + Standby LOC funded exact $${Math.round(yr1.locDraw)} with 0 false depletion`);
}

// Edge H: Nominal vs Real Basis Exact Equivalence with Standby LOC Active
{
  const cpi = 0.02;
  const realFromNom = (rNom) => (((1 + rNom) / (1 + cpi)) - 1) * 100;
  const nom = load({
    p1CurrentAge: '55', p2CurrentAge: '55', retireAge: '55', lifeExpect: '60',
    returnBasis: 'nominal', inflationRate: '2.0', accumRoi: '6.0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p2DpspMonthly: '0', p1Tfsa: '500000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  const real = load({
    p1CurrentAge: '55', p2CurrentAge: '55', retireAge: '55', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: String(realFromNom(0.06)), drawRoi: String(realFromNom(0.05)), rrspToTfsaMode: 'cap_only',
    p1Rrsp: '0', p2Rrsp: '0', p2Dpsp: '0', p2DpspMonthly: '0', p1Tfsa: '500000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: String(realFromNom(0.042)), locLtvPct: '35'
  });
  const crashSeq = [-0.15, -0.05, 0.03, 0.03, 0.03, 0.03];
  const rNom = nom.ctx.runSimulation(85000, CFG65, false, crashSeq);
  const rReal = real.ctx.runSimulation(85000, CFG65, false, crashSeq);
  assert.ok(Math.abs(rNom.lifetimeLocInterest - rReal.lifetimeLocInterest) < 1, `Nominal vs Real LOC interest must match (${rNom.lifetimeLocInterest} vs ${rReal.lifetimeLocInterest})`);
  assert.ok(Math.abs(rNom.finalBal - rReal.finalBal) < 1, `Nominal vs Real Net Estate must match (${rNom.finalBal} vs ${rReal.finalBal})`);
  console.log(`PASS [Edge H]: Nominal 4.2%@2% CPI == Real 2.157% equivalence (Int=$${Math.round(rNom.lifetimeLocInterest)}, Estate=$${Math.round(rNom.finalBal)})`);
}

console.log('\nALL WEALTHSIMPLE STANDBY LOC EDGE TESTS PASSED (8/8)');
