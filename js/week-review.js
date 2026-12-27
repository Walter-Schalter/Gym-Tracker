/* ==========================================================================
   WOCHENSTAND & WOCHENVERGLEICH (rein rechnerisch, ohne DOM & ohne e1RM)
   Vergleicht Trainingseinheiten, Übungen (Gewicht, Wdh., Volumen) und
   Muskelvolumen zwischen einer gewählten Woche und Vorwoche / Ø 4 Wo. / KW X.
   ========================================================================== */

import { CATEGORIES, DEFAULT_VOLUME_TARGETS, WEEKDAYS_SHORT } from './constants.js';
import { addDays, fmtNum, fmtWeekRange, isoWeek, isValidIso, mondayOf, parseIso, weekdayOf } from './utils.js';
import { calcSetVolume, effectiveReps, isBwTotalSet, isWorkingSet, isWorkoutSession, shortSplitName, splitWeekdays } from './workout-math.js';

/** ISO-Wochenjahr anhand des Donnerstags einer Woche (Mo + 3 Tage). */
export function isoWeekYear(mondayIso) {
  return parseIso(addDays(mondayIso, 3)).getFullYear();
}

/** Alle Kalenderwochen mit Trainingseinheiten (plus laufende Woche), neueste zuerst. */
export function listAvailableWeeks(sessions, today) {
  const curMon = mondayOf(today);
  const counts = new Map();
  counts.set(curMon, 0);

  for (const sess of sessions || []) {
    if (!isWorkoutSession(sess) || !isValidIso(sess.date)) continue;
    const mon = mondayOf(sess.date);
    counts.set(mon, (counts.get(mon) || 0) + 1);
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([monday, workouts]) => ({
      monday,
      sunday: addDays(monday, 6),
      week: isoWeek(monday),
      year: isoWeekYear(monday),
      range: fmtWeekRange(monday),
      workouts,
      isCurrent: monday === curMon
    }));
}

/** Fasst alle Arbeitssätze einer Übung in einer Einheit anhand realer Messwerte zusammen. */
export function summarizeExerciseSets(sets) {
  const working = (sets || []).filter(isWorkingSet);
  if (!working.length) return null;

  let maxWeight = 0;
  let topSet = working[0];
  let totalEffReps = 0;
  let totalVolume = 0;

  for (const s of working) {
    const w = Number(s.weight) || 0;
    const eff = effectiveReps(s.reps, s.partials);
    if (w > maxWeight) maxWeight = w;
    const topW = Number(topSet.weight) || 0;
    const topEff = effectiveReps(topSet.reps, topSet.partials);
    if (w > topW || (w === topW && eff > topEff)) topSet = s;
    totalEffReps += eff;
    totalVolume += calcSetVolume(s);
  }

  const topWeight = Number(topSet.weight) || 0;
  const topReps = Number(topSet.reps) || 0;
  const topPartials = Number(topSet.partials) || 0;
  const setCount = working.length;
  // Körpergewicht-Gesamtlast ('total'), nur eingegebenes Gewicht ('plain') oder beides gemischt ('mixed')
  const bwCount = working.filter(isBwTotalSet).length;
  const bwKind = bwCount === 0 ? 'plain' : bwCount === setCount ? 'total' : 'mixed';

  return {
    sets: working,
    setCount,
    bwKind,
    maxWeight: Math.round(maxWeight * 100) / 100,
    topWeight: Math.round(topWeight * 100) / 100,
    topReps,
    topPartials,
    topEffReps: effectiveReps(topReps, topPartials),
    topSet,
    topLabel: `${fmtNum(topWeight)} × ${fmtNum(topReps)}${topPartials > 0 ? ` +${topPartials}` : ''}`,
    totalEffReps: Math.round(totalEffReps * 10) / 10,
    totalVolume: Math.round(totalVolume * 10) / 10,
    avgSetVolume: Math.round((totalVolume / setCount) * 10) / 10
  };
}

function fmtRepDelta(sign, diff) {
  if (Math.abs(diff - 0.5) < 0.08) return `${sign}1 Part.`;
  return `${sign}${fmtNum(diff, 1)} Wdh.`;
}

/**
 * Vergleicht aktuelle Leistung mit einer Referenz ohne e1RM:
 * Gewicht > Wiederholungen/Partials > Volumen (gesamt & pro Satz).
 */
export function compareExercisePerf(cur, base, unit = 'kg') {
  const wEps = unit === 'pin' ? 0.05 : 0.2;
  const wDigits = unit === 'pin' ? 1 : 2;
  const uLabel = unit === 'pin' ? 'Pin' : 'kg';

  const wDiff = cur.maxWeight - base.maxWeight;
  const topRepDiff = cur.topEffReps - base.topEffReps;
  const totRepDiff = cur.totalEffReps - base.totalEffReps;
  const volDiff = cur.totalVolume - base.totalVolume;
  const volPct = base.totalVolume > 0 ? (volDiff / base.totalVolume) * 100 : (cur.totalVolume > 0 ? 100 : 0);
  const avgVolPct = base.avgSetVolume > 0 ? ((cur.avgSetVolume - base.avgSetVolume) / base.avgSetVolume) * 100 : (cur.avgSetVolume > 0 ? 100 : 0);
  const setDiff = cur.setCount - base.setCount;
  const isBodyweight = base.maxWeight === 0 && cur.maxWeight === 0;

  let status = 'same';
  let kind = 'same';
  let badge = 'Stabil';

  if (wDiff > wEps) {
    // Gewicht erhöht: normaler Wiederholungsrückgang beim Gewichtssprung (z. B. 80×10 → 85×8) ist Fortschritt
    if (cur.topEffReps >= Math.max(3, base.topEffReps * 0.5) || avgVolPct >= -25) {
      status = 'up';
      kind = 'weight_up';
      badge = `+${fmtNum(wDiff, wDigits)} ${uLabel}`;
    } else {
      status = 'down';
      kind = 'volume_down';
      const pctDrop = Math.round(Math.abs(volPct < 0 ? volPct : avgVolPct));
      badge = `−${fmtNum(pctDrop, 0)} % Vol.`;
    }
  } else if (Math.abs(wDiff) <= wEps) {
    if ((totRepDiff >= 0.49 && volPct >= 1.5) || (topRepDiff >= 0.49 && avgVolPct >= 1.5) || (isBodyweight && totRepDiff >= 0.49)) {
      if (setDiff >= 0.49 && Math.abs(topRepDiff) < 0.49 && avgVolPct < 1.5) {
        status = 'up';
        kind = 'volume_up';
        badge = volPct >= 1
          ? `+${fmtNum(Math.round(volPct), 0)} % Vol.`
          : `+${fmtNum(setDiff, 1)} ${Math.abs(setDiff - 1) < 0.1 ? 'Satz' : 'Sätze'}`;
      } else {
        const shownRep = (Math.abs(topRepDiff) >= 0.49 && Math.abs(totRepDiff) < 0.49) ? topRepDiff : totRepDiff;
        status = 'up';
        kind = 'reps_up';
        badge = fmtRepDelta('+', shownRep);
      }
    } else if (volPct >= 2.5 || avgVolPct >= 2.5) {
      status = 'up';
      kind = 'volume_up';
      badge = `+${fmtNum(Math.round(Math.max(volPct, avgVolPct)), 0)} % Vol.`;
    } else if ((totRepDiff <= -0.49 && volPct <= -1.5) || (topRepDiff <= -0.49 && avgVolPct <= -1.5) || volPct <= -2.5 || avgVolPct <= -2.5 || (isBodyweight && totRepDiff <= -0.49)) {
      if (setDiff <= -0.49 && Math.abs(avgVolPct) < 2.5 && volPct <= -2.5) {
        status = 'down';
        kind = 'volume_down';
        badge = `−${fmtNum(Math.round(Math.abs(volPct)), 0)} % Vol.`;
      } else if (totRepDiff <= -0.49) {
        status = 'down';
        kind = 'reps_down';
        badge = fmtRepDelta('−', Math.abs(totRepDiff));
      } else {
        status = 'down';
        kind = 'volume_down';
        badge = `−${fmtNum(Math.round(Math.abs(volPct <= -2.5 ? volPct : avgVolPct)), 0)} % Vol.`;
      }
    }
  } else {
    // Weniger Gewicht: nur dann besser, wenn das Volumen massiv gestiegen ist
    if (volPct >= 8 && avgVolPct >= 5) {
      status = 'up';
      kind = 'volume_up';
      badge = `+${fmtNum(Math.round(volPct), 0)} % Vol.`;
    } else if (Math.abs(volPct) < 3 && avgVolPct >= -2) {
      status = 'same';
      kind = 'same';
      badge = 'Stabil';
    } else {
      status = 'down';
      kind = 'weight_down';
      badge = `−${fmtNum(Math.abs(wDiff), wDigits)} ${uLabel}`;
    }
  }

  return {
    status,
    kind,
    badge,
    wDiff: Math.round(wDiff * 100) / 100,
    topRepDiff: Math.round(topRepDiff * 10) / 10,
    totRepDiff: Math.round(totRepDiff * 10) / 10,
    volDiff: Math.round(volDiff),
    volPct: Math.round(volPct * 10) / 10,
    avgVolPct: Math.round(avgVolPct * 10) / 10,
    setDiff: Math.round(setDiff * 10) / 10
  };
}

function mergeSessionExercises(sess) {
  const map = new Map();
  for (const entry of sess.entries || []) {
    const key = `${entry.exerciseId}|${entry.machineId}`;
    if (!map.has(key)) {
      map.set(key, {
        exerciseId: entry.exerciseId,
        machineId: entry.machineId,
        entry,
        sets: []
      });
    }
    for (const s of entry.sets || []) map.get(key).sets.push(s);
  }
  const out = [];
  for (const item of map.values()) {
    const summary = summarizeExerciseSets(item.sets);
    if (summary) out.push({ ...item, summary });
  }
  return out;
}

function findSessionEntrySummary(sess, exerciseId, machineId) {
  if (!sess) return null;
  const sets = [];
  for (const entry of sess.entries || []) {
    if (entry.exerciseId === exerciseId && entry.machineId === machineId) {
      for (const s of entry.sets || []) sets.push(s);
    }
  }
  return summarizeExerciseSets(sets);
}

function averageSummaries(summaries, unit) {
  const n = summaries.length;
  if (!n) return null;
  const avg = (fn) => summaries.reduce((a, x) => a + fn(x), 0) / n;
  const maxWeight = Math.round(avg((x) => x.maxWeight) * 100) / 100;
  const topWeight = Math.round(avg((x) => x.topWeight) * 100) / 100;
  const topEffReps = Math.round(avg((x) => x.topEffReps) * 10) / 10;
  const totalEffReps = Math.round(avg((x) => x.totalEffReps) * 10) / 10;
  const totalVolume = Math.round(avg((x) => x.totalVolume) * 10) / 10;
  const setCount = Math.round(avg((x) => x.setCount) * 10) / 10;
  const avgSetVolume = setCount > 0 ? Math.round((totalVolume / setCount) * 10) / 10 : 0;
  const wDigits = unit === 'pin' ? 1 : 2;
  const bwKind = summaries.every((x) => x.bwKind === summaries[0].bwKind) ? summaries[0].bwKind : 'mixed';
  return {
    sets: [],
    setCount,
    bwKind,
    maxWeight,
    topWeight,
    topReps: topEffReps,
    topPartials: 0,
    topEffReps,
    topSet: null,
    topLabel: `Ø ${fmtNum(topWeight, wDigits)} × ${fmtNum(topEffReps, 1)}`,
    totalEffReps,
    totalVolume,
    avgSetVolume
  };
}

function buildPlanStatus({ splits, weekWorkouts, weekSkips, targetMonday, targetSunday, today }) {
  const curMon = mondayOf(today);
  const isCurrentWeek = targetMonday === curMon;
  const isFutureWeek = targetMonday > curMon;
  const todayWd = weekdayOf(today);
  const plannedSplits = (splits || []).filter((sp) => !sp.isRest && Array.isArray(sp.items) && sp.items.length > 0);
  const normName = (s) => shortSplitName(s).toLowerCase().trim();

  const claimedIds = new Set();
  const sessionMeta = new Map();
  const planItems = [];
  const pendingCategories = new Set();

  // Durchgang 1: exakter Treffer über splitId; Durchgang 2: Name als Rückfall
  const matchMap = new Map();
  for (const sp of plannedSplits) {
    const exact = weekWorkouts.filter((w) => w.splitId === sp.id && !claimedIds.has(w.id));
    if (exact.length) {
      exact.forEach((w) => claimedIds.add(w.id));
      matchMap.set(sp.id, exact);
    }
  }
  for (const sp of plannedSplits) {
    if (matchMap.has(sp.id)) continue;
    const spName = normName(sp.name);
    const byName = weekWorkouts.filter((w) => !claimedIds.has(w.id) && normName(w.splitName) === spName);
    if (byName.length) {
      byName.forEach((w) => claimedIds.add(w.id));
      matchMap.set(sp.id, byName);
    }
  }

  for (const sp of plannedSplits) {
    const wds = Array.from(splitWeekdays(sp)).sort((a, b) => a - b);
    const plannedWd = wds.length ? wds[0] : null;
    const plannedWdLabel = plannedWd ? WEEKDAYS_SHORT[plannedWd - 1] : '';
    const matched = matchMap.get(sp.id) || [];
    const label = shortSplitName(sp.name);

    if (matched.length) {
      const first = matched[0];
      const actualWd = weekdayOf(first.date);
      const actualWdLabel = WEEKDAYS_SHORT[actualWd - 1];
      const onPlannedDay = !wds.length || matched.some((w) => wds.includes(weekdayOf(w.date)));
      if (onPlannedDay) {
        planItems.push({
          splitId: sp.id,
          name: label,
          plannedWdLabel,
          actualWdLabel,
          status: 'done',
          note: actualWdLabel,
          date: first.date
        });
        matched.forEach((w) => sessionMeta.set(w.id, { status: 'done', catchupLabel: '' }));
      } else {
        const direction = plannedWd && actualWd < plannedWd ? 'vorgezogen' : 'nachgeholt';
        const note = `${actualWdLabel} ${direction}`;
        const catchupLabel = plannedWdLabel ? `${actualWdLabel} ${direction} (Plan: ${plannedWdLabel})` : note;
        planItems.push({
          splitId: sp.id,
          name: label,
          plannedWdLabel,
          actualWdLabel,
          status: 'catchup',
          note,
          date: first.date
        });
        matched.forEach((w) => sessionMeta.set(w.id, { status: 'catchup', catchupLabel }));
      }
      continue;
    }

    // Nicht trainiert: Skip oder Krank prüfen
    const skip = weekSkips.find((sk) => sk.splitId === sp.id || (wds.length && wds.includes(weekdayOf(sk.date))));
    if (skip) {
      planItems.push({
        splitId: sp.id,
        name: label,
        plannedWdLabel,
        actualWdLabel: WEEKDAYS_SHORT[weekdayOf(skip.date) - 1],
        status: skip.skipKind === 'sick' ? 'sick' : 'skip',
        note: skip.skipKind === 'sick' ? 'Krank' : 'Geskippt',
        date: skip.date
      });
      continue;
    }

    // Noch offen / nachholbar / ausgefallen
    let status = 'pending';
    let note = plannedWdLabel || 'Offen';
    if (isFutureWeek || (isCurrentWeek && (!plannedWd || plannedWd >= todayWd))) {
      status = 'pending';
      note = plannedWdLabel || 'Offen';
    } else if (isCurrentWeek && plannedWd < todayWd) {
      status = 'open_catchup';
      note = 'Nachholbar';
    } else {
      status = 'missed';
      note = plannedWdLabel ? `${plannedWdLabel} offen` : 'Offen';
    }

    planItems.push({
      splitId: sp.id,
      name: label,
      plannedWdLabel,
      actualWdLabel: '',
      status,
      note,
      date: null
    });
    if (status === 'pending' || status === 'open_catchup') {
      for (const it of sp.items || []) pendingCategories.add(it.exerciseId);
    }
  }

  // Zusätzliche Einheiten außerhalb der geplanten Splits
  for (const w of weekWorkouts) {
    if (claimedIds.has(w.id)) continue;
    const wdLabel = WEEKDAYS_SHORT[weekdayOf(w.date) - 1];
    planItems.push({
      splitId: w.splitId || w.id,
      name: shortSplitName(w.splitName),
      plannedWdLabel: '',
      actualWdLabel: wdLabel,
      status: 'extra',
      note: `${wdLabel} Extra`,
      date: w.date
    });
    sessionMeta.set(w.id, { status: 'extra', catchupLabel: 'Zusatz-Einheit' });
  }

  return { planItems, sessionMeta, pendingExerciseIds: pendingCategories, plannedCount: plannedSplits.length };
}

/**
 * Vollständige Wochen-Auswertung für Statistik › Fortschritt › Wochenstand.
 */
export function computeWeekReview({
  sessions = [],
  exercises = [],
  machines = [],
  splits = [],
  volumeTargets = DEFAULT_VOLUME_TARGETS,
  today,
  weekMonday = null,
  compareMode = 'prev',
  compareMonday = null
}) {
  const curMon = mondayOf(today);
  const targetMonday = weekMonday && isValidIso(weekMonday) ? mondayOf(weekMonday) : curMon;
  const targetSunday = addDays(targetMonday, 6);
  const targetWeek = isoWeek(targetMonday);
  const targetYear = isoWeekYear(targetMonday);
  const targetRange = fmtWeekRange(targetMonday);

  const availableWeeks = listAvailableWeeks(sessions, today);
  const mode = compareMode === 'avg4' || compareMode === 'week' ? compareMode : 'prev';

  let effectiveCompareMonday = addDays(targetMonday, -7);
  if (mode === 'week') {
    if (compareMonday && isValidIso(compareMonday) && mondayOf(compareMonday) !== targetMonday) {
      effectiveCompareMonday = mondayOf(compareMonday);
    } else {
      const cand = availableWeeks.find((w) => w.monday !== targetMonday && w.workouts > 0)
        || availableWeeks.find((w) => w.monday !== targetMonday);
      effectiveCompareMonday = cand ? cand.monday : addDays(targetMonday, -7);
    }
  }
  const effectiveCompareSunday = addDays(effectiveCompareMonday, 6);
  const compareWeekNum = isoWeek(effectiveCompareMonday);
  const compareYear = isoWeekYear(effectiveCompareMonday);
  const compareLabel = mode === 'avg4'
    ? 'Ø 4 Wo.'
    : mode === 'week'
      ? `KW ${compareWeekNum}`
      : 'Vorwoche';

  const exMap = new Map((exercises || []).map((e) => [e.id, e]));
  const machMap = new Map((machines || []).map((m) => [m.id, m]));
  const catOf = (exId) => (exMap.get(exId) && exMap.get(exId).category) || 'Sonstiges';

  const allWorkoutsAsc = (sessions || [])
    .filter(isWorkoutSession)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || (a.timestamp || 0) - (b.timestamp || 0));

  const weekWorkouts = allWorkoutsAsc.filter((s) => s.date >= targetMonday && s.date <= targetSunday);
  const weekSkips = (sessions || []).filter((s) => s && s.isRestDay && s.skipKind && s.date >= targetMonday && s.date <= targetSunday);

  const plan = buildPlanStatus({ splits, weekWorkouts, weekSkips, targetMonday, targetSunday, today });
  const pendingCategories = new Set();
  for (const exId of plan.pendingExerciseIds) pendingCategories.add(catOf(exId));

  // Bestimme alle (exerciseId|machineId) Bestwerte zeitlich VOR der Ziel-Einheit (reine Gewichtsprüfung, kein e1RM)
  // bwTotal: nur Sätze derselben Art (Körpergewicht-Gesamtlast bzw. ohne) zählen
  const findPriorBestWeight = (sess, exerciseId, machineId, bwTotal = null) => {
    let best = 0;
    let count = 0;
    const sts = sess.timestamp || 0;
    for (const s of allWorkoutsAsc) {
      if (s.id === sess.id) continue;
      if (s.date > sess.date || (s.date === sess.date && (s.timestamp || 0) >= sts)) continue;
      for (const e of s.entries || []) {
        if (e.exerciseId !== exerciseId || e.machineId !== machineId) continue;
        let hasWork = false;
        for (const st of e.sets || []) {
          if (!isWorkingSet(st)) continue;
          if (bwTotal !== null && isBwTotalSet(st) !== bwTotal) continue;
          const w = Number(st.weight) || 0;
          if (w > 0) {
            hasWork = true;
            if (w > best) best = w;
          }
        }
        if (hasWork) count++;
      }
    }
    return { best, count };
  };

  // Referenzsuche für eine Übung in der Ziel-Einheit
  const lookupBaseline = (sess, exerciseId, machineId, unit) => {
    const splitId = sess.splitId || '';

    if (mode === 'week') {
      const inChosen = allWorkoutsAsc.filter((s) => s.date >= effectiveCompareMonday && s.date <= effectiveCompareSunday);
      let chosen = (splitId ? inChosen.filter((s) => s.splitId === splitId) : []).reverse().find((s) => findSessionEntrySummary(s, exerciseId, machineId));
      if (!chosen) chosen = inChosen.slice().reverse().find((s) => findSessionEntrySummary(s, exerciseId, machineId));
      if (!chosen) {
        return { summary: null, sourceKind: 'missing', sourceLabel: `Nicht in KW ${compareWeekNum}`, isFallback: false };
      }
      return {
        summary: findSessionEntrySummary(chosen, exerciseId, machineId),
        sourceKind: 'week',
        sourceLabel: `KW ${compareWeekNum}`,
        sourceDate: chosen.date,
        isFallback: false
      };
    }

    if (mode === 'avg4') {
      const from4 = addDays(targetMonday, -28);
      const to4 = addDays(targetMonday, -1);
      const in4 = allWorkoutsAsc.filter((s) => s.date >= from4 && s.date <= to4);
      const withEx = in4
        .map((s) => ({ s, sum: findSessionEntrySummary(s, exerciseId, machineId) }))
        .filter((x) => x.sum);
      if (!withEx.length) {
        return { summary: null, sourceKind: 'new', sourceLabel: 'Neu', isFallback: false };
      }
      const sameSplit = splitId ? withEx.filter((x) => x.s.splitId === splitId) : [];
      const chosenList = sameSplit.length ? sameSplit : withEx;

      // Nach Woche gruppieren, damit mehrere Einheiten in einer Woche nicht doppelt zählen
      const byWeek = new Map();
      for (const item of chosenList) {
        const mon = mondayOf(item.s.date);
        if (!byWeek.has(mon)) byWeek.set(mon, []);
        byWeek.get(mon).push(item.sum);
      }
      const weeklySummaries = Array.from(byWeek.values()).map((list) => (list.length === 1 ? list[0] : averageSummaries(list, unit)));
      const avgSum = weeklySummaries.length === 1 ? weeklySummaries[0] : averageSummaries(weeklySummaries, unit);
      const wkCount = weeklySummaries.length;
      return {
        summary: avgSum,
        sourceKind: 'avg4',
        sourceLabel: `Ø ${wkCount} ${wkCount === 1 ? 'Woche' : 'Wochen'}`,
        sampleWeeks: wkCount,
        isFallback: false
      };
    }

    // Modus 'prev': zuerst Vorwoche (vorzugsweise gleicher Split), sonst letzter gleicher Split davor, sonst beliebiger Vorwert davor
    const prevMon = addDays(targetMonday, -7);
    const prevSun = addDays(targetMonday, -1);
    const inPrev = allWorkoutsAsc.filter((s) => s.date >= prevMon && s.date <= prevSun);

    if (splitId) {
      const samePrev = inPrev.slice().reverse().find((s) => s.splitId === splitId && findSessionEntrySummary(s, exerciseId, machineId));
      if (samePrev) {
        return {
          summary: findSessionEntrySummary(samePrev, exerciseId, machineId),
          sourceKind: 'prev',
          sourceLabel: `KW ${isoWeek(prevMon)}`,
          sourceDate: samePrev.date,
          isFallback: false
        };
      }
    }

    const beforeTarget = allWorkoutsAsc.filter((s) => s.date < targetMonday);
    if (splitId) {
      const priorSame = beforeTarget.slice().reverse().find((s) => s.splitId === splitId && findSessionEntrySummary(s, exerciseId, machineId));
      if (priorSame) {
        const mon = mondayOf(priorSame.date);
        const isPrevWk = mon === prevMon;
        return {
          summary: findSessionEntrySummary(priorSame, exerciseId, machineId),
          sourceKind: 'prev',
          sourceLabel: `KW ${isoWeek(mon)}`,
          sourceDate: priorSame.date,
          isFallback: !isPrevWk
        };
      }
    }

    const anyPrev = inPrev.slice().reverse().find((s) => findSessionEntrySummary(s, exerciseId, machineId));
    if (anyPrev) {
      return {
        summary: findSessionEntrySummary(anyPrev, exerciseId, machineId),
        sourceKind: 'prev',
        sourceLabel: `KW ${isoWeek(prevMon)}`,
        sourceDate: anyPrev.date,
        isFallback: false
      };
    }

    const anyPrior = beforeTarget.slice().reverse().find((s) => findSessionEntrySummary(s, exerciseId, machineId));
    if (anyPrior) {
      const mon = mondayOf(anyPrior.date);
      return {
        summary: findSessionEntrySummary(anyPrior, exerciseId, machineId),
        sourceKind: 'prev',
        sourceLabel: `KW ${isoWeek(mon)}`,
        sourceDate: anyPrior.date,
        isFallback: true
      };
    }

    return { summary: null, sourceKind: 'new', sourceLabel: 'Neu', isFallback: false };
  };

  let upCount = 0;
  let sameCount = 0;
  let downCount = 0;
  let newCount = 0;
  let noBaselineCount = 0;
  let heavierCount = 0;
  let lighterCount = 0;
  let weightPrCount = 0;

  let totalWeekSets = 0;
  let totalWeekKg = 0;
  let totalDurationSec = 0;

  let compKgCur = 0;
  let compKgBase = 0;
  let compPinCur = 0;
  let compPinBase = 0;
  let compSetsCur = 0;
  let compSetsBase = 0;

  const sessionGroups = [];

  for (const sess of weekWorkouts) {
    const merged = mergeSessionExercises(sess);
    if (!merged.length) continue;
    totalDurationSec += Number(sess.duration) || 0;
    const meta = plan.sessionMeta.get(sess.id) || { status: 'done', catchupLabel: '' };
    const items = [];

    for (const item of merged) {
      const ex = exMap.get(item.exerciseId);
      const mach = machMap.get(item.machineId);
      const unit = mach ? (mach.unit === 'pin' ? 'pin' : 'kg') : (item.entry.unit === 'pin' ? 'pin' : 'kg');
      const exName = (ex && ex.name) || item.entry.exerciseName || 'Übung';
      const machName = (mach && mach.name) || item.entry.machineName || 'Gerät';
      const cur = item.summary;
      const wEps = unit === 'pin' ? 0.05 : 0.2;

      totalWeekSets += cur.setCount;
      if (unit === 'kg') totalWeekKg += cur.totalVolume;

      const priorBest = cur.bwKind === 'mixed' ? { best: 0, count: 0 } : findPriorBestWeight(sess, item.exerciseId, item.machineId, cur.bwKind === 'total');
      const isWeightPR = priorBest.count > 0 && cur.maxWeight > priorBest.best + wEps;
      if (isWeightPR) weightPrCount++;

      let base = lookupBaseline(sess, item.exerciseId, item.machineId, unit);
      // Alte Sätze (nur Zusatzgewicht) und neue mit Körpergewicht-Gesamtlast nicht direkt vergleichen: neue Basis
      if (base.summary && (base.summary.bwKind !== cur.bwKind || cur.bwKind === 'mixed')) {
        base = { summary: null, sourceKind: 'new', sourceLabel: 'Neu', isFallback: false };
      }
      let cmp = null;
      let status = 'new';
      let badge = base.sourceKind === 'missing' ? base.sourceLabel : 'Neu';

      if (base.summary) {
        cmp = compareExercisePerf(cur, base.summary, unit);
        status = cmp.status;
        badge = cmp.badge;
        if (status === 'up') upCount++;
        else if (status === 'same') sameCount++;
        else if (status === 'down') downCount++;

        if (cmp.kind === 'weight_up') heavierCount++;
        if (cmp.kind === 'weight_down') lighterCount++;

        compSetsCur += cur.setCount;
        compSetsBase += base.summary.setCount;
        if (unit === 'kg') {
          compKgCur += cur.totalVolume;
          compKgBase += base.summary.totalVolume;
        } else {
          compPinCur += cur.totalVolume;
          compPinBase += base.summary.totalVolume;
        }
      } else if (base.sourceKind === 'missing') {
        status = 'no_baseline';
        noBaselineCount++;
      } else {
        status = 'new';
        newCount++;
      }

      items.push({
        key: `${sess.id}_${item.exerciseId}_${item.machineId}`,
        sessionId: sess.id,
        date: sess.date,
        exerciseId: item.exerciseId,
        machineId: item.machineId,
        exerciseName: exName,
        machineName: machName,
        category: catOf(item.exerciseId),
        unit,
        cur,
        base: base.summary,
        baseSource: base,
        cmp,
        status,
        badge,
        isWeightPR
      });
    }

    if (items.length) {
      sessionGroups.push({
        sessionId: sess.id,
        date: sess.date,
        wdLabel: WEEKDAYS_SHORT[weekdayOf(sess.date) - 1],
        splitId: sess.splitId,
        splitName: shortSplitName(sess.splitName),
        status: meta.status,
        catchupLabel: meta.catchupLabel,
        items
      });
    }
  }

  const addEntryMuscleSets = (map, entry) => {
    const n = (entry.sets || []).filter(isWorkingSet).length;
    if (!n) return;
    const ex = exMap.get(entry.exerciseId);
    const cat = (ex && ex.category) || 'Sonstiges';
    map[cat] = (map[cat] || 0) + n;
    if (ex && Array.isArray(ex.secondaryCategories)) {
      for (const sec of ex.secondaryCategories) {
        if (sec && sec !== cat && sec in map) map[sec] += n * 0.5;
      }
    }
  };

  // Muskelgruppen-Volumen im Vergleich
  const curMuscleSets = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
  for (const sess of weekWorkouts) {
    for (const e of sess.entries || []) addEntryMuscleSets(curMuscleSets, e);
  }
  for (const k of Object.keys(curMuscleSets)) {
    curMuscleSets[k] = Math.round(curMuscleSets[k] * 10) / 10;
  }

  const baseMuscleSets = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
  if (mode === 'avg4') {
    const from4 = addDays(targetMonday, -28);
    const to4 = addDays(targetMonday, -1);
    const activeWeeks = new Set();
    for (const sess of allWorkoutsAsc) {
      if (sess.date < from4 || sess.date > to4) continue;
      activeWeeks.add(mondayOf(sess.date));
      for (const e of sess.entries || []) addEntryMuscleSets(baseMuscleSets, e);
    }
    const div = Math.max(1, activeWeeks.size);
    for (const k of Object.keys(baseMuscleSets)) {
      baseMuscleSets[k] = Math.round((baseMuscleSets[k] / div) * 10) / 10;
    }
  } else {
    const bFrom = mode === 'week' ? effectiveCompareMonday : addDays(targetMonday, -7);
    const bTo = mode === 'week' ? effectiveCompareSunday : addDays(targetMonday, -1);
    for (const sess of allWorkoutsAsc) {
      if (sess.date < bFrom || sess.date > bTo) continue;
      for (const e of sess.entries || []) addEntryMuscleSets(baseMuscleSets, e);
    }
    for (const k of Object.keys(baseMuscleSets)) {
      baseMuscleSets[k] = Math.round(baseMuscleSets[k] * 10) / 10;
    }
  }

  const muscleRows = CATEGORIES
    .map((c) => {
      const curSets = curMuscleSets[c.id] || 0;
      const baseSets = baseMuscleSets[c.id] || 0;
      const delta = Math.round((curSets - baseSets) * 10) / 10;
      const targetVal = Number(volumeTargets && volumeTargets[c.id]);
      const target = Number.isFinite(targetVal) && targetVal >= 0 ? targetVal : c.defaultTarget;
      return {
        id: c.id,
        name: c.name,
        curSets,
        baseSets,
        delta,
        target,
        pending: pendingCategories.has(c.id)
      };
    })
    .filter((r) => r.curSets > 0 || r.baseSets > 0)
    .sort((a, b) => b.curSets - a.curSets || b.baseSets - a.baseSets);

  const maxMuscleSets = Math.max(1, ...muscleRows.map((r) => Math.max(r.curSets, r.baseSets)));

  const comparedCount = upCount + sameCount + downCount;
  const compKgDelta = Math.round(compKgCur - compKgBase);
  const compKgPct = compKgBase > 0 ? Math.round(((compKgCur - compKgBase) / compKgBase) * 1000) / 10 : null;
  const compPinDelta = Math.round(compPinCur - compPinBase);
  const compPinPct = compPinBase > 0 ? Math.round(((compPinCur - compPinBase) / compPinBase) * 1000) / 10 : null;
  const compSetsDelta = Math.round((compSetsCur - compSetsBase) * 10) / 10;

  const donePlanCount = plan.planItems.filter((p) => p.status === 'done' || p.status === 'catchup').length;
  const openPlanCount = plan.planItems.filter((p) => p.status === 'pending' || p.status === 'open_catchup').length;
  const catchupItems = plan.planItems.filter((p) => p.status === 'catchup');
  const isPartial = targetMonday === curMon && openPlanCount > 0;

  // Klartext-Fazit
  let headline = 'Noch keine Einheiten in dieser Woche';
  let subline = 'Sobald du eine Einheit abschließt, siehst du hier deinen Vergleich.';
  if (sessionGroups.length > 0) {
    if (comparedCount === 0) {
      headline = mode === 'week' ? `Keine gemeinsamen Übungen mit KW ${compareWeekNum}` : 'Erste Vergleichsbasis aufgebaut';
      subline = `${sessionGroups.length} ${sessionGroups.length === 1 ? 'Einheit' : 'Einheiten'} · ${totalWeekSets} Arbeitssätze`;
    } else if (upCount > downCount && upCount >= comparedCount * 0.5) {
      headline = isPartial
        ? `Starker Zwischenstand – ${upCount} von ${comparedCount} Übungen gesteigert`
        : `Starke Woche – ${upCount} von ${comparedCount} Übungen gesteigert`;
      subline = [
        heavierCount > 0 ? `${heavierCount}× mehr Gewicht` : '',
        weightPrCount > 0 ? `${weightPrCount}× neue Bestlast` : '',
        isPartial && plan.plannedCount > 0 ? `${donePlanCount} von ${plan.plannedCount} Einheiten` : ''
      ].filter(Boolean).join(' · ') || `${sameCount} stabil · ${downCount} schwächer`;
    } else if (upCount >= downCount) {
      headline = isPartial
        ? `Solider Zwischenstand – ${upCount + sameCount} von ${comparedCount} Übungen stabil oder stärker`
        : `Solide Woche – ${upCount + sameCount} von ${comparedCount} Übungen gehalten oder gesteigert`;
      subline = `${upCount} stärker · ${sameCount} stabil · ${downCount} schwächer`;
    } else {
      headline = isPartial
        ? `Zäher Zwischenstand – ${downCount} von ${comparedCount} Übungen unter Vergleich`
        : `Härtere Woche – ${downCount} von ${comparedCount} Übungen unter Vergleich`;
      subline = `${upCount} stärker · ${sameCount} stabil · ${downCount} schwächer`;
    }
  }

  return {
    targetMonday,
    targetSunday,
    targetWeek,
    targetYear,
    targetRange,
    isCurrentWeek: targetMonday === curMon,
    mode,
    compareMode: mode,
    compareMonday: effectiveCompareMonday,
    compareWeekNum,
    compareYear,
    compareLabel,
    availableWeeks,
    isPartial,
    plan: {
      items: plan.planItems,
      plannedCount: plan.plannedCount,
      doneCount: donePlanCount,
      openCount: openPlanCount,
      catchupItems
    },
    totals: {
      workouts: sessionGroups.length,
      totalWeekSets,
      totalWeekKg: Math.round(totalWeekKg),
      totalDurationSec,
      comparedCount,
      upCount,
      sameCount,
      downCount,
      newCount,
      noBaselineCount,
      heavierCount,
      lighterCount,
      weightPrCount,
      compKgCur: Math.round(compKgCur),
      compKgBase: Math.round(compKgBase),
      compKgDelta,
      compKgPct,
      compPinCur: Math.round(compPinCur),
      compPinBase: Math.round(compPinBase),
      compPinDelta,
      compPinPct,
      compSetsCur: Math.round(compSetsCur * 10) / 10,
      compSetsBase: Math.round(compSetsBase * 10) / 10,
      compSetsDelta
    },
    headline,
    subline,
    muscleRows,
    maxMuscleSets,
    sessionGroups
  };
}
