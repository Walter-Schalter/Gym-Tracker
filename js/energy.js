/* Trainings- und Tagesverbrauch. Reine Rechnung, keine Oberfläche, keine Speicherzugriffe.
   Was in der App wohnt, wird übergeben:
   const { sessionEnergy, eatByDate, estimateTdee } = createEnergy({ sessionSummary, weightOn, latestBodyValues, bodyAnchor }); */

import { addDays, clamp, dayIndex, plural } from './utils.js';
import { isWorkoutSession } from './workout-math.js';
import { weightTrend } from './trend.js';

const KCAL_PER_KG = 7700;
const kgList = (list) => list.filter((w) => w.kg !== undefined);

/* ---------- Energiebilanz-Engine ---------------------------------------------------------
   Schätzt den realen Tagesverbrauch aus kumulativer Energiebilanz und Körpergewicht und trennt ihn in
     Ruhe  = Grundumsatz + Alltagsbewegung + Verdauung (BMR + NEAT + TEF)
     Training = Ruhe + Trainingsverbrauch einer Einheit (EAT)
   Robust auch bei unregelmäßigen Wiegezeiten (±Wasser-/Mageninhalt) und Lücken:
     · Kumulative Bilanz-Regression über alle Wiegungen statt störanfälliger Tag-zu-Tag-Differenzen
     · Huber-Gewichtung dämpft einzelne Wiege-Ausreißer (z. B. Abend- vs. Morgenmessung) automatisch
     · Weiche Zeitgewichtung statt harter Fensterkante verhindert Sprünge beim Herausfallen alter Tage
     · Bei wenigen Daten sanfte bayessche Mischung mit dem Körperdaten-Anker (BMR × 1,3)
   Alles rein informativ: Ziele werden weder vorgeschlagen noch geändert. Keine neuen Speicherfelder.
   ------------------------------------------------------------------------------------------ */
export const ENERGY = {
  minKcalDay: 800,         // darunter gilt ein Tag als unvollständig erfasst
  window: 28,              // Auswertungsfenster
  lookback: 56,            // Rückblick für Gewichtstrend und kumulative Bilanz
  recencyTau: 24,          // Zeitkonstante (Tage) für sanft abklingendes Gewicht älterer Wiegungen
  minScaleSigma: 0.28,     // Mindest-Messrauschen der Waage (kg) bei wechselnden Wiegezeiten
  startFactor: 1.3,        // Startwert ohne eigene Daten: Grundumsatz × Alltag (ohne Training)
  minTrainDays: 7,         // Trainings-kcal je Tag: mindestens durch so viele Tage teilen
  priorSd: 300,            // Unsicherheit des Körperdaten-Startwerts (kcal)
  defaultKg: 75            // falls (noch) kein Gewicht für die Trainingsschätzung vorliegt
};

export function createEnergy({ sessionSummary, weightOn, latestBodyValues, bodyAnchor }) {
  /**
   * Netto-Trainingsverbrauch einer Einheit (ohne den ohnehin enthaltenen Ruhe-Anteil, also MET − 1):
   *   Dauer: gespeicherte Zeit, wenn sie zu den Sätzen passt (mindestens 1 Minute je Satz, höchstens 4 Stunden);
   *          sonst geschätzt aus den Sätzen (3,5 min je Satz, dazu bis zu 10 min Aufwärmen)
   *   MET 3,5–5,5: 3,5 = Krafttraining mit mehreren Übungen (Compendium 02054), mehr bei dichter Satzfolge und viel bewegtem Gewicht
   */
  function sessionEnergy(sess, bodyKg) {
    const sum = sessionSummary(sess);
    const kg = bodyKg > 0 ? bodyKg : ENERGY.defaultKg;
    const sec = Number(sess.duration) || 0;
    const tracked = sum.sets > 0 && sec >= sum.sets * 60 && sec <= 4 * 3600;
    const minutes = tracked ? sec / 60 : sum.sets * 3.5 + Math.min(10, sum.sets);
    if (!(minutes > 0) || !sum.sets) return { kcal: 0, minutes: 0, met: 0, estimatedDuration: !tracked, sets: sum.sets };
    const density = sum.sets / minutes;                                   // typisch 0,15–0,4
    const volPerMinKg = sum.volumeKg / minutes / kg;                       // typisch 0,5–6
    const met = 3.5 + clamp((density - 0.15) / 0.25, 0, 1) + clamp(volPerMinKg / 6, 0, 1);
    const kcal = (met - 1) * kg * (minutes / 60);
    return { kcal: Math.round(kcal), minutes: Math.round(minutes), met: Math.round(met * 10) / 10, estimatedDuration: !tracked, sets: sum.sets };
  }

  /** Trainingsverbrauch je Datum (Summe aller Einheiten) für einen Zeitraum. */
  function eatByDate(sessions, weights, fromDate, toDate) {
    const m = new Map();
    for (const sess of sessions) {
      if (sess.date < fromDate || sess.date > toDate || !isWorkoutSession(sess)) continue;
      const e = sessionEnergy(sess, weightOn(weights, sess.date));
      if (!e.kcal) continue;
      const cur = m.get(sess.date) || { kcal: 0, count: 0 };
      cur.kcal += e.kcal;
      cur.count += 1;
      m.set(sess.date, cur);
    }
    return m;
  }

  /**
   * Energiebilanz-Schätzung. kcalByDate: Map Datum → gegessene kcal; sessions: Trainings-Log.
   * Rückgabe (ok=true): tdee (Gesamtschnitt je Tag), rest (Ruhetag), train (Trainingstag inkl. Ø Einheit),
   * eatAvg, sessions, validDays, measurements, sd, confidence { level, label }, avgIntake, slopePerWeek und trendKg (aus trend.js).
   */
  function estimateTdee(all, kcalByDate, today, sessions = [], profile = null, windowDays = ENERGY.window) {
    const yesterday = addDays(today, -1);                    // der laufende Tag ist noch nicht fertig gegessen
    const from = addDays(today, -windowDays);
    const result = { ok: false, measurements: 0, spanDays: 0, trackedDays: 0, validDays: 0, sessions: 0, trendKg: null, slopePerWeek: null };
    const kgs = kgList(all);
    const winPts = kgs.filter((w) => w.date >= from && w.date <= today);
    result.measurements = winPts.length;
    // Trendgewicht und Tempo für die Kachel: dieselbe Rechnung wie bei Zielen und Prognose (trend.js)
    const trend = weightTrend(kgs, today);
    if (trend.ok) {
      result.trendKg = Math.round(trend.trendKg * 10) / 10;
      result.slopePerWeek = trend.ratePerWeek;
    }

    // Physiologischer Anker aus dem jüngsten Gewicht und den jüngsten Maßen
    const latest = latestBodyValues(all.filter((c) => c.date <= today));     // Zukunfts-Check-ins (nur per Import möglich) zählen nicht
    const kgNow = latest.kg ? latest.kg.value : null;
    const anchor = bodyAnchor(profile, kgNow, { neck: latest.neck && latest.neck.value, waist: latest.waist_r && latest.waist_r.value, hip: latest.hip_r && latest.hip_r.value });
    result.anchor = anchor;
    const floor = anchor ? anchor.bmr * 1.15 : 0;            // harte Untergrenze für den Ruhe-Verbrauch
    const eat = eatByDate(sessions, kgs, from, yesterday);
    let sessionCount = 0;
    let eatTotal = 0;
    for (const v of eat.values()) { sessionCount += v.count; eatTotal += v.kcal; }
    const eatAvg = sessionCount ? eatTotal / sessionCount : 0;
    // Wer erst seit zehn Tagen trainiert, verteilt sein Training auf zehn Tage und nicht auf das ganze Fenster
    const first = sessions.reduce((a, s) => (isWorkoutSession(s) && s.date <= yesterday && (a === null || s.date < a) ? s.date : a), null);
    const trainDays = first === null ? windowDays : clamp(dayIndex(today) - dayIndex(first), ENERGY.minTrainDays, windowDays);
    result.sessions = sessionCount;
    result.eatAvg = Math.round(eatAvg);

    const finish = (rest, sd, n, intakeAvg, source) => {
      const floored = rest < floor - 0.5;
      rest = Math.max(rest, floor);
      result.floored = floored;
      result.ok = true;
      result.source = source;
      result.rest = Math.round(rest / 10) * 10;
      result.train = sessionCount ? Math.round((rest + eatAvg) / 10) * 10 : null;
      result.tdee = Math.round((rest + eatTotal / trainDays) / 10) * 10;
      result.share = sessionCount / trainDays;                // Trainings je Tag, für den Schnitt der Woche
      result.sd = Math.round(sd);
      result.avgIntake = intakeAvg;
      result.balance = intakeAvg === null ? null : Math.round(intakeAvg - result.tdee);
      const level = source === 'prior' ? 'Startwert aus Körperdaten'
        : floored ? 'Untergrenze aus Körperdaten'
        : n >= 21 && winPts.length >= 8 ? 'Hohe Genauigkeit' : n >= 14 && winPts.length >= 5 ? 'Mittlere Genauigkeit' : 'Kalibrierung';
      result.confidence = { level, label: `${level} · ${n} Tage`, days: n };
      return result;
    };

    const priorRest = anchor ? anchor.bmr * ENERGY.startFactor : null;
    // „Genug Wiegungen“ wird am längeren Rückblick gemessen – verhindert Hin-und-Her-Kippen bei seltenem Wiegen
    const lookFrom = addDays(today, -(ENERGY.lookback - 1));
    const lookPts = kgs.filter((w) => w.date >= lookFrom && w.date <= today);
    const tooFewWeights = lookPts.length < 3 || (dayIndex(lookPts[lookPts.length - 1].date) - dayIndex(lookPts[0].date)) < 7;
    if (winPts.length) result.spanDays = dayIndex(winPts[winPts.length - 1].date) - dayIndex(winPts[0].date);

    let intakeSum = 0;
    let intakeDays = 0;
    for (let d = from; d <= yesterday; d = addDays(d, 1)) {
      const intake = kcalByDate.get(d);
      if (intake > ENERGY.minKcalDay) { result.trackedDays++; intakeSum += intake; intakeDays++; }
    }
    const intakeAvg = intakeDays ? intakeSum / intakeDays : null;

    // Zusammenhängenden Erfassungszeitraum bestimmen (einzelne fehlende Tage ≤ 6 werden sauber überbrückt;
    // längere ungetrackte Pausen ≥ 7 Tage schneiden davor ab, damit nichts Ungetracktes verzerrt).
    let trackStart = null;
    let gapRun = 0;
    for (let d = yesterday; d >= lookFrom; d = addDays(d, -1)) {
      const intake = kcalByDate.get(d);
      if (intake > ENERGY.minKcalDay) {
        trackStart = d;
        gapRun = 0;
      } else if (trackStart !== null) {
        gapRun += 1;
        if (gapRun >= 7) break;
      }
    }

    let regPts = [];
    if (!tooFewWeights && trackStart !== null) {
      regPts = lookPts.filter((w) => w.date >= trackStart);
    }

    const regSpanDays = regPts.length >= 2 ? dayIndex(regPts[regPts.length - 1].date) - dayIndex(regPts[0].date) : 0;
    const validDays = regPts.length >= 2 ? Math.min(result.trackedDays, Math.max(1, regSpanDays)) : 0;
    result.validDays = validDays;

    // Ohne Körperdaten braucht es mind. 7 erfasste Tage im Fenster und mind. 2 Wiegungen im getrackten Zeitraum.
    // Mit Körperdaten fließen schon wenige Tage bayessch gedämpft ein.
    if (tooFewWeights || regPts.length < 2 || !validDays || (priorRest === null && result.trackedDays < 7)) {
      if (priorRest !== null) return finish(priorRest, 400, 0, intakeAvg, 'prior');
      result.reason = tooFewWeights
        ? (kgNow === null && bodyAnchor(profile, 75)) ? 'Trag dein Gewicht ein, dann klappt die Schätzung.'
          : 'Trag Größe und Geschlecht ein. Oder wiege dich dreimal in mindestens sieben Tagen und trag so lange auch dein Essen ein.'
        : (result.trackedDays >= 7
          ? 'Kalorien sind genug erfasst, es fehlen aktuelle Wiegungen'
          : `Noch ${plural(7 - result.trackedDays, 'Tag', 'Tage')} Essen eintragen, dann klappt die Schätzung.`);
      return result;
    }

    // Kumulative Energiebilanz: S(d) − 7700·W(d) ≈ const + R·(d − d0)
    // Weil direkt alle Wiegungen gegen die aufsummierten genauen Kalorien gefittet werden,
    // heben sich schwankende Wiegezeiten (±Wasser/Mageninhalt) zuverlässig heraus statt als Sprung zu wirken.
    const d0 = regPts[0].date;
    const dLast = regPts[regPts.length - 1].date;
    const regEat = eatByDate(sessions, kgs, d0, yesterday);
    let regSum = 0;
    let regCount = 0;
    for (let d = d0; d < dLast; d = addDays(d, 1)) {
      const inc = kcalByDate.get(d);
      if (inc > ENERGY.minKcalDay) { regSum += inc; regCount++; }
    }
    const fillIntake = regCount ? regSum / regCount : (intakeAvg || 0);
    const S = new Map([[d0, 0]]);
    let cum = 0;
    for (let d = d0; d < dLast; d = addDays(d, 1)) {
      const inc = kcalByDate.get(d);
      const cal = inc > ENERGY.minKcalDay ? inc : fillIntake;
      const ex = regEat.get(d);
      const net = cal - (ex ? ex.kcal : 0);
      cum += net;
      S.set(addDays(d, 1), cum);
    }

    const rows = regPts.map((w) => {
      const x = dayIndex(w.date) - dayIndex(d0);
      return { x, y: (S.get(w.date) || 0) - KCAL_PER_KG * w.kg, w: Math.exp(-(regSpanDays - x) / ENERGY.recencyTau) };
    });

    // Huber-IRLS: einzelne Ausreißer durch spätes/frühes Wiegen bekommen automatisch weniger Gewicht
    let h = rows.map(() => 1);
    let a = 0;
    let b = priorRest !== null ? priorRest : (fillIntake || 2200);
    for (let it = 0; it < 8; it++) {
      let sw = 0; let sx = 0; let sy = 0;
      for (let i = 0; i < rows.length; i++) {
        const ui = rows[i].w * h[i];
        sw += ui; sx += ui * rows[i].x; sy += ui * rows[i].y;
      }
      const mx = sx / sw;
      const my = sy / sw;
      let num = 0; let den = 0;
      for (let i = 0; i < rows.length; i++) {
        const ui = rows[i].w * h[i];
        const dx = rows[i].x - mx;
        num += ui * dx * (rows[i].y - my);
        den += ui * dx * dx;
      }
      if (den > 0) b = num / den;
      a = my - b * mx;
      const absRes = rows.map((r) => Math.abs(r.y - (a + b * r.x))).sort((p, q) => p - q);
      const mad = absRes[Math.floor(absRes.length / 2)] / 0.6745;
      const delta = 1.345 * Math.max(ENERGY.minScaleSigma * KCAL_PER_KG, mad);
      h = rows.map((r) => {
        const e = Math.abs(r.y - (a + b * r.x));
        return e <= delta ? 1 : delta / e;
      });
    }

    let sw = 0; let sx = 0;
    for (let i = 0; i < rows.length; i++) { const ui = rows[i].w * h[i]; sw += ui; sx += ui * rows[i].x; }
    const mx = sx / sw;
    let ssx = 0; let numVar = 0;
    for (let i = 0; i < rows.length; i++) {
      const ui = rows[i].w * h[i];
      const dx = rows[i].x - mx;
      ssx += ui * dx * dx;
      numVar += ui * ui * dx * dx;
    }
    const absResKg = rows.map((r) => Math.abs(r.y - (a + b * r.x)) / KCAL_PER_KG).sort((p, q) => p - q);
    const sigmaKg = Math.max(ENERGY.minScaleSigma, absResKg[Math.floor(absResKg.length / 2)] / 0.6745);
    const varData = ssx > 0 ? Math.pow(sigmaKg * KCAL_PER_KG, 2) * (numVar / (ssx * ssx)) : Infinity;
    const dataRest = clamp(b, 600, 7000);

    let rest = dataRest;
    let sd = Number.isFinite(varData) ? Math.sqrt(varData) : 400;
    if (priorRest !== null) {
      const varPrior = ENERGY.priorSd * ENERGY.priorSd;
      const wData = Number.isFinite(varData) ? varPrior / (varPrior + varData) : 0;
      rest = priorRest + wData * (dataRest - priorRest);
      sd = Math.sqrt(Number.isFinite(varData) ? 1 / (1 / varPrior + 1 / varData) : varPrior);
    }
    return finish(rest, sd, validDays, intakeAvg, 'data');
  }

  return { sessionEnergy, eatByDate, estimateTdee };
}
