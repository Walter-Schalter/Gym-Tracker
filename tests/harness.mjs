/**
 * Lädt die App-Logik aus index.html ohne Browser: das Inline-Skript läuft in einer Node-VM mit einer
 * schlanken DOM-Attrappe. Über window.__IRONLOG_TEST__ gibt die App ihre reinen Funktionen heraus und
 * startet dabei NICHT (kein boot(), kein Service Worker, kein Speicherzugriff).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function extractScript(htmlText) {
  const start = htmlText.indexOf('<script>');
  const end = htmlText.indexOf('</script>', start);
  if (start < 0 || end < 0) throw new Error('Inline-Skript in index.html nicht gefunden');
  return htmlText.slice(start + '<script>'.length, end);
}

/** Attrappe, die jeden Zugriff verkraftet: Funktionen geben wieder Attrappen zurück. */
function permissive(name = 'stub') {
  const fn = function () { return permissive(`${name}()`); };
  return new Proxy(fn, {
    get(target, prop) {
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === Symbol.iterator) return function* () {};
      if (prop === 'then') return undefined;              // kein Promise-Verhalten
      if (prop === 'length') return 0;
      if (prop in target && prop !== 'name') return target[prop];
      return permissive(`${name}.${String(prop)}`);
    },
    set() { return true; },
    apply() { return permissive(`${name}()`); },
    construct() { return permissive(`new ${name}`); }
  });
}

export function loadApp({ now = null } = {}) {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const code = extractScript(html);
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
  const ctx = vm.createContext(window);
  vm.runInContext(code, ctx, { filename: 'index.html#inline-script' });
  if (!test.S) throw new Error('Test-Zugang wurde nicht befüllt (window.__IRONLOG_TEST__)');
  return test;
}
