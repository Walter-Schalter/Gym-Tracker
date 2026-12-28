/* ==========================================================================
   TRAININGS-FORMELN (rein rechnerisch, ohne DOM)
   ========================================================================== */

import { CATEGORIES, MAX_TIMER_SEC } from './constants.js';
import { addDays, clamp, dayIndex, mondayOf, pad2, parseNum } from './utils.js';

export const isRealSet = (s) => Number(s.reps) > 0;
export const realSets = (entry) => entry.sets.filter(isRealSet);
export const isWorkingSet = (s) => s.type !== 'warmup' && Number(s.reps) > 0;
export const isWorkoutSession = (sess) => Boolean(sess && !sess.isRestDay && Array.isArray(sess.entries) && sess.entries.length > 0);
export const unitLabel = (unit) => (unit === 'pin' ? 'Pin' : 'kg');

export const DEFAULT_BW_PCT = 100;
export const DEFAULT_BW_CLOTHING_KG = 1.5;
export const BW_BELT_KG = 1;

export function readBwFields(obj) {
  if (!obj || typeof obj !== 'object' || typeof obj.bodyweight !== 'boolean') return null;
  if (!obj.bodyweight) {
    return { enabled: false, pct: DEFAULT_BW_PCT, clothingKg: DEFAULT_BW_CLOTHING_KG, belt: false };
  }
  const rawPct = parseNum(obj.bwPct);
  const pct = rawPct !== null && Number.isFinite(rawPct) && rawPct > 0
    ? Math.round(clamp(rawPct, 1, 200) * 10) / 10
    : DEFAULT_BW_PCT;
  const rawCloth = parseNum(obj.bwClothingKg);
  const clothingKg = rawCloth !== null && Number.isFinite(rawCloth) && rawCloth >= 0
    ? Math.round(clamp(rawCloth, 0, 20) * 100) / 100
    : DEFAULT_BW_CLOTHING_KG;
  return { enabled: true, pct, clothingKg, belt: Boolean(obj.bwBelt) };
}

export function resolveBwConfig(ex, machine) {
  if (machine && machine.unit === 'pin') {
    return { enabled: false, pct: DEFAULT_BW_PCT, clothingKg: DEFAULT_BW_CLOTHING_KG, belt: false, source: 'pin' };
  }
  const mCfg = readBwFields(machine);
  if (mCfg) return { ...mCfg, source: 'machine' };
  const exCfg = readBwFields(ex);
  if (exCfg) return { ...exCfg, source: 'exercise' };
  return { enabled: false, pct: DEFAULT_BW_PCT, clothingKg: DEFAULT_BW_CLOTHING_KG, belt: false, source: 'none' };
}

export function calcBodyweightBase(bodyKg, cfg) {
  const rawPct = cfg ? parseNum(cfg.pct) : null;
  const pct = rawPct !== null && Number.isFinite(rawPct) && rawPct > 0
    ? Math.round(clamp(rawPct, 1, 200) * 10) / 10
    : DEFAULT_BW_PCT;
  const rawCloth = cfg ? parseNum(cfg.clothingKg) : null;
  const clothingKg = rawCloth !== null && Number.isFinite(rawCloth) && rawCloth >= 0
    ? Math.round(clamp(rawCloth, 0, 20) * 100) / 100
    : DEFAULT_BW_CLOTHING_KG;
  const belt = Boolean(cfg && cfg.belt);
  const beltKg = belt ? BW_BELT_KG : 0;
  const gearKg = Math.round((clothingKg + beltKg) * 100) / 100;
  const bw = bodyKg === null || bodyKg === undefined || bodyKg === '' ? NaN : Number(bodyKg);
  if (!cfg || !cfg.enabled || !Number.isFinite(bw) || bw <= 0) {
    return { enabled: Boolean(cfg && cfg.enabled), hasBodyKg: false, bodyKg: null, pct, clothingKg, belt, beltKg, gearKg, rawTotalKg: null, baseKg: null };
  }
  const rawTotalKg = Math.round((bw + gearKg) * 100) / 100;
  const baseKg = Math.round((rawTotalKg * (pct / 100)) * 10) / 10;
  return { enabled: true, hasBodyKg: true, bodyKg: bw, pct, clothingKg, belt, beltKg, gearKg, rawTotalKg, baseKg };
}

/**
 * Satz mit Körpergewicht-Gesamtlast (ab 4.6.0: weight = Basis + Zusatz, mit bwBase/bwExtra). Ältere Sätze derselben
 * Übung tragen nur das Zusatzgewicht in weight – beide Arten werden in Bestwerten und Vergleichen nie direkt verglichen.
 */
export function isBwTotalSet(s) {
  if (!s || s.bwBase === null || s.bwBase === undefined || s.bwBase === '') return false;
  const base = Number(s.bwBase);
  return Number.isFinite(base) && base > 0;
}

export function calcBodyweightTotal(baseKg, extraKg) {
  return Math.max(0, Math.round(((Number(baseKg) || 0) + (Number(extraKg) || 0)) * 100) / 100);
}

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

/** Danach ist es keine Pause zwischen zwei Sätzen mehr – die Anzeige verschwindet still. */
export const SINCE_SET_MAX_MS = 20 * 60 * 1000;

/** Zeitpunkt des letzten abgehakten Satzes (über alle Übungen), optional nur vor „before“. 0 = keiner. */
export function lastSetDoneAt(entries, before = Infinity) {
  let last = 0;
  for (const e of entries || []) {
    for (const s of e.sets || []) {
      if (s.completed && s.doneAt > last && s.doneAt < before) last = s.doneAt;
    }
  }
  return last;
}

/**
 * Bei welcher Übung die Zeit läuft (genau eine): die mit dem letzten Satz, solange sie offene Sätze hat, sonst die
 * gemerkte (keepId – so bleibt die Zeit beim Verschieben, wo sie ist), sonst die nächste offene in der Reihenfolge.
 */
export function sinceSetEntry(entries, keepId = '') {
  const list = entries || [];
  const last = lastSetDoneAt(list);
  if (!last) return null;
  const isOpen = (e) => (e.sets || []).some((s) => !s.completed);
  const at = list.findIndex((e) => (e.sets || []).some((s) => s.completed && s.doneAt === last));
  if (isOpen(list[at])) return list[at];
  const kept = keepId ? list.find((e) => e.entryId === keepId) : null;
  if (kept && isOpen(kept)) return kept;
  return list.slice(at + 1).find(isOpen) || list.slice(0, at).find(isOpen) || null;
}

/** Zeit seit dem letzten Satz als „1:32“; leer, wenn es nichts Sinnvolles zu zeigen gibt. */
export function fmtSinceSet(from, to = Date.now()) {
  const ms = to - from;
  if (!(from > 0) || !(ms >= 0) || ms >= SINCE_SET_MAX_MS) return '';
  return fmtTimer(ms / 1000).replace(/^0(?=\d:)/, '');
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

export const WEEKDAY_WORDS = [
  [1, ['montag', 'montags', 'monday'], ['mo', 'mon']],
  [2, ['dienstag', 'dienstags', 'tuesday'], ['di', 'tue']],
  [3, ['mittwoch', 'mittwochs', 'wednesday'], ['mi', 'wed']],
  [4, ['donnerstag', 'donnerstags', 'thursday'], ['do', 'thu']],
  [5, ['freitag', 'freitags', 'friday'], ['fr', 'fri']],
  [6, ['samstag', 'samstags', 'sonnabend', 'saturday'], ['sa', 'sat']],
  [7, ['sonntag', 'sonntags', 'sunday'], ['so', 'sun']]
];
export const WEEKDAY_CONNECTORS = new Set(['und', 'and', 'bis']);
const LEGACY_SPLIT_WEEKDAYS = {
  day_mon_push: [1], day_tue_pull: [2], day_wed_rest: [3],
  day_thu_legs: [4], day_fri_shoulders_arms: [5], day_weekend_rest: [6, 7]
};

export function weekdaysInName(name) {
  const found = new Set();
  const segments = String(name || '').toLowerCase().split(/\s[–—-]\s|[:|()\[\]]/);
  for (const seg of segments) {
    const tokens = seg.split(/[^a-zäöüß]+/).filter(Boolean);
    if (!tokens.length) continue;
    const abbrevDays = [];
    let onlyWeekdayTokens = true;
    for (const t of tokens) {
      const full = WEEKDAY_WORDS.find(([, names]) => names.includes(t));
      if (full) { found.add(full[0]); continue; }
      const abbr = WEEKDAY_WORDS.find(([, , abbrs]) => abbrs.includes(t));
      if (abbr) { abbrevDays.push(abbr[0]); continue; }
      if (!WEEKDAY_CONNECTORS.has(t)) onlyWeekdayTokens = false;
    }
    // Kürzel („Mo“, „Do“ …) zählen nur, wenn der Abschnitt ausschließlich aus
    // Wochentagen besteht – sonst würde „so“ in normalem Text falsch treffen.
    if (onlyWeekdayTokens) abbrevDays.forEach((d) => found.add(d));
  }
  return found;
}

export function splitWeekdays(split) {
  const fromName = weekdaysInName(split && split.name);
  if (fromName.size) return fromName;
  return new Set(LEGACY_SPLIT_WEEKDAYS[split && split.id] || []);
}

/* ---------- PR-Erkennung, Symmetrie & Konsistenz-Telemetrie ---------------- */

/**
 * Ermittelt historische Bestwerte (e1RM, Maximalgewicht, Satzvolumen) einer Übung an einem Gerät.
 * untilDate/untilTs: nur Einheiten bis zu diesem Tag (am selben Tag: nur vorher gespeicherte) – beim Bearbeiten
 * oder Nachtragen zählen spätere Einheiten nicht mit.
 * bwTotal: true = nur Sätze mit Körpergewicht-Gesamtlast, false = nur Sätze ohne, null = alle (wie bisher).
 */
export function exerciseRecords(sessions, exerciseId, machineId, excludeSessionId = null, untilDate = null, untilTs = null, bwTotal = null) {
  let bestE1rm = 0;
  let bestWeight = 0;
  let bestSetVolume = 0;
  let bestDate = null;
  let count = 0;

  for (const sess of sessions || []) {
    if (!isWorkoutSession(sess)) continue;
    if (excludeSessionId && sess.id === excludeSessionId) continue;
    if (untilDate && sess.date > untilDate) continue;
    if (untilDate && untilTs !== null && sess.date === untilDate && (sess.timestamp || 0) > untilTs) continue;
    for (const entry of sess.entries) {
      if (entry.exerciseId !== exerciseId || entry.machineId !== machineId) continue;
      let hadWork = false;
      for (const s of entry.sets || []) {
        if (!isWorkingSet(s)) continue;
        if (bwTotal !== null && isBwTotalSet(s) !== bwTotal) continue;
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

/**
 * e1RM-Bestwert erst ab einem spürbaren Abstand (Rundungsrauschen): 0,15 kg – bei kleinen Lasten 0,5 %, damit dort
 * eine Wiederholung mehr zählt (z. B. 4 kg × 13 nach 4 kg × 12).
 */
export const e1rmBeats = (e1, best) => e1 > best + Math.min(0.15, Math.max(0, best) * 0.005) + 1e-9;

/**
 * Prüft, ob ein einzelner Satz einen historischen Bestwert schlägt (setzt vorhandene Historie voraus).
 * Die Werte im laufenden Training stehen als Text da („62,5“) und werden wie Zahlen gelesen.
 * earlierSets: heute schon abgehakte Sätze derselben Übung – dieselbe Leistung zählt nur einmal als Bestwert.
 */
export function detectSetPR({ sessions, exerciseId, machineId, set, excludeSessionId = null, untilDate = null, untilTs = null, earlierSets = [] }) {
  const num = (v) => parseNum(v) || 0;
  if (!set || set.type === 'warmup') return { isPR: false };
  const w = num(set.weight);
  const r = num(set.reps);
  if (w <= 0 || r <= 0) return { isPR: false };

  // Gesamtlast-Sätze nur mit Gesamtlast-Sätzen vergleichen, alte Zusatzgewicht-Sätze nur mit alten
  const bwTotal = isBwTotalSet(set);
  const rec = exerciseRecords(sessions, exerciseId, machineId, excludeSessionId, untilDate, untilTs, bwTotal);
  if (!rec.count) return { isPR: false, firstBaseline: true };

  let bestE1rm = rec.bestE1rm;
  let bestWeight = rec.bestWeight;
  for (const s of earlierSets || []) {
    if (!s || s === set || !s.completed || s.type === 'warmup') continue;
    if (isBwTotalSet(s) !== bwTotal) continue;
    const sw = num(s.weight);
    const sr = num(s.reps);
    if (sw <= 0 || sr <= 0) continue;
    bestE1rm = Math.max(bestE1rm, calcE1RM(sw, sr, s.partials));
    bestWeight = Math.max(bestWeight, sw);
  }

  const e1rm = calcE1RM(w, r, set.partials);
  const isE1rmPR = e1rmBeats(e1rm, bestE1rm);
  const isWeightPR = w > bestWeight + 0.01;
  if (!isE1rmPR && !isWeightPR) {
    return { isPR: false, e1rm, prevBestE1rm: bestE1rm, prevBestWeight: bestWeight };
  }

  return {
    isPR: true,
    isE1rmPR,
    isWeightPR,
    e1rm: Math.round(e1rm * 10) / 10,
    prevBestE1rm: Math.round(bestE1rm * 10) / 10,
    deltaE1rm: Math.round((e1rm - bestE1rm) * 10) / 10,
    weight: w,
    reps: r,
    prevBestWeight: bestWeight
  };
}

/**
 * Alle PRs einer gespeicherten Einheit im Vergleich zu allen zeitlich früheren Einheiten (früheres Datum oder am selben
 * Tag vorher gespeichert) – je Übung und Gerät höchstens einer, auch wenn die Übung zweimal in der Einheit steht:
 * zuerst das e1RM (bester Satz), sonst eine neue Höchstlast. So zeigt der Recap dieselben Bestwerte wie die Marken am Satz.
 */
export function sessionPRs(sessions, targetSession) {
  if (!targetSession || !isWorkoutSession(targetSession)) return [];
  const tts = targetSession.timestamp || 0;
  const prior = (sessions || []).filter((s) =>
    s && s.id !== targetSession.id && isWorkoutSession(s)
    && (s.date < targetSession.date || (s.date === targetSession.date && (s.timestamp || 0) <= tts))
  );
  const groups = new Map();
  for (const entry of targetSession.entries || []) {
    const key = `${entry.exerciseId}|${entry.machineId}`;
    if (!groups.has(key)) groups.set(key, { exerciseId: entry.exerciseId, machineId: entry.machineId, sets: [] });
    for (const s of entry.sets || []) if (isWorkingSet(s) && Number(s.weight) > 0) groups.get(key).sets.push(s);
  }
  const r1 = (v) => Math.round(v * 10) / 10;
  const prs = [];
  for (const g of groups.values()) {
    // Gesamtlast-Sätze (Körpergewicht) und Sätze ohne werden getrennt mit ihrer eigenen Historie verglichen
    let e1rmPr = null;
    let weightPr = null;
    for (const bwTotal of [false, true]) {
      const sets = g.sets.filter((s) => isBwTotalSet(s) === bwTotal);
      if (!sets.length) continue;
      const rec = exerciseRecords(prior, g.exerciseId, g.machineId, targetSession.id, null, null, bwTotal);
      if (!rec.count) continue;
      let bestE1 = 0;
      let bestSet = null;
      let heavy = null;
      for (const s of sets) {
        const e1 = calcE1RM(s.weight, s.reps, s.partials);
        if (e1 > bestE1) { bestE1 = e1; bestSet = s; }
        if (!heavy || Number(s.weight) > Number(heavy.weight)) heavy = s;
      }
      if (bestSet && e1rmBeats(bestE1, rec.bestE1rm)) {
        if (!e1rmPr) e1rmPr = { kind: 'e1rm', exerciseId: g.exerciseId, machineId: g.machineId, weight: bestSet.weight, reps: bestSet.reps, e1rm: r1(bestE1), deltaE1rm: r1(bestE1 - rec.bestE1rm) };
      } else if (heavy && Number(heavy.weight) > rec.bestWeight + 0.01) {
        if (!weightPr) weightPr = { kind: 'weight', exerciseId: g.exerciseId, machineId: g.machineId, weight: heavy.weight, reps: heavy.reps, e1rm: r1(calcE1RM(heavy.weight, heavy.reps, heavy.partials)), deltaE1rm: 0, prevBestWeight: rec.bestWeight };
      }
    }
    if (e1rmPr || weightPr) prs.push(e1rmPr || weightPr);
  }
  return prs.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'e1rm' ? -1 : 1));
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
