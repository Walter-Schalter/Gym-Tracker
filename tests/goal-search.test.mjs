/* Suche mit Menge und Ziel ausrechnen (reine Rechnung). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitAmount, amountFor, namesPortion } from '../js/food-query.js';
import { planGoals } from '../js/goal-plan.js';

const app = { splitAmount, amountFor, namesPortion, planGoals };
const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} statt ${b}`);

test('Menge in der Suche mittippen: Gramm, Stück, Portion, Zahl ohne Einheit', () => {
  const p = (q) => { const a = app.splitAmount(q); return a ? [a.text, a.grams || null, a.count || null, a.sure] : null; };
  same(p('skyr 250'), ['skyr', 250, null, false]);
  same(p('250 g Skyr Natur'), ['Skyr Natur', 250, null, true]);
  same(p('skyr 62,5g'), ['skyr', 62.5, null, true]);
  same(p('eintopf 1.250 g'), ['eintopf', 1250, null, true]);
  same(p('2x brötchen'), ['brötchen', null, 2, true]);
  same(p('brötchen x2'), ['brötchen', null, 2, true]);
  same(p('skyr 2 becher'), ['skyr becher', null, 2, false]);
  same(p('1,5 portionen chili'), ['chili', null, 1.5, true]);
  same(p('magerquark 0,5 kg'), ['magerquark', 500, null, true]);
  same(p('milch 1,5 l'), ['milch', 1500, null, true]);
  for (const q of ['skyr', '250', '250 g', '', null, '4000001234567', 'skyr 9000 g', 'riegel 0']) assert.equal(app.splitAmount(q), null, String(q));

  const skyr = { name: 'Skyr', portions: [{ id: 'a', label: 'Becher', grams: 450 }, { id: 'b', label: 'Löffel', grams: 30 }] };
  same(app.amountFor(skyr, app.splitAmount('skyr 250')), { grams: 250 });
  same(app.amountFor(skyr, app.splitAmount('2 löffel skyr')), { grams: 60, portion: { label: 'Löffel', count: 2 } });
  same(app.amountFor(skyr, app.splitAmount('2x skyr')), { grams: 900, portion: { label: 'Becher', count: 2 } });
  const oats = { name: 'Haferflocken', portions: [{ id: 'a', label: 'Portion', grams: 50 }, { id: 'b', label: 'EL', grams: 10 }] };
  for (const [q, f, g] of [
    ['haferflocken 3 el', oats, 30], ['12 el haferflocken', oats, 120], ['haferflocken 2 portionen', oats, 100],
    ['skyr 2 portionen', { name: 'Skyr', portions: [{ label: 'Becher', grams: 450 }, { label: 'Portion', grams: 150 }] }, 300],
    ['brötchen 2 stück', { name: 'Brötchen', portions: [{ label: 'Packung', grams: 500 }, { label: 'Stück', grams: 60 }] }, 120],
    ['skyr 2 becher', { name: 'Skyr', portions: [{ label: 'Portion', grams: 150 }, { label: 'Großer Becher', grams: 450 }] }, 900],
    ['brot 2 scheiben', { name: 'Brot', portions: [{ label: 'Laib', grams: 750 }, { label: 'Scheibe', grams: 50 }] }, 100],
    ['2 x 125 g milch', { name: 'Milch', portions: [] }, 250],
    ['milch 3,5 % 200', { name: 'Milch 3,5 %', portions: [] }, 200]
  ]) assert.equal(app.amountFor(f, app.splitAmount(q)).grams, g, q);
  assert.equal(app.amountFor({ name: 'Skyr', portions: [{ label: 'Becher', grams: 450 }, { label: 'Löffel', grams: 30 }] }, app.splitAmount('skyr 2 stück')), null, 'nicht raten');
  const mandeln = { name: 'Mandeln', portions: [{ label: 'Handvoll', grams: 25 }] };
  for (const q of ['mandeln 10 stück', '5 mandeln stück', 'mandeln 2 el', 'mandeln 10 el']) assert.equal(app.amountFor(mandeln, app.splitAmount(q)), null, q);
  assert.equal(app.amountFor(mandeln, app.splitAmount('2 handvoll mandeln')).grams, 50);
  assert.equal(app.amountFor({ name: 'Mandeln', portions: [{ label: 'Esslöffel', grams: 9 }] }, app.splitAmount('mandeln 2 el')).grams, 18);
  assert.equal(app.namesPortion({ label: 'Esslöffel' }, 'el'), true, 'die Suche erkennt den Löffel');
  assert.equal(app.namesPortion({ label: 'TL' }, 'teeloffel'), true);
  assert.equal(app.amountFor({ name: 'Eier Bio', portions: [{ label: 'Stück', grams: 60 }, { label: 'Packung', grams: 600 }] }, app.splitAmount('2 ei')).grams, 120);
  assert.equal(app.splitAmount('Quark 20 %'), null);
  assert.equal(app.amountFor({ portions: [] }, app.splitAmount('2x reis')), null);
  assert.equal(app.amountFor(skyr, app.splitAmount('20x skyr')), null);                 // über 5 kg
  same(app.amountFor({ quick: true, portions: [] }, app.splitAmount('pizza 2')), { grams: 200, portion: { label: 'Portion', count: 2 } });
  assert.equal(app.amountFor({ quick: true, portions: [] }, app.splitAmount('pizza 200 g')), null);
});

test('Ziel ausrechnen: Kalorien aus Verbrauch und Tempo, Makros passen dazu, Eigenes bleibt', () => {
  const base = { tdee: 2680, rest: 2560, train: 2800, kg: 81 };
  const keep = app.planGoals(base);
  assert.equal(keep.base.kcal, 2700);
  assert.equal(keep.train, null);
  assert.equal(keep.base.protein, 160);
  assert.equal(keep.base.fat, 75);
  const sum = (m) => m.carbs * 4 + m.protein * 4 + m.fat * 9 + m.fiber * 2;
  const cut = app.planGoals({ ...base, rate: -0.5, split: true, own: { protein: 170, fat: 70, fiber: 30 } });
  assert.equal(cut.base.kcal, 2000);                                   // 2560 − 0,5 × 7700 ÷ 7
  assert.equal(cut.train.kcal, 2250);
  for (const d of [cut.base, cut.train]) { assert.equal(d.protein, 170); assert.equal(d.fat, 70); near(sum(d), d.kcal, 11, 'Makros'); }
  assert.equal(app.planGoals({ ...base, rate: 0.2 }).base.kcal, 2900);
  assert.equal(app.planGoals({ ...base, rate: -0.75, bmr: 1900 }).low, true);
  assert.equal(app.planGoals({ ...base, rate: -0.25, bmr: 1900 }).low, false);
  const tiny = app.planGoals({ tdee: 1500, rest: 1500, kg: 55, rate: -0.75, own: { protein: 140, fat: 80, fiber: 20 } });
  assert.ok(tiny.base.carbs >= 0 && tiny.base.fat <= 40);
  const floor = app.planGoals({ tdee: 600, rest: 600, kg: 80, rate: -0.75 });
  assert.equal(floor.base.kcal, 1200); assert.equal(floor.low, true);
  // Untergrenze greift: Tempo und Datum gelten für die 1.200 kcal, die dastehen (1.730 − 1.200 = 530 kcal am Tag)
  const small = app.planGoals({ tdee: 1730, rest: 1730, kg: 61.8, rate: -0.75 });
  assert.deepEqual([small.base.kcal, small.floored], [1200, true]);
  near(small.pace, (-530 * 7) / 7700, 1e-9);
  const both = app.planGoals({ tdee: 1700, rest: 1600, train: 1800, kg: 60, rate: -0.5, split: true });          // Ruhetag 1.200 statt 1.050, Trainingstag 1.250
  near(both.pace, ((1225 - 1700) * 7) / 7700, 1e-9);
  assert.deepEqual([cut.floored, cut.pace], [false, -0.5]);
  assert.equal(floor.pace, 0);
  const lowCarb = app.planGoals({ tdee: 1900, rest: 1900, kg: 82, rate: -0.75, heightCm: 165 });              // vorher 165 g Eiweiß und 0 g Kohlenhydrate
  assert.deepEqual([lowCarb.base.kcal, lowCarb.base.protein, lowCarb.base.fat, lowCarb.base.carbs, lowCarb.over], [1200, 130, 55, 30, 0]);
  const heavy = app.planGoals({ tdee: 3600, rest: 3600, kg: 180, rate: -0.5, heightCm: 180 });                  // BMI 30 bei 180 cm sind 97,2 kg
  assert.deepEqual([heavy.base.protein, heavy.base.fat], [195, 85]);
  assert.equal(app.planGoals({ ...base, heightCm: 180 }).base.protein, 160);
  const above = app.planGoals({ tdee: 1500, rest: 1500, kg: 80, rate: -0.5, own: { protein: 250, fat: 55, fiber: 30 } });
  assert.deepEqual([above.base.kcal, above.base.carbs, above.over], [1200, 0, 355], 'viel eigenes Eiweiß: Makros über dem Ziel');
  assert.equal(cut.over, 0);
  const own = app.planGoals({ ...base, split: true, own: { protein: 160, fat: 70, fiber: 30, trainOn: true, train: { protein: 200, fat: null } } });
  assert.equal(own.base.protein, 160); assert.equal(own.train.protein, 200); assert.equal(own.train.fat, 70);
});
