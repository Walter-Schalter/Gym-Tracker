/* ==========================================================================
   SHAREABLE WORKOUT RECAP CARD (1080 × 1350 Canvas PNG Export)
   ========================================================================== */

import { fmtDate, fmtNum } from './utils.js';
import { calcSetVolume, fmtDurationShort, isWorkingSet, sessionPRs, shortSplitName } from './workout-math.js';

export const RECAP_STYLES = [
  { id: 'oled', label: 'OLED Carbon' },
  { id: 'glow', label: 'Nebula Glow' },
  { id: 'grid', label: 'Telemetrie' }
];

/**
 * Stellt alle Kennzahlen, Muskelanteile, PRs und Top-Übungen für eine Recap-Karte zusammen.
 */
export function buildRecapData({ session, sessions, exercises, machines, kcal = 0 }) {
  const exMap = new Map((exercises || []).map((e) => [e.id, e]));
  const machMap = new Map((machines || []).map((m) => [m.id, m]));
  const muscleSets = new Map();
  const topExercises = [];

  let totalSets = 0;
  let totalVolumeKg = 0;

  for (const entry of session.entries || []) {
    const ex = exMap.get(entry.exerciseId);
    const mach = machMap.get(entry.machineId);
    const unit = (mach && mach.unit) || entry.unit || 'kg';
    const cat = (ex && ex.category) || 'Sonstiges';
    const name = (ex && ex.name) || entry.exerciseName || 'Übung';

    let entrySets = 0;
    let bestSet = null;
    let bestScore = -1;

    for (const s of entry.sets || []) {
      if (!isWorkingSet(s)) continue;
      entrySets++;
      totalSets++;
      if (unit === 'kg') totalVolumeKg += calcSetVolume(s);
      const score = (Number(s.weight) || 0) * (Number(s.reps) || 0);
      if (score >= bestScore) { bestScore = score; bestSet = s; }
    }
    if (entrySets > 0) {
      muscleSets.set(cat, (muscleSets.get(cat) || 0) + entrySets);
      if (ex && Array.isArray(ex.secondaryCategories)) {
        for (const sec of ex.secondaryCategories) {
          if (sec && sec !== cat) muscleSets.set(sec, (muscleSets.get(sec) || 0) + entrySets * 0.5);
        }
      }
      topExercises.push({
        name,
        sets: entrySets,
        unit,
        order: topExercises.length,
        volume: (entry.sets || []).reduce((acc, s) => acc + (isWorkingSet(s) ? calcSetVolume(s) : 0), 0),
        bestLabel: bestSet ? `${fmtNum(bestSet.weight)} ${unit === 'pin' ? 'Pin' : 'kg'} × ${bestSet.reps}` : `${entrySets} Sätze`
      });
    }
  }

  const muscles = Array.from(muscleSets.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, sets]) => ({ name, sets: Math.round(sets * 10) / 10 }));

  const prs = sessionPRs(sessions, session).map((p) => {
    const ex = exMap.get(p.exerciseId);
    // Gelöschte Übung: Name aus der Momentaufnahme der Einheit (wie bei den Top-Übungen)
    const snap = (session.entries || []).find((e) => e.exerciseId === p.exerciseId && e.exerciseName);
    return { ...p, name: (ex && ex.name) || (snap && snap.exerciseName) || 'Übung' };
  });

  return {
    splitTitle: shortSplitName(session.splitName),
    dateLabel: fmtDate(session.date, 'long'),
    durationLabel: session.duration > 0 ? fmtDurationShort(session.duration) : '–',
    sets: totalSets,
    exercises: (session.entries || []).length,
    volumeKg: Math.round(totalVolumeKg),
    kcal: Math.round(Number(kcal) || 0),
    prs,
    muscles,
    // mehr als fünf Übungen: die mit den meisten Arbeitssätzen (bei Gleichstand das größere Volumen), in der Reihenfolge der Einheit
    topExercises: topExercises.slice().sort((x, y) => y.sets - x.sets || y.volume - x.volume || x.order - y.order).slice(0, 5)
      .sort((x, y) => x.order - y.order).map(({ order, volume, ...rest }) => rest)
  };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/**
 * Zeichnet die Telemetrie-Karte in 1080 × 1350 px auf ein HTMLCanvasElement.
 */
export function renderRecapCanvas(canvas, data, { style = 'oled', accent = '#3ddc97' } = {}) {
  if (!canvas || !data) return;
  const W = 1080;
  const H = 1350;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Hintergrund
  ctx.fillStyle = '#040507';
  ctx.fillRect(0, 0, W, H);

  if (style === 'glow') {
    const g1 = ctx.createRadialGradient(860, 180, 40, 860, 180, 680);
    g1.addColorStop(0, `${accent}44`);
    g1.addColorStop(1, 'transparent');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, W, H);

    const g2 = ctx.createRadialGradient(200, 1180, 30, 200, 1180, 560);
    g2.addColorStop(0, `${accent}26`);
    g2.addColorStop(1, 'transparent');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);
  } else if (style === 'grid') {
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    for (let x = 60; x < W; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 60; y < H; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  }

  // Äußerer Akzent-Rahmen
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.lineWidth = 2;
  roundRect(ctx, 36, 36, W - 72, H - 72, 42);
  ctx.stroke();

  // Brand-Header
  ctx.fillStyle = accent;
  roundRect(ctx, 80, 84, 14, 42, 7);
  ctx.fill();

  ctx.fillStyle = '#f5f6f8';
  ctx.font = '800 34px system-ui, -apple-system, sans-serif';
  ctx.fillText('IRONLOG', 112, 117);

  ctx.fillStyle = '#8b93a3';
  ctx.font = '600 24px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(data.dateLabel, W - 84, 115);
  ctx.textAlign = 'left';

  // Split Titel
  ctx.fillStyle = '#f5f6f8';
  ctx.font = '800 66px system-ui, -apple-system, sans-serif';
  ctx.fillText(String(data.splitTitle).slice(0, 22), 80, 226);

  // KPI Grid (2 × 2)
  const kpis = [
    ['ARBEITSSÄTZE', String(data.sets)],
    ['TONNAGE', data.volumeKg > 0 ? `${fmtNum(data.volumeKg, 0)} kg` : '–'],
    ['DAUER', data.durationLabel],
    data.kcal > 0 ? ['ENERGIE', `≈ ${fmtNum(data.kcal, 0)} kcal`] : ['ÜBUNGEN', String(data.exercises)]
  ];
  const kw = 446;
  const kh = 148;
  kpis.forEach(([lbl, val], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 80 + col * (kw + 28);
    const y = 276 + row * (kh + 24);
    ctx.fillStyle = '#0f1217';
    roundRect(ctx, x, y, kw, kh, 28);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#8b93a3';
    ctx.font = '700 20px system-ui, -apple-system, sans-serif';
    ctx.fillText(lbl, x + 28, y + 48);
    ctx.fillStyle = idx === 1 || idx === 0 ? accent : '#f5f6f8';
    ctx.font = '800 46px system-ui, -apple-system, sans-serif';
    ctx.fillText(val, x + 28, y + 110);
  });

  let cursorY = 638;

  // PR Highlights
  if (data.prs.length > 0) {
    ctx.fillStyle = `${accent}1a`;
    roundRect(ctx, 80, cursorY, W - 160, 108, 24);
    ctx.fill();
    ctx.strokeStyle = `${accent}66`;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.font = '800 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(`★ ${data.prs.length} NEUE${data.prs.length === 1 ? 'R' : ''} BESTWERT${data.prs.length === 1 ? '' : 'E'}`, 108, cursorY + 42);
    ctx.fillStyle = '#f5f6f8';
    ctx.font = '600 24px system-ui, -apple-system, sans-serif';
    const firstPr = data.prs[0];
    // Lange Übungsnamen werden gekürzt, nicht die Leistung dahinter
    const val = `${fmtNum(firstPr.weight)} × ${firstPr.reps} (${firstPr.kind === 'weight' ? 'neue Höchstlast' : `+${fmtNum(firstPr.deltaE1rm, 1)} e1RM`})`;
    const maxW = W - 216;
    const fit = (text, w) => { let s = String(text); if (ctx.measureText(s).width <= w) return s; while (s.length > 1 && ctx.measureText(`${s}…`).width > w) s = s.slice(0, -1); return `${s}…`; };
    ctx.fillText(fit(`${fit(firstPr.name, Math.max(140, maxW - ctx.measureText(`: ${val}`).width))}: ${val}`, maxW), 108, cursorY + 82);
    cursorY += 136;
  }

  // Muskel-Fokus Balken
  if (data.muscles.length) {
    ctx.fillStyle = '#8b93a3';
    ctx.font = '700 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('MUSKEL-AKTIVIERUNG', 80, cursorY + 18);
    cursorY += 44;
    const maxS = Math.max(1, ...data.muscles.map((m) => m.sets));
    data.muscles.forEach((m) => {
      ctx.fillStyle = '#d1d5db';
      ctx.font = '700 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(m.name, 80, cursorY + 24);
      ctx.fillStyle = '#181c24';
      roundRect(ctx, 280, cursorY + 4, 580, 22, 11);
      ctx.fill();
      ctx.fillStyle = accent;
      roundRect(ctx, 280, cursorY + 4, Math.max(24, (m.sets / maxS) * 580), 22, 11);
      ctx.fill();
      ctx.fillStyle = '#f5f6f8';
      ctx.textAlign = 'right';
      ctx.fillText(`${fmtNum(m.sets, 1)} ${m.sets === 1 ? 'Satz' : 'Sätze'}`, W - 80, cursorY + 24);
      ctx.textAlign = 'left';
      cursorY += 46;
    });
    cursorY += 18;
  }

  // Top-Übungen
  if (data.topExercises.length && cursorY < 1180) {
    ctx.fillStyle = '#8b93a3';
    ctx.font = '700 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('TOP-ÜBUNGEN', 80, cursorY + 18);
    cursorY += 44;
    for (const ex of data.topExercises) {
      if (cursorY > 1230) break;
      ctx.fillStyle = '#f5f6f8';
      ctx.font = '700 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(ex.name.slice(0, 34), 80, cursorY + 22);
      ctx.fillStyle = '#aab1bd';
      ctx.textAlign = 'right';
      ctx.font = '700 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(ex.bestLabel, W - 80, cursorY + 22);
      ctx.textAlign = 'left';
      cursorY += 42;
    }
  }

  // Footer
  ctx.fillStyle = '#6b7280';
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText('IRONLOG TELEMETRY · 100% OFFLINE', 80, H - 72);
}

/**
 * Akzentfarbe für die (immer dunkle) Karte. Die Akzente der hellen Farbschemata sind für hellen Grund gemacht und wären
 * auf Schwarz kaum lesbar – sie werden bei gleichem Farbton aufgehellt, bis der Kontrast reicht (≥ 6 : 1).
 * Gibt immer #rrggbb zurück (die Karte hängt Deckkraft als zwei Hex-Ziffern an).
 */
export function recapAccent(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return '#3ddc97';
  const rgb = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  const lum = (c) => { const f = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const enough = (c) => (lum(c) + 0.05) / (lum([4 / 255, 5 / 255, 7 / 255]) + 0.05) >= 6;
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const toHex = (c) => `#${c.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')).join('')}`;
  if (enough(rgb)) return toHex(rgb);
  const max = Math.max(...rgb);
  const min = Math.min(...rgb);
  const sat = max === min ? 0 : (max - min) / (1 - Math.abs(max + min - 1));
  let hue = 0;
  if (max !== min) {
    if (max === rgb[0]) hue = ((rgb[1] - rgb[2]) / (max - min) + 6) % 6;
    else if (max === rgb[1]) hue = (rgb[2] - rgb[0]) / (max - min) + 2;
    else hue = (rgb[0] - rgb[1]) / (max - min) + 4;
  }
  const fromHsl = (l) => { const c = (1 - Math.abs(2 * l - 1)) * sat; const x = c * (1 - Math.abs((hue % 2) - 1)); const b = l - c / 2; const [r, g, bl] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(hue) % 6]; return [r + b, g + b, bl + b]; };
  for (let l = (max + min) / 2 + 0.02; l <= 0.9; l += 0.02) { const c = fromHsl(l); if (enough(c)) return toHex(c); }
  return '#3ddc97';
}

export async function exportRecapPng(canvas, filename = 'ironlog-recap.png') {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== 'function') { reject(new Error('Canvas fehlt')); return; }
    canvas.toBlob((blob) => {
      if (!blob) { reject(new Error('PNG-Erzeugung fehlgeschlagen')); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      resolve(blob);
    }, 'image/png');
  });
}
