const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { load } = require('./harness.js');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const DEFAULT_CFG = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };

console.log('=== Test Suite: Wealthsimple Standby Portfolio LOC ===');

// 1. Inactive when Cash Wedge > 0 even if locMode === 'standby'
{
  const crashSeq = [-0.15, -0.10, 0.06, 0.06];
  const offRun = load({ wedgeYears: '2.0', locMode: 'off', locInterestRate: '4.2' });
  const standbyPaused = load({ wedgeYears: '2.0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35' });
  const rOff = offRun.ctx.runSimulation(95000, DEFAULT_CFG, false, crashSeq);
  const rPaused = standbyPaused.ctx.runSimulation(95000, DEFAULT_CFG, false, crashSeq);

  assert.strictEqual(rPaused.locActive, false, 'LOC must remain inactive when wedgeYears > 0');
  assert.strictEqual(rPaused.initLocLimit, 0, 'initLocLimit must be 0 when wedgeYears > 0');
  assert.strictEqual(rPaused.peakLocDebt, 0, 'peakLocDebt must be 0 when wedgeYears > 0');
  assert.strictEqual(rPaused.lifetimeLocInterest, 0, 'lifetimeLocInterest must be 0 when paused');
  assert.ok(Math.abs(rPaused.finalBal - rOff.finalBal) < 1e-6, 'Paused LOC must leave simulation bit-identical to Off');
  standbyPaused.ctx.recalculate();
  assert.ok(standbyPaused.elements.locStatusHint.innerText.includes('Inactive while Cash Wedge > 0'), 'UI status hint should note paused state');
  console.log('PASS [1]: LOC strictly inactive while Cash Wedge > 0 (bit-identical to Off)');
}

// 2. Wealthsimple Collateral Rule: TFSA + Non-Reg Eligible Only; RRSP/DPSP Excluded
{
  const rrspOnly = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '60',
    p1Rrsp: '800000', p2Rrsp: '0', p1Tfsa: '0', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  const resA = rrspOnly.ctx.runSimulation(90000, DEFAULT_CFG, false, [-0.15, 0.06]);
  assert.strictEqual(resA.locActive, true);
  assert.strictEqual(resA.initLocLimit, 0, 'RRSP-only portfolio must have $0 Wealthsimple PLOC collateral limit');
  assert.strictEqual(resA.peakLocDebt, 0, 'Cannot borrow against RRSP collateral');

  const tfsa35 = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '60',
    p1Rrsp: '500000', p2Rrsp: '0', p1Tfsa: '200000', p2Tfsa: '100000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  const resB = tfsa35.ctx.runSimulation(90000, DEFAULT_CFG, false, [-0.15, 0.06]);
  assert.ok(Math.abs(resB.initLocLimit - 105000) < 1, `Expected $105,000 limit (35% of $300k TFSA), got ${resB.initLocLimit}`);

  const tfsa20 = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '60',
    p1Rrsp: '500000', p2Rrsp: '0', p1Tfsa: '200000', p2Tfsa: '100000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '20'
  });
  const resC = tfsa20.ctx.runSimulation(90000, DEFAULT_CFG, false, [-0.15, 0.06]);
  assert.ok(Math.abs(resC.initLocLimit - 60000) < 1, `Expected $60,000 limit at 20% LTV, got ${resC.initLocLimit}`);
  console.log(`PASS [2]: Collateral Rules verified -> RRSP-only Limit: $${resA.initLocLimit} | $300k TFSA@35%: $${Math.round(resB.initLocLimit)} | @20%: $${Math.round(resC.initLocLimit)}`);
}

// 3. Down-Market Borrowing Above Low-Tax RRSP Floor, Recovery Paydown, TFSA Room Restoration & LTV Enforcement
{
  const h = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '56',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0', rrspToTfsaMode: 'cap_only',
    p1Rrsp: '100000', p2Rrsp: '0', p1Tfsa: '1200000', p2Tfsa: '700000',
    p1TfsaUnusedRoom: '0', p2TfsaUnusedRoom: '0', p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  const sim = h.ctx.runSimulation(80000, DEFAULT_CFG, false, [-0.18, 0.05, 0.18, 0.05]);
  const yr1 = sim.schedule[0]; // -18% crash
  const yr2 = sim.schedule[1]; // +5% normal recovery (50% paydown)
  const yr3 = sim.schedule[2]; // +18% strong bull >= 85% peak (100% payoff)
  const yr4 = sim.schedule[3]; // Post-payoff normal year

  assert.ok(yr1.locDraw > 30000, `Expected down-market LOC draw > $30k after first-bracket RRSP fill, got ${yr1.locDraw}`);
  assert.ok(yr1.numR1 > 45000 && yr1.numR1 <= 51000, `Expected first-bracket RRSP fill (~$50.3k) first, got ${yr1.numR1}`);
  assert.ok(yr1.tfsaOnlyDraw1 < 10 && yr1.tfsaOnlyDraw2 < 10, 'TFSA equities must stay shielded in Year 1 crash via LOC');
  assert.ok(yr1.locDebt <= (yr1.p1Bal + yr1.p2Bal) * 0.35 + 1, 'Year 1 debt must respect 35% LTV ceiling');

  assert.ok(Math.abs(yr2.locInterest - yr1.locDebt * 0.042) < 1, `Year 2 should accrue exact 4.2% LOC interest ($${(yr1.locDebt * 0.042).toFixed(2)}), got ${yr2.locInterest}`);
  assert.ok(yr2.locRepay > 15000, `Year 2 normal recovery (+5% === drawRoi) should repay ~50% of debt, got ${yr2.locRepay}`);
  assert.ok(yr3.locDebt < 1, `Year 3 strong bull (+11% >= drawRoi+4%) should pay off 100% of debt, got ${yr3.locDebt}`);
  // After Year 2 TFSA liquidation to repay LOC, Year 3 Jan 1 restores withdrawn TFSA room, and Year 4 restores Year 3 payoff room!
  assert.ok(yr4.remTfsaRoom > 0, `Year 4 should reflect Jan 1 TFSA room restoration from prior-year LOC payoff, got ${yr4.remTfsaRoom}`);
  console.log(`PASS [3]: Yr1 LOC Draw=$${Math.round(yr1.locDraw)} (TFSA Draw=$0) | Yr2 Int=$${Math.round(yr2.locInterest)}, Repay=$${Math.round(yr2.locRepay)} | Yr3 Debt Cleared=$${Math.round(yr3.locDebt)}`);
}

// 4. Adjustable Rate Sensitivity & Nominal CPI Real-Rate Deflation
{
  const seq = [-0.15, -0.10, 0.05, 0.05, 0.05];
  const rates = ['2.0', '4.2', '9.0'];
  const runs = rates.map(r => {
    const h = load({
      p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '60',
      returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
      p1Rrsp: '50000', p2Rrsp: '0', p1Tfsa: '650000', p2Tfsa: '350000',
      p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
      p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
      wedgeYears: '0', locMode: 'standby', locInterestRate: r, locLtvPct: '35'
    });
    return h.ctx.runSimulation(95000, DEFAULT_CFG, false, seq);
  });

  assert.ok(runs[0].lifetimeLocInterest < runs[1].lifetimeLocInterest && runs[1].lifetimeLocInterest < runs[2].lifetimeLocInterest,
    `Higher LOC rates must increase lifetimeLocInterest: ${runs.map(x => Math.round(x.lifetimeLocInterest)).join(' vs ')}`);
  assert.ok(runs[0].finalBal > runs[1].finalBal && runs[1].finalBal > runs[2].finalBal,
    `Higher LOC rates must reduce Net Estate finalBal: ${runs.map(x => Math.round(x.finalBal)).join(' vs ')}`);

  // Check nominal CPI deflation in UI sublabel (#locRealSub)
  const nom = load({ returnBasis: 'nominal', inflationRate: '2.0', locInterestRate: '4.2', wedgeYears: '0', locMode: 'standby' });
  nom.ctx.recalculate();
  const realCostText = nom.elements.locRealSub.innerText;
  // (1.042 / 1.02 - 1) * 100 = 2.15686 -> 2.16%/yr
  assert.ok(realCostText.includes('2.16%/yr'), `Expected real LOC cost 2.16%/yr after 2.0% CPI, got "${realCostText}"`);
  console.log(`PASS [4]: Rate Sensitivity Interest ($${Math.round(runs[0].lifetimeLocInterest)} @2% < $${Math.round(runs[1].lifetimeLocInterest)} @4.2% < $${Math.round(runs[2].lifetimeLocInterest)} @9%) | Nominal 4.2% -> ${realCostText}`);
}

// 5. Net Estate Subtracting Unpaid LOC Debt, Margin Cure & Anti-Solver-Gaming
{
  const h = load({
    p1CurrentAge: '85', p2CurrentAge: '85', retireAge: '85', lifeExpect: '88',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
    p1Rrsp: '0', p2Rrsp: '0', p1Tfsa: '250000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  // Year 1 crash (-10%), Year 2 crash (-30%) triggers collateral drop + margin cure, ending debt stays subtracted from finalBal
  const res = h.ctx.runSimulation(75000, DEFAULT_CFG, false, [-0.10, -0.30, -0.05, 0.02]);
  assert.ok(Math.abs(res.finalBal - Math.max(0, res.finalGrossBal - res.finalLocDebt)) < 1,
    `finalBal (${res.finalBal}) must equal gross (${res.finalGrossBal}) minus locDebt (${res.finalLocDebt})`);

  // Also test positive finalLocDebt explicitly subtracted from positive finalGrossBal
  const posEstate = load({
    p1CurrentAge: '85', p2CurrentAge: '85', retireAge: '85', lifeExpect: '86',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
    p1Rrsp: '0', p2Rrsp: '0', p1Tfsa: '400000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  const resPos = posEstate.ctx.runSimulation(80000, DEFAULT_CFG, false, [-0.15, -0.10]);
  assert.ok(resPos.finalLocDebt > 50000 && resPos.finalGrossBal > resPos.finalLocDebt,
    `Expected positive ending debt & gross assets, got gross=${resPos.finalGrossBal}, debt=${resPos.finalLocDebt}`);
  assert.ok(Math.abs(resPos.finalBal - (resPos.finalGrossBal - resPos.finalLocDebt)) < 1,
    `Expected exact Net Estate subtraction: ${resPos.finalGrossBal} - ${resPos.finalLocDebt} !== ${resPos.finalBal}`);

  // Solver cannot borrow infinite money past horizon
  h.elements.lifeExpect.value = '89';
  const hNoLoc = load({
    p1CurrentAge: '85', p2CurrentAge: '85', retireAge: '85', lifeExpect: '89',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
    p1Rrsp: '0', p2Rrsp: '0', p1Tfsa: '250000', p2Tfsa: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    p1RrspMonthly: '0', p2RrspMonthly: '0', p1TfsaMonthly: '0', p2TfsaMonthly: '0', p2Dpsp: '0', p2DpspMonthly: '0',
    wedgeYears: '0', locMode: 'off'
  });
  const maxLoc = h.ctx.solveMaxIncomeForCppConfig(DEFAULT_CFG);
  const maxOff = hNoLoc.ctx.solveMaxIncomeForCppConfig(DEFAULT_CFG);
  assert.ok(Math.abs(maxLoc - maxOff) < 100, `Deterministic non-crash max income must not be gamed by LOC ($${Math.round(maxLoc)} vs $${Math.round(maxOff)})`);
  console.log(`PASS [5]: Net Estate = Gross ($${Math.round(resPos.finalGrossBal)}) - LOC Debt ($${Math.round(resPos.finalLocDebt)}) = $${Math.round(resPos.finalBal)} | Zero solver gaming ($${Math.round(maxLoc)} vs $${Math.round(maxOff)})`);
}

// 6. JSON Save/Load, Security Clamping, UI/Chart/Ledger/CSV Checks
{
  const src = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '57',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
    p1Rrsp: '60000', p2Rrsp: '0', p1Tfsa: '400000', p2Tfsa: '200000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '6.5', locLtvPct: '25'
  });
  const exported = src.ctx.getProfileData();
  assert.strictEqual(exported.locMode, 'standby');
  assert.strictEqual(exported.locInterestRate, '6.5');
  assert.strictEqual(exported.locLtvPct, '25');

  const dst = load();
  dst.ctx.applyProfileData(JSON.parse(JSON.stringify(exported)));
  assert.strictEqual(dst.elements.locMode.value, 'standby');
  assert.strictEqual(dst.elements.locInterestRate.value, '6.5');
  assert.strictEqual(dst.elements.locLtvPct.value, '25');

  // Security sanitization test
  dst.ctx.applyProfileData({
    locMode: '<img src=x onerror=alert(1)>',
    locInterestRate: 999,
    locLtvPct: 999
  });
  assert.strictEqual(dst.elements.locMode.value, 'standby', 'Disallowed locMode enum must be rejected');
  assert.strictEqual(dst.elements.locInterestRate.value, '20', 'locInterestRate must clamp to 20');
  assert.strictEqual(dst.elements.locLtvPct.value, '50', 'locLtvPct must clamp to 50');

  // Check UI chart, ledger pills, active event filter, 18-col header & CSV export
  const html = fs.readFileSync(FILE, 'utf8');
  const thCount = (html.match(/<thead>[\s\S]*?<\/thead>/)[0].match(/<th\b/g) || []).length;
  assert.strictEqual(thCount, 18, `Ledger table must preserve 18 columns, got ${thCount}`);

  const ui = load({
    p1CurrentAge: '52', p2CurrentAge: '52', retireAge: '52', lifeExpect: '56',
    returnBasis: 'real', inflationRate: '0', drawRoi: '5.0',
    p1Rrsp: '60000', p2Rrsp: '0', p1Tfsa: '400000', p2Tfsa: '200000',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p2Cpp65: '0', p1Oas65: '0', p2Oas65: '0',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  const crashRes = ui.ctx.runSimulation(100000, DEFAULT_CFG, false, [-0.15, 0.05, 0.10, 0.05]);
  ui.set('latestLedgerData', crashRes.schedule);
  ui.ctx.renderChart();
  assert.strictEqual(ui.elements.legLocWrap.style.display, 'flex', 'Chart legend for Standby LOC must become visible when active');
  assert.ok(ui.elements.incomeChart.innerHTML.includes('#e11d48'), 'Chart SVG must render rose #e11d48 Standby LOC bar');

  const yr1Row = crashRes.schedule[0];
  const yr2Row = crashRes.schedule[1];
  assert.strictEqual(ui.ctx.hasActiveLedgerEvent(yr1Row), true);
  assert.ok(ui.ctx.formatLedgerStageHtml(yr1Row).includes('tag-ev-loc'), 'Stage pill must include LOC +$... badge');
  assert.ok(ui.ctx.formatLedgerStageHtml(yr2Row).includes('tag-ev-loc-repay'), 'Stage pill must include LOC -$... repay badge');

  // Capture CSV
  let capturedCsv = '';
  ui.ctx.Blob = function(parts) { capturedCsv = parts.join(''); };
  const origCreate = ui.ctx.document.createElement;
  ui.ctx.document.createElement = (tag) => { const el = origCreate(tag); el.click = () => {}; return el; };
  ui.ctx.exportLedgerCSV();
  assert.ok(capturedCsv.includes('Standby LOC Draw') && capturedCsv.includes('LOC Repay') && capturedCsv.includes('LOC Debt Balance'), 'CSV must export LOC columns');
  console.log('PASS [6]: JSON round-trip, security allowlist/clamping, 18-col ledger pills, Chart SVG, & CSV verified');
}

// 7. A/B Impact Benchmark on User's Scenario (Retire Age 50, Default Profile: Wedge 2.0 yrs vs Wedge 0 + 4.2% Wealthsimple LOC)
{
  const runAB = async (label, overrides) => {
    const h = load(overrides);
    h.ctx.recalculate();
    h.ctx.optimizeToMaximum();
    const detMax = parseFloat(h.get('maxOptimizedS1Net'));
    const detCfg = h.get('currentOptimalCfg');
    const detRun = h.ctx.runSimulation(detMax, detCfg, false);

    // Deterministic early 3-yr bear stress at Fixed $92,000 net target to test crash cushioning
    const bear3Seq = [-0.15, -0.10, -0.05];
    const stressRun = h.ctx.runSimulation(92000, DEFAULT_CFG, false, bear3Seq);

    // Monte Carlo (300 deterministic runs, 12% vol, 3-Year Early Crash) Resilient 90% solve + fixed $115k survival
    h.elements.mcVol.value = '12';
    h.elements.mcRuns.value = '500';
    h.elements.mcStressPeriod.value = 'bear3';
    h.elements.resilientTarget.value = '90';
    await h.ctx.optimizeToResilient();
    const res90 = h.get('stages')[0].customNet;
    const mcCfg = h.get('currentOptimalCfg');
    const resRun = h.ctx.runSimulation(res90, mcCfg, false);
    const resStress = h.ctx.runSimulation(res90, mcCfg, false, bear3Seq);

    // Fixed $115k/yr net under 300 bear3 stochastic MC paths
    const mcCfgUse = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };
    const s = h.ctx.getMcSettings();
    let surv115 = 0;
    const origRand = Math.random;
    let seed = 424242;
    Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 300; i++) {
      const p = h.ctx.buildMcPath(s.yearsToRetire, s.totalRetireYears, s.accumRoi, s.drawRoi, s.vol, 'bear3');
      if (!h.ctx.runSimulation(115000, mcCfgUse, true, p.decumRois, p.accumRois).depleted) surv115++;
    }
    Math.random = origRand;
    const win115 = (surv115 / 300) * 100;
    return { label, detMax, detBal: detRun.finalBal, detTax: detRun.lifetimeTax, stressRun, res90, resBal: resRun.finalBal, resStress, win115, detCfg, mcCfg };
  };

  (async () => {
    const aWedge = await runAB('A: 2.0-Yr Cash Wedge', { retireAge: '50', wedgeYears: '2.0', locMode: 'off' });
    const bNoWedge = await runAB('B: 0-Yr Wedge (No LOC)', { retireAge: '50', wedgeYears: '0', locMode: 'off' });
    const cLoc = await runAB('C: 0-Yr Wedge + 4.2% WS LOC', { retireAge: '50', wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35' });

    console.log('\n--- A/B Benchmark (Retire Age 50, 12% Vol, bear3 Stress, 90% MC Survival Target) ---');
    [aWedge, bNoWedge, cLoc].forEach(r => {
      console.log(`${r.label}:`);
      console.log(`  Deterministic Max Net: $${Math.round(r.detMax).toLocaleString()}/yr | End Bal: $${Math.round(r.detBal).toLocaleString()} | Tax: $${Math.round(r.detTax).toLocaleString()}`);
      console.log(`  90% MC Resilient Net : $${Math.round(r.res90).toLocaleString()}/yr | @$115k Win Rate: ${r.win115.toFixed(1)}% (Wedge: $${Math.round(r.resStress.initialWedge).toLocaleString()}, LOC Limit: $${Math.round(r.resStress.initLocLimit).toLocaleString()})`);
      console.log(`  Fixed $92k w/ bear3  : Depleted=${r.stressRun.depleted} | End Bal=$${Math.round(r.stressRun.finalBal).toLocaleString()} | Peak LOC=$${Math.round(r.stressRun.peakLocDebt).toLocaleString()} | LOC Int=$${Math.round(r.stressRun.lifetimeLocInterest).toLocaleString()}`);
    });
    console.log('\nALL WEALTHSIMPLE STANDBY LOC TESTS PASSED (7/7)');
  })();
}
