/**
 * IRONLOG 4.0.1 – Modul- & Feature-Tests (ESM nativ in Node)
 * Prüft: Service-Worker-Vollständigkeit, Kein-Satzpausen-Timer-Regel,
 * Live-PR-Erkennung, Symmetrie & Konsistenz, Muskel-Heatmap, Recap-Daten,
 * Mahlzeiten-Vorlagen & Makro-Matcher.
 */
process.env.TZ = 'Europe/Berlin';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_BUILD, APP_VERSION, INITIAL_EXERCISES, INITIAL_MACHINES } from '../js/constants.js';
import {
  detectSetPR,
  sessionPRs,
  e1rmBeats,
  calcE1RM,
  calcMuscleSymmetry,
  calcConsistencyTelemetry
} from '../js/workout-math.js';
import { computeMuscleHeatmap, renderHeatmapSvg, inferSubRegion } from '../js/heatmap.js';
import { buildRecapData, recapAccent } from '../js/recap.js';
import { normTemplateList, templateTotals, matchRemainingMacros } from '../js/macro-matcher.js';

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
    assert.equal(APP_VERSION, '4.4.0');
    assert.equal(APP_BUILD, '4.4.0-pulse');
  });

  test('Leitplanke: Kein Satzpausen- / Rest-Timer eingebaut', () => {
    const jsDir = join(root, 'js');
    for (const file of readdirSync(jsDir)) {
      const src = readFileSync(join(jsDir, file), 'utf8').toLowerCase();
      assert.equal(/satzpause|rest.?timer|resttimer|pausentimer/.test(src), false, `${file} enthält keinen Satzpausen-Timer`);
    }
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

describe('Mahlzeiten-Vorlagen & Restbudget-Makro-Matcher', () => {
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

  test('Restbudget-Matcher liefert passende Einzel- und Kombi-Vorschläge', () => {
    const foods = [
      { id: 'f1', name: 'Magerquark', per100: { kcal: 67, protein: 12, carbs: 4, fat: 0.3 } },
      { id: 'f2', name: 'Haferflocken', per100: { kcal: 370, protein: 13.5, carbs: 58, fat: 7 } },
      { id: 'f3', name: 'Hähnchenbrust', per100: { kcal: 110, protein: 23, carbs: 0, fat: 1.5 } }
    ];
    const matches = matchRemainingMacros({ remainingKcal: 420, remainingProtein: 45, foods, maxResults: 5 });
    assert.ok(matches.length >= 2);
    assert.ok(matches.every((m) => m.kcal <= 420 * 1.12));
    assert.ok(matches.some((m) => m.kind === 'combo' || m.kind === 'single'));
    assert.deepEqual(matchRemainingMacros({ remainingKcal: 10, remainingProtein: 1, foods }), []);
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
