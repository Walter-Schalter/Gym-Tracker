/* Gewichtstrend, Prognose und erreichte Ziele. Reine Rechnung, keine Oberfläche, keine Speicherzugriffe.
   Modell („lokaler linearer Trend“, Kalman-Filter mit Rückwärtsglättung nach Rauch, Tung und Striebel):
   Das wahre Gewicht ändert sich mit einem Tempo, das sich selbst nur langsam ändert; jede Wiegung liegt zufällig daneben
   (Wasser, Mageninhalt, Uhrzeit). Dadurch läuft der Trend nicht hinterher, unregelmäßiges Wiegen stört nicht, und die
   Unsicherheit des Tempos ergibt sich mit.
   Prognose: vereinfachtes Modell nach Hall et al., Lancet 2011 (das Tempo lässt mit der Zeit nach), geeicht am gemessenen Trend. */

import { addDays, clamp, dayIndex, fmtNum, plural } from './utils.js';

export const fmtKg = (v, d = 1) => `${fmtNum(Math.round(v * Math.pow(10, d)) / Math.pow(10, d), d)} kg`;
const kgList = (list) => list.filter((w) => w.kg !== undefined);

export const TREND = {
  noiseKg: 0.45,       // übliche Streuung einer Wiegung, wird an die eigenen Werte angepasst …
  noiseMin: 0.25,      // … innerhalb dieser Grenzen
  noiseMax: 1,
  levelStep: 0.03,     // Eigenbewegung des Gewichts je Tag (kg)
  rateStep: 0.007,     // Änderung des Tempos je Tag (kg/Tag)
  rateStart: 0.15,     // Unsicherheit des Tempos bei der ersten Wiegung (kg/Tag)
  outlier: 2           // ab so vielen Standardabweichungen zählt eine Wiegung weniger
};

function run(pts, noise) {
  const r2 = noise * noise;
  const ql = TREND.levelStep * TREND.levelStep;
  const qr = TREND.rateStep * TREND.rateStep;
  // Tippfehler gleich bei der ersten Wiegung: mit dem mittleren der ersten Werte starten
  const mid = pts.slice(0, 5).map((p) => p.y).sort((a, b) => a - b)[Math.floor(Math.min(5, pts.length) / 2)];
  let m = [pts.length >= 3 && Math.abs(pts[0].y - mid) > TREND.outlier * 2 * noise ? mid : pts[0].y, 0];
  let P = [r2, 0, TREND.rateStart * TREND.rateStart];             // Varianzen: Niveau, gemeinsam, Tempo
  const steps = [{ d: 0, m, P, mp: m, Pp: P, z: 0 }];
  for (let i = 1; i < pts.length; i++) {
    const d = Math.max(pts[i].x - pts[i - 1].x, 1e-6);
    const mp = [m[0] + m[1] * d, m[1]];
    const Pp = [P[0] + 2 * d * P[1] + d * d * P[2] + ql * d + (qr * d * d * d) / 3, P[1] + d * P[2] + (qr * d * d) / 2, P[2] + qr * d];
    const e = pts[i].y - mp[0];
    const z = e / Math.sqrt(Pp[0] + r2);
    const over = Math.abs(z) / TREND.outlier;
    const before = steps[i - 1].z;
    const again = Math.abs(before) > 1 && before * z > 0 && Math.abs(z) < 4 * Math.abs(before);   // zweimal ähnlich weit in dieselbe Richtung: das ist kein Zufall
    const s = Pp[0] + r2 * (over > 1 && !again ? over * over : 1);   // einzelner Ausreißer: Messung gilt als ungenauer
    const k = [Pp[0] / s, Pp[1] / s];
    m = [mp[0] + k[0] * e, mp[1] + k[1] * e];
    P = [Pp[0] - k[0] * Pp[0], Pp[1] - k[0] * Pp[1], Pp[2] - k[1] * Pp[1]];
    steps.push({ d, m, P, mp, Pp, z });
  }
  return steps;
}

/**
 * points: [{ x: Tag, y: kg }] zeitlich sortiert, je Tag höchstens einer.
 * Rückgabe: { level, rate (kg/Tag), rateSe, noise, curve: [kg je Punkt] } am letzten Punkt; null ohne Punkte.
 */
export function fitTrend(points) {
  if (!points.length) return null;
  let noise = TREND.noiseKg;
  let steps = run(points, noise);
  if (points.length >= 8) {
    // Streuung der eigenen Wiegungen: typische Abweichung von der Vorhersage (Median, damit Ausreißer nicht zählen)
    for (let k = 0; k < 2; k++) {
      const z = steps.slice(2).map((s) => Math.abs(s.z)).sort((a, b) => a - b);
      const scale = z[Math.floor(z.length / 2)] / 0.6745;
      const trust = Math.min(1, z.length / 30);                    // wenige Werte: näher am üblichen Wert bleiben
      noise = Math.min(TREND.noiseMax, Math.max(TREND.noiseMin, noise * Math.pow(scale || 0.1, trust)));
      steps = run(points, noise);
    }
  }
  const last = steps[steps.length - 1];
  const curve = new Array(points.length);
  let ms = last.m;
  curve[points.length - 1] = ms[0];
  for (let i = points.length - 2; i >= 0; i--) {                    // rückwärts glätten: auch frühere Punkte kennen, was danach kam
    const { m, P } = steps[i];
    const { d, mp, Pp } = steps[i + 1];
    const det = Pp[0] * Pp[2] - Pp[1] * Pp[1];
    const a = P[0] + d * P[1];                                      // P · Fᵀ
    const b = P[1] + d * P[2];
    const g00 = (a * Pp[2] - P[1] * Pp[1]) / det;
    const g01 = (P[1] * Pp[0] - a * Pp[1]) / det;
    const g10 = (b * Pp[2] - P[2] * Pp[1]) / det;
    const g11 = (P[2] * Pp[0] - b * Pp[1]) / det;
    const dl = ms[0] - mp[0];
    const dr = ms[1] - mp[1];
    ms = [m[0] + g00 * dl + g01 * dr, m[1] + g10 * dl + g11 * dr];
    curve[i] = ms[0];
  }
  return { level: last.m[0], rate: last.m[1], rateSe: Math.sqrt(last.P[2]), noise, curve };
}

export const WG = {
  windowDays: 28,          // Trendfenster
  slowDays: [56, 126],     // reicht das nicht: acht Wochen, sonst vier Monate, damit auch seltenes Wiegen einen Trend ergibt …
  slowCheckins: 4,         // … mit so vielen Check-ins …
  slowSpanDays: 21,        // … über mindestens so viele Tage
  minCheckins: 5,          // mindestens so viele Check-ins …
  minSpanDays: 10,         // … über mindestens so viele Tage
  stallPerWeek: 0.1,       // darunter (kg/Woche) gilt der Trend als Stillstand
  tauDays: 365,            // Zeitkonstante, mit der das Tempo nachlässt (Hall et al. 2011)
  reachLimit: 0.95,        // Ziele jenseits von 95 % der erreichbaren Änderung: mit aktuellem Tempo nicht erreichbar
  kcalPerKg: 7700,
  trendReachedFrom: '2026-12-29'   // bis dahin galt ein Ziel mit einer einzigen Wiegung als erreicht; das bleibt für ältere Wiegungen so
};

/** Trendlinie über alle Wiegungen bis heute: [{ date, kg }] (leer ohne Wiegungen). Ihr Ende ist trendKg aus weightTrend. */
export function trendCurve(weights, today) {
  const pts = kgList(weights).filter((w) => w.date <= today);
  const fit = fitTrend(pts.map((w) => ({ x: dayIndex(w.date), y: w.kg })));
  return fit ? pts.map((w, i) => ({ date: w.date, kg: fit.curve[i] })) : [];
}

/** Reichen diese Wiegungen (aufsteigend) am Tag today für einen Trend? Kleinstes Fenster, das genügt; sonst das größte mit ok: false. */
export function trendWindow(all, today) {
  const back = (days) => {
    const from = addDays(today, -(days - 1));
    const win = all.filter((w) => w.date >= from && w.date <= today);
    const n = win.length;
    return { ok: false, days, from, n, lastDate: n ? win[n - 1].date : null, spanDays: n ? dayIndex(win[n - 1].date) - dayIndex(win[0].date) : 0 };
  };
  const near = back(WG.windowDays);
  if (near.n >= WG.minCheckins && near.spanDays >= WG.minSpanDays) return { ...near, ok: true };
  let wide = near;
  for (const days of WG.slowDays) {
    wide = back(days);
    if (wide.n < WG.slowCheckins || wide.spanDays < WG.slowSpanDays) continue;
    // Die letzte Wiegung darf vier Wochen her sein, bei noch seltenerem Wiegen anderthalb Abstände (höchstens sechs Wochen)
    const pause = Math.max(WG.windowDays - 1, Math.min(42, 1.5 * wide.spanDays / (wide.n - 1)));
    if (dayIndex(today) - dayIndex(wide.lastDate) <= pause) return { ...wide, ok: true };
  }
  return wide;
}

/**
 * Gewichtstrend heute: Trendgewicht und Tempo aus trend.js. Gezeigt wird er erst, wenn die letzten 28 Tage genug hergeben
 * (mindestens 5 Wiegungen über 10 Tage), bei seltenem Wiegen die letzten acht Wochen oder vier Monate
 * (4 Wiegungen über drei Wochen). Ältere Wiegungen zählen mit, verlieren aber von selbst an Gewicht.
 * next: Die nächste Wiegung genügt.
 */
export function weightTrend(weights, today) {
  const all = kgList(weights).filter((w) => w.date <= today);
  const out = { ...trendWindow(all, today), next: false, ratePerWeek: null, seRatePerWeek: null, trendKg: null, kcalPerDay: null, smoothed: [] };
  if (!out.ok) {
    const last = all.length ? all[all.length - 1].date : null;
    const date = last === today ? addDays(today, 1) : today;
    out.lastDate = last;
    // Auch dann noch, wenn die nächste Wiegung erst im gewohnten Abstand kommt
    const usual = last && out.n > 1 ? addDays(last, Math.round(out.spanDays / (out.n - 1))) : date;
    out.next = [date, usual > date ? usual : date].every((d) => trendWindow([...all, { date: d }], d).ok);
    return out;
  }
  const fit = fitTrend(all.map((w) => ({ x: dayIndex(w.date), y: w.kg })));
  out.ratePerWeek = fit.rate * 7;
  out.seRatePerWeek = Math.max(fit.rateSe * 7 * 0.75, 0.03);          // im Vergleich mit bekannten Verläufen war die Modellangabe zu vorsichtig
  out.trendKg = fit.level;
  out.kcalPerDay = fit.rate * WG.kcalPerKg;
  out.smoothed = all.map((w, i) => ({ date: w.date, kg: fit.curve[i] })).filter((p) => p.date >= out.from);   // Trendlinie im Fenster
  return out;
}

/** Was noch zum Trend fehlt, als Satzende: „ab 5 Werten“ */
export function trendNeeds(tr, word = 'Werten') {
  if (tr && tr.next) return 'nach der nächsten Wiegung';
  return tr && tr.n >= WG.minCheckins ? `ab ${WG.minSpanDays} Tagen` : `ab ${WG.minCheckins} ${word}`;
}

/**
 * Tage bis zu einer Gewichtsänderung von distKg, wenn das Tempo heute kgPerDay beträgt und nach Hall et al. mit der
 * Zeitkonstante τ abklingt: Δ(t) = v·τ·(1 − e^(−t/τ)). Unendlich, wenn das Ziel jenseits des Plateaus liegt.
 */
export function hallDays(distKg, kgPerDay) {
  if (!(distKg > 0)) return 0;
  if (!(kgPerDay > 0)) return Infinity;
  const x = distKg / (kgPerDay * WG.tauDays);
  return x >= WG.reachLimit ? Infinity : -WG.tauDays * Math.log(1 - x);
}

/**
 * Prognose bis targetKg. status: 'ok' | 'few' (zu wenige Messungen) | 'stall' (unter 0,1 kg/Woche) |
 * 'wrong' (Trend geht vom Ziel weg) | 'plateau' (mit aktuellem Tempo nicht erreichbar).
 * days = { min, mid, max } ab heute (max kann unendlich sein), linearDays = einfache Hochrechnung zum Vergleich.
 */
export function weightForecast(trend, targetKg, today, dir = 0) {
  const out = { status: 'few', distKg: null, towardPerWeek: null, days: null, date: null, linearDays: null, plateauKg: null };
  if (!trend || !trend.ok || targetKg === null || targetKg === undefined) return out;
  const d = dir || (targetKg < trend.trendKg ? -1 : 1);
  const dist = d * (targetKg - trend.trendKg);
  const toward = d * trend.ratePerWeek;
  out.distKg = Math.max(0, dist);
  out.towardPerWeek = toward;
  if (dist <= 0) { out.status = 'ok'; out.days = { min: 0, mid: 0, max: 0 }; out.linearDays = 0; out.date = today; return out; }
  if (Math.abs(trend.ratePerWeek) < WG.stallPerWeek) { out.status = 'stall'; return out; }
  if (toward < 0) { out.status = 'wrong'; return out; }
  const mid = hallDays(dist, toward / 7);
  if (!Number.isFinite(mid)) {
    out.status = 'plateau';
    out.plateauKg = trend.trendKg + d * (toward / 7) * WG.tauDays;
    return out;
  }
  const since = Math.max(0, dayIndex(today) - dayIndex(trend.lastDate));     // der Trend endet am letzten Check-in
  const left = (v) => (Number.isFinite(v) ? Math.max(0, v - since) : Infinity);
  const slow = toward - trend.seRatePerWeek;
  out.status = 'ok';
  out.days = { since, min: left(hallDays(dist, (toward + trend.seRatePerWeek) / 7)), mid: left(mid), max: slow > 0 ? left(hallDays(dist, slow / 7)) : Infinity };
  out.linearDays = left(dist / (toward / 7));
  out.date = addDays(today, Math.round(out.days.mid));
  return out;
}

/** Spanne in Worten: „ca. 9–11 Wochen“, „ca. 7–9 Monate“, „ca. 5 Wochen, noch unsicher“, „in den nächsten Tagen“. */
export function fmtForecastSpan(days, restKg = 0) {
  if (!days) return '';
  // Der Rest kommt aus der letzten Wiegung, die Dauer aus dem Trend: Nach einem Ausreißer widersprächen sich „noch 11 kg“ und „in den nächsten Tagen“
  if (days.mid < 4 && days.since <= 14 && restKg > 1.5) return 'laut Trend fast geschafft';
  if (days.mid < 4) return days.since > 14 ? 'vielleicht schon da, wieg dich neu' : 'in den nächsten Tagen';
  const months = days.mid > 26 * 7;
  const unit = months ? 30.44 : 7;
  const name = (v) => (months ? (v === 1 ? 'Monat' : 'Monate') : (v === 1 ? 'Woche' : 'Wochen'));
  const lo = Math.max(1, Math.round(days.min / unit));
  const mid = Math.max(1, Math.round(days.mid / unit));
  const vague = `ca. ${mid} ${name(mid)}, noch unsicher`;                    // eine Spanne wie „3–59 Wochen“ hilft niemandem
  if (!Number.isFinite(days.max)) return vague;
  const hi = Math.max(lo, Math.round(days.max / unit));
  if (hi > Math.max(3 * lo, lo + 6)) return vague;
  return lo === hi ? `ca. ${lo} ${name(lo)}` : `ca. ${lo}–${hi} ${name(hi)}`;
}
/** Rate mit Vorzeichen: „−0,45 kg/Woche“ */
export const fmtKgRate = (v) => `${v > 0.004 ? '+' : v < -0.004 ? '−' : '±'}${Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg/Woche`;
/** Kurzer und ausführlicher Hinweis, wenn es (noch) keine Prognose gibt. */
export function forecastHint(fc, trend, targetKg = null) {
  switch (fc.status) {
    case 'few': return {
      short: `Prognose ${trendNeeds(trend, 'Check-ins')}`,
      long: trend && trend.next
        ? 'Nach der nächsten Wiegung ist die Prognose da.'
        : `Für eine Prognose braucht es mindestens ${WG.minCheckins} Gewichts-Check-ins über ${WG.minSpanDays} Tage oder ${WG.slowCheckins} über drei Wochen. Bisher: ${plural(trend ? trend.n : 0, 'Check-in', 'Check-ins')}${trend && trend.n > 1 ? ` über ${plural(trend.spanDays, 'Tag', 'Tage')}` : ''}.` };
    case 'stall': return {
      short: 'aktuell kein Fortschritt',
      long: `Aktuell kein Fortschritt Richtung Ziel. Dein Gewicht steht gerade praktisch still (${fmtKgRate(trend.ratePerWeek)}).` };
    case 'wrong': return {
      short: 'Trend geht vom Ziel weg',
      long: `Aktuell kein Fortschritt Richtung Ziel. Der Trend geht gerade in die andere Richtung (${fmtKgRate(trend.ratePerWeek)}).` };
    case 'plateau': return {
      short: 'Tempo reicht noch nicht',
      long: `Mit dem aktuellen Tempo (${fmtKgRate(trend.ratePerWeek)}) wird dieses Ziel voraussichtlich nicht erreicht: Das Tempo lässt mit der Zeit nach, die Kurve flacht ${targetKg !== null && Math.round(fc.plateauKg) === Math.round(targetKg) ? 'kurz davor' : `bei etwa ${fmtKg(fc.plateauKg, 0)}`} ab.` };
    default: return { short: '', long: '' };
  }
}

/* ---------- Ziel und Zwischenziele: erreicht nach Trend --------------------------------------- */

/** Trend, wie er an einem früheren Tag dastand (ein halbes Jahr davor genügt). Gemerkt, solange sich die Wiegungen nicht ändern. */
let trendMemo = { sig: '', at: new Map() };
function trendAt(list, date) {
  const sig = list.map((w) => `${w.date}:${w.kg}`).join();
  if (sig !== trendMemo.sig) trendMemo = { sig, at: new Map() };
  if (!trendMemo.at.has(date)) { const from = addDays(date, -180); trendMemo.at.set(date, weightTrend(list.filter((w) => w.date >= from), date)); }
  return trendMemo.at.get(date);
}

/**
 * Stand der Ziele: Richtung (aus Start und Ziel), Fortschritt, alle Etappen in Reihenfolge des Wegs,
 * erreichte Etappen mit Datum und die nächste offene Etappe. Erreicht ist eine Marke, sobald der Trend dort ankommt, ohne
 * Trend nach zwei Wiegungen hintereinander. Eine einzelne Wiegung (Wasser, Tippfehler) steht nur als touchedAt da.
 * Gerechnet wird mit dem Stand des jeweiligen Tages: Spätere Wiegungen nehmen Erreichtes nicht zurück.
 */
function goalStatus(normWeightGoals, goals, weights, today) {
  const g = normWeightGoals(goals);
  const list = kgList(weights).filter((w) => w.date <= today);
  const latest = list.length ? list[list.length - 1] : null;
  const out = {
    hasTarget: Boolean(g.target), targetKg: g.target ? g.target.kg : null,
    currentKg: latest ? latest.kg : null, currentDate: latest ? latest.date : null,
    startKg: null, startDate: null, dir: 0, progress: null, doneKg: null, totalKg: null,
    steps: [], next: null, reached: false, reachedAt: null
  };
  if (!g.target) return out;
  const t = g.target;
  let startKg = t.startKg;
  let startDate = t.startDate || t.setAt;
  if (startKg === null) {                                   // Ziel wurde ohne Gewicht angelegt: der erste Check-in danach ist der Start
    const first = list.find((w) => w.date >= startDate);
    if (first) { startKg = first.kg; startDate = first.date; }
  }
  const targetStep = { id: 'target', kind: 'target', kg: t.kg, off: false, reachedAt: null, touchedAt: null, restKg: null };
  if (startKg === null) {
    out.steps = [targetStep];
    out.next = targetStep;
    return out;
  }
  const dir = t.kg < startKg ? -1 : 1;
  const after = list.filter((w) => w.date >= startDate);
  const there = (v, kg) => dir * (v - kg) >= -1e-9;
  const touchedOn = (kg) => { const hit = after.find((w) => there(w.kg, kg)); return hit ? hit.date : null; };
  const reachedOn = (kg) => {
    const from = after.findIndex((w) => there(w.kg, kg));               // vor der ersten Wiegung am Ziel ist auch der Trend nicht dort
    for (let i = from; i >= 0 && i < after.length; i++) {
      const w = after[i];
      if (w.date < WG.trendReachedFrom && there(w.kg, kg)) return w.date;
      if (w.date < WG.trendReachedFrom) continue;
      if (!after.slice(Math.max(0, i - 4), i + 1).some((x) => there(x.kg, kg))) continue;   // Ausreißer lange her: der Trend ist nicht in der Nähe
      const trend = trendAt(list, w.date);
      if (trend.ok ? there(trend.trendKg, kg) : i > 0 && there(w.kg, kg) && there(after[i - 1].kg, kg)) return w.date;
    }
    return null;
  };
  const rest = (kg) => (latest ? Math.max(0, Math.round(dir * (kg - latest.kg) * 100) / 100) : null);
  const steps = g.milestones.map((m) => {
    const off = !(dir * (m.kg - startKg) > 1e-9 && dir * (t.kg - m.kg) > 1e-9);   // liegt nicht zwischen Start und Ziel
    return { id: m.id, kind: 'milestone', kg: m.kg, off, reachedAt: off ? null : reachedOn(m.kg), touchedAt: off ? null : touchedOn(m.kg), restKg: off ? null : rest(m.kg) };
  }).sort((a, b) => dir * (a.kg - b.kg));
  targetStep.reachedAt = reachedOn(t.kg);
  targetStep.touchedAt = touchedOn(t.kg);
  targetStep.restKg = rest(t.kg);
  steps.push(targetStep);
  const total = Math.abs(t.kg - startKg);
  const done = latest ? clamp(dir * (latest.kg - startKg), 0, total) : 0;
  out.startKg = startKg;
  out.startDate = startDate;
  out.dir = dir;
  out.steps = steps;
  out.reached = Boolean(targetStep.reachedAt);
  out.reachedAt = targetStep.reachedAt;
  out.next = out.reached ? null : steps.find((s) => !s.off && !s.reachedAt) || null;
  out.totalKg = total;
  out.doneKg = out.reached ? total : done;
  out.progress = total > 0 ? out.doneKg / total : 1;
  if (!out.reached && total > 0 && done >= total) {
    // Einmal am Ziel gewogen, der Trend aber noch nicht: „100 %“ widerspräche dem „noch nicht erreicht“ daneben
    const trend = trendAt(list, latest.date);
    if (trend.ok) { out.doneKg = clamp(dir * (trend.trendKg - startKg), 0, total); out.byTrend = true; }
    out.progress = Math.min(0.99, out.doneKg / total);
  }
  return out;
}

/**
 * weightGoalStatus braucht normWeightGoals aus der App:
 * const weightGoalStatus = createWeightGoalStatus({ normWeightGoals });
 */
export function createWeightGoalStatus({ normWeightGoals }) {
  return (goals, weights, today) => goalStatus(normWeightGoals, goals, weights, today);
}
