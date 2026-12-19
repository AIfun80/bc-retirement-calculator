const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'bc-early-retirement-optimizer-v8.html');
const INDEX_PATH = path.join(ROOT, 'index.html');
const GITIGNORE_PATH = path.join(ROOT, '.gitignore');
const NOJEKYLL_PATH = path.join(ROOT, '.nojekyll');

const html = fs.readFileSync(HTML_PATH, 'utf8');
const scriptContent = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    _dump: () => Object.fromEntries(store.entries())
  };
}

function createHarness(opts = {}) {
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
    clicked: 0,
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener(type, fn) {
      if (!this._listeners) this._listeners = {};
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    },
    appendChild(c) { this.children.push(c); },
    removeChild() {},
    click() { this.clicked++; },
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

  let alerts = [];
  let exportedBlobs = [];
  class MockBlob {
    constructor(parts, blobOpts) {
      exportedBlobs.push({ text: parts.join(''), opts: blobOpts });
    }
  }

  const windowObj = {
    localStorage: opts.localStorage || null,
    showSaveFilePicker: opts.showSaveFilePicker,
    showOpenFilePicker: opts.showOpenFilePicker
  };

  const document = {
    getElementById: (id) => elements[id] || (elements[id] = mk(id)),
    querySelectorAll: () => [],
    createElement: (tag) => mk('tag_' + tag),
    body: { appendChild: () => {}, removeChild: () => {} }
  };
  windowObj.document = document;

  const ctx = {
    document,
    window: windowObj,
    localStorage: opts.localStorage || undefined,
    Blob: MockBlob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    confirm: opts.confirm || (() => true),
    alert: (msg) => { alerts.push(String(msg)); },
    console,
    Math, parseFloat, parseInt, isNaN, isFinite, Number, String, Boolean,
    JSON, Array, Object, Set, Map, Date, Error,
    setTimeout: (fn) => fn()
  };

  vm.createContext(ctx);
  vm.runInContext(scriptContent, ctx);

  return {
    ctx,
    el: (id) => elements[id],
    get: (expr) => vm.runInContext(expr, ctx),
    alerts,
    exportedBlobs
  };
}

let passed = 0;
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log('PASS:', name);
    passed++;
  } catch (err) {
    console.error('FAIL:', name, '-', err.stack || err.message);
    process.exit(1);
  }
}

(async () => {
  console.log('=== Test Suite: Browser Auto-Save, In-Place File Save & GitHub Pages Security ===');

  // 1. Pristine load does not write defaults to localStorage; editing auto-saves and restores cleanly
  await checkAsync('Auto-save stays empty on pristine visit, saves on edit, and restores on reload', async () => {
    const ls = createMockLocalStorage();
    const h1 = createHarness({ localStorage: ls });
    assert.strictEqual(ls.getItem('bc_early_retire_v8_autosave'), null, 'Pristine load must not pollute localStorage');
    assert(h1.el('saveStatusIndicator').innerText.includes('Default profile'), 'Status should indicate default profile');

    h1.el('retireAge').value = '49';
    h1.el('p1Name').value = 'Alex';
    h1.el('p2Rrsp').value = '625000';
    h1.ctx.recalculate();

    const savedRaw = ls.getItem('bc_early_retire_v8_autosave');
    assert(savedRaw, 'recalculate() must persist to localStorage after autosaveReady');
    assert(h1.el('saveStatusIndicator').innerText.includes('Auto-saved locally'), 'Status should reflect browser auto-save');

    // Simulate page reload with the same localStorage
    const h2 = createHarness({ localStorage: ls });
    assert.strictEqual(h2.el('retireAge').value, '49', 'Reload must restore retireAge');
    assert.strictEqual(h2.el('p1Name').value, 'Alex', 'Reload must restore p1Name');
    assert.strictEqual(h2.el('p2Rrsp').value, '625000', 'Reload must restore p2Rrsp');
  });

  // 2. Tampered / XSS / prototype-pollution / corrupt JSON in localStorage is neutralized cleanly
  await checkAsync('Tampered and corrupt localStorage payloads are sanitized or cleared cleanly', async () => {
    const badJsonLs = createMockLocalStorage({ bc_early_retire_v8_autosave: '{not valid json' });
    const hBad = createHarness({ localStorage: badJsonLs });
    assert.strictEqual(badJsonLs.getItem('bc_early_retire_v8_autosave'), null, 'Corrupt auto-save must be cleared');
    assert.strictEqual(hBad.el('retireAge').value, '52', 'Falls back cleanly to defaults');

    const hostilePayload = '{"version":"8.1.0","__proto__":{"polluted":true},"retireAge":999,"p2Rrsp":-500,"p1Rrsp":"NaN","locMode":"evil","p1Name":"<script>x</script>","stages":[{"name":"Go","duration":10,"pct":100}]}';
    const hostileLs = createMockLocalStorage({ bc_early_retire_v8_autosave: hostilePayload });
    const hHostile = createHarness({ localStorage: hostileLs });
    assert.strictEqual(({}).polluted, undefined, 'Prototype must remain unpolluted');
    assert.strictEqual(hHostile.el('retireAge').value, '85', 'Out-of-range retireAge must clamp to 85');
    assert.strictEqual(hHostile.el('p2Rrsp').value, '0', 'Negative p2Rrsp must clamp to 0');
    assert.strictEqual(hHostile.el('locMode').value, 'off', 'Invalid enum must be rejected');
  });

  // 3. Reset to Defaults clears localStorage, unlinks file handle, restores defaults
  await checkAsync('resetToDefaults clears localStorage and restores PROFILE_FIELD_DEFAULTS', async () => {
    const ls = createMockLocalStorage();
    const h = createHarness({ localStorage: ls, confirm: () => true });
    h.el('retireAge').value = '48';
    h.el('p1Name').value = 'Custom';
    h.get('stages').push({ name: 'Extra', duration: 0, pct: 50, customNet: 50000 });
    h.ctx.recalculate();
    assert(ls.getItem('bc_early_retire_v8_autosave'));

    h.ctx.resetToDefaults();
    assert.strictEqual(ls.getItem('bc_early_retire_v8_autosave'), null, 'Reset must clear localStorage');
    assert.strictEqual(h.el('retireAge').value, '52');
    assert.strictEqual(h.el('p1Name').value, 'Partner 1 (DB Pension)');
    assert.strictEqual(h.get('stages.length'), 3);
    assert.strictEqual(h.get('activeFileHandle'), null);
    assert(h.el('saveStatusIndicator').innerText.includes('Default profile'));
  });

  // 4. File System Access API: Open -> Link -> Dirty -> In-Place Save -> Save As -> Abort -> Size Limit -> XSS Filename
  await checkAsync('File System Access API links, saves in place, handles Save As, AbortError, and 1MB limit', async () => {
    const ls = createMockLocalStorage();
    let writtenContents = [];
    let savePickerCalls = 0;
    let openPickerCalls = 0;

    const handleA = {
      name: 'household_<img src=x onerror=alert(1)>.json',
      getFile: async () => ({
        name: 'household_<img src=x onerror=alert(1)>.json',
        size: 200,
        text: async () => JSON.stringify({
          version: '8.1.0',
          retireAge: '50',
          p1Name: 'Sam',
          p2Name: 'Jordan',
          stages: [{ name: 'Go', duration: 0, pct: 100 }]
        })
      }),
      createWritable: async () => ({
        write: async (data) => { writtenContents.push({ target: 'A', data }); },
        close: async () => {}
      })
    };
    const handleB = {
      name: 'scenario_copy.json',
      createWritable: async () => ({
        write: async (data) => { writtenContents.push({ target: 'B', data }); },
        close: async () => {}
      })
    };

    const h = createHarness({
      localStorage: ls,
      showOpenFilePicker: async () => { openPickerCalls++; return [handleA]; },
      showSaveFilePicker: async () => { savePickerCalls++; return handleB; }
    });

    await h.ctx.openScenarioFromFile();
    assert.strictEqual(openPickerCalls, 1);
    assert.strictEqual(h.el('retireAge').value, '50');
    assert.strictEqual(h.el('p1Name').value, 'Sam');
    assert.strictEqual(h.get('fileDirty'), false);
    assert.strictEqual(h.el('saveStatusIndicator').innerHTML, '', 'Status must use innerText (never innerHTML)');
    assert(h.el('saveStatusIndicator').innerText.includes('household_<img src=x onerror=alert(1)>.json'));

    // Edit marks dirty and Save overwrites handleA in place without opening save picker
    h.el('retireAge').value = '51';
    h.ctx.markPlanDirty();
    h.ctx.recalculate();
    assert.strictEqual(h.get('fileDirty'), true);
    assert(h.el('saveStatusIndicator').innerText.includes('Unsaved file changes'));

    await h.ctx.saveScenarioToFile(false);
    assert.strictEqual(savePickerCalls, 0, 'In-place Save must NOT open showSaveFilePicker');
    assert.strictEqual(writtenContents.length, 1);
    assert.strictEqual(writtenContents[0].target, 'A');
    assert.strictEqual(JSON.parse(writtenContents[0].data).retireAge, '51');
    assert.strictEqual(h.get('fileDirty'), false);

    // Save As opens picker and switches linked handle to B
    await h.ctx.saveScenarioToFile(true);
    assert.strictEqual(savePickerCalls, 1);
    assert.strictEqual(writtenContents.length, 2);
    assert.strictEqual(writtenContents[1].target, 'B');
    assert(h.el('saveStatusIndicator').innerText.includes('scenario_copy.json'));

    // AbortError exits silently without alert
    h.ctx.window.showSaveFilePicker = async () => { const e = new Error('cancelled'); e.name = 'AbortError'; throw e; };
    await h.ctx.saveScenarioToFile(true);
    assert.strictEqual(h.alerts.length, 0);

    // Oversized file (>1 MB) rejected cleanly
    h.ctx.window.showOpenFilePicker = async () => [{
      name: 'huge.json',
      getFile: async () => ({ name: 'huge.json', size: 2 * 1024 * 1024, text: async () => '{}' })
    }];
    await h.ctx.openScenarioFromFile();
    assert(h.alerts.some(a => a.includes('1 MB')), 'Oversized file must trigger 1 MB alert');
  });

  // 5. Fallback when File System Access API is absent (Firefox/Safari/mobile)
  await checkAsync('Fallback downloads JSON on Save and clicks #importFile on Open without FSA API', async () => {
    const h = createHarness({ localStorage: createMockLocalStorage() });
    await h.ctx.openScenarioFromFile();
    assert.strictEqual(h.el('importFile').clicked, 1, 'Open must trigger hidden #importFile');
    await h.ctx.saveScenarioToFile(false);
    assert.strictEqual(h.exportedBlobs.length, 1, 'Save must download JSON Blob');
    assert.strictEqual(h.exportedBlobs[0].opts.type, 'application/json');
  });

  // 6. GitHub Pages & .gitignore Security Checks
  await checkAsync('.gitignore, index.html, .nojekyll, and CSP preserve strict offline privacy', async () => {
    const gi = fs.readFileSync(GITIGNORE_PATH, 'utf8');
    assert(/^\*\.json$/m.test(gi), '.gitignore must ignore all *.json files');
    assert(/^!package\.json$/m.test(gi), '.gitignore must allowlist !package.json');
    assert(/^\*\.csv$/m.test(gi), '.gitignore must ignore *.csv');
    assert(/^Old Versions\/$/m.test(gi), '.gitignore must ignore Old Versions/');
    assert(fs.existsSync(NOJEKYLL_PATH), '.nojekyll must exist for GitHub Pages');
    const idxHtml = fs.readFileSync(INDEX_PATH, 'utf8');
    assert(idxHtml.includes('bc-early-retirement-optimizer-v8.html'), 'index.html must redirect to v8 HTML');
    assert(!/https?:\/\//i.test(idxHtml), 'index.html must have zero external URLs');
    assert(idxHtml.includes("connect-src 'none'"), 'index.html must enforce connect-src none');
    assert(html.includes("connect-src 'none'"), 'App HTML must preserve connect-src none');
  });

  console.log(`\nALL ${passed} AUTO-SAVE, FILE-SAVE & GITHUB PAGES TESTS PASSED`);
})();
