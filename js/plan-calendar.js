/* ==========================================================================
   PLAN UND KALENDER (rein rechnerisch, ohne DOM und ohne Speicher)
   Was war laut Plan an einem Tag dran, und was ist daraus geworden?
   Gerechnet wird immer mit dem heutigen Plan: Frühere Fassungen speichert die
   App nicht. Einträge aus dem Verlauf bleiben in jedem Fall, wie sie sind.
   ========================================================================== */

import { addDays, mondayOf, pad2, toIso, weekdayOf } from './utils.js';
import { isWorkoutSession, shortSplitName, splitWeekdays } from './workout-math.js';

/**
 * plannedOn(iso): Trainingstag, der laut Plan auf diesem Wochentag liegt, sonst null (Pause oder Plan ohne Wochentage).
 * slot(iso): Was wurde aus dem geplanten Training? null ohne Plan-Training, sonst { kind, split, log, by }.
 *   kind = done · madeup (an einem anderen Tag gemacht, by) · skip · sick · planned (heute/künftig) ·
 *   checked (ohne Sätze abgehakt) · fresh (vor der ersten Einheit nach diesem Plan) · open (verpasst)
 */
export function planCalendar({ splits, sessions, today, sessionsOn = null }) {
  const list = splits || [];
  const all = sessions || [];
  const ids = new Set(list.map((sp) => sp.id));
  let byDate = null;
  const on = sessionsOn || ((iso) => {
    if (!byDate) { byDate = new Map(); for (const s of all) byDate.set(s.date, [...(byDate.get(s.date) || []), s]); }
    return byDate.get(iso) || [];
  });
  const usable = (sp) => !sp.isRest && Array.isArray(sp.items) && sp.items.length > 0;
  /** Angelegt am: steht in der Kennung („day_mc1x2y3z_ab12c“). Tage aus dem Grundplan haben keine Zeit, sie gab es immer. */
  const madeOn = (sp) => { const t = /^day_([0-9a-z]{8})_/.exec(sp.id); return t ? toIso(new Date(parseInt(t[1], 36))) : ''; };
  const plain = (name) => shortSplitName(name).toLowerCase().trim();
  /** Gehört die Einheit zu diesem Plan-Tag? Der Name zählt nur, wenn es ihren Plan-Tag nicht mehr gibt. */
  const belongs = (s, split) => s.splitId === split.id || (!ids.has(s.splitId) && plain(s.splitName) === plain(split.name));
  const didIt = (iso, split) => on(iso).find((s) => isWorkoutSession(s) && belongs(s, split)) || null;

  const byWd = new Map();
  function plannedOn(iso) {
    const wd = weekdayOf(iso);
    if (!byWd.has(wd)) { const split = list.find((sp) => splitWeekdays(sp).has(wd)) || null; byWd.set(wd, split && !split.isRest ? split : null); }
    return byWd.get(wd);
  }

  /**
   * An welchem anderen Tag wurden die Plan-Tage dieses Trainings nachgeholt oder vorgezogen? Jede Einheit gilt nur für einen
   * Plan-Tag, höchstens sieben Tage entfernt. Zuerst zählt sie in der Woche, in der sie gemacht wurde: nachgeholt (das Älteste
   * zuerst), dann vorgezogen, sobald der eigene Plan-Tag ohne Training vorbei ist. Danach über die Wochengrenze nachgeholt.
   * Was übrig bleibt, war für den nächsten Plan-Tag vorgezogen, aber auch das erst, wenn der leer geblieben ist (ohne Skip und
   * Krank): Ein Extra am Samstag hakt sonst den Montag ab, bevor er da ist.
   */
  const madeMemo = new Map();
  function madeUp(split) {
    if (madeMemo.has(split.id)) return madeMemo.get(split.id);
    const out = new Map();
    madeMemo.set(split.id, out);
    const isPlanned = (d) => { const p = plannedOn(d); return Boolean(p && p.id === split.id); };
    const extras = [...new Set(all.filter((x) => isWorkoutSession(x) && belongs(x, split)).map((x) => x.date))].sort().filter((d) => {
      if (isPlanned(d)) return false;
      const other = plannedOn(d);
      return !(other && belongs(didIt(d, split), other));                     // zählt schon für den Plan-Tag dieses Datums
    });
    const missed = [...new Set(extras.flatMap((d) => [-7, -6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6, 7].map((n) => addDays(d, n))))]
      .sort().filter((d) => isPlanned(d) && !didIt(d, split));
    const left = new Set(extras);
    const between = (a, b, fn) => { for (let d = addDays(a, 1); d < b; d = addDays(d, 1)) if (isPlanned(d) && fn(d)) return true; return false; };
    const sameWeek = (d, p) => mondayOf(d) === mondayOf(p);
    const overAndEmpty = (p) => p < today && !on(p).some((x) => x.skipKind);
    // Über einen erledigten Plan-Tag hinweg nur in derselben Woche: Danach gehört die Einheit zum nächsten
    const steps = [
      (d, p) => d > p && sameWeek(d, p),
      (d, p) => d < p && sameWeek(d, p) && overAndEmpty(p),
      (d, p) => d > p && d <= addDays(p, 7) && !between(p, d, (x) => didIt(x, split) || out.has(x)),
      (d, p) => d < p && d >= addDays(p, -7) && overAndEmpty(p) && !between(d, p, () => true)
    ];
    for (const fits of steps) for (const p of missed) {
      if (out.has(p)) continue;
      const lo = addDays(p, -7); const hi = addDays(p, 7);
      const by = extras.find((d) => d >= lo && d <= hi && left.has(d) && fits(d, p));
      if (by) { out.set(p, by); left.delete(by); }
    }
    return out;
  }

  function slot(iso) {
    const split = plannedOn(iso);
    if (!split) return null;
    const logs = on(iso);
    const log = didIt(iso, split);
    if (log) return { kind: 'done', split, log, by: iso };
    const by = madeUp(split).get(iso) || null;                             // Nachgeholt schlägt auch Skip und Krank
    if (by) return { kind: 'madeup', split, log: didIt(by, split), by };
    const marked = logs.find((x) => x.skipKind);
    if (marked) return { kind: marked.skipKind, split, log: marked, by: null };
    if (iso >= today) return { kind: 'planned', split, log: null, by: null };
    if (logs.length && !logs.some(isWorkoutSession)) return { kind: 'checked', split, log: logs[0], by: null };
    // Verpasst ist ein Plan-Tag erst, wenn schon nach diesem Plan trainiert wurde und es ihn damals gab
    const known = all.some((s) => s.date <= iso && isWorkoutSession(s)
      && (belongs(s, split) || (usable(split) && madeOn(split) <= iso && ids.has(s.splitId))));
    return { kind: known ? 'open' : 'fresh', split, log: null, by: null };
  }

  return { plannedOn, slot, sessionsOn: on };
}

/**
 * Status eines Tages: { kind, split, log, by, missed }
 *   workout · madeup · skip · sick · open (verpasst) · planned (heute/künftig) · checked (ohne Sätze abgehakt) ·
 *   fresh (vor der ersten Einheit) · rest (Pause laut Plan)
 * missed: Es wurde trainiert, aber etwas anderes, und das geplante Training fiel ganz aus (sonst null).
 * cal: fertiges Ergebnis von planCalendar, wenn mehrere Tage gerechnet werden.
 */
export function dayStatus({ date, cal = null, ...plan }) {
  const c = cal || planCalendar(plan);
  const logs = c.sessionsOn(date);
  const slot = c.slot(date);
  const workout = logs.find(isWorkoutSession);                              // Training gewinnt immer
  if (workout) return { kind: 'workout', split: c.plannedOn(date), log: workout, by: null, missed: slot && slot.kind === 'open' ? slot.split : null };
  if (slot) return { ...slot, missed: null };
  const marked = logs.find((x) => x.skipKind);
  return { kind: marked ? marked.skipKind : 'rest', split: null, log: marked || logs[0] || null, by: null, missed: null };
}

/**
 * Monatsübersicht (month: 0 = Januar).
 * cells: { date, day, kind, label, isToday, logs, by, planned, missedBeside }
 *   kind = workout · madeup · rest · skip · sick · missed (verpasst) · future · none
 * done: Tage mit Training. missed: verpasste Trainings, genau die Tage mit Punkt. Wurde etwas anderes trainiert, gilt der Tag als trainiert (siehe missedBeside).
 * rate: done im Verhältnis zu done + missed + skipped. Krank und Pausentage zählen nicht mit.
 */
export function monthOverview({ year, month, splits, sessions, today, firstLog, sessionsOn = null }) {
  const cal = planCalendar({ splits, sessions, today, sessionsOn });
  const first = firstLog !== undefined ? firstLog
    : (sessions || []).reduce((min, s) => (!min || s.date < min ? s.date : min), null);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const cells = [];
  const missedBeside = [];
  const n = { workout: 0, madeup: 0, rest: 0, skip: 0, sick: 0, missed: 0 };
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${year}-${pad2(month + 1)}-${pad2(day)}`;
    const logs = cal.sessionsOn(date);
    const st = dayStatus({ date, cal });
    let kind = st.kind;
    if (kind === 'open') kind = 'missed';
    else if (kind === 'checked') kind = 'rest';
    else if (kind === 'planned') kind = date > today ? 'future' : 'none';
    else if (kind === 'fresh') kind = 'none';
    else if (kind === 'rest' && !logs.length) {
      // Pause laut Plan gilt von selbst, aber erst ab dem ersten Eintrag und nicht im Voraus
      kind = date > today ? 'future' : (!first || date < first ? 'none' : 'rest');
    }
    if (kind in n) n[kind]++;
    if (st.missed) missedBeside.push({ date, name: shortSplitName(st.missed.name) });
    cells.push({
      date, day, kind,
      label: kind === 'workout' ? shortSplitName(st.log.splitName) : '',
      isToday: date === today,
      logs,
      by: st.kind === 'madeup' ? st.by : null,
      planned: st.split ? shortSplitName(st.split.name) : '',
      missedBeside: st.missed ? shortSplitName(st.missed.name) : ''
    });
  }
  const done = n.workout;
  const missed = n.missed;
  const due = done + missed + n.skip;
  return {
    offset, cells, done, missed, workouts: n.workout, skipped: n.skip, sick: n.sick,
    rate: due > 0 ? Math.round((done / due) * 100) : null,
    madeup: n.madeup, rest: n.rest, missedBeside
  };
}

/**
 * Trainingstag (true) oder Ruhetag (false), z. B. für das Kalorienziel.
 * Was wirklich eingetragen ist, geht vor: Einheit → Training; abgehakter Pausentag, Skip, Krank → Ruhetag.
 * Heute zählt auch schon ein abgehakter Satz im Entwurf. Ohne Eintrag sind vergangene Tage Ruhetage, heute und
 * künftige Tage folgen dem Plan.
 */
export function trainingDay({ date, splits, sessions, today, sessionsOn = null, draft = null }) {
  const cal = planCalendar({ splits, sessions, today, sessionsOn });
  const logs = cal.sessionsOn(date);
  if (logs.some(isWorkoutSession)) return true;
  if (logs.some((x) => x.isRestDay || x.skipKind)) return false;
  if (date === today && draft && draft.date === date && Array.isArray(draft.entries)
    && draft.entries.some((e) => Array.isArray(e.sets) && e.sets.some((s) => s.completed))) return true;
  if (date < today) return false;
  return Boolean(cal.plannedOn(date));
}
