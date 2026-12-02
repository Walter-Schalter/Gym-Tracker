/* ==========================================================================
   TRAININGS-FORMELN (rein rechnerisch, ohne DOM)
   ========================================================================== */

import { MAX_TIMER_SEC } from './constants.js';
import { pad2 } from './utils.js';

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
