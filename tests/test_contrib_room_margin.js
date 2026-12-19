const assert = require('assert');
const fs = require('fs');
const { load } = require('./harness.js');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const DEFAULT_CFG = { p1Cpp: 65, p2Cpp: 65, p1Oas: 65, p2Oas: 65 };

console.log('=== Test Suite: Contribution Room Caps, DPSP Match Formula & Margin/Non-Reg Overflow ===');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    console.log('PASS:', name);
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '-', e.stack || e.message);
    process.exit(1);
  }
}

// 1. Default/legacy bit-identity when new fields are at defaults (p2AnnualIncome=0, Margin=0)
check('Defaults preserve exact uncapped RRSP / zero Margin behavior', () => {
  const hDef = load({});
  const hExp = load({
    p1NonReg: '0', p1NonRegMonthly: '0',
    p2NonReg: '0', p2NonRegMonthly: '0',
    p2AnnualIncome: '0', p2DpspMatchCapPct: '6', p2DpspMatchRatePct: '75'
  });
  const rDef = hDef.ctx.runSimulation(110000, DEFAULT_CFG, false);
  const rExp = hExp.ctx.runSimulation(110000, DEFAULT_CFG, false);
  assert.strictEqual(rExp.peakRRSP, rDef.peakRRSP);
  assert.strictEqual(rExp.peakTFSA, rDef.peakTFSA);
  assert.strictEqual(rExp.peakNonReg, 0);
  assert.strictEqual(rExp.finalBal, rDef.finalBal);
  assert.strictEqual(rExp.lifetimeTax, rDef.lifetimeTax);
  hDef.ctx.recalculate();
  assert.strictEqual(hDef.elements.p2DpspMonthly.disabled, false);
  assert(!hDef.elements.retireBalSub.innerText.includes('Margin/NR'));
});

// 2. Both partners' pre-retirement TFSA cap ($7,000/yr + Unused Room) & 1:1 Margin overflow
check('Pre-retirement TFSA cap overflows 1:1 into Margin/Non-Reg after exhausting carry-forward', () => {
  const h = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '48', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '1000', p1TfsaUnusedRoom: '4000',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '1000', p2TfsaUnusedRoom: '0',
    p1NonReg: '0', p1NonRegMonthly: '0', p2NonReg: '0', p2NonRegMonthly: '0',
    p2AnnualIncome: '0'
  });
  const sim = h.ctx.runSimulation(20000, DEFAULT_CFG, false);
  const acc = sim.schedule.filter(r => r.stage === 'Accumulation');
  assert.strictEqual(acc.length, 3);
  // Yr 1: P1 avail = $4k+$7k = $11k, planned $12k -> $11k TFSA, $1k Margin overflow. P2 avail = $7k -> $7k TFSA, $5k overflow.
  assert.strictEqual(Math.round(acc[0].surplusToNonReg), 6000);
  assert.strictEqual(Math.round(acc[0].remTfsaRoom1), 0);
  assert.strictEqual(Math.round(acc[0].remTfsaRoom2), 0);
  // Yr 2 & 3: both overflow $5k/yr each -> $10k/yr
  assert.strictEqual(Math.round(acc[1].surplusToNonReg), 10000);
  assert.strictEqual(Math.round(acc[2].surplusToNonReg), 10000);
  assert.strictEqual(Math.round(sim.peakTFSA), (11000 + 7000 + 7000) + (7000 * 3));
  assert.strictEqual(Math.round(sim.peakNonReg), 26000);
});

// 3. Partner 2 DPSP match cap formula — exact user example ($100k salary, 6% cap, 75% match)
check('User example: $100k salary, 6% match cap @ 75% match rate', () => {
  // 3a: $1,500/mo ($18,000/yr) planned RRSP -> DPSP = $4,500/yr ($375/mo), new room = $13,500/yr, Margin overflow = $4,500/yr
  const hOver = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '46', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '999', // must be ignored when p2AnnualIncome > 0
    p2Rrsp: '0', p2RrspMonthly: '1500',
    p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '100000', p2DpspMatchCapPct: '6', p2DpspMatchRatePct: '75',
    p2RrspUnusedRoom: '0', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  hOver.ctx.recalculate();
  const simOver = hOver.ctx.runSimulation(10000, DEFAULT_CFG, false);
  // RRSP ($13,500) + DPSP ($4,500) = $18,000 total registered; $4,500 overflows to Margin
  assert.strictEqual(Math.round(simOver.peakRRSP), 18000);
  assert.strictEqual(Math.round(simOver.peakNonReg), 4500);
  assert.strictEqual(Math.round(simOver.retireRrspRoom2), 0);
  assert.strictEqual(hOver.elements.p2DpspMonthly.disabled, true);
  assert(hOver.elements.p2DpspHint.innerText.includes('$375/mo'), `Expected $375/mo DPSP hint, got ${hOver.elements.p2DpspHint.innerText}`);
  assert(hOver.elements.p2RrspRoomStatus.innerText.includes('$4,500/yr'), 'Status must show $4,500/yr DPSP match');
  assert(hOver.elements.p2RrspRoomStatus.innerText.includes('$13,500/yr'), 'Status must show $13,500/yr net new RRSP room');

  // 3b: $400/mo ($4,800/yr < 6% cap of $6,000) -> DPSP = $3,600/yr ($300/mo), room = $18k-$3.6k=$14.4k, remaining room = $9,600
  const hUnder = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '46', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '999',
    p2Rrsp: '0', p2RrspMonthly: '400',
    p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '100000', p2DpspMatchCapPct: '6', p2DpspMatchRatePct: '75',
    p2RrspUnusedRoom: '0', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  const simUnder = hUnder.ctx.runSimulation(10000, DEFAULT_CFG, false);
  assert.strictEqual(Math.round(simUnder.peakRRSP), 4800 + 3600);
  assert.strictEqual(Math.round(simUnder.peakNonReg), 0);
  assert.strictEqual(Math.round(simUnder.retireRrspRoom2), 9600);

  // 3c: $250,000 high salary hitting CRA $33,810 RRSP cap -> maxMatchable=$15k, DPSP=$11,250, net new room=$22,560
  const hHigh = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '46', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0',
    p2Rrsp: '0', p2RrspMonthly: '2500', // $30,000/yr planned
    p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '250000', p2DpspMatchCapPct: '6', p2DpspMatchRatePct: '75',
    p2RrspUnusedRoom: '0', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  const simHigh = hHigh.ctx.runSimulation(10000, DEFAULT_CFG, false);
  // RRSP gets $22,560, DPSP gets $11,250 -> total $33,810; overflow = $30,000 - $22,560 = $7,440
  assert.strictEqual(Math.round(simHigh.peakRRSP), 33810);
  assert.strictEqual(Math.round(simHigh.peakNonReg), 7440);
  assert.strictEqual(Math.round(simHigh.retireRrspRoom2), 0);
});

// 4. Zero-input safety: 0% match cap or 0% match rate must NOT fall back to 6%/75%
check('Zero-input safety: 0% match cap or 0% match rate produces $0 DPSP match', () => {
  const hCap0 = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '46', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '500', p2Rrsp: '0', p2RrspMonthly: '1500', p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '100000', p2DpspMatchCapPct: '0', p2DpspMatchRatePct: '75',
    p2RrspUnusedRoom: '0', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  const simCap0 = hCap0.ctx.runSimulation(10000, DEFAULT_CFG, false);
  assert.strictEqual(Math.round(simCap0.peakRRSP), 18000);
  assert.strictEqual(Math.round(simCap0.peakNonReg), 0);

  const hRate0 = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '46', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '500', p2Rrsp: '0', p2RrspMonthly: '1500', p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '100000', p2DpspMatchCapPct: '6', p2DpspMatchRatePct: '0',
    p2RrspUnusedRoom: '0', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  const simRate0 = hRate0.ctx.runSimulation(10000, DEFAULT_CFG, false);
  assert.strictEqual(Math.round(simRate0.peakRRSP), 18000);
  assert.strictEqual(Math.round(simRate0.peakNonReg), 0);
});

// 5. Partner 1 (DB pension partner) RRSP remains strictly uncapped even with $0 unused room
check('Partner 1 RRSP stays uncapped even at $3,000/mo with $0 unused RRSP room', () => {
  const h = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '47', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '3000', p1RrspUnusedRoom: '0',
    p1Tfsa: '0', p1TfsaMonthly: '0', p1NonReg: '0', p1NonRegMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '100000'
  });
  const sim = h.ctx.runSimulation(10000, DEFAULT_CFG, false);
  assert.strictEqual(Math.round(sim.peakRRSP), 72000);
  assert.strictEqual(Math.round(sim.peakNonReg), 0);
});

// 6. P2 unused RRSP carry-forward delays overflow; Spousal RRSP shares P2 room & skips attribution when blocked
check('P2 unused RRSP room delays overflow; Spousal RRSP shares P2 room & attribution clock respects actual contrib', () => {
  // Carry-forward delays overflow
  const hCf = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '47', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '1500', p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '100000', p2DpspMatchCapPct: '6', p2DpspMatchRatePct: '75',
    p2RrspUnusedRoom: '6000', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  const simCf = hCf.ctx.runSimulation(10000, DEFAULT_CFG, false);
  // Yr 1: avail = $6k+$13.5k=$19.5k -> $18k RRSP, $1.5k room left, $0 overflow.
  // Yr 2: avail = $1.5k+$13.5k=$15k -> $15k RRSP, $0 room left, $3k overflow.
  assert.strictEqual(Math.round(simCf.schedule[0].surplusToNonReg), 0);
  assert.strictEqual(Math.round(simCf.schedule[1].surplusToNonReg), 3000);
  assert.strictEqual(Math.round(simCf.peakNonReg), 3000);

  // Spousal RRSP blocked by exhausted room (matched personal takes all remaining room) -> attribution must NOT reset!
  const hSp = load({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '61', lifeExpect: '65',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p1Oas65: '0',
    p2Cpp65: '0', p2Oas65: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p1SpousalRrsp: '50000', p1SpousalRrspMonthly: '1000', p1SpousalContribStopAge: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '500', p2Tfsa: '0', p2TfsaMonthly: '0',
    // $20k salary -> 18% = $3,600 gross; matched cap 6% = $1,200 @ 75% = $900 DPSP -> net room $2,700 -> Priority 1 matched takes $1,200 -> $1,500 left for Spousal ($10,500 overflows)
    p2AnnualIncome: '20000', p2DpspMatchCapPct: '6', p2DpspMatchRatePct: '75',
    p2RrspUnusedRoom: '0', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  const simSp = hSp.ctx.runSimulation(10000, DEFAULT_CFG, false);
  // Actual spousal contrib = $1,500 -> spousal bal at yr 1 = $51,500, and lastSpousalContribYr=1 -> inAttribWindow=true
  assert.strictEqual(Math.round(simSp.schedule[0].spousalBal), 51500);
  assert.strictEqual(simSp.schedule[1].inAttribWindow, true);

  // Now set matched personal so ZERO room remains for spousal -> spousalBal unchanged & inAttribWindow=false!
  const hSpZero = load({
    p1CurrentAge: '60', p2CurrentAge: '60', retireAge: '61', lifeExpect: '65',
    returnBasis: 'real', inflationRate: '0', accumRoi: '0', drawRoi: '0',
    p1PensionMonthly: '0', p1BridgeMonthly: '0', p1Cpp65: '0', p1Oas65: '0',
    p2Cpp65: '0', p2Oas65: '0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0',
    p1SpousalRrsp: '50000', p1SpousalRrspMonthly: '1000', p1SpousalContribStopAge: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '500', p2Tfsa: '0', p2TfsaMonthly: '0',
    p2AnnualIncome: '10000', p2DpspMatchCapPct: '18', p2DpspMatchRatePct: '75',
    p2RrspUnusedRoom: '0', p2NonReg: '0', p2NonRegMonthly: '0'
  });
  const simSpZero = hSpZero.ctx.runSimulation(10000, DEFAULT_CFG, false);
  // $10k salary -> 18%=$1,800 gross, matched cap=$1,800, planned $6,000 -> matched takes $1,800 (DPSP $1,350 -> room $450, so matched takes $450 & DPSP recomputed to $337.50) -> $0 left for Spousal!
  assert.strictEqual(Math.round(simSpZero.schedule[0].spousalBal), 50000);
  assert.strictEqual(simSpZero.schedule[1].inAttribWindow, false, 'Blocked spousal contrib must NOT trigger 3-year attribution');
});

// 7. Starting Margin balances + direct contributions: taxable drag < TFSA, Standby LOC collateral, conservation
check('Margin starting balance + monthly contrib apply taxable drag, feed LOC collateral & conserve balances', () => {
  const hTfsa = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '50', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '6.0', drawRoi: '5.0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '100000', p1TfsaMonthly: '500', p1NonReg: '0', p1NonRegMonthly: '0',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '100000', p2TfsaMonthly: '500', p2NonReg: '0', p2NonRegMonthly: '0',
    wedgeYears: '0', locMode: 'standby', locLtvPct: '30'
  });
  const hMargin = load({
    p1CurrentAge: '45', p2CurrentAge: '45', retireAge: '50', lifeExpect: '60',
    returnBasis: 'real', inflationRate: '0', accumRoi: '6.0', drawRoi: '5.0',
    p1Rrsp: '0', p1RrspMonthly: '0', p1Tfsa: '0', p1TfsaMonthly: '0', p1NonReg: '100000', p1NonRegMonthly: '500',
    p2Dpsp: '0', p2DpspMonthly: '0', p2Rrsp: '0', p2RrspMonthly: '0', p2Tfsa: '0', p2TfsaMonthly: '0', p2NonReg: '100000', p2NonRegMonthly: '500',
    wedgeYears: '0', locMode: 'standby', locLtvPct: '30'
  });
  const simT = hTfsa.ctx.runSimulation(20000, DEFAULT_CFG, false);
  const simM = hMargin.ctx.runSimulation(20000, DEFAULT_CFG, false);
  assert(simM.peakNonReg > 200000 && simM.peakNonReg < simT.peakTFSA,
    `Margin (${Math.round(simM.peakNonReg)}) must grow >$200k but trail tax-free TFSA (${Math.round(simT.peakTFSA)}) due to taxable drag`);
  assert(Math.abs(simM.initLocLimit - (simM.peakNonReg * 0.30)) < 1.0,
    'Standby LOC collateral limit must include Margin/Non-Reg balance');
  assert(simM.schedule[0].numTax > 0, 'Pre-retirement accumulation row must report Non-Reg tax drag');
  simM.schedule.forEach(r => {
    const netCheck = (r.p1Bal + r.p2Bal + (r.wedgeBal || 0)) - (r.locDebt || 0);
    assert(Math.abs(netCheck - r.totalBal) < 1.0, `Conservation failed in Yr ${r.year}`);
  });
  hMargin.ctx.recalculate();
  assert(hMargin.elements.retireBalSub.innerText.includes('Margin/NR:'),
    'retireBalSub must display Margin/NR balance when >= $10');
});

// 8. JSON round-trip, security clamping, omitted legacy reset, 18 ledger cols, 33 CSV cols
check('Serialization, clamping, legacy reset, and column count invariants hold', () => {
  const h = load({
    p1NonReg: '42000', p1NonRegMonthly: '300',
    p2NonReg: '68000', p2NonRegMonthly: '450',
    p2AnnualIncome: '125000', p2DpspMatchCapPct: '5.5', p2DpspMatchRatePct: '80'
  });
  const data = JSON.parse(JSON.stringify(h.ctx.getProfileData()));
  const h2 = load({});
  h2.ctx.applyProfileData(data);
  assert.strictEqual(h2.elements.p1NonReg.value, '42000');
  assert.strictEqual(h2.elements.p1NonRegMonthly.value, '300');
  assert.strictEqual(h2.elements.p2NonReg.value, '68000');
  assert.strictEqual(h2.elements.p2NonRegMonthly.value, '450');
  assert.strictEqual(h2.elements.p2AnnualIncome.value, '125000');
  assert.strictEqual(h2.elements.p2DpspMatchCapPct.value, '5.5');
  assert.strictEqual(h2.elements.p2DpspMatchRatePct.value, '80');

  // Security clamping
  h2.ctx.applyProfileData({
    p1NonReg: -100, p2AnnualIncome: 999999999,
    p2DpspMatchCapPct: 50, p2DpspMatchRatePct: 500
  });
  assert.strictEqual(h2.elements.p1NonReg.value, '0');
  assert.strictEqual(h2.elements.p2AnnualIncome.value, '10000000');
  assert.strictEqual(h2.elements.p2DpspMatchCapPct.value, '18');
  assert.strictEqual(h2.elements.p2DpspMatchRatePct.value, '200');

  // Legacy import without new fields resets them to defaults
  h2.ctx.applyProfileData({ version: '8.1.0', retireAge: '52', stages: [{ name: 'Go', duration: 0, pct: 100 }] });
  assert.strictEqual(h2.elements.p1NonReg.value, '0');
  assert.strictEqual(h2.elements.p2AnnualIncome.value, '0');
  assert.strictEqual(h2.elements.p2DpspMatchCapPct.value, '6');
  assert.strictEqual(h2.elements.p2DpspMatchRatePct.value, '75');

  const html = fs.readFileSync(FILE, 'utf8');
  const thCount = (html.match(/<thead>[\s\S]*?<\/thead>/)[0].match(/<th\b/g) || []).length;
  assert.strictEqual(thCount, 18, `Ledger table must preserve 18 <th> headers, found ${thCount}`);
  let capturedCsv = '';
  h2.ctx.Blob = function(parts) { capturedCsv = parts.join(''); };
  const origCreate = h2.ctx.document.createElement;
  h2.ctx.document.createElement = (tag) => { const el = origCreate(tag); el.click = () => {}; return el; };
  h2.ctx.exportLedgerCSV();
  const headerLine = capturedCsv.slice(1).split('\n')[0];
  assert.strictEqual(headerLine.split(',').length, 33, 'CSV export must preserve 33 columns');
});

console.log(`\nALL ${passed} CONTRIBUTION ROOM & MARGIN TESTS PASSED`);
