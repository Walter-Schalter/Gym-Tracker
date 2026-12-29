/**
 * IRONLOG 4.0.1 – Modul- & Feature-Tests (ESM nativ in Node)
 * Prüft: Service-Worker-Vollständigkeit, stille Zeit seit dem letzten Satz,
 * Live-PR-Erkennung, Symmetrie & Konsistenz, Muskel-Heatmap, Recap-Daten,
 * Mahlzeiten-Vorlagen & Nährwert-Import aus Text.
 */
process.env.TZ = 'Europe/Berlin';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_BUILD, APP_VERSION, INITIAL_EXERCISES, INITIAL_MACHINES, INITIAL_SPLITS } from '../js/constants.js';
import {
  detectSetPR,
  sessionPRs,
  e1rmBeats,
  calcE1RM,
  calcMuscleSymmetry,
  calcConsistencyTelemetry,
  fmtSinceSet,
  lastSetDoneAt,
  sinceSetEntry,
  DEFAULT_BW_PCT,
  DEFAULT_BW_CLOTHING_KG,
  BW_BELT_KG,
  readBwFields,
  resolveBwConfig,
  calcBodyweightBase,
  calcBodyweightTotal
} from '../js/workout-math.js';
import { computeMuscleHeatmap, renderHeatmapSvg, inferSubRegion } from '../js/heatmap.js';
import { buildRecapData, recapAccent } from '../js/recap.js';
import { normTemplateList, templateTotals } from '../js/meal-templates.js';
import { parseNutriText } from '../js/nutri-paste.js';
import { computeWeekReview, compareExercisePerf, summarizeExerciseSets, listAvailableWeeks } from '../js/week-review.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('PWA Offline & Architektur-Integrität', () => {
  test('Alle CSS- und JS-Module in index.html & js/ stehen in sw.js ASSETS (ohne entfernte Module)', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    const sw = readFileSync(join(root, 'sw.js'), 'utf8');
    const cssRefs = [...html.matchAll(/href="\.\/(css\/[^"]+)"/g)].map((m) => m[1]);
    const jsFiles = readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`);

    assert.ok(cssRefs.length >= 4);
    assert.ok(jsFiles.length >= 8);

    for (const rel of [...cssRefs, ...jsFiles]) {
      assert.equal(existsSync(join(root, rel)), true, `Datei existiert: ${rel}`);
      assert.ok(sw.includes(`'${rel}'`), `sw.js ASSETS enthält ${rel}`);
    }
    assert.equal(existsSync(join(root, 'js/plates.js')), false, 'js/plates.js wurde entfernt');
    assert.equal(existsSync(join(root, 'js/progression.js')), false, 'js/progression.js wurde entfernt');
    assert.equal(sw.includes('js/plates.js'), false, 'sw.js referenziert js/plates.js nicht mehr');
    assert.equal(sw.includes('js/progression.js'), false, 'sw.js referenziert js/progression.js nicht mehr');

    assert.ok(sw.includes(`const BUILD = '${APP_BUILD}'`));
    assert.ok(html.includes(`<meta name="ironlog-build" content="${APP_BUILD}">`));
    assert.equal(APP_VERSION, '4.10.0');
    assert.equal(APP_BUILD, '4.10.0-pulse');
  });

  test('Zeit seit dem letzten Satz: läuft bei genau einer Übung und wandert beim Verschieben nicht', () => {
    const ent = (entryId, ...done) => ({ entryId, sets: done.map((doneAt) => ({ completed: doneAt > 0, doneAt })) });
    const id = (list, keep) => (sinceSetEntry(list, keep) || {}).entryId;
    const a = ent('a', 100, 0); const b = ent('b', 0, 0); const c = ent('c', 0, 0); const full = ent('f', 200, 300);
    assert.equal(id([a, b, c]), 'a');
    assert.equal(id([b, a, c]), 'a', 'angefangene Übung nach unten verschoben');
    assert.equal(id([full, b, c]), 'b', 'fertig: nächste offene Übung');
    assert.equal(id([full, c, b], 'b'), 'b', 'die nächste verschoben: Zeit bleibt bei ihr');
    assert.equal(id([b, full, c], 'b'), 'b', 'die fertige verschoben');
    assert.equal(id([full, c], 'b'), 'c', 'gemerkte Übung entfernt');
    assert.equal(id([b, full]), 'b', 'nur davor ist noch etwas offen');
    assert.equal(id([full]), undefined);
    assert.equal(id([b, c]), undefined, 'ohne Haken keine Zeit');
  });

  test('Zeit seit dem letzten Satz: richtig berechnet und still', () => {
    const t = 1_800_000_000_000;
    const entries = [
      { sets: [{ completed: true, doneAt: t }, { completed: true, doneAt: t + 92_000 }] },
      { sets: [{ completed: false, doneAt: t + 500_000 }, { completed: true }] }
    ];
    assert.equal(lastSetDoneAt(entries), t + 92_000, 'offene Sätze und alte Haken ohne Zeit zählen nicht');
    assert.equal(lastSetDoneAt(entries, t + 92_000), t);
    assert.equal(lastSetDoneAt([]), 0);
    assert.equal(fmtSinceSet(t, t + 92_000), '1:32');
    assert.equal(fmtSinceSet(t, t + 5_000), '0:05');
    assert.equal(fmtSinceSet(t, t + 754_000), '12:34');
    assert.equal(fmtSinceSet(0, t), '');
    assert.equal(fmtSinceSet(t, t + 20 * 60_000), '', 'verschwindet nach 20 Minuten');
    assert.equal(fmtSinceSet(t, t - 1), '');
    const src = readFileSync(join(root, 'js/app.js'), 'utf8');
    const body = src.slice(src.indexOf('function syncSinceSet'), src.indexOf('/** Setzt die automatisch gestartete Startzeit'));
    assert.equal(/haptic\(|toast\(|vibrate|Audio|Notification|animate/.test(body), false, 'kein Ton, kein Vibrieren, kein Hinweis');
  });
});

describe('PR-Erkennung, Symmetrie & Konsistenz', () => {
  const sampleSessions = [
    {
      id: 's_old',
      date: '2026-11-23',
      timestamp: 1000,
      splitId: 'sp1',
      splitName: 'Montag – Push',
      isRestDay: false,
      entries: [
        {
          exerciseId: 'ex_chest_press',
          machineId: 'm_cp_2',
          sets: [
            { weight: 80, reps: 8, type: 'normal', partials: 0 },
            { weight: 80, reps: 8, type: 'normal', partials: 0 }
          ]
        }
      ]
    },
    {
      id: 's_pull',
      date: '2026-11-24',
      timestamp: 2000,
      splitId: 'sp2',
      splitName: 'Dienstag – Pull',
      isRestDay: false,
      entries: [
        {
          exerciseId: 'ex_lat_pulldown',
          machineId: 'm_lp_1',
          sets: [
            { weight: 12, reps: 10, type: 'normal', partials: 0 },
            { weight: 12, reps: 10, type: 'normal', partials: 0 },
            { weight: 12, reps: 10, type: 'normal', partials: 0 }
          ]
        }
      ]
    }
  ];

  test('Live-PR-Erkennung unterscheidet neuen PR von erstem Baseline-Satz', () => {
    const noHist = detectSetPR({
      sessions: sampleSessions,
      exerciseId: 'ex_rdl',
      machineId: 'm_rdl_1',
      set: { weight: 100, reps: 8, type: 'normal' }
    });
    assert.equal(noHist.isPR, false);
    assert.equal(noHist.firstBaseline, true);

    const notPr = detectSetPR({
      sessions: sampleSessions,
      exerciseId: 'ex_chest_press',
      machineId: 'm_cp_2',
      set: { weight: 80, reps: 7, type: 'normal' }
    });
    assert.equal(notPr.isPR, false);

    const isPr = detectSetPR({
      sessions: sampleSessions,
      exerciseId: 'ex_chest_press',
      machineId: 'm_cp_2',
      set: { weight: 82.5, reps: 8, type: 'normal' }
    });
    assert.equal(isPr.isPR, true);
    assert.equal(isPr.isWeightPR, true);
    assert.equal(isPr.isE1rmPR, true);
    assert.ok(isPr.deltaE1rm > 0);
  });

  test('sessionPRs findet Rekorde einer abgeschlossenen Einheit', () => {
    const newSess = {
      id: 's_new',
      date: '2026-11-30',
      timestamp: 3000,
      splitId: 'sp1',
      splitName: 'Montag – Push',
      isRestDay: false,
      entries: [
        {
          exerciseId: 'ex_chest_press',
          machineId: 'm_cp_2',
          sets: [{ weight: 85, reps: 8, type: 'normal', partials: 0 }]
        }
      ]
    };
    const prs = sessionPRs([...sampleSessions, newSess], newSess);
    assert.equal(prs.length, 1);
    assert.equal(prs[0].exerciseId, 'ex_chest_press');
    assert.equal(prs[0].weight, 85);
  });

  test('Symmetrie & Konsistenz berechnen Push/Pull, Ober/Unter & Streak korrekt', () => {
    const sym = calcMuscleSymmetry(sampleSessions, INITIAL_EXERCISES, '2026-11-30', 28);
    assert.equal(sym.push, 2);
    assert.equal(sym.pull, 3);
    assert.equal(sym.upper, 5);
    assert.equal(sym.lower, 0);

    const cons = calcConsistencyTelemetry(sampleSessions, INITIAL_MACHINES, '2026-11-30', 12);
    assert.equal(cons.workouts28, 2);
    assert.equal(cons.tonnage28Kg, 1280);
    assert.equal(cons.weekGrid.length, 12);
    assert.ok(cons.currentStreakWeeks >= 1);
  });
});

describe('Muskel-Heatmap & Recap', () => {
  const sessions = [
    {
      id: 's1',
      date: '2026-11-30',
      timestamp: 1000,
      splitId: 'sp1',
      splitName: 'Montag – Push',
      duration: 2700,
      isRestDay: false,
      entries: [
        { exerciseId: 'ex_chest_press', machineId: 'm_cp_2', sets: [{ weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }] },
        { exerciseId: 'ex_rdl', machineId: 'm_rdl_1', sets: [{ weight: 100, reps: 8, type: 'normal' }] }
      ]
    }
  ];

  test('Heatmap aggregiert Wochenvolumen, Sub-Regionen und rendert Vorder-/Rückansicht', () => {
    assert.equal(inferSubRegion({ name: 'Reverse Pec Deck', category: 'Schultern' }), 'shoulders_back');
    assert.equal(inferSubRegion({ name: 'Romanian Deadlift', category: 'Beine' }), 'legs_back');
    assert.equal(inferSubRegion({ name: 'Beinstrecker', category: 'Beine' }), 'legs_front');

    const hm = computeMuscleHeatmap({
      sessions,
      exercises: INITIAL_EXERCISES,
      machines: INITIAL_MACHINES,
      volumeTargets: { Brust: 6 },
      today: '2026-11-30',
      range: 'week'
    });
    assert.equal(hm.muscles.Brust.sets, 6);
    assert.equal(hm.muscles.Brust.pct, 100);
    assert.equal(hm.muscles.Brust.tier, 3);
    assert.equal(hm.subSets.legs_back, 1);

    const { frontSvg, backSvg } = renderHeatmapSvg(hm, 'Brust');
    assert.match(frontSvg, /data-muscle="Brust"/);
    assert.match(frontSvg, /hm-t3 is-selected/);
    assert.match(backSvg, /data-muscle="Rücken"/);
  });

  test('buildRecapData erstellt vollständiges Telemetrie-Objekt', () => {
    const recap = buildRecapData({
      session: sessions[0],
      sessions,
      exercises: INITIAL_EXERCISES,
      machines: INITIAL_MACHINES,
      kcal: 310
    });
    assert.equal(recap.splitTitle, 'Push');
    assert.equal(recap.sets, 7);
    assert.equal(recap.volumeKg, 6 * 640 + 800);
    assert.equal(recap.kcal, 310);
    assert.equal(recap.durationLabel, '45 Min.');
    assert.equal(recap.muscles[0].name, 'Brust');
  });

  test('Recap: Bestwert einer inzwischen gelöschten Übung trägt ihren gespeicherten Namen', () => {
    const entry = (sets) => ({ exerciseId: 'ex_weg', machineId: 'm_weg', exerciseName: 'Hackenschmidt', unit: 'kg', sets });
    const before = { id: 'h1', date: '2026-11-20', timestamp: 1, splitName: 'Beine', isRestDay: false, entries: [entry([{ weight: 100, reps: 8, type: 'normal' }])] };
    const now = { id: 'h2', date: '2026-11-27', timestamp: 2, splitName: 'Beine', isRestDay: false, entries: [entry([{ weight: 110, reps: 8, type: 'normal' }])] };
    const recap = buildRecapData({ session: now, sessions: [before, now], exercises: INITIAL_EXERCISES, machines: INITIAL_MACHINES });
    assert.equal(recap.prs.length, 1);
    assert.equal(recap.prs[0].name, 'Hackenschmidt');
  });
});

describe('Mahlzeiten-Vorlagen', () => {
  test('Vorlagen-Normalisierung und Nährwert-Summierung', () => {
    const list = normTemplateList([
      {
        id: 't1',
        name: 'Post-Workout Shake',
        items: [
          { name: 'Skyr', grams: 250, per100: { kcal: 63, protein: 11, carbs: 4, fat: 0.2 } },
          { name: 'Whey', grams: 30, per100: { kcal: 380, protein: 78, carbs: 6, fat: 5 } }
        ]
      },
      { name: '', items: [] }
    ]);
    assert.equal(list.length, 1);
    const tot = templateTotals(list[0]);
    assert.equal(tot.kcal, 271.5);
    assert.equal(tot.protein, 50.9);
  });

  test('Vorlage aus Schnell-Einträgen: Summe wie im Tagebuch (1 Portion = 100 Recheneinheiten), nicht das Hundertfache', () => {
    // So speichert „Schnell eintragen“: grams 100 je Portion, per100 = Werte der Portion
    const [tpl] = normTemplateList([{ id: 't2', name: 'Kantine', items: [
      { name: 'Döner', grams: 100, quick: true, per100: { kcal: 700, protein: 35 } },
      { name: 'Ayran', grams: 200, quick: true, per100: { kcal: 60, protein: 3 } },
      { name: 'Skyr', grams: 150, per100: { kcal: 63, protein: 11 } }
    ] }]);
    const tot = templateTotals(tpl);
    assert.equal(tot.kcal, 700 + 120 + 94.5);
    assert.equal(tot.protein, 35 + 6 + 16.5);
  });
});

describe('Nährwert-Import aus Text', () => {
  const V = (kcal, carbs, protein, fat, fiber) => ({ kcal, carbs, protein, fat, fiber });
  const full = V(1250, 110, 45, 55, 8);
  const cases = [
    // Label-Format
    ['Weihnachtsessen\nKalorien: 1250\nKohlenhydrate: 110\nEiweiß: 45\nFett: 55\nBallaststoffe: 8', 'Weihnachtsessen', full],
    ['Kalorien: 1250 kcal, Kohlenhydrate: 110 g, Eiweiß: 45 g, Fett: 55 g, Ballaststoffe: 8 g', '', full],
    ['Kalorien 1250 KH 110 Eiweiss 45 Fett 55 Ballaststoffe 8', '', full],
    ['1250 kcal, 110g Carbs, 45g Protein, 55g Fat, 8g Fiber', '', full],
    ['1250 kcal 110 g KH 45 g Eiweiß 55 g Fett 8 g Ballaststoffe', '', full],
    ['1250 kcal,110 g KH,45 g Eiweiß,55 g Fett,8 g Ballaststoffe', '', full],
    ['Döner 650 kcal | KH: 60,5 g | Protein: 35.2 g | Fett: 28', 'Döner', { kcal: 650, carbs: 60.5, protein: 35.2, fat: 28 }],
    ['**Lasagne**\r\n- **Kalorien:** 1.250 kcal\r\n- **KH:** 110 g', 'Lasagne', { kcal: 1250, carbs: 110 }],
    ['Kalorien\n1250\nKohlenhydrate\n110\nEiweiß\n45\nFett\n55\nBallaststoffe\n8', '', full],
    ['| Kalorien | 1250 kcal |\n| Fett | 55 g |', '', { kcal: 1250, fat: 55 }],
    ['2 Döner\nKalorien 1300\nFett 60', '2 Döner', { kcal: 1300, fat: 60 }],
    ['Protein-Shake\nKalorien: 250\nEiweiß: 30', 'Protein-Shake', { kcal: 250, protein: 30 }],
    ['Fett: 55 g, davon gesättigte Fettsäuren: 20 g\nEiweiß: 45', '', { fat: 55, protein: 45 }],
    ['Nährwerte pro 100 g\nBrennwert: 1046 kJ / 250 kcal\nEiweiß: 12 g', '', { kcal: 250, protein: 12 }],
    ['Kalorien: -\nKohlenhydrate: 110\nEiweiß: 45', '', { carbs: 110, protein: 45 }],
    ['Eiweiß'.normalize('NFD') + ': 45\nKalorien: 300', '', { kcal: 300, protein: 45 }],
    // Kopfzeile, Werte darunter
    ['Kalorien, Kohlenhydrate, Eiweiß, Fett, Ballaststoffe\n1250, 110, 45, 55, 8', '', full],
    ['Suppe\nEiweiß | Fett | Kalorien\n45 | 55 | 1250', 'Suppe', { protein: 45, fat: 55, kcal: 1250 }],
    // Kompakt-Format
    ['1250, 110, 45, 55, 8', '', full],
    ['1250,110,45,55,8', '', full],
    ['1250;110;45;55;8', '', full],
    ['1250\t110\t45\t55\t8', '', full],
    ['1250 110 45 55 8', '', full],
    ['1250\n110\n45\n55\n8', '', full],
    ['1.250; 110,5; 45,2; 55; 8', '', V(1250, 110.5, 45.2, 55, 8)],
    ['1250 kcal, 110 g, 45 g, 55 g, 8 g', '', full],
    ['Weihnachtsessen: 1250, 110, 45, 55, 8', 'Weihnachtsessen', full],
    ['Weihnachtsessen\n1250, 110, 45, 55, 8', 'Weihnachtsessen', full],
    ['Protein Pancakes 650, 60, 45', 'Protein Pancakes', { kcal: 650, carbs: 60, protein: 45 }],
    ['1250, 110', '', { kcal: 1250, carbs: 110 }]
  ];
  for (const [text, name, vals] of cases) {
    test(JSON.stringify(text), () => assert.deepEqual(parseNutriText(text), { name, vals }));
  }

  test('Ohne verwertbare Zahlen kommt null statt eines leeren Eintrags', () => {
    for (const t of ['', '  \n', null, 'Hallo Welt', 'Kalorien: viele', '0, 0, 0', '24.12.2026', 'Treffen um 19:30', '0391 1234567', '1, 2, 3, 4, 5, 6', 'https://example.com/a?b=12', 'constructor 5 toString']) {
      assert.equal(parseNutriText(t), null, String(t));
    }
  });
});

describe('Bestwerte und Recap – Korrekturen aus der Prüfung (4.1)', () => {
  const set = (weight, reps, extra = {}) => ({ weight, reps, completed: true, type: 'normal', partials: 0, ...extra });
  const sess = (id, date, sets, extra = {}) => ({ id, date, timestamp: 0, splitName: 'Montag – Push', isRestDay: false, entries: [{ exerciseId: 'ex1', machineId: 'm1', sets }], ...extra });
  const hist = [sess('a', '2026-11-20', [set(40, 10, { type: 'warmup' }), set(60, 8), set(65, 3)])];   // e1RM 74,5 · Höchstlast 65
  const pr = (s, opt = {}) => detectSetPR({ sessions: hist, exerciseId: 'ex1', machineId: 'm1', set: s, ...opt });

  test('Eingaben im laufenden Training sind Text mit Komma („62,5“) – werden wie Zahlen gelesen', () => {
    const r = pr({ weight: '62,5', reps: '8', completed: true, type: 'normal', partials: 0 });
    assert.deepEqual([r.isPR, r.isE1rmPR, r.isWeightPR, r.weight, r.reps, r.e1rm], [true, true, false, 62.5, 8, 77.6]);
    const heavy = pr({ weight: '67,5', reps: '2', completed: true, type: 'normal' });
    assert.deepEqual([heavy.isPR, heavy.isWeightPR, heavy.weight], [true, true, 67.5]);
    assert.equal(pr({ weight: 'abc', reps: '8', completed: true, type: 'normal' }).isPR, false);
  });

  test('dieselbe Leistung zählt nur einmal: frühere Sätze derselben Übung heben die Messlatte', () => {
    const s1 = set('63', '10');
    const s2 = set('63', '10');
    assert.equal(pr(s1).isPR, true);
    assert.equal(pr(s2, { earlierSets: [s1] }).isPR, false, 'Wiederholung desselben Satzes');
    const drop = pr(set('70', '5'), { earlierSets: [s1, s2] });
    assert.deepEqual([drop.isPR, drop.isE1rmPR, drop.isWeightPR], [true, false, true]);
    assert.equal(pr(s2, { earlierSets: [{ ...s1, completed: false }] }).isPR, true, 'offene Sätze zählen nicht');
    assert.equal(pr(s2, { earlierSets: [s2] }).isPR, true, 'der Satz selbst zählt nicht gegen sich');
    assert.equal(pr(set(64, 10), { earlierSets: [set(100, 10, { type: 'warmup' })] }).isPR, true, 'Aufwärmsätze heben nichts');
  });

  test('kleine Lasten: eine Wiederholung mehr ist ein Bestwert; Rauschen bei großen Lasten nicht', () => {
    const one = (w0, r0, w, r) => detectSetPR({ sessions: [sess('h', '2026-11-20', [set(w0, r0)])], exerciseId: 'ex1', machineId: 'm1', set: set(w, r) }).isPR;
    assert.equal(one(4, 12, 4, 13), true);
    assert.equal(one(3, 10, 3, 11), true);
    assert.equal(one(2.5, 15, 2.5, 16), true);
    assert.equal(one(4, 12, 4, 12), false);
    assert.equal(e1rmBeats(74.6, 74.5), false);
    assert.equal(e1rmBeats(74.66, 74.5), true);
    assert.equal(e1rmBeats(5.733, 5.6), true);
  });

  test('Nachtragen und Bearbeiten: spätere Einheiten zählen nicht, am selben Tag nur vorher gespeicherte', () => {
    const all = [...hist, sess('z', '2026-12-10', [set(100, 5)])];
    assert.equal(detectSetPR({ sessions: all, exerciseId: 'ex1', machineId: 'm1', set: set(80, 5), untilDate: '2026-11-30' }).isPR, true);
    assert.equal(detectSetPR({ sessions: all, exerciseId: 'ex1', machineId: 'm1', set: set(80, 5) }).isPR, false);
    const am = sess('am', '2026-11-27', [set(80, 8)], { timestamp: 1000 });
    const pm = sess('pm', '2026-11-27', [set(85, 8)], { timestamp: 2000 });
    const day = [...hist, am, pm];
    assert.equal(detectSetPR({ sessions: day, exerciseId: 'ex1', machineId: 'm1', set: set(80, 8), excludeSessionId: 'am', untilDate: '2026-11-27', untilTs: 1000 }).isPR, true);
    assert.equal(sessionPRs(day, am).length, 1, 'die Morgen-Einheit behält ihren Bestwert');
    assert.equal(sessionPRs(day, pm).length, 1);
  });

  test('Recap: dieselbe Übung zweimal = ein Bestwert; neue Höchstlast zählt mit', () => {
    const b = { ...sess('b', '2026-11-27', []), entries: [{ exerciseId: 'ex1', machineId: 'm1', sets: [set(66, 10)] }, { exerciseId: 'ex1', machineId: 'm1', sets: [set(66, 10)] }] };
    const prs = sessionPRs([...hist, b], b);
    assert.equal(prs.length, 1);
    assert.deepEqual([prs[0].kind, prs[0].weight, prs[0].reps], ['e1rm', 66, 10]);
    const heavy = sess('c', '2026-11-28', [set(70, 1)]);
    assert.deepEqual(sessionPRs([...hist, heavy], heavy).map((x) => [x.kind, x.weight, x.prevBestWeight]), [['weight', 70, 65]]);
    const data = buildRecapData({ session: b, sessions: [...hist, b], exercises: [{ id: 'ex1', name: 'Bankdrücken', category: 'Brust' }], machines: [] });
    assert.equal(data.prs.length, 1);
  });

  test('Recap: bei mehr als fünf Übungen die mit den meisten Arbeitssätzen, in der Reihenfolge der Einheit', () => {
    const exs = Array.from({ length: 6 }, (_, i) => ({ id: `x${i}`, name: `Übung ${i}`, category: 'Brust' }));
    const s = { id: 'v', date: '2026-11-30', splitName: 'Ganzkörper', isRestDay: false, entries: exs.map((e, i) => ({ exerciseId: e.id, machineId: `mx${i}`, unit: 'kg',
      sets: Array.from({ length: i === 5 ? 6 : (i === 0 ? 2 : 1) }, () => set(i === 5 ? 200 : 10, 10)) })) };
    const d = buildRecapData({ session: s, sessions: [s], exercises: exs, machines: [] });
    const names = d.topExercises.map((t) => t.name);
    assert.equal(names.length, 5);
    assert.equal(names[0], 'Übung 0');
    assert.equal(names[4], 'Übung 5');
    assert.deepEqual(Object.keys(d.topExercises[0]).sort(), ['bestLabel', 'name', 'sets', 'unit']);
  });

  test('Recap-Akzent: helle Farbschemata werden für die dunkle Karte aufgehellt, Ergebnis immer #rrggbb', () => {
    const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    const contrast = (hex) => (lum(hex) + 0.05) / (lum('#040507') + 0.05);
    const accents = [...readFileSync(join(root, 'css/theme.css'), 'utf8').matchAll(/^\s+--accent:\s*(#[0-9a-f]{6});/gim)].map((m) => m[1]);
    assert.equal(accents.length, 9, 'neun Farbschemata');
    for (const hex of accents) {
      const out = recapAccent(hex);
      assert.match(out, /^#[0-9a-f]{6}$/);
      assert.ok(contrast(out) >= 5.9, `${hex} → ${out}: ${contrast(out).toFixed(2)}`);
      if (contrast(hex) >= 6) assert.equal(out, hex);
    }
    assert.equal(recapAccent(' #3DDC97 '), '#3ddc97');
    assert.equal(recapAccent('rgb(1,2,3)'), '#3ddc97');
  });
});

describe('Wochenstand (week-review ohne e1RM)', () => {
  const mkSet = (weight, reps, partials = 0, type = 'normal') => ({ weight, reps, partials, type, drops: [] });
  const mkSess = (id, date, splitId, splitName, entries, extra = {}) => ({
    id, date, timestamp: new Date(`${date}T12:00:00Z`).getTime(),
    splitId, splitName, isRestDay: false, entries, ...extra
  });

  test('Vergleichslogik bewertet Gewicht, Wiederholungen & Volumen ohne e1RM', () => {
    // 1. Gewichtssprung 80×10 → 85×8 gilt als stärker (Gewicht erhöht), obwohl Gesamtvolumen sinkt
    const wUp = compareExercisePerf(
      summarizeExerciseSets([mkSet(85, 8), mkSet(85, 8)]),
      summarizeExerciseSets([mkSet(80, 10), mkSet(80, 10)]),
      'kg'
    );
    assert.equal(wUp.status, 'up');
    assert.equal(wUp.kind, 'weight_up');
    assert.equal(wUp.badge, '+5 kg');

    // 2. Gleiches Gewicht + mehr Wiederholungen
    const rUp = compareExercisePerf(
      summarizeExerciseSets([mkSet(60, 9), mkSet(60, 8)]),
      summarizeExerciseSets([mkSet(60, 8), mkSet(60, 8)]),
      'kg'
    );
    assert.equal(rUp.status, 'up');
    assert.equal(rUp.kind, 'reps_up');
    assert.equal(rUp.badge, '+1 Wdh.');

    // 3. Gleiche Leistung = Stabil
    const eq = compareExercisePerf(
      summarizeExerciseSets([mkSet(60, 8), mkSet(60, 8)]),
      summarizeExerciseSets([mkSet(60, 8), mkSet(60, 8)]),
      'kg'
    );
    assert.equal(eq.status, 'same');
    assert.equal(eq.badge, 'Stabil');

    // 4. Gleiches Gewicht, weniger Wiederholungen = Schwächer
    const rDown = compareExercisePerf(
      summarizeExerciseSets([mkSet(60, 7), mkSet(60, 7)]),
      summarizeExerciseSets([mkSet(60, 8), mkSet(60, 8)]),
      'kg'
    );
    assert.equal(rDown.status, 'down');
    assert.equal(rDown.kind, 'reps_down');

    // 5. Pin-Einheit getrennt mit 1 Nachkommastelle
    const pUp = compareExercisePerf(
      summarizeExerciseSets([mkSet(12.5, 10)]),
      summarizeExerciseSets([mkSet(12, 10)]),
      'pin'
    );
    assert.equal(pUp.status, 'up');
    assert.equal(pUp.badge, '+0,5 Pin');

    // 6. Weniger Gewicht mit deutlich höherem Volumen = Volumen-Fortschritt
    const volUp = compareExercisePerf(
      summarizeExerciseSets([mkSet(70, 12), mkSet(70, 12), mkSet(70, 12)]),
      summarizeExerciseSets([mkSet(80, 8), mkSet(80, 8)]),
      'kg'
    );
    assert.equal(volUp.status, 'up');
    assert.equal(volUp.kind, 'volume_up');
  });

  test('Nachhol-Erkennung (Mo verpasst → Mi nachgeholt) & fairer Zwischenstand', () => {
    const today = '2026-12-11'; // Freitag in KW 50 (Mo = 2026-12-07)
    const sessions = [
      // Vorwoche (KW 49): Mo Push + Di Pull
      mkSess('w49_mon', '2026-11-30', 'day_mon_push', 'Montag – Push', [
        { exerciseId: 'ex_chest_press', machineId: 'm_cp_2', sets: [mkSet(80, 10), mkSet(80, 10)] },
        { exerciseId: 'ex_shoulder_press', machineId: 'm_sp_1', sets: [mkSet(10, 8), mkSet(10, 8)] }
      ]),
      mkSess('w49_tue', '2026-12-01', 'day_tue_pull', 'Dienstag – Pull', [
        { exerciseId: 'ex_lat_pulldown', machineId: 'm_lp_1', sets: [mkSet(12, 10), mkSet(12, 10)] }
      ]),
      // KW 50: Montag geskippt, am Mittwoch Push nachgeholt! Dienstag Pull normal. Do/Fr noch offen
      { id: 'w50_skip', date: '2026-12-07', timestamp: 100, splitId: 'day_mon_push', splitName: 'Montag – Push', isRestDay: true, skipKind: 'skip', entries: [] },
      mkSess('w50_tue', '2026-12-08', 'day_tue_pull', 'Dienstag – Pull', [
        { exerciseId: 'ex_lat_pulldown', machineId: 'm_lp_1', sets: [mkSet(12, 11), mkSet(12, 10)] }
      ]),
      mkSess('w50_wed', '2026-12-09', 'day_mon_push', 'Montag – Push', [
        { exerciseId: 'ex_chest_press', machineId: 'm_cp_2', sets: [mkSet(85, 8), mkSet(85, 8)] },
        { exerciseId: 'ex_shoulder_press', machineId: 'm_sp_1', sets: [mkSet(10, 8), mkSet(10, 8)] }
      ])
    ];

    const rev = computeWeekReview({
      sessions,
      exercises: INITIAL_EXERCISES,
      machines: INITIAL_MACHINES,
      splits: INITIAL_SPLITS,
      today,
      compareMode: 'prev'
    });

    assert.equal(rev.targetWeek, 50);
    assert.equal(rev.isPartial, true);
    const pushPlan = rev.plan.items.find((p) => p.splitId === 'day_mon_push');
    assert.equal(pushPlan.status, 'catchup');
    assert.equal(pushPlan.note, 'Mi nachgeholt');
    const legsPlan = rev.plan.items.find((p) => p.splitId === 'day_thu_legs');
    assert.equal(legsPlan.status, 'open_catchup');
    const friPlan = rev.plan.items.find((p) => p.splitId === 'day_fri_shoulders_arms');
    assert.equal(friPlan.status, 'pending');

    assert.equal(rev.totals.upCount, 2); // Brustpresse (+5 kg) & Latzug (+1 Wdh.)
    assert.equal(rev.totals.sameCount, 1); // Schulterdrücken (Stabil)
    assert.equal(rev.totals.downCount, 0);
    assert.equal(rev.totals.heavierCount, 1);
    assert.equal(rev.totals.weightPrCount, 1);

    const wedGroup = rev.sessionGroups.find((g) => g.sessionId === 'w50_wed');
    assert.equal(wedGroup.status, 'catchup');
    assert.match(wedGroup.catchupLabel, /Mi nachgeholt/);
    const legsMuscle = rev.muscleRows.find((r) => r.id === 'Beine');
    assert.equal(legsMuscle, undefined, 'Beine wurden weder in KW 49 noch KW 50 trainiert');
  });

  test('Split-Zuordnung trennt gleiche Übung in zwei verschiedenen Splits, Modi Vorwoche / Ø 4 Wo. / KW wählen', () => {
    const today = '2026-12-11'; // KW 50
    const sessions = [
      // KW 16 (April) – nur Latzug, KEIN Schulterdrücken
      mkSess('w16_tue', '2026-04-14', 'day_tue_pull', 'Dienstag – Pull', [
        { exerciseId: 'ex_lat_pulldown', machineId: 'm_lp_1', sets: [mkSet(10, 10), mkSet(10, 10)] }
      ]),
      // KW 46 (4 Wochen vorher)
      mkSess('w46_mon', '2026-11-09', 'day_mon_push', 'Montag – Push', [
        { exerciseId: 'ex_shoulder_press', machineId: 'm_sp_1', sets: [mkSet(10, 8), mkSet(10, 8)] }
      ]),
      // KW 48 (2 Wochen vorher) – Push & Schultern/Arme mit unterschiedlichen Vorwerten
      mkSess('w48_mon', '2026-11-23', 'day_mon_push', 'Montag – Push', [
        { exerciseId: 'ex_shoulder_press', machineId: 'm_sp_1', sets: [mkSet(10, 9), mkSet(10, 8)] }
      ]),
      mkSess('w48_fri', '2026-11-27', 'day_fri_shoulders_arms', 'Freitag – Schultern & Arme', [
        { exerciseId: 'ex_shoulder_press', machineId: 'm_sp_1', sets: [mkSet(12, 10), mkSet(12, 10)] }
      ]),
      // KW 49 (Vorwoche) – Push fehlte, nur Pull vorhanden
      mkSess('w49_tue', '2026-12-01', 'day_tue_pull', 'Dienstag – Pull', [
        { exerciseId: 'ex_lat_pulldown', machineId: 'm_lp_1', sets: [mkSet(11, 10), mkSet(11, 10)] }
      ]),
      // KW 50 – Push + Pull + Schultern/Arme
      mkSess('w50_mon', '2026-12-07', 'day_mon_push', 'Montag – Push', [
        { exerciseId: 'ex_shoulder_press', machineId: 'm_sp_1', sets: [mkSet(10, 10), mkSet(10, 9)] }
      ]),
      mkSess('w50_tue', '2026-12-08', 'day_tue_pull', 'Dienstag – Pull', [
        { exerciseId: 'ex_lat_pulldown', machineId: 'm_lp_1', sets: [mkSet(12, 10), mkSet(12, 10)] }
      ]),
      mkSess('w50_fri', '2026-12-11', 'day_fri_shoulders_arms', 'Freitag – Schultern & Arme', [
        { exerciseId: 'ex_shoulder_press', machineId: 'm_sp_1', sets: [mkSet(12, 9), mkSet(12, 9)] }
      ])
    ];

    // 1. Vorwoche: Mo-Push fällt für denselben Split auf KW 48 zurück (isFallback: true), Fr auf KW 48 Fr!
    const prevRev = computeWeekReview({ sessions, exercises: INITIAL_EXERCISES, machines: INITIAL_MACHINES, splits: INITIAL_SPLITS, today, compareMode: 'prev' });
    const monSp = prevRev.sessionGroups.find((g) => g.sessionId === 'w50_mon').items[0];
    const friSp = prevRev.sessionGroups.find((g) => g.sessionId === 'w50_fri').items[0];
    assert.equal(monSp.baseSource.isFallback, true);
    assert.equal(monSp.baseSource.sourceLabel, 'KW 48');
    assert.equal(monSp.status, 'up'); // 10×9,8 → 10×10,9
    assert.equal(friSp.baseSource.sourceLabel, 'KW 48');
    assert.equal(friSp.status, 'down'); // 12×10,10 → 12×9,9

    // 2. Ø 4 Wo.: KW 47 & KW 49 ohne Push verwässern Mo-Push nicht (nur KW 46 & KW 48 = 2 aktive Wochen)
    const avgRev = computeWeekReview({ sessions, exercises: INITIAL_EXERCISES, machines: INITIAL_MACHINES, splits: INITIAL_SPLITS, today, compareMode: 'avg4' });
    const monAvg = avgRev.sessionGroups.find((g) => g.sessionId === 'w50_mon').items[0];
    assert.equal(monAvg.baseSource.sampleWeeks, 2);
    assert.equal(monAvg.status, 'up');

    // 3. KW wählen: strikt KW 16 vs KW 50 (kein Rückfall für Schulterdrücken)
    const weeks = listAvailableWeeks(sessions, today);
    const kw16 = weeks.find((w) => w.week === 16);
    assert.ok(kw16);
    const kwRev = computeWeekReview({
      sessions, exercises: INITIAL_EXERCISES, machines: INITIAL_MACHINES, splits: INITIAL_SPLITS,
      today, compareMode: 'week', compareMonday: kw16.monday
    });
    assert.equal(kwRev.compareWeekNum, 16);
    const tueKw16 = kwRev.sessionGroups.find((g) => g.sessionId === 'w50_tue').items[0];
    const monKw16 = kwRev.sessionGroups.find((g) => g.sessionId === 'w50_mon').items[0];
    assert.equal(tueKw16.status, 'up');
    assert.equal(tueKw16.badge, '+2 Pin');
    assert.equal(monKw16.status, 'no_baseline');
    assert.equal(monKw16.badge, 'Nicht in KW 16');
  });

  test('Leere Woche liefert sauberen Leerzustand ohne NaN', () => {
    const rev = computeWeekReview({
      sessions: [],
      exercises: INITIAL_EXERCISES,
      machines: INITIAL_MACHINES,
      splits: INITIAL_SPLITS,
      today: '2026-12-11'
    });
    assert.equal(rev.totals.workouts, 0);
    assert.equal(rev.totals.compKgDelta, 0);
    assert.equal(rev.totals.compKgPct, null);
    assert.equal(rev.muscleRows.length, 0);
  });
});

describe('Körpergewicht-Übungen (Basis, Prozent, Kleidung & Gürtel)', () => {
  test('DEFAULT-Konstanten und calcBodyweightBase rechnen Basis inklusive Kleidung, optionalem Gürtel und variablem Anteil', () => {
    assert.equal(DEFAULT_BW_PCT, 100);
    assert.equal(DEFAULT_BW_CLOTHING_KG, 1.5);
    assert.equal(BW_BELT_KG, 1);

    // 80 kg, 100 %, Standard-Kleidung (1,5 kg), ohne Gürtel -> 81,5 kg
    const baseStd = calcBodyweightBase(80, { enabled: true, pct: 100, clothingKg: 1.5, belt: false });
    assert.equal(baseStd.hasBodyKg, true);
    assert.equal(baseStd.gearKg, 1.5);
    assert.equal(baseStd.rawTotalKg, 81.5);
    assert.equal(baseStd.baseKg, 81.5);

    // 80 kg, 100 %, mit Gürtel (+1 kg) -> 82,5 kg
    const baseBelt = calcBodyweightBase(80, { enabled: true, pct: 100, clothingKg: 1.5, belt: true });
    assert.equal(baseBelt.gearKg, 2.5);
    assert.equal(baseBelt.rawTotalKg, 82.5);
    assert.equal(baseBelt.baseKg, 82.5);

    // Push-Ups mit variabler Prozentangabe (z. B. 65 % oder 68,5 % mit individueller Kleidung)
    const push65 = calcBodyweightBase(80, { enabled: true, pct: 65, clothingKg: 1.5, belt: false });
    assert.equal(push65.rawTotalKg, 81.5);
    assert.equal(push65.baseKg, 53);

    const pushCustom = calcBodyweightBase(80, { enabled: true, pct: 68.5, clothingKg: 0.7, belt: false });
    assert.equal(pushCustom.rawTotalKg, 80.7);
    assert.equal(pushCustom.baseKg, 55.3);

    // Ohne hinterlegtes Körpergewicht kein falscher Basiswert
    const missing = calcBodyweightBase(null, { enabled: true, pct: 100, clothingKg: 1.5, belt: false });
    assert.equal(missing.enabled, true);
    assert.equal(missing.hasBodyKg, false);
    assert.equal(missing.baseKg, null);
  });

  test('calcBodyweightTotal addiert Zusatzgewicht, lässt 0 und Entlastung zu und verhindert negative Lasten', () => {
    assert.equal(calcBodyweightTotal(81.5, 10), 91.5);
    assert.equal(calcBodyweightTotal(81.5, 0), 81.5);
    assert.equal(calcBodyweightTotal(81.5, -15), 66.5);
    assert.equal(calcBodyweightTotal(50, -80), 0);
  });

  test('resolveBwConfig vererbt Übungs-Einstellungen, erlaubt Geräte-Überschreibungen und schaltet bei Pin aus', () => {
    const exOn = { id: 'e1', bodyweight: true, bwPct: 100, bwClothingKg: 1.5, bwBelt: false };
    const exOff = { id: 'e2' };

    const machInherit = { id: 'm1', exerciseId: 'e1', unit: 'kg' };
    const machOff = { id: 'm2', exerciseId: 'e1', unit: 'kg', bodyweight: false };
    const machCustom = { id: 'm3', exerciseId: 'e2', unit: 'kg', bodyweight: true, bwPct: 65, bwClothingKg: 1, bwBelt: false };
    const machPin = { id: 'm4', exerciseId: 'e1', unit: 'pin', bodyweight: true };

    const r1 = resolveBwConfig(exOn, machInherit);
    assert.equal(r1.enabled, true);
    assert.equal(r1.source, 'exercise');
    assert.equal(r1.pct, 100);

    const r2 = resolveBwConfig(exOn, machOff);
    assert.equal(r2.enabled, false);
    assert.equal(r2.source, 'machine');

    const r3 = resolveBwConfig(exOff, machCustom);
    assert.equal(r3.enabled, true);
    assert.equal(r3.source, 'machine');
    assert.equal(r3.pct, 65);
    assert.equal(r3.clothingKg, 1);

    const r4 = resolveBwConfig(exOn, machPin);
    assert.equal(r4.enabled, false);
    assert.equal(r4.source, 'pin');

    assert.deepEqual(readBwFields({ bodyweight: true, bwPct: '65', bwClothingKg: '1,5', bwBelt: true }), {
      enabled: true, pct: 65, clothingKg: 1.5, belt: true
    });
  });
});

describe('Sekundäre Muskelgruppen (0,5× Fractional Sets)', () => {
  test('computeMuscleHeatmap berechnet 0,5× Sätze, direkte/indirekte Trennung & Sub-Regionen', () => {
    const exercises = [
      { id: 'ex_incline', name: 'Schrägbankdrücken', category: 'Brust', secondaryCategories: ['Schultern', 'Trizeps'] },
      { id: 'ex_pull', name: 'Klimmzüge', category: 'Rücken', secondaryCategories: ['Schultern', 'Bizeps'] },
      { id: 'ex_hip', name: 'Hip Thrust', category: 'Po', secondaryCategories: ['Beine'] }
    ];
    const sessions = [{
      id: 's1', date: '2026-12-10', isRestDay: false,
      entries: [
        { exerciseId: 'ex_incline', sets: [{ weight: 60, reps: 10, type: 'normal' }, { weight: 60, reps: 10, type: 'normal' }, { weight: 60, reps: 10, type: 'normal' }] },
        { exerciseId: 'ex_pull', sets: [{ weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }] },
        { exerciseId: 'ex_hip', sets: [{ weight: 100, reps: 12, type: 'normal' }] }
      ]
    }];

    const hm = computeMuscleHeatmap({ sessions, exercises, machines: [], volumeTargets: {}, today: '2026-12-11', range: 'week' });

    assert.equal(hm.muscles.Brust.sets, 3);
    assert.equal(hm.muscles.Brust.directSets, 3);
    assert.equal(hm.muscles.Brust.indirectSets, 0);

    // Schultern: 3*0,5 (Brust->shoulders_front) + 2*0,5 (Rücken->shoulders_back) = 2,5
    assert.equal(hm.muscles.Schultern.sets, 2.5);
    assert.equal(hm.muscles.Schultern.directSets, 0);
    assert.equal(hm.muscles.Schultern.indirectSets, 2.5);
    assert.equal(hm.subSets.shoulders_front, 1.5);
    assert.equal(hm.subSets.shoulders_back, 1);

    assert.equal(hm.muscles.Trizeps.sets, 1.5);
    assert.equal(hm.muscles.Trizeps.topExercises[0].name, 'Schrägbankdrücken');
    assert.equal(hm.muscles.Trizeps.topExercises[0].indirect, 1.5);

    assert.equal(hm.muscles.Bizeps.sets, 1);
    assert.equal(hm.muscles.Po.sets, 1);
    assert.equal(hm.muscles.Beine.sets, 0.5);
    assert.equal(hm.subSets.legs_back, 0.5);
  });

  test('computeWeekReview und buildRecapData zählen 0,5× pro Sekundärmuskel ohne Gesamt-Sätze aufzublähen', () => {
    const exercises = [
      { id: 'ex_bench', name: 'Bankdrücken', category: 'Brust', secondaryCategories: ['Trizeps', 'Schultern'] }
    ];
    const curSess = {
      id: 'cur1', date: '2026-12-10', splitId: 'push', splitName: 'Push', isRestDay: false,
      entries: [{ exerciseId: 'ex_bench', sets: [{ weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }, { weight: 80, reps: 8, type: 'normal' }] }]
    };
    const prevSess = {
      id: 'prev1', date: '2026-12-03', splitId: 'push', splitName: 'Push', isRestDay: false,
      entries: [{ exerciseId: 'ex_bench', sets: [{ weight: 75, reps: 8, type: 'normal' }, { weight: 75, reps: 8, type: 'normal' }] }]
    };

    const rev = computeWeekReview({
      sessions: [curSess, prevSess],
      exercises,
      machines: [],
      splits: [{ id: 'push', name: 'Push', isRest: false, items: [{ exerciseId: 'ex_bench' }] }],
      today: '2026-12-11',
      compareMode: 'prev'
    });
    assert.equal(rev.totals.totalWeekSets, 3);
    const tri = rev.muscleRows.find((r) => r.id === 'Trizeps');
    assert.equal(tri.curSets, 1.5);
    assert.equal(tri.baseSets, 1);
    assert.equal(tri.delta, 0.5);

    const recap = buildRecapData({ session: curSess, sessions: [curSess], exercises, machines: [] });
    assert.equal(recap.sets, 3);
    assert.deepEqual(recap.muscles, [
      { name: 'Brust', sets: 3 },
      { name: 'Trizeps', sets: 1.5 },
      { name: 'Schultern', sets: 1.5 }
    ]);
  });
});
