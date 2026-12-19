const { load } = require('./harness');
// 3d. Full roll-forward leak quantification at modest spending
const h = load(); const { get, set } = h;
get('recalculate')();
const cfg = { ...get('currentOptimalCfg') };
const run = get('runSimulation');
set('isManualIncomeMode', true);
const st = get('stages'); st[0].customNet = 70000; st[1].customNet = 56000; st[2].customNet = 45500;
const res = run(70000, cfg, false);
const rows = res.schedule.filter(r => r.stage !== 'Accumulation');
const r = get('toRealRate')(0.055, 0.021, 'nominal'), rw = get('toRealRate')(0.03, 0.021, 'nominal');
let prev = res.totalPeak, lostTotal = 0, lostYears = 0;
rows.forEach(row => {
  const gross = row.numDb + row.numGov + row.numWedge + row.numR1 + row.numR2 + row.numT1 + row.numT2;
  const leftover = gross - row.numTax - row.numNet;
  const draws = row.numWedge + row.numR1 + row.numR2 + row.numT1 + row.numT2;
  const wedgeStart = row.wedgeBal / (1 + rw);
  const reinvested = (row.totalBal - row.wedgeBal) / (1 + r) - (prev - draws - wedgeStart);
  const lost = leftover - reinvested;
  if (lost > 5) { lostTotal += lost; lostYears++; }
  prev = row.totalBal;
});
// What would the estate be if surplus were reinvested? (approx: grow each lost $ at r to horizon)
console.log(`3d. Modest-spending plan: ${lostYears} years drop unspent after-tax income, total $${Math.round(lostTotal).toLocaleString()} (real $). Reported estate: $${Math.round(res.finalBal).toLocaleString()}`);

// 3e. Monte Carlo return calibration vs deterministic
const gbm = get('gbmReturn');
const mean = 0.0333, vol = 0.11, N = 200000;
let sum = 0, logSum = 0;
for (let i = 0; i < N; i++) { const x = gbm(mean, vol); sum += x; logSum += Math.log(1 + x); }
console.log(`3e. GBM input ${(mean * 100).toFixed(2)}%: arithmetic mean ${(sum / N * 100).toFixed(2)}%, compound (geometric) ${((Math.exp(logSum / N) - 1) * 100).toFixed(2)}% -> deterministic ledger compounds at ${(mean * 100).toFixed(2)}%`);

// 3f. Success at exactly the deterministic ceiling (expected well below 50% given 3e)
const ceil = (() => { set('isManualIncomeMode', false); get('recalculate')(); return get('maxOptimizedS1Net'); })();
const s = get('getMcSettings')();
let wins = 0; for (let t = 0; t < 400; t++) { const p = get('buildMcPath')(s.yearsToRetire, s.totalRetireYears, s.accumRoi, s.drawRoi, s.vol, s.stressMode); const sim = run(ceil, cfg, true, p.decumRois, p.accumRois); if (!sim.depleted) wins++; }
console.log(`3f. MC success AT the deterministic ceiling ($${Math.round(ceil).toLocaleString()}): ${(wins / 4).toFixed(1)}%`);
