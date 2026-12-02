/* ==========================================================================
   00 · HILFSFUNKTIONEN
   DOM-Helfer, sicheres HTML-Templating, Datum/Zahl-Formatierung, DOM-Morphing
   ========================================================================== */

import { MONTHS_SHORT } from './constants.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ---------- HTML-Templating mit automatischem Escaping ---------------------- */
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);

export class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new SafeHtml(String(s ?? ''));

function htmlValue(v) {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(htmlValue).join('');
  return esc(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += htmlValue(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

export const cls = (...parts) => parts.filter(Boolean).join(' ');

export const icon = (name, extra = '') =>
  raw(`<svg class="icon${extra ? ' ' + esc(extra) : ''}" aria-hidden="true" focusable="false"><use href="#i-${esc(name)}"/></svg>`);

/* ---------- Datum ---------------------------------------------------------- */
export const pad2 = (n) => String(n).padStart(2, '0');
export const toIso = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const todayIso = () => toIso(new Date());
export const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseIso(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}
export function isValidIso(s) {
  if (typeof s !== 'string' || !ISO_RE.test(s)) return false;
  const d = parseIso(s);
  return !Number.isNaN(d.getTime()) && toIso(d) === s;
}
export function addDays(iso, n) {
  const d = parseIso(iso);
  d.setDate(d.getDate() + n);
  return toIso(d);
}
export function weekdayOf(iso) {
  const g = parseIso(iso).getDay();
  return g === 0 ? 7 : g;
}
export const mondayOf = (iso) => addDays(iso, 1 - weekdayOf(iso));
export const isoTs = (iso) => parseIso(iso).getTime();
export const dayIndex = (iso) => Math.round(isoTs(iso) / 86400000);

export function isoWeek(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date - yearStart) / 86400000 + 1) / 7);
}

const DTF = {};
function dtf(key, opts) {
  if (!DTF[key]) DTF[key] = new Intl.DateTimeFormat('de-DE', opts);
  return DTF[key];
}

export function fmtDate(iso, style = 'day') {
  if (!isValidIso(iso)) return String(iso ?? '');
  const d = parseIso(iso);
  switch (style) {
    case 'long': return dtf('long', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
    case 'full': return dtf('full', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
    case 'medium': return dtf('medium', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
    case 'short': return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.`;
    case 'shortY': return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${String(d.getFullYear()).slice(-2)}`;
    case 'numeric': return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`;
    case 'month': return dtf('month', { month: 'long', year: 'numeric' }).format(d);
    case 'day':
    default: return dtf('day', { weekday: 'short', day: 'numeric', month: 'short' }).format(d);
  }
}

export function relativeDay(iso) {
  const t = todayIso();
  if (iso === t) return 'Heute';
  if (iso === addDays(t, -1)) return 'Gestern';
  if (iso === addDays(t, 1)) return 'Morgen';
  return null;
}

export function fmtWeekRange(monday) {
  const a = parseIso(monday);
  const b = parseIso(addDays(monday, 6));
  if (a.getMonth() === b.getMonth()) return `${a.getDate()}.–${b.getDate()}. ${MONTHS_SHORT[b.getMonth()]}`;
  return `${a.getDate()}. ${MONTHS_SHORT[a.getMonth()]} – ${b.getDate()}. ${MONTHS_SHORT[b.getMonth()]}`;
}

export function fmtAgo(ts) {
  if (!ts) return '';
  const days = Math.round((isoTs(todayIso()) - isoTs(toIso(new Date(ts)))) / 86400000);
  if (days <= 0) return 'heute';
  if (days === 1) return 'gestern';
  if (days < 14) return `vor ${days} Tagen`;
  if (days < 60) return `vor ${Math.round(days / 7)} Wochen`;
  return `vor ${Math.round(days / 30)} Monaten`;
}

/* ---------- Zahlen --------------------------------------------------------- */
const NF = {};
function nf(digits) {
  if (!NF[digits]) NF[digits] = new Intl.NumberFormat('de-DE', { maximumFractionDigits: digits });
  return NF[digits];
}

export function fmtNum(n, digits = 2) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '–';
  return nf(digits).format(v);
}

export function numToInput(n) {
  if (n === null || n === undefined || n === '') return '';
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  return String(v).replace('.', ',');
}

export function parseNum(val) {
  if (val === '' || val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  let s = String(val).trim().replace(/\s+/g, '');
  if (!s) return null;
  const lc = s.lastIndexOf(',');
  const ld = s.lastIndexOf('.');
  if (lc >= 0 && ld >= 0) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lc >= 0) s = s.replace(',', '.');
  if (!/^-?\d*\.?\d+$/.test(s) && !/^-?\d+\.?$/.test(s)) return null;
  const num = Number.parseFloat(s);
  return Number.isFinite(num) ? num : null;
}

export function parseKcal(val) {
  const s = typeof val === 'string' ? val.trim() : '';
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
  return parseNum(val);
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const meanOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
export const plural = (n, one, many) => `${fmtNum(n, 0)} ${n === 1 ? one : many}`;
export const str = (v) => (v === null || v === undefined ? '' : String(v));

/* ---------- Sonstiges ------------------------------------------------------ */
export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export const clone = (obj) => (typeof structuredClone === 'function' ? structuredClone(obj) : JSON.parse(JSON.stringify(obj)));

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, ms);
  };
  wrapped.cancel = () => { clearTimeout(t); t = null; };
  wrapped.flush = (...args) => { if (t) { clearTimeout(t); t = null; fn(...args); } };
  return wrapped;
}

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function haptic(kind = 'tap') {
  try {
    if (!navigator.vibrate) return;
    const pattern = kind === 'success' ? [12, 40, 18] : kind === 'warn' ? [24, 50, 24] : 8;
    navigator.vibrate(pattern);
  } catch (_) { /* nicht unterstützt */ }
}

export function ringSvg(frac, size = 56, stroke = 6, extra = '') {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const f = clamp(Number(frac) || 0, 0, 1);
  const m = size / 2;
  return `<svg class="ring${extra ? ' ' + extra : ''}${f <= 0 ? ' is-zero' : ''}${f >= 1 ? ' is-full' : ''}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">`
    + `<circle class="ring-track" cx="${m}" cy="${m}" r="${r}" fill="none" stroke-width="${stroke}"/>`
    + `<circle class="ring-fill" cx="${m}" cy="${m}" r="${r}" fill="none" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - f)).toFixed(2)}" transform="rotate(-90 ${m} ${m})"/></svg>`;
}

/* ---------- DOM-Morphing --------------------------------------------------- */
const keyOf = (node) => (node.nodeType === 1 ? node.getAttribute('data-key') : null);

function syncAttributes(from, to) {
  const keep = from.getAttribute('data-keep');
  const keepSet = keep ? new Set(keep.split(/\s+/)) : null;
  for (const { name } of Array.from(from.attributes)) {
    if (keepSet && keepSet.has(name)) continue;
    if (!to.hasAttribute(name)) from.removeAttribute(name);
  }
  for (const { name, value } of Array.from(to.attributes)) {
    if (keepSet && keepSet.has(name)) continue;
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
}

function morphNode(from, to) {
  if (from.hasAttribute('data-morph-skip') && to.hasAttribute('data-morph-skip')) return;
  syncAttributes(from, to);
  const tag = from.nodeName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    if (from !== document.activeElement) {
      const next = tag === 'TEXTAREA' ? to.textContent : (to.getAttribute('value') ?? '');
      if (from.value !== next) from.value = next;
    }
    if (from.type === 'checkbox' || from.type === 'radio') from.checked = to.hasAttribute('checked');
    return;
  }
  morphChildren(from, to);
  if (tag === 'SELECT') {
    const sel = Array.from(to.options).find((o) => o.hasAttribute('selected'));
    const next = sel ? sel.value : (to.options[0] ? to.options[0].value : '');
    if (from.value !== next) from.value = next;
  }
}

function morphChildren(from, to, animateNew = true) {
  const keyed = new Map();
  for (let c = from.firstChild; c; c = c.nextSibling) {
    const k = keyOf(c);
    if (k !== null) keyed.set(k, c);
  }
  let cur = from.firstChild;
  for (const node of Array.from(to.childNodes)) {
    const k = keyOf(node);
    let match = null;
    if (k !== null) {
      const cand = keyed.get(k);
      if (cand && cand.nodeName === node.nodeName) { match = cand; keyed.delete(k); }
    } else {
      let p = cur;
      while (p && keyOf(p) !== null) p = p.nextSibling;
      if (p && p.nodeType === node.nodeType && p.nodeName === node.nodeName) match = p;
    }
    if (match) {
      if (match === cur) cur = cur.nextSibling;
      else from.insertBefore(match, cur);
      if (node.nodeType === 1) morphNode(match, node);
      else if (match.nodeValue !== node.nodeValue) match.nodeValue = node.nodeValue;
    } else {
      if (animateNew && node.nodeType === 1 && from.hasAttribute('data-animate-children')) node.setAttribute('data-enter', '');
      from.insertBefore(node, cur);
    }
  }
  while (cur) {
    const next = cur.nextSibling;
    from.removeChild(cur);
    cur = next;
  }
}

export function patch(container, markup) {
  if (!container) return;
  const tpl = document.createElement('template');
  tpl.innerHTML = markup instanceof SafeHtml ? markup.s : String(markup ?? '');
  const first = !container.hasChildNodes();
  morphChildren(container, tpl.content, !first);
}
