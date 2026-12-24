/* ==========================================================================
   ERNÄHRUNG: MAHLZEITEN-VORLAGEN
   ========================================================================== */

import { uid } from './utils.js';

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
