// Shared harness: loads the planner's <script> into a sandbox with a minimal DOM mock.
const fs = require('fs');
const vm = require('vm');
const FILE = require('path').resolve(__dirname, '../bc-early-retirement-optimizer-v8.html');

function load(overrides = {}) {
  const html = fs.readFileSync(FILE, 'utf8');
  const elements = {};
  const mk = (id) => ({ id, value: '', innerText: '', innerHTML: '', style: {}, className: '', disabled: false,
    addEventListener: () => {}, setAttribute: () => {}, getAttribute: () => null, appendChild: () => {},
    classList: { add: () => {}, remove: () => {}, contains: () => false } });
  let m;
  const idRe = /id=["']([^"']+)["']/g;
  while ((m = idRe.exec(html)) !== null) elements[m[1]] = mk(m[1]);
  const inRe = /<input[^>]*id=["']([^"']+)["'][^>]*value=["']([^"']*)["']/g;
  while ((m = inRe.exec(html)) !== null) elements[m[1]].value = m[2];
  const selRe = /<select[^>]*id=["']([^"']+)["'][^>]*>([\s\S]*?)<\/select>/g;
  while ((m = selRe.exec(html)) !== null) {
    const o = m[2].match(/<option[^>]*value=["']([^"']*)["'][^>]*selected/) || m[2].match(/<option[^>]*value=["']([^"']*)["']/);
    if (o) elements[m[1]].value = o[1];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (!elements[k]) throw new Error('Unknown input id: ' + k);
    elements[k].value = String(v);
  }
  const document = {
    getElementById: (id) => elements[id] || (elements[id] = mk(id)),
    querySelectorAll: () => [],
    createElement: () => mk('tmp'),
    body: { appendChild: () => {}, removeChild: () => {} }
  };
  const ctx = { document, window: { document }, setTimeout, clearTimeout, console, alert: () => {}, Math, parseFloat, parseInt,
    Date, JSON, Array, Object, Promise, Infinity, isNaN, Number, String, Blob: function () {}, URL: { createObjectURL: () => '', revokeObjectURL: () => {} } };
  vm.createContext(ctx);
  let code = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  code += `\nglobalThis.__get = (n) => eval(n);\nglobalThis.__set = (n, v) => eval(n + ' = v');\n`;
  vm.runInContext(code, ctx);
  return { ctx, elements, get: ctx.__get, set: ctx.__set };
}

module.exports = { load };
