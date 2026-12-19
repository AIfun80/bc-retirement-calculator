// PART 1: Unit tests vs. independent hand calculations
const { load } = require('./harness');
const { get } = load();
const tax = get('calculateIndividualBcTax');
const couple = get('calculateCoupleTax');
const cpp = get('computeAdjustedCpp');
const oas = get('getOasFactor');
const rrif = get('getRrifMinRate');
const toReal = get('toRealRate');

let pass = 0, fail = 0;
function check(name, actual, expected, tol = 0.02) {
  const ok = Math.abs(actual - expected) <= tol;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: got ${actual.toFixed(2)}, expected ${expected.toFixed(2)}`);
}

// --- Hand-calculated expectations (2026 parameters as coded) ---
// T1: $50,000, under 65, no pension, spouse high income
const t1 = (50000 * 0.14 - 16452 * 0.14) + (50000 * 0.056 - 13216 * 0.056);
check('Individual tax $50k (<65)', tax(50000, false, 0, 0, 999999), t1);

// T2: $100,000, age 66, $40k eligible pension, $8,760 OAS (clawback applies)
const fedGross2 = 58523 * 0.14 + (100000 - 58523) * 0.205;
const fedAge2 = Math.max(0, 8790 - (100000 - 44325) * 0.15) * 0.14;
const fed2 = fedGross2 - 16452 * 0.14 - fedAge2 - 2000 * 0.14;
const bcGross2 = 50363 * 0.056 + (100000 - 50363) * 0.077;
const bcAge2 = Math.max(0, 5600 - (100000 - 40000) * 0.075) * 0.056;
const bc2 = bcGross2 - 13216 * 0.056 - bcAge2 - 1000 * 0.056;
const claw2 = (100000 - 95323) * 0.15;
check('Individual tax $100k (66, pension, OAS clawback)', tax(100000, true, 40000, 8760, 999999), fed2 + bc2 + claw2);

// T3: OAS clawback capped at OAS received
const t3 = tax(250000, true, 0, 9000, 999999) - tax(250000, true, 0, 0, 999999);
check('OAS clawback capped at full OAS ($9,000)', t3, 9000);

// T4: Couple, both 55, P1 DB pension $60k, P2 $0 -> DB splittable pre-65 -> 30k/30k
const each = (30000 * 0.14 - 16452 * 0.14 - 2000 * 0.14) + (30000 * 0.056 - 13216 * 0.056 - 1000 * 0.056);
const c4 = couple(60000, 0, 55, 55, 60000, 0, 0, 0, 0, 0);
check('Couple: $60k DB split pre-65 (total tax)', c4.totalTax, 2 * each);
check('Couple: $60k DB split -> P1 income', c4.inc1, 30000);

// T5: Couple, both 55, P1 RRSP $60k (NOT a DB) -> no split allowed pre-65; P1 gets spousal credit
const fed5 = 58523 * 0.14 + (60000 - 58523) * 0.205 - 16452 * 0.14 - 16452 * 0.14;
const bc5 = 50363 * 0.056 + (60000 - 50363) * 0.077 - 13216 * 0.056 - 11317 * 0.056;
const c5 = couple(60000, 0, 55, 55, 0, 0, 60000, 0, 0, 0);
check('Couple: $60k RRSP pre-65 not splittable (tax)', c5.totalTax, fed5 + bc5);
check('Couple: $60k RRSP pre-65 -> P1 keeps all income', c5.inc1, 60000);

// T6: Same RRSP at 66 -> becomes splittable
const c6 = couple(60000, 0, 66, 66, 0, 0, 60000, 0, 0, 0);
console.log(`INFO  Couple: $60k RRIF at 66 split -> P1 income ${c6.inc1.toFixed(0)} (expect 30000)`);
check('Couple: $60k RRIF at 66 split -> P1 income', c6.inc1, 30000);

// CPP (hand-calculated)
check('CPP $1,000 at 65, worked to 65', cpp(1000, 65, 65), 1000);
check('CPP $1,000 at 60, worked to 65 (-36%)', cpp(1000, 65, 60), 640);
check('CPP $1,000 at 70, worked to 65 (+42%)', cpp(1000, 65, 70), 1420);
const contrib = 47, drop = contrib * 0.17, den = contrib - drop, unabs = 13 - drop;
check('CPP $1,000 at 65, retired at 52 (dropout dilution)', cpp(1000, 52, 65), 1000 * (den - unabs) / den);

// OAS
check('OAS factor start 70', oas(70, 70), 1.36, 1e-9);
check('OAS factor start 65, age 75 (+10%)', oas(65, 75), 1.10, 1e-9);
check('OAS factor start 70, age 76', oas(70, 76), 1.496, 1e-9);

// Real returns (Fisher)
check('Real return 7% nominal, 2.1% CPI (x1000)', toReal(0.07, 0.021, 'nominal') * 1000, (1.07 / 1.021 - 1) * 1000, 1e-6);

// RRIF table vs CRA prescribed factors (age at Jan 1)
const cra = { 71: 5.28, 72: 5.40, 73: 5.53, 74: 5.67, 75: 5.82, 80: 6.82, 85: 8.51, 90: 11.92, 94: 18.79, 95: 20.00 };
for (const [a, r] of Object.entries(cra)) check(`RRIF factor age ${a}`, rrif(+a) * 100, r, 1e-9);

console.log(`\nPART 1 RESULT: ${pass} passed, ${fail} failed`);
