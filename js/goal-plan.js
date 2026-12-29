/* Kalorienziel aus Tagesverbrauch und gewünschtem Tempo. Reine Rechnung, der Dialog steht in app.js (openGoalPlan). */

import { clamp } from './utils.js';

const NUTRI_KEYS = ['kcal', 'carbs', 'protein', 'fat', 'fiber'];
const kcalFromMacros = (v) => 4 * (v.carbs || 0) + 4 * (v.protein || 0) + 9 * (v.fat || 0) + 2 * (v.fiber || 0);

/** Tempo in kg pro Woche. Obergrenze ist 1 % des Körpergewichts, darüber geht vermehrt Muskelmasse verloren. */
export const PACES = { lose: [0.25, 0.5, 0.75], gain: [0.1, 0.2, 0.3] };
export const MIN_KCAL = 1200;                       // darunter schlägt die App nichts vor
const step = (v, s) => Math.round(v / s) * s;

/**
 * tdee/rest/train aus estimateTdee, kg = Gewicht, rate = kg pro Woche mit Vorzeichen, own = bisherige Ziele.
 * Eiweiß, Fett und Ballaststoffe bleiben wie eingestellt, sonst 2 g bzw. 0,9 g je Kilo und 30 g. Kohlenhydrate füllen auf.
 * → { base, train (null ohne Trennung), low (unter dem Grundumsatz oder an der Untergrenze),
 *     pace (kg pro Woche mit diesen Kalorien), floored (Untergrenze greift, langsamer als gewählt),
 *     over (so viele kcal liegen die Makros über dem Ziel, 0 bis zu einem Abstand von 50) }
 */
export function planGoals({ tdee, rest, train = null, kg, rate = 0, own = null, split = false, bmr = null, heightCm = null }) {
  // Eiweiß und Fett richten sich nicht nach viel Körperfett: höchstens das Gewicht bei BMI 30 zählt
  const ref = heightCm ? Math.min(kg, 30 * (heightCm / 100) ** 2) : kg;
  const shift = (rate * 7700) / 7;
  const day = (burn, own) => {
    const kcal = Math.max(MIN_KCAL, step(burn + shift, 50));
    const pick = (o) => ({ protein: (o && o.protein) || step(ref * 2, 5), fat: (o && o.fat) || step(ref * 0.9, 5), fiber: (o && o.fiber) || 30 });
    const fill = (m) => step((kcal - kcalFromMacros({ ...m, carbs: 0 })) / 4, 5);
    let m = pick(own);
    if (fill(m) < 50) m = { ...m, fat: Math.min(m.fat, step(ref * 0.7, 5)) };      // sehr niedriges Ziel: erst am Fett sparen
    if (fill(m) < 50 && !(own && own.protein)) m = { ...m, protein: step(ref * 1.6, 5) };                  // dann Eiweiß an die untere Grenze, eigene Werte bleiben
    return { kcal, carbs: Math.max(0, fill(m)), ...m };
  };
  const two = split && train !== null && train > rest;
  const base = day(two ? rest : tdee, own);
  const extra = own && own.trainOn && own.train ? Object.fromEntries(NUTRI_KEYS.map((k) => [k, own.train[k] || own[k]])) : own;
  const hard = two ? day(train, extra) : null;
  const above = (d) => (d ? Math.round(kcalFromMacros(d)) - d.kcal : 0);
  const over = Math.max(above(base), above(hard));
  // Greift die Untergrenze, wird es langsamer als gewählt: Datum und Text rechnen mit dem Ziel, das wirklich dasteht
  const share = two ? clamp((tdee - rest) / (train - rest), 0, 1) : 0;
  const mean = base.kcal + (hard ? share * (hard.kcal - base.kcal) : 0);
  const floored = shift < 0 && mean - (tdee + shift) > 30;                         // bis 25 kcal kommen vom Runden
  const pace = floored ? Math.min(0, ((mean - tdee) * 7) / 7700) : rate;
  return { base, train: hard, pace, floored, over: over > 50 ? over : 0, low: base.kcal < (bmr ?? kg * 20) || base.kcal <= MIN_KCAL };
}
