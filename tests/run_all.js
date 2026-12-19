const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const testsDir = __dirname;
const suites = fs.readdirSync(testsDir)
  .filter((name) => /^test.*\.js$/i.test(name))
  .sort();

let passed = 0;
let failed = 0;

console.log(`Running ${suites.length} test suites from ${testsDir}\n`);

for (const suite of suites) {
  const fullPath = path.join(testsDir, suite);
  try {
    execFileSync(process.execPath, [fullPath], { stdio: 'pipe' });
    console.log(`PASS: ${suite}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${suite}`);
    if (err.stdout) process.stdout.write(err.stdout.toString());
    if (err.stderr) process.stderr.write(err.stderr.toString());
    failed++;
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed out of ${suites.length} suites.`);
process.exit(failed > 0 ? 1 : 0);
