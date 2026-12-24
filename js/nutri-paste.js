/* ==========================================================================
   ERNÄHRUNG: NÄHRWERTE AUS TEXT / ZWISCHENABLAGE LESEN
   ========================================================================== */

import { parseKcal, parseNum } from './utils.js';

const ORDER = ['kcal', 'carbs', 'protein', 'fat', 'fiber'];
const MAX = { kcal: 9000, carbs: 1000, protein: 1000, fat: 1000, fiber: 1000 };
const LABELS = {
  kalorien: 'kcal', kcal: 'kcal', kilokalorien: 'kcal', calories: 'kcal', energie: 'kcal', brennwert: 'kcal',
  kohlenhydrate: 'carbs', kohlenhydrat: 'carbs', kh: 'carbs', carbs: 'carbs', carbohydrates: 'carbs',
  eiweiß: 'protein', eiweiss: 'protein', protein: 'protein', proteine: 'protein',
  fett: 'fat', fette: 'fat', fat: 'fat',
  ballaststoffe: 'fiber', ballaststoff: 'fiber', fiber: 'fiber', fibre: 'fiber'
};
const labelOf = (word) => (Object.hasOwn(LABELS, word.toLowerCase()) ? LABELS[word.toLowerCase()] : '');
const toNum = (key, s) => (key === 'kcal' ? parseKcal(s) : parseNum(s));

/** Text in Wörter, Zahlen und Trenner zerlegen. Kommas zwischen Ziffern gehören zur Zahl. */
function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(/(\p{L}+)|(\d+(?:[.,]\d+)*)|([\n;|\t,])/gu)) {
    const end = m.index + m[0].length;
    if (m[3]) { out.push({ t: 'sep', at: m.index, end }); continue; }
    if (m[1]) {
      const key = labelOf(m[1]);
      out.push({ t: key ? 'label' : 'word', key, s: m[1].toLowerCase(), at: m.index, end, colon: /^[\s*_)]*[:=]/.test(text.slice(end)) });
      continue;
    }
    // Bezugsgrößen und andere Einheiten sind keine Nährwerte: „pro 100 g“, „5230 kJ“, „250 ml“
    const prev = out[out.length - 1];
    if (/^\s*(kj|mg|ml|%)/i.test(text.slice(end)) || (prev && prev.t === 'word' && /^(pro|je|per)$/.test(prev.s))) continue;
    out.push({ t: 'num', s: m[2], at: m.index, end });
  }
  return out;
}

/** Reine Zahlenliste → Zahlen-Texte, sonst null. „1250,110,45“ sind drei Werte, „110,5“ ist einer. */
function numberList(text) {
  const t = text.replace(/(\d)\s*(?:kcal|gramm|g)(?!\p{L})/giu, '$1 ').trim();
  if (!/^\d[\d.,;|/\s-]*$/.test(t)) return null;
  const nums = t.split(/[;|/\s-]+/)
    .map((s) => s.replace(/^[.,]+|[.,]+$/g, ''))
    .flatMap((s) => (/^(?:\d{1,3}(?:\.\d{3})+|\d+),\d{1,2}$/.test(s) ? [s] : s.split(',')))
    .filter(Boolean);
  return nums.length && nums.length <= ORDER.length ? nums : null;
}

function assign(keys, nums) {
  const vals = {};
  for (let i = 0; i < nums.length; i++) {
    const v = keys[i] ? toNum(keys[i], nums[i]) : null;
    if (v === null || v > MAX[keys[i]]) return null;
    vals[keys[i]] = v;
  }
  return vals;
}

/** Kopfzeile + Werte: „Kalorien, Kohlenhydrate, …“ und danach die Zahlen in derselben Reihenfolge. */
function parseHeader(text, tokens) {
  const first = tokens.findIndex((x) => x.t === 'label');
  if (first < 0) return null;
  const keys = [];
  let end = 0;
  for (const x of tokens.slice(first)) {
    if (x.t === 'num') break;
    if (x.t === 'word' && !/^(g|gramm|in)$/.test(x.s)) return null;
    if (x.t === 'label' && !keys.includes(x.key)) keys.push(x.key);
    if (x.t !== 'sep') end = x.end;
  }
  if (keys.length < 2) return null;
  const nums = numberList(text.slice(end).replace(/^[^\d]+/, ''));
  const vals = nums && nums.length >= 2 ? assign(keys, nums) : null;
  return vals && { vals, name: text.slice(0, tokens[first].at) };
}

/** Zahlenliste ohne Labels in fester Reihenfolge, optional mit Name davor. */
function parseCompact(text, minWithName) {
  const plain = text.replace(/(\d)\s*(?:kcal|gramm|g)(?!\p{L})/giu, '$1 ');
  const head = /^[\s\S]*\p{L}/u.exec(plain);
  const name = head ? head[0] : '';
  const nums = numberList(plain.slice(name.length).replace(/^[\s:;,|.*_()~–-]+/, ''));
  if (!nums || nums.length < (name ? minWithName : 1)) return null;
  const vals = assign(ORDER, nums);
  return vals && { vals, name };
}

/** Labels mit Wert davor oder dahinter, ein- oder mehrzeilig. Der erste Treffer je Nährwert zählt. */
function parseLabels(text, tokens) {
  const vals = {};
  let nameEnd = -1;
  const put = (key, num, at) => {
    const v = toNum(key, num.s);
    if (v === null) return;
    if (nameEnd < 0) nameEnd = at;
    if (!(key in vals)) vals[key] = v;
  };
  const segments = [[]];
  for (const x of tokens) { if (x.t === 'sep') segments.push([]); else if (x.t !== 'word') segments[segments.length - 1].push(x); }
  let pending = null;                                   // Label allein, Wert folgt im nächsten Abschnitt (Zeile, Tabellenzelle)
  for (const seg of segments) {
    if (!seg.length) continue;
    if (pending && seg[0].t === 'num' && !(seg[1] && seg[1].t === 'label' && seg[1].key !== pending.key)) { put(pending.key, seg[0], pending.at); pending = null; continue; }
    pending = null;
    for (let i = 0; i < seg.length; i++) {
      const a = seg[i];
      const b = seg[i + 1];
      if (!b) { if (a.t === 'label') pending = a; break; }
      if (a.t === 'num' && b.t === 'label' && !b.colon) { put(b.key, a, a.at); i++; }
      else if (a.t === 'label' && b.t === 'num') {
        put(a.key, b, a.at); i++;
        if (a.key === 'kcal' && seg[i + 1] && seg[i + 1].s === 'kcal' && !(seg[i + 2] && seg[i + 2].t === 'num')) i++;
      }
    }
  }
  return Object.keys(vals).length ? { vals, name: text.slice(0, nameEnd) } : null;
}

function cleanName(raw) {
  const name = raw.replace(/[*_#|>`\s]+/g, ' ')
    .replace(/^[\s\-–•:,;]*(?:name|gericht)\s*:/i, '')
    .replace(/^[\s\-–•:,;]+|[\s\-–:,;(=~<]+$/g, '')
    .replace(/(?:^|[\s,;:]+)(?:ca|circa|etwa)\.?$/i, '');
  return /\p{L}/u.test(name) && !labelOf(name) && !/^nährwerte?(?!\p{L})/iu.test(name) ? name.slice(0, 80).trim() : '';
}

/**
 * Liest einen Eintrag aus Text. Rückgabe: { name, vals: { kcal?, carbs?, protein?, fat?, fiber? } } oder null.
 * Nicht genannte Nährwerte fehlen in vals (gelten als 0).
 */
export function parseNutriText(input) {
  const text = String(input || '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/(\d)[\u202f\u2009](?=\d{3}(?!\d))/g, '$1').trim();
  if (!text) return null;
  const read = (t, minWithName) => {
    const tokens = tokenize(t);
    return parseHeader(t, tokens) || parseCompact(t, minWithName) || parseLabels(t, tokens) || parseCompact(t, 1);
  };
  // Erste Zeile ohne „Label + Wert“ ist der Name – auch wenn sie Zahlen („2 Döner“) oder ein Label-Wort („Protein-Shake“) enthält
  const nl = text.indexOf('\n');
  const line = nl > 0 ? text.slice(0, nl).trim() : '';
  const lt = tokenize(line);
  const isTitle = lt.some((x) => x.t === 'word' && !/^(g|gramm|in)$/.test(x.s))
    && !(lt.some((x) => x.t === 'label') && lt.some((x) => x.t === 'num' || x.colon));
  const rest = isTitle ? read(text.slice(nl + 1).trim(), 3) : null;
  const hit = rest ? { vals: rest.vals, name: cleanName(line) || cleanName(rest.name) } : read(text, 3);
  if (!hit || !Object.values(hit.vals).some((v) => v > 0)) return null;
  return { name: rest ? hit.name : cleanName(hit.name), vals: hit.vals };
}
