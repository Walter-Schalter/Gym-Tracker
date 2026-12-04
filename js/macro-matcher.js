/* ==========================================================================
   ERNÄHRUNG POWER-UPS: MAHLZEITEN-VORLAGEN & RESTBUDGET-MAKRO-MATCHER
   ========================================================================== */

import { clamp, uid } from './utils.js';

const NUM_KEYS = ['kcal', 'protein', 'carbs', 'fat', 'fiber'];

function normPer100(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of NUM_KEYS) {
    const v = Number(raw[k]);
    if (Number.isFinite(v) && v >= 0) out[k] = Math.round(v * 100) / 100;
  }
  return out;
}

export function normMealTemplate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim().slice(0, 60);
  if (!name) return null;
  const items = [];
  for (const it of Array.isArray(raw.items) ? raw.items : []) {
    if (!it || typeof it !== 'object') continue;
    const itemName = String(it.name || '').trim().slice(0, 80);
    const grams = Number(it.grams);
    if (!itemName || !Number.isFinite(grams) || grams <= 0) continue;
    const item = {
      name: itemName,
      grams: Math.round(grams * 10) / 10,
      per100: normPer100(it.per100)
    };
    if (it.foodId) item.foodId = String(it.foodId);
    if (it.quick) item.quick = true;
    items.push(item);
  }
  if (!items.length) return null;
  return {
    id: String(raw.id || uid('tpl')),
    name,
    items,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now()
  };
}

export function normTemplateList(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normMealTemplate).filter(Boolean).slice(0, 80);
}

export function templateTotals(tpl) {
  const out = { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
  for (const it of (tpl && tpl.items) || []) {
    // Auch Schnell-Einträge: 1 Portion = 100 Recheneinheiten (grams 100, per100 = Werte je Portion) – wie entryValues()
    const factor = (Number(it.grams) || 0) / 100;
    for (const k of NUM_KEYS) {
      out[k] += (Number(it.per100 && it.per100[k]) || 0) * factor;
    }
  }
  for (const k of NUM_KEYS) out[k] = Math.round(out[k] * 10) / 10;
  return out;
}

/**
 * Findet die besten Einzel-Lebensmittel und 2er-Kombinationen aus den eigenen Lebensmitteln,
 * um offenes Eiweiß- und Kalorienbudget sauber zu treffen.
 */
export function matchRemainingMacros({ remainingKcal = 0, remainingProtein = 0, foods = [], maxResults = 6 } = {}) {
  const remK = Math.max(0, Number(remainingKcal) || 0);
  const remP = Math.max(0, Number(remainingProtein) || 0);
  if (remK < 30 && remP < 3) return [];

  const pool = (foods || []).filter((f) => f && !f.quick && Number(f.per100 && f.per100.kcal) > 5);
  if (!pool.length) return [];

  const evalItem = (f, grams) => {
    const fac = grams / 100;
    const p100 = f.per100 || {};
    return {
      food: f,
      grams,
      kcal: Math.round((Number(p100.kcal) || 0) * fac),
      protein: Math.round(((Number(p100.protein) || 0) * fac) * 10) / 10,
      carbs: Math.round(((Number(p100.carbs) || 0) * fac) * 10) / 10,
      fat: Math.round(((Number(p100.fat) || 0) * fac) * 10) / 10
    };
  };

  const scoreCandidate = (kcal, protein) => {
    const kBudget = remK > 0 ? remK : Math.max(150, protein * 6);
    const overKcal = Math.max(0, kcal - kBudget);
    const pRatio = remP > 0 ? clamp(protein / remP, 0, 1.15) : 0.7;
    const kRatio = kBudget > 0 ? clamp(kcal / kBudget, 0, 1.2) : 0.7;
    const penalty = (overKcal / Math.max(50, kBudget)) * 65;
    return Math.round(clamp(pRatio * 68 + (1 - Math.abs(1 - kRatio)) * 32 - penalty, 1, 99));
  };

  const candidates = [];

  // 1) Einzelvorschläge
  for (const f of pool) {
    const p100 = Number(f.per100.protein) || 0;
    const k100 = Number(f.per100.kcal) || 1;
    let idealG = 150;
    if (remP >= 5 && p100 >= 2) idealG = (remP / p100) * 100;
    else if (remK > 0) idealG = (remK / k100) * 100;

    const maxByKcal = remK > 0 ? ((remK * 1.04) / k100) * 100 : 500;
    const grams = Math.max(20, Math.min(500, Math.round(Math.min(idealG, maxByKcal) / 5) * 5));
    if (grams < 20) continue;

    const ev = evalItem(f, grams);
    if (ev.kcal <= 0) continue;
    if (remK > 0 && ev.kcal > remK * 1.12) continue;

    const score = scoreCandidate(ev.kcal, ev.protein);
    const tag = remP >= 10 && ev.protein >= remP * 0.75
      ? 'Protein-Boost'
      : (remK > 0 && Math.abs(ev.kcal - remK) <= 60 ? 'Punktlandung' : 'Passend');

    candidates.push({
      id: `s_${f.id}`,
      kind: 'single',
      tag,
      score,
      kcal: ev.kcal,
      protein: ev.protein,
      carbs: ev.carbs,
      fat: ev.fat,
      items: [{ food: f, grams: ev.grams }]
    });
  }

  // 2) Top 2er-Kombis (Protein-Anker + Begleiter)
  const proteinSorted = pool.slice().sort((a, b) => (Number(b.per100.protein) || 0) - (Number(a.per100.protein) || 0)).slice(0, 5);
  const fillerSorted = pool.slice().sort((a, b) => (Number(b.per100.kcal) || 0) - (Number(a.per100.kcal) || 0)).slice(0, 6);

  if (remK >= 220) {
    for (const a of proteinSorted) {
      const aP = Number(a.per100.protein) || 0;
      const aK = Number(a.per100.kcal) || 1;
      if (aP < 5) continue;
      const gA = Math.max(30, Math.min(350, Math.round(((remP > 0 ? (remP * 0.75) / aP : 20 / aP) * 100) / 5) * 5));
      const evA = evalItem(a, gA);
      const restK = remK - evA.kcal;
      if (restK < 60) continue;

      for (const b of fillerSorted) {
        if (b.id === a.id) continue;
        const bK = Number(b.per100.kcal) || 1;
        const gB = Math.max(20, Math.min(300, Math.round(((restK / bK) * 100) / 5) * 5));
        const evB = evalItem(b, gB);
        const totK = evA.kcal + evB.kcal;
        const totP = Math.round((evA.protein + evB.protein) * 10) / 10;
        if (totK > remK * 1.1) continue;
        const score = scoreCandidate(totK, totP);
        candidates.push({
          id: `c_${a.id}_${b.id}`,
          kind: 'combo',
          tag: 'Kombi-Match',
          score,
          kcal: totK,
          protein: totP,
          carbs: Math.round((evA.carbs + evB.carbs) * 10) / 10,
          fat: Math.round((evA.fat + evB.fat) * 10) / 10,
          items: [{ food: a, grams: evA.grams }, { food: b, grams: evB.grams }]
        });
      }
    }
  }

  // Deduplizieren & Top N nach Score sortieren
  const seen = new Set();
  return candidates
    .sort((a, b) => b.score - a.score || b.protein - a.protein)
    .filter((c) => {
      if (seen.has(c.id)) return false;
      seen.add(c.id);
      return true;
    })
    .slice(0, maxResults);
}
