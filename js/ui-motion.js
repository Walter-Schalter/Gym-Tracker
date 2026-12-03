/* ==========================================================================
   MOTION ENGINE: ANIMIERTE ZAHLEN & LIVE-PR-EFFEKTE
   ========================================================================== */

import { fmtNum, prefersReducedMotion } from './utils.js';

const lastAnimated = new WeakMap();
const seenRings = new WeakSet();

/**
 * Interpoliert Elemente mit [data-anim-num] weich von ihrem Vorwert zum Zielwert.
 */
export function animateNumbers(root) {
  if (!root || prefersReducedMotion()) return;
  const nodes = root.querySelectorAll('[data-anim-num]');
  for (const el of nodes) {
    const target = Number(el.dataset.animNum);
    const digits = Number(el.dataset.animDigits) || 0;
    if (!Number.isFinite(target)) continue;
    const prev = lastAnimated.has(el) ? lastAnimated.get(el) : null;
    if (prev === target) continue;
    lastAnimated.set(el, target);
    if (prev === null || Math.abs(target - prev) < 0.01) continue;

    const start = performance.now();
    const dur = 360;
    const step = (now) => {
      if (!el.isConnected) return;
      const t = Math.min(1, (now - start) / dur);
      const ease = 1 - (1 - t) ** 4;
      const val = prev + (target - prev) * ease;
      el.textContent = fmtNum(digits ? Math.round(val * 10 ** digits) / 10 ** digits : Math.round(val), digits);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

/**
 * Animiert neu erschienene Fortschrittsringe geschmeidig von 0 auf den Ziel-Offset.
 */
export function animateRings(root) {
  if (!root || prefersReducedMotion()) return;
  const rings = root.querySelectorAll('.ring:not(.is-zero) .ring-fill');
  for (const fill of rings) {
    const svg = fill.closest('svg');
    if (!svg || seenRings.has(svg)) continue;
    seenRings.add(svg);
    const dashArray = fill.getAttribute('stroke-dasharray');
    const targetOffset = fill.getAttribute('stroke-dashoffset');
    if (!dashArray || targetOffset === null) continue;
    fill.style.transition = 'none';
    fill.setAttribute('stroke-dashoffset', dashArray);
    requestAnimationFrame(() => {
      if (!fill.isConnected) return;
      fill.style.transition = '';
      fill.setAttribute('stroke-dashoffset', targetOffset);
    });
  }
}

/**
 * Löst eine sichtbare OLED-Schockwelle + Trophy-Label über dem abgehakten Satz aus.
 */
export function triggerPrBurst(anchorEl, label = 'NEUER PR!', fallbackPoint = null) {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  // Klappt die Übung nach dem letzten Satz zu, ist der Haken nicht mehr sichtbar – dann gilt die Stelle des Antippens
  const rect = anchorEl && anchorEl.isConnected ? anchorEl.getBoundingClientRect() : null;
  const visible = rect && (rect.width || rect.height);
  if (!visible && !fallbackPoint) return;
  const cx = Math.round(visible ? rect.left + rect.width / 2 : fallbackPoint.x);
  const cy = Math.round(visible ? rect.top + rect.height / 2 : fallbackPoint.y);

  const ring = document.createElement('span');
  ring.className = 'pr-burst-ring';
  ring.style.left = `${cx}px`;
  ring.style.top = `${cy}px`;

  const badge = document.createElement('span');
  badge.className = 'pr-burst-label';
  badge.style.left = `${Math.min(window.innerWidth - 80, Math.max(70, cx))}px`;
  badge.style.top = `${Math.max(44, cy - 18)}px`;
  badge.textContent = `★ ${label}`;

  document.body.append(ring, badge);
  setTimeout(() => {
    ring.remove();
    badge.remove();
  }, 1150);
}
