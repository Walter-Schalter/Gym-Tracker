/* ==========================================================================
   INTERAKTIVE MUSKEL-HEATMAP (Vorder- & Rückansicht)
   Aggregiert Wochen- oder 4-Wochen-Volumen in glühende SVG-Körperregionen.
   ========================================================================== */

import { CATEGORIES, DEFAULT_VOLUME_TARGETS } from './constants.js';
import { addDays, cls, dayIndex, fmtNum, html, mondayOf, plural, raw } from './utils.js';
import { calcSetVolume, isWorkingSet, isWorkoutSession } from './workout-math.js';

export const HEATMAP_MUSCLES = CATEGORIES.filter((c) => c.id !== 'Sonstiges').map((c) => ({
  id: c.id,
  name: c.name,
  defaultTarget: c.defaultTarget
}));

/**
 * Verfeinert Übungskategorie für Vorder-/Rückansicht (z. B. Quadrizeps vs. Beinbeuger/Waden, vordere vs. hintere Schulter).
 */
export function inferSubRegion(ex, fallbackCategory = 'Sonstiges') {
  const cat = (ex && ex.category) || fallbackCategory;
  const n = String((ex && ex.name) || '').toLowerCase();
  if (cat === 'Schultern') {
    if (/reverse|facepull|hinten|rear/.test(n)) return 'shoulders_back';
    return 'shoulders_front';
  }
  if (cat === 'Beine') {
    if (/beuger|curl|rdl|deadlift|kreuzheben|waden|calf|stiff/.test(n)) return 'legs_back';
    return 'legs_front';
  }
  return cat;
}

function tierFromRatio(sets, target) {
  if (sets <= 0) return 0;
  const r = target > 0 ? sets / target : 1;
  if (r < 0.45) return 1;
  if (r < 0.85) return 2;
  if (r < 1.1) return 3;
  return 4;
}

/**
 * Berechnet Volumen, Tonnage, Übungen und Hitze-Stufe (0..4) je Muskelgruppe.
 */
export function computeMuscleHeatmap({ sessions, exercises, machines, volumeTargets, today, range = 'week' }) {
  const from = range === '4w' ? addDays(today, -27) : mondayOf(today);
  const targetMult = range === '4w' ? 4 : 1;
  const exMap = new Map((exercises || []).map((e) => [e.id, e]));
  const machMap = new Map((machines || []).map((m) => [m.id, m]));

  const stats = new Map();
  for (const m of HEATMAP_MUSCLES) {
    const baseTarget = Number(volumeTargets && volumeTargets[m.id]);
    const target = (Number.isFinite(baseTarget) && baseTarget >= 0 ? baseTarget : m.defaultTarget) * targetMult;
    stats.set(m.id, {
      id: m.id,
      name: m.name,
      sets: 0,
      directSets: 0,
      indirectSets: 0,
      target,
      tonnageKg: 0,
      lastDate: null,
      exSets: new Map()
    });
  }

  const subSets = {
    shoulders_front: 0,
    shoulders_back: 0,
    legs_front: 0,
    legs_back: 0
  };

  for (const sess of sessions || []) {
    if (!isWorkoutSession(sess) || sess.date < from || sess.date > today) continue;
    for (const entry of sess.entries || []) {
      const ex = exMap.get(entry.exerciseId);
      const cat = (ex && ex.category) || 'Sonstiges';
      const mach = machMap.get(entry.machineId);
      const unit = (mach && mach.unit) || entry.unit || 'kg';
      let entryWork = 0;
      let entryKg = 0;
      for (const s of entry.sets || []) {
        if (!isWorkingSet(s)) continue;
        entryWork++;
        if (unit === 'kg') entryKg += calcSetVolume(s);
      }
      if (!entryWork) continue;

      const exName = (ex && ex.name) || entry.exerciseName || 'Übung';
      const bucket = stats.get(cat);
      if (bucket) {
        bucket.sets += entryWork;
        bucket.directSets += entryWork;
        bucket.tonnageKg += entryKg;
        if (!bucket.lastDate || sess.date > bucket.lastDate) bucket.lastDate = sess.date;

        const prevEx = bucket.exSets.get(exName) || { total: 0, direct: 0, indirect: 0 };
        prevEx.total += entryWork;
        prevEx.direct += entryWork;
        bucket.exSets.set(exName, prevEx);

        const sub = inferSubRegion(ex, cat);
        if (sub in subSets) subSets[sub] += entryWork;
      }

      if (ex && Array.isArray(ex.secondaryCategories)) {
        const addHalf = entryWork * 0.5;
        for (const secCat of ex.secondaryCategories) {
          if (!secCat || secCat === cat) continue;
          const secBucket = stats.get(secCat);
          if (!secBucket) continue;
          secBucket.sets += addHalf;
          secBucket.indirectSets += addHalf;
          if (!secBucket.lastDate || sess.date > secBucket.lastDate) secBucket.lastDate = sess.date;

          const prevSecEx = secBucket.exSets.get(exName) || { total: 0, direct: 0, indirect: 0 };
          prevSecEx.total += addHalf;
          prevSecEx.indirect += addHalf;
          secBucket.exSets.set(exName, prevSecEx);

          if (secCat === 'Schultern') {
            const subKey = cat === 'Brust' ? 'shoulders_front' : cat === 'Rücken' ? 'shoulders_back' : inferSubRegion({ category: 'Schultern', name: exName });
            if (subKey in subSets) subSets[subKey] += addHalf;
          } else if (secCat === 'Beine') {
            const subKey = cat === 'Po' ? 'legs_back' : inferSubRegion({ category: 'Beine', name: exName });
            if (subKey in subSets) subSets[subKey] += addHalf;
          }
        }
      }
    }
  }

  const muscles = {};
  for (const [id, st] of stats.entries()) {
    const sets = Math.round(st.sets * 10) / 10;
    const directSets = Math.round(st.directSets * 10) / 10;
    const indirectSets = Math.round(st.indirectSets * 10) / 10;
    const pct = st.target > 0 ? Math.min(200, Math.round((sets / st.target) * 100)) : (sets > 0 ? 100 : 0);
    const tier = tierFromRatio(sets, st.target);
    const daysSince = st.lastDate ? Math.max(0, dayIndex(today) - dayIndex(st.lastDate)) : null;
    const topExercises = Array.from(st.exSets.entries())
      .map(([name, v]) => ({
        name,
        sets: Math.round(v.total * 10) / 10,
        direct: Math.round(v.direct * 10) / 10,
        indirect: Math.round(v.indirect * 10) / 10
      }))
      .sort((a, b) => b.sets - a.sets)
      .slice(0, 4);
    muscles[id] = {
      id,
      name: st.name,
      sets,
      directSets,
      indirectSets,
      target: st.target,
      pct,
      tier,
      tonnageKg: Math.round(st.tonnageKg),
      lastDate: st.lastDate,
      daysSince,
      topExercises
    };
  }

  return { range, from, today, muscles, subSets };
}

/**
 * Duale SVG-Anatomie (Vorder- und Rückansicht) mit anklickbaren Muskelregionen.
 */
export function renderHeatmapSvg(data, selectedId = 'Brust') {
  const tierOf = (id, subKey = null) => {
    const m = data.muscles[id];
    if (!m) return 0;
    if (subKey && data.subSets[subKey] === 0 && m.sets > 0) {
      return Math.max(1, m.tier - 1); // Sekundärbelastung sichtbar halten
    }
    return m.tier;
  };
  const rAttr = (muscleId, subKey = null) => {
    const t = tierOf(muscleId, subKey);
    const sel = selectedId === muscleId ? ' is-selected' : '';
    return `class="hm-region hm-t${t}${sel}" data-act="hm-select" data-muscle="${muscleId}" role="button" tabindex="0" aria-label="${muscleId}: ${data.muscles[muscleId]?.sets || 0} Sätze"`;
  };

  const frontSvg = `
    <svg class="hm-svg" viewBox="0 0 180 340" aria-label="Muskel-Heatmap Vorderansicht">
      <!-- Körpersilhouette Vorne -->
      <circle class="hm-sil" cx="90" cy="28" r="18"/>
      <path class="hm-sil" d="M77 45 L103 45 L108 58 L138 66 L146 135 L138 190 L127 190 L122 130 L118 190 L124 316 L102 316 L94 214 L86 214 L78 316 L56 316 L62 190 L58 130 L53 190 L42 190 L34 135 L42 66 L72 58 Z"/>
      <!-- Schultern (vorne) -->
      <path ${rAttr('Schultern', 'shoulders_front')} d="M44 68 C48 56 64 56 69 68 L66 88 L43 85 Z"/>
      <path ${rAttr('Schultern', 'shoulders_front')} d="M136 68 C132 56 116 56 111 68 L114 88 L137 85 Z"/>
      <!-- Brust -->
      <path ${rAttr('Brust')} d="M68 68 C78 65 86 68 88 74 L88 104 C76 107 63 102 60 91 Z"/>
      <path ${rAttr('Brust')} d="M112 68 C102 65 94 68 92 74 L92 104 C104 107 117 102 120 91 Z"/>
      <!-- Bizeps -->
      <path ${rAttr('Bizeps')} d="M42 88 L59 90 L56 130 L40 128 Z"/>
      <path ${rAttr('Bizeps')} d="M138 88 L121 90 L124 130 L140 128 Z"/>
      <!-- Bauch -->
      <rect ${rAttr('Bauch')} x="71" y="109" width="38" height="62" rx="10"/>
      <!-- Beine (Quads) -->
      <path ${rAttr('Beine', 'legs_front')} d="M61 182 L87 186 L84 260 L60 256 Z"/>
      <path ${rAttr('Beine', 'legs_front')} d="M119 182 L93 186 L96 260 L120 256 Z"/>
    </svg>`;

  const backSvg = `
    <svg class="hm-svg" viewBox="0 0 180 340" aria-label="Muskel-Heatmap Rückansicht">
      <!-- Körpersilhouette Hinten -->
      <circle class="hm-sil" cx="90" cy="28" r="18"/>
      <path class="hm-sil" d="M77 45 L103 45 L108 58 L138 66 L146 135 L138 190 L127 190 L122 130 L118 190 L124 316 L102 316 L94 214 L86 214 L78 316 L56 316 L62 190 L58 130 L53 190 L42 190 L34 135 L42 66 L72 58 Z"/>
      <!-- Schultern (hinten) -->
      <path ${rAttr('Schultern', 'shoulders_back')} d="M44 68 C48 56 64 56 69 68 L66 86 L43 84 Z"/>
      <path ${rAttr('Schultern', 'shoulders_back')} d="M136 68 C132 56 116 56 111 68 L114 86 L137 84 Z"/>
      <!-- Rücken (Trapez + Lat) -->
      <path ${rAttr('Rücken')} d="M71 58 L109 58 L120 92 L106 146 L74 146 L60 92 Z"/>
      <!-- Trizeps -->
      <path ${rAttr('Trizeps')} d="M42 88 L59 90 L56 130 L40 128 Z"/>
      <path ${rAttr('Trizeps')} d="M138 88 L121 90 L124 130 L140 128 Z"/>
      <!-- Po / Gesäß -->
      <path ${rAttr('Po')} d="M62 156 L88 156 L88 194 L59 190 Z"/>
      <path ${rAttr('Po')} d="M118 156 L92 156 L92 194 L121 190 Z"/>
      <!-- Beine (Beinbeuger & Waden) -->
      <path ${rAttr('Beine', 'legs_back')} d="M61 198 L87 200 L84 256 L61 254 Z"/>
      <path ${rAttr('Beine', 'legs_back')} d="M119 198 L93 200 L96 256 L119 254 Z"/>
      <path ${rAttr('Beine', 'legs_back')} d="M62 264 L82 264 L78 308 L64 308 Z"/>
      <path ${rAttr('Beine', 'legs_back')} d="M118 264 L98 264 L102 308 L116 308 Z"/>
    </svg>`;

  return { frontSvg, backSvg };
}

export function renderHeatmapCard(data, { range = 'week', selectedId = 'Brust' } = {}) {
  const activeId = data.muscles[selectedId] ? selectedId : 'Brust';
  const cur = data.muscles[activeId];
  const { frontSvg, backSvg } = renderHeatmapSvg(data, activeId);
  const tierColors = ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)', 'var(--heat-4)'];
  const recencyText = cur.daysSince === null
    ? 'Noch nicht'
    : (cur.daysSince === 0 ? 'Heute' : cur.daysSince === 1 ? 'Gestern' : `vor ${cur.daysSince} T.`);

  return html`
    <div class="hm-card">
      <div class="hm-top">
        <span class="card-sub">${range === 'week' ? 'Laufende Woche vs. Wochenziel' : 'Letzte 28 Tage (4× Wochenziel)'}</span>
        <div class="hm-range" role="group" aria-label="Zeitraum Muskel-Heatmap" style="--seg-n:2;--seg-i:${range === '4w' ? 1 : 0}">
          <button type="button" class="${cls('hm-range-btn', range === 'week' && 'is-active')}" data-act="hm-range" data-v="week">Woche</button>
          <button type="button" class="${cls('hm-range-btn', range === '4w' && 'is-active')}" data-act="hm-range" data-v="4w">4 Wochen</button>
        </div>
      </div>

      <div class="hm-wrap">
        <div class="hm-side">
          <span class="hm-side-lbl">Vorne</span>
          ${raw(frontSvg)}
        </div>
        <div class="hm-side">
          <span class="hm-side-lbl">Hinten</span>
          ${raw(backSvg)}
        </div>
      </div>

      <div class="hm-legend">
        <span>Tippe auf einen Muskel für Details</span>
        <span class="hm-scale" aria-hidden="true">
          <span>0</span>
          ${tierColors.map((c) => html`<i style="background:${c}"></i>`)}
          <span>100%+</span>
        </span>
      </div>

      <div class="hm-chips" role="group" aria-label="Muskelgruppe wählen">
        ${HEATMAP_MUSCLES.map((m) => {
          const ms = data.muscles[m.id];
          return html`
            <button type="button" class="${cls('hm-chip', m.id === activeId && 'is-selected')}" data-act="hm-select" data-muscle="${m.id}">
              <i class="hm-chip-dot" style="background:${tierColors[ms.tier]}"></i>
              <span>${m.name}</span>
              <span class="num">${fmtNum(ms.sets, 1)}</span>
            </button>`;
        })}
      </div>

      <div class="hm-detail" aria-live="polite">
        <div class="hm-detail-head">
          <h3>${cur.name}</h3>
          <span class="badge badge--accent num">${cur.pct} % vom Ziel</span>
        </div>
        <div class="hm-detail-kpis num">
          <div class="hm-kpi"><span>Arbeitssätze</span><b>${fmtNum(cur.sets, 1)} / ${cur.target}</b>${cur.indirectSets > 0 ? html`<small>${fmtNum(cur.directSets, 1)} direkt · +${fmtNum(cur.indirectSets, 1)} sek.</small>` : ''}</div>
          <div class="hm-kpi"><span>Tonnage</span><b>${cur.tonnageKg ? `${fmtNum(cur.tonnageKg, 0)} kg` : '–'}</b></div>
          <div class="hm-kpi"><span>Zuletzt</span><b>${recencyText}</b></div>
        </div>
        ${cur.topExercises.length
          ? html`<div class="hm-ex-list">${cur.topExercises.map((x) => html`
              <div class="hm-ex-item"><span>${x.indirect > 0 ? `${x.name} (+${fmtNum(x.indirect, 1)} S. sek.)` : x.name}</span><b class="num">${fmtNum(x.sets, 1)} ${x.sets === 1 ? 'Satz' : 'Sätze'}</b></div>`)}</div>`
          : html`<p class="hint" style="margin:0">In diesem Zeitraum noch keine Arbeitssätze für ${cur.name}.</p>`}
      </div>
    </div>`;
}
