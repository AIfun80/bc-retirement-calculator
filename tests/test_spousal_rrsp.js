const assert = require('assert');
const fs = require('fs');
const { load } = require('./harness.js');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const DEFAULT_CFG = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };

console.log('=== Test Suite: Partner 1 Spousal RRSP (P2 Funded) & CRA 3-Year Attribution ===');

// 1. Defaults (0) leave baseline bit-identical
{
  const base = load({});
  const def = load({ p1SpousalRrsp: '0', p1SpousalRrspMonthly: '0', p1SpousalContribStopAge: '0' });
  const rBase = base.ctx.runSimulation(110000, DEFAULT_CFG, false);
  const rDef = def.ctx.runSimulation(110000, DEFAULT_CFG, false);
  assert.strictEqual(rDef.finalBal, rBase.finalBal, 'Default Spousal=0 must keep finalBal identical');
  assert.strictEqual(rDef.lifetimeTax, rBase.lifetimeTax, 'Default Spousal=0 must keep lifetimeTax identical');
  assert.strictEqual(rDef.peakRRSP, rBase.peakRRSP, 'Default Spousal=0 must keep peakRRSP identical');
  assert.strictEqual(rDef.schedule.length, rBase.schedule.length);
  console.log('PASS [1]: Default Spousal=0 is 100% bit-identical to pre-change baseline');
}

// 2. Accumulation growth + Stop @ P2 Age + CRA Age-71 cap + Cashflow Accounting
{
  const h = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '55', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '6.0', drawRoi: '5.0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p1SpousalRrsp: '50000', p1SpousalRrspMonthly: '1000', p1SpousalContribStopAge: '50'
  });
  const sim = h.ctx.runSimulation(40000, DEFAULT_CFG, false);
  const accumRows = sim.schedule.filter(r => r.stage === 'Accumulation');
  assert.strictEqual(accumRows.length, 10, 'Expected 10 accumulation rows (45..54)');
  assert.strictEqual(accumRows[0].netCash, '+$12,000', 'Yr 1 (P2 age 45 < 50) must record $12k contribution');
  assert.strictEqual(accumRows[4].netCash, '+$12,000', 'Yr 5 (P2 age 49 < 50) must record $12k contribution');
  assert.strictEqual(accumRows[5].netCash, '+$0', 'Yr 6 (P2 age 50 >= 50) must stop contributing');
  assert.strictEqual(accumRows[9].netCash, '+$0', 'Yr 10 must remain $0 contributions');

  // Last contrib happened at yr 5 (P2 age 49). At Retire yr 1 (globalYr = 11), 11 - 5 = 6 >= 3 -> fully seasoned!
  assert.strictEqual(sim.schedule[10].inAttribWindow, false, 'Retire Yr 1 must be outside 3-year attribution window');

  // Verify CRA age 71 cap even when stopAge = 0
  const cap71 = load({
    p1CurrentAge: '69', p2CurrentAge: '69', retireAge: '75', lifeExpect: '80',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p1SpousalRrsp: '0', p1SpousalRrspMonthly: '1000', p1SpousalContribStopAge: '0'
  });
  const capSim = cap71.ctx.runSimulation(20000, DEFAULT_CFG, false);
  assert.strictEqual(capSim.schedule[2].netCash, '+$12,000', 'P2 age 71 must still allow spousal contribution');
  assert.strictEqual(capSim.schedule[3].netCash, '+$0', 'P2 age 72 must block spousal contribution per CRA <=71');
  console.log('PASS [2]: Accumulation growth, custom Stop @ P2 Age, and CRA age-71 cap verified');
}

// 3. CRA 3-Year Attribution Rule (ITA 146(8.3)): Seasoned vs Unseasoned Tax Impact & Timeline Expiration
{
  // Setup: P1 has $0 personal income (always in 0% BPA up to ~$16.4k).
  // P2 has high personal RRSP/income (~$75k/yr base) or draw pushing P2 into high marginal bracket.
  // Retire at 55 after 5 yrs accum (60->65 or 50->55): use P1=60, P2=60, Retire=65 so P2 gets high CPP+OAS at 65!
  const shared = {
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '65', lifeExpect: '70',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p1Oas65: '0',
    p2Cpp65: '1500', p2Oas65: '800', // P2 has ~$27.6k/yr guaranteed + P2 personal RRSP or high P2 base
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p1TfsaUnusedRoom: '0', p2TfsaUnusedRoom: '0', p1RrspUnusedRoom: '0', p2RrspUnusedRoom: '0',
    p1SpousalRrsp: '200000', p1SpousalRrspMonthly: '100'
  };
  // Scenario A: stop contributing at P2 age 62 (last contrib at yr=2 age 61). Retire yr 1 is globalYr = 6 -> 6 > 2 + 2 (Seasoned!)
  const seasoned = load({ ...shared, p1SpousalContribStopAge: '62' });
  const rSeasoned = seasoned.ctx.runSimulation(50000, DEFAULT_CFG, false);

  // Scenario B: contribute until Retire (yr 5, P2 age 64). Retire yr 1 (globalYr=6) and yr 2 (globalYr=7) are in 3-yr window! Retire yr 3 (globalYr=8) seasons!
  const attributed = load({ ...shared, p1SpousalContribStopAge: '0' });
  const rAttrib = attributed.ctx.runSimulation(50000, DEFAULT_CFG, false);

  const retSeasoned1 = rSeasoned.schedule[5];
  const retAttrib1 = rAttrib.schedule[5];
  const retAttrib2 = rAttrib.schedule[6];
  const retAttrib3 = rAttrib.schedule[7];

  assert.strictEqual(retSeasoned1.inAttribWindow, false, 'Stop @ 62 must be seasoned at 65');
  assert.strictEqual(retSeasoned1.spousalAttribToP2, 0, 'Seasoned spousal RRSP must have $0 attribution');
  assert.ok(retSeasoned1.spousalDraw > 15000, 'Seasoned scenario must draw from P1 Spousal RRSP');

  assert.strictEqual(retAttrib1.inAttribWindow, true, 'Retire Yr 1 (globalYr 6 <= 5+2) must be in 3-yr attribution window');
  assert.strictEqual(retAttrib2.inAttribWindow, true, 'Retire Yr 2 (globalYr 7 <= 5+2) must be in 3-yr attribution window');
  assert.strictEqual(retAttrib3.inAttribWindow, false, 'Retire Yr 3 (globalYr 8 > 5+2) must expire attribution!');

  assert.ok(retAttrib1.spousalAttribToP2 > 15000, `Forced draw in Yr 1 must attribute to P2, got ${retAttrib1.spousalAttribToP2}`);
  assert.ok(retAttrib2.spousalAttribToP2 > 15000, `Forced draw in Yr 2 must attribute to P2, got ${retAttrib2.spousalAttribToP2}`);
  assert.strictEqual(retAttrib3.spousalAttribToP2, 0, 'Yr 3 draw after 3-year expiry must have $0 attribution');

  // Verify tax impact: attributing to P2 (who already has $27.6k guaranteed income vs P1's $0) must produce materially higher tax in Yrs 1-2!
  assert.ok(retAttrib1.numTax > retSeasoned1.numTax + 500,
    `Attributed Yr 1 tax ($${Math.round(retAttrib1.numTax)}) must exceed seasoned P1-bracket tax ($${Math.round(retSeasoned1.numTax)})`);
  // Once Yr 3 expires attribution, Yr 3 tax drops back down to P1 bracket level!
  assert.ok(retAttrib3.numTax < retAttrib2.numTax - 500,
    `Yr 3 post-attribution tax ($${Math.round(retAttrib3.numTax)}) must drop vs attributed Yr 2 ($${Math.round(retAttrib2.numTax)})`);

  console.log(`PASS [3]: CRA 3-Year Attribution verified -> Yr1 Tax Attrib: $${Math.round(retAttrib1.numTax)} vs Seasoned: $${Math.round(retSeasoned1.numTax)} | Yr3 Cleared: $${Math.round(retAttrib3.numTax)}`);
}

// 4. Shielding Priority: Engine draws TFSA/Personal RRSP first during attribution window to dodge attribution penalty
{
  const shield = load({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '62', lifeExpect: '66',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p1Oas65: '0',
    p2Cpp65: '0', p2Oas65: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '120000', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p1SpousalRrsp: '100000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0'
  });
  const r = shield.ctx.runSimulation(45000, DEFAULT_CFG, false);
  // Accum yrs 1,2 (lastContrib=2). Retire yr 1 (globalYr=3) & yr 2 (globalYr=4) are in window; TFSA ($120k) covers $45k+$45k = $90k!
  assert.strictEqual(r.schedule[2].spousalDraw, 0, 'Yr 1 in attrib window should preserve Spousal RRSP by using TFSA');
  assert.strictEqual(r.schedule[2].spousalAttribToP2, 0);
  assert.strictEqual(r.schedule[3].spousalDraw, 0, 'Yr 2 in attrib window should preserve Spousal RRSP by using TFSA');
  assert.ok(r.schedule[4].spousalDraw > 10000, 'Yr 3 (seasoned) should freely draw Spousal RRSP');
  assert.strictEqual(r.schedule[4].spousalAttribToP2, 0);
  console.log('PASS [4]: Attribution-shielding order uses TFSA in Yrs 1-2 and unlocks Spousal RRSP tax-optimally in Yr 3');
}

// 5. Proactive Meltdown Guard + Mandatory Age-72 RRIF Exemption + Contributor Death Relief
{
  // 5a: Proactive meltdown must NOT touch unseasoned p1S (globalYr <= last+2), MUST melt seasoned p1S!
  const meltUnseas = load({
    p1CurrentAge: '58', p2CurrentAge: '58', retireAge: '60', lifeExpect: '75',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '5.0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'smart',
    p1PensionMonthly: '2500', p1PensionStartAge: '60', p1BridgeMonthly: '0', p1Cpp65: '1000', p1Oas65: '800',
    p2Cpp65: '1000', p2Oas65: '800',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '500000', p1TfsaMonthly: '0', p1TfsaUnusedRoom: '100000',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p1SpousalRrsp: '1000000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0'
  });
  const mRes = meltUnseas.ctx.runSimulation(30000, DEFAULT_CFG, false);
  // Accum yrs 1,2 -> lastContrib=2. Retire yr1 (globalYr=3) & yr2 (globalYr=4) -> must NOT melt! Retire yr3 (globalYr=5) -> melts!
  assert.strictEqual(mRes.schedule[2].meltdownToTfsa, 0, 'Must NOT proactively melt unseasoned Spousal RRSP in Retire Yr 1');
  assert.strictEqual(mRes.schedule[3].meltdownToTfsa, 0, 'Must NOT proactively melt unseasoned Spousal RRSP in Retire Yr 2');
  assert.ok(mRes.schedule[4].meltdownToTfsa > 1000, `Must resume proactive melt once seasoned in Retire Yr 3, got ${mRes.schedule[4].meltdownToTfsa}`);

  // 5b: Mandatory Age-72+ RRIF Minimum is exempt from attribution
  const rrifEx = load({
    p1CurrentAge: '70', p2CurrentAge: '68', retireAge: '72', lifeExpect: '75',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '4000', p1BridgeMonthly: '0', p1Cpp65: '1000', p1Oas65: '800',
    p2Cpp65: '1000', p2Oas65: '800',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p1SpousalRrsp: '300000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0'
  });
  // Accum yrs 1,2 -> p2 age 68,69 (lastContrib=2). Retire yr 1 (P1=72, globalYr=3 <= 4 -> in window!). Spending is covered by guaranteed pensions ($69.6k > $40k target). Mandatory RRIF min MUST still draw and MUST have 0 attribution!
  const rrifRes = rrifEx.ctx.runSimulation(40000, DEFAULT_CFG, false);
  const age72Row = rrifRes.schedule[2];
  assert.strictEqual(age72Row.inAttribWindow, true, 'Yr 1 at 72 is inside 3-yr window');
  assert.ok(age72Row.spousalDraw > 15000, 'Mandatory RRIF minimum must draw from P1 Spousal RRIF at 72');
  assert.strictEqual(age72Row.spousalAttribToP2, 0, 'CRA mandatory spousal RRIF minimum is exempt from P2 attribution');

  // 5c: Death of Contributor (P2) permanently clears attribution
  const deathEx = load({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '65', lifeExpect: '68',
    survivorScenario: 'p2_65', survivorSpendPct: '0.85',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    wedgeYears: '0', locMode: 'off', rrspToTfsaMode: 'cap_only',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p1Oas65: '0',
    p2Cpp65: '1500', p2Oas65: '800',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p1SpousalRrsp: '200000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0'
  });
  const deathRes = deathEx.ctx.runSimulation(50000, DEFAULT_CFG, false);
  assert.strictEqual(deathRes.schedule[5].isSurvivor, true, 'P2 dies at age 65');
  assert.strictEqual(deathRes.schedule[5].spousalAttribToP2, 0, 'Attribution must cease immediately on death of contributor spouse P2');
  console.log('PASS [5]: Proactive meltdown guard, Age-72 RRIF exemption, and Contributor death relief all verified');
}

// 6. Balance Conservation, Serialization, Security Clamping, UI 18-Column Ledger & CSV
{
  const h = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '52', lifeExpect: '95',
    p1SpousalRrsp: '80000', p1SpousalRrspMonthly: '500', p1SpousalContribStopAge: '0'
  });
  const prof = h.ctx.getProfileData();
  assert.strictEqual(prof.p1SpousalRrsp, '80000');
  assert.strictEqual(prof.p1SpousalRrspMonthly, '500');
  assert.strictEqual(prof.p1SpousalContribStopAge, '0');

  // Security clamping on tampered JSON import
  h.ctx.applyProfileData({ p1SpousalRrsp: '-5000', p1SpousalRrspMonthly: 'NaN', p1SpousalContribStopAge: '99' });
  assert.strictEqual(h.elements.p1SpousalRrsp.value, '0', 'Negative spousal balance must clamp to 0');
  assert.strictEqual(h.elements.p1SpousalContribStopAge.value, '71', 'Stop age > 71 must clamp to CRA 71 limit');

  // Check strict P1 + P2 + Wedge - locDebt === totalBal conservation across ALL rows with Spousal + Wedge + LOC
  const combined = load({
    p1SpousalRrsp: '75000', p1SpousalRrspMonthly: '400', p1SpousalContribStopAge: '49',
    wedgeYears: '0', locMode: 'standby', locInterestRate: '4.2', locLtvPct: '35'
  });
  combined.ctx.applyManualUpdate();
  const sim = combined.ctx.runSimulation(115000, DEFAULT_CFG, false, [-0.15, -0.10, 0.06, 0.14]);
  sim.schedule.forEach(r => {
    const netCheck = (r.p1Bal + r.p2Bal + (r.wedgeBal || 0)) - (r.locDebt || 0);
    assert.ok(Math.abs(netCheck - r.totalBal) < 1, `Balance conservation failed in Year ${r.year}: ${netCheck} vs ${r.totalBal}`);
  });

  // Ledger HTML column invariant (still strictly 18 <th> headers!)
  const html = fs.readFileSync(FILE, 'utf8');
  const thCount = (html.match(/<thead>[\s\S]*?<\/thead>/)[0].match(/<th[\s>]/g) || []).length;
  assert.strictEqual(thCount, 18, `Ledger table must preserve strictly 18 header columns, found ${thCount}`);
  assert.ok(html.includes('Spousal RRSP Draw') && html.includes('Spousal Attrib->P2'), 'CSV export must include Spousal RRSP columns');
  console.log('PASS [6]: Conservation across all years, JSON save/load, security clamping, 18-col ledger & CSV verified');
}

// 7. Real-World A/B Comparison Printout: Shifting $500/mo of P2 savings into P1 Spousal RRSP (Stop @ 49 vs Default)
{
  const baseline = load({});
  const bRes = baseline.ctx.runSimulation(120000, DEFAULT_CFG, false);

  // Redirect $500/mo of P2's $800/mo RRSP into P1 Spousal RRSP, stopping @ P2 age 49 (clearing 3-yr rule by Retire 52!)
  const spousalPlan = load({
    p2RrspMonthly: '300',
    p1SpousalRrspMonthly: '500',
    p1SpousalContribStopAge: '49'
  });
  const sRes = spousalPlan.ctx.runSimulation(120000, DEFAULT_CFG, false);

  const spousalNoStop = load({
    p2RrspMonthly: '300',
    p1SpousalRrspMonthly: '500',
    p1SpousalContribStopAge: '0'
  });
  const sNoStopRes = spousalNoStop.ctx.runSimulation(120000, DEFAULT_CFG, false);

  console.log('\n--- A/B Impact Comparison (Default Planner, $120k/yr Target) ---');
  console.log(`Default (P2 Personal $800/mo)         | Lifetime Tax: $${Math.round(bRes.lifetimeTax).toLocaleString()} | Final Bal: $${Math.round(bRes.finalBal).toLocaleString()}`);
  console.log(`Spousal $500/mo (Stop @49, Seasoned)  | Lifetime Tax: $${Math.round(sRes.lifetimeTax).toLocaleString()} | Final Bal: $${Math.round(sRes.finalBal).toLocaleString()}`);
  console.log(`Spousal $500/mo (Stop @0, In-Window)  | Lifetime Tax: $${Math.round(sNoStopRes.lifetimeTax).toLocaleString()} | Final Bal: $${Math.round(sNoStopRes.finalBal).toLocaleString()}`);
}

console.log('\nALL SPOUSAL RRSP TESTS PASSED!');
