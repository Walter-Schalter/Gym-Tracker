/* Suche mit Menge: „skyr 250“, „2 stück banane“. Reine Rechnung. */

import { parseNum, parseKcal } from './utils.js';

const NUTRI_MAX_GRAMS = 5000;
const r1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

export const foldText = (s) => String(s || '').toLocaleLowerCase('de').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');
const NUM = '(\\d{1,3}\\.\\d{3}|\\d{1,4}(?:[.,]\\d{1,2})?)';
const PACKS_RE = new RegExp(`(?:^|\\s)${NUM}\\s*[x×]\\s*${NUM}\\s*(?:g|gr|gramm|ml)(?=\\s|$)`, 'i');
const GRAMS_RE = new RegExp(`(?:^|\\s)${NUM}\\s*(?:g|gr|gramm|ml)(?=\\s|$)`, 'i');
const KILO_RE = new RegExp(`(?:^|\\s)${NUM}\\s*(?:kg|kilo|l|liter)(?=\\s|$)`, 'i');
const UNIT_RE = new RegExp(`(?:^|\\s)${NUM}\\s*(stk|stück|stücke|stueck|portion|portionen)(?=\\s|$)`, 'i');
const TIMES_RE = new RegExp(`(?:^|\\s)(?:${NUM}\\s*[x×]|[x×]\\s*${NUM})(?=\\s|$)`, 'i');
const BARE_RE = new RegExp(`(?:^|\\s)${NUM}(?=\\s|$)(?!\\s*%)`, 'g');              // „3,5 %“ gehört zum Namen

/**
 * Menge aus der Suche lösen: „skyr 250“, „250 g skyr“, „2 x 125 g milch“, „2x brötchen“, „skyr 2 becher“.
 * → { text, grams | count, unit?, sure } oder null. sure = Einheit steht dabei, sonst könnte die Zahl zum Namen gehören.
 */
export function splitAmount(query) {
  const q = String(query || '').trim().replace(/(\d)(el|tl)(?=\s|$)/gi, '$1 $2');
  const cut = (m) => `${q.slice(0, m.index)} ${q.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
  const make = (m, key, n, rest = {}) => {
    const text = cut(m);
    return text && n > 0 && n <= (key === 'grams' ? NUTRI_MAX_GRAMS : 50) ? { text, [key]: n, sure: true, ...rest } : null;
  };
  let m = PACKS_RE.exec(q);
  if (m) return make(m, 'grams', r1(parseNum(m[1]) * parseNum(m[2])));
  m = GRAMS_RE.exec(q);
  if (m) return make(m, 'grams', parseKcal(m[1]));
  m = KILO_RE.exec(q);
  if (m) return make(m, 'grams', r1(parseNum(m[1]) * 1000));
  m = UNIT_RE.exec(q);
  if (m) return make(m, 'count', parseNum(m[1]), { unit: /^p/i.test(m[2]) ? 'portion' : 'stuck' });
  m = TIMES_RE.exec(q);
  if (m) return make(m, 'count', parseNum(m[1] ?? m[2]));
  m = Array.from(q.matchAll(BARE_RE)).pop();                                    // die letzte Zahl ist die Menge
  if (!m) return null;
  const n = parseKcal(m[1]);
  return make(m, n < 10 ? 'count' : 'grams', n, { sure: false });
}

/** Nennt das (gefaltete) Wort diese Portion? Jeder Wortanfang zählt, auch Mehrzahl: „becher“ → „Großer Becher“, „scheiben“ → „Scheibe“. */
export const namesPortion = (p, word) => word.length > 1 && foldText(p.label).split(/[^a-z0-9]+/).some((l) => l && (l.startsWith(word) || (SPOONS[word] && l.startsWith(SPOONS[word])) || (SPOONS[l] && word.startsWith(SPOONS[l])) || (l.length > 3 && word.startsWith(l))));

const SPOONS = { el: 'essl', tl: 'teel' };

/** Die mitgetippte Menge für ein bestimmtes Lebensmittel → { grams, portion? } wie im Tagebuch, null = nicht eindeutig. */
export function amountFor(food, amount) {
  if (!amount) return null;
  if (food.quick) {
    const n = amount.count || (amount.grams <= 50 && !amount.sure ? amount.grams : null);
    return n ? { grams: r1(n * 100), portion: { label: 'Portion', count: n } } : null;
  }
  const hay = foldText(`${food.name} ${food.brand || ''}`);
  const parts = hay.split(/[^a-z0-9]+/);
  // Kurze Wörter nur am Wortanfang („ei“ in „Eier“): „el“ steckt sonst in „Mandeln“
  const words = [amount.unit, ...foldText(amount.text).split(/\s+/).filter((w) => (w.length > 2 ? !hay.includes(w) : !parts.some((x) => x.startsWith(w))))].filter(Boolean);
  const named = food.portions.find((p) => words.some((w) => namesPortion(p, w)));
  const spoon = words.some((w) => SPOONS[w]);                                       // ein Löffel ist keine Handvoll
  if (spoon && !named) return null;
  const count = amount.count || (named && !amount.sure ? amount.grams : null);     // „12 el“
  if (!count) return { grams: r1(amount.grams) };
  const fits = food.portions.filter((p) => p.grams <= NUTRI_MAX_GRAMS);
  const p = named || (!words.length || fits.length === 1 ? fits[0] : null);        // „2 stück“ ohne passende Portion: nicht raten
  if (!p || p.grams * count > NUTRI_MAX_GRAMS) return null;
  if (!named && /handvoll|prise|schuss/.test(foldText(p.label))) return null;       // „10 stück mandeln“ sind keine zehn Handvoll
  return { grams: r1(p.grams * count), portion: { label: p.label, count } };
}
