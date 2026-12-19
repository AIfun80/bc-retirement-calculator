// PART 2: Full-engine scenario tests (3 realistic households) with ledger reconciliation
const { load } = require('./harness');

const SCENARIOS = {
  'A. Your profile (defaults: P1 DB $2,500 + $500 bridge @55, P2 large RRSP/DPSP, retire 52)': {},
  'B. Retire 55, UNINDEXED pension, $700 bridge, TFSA-first wedge, CPP/OAS @65, CPI 2.5%': {
    retireAge: 55, p1PensionIndexing: 'none', p1BridgeMonthly: 700, wedgeFundingSource: 'tfsa_first',
    cppStrategyMode: 'std65', inflationRate: 2.5
  },
  'C. P2 3 yrs younger, delay CPP+OAS to 70, pro-rata wedge, real-return inputs 4.5%/3.5%': {
    p2CurrentAge: 42, cppStrategyMode: 'delayBoth70', wedgeFundingSource: 'pro_rata',
    returnBasis: 'real', accumRoi: 4.5, drawRoi: 3.5, wedgeRoi: 1.0
  }
};

function runScenario(label, overrides) {
  const h = load(overrides);
  const { get, set } = h;
  const issues = [];
  get('recalculate')();
  const ceiling = get('maxOptimizedS1Net');
  const cfg = { ...get('currentOptimalCfg') };
  const run = get('runSimulation');

  // Repeatability: 3 identical deterministic solves
  const repeats = [ceiling];
  for (let i = 0; i < 2; i++) { get('recalculate')(); repeats.push(get('maxOptimizedS1Net')); }
  const repeatable = repeats.every(v => v === repeats[0]);
  if (!repeatable) issues.push('Deterministic solve not repeatable: ' + repeats.join(', '));

  // Ceiling tightness: max sustainable, +1% must fail
  const atMax = run(ceiling, cfg, true);
  const above = run(ceiling * 1.01, cfg, true);
  if (atMax.depleted) issues.push('Plan depleted AT the solved ceiling');
  if (!above.depleted) issues.push('Ceiling not tight: +1% spending still succeeds');

  // Monotonicity: more spending => lower estate
  const e90 = run(ceiling * 0.9, cfg, true).finalBal, e80 = run(ceiling * 0.8, cfg, true).finalBal;
  if (!(e80 > e90 && e90 > atMax.finalBal)) issues.push('Estate not monotonic in spending');

  // Ledger reconciliation at the ceiling
  const full = run(ceiling, cfg, false);
  const rows = full.schedule.filter(r => r.stage !== 'Accumulation');
  const cpi = parseFloat(h.elements.inflationRate.value) / 100;
  const basis = h.elements.returnBasis.value;
  const r = get('toRealRate')(parseFloat(h.elements.drawRoi.value) / 100, cpi, basis);
  const rw = get('toRealRate')(parseFloat(h.elements.wedgeRoi.value) / 100, cpi, basis);

  let prevTotal = full.totalPeak, maxCashGap = 0, vanished = 0, vanishedYears = 0, nanOrNeg = 0, targetMisses = 0;
  let worstVanish = { amt: 0, age: '' };
  rows.forEach(row => {
    const vals = [row.numDb, row.numGov, row.numWedge, row.numR1, row.numR2, row.numT1, row.numT2, row.numTax, row.numNet, row.totalBal, row.wedgeBal];
    if (vals.some(v => !isFinite(v) || v < -0.01)) nanOrNeg++;
    const gross = row.numDb + row.numGov + row.numWedge + row.numR1 + row.numR2 + row.numT1 + row.numT2;
    const leftover = gross - row.numTax - row.numNet;          // cash not spent and not taxed
    const draws = row.numWedge + row.numR1 + row.numR2 + row.numT1 + row.numT2;
    // Implied reinvestment from balance roll-forward (wedge grows at rw, rest at r)
    const endInvested = row.totalBal - row.wedgeBal;
    const startPool = prevTotal - draws;                         // after withdrawals
    // Unknown split of startPool between wedge & invested: solve using wedge end balance
    const wedgeStart = row.wedgeBal / (1 + rw);
    const investedStart = startPool - wedgeStart;
    const reinvested = endInvested / (1 + r) - investedStart;   // RRIF surplus moved to TFSA
    const lost = leftover - reinvested;
    if (lost > 5) { vanished += lost; vanishedYears++; if (lost > worstVanish.amt) worstVanish = { amt: lost, age: row.ageLabel }; }
    maxCashGap = Math.max(maxCashGap, Math.abs(Math.min(0, leftover)));
    prevTotal = row.totalBal;
  });
  if (nanOrNeg) issues.push(`${nanOrNeg} ledger rows with NaN/negative values`);
  if (maxCashGap > 5) issues.push(`Spending exceeded funded cash by up to $${maxCashGap.toFixed(0)}`);

  // Monte Carlo: 3 independent runs at 90% of ceiling using the SAME engine paths model
  const gbm = get('gbmReturn');
  const s = get('getMcSettings')();
  const mcRates = [];
  for (let k = 0; k < 3; k++) {
    let wins = 0; const N = 300;
    for (let t = 0; t < N; t++) {
      const p = get('buildMcPath')(s.yearsToRetire, s.totalRetireYears, s.accumRoi, s.drawRoi, s.vol, s.stressMode);
      const sim = run(ceiling * 0.9, cfg, true, p.decumRois, p.accumRois);
      if (!sim.depleted && sim.finalBal >= 0) wins++;
    }
    mcRates.push((wins / N) * 100);
  }
  const mcSpread = Math.max(...mcRates) - Math.min(...mcRates);

  // Zero-volatility Monte Carlo must reproduce the deterministic result exactly
  const zeroVolPath = { accumRois: Array(s.yearsToRetire).fill(s.accumRoi), decumRois: Array(s.totalRetireYears).fill(s.drawRoi) };
  const zv = run(ceiling, cfg, true, zeroVolPath.decumRois, zeroVolPath.accumRois);
  if (Math.abs(zv.finalBal - atMax.finalBal) > 0.01) issues.push('Zero-volatility MC path does not match deterministic run');

  const first = rows[0];
  console.log(`\n=== ${label} ===`);
  console.log(`CPP/OAS chosen: P1 ${cfg.p1Cpp}/${cfg.p1Oas}, P2 ${cfg.p2Cpp}/${cfg.p2Oas}`);
  console.log(`Portfolio at retirement: $${Math.round(full.totalPeak).toLocaleString()} | Initial wedge $${Math.round(full.initialWedge).toLocaleString()}`);
  console.log(`Max sustainable Stage-1 net: $${Math.round(ceiling).toLocaleString()}/yr (3 repeat solves identical: ${repeatable})`);
  console.log(`Year 1 (age ${first.ageLabel}): guaranteed $${Math.round(first.numDb + first.numGov).toLocaleString()}, draws $${Math.round(first.numWedge + first.numR1 + first.numR2 + first.numT1 + first.numT2).toLocaleString()}, tax $${Math.round(first.numTax).toLocaleString()}, net $${Math.round(first.numNet).toLocaleString()}`);
  console.log(`Lifetime tax $${Math.round(full.lifetimeTax).toLocaleString()} | Estate at horizon $${Math.round(full.finalBal).toLocaleString()}`);
  console.log(`Monte Carlo @90% of ceiling, 3 x 300 trials: ${mcRates.map(x => x.toFixed(1) + '%').join(', ')} (spread ${mcSpread.toFixed(1)} pts)`);
  console.log(`Unreconciled cash (income above spending that disappears): ${vanishedYears} yrs, total $${Math.round(vanished).toLocaleString()}, worst $${Math.round(worstVanish.amt).toLocaleString()} at age ${worstVanish.age}`);
  console.log(issues.length ? 'ISSUES:\n  - ' + issues.join('\n  - ') : 'All integrity checks PASSED');
  return { issues, vanished };
}

let total = 0;
for (const [label, ov] of Object.entries(SCENARIOS)) total += runScenario(label, ov).issues.length;
console.log(`\nPART 2 RESULT: ${total} integrity issue(s) across 3 scenarios`);
