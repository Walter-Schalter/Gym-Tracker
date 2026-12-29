/**
 * IRONLOG – Logik-Tests ohne Browser.
 * Start:  node --test tests/logic.test.mjs      (oder: npm test)   · benötigt Node 18+ und keine weiteren Pakete
 *
 * Die App wird aus index.html geladen (tests/harness.mjs) und gibt ihre reinen Funktionen über
 * window.__IRONLOG_TEST__ heraus. Datum ist fest: Mo., 30.11.2026, 12:00 Uhr (Berlin).
 */
process.env.TZ = 'Europe/Berlin';

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadApp } from './harness.mjs';

const NOW = Date.UTC(2026, 10, 30, 11, 0, 0);          // 30.11.2026 12:00 MEZ (Montag)
const TODAY = '2026-11-30';
const app = loadApp({ now: NOW });
/** Vergleicht Objekte aus der App-VM (anderer Realm) nach Inhalt. */
const same = (actual, expected) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);
const near = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, msg || `${a} ≈ ${b}`);

/** Abgeschlossene Trainingseinheit an einem Datum. */
function session(date, { rest = false, id = `s-${date}` } = {}) {
  return app.normSession({
    id, date, splitId: 'sp1', splitName: rest ? 'Pausentag' : 'Push', isRestDay: rest,
    entries: rest ? [] : [{ exerciseId: 'ex1', machineId: 'm1', sets: [{ weight: 80, reps: 8, completed: true }] }]
  });
}
function setSessions(list) {
  // Die App hält S.sessions immer neueste zuerst (sortSessions) – Tests bilden das nach
  app.S.sessions = list.filter(Boolean).sort((a, b) => b.date.localeCompare(a.date) || b.timestamp - a.timestamp);
  app.Idx.touch();
}

describe('Grundlagen', () => {
  test('Build-Kennung ist in index.html, Meta-Tag und sw.js gleich', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
    const meta = html.match(/<meta name="ironlog-build" content="([^"]+)">/)[1];
    const swBuild = sw.match(/const BUILD = '([^']+)'/)[1];
    assert.equal(meta, app.APP_BUILD);
    assert.equal(swBuild, app.APP_BUILD);
  });
  test('feste Testzeit greift', () => {
    assert.equal(app.todayIso(), TODAY);
    assert.equal(app.addDays(TODAY, -30), '2026-10-31');
    assert.equal(app.addDays('2026-03-28', 2), '2026-03-30');   // über die Zeitumstellung hinweg
  });
  test('Zahlen mit Komma und Punkt', () => {
    assert.equal(app.parseNum('82,5'), 82.5);
    assert.equal(app.parseNum('82.5'), 82.5);
    assert.equal(app.parseNum(''), null);
    assert.equal(app.parseNum('abc'), null);
  });
});

describe('Trainingslogik', () => {
  test('Wiederholungen mit Partials', () => {
    assert.equal(app.effectiveReps(8, 2), 9);
    assert.equal(app.effectiveReps(0, 4), 0);
  });
  test('1RM-Schätzung (Brzycki bis 10, darüber Epley)', () => {
    assert.equal(app.calcE1RM(100, 1), 100);
    near(app.calcE1RM(100, 10), 100 * 36 / 27, 1e-9);
    near(app.calcE1RM(100, 12), 140, 1e-9);
    assert.equal(app.calcE1RM(0, 8), 0);
  });
  test('Volumen inklusive Dropsets', () => {
    assert.equal(app.calcSetVolume({ weight: 50, reps: 10 }), 500);
    assert.equal(app.calcSetVolume({ weight: 50, reps: 10, type: 'dropset', drops: [{ weight: 30, reps: 8 }, { weight: 0, reps: 5 }] }), 740);
  });
  test('Einheiten-Normalisierung verwirft Ungültiges', () => {
    assert.equal(app.normSession({ date: TODAY }), null);
    assert.equal(app.normSession({ id: 'x', date: '30.11.2026' }), null);
    const s = session(TODAY);
    assert.equal(s.entries.length, 1);
    assert.equal(app.isWorkoutSession(s), true);
    assert.equal(app.isWorkoutSession(session(TODAY, { rest: true })), false);
  });
  test('Wochentage aus dem Namen des Trainingstags', () => {
    assert.deepEqual([...app.weekdaysInName('Montag – Push')], [1]);
    assert.deepEqual([...app.weekdaysInName('Di/Do – Pull')].sort(), [2, 4]);
    assert.equal(app.weekdaysInName('Beine').size, 0);
  });
});

describe('Trainings-Timer', () => {
  test('laufender Timer: gespeicherte + laufende Sekunden', () => {
    const d = { timerElapsed: 600, timerStartedAt: NOW - 60000 };
    assert.equal(app.draftElapsedSec(d), 660);
  });
  test('pausierter Timer zählt nicht weiter', () => {
    assert.equal(app.draftElapsedSec({ timerElapsed: 125 }), 125);
  });
  test('vergessener Timer wird bei 3:30 h gestoppt', () => {
    const d = { timerElapsed: 0, timerStartedAt: NOW - 4 * 3600 * 1000 };
    assert.equal(app.capForgottenTimer(d), true);
    assert.equal(d.timerElapsed, app.MAX_TIMER_SEC);
    assert.equal(d.timerStartedAt, undefined);
    assert.equal(app.capForgottenTimer({ timerElapsed: 100, timerStartedAt: NOW - 1000 }), false);
  });
  test('Anzeigeformat', () => {
    assert.equal(app.fmtTimer(65), '01:05');
    assert.equal(app.fmtTimer(3725), '1:02:05');
    assert.equal(app.fmtTimer(-5), '00:00');
  });
});

describe('Plan- und Backup-Normalisierung', () => {
  const base = () => ({
    app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION,
    data: {
      exercises: [{ id: 'ex1', name: 'Bankdrücken', category: 'Brust' }],
      machines: [{ id: 'm1', exerciseId: 'ex1', name: 'Langhantel', unit: 'kg' }],
      splits: [{ id: 'sp1', order: 1, name: 'Montag – Push', items: [{ exerciseId: 'ex1', targetSets: 3 }, { exerciseId: 'fehlt', targetSets: 2 }] }],
      sessions: [session('2026-11-23'), { id: 'kaputt' }]
    }
  });
  test('ungültige Eingaben werden abgelehnt', () => {
    assert.equal(app.parseBackup('').ok, false);
    assert.equal(app.parseBackup('{kein json').ok, false);
    assert.equal(app.parseBackup(JSON.stringify({ data: { exercises: [] } })).ok, false);
    const noPlan = base(); noPlan.data.splits = [];
    assert.equal(app.parseBackup(JSON.stringify(noPlan)).ok, false);
  });
  test('Plan: Übungen ohne Stammdaten fallen heraus, kaputte Einheiten werden gezählt', () => {
    const r = app.parseBackup(JSON.stringify(base()));
    assert.equal(r.ok, true);
    assert.equal(r.data.splits[0].items.length, 1);
    assert.equal(r.counts.sessions, 1);
    assert.equal(r.dropped, 1);
  });
  test('altes Backup ohne Ernährung lässt Ernährung unverändert', () => {
    const r = app.parseBackup(JSON.stringify(base()));
    assert.equal(r.data.nutrition, null);
    assert.equal(r.counts.nutriEntries, null);
  });
  test('Backup 2.2/2.3 ohne Gewicht lässt das Gewicht unverändert', () => {
    const b = base();
    b.data.nutrition = { foods: [], entries: [], goals: [] };
    const r = app.parseBackup(JSON.stringify(b));
    assert.notEqual(r.data.nutrition, null);
    assert.equal(r.data.nutrition.weights, null);
    assert.equal(r.counts.weights, null);
  });
  test('Export → Import ergibt denselben Bestand (inkl. Ernährung und Gewicht)', () => {
    const r = app.parseBackup(JSON.stringify(base()));
    Object.assign(app.S, { exercises: r.data.exercises, machines: r.data.machines, splits: r.data.splits, sessions: r.data.sessions });
    app.Nutri.foods = [app.normFood({ id: 'f1', name: 'Skyr', per100: { kcal: 63, protein: 11 } })];
    app.Nutri.log = [app.normNutriEntry({ id: 'n1', date: TODAY, time: '08:00', foodId: 'f1', name: 'Skyr', grams: 250, per100: { kcal: 63, protein: 11 } })];
    app.Nutri.goals = app.normGoalList([{ from: TODAY, kcal: 2600, protein: 160 }]);
    app.Nutri.weights = app.normWeightList([{ date: TODAY, kg: 80.4 }]);
    app.Nutri.profile = app.normBodyProfile({ heightCm: 182, sex: 'm' });
    app.Nutri.loaded = true;
    const payload = app.buildBackupPayload();
    const again = app.parseBackup(JSON.stringify(payload));
    assert.equal(again.ok, true);
    assert.equal(again.counts.sessions, 1);
    assert.equal(again.counts.foods, 1);
    assert.equal(again.counts.nutriEntries, 1);
    assert.equal(again.counts.weights, 1);
    assert.equal(again.data.nutrition.goals[0].kcal, 2600);
    assert.equal(again.data.nutrition.weights[0].kg, 80.4);
    same(again.data.nutrition.profile, { heightCm: 182, sex: 'm' });
  });
  test('Backup ohne Körperprofil lässt das Profil unverändert', () => {
    const b = base();
    b.data.nutrition = { foods: [], entries: [], goals: [], weights: [] };
    const r = app.parseBackup(JSON.stringify(b));
    assert.equal(r.data.nutrition.profile, null);
  });
});

describe('Ernährung: Summen und Normalisierung', () => {
  test('Werte eines Eintrags und Tagessumme', () => {
    const per100 = { kcal: 380, carbs: 6, protein: 78, fat: 5, fiber: 1 };
    const e1 = app.normNutriEntry({ id: 'a', date: TODAY, time: '07:00', name: 'Whey', grams: 30, per100 });
    const e2 = app.normNutriEntry({ id: 'b', date: TODAY, time: '12:00', name: 'Whey', grams: 45.5, per100 });
    near(app.entryValues(e1).kcal, 114);
    const sum = app.sumEntries([e1, e2]);
    near(sum.kcal, 114 + 172.9, 1e-9);
    near(sum.protein, 23.4 + 35.49, 1e-9);
  });
  test('Einträge ohne Menge oder mit falschem Datum werden verworfen; Zeit wird repariert', () => {
    assert.equal(app.normNutriEntry({ id: 'x', date: TODAY, grams: 0 }), null);
    assert.equal(app.normNutriEntry({ id: 'x', date: 'heute', grams: 10 }), null);
    assert.equal(app.normNutriEntry({ id: 'x', date: TODAY, grams: 10, time: '25:99' }).time, '12:00');
  });
  test('100-g-Werte werden begrenzt, Schnell-Gerichte (je Portion) nicht', () => {
    assert.equal(app.normFood({ id: 'f', name: 'Fehler', per100: { kcal: 1500 } }).per100.kcal, 900);
    assert.equal(app.normFood({ id: 'q', name: 'Döner', quick: true, per100: { kcal: 1150 } }).per100.kcal, 1150);
  });
});

describe('Ernährung: Ziel-Auflösung mit Trainingstagen', () => {
  beforeEach(() => {
    app.S.splits = [app.normSplit({ id: 'sp1', order: 1, name: 'Montag – Push', items: [] })];
    app.S.draft = null;
    app.Nutri.goals = app.normGoalList([
      { from: '2026-11-01', kcal: 2400, protein: 150 },
      { from: '2026-11-20', kcal: 2600, protein: 160, carbs: 280, trainOn: true, train: { kcal: 2900, protein: null } }
    ]);
    setSessions([session('2026-11-25'), session('2026-11-26', { rest: true })]);
  });
  test('Trainingstag: Einheit im Log, Ruhetag abgehakt, vergangener Tag ohne Log', () => {
    assert.equal(app.isTrainingDay('2026-11-25'), true);
    assert.equal(app.isTrainingDay('2026-11-26'), false);
    assert.equal(app.isTrainingDay('2026-11-27'), false);
  });
  test('heute ohne Log: Wochenplan entscheidet', () => {
    assert.equal(app.isTrainingDay(TODAY), true);                // Montag laut Plan
    assert.equal(app.isTrainingDay('2026-12-01'), false);        // Dienstag ohne Plan
  });
  test('Pausentag im Plan bekommt heute und künftig das Ziel für Ruhetage', () => {
    app.S.splits = [app.normSplit({ id: 'p1', order: 1, name: 'Montag – Pause', isRest: true, items: [] }), app.normSplit({ id: 'sp1', order: 2, name: 'Dienstag – Push', items: [] })];
    assert.equal(app.isTrainingDay(TODAY), false);               // Montag: Pausentag
    assert.equal(app.Nutri.goalFor(TODAY).kcal, 2600);
    assert.equal(app.isTrainingDay('2026-12-01'), true);
    assert.equal(app.Nutri.goalFor('2026-12-01').kcal, 2900);
  });
  test('Ziel je Tag: Trainingstag-Werte, leere Felder übernehmen den Ruhetag', () => {
    const t = app.Nutri.goalFor('2026-11-25');
    assert.equal(t.trainDay, true);
    assert.equal(t.kcal, 2900);
    assert.equal(t.protein, 160);                                 // leer → Ruhetag-Wert
    assert.equal(t.carbs, 280);
    const r = app.Nutri.goalFor('2026-11-26');
    assert.equal(r.trainDay, false);
    assert.equal(r.kcal, 2600);
  });
  test('frühere Tage behalten ihr damaliges Ziel, davor gilt das erste', () => {
    assert.equal(app.Nutri.goalFor('2026-11-10').kcal, 2400);
    assert.equal(app.Nutri.goalFor('2026-10-01').kcal, 2400);
  });
  test('je Datum nur ein Ziel, sortiert', () => {
    const list = app.normGoalList([{ from: '2026-11-05', kcal: 1 }, { from: '2026-11-01', kcal: 2 }, { from: '2026-11-05', kcal: 3 }]);
    same(list.map((g) => [g.from, g.kcal]), [['2026-11-01', 2], ['2026-11-05', 3]]);
  });
});

describe('Ernährung: Kalorien-Grammgrenze und Netto-Analyse', () => {
  test('Grenze richtet sich nur nach Kalorien', () => {
    same(app.maxAmountForKcal(2600, 2000, 200), { state: 'ok', max: 300 });
    same(app.maxAmountForKcal(2600, 2000, 372), { state: 'ok', max: 161 });   // abgerundet
    same(app.maxAmountForKcal(2600, 2600, 200), { state: 'full', max: 0 });
    same(app.maxAmountForKcal(2600, 2800, 200), { state: 'full', max: 0 });
    same(app.maxAmountForKcal(null, 500, 200), { state: 'nogoal', max: null });
    same(app.maxAmountForKcal(2600, 500, 0), { state: 'nokcal', max: null });
    same(app.maxAmountForKcal(2600, 1400, 700, true), { state: 'ok', max: 1.7 });  // Portionen
  });
  test('Netto-Analyse: Brutto als Netto, Werte je 100 g', () => {
    const items = [
      { grams: '30', per100: { kcal: 380, carbs: 6, protein: 78, fat: 5, fiber: 1 } },
      { grams: '300', per100: { kcal: 47, carbs: 4.9, protein: 3.4, fat: 1.5, fiber: 0 } }
    ];
    const c = app.netAnalysisCalc(items, '', false);
    assert.equal(c.gross, 330);
    assert.equal(c.net, 330);
    near(c.tot.kcal, 255);
    near(c.per100.kcal, 255 / 330 * 100, 1e-9);
  });
  test('Netto-Analyse: Kochverlust erhöht die Werte je 100 g', () => {
    const items = [{ grams: '1000', per100: { kcal: 150, carbs: 20, protein: 10, fat: 3, fiber: 2 } }];
    const c = app.netAnalysisCalc(items, '750', true);
    assert.equal(c.net, 750);
    near(c.per100.kcal, 200, 1e-9);
    near(c.per100.protein, 13.333333333, 1e-6);
    assert.equal(app.netAnalysisCalc(items, '', true).per100.kcal, 0);     // ohne Netto keine Division durch 0
  });
});

describe('Körpergewicht: Trend, Verbrauch und g/kg', () => {
  const series = (days, startKg, perDay, { from = TODAY } = {}) =>
    Array.from({ length: days }, (_, i) => ({ id: `w${i}`, date: app.addDays(from, -(days - 1) + i), kg: startKg + perDay * i, createdAt: i }));

  test('Normalisierung: ein Wert je Tag, unplausible Werte fallen heraus', () => {
    const list = app.normWeightList([
      { id: 'a', date: TODAY, kg: '80,4', createdAt: 1 },
      { id: 'b', date: TODAY, kg: 80.1, createdAt: 2 },
      { id: 'c', date: '2026-11-29', kg: 5 },
      { id: 'd', date: 'gestern', kg: 80 }
    ]);
    assert.equal(list.length, 1);
    assert.equal(list[0].kg, 80.1);
  });
  test('Gewicht an einem Tag', () => {
    const list = app.normWeightList([{ date: '2026-11-10', kg: 82 }, { date: '2026-11-20', kg: 81 }]);
    assert.equal(app.weightOn(list, '2026-11-15'), 82);
    assert.equal(app.weightOn(list, '2026-11-25'), 81);
    assert.equal(app.weightOn(list, '2026-11-01'), 82);              // vor der ersten Messung
    assert.equal(app.weightOn([], TODAY), null);
  });
  test('Wochenschnitt und Trend', () => {
    const list = app.normWeightList(series(14, 82, -0.1));          // 82,0 → 80,7
    const st = app.weightStats(list, TODAY);
    near(st.latest.kg, 80.7, 1e-9);
    near(st.avg7, 81.0, 1e-9);                                       // Mittel aus 81,3 … 80,7
    near(st.prev7, 81.7, 1e-9);
    near(st.weekDelta, -0.7, 1e-9);
    near(st.trendPerWeek, -0.692, 0.01);                              // gleiche Rechnung wie Trend und Prognose
    assert.equal(app.weightStats([], TODAY), null);
  });
  test('Trend braucht genug Wiegungen', () => {
    const list = app.normWeightList([{ date: '2026-11-28', kg: 80 }, { date: TODAY, kg: 79.8 }]);
    assert.equal(app.weightStats(list, TODAY).trendPerWeek, null);
  });
  const kcalDays = (n, v, { skipToday = false } = {}) => {
    const m = new Map();
    for (let i = skipToday ? 1 : 0; i < n; i++) m.set(app.addDays(TODAY, -i), v);
    return m;
  };
  test('Verbrauch: stabile Daten → Ruhe ≈ Kalorien − Gewichtsänderung × 7.700', () => {
    const weights = app.normWeightList(series(35, 82, -0.05));       // −0,35 kg/Woche
    const r = app.estimateTdee(weights, kcalDays(35, 2200), TODAY);
    assert.equal(r.ok, true);
    assert.equal(r.source, 'data');
    near(r.slopePerWeek, -0.35, 0.05);
    near(r.tdee, 2585, 60);                                           // 2200 + 0,05 × 7700
    assert.equal(r.train, null);                                      // ohne Einheiten kein Trainingstag-Wert
    near(r.balance, 2200 - r.tdee, 1);
    assert.equal(r.confidence.level, 'Hohe Genauigkeit');
  });
  test('Verbrauch: heute zählt nicht, Tage ≤ 800 kcal und Lücken auch nicht', () => {
    const weights = app.normWeightList(series(35, 80, 0));
    const kcal = kcalDays(35, 2400);
    const base = app.estimateTdee(weights, kcal, TODAY);
    kcal.set(TODAY, 300);                                             // angefangener Tag
    kcal.set(app.addDays(TODAY, -3), 500);                            // unvollständig getrackt
    kcal.delete(app.addDays(TODAY, -4));                              // Lücke
    const r = app.estimateTdee(weights, kcal, TODAY);
    near(r.avgIntake, 2400, 1e-9);
    near(r.tdee, base.tdee, 30);
    assert.equal(r.trackedDays, base.trackedDays - 2);
  });
  test('Verbrauch braucht genug Daten – ohne Körperprofil', () => {
    const kcal = kcalDays(28, 2200);
    const r0 = app.estimateTdee(app.normWeightList(series(3, 80, 0)), kcal, TODAY);
    assert.equal(r0.ok, false);
    assert.match(r0.reason, /wiege dich dreimal/);
    const fewDays = new Map([[app.addDays(TODAY, -1), 2000], [app.addDays(TODAY, -2), 2000]]);
    const r1 = app.estimateTdee(app.normWeightList(series(21, 80, 0)), fewDays, TODAY);
    assert.equal(r1.ok, false);
    assert.match(r1.reason, /Noch 5 Tage Essen/);
  });
  test('Körperprofil: Startwert BMR × 1,3 ohne genug Daten', () => {
    const w = app.normWeightList([{ date: TODAY, kg: 80 }]);
    const r = app.estimateTdee(w, new Map(), TODAY, [], { heightCm: 180, sex: 'm' });
    // Mifflin: 10·80 + 6,25·180 − 5·30 + 5 = 1780 → × 1,3 = 2314
    assert.equal(r.ok, true);
    assert.equal(r.source, 'prior');
    assert.equal(r.anchor.method, 'mifflin');
    assert.equal(r.anchor.bmr, 1780);
    assert.equal(r.rest, 2310);
    assert.equal(r.balance, null);
  });
  test('Körperprofil: Untergrenze BMR × 1,15', () => {
    const weights = app.normWeightList(series(35, 80, 0));
    const r = app.estimateTdee(weights, kcalDays(35, 1000), TODAY, [], { heightCm: 180, sex: 'm' });
    assert.equal(r.source, 'data');
    assert.ok(r.rest >= Math.round(1780 * 1.15 / 10) * 10 - 10, `rest ${r.rest}`);
    assert.ok(r.balance < 0);
  });
  test('US-Navy-KFA, Katch-McArdle und Mifflin', () => {
    const bfM = app.navyBodyFat({ sex: 'm', heightCm: 180, neck: 38, waist: 85 });
    near(bfM, 16.1, 0.05);
    const bfW = app.navyBodyFat({ sex: 'w', heightCm: 168, neck: 33, waist: 72, hip: 98 });
    near(bfW, 27, 2);
    assert.equal(app.navyBodyFat({ sex: 'w', heightCm: 168, neck: 33, waist: 72 }), null);   // Hüfte fehlt
    assert.equal(app.navyBodyFat({ sex: 'm', heightCm: 180, neck: 40, waist: 38 }), null);   // unplausibel
    // RFM und Mischung 40 % Navy / 60 % RFM
    near(app.rfmBodyFat({ sex: 'm', heightCm: 180, waist: 85 }), 21.6, 0.05);          // 64 − 20 × 180/85
    near(app.rfmBodyFat({ sex: 'w', heightCm: 168, waist: 72 }), 29.3, 0.05);          // 76 − 20 × 168/72
    near(app.hybridBodyFat({ sex: 'm', heightCm: 180, neck: 38, waist: 85 }), 0.4 * 16.1 + 0.6 * 21.6, 0.1);
    near(app.hybridBodyFat({ sex: 'w', heightCm: 168, neck: 33, waist: 72 }), 29.3, 0.05); // ohne Hüfte: nur RFM
    assert.equal(app.hybridBodyFat({ sex: 'm', heightCm: 180, neck: 38 }), null);          // ohne Taille nichts
    const k = app.bodyAnchor({ heightCm: 180, sex: 'm' }, 80, { neck: 38, waist: 85 });
    near(k.bodyFat, 19.4, 0.1);
    assert.equal(k.method, 'katch');
    near(k.bmr, 370 + 21.6 * 80 * (1 - k.bodyFat / 100), 1);
    const w = app.bodyAnchor({ heightCm: 168, sex: 'w' }, 62);
    assert.equal(w.method, 'mifflin');
    assert.equal(w.bmr, Math.round(620 + 1050 - 150 - 161));
    assert.equal(app.bodyAnchor({ heightCm: null, sex: 'm' }, 80), null);
    same(app.normBodyProfile({ heightCm: '181,4', sex: 'x' }), { heightCm: 181, sex: null });
    same(app.normBodyProfile(null), { heightCm: null, sex: null });
  });
  test('Taille/Hüfte: entspannt und angespannt getrennt, alte Einzelwerte zählen als entspannt', () => {
    same(app.normWeight({ date: TODAY, m: { waist_r: 84, waist_t: 81, hip_r: 98, hip_t: 97 } }).m, { waist_r: 84, waist_t: 81, hip_r: 98, hip_t: 97 });
    same(app.normWeight({ date: TODAY, m: { waist: 85, hip: 99 } }).m, { waist_r: 85, hip_r: 99 });
    same(app.normWeight({ date: TODAY, m: { waist: 85, waist_r: 84 } }).m, { waist_r: 84 });   // neuer Wert gewinnt
    // KFA nutzt die entspannten Werte
    const w = app.normWeightList([{ date: TODAY, kg: 80, m: { neck: 38, waist_r: 85, waist_t: 80 } }]);
    const r = app.estimateTdee(w, new Map(), TODAY, [], { heightCm: 180, sex: 'm' });
    assert.equal(r.anchor.method, 'katch');
    near(r.anchor.bodyFat, 0.4 * 16.1 + 0.6 * (64 - 20 * 180 / 85), 0.1);   // Mischung aus entspannten Werten
  });
  test('Körperfigur: jüngste Werte, Veränderung seit Start, Breite folgt dem Umfang', () => {
    const list = app.normWeightList([
      { id: 'a', date: '2026-10-01', kg: 84, m: { waist_r: 90, armL_r: 34, armR_r: 35 } },
      { id: 'b', date: '2026-11-20', kg: 81.5, m: { waist_r: 86.5, arm_r: 36 } }
    ]);
    const m = app.bodyFigureModel(list, { heightCm: 180, sex: 'm' });
    assert.equal(m.sex, 'm');
    assert.equal(m.parts.waist.value, 86.5);
    assert.equal(m.parts.waist.delta, -3.5);
    near(m.parts.arm.delta, 1.5, 1e-9);                     // L/R gemittelt (34,5) → 36
    assert.equal(m.parts.hip.measured, false);              // fehlt → Referenz zum Zeichnen
    assert.equal(m.kg.delta, -2.5);
    assert.equal(m.changed, true);
    const g = app.bodyFigureGeometry(m);
    const g0 = app.bodyFigureGeometry(m, { use: 'start' });
    assert.ok(g.widths.waist < g0.widths.waist);
    assert.match(g.body, /^M[\d.]+ [\d.]+C/);
    assert.ok(g.body.endsWith('Z'));
    const w = app.bodyFigureModel([], { sex: 'w' });
    assert.equal(w.measuredCount, 0);
    assert.equal(w.kg, null);
    assert.ok(app.bodyFigureGeometry(w).bun);              // Frauenfigur mit Dutt
    assert.equal(app.bodyFigureModel([], null).sexKnown, false);
  });
  test('Körperfigur: links/rechts getrennt und Farbzonen (Muskel/Fett)', () => {
    const list = app.normWeightList([
      { id: 'a', date: '2026-10-01', m: { armL_r: 38, armR_r: 38.5, thigh_r: 60 } },
      { id: 'b', date: '2026-11-25', m: { waist_r: 102, shoulders_r: 123, chest_r: 110, chest_t: 113, armL_r: 38.5, armL_t: 41, armR_r: 39.6, armR_t: 40.2, thighL_r: 61, thighL_t: 63 } }
    ]);
    const m = app.bodyFigureModel(list, { heightCm: 182, sex: 'm' });
    assert.equal(m.sides.arm.sided, true);
    assert.equal(m.sides.arm.L.value, 38.5);
    assert.equal(m.sides.arm.R.value, 39.6);
    near(m.sides.arm.R.delta, 1.1, 1e-9);
    assert.equal(m.sides.thigh.L.value, 61);
    assert.equal(m.sides.thigh.R.value, 60);                 // nur gemeinsamer Wert → gilt für rechts
    const g = app.bodyFigureGeometry(m);
    assert.ok(g.widths.armR > g.widths.armL);
    const z = app.bodyFigureZones(m);
    assert.equal(z.whtr, 0.56);                              // 102 / 182
    assert.equal(z.waist, 'fat-high');
    assert.equal(z.hip, 'fat-high');
    assert.equal(z.armL, 'mus-mid');                         // +2,5 cm
    assert.equal(z.armR, 'mus-low');                         // +0,6 cm
    assert.equal(z.chest, 'mus-high');                       // +3 cm
    assert.equal(z.shoulders, 'mus-low');                    // 123 / 102 = 1,21 < 1,3
    assert.equal(z.thighL, 'mus-mid');                       // +2 cm
    assert.equal(z.thighR, 'none');                          // kein angespannter Wert
    // Ohne Größe keine Fett-Einordnung
    assert.equal(app.bodyFigureZones(app.bodyFigureModel(list, { sex: 'm' })).waist, 'none');
    assert.ok(app.FIGURE_CLASSES['fat-vhigh'].color);
  });
  test('Tagesstand danach: Gesamt, Anteil am Ziel, Rest und Überschuss', () => {
    const a = app.nutriAfter({ kcal: 750, protein: 70 }, { kcal: 250, protein: 25 }, { kcal: 2700, protein: 160 });
    same(a.kcal, { after: 1000, goal: 2700, pct: 37, rest: 1700, over: 0 });
    same(a.protein, { after: 95, goal: 160, pct: 59, rest: 65, over: 0 });
    const o = app.nutriAfter({ kcal: 2600, protein: 150 }, { kcal: 300, protein: 20 }, { kcal: 2700, protein: 160 });
    assert.equal(o.kcal.over, 200);
    assert.equal(o.kcal.rest, 0);
    assert.equal(o.protein.over, 10);
    same(app.nutriAfter({ kcal: 100, protein: 5 }, { kcal: 50, protein: 5 }, null).kcal, { after: 150, goal: null, pct: null, rest: null, over: null });
  });
  test('Kacheln: Noch offen / Über Ziel / Punktlandung', () => {
    same(app.goalGap('kcal', 2496, 2700), { state: 'open', value: 204 });
    same(app.goalGap('protein', 144.5, 160), { state: 'open', value: 15.5 });
    same(app.goalGap('protein', 176.4, 160), { state: 'over', value: 16.4 });
    same(app.goalGap('kcal', 2700.3, 2700), { state: 'exact', value: 0 });
    same(app.goalGap('protein', 160.02, 160), { state: 'exact', value: 0 });
    same(app.goalGap('kcal', 500, 0), { state: 'nogoal', value: null });
  });
  test('Höchstmenge bis Kalorienziel (Gramm und Portionen)', () => {
    same(app.maxAmountForKcal(2700, 1000, 250), { state: 'ok', max: 680 });
    same(app.maxAmountForKcal(2700, 1000, 450, true), { state: 'ok', max: 3.7 });
    same(app.maxAmountForKcal(2700, 2800, 100), { state: 'full', max: 0 });
    same(app.maxAmountForKcal(null, 0, 100), { state: 'nogoal', max: null });
    same(app.maxAmountForKcal(2700, 0, 0), { state: 'nokcal', max: null });
  });
  test('Netto-Analyse-Entwurf: Normalisierung', () => {
    assert.equal(app.normNetDraft(null), null);
    assert.equal(app.normNetDraft({ name: '  ', items: [] }), null);            // leer → kein Entwurf
    const d = app.normNetDraft({ name: 'Chili', items: [
      { key: 'i1', name: 'Hack', foodId: 'f1', per100: { kcal: '250', protein: 20 }, grams: '500,' },
      { name: '' },                                                              // ohne Namen verworfen
      'Müll'
    ], net: '1200', netTouched: 1, savedAt: 5 });
    assert.equal(d.name, 'Chili');
    assert.equal(d.items.length, 1);
    assert.equal(d.items[0].grams, '500,');                                     // angefangene Eingabe bleibt
    assert.equal(d.items[0].per100.kcal, 250);
    assert.equal(d.netTouched, true);
    assert.equal(d.savedAt, 5);
    assert.ok(app.normNetDraft({ name: '', items: [{ name: 'Reis', per100: { kcal: 350 } }] }));
  });
  test('Trainingsverbrauch: Dauer, Fallback Sätze × 3,5 + höchstens 10 min, MET 3,5–5,5', () => {
    const sets = Array.from({ length: 20 }, () => ({ weight: 80, reps: 8, completed: true }));
    const mk = (duration) => app.normSession({ id: `e${duration}`, date: app.addDays(TODAY, -2), splitId: 'sp1', splitName: 'Push', duration,
      entries: [{ exerciseId: 'ex1', machineId: 'm1', sets }] });
    const est = app.sessionEnergy(mk(undefined), 80);
    assert.equal(est.estimatedDuration, true);
    assert.equal(est.minutes, 80);                                    // 20 × 3,5 + 10
    assert.ok(est.met >= 3.5 && est.met <= 5.5);
    near(est.kcal, (est.met - 1) * 80 * 80 / 60, 15);
    const tracked = app.sessionEnergy(mk(3600), 80);
    assert.equal(tracked.estimatedDuration, false);
    assert.equal(tracked.minutes, 60);
    assert.ok(tracked.met >= 3.5 && tracked.met <= 5.5);
    // Einheiten fließen in Training/Ruhe ein: Training = Ruhe + Ø Einheit
    const weights = app.normWeightList(series(35, 80, 0));
    const sessions = [3, 5, 8, 10, 12, 15].map((d, i) => app.normSession({ id: `t${i}`, date: app.addDays(TODAY, -d), splitId: 'sp1', splitName: 'Push', duration: 3600,
      entries: [{ exerciseId: 'ex1', machineId: 'm1', sets }] }));
    const r = app.estimateTdee(weights, kcalDays(35, 2600), TODAY, sessions);
    assert.equal(r.sessions, 6);
    assert.ok(r.train > r.rest);
    near(r.train - r.rest, r.eatAvg, 15);
    assert.ok(r.tdee > r.rest && r.tdee < r.train);
  });
  test('Eiweiß pro kg', () => {
    assert.equal(app.proteinPerKg(160, 80), 2);
    assert.equal(app.proteinPerKg(160, null), null);
    assert.equal(app.proteinPerKg(0, 80), 0);
  });
  test('Ausgleichsgerade', () => {
    near(app.linSlope([{ x: 0, y: 1 }, { x: 1, y: 3 }, { x: 2, y: 5 }]), 2, 1e-12);
    assert.equal(app.linSlope([{ x: 1, y: 1 }]), null);
    assert.equal(app.linSlope([{ x: 1, y: 1 }, { x: 1, y: 2 }]), null);
  });
});

describe('Körper-Check-ins: Umfänge und Veränderung zum letzten Mal', () => {
  const list = () => app.normWeightList([
    { id: 'c1', date: '2026-11-02', kg: 82.4, m: { waist: 86, chest_r: 104, chest_t: 107, arm_r: 37.5 }, createdAt: 1 },
    { id: 'c2', date: '2026-11-16', m: { waist: 85.2, armL_r: 37.8, armR_r: 38.1 }, createdAt: 2 },      // nur Maße
    { id: 'c3', date: '2026-11-23', kg: 81.6, createdAt: 3 },                                            // nur Gewicht
    { id: 'c4', date: TODAY, kg: 81.6, m: { waist: 85.2, chest_r: 104.6, neck: 39 }, note: 'morgens nüchtern', createdAt: 4 }
  ]);

  test('alle Felder optional, aber mindestens ein Wert; Unbekanntes und Unplausibles fällt heraus', () => {
    assert.equal(app.normWeight({ date: TODAY }), null);
    assert.equal(app.normWeight({ date: TODAY, m: { waist: 5 } }), null);
    const c = app.normWeight({ date: TODAY, m: { waist: '84,3', foto: 'data:image/png;base64,AAAA', neck_t: 40 } });
    same(c.m, { waist_r: 84.3 });                              // alter Einzelwert → entspannt
    assert.equal(c.kg, undefined);
    assert.equal('foto' in c, false);
  });
  test('Fotos werden nie übernommen (auch nicht aus einem Backup)', () => {
    const c = app.normWeight({ date: TODAY, kg: 80, photo: 'data:image/jpeg;base64,/9j/', photos: ['x'] });
    same(Object.keys(c).sort(), ['createdAt', 'date', 'id', 'kg']);
  });
  test('Feldschlüssel: Hals/Taille/Hüfte einfach, Paare entspannt/angespannt, Arme/Beine optional L/R', () => {
    const keys = app.BODY_KEYS.map((f) => f.key);
    for (const k of ['neck', 'waist_r', 'waist_t', 'hip_r', 'hip_t', 'chest_r', 'chest_t', 'shoulders_r', 'shoulders_t', 'arm_r', 'armL_t', 'armR_r', 'thigh_t', 'thighL_r', 'thighR_t']) {
      assert.ok(keys.includes(k), k);
    }
    assert.equal(keys.includes('neck_t'), false);
    assert.equal(keys.includes('chestL_r'), false);
  });
  test('Veränderung je Feld zum jeweils letzten Messwert (Lücken werden übersprungen)', () => {
    const l = list();
    const d = app.checkinDeltas(l, l[3]);
    assert.equal(d.kg, 0);                                    // ±0,0 kg zu c3
    near(d.waist_r, 0, 1e-9);                                   // 85,2 → 85,2 (c2)
    near(d.chest_r, 0.6, 1e-9);                               // 104 (c1) → 104,6
    assert.equal(d.neck, undefined);                          // erste Messung: kein Vorwert
    const d3 = app.checkinDeltas(l, l[2]);
    near(d3.kg, -0.8, 1e-9);                                  // 82,4 (c1) → 81,6 – c2 ohne Gewicht übersprungen
    const d2 = app.checkinDeltas(l, l[1]);
    near(d2.waist_r, -0.8, 1e-9);
    assert.equal(d2.armL_r, undefined);                       // links/rechts ist ein eigenes Feld
  });
  test('Aktueller Stand je Feld mit Veränderung', () => {
    const latest = app.latestBodyValues(list());
    assert.equal(latest.kg.value, 81.6);
    assert.equal(latest.kg.delta, 0);
    assert.equal(latest.waist_r.date, TODAY);
    assert.equal(latest.chest_t.value, 107);
    assert.equal(latest.chest_t.delta, null);
    assert.equal(latest.armR_r.value, 38.1);
  });
  test('Gewichts-Berechnungen ignorieren Check-ins ohne Gewicht', () => {
    const l = list();
    assert.equal(app.weightOn(l, '2026-11-20'), 82.4);         // c2 hat kein Gewicht
    assert.equal(app.weightStats(l, TODAY).latest.id, 'c4');
    assert.equal(app.proteinPerKg(163.2, app.weightOn(l, TODAY)), 2);
  });
  test('zweiter Check-in am selben Tag ergänzt den ersten', () => {
    const morning = app.normWeight({ id: 'a', date: TODAY, kg: 80.9, createdAt: 1 });
    const evening = app.normWeight({ id: 'b', date: TODAY, m: { waist: 84 }, note: 'abends', createdAt: 2 });
    const merged = app.mergeCheckins(morning, evening);
    assert.equal(merged.id, 'a');
    assert.equal(merged.kg, 80.9);
    same(merged.m, { waist_r: 84 });
    assert.equal(merged.note, 'abends');
  });
});

describe('Teil-Import Ernährung & Körper', () => {
  test('CSV: Trennzeichen, Anführungszeichen, Zeilenumbrüche', () => {
    same(app.parseCsv('a,b\n"x, y","z ""q"""\n'), [['a', 'b'], ['x, y', 'z "q"']]);
    same(app.parseCsv('Datum;Kalorien\r\n30.11.2026;2.100\r\n'), [['Datum', 'Kalorien'], ['30.11.2026', '2.100']]);
  });
  test('Zeitstempel: Samsung (UTC + time_offset), ISO, deutsches Datum', () => {
    same(app.importDateTime('2026-11-30 06:45:00.000', '', 'UTC+0100'), { date: TODAY, time: '07:45' });
    same(app.importDateTime('2026-11-29 23:30:00.000', '', 'UTC+0100'), { date: TODAY, time: '00:30' });   // Tageswechsel
    same(app.importDateTime('30.11.2026', '08:15'), { date: TODAY, time: '08:15' });
    same(app.importDateTime('2026-11-30'), { date: TODAY, time: '12:00' });
    assert.equal(app.importDateTime('gestern'), null);
  });
  test('Samsung-Health-Ernährung (CSV mit Kennungszeile und Präfixen)', () => {
    const csv = [
      'com.samsung.health.nutrition,6313007,3',
      'com.samsung.health.nutrition.start_time,com.samsung.health.nutrition.time_offset,com.samsung.health.nutrition.meal_type,com.samsung.health.nutrition.title,com.samsung.health.nutrition.calorie,com.samsung.health.nutrition.carbohydrate,com.samsung.health.nutrition.protein,com.samsung.health.nutrition.total_fat,com.samsung.health.nutrition.dietary_fiber',
      '2026-11-30 06:30:00.000,UTC+0100,100001,,520,60,32,14,8',
      '2026-11-30 11:15:00.000,UTC+0100,100002,Hähnchen mit Reis,780,85,55,18,5',
      '2026-11-30 12:00:00.000,UTC+0100,100003,,,,,,'
    ].join('\n');
    const r = app.parseNutritionImport(csv);
    assert.equal(r.ok, true);
    assert.match(r.source, /Samsung Health/);
    assert.equal(r.entries.length, 2);
    assert.equal(r.skipped, 1);
    const [a, b] = r.entries;
    assert.equal(a.name, 'Frühstück');
    assert.equal(a.time, '07:30');
    assert.equal(a.quick, true);
    near(app.entryValues(a).kcal, 520);
    near(app.entryValues(b).protein, 55);
    assert.equal(b.name, 'Hähnchen mit Reis');
  });
  test('Samsung-Health-Gewicht wird zu Check-ins', () => {
    const csv = 'com.samsung.health.weight,6313001,6\nstart_time,time_offset,weight,body_fat\n2026-11-28 06:00:00.000,UTC+0100,81.9,\n2026-11-30 06:05:00.000,UTC+0100,81.4,\n';
    const r = app.parseNutritionImport(csv);
    assert.equal(r.entries.length, 0);
    same(r.checkins.map((c) => [c.date, c.kg]), [['2026-11-28', 81.9], [TODAY, 81.4]]);
  });
  test('JSON-Liste mit deutschen Feldnamen und Gewicht', () => {
    const r = app.parseNutritionImport(JSON.stringify([
      { Datum: '30.11.2026', Uhrzeit: '08:00', Name: 'Haferflocken', Kalorien: '372', Eiweiß: '13,5' },
      { date: '2026-11-29', kg: 81.7 },
      { date: '2026-11-29' }
    ]));
    assert.equal(r.entries.length, 1);
    assert.equal(r.entries[0].time, '08:00');
    near(app.entryValues(r.entries[0]).protein, 13.5);
    assert.equal(r.checkins[0].kg, 81.7);
    assert.equal(r.skipped, 1);
  });
  test('IRONLOG-Backup: nur Ernährung & Körper', () => {
    const r = app.parseNutritionImport(JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', data: { exercises: [{ id: 'x' }], nutrition: {
      entries: [{ id: 'n1', date: TODAY, time: '08:00', name: 'Skyr', grams: 250, per100: { kcal: 63, protein: 11 } }],
      foods: [{ id: 'f1', name: 'Skyr', per100: { kcal: 63 } }], weights: [{ id: 'w1', date: TODAY, kg: 81 }]
    } } }));
    assert.match(r.source, /IRONLOG/);
    assert.equal(r.entries.length, 1);
    assert.equal(r.foods.length, 1);
    assert.equal(r.checkins.length, 1);
  });
  test('Zusammenführen überschreibt nichts und erkennt Doppeltes', () => {
    const existing = app.normNutriEntry({ id: 'e1', date: TODAY, time: '07:30', name: 'Frühstück', grams: 100, quick: true, per100: { kcal: 520 } });
    const current = {
      log: [existing],
      foods: [app.normFood({ id: 'f1', name: 'Skyr', barcode: '123456', per100: { kcal: 63 } })],
      weights: app.normWeightList([{ id: 'w1', date: TODAY, kg: 81.4 }])
    };
    const incoming = {
      entries: [
        app.normNutriEntry({ id: 'neu1', date: TODAY, time: '07:30', name: 'Frühstück', grams: 100, quick: true, per100: { kcal: 520 } }),   // gleicher Inhalt
        app.normNutriEntry({ id: 'e1', date: TODAY, time: '09:00', name: 'Anders', grams: 100, quick: true, per100: { kcal: 100 } }),         // gleiche ID
        app.normNutriEntry({ id: 'neu2', date: TODAY, time: '12:00', name: 'Mittag', grams: 100, quick: true, per100: { kcal: 700 } })
      ],
      foods: [app.normFood({ id: 'f2', name: 'Skyr Kopie', barcode: '123456', per100: { kcal: 63 } }), app.normFood({ id: 'f3', name: 'Neu', per100: { kcal: 10 } })],
      checkins: app.normWeightList([{ id: 'x1', date: TODAY, kg: 99, m: { waist: 85 } }, { id: 'x2', date: '2026-11-29', kg: 81.7 }])
    };
    const r = app.mergeNutritionImport(current, incoming);
    same(r.counts, { entries: 1, dupEntries: 2, foods: 1, newCheckins: 1, filledCheckins: 1 });
    assert.equal(r.addEntries[0].id, 'neu2');
    const today = r.weights.find((c) => c.date === TODAY);
    assert.equal(today.kg, 81.4);                 // vorhandenes Gewicht bleibt
    assert.equal(today.m.waist_r, 85);              // fehlendes Maß ergänzt
    assert.equal(today.id, 'w1');
  });
  test('kaputte Eingaben liefern eine verständliche Meldung', () => {
    assert.equal(app.parseNutritionImport('').ok, false);
    assert.match(app.parseNutritionImport('{kaputt').error, /JSON/);
    assert.match(app.parseNutritionImport('a,b\n1,2').error, /Datumsspalte/);
  });
});

describe('Skip & Krank', () => {
  test('Art bleibt nur an Tagen ohne Sätze erhalten, Unbekanntes fällt weg', () => {
    assert.equal(app.normSession({ id: 'a', date: TODAY, isRestDay: true, skipKind: 'skip', entries: [] }).skipKind, 'skip');
    assert.equal(app.normSession({ id: 'b', date: TODAY, isRestDay: true, skipKind: 'sick', entries: [] }).skipKind, 'sick');
    assert.equal(app.normSession({ id: 'c', date: TODAY, isRestDay: true, skipKind: 'faul', entries: [] }).skipKind, undefined);
    assert.equal(session(TODAY).skipKind, undefined);
  });
  test('Kalender: eigene Markierung, Krank zählt nicht gegen die Quote, Skip schon', () => {
    setSessions([
      session('2026-11-02'),
      app.normSession({ id: 'k', date: '2026-11-03', splitName: 'Pull', isRestDay: true, skipKind: 'sick', entries: [] }),
      app.normSession({ id: 's', date: '2026-11-04', splitName: 'Beine', isRestDay: true, skipKind: 'skip', entries: [] }),
      app.normSession({ id: 'r', date: '2026-11-05', splitName: 'Pausentag', isRestDay: true, entries: [] })
    ]);
    const cal = app.calendarMonth(2026, 10);
    const kindOf = (d) => cal.cells.find((c) => c.date === d).kind;
    assert.equal(kindOf('2026-11-03'), 'sick');
    assert.equal(kindOf('2026-11-04'), 'skip');
    assert.equal(kindOf('2026-11-05'), 'rest');
    assert.equal(cal.skipped, 1);
    assert.equal(cal.sick, 1);
    assert.equal(cal.done, 1);                                        // der Pausentag ist kein Training
    // Im Plan steht nur der Montag: offen sind der 9., 16. und 23.11., Pausentage und Krank zählen nicht
    assert.equal(cal.missed, 3);
    assert.equal(kindOf('2026-11-07'), 'rest');                       // zählt von selbst
    assert.equal(cal.rate, 20);                                       // 1 von 1 + 3 offen + 1 Skip
  });
  test('Training am selben Tag gewinnt über eine Markierung', () => {
    setSessions([session('2026-11-10'), app.normSession({ id: 'x', date: '2026-11-10', isRestDay: true, skipKind: 'skip', entries: [] })]);
    assert.equal(app.calendarMonth(2026, 10).cells.find((c) => c.date === '2026-11-10').kind, 'workout');
  });
  test('geskippte und kranke Tage gelten in der Ernährung als Ruhetag', () => {
    setSessions([app.normSession({ id: 'k2', date: '2026-11-25', isRestDay: true, skipKind: 'sick', entries: [] })]);
    assert.equal(app.isTrainingDay('2026-11-25'), false);
  });
  test('Backup behält die Markierung', () => {
    const b = {
      app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION,
      data: {
        exercises: [{ id: 'ex1', name: 'Bankdrücken' }], machines: [], splits: [{ id: 'sp1', order: 1, name: 'Push', items: [] }],
        sessions: [{ id: 's1', date: TODAY, splitName: 'Push', isRestDay: true, skipKind: 'skip', entries: [] }]
      }
    };
    assert.equal(app.parseBackup(JSON.stringify(b)).data.sessions[0].skipKind, 'skip');
  });
});

describe('Sicherheit & Robustheit', () => {
  test('HTML-Vorlagen maskieren Eingaben (Schutz vor eingeschleustem HTML, z. B. aus Open Food Facts)', () => {
    const name = '<img src=x onerror=alert(1)>"&\'';
    const out = String(app.html`<b title="${name}">${name}</b>`);
    assert.equal(out.includes('<img'), false);
    assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;&quot;&amp;&#39;|&lt;img src=x onerror=alert\(1\)&gt;&quot;&amp;&#x27;/);
    assert.equal(String(app.html`${app.raw('<i>ok</i>')}`), '<i>ok</i>');           // nur ausdrücklich erlaubtes HTML
    assert.equal(String(app.html`${['<a>', '<b>']}`).includes('<a>'), false);         // auch in Listen
  });
  test('kaputte gespeicherte Daten führen nicht zum Absturz', () => {
    assert.equal(app.normNutriEntry(null), null);
    assert.equal(app.normNutriEntry('Text'), null);
    assert.equal(app.normFood({ id: 'x' }), null);                                     // ohne Namen
    same(app.normGoalList('kaputt'), []);
    same(app.normWeightList({ a: 1 }), []);
    assert.equal(app.normSession({ id: 's', date: TODAY, entries: 'kaputt' }).entries.length, 0);
    const f = app.normFood({ id: 'f', name: 'X', per100: { kcal: 'abc', protein: -5 }, portions: [{ label: '', grams: 30 }, { label: 'Scoop', grams: 'x' }] });
    same(f.per100, { kcal: 0, carbs: 0, protein: 0, fat: 0, fiber: 0 });
    assert.equal(f.portions.length, 0);
  });
  test('Service Worker ist gültiges JavaScript', async () => {
    const { readFileSync } = await import('node:fs');
    const vm = await import('node:vm');
    const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
    assert.doesNotThrow(() => new vm.Script(sw, { filename: 'sw.js' }));
  });
  test('index.html ist vollständig (der Service Worker cacht nur komplette Seiten)', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    assert.ok(html.trimEnd().endsWith('</html>'));
    assert.equal((html.match(/<script type="module" src="\.\/js\/app\.js"><\/script>/g) || []).length, 1);
  });
});

describe('Training: Zusammenfassung und Vorwerte', () => {
  beforeEach(() => {
    app.S.machines = [{ id: 'm1', exerciseId: 'ex1', name: 'Langhantel', unit: 'kg' }];
    app.S.exercises = [{ id: 'ex1', name: 'Bankdrücken', category: 'Brust' }];
    setSessions([
      app.normSession({ id: 'a', date: '2026-11-20', splitName: 'Push', entries: [{ exerciseId: 'ex1', machineId: 'm1', sets: [
        { weight: 40, reps: 10, type: 'warmup', completed: true }, { weight: 80, reps: 8, completed: true }, { weight: 80, reps: 6, completed: true }] }] }),
      app.normSession({ id: 'b', date: '2026-11-27', splitName: 'Push', entries: [{ exerciseId: 'ex1', machineId: 'm1', sets: [
        { weight: 82.5, reps: 8, completed: true }] }] })
    ]);
  });
  test('Aufwärmsätze zählen nicht als Arbeitssätze', () => {
    const sum = app.sessionSummary(app.S.sessions.find((x) => x.id === 'a'));
    assert.equal(sum.sets, 2);
    assert.equal(sum.volumeKg, 80 * 8 + 80 * 6);
  });
  test('Vorwerte: letzte Einheit bis zum Datum, eigene Einheit beim Bearbeiten ausgenommen', () => {
    const last = app.lastPerformance('ex1', 'm1', TODAY);
    assert.equal(last.date, '2026-11-27');
    const before = app.lastPerformance('ex1', 'm1', '2026-11-25');
    assert.equal(before.date, '2026-11-20');
    const excl = app.lastPerformance('ex1', 'm1', TODAY, 'b');
    assert.equal(excl.date, '2026-11-20');
  });
});

describe('Ernährung: Suche', () => {
  test('Suche ignoriert Groß-/Kleinschreibung und Umlaute, Barcode-Teil findet Produkt', () => {
    app.Nutri.foods = [
      app.normFood({ id: 'a', name: 'Skyr Natur', brand: 'Arla', barcode: '4001234567890', per100: { kcal: 63 } }),
      app.normFood({ id: 'b', name: 'Müsli Crunchy', per100: { kcal: 420 } }),
      app.normFood({ id: 'c', name: 'Proteinshake', kind: 'recipe', per100: { kcal: 80 } })
    ];
    same(app.searchFoods('musli').map((f) => f.id), ['b']);
    same(app.searchFoods('ARLA skyr').map((f) => f.id), ['a']);
    same(app.searchFoods('34567').map((f) => f.id), ['a']);
    assert.equal(app.searchFoods('').length, 3);
  });
});


describe('Regressionen aus der unabhängigen Prüfung (2.7.1)', () => {
  test('Teil-Import: gleich aussehende Einträge innerhalb der Datei bleiben beide, zweiter Import fügt nichts hinzu', () => {
    const mk = (id) => app.normNutriEntry({ id, date: TODAY, time: '08:00', name: 'Shake', grams: 100, quick: true, per100: { kcal: 250 } });
    const r1 = app.mergeNutritionImport({ log: [], foods: [], weights: [] }, { entries: [mk('a'), mk('b')], foods: [], checkins: [] });
    assert.equal(r1.counts.entries, 2);
    const r2 = app.mergeNutritionImport({ log: r1.addEntries, foods: [], weights: [] }, { entries: [mk('a'), mk('b')], foods: [], checkins: [] });
    assert.equal(r2.counts.entries, 0);
    const csv = 'Datum,Name,Kalorien\n30.11.2026,Shake,250\n30.11.2026,Shake,250\n';
    const parsed = app.parseNutritionImport(csv);
    assert.equal(app.mergeNutritionImport({ log: [], foods: [], weights: [] }, parsed).counts.entries, 2);
  });
  test('Check-in-Vorschau zählt nur echte Ergänzungen (unabhängig von der Feldreihenfolge)', () => {
    const cur = app.normWeightList([{ id: 'w', date: TODAY, m: { neck: 40, waist: 80 } }]);
    const inc = app.normWeightList([{ id: 'x', date: TODAY, m: { waist: 80 } }]);
    assert.equal(app.mergeNutritionImport({ log: [], foods: [], weights: cur }, { entries: [], foods: [], checkins: inc }).counts.filledCheckins, 0);
  });
  test('Backup Version 9 behält die Plan-Reihenfolge, ältere werden nach Wochentagen sortiert', () => {
    const mk = (version) => JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', version, data: {
      exercises: [], machines: [], sessions: [],
      splits: [{ id: 'a', order: 1, name: 'Freitag – Arme' }, { id: 'b', order: 2, name: 'Montag – Push' }, { id: 'c', order: 3, name: 'Beine' }] } });
    same(app.parseBackup(mk(9)).data.splits.map((x) => x.id), ['a', 'b', 'c']);
    same(app.parseBackup(mk(10)).data.splits.map((x) => x.id), ['a', 'b', 'c']);
    assert.notDeepEqual(JSON.parse(JSON.stringify(app.parseBackup(mk(8)).data.splits.map((x) => x.id))), ['a', 'b', 'c']);
  });
  test('Export ohne geladene Ernährung enthält keinen Ernährungsteil (Import lässt sie dann unverändert)', () => {
    const was = app.Nutri.loaded;
    app.Nutri.loaded = false;
    const payload = app.buildBackupPayload();
    app.Nutri.loaded = was;
    assert.equal('nutrition' in payload.data, false);
  });
  test('Netto-Analyse über 5 kg: Portion „Ganzes Gericht“ und Zutaten werden nicht gekappt', () => {
    assert.equal(app.normPortion({ label: 'Ganzes Gericht', grams: 6200 }).grams, 6200);
    const c = app.netAnalysisCalc([{ grams: '6000', per100: { kcal: 100 } }], '', false);
    assert.equal(c.gross, 6000);
  });
  test('Import: unmögliche Daten werden abgelehnt, start_time hat Vorrang vor create_time', () => {
    assert.equal(app.importDateTime('2026-02-31'), null);
    assert.equal(app.importDateTime('31.02.2026'), null);
    assert.equal(app.importDateTime('2026-11-30 25:10'), null);
    const r = app.parseNutritionImport('create_time,start_time,calorie\n2026-11-30 20:00:00.000,2026-11-28 08:00:00.000,500\n');
    assert.equal(r.entries[0].date, '2026-11-28');
  });
});

describe('Unabhängige Prüfung 3.2 – behobene Funde', () => {
  const kcalDays = (n, v, today = TODAY) => { const m = new Map(); for (let i = 1; i < n; i++) m.set(app.addDays(today, -i), v); return m; };

  test('Zahlen: bei Punkt UND Komma ist das letzte Zeichen das Dezimalzeichen', () => {
    assert.equal(app.parseNum('1.234,5'), 1234.5);
    assert.equal(app.parseNum('1,234.5'), 1234.5);
    assert.equal(app.parseNum('82,5'), 82.5);
    assert.equal(app.parseNum('82.5'), 82.5);
  });
  test('Kalorien: „2.500“ ist zweitausendfünfhundert, „2,5“ bleibt zweieinhalb', () => {
    assert.equal(app.parseKcal('2.500'), 2500);
    assert.equal(app.parseKcal('1.234.567'), 1234567);
    assert.equal(app.parseKcal('2500'), 2500);
    assert.equal(app.parseKcal('2,5'), 2.5);
    assert.equal(app.parseKcal('12.34'), 12.34);          // kein Tausenderpunkt (keine 3 Stellen dahinter)
  });
  test('Samsung Health: nur Ernährung und Gewicht werden angenommen – Sport/Schlaf/Schritte nicht', () => {
    for (const name of ['com.samsung.shealth.exercise', 'com.samsung.shealth.sleep', 'com.samsung.shealth.calories_burned.details', 'com.samsung.shealth.step_daily_trend']) {
      const r = app.parseNutritionImport(`${name},6313007,3\nstart_time,calorie,duration\n2026-11-30 06:30:00.000,520,60\n`);
      assert.equal(r.ok, false, name);
      assert.equal(r.entries.length, 0, name);
      assert.match(r.error, /keine Mahlzeiten oder Gewichte/);
    }
  });
  test('Samsung Health: Kennungszeile mit angehängten Trennzeichen wird erkannt', () => {
    const csv = 'com.samsung.health.weight,6313001,6,,,\nstart_time,time_offset,weight,body_fat,x,y\n2026-11-28 06:00:00.000,UTC+0100,81.9,,,\n';
    const r = app.parseNutritionImport(csv);
    assert.equal(r.ok, true);
    same(r.checkins.map((c) => [c.date, c.kg]), [['2026-11-28', 81.9]]);
  });
  test('Samsung Health: mehrere Wiegungen am selben Tag → die früheste zählt, egal in welcher Reihenfolge', () => {
    const head = 'com.samsung.health.weight,6313001,6\nstart_time,time_offset,weight\n';
    const a = app.parseNutritionImport(`${head}2026-11-30 19:00:00.000,UTC+0100,82.6\n2026-11-30 06:05:00.000,UTC+0100,81.4\n`);
    const b = app.parseNutritionImport(`${head}2026-11-30 06:05:00.000,UTC+0100,81.4\n2026-11-30 19:00:00.000,UTC+0100,82.6\n`);
    same(a.checkins.map((c) => c.kg), [81.4]);
    same(b.checkins.map((c) => c.kg), [81.4]);
  });
  test('CSV: Anführungszeichen mitten im Feld bleiben Text; deutsche Tabellen mit Tausenderpunkt', () => {
    same(app.parseCsv('a;b\n1;"x;y"\n2;5" Zoll\n'), [['a', 'b'], ['1', 'x;y'], ['2', '5" Zoll']]);
    const r = app.parseNutritionImport('Datum;Uhrzeit;Name;Kalorien;Eiweiß\n30.11.2026;08:00;Pizza 30" groß;1.250;45,5\n');
    assert.equal(r.entries.length, 1);
    assert.equal(r.entries[0].name, 'Pizza 30" groß');
    near(app.entryValues(r.entries[0]).kcal, 1250);
    near(app.entryValues(r.entries[0]).protein, 45.5);
  });
  test('Teil-Import aus IRONLOG-Backup: Ziele und Körperprofil kommen mit, gleiche Check-in-ID kollidiert nicht', () => {
    const bk = JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION, data: { exercises: [], machines: [], splits: [], sessions: [],
      nutrition: { foods: [], entries: [], goals: [{ from: '2026-11-01', kcal: 2600, protein: 180 }], weights: [{ id: 'bw1', date: '2026-11-20', kg: 82 }], profile: { heightCm: 181, sex: 'm' } } } });
    const r = app.parseNutritionImport(bk);
    assert.equal(r.ok, true);
    assert.equal(r.kind, 'ironlog');
    assert.equal(r.goals.length, 1);
    assert.equal(r.goals[0].kcal, 2600);
    same(r.profile, { heightCm: 181, sex: 'm' });
    // Auf dem Gerät gibt es schon einen ANDEREN Check-in mit derselben ID (anderer Tag)
    const merged = app.mergeNutritionImport({ log: [], foods: [], weights: app.normWeightList([{ id: 'bw1', date: '2026-11-10', kg: 83 }]) }, r);
    assert.equal(merged.counts.newCheckins, 1);
    assert.equal(merged.weights.length, 2);
    assert.equal(new Set(merged.weights.map((w) => w.id)).size, 2, 'IDs bleiben eindeutig');
    same(merged.weights.map((w) => [w.date, w.kg]).sort(), [['2026-11-10', 83], ['2026-11-20', 82]]);
  });
  test('Backup: kaputter Ernährungsteil löscht beim Wiederherstellen nichts', () => {
    const mk = (nutrition) => JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION, data: {
      exercises: [{ id: 'e', name: 'x' }], machines: [], splits: [{ id: 'sp1', order: 1, name: 'Push', items: [] }], sessions: [], nutrition } });
    assert.equal(app.parseBackup(mk([])).data.nutrition, null);            // Liste statt Objekt
    assert.equal(app.parseBackup(mk({ foo: 1 })).data.nutrition, null);    // Objekt ohne Listen
    assert.ok(app.parseBackup(mk({ foods: [] })).data.nutrition);          // leer, aber gültig
  });
  test('Größte Menge bis zum Kalorienziel: Gleitkomma kostet kein Gramm', () => {
    same(app.maxAmountForKcal(2000, 1971, 100), { state: 'ok', max: 29 });  // 0,29 × 100 = 28,999… → 29
    same(app.maxAmountForKcal(2000, 1942, 200), { state: 'ok', max: 29 });
    same(app.maxAmountForKcal(2000, 1971, 290, true), { state: 'ok', max: 0.1 });
  });
  test('Verbrauch springt bei seltenem Wiegen nicht zwischen Startwert und Daten', () => {
    for (const step of [10, 14]) {
      const all = [];
      for (let d = 0; d <= 120; d += step) all.push({ id: `w${d}`, date: app.addDays(TODAY, -d), kg: 82 - (120 - d) * 0.03, createdAt: d });
      const weights = app.normWeightList(all);
      const values = [];
      for (let back = 20; back >= 0; back--) {
        const today = app.addDays(TODAY, -back);
        const r = app.estimateTdee(weights.filter((w) => w.date <= today), kcalDays(130, 2300, today), today, [], { heightCm: 180, sex: 'm' });
        assert.equal(r.ok, true);
        assert.equal(r.source, 'data', `alle ${step} Tage gewogen, Tag −${back}`);
        values.push(r.tdee);
      }
      assert.ok(Math.max(...values) - Math.min(...values) <= 60, `alle ${step} Tage: ${Math.min(...values)}–${Math.max(...values)} kcal`);
      near(values[values.length - 1], 2300 + 0.03 * 7700, 80);
    }
  });
  test('Verbrauch: mit Körperprofil fließen schon wenige Tage ein; Hinweistext passt zur Lücke', () => {
    const weights = app.normWeightList(Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, date: app.addDays(TODAY, -i), kg: 80, createdAt: i })));
    const prior = app.estimateTdee(weights, new Map(), TODAY, [], { heightCm: 180, sex: 'm' });
    assert.equal(prior.source, 'prior');
    const few = app.estimateTdee(weights, kcalDays(5, 3200), TODAY, [], { heightCm: 180, sex: 'm' });   // 4 Tage, gewichtsstabil bei 3.200 kcal
    assert.equal(few.source, 'data');
    assert.ok(few.tdee > prior.tdee && few.tdee < 3200, `gedämpft zwischen Startwert und Daten: ${few.tdee}`);
    // Ohne Profil: genug Kalorien, aber Wiegungen zu alt → Text nennt die Wiegungen, nicht die Kalorien
    const old = app.normWeightList(Array.from({ length: 10 }, (_, i) => ({ id: `o${i}`, date: app.addDays(TODAY, -(70 + i)), kg: 80, createdAt: i })));
    const r = app.estimateTdee(old, kcalDays(30, 2300), TODAY);
    assert.equal(r.ok, false);
    assert.match(r.reason, /wiege dich/);
  });
  test('Verbrauch: greift die Untergrenze, heißt die Stufe auch so', () => {
    const weights = app.normWeightList(Array.from({ length: 35 }, (_, i) => ({ id: `w${i}`, date: app.addDays(TODAY, -i), kg: 80, createdAt: i })));
    const r = app.estimateTdee(weights, kcalDays(36, 1000), TODAY, [], { heightCm: 180, sex: 'm' });
    assert.equal(r.floored, true);
    assert.equal(r.confidence.level, 'Untergrenze aus Körperdaten');
    const ok = app.estimateTdee(weights, kcalDays(36, 2500), TODAY, [], { heightCm: 180, sex: 'm' });
    assert.equal(ok.floored, false);
    assert.notEqual(ok.confidence.level, 'Untergrenze aus Körperdaten');
  });
  test('Plan: Wochentag wird nur aus dem Titel genommen, wenn er vorne allein steht', () => {
    const d = (name) => JSON.parse(JSON.stringify(app.planDayDisplay({ id: 'x', name, items: [] })));
    same(d('Montag – Push'), { wds: [1], badge: true, title: 'Push' });
    same(d('Push – Montag'), { wds: [1], badge: true, title: 'Push – Montag' });           // Name bleibt vollständig
    same(d('Mo & Do – Oberkörper'), { wds: [1, 4], badge: true, title: 'Oberkörper' });
    same(d('Beine'), { wds: [], badge: false, title: 'Beine' });
    assert.equal(d('Montag').title, 'Montag');                                               // nie ein leerer Titel
  });
  test('Körperfigur: angespannt/entspannt nur aus demselben Check-in, vertauschte Werte werden nicht bewertet', () => {
    const list = app.normWeightList([
      { id: 'a', date: '2026-10-01', m: { armL_r: 38, armL_t: 44, chest_t: 120 } },
      { id: 'b', date: '2026-11-25', m: { waist_r: 91, armL_r: 40, armR_r: 40, armR_t: 39, chest_r: 110 } }
    ]);
    const m = app.bodyFigureModel(list, { heightCm: 182, sex: 'm' });
    assert.equal(m.sides.arm.L.tensed, null);                // 44 cm stammt vom 1.10., entspannt vom 25.11.
    const z = app.bodyFigureZones(m);
    assert.equal(z.armL, 'none');
    assert.equal(z.armR, 'none');                            // angespannt < entspannt → keine Einordnung
    assert.equal(z.chest, 'none');
    assert.equal(z.whtr, 0.5);                               // 91 / 182 – Einordnung folgt dem angezeigten Wert
  });
});

describe('Gewichtsziele und Prognose (3.4)', () => {
  /** n Check-ins im Abstand step (Tage), der letzte am Tag `end`; Gewicht linear mit perDay kg/Tag plus Rauschen. */
  const series = (n, step, kg0, perDay, { end = TODAY, noise = () => 0 } = {}) => app.normWeightList(Array.from({ length: n }, (_, i) => ({
    id: `w${i}`, date: app.addDays(end, -(n - 1 - i) * step), kg: Math.round((kg0 + perDay * i * step + noise(i)) * 100) / 100
  })));
  const NOISE = [0.6, -0.4, 0.3, -0.7, 0.5, -0.2, 0.8, -0.5, 0.1, -0.6, 0.4, 0.2, -0.3, 0.7];
  const noise = (i) => NOISE[i % NOISE.length];

  describe('Ziele', () => {
    test('normWeightGoals: Unsinn fällt weg, Gewichte auf 0,1 kg, doppelte Zwischenziele nur einmal', () => {
      same(app.normWeightGoals(null), { target: null, milestones: [] });
      same(app.normWeightGoals({ target: { kg: 'abc' }, milestones: 'x' }), { target: null, milestones: [] });
      const g = app.normWeightGoals({ target: { kg: '84,96', setAt: '2026-11-01', startKg: 92.44, startDate: '2026-11-01' },
        milestones: [{ id: 'a', kg: 90 }, { id: 'b', kg: 90.04 }, { id: 'a', kg: 88 }, { kg: 5 }, null, { id: 'c', kg: '86,5' }] });
      same(g.target, { kg: 85, setAt: '2026-11-01', startKg: 92.4, startDate: '2026-11-01' });
      same(g.milestones.map((m) => m.kg), [90, 88, 86.5]);
      assert.equal(new Set(g.milestones.map((m) => m.id)).size, 3, 'IDs eindeutig');
    });
    test('Richtung ergibt sich aus aktuellem Gewicht und Ziel', () => {
      const w = series(3, 1, 90, 0);
      const loss = app.withWeightTarget(null, 85, w, TODAY);
      same(loss.target, { kg: 85, setAt: TODAY, startKg: 90, startDate: TODAY });
      assert.equal(app.weightGoalStatus(loss, w, TODAY).dir, -1);
      const gain = app.withWeightTarget(null, 95, w, TODAY);
      assert.equal(app.weightGoalStatus(gain, w, TODAY).dir, 1);
    });
    test('Ziel ändern: Start bleibt bei gleicher Richtung, beginnt neu bei Richtungswechsel oder nach Erreichen', () => {
      const start = '2026-11-01';
      const w = series(10, 3, 92, -0.1);                                  // 92,0 → 89,3
      const g0 = { target: { kg: 85, setAt: start, startKg: 92, startDate: start }, milestones: [{ id: 'a', kg: 90 }] };
      const same1 = app.withWeightTarget(g0, 84, w, TODAY);
      same(same1.target, { kg: 84, setAt: start, startKg: 92, startDate: start });
      same(same1.milestones, [{ id: 'a', kg: 90 }]);
      const flip = app.withWeightTarget(g0, 95, w, TODAY);                // jetzt Zunahme → Zählung ab heute
      same(flip.target, { kg: 95, setAt: TODAY, startKg: 89.3, startDate: TODAY });
      const done = { target: { kg: 90, setAt: start, startKg: 92, startDate: start }, milestones: [] };   // 90 ist schon erreicht
      assert.equal(app.weightGoalStatus(done, w, TODAY).reached, true);
      same(app.withWeightTarget(done, 86, w, TODAY).target, { kg: 86, setAt: TODAY, startKg: 89.3, startDate: TODAY });
      same(app.withWeightTarget(g0, null, w, TODAY), { target: null, milestones: [] });
    });
    test('Etappen in Reihenfolge des Wegs, erreichte mit Datum, nächste offene, Fortschritt', () => {
      const start = app.addDays(TODAY, -27);
      const w = series(10, 3, 92, -0.1);                                  // Tag 0: 92,0 … Tag 27: 89,3
      const g = { target: { kg: 85, setAt: start, startKg: 92, startDate: start }, milestones: [{ id: 'c', kg: 87 }, { id: 'a', kg: 91 }, { id: 'b', kg: 89.5 }] };
      const s = app.weightGoalStatus(g, w, TODAY);
      same(s.steps.map((x) => [x.kind, x.kg]), [['milestone', 91], ['milestone', 89.5], ['milestone', 87], ['target', 85]]);
      assert.equal(s.steps[0].reachedAt, app.addDays(start, 12), '91,0 kg: erster Check-in mit ≤ 91 (90,8 am 12. Tag)');
      assert.equal(s.steps[1].reachedAt, TODAY, '89,5 kg heute erreicht (89,3)');
      assert.equal(s.steps[2].reachedAt, null);
      assert.equal(s.next.kg, 87);
      near(s.next.restKg, 2.3, 1e-9);
      assert.equal(s.reached, false);
      near(s.progress, 2.7 / 7, 1e-9);
      near(s.doneKg, 2.7, 1e-9);
      assert.equal(s.currentKg, 89.3);
    });
    test('Check-ins vor dem Start zählen nicht als erreicht', () => {
      const w = app.normWeightList([{ id: 'x', date: '2026-10-01', kg: 84 }, { id: 'y', date: '2026-11-20', kg: 90 }, { id: 'z', date: TODAY, kg: 89 }]);
      const g = { target: { kg: 85, setAt: '2026-11-20', startKg: 90, startDate: '2026-11-20' }, milestones: [{ id: 'a', kg: 88 }] };
      const s = app.weightGoalStatus(g, w, TODAY);
      assert.equal(s.reached, false);
      assert.equal(s.steps[0].reachedAt, null);
    });
    test('Zunahme: Zwischenziele aufsteigend, Ziel erreicht mit Datum', () => {
      const start = app.addDays(TODAY, -27);
      const w = series(10, 3, 70, 0.1);                                   // 70,0 → 72,7
      const g = { target: { kg: 72.5, setAt: start, startKg: 70, startDate: start }, milestones: [{ id: 'b', kg: 72 }, { id: 'a', kg: 71 }] };
      const s = app.weightGoalStatus(g, w, TODAY);
      assert.equal(s.dir, 1);
      same(s.steps.map((x) => x.kg), [71, 72, 72.5]);
      assert.ok(s.steps.every((x) => x.reachedAt), 'alle erreicht');
      assert.equal(s.reached, true);
      assert.equal(s.reachedAt, TODAY);                                   // 72,7 am letzten Tag (72,4 drei Tage vorher reicht noch nicht)
      assert.equal(s.next, null);
      assert.equal(s.progress, 1);
    });
    test('Zwischenziel außerhalb von Start–Ziel wird nicht gewertet', () => {
      const w = series(3, 1, 90, 0);
      const g = { target: { kg: 85, setAt: TODAY, startKg: 90, startDate: TODAY }, milestones: [{ id: 'a', kg: 92 }, { id: 'b', kg: 84 }, { id: 'c', kg: 88 }] };
      const s = app.weightGoalStatus(g, w, TODAY);
      same(s.steps.filter((x) => x.off).map((x) => x.kg).sort(), [84, 92]);
      assert.equal(s.next.kg, 88);
    });
    test('Ziel ohne Gewicht: der erste Check-in danach ist der Start', () => {
      const g = app.withWeightTarget(null, 80, [], '2026-11-10');
      same(g.target, { kg: 80, setAt: '2026-11-10', startKg: null, startDate: '2026-11-10' });
      const none = app.weightGoalStatus(g, [], TODAY);
      assert.equal(none.startKg, null);
      assert.equal(none.next.kind, 'target');
      const w = app.normWeightList([{ id: 'a', date: '2026-11-12', kg: 88 }, { id: 'b', date: TODAY, kg: 87 }]);
      const s = app.weightGoalStatus(g, w, TODAY);
      assert.equal(s.startKg, 88);
      assert.equal(s.startDate, '2026-11-12');
      near(s.progress, 1 / 8, 1e-9);
    });
  });

  describe('Trend', () => {
    test('gleichmäßige Abnahme: Rate und Trendgewicht stimmen exakt (täglich und alle 3 Tage)', () => {
      const daily = app.weightTrend(series(28, 1, 90, -0.07), TODAY);
      assert.equal(daily.ok, true);
      near(daily.ratePerWeek, -0.49, 0.005);
      near(daily.trendKg, 88.11, 0.02);
      near(daily.kcalPerDay, -0.07 * 7700, 10);
      const third = app.weightTrend(series(10, 3, 90, -0.07), TODAY);
      near(third.ratePerWeek, -0.49, 0.005);
      near(third.trendKg, 88.11, 0.02);
      assert.equal(third.n, 10);
      assert.equal(third.spanDays, 27);
    });
    test('Glättung: Wasserschwankungen verfälschen die Rate kaum; die Unsicherheit wächst mit der Streuung', () => {
      const clean = app.weightTrend(series(28, 1, 90, -0.07), TODAY);
      const noisy = app.weightTrend(series(28, 1, 90, -0.07, { noise }), TODAY);
      near(noisy.ratePerWeek, -0.49, 0.06);
      assert.ok(noisy.seRatePerWeek > clean.seRatePerWeek, 'mehr Streuung → breitere Spanne');
      // ein einzelner Ausreißer am letzten Tag (+1,5 kg Wasser) ändert die Rate nur wenig
      const spike = series(28, 1, 90, -0.07).map((w, i, a) => (i === a.length - 1 ? { ...w, kg: w.kg + 1.5 } : w));
      near(app.weightTrend(spike, TODAY).ratePerWeek, -0.49, 0.12);
      // die geglätteten Werte schwanken weniger als die Messwerte
      const jump = (arr) => Math.max(...arr.slice(1).map((v, i) => Math.abs(v - arr[i])));
      assert.ok(jump(noisy.smoothed.map((s) => s.kg)) < 0.3 * jump(series(28, 1, 90, -0.07, { noise }).map((w) => w.kg)));
    });
    test('neue Wiegungen zählen am meisten, ältere verlieren an Gewicht', () => {
      const old = series(20, 2, 100, -0.3, { end: app.addDays(TODAY, -30) });           // steiler Verlauf davor
      const recent = series(14, 2, 90, -0.05).map((w) => ({ ...w, id: `r${w.id}` }));
      const t = app.weightTrend(app.normWeightList([...old, ...recent]), TODAY);
      assert.equal(t.n, 14);
      assert.ok(Math.abs(t.ratePerWeek + 0.35) < 0.15, `nah am jüngsten Tempo −0,35, nicht am alten −2,1: ${t.ratePerWeek}`);
    });
    test('Mindestens 5 Check-ins über mindestens 10 Tage – sonst kein Trend', () => {
      assert.equal(app.weightTrend(series(4, 5, 90, -0.07), TODAY).ok, false, '4 Check-ins über 15 Tage');
      assert.equal(app.weightTrend(series(10, 1, 90, -0.07), TODAY).ok, false, '10 Check-ins über 9 Tage');
      const few = app.weightTrend(series(4, 5, 90, -0.07), TODAY);
      assert.equal(few.n, 4);
      assert.equal(few.ratePerWeek, null);
      assert.equal(app.weightTrend(series(6, 2, 90, -0.07), TODAY).ok, true, '6 Check-ins über 10 Tage');
      assert.equal(app.weightTrend(series(5, 3, 90, -0.07), TODAY).ok, true, '5 Check-ins über 12 Tage');
      assert.equal(app.weightTrend([], TODAY).ok, false);
    });
    test('linFit: Steigung, Achsenabschnitt, Standardfehler', () => {
      const f = app.linFit([{ x: 0, y: 1 }, { x: 1, y: 3 }, { x: 2, y: 5 }]);
      near(f.slope, 2); near(f.intercept, 1); near(f.se, 0);
      assert.equal(app.linFit([{ x: 1, y: 1 }, { x: 1, y: 2 }]), null);
    });
  });

  describe('Prognose', () => {
    const trend = (perWeek, se = 0.05, kg = 90, lastDate = TODAY) => ({ ok: true, n: 10, spanDays: 27, lastDate, ratePerWeek: perWeek, seRatePerWeek: se, trendKg: kg });

    test('Hall-Modell: nah fast wie linear, fern deutlich länger, jenseits des Plateaus unerreichbar', () => {
      const v = 0.5 / 7;                                                   // 0,5 kg/Woche
      near(app.hallDays(1, v), 14, 0.5);                                   // linear: 14 Tage
      const far = app.hallDays(10, v);                                     // linear: 140 Tage
      assert.ok(far > 160 && far < 180, `10 kg: ${far}`);
      near(far, -365 * Math.log(1 - 10 / (v * 365)), 1e-9);
      assert.equal(app.hallDays(30, v), Infinity);                         // Plateau bei 0,5/7 × 365 ≈ 26 kg
      assert.equal(app.hallDays(0, v), 0);
      assert.equal(app.hallDays(5, 0), Infinity);
    });
    test('Spanne statt Einzelwert: min ≤ Mitte ≤ max, einfache Hochrechnung ist kürzer', () => {
      const f = app.weightForecast(trend(-0.5, 0.05), 85, TODAY, -1);
      assert.equal(f.status, 'ok');
      near(f.distKg, 5);
      assert.ok(f.days.min < f.days.mid && f.days.mid < f.days.max);
      near(f.linearDays, 70, 1e-6);
      assert.ok(f.days.mid > f.linearDays, 'mit nachlassendem Tempo dauert es länger');
      assert.equal(app.fmtForecastSpan(f.days), 'ca. 10–12 Wochen');
      assert.equal(f.date, app.addDays(TODAY, Math.round(f.days.mid)));
      assert.equal(app.fmtApproxDate(f.date, TODAY), 'Mitte Februar 2027');
    });
    test('Zunahme funktioniert spiegelbildlich', () => {
      const f = app.weightForecast(trend(0.25, 0.03, 70), 72, TODAY, 1);
      assert.equal(f.status, 'ok');
      near(f.towardPerWeek, 0.25);
      assert.equal(app.fmtForecastSpan(f.days), 'ca. 8–10 Wochen');
    });
    test('Stillstand unter 0,1 kg/Woche', () => {
      for (const r of [0, 0.05, -0.09]) assert.equal(app.weightForecast(trend(r), 85, TODAY, -1).status, 'stall', String(r));
      assert.equal(app.weightForecast(trend(-0.1), 88, TODAY, -1).status, 'ok', 'genau 0,1 zählt');
      const h = app.forecastHint(app.weightForecast(trend(-0.03), 85, TODAY, -1), trend(-0.03));
      assert.match(h.long, /Aktuell kein Fortschritt Richtung Ziel/);
      assert.equal(h.short, 'aktuell kein Fortschritt');
    });
    test('Trend in die falsche Richtung', () => {
      const t = trend(0.3);
      const f = app.weightForecast(t, 85, TODAY, -1);
      assert.equal(f.status, 'wrong');
      assert.equal(f.days, null);
      assert.match(app.forecastHint(f, t).long, /Aktuell kein Fortschritt Richtung Ziel.*\+0,30 kg\/Woche/);
      assert.equal(app.weightForecast(trend(-0.3, 0.05, 70), 75, TODAY, 1).status, 'wrong', 'Zunahme gewünscht, Gewicht fällt');
    });
    test('zu wenige Messungen: verständlicher Hinweis statt Zahl', () => {
      const t = app.weightTrend(series(3, 2, 90, -0.07), TODAY);
      const f = app.weightForecast(t, 85, TODAY, -1);
      assert.equal(f.status, 'few');
      assert.equal(f.days, null);
      assert.match(app.forecastHint(f, t).long, /mindestens 5 Gewichts-Check-ins über 10 Tage.*3 Check-ins über 4 Tage/);
      assert.equal(app.weightForecast(null, 85, TODAY, -1).status, 'few');
    });
    test('Ziel jenseits des Plateaus: Hinweis mit dem Gewicht, bei dem die Kurve abflacht', () => {
      const t = trend(-0.2, 0.03, 100);                                    // Plateau: 100 − 0,2/7 × 365 ≈ 89,6 kg
      const f = app.weightForecast(t, 80, TODAY, -1);
      assert.equal(f.status, 'plateau');
      near(f.plateauKg, 100 - (0.2 / 7) * 365, 1e-9);
      assert.match(app.forecastHint(f, t).long, /flacht bei etwa 90 kg ab/);
    });
    test('unsicherer Trend: keine erfundene Spanne', () => {
      const f = app.weightForecast(trend(-0.2, 0.25), 88, TODAY, -1);     // langsamster Fall: kein Fortschritt
      assert.equal(f.status, 'ok');
      assert.equal(f.days.max, Infinity);
      assert.match(app.fmtForecastSpan(f.days), /^ca\. \d+ Wochen, noch unsicher$/);
    });
    test('letzter Check-in liegt zurück: Restzeit zählt ab heute', () => {
      const today = app.addDays(TODAY, 7);
      const a = app.weightForecast(trend(-0.5, 0.05), 85, TODAY, -1);
      const b = app.weightForecast(trend(-0.5, 0.05, 90, TODAY), 85, today, -1);
      near(b.days.mid, a.days.mid - 7, 1e-6);
    });
    test('Texte: Wochen, Monate, „in den nächsten Tagen“, Datum nah und fern', () => {
      assert.equal(app.fmtForecastSpan({ min: 1, mid: 2, max: 3 }), 'in den nächsten Tagen');
      assert.equal(app.fmtForecastSpan({ min: 6, mid: 7, max: 8 }), 'ca. 1 Woche');
      assert.equal(app.fmtForecastSpan({ min: 60, mid: 70, max: 80 }), 'ca. 9–11 Wochen');
      assert.equal(app.fmtForecastSpan({ min: 200, mid: 240, max: 290 }), 'ca. 7–10 Monate');
      assert.equal(app.fmtForecastSpan({ min: 200, mid: 240, max: Infinity }), 'ca. 8 Monate, noch unsicher');
      assert.equal(app.fmtApproxDate(app.addDays(TODAY, 2), TODAY), '');
      assert.equal(app.fmtApproxDate('2026-12-20', TODAY), 'um den 20. Dez.');
      assert.equal(app.fmtApproxDate('2027-01-04', TODAY), 'um den 4. Jan. 2027');
      assert.equal(app.fmtApproxDate('2027-05-05', TODAY), 'Anfang Mai 2027');
      assert.equal(app.fmtApproxDate('2027-06-28', TODAY), 'Ende Juni 2027');
    });
    test('aus echten Check-ins: nächstes Zwischenziel früher als das Endziel', () => {
      const w = series(14, 2, 92, -0.07, { noise: (i) => noise(i) * 0.5 });
      const t = app.weightTrend(w, TODAY);
      const near1 = app.weightForecast(t, 89, TODAY, -1);
      const final = app.weightForecast(t, 84, TODAY, -1);
      assert.equal(near1.status, 'ok');
      assert.equal(final.status, 'ok');
      assert.ok(near1.days.mid < final.days.mid);
      assert.match(app.fmtForecastSpan(final.days), /^ca\. \d+(–\d+)? Wochen$/);
    });
  });

  describe('Backup und Import', () => {
    const goals = { target: { kg: 85, setAt: '2026-11-01', startKg: 92, startDate: '2026-11-01' }, milestones: [{ id: 'a', kg: 90 }, { id: 'b', kg: 88 }] };
    test('Ziele bleiben beim Export/Import erhalten', () => {
      const before = app.Nutri.weightGoals;
      const loaded = app.Nutri.loaded;
      app.Nutri.weightGoals = app.normWeightGoals(goals);
      app.Nutri.loaded = true;
      try {
        const payload = app.buildBackupPayload();
        same(payload.data.nutrition.weightGoals, goals);
        const again = app.parseBackup(JSON.stringify(payload));
        assert.equal(again.ok, true);
        same(again.data.nutrition.weightGoals, goals);
      } finally { app.Nutri.weightGoals = before; app.Nutri.loaded = loaded; }
    });
    test('älteres Backup ohne Ziele lässt vorhandene Ziele unverändert (null)', () => {
      const bk = { app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION, data: { exercises: [{ id: 'e', name: 'x' }], machines: [], splits: [{ id: 'sp1', order: 1, name: 'Push', items: [] }], sessions: [],
        nutrition: { foods: [], entries: [], goals: [], weights: [] } } };
      assert.equal(app.parseBackup(JSON.stringify(bk)).data.nutrition.weightGoals, null);
      bk.data.nutrition.weightGoals = { target: { kg: 'kaputt' }, milestones: [{ kg: 88 }] };
      const r = app.parseBackup(JSON.stringify(bk)).data.nutrition.weightGoals;
      assert.equal(r.target, null);
      same(r.milestones.map((m) => m.kg), [88]);
    });
    test('Teil-Import aus einem IRONLOG-Backup liefert die Ziele mit', () => {
      const bk = JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION, data: { exercises: [], machines: [], splits: [], sessions: [],
        nutrition: { foods: [], entries: [], goals: [], weights: [{ id: 'bw1', date: '2026-11-20', kg: 90 }], weightGoals: goals } } });
      const r = app.parseNutritionImport(bk);
      assert.equal(r.ok, true);
      same(r.weightGoals, goals);
    });
  });

  test('Changelog nennt die aktuelle Version zuerst', () => {
    assert.ok(app.APP_BUILD.startsWith(`${app.CHANGELOG[0].v}-`));
    assert.ok(app.CHANGELOG.every((c) => /^\d+\.\d+\.\d+$/.test(c.v) && app.isValidIso(c.date) && c.items.length));
  });
});

describe('Backup in Teilen (Android-App ohne Datei-Speicherung)', () => {
  test('in Teilen kopiertes und mit Zeilenumbrüchen zusammengesetztes Backup lässt sich laden', () => {
    const b = JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION, data: {
      exercises: [{ id: 'ex1', name: 'Bankdrücken mit sehr langem Namen' }], machines: [],
      splits: [{ id: 'sp1', order: 1, name: 'Push', items: [] }], sessions: [] } });
    const parts = [b.slice(0, 40), b.slice(40, 95), b.slice(95)];
    const pasted = parts.join('\n\n');                 // so fügt eine Notizen-App die Teile typischerweise zusammen
    const r = app.parseBackup(pasted);
    assert.equal(r.ok, true);
    assert.equal(r.data.exercises[0].name, 'Bankdrücken mit sehr langem Namen');
  });
  test('echte Fehler bleiben Fehler', () => {
    assert.equal(app.parseBackup('{"app":').ok, false);
    assert.throws(() => app.parseJsonLenient('{kaputt'));
  });
});

describe('Unterarm und Unterschenkel (4.1)', () => {
  const base = { neck: 42, shoulders_r: 121, chest_r: 113, waist_r: 102, hip_r: 109, armL_r: 38.5, armL_t: 41, armR_r: 38.1, armR_t: 40.3, thighL_r: 65.5, thighL_t: 66.4, thighR_r: 65.4, thighR_t: 66.5 };
  const profile = { heightCm: 182, sex: 'm' };
  const model = (m, first = null) => app.bodyFigureModel(app.normWeightList([...(first ? [{ id: 'a', date: '2026-10-20', kg: 99, m: first }] : []), { id: 'b', date: '2026-11-25', kg: 98, m }]), profile);

  test('Felder wie bei Oberarm/Oberschenkel: zusammen oder links/rechts, entspannt und angespannt', () => {
    const keys = app.BODY_KEYS.map((f) => f.key);
    for (const b of ['forearm', 'calf']) for (const sd of ['', 'L', 'R']) for (const s of ['r', 't']) assert.ok(keys.includes(`${b}${sd}_${s}`), `${b}${sd}_${s}`);
    same(app.BODY_KEYS.find((f) => f.key === 'forearmL_t'), { key: 'forearmL_t', label: 'Unterarm links angespannt', short: 'Unterarm links', state: 'angespannt' });
    assert.equal(app.BODY_KEYS.find((f) => f.key === 'calf_r').label, 'Unterschenkel entspannt');
    // Reihenfolge: Unterarm direkt nach Oberarm, Unterschenkel nach Oberschenkel
    assert.ok(keys.indexOf('armR_t') < keys.indexOf('forearm_r') && keys.indexOf('forearmR_t') < keys.indexOf('thigh_r') && keys.indexOf('thighR_t') < keys.indexOf('calf_r'));
  });
  test('Check-in speichert die neuen Umfänge und rundet auf 0,1 cm; Unsinn fällt weg', () => {
    const w = app.normWeight({ id: 'x', date: '2026-11-25', m: { forearmL_r: '31,04', forearmL_t: 32.8, calfR_r: 40.5, calfR_t: 5, calf_x: 40 } });
    same(w.m, { forearmL_r: 31, forearmL_t: 32.8, calfR_r: 40.5 });
  });
  test('ohne die neuen Maße bleibt die Figur exakt wie bisher (Unterarm = 0,82 × Oberarm, Unterschenkel = 0,66 × Oberschenkel)', () => {
    const plain = model(base);
    assert.equal(plain.parts.forearm.measured, false);
    near(plain.sides.forearm.L.draw, 38.5 * 0.82, 1e-9);
    near(plain.sides.calf.R.draw, 65.4 * 0.66, 1e-9);
    const same1 = model({ ...base, forearmL_r: 38.5 * 0.82, forearmR_r: 38.1 * 0.82, calfL_r: 65.5 * 0.66, calfR_r: 65.4 * 0.66 });
    const g0 = app.bodyFigureGeometry(plain);
    const g1 = app.bodyFigureGeometry(same1);
    near(g1.widths.calfL, g0.widths.calfL, 0.01);
    near(g1.widths.forearmR, g0.widths.forearmR, 0.01);
  });
  test('die Figur folgt den Maßen: kräftigerer Unterschenkel bzw. Unterarm wird breiter gezeichnet, je Seite getrennt', () => {
    const g0 = app.bodyFigureGeometry(model(base));
    const g1 = app.bodyFigureGeometry(model({ ...base, calfL_r: 48, calfR_r: 40, forearmL_r: 36, forearmR_r: 30 }));
    assert.ok(g1.widths.calfL > g0.widths.calfL && g1.widths.calfL > g1.widths.calfR);
    assert.ok(g1.widths.forearmL > g0.widths.forearmL && g1.widths.forearmL > g1.widths.forearmR);
    assert.notEqual(g1.body, g0.body);
    assert.notEqual(g1.armL, g0.armL);
    near(g1.widths.calfL, 48 / Math.PI / 2, 1e-9);
    for (const id of ['forearmL', 'forearmR', 'calfL', 'calfR']) assert.ok(g1.zones[id] && g1.zones[id].h > 0, `Farbzone ${id}`);
    assert.ok(g1.anchors.forearm && g1.anchors.calf, 'Andockpunkte für die Beschriftung');
    assert.ok(g1.zones.calfL.y > g1.zones.thighL.y + g1.zones.thighL.h, 'Unterschenkel-Zone liegt unter dem Oberschenkel (Knie bleibt frei)');
  });
  test('Farbzonen: angespannt − entspannt, je Seite; ohne angespannten Wert keine Einschätzung', () => {
    const z = app.bodyFigureZones(model({ ...base, forearmL_r: 31, forearmL_t: 32.8, forearmR_r: 31.5, forearmR_t: 32.4, calfL_r: 41, calfL_t: 42.6, calfR_r: 40.5, calfR_t: 41 }));
    assert.equal(z.forearmL, 'mus-high');     // +1,8 cm
    assert.equal(z.forearmR, 'mus-mid');      // +0,9 cm
    assert.equal(z.calfL, 'mus-high');        // +1,6 cm
    assert.equal(z.calfR, 'mus-low');         // +0,5 cm
    const none = app.bodyFigureZones(model({ ...base, forearm_r: 31, calf_r: 41 }));
    same([none.forearmL, none.forearmR, none.calfL, none.calfR], ['none', 'none', 'none', 'none']);
    const both = app.bodyFigureZones(model({ ...base, forearm_r: 31, forearm_t: 32, calf_r: 41, calf_t: 42.8 }));
    same([both.forearmL, both.forearmR, both.calfL, both.calfR], ['mus-mid', 'mus-mid', 'mus-high', 'mus-high']);
  });
  test('Veränderung seit dem ersten Check-in je Seite; Zunahme zählt als Muskel', () => {
    const m = model({ ...base, forearmL_r: 31, forearmR_r: 31.5, calfL_r: 41, calfR_r: 40.5 }, { forearmL_r: 30.2, forearmR_r: 30.5, calfL_r: 40, calfR_r: 40.2 });
    near(m.sides.forearm.L.delta, 0.8); near(m.sides.forearm.R.delta, 1); near(m.sides.calf.L.delta, 1); near(m.sides.calf.R.delta, 0.3);
    assert.equal(m.sides.calf.sided, true);
    assert.equal(m.changed, true);
    assert.equal(m.parts.calf.label, 'Unterschenkel');
  });
  test('Backup: neue Umfänge bleiben erhalten', () => {
    const bk = JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', version: app.BACKUP_VERSION, data: { exercises: [{ id: 'e', name: 'x' }], machines: [], splits: [{ id: 'sp1', order: 1, name: 'Push', items: [] }], sessions: [],
      nutrition: { foods: [], entries: [], goals: [], weights: [{ id: 'bw1', date: '2026-11-25', kg: 98, m: { forearmL_r: 31, forearmL_t: 32.8, calf_r: 41, calf_t: 42.5 } }] } } });
    same(app.parseBackup(bk).data.nutrition.weights[0].m, { forearmL_r: 31, forearmL_t: 32.8, calf_r: 41, calf_t: 42.5 });
  });
});

describe('Check-in: Seitenwerte links/rechts (4.1)', () => {
  test('links/rechts wird an allen paarigen Umfängen erkannt – auch Unterarm und Unterschenkel', () => {
    assert.equal(app.hasSidedMeasures({ forearmL_r: 31, waist_r: 85 }), true);
    assert.equal(app.hasSidedMeasures({ calfR_t: 41 }), true);
    assert.equal(app.hasSidedMeasures({ armL_r: 38 }), true);
    assert.equal(app.hasSidedMeasures({ thighR_r: 60 }), true);
    assert.equal(app.hasSidedMeasures({ forearm_r: 31, calf_t: 41, arm_r: 38, waist_r: 85 }), false);
    assert.equal(app.hasSidedMeasures(null), false);
  });
});

describe('Korrekturen aus der Prüfung (4.1)', () => {
  const W = (date, kg) => ({ id: `w-${date}`, date, kg });
  const set = (weight, reps, extra = {}) => ({ weight, reps, completed: true, type: 'normal', ...extra });
  beforeEach(() => {
    app.S.machines = [{ id: 'm1', exerciseId: 'ex1', name: 'Langhantel', unit: 'kg' }];
    app.S.exercises = [{ id: 'ex1', name: 'Bankdrücken', category: 'Brust' }];
    app.S.draft = null;
  });

  test('Zielgewicht auf die andere Seite des aktuellen Gewichts: Zählung beginnt neu, nichts gilt sofort als erreicht', () => {
    const up = [W('2026-11-01', 70), W('2026-11-10', 73), W('2026-11-20', 76)];
    const g1 = app.withWeightTarget({ target: { kg: 80, setAt: '2026-11-01', startKg: 70, startDate: '2026-11-01' }, milestones: [] }, 74, up, TODAY);
    same(g1.target, { kg: 74, setAt: TODAY, startKg: 76, startDate: TODAY });
    same([app.weightGoalStatus(g1, up, TODAY).dir, app.weightGoalStatus(g1, up, TODAY).reached], [-1, false]);
    const down = [W('2026-11-01', 90), W('2026-11-10', 87), W('2026-11-20', 85)];
    const g2 = app.withWeightTarget({ target: { kg: 80, setAt: '2026-11-01', startKg: 90, startDate: '2026-11-01' }, milestones: [] }, 87, down, TODAY);
    same(g2.target, { kg: 87, setAt: TODAY, startKg: 85, startDate: TODAY });
    same([app.weightGoalStatus(g2, down, TODAY).dir, app.weightGoalStatus(g2, down, TODAY).reached], [1, false]);
    const g3 = app.withWeightTarget({ target: { kg: 80, setAt: '2026-11-01', startKg: 90, startDate: '2026-11-01' }, milestones: [] }, 82, down, TODAY);
    same(g3.target, { kg: 82, setAt: '2026-11-01', startKg: 90, startDate: '2026-11-01' });
  });

  test('Trend bei unregelmäßigem Wiegen: Rate und Trendgewicht stimmen auf einer Geraden', () => {
    const line = (offsets) => app.normWeightList(offsets.map((o, i) => ({ id: `w${i}`, date: app.addDays(TODAY, -o), kg: 88 + (0.5 / 7) * o })));
    for (const offsets of [[27, 26, 25, 24, 0], [27, 26, 25, 2, 1, 0], [25, 24, 23, 22, 21, 20, 19, 0], [27, 20, 19, 11, 3, 0]]) {
      const tr = app.weightTrend(line(offsets), TODAY);
      assert.equal(tr.ok, true, `${offsets}`);
      near(tr.ratePerWeek, -0.5, 0.005, `Rate bei ${offsets}: ${tr.ratePerWeek}`);
      near(tr.trendKg, 88, 0.03, `Trendgewicht bei ${offsets}: ${tr.trendKg}`);
      tr.smoothed.forEach((p, i) => near(p.kg, 88 + (0.5 / 7) * offsets[i], 0.03));
      const fc = app.weightForecast(tr, 87, TODAY, -1);
      near(fc.days.mid, 14, 0.8, `Prognose bei ${offsets}: ${fc.days && fc.days.mid}`);
    }
  });

  test('Hinweise der Prognose passen zum Stand', () => {
    assert.match(app.forecastHint({ status: 'few' }, { n: 7, spanDays: 6 }).short, /ab 10 Tagen/);
    assert.match(app.forecastHint({ status: 'few' }, { n: 2, spanDays: 3 }).short, /ab 5 Check-ins/);
    const stall = app.forecastHint({ status: 'stall' }, { n: 6, spanDays: 12, ratePerWeek: 0.01 });
    assert.match(stall.long, /praktisch still/);
    assert.doesNotMatch(stall.long, /vier Wochen/);
  });

  test('„Alles zurücksetzen“ nimmt auch Zielgewicht und Mahlzeiten-Vorlagen mit', async () => {
    app.Nutri.weightGoals = app.normWeightGoals({ target: { kg: 80, setAt: TODAY, startKg: 90, startDate: TODAY }, milestones: [{ id: 'a', kg: 85 }] });
    app.Nutri.templates = app.normTemplateList([{ id: 't1', name: 'Frühstück', items: [{ name: 'Quark', grams: 250, per100: { kcal: 67, protein: 12 } }] }]);
    await app.factoryReset();
    same(app.Nutri.weightGoals, { target: null, milestones: [] });
    same(app.Nutri.templates, []);
  });

  test('laufende Einheit: dieselbe Übung zweimal – der zweite Eintrag sieht die Sätze des ersten; Bearbeiten ohne spätere Einheiten', () => {
    const a = app.normSession({ id: 'a', date: '2026-11-20', splitName: 'Push', entries: [{ exerciseId: 'ex1', machineId: 'm1', sets: [set(60, 8)] }] });
    setSessions([a]);
    const e1 = { entryId: 'e1', exerciseId: 'ex1', machineId: 'm1', sets: [set('60', '10')] };
    const other = { entryId: 'e3', exerciseId: 'ex2', machineId: 'm9', sets: [set('200', '10')] };
    const e2 = { entryId: 'e2', exerciseId: 'ex1', machineId: 'm1', sets: [set('60', '10')] };
    app.S.draft = { date: TODAY, editingSessionId: null, entries: [e1, other, e2] };
    same(app.draftSiblingSets(e1), []);
    assert.equal(app.draftSiblingSets(e2).length, 1);
    assert.equal(app.draftSiblingSets(e1, true).length, 2);   // alle: eigene Sätze und die des zweiten Eintrags (der Satz selbst zählt beim Vergleich nicht)
    const pr = (entry, s, earlier) => app.detectSetPR({ sessions: app.S.sessions, exerciseId: 'ex1', machineId: 'm1', set: s, ...app.draftPrScope(), earlierSets: earlier }).isPR;
    assert.equal(pr(e1, e1.sets[0], app.draftSiblingSets(e1)), true);
    assert.equal(pr(e2, e2.sets[0], app.draftSiblingSets(e2)), false);
    // Bearbeiten einer alten Einheit: spätere zählen nicht
    const old = app.normSession({ id: 'old', date: '2026-11-10', splitName: 'Push', entries: [{ exerciseId: 'ex1', machineId: 'm1', sets: [set(55, 8)] }] });
    const first = app.normSession({ id: 'first', date: '2026-11-01', splitName: 'Push', entries: [{ exerciseId: 'ex1', machineId: 'm1', sets: [set(50, 8)] }] });
    setSessions([first, old, a]);
    app.S.draft = { date: '2026-11-10', editingSessionId: 'old', entries: [{ entryId: 'x', exerciseId: 'ex1', machineId: 'm1', sets: [set('55', '8')] }] };
    same(app.draftPrScope().untilDate, '2026-11-10');
    assert.equal(app.detectSetPR({ sessions: app.S.sessions, exerciseId: 'ex1', machineId: 'm1', set: set('55', '8'), ...app.draftPrScope() }).isPR, true);
  });

  test('Marke am Satz: Gewichts-PR zeigt die Last des Satzes, Pin-Geräte ohne e1RM', () => {
    assert.equal(app.prChipLabel({ isPR: true, isWeightPR: true, weight: 70, e1rm: 78.8 }, 'kg'), 'Gewichts-PR · 70 kg');
    assert.equal(app.prChipLabel({ isPR: true, isWeightPR: false, isE1rmPR: true, weight: 63, reps: 10, e1rm: 84 }, 'kg'), 'e1RM-PR · 84 kg');
    assert.equal(app.prChipLabel({ isPR: true, isWeightPR: true, weight: 8 }, 'pin'), 'Stufen-PR · Pin 8');
    assert.equal(app.prChipLabel({ isPR: true, isWeightPR: false, weight: 7, reps: 12, e1rm: 9.8 }, 'pin'), 'Bestwert · Pin 7 × 12');
    assert.equal(app.prChipLabel({ isPR: false }, 'kg'), '');
  });
});

describe('Unabhängige Prüfung 4.1 (zweite Runde)', () => {
  test('zugeklappte Übung: Satz-Zusammenfassung liest „62,5“ aus dem laufenden Training (kein „–“)', () => {
    // Abgehakte Sätze im Entwurf stehen als Text mit Komma da; gespeicherte Sätze als Zahl – beides gleich lesbar
    assert.equal(app.fmtSetShort({ weight: '62,5', reps: '8', partials: 1 }), '62,5 × 8 +1');
    assert.equal(app.fmtSetShort({ weight: 62.5, reps: 8, partials: 0 }), '62,5 × 8');
    assert.equal(app.fmtSetShort({ weight: '7,5', reps: '12', partials: null }), '7,5 × 12');
  });

  test('Open Food Facts: „Packung“ wird auch ohne Portionsangabe angeboten; gleich große Portion nicht doppelt', () => {
    const pre = (p) => JSON.parse(JSON.stringify(app.offToPrefill({ product_name: 'Skyr', nutriments: { 'energy-kcal_100g': 63 }, ...p }, '4001234567890').portions.map((x) => [x.label, x.grams])));
    assert.deepEqual(pre({ product_quantity: '450' }), [['Packung', 450]]);
    assert.deepEqual(pre({ serving_quantity: 150, product_quantity: 450 }), [['Portion', 150], ['Packung', 450]]);
    assert.deepEqual(pre({ serving_quantity: 450, product_quantity: 450 }), [['Portion', 450]]);
    assert.deepEqual(pre({}), []);
  });
});

describe('Daily Creatine Haken', () => {
  test('Normalisierung filtert ungültige Daten, dedupliziert und sortiert', () => {
    same(app.normCreatineList(['2026-12-04', 'invalid', '2026-12-01', '2026-12-04', null, 42]), ['2026-12-01', '2026-12-04']);
    same(app.normCreatineList(null), []);
  });

  test('Abhaken und Zurücknehmen pro Tag, Backup-Roundtrip und Zurücksetzen', async () => {
    app.Nutri.loaded = true;
    app.Nutri.creatine = [];
    assert.equal(app.Nutri.hasCreatine('2026-12-04'), false);
    assert.equal(app.Nutri.toggleCreatine('2026-12-04'), true);
    assert.equal(app.Nutri.hasCreatine('2026-12-04'), true);
    assert.equal(app.Nutri.hasCreatine('2026-12-03'), false);

    // Backup enthält Creatine-Daten und liest sie sauber wieder ein
    const backup = app.buildBackupPayload();
    same(backup.data.nutrition.creatine, ['2026-12-04']);
    const parsed = app.parseBackup(JSON.stringify(backup));
    assert.equal(parsed.ok, true);
    same(parsed.data.nutrition.creatine, ['2026-12-04']);

    // Älteres Backup ohne Creatine-Feld lässt vorhandene Daten unberührt (null)
    delete backup.data.nutrition.creatine;
    const oldParsed = app.parseBackup(JSON.stringify(backup));
    assert.equal(oldParsed.ok, true);
    assert.equal(oldParsed.data.nutrition.creatine, null);

    // Erneutes Tippen nimmt den Haken für den Tag wieder weg
    assert.equal(app.Nutri.toggleCreatine('2026-12-04'), false);
    assert.equal(app.Nutri.hasCreatine('2026-12-04'), false);

    // factoryReset leert auch Creatine
    app.Nutri.toggleCreatine('2026-12-04');
    await app.factoryReset();
    same(app.Nutri.creatine, []);
  });
});

describe('Daily-Menü & Mahlzeiten-Serie', () => {
  test('Normalisierung von Daily-Einträgen und Daily-Log', () => {
    const clean = app.normDailyList([
      { id: 'd1', name: '  Omega 3  ', schedule: 'interval', interval: 2, startDate: '2026-11-30' },
      { id: 'd1', name: 'Duplikat', schedule: 'daily', startDate: '2026-11-30' },
      { name: '   ' },
      { id: 'd2', name: 'Vitamin D', schedule: 'weekdays', weekdays: [5, 1, 9, 1], interval: 99, startDate: 'ungueltig' }
    ]);
    assert.equal(clean.length, 2);
    assert.equal(clean[0].name, 'Omega 3');
    assert.equal(clean[0].schedule, 'interval');
    assert.equal(clean[0].interval, 2);
    same(clean[1].weekdays, [1, 5]);
    assert.equal(clean[1].interval, 30);
    assert.equal(clean[1].startDate, TODAY);

    same(app.normDailyLog({ d1: ['2026-12-02', 'bad', '2026-11-30', '2026-11-30'], empty: [] }), {
      d1: ['2026-11-30', '2026-12-02']
    });
  });

  test('Rhythmus-Logik (Täglich, Alle X Tage über Zeitumstellung, Wochentage) & Sperr-Schutz', () => {
    const everyTwo = app.normDailyItem({ id: 'om3', name: 'Omega 3', schedule: 'interval', interval: 2, startDate: '2026-11-30' });
    assert.equal(app.isDailyDue(everyTwo, '2026-11-29'), false);
    assert.equal(app.isDailyDue(everyTwo, '2026-11-30'), true);
    assert.equal(app.isDailyDue(everyTwo, '2026-12-01'), false);
    assert.equal(app.isDailyDue(everyTwo, '2026-12-02'), true);
    assert.equal(app.isDailyDue(everyTwo, '2026-12-03'), false);
    assert.equal(app.isDailyDue(everyTwo, '2026-12-04'), true);
    assert.equal(app.nextDailyDue(everyTwo, '2026-12-01'), '2026-12-02');
    assert.equal(app.nextDailyDue(everyTwo, '2026-11-28'), '2026-11-30');
    same(app.upcomingDailyDates(everyTwo, '2026-12-01', 3), ['2026-12-02', '2026-12-04', '2026-12-06']);

    // Zeitumstellung März 2026 (29.03. hat 23h): Intervall muss kalendarisch exakt bleiben
    const dstItem = app.normDailyItem({ id: 'dst', name: 'Zink', schedule: 'interval', interval: 2, startDate: '2026-03-28' });
    assert.equal(app.isDailyDue(dstItem, '2026-03-29'), false);
    assert.equal(app.isDailyDue(dstItem, '2026-03-30'), true);
    assert.equal(app.isDailyDue(dstItem, '2026-03-31'), false);
    assert.equal(app.isDailyDue(dstItem, '2026-04-01'), true);

    // Wochentage (30.11.2026 ist Montag = 1)
    const mwf = app.normDailyItem({ id: 'mwf', name: 'Vitamin D', schedule: 'weekdays', weekdays: [1, 3, 5], startDate: '2026-11-30' });
    assert.equal(app.isDailyDue(mwf, '2026-11-30'), true);
    assert.equal(app.isDailyDue(mwf, '2026-12-01'), false);
    assert.equal(app.isDailyDue(mwf, '2026-12-02'), true);
    assert.equal(app.nextDailyDue(mwf, '2026-12-01'), '2026-12-02');
    assert.equal(app.dailyScheduleLabel(mwf), 'Mo, Mi, Fr');
    assert.equal(app.dailyScheduleLabel(everyTwo), 'Alle 2 Tage');
    assert.equal(app.dailyScheduleLabel({ schedule: 'weekdays', weekdays: [1, 2, 3, 4, 5] }), 'Mo–Fr');
    assert.equal(app.dailyScheduleLabel({ schedule: 'weekdays', weekdays: [6, 7] }), 'Sa, So');
  });

  test('Abhaken ist an nicht-fälligen Tagen gesperrt; Speichern, Löschen, Backup-Roundtrip & Migration', async () => {
    await app.factoryReset();
    assert.equal(app.Nutri.dailies.length, 1);
    assert.equal(app.Nutri.dailies[0].id, app.DAILY_CREATINE_ID);

    const omega = app.Nutri.saveDaily({ id: 'om3', name: 'Omega 3', schedule: 'interval', interval: 2, startDate: '2026-11-30' });
    assert.equal(omega.name, 'Omega 3');
    assert.equal(app.Nutri.dailies.length, 2);

    // Tag +1 (01.12.): Omega 3 nicht fällig → Abhaken wird blockiert
    const sTue = app.Nutri.dailyStatusOn('2026-12-01');
    same(sTue.due.map((x) => x.id), [app.DAILY_CREATINE_ID]);
    same(sTue.locked.map((x) => x.id), ['om3']);
    assert.equal(app.Nutri.toggleDaily('om3', '2026-12-01'), false);
    assert.equal(app.Nutri.isDailyDone('om3', '2026-12-01'), false);

    // Tag +2 (02.12.): Omega 3 fällig → Abhaken funktioniert; Creatine synchronisiert sich auch
    assert.equal(app.Nutri.toggleDaily('om3', '2026-12-02'), true);
    assert.equal(app.Nutri.toggleDaily(app.DAILY_CREATINE_ID, '2026-12-02'), true);
    assert.equal(app.Nutri.hasCreatine('2026-12-02'), true);
    same(app.Nutri.doneDailiesOn('2026-12-02').map((x) => x.id), [app.DAILY_CREATINE_ID, 'om3']);

    // Backup-Roundtrip inkl. Daily-Definitionen & Logs
    const backup = app.buildBackupPayload();
    same(backup.data.nutrition.dailyLog.om3, ['2026-12-02']);
    const parsed = app.parseBackup(JSON.stringify(backup));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.nutrition.dailies.length, 2);
    await app.factoryReset();
    assert.equal(app.Nutri.dailies.length, 1);
    await app.applyBackup(parsed.data);
    assert.equal(app.Nutri.dailies.length, 2);
    assert.equal(app.Nutri.isDailyDone('om3', '2026-12-02'), true);

    // Älteres Backup mit ausschließlich nutrition.creatine migriert auf daily_creatine
    delete backup.data.nutrition.dailies;
    delete backup.data.nutrition.dailyLog;
    backup.data.nutrition.creatine = ['2026-11-28'];
    const legacyParsed = app.parseBackup(JSON.stringify(backup));
    await app.factoryReset();
    await app.applyBackup(legacyParsed.data);
    assert.equal(app.Nutri.isDailyDone(app.DAILY_CREATINE_ID, '2026-11-28'), true);

    app.Nutri.deleteDaily(app.DAILY_CREATINE_ID);
    assert.equal(app.Nutri.dailyItem(app.DAILY_CREATINE_ID), null);
    await app.factoryReset();
    assert.equal(app.Nutri.dailies[0].id, app.DAILY_CREATINE_ID);
  });

  test('Mahlzeiten-Serie berechnet laufende Serie, offene Vortages-Serie und Bestwert', () => {
    same(app.calcMealStreak([], '2026-12-04'), { count: 0, activeToday: false, best: 0 });
    same(app.calcMealStreak(['2026-12-04'], '2026-12-04'), { count: 1, activeToday: true, best: 1 });
    same(app.calcMealStreak(['2026-12-02', '2026-12-03', '2026-12-04'], '2026-12-04'), { count: 3, activeToday: true, best: 3 });
    // Heute noch offen, aber bis gestern 2 Tage am Stück → laufende Serie bleibt 2
    same(app.calcMealStreak(['2026-12-02', '2026-12-03'], '2026-12-04'), { count: 2, activeToday: false, best: 2 });
    // Ältere längere Serie + Unterbrechung + heutiger Eintrag + Zukunftsdatum (wird ignoriert)
    same(app.calcMealStreak(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-12-04', '2026-12-10'], '2026-12-04'), {
      count: 1, activeToday: true, best: 4
    });
  });

  test('Verbrauch bleibt bei unregelmäßigen Wiegezeiten, Abend-Ausreißern und Kalorienwechseln stabil', () => {
    // Szenario 1: Wahrer Verbrauch = 2450 kcal, Essen = 2200 kcal (−0,23 kg/Woche),
    // gemischt morgens/abends gewogen (±0,7 kg Rauschen), manche Tage ausgelassen + Ausreißer (+1,1 kg) am Schluss
    const kcal = new Map();
    const rawW = [];
    const offsets = [-0.6, 0.5, -0.4, 0.7, -0.3, 0.4, -0.5, 0.6, -0.2, 0.3];
    for (let i = 42; i >= 0; i--) {
      const d = app.addDays(TODAY, -i);
      kcal.set(d, 2200);
      if (i % 4 === 1) continue;
      const trueKg = 82 - (42 - i) * (250 / 7700);
      const noise = offsets[i % offsets.length] + (i === 0 ? 1.1 : i === 2 ? -0.6 : 0);
      rawW.push({ id: `n${i}`, date: d, kg: Math.round((trueKg + noise) * 10) / 10, createdAt: i });
    }
    const weights = app.normWeightList(rawW);
    const seq = [];
    for (let back = 5; back >= 0; back--) {
      const day = app.addDays(TODAY, -back);
      const r = app.estimateTdee(weights.filter((w) => w.date <= day), kcal, day, [], { heightCm: 180, sex: 'm' });
      assert.equal(r.ok, true);
      assert.equal(r.source, 'data');
      seq.push(r.tdee);
    }
    // Kein Sprung um 200+ kcal innerhalb von 5 Tagen trotz starker Wiege-Schwankungen
    assert.ok(Math.max(...seq) - Math.min(...seq) <= 100, `Spanne über 5 Tage: ${seq.join(', ')}`);
    near(seq[seq.length - 1], 2450, 120);

    // Szenario 2: Kalorienwechsel mitten im Zeitraum (erst 2000 kcal, dann 2800 kcal bei passendem Gewichtsverlauf)
    const kcalShift = new Map();
    const shiftW = [];
    let kg = 80;
    for (let i = 34; i >= 0; i--) {
      const d = app.addDays(TODAY, -i);
      const intake = i > 17 ? 2000 : 2800;
      kcalShift.set(d, intake);
      shiftW.push({ id: `s${i}`, date: d, kg: Math.round(kg * 10) / 10, createdAt: i });
      kg += (intake - 2450) / 7700;
    }
    const rShift = app.estimateTdee(app.normWeightList(shiftW), kcalShift, TODAY, [], { heightCm: 180, sex: 'm' });
    near(rShift.tdee, 2450, 40);
  });
});

describe('Körpergewicht-Übungen (Integration, Backup & Wochenstand)', () => {
  test('Bestehende Übungen nachträglich bearbeiten, Push-Ups mit %, Sätze mit Basis+Zusatz+Gesamt, Backup & Wochenstand', () => {
    const snap = {
      exercises: JSON.parse(JSON.stringify(app.S.exercises)),
      machines: JSON.parse(JSON.stringify(app.S.machines)),
      splits: JSON.parse(JSON.stringify(app.S.splits)),
      sessions: JSON.parse(JSON.stringify(app.S.sessions)),
      weights: JSON.parse(JSON.stringify(app.Nutri.weights)),
      draft: app.S.draft ? JSON.parse(JSON.stringify(app.S.draft)) : null,
      drafts: JSON.parse(JSON.stringify(app.S.drafts))
    };
    try {
      app.Nutri.weights = app.normWeightList([
        { id: 'bw1', date: '2026-11-23', kg: 80, createdAt: 1 },
        { id: 'bw2', date: TODAY, kg: 80, createdAt: 2 }
      ]);

      // Bestehende Übung ohne BW anlegen und nachträglich aktivieren (wie vorhandene Klimmzüge)
      const pull = app.createExercise({ name: 'Klimmzüge', category: 'Rücken', machineName: 'Klimmzugstange', unit: 'kg' });
      const pullMach = app.S.machines.find((m) => m.exerciseId === pull.id);
      assert.equal(app.resolveBwConfig(pull, pullMach).enabled, false);

      app.updateExercise(pull.id, { name: 'Klimmzüge', category: 'Rücken', bodyweight: true, bwPct: '100', bwClothingKg: '1,5', bwBelt: true });
      const pullCfg = app.resolveBwConfig(pull, pullMach);
      assert.equal(pullCfg.enabled, true);
      assert.equal(pullCfg.pct, 100);
      assert.equal(pullCfg.clothingKg, 1.5);
      assert.equal(pullCfg.belt, true);

      // Zweites Gerät derselben Übung ohne Körpergewicht (Assistierte Klimmzüge)
      const assisted = app.createMachine(pull.id, { name: 'Assistiert (Maschine)', unit: 'pin', bodyweight: false });
      assert.equal(app.resolveBwConfig(pull, assisted).enabled, false);

      // Push-Ups mit variabler Prozentangabe (65 % von 81,5 kg = 53 kg Basis)
      const push = app.createExercise({ name: 'Push-Ups', category: 'Brust', machineName: 'Boden', unit: 'kg', bodyweight: true, bwPct: '65', bwClothingKg: '1,5', bwBelt: false });
      const pushMach = app.S.machines.find((m) => m.exerciseId === push.id);

      // Entwurf im Training: Satz 1 mit +10 kg, Satz 2 ohne Eingabe (= 0 kg Zusatz)
      app.S.draft = {
        splitId: 'day_mon_push',
        splitName: 'Montag – Push',
        isRest: false,
        date: TODAY,
        entries: [{
          entryId: 'ent_push',
          exerciseId: push.id,
          machineId: pushMach.id,
          collapsed: false,
          sets: [
            { sid: 's1', weight: '10', reps: '12', type: 'normal', partials: 0, drops: [], completed: false },
            { sid: 's2', weight: '', reps: '15', type: 'normal', partials: 0, drops: [], completed: false }
          ]
        }]
      };
      const bwState = app.entryBwState(app.S.draft.entries[0], TODAY);
      assert.equal(bwState.hasBodyKg, true);
      assert.equal(bwState.baseKg, 53);

      assert.equal(app.completeSet(app.S.draft.entries[0], 0).ok, true);
      assert.equal(app.completeSet(app.S.draft.entries[0], 1).ok, true);
      assert.equal(app.S.draft.entries[0].sets[1].weight, '0');

      const saved = app.finishDraft('all');
      assert.ok(saved);
      const savedPush = saved.entries.find((e) => e.exerciseId === push.id);
      assert.equal(savedPush.sets[0].weight, 63);
      assert.equal(savedPush.sets[0].bwBase, 53);
      assert.equal(savedPush.sets[0].bwExtra, 10);
      assert.equal(savedPush.sets[1].weight, 53);
      assert.equal(savedPush.sets[1].bwBase, 53);
      assert.equal(savedPush.sets[1].bwExtra, 0);

      // Backup-Roundtrip behält Übungs-BW-Einstellungen und Satz-Details
      const json = JSON.stringify(app.buildBackupPayload());
      const parsed = app.parseBackup(json);
      assert.equal(parsed.ok, true);
      const bkPush = parsed.data.exercises.find((e) => e.id === push.id);
      assert.equal(bkPush.bodyweight, true);
      assert.equal(bkPush.bwPct, 65);
      const bkSess = parsed.data.sessions.find((s) => s.id === saved.id);
      assert.equal(bkSess.entries[0].sets[0].bwBase, 53);
      assert.equal(bkSess.entries[0].sets[0].bwExtra, 10);

      // Beim Bearbeiten werden reine Zusatzgewichte und historische Basis wiederhergestellt
      const reopened = app.draftFromSession(saved);
      assert.equal(reopened.entries[0].bwBaseSnapshot, 53);
      assert.equal(reopened.entries[0].sets[0].weight, '10');
      assert.equal(reopened.entries[0].sets[1].weight, '0');

      // Alte Einheit vor 4.6.0 (ohne bwBase) behält Rohwert beim Bearbeiten (kein doppeltes Körpergewicht)
      const legacySess = app.normSession({
        id: 'legacy_pull', date: '2026-11-23', splitId: 'day_tue_pull', splitName: 'Dienstag – Pull', isRestDay: false,
        entries: [{ exerciseId: pull.id, machineId: pullMach.id, sets: [{ weight: 90, reps: 8, type: 'normal', partials: 0, drops: [] }] }]
      });
      const legacyDraft = app.draftFromSession(legacySess);
      assert.equal(legacyDraft.entries[0].bwLegacyRaw, true);
      assert.equal(legacyDraft.entries[0].sets[0].weight, '90');
      assert.equal(app.entryBwState(legacyDraft.entries[0], '2026-11-23').hasBodyKg, false);

      // Wochenstand: alte Einheit ohne bwBase (nur eingegebenes Gewicht) wird nicht direkt mit Gesamtlast verglichen (ab 4.6.1)
      const pullCurr = app.normSession({
        id: 'curr_pull', date: TODAY, splitId: 'day_tue_pull', splitName: 'Dienstag – Pull', isRestDay: false,
        entries: [{ exerciseId: pull.id, machineId: pullMach.id, sets: [{ weight: 92.5, bwBase: 82.5, bwExtra: 10, reps: 8, type: 'normal', partials: 0, drops: [] }] }]
      });
      const rev = app.computeWeekReview({
        sessions: [pullCurr, legacySess],
        exercises: app.S.exercises,
        machines: app.S.machines,
        splits: app.S.splits,
        today: TODAY,
        compareMode: 'prev'
      });
      const cmp = rev.sessionGroups.flatMap((g) => g.items).find((x) => x.exerciseId === pull.id);
      assert.ok(cmp);
      assert.equal(cmp.cur.maxWeight, 92.5);
      assert.equal(cmp.base, null);
      assert.equal(cmp.status, 'new');
      assert.equal(cmp.isWeightPR, false);
    } finally {
      app.S.exercises = snap.exercises;
      app.S.machines = snap.machines;
      app.S.splits = snap.splits;
      app.S.sessions = snap.sessions;
      app.Nutri.weights = snap.weights;
      app.S.draft = snap.draft;
      app.S.drafts = snap.drafts;
      app.Idx.touch();
    }
  });
});

describe('Körpergewicht-Übungen: alte Sätze (nur Zusatz) und neue Sätze (Gesamt) werden nicht direkt verglichen', () => {
  // Alte Einheiten vor 4.6.0: set.weight = nur Zusatzgewicht, kein bwBase. Neue: set.weight = Gesamt mit bwBase/bwExtra.
  const oldSess = (id, date, w, reps = 8) => app.normSession({
    id, date, splitId: 'sp_bw', splitName: 'Pull', isRestDay: false,
    entries: [{ exerciseId: 'ex_bw', machineId: 'm_bw', sets: [{ weight: w, reps, completed: true, type: 'normal', partials: 0, drops: [] }] }]
  });
  const newSet = (extra, reps = 8, base = 81.5) => ({ weight: base + extra, bwBase: base, bwExtra: extra, reps, completed: true, type: 'normal', partials: 0, drops: [] });
  const newSess = (id, date, sets) => app.normSession({
    id, date, splitId: 'sp_bw', splitName: 'Pull', isRestDay: false,
    entries: [{ exerciseId: 'ex_bw', machineId: 'm_bw', sets }]
  });

  test('PR-Erkennung: erster Satz mit Gesamtgewicht ist kein PR, nur weil vorher nur Zusatzgewicht gespeichert war', () => {
    const hist = [oldSess('o1', '2026-11-16', 10), oldSess('o2', '2026-11-23', 10)];
    const r = app.detectSetPR({ sessions: hist, exerciseId: 'ex_bw', machineId: 'm_bw', set: newSet(10) });
    assert.equal(r.isPR, false);
    // Danach vergleichen neue Sätze untereinander: mehr Wiederholungen mit Gesamtgewicht = PR
    const hist2 = hist.concat([newSess('n1', '2026-11-25', [newSet(10)])]);
    assert.equal(app.detectSetPR({ sessions: hist2, exerciseId: 'ex_bw', machineId: 'm_bw', set: newSet(10) }).isPR, false);
    assert.equal(app.detectSetPR({ sessions: hist2, exerciseId: 'ex_bw', machineId: 'm_bw', set: newSet(12.5) }).isPR, true);
    // Alte Sätze ohne bwBase (z. B. Bearbeiten einer alten Einheit) vergleichen weiter nur mit alten Sätzen
    assert.equal(app.detectSetPR({ sessions: hist2, exerciseId: 'ex_bw', machineId: 'm_bw', set: { weight: '12,5', reps: '8', type: 'normal' } }).isPR, true);
    assert.equal(app.detectSetPR({ sessions: hist2, exerciseId: 'ex_bw', machineId: 'm_bw', set: { weight: '10', reps: '8', type: 'normal' } }).isPR, false);
  });

  test('laufendes Training: Satz mit Körpergewicht-Basis trägt die Basis in die PR-Prüfung', () => {
    const eff = app.effectiveDraftSet({ weight: '10', reps: '8', type: 'normal' }, 81.5);
    assert.equal(eff.weight, 91.5);
    assert.equal(eff.bwBase, 81.5);
    assert.equal(eff.bwExtra, 10);
    const hist = [oldSess('o1', '2026-11-16', 10), oldSess('o2', '2026-11-23', 10)];
    assert.equal(app.detectSetPR({ sessions: hist, exerciseId: 'ex_bw', machineId: 'm_bw', set: eff }).isPR, false);
    // Ohne Basis (kein Körpergewicht eingetragen) bleibt der Satz unverändert
    const plain = { weight: '10', reps: '8' };
    assert.equal(app.effectiveDraftSet(plain, null), plain);
  });

  test('Recap (sessionPRs), Wochenstand und Verlauf springen beim Wechsel nicht', () => {
    const o1 = oldSess('o1', '2026-11-16', 10);
    const o2 = oldSess('o2', '2026-11-23', 10);
    const cur = newSess('n1', TODAY, [newSet(10), newSet(10, 7)]);
    const all = [cur, o2, o1];
    same(app.sessionPRs(all, cur), []);

    const rev = app.computeWeekReview({ sessions: all, exercises: [], machines: [], splits: [], today: TODAY, compareMode: 'prev' });
    const item = rev.sessionGroups.flatMap((g) => g.items).find((x) => x.exerciseId === 'ex_bw');
    assert.ok(item);
    assert.equal(item.isWeightPR, false);
    assert.notEqual(item.status, 'up');
    assert.equal(item.base, null);

    // Verlauf: alte Punkte (nur Zusatz) als eigene Linie, neue Punkte bleiben unter der Geräte-ID
    const saved = app.S.sessions;
    try {
      app.S.sessions = all;
      const groups = app.progressionGroups('ex_bw');
      const main = groups.find((g) => g.machineId === 'm_bw');
      const legacy = groups.find((g) => g.machineId !== 'm_bw');
      assert.ok(main && legacy);
      same(main.points.map((p) => p.maxWeight), [91.5]);
      same(legacy.points.map((p) => p.maxWeight), [10, 10]);
    } finally {
      app.S.sessions = saved;
    }
  });
});

describe('Sekundäre Muskelgruppen (Normalisierung, CRUD, Wochenvolumen & Backup)', () => {
  test('normExercise, createExercise, updateExercise, Backup und weeklyVolume verarbeiten secondaryCategories sauber', async () => {
    const app = await loadApp();
    const snap = {
      exercises: [...app.S.exercises],
      machines: [...app.S.machines],
      splits: [...app.S.splits],
      sessions: [...app.S.sessions]
    };
    try {
      if (!app.S.splits.length) {
        app.S.splits = [app.normSplit({ id: 'day_mon_push', name: 'Push', order: 0, isRest: false, items: [] })];
      }
      // 1. normExercise filtert Duplikate, Primär-Kategorie und ungültige IDs; leeres Array entfällt komplett
      const cleanEmpty = app.normExercise({ id: 'ex_a', name: 'Bankdrücken', category: 'Brust', secondaryCategories: ['Brust', 'Ungültig'] });
      assert.equal('secondaryCategories' in cleanEmpty, false);

      const cleanValid = app.normExercise({ id: 'ex_b', name: 'Schrägbank', category: 'Brust', secondaryCategories: ['Brust', 'Trizeps', 'Trizeps', 'Schultern', 'Sonstiges'] });
      assert.deepEqual(Array.from(cleanValid.secondaryCategories), ['Trizeps', 'Schultern']);

      // 2. createExercise & updateExercise aktualisieren und entfernen Überschneidungen bei Primär-Wechsel
      const ex = app.createExercise({
        name: 'Dips',
        category: 'Brust',
        secondaryCategories: ['Trizeps', 'Schultern', 'Brust']
      });
      assert.deepEqual(Array.from(ex.secondaryCategories), ['Trizeps', 'Schultern']);

      app.updateExercise(ex.id, { name: 'Dips', category: 'Trizeps' });
      assert.deepEqual(Array.from(app.Idx.ex(ex.id).secondaryCategories), ['Schultern']);

      app.updateExercise(ex.id, { name: 'Dips', category: 'Trizeps', secondaryCategories: [] });
      assert.equal('secondaryCategories' in app.Idx.ex(ex.id), false);

      // 3. weeklyVolume zählt +0,5× je Sekundärmuskel, behält aber reale Sätze für total
      app.updateExercise(ex.id, { name: 'Dips', category: 'Brust', secondaryCategories: ['Trizeps', 'Schultern'] });
      const mach = app.Idx.machinesOf(ex.id)[0];
      const today = app.todayIso();
      app.S.sessions = [app.normSession({
        id: 'sess_sec_vol',
        date: today,
        splitId: 'day_mon_push',
        splitName: 'Push',
        isRestDay: false,
        entries: [{
          exerciseId: ex.id,
          machineId: mach.id,
          sets: [
            { weight: 20, reps: 10, type: 'normal', partials: 0, drops: [] },
            { weight: 20, reps: 10, type: 'normal', partials: 0, drops: [] },
            { weight: 20, reps: 10, type: 'normal', partials: 0, drops: [] }
          ]
        }]
      })];
      const vol = app.weeklyVolume();
      assert.equal(vol.total, 3);
      assert.equal(vol.rows.find((r) => r.id === 'Brust').count, 3);
      assert.equal(vol.rows.find((r) => r.id === 'Trizeps').count, 1.5);
      assert.equal(vol.rows.find((r) => r.id === 'Schultern').count, 1.5);

      // 4. Backup-Roundtrip behält secondaryCategories verlustfrei
      const parsed = app.parseBackup(JSON.stringify(app.buildBackupPayload()));
      assert.equal(parsed.ok, true, parsed.error);
      const bkEx = parsed.data.exercises.find((e) => e.id === ex.id);
      assert.deepEqual(Array.from(bkEx.secondaryCategories), ['Trizeps', 'Schultern']);
    } finally {
      app.S.exercises = snap.exercises;
      app.S.machines = snap.machines;
      app.S.splits = snap.splits;
      app.S.sessions = snap.sessions;
      app.Idx.touch();
    }
  });
});

describe('Ersatzspeicher (localStorage-Modus): beschädigte Einträge werden nicht überschrieben', () => {
  test('putOne/putMany/deleteOne/deleteMany werfen bei unlesbarem Eintrag einen Fehler, getAll bleibt wie bisher', async () => {
    const mem = new Map();
    const prevLs = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k)
    };
    const { Storage } = await import('../js/storage.js');
    const prevMode = Storage.mode;
    try {
      Storage.mode = 'ls';
      Storage.revBroken = true;
      // Normalfall: lesbare Liste wird ergänzt, fehlende Liste neu angelegt
      await Storage.putOne('sessions', { id: 'a', v: 1 });
      await Storage.putMany('sessions', [{ id: 'b' }, { id: 'a', v: 2 }]);
      await Storage.deleteOne('sessions', 'b');
      same(await Storage.getAll('sessions'), [{ id: 'a', v: 2 }]);
      await Storage.deleteMany('sessions', ['a']);
      same(await Storage.getAll('sessions'), []);

      // Beschädigt: der Rohinhalt bleibt erhalten, jede schreibende Methode meldet einen Fehler
      const broken = '[{"id":"x","weight":80},{"id":"y"';
      mem.set('ironlog_sessions', broken);
      await assert.rejects(() => Storage.putOne('sessions', { id: 'z' }));
      await assert.rejects(() => Storage.putMany('sessions', [{ id: 'z' }]));
      await assert.rejects(() => Storage.deleteOne('sessions', 'x'));
      await assert.rejects(() => Storage.deleteMany('sessions', ['x']));
      assert.equal(mem.get('ironlog_sessions'), broken);
      // getAll unverändert: liefert bei kaputtem JSON eine leere Liste
      same(await Storage.getAll('sessions'), []);

      // Fehler kommt über Storage.bg bei onWriteError an
      const errors = [];
      Storage.onWriteError = (e) => errors.push(e);
      await Storage.bg(Storage.putOne('sessions', { id: 'z' }));
      assert.equal(errors.length, 1);
      assert.equal(mem.get('ironlog_sessions'), broken);
    } finally {
      Storage.mode = prevMode;
      Storage.onWriteError = null;
      globalThis.localStorage = prevLs;
    }
  });
});
