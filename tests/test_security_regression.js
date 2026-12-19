const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');
const html = fs.readFileSync(FILE, 'utf8');
const scriptContent = html.match(/<script>([\s\S]*?)<\/script>/)[1];

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}\n  -> ${err.message}`);
    failed++;
  }
}

function buildSecHarness() {
  const htmlIds = new Set();
  const idRx = /\bid=['"]([^'"]+)['"]/g;
  let m;
  while ((m = idRx.exec(html)) !== null) htmlIds.add(m[1]);

  const elements = {};
  const mk = (id) => ({
    id,
    value: '',
    innerText: '',
    innerHTML: '',
    style: {},
    className: '',
    disabled: false,
    children: [],
    dataset: {},
    offsetWidth: 260,
    offsetHeight: 150,
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    appendChild(c) { this.children.push(c); },
    removeChild() {},
    click() {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    }
  });

  for (const mm of html.matchAll(/<input[^>]*id=['"]([^'"]+)['"][^>]*value=['"]([^'"]*)['"]/g)) {
    elements[mm[1]] = Object.assign(mk(mm[1]), { value: mm[2] });
  }
  for (const mm of html.matchAll(/<select[^>]*id=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/select>/g)) {
    const o = mm[2].match(/<option[^>]*value=['"]([^'"]*)['"][^>]*selected/) || mm[2].match(/<option[^>]*value=['"]([^'"]*)['"]/);
    elements[mm[1]] = Object.assign(mk(mm[1]), { value: o ? o[1] : '' });
  }
  for (const id of htmlIds) if (!elements[id]) elements[id] = mk(id);

  let capturedCsv = '';
  let capturedJson = '';
  let lastAlert = '';
  const createdBlobs = [];

  class MockBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.opts = opts;
      const text = parts.join('');
      if (opts && opts.type && opts.type.includes('csv')) capturedCsv = text;
      if (opts && opts.type && opts.type.includes('json')) capturedJson = text;
      createdBlobs.push({ text, opts });
    }
  }

  class MockFileReader {
    readAsText(file) {
      if (typeof this.onload === 'function') {
        this.onload({ target: { result: file._content } });
      }
    }
  }

  const document = {
    getElementById: (id) => elements[id] || (elements[id] = mk(id)),
    querySelectorAll: () => [],
    createElement: (tag) => mk('tag_' + tag),
    body: { appendChild: () => {}, removeChild: () => {} }
  };

  const ctx = {
    document,
    window: { document },
    Blob: MockBlob,
    FileReader: MockFileReader,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    console,
    Math, parseFloat, parseInt, isNaN, isFinite, Number, String, Boolean,
    JSON, Array, Object, Set, Map, Date, Error,
    setTimeout: (fn) => fn(),
    alert: (msg) => { lastAlert = String(msg); }
  };
  vm.createContext(ctx);
  vm.runInContext(scriptContent, ctx);

  return {
    ctx,
    eval: (expr) => vm.runInContext(expr, ctx),
    el: (id) => elements[id],
    getCsv: () => capturedCsv,
    getJson: () => capturedJson,
    getAlert: () => lastAlert,
    clearAlert: () => { lastAlert = ''; }
  };
}

// 1. Static Security Posture: CSP, Offline Isolation, Trusted Help-Link Allowlist, Zero Inline Event Handlers
test('Static HTML enforces offline CSP, zero external asset loads, allowlisted help links, and zero inline event attributes', () => {
  const cspMatch = html.match(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content="([^"]+)"/i);
  assert(cspMatch, 'Missing Content-Security-Policy meta tag');
  const csp = cspMatch[1];
  ["default-src 'none'", "connect-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"].forEach(dir => {
    assert(csp.includes(dir), `CSP missing directive: ${dir}`);
  });
  assert(!csp.includes('frame-ancestors'), 'CSP meta tag must not include frame-ancestors (unsupported in <meta>)');
  assert(!/\son[a-z]+\s*=/i.test(html), 'Found inline event handler attribute (onclick/onchange/oninput/etc.) in document');
  // Zero external script/img/stylesheet/fetch/XHR/CSS-url resource loading
  assert(!/<(?:script|img|iframe|object|embed|source|audio|video)\b[^>]*\bsrc\s*=\s*["']https?:/i.test(html), 'Found external media/script src URL');
  assert(!/<link\b[^>]*\bhref\s*=\s*["']https?:/i.test(html), 'Found external <link> href URL');
  assert(!/\bfetch\s*\(|XMLHttpRequest|url\(\s*["']?https?:/i.test(html), 'Found network request or external CSS url()');
  // Every URL in the document must be HTTPS and on the explicit Canadian help-link allowlist
  const allowedDomains = new Set(['www.canada.ca', 'www.taxtips.ca', 'help.wealthsimple.com', 'www.youtube.com']);
  const foundUrls = html.match(/https?:\/\/[^\s"'<>`]+/gi) || [];
  assert(foundUrls.length >= 10, `Expected curated Canadian help URLs, found ${foundUrls.length}`);
  foundUrls.forEach(u => {
    const parsed = new URL(u);
    assert.strictEqual(parsed.protocol, 'https:', `Non-HTTPS URL disallowed: ${u}`);
    assert(allowedDomains.has(parsed.hostname), `Untrusted URL domain disallowed: ${u}`);
  });
  assert(!/\beval\s*\(|new\s+Function\s*\(/i.test(scriptContent), 'Found dynamic code execution (eval / new Function)');
});

// 2. DOM XSS & SVG Injection Neutralization across all innerHTML/SVG sinks
test('DOM XSS and SVG injection payloads in names, stage titles, and stage ratios are escaped safely', () => {
  const h = buildSecHarness();
  const xssP1 = '<img src=x onerror=alert(1)>';
  const xssP2 = '</title><svg onload=alert(2)>';
  const xssStage = 'Go-Go " <script>alert(3)</script>';

  h.ctx.applyProfileData({
    p1Name: xssP1,
    p2Name: xssP2,
    stages: [
      { name: xssStage, duration: 10, pct: '100"><img src=y onerror=alert(4)>', customNet: null },
      { name: 'Late', duration: 0, pct: '80" onfocus="alert(5)', customNet: null }
    ]
  });

  // Trigger chart tooltip hover on bar 0
  const svg = h.el('incomeChart');
  assert(typeof svg.onmousemove === 'function', 'svg.onmousemove handler missing');
  svg.onmousemove({
    target: {
      classList: { contains: (c) => c === 'chart-hover-node' },
      getAttribute: (a) => a === 'data-idx' ? '0' : null
    },
    clientX: 300,
    clientY: 200
  });

  const sinks = [
    ['stagesEditorContainer', h.el('stagesEditorContainer').innerHTML],
    ['stagesCardsStrip', h.el('stagesCardsStrip').innerHTML],
    ['incomeChart', h.el('incomeChart').innerHTML],
    ['chartTooltip', h.el('chartTooltip').innerHTML],
    ['ledgerRow', h.el('ledgerBody').children[8] ? h.el('ledgerBody').children[8].innerHTML : '']
  ];

  sinks.forEach(([sinkName, content]) => {
    assert(!/<img\b/i.test(content), `Unescaped <img> tag found in ${sinkName}`);
    assert(!/<script\b/i.test(content), `Unescaped <script> tag found in ${sinkName}`);
    assert(!/<svg\b[^>]*onload/i.test(content), `Unescaped <svg onload> found in ${sinkName}`);
    assert(!/<[a-z][^>]*\son(?:error|focus|load|click|mouseover)\s*=/i.test(content), `Unescaped inline event attribute leaked into ${sinkName}`);
  });

  // Confirm escaped text exists cleanly rather than dropped silently
  assert(h.el('chartTooltip').innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'), 'Expected escaped P1 name in tooltip');
  assert(h.el('stagesCardsStrip').innerHTML.includes('&lt;script&gt;alert(3)&lt;/script&gt;'), 'Expected escaped stage name in stage summary card');
});

// 3. CSV Formula / Spreadsheet Injection Neutralization
test('exportLedgerCSV neutralizes leading formula triggers (=, +, -, @, tab, CR) and escapes internal quotes', () => {
  const h = buildSecHarness();
  h.el('p1Name').value = '=cmd|"/C calc"!A0';
  h.el('p2Name').value = '+HYPERLINK("evil","click")';
  h.ctx.stages = [
    { name: '@SUM(1+1)"injected', duration: 10, pct: 100, customNet: null },
    { name: '-2+3', duration: 10, pct: 80, customNet: null },
    { name: '\t=1+1', duration: 0, pct: 65, customNet: null }
  ];
  h.ctx.recalculate();
  h.ctx.exportLedgerCSV();

  const csv = h.getCsv();
  const lines = csv.split('\n').filter(Boolean);
  assert(lines.length > 5, 'Expected populated CSV output');

  const header = lines[0];
  assert(header.includes(`"'=cmd|""/C calc""!A0 RRSP Draw"`), `Expected quote-escaped & formula-neutralized P1 header: ${header}`);
  assert(header.includes(`"'+HYPERLINK(""evil"",""click"") RRSP/DPSP Draw"`), `Expected formula-neutralized P2 header: ${header}`);

  // Stage column cells look like "Stage 1: @SUM(1+1)""injected ($...)" or raw leading triggers if stage starts with trigger
  // Also test stage string directly via escapeCsvCell
  assert.strictEqual(h.ctx.escapeCsvCell('=1+1'), `"'=1+1"`);
  assert.strictEqual(h.ctx.escapeCsvCell('+cmd'), `"'+cmd"`);
  assert.strictEqual(h.ctx.escapeCsvCell('-cmd'), `"'-cmd"`);
  assert.strictEqual(h.ctx.escapeCsvCell('@SUM'), `"'@SUM"`);
  assert.strictEqual(h.ctx.escapeCsvCell('\t=foo'), `"'\t=foo"`);
  assert.strictEqual(h.ctx.escapeCsvCell('\r=foo'), `"'\r=foo"`);
  assert.strictEqual(h.ctx.escapeCsvCell('Normal "Stage" Name'), `"Normal ""Stage"" Name"`);
});

// 4. Prototype Pollution & Malformed JSON Import Hardening
test('importProfileJSON rejects oversized files, non-object JSON, and strips __proto__/constructor/prototype keys', () => {
  const h = buildSecHarness();

  // 4a. Oversized file (> 1 MB)
  h.clearAlert();
  const evtLarge = {
    target: {
      files: [{ size: 2 * 1024 * 1024, _content: '{}' }],
      value: 'big.json'
    }
  };
  h.ctx.importProfileJSON(evtLarge);
  assert(h.getAlert().includes('1 MB'), `Expected size-limit alert, got: ${h.getAlert()}`);
  assert.strictEqual(evtLarge.target.value, '', 'File input value should reset after rejection');

  // 4b. Prototype pollution payload inside JSON string
  h.clearAlert();
  const protoPayload = '{"__proto__":{"pollutedProp":true},"constructor":{"prototype":{"pollutedCtor":true}},"p1Name":"Alice"}';
  h.ctx.importProfileJSON({
    target: {
      files: [{ size: protoPayload.length, _content: protoPayload }],
      value: 'proto.json'
    }
  });
  assert.strictEqual(({}).pollutedProp, undefined, 'Object.prototype must not be polluted by __proto__ key');
  assert.strictEqual(({}).pollutedCtor, undefined, 'Object.prototype must not be polluted by constructor key');
  assert.strictEqual(h.el('p1Name').value, 'Alice');

  // 4c. Array root rejection
  h.clearAlert();
  h.ctx.importProfileJSON({
    target: {
      files: [{ size: 10, _content: '[1,2,3]' }],
      value: 'arr.json'
    }
  });
  assert(h.getAlert().includes('Invalid JSON'), 'Array root JSON should be rejected cleanly');
});

// 5. Numeric Clamping, Stage Bounds & DoS Protection in applyProfileData
test('applyProfileData clamps extreme horizon/ages/stages and rejects malformed stage entries without crashing', () => {
  const h = buildSecHarness();

  const hugeStages = [];
  for (let i = 0; i < 40; i++) {
    hugeStages.push({ name: `S${i}`, duration: 999, pct: 9999, customNet: 999999999 });
  }
  hugeStages[0] = { duration: 'bad', pct: 'oops', customNet: 'bad' }; // missing name + invalid numbers

  h.ctx.applyProfileData({
    lifeExpect: 999999,
    retireAge: -20,
    p1CurrentAge: 5,
    p1Name: 'A'.repeat(200) + '\u0000\u0007',
    isManualIncomeMode: 'truthy-string',
    currentOptimalCfg: { p1Cpp: 12, p2Cpp: 99, p1Oas: 50, p2Oas: 88, extraEvilKey: 123 },
    stages: hugeStages
  });

  assert.strictEqual(h.el('lifeExpect').value, '105', 'lifeExpect must clamp to max 105');
  assert.strictEqual(h.el('retireAge').value, '30', 'retireAge must clamp to min 30');
  assert.strictEqual(h.el('p1CurrentAge').value, '18', 'p1CurrentAge must clamp to min 18');
  assert.strictEqual(h.el('p1Name').value.length, 80, 'p1Name must truncate control chars & cap at 80 chars');
  const finalStages = h.eval('stages');
  const finalOptCfg = h.eval('currentOptimalCfg');
  assert(finalStages.length <= 15, `Stage count must be capped at 15, got ${finalStages.length}`);
  assert.strictEqual(finalStages[0].name, 'Stage 1', 'Missing stage name must fall back safely');
  assert.strictEqual(finalStages[0].pct, 100, 'Base stage pct must remain 100');
  assert.strictEqual(finalStages[1].duration, 60, 'Stage duration must clamp to <= 60');
  assert.strictEqual(finalStages[1].pct, 250, 'Stage pct must clamp to <= 250');
  assert.strictEqual(finalOptCfg.extraEvilKey, undefined, 'Unexpected keys in currentOptimalCfg must be dropped');
  assert.strictEqual(finalOptCfg.p1Cpp, 60);
  assert.strictEqual(finalOptCfg.p2Cpp, 70);
  assert.strictEqual(finalOptCfg.p1Oas, 65);
  assert.strictEqual(finalOptCfg.p2Oas, 70);
});

// 6. Numeric Overflow (1e500/Infinity/NaN), Negative Balance & Invalid Enum Fuzzing
test('Fuzz check: Infinity, NaN, negative balances, and invalid enum strings never corrupt cards, SVG, or CSV', () => {
  const h = buildSecHarness();
  const prevBasis = h.el('returnBasis').value;
  const prevMcRuns = h.el('mcRuns').value;
  const prevGuard = h.el('guardrailMode').value;
  const prevP1Rrsp = h.el('p1Rrsp').value;
  const prevP1Tfsa = h.el('p1Tfsa').value;

  h.ctx.applyProfileData({
    p1Rrsp: '1e500',          // Infinity string
    p2Rrsp: '-999999',        // negative balance
    p1Tfsa: 'NaN',            // NaN string
    p2Dpsp: 1e308,            // huge finite IEEE 754 float -> clamped to 1e8
    p1RrspMonthly: -5000,     // negative monthly contrib -> 0
    returnBasis: 'evil_mode', // invalid enum
    mcRuns: '99999999',       // invalid DoS MC count
    guardrailMode: 'badval',  // invalid guardrail
    locMode: '<svg onload=alert(1)>', // invalid Standby LOC enum
    locInterestRate: '-10',   // negative rate -> clamp 0
    locLtvPct: '1e500',       // Infinity LTV -> reject
    survivorScenario: 'p99_999',
    survivorSpendPct: '1.00',
    pre65HealthCost: 'not-a-number'
  });

  assert.strictEqual(h.el('p1Rrsp').value, prevP1Rrsp, 'Infinity string "1e500" must be rejected');
  assert.strictEqual(h.el('p2Rrsp').value, '0', 'Negative p2Rrsp must clamp to 0');
  assert.strictEqual(h.el('p1Tfsa').value, prevP1Tfsa, '"NaN" string must be rejected');
  assert.strictEqual(h.el('p2Dpsp').value, '100000000', 'Huge finite balance must clamp to $100M');
  assert.strictEqual(h.el('p1RrspMonthly').value, '0', 'Negative monthly contribution must clamp to 0');

  assert.strictEqual(h.el('returnBasis').value, prevBasis, 'Invalid returnBasis enum must be rejected');
  assert.strictEqual(h.el('mcRuns').value, prevMcRuns, 'Invalid mcRuns DoS count must be rejected');
  assert.strictEqual(h.el('guardrailMode').value, prevGuard, 'Invalid guardrailMode enum must be rejected');
  assert.strictEqual(h.el('locMode').value, 'off', 'Invalid locMode enum must be rejected');
  assert.strictEqual(h.el('locInterestRate').value, '0', 'Negative locInterestRate must clamp to 0');
  assert.strictEqual(h.el('locLtvPct').value, '35', 'Infinity locLtvPct must be rejected');
  assert.strictEqual(h.el('survivorScenario').value, 'none', 'Invalid survivorScenario enum must be rejected');
  assert.strictEqual(h.el('survivorSpendPct').value, '1.00', 'Valid survivorSpendPct "1.00" must be preserved');

  // Verify rendered cards, SVG, and CSV contain NO "NaN" or "Infinity"
  assert(!/NaN|Infinity/i.test(h.el('totalRetireBal').innerText), `Corrupt totalRetireBal: ${h.el('totalRetireBal').innerText}`);
  assert(!/NaN|Infinity/i.test(h.el('stage1Net').innerText), `Corrupt stage1Net: ${h.el('stage1Net').innerText}`);
  assert(!/NaN|Infinity/i.test(h.el('locRealSub').innerText), `Corrupt locRealSub: ${h.el('locRealSub').innerText}`);
  assert(!/NaN|Infinity/i.test(h.el('incomeChart').innerHTML), 'Found NaN or Infinity inside SVG chart markup');

  h.ctx.exportLedgerCSV();
  assert(!/NaN|Infinity/i.test(h.getCsv()), 'Found NaN or Infinity inside exported CSV');
  assert.strictEqual(h.ctx.formatCurr(Infinity), '$0');
  assert.strictEqual(h.ctx.formatCurr(NaN), '$0');
});

// 7. End-to-End Combined Attack JSON Upload Payload -> Safe CSV Export Inspection
test('Combined attack scenario JSON import produces sanitized CSV headers/rows with zero NaN/Infinity', () => {
  const h = buildSecHarness();
  const payload = JSON.stringify({
    timestamp: '2026-11-13T00:00:00Z',
    version: '8.1.0',
    p1Name: `=cmd|'/C calc'!A0 <img src=x onerror="window.__uploadXss=true">`,
    p2Name: `+HYPERLINK("http://evil","x") </title><script>window.__svgXss=true</script>`,
    retireAge: 52,
    lifeExpect: 999999,
    p1Rrsp: '1e500',
    p2Rrsp: -250000,
    p1Tfsa: 'NaN',
    p2Dpsp: 5000000000,
    returnBasis: 'evil_basis',
    mcRuns: '9999999',
    guardrailMode: 'hack',
    locMode: 'standby"><script>alert(9)</script>',
    locInterestRate: 9999,
    locLtvPct: -200,
    survivorScenario: 'p1_75',
    survivorSpendPct: '1.00',
    stages: Array.from({ length: 17 }, (_, i) => ({
      name: i === 0 ? '@SUM(1+1)" <img src=z onerror=alert(1)>' : `Stage ${i + 1}`,
      duration: i === 0 ? 10 : (i === 16 ? 0 : 5),
      pct: i === 0 ? '100"><script>alert(2)</script>' : 80,
      customNet: null
    }))
  }).replace('{', '{"__proto__":{"pollutedFromUpload":true},"constructor":{"prototype":{"pollutedCtorUpload":true}},');

  h.ctx.importProfileJSON({
    target: {
      files: [{ size: payload.length, _content: payload }],
      value: 'malicious_attack_scenario.json'
    }
  });
  h.ctx.exportLedgerCSV();

  const csv = h.getCsv();
  const lines = csv.split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 62, `Expected header + 61 rows (ages 45..105), got ${lines.length}`);
  assert(lines[0].includes('"\'=cmd|'), `P1 header must neutralize leading =cmd: ${lines[0]}`);
  assert(lines[0].includes('"\'+HYPERLINK(""http://evil"",""x"")'), `P2 header must neutralize leading +HYPERLINK: ${lines[0]}`);
  assert(lines[0].includes('Standby LOC Draw') && lines[0].includes('LOC Debt Balance'), 'CSV header must preserve new Standby LOC columns safely');
  assert.strictEqual(h.el('locMode').value, 'off', 'Attack JSON locMode XSS payload must be rejected');
  assert.strictEqual(h.el('locInterestRate').value, '20', 'Attack JSON locInterestRate must clamp to 20');
  assert.strictEqual(h.el('locLtvPct').value, '10', 'Negative attack JSON locLtvPct must clamp to 10');
  assert(!/NaN|Infinity/i.test(csv), 'CSV must not contain NaN or Infinity after attack JSON import');
});

// 8. Interactive Canadian Help Popover Coverage & URL Security
test('All data-help buttons map to valid HELP_TOPICS entries with safe HTTPS target=_blank noopener links', () => {
  const h = buildSecHarness();
  const keysInHtml = [...html.matchAll(/data-help="([^"]+)"/g)].map(m => m[1]);
  assert(keysInHtml.length >= 14, `Expected >=14 help icons, found ${keysInHtml.length}`);
  const topics = h.eval('HELP_TOPICS');
  const uniqueKeys = [...new Set(keysInHtml)];
  uniqueKeys.forEach(k => {
    assert(topics[k], `Missing HELP_TOPICS entry for data-help="${k}"`);
    const rendered = h.ctx.renderHelpPopoverContent(k);
    assert(rendered.includes('help-pop-title') && rendered.includes('help-pop-body'), `Incomplete popover markup for "${k}"`);
    const anchorMatches = rendered.match(/<a\b[^>]*>/gi) || [];
    assert(anchorMatches.length >= 1, `Expected at least 1 reference link for "${k}"`);
    anchorMatches.forEach(a => {
      assert(a.includes('target="_blank"'), `Link missing target="_blank" in "${k}": ${a}`);
      assert(a.includes('rel="noopener noreferrer"'), `Link missing rel="noopener noreferrer" in "${k}": ${a}`);
    });
  });
  // Verify helper rejects non-https, javascript:, and untrusted domains
  assert.strictEqual(h.ctx.isSafeTrustedHelpUrl('https://www.canada.ca/en.html'), true);
  assert.strictEqual(h.ctx.isSafeTrustedHelpUrl('http://www.canada.ca/en.html'), false);
  assert.strictEqual(h.ctx.isSafeTrustedHelpUrl('javascript:alert(1)'), false);
  assert.strictEqual(h.ctx.isSafeTrustedHelpUrl('https://evil.example.com/phish'), false);
});

console.log(`\nSecurity Summary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
