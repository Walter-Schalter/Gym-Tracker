/* ==========================================================================
   TRAININGS-FORMELN (rein rechnerisch, ohne DOM)
   ========================================================================== */

import { CATEGORIES, MAX_TIMER_SEC } from './constants.js';
import { addDays, dayIndex, mondayOf, pad2 } from './utils.js';

export const isRealSet = (s) => Number(s.reps) > 0;
export const realSets = (entry) => entry.sets.filter(isRealSet);
export const isWorkingSet = (s) => s.type !== 'warmup' && Number(s.reps) > 0;
export const isWorkoutSession = (sess) => Boolean(sess && !sess.isRestDay && Array.isArray(sess.entries) && sess.entries.length > 0);
export const unitLabel = (unit) => (unit === 'pin' ? 'Pin' : 'kg');

export function effectiveReps(reps, partials = 0) {
  const r = Number(reps) || 0;
  const p = Number(partials) || 0;
  if (r <= 0) return 0;
  return r + p * 0.5;
}

/** Geschätztes 1RM: bis 10 Wdh. Brzycki, darüber Epley (bei 10 identisch). */
export function calcE1RM(weight, reps, partials = 0) {
  const w = Number(weight) || 0;
  const effR = effectiveReps(reps, partials);
  if (w <= 0 || effR <= 0) return 0;
  if (effR === 1) return w;
  if (effR <= 10) return w * (36 / (37 - effR));
  return w * (1 + effR / 30);
}

export function calcSetVolume(set) {
  const w = Number(set.weight) || 0;
  let vol = w * effectiveReps(set.reps, set.partials);
  if (set.type === 'dropset' && Array.isArray(set.drops)) {
    for (const d of set.drops) {
      const dw = Number(d.weight) || 0;
      const dr = Number(d.reps) || 0;
      if (dw > 0 && dr > 0) vol += dw * dr;
    }
  }
  return vol;
}

export function capForgottenTimer(d) {
  if (!d || !d.timerStartedAt) return false;
  const base = Number(d.timerElapsed) || 0;
  const running = Math.max(0, Math.floor((Date.now() - d.timerStartedAt) / 1000));
  if (base + running <= MAX_TIMER_SEC) return false;
  d.timerElapsed = Math.max(base, MAX_TIMER_SEC);
  delete d.timerStartedAt;
  return true;
}

export function fmtTimer(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(r)}` : `${pad2(m)}:${pad2(r)}`;
}

export function fmtDurationShort(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (!s) return '';
  if (s < 60) return `${s} Sek.`;
  const totalMin = Math.round(s / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m > 0 ? `${h} Std. ${m} Min.` : `${h} Std.`;
  return `${totalMin} Min.`;
}

export function fmtDurationText(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 60) return `${s} Sek.`;
  return `${fmtDurationShort(s)} (${fmtTimer(s)})`;
}

export const SPLIT_SEPARATOR = /\s[–—-]\s/;

export function shortSplitName(name) {
  const parts = String(name || '').split(SPLIT_SEPARATOR);
  const short = parts.length > 1 ? parts.slice(1).join(' – ').trim() : '';
  return (short || String(name || 'Training')).replace(/\s*\(Abgehakt\)\s*$/i, '');
}

/* ---------- PR-Erkennung, Symmetrie & Konsistenz-Telemetrie ---------------- */

/** Ermittelt historische Bestwerte (e1RM, Maximalgewicht, Satzvolumen) einer Übung an einem Gerät. */
export function exerciseRecords(sessions, exerciseId, machineId, excludeSessionId = null) {
  let bestE1rm = 0;
  let bestWeight = 0;
  let bestSetVolume = 0;
  let bestDate = null;
  let count = 0;

  for (const sess of sessions || []) {
    if (!isWorkoutSession(sess)) continue;
    if (excludeSessionId && sess.id === excludeSessionId) continue;
    for (const entry of sess.entries) {
      if (entry.exerciseId !== exerciseId || entry.machineId !== machineId) continue;
      let hadWork = false;
      for (const s of entry.sets || []) {
        if (!isWorkingSet(s)) continue;
        const w = Number(s.weight) || 0;
        if (w <= 0) continue;
        hadWork = true;
        const e1 = calcE1RM(w, s.reps, s.partials);
        const vol = calcSetVolume(s);
        if (e1 > bestE1rm) { bestE1rm = e1; bestDate = sess.date; }
        if (w > bestWeight) bestWeight = w;
        if (vol > bestSetVolume) bestSetVolume = vol;
      }
      if (hadWork) count++;
    }
  }
  return { bestE1rm, bestWeight, bestSetVolume, bestDate, count };
}

/** Prüft, ob ein einzelner Satz einen historischen Bestwert schlägt (setzt vorhandene Historie voraus). */
export function detectSetPR({ sessions, exerciseId, machineId, set, excludeSessionId = null }) {
  if (!set || !isWorkingSet(set)) return { isPR: false };
  const w = Number(set.weight) || 0;
  const r = Number(set.reps) || 0;
  if (w <= 0 || r <= 0) return { isPR: false };

  const rec = exerciseRecords(sessions, exerciseId, machineId, excludeSessionId);
  if (!rec.count) return { isPR: false, firstBaseline: true };

  const e1rm = calcE1RM(w, r, set.partials);
  const isE1rmPR = e1rm > rec.bestE1rm + 0.15;
  const isWeightPR = w > rec.bestWeight + 0.01;
  if (!isE1rmPR && !isWeightPR) {
    return { isPR: false, e1rm, prevBestE1rm: rec.bestE1rm, prevBestWeight: rec.bestWeight };
  }

  return {
    isPR: true,
    isE1rmPR,
    isWeightPR,
    e1rm: Math.round(e1rm * 10) / 10,
    prevBestE1rm: Math.round(rec.bestE1rm * 10) / 10,
    deltaE1rm: Math.round((e1rm - rec.bestE1rm) * 10) / 10,
    weight: w,
    prevBestWeight: rec.bestWeight
  };
}

/** Alle PRs einer gespeicherten Einheit im Vergleich zu allen zeitlich früheren Einheiten. */
export function sessionPRs(sessions, targetSession) {
  if (!targetSession || !isWorkoutSession(targetSession)) return [];
  const prior = (sessions || []).filter((s) =>
    s && s.id !== targetSession.id && isWorkoutSession(s) && s.date <= targetSession.date
  );
  const prs = [];
  for (const entry of targetSession.entries || []) {
    const rec = exerciseRecords(prior, entry.exerciseId, entry.machineId, targetSession.id);
    if (!rec.count) continue;
    let bestInEntryE1 = 0;
    let bestInEntrySet = null;
    for (const s of entry.sets || []) {
      if (!isWorkingSet(s)) continue;
      const e1 = calcE1RM(s.weight, s.reps, s.partials);
      if (e1 > bestInEntryE1) { bestInEntryE1 = e1; bestInEntrySet = s; }
    }
    if (bestInEntrySet && bestInEntryE1 > rec.bestE1rm + 0.15) {
      prs.push({
        exerciseId: entry.exerciseId,
        machineId: entry.machineId,
        weight: bestInEntrySet.weight,
        reps: bestInEntrySet.reps,
        e1rm: Math.round(bestInEntryE1 * 10) / 10,
        deltaE1rm: Math.round((bestInEntryE1 - rec.bestE1rm) * 10) / 10
      });
    }
  }
  return prs;
}

const PUSH_CATS = new Set(['Brust', 'Schultern', 'Trizeps']);
const PULL_CATS = new Set(['Rücken', 'Bizeps']);
const UPPER_CATS = new Set(['Brust', 'Rücken', 'Schultern', 'Bizeps', 'Trizeps', 'Bauch']);
const LOWER_CATS = new Set(['Beine', 'Po']);

/** Analysiert Muskelgruppen-Symmetrie (Push/Pull & Ober-/Unterkörper) der letzten N Tage. */
export function calcMuscleSymmetry(sessions, exercises, today, days = 28) {
  const from = addDays(today, -(days - 1));
  const exMap = new Map((exercises || []).map((e) => [e.id, e]));
  const counts = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));

  for (const sess of sessions || []) {
    if (!isWorkoutSession(sess) || sess.date < from || sess.date > today) continue;
    for (const e of sess.entries) {
      const cat = exMap.get(e.exerciseId)?.category || 'Sonstiges';
      const workSets = (e.sets || []).filter(isWorkingSet).length;
      if (workSets > 0) counts[cat] = (counts[cat] || 0) + workSets;
    }
  }

  let push = 0;
  let pull = 0;
  let upper = 0;
  let lower = 0;
  for (const [cat, n] of Object.entries(counts)) {
    if (PUSH_CATS.has(cat)) push += n;
    if (PULL_CATS.has(cat)) pull += n;
    if (UPPER_CATS.has(cat)) upper += n;
    if (LOWER_CATS.has(cat)) lower += n;
  }

  const ppTotal = push + pull;
  const ulTotal = upper + lower;
  const pushShare = ppTotal ? Math.round((push / ppTotal) * 100) : 50;
  const upperShare = ulTotal ? Math.round((upper / ulTotal) * 100) : 50;

  let pushPullStatus = 'Zu wenig Daten';
  if (ppTotal >= 6) {
    const ratio = pull > 0 ? push / pull : 9;
    if (ratio >= 0.8 && ratio <= 1.35) pushPullStatus = 'Ausgewogen';
    else if (ratio > 1.35) pushPullStatus = 'Push-lastig';
    else pushPullStatus = 'Pull-lastig';
  }

  let upperLowerStatus = 'Zu wenig Daten';
  if (ulTotal >= 6) {
    const ratio = lower > 0 ? upper / lower : 9;
    if (ratio >= 1.2 && ratio <= 2.4) upperLowerStatus = 'Ausgewogen';
    else if (ratio > 2.4) upperLowerStatus = 'Oberkörper-lastig';
    else upperLowerStatus = 'Unterkörper-lastig';
  }

  return {
    days,
    counts,
    push,
    pull,
    pushShare,
    pullShare: 100 - pushShare,
    pushPullStatus,
    upper,
    lower,
    upperShare,
    lowerShare: 100 - upperShare,
    upperLowerStatus
  };
}

/** Konsistenz-Telemetrie: 12-Wochen-Aktivität, Wochen-Streak & 28-Tage-Tonnage-Trend. */
export function calcConsistencyTelemetry(sessions, machines, today, weeks = 12) {
  const curMonday = mondayOf(today);
  const startMonday = addDays(curMonday, -(weeks - 1) * 7);
  const machMap = new Map((machines || []).map((m) => [m.id, m]));

  const weekCounts = Array.from({ length: weeks }, (_, idx) => {
    const mon = addDays(startMonday, idx * 7);
    return { monday: mon, workouts: 0, sets: 0, label: idx === weeks - 1 ? 'Akt.' : `${weeks - 1 - idx}W` };
  });

  const d28Start = addDays(today, -27);
  const d56Start = addDays(today, -55);
  const d29End = addDays(today, -28);

  let workouts28 = 0;
  let prevWorkouts28 = 0;
  let tonnage28Kg = 0;
  let prevTonnage28Kg = 0;

  for (const sess of sessions || []) {
    if (!isWorkoutSession(sess) || sess.date > today) continue;
    const mon = mondayOf(sess.date);
    const wIdx = Math.round((dayIndex(mon) - dayIndex(startMonday)) / 7);
    let sessSets = 0;
    let sessKg = 0;
    for (const e of sess.entries) {
      const m = machMap.get(e.machineId);
      const unit = (m && m.unit) || e.unit || 'kg';
      for (const s of e.sets || []) {
        if (!isWorkingSet(s)) continue;
        sessSets++;
        if (unit === 'kg') sessKg += calcSetVolume(s);
      }
    }
    if (wIdx >= 0 && wIdx < weeks) {
      weekCounts[wIdx].workouts++;
      weekCounts[wIdx].sets += sessSets;
    }
    if (sess.date >= d28Start) {
      workouts28++;
      tonnage28Kg += sessKg;
    } else if (sess.date >= d56Start && sess.date <= d29End) {
      prevWorkouts28++;
      prevTonnage28Kg += sessKg;
    }
  }

  let currentStreakWeeks = 0;
  const startCheck = weekCounts[weeks - 1].workouts > 0 ? weeks - 1 : weeks - 2;
  for (let i = startCheck; i >= 0; i--) {
    if (weekCounts[i].workouts > 0) currentStreakWeeks++;
    else break;
  }

  let bestStreakWeeks = 0;
  let run = 0;
  for (const w of weekCounts) {
    if (w.workouts > 0) { run++; if (run > bestStreakWeeks) bestStreakWeeks = run; }
    else run = 0;
  }

  const maxWeekWorkouts = Math.max(1, ...weekCounts.map((w) => w.workouts));
  const tonnageDeltaPct = prevTonnage28Kg > 100
    ? Math.round(((tonnage28Kg - prevTonnage28Kg) / prevTonnage28Kg) * 100)
    : null;

  return {
    currentStreakWeeks,
    bestStreakWeeks,
    workouts28,
    prevWorkouts28,
    tonnage28Kg: Math.round(tonnage28Kg),
    prevTonnage28Kg: Math.round(prevTonnage28Kg),
    tonnageDeltaPct,
    maxWeekWorkouts,
    weekGrid: weekCounts
  };
}
