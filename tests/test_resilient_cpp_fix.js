const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(FILE, 'utf8');
const scriptContent = html.match(/<script>([\s\S]*?)<\/script>/)[1];

const htmlIds = new Set();
let m;
const htmlIdRegex = /\bid=['"]([^'"]+)['"]/g;
while ((m = htmlIdRegex.exec(html)) !== null) htmlIds.add(m[1]);

function buildHarness(overrides = {}, logProgress = false) {
  const elements = {};
  const mk = (id) => ({
    id, value: '', innerText: '', innerHTML: '', style: {}, className: '', disabled: false,
    addEventListener: () => {}, setAttribute: () => {}, getAttribute: () => null, appendChild: () => {},
    classList: { add: () => {}, remove: () => {}, contains: () => false }
  });
  let match;
  const inRe = /<input[^>]*id=['"]([^'"]+)['"][^>]*value=['"]([^'"]*)['"]/g;
  while ((match = inRe.exec(html)) !== null) {
    elements[match[1]] = mk(match[1]);
    elements[match[1]].value = match[2];
  }
  const selRe = /<select[^>]*id=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/select>/g;
  while ((match = selRe.exec(html)) !== null) {
    const el = mk(match[1]);
    const optMatch = match[2].match(/<option[^>]*value=['"]([^'"]*)['"][^>]*selected/) || match[2].match(/<option[^>]*value=['"]([^'"]*)['"]/);
    if (optMatch) el.value = optMatch[1];
    elements[match[1]] = el;
  }
  for (const id of htmlIds) if (!elements[id]) elements[id] = mk(id);
  for (const [k, v] of Object.entries(overrides)) {
    if (!elements[k]) elements[k] = mk(k);
    elements[k].value = String(v);
  }
  if (logProgress) {
    let lastPhase = '';
    const orig = elements['mcProgressLabel'];
    elements['mcProgressLabel'] = {
      ...orig,
      set innerText(val) {
        this._v = val;
        const phase = String(val).split('—')[0].trim();
        if (phase !== lastPhase) {
          lastPhase = phase;
          console.log('   [progress]', val);
        }
      },
      get innerText() { return this._v || ''; }
    };
  }
  const getOrMake = (id) => {
    if (!elements[id]) elements[id] = mk(id);
    return elements[id];
  };
  const sandbox = {
    document: {
      getElementById: getOrMake,
      querySelectorAll: () => [],
      createElement: () => mk('dynamic'),
      body: { appendChild: () => {}, removeChild: () => {} }
    },
    window: {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob: function() {},
    Math, parseInt, parseFloat, isNaN, isFinite, console,
    setTimeout, clearTimeout, setInterval: () => {}, alert: (msg) => { throw new Error('Alert: ' + msg); }
  };
  vm.runInContext(scriptContent + '\nwindow.__get = (n) => eval(n); window.__set = (n, v) => eval(n + " = v");', vm.createContext(sandbox));
  return { ctx: sandbox, get: sandbox.window.__get, set: sandbox.window.__set, el: getOrMake };
}

async function runTests() {
  console.log('=== Testing Resilient & MC CPP/OAS Optimization Fix ===');

  // Test 1: Retire at 50, Auto-Optimize + Auto-Solve Resilient (90% target, 150 trials)
  let savedFromTest1 = null;
  {
    const t0 = Date.now();
    const h = buildHarness({ retireAge: 50, mcRuns: 150, resilientTarget: 90, cppStrategyMode: 'optimize' }, true);
    h.get('recalculate')();
    const detCfg = h.get('currentOptimalCfg');
    const detCeiling = h.get('maxOptimizedS1Net');
    console.log('[Test 1] Retire 50 Deterministic baseline:', detCfg, 'Ceiling:', Math.round(detCeiling));

    await h.get('optimizeToResilient')();
    const resCfg = h.get('currentOptimalCfg');
    const resNet = h.get('stages')[0].customNet;
    const meterVal = parseFloat(h.el('mcMeterValue').innerText);
    const optSummary = h.el('optCppSummary').innerText;
    const optDetail = h.el('optCppDetail').innerText;
    console.log(`[Test 1] Finished in ${((Date.now()-t0)/1000).toFixed(1)}s -> CFG:`, resCfg, 'Stage 1 Net:', resNet, 'MC Rate:', meterVal + '%', 'Summary:', optSummary);

    assert(meterVal >= 90.0, `Expected MC rate >= 90%, got ${meterVal}`);
    assert(resNet > 0, 'Expected positive Resilient Stage 1 net income');
    assert(optDetail.includes('Resilient'), `Expected Resilient detail label, got: ${optDetail}`);
    assert(resCfg.p1Cpp < 70 || resCfg.p1Oas < 70, `Expected earlier CPP/OAS than deterministic 70/70, got ${JSON.stringify(resCfg)}`);
    savedFromTest1 = h.get('getProfileData')();
    console.log('PASS Test 1: Auto-Solve Resilient found higher-survival earlier CPP/OAS timing.');
  }

  // Test 2: Custom Manual mode ($95,000/yr at age 50) + Run Stress Test with Auto-Optimize
  {
    const h = buildHarness({ retireAge: 50, mcRuns: 150, cppStrategyMode: 'optimize' });
    h.get('recalculate')();
    h.el('stageIncomeInput_0').value = '95000';
    h.get('applyManualUpdate')();

    const preCfg = h.get('currentOptimalCfg');
    console.log('[Test 2] Pre-MC Custom Mode CFG:', preCfg);

    await h.get('runMonteCarloSimulation')();
    const postCfg = h.get('currentOptimalCfg');
    const meterVal = parseFloat(h.el('mcMeterValue').innerText);
    const optDetail = h.el('optCppDetail').innerText;
    console.log('[Test 2] Post-MC Custom Mode CFG:', postCfg, 'MC Rate:', meterVal + '%', 'Detail:', optDetail);

    assert(meterVal >= 85.0, `Expected >= 85% win rate after MC CPP optimization at $95k, got ${meterVal}%`);
    assert(h.get('isMcCppOptimized') === true, 'Expected isMcCppOptimized === true');
    assert(optDetail.includes('Monte Carlo survival'), `Expected Monte Carlo survival detail, got: ${optDetail}`);
    console.log('PASS Test 2: Custom spending stress test automatically found & applied optimal CPP/OAS under volatility.');
  }

  // Test 3: Explicit strategy ('delayBoth70') must NOT be overridden by Auto-Solve Resilient
  {
    const h = buildHarness({ retireAge: 50, mcRuns: 150, resilientTarget: 90, cppStrategyMode: 'delayBoth70' });
    h.get('recalculate')();
    await h.get('optimizeToResilient')();
    const resCfg = h.get('currentOptimalCfg');
    assert.strictEqual(JSON.stringify(resCfg), JSON.stringify({ p1Cpp: 70, p2Cpp: 70, p1Oas: 70, p2Oas: 70 }));
    console.log('[Test 3] Delay Both 70 Resilient Stage 1 Net:', h.get('stages')[0].customNet);
    console.log('PASS Test 3: Explicit user CPP/OAS choice is strictly preserved.');
  }

  // Test 4: Save/Load JSON preserves MC-optimized currentOptimalCfg
  {
    const h2 = buildHarness();
    h2.get('applyProfileData')(JSON.parse(JSON.stringify(savedFromTest1)));
    assert.strictEqual(JSON.stringify(h2.get('currentOptimalCfg')), JSON.stringify(savedFromTest1.currentOptimalCfg));
    assert.strictEqual(h2.get('isMcCppOptimized'), savedFromTest1.isMcCppOptimized);
    console.log('PASS Test 4: JSON profile save/load preserves MC-optimized CPP/OAS configuration.');
  }

  console.log('\nALL RESILIENT & MC CPP/OAS TESTS PASSED!');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
