/**
 * Lädt die modulare App-Logik aus js/app.js (und ihren ./js/*.js ES-Modulen) ohne Browser:
 * die ES-Module werden synchron aufgelöst und in einer Node-VM mit schlanker DOM-Attrappe ausgeführt.
 * Über window.__IRONLOG_TEST__ gibt die App ihre reinen Funktionen heraus und startet dabei NICHT
 * (kein boot(), kein Service Worker, kein Speicherzugriff).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Attrappe, die jeden Zugriff verkraftet: Funktionen geben wieder Attrappen zurück. */
function permissive(name = 'stub') {
  const fn = function () { return permissive(`${name}()`); };
  return new Proxy(fn, {
    get(target, prop) {
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === Symbol.iterator) return function* () {};
      if (prop === 'then') return undefined;
      if (prop === 'length') return 0;
      if (prop in target && prop !== 'name') return target[prop];
      return permissive(`${name}.${String(prop)}`);
    },
    set() { return true; },
    apply() { return permissive(`${name}()`); },
    construct() { return permissive(`new ${name}`); }
  });
}

/** Wandelt top-level ES-Modul-Importe/-Exporte in synchrone VM-Helferaufrufe um. */
function transformEsm(source) {
  const exported = new Set();
  // Top-level multiline/singleline imports: import { ... } from './x.js';
  let out = source.replace(/^import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/gm, (_, names, spec) => {
    const mapped = names
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => part.replace(/\b(\w+)\s+as\s+(\w+)\b/, '$1: $2'))
      .join(', ');
    return `const { ${mapped} } = __req(${JSON.stringify(spec)});`;
  });

  // Top-level export const/let/var
  out = out.replace(/^export\s+(const|let|var)\s+([$\w]+)/gm, (_, kind, name) => {
    exported.add(name);
    return `${kind} ${name}`;
  });
  // Top-level export function / async function / class
  out = out.replace(/^export\s+(async\s+function|function|class)\s+([$\w]+)/gm, (_, decl, name) => {
    exported.add(name);
    return `${decl} ${name}`;
  });
  // Top-level export { a, b }
  out = out.replace(/^export\s*\{([^}]+)\};?/gm, (_, list) => {
    for (const part of list.split(',').map((s) => s.trim()).filter(Boolean)) {
      const m = part.match(/^([$\w]+)\s+as\s+([$\w]+)$/);
      if (m) exported.add(`${m[2]}: ${m[1]}`);
      else exported.add(part);
    }
    return '';
  });

  if (exported.size) {
    out += `\nObject.assign(__exp, { ${Array.from(exported).join(', ')} });\n`;
  }
  return out;
}

export function loadApp({ now = null } = {}) {
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
    clear: () => store.clear()
  };
  const document = permissive('document');
  const RealDate = Date;
  const FakeDate = now === null ? Date : class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return new RealDate(now).getTime(); }
  };
  const test = {};
  const window = {
    __IRONLOG_TEST__: test,
    document,
    localStorage,
    navigator: { userAgent: 'node', onLine: false, vibrate: () => false },
    location: { protocol: 'file:', href: 'file:///index.html', search: '', hash: '' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: (t) => clearTimeout(t),
    getComputedStyle: () => permissive('style'),
    scrollTo() {}, history: permissive('history'), screen: {},
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Intl, Date: FakeDate, Math, JSON, Promise, Map, Set, WeakMap, WeakSet, Array, Object, Number, String, Boolean,
    Symbol, Error, TypeError, RangeError, RegExp, Proxy, Reflect, URL, URLSearchParams, TextEncoder, TextDecoder,
    AbortController, structuredClone, console, isFinite, isNaN, parseFloat, parseInt, encodeURIComponent, decodeURIComponent
  };
  window.window = window;
  window.self = window;
  window.globalThis = window;

  const moduleCache = new Map();
  function requireModule(fromFile, spec) {
    const absPath = resolve(dirname(fromFile), spec);
    if (moduleCache.has(absPath)) return moduleCache.get(absPath);
    const exp = {};
    moduleCache.set(absPath, exp);
    const src = readFileSync(absPath, 'utf8');
    const wrapped = `(function(__req, __exp){\n${transformEsm(src)}\n})`;
    const fn = vm.runInContext(wrapped, ctx, { filename: absPath });
    fn((childSpec) => requireModule(absPath, childSpec), exp);
    return exp;
  }

  const ctx = vm.createContext(window);
  requireModule(join(root, 'index.html'), './js/app.js');
  if (!test.S) throw new Error('Test-Zugang wurde nicht befüllt (window.__IRONLOG_TEST__)');
  return test;
}
