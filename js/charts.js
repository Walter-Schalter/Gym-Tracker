/* ==========================================================================
   09 · DIAGRAMM
   Abhängigkeitsfreies SVG-Liniendiagramm mit Fadenkreuz-Scrubber & OLED-Glow.
   ========================================================================== */

import { DAY_MS, MONTHS_SHORT } from './constants.js';
import { clamp, esc, fmtDate } from './utils.js';

export const VIZ_COLORS = ['var(--accent)', '#38bdf8', '#f472b6', '#fbbf24', '#2dd4bf', '#fb923c', '#a3e635', '#fb7185'];
export const vizColor = (slot) => VIZ_COLORS[slot % VIZ_COLORS.length];

function niceStep(span, target) {
  const rawStep = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const n = rawStep / mag;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return step * mag;
}

function niceScale(min, max, target = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, ticks: [0, 1] };
  let lo = min;
  let hi = max;
  if (lo === hi) { const pad = Math.max(1, Math.abs(lo) * 0.1); lo -= pad; hi += pad; }
  const pad = (hi - lo) * 0.08;
  const step = niceStep(hi - lo + 2 * pad, target);
  let a = Math.floor((lo - pad) / step) * step;
  const b = Math.ceil((hi + pad) / step) * step;
  if (min >= 0 && a < 0) a = 0;
  const ticks = [];
  for (let v = a; v <= b + step / 1000; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { lo: a, hi: b, ticks };
}

function timeTicks(xMin, xMax, maxTicks) {
  const start = new Date(xMin);
  const end = new Date(xMax);
  const out = (list, fmt) => list.filter((t) => t >= xMin && t <= xMax).map((t) => ({ t, label: fmt(new Date(t)) }));
  const dayFmt = (d) => `${d.getDate()}.${d.getMonth() + 1}.`;
  const monFmt = (d) => (d.getMonth() === 0 ? `${MONTHS_SHORT[0]} ${String(d.getFullYear()).slice(-2)}` : MONTHS_SHORT[d.getMonth()]);
  const candidates = [];

  for (const stepDays of [1, 2, 7, 14]) {
    const list = [];
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12);
    if (stepDays >= 7) while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
    for (; d.getTime() <= xMax; d.setDate(d.getDate() + stepDays)) list.push(d.getTime());
    candidates.push(out(list, dayFmt));
  }
  for (const stepMonths of [1, 3, 6]) {
    const list = [];
    const d = new Date(start.getFullYear(), start.getMonth(), 1, 12);
    while (d.getMonth() % stepMonths !== 0) d.setMonth(d.getMonth() + 1);
    for (; d.getTime() <= xMax; d.setMonth(d.getMonth() + stepMonths)) list.push(d.getTime());
    candidates.push(out(list, monFmt));
  }
  const years = [];
  for (let y = start.getFullYear(); y <= end.getFullYear() + 1; y++) years.push(new Date(y, 0, 1, 12).getTime());
  candidates.push(out(years, (d) => String(d.getFullYear())));

  return candidates.find((c) => c.length >= 2 && c.length <= maxTicks) || candidates.find((c) => c.length <= maxTicks && c.length >= 1) || [];
}

export function renderLineChart(host, cfg) {
  if (!host) return;
  host._cfg = cfg;
  if (!host._ro && 'ResizeObserver' in window) {
    host._ro = new ResizeObserver(() => {
      if (host._cfg && host.isConnected && host.clientWidth && host.clientWidth !== host._w) drawLineChart(host);
    });
    host._ro.observe(host);
  }
  if (!host._bound) bindChartEvents(host);
  drawLineChart(host);
}

function drawLineChart(host) {
  const cfg = host._cfg;
  const series = cfg.series.filter((s) => s.points.length > 0);
  host._w = host.clientWidth;
  host._active = -1;

  if (!series.length) {
    host.removeAttribute('tabindex');
    host.removeAttribute('role');
    host.textContent = '';
    const empty = document.createElement('div');
    empty.className = 'chart-empty';
    empty.textContent = cfg.emptyText || 'Keine Daten im gewählten Zeitraum.';
    host.appendChild(empty);
    host._geo = null;
    return;
  }

  const W = Math.max(240, host.clientWidth || 320);
  const H = cfg.height || 220;
  const all = series.flatMap((s) => s.points);
  const y = niceScale(Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.y)));
  const yLabels = y.ticks.map(cfg.formatTick);
  const mL = Math.ceil(Math.max(...yLabels.map((l) => l.length)) * 6.6) + 12;
  const mR = 16;
  const mT = 24;
  const mB = 28;
  const pw = W - mL - mR;
  const ph = H - mT - mB;
  const xMin = cfg.xMin;
  const xMax = Math.max(cfg.xMax, xMin + DAY_MS);
  const sx = (t) => mL + ((t - xMin) / (xMax - xMin)) * pw;
  const sy = (v) => mT + (1 - (v - y.lo) / (y.hi - y.lo || 1)) * ph;
  const r1 = (n) => Math.round(n * 10) / 10;
  const single = series.length === 1;
  const gradId = `cg_${Math.random().toString(36).slice(2, 7)}`;

  let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" aria-hidden="true">`;
  if (single) {
    const c2 = series[0].color === 'var(--accent)' ? 'var(--accent-2)' : series[0].color;
    svg += `<defs>`
      + `<linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">`
      + `<stop offset="0%" stop-color="${series[0].color}" stop-opacity="0.22"/>`
      + `<stop offset="55%" stop-color="${c2}" stop-opacity="0.07"/>`
      + `<stop offset="100%" stop-color="${c2}" stop-opacity="0"/>`
      + `</linearGradient>`
      + `<linearGradient id="${gradId}_ln" gradientUnits="userSpaceOnUse" x1="${mL}" y1="0" x2="${W - mR}" y2="0">`
      + `<stop offset="0%" stop-color="${series[0].color}"/>`
      + `<stop offset="100%" stop-color="${c2}"/>`
      + `</linearGradient>`
      + `</defs>`;
  }

  y.ticks.forEach((v, i) => {
    const yy = r1(sy(v));
    svg += `<line class="${i === 0 ? 'chart-axis' : 'chart-grid'}" x1="${mL}" x2="${W - mR}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text class="chart-tick" x="${mL - 8}" y="${yy + 4}" text-anchor="end">${esc(yLabels[i])}</text>`;
  });
  const ticks = timeTicks(xMin, xMax, Math.max(2, Math.floor(pw / 58)));
  ticks.forEach((tk) => {
    const xx = r1(sx(tk.t));
    const anchor = xx < mL + 18 ? 'start' : xx > W - mR - 18 ? 'end' : 'middle';
    svg += `<text class="chart-tick" x="${xx}" y="${H - 8}" text-anchor="${anchor}">${esc(tk.label)}</text>`;
  });

  series.forEach((s) => {
    const pts = s.points.map((p) => [r1(sx(p.t)), r1(sy(p.y))]);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
    if (single && pts.length > 1) {
      const base = r1(sy(y.lo));
      svg += `<path d="${d}L${pts[pts.length - 1][0]} ${base}L${pts[0][0]} ${base}Z" fill="url(#${gradId})"/>`;
    }
    if (pts.length > 1) svg += `<path class="chart-line" d="${d}" stroke="${single ? `url(#${gradId}_ln)` : s.color}"/>`;
    const dense = pts.length > 26;
    pts.forEach((p, i) => {
      if (dense && i !== pts.length - 1) return;
      svg += `<circle class="chart-dot" cx="${p[0]}" cy="${p[1]}" r="3.6" fill="${s.color}"/>`;
    });
  });

  if (single) {
    const s = series[0];
    const last = s.points[s.points.length - 1];
    const lx = sx(last.t);
    const ly = sy(last.y);
    const anchor = lx > W - mR - 34 ? 'end' : 'middle';
    svg += `<text class="chart-endlabel" x="${r1(anchor === 'end' ? Math.min(W - 2, lx + 6) : lx)}" y="${r1(Math.max(12, ly - 11))}" text-anchor="${anchor}">${esc(cfg.formatValue(last.y))}</text>`;
  }

  svg += `<g class="chart-active" visibility="hidden"><line class="chart-cross" y1="${mT - 6}" y2="${H - mB}"/>`;
  series.forEach((s) => { svg += `<circle class="chart-dot" r="5.5" fill="${s.color}" data-series="${esc(s.id)}"/>`; });
  svg += '</g></svg>';

  host.innerHTML = `${svg}<div class="chart-tip" role="status"></div>`;

  const xs = Array.from(new Set(all.map((p) => p.t))).sort((a, b) => a - b);
  host._geo = { W, H, mL, mR, mT, mB, sx, sy, xs, series, y };
  host.setAttribute('tabindex', '0');
  host.setAttribute('role', 'group');
  const first = all.reduce((a, p) => (p.t < a.t ? p : a), all[0]);
  const lastP = all.reduce((a, p) => (p.t >= a.t ? p : a), all[0]);
  host.setAttribute('aria-label',
    `${cfg.label || 'Verlauf'}: ${all.length} Messpunkte von ${fmtDate(first.date, 'numeric')} bis ${fmtDate(lastP.date, 'numeric')}. `
    + 'Mit den Pfeiltasten links und rechts einzelne Werte ansehen. Alle Werte stehen auch in der Liste darunter.');
}

function setChartActive(host, idx) {
  const geo = host._geo;
  if (!geo) return;
  const group = host.querySelector('.chart-active');
  const tip = host.querySelector('.chart-tip');
  const endLabel = host.querySelector('.chart-endlabel');
  if (idx < 0 || idx >= geo.xs.length) {
    host._active = -1;
    if (group) group.setAttribute('visibility', 'hidden');
    if (tip) tip.classList.remove('is-on');
    if (endLabel) endLabel.removeAttribute('visibility');
    return;
  }
  if (endLabel) endLabel.setAttribute('visibility', 'hidden');
  if (idx === host._active) return;
  host._active = idx;
  const t = geo.xs[idx];
  const x = geo.sx(t);
  group.setAttribute('visibility', 'visible');
  const cross = group.querySelector('.chart-cross');
  cross.setAttribute('x1', x);
  cross.setAttribute('x2', x);

  const rows = [];
  geo.series.forEach((s, i) => {
    const dot = group.querySelectorAll('circle')[i];
    const hits = s.points.filter((q) => q.t === t);
    const p = hits.length ? hits[hits.length - 1] : null;
    if (!p) { dot.setAttribute('visibility', 'hidden'); return; }
    dot.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x);
    dot.setAttribute('cy', geo.sy(p.y));
    rows.push({ s, p });
  });

  tip.textContent = '';
  const dateEl = document.createElement('div');
  dateEl.className = 'chart-tip-date';
  dateEl.textContent = rows.length ? fmtDate(rows[0].p.date, 'medium') : '';
  tip.appendChild(dateEl);
  rows.forEach(({ s, p }) => {
    const row = document.createElement('div');
    row.className = 'chart-tip-row';
    const key = document.createElement('span');
    key.className = 'chart-tip-key';
    key.style.background = s.color;
    const val = document.createElement('span');
    val.className = 'chart-tip-val';
    val.textContent = host._cfg.formatValue(p.y);
    row.append(key, val);
    if (geo.series.length > 1) {
      const name = document.createElement('span');
      name.className = 'chart-tip-name';
      name.textContent = s.name;
      row.appendChild(name);
    }
    tip.appendChild(row);
    if (geo.series.length === 1 && p.tip) {
      const extra = document.createElement('div');
      extra.className = 'chart-tip-extra';
      extra.textContent = p.tip;
      tip.appendChild(extra);
    }
  });
  tip.classList.add('is-on');
  const tw = tip.offsetWidth;
  const left = x > geo.W / 2 ? x - tw - 12 : x + 12;
  tip.style.transform = `translate3d(${Math.round(clamp(left, 0, Math.max(0, host.clientWidth - tw)))}px, 0, 0)`;
}

function bindChartEvents(host) {
  host._bound = true;
  const pick = (e) => {
    const geo = host._geo;
    if (!geo) return;
    const rect = host.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (geo.W / rect.width);
    let best = 0;
    let bestDist = Infinity;
    geo.xs.forEach((t, i) => {
      const dist = Math.abs(geo.sx(t) - x);
      if (dist < bestDist) { bestDist = dist; best = i; }
    });
    setChartActive(host, best);
  };
  host.addEventListener('pointerdown', pick);
  host.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons || e.pressure > 0) pick(e); });
  host.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') setChartActive(host, -1); });
  host.addEventListener('keydown', (e) => {
    const geo = host._geo;
    if (!geo) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const cur = host._active < 0 ? (e.key === 'ArrowLeft' ? geo.xs.length : -1) : host._active;
      setChartActive(host, clamp(cur + (e.key === 'ArrowRight' ? 1 : -1), 0, geo.xs.length - 1));
    } else if (e.key === 'Escape') {
      setChartActive(host, -1);
    }
  });
  host.addEventListener('focus', () => { if (host._geo && host._active < 0 && host.matches(':focus-visible')) setChartActive(host, host._geo.xs.length - 1); });
  host.addEventListener('blur', () => setChartActive(host, -1));
}
