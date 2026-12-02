/**
 * IRONLOG 4.0 – Modul- & Feature-Tests (ESM nativ in Node)
 * Prüft: Service-Worker-Vollständigkeit, Kein-Satzpausen-Timer-Regel, Scheibenrechner,
 * Progression & PR-Engine, Muskel-Heatmap, Recap-Daten, Mahlzeiten-Vorlagen & Makro-Matcher.
 */
process.env.TZ = 'Europe/Berlin';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_BUILD, APP_VERSION, INITIAL_EXERCISES, INITIAL_MACHINES } from '../js/constants.js';
import { calcPlates, renderBarbellSvg, DEFAULT_PLATES } from '../js/plates.js';
import {
  calcProgressionHint,
  detectSetPR,
  sessionPRs,
  calcMuscleSymmetry,
  calcConsistencyTelemetry
} from '../js/progression.js';
import { computeMuscleHeatmap, renderHeatmapSvg, inferSubRegion } from '../js/heatmap.js';
import { buildRecapData } from '../js/recap.js';
import { normMealTemplate, normTemplateList, templateTotals, matchRemainingMacros } from '../js/macro-matcher.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('PWA Offline & Architektur-Integrität', () => {
  test('Alle CSS- und JS-Module in index.html & js/ stehen in sw.js ASSETS', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    const sw = readFileSync(join(root, 'sw.js'), 'utf8');
    const cssRefs = [...html.matchAll(/href="\.\/(css\/[^"]+)"/g)].map((m) => m[1]);
    const jsFiles = readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`);

    assert.ok(cssRefs.length >= 4);
    assert.ok(jsFiles.length >= 10);

    for (const rel of [...cssRefs, ...jsFiles]) {
      assert.equal(existsSync(join(root, rel)), true, `Datei existiert: ${rel}`);
      assert.ok(sw.includes(`'${rel}'`), `sw.js ASSETS enthält ${rel}`);
    }
    assert.ok(sw.includes(`const BUILD = '${APP_BUILD}'`));
    assert.ok(html.includes(`<meta name="ironlog-build" content="${APP_BUILD}">`));
    assert.equal(APP_VERSION, '4.0.0');
  });

  test('Leitplanke: Kein Satzpausen- / Rest-Timer eingebaut', () => {
    const jsDir = join(root, 'js');
    for (const file of readdirSync(jsDir)) {
      const src = readFileSync(join(jsDir, file), 'utf8').toLowerCase();
      assert.equal(/satzpause|rest.?timer|resttimer|pausentimer/.test(src), false, `${file} enthält keinen Satzpausen-Timer`);
    }
  });
});

describe('Scheibenrechner (Plate Calculator)', () => {
  test('100 kg auf 20 kg Stange ergibt 25 + 15 kg (bzw. 2 × 20 kg ohne 25er)', () => {
    const res = calcPlates(100, 20, DEFAULT_PLATES);
    assert.equal(res.achievedKg, 100);
    assert.equal(res.exact, true);
    assert.deepEqual(res.plates, [{ kg: 25, count: 1 }, { kg: 15, count: 1 }]);

    const no25 = calcPlates(100, 20, [20, 15, 10, 5, 2.5, 1.25]);
    assert.deepEqual(no25.plates, [{ kg: 20, count: 2 }]);
  });

  test('87,5 kg auf 20 kg Stange ergibt 25 + 5 + 2,5 + 1,25 kg pro Seite', () => {
    const res = calcPlates(87.5, 20, DEFAULT_PLATES);
    assert.equal(res.achievedKg, 87.5);
    assert.equal(res.exact, true);
    assert.deepEqual(res.plates, [
      { kg: 25, count: 1 },
      { kg: 5, count: 1 },
      { kg: 2.5, count: 1 },
      { kg: 1.25, count: 1 }
    ]);
  });

  test('Plate-Loaded Maschine (0 kg Stange) und unmögliche Zwischenwerte', () => {
    const machineRes = calcPlates(90, 0, DEFAULT_PLATES);
    assert.equal(machineRes.achievedKg, 90);
    assert.deepEqual(machineRes.plates, [{ kg: 25, count: 1 }, { kg: 20, count: 1 }]);

    const odd = calcPlates(61, 20, [20, 10, 5]);
    assert.equal(odd.exact, false);
    assert.equal(odd.achievedKg, 60);
    assert.equal(odd.remainderKg, 1);
  });

  test('Unterhalb des Stangengewichts wird keine negative Scheibe erzeugt & SVG rendert', () => {
    const low = calcPlates(15, 20, DEFAULT_PLATES);
    assert.equal(low.achievedKg, 20);
    assert.deepEqual(low.plates, []);
    const svg = renderBarbellSvg(calcPlates(100, 20, DEFAULT_PLATES));
    assert.match(svg, /^<svg class="barbell-svg"/);
    assert.match(svg, /20/);
  });
});

describe('Progression, PR-Erkennung, Symmetrie & Konsistenz', () => {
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

  test('Progressions-Hinweis schlägt konkrete kleinste Überlastung vor', () => {
    const hint = calcProgressionHint({
      sessions: sampleSessions,
      exerciseId: 'ex_chest_press',
      machineId: 'm_cp_2',
      unit: 'kg',
      lastSets: sampleSessions[0].entries[0].sets
    });
    assert.ok(hint);
    assert.equal(hint.baseWeight, 80);
    assert.equal(hint.baseReps, 8);
    assert.match(hint.headline, /\+2,5 kg.*oder \+1 Wdh\./);

    const pinHint = calcProgressionHint({
      sessions: sampleSessions,
      exerciseId: 'ex_lat_pulldown',
      machineId: 'm_lp_1',
      unit: 'pin',
      lastSets: sampleSessions[1].entries[0].sets
    });
    assert.ok(pinHint);
    assert.match(pinHint.headline, /\+1 Pin/);
  });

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
    assert.equal(cons.tonnage28Kg, 1280); // 2 * 80 * 8 = 1280 kg (Pin zählt nicht als kg-Tonnage)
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
