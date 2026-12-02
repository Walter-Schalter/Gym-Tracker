/* ==========================================================================
   SCHEIBENRECHNER (PLATE CALCULATOR)
   Reine Berechnung & SVG-Hantelvisualisierung (ohne externe Abhängigkeiten).
   ========================================================================== */

import { fmtNum } from './utils.js';

export const DEFAULT_BARS = [
  { id: 'olympia', label: 'Olympia 20 kg', kg: 20 },
  { id: 'women', label: '15 kg Stange', kg: 15 },
  { id: 'sz', label: 'SZ 10 kg', kg: 10 },
  { id: 'plate', label: '0 kg (Gerät)', kg: 0 }
];

export const DEFAULT_PLATES = [25, 20, 15, 10, 5, 2.5, 1.25];

export const PLATE_COLORS = {
  25: { fill: '#ef4444', stroke: '#fca5a5', h: 80, w: 15, text: '#fff' },
  20: { fill: '#3b82f6', stroke: '#93c5fd', h: 76, w: 14, text: '#fff' },
  15: { fill: '#eab308', stroke: '#fde047', h: 68, w: 12, text: '#111' },
  10: { fill: '#22c55e', stroke: '#86efac', h: 60, w: 11, text: '#052e16' },
  5: { fill: '#f8fafc', stroke: '#cbd5e1', h: 48, w: 9, text: '#0f172a' },
  2.5: { fill: '#64748b', stroke: '#cbd5e1', h: 38, w: 8, text: '#fff' },
  1.25: { fill: '#94a3b8', stroke: '#e2e8f0', h: 30, w: 7, text: '#0f172a' },
  0.5: { fill: '#475569', stroke: '#94a3b8', h: 24, w: 6, text: '#fff' }
};

/**
 * Berechnet die optimale Scheibenverteilung je Seite (Greedy absteigend).
 * Rundet bei Bedarf auf den nächsten machbaren Schritt mit den gewählten Scheiben.
 */
export function calcPlates(targetKg, barKg = 20, available = DEFAULT_PLATES) {
  const target = Math.max(0, Number(targetKg) || 0);
  const bar = Math.max(0, Number(barKg) || 0);
  const sorted = [...new Set((Array.isArray(available) ? available : DEFAULT_PLATES)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0))]
    .sort((a, b) => b - a);

  if (target <= bar || !sorted.length) {
    return {
      targetKg: target,
      barKg: bar,
      perSideTarget: 0,
      perSideActual: 0,
      achievedKg: bar,
      remainderKg: Math.round((target - bar) * 100) / 100,
      exact: Math.abs(target - bar) < 0.01,
      plates: [],
      flatPlates: []
    };
  }

  const perSideTarget = (target - bar) / 2;
  let rem = Math.round(perSideTarget * 1000) / 1000;
  const plates = [];
  const flatPlates = [];

  for (const p of sorted) {
    const count = Math.floor((rem + 1e-6) / p);
    if (count > 0) {
      plates.push({ kg: p, count });
      for (let i = 0; i < count; i++) flatPlates.push(p);
      rem = Math.round((rem - count * p) * 1000) / 1000;
    }
  }

  const perSideActual = Math.round(flatPlates.reduce((a, b) => a + b, 0) * 1000) / 1000;
  const achievedKg = Math.round((bar + perSideActual * 2) * 100) / 100;
  const remainderKg = Math.round((target - achievedKg) * 100) / 100;

  return {
    targetKg: target,
    barKg: bar,
    perSideTarget: Math.round(perSideTarget * 100) / 100,
    perSideActual,
    achievedKg,
    remainderKg,
    exact: Math.abs(remainderKg) < 0.02,
    plates,
    flatPlates
  };
}

/**
 * Erzeugt eine skalierbare SVG-Hantelstange mit farbcodierten Scheiben.
 */
export function renderBarbellSvg(result) {
  const W = 320;
  const H = 104;
  const cy = H / 2;
  const plates = result && Array.isArray(result.flatPlates) ? result.flatPlates : [];

  // Stange (links → Manschette → Aufnahme für Scheiben)
  let svg = `<svg class="barbell-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Scheibenverteilung ${fmtNum(result ? result.achievedKg : 0)} kg">`;
  // Schaft
  svg += `<rect x="12" y="${cy - 5}" width="110" height="10" rx="4" fill="#64748b"/>`;
  // Manschette (Collar)
  svg += `<rect x="116" y="${cy - 13}" width="12" height="26" rx="3" fill="#94a3b8"/>`;
  // Aufnahme (Sleeve)
  svg += `<rect x="128" y="${cy - 7}" width="176" height="14" rx="4" fill="#475569"/>`;

  let x = 132;
  for (const p of plates.slice(0, 12)) {
    const spec = PLATE_COLORS[p] || { fill: '#3ddc97', stroke: '#a7f3d0', h: 42, w: 9, text: '#000' };
    const y = cy - spec.h / 2;
    svg += `<rect x="${x}" y="${y}" width="${spec.w}" height="${spec.h}" rx="2.5" fill="${spec.fill}" stroke="${spec.stroke}" stroke-width="1"/>`;
    if (spec.h >= 46) {
      svg += `<text x="${x + spec.w / 2}" y="${cy + 3.5}" text-anchor="middle" font-size="7.5" font-weight="800" fill="${spec.text}">${p}</text>`;
    }
    x += spec.w + 2.5;
  }

  // Klammer / Sicherung
  if (plates.length > 0) {
    svg += `<rect x="${Math.min(x + 2, 294)}" y="${cy - 10}" width="6" height="20" rx="2" fill="var(--accent)"/>`;
  } else {
    svg += `<text x="210" y="${cy + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--ink-3)">Nur Stange (${fmtNum(result ? result.barKg : 0)} kg)</text>`;
  }

  svg += `</svg>`;
  return svg;
}
