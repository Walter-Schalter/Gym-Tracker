/**
 * Gewichtstrend und Verbrauch (js/trend.js, js/energy.js) ohne Browser.
 * Die festen Zahlen stammen aus dem Teststand (5.0.0) mit denselben Eingaben, dazu von Hand nachgerechnete Kernfälle.
 */
process.env.TZ = 'Europe/Berlin';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { fitTrend, weightTrend, trendCurve, trendNeeds, weightForecast, forecastHint, fmtForecastSpan, createWeightGoalStatus } = await import('../js/trend.js');
const { ENERGY, createEnergy } = await import('../js/energy.js');
const { addDays } = await import('../js/utils.js');

const TODAY = '2026-11-30';
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

/* Schlanke Ersatzteile für das, was in der App wohnt */
const sessionSummary = (s) => {
  const sets = s.entries.flatMap((e) => e.sets);
  return { exercises: s.entries.length, sets: sets.length, volumeKg: sets.reduce((a, x) => a + x.weight * x.reps, 0) };
};
const weightOn = (list, date) => {
  const kg = list.filter((w) => w.kg !== undefined);
  if (!kg.length) return null;
  return (kg.filter((w) => w.date <= date).pop() || kg[0]).kg;
};
const latestBodyValues = (list) => {
  const last = list.filter((w) => w.kg !== undefined).pop();
  return last ? { kg: { value: last.kg, date: last.date } } : {};
};
// Mifflin-St Jeor, Mann, Alter 30
const bodyAnchor = (p, kg) => (p && p.heightCm && kg > 0 ? { method: 'mifflin', bmr: Math.round(10 * kg + 6.25 * p.heightCm - 145) } : null);
const { sessionEnergy, eatByDate, estimateTdee } = createEnergy({ sessionSummary, weightOn, latestBodyValues, bodyAnchor });
const weightGoalStatus = createWeightGoalStatus({ normWeightGoals: (g) => ({ target: g.target, milestones: g.milestones || [] }) });

const PROFILE = { heightCm: 180, sex: 'm' };
/** n Wiegungen im Abstand von step Tagen, die letzte heute. */
const weights = (n, startKg, perDay, step = 1) => Array.from({ length: n }, (_, i) => ({
  date: addDays(TODAY, -(n - 1 - i) * step), kg: Math.round((startKg + perDay * i * step) * 100) / 100 }));
/** Kalorien für die letzten n abgeschlossenen Tage. */
const kcal = (n, v) => new Map(Array.from({ length: n }, (_, i) => [addDays(TODAY, -(i + 1)), v]));
const session = (daysAgo, duration, n = 15) => ({
  date: addDays(TODAY, -daysAgo), duration, entries: [{ sets: Array.from({ length: n }, () => ({ weight: 80, reps: 8 })) }] });

describe('Gewichtstrend', () => {
  test('tägliches Wiegen auf einer Geraden: Tempo und Trendgewicht stimmen', () => {
    const w = weights(28, 90, -0.07);                        // 90,00 → 88,11
    const t = weightTrend(w, TODAY);
    assert.equal(t.ok, true);
    assert.equal(t.n, 28);
    near(t.ratePerWeek, -0.4902861, 1e-6);
    near(t.trendKg, 88.1102135, 1e-6);
    near(t.kcalPerDay, -539, 2);                             // −0,07 kg × 7.700
    const curve = trendCurve(w, TODAY);
    assert.equal(curve.length, 28);
    near(curve.at(-1).kg, t.trendKg);
    assert.equal(t.smoothed.length, 28);
  });
  test('seltenes Wiegen (alle 14 Tage) ergibt über acht Wochen einen Trend', () => {
    const t = weightTrend(weights(5, 90, -0.05, 14), TODAY);
    assert.deepEqual([t.ok, t.n, t.days, t.spanDays], [true, 4, 56, 42]);
    near(t.ratePerWeek, -0.3513439, 1e-6);
    near(t.trendKg, 87.2014191, 1e-6);
  });
  test('ein Ausreißer am letzten Tag (+3 kg) verschiebt den Trend kaum', () => {
    const w = weights(28, 90, -0.07);
    w[27] = { ...w[27], kg: w[27].kg + 3 };
    const t = weightTrend(w, TODAY);
    near(t.ratePerWeek, -0.4661331, 1e-6);
    near(t.trendKg, 88.1430577, 1e-6);
  });
  test('zu wenige Daten und leere Liste', () => {
    const few = weightTrend(weights(4, 90, -0.07), TODAY);
    assert.deepEqual([few.ok, few.n, few.ratePerWeek, few.trendKg], [false, 4, null, null]);
    assert.equal(trendNeeds(few), 'ab 5 Werten');
    const none = weightTrend([], TODAY);
    assert.deepEqual([none.ok, none.n, none.lastDate], [false, 0, null]);
    assert.deepEqual(trendCurve([], TODAY), []);
    assert.equal(fitTrend([]), null);
    assert.equal(weightForecast(none, 80, TODAY).status, 'few');
    assert.match(forecastHint(weightForecast(none, 80, TODAY), none).short, /ab 5 Check-ins/);
  });
  test('Prognose und Spanne in Worten', () => {
    const f = weightForecast(weightTrend(weights(28, 90, -0.07), TODAY), 85, TODAY, -1);
    assert.equal(f.status, 'ok');
    near(f.days.mid, 47.3481165, 1e-6);
    assert.equal(f.date, '2027-01-16');
    assert.equal(fmtForecastSpan(f.days, 3), 'ca. 5–9 Wochen');
    assert.equal(fmtForecastSpan({ min: 200, mid: 240, max: Infinity }), 'ca. 8 Monate, noch unsicher');
    assert.equal(fmtForecastSpan({ since: 0, min: 0, mid: 2, max: 3 }, 11), 'laut Trend fast geschafft');
  });
});

describe('Ziel erreicht', () => {
  const goal = (startDate) => ({ target: { kg: 85, setAt: startDate, startKg: 90, startDate } });
  test('ab dem 29.12.2026 reicht eine einzelne Wiegung nicht, der Trend muss dort sein', () => {
    const list = Array.from({ length: 14 }, (_, i) => ({ date: addDays('2027-01-01', i), kg: Math.round((87 - 0.05 * i) * 100) / 100 }));
    list.push({ date: '2027-01-15', kg: 84.8 });
    const s = weightGoalStatus(goal('2027-01-01'), list, '2027-01-15');
    assert.deepEqual([s.reached, s.steps[0].touchedAt, s.byTrend], [false, '2027-01-15', true]);
    near(s.progress, 0.7555854, 1e-6);
  });
  test('ältere Wiegungen: Erreichtes bleibt erreicht', () => {
    const s = weightGoalStatus(goal('2026-11-01'), [{ date: '2026-11-20', kg: 84.9 }], TODAY);
    assert.deepEqual([s.reached, s.reachedAt], [true, '2026-11-20']);
  });
});

describe('Trainingsverbrauch', () => {
  test('6 Sekunden Training (früher 81 kcal) zählen als Schätzung aus den Sätzen', () => {
    // 2 Sätze: 2 × 3,5 + 2 = 9 min; MET 3,5 + 0,289 + 0,296 = 4,085; (MET − 1) × 80 kg × 9/60 h = 37 kcal
    assert.deepEqual(sessionEnergy(session(1, 6, 2), 80), { kcal: 37, minutes: 9, met: 4.1, estimatedDuration: true, sets: 2 });
  });
  test('gemessene Zeit: 57 Minuten, 15 Sätze, 80 kg', () => {
    // MET 3,5 + 0,453 + 0,351 = 4,304; 3,304 × 80 × 0,95 = 251 kcal
    assert.deepEqual(sessionEnergy(session(1, 57 * 60), 80), { kcal: 251, minutes: 57, met: 4.3, estimatedDuration: false, sets: 15 });
  });
  test('ohne Gewicht zählen 75 kg, ohne Sätze nichts', () => {
    assert.equal(ENERGY.defaultKg, 75);
    assert.equal(sessionEnergy(session(1, 3600), null).kcal, 244);
    assert.equal(sessionEnergy(session(1, 3600, 0), 80).kcal, 0);
    assert.equal(eatByDate([], [], '2026-11-01', TODAY).size, 0);
  });
});

describe('Tagesverbrauch', () => {
  test('Start in den ersten Wochen: Training verteilt sich auf die Tage seit der ersten Einheit', () => {
    const r = estimateTdee(weights(10, 80, 0), kcal(10, 2600), TODAY, [session(2, 3600), session(5, 3600), session(8, 3600)], PROFILE);
    assert.deepEqual([r.ok, r.source, r.rest, r.train, r.tdee, r.sd], [true, 'data', 2430, 2690, 2530, 187]);
    assert.deepEqual([r.sessions, r.eatAvg, r.share], [3, 259, 3 / 8]);      // tdee = Ruhe + 3 × 259 ÷ 8
  });
  test('volle Daten ohne Körperprofil', () => {
    const r = estimateTdee(weights(35, 82, -0.05), kcal(35, 2200), TODAY);
    assert.deepEqual([r.ok, r.source, r.rest, r.train, r.tdee, r.sd], [true, 'data', 2590, null, 2590, 39]);
    near(r.slopePerWeek, -0.35, 0.002);
    near(r.trendKg, 80.3, 1e-9);
  });
  test('Startwert Grundumsatz × 1,3', () => {
    const r = estimateTdee(weights(1, 80, 0), new Map(), TODAY, [], PROFILE);   // 1780 × 1,3 = 2314
    assert.deepEqual([r.ok, r.source, r.anchor.bmr, r.rest, r.tdee, r.trendKg], [true, 'prior', 1780, 2310, 2310, null]);
  });
  test('keine Körperdaten und leere Listen: Grund in Du-Form', () => {
    for (const r of [estimateTdee(weights(3, 80, 0), kcal(3, 2500), TODAY), estimateTdee([], new Map(), TODAY)]) {
      assert.equal(r.ok, false);
      assert.match(r.reason, /^Trag Größe und Geschlecht ein\./);
    }
    assert.match(estimateTdee([], new Map(), TODAY, [], PROFILE).reason, /^Trag dein Gewicht ein/);
  });
});
