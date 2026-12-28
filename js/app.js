/* ==========================================================================
   IRONLOG 4.0 · MAIN APPLICATION MODULE
   ========================================================================== */

import {
  APP_VERSION, APP_BUILD, BACKUP_APP_ID, BACKUP_VERSION, DAY_MS, MAX_TIMER_SEC,
  WEEKDAYS_SHORT, MONTHS, MONTHS_SHORT, SET_TYPES, SET_TYPE_NAMES, SKIP_KINDS, SKIP_META,
  CATEGORIES, CATEGORY_IDS, TARGET_CATEGORIES, DEFAULT_VOLUME_TARGETS,
  THEME_KEY, THEMES, themeById, CHANGELOG,
  INITIAL_EXERCISES, INITIAL_MACHINES, INITIAL_SPLITS
} from './constants.js';
import {
  $, $$, esc, SafeHtml, raw, html, cls, icon,
  pad2, toIso, todayIso, ISO_RE, parseIso, isValidIso, addDays, weekdayOf, mondayOf, isoTs, dayIndex, isoWeek,
  fmtDate, relativeDay, fmtWeekRange, fmtAgo,
  fmtNum, numToInput, parseNum, parseKcal, clamp, meanOf, plural,
  uid, clone, debounce, prefersReducedMotion, haptic, ringSvg, patch
} from './utils.js';
import { Storage } from './storage.js';
import {
  fmtSinceSet, lastSetDoneAt, sinceSetEntry,
  isRealSet, realSets, isWorkingSet, isWorkoutSession, unitLabel,
  DEFAULT_BW_PCT, DEFAULT_BW_CLOTHING_KG, BW_BELT_KG,
  readBwFields, resolveBwConfig, calcBodyweightBase, calcBodyweightTotal, isBwTotalSet,
  effectiveReps, calcE1RM, calcSetVolume,
  capForgottenTimer as _capForgottenTimer,
  fmtTimer, fmtDurationShort, fmtDurationText, SPLIT_SEPARATOR, shortSplitName,
  WEEKDAY_WORDS, WEEKDAY_CONNECTORS, weekdaysInName, splitWeekdays,
  detectSetPR, sessionPRs, calcMuscleSymmetry, calcConsistencyTelemetry
} from './workout-math.js';
import { VIZ_COLORS, vizColor, renderLineChart } from './charts.js';
import { computeMuscleHeatmap, renderHeatmapCard } from './heatmap.js';
import { RECAP_STYLES, buildRecapData, renderRecapCanvas, exportRecapPng, recapAccent } from './recap.js';
import { normMealTemplate, normTemplateList, templateTotals } from './meal-templates.js';
import { parseNutriText } from './nutri-paste.js';
import { animateNumbers, animateRings, triggerPrBurst } from './ui-motion.js';
import { computeWeekReview, listAvailableWeeks } from './week-review.js';

const capForgottenTimer = (d = S.draft) => _capForgottenTimer(d);

/* ==========================================================================
   03 · ZUSTAND
   Zentraler App-Zustand, schnelle Nachschlage-Indizes und das robuste Laden
   (inkl. Normalisierung alter oder beschädigter Datensätze).
   ========================================================================== */

const S = {
  exercises: [],
  machines: [],
  splits: [],
  sessions: [],
  drafts: {},                 // nur Entwürfe mit echten Eingaben: { "<datum>_<splitId>": draft }
  volumeTargets: { ...DEFAULT_VOLUME_TARGETS },
  draft: null,                // aktuell im Training-Tab geöffneter Entwurf
  lastBackupAt: null,
  preUpdate: null,            // { takenAt, counts } – Sicherung des Standes vor dem Update auf Version 2
  lsOrphans: null,            // Einträge, die nur im alten Ersatzspeicher (localStorage) liegen
  ui: {
    tab: 'workout',
    statsTab: 'overview',     // overview | progress | body | history
    body: { open: new Set(), limit: 20, listOpen: false, legendOpen: false, figInfo: false, info: false, viz: null, hmRange: 'week', hmMuscle: 'Brust' },
    planTab: 'plan',          // plan | library | goals
    info: new Set(),          // geöffnete ⓘ-Erklärungen
    nutri: { tab: 'track', date: null, detail: null, goalHistOpen: false, weightOpen: false, filter: 'all', pickLimit: 40, range: '7', from: null, to: null, metric: 'kcal', bar: null, open: new Set(), listLimit: 30 },
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    prog: {
      view: 'week',
      exerciseId: null, filter: 'AUTO', metric: 'e1rm', range: '1M', listLimit: 40,
      weekMonday: null, compareMode: 'prev', compareMonday: null, exFilter: 'all', exOpen: new Set(),
      grpClosed: new Set()
    },
    folds: new Set(),
    historyLimit: 40,
    historyOpen: new Set(),
    planOpen: new Set(),
    libOpen: new Set()
  }
};

/* ---------- Indizes --------------------------------------------------------
   Vorher wurde bei jedem Rendern für jede Übung der komplette Verlauf linear
   durchsucht. Die Indizes werden nur neu aufgebaut, wenn sich Daten ändern. */
const Idx = {
  dirty: true,
  exById: new Map(),
  machById: new Map(),
  machByEx: new Map(),
  sessByDate: new Map(),
  perf: new Map(),      // "exId|machId" → [{date, sessionId, sets}] (neueste zuerst)
  usedByEx: new Map(),  // exId → [{date, machineId}] (neueste zuerst)
  firstLogDate: null,

  touch() { this.dirty = true; },

  ensure() {
    if (!this.dirty) return;
    this.exById = new Map(S.exercises.map((e) => [e.id, e]));
    this.machById = new Map(S.machines.map((m) => [m.id, m]));
    this.machByEx = new Map();
    for (const m of S.machines) {
      if (!this.machByEx.has(m.exerciseId)) this.machByEx.set(m.exerciseId, []);
      this.machByEx.get(m.exerciseId).push(m);
    }
    for (const list of this.machByEx.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'de'));

    this.sessByDate = new Map();
    this.perf = new Map();
    this.usedByEx = new Map();
    this.firstLogDate = null;
    for (const sess of S.sessions) { // S.sessions ist absteigend sortiert
      if (!this.sessByDate.has(sess.date)) this.sessByDate.set(sess.date, []);
      this.sessByDate.get(sess.date).push(sess);
      if (!this.firstLogDate || sess.date < this.firstLogDate) this.firstLogDate = sess.date;
      const mergedInSess = new Map();
      for (const entry of sess.entries) {
        const real = realSets(entry);
        if (!real.length) continue; // Einträge ohne Werte liefern keine Vorwerte
        const key = `${entry.exerciseId}|${entry.machineId}`;
        if (!mergedInSess.has(key)) {
          const rec = { date: sess.date, sessionId: sess.id, splitName: sess.splitName, sets: [] };
          mergedInSess.set(key, rec);
          if (!this.perf.has(key)) this.perf.set(key, []);
          this.perf.get(key).push(rec);
          if (!this.usedByEx.has(entry.exerciseId)) this.usedByEx.set(entry.exerciseId, []);
          this.usedByEx.get(entry.exerciseId).push({ date: sess.date, machineId: entry.machineId });
        }
        mergedInSess.get(key).sets.push(...real);
      }
    }
    this.dirty = false;
  },

  ex(id) { this.ensure(); return this.exById.get(id) || null; },
  mach(id) { this.ensure(); return this.machById.get(id) || null; },
  machinesOf(exId) { this.ensure(); return this.machByEx.get(exId) || []; },
  sessionsOn(date) { this.ensure(); return this.sessByDate.get(date) || []; },
  perfList(exId, machId) { this.ensure(); return this.perf.get(`${exId}|${machId}`) || []; },
  usedList(exId) { this.ensure(); return this.usedByEx.get(exId) || []; },
  firstLog() { this.ensure(); return this.firstLogDate; }
};

function sortSessions() {
  S.sessions.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (b.timestamp || 0) - (a.timestamp || 0);
  });
}

function normalizeSplitOrder() {
  S.splits.forEach((s, i) => { s.order = i + 1; });
}

/** Sortierung der alten Version (Wochentag aus ID/Name, dann order) – nur für die einmalige Übernahme. */
function legacyWeekdayRank(split) {
  const id = String(split.id || '').toLowerCase();
  const name = String(split.name || '').toLowerCase();
  if (id === 'day_mon_push' || name.startsWith('montag')) return 1;
  if (id === 'day_tue_pull' || name.startsWith('dienstag')) return 2;
  if (id === 'day_wed_rest' || name.startsWith('mittwoch')) return 3;
  if (id === 'day_thu_legs' || name.startsWith('donnerstag')) return 4;
  if (id === 'day_fri_shoulders_arms' || name.startsWith('freitag')) return 5;
  if (id === 'day_weekend_rest' || name.startsWith('samstag')) return 6;
  if (name.startsWith('sonntag')) return 7;
  return typeof split.order === 'number' ? split.order : 50;
}
function legacySortSplits(list) {
  const pos = new Map(list.map((s, i) => [s, i]));
  list.sort((a, b) => (legacyWeekdayRank(a) - legacyWeekdayRank(b)) || ((a.order || 99) - (b.order || 99)) || (pos.get(a) - pos.get(b)));
}

/* ---------- Normalisierung --------------------------------------------------
   Macht aus beliebigen (alten, importierten, beschädigten) Datensätzen saubere
   Objekte – oder null, wenn ein Datensatz nicht zu retten ist. */
const str = (v, fallback = '') => (typeof v === 'string' ? v : (v === null || v === undefined ? fallback : String(v)));

function inferCategory(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('schulter') || n.includes('seitheben') || n.includes('facepull') || n.includes('overhead press') || n.includes('military')) return 'Schultern';
  if (n.includes('brust') || n.includes('chest') || n.includes('bankdrück') || n.includes('fly') || n.includes('pec')) return 'Brust';
  if (n.includes('lat') || n.includes('ruder') || n.includes('row') || n.includes('pull') || n.includes('klimm') || n.includes('rücken')) return 'Rücken';
  if (n.includes('trizeps') || n.includes('triceps') || n.includes('pushdown') || n.includes('dip') || n.includes('french')) return 'Trizeps';
  if (n.includes('bizeps') || n.includes('biceps') || n.includes('curl')) return 'Bizeps';
  if (n.includes('glute') || n.includes('hip thrust') || n.includes('abdukt') || /\bpo\b/.test(n)) return 'Po';
  if (n.includes('bauch') || n.includes('crunch') || n.includes('core') || /\babs\b/.test(n)) return 'Bauch';
  if (n.includes('squat') || n.includes('bein') || n.includes('leg') || n.includes('quad') || n.includes('hamstring') || n.includes('wade') || n.includes('calf') || n.includes('addukt') || n.includes('hack')) return 'Beine';
  return 'Sonstiges';
}

const TARGET_CATEGORY_IDS = TARGET_CATEGORIES.map((c) => c.id);

function normSecondaryCategories(list, primaryCategory) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const id of list) {
    const s = str(id).trim();
    if (!s || s === primaryCategory || !TARGET_CATEGORY_IDS.includes(s) || out.includes(s)) continue;
    out.push(s);
  }
  return out;
}

function normExercise(x) {
  if (!x || typeof x !== 'object' || !x.id) return null;
  const name = str(x.name).trim() || 'Übung';
  const category = CATEGORY_IDS.includes(x.category) ? x.category : inferCategory(name);
  const bw = readBwFields(x);
  const sec = normSecondaryCategories(x.secondaryCategories, category);
  const out = { ...x, id: str(x.id), name, category };
  delete out.bodyweight; delete out.bwPct; delete out.bwClothingKg; delete out.bwBelt;
  delete out.secondaryCategories;
  if (sec.length) out.secondaryCategories = sec;
  if (bw && bw.enabled) {
    out.bodyweight = true;
    out.bwPct = bw.pct;
    out.bwClothingKg = bw.clothingKg;
    out.bwBelt = bw.belt;
  }
  return out;
}

function normMachine(m) {
  if (!m || typeof m !== 'object' || !m.id || !m.exerciseId) return null;
  const name = str(m.name).trim() || 'Standard-Gerät';
  let unit = m.unit;
  if (unit !== 'kg' && unit !== 'pin') {
    const low = name.toLowerCase();
    unit = (low.includes('pin') || low.includes('kabel')) ? 'pin' : 'kg';
  }
  const bw = unit === 'pin' ? null : readBwFields(m);
  const out = { ...m, id: str(m.id), exerciseId: str(m.exerciseId), name, setupNote: str(m.setupNote), unit };
  delete out.bodyweight; delete out.bwPct; delete out.bwClothingKg; delete out.bwBelt;
  if (bw && bw.enabled) {
    out.bodyweight = true;
    out.bwPct = bw.pct;
    out.bwClothingKg = bw.clothingKg;
    out.bwBelt = bw.belt;
  } else if (bw && !bw.enabled) {
    out.bodyweight = false;
  }
  return out;
}

function normSplitItem(it) {
  if (!it || typeof it !== 'object' || !it.exerciseId) return null;
  const targetSets = clamp(parseInt(it.targetSets, 10) || 2, 1, 20);
  return {
    ...it,
    exerciseId: str(it.exerciseId),
    labelOverride: str(it.labelOverride),
    targetSets,
    targetRepRange: str(it.targetRepRange) || `${targetSets} WS`,
    defaultMachineId: str(it.defaultMachineId)
  };
}

function normSplit(s, idx = 0) {
  if (!s || typeof s !== 'object' || !s.id) return null;
  return {
    ...s,
    id: str(s.id),
    order: Number.isFinite(Number(s.order)) ? Number(s.order) : idx + 1,
    name: str(s.name).trim() || 'Trainingstag',
    isRest: Boolean(s.isRest),
    items: (Array.isArray(s.items) ? s.items : []).map(normSplitItem).filter(Boolean)
  };
}


/**
 * Sätze ohne Wiederholungen („0 × 0“) stammen aus dem alten „mit Vorwerten abhaken“, wenn es
 * keine Vorwerte gab. Sie bleiben gespeichert (nichts wird verworfen), zählen aber nirgends
 * mit und werden nicht als Wert angezeigt – siehe isRealSet().
 */
function normSet(s) {
  if (!s || typeof s !== 'object') return null;
  const weight = parseNum(s.weight);
  const reps = parseNum(s.reps);
  const type = SET_TYPES.includes(s.type) ? s.type : 'normal';
  const bwSetBase = parseNum(s.bwBase);
  const bwSetExtra = parseNum(s.bwExtra);
  const drops = (type === 'dropset' && Array.isArray(s.drops) ? s.drops : [])
    .map((d) => {
      const dw = parseNum(d && d.weight);
      const dr = parseNum(d && d.reps);
      if (dw === null || dr === null || !(dr > 0)) return null;
      const outD = { weight: dw, reps: dr };
      const dBase = parseNum(d && d.bwBase);
      const dExtra = parseNum(d && d.bwExtra);
      if (dBase !== null && dBase >= 0 && dExtra !== null) {
        outD.bwBase = Math.round(dBase * 100) / 100;
        outD.bwExtra = Math.round(dExtra * 100) / 100;
      }
      return outD;
    })
    .filter(Boolean);
  const out = {
    weight: weight === null ? 0 : weight,
    reps: reps === null || reps < 0 ? 0 : reps,
    type,
    partials: Math.max(0, parseInt(s.partials, 10) || 0),
    drops
  };
  if (bwSetBase !== null && bwSetBase >= 0 && bwSetExtra !== null) {
    out.bwBase = Math.round(bwSetBase * 100) / 100;
    out.bwExtra = Math.round(bwSetExtra * 100) / 100;
  }
  return out;
}
function normEntry(e) {
  if (!e || typeof e !== 'object' || !e.exerciseId) return null;
  const sets = (Array.isArray(e.sets) ? e.sets : []).map(normSet).filter(Boolean);
  if (!sets.length) return null;
  const out = { exerciseId: str(e.exerciseId), machineId: str(e.machineId), sets };
  if (typeof e.exerciseName === 'string' && e.exerciseName) out.exerciseName = e.exerciseName;
  if (typeof e.machineName === 'string' && e.machineName) out.machineName = e.machineName;
  if (e.unit === 'kg' || e.unit === 'pin') out.unit = e.unit;
  return out;
}

function normSession(s) {
  if (!s || typeof s !== 'object' || !s.id || !isValidIso(s.date)) return null;
  const entries = (Array.isArray(s.entries) ? s.entries : []).map(normEntry).filter(Boolean);
  const out = {
    id: str(s.id),
    date: s.date,
    timestamp: Number.isFinite(Number(s.timestamp)) ? Number(s.timestamp) : isoTs(s.date),
    splitId: str(s.splitId),
    splitName: str(s.splitName).trim() || (s.isRestDay ? 'Pausentag' : 'Training'),
    isRestDay: Boolean(s.isRestDay),
    entries
  };
  if (Number.isFinite(Number(s.duration)) && Number(s.duration) > 0) out.duration = Math.round(Number(s.duration));
  if (s.demo === true) out.demo = true;
  // Trainingstag ohne Training: bewusst ausgelassen („skip“) oder krank („sick“) – nur bei Tagen ohne Sätze
  if (out.isRestDay && SKIP_KINDS.includes(s.skipKind)) out.skipKind = s.skipKind;
  return out;
}

function dedupeById(list) {
  const seen = new Set();
  return list.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}

/* ---- Entwürfe ---- */
function normDraftSet(s) {
  const src = s && typeof s === 'object' ? s : {};
  const type = SET_TYPES.includes(src.type) ? src.type : 'normal';
  const toField = (v) => (v === null || v === undefined || v === '' ? '' : (typeof v === 'number' ? numToInput(v) : String(v)));
  return {
    sid: str(src.sid) || uid('s'),
    weight: toField(src.weight),
    reps: toField(src.reps),
    type,
    partials: (src.partials === null || src.partials === undefined || src.partials === '') ? null : clamp(parseInt(src.partials, 10) || 0, 0, 5),
    drops: (Array.isArray(src.drops) ? src.drops : []).map((d) => ({ weight: toField(d && d.weight), reps: toField(d && d.reps) })),
    completed: Boolean(src.completed),
    ...(src.completed && Number.isFinite(src.doneAt) && src.doneAt > 0 ? { doneAt: src.doneAt } : {})
  };
}

function normDraft(d) {
  if (!d || typeof d !== 'object' || !isValidIso(d.date)) return null;
  const out = {
    splitId: str(d.splitId),
    splitName: str(d.splitName) || 'Training',
    isRest: Boolean(d.isRest),
    date: d.date,
    entries: (Array.isArray(d.entries) ? d.entries : []).filter((e) => e && e.exerciseId).map((e) => ({
      entryId: str(e.entryId) || uid('ent'),
      exerciseId: str(e.exerciseId),
      labelOverride: str(e.labelOverride),
      targetRepRange: str(e.targetRepRange),
      targetSets: clamp(parseInt(e.targetSets, 10) || 2, 1, 20),
      machineId: str(e.machineId),
      collapsed: Boolean(e.collapsed),
      // Momentaufnahme für gelöschte Geräte (sonst würden z. B. Pin-Werte nach einem Neustart als kg gespeichert)
      ...(typeof e.machineName === 'string' && e.machineName ? { machineName: e.machineName } : {}),
      ...(e.unit === 'kg' || e.unit === 'pin' ? { unit: e.unit } : {}),
      ...(e.bwLegacyRaw ? { bwLegacyRaw: true } : {}),
      ...(Number.isFinite(Number(e.bwBaseSnapshot)) && Number(e.bwBaseSnapshot) > 0 ? { bwBaseSnapshot: Number(e.bwBaseSnapshot) } : {}),
      sets: (Array.isArray(e.sets) ? e.sets : []).map(normDraftSet)
    }))
  };
  if (d.editingSessionId) out.editingSessionId = str(d.editingSessionId);
  if (d.editDirty) out.editDirty = true;
  if (Number.isFinite(d.duration) && d.duration > 0) out.duration = Math.round(d.duration);
  if (Number.isFinite(d.timerStartedAt) && d.timerStartedAt > 0) out.timerStartedAt = d.timerStartedAt;
  if (Number.isFinite(d.timerElapsed) && d.timerElapsed > 0) out.timerElapsed = Math.round(d.timerElapsed);
  if (d.timerManual) out.timerManual = true;
  if (d.sinceEntryId) out.sinceEntryId = str(d.sinceEntryId);
  if (Number.isFinite(d.viewTs)) out.viewTs = d.viewTs;
  // Entwürfe der alten Version kennen „touched“ nicht: dort zählt, ob etwas eingetragen wurde
  out.legacy = typeof d.touched !== 'boolean';
  out.touched = out.legacy ? draftHasInput(out) : d.touched;
  return out;
}

const setHasInput = (s) =>
  s.weight !== '' || s.reps !== '' || s.completed || (s.partials !== null && s.partials > 0) ||
  (s.drops || []).some((d) => d.weight !== '' || d.reps !== '');
const entryHasInput = (e) => (e.sets || []).some(setHasInput);
const draftHasInput = (d) => (d.entries || []).some(entryHasInput);

/* ---------- Laden ---------------------------------------------------------- */
async function loadState() {
  await Storage.init();
  Storage.syncRev();      // ab hier gilt: was andere Fenster später schreiben, fällt als „geändert“ auf

  const [exercises, machines, splits, sessions, initialized, draftsMap, savedTargets, lastBackupAt, savedDraft, appVersion, preUpdate] = await Promise.all([
    Storage.getAll('exercises'),
    Storage.getAll('machines'),
    Storage.getAll('splits'),
    Storage.getAll('sessions'),
    Storage.getMeta('initialized'),
    Storage.getMeta('draftsMap'),
    Storage.getMeta('volumeTargets'),
    Storage.getMeta('lastBackupAt'),
    Storage.getMeta('activeDraft'),
    Storage.getMeta('appVersion'),
    Storage.getMeta('preUpdateSnapshot')
  ]);

  const hasAnyData = exercises.length > 0 || machines.length > 0 || splits.length > 0 || sessions.length > 0;

  // Allererster Start der Version 2 auf einem Gerät mit vorhandenen Daten:
  // den unveränderten Stand der alten Version als Sicherung ablegen, BEVOR irgendetwas
  // normalisiert oder geschrieben wird. Sie lässt sich unter „Daten“ exportieren oder
  // zurückspielen. (Die alte Version ignoriert diesen zusätzlichen Eintrag.)
  let snapshot = preUpdate && typeof preUpdate === 'object' ? preUpdate : null;
  if (!appVersion && hasAnyData && !snapshot) {
    snapshot = {
      takenAt: Date.now(),
      payload: {
        app: BACKUP_APP_ID, version: 8, exportedAt: new Date().toISOString(),
        data: { exercises, machines, splits, sessions, drafts: draftsMap || {}, volumeTargets: savedTargets || {} },
        activeDraft: savedDraft || null
      }
    };
    await Storage.setMeta('preUpdateSnapshot', snapshot).catch((e) => console.warn('[IRONLOG] Sicherung vor Update nicht möglich:', e));
  }
  if (snapshot && snapshot.payload && snapshot.payload.data) {
    const d = snapshot.payload.data;
    S.preUpdate = { takenAt: snapshot.takenAt, sessions: (d.sessions || []).length, exercises: (d.exercises || []).length };
  }
  if (appVersion !== APP_VERSION) Storage.bg(Storage.setMeta('appVersion', APP_VERSION));

  if (!initialized && !hasAnyData) {
    // Allererster Start: Start-Plan anlegen.
    S.exercises = clone(INITIAL_EXERCISES);
    S.machines = clone(INITIAL_MACHINES);
    S.splits = clone(INITIAL_SPLITS);
    S.sessions = [];
    S.drafts = {};
    S.volumeTargets = { ...DEFAULT_VOLUME_TARGETS };
    normalizeSplitOrder();
    await Storage.replaceStores({ exercises: S.exercises, machines: S.machines, splits: S.splits, sessions: [] });
    await Storage.setMeta('volumeTargets', S.volumeTargets);
    await Storage.setMeta('initialized', true);
  } else {
    const repairs = { exercises: [], machines: [] };

    S.exercises = dedupeById(exercises.map((x) => {
      const n = normExercise(x);
      if (n && n.category !== x.category) repairs.exercises.push(n);
      return n;
    }).filter(Boolean));

    S.machines = dedupeById(machines.map((m) => {
      const n = normMachine(m);
      if (n && n.unit !== m.unit) repairs.machines.push(n);
      return n;
    }).filter(Boolean));

    // Jede Übung besitzt mindestens ein Gerät (Invariante der App).
    const withMachine = new Set(S.machines.map((m) => m.exerciseId));
    for (const ex of S.exercises) {
      if (!withMachine.has(ex.id)) {
        const fallback = { id: uid('m'), exerciseId: ex.id, name: 'Standard-Gerät', setupNote: '', unit: 'kg' };
        S.machines.push(fallback);
        repairs.machines.push(fallback);
      }
    }

    const storedOrder = new Map(splits.filter((s) => s && typeof s === 'object').map((s) => [str(s.id), s.order]));
    S.splits = dedupeById(splits.map(normSplit).filter(Boolean)).sort((a, b) => a.order - b.order);
    if (!appVersion) {
      // Die alte Version sortierte den Plan bei jeder Anzeige nach Wochentag – gespeichert war teils
      // eine andere Reihenfolge. Einmalig übernehmen, was die Nutzer tatsächlich gesehen haben.
      legacySortSplits(S.splits);
    }
    normalizeSplitOrder();
    // Die gespeicherten Positionen müssen lückenlos 1…n sein: spätere Änderungen schreiben nur noch einzelne Tage.
    // Lücken oder Doppelte (z. B. nach einem in der alten Version gelöschten Tag) würden sonst nach einem Neustart
    // die Reihenfolge verändern – deshalb einmal alle Tage mit bereinigter Position zurückschreiben.
    if (S.splits.some((s) => storedOrder.get(s.id) !== s.order)) Storage.bg(Storage.putMany('splits', S.splits));
    if (!S.splits.length) {
      const fallbackSplit = { id: uid('day'), order: 1, name: 'Training', isRest: false, items: [] };
      S.splits = [fallbackSplit];
      Storage.bg(Storage.putOne('splits', fallbackSplit));
    }
    normalizeSplitOrder();

    S.sessions = dedupeById(sessions.map(normSession).filter(Boolean));
    S.volumeTargets = { ...DEFAULT_VOLUME_TARGETS, ...(savedTargets && typeof savedTargets === 'object' ? savedTargets : {}) };

    // Nur Entwürfe mit echten Eingaben behalten (alte Version legte beim
    // bloßen Durchblättern der Tage leere Entwürfe ab, die nie aufgeräumt wurden).
    S.drafts = {};
    Persist.aliases = {};
    if (draftsMap && typeof draftsMap === 'object') {
      for (const [storedKey, value] of Object.entries(draftsMap)) {
        const d = normDraft(value);
        if (!d || d.editingSessionId || !d.touched) continue;
        const key = draftKey(d.date, d.splitId);
        S.drafts[key] = d;
        if (storedKey !== key) Persist.aliases[storedKey] = key;
      }
    }

    if (repairs.exercises.length) Storage.bg(Storage.putMany('exercises', repairs.exercises));
    if (repairs.machines.length) Storage.bg(Storage.putMany('machines', repairs.machines));
    if (!initialized) Storage.bg(Storage.setMeta('initialized', true));
  }

  S.lastBackupAt = Number.isFinite(lastBackupAt) ? lastBackupAt : null;
  sortSessions();
  Idx.touch();
  Persist.markSynced();   // bis hierher entspricht S.drafts dem gespeicherten Stand; alles Weitere sind eigene Änderungen
  const saved = normDraft(savedDraft);
  const adopted = adoptNewerActiveDraft(saved);
  restoreView(saved);
  if (adopted) Persist.listNow([adopted]);   // den Abgleich gleich festschreiben (nur die Liste, nicht den offenen Entwurf)
  findLocalStorageOrphans();
}

/* ---------- Ersatzspeicher-Fund ----------------------------------------------
   Die alte Version wich bei einem Datenbank-Fehler still auf localStorage aus.
   Einträge aus so einer Sitzung waren beim nächsten normalen Start „weg“.
   Sie werden hier erkannt und unter „Daten“ zur Übernahme angeboten. */
function readLegacyLocalStorage(store) {
  try {
    const rawVal = localStorage.getItem(`ironlog_${store}`);
    const list = rawVal ? JSON.parse(rawVal) : [];
    return Array.isArray(list) ? list : [];
  } catch (_) { return []; }
}

function findLocalStorageOrphans() {
  S.lsOrphans = null;
  if (Storage.mode !== 'idb') return;
  let dismissed = false;
  try { dismissed = localStorage.getItem('ironlog_ls_rescue_done') === '1'; } catch (_) { return; }
  if (dismissed) return;
  const known = new Set(S.sessions.map((s) => s.id));
  const sessions = dedupeById(readLegacyLocalStorage('sessions').map(normSession).filter(Boolean)).filter((s) => !known.has(s.id));
  if (!sessions.length) return;
  const exIds = new Set(S.exercises.map((e) => e.id));
  const mIds = new Set(S.machines.map((m) => m.id));
  S.lsOrphans = {
    sessions,
    exercises: dedupeById(readLegacyLocalStorage('exercises').map(normExercise).filter(Boolean)).filter((e) => !exIds.has(e.id)),
    machines: dedupeById(readLegacyLocalStorage('machines').map(normMachine).filter(Boolean)).filter((m) => !mIds.has(m.id))
  };
}

/** Übernimmt die gefundenen Einträge zusätzlich in die Datenbank (es wird nichts ersetzt). */
function adoptLocalStorageOrphans() {
  const o = S.lsOrphans;
  if (!o) return 0;
  const usedEx = new Set(o.sessions.flatMap((s) => s.entries.map((e) => e.exerciseId)));
  const usedM = new Set(o.sessions.flatMap((s) => s.entries.map((e) => e.machineId)));
  const exercises = o.exercises.filter((e) => usedEx.has(e.id));
  const machines = o.machines.filter((m) => usedM.has(m.id) && (exercises.some((e) => e.id === m.exerciseId) || S.exercises.some((e) => e.id === m.exerciseId)));
  S.exercises.push(...exercises);
  S.machines.push(...machines);
  S.sessions.push(...o.sessions);
  sortSessions();
  Idx.touch();
  Storage.bg(Promise.all([
    Storage.putMany('exercises', exercises),
    Storage.putMany('machines', machines),
    Storage.putMany('sessions', o.sessions)
  ]));
  try { localStorage.setItem('ironlog_ls_rescue_done', '1'); } catch (_) { /* egal */ }
  S.lsOrphans = null;
  return o.sessions.length;
}

function dismissLocalStorageOrphans() {
  try { localStorage.setItem('ironlog_ls_rescue_done', '1'); } catch (_) { /* egal */ }
  S.lsOrphans = null;
}

/* ---------- Speichern des Entwurfs ----------------------------------------- */
const Persist = {
  pending: false,
  frozen: false,   // true, sobald eine Sicherung zurückgespielt wurde: bis zum Neuladen darf nichts mehr darüberschreiben
  _timer: null,
  _synced: {},     // Entwürfe, wie sie zuletzt an die Datenbank übergeben wurden (Schlüssel → JSON)
  _retry: new Set(), // Schlüssel aus fehlgeschlagenen Schreibvorgängen – werden beim nächsten Mal erneut gesendet
  aliases: {},     // abweichend gespeicherter Schlüssel → eigener Schlüssel (nur bei ungewöhnlichen Altdaten)

  /** Den aktuellen Stand der Entwürfe als „entspricht der Datenbank“ merken. */
  markSynced() {
    this._synced = Object.fromEntries(Object.entries(S.drafts).map(([k, d]) => [k, JSON.stringify(d)]));
  },

  /** Was hat DIESES Fenster seit dem letzten Abgleich an den Entwürfen geändert? */
  _changes() {
    const now = Object.fromEntries(Object.entries(S.drafts).map(([k, d]) => [k, JSON.stringify(d)]));
    const changes = {};
    for (const k of Object.keys(now)) if (now[k] !== this._synced[k]) changes[k] = S.drafts[k];
    for (const k of Object.keys(this._synced)) if (!(k in now)) changes[k] = null;
    for (const k of this._retry) if (!(k in changes)) changes[k] = k in S.drafts ? S.drafts[k] : null;
    for (const [storedKey, key] of Object.entries(this.aliases)) {
      if (key in changes) { changes[storedKey] = null; delete this.aliases[storedKey]; }
    }
    return { changes, now };
  },

  /* „beforeunload“ ist der letzte Moment, in dem eine Seite beim Neuladen oder Schließen noch sicher schreiben
     kann. Der Listener hängt nur, solange wirklich etwas Ungespeichertes anliegt – ein dauerhafter Listener
     würde die Seite in manchen Browsern vom schnellen Zurück-Cache ausschließen. */
  _unloadWatched: false,
  _onUnload() { if (Persist.pending) Persist.draftNow(); },
  _watchUnload(on) {
    if (on === this._unloadWatched) return;
    this._unloadWatched = on;
    if (on) window.addEventListener('beforeunload', this._onUnload);
    else window.removeEventListener('beforeunload', this._onUnload);
  },

  /**
   * Entwurf demnächst sichern (bündelt schnelles Tippen).
   * Der offene Entwurf selbst geht sofort auf die Platte – ein einzelner, direkter Schreibvorgang je Eingabe.
   * So ist auch das zuletzt Getippte gesichert, wenn die Seite gleich darauf geschlossen, neu geladen oder
   * vom System angehalten wird. Gebündelt wird nur der aufwendigere Abgleich der Liste aller Entwürfe.
   */
  draftSoon() {
    if (this.frozen) return;
    this.pending = true;
    this._watchUnload(true);
    if (S.draft) {
      S.draft.viewTs = Date.now();
      if (!Storage.changedElsewhere()) {
        Storage.bg(Storage.saveActiveDraft(S.draft));
      }
    }
    clearTimeout(this._timer);
    this._timer = setTimeout(() => { this.draftNow(); }, 300);
  },

  /**
   * Einzelne Entwürfe sofort in die gespeicherte Liste schreiben, ohne den gespeicherten offenen Entwurf
   * anzufassen (Abgleich direkt nach dem Start, siehe adoptNewerActiveDraft).
   */
  listNow(keys) {
    if (this.frozen) return Promise.resolve();
    const changes = {};
    for (const k of keys) {
      if (!(k in S.drafts)) continue;
      changes[k] = S.drafts[k];
      this._synced[k] = JSON.stringify(S.drafts[k]);
    }
    const sent = Object.keys(changes);
    if (!sent.length) return Promise.resolve();
    return Storage.bg(Storage.mergeDrafts(changes).then(
      () => { for (const k of sent) this._retry.delete(k); },
      (err) => { for (const k of sent) this._retry.add(k); throw err; }
    ));
  },

  /**
   * Entwurf sofort sichern (Satz abgehakt, Tag gewechselt, App geht in den Hintergrund …).
   * Geschrieben werden nur die eigenen Änderungen – Entwürfe, die ein anderes Fenster inzwischen
   * gespeichert hat, bleiben unberührt.
   */
  draftNow() {
    clearTimeout(this._timer);
    this._timer = null;
    this.pending = false;
    this._watchUnload(false);
    if (this.frozen || !S.draft) return Promise.resolve();
    S.draft.viewTs = Date.now();
    const { changes, now } = this._changes();
    this._synced = now;
    const keys = Object.keys(changes);
    // Wenn ein anderes Fenster inzwischen geschrieben hat, nur die eigenen geänderten Entwürfe in draftsMap
    // einarbeiten und activeDraft nur aktualisieren, wenn dieser Entwurf tatsächlich bearbeitet wurde.
    if (Storage.changedElsewhere()) {
      const writeJob = S.draft.touched || hasUnsavedEdits()
        ? Storage.saveDrafts(changes, S.draft)
        : Storage.mergeDrafts(changes);
      return Storage.bg(writeJob.then(
        // Kein syncRev(): die fremden Änderungen sind noch nicht geladen – resyncIfStale holt sie nach
        () => { for (const k of keys) this._retry.delete(k); },
        (err) => { for (const k of keys) this._retry.add(k); throw err; }
      ));
    }
    return Storage.bg(Storage.saveDrafts(changes, S.draft).then(
      () => { for (const k of keys) this._retry.delete(k); },
      (err) => { for (const k of keys) this._retry.add(k); throw err; }
    ));
  }
};

/* ==========================================================================
   04 · FACHLOGIK
   Alles, was mit Training, Plan, Verlauf und Auswertung zu tun hat – ohne
   jede Zeile DOM. Die Oberfläche (ab Modul 05) ruft nur diese Funktionen auf.
   ========================================================================== */

/* ---------- Wochentage & Trainingstage -------------------------------------
   Wochentags-Erkennung (weekdaysInName, splitWeekdays) liegt in workout-math.js. */

function splitById(id) {
  return S.splits.find((s) => s.id === id) || null;
}

/** Der laut Plan vorgesehene Trainingstag für ein Datum. */
function splitForDate(iso) {
  const wd = weekdayOf(iso);
  return S.splits.find((s) => splitWeekdays(s).has(wd)) || S.splits[0] || null;
}

const WEEKDAY_ABBREV = [
  [/montags?/gi, 'Mo'], [/dienstags?/gi, 'Di'], [/mittwochs?/gi, 'Mi'], [/donnerstags?/gi, 'Do'],
  [/freitags?/gi, 'Fr'], [/samstags?|sonnabend/gi, 'Sa'], [/sonntags?/gi, 'So']
];

/** Kurzbezeichnungen für die Auswahl-Chips – garantiert eindeutig. */
function splitChipLabels() {
  const base = S.splits.map((s) => {
    const parts = s.name.split(SPLIT_SEPARATOR);
    return parts.length > 1 ? parts.slice(1).join(' – ').trim() || s.name : s.name;
  });
  const counts = new Map();
  base.forEach((b) => counts.set(b, (counts.get(b) || 0) + 1));
  const labels = new Map();
  S.splits.forEach((s, i) => {
    let label = base[i];
    if (counts.get(label) > 1) {
      let head = s.name.split(SPLIT_SEPARATOR)[0].trim();
      for (const [re, ab] of WEEKDAY_ABBREV) head = head.replace(re, ab);
      label = head && head !== label ? `${label} · ${head}` : s.name;
    }
    labels.set(s.id, label);
  });
  return labels;
}

/** Position für einen neuen Tag: nach dem letzten Tag mit früherem/gleichem Wochentag. */
function insertIndexForNewSplit(name) {
  const days = Array.from(weekdaysInName(name));
  if (!days.length) return S.splits.length;
  const rank = Math.min(...days);
  let idx = S.splits.length;
  for (let i = 0; i < S.splits.length; i++) {
    const wd = Array.from(splitWeekdays(S.splits[i]));
    if (wd.length && Math.min(...wd) > rank) { idx = i; break; }
  }
  return idx;
}

/* ---------- Namen & Einheiten (mit Rückfall auf gespeicherte Momentaufnahme) */
function exerciseName(exerciseId, entry = null) {
  const ex = Idx.ex(exerciseId);
  if (ex) return ex.name;
  return (entry && entry.exerciseName) || (entry && entry.labelOverride) || 'Gelöschte Übung';
}
function machineName(machineId, entry = null) {
  const m = Idx.mach(machineId);
  if (m) return m.name;
  return (entry && entry.machineName) || 'Gelöschtes Gerät';
}
function unitOf(machineId, entry = null) {
  const m = Idx.mach(machineId);
  if (m) return m.unit === 'pin' ? 'pin' : 'kg';
  return entry && entry.unit === 'pin' ? 'pin' : 'kg';
}
function categoryOf(exerciseId) {
  const ex = Idx.ex(exerciseId);
  return ex ? (ex.category || inferCategory(ex.name)) : 'Sonstiges';
}
/** „82,5 kg“ bzw. „Pin 7“ */
const fmtLoad = (weight, unit) => (unit === 'pin' ? `Pin ${fmtNum(weight)}` : `${fmtNum(weight)} kg`);

function entryBwState(entry, date = null) {
  if (!entry || entry.bwLegacyRaw) return { enabled: false, hasBodyKg: false, baseKg: null };
  if (Number.isFinite(Number(entry.bwBaseSnapshot)) && Number(entry.bwBaseSnapshot) > 0) {
    const cfg = resolveBwConfig(Idx.ex(entry.exerciseId), Idx.mach(entry.machineId));
    return {
      enabled: true,
      hasBodyKg: true,
      baseKg: Number(entry.bwBaseSnapshot),
      bodyKg: null,
      pct: cfg.pct || DEFAULT_BW_PCT,
      clothingKg: cfg.clothingKg ?? DEFAULT_BW_CLOTHING_KG,
      belt: Boolean(cfg.belt),
      beltKg: cfg.belt ? BW_BELT_KG : 0,
      gearKg: Math.round(((cfg.clothingKg ?? DEFAULT_BW_CLOTHING_KG) + (cfg.belt ? BW_BELT_KG : 0)) * 100) / 100,
      rawTotalKg: null,
      fromSnapshot: true
    };
  }
  const cfg = resolveBwConfig(Idx.ex(entry.exerciseId), Idx.mach(entry.machineId));
  const bodyKg = weightOn(Nutri.weights, date || (S.draft && S.draft.date) || todayIso());
  return calcBodyweightBase(bodyKg, cfg);
}

function effectiveDraftSet(set, bwBase) {
  if (!set || bwBase === null || bwBase === undefined) return set;
  const extra = parseNum(set.weight);
  // bwBase/bwExtra wie beim Speichern: die PR-Prüfung vergleicht Gesamtlast nur mit gespeicherter Gesamtlast
  return { ...set, weight: extra === null ? 0 : calcBodyweightTotal(bwBase, extra), bwBase, bwExtra: extra === null ? 0 : extra };
}

/** Kompakte Satz-Notation: „82,5 × 8 +1“ bzw. mit Zusatzgewicht bei Körpergewicht. */
function fmtSetShort(s, bwBase = null) {
  const p = Number(s.partials) > 0 ? ` +${s.partials}` : '';
  // Sätze im laufenden Training stehen als Text mit Komma da („62,5“) – Number() ergäbe NaN und damit „–“
  const n = (v) => { const x = parseNum(v); return x === null ? NaN : x; };
  if (Number.isFinite(Number(s.bwBase)) && Number(s.bwBase) > 0 && s.bwExtra !== undefined && s.bwExtra !== null && Number.isFinite(Number(s.bwExtra))) {
    const ex = Number(s.bwExtra);
    const extraTag = !ex ? '' : ` (${ex > 0 ? '+' : '−'}${fmtNum(Math.abs(ex), 2)})`;
    return `${fmtNum(Number(s.weight))}${extraTag} × ${fmtNum(n(s.reps))}${p}`;
  }
  if (bwBase !== null && bwBase !== undefined) {
    const ex = parseNum(s.weight);
    const extra = ex === null ? 0 : ex;
    const tot = calcBodyweightTotal(bwBase, extra);
    const extraTag = extra === 0 ? '' : ` (${extra > 0 ? '+' : '−'}${fmtNum(Math.abs(extra), 2)})`;
    return `${fmtNum(tot)}${extraTag} × ${fmtNum(n(s.reps))}${p}`;
  }
  return `${fmtNum(n(s.weight))} × ${fmtNum(n(s.reps))}${p}`;
}

/* ---------- Leistungsformeln (unverändert) ---------------------------------- */
function sessionSummary(sess) {
  let sets = 0;
  let volumeKg = 0;
  for (const e of sess.entries) {
    const unit = unitOf(e.machineId, e);
    for (const s of e.sets) {
      if (!isWorkingSet(s)) continue;
      sets++;
      if (unit === 'kg') volumeKg += calcSetVolume(s);
    }
  }
  return { exercises: sess.entries.length, sets, volumeKg: Math.round(volumeKg) };
}

/* ---------- Vorwerte --------------------------------------------------------
   „Zuletzt“ heißt: die jüngste Einheit an diesem Gerät, die NICHT nach dem
   betrachteten Datum liegt (beim Nachtragen älterer Tage also nicht die Werte von
   später). Gibt es bis zu diesem Tag noch gar keine Werte – der Tag liegt vor der
   ersten eingetragenen Einheit –, dient die zeitlich nächste spätere Einheit als
   Vorlage: so lässt sich wie in der bisherigen Version jeder Tag nachtragen. */
function lastPerformance(exerciseId, machineId, onOrBefore = null, excludeSessionId = null) {
  let nearestLater = null;
  let nearestLaterWarmupOnly = null;
  let warmupOnlyFallback = null;
  for (const p of Idx.perfList(exerciseId, machineId)) {     // neueste zuerst
    if (excludeSessionId && p.sessionId === excludeSessionId) continue;
    const hasWork = p.sets.some(isWorkingSet);
    if (onOrBefore && p.date > onOrBefore) {
      if (hasWork) nearestLater = p;
      else if (!nearestLaterWarmupOnly) nearestLaterWarmupOnly = p;
      continue;
    }
    if (hasWork) return p;
    if (!warmupOnlyFallback) warmupOnlyFallback = p;
  }
  return warmupOnlyFallback || nearestLater || nearestLaterWarmupOnly;
}

function lastUsedMachineId(exerciseId, onOrBefore = null) {
  const list = Idx.usedList(exerciseId);
  if (!list.length) return null;
  if (onOrBefore) {
    const hit = list.find((u) => u.date <= onOrBefore);
    // Noch nichts bis zu diesem Tag: das zeitlich nächste spätere Gerät (passend zu lastPerformance)
    return hit ? hit.machineId : list[list.length - 1].machineId;
  }
  return list[0].machineId;
}

function pickMachineId(exerciseId, preferredId = null, onOrBefore = null) {
  const machines = Idx.machinesOf(exerciseId);
  if (!machines.length) return '';
  for (const cand of [lastUsedMachineId(exerciseId, onOrBefore), preferredId]) {
    if (cand && machines.some((m) => m.id === cand)) return cand;
  }
  return machines[0].id;
}

/** Stellt sicher, dass eine Übung ein Gerät hat (legt notfalls „Standard-Gerät“ an). */
function ensureMachine(exerciseId) {
  const machines = Idx.machinesOf(exerciseId);
  if (machines.length) return machines[0];
  const fallback = { id: uid('m'), exerciseId, name: 'Standard-Gerät', setupNote: '', unit: 'kg' };
  S.machines.push(fallback);
  Idx.touch();
  Storage.bg(Storage.putOne('machines', fallback));
  return fallback;
}

/* ---------- Entwürfe -------------------------------------------------------- */
const draftKey = (date, splitId) => `${date || todayIso()}_${splitId || 'default'}`;

function newDraftSet(type = 'normal', dropCount = 0) {
  return {
    sid: uid('s'),
    weight: '',
    reps: '',
    type,
    partials: null, // null = noch nicht angefasst → Vorwert wird als Vorschau gezeigt
    drops: Array.from({ length: dropCount }, () => ({ weight: '', reps: '' })),
    completed: false
  };
}

function buildSetRows(exerciseId, machineId, targetSets, date, excludeSessionId = null) {
  const last = lastPerformance(exerciseId, machineId, date, excludeSessionId);
  const prevWarmups = last ? last.sets.filter((s) => s.type === 'warmup') : [];
  const prevWork = last ? last.sets.filter((s) => s.type !== 'warmup') : [];
  const workCount = Math.max(targetSets || 2, prevWork.length);
  const rows = [];
  for (let i = 0; i < prevWarmups.length; i++) {
    rows.push(newDraftSet('warmup', 0));
  }
  for (let i = 0; i < workCount; i++) {
    const prev = prevWork[i] || null;
    rows.push(newDraftSet(prev ? prev.type : 'normal', prev && prev.type === 'dropset' ? (prev.drops || []).length : 0));
  }
  return rows;
}

function newDraftEntry(exerciseId, { targetSets = 2, targetRepRange = '', preferredMachineId = null, date, excludeSessionId = null } = {}) {
  ensureMachine(exerciseId);
  const machineId = pickMachineId(exerciseId, preferredMachineId, date);
  const ex = Idx.ex(exerciseId);
  return {
    entryId: uid('ent'),
    exerciseId,
    labelOverride: ex ? ex.name : '',
    targetRepRange: targetRepRange || `${targetSets} WS`,
    targetSets,
    machineId,
    collapsed: false,
    sets: buildSetRows(exerciseId, machineId, targetSets, date, excludeSessionId)
  };
}

function buildDraftForSplit(splitId, date) {
  const split = splitById(splitId) || S.splits[0] || null;
  const day = date || todayIso();
  if (!split || split.isRest) {
    return { splitId: split ? split.id : '', splitName: split ? split.name : 'Pausentag', isRest: true, date: day, entries: [], touched: false };
  }
  const entries = split.items
    .filter((item) => Idx.ex(item.exerciseId))
    .map((item) => newDraftEntry(item.exerciseId, {
      targetSets: item.targetSets || 2,
      targetRepRange: item.targetRepRange,
      preferredMachineId: item.defaultMachineId,
      date: day
    }));
  return { splitId: split.id, splitName: split.name, isRest: false, date: day, entries, touched: false };
}

function draftFromSession(sess) {
  const validSplit = sess.splitId && splitById(sess.splitId);
  const fallback = splitForDate(sess.date);
  return {
    editingSessionId: sess.id,
    editDirty: false,
    duration: sess.duration || 0,
    splitId: validSplit ? sess.splitId : (fallback ? fallback.id : ''),
    splitName: sess.splitName || 'Training',
    isRest: Boolean(sess.isRestDay),
    date: sess.date,
    touched: false,
    entries: sess.entries.map((e) => {
      const bwSet = (e.sets || []).find((s) => Number.isFinite(Number(s.bwBase)) && Number(s.bwBase) > 0 && Number.isFinite(Number(s.bwExtra)));
      const bwSnapshot = bwSet ? Number(bwSet.bwBase) : null;
      const bwLegacyRaw = !bwSnapshot && (e.sets || []).some(isRealSet)
        && resolveBwConfig(Idx.ex(e.exerciseId), Idx.mach(e.machineId)).enabled;
      const setWeightInput = (s) => {
        if (!bwSnapshot) return numToInput(s.weight);
        if (Number.isFinite(Number(s.bwExtra))) return numToInput(s.bwExtra);
        return numToInput(Math.round((Number(s.weight) - bwSnapshot) * 100) / 100);
      };
      return {
        entryId: uid('ent'),
        exerciseId: e.exerciseId,
        labelOverride: exerciseName(e.exerciseId, e),
        machineName: machineName(e.machineId, e),   // Momentaufnahme für gelöschte Geräte
        unit: unitOf(e.machineId, e),
        targetRepRange: `${e.sets.length} WS`,
        targetSets: e.sets.length || 2,
        machineId: e.machineId,
        collapsed: false,
        ...(bwSnapshot ? { bwBaseSnapshot: bwSnapshot } : {}),
        ...(bwLegacyRaw ? { bwLegacyRaw: true } : {}),
        sets: e.sets.map((s) => (isRealSet(s) ? {
          sid: uid('s'),
          weight: setWeightInput(s),
          reps: numToInput(s.reps),
          type: s.type || 'normal',
          partials: Number(s.partials) || 0,
          drops: (s.drops || []).map((d) => ({ weight: setWeightInput(d), reps: numToInput(d.reps) })),
          completed: true
        } : newDraftSet(s.type || 'normal'))) // ohne Werte abgehakt → leere Zeile zum Nachtragen
      };
    })
  };
}

/** Ein bereits angefangener, noch nicht gespeicherter Entwurf für diesen Tag (bevorzugt für den genannten Trainingstag). */
function startedDraftFor(date, splitId = '') {
  const own = S.drafts[draftKey(date, splitId)];
  if (own) return own;
  const key = Object.keys(S.drafts).find((k) => k.startsWith(`${date}_`));
  return key ? S.drafts[key] : null;
}

function preferredSessionForDate(date, preferredSplitId = null) {
  const logs = Idx.sessionsOn(date);
  if (!logs.length) return null;
  if (preferredSplitId) {
    const match = logs.find((s) => s.splitId === preferredSplitId);
    if (match) return match;
  }
  return logs.find(isWorkoutSession) || logs[0];
}

/**
 * Öffnet einen Tag im Training-Tab.
 * Reihenfolge: gespeicherte Einheit → angefangener Entwurf → frischer Entwurf
 * aus dem Plan (wird erst gespeichert, wenn wirklich etwas eingetragen wurde).
 */
function openDay(date, splitId = null) {
  const day = isValidIso(date) ? date : todayIso();

  if (splitId) {
    // Ein angefangener Entwurf hat Vorrang (z. B. zweite Einheit am selben Tag)
    const started = S.drafts[draftKey(day, splitId)];
    if (started) { S.draft = started; return; }
    const logged = Idx.sessionsOn(day).find((s) => s.splitId === splitId);
    S.draft = logged ? draftFromSession(logged) : buildDraftForSplit(splitId, day);
    return;
  }

  const logged = preferredSessionForDate(day);
  if (logged) { S.draft = draftFromSession(logged); return; }

  const natural = splitForDate(day);
  const naturalId = natural ? natural.id : '';
  let draft = S.drafts[draftKey(day, naturalId)] || null;
  if (!draft) {
    const anyKey = Object.keys(S.drafts).find((k) => k.startsWith(`${day}_`));
    if (anyKey) draft = S.drafts[anyKey];
  }
  S.draft = draft || buildDraftForSplit(naturalId, day);
}

/**
 * Welche Ansicht beim App-Start?
 * Vorher wurde immer der zuletzt angesehene Tag wiederhergestellt – wer gestern
 * trainiert hatte, landete heute wieder auf gestern. Jetzt: heute, außer die
 * App wurde erst vor Kurzem verlassen (z. B. vom System im Hintergrund beendet).
 */
const RESUME_WINDOW_MS = 3 * 60 * 60 * 1000;

/** Struktur eines Entwurfs ohne Eingaben (Übungen, Geräte, Satztypen) – zum Vergleichen. */
function draftShape(d) {
  return JSON.stringify(d.entries.map((e) => [e.exerciseId, e.machineId, e.sets.map((s) => [s.type, (s.drops || []).length])]));
}

/**
 * Entwurf der bisherigen Version, der eine gespeicherte Einheit bearbeitet: Wurde dort wirklich etwas
 * geändert und nicht gespeichert? Dann wird die Änderung übernommen – auf Basis der gespeicherten
 * Einheit, damit nichts verloren geht, was der alte Entwurf nicht mehr enthielt (die alte Version nahm
 * z. B. die Sätze einer gelöschten Übung aus dem Entwurf, ließ sie aber in der Einheit stehen).
 * Verglichen wird, was die alte Version beim Speichern geschrieben hätte. Rückgabe: Entwurf oder null.
 */
function mergeLegacyEdit(saved, sess) {
  const draftSets = (entry) => entry.sets.map((s) => {
    const w = parseNum(s.weight);
    const r = parseNum(s.reps);
    if (w === null || r === null || !(r > 0)) return null;
    const drops = s.type === 'dropset'
      ? (s.drops || []).map((d) => [parseNum(d.weight), parseNum(d.reps)]).filter((d) => d[0] !== null && d[1] !== null && d[1] > 0)
      : [];
    return [w, r, s.type || 'normal', Number(s.partials) || 0, drops];
  }).filter(Boolean);
  const savedSets = (e) => e.sets.filter(isRealSet).map((s) => [
    Number(s.weight) || 0, Number(s.reps), s.type || 'normal', Number(s.partials) || 0,
    s.type === 'dropset' ? (s.drops || []).filter((d) => Number(d.reps) > 0).map((d) => [Number(d.weight) || 0, Number(d.reps)]) : []
  ]);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const base = draftFromSession(sess);
  const used = new Set();
  let changed = false;
  for (const le of saved.entries) {
    const i = sess.entries.findIndex((e, idx) => !used.has(idx) && e.exerciseId === le.exerciseId);
    if (i < 0) {
      // in der alten Version zur Einheit hinzugefügte Übung
      if (Idx.ex(le.exerciseId) && draftSets(le).length) { base.entries.push(le); changed = true; }
      continue;
    }
    used.add(i);
    const se = sess.entries[i];
    // Das gespeicherte Gerät gibt es nicht mehr: die alte Version hat diese Übung im offenen Entwurf dann selbst
    // umgehängt und ihre Zeilen neu aufgebaut – das ist keine Eingabe des Nutzers, die Einheit bleibt, wie sie ist.
    if (!Idx.mach(se.machineId)) continue;
    const setsChanged = !same(draftSets(le), savedSets(se));
    // Ein anderes Gerät zählt nur als Änderung, wenn das gespeicherte Gerät noch existiert (sonst war es der automatische Ersatz)
    const machineChanged = le.machineId !== se.machineId && Boolean(Idx.mach(se.machineId)) && Boolean(Idx.mach(le.machineId));
    if (!setsChanged && !machineChanged) continue;
    const target = base.entries[i];
    if (setsChanged) target.sets = le.sets;
    if (machineChanged) {
      target.machineId = le.machineId;
      target.machineName = machineName(le.machineId);
      target.unit = unitOf(le.machineId);
    }
    changed = true;
  }
  // In der alten Version aus der Einheit entfernte Übungen – nur wenn es die Übung selbst noch gibt
  const removed = new Set(sess.entries.map((e, idx) => idx)
    .filter((idx) => !used.has(idx) && Idx.ex(sess.entries[idx].exerciseId) && savedSets(sess.entries[idx]).length));
  if (removed.size) {
    base.entries = base.entries.filter((_, idx) => !removed.has(idx));
    changed = true;
  }
  if (!changed) return null;
  base.editDirty = true;
  return base;
}

/**
 * Beim Sichern geht der offene Entwurf zuerst und für sich auf die Platte, die Liste aller Entwürfe folgt in
 * einem zweiten Schritt (Storage.saveDrafts). Wurde die Seite genau dazwischen geschlossen, ist der einzeln
 * gesicherte Stand der neuere – dann gilt er auch für die Liste. Sonst ginge die letzte Eingabe verloren,
 * sobald die App später mit einem anderen Tag startet. Rückgabe: Schlüssel des übernommenen Entwurfs oder null.
 * (Entwürfe der bisherigen Version tragen keinen Zeitstempel und bleiben hiervon unberührt.)
 */
function adoptNewerActiveDraft(saved) {
  if (!saved || saved.legacy || saved.editingSessionId || !saved.touched || !Number.isFinite(saved.viewTs)) return null;
  const key = draftKey(saved.date, saved.splitId);
  const listed = S.drafts[key];
  if (listed && Number(listed.viewTs) >= saved.viewTs) return null;
  S.drafts[key] = saved;
  return key;
}

function restoreView(saved) {
  const today = todayIso();
  // Bearbeitung einer gespeicherten Einheit aus der bisherigen Version: echte, ungespeicherte Änderungen
  // weder still speichern noch still verwerfen – als „Ungespeichert“ anbieten (einmalig, unabhängig vom Datum).
  if (saved && saved.legacy && saved.editingSessionId) {
    const sess = S.sessions.find((x) => x.id === saved.editingSessionId);
    const merged = sess ? mergeLegacyEdit(saved, sess) : null;
    if (merged) { S.draft = merged; return; }
  }
  const recent = saved && Number.isFinite(saved.viewTs) && Date.now() - saved.viewTs < RESUME_WINDOW_MS;
  const resume = saved && (saved.date === today || recent);
  if (!resume) { openDay(today); return; }

  if (saved.editingSessionId) {
    const sess = S.sessions.find((s) => s.id === saved.editingSessionId);
    if (sess && saved.editDirty) { S.draft = saved; return; }     // ungespeicherte Änderungen zurückholen
    if (sess) { S.draft = draftFromSession(sess); return; }
    openDay(saved.date);
    return;
  }
  // Heutiger Entwurf der alten Version ohne Werte, aber mit umgebauter Übungsfolge: behalten
  if (saved.legacy && !saved.touched && splitById(saved.splitId)) {
    const fresh = buildDraftForSplit(saved.splitId, saved.date);
    if (draftShape(fresh) !== draftShape(saved)) saved.touched = true;
  }
  if (saved.touched) {
    S.draft = saved;
    S.drafts[draftKey(saved.date, saved.splitId)] = saved;
    return;
  }
  openDay(saved.date, splitById(saved.splitId) ? saved.splitId : null);
}

/**
 * Wie touchDraft(), aber für einen bestimmten Entwurf, der nicht mehr der angezeigte sein muss – etwa wenn
 * „Rückgängig“ erst nach einem Tageswechsel getippt wird. Markiert und gesichert wird genau dieser Entwurf;
 * der gerade angezeigte Tag bleibt unberührt.
 */
function touchDraftOf(d) {
  if (!d) return;
  if (d === S.draft) { touchDraft(); return; }
  if (d.editingSessionId) return;                              // verlassene Bearbeitung: wurde beim Verlassen gespeichert oder verworfen
  const key = draftKey(d.date, d.splitId);
  if (S.drafts[key] !== d) return;                             // Entwurf gibt es nicht mehr (abgeschlossen, zurückgesetzt)
  d.touched = true;
  Persist.listNow([key]);
}

/** Aktuelle Trainingsdauer des Entwurfs in Sekunden. */
function draftElapsedSec(d = S.draft) {
  if (!d) return 0;
  if (capForgottenTimer(d) && d === S.draft) Persist.draftSoon();
  const base = Number(d.timerElapsed) || 0;
  const running = Number(d.timerStartedAt) > 0 ? Math.max(0, Math.floor((Date.now() - d.timerStartedAt) / 1000)) : 0;
  return base + running;
}

let workoutTimerInterval = null;
function syncTimerInterval() {
  const d = S.draft;
  const shouldTick = Boolean(d && d.timerStartedAt && S.ui.tab === 'workout');
  if (shouldTick && !workoutTimerInterval) {
    workoutTimerInterval = setInterval(() => {
      const el = document.querySelector('[data-workout-timer]');
      if (!el || !S.draft || !S.draft.timerStartedAt) {
        clearInterval(workoutTimerInterval);
        workoutTimerInterval = null;
        return;
      }
      const sec = draftElapsedSec(S.draft);
      if (!S.draft.timerStartedAt) { renderView('workout'); return; }
      el.textContent = fmtTimer(sec);
    }, 1000);
  } else if (!shouldTick && workoutTimerInterval) {
    clearInterval(workoutTimerInterval);
    workoutTimerInterval = null;
  }
}

/** Zeit seit dem letzten Satz: aktualisiert nur den kleinen Text in der Satz-Marke – kein Ton, kein Vibrieren, kein Hinweis. */
let sinceSetInterval = null;
function syncSinceSet() {
  clearInterval(sinceSetInterval);
  sinceSetInterval = null;
  const d = S.draft;
  if (S.ui.tab !== 'workout' || !d || d.editingSessionId || !fmtSinceSet(lastSetDoneAt(d.entries))) return;
  sinceSetInterval = setInterval(() => {
    const els = S.ui.tab === 'workout' ? document.querySelectorAll('[data-since-set]') : [];
    let live = false;
    els.forEach((el) => {
      const text = fmtSinceSet(Number(el.dataset.sinceSet));
      el.textContent = text;
      if (text) live = true;
    });
    if (!live) { clearInterval(sinceSetInterval); sinceSetInterval = null; }
  }, 1000);
}

/** Kleine Zeit unter der Satznummer: läuft nur beim nächsten offenen Satz, bleibt nach dem Abhaken stehen. */
function sinceSetLabel(entry, s) {
  const d = S.draft;
  if (!d || d.editingSessionId) return '';
  if (s.completed) {
    const text = s.doneAt ? fmtSinceSet(lastSetDoneAt(d.entries, s.doneAt), s.doneAt) : '';
    return text ? html`<small class="set-since">${text}</small>` : '';
  }
  if (entry.sets.find((x) => !x.completed) !== s || sinceSetEntry(d.entries, d.sinceEntryId) !== entry) return '';
  const last = lastSetDoneAt(d.entries);
  const text = fmtSinceSet(last);
  return text ? html`<small class="set-since" data-since-set="${last}">${text}</small>` : '';
}

/** Setzt die automatisch gestartete Startzeit zurück, wenn kein Satz mehr abgehakt ist. */
function reconcileTimerAfterUncheck(d = S.draft) {
  if (!d || d.editingSessionId || d.timerManual || (Number(d.timerElapsed) || 0) > 0) return;
  const anyChecked = (d.entries || []).some((e) => (e.sets || []).some((s) => s.completed));
  if (!anyChecked && d.timerStartedAt) {
    delete d.timerStartedAt;
    if (d === S.draft) syncTimerInterval();
  }
}

/** Muss nach jeder Nutzereingabe im Entwurf aufgerufen werden. */
function touchDraft() {
  const d = S.draft;
  if (!d) return;
  if (d.editingSessionId) {
    d.editDirty = true;
  } else {
    d.touched = true;
    S.drafts[draftKey(d.date, d.splitId)] = d;
  }
  Persist.draftSoon();
}

const hasUnsavedEdits = () => Boolean(S.draft && S.draft.editingSessionId && S.draft.editDirty);

/** Baut den aktiven Entwurf neu aus dem Plan auf, sofern noch nichts eingetragen wurde. */
function refreshPristineDraft() {
  const d = S.draft;
  if (!d || d.editingSessionId || d.touched) return false;
  S.draft = buildDraftForSplit(d.splitId, d.date);
  return true;
}

/* ---------- Sätze ----------------------------------------------------------- */
function ghostSet(entry, setIdx) {
  const set = entry && entry.sets ? entry.sets[setIdx] : null;
  if (!set) return null;
  const last = lastPerformance(entry.exerciseId, entry.machineId, S.draft.date, S.draft.editingSessionId || null);
  if (!last || !Array.isArray(last.sets) || !last.sets.length) return null;
  if (set.type === 'warmup') {
    const prevWarmups = last.sets.filter((s) => s.type === 'warmup');
    const warmupIdx = entry.sets.slice(0, setIdx).filter((s) => s.type === 'warmup').length;
    return prevWarmups[warmupIdx] || null;
  }
  const prevWork = last.sets.filter((s) => s.type !== 'warmup');
  const workIdx = entry.sets.slice(0, setIdx).filter((s) => s.type !== 'warmup').length;
  return prevWork[workIdx] || null;
}

/**
 * Hakt einen Satz ab. Leere Felder übernehmen den grau angezeigten Vorwert –
 * „wie letztes Mal“ ist damit ein einziger Tipp.
 * Rückgabe: { ok: true } oder { ok: false, missing: 'weight' | 'reps', invalid? }
 * (invalid = im Feld steht etwas, das keine Zahl ist – dann wird NICHT stillschweigend der Vorwert genommen)
 */
function completeSet(entry, setIdx) {
  const set = entry.sets[setIdx];
  const ghost = ghostSet(entry, setIdx);
  const bw = entryBwState(entry, S.draft && S.draft.date);
  const bwBase = bw.hasBodyKg ? bw.baseKg : null;
  let w = parseNum(set.weight);
  let r = parseNum(set.reps);
  if (w === null && String(set.weight ?? '').trim() !== '') return { ok: false, missing: 'weight', invalid: true };
  if (r === null && String(set.reps ?? '').trim() !== '') return { ok: false, missing: 'reps', invalid: true };
  const typedW = w !== null;
  const typedR = r !== null;
  if (!typedW) {
    if (bwBase !== null) {
      w = ghost && Number.isFinite(Number(ghost.bwExtra)) ? Number(ghost.bwExtra) : 0;
    } else if (ghost) {
      w = Number(ghost.weight);
    }
  }
  if (!typedR && ghost) r = Number(ghost.reps);
  if (bwBase !== null && w !== null && bwBase + w < 0) return { ok: false, missing: 'weight', invalid: true };
  if (w === null || !Number.isFinite(w)) return { ok: false, missing: 'weight' };
  if (r === null || !Number.isFinite(r) || r <= 0) return { ok: false, missing: 'reps' };

  const adoptedAll = !typedW && !typedR;
  const before = !typedW || !typedR
    ? { weight: set.weight, reps: set.reps, partials: set.partials, drops: (set.drops || []).map((d) => ({ ...d })) }
    : null;
  set.weight = numToInput(w);
  set.reps = numToInput(r);
  if (set.partials === null || set.partials === undefined) {
    set.partials = adoptedAll && ghost ? clamp(Number(ghost.partials) || 0, 0, 5) : 0;
  }
  if (set.type === 'dropset' && adoptedAll && ghost && Array.isArray(ghost.drops)) {
    set.drops.forEach((d, k) => {
      const g = ghost.drops[k];
      if (!g) return;
      if (d.weight === '') {
        d.weight = bwBase !== null
          ? (Number.isFinite(Number(g.bwExtra)) ? numToInput(g.bwExtra) : '0')
          : numToInput(g.weight);
      }
      if (d.reps === '') d.reps = numToInput(g.reps);
    });
  }
  set.completed = true;
  // Merken, was der Haken eingetragen hat – nur im Arbeitsspeicher (nicht aufzählbar: wird weder gespeichert
  // noch kopiert). Wird der Haken gleich wieder entfernt, ist die Zeile damit wieder so leer wie vorher.
  delete set.adopted;
  if (before) Object.defineProperty(set, 'adopted', { value: { before, after: setInputSnapshot(set) }, enumerable: false, configurable: true, writable: true });
  return { ok: true, adopted: !typedW || !typedR };
}

const setInputSnapshot = (set) => JSON.stringify([set.weight, set.reps, set.partials ?? null, (set.drops || []).map((d) => [d.weight, d.reps])]);

/**
 * Haken wieder entfernen. Hat der Haken graue Vorwerte übernommen und wurde seitdem nichts an der Zeile
 * geändert, stehen danach wieder nur die selbst getippten Werte in den Feldern (bzw. keine).
 */
function uncompleteSet(set) {
  set.completed = false;
  const a = set.adopted;
  delete set.adopted;
  if (!a || setInputSnapshot(set) !== a.after) return;
  set.weight = a.before.weight;
  set.reps = a.before.reps;
  set.partials = a.before.partials;
  set.drops = a.before.drops;
}

function cleanDraftSet(s, bwBase = null) {
  const rawW = String(s.weight ?? '').trim();
  const w = bwBase !== null && rawW === '' && s.completed ? 0 : parseNum(s.weight);
  const r = parseNum(s.reps);
  if (w === null || r === null || !(r > 0)) return null;
  if (bwBase !== null && bwBase + w < 0) return null;
  const totalW = bwBase !== null ? calcBodyweightTotal(bwBase, w) : w;
  const drops = s.type === 'dropset'
    ? (s.drops || [])
      .map((d) => {
        const dw = parseNum(d && d.weight);
        const dr = parseNum(d && d.reps);
        if (dw === null || dr === null || !(dr > 0)) return null;
        if (bwBase !== null) {
          if (bwBase + dw < 0) return null;
          return { weight: calcBodyweightTotal(bwBase, dw), bwBase, bwExtra: Math.round(dw * 100) / 100, reps: dr };
        }
        return { weight: dw, reps: dr };
      })
      .filter(Boolean)
    : [];
  const out = {
    weight: totalW,
    reps: r,
    type: SET_TYPES.includes(s.type) ? s.type : 'normal',
    partials: s.partials !== null && s.partials !== undefined ? Math.max(0, parseInt(s.partials, 10) || 0) : 0,
    drops
  };
  if (bwBase !== null) {
    out.bwBase = Math.round(bwBase * 100) / 100;
    out.bwExtra = Math.round(w * 100) / 100;
  }
  return out;
}

/** Hat der Nutzer in dieser Zeile etwas getippt (Last, Wdh. oder eine Drop-Stufe)? */
const setHasTypedValue = (s) =>
  String(s.weight ?? '').trim() !== '' || String(s.reps ?? '').trim() !== '' ||
  (s.drops || []).some((d) => String(d.weight ?? '').trim() !== '' || String(d.reps ?? '').trim() !== '');

/** Zählt die Arbeitssätze des Entwurfs (Aufwärmsätze werden für 0/X ignoriert, aber fürs Speichern erfasst). */
function draftSetCounts(draft) {
  let total = 0;
  let checked = 0;
  let filledUnchecked = 0;
  let totalChecked = 0;
  let totalUnchecked = 0;
  for (const e of draft.entries) {
    const bw = entryBwState(e, draft.date);
    const bwBase = bw.hasBodyKg ? bw.baseKg : null;
    for (const s of e.sets) {
      const valid = Boolean(cleanDraftSet(s, bwBase));
      if (valid) {
        if (s.completed) totalChecked++;
        else totalUnchecked++;
      }
      if (s.type === 'warmup') continue;
      total++;
      if (s.completed && valid) checked++;
      else if (valid) filledUnchecked++;
    }
  }
  return { total, checked, filledUnchecked, totalChecked, totalUnchecked, anyValid: totalChecked + totalUnchecked };
}

/**
 * Zeilen mit Eingaben, die so noch nicht gespeichert werden können – damit beim Abschließen nichts
 * stillschweigend verloren geht:
 *   'ghostable'  – es fehlt nur eine Angabe, für die ein grauer Vorwert bereitsteht (wie beim Abhaken)
 *   'incomplete' – eine Angabe fehlt ohne Vorwert, ist 0 oder keine lesbare Zahl
 */
function pendingRows(draft) {
  const out = [];
  draft.entries.forEach((entry, i) => {
    const bw = entryBwState(entry, draft.date);
    const bwBase = bw.hasBodyKg ? bw.baseKg : null;
    entry.sets.forEach((s, j) => {
      if (cleanDraftSet(s, bwBase) || !setHasTypedValue(s)) return;
      const rawW = String(s.weight ?? '').trim();
      const rawR = String(s.reps ?? '').trim();
      const w = parseNum(rawW);
      const r = parseNum(rawR);
      const unreadable = (rawW !== '' && (w === null || (bwBase !== null && bwBase + w < 0))) || (rawR !== '' && r === null);
      const ghost = draft === S.draft ? ghostSet(entry, j) : null;
      const weightOk = bwBase !== null
        ? (rawW !== '' ? (w !== null && bwBase + w >= 0) : true)
        : (rawW !== '' ? w !== null : Boolean(ghost) && Number.isFinite(Number(ghost.weight)));
      const repsOk = rawR !== '' ? r > 0 : Boolean(ghost) && Number(ghost.reps) > 0;
      const missing = rawW !== '' && (w === null || (bwBase !== null && bwBase + w < 0))
        ? 'weight'
        : (rawR !== '' && !(r > 0) ? 'reps' : (rawW === '' && bwBase === null ? 'weight' : 'reps'));
      out.push({ i, j, entry, missing, kind: !unreadable && weightOk && repsOk ? 'ghostable' : 'incomplete' });
    });
  });
  return out;
}

/* ---------- Einheit abschließen --------------------------------------------- */
function sessionEntriesFromDraft(draft, includeUnchecked) {
  const out = [];
  // Wird eine gespeicherte Einheit bearbeitet, kennt sie Name und Einheit inzwischen gelöschter Übungen/Geräte
  const original = draft.editingSessionId ? S.sessions.find((x) => x.id === draft.editingSessionId) : null;
  for (const entry of draft.entries) {
    const bw = entryBwState(entry, draft.date);
    const bwBase = bw.hasBodyKg ? bw.baseKg : null;
    const sets = [];
    for (const s of entry.sets) {
      if (!s.completed && !includeUnchecked) continue;
      const c = cleanDraftSet(s, bwBase);
      if (c) sets.push(c);
    }
    if (!sets.length) continue;
    const stored = original
      ? original.entries.find((x) => x.exerciseId === entry.exerciseId && x.machineId === entry.machineId) || null
      : null;
    const snap = {
      exerciseName: entry.exerciseName || (stored && stored.exerciseName) || entry.labelOverride,
      machineName: entry.machineName || (stored && stored.machineName),
      unit: entry.unit || (stored && stored.unit)
    };
    out.push({
      exerciseId: entry.exerciseId,
      machineId: entry.machineId,
      // Momentaufnahme: bleibt lesbar, auch wenn Übung/Gerät später gelöscht wird
      exerciseName: exerciseName(entry.exerciseId, snap),
      machineName: machineName(entry.machineId, snap),
      unit: unitOf(entry.machineId, snap),
      sets
    });
  }
  return out;
}

function upsertSession(rec) {
  const i = S.sessions.findIndex((s) => s.id === rec.id);
  if (i >= 0) S.sessions[i] = rec; else S.sessions.push(rec);
  sortSessions();
  Idx.touch();
  return Storage.bg(Storage.putOne('sessions', rec));
}

function removeSession(id) {
  const sess = S.sessions.find((s) => s.id === id) || null;
  if (!sess) return null;
  S.sessions = S.sessions.filter((s) => s.id !== id);
  Idx.touch();
  Storage.bg(Storage.deleteOne('sessions', id));
  return sess;
}

/**
 * Speichert den aktiven Entwurf als Einheit (oder als abgehakten Tag ohne Sätze).
 * mode: 'all' → alle ausgefüllten Sätze · 'checked' → nur abgehakte
 */
function finishDraft(mode = 'all', skipKind = null) {
  const draft = S.draft;
  if (!draft) return null;
  const existing = draft.editingSessionId ? S.sessions.find((s) => s.id === draft.editingSessionId) : null;
  const entries = sessionEntriesFromDraft(draft, mode === 'all');
  const split = splitById(draft.splitId);
  const isRestSplit = Boolean((split && split.isRest) || draft.isRest);
  const baseName = String(draft.splitName || (split && split.name) || 'Training').replace(/\s*\(Abgehakt\)\s*$/i, '');

  const durationSec = existing
    ? (Number.isFinite(draft.duration) && draft.duration >= 0 ? Math.round(draft.duration) : (existing.duration || 0))
    : draftElapsedSec(draft);
  const rec = {
    id: existing ? existing.id : uid('sess'),
    date: draft.date,
    timestamp: existing ? existing.timestamp : Date.now(),
    splitId: draft.splitId || (entries.length ? '' : 'rest_day'),
    splitName: entries.length ? baseName : (isRestSplit ? (baseName || 'Pausentag') : `${baseName} (Abgehakt)`),
    isRestDay: entries.length === 0,
    entries
  };
  if (!entries.length && SKIP_KINDS.includes(skipKind)) {
    rec.skipKind = skipKind;
    rec.splitName = baseName;                 // „Push“ statt „Push (Abgehakt)“ – die Art steht in skipKind
  }
  if (entries.length && durationSec > 0) rec.duration = durationSec;
  else delete rec.duration;
  if (existing && existing.demo) rec.demo = true;

  upsertSession(rec);
  // Nur den Entwurf entfernen, der gerade gespeichert wurde – ein daneben angefangener weiterer Entwurf
  // für denselben Tag (zweite Einheit) bleibt erhalten, auch wenn eine gespeicherte Einheit bearbeitet wurde.
  const key = draftKey(draft.date, draft.splitId);
  if (!existing || S.drafts[key] === draft) delete S.drafts[key];
  S.draft = draftFromSession(rec);
  Persist.draftNow();
  return rec;
}

/** Pausentag direkt im Kalender abhaken (kein Doppel-Eintrag mehr möglich). */
function logRestDay(date) {
  const existing = Idx.sessionsOn(date).find((s) => s.isRestDay);
  if (existing) return { record: existing, created: false };
  const natural = splitForDate(date);
  const useNatural = natural && natural.isRest;
  const rec = {
    id: uid('sess'),
    date,
    timestamp: Date.now(),
    splitId: useNatural ? natural.id : 'rest_day',
    splitName: useNatural ? natural.name : 'Pausentag',
    isRestDay: true,
    entries: []
  };
  upsertSession(rec);
  return { record: rec, created: true };
}

/**
 * Trainingstag „mit Vorwerten“ nachtragen: übernimmt je Übung die letzte Leistung bis zu diesem Datum
 * (liegt der Tag vor allen Werten: die zeitlich nächste, siehe lastPerformance). Übungen ohne Vorwerte
 * werden ausgelassen. Gibt es für KEINE Übung Werte, wird der Tag wie in der bisherigen Version ohne Werte
 * abgehakt (withoutValues) – der Tag lässt sich also immer mit einem Tipp nachtragen.
 */
function quickLogSplit(date, splitId) {
  const split = splitById(splitId);
  if (!split) return { record: null, skipped: 0 };
  const entries = [];
  let skipped = 0;
  for (const item of split.items) {
    if (!Idx.ex(item.exerciseId)) continue;
    const machineId = pickMachineId(item.exerciseId, item.defaultMachineId, date);
    const last = machineId ? lastPerformance(item.exerciseId, machineId, date) : null;
    const sets = last ? last.sets.map(normSet).filter(Boolean) : [];
    if (!sets.length) { skipped++; continue; }
    entries.push({
      exerciseId: item.exerciseId,
      machineId,
      exerciseName: exerciseName(item.exerciseId),
      machineName: machineName(machineId),
      unit: unitOf(machineId),
      sets
    });
  }
  let withoutValues = false;
  if (!entries.length) {
    // Für keine Übung dieses Tages gibt es Werte: Der Tag wird trotzdem als Training abgehakt – wie in der
    // bisherigen Version mit leeren Sätzen je Übung. Sie zählen nirgends mit, erscheinen als „ohne Werte
    // abgehakt“ und lassen sich später über „Bearbeiten“ nachtragen.
    for (const item of split.items) {
      if (!Idx.ex(item.exerciseId)) continue;
      const machineId = pickMachineId(item.exerciseId, item.defaultMachineId, date);
      if (!machineId) continue;
      entries.push({
        exerciseId: item.exerciseId,
        machineId,
        exerciseName: exerciseName(item.exerciseId),
        machineName: machineName(machineId),
        unit: unitOf(machineId),
        sets: Array.from({ length: clamp(parseInt(item.targetSets, 10) || 2, 1, 20) }, () => ({ weight: 0, reps: 0, type: 'normal', partials: 0, drops: [] }))
      });
    }
    if (!entries.length) return { record: null, skipped };
    withoutValues = true;
    skipped = 0;
  }
  const rec = {
    id: uid('sess'), date, timestamp: Date.now(),
    splitId: split.id, splitName: split.name, isRestDay: false, entries
  };
  upsertSession(rec);
  return { record: rec, skipped, withoutValues };
}

/* ---------- Auswertung ------------------------------------------------------ */
function currentWeek() {
  const monday = mondayOf(todayIso());
  return { monday, sunday: addDays(monday, 6), week: isoWeek(monday) };
}

function getCategoryTarget(catId) {
  const val = S.volumeTargets ? S.volumeTargets[catId] : undefined;
  if (typeof val === 'number' && val >= 0) return val;
  return DEFAULT_VOLUME_TARGETS[catId] ?? 8;
}

/** Arbeitssätze der laufenden Woche je Muskelgruppe (Sekundärmuskeln zählen 0,5×; Gesamt-Ring zählt nur reale Sätze). */
function weeklyVolume() {
  const { monday, sunday, week } = currentWeek();
  const counts = Object.fromEntries(CATEGORY_IDS.map((c) => [c, 0]));
  let realTotal = 0;
  for (const sess of S.sessions) {
    if (sess.date < monday || sess.date > sunday) continue;
    for (const entry of sess.entries) {
      const n = entry.sets.filter(isWorkingSet).length;
      if (!n) continue;
      realTotal += n;
      const ex = Idx.ex(entry.exerciseId);
      const cat = (ex && ex.category) || 'Sonstiges';
      counts[cat] = (counts[cat] || 0) + n;
      if (ex && Array.isArray(ex.secondaryCategories)) {
        for (const sec of ex.secondaryCategories) {
          if (sec && sec !== cat && sec in counts) counts[sec] += n * 0.5;
        }
      }
    }
  }
  const rows = TARGET_CATEGORIES.map((c) => ({
    id: c.id,
    name: c.name,
    count: Math.round((counts[c.id] || 0) * 10) / 10,
    target: getCategoryTarget(c.id)
  }));
  const other = Math.round((counts.Sonstiges || 0) * 10) / 10;
  return {
    monday, sunday, week, rows, other,
    total: realTotal,
    totalTarget: rows.reduce((a, r) => a + r.target, 0)
  };
}

/**
 * Monatskalender. „Offen“ zählt erst ab dem ersten Eintrag überhaupt – vorher
 * war bei neuen Nutzern der komplette Monat rot und die Quote bei wenigen %.
 */
function calendarMonth(year, month) {
  const today = todayIso();
  const firstLog = Idx.firstLog();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const cells = [];
  let done = 0;
  let missed = 0;
  let workouts = 0;
  let skipped = 0;
  let sick = 0;
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${year}-${pad2(month + 1)}-${pad2(day)}`;
    const logs = Idx.sessionsOn(date);
    let kind = 'none';
    let label = '';
    const workoutLog = logs.find(isWorkoutSession);
    const skipLog = workoutLog ? null : logs.find((x) => x.skipKind) || null;   // Training gewinnt immer
    if (logs.length && skipLog) {
      kind = skipLog.skipKind;
      if (kind === 'skip') skipped++; else sick++;
    } else if (logs.length) {
      done++;
      const workout = workoutLog;
      if (workout) { workouts++; label = shortSplitName(workout.splitName); }
      kind = workout ? 'workout' : 'rest';
    } else if (date < today && firstLog && date >= firstLog) {
      missed++;
      kind = 'missed';
    } else if (date > today) {
      kind = 'future';
    }
    cells.push({ date, day, kind, label, isToday: date === today, logs });
  }
  const relevant = done + missed + skipped;            // Krank zählt nicht gegen die Quote
  return { offset, cells, done, missed, workouts, skipped, sick, rate: relevant > 0 ? Math.round((done / relevant) * 100) : null };
}

/** Alle Übungen, zu denen es mindestens einen Arbeitssatz gibt. */
function trackedExercises() {
  const counts = new Map();
  const names = new Map();
  for (const sess of S.sessions) {
    const seen = new Set();
    for (const entry of sess.entries) {
      if (!entry.sets.some(isWorkingSet) || seen.has(entry.exerciseId)) continue;
      seen.add(entry.exerciseId);
      counts.set(entry.exerciseId, (counts.get(entry.exerciseId) || 0) + 1);
      if (!names.has(entry.exerciseId)) names.set(entry.exerciseId, exerciseName(entry.exerciseId, entry));
    }
  }
  return Array.from(counts, ([id, sessionCount]) => ({ id, name: names.get(id), sessionCount }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/**
 * Verlauf einer Übung, gruppiert nach Gerät (kg und Pin bleiben strikt getrennt).
 * Je Einheit ein Punkt mit e1RM, Maximallast, Volumen und Top-Satz.
 */
function progressionGroups(exerciseId) {
  const groups = new Map();
  // Geräte mit Körpergewicht-Gesamtlast (ab 4.6.0): ältere Sätze (nur Zusatzgewicht) bekommen eine eigene Linie,
  // damit der Verlauf beim Einschalten nicht springt. Ohne Körpergewicht-Sätze bleibt alles wie bisher.
  const bwMachines = new Set();
  for (const sess of S.sessions) {
    for (const entry of sess.entries) {
      if (entry.exerciseId === exerciseId && entry.sets.some((s) => isWorkingSet(s) && isBwTotalSet(s))) bwMachines.add(entry.machineId);
    }
  }
  const LEGACY = '|nur-zusatz';
  for (let i = S.sessions.length - 1; i >= 0; i--) { // chronologisch aufsteigend
    const sess = S.sessions[i];
    const perMachine = new Map();
    for (const entry of sess.entries) {
      if (entry.exerciseId !== exerciseId) continue;
      const push = (key, list) => {
        if (!list.length) return;
        if (!perMachine.has(key)) perMachine.set(key, { entry, sets: [] });
        perMachine.get(key).sets.push(...list);
      };
      if (bwMachines.has(entry.machineId)) {
        push(entry.machineId, entry.sets.filter((s) => isBwTotalSet(s)));
        push(entry.machineId + LEGACY, entry.sets.filter((s) => !isBwTotalSet(s)));
      } else {
        push(entry.machineId, entry.sets);
      }
    }
    for (const [groupId, { entry, sets }] of perMachine) {
      const legacy = groupId.endsWith(LEGACY);
      const machineId = legacy ? groupId.slice(0, -LEGACY.length) : groupId;
      const working = sets.filter(isWorkingSet);
      if (!working.length) continue;
      let e1rm = 0;
      let maxWeight = -Infinity;
      let volume = 0;
      let topSet = working[0];
      for (const s of working) {
        const w = Number(s.weight) || 0;
        e1rm = Math.max(e1rm, calcE1RM(w, s.reps, s.partials));
        maxWeight = Math.max(maxWeight, w);
        volume += calcSetVolume(s);
        const tw = Number(topSet.weight) || 0;
        if (w > tw || (w === tw && effectiveReps(s.reps, s.partials) > effectiveReps(topSet.reps, topSet.partials))) topSet = s;
      }
      if (!groups.has(groupId)) {
        const name = machineName(machineId, entry);
        groups.set(groupId, { machineId: groupId, name: legacy ? `${name} · alt (nur Zusatz)` : name, unit: unitOf(machineId, entry), points: [] });
      }
      groups.get(groupId).points.push({
        t: isoTs(sess.date),
        date: sess.date,
        sessionId: sess.id,
        splitName: sess.splitName,
        e1rm: Math.round(e1rm * 10) / 10,
        maxWeight: Math.round(maxWeight * 100) / 100,
        volume: Math.round(volume),
        topSet,
        sets: sets.filter(isRealSet)
      });
    }
  }
  // Feste Farb-Reihenfolge je Einheit: Farbe folgt dem Gerät, nicht dem Rang.
  const list = Array.from(groups.values()).sort((a, b) => a.machineId.localeCompare(b.machineId));
  const slotCounter = { kg: 0, pin: 0 };
  for (const g of list) g.slot = slotCounter[g.unit]++;
  return list.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/* ---------- Übungen, Geräte, Plan ------------------------------------------- */
/** Schreibt Namen/Einheit in alle Verlaufseinträge, die gleich ihren Bezug verlieren. */
function snapshotHistoryRefs(match) {
  const changed = [];
  for (const sess of S.sessions) {
    let hit = false;
    for (const e of sess.entries) {
      if (!match(e)) continue;
      e.exerciseName = exerciseName(e.exerciseId, e);
      e.machineName = machineName(e.machineId, e);
      e.unit = unitOf(e.machineId, e);
      hit = true;
    }
    if (hit) changed.push(sess);
  }
  return changed;
}

const countHistoryRefs = (match) =>
  S.sessions.reduce((n, sess) => n + (sess.entries.some(match) ? 1 : 0), 0);

function applyBwToExercise(ex, { bodyweight, bwPct, bwClothingKg, bwBelt }) {
  const next = readBwFields({ bodyweight: Boolean(bodyweight), bwPct, bwClothingKg, bwBelt });
  delete ex.bodyweight; delete ex.bwPct; delete ex.bwClothingKg; delete ex.bwBelt;
  if (next && next.enabled) {
    ex.bodyweight = true;
    ex.bwPct = next.pct;
    ex.bwClothingKg = next.clothingKg;
    ex.bwBelt = next.belt;
  }
}

function applyBwToMachine(m, { bodyweight, bwPct, bwClothingKg, bwBelt }) {
  delete m.bodyweight; delete m.bwPct; delete m.bwClothingKg; delete m.bwBelt;
  if (m.unit === 'pin') return;
  const next = readBwFields({ bodyweight: Boolean(bodyweight), bwPct, bwClothingKg, bwBelt });
  const exCfg = readBwFields(Idx.ex(m.exerciseId)) || { enabled: false, pct: DEFAULT_BW_PCT, clothingKg: DEFAULT_BW_CLOTHING_KG, belt: false };
  const sameAsEx = next.enabled === exCfg.enabled
    && (!next.enabled || (next.pct === exCfg.pct && next.clothingKg === exCfg.clothingKg && next.belt === exCfg.belt));
  if (sameAsEx) return;
  if (!next.enabled) {
    m.bodyweight = false;
    return;
  }
  m.bodyweight = true;
  m.bwPct = next.pct;
  m.bwClothingKg = next.clothingKg;
  m.bwBelt = next.belt;
}

function createExercise({ name, category, machineName: mName, unit, bodyweight, bwPct, bwClothingKg, bwBelt, secondaryCategories }) {
  const cat = CATEGORY_IDS.includes(category) ? category : 'Sonstiges';
  const ex = { id: uid('ex'), name: name.trim(), category: cat };
  const sec = normSecondaryCategories(secondaryCategories, cat);
  if (sec.length) ex.secondaryCategories = sec;
  const machUnit = unit === 'pin' ? 'pin' : 'kg';
  if (machUnit !== 'pin' && bodyweight) {
    applyBwToExercise(ex, { bodyweight: true, bwPct, bwClothingKg, bwBelt });
  }
  const mach = { id: uid('m'), exerciseId: ex.id, name: (mName || '').trim() || 'Standard-Gerät', setupNote: '', unit: machUnit };
  S.exercises.push(ex);
  S.machines.push(mach);
  Idx.touch();
  Storage.bg(Promise.all([Storage.putOne('exercises', ex), Storage.putOne('machines', mach)]));
  return ex;
}

function updateExercise(exerciseId, { name, category, bodyweight, bwPct, bwClothingKg, bwBelt, secondaryCategories }) {
  const ex = Idx.ex(exerciseId);
  if (!ex) return;
  const cat = CATEGORY_IDS.includes(category) ? category : 'Sonstiges';
  ex.name = name.trim();
  ex.category = cat;
  const sec = normSecondaryCategories(Array.isArray(secondaryCategories) ? secondaryCategories : ex.secondaryCategories, cat);
  if (sec.length) ex.secondaryCategories = sec;
  else delete ex.secondaryCategories;
  if (typeof bodyweight === 'boolean') {
    applyBwToExercise(ex, { bodyweight, bwPct, bwClothingKg, bwBelt });
  }
  // Kopien des Namens in Plan und Entwürfen mitziehen (alte Version zeigte dort den alten Namen weiter)
  const touchedSplits = [];
  for (const sp of S.splits) {
    let hit = false;
    for (const it of sp.items) if (it.exerciseId === exerciseId) { it.labelOverride = ex.name; hit = true; }
    if (hit) touchedSplits.push(sp);
  }
  for (const d of [S.draft, ...Object.values(S.drafts)]) {
    if (!d) continue;
    for (const e of d.entries) if (e.exerciseId === exerciseId) e.labelOverride = ex.name;
  }
  Idx.touch();
  Storage.bg(Promise.all([
    Storage.putOne('exercises', ex),
    touchedSplits.length ? Storage.putMany('splits', touchedSplits) : null,
    Persist.draftNow()
  ]));
}

function deleteExercise(exerciseId) {
  const ex = Idx.ex(exerciseId);
  if (!ex) return;
  const changedSessions = snapshotHistoryRefs((e) => e.exerciseId === exerciseId);
  const machineIds = S.machines.filter((m) => m.exerciseId === exerciseId).map((m) => m.id);
  const touchedSplits = [];
  for (const sp of S.splits) {
    const before = sp.items.length;
    sp.items = sp.items.filter((it) => it.exerciseId !== exerciseId);
    if (sp.items.length !== before) touchedSplits.push(sp);
  }
  // Angefangene Trainings: Zeilen OHNE Eingaben verschwinden mit der Übung; bereits eingetragene Sätze bleiben
  // stehen (mit Name und Einheit als Momentaufnahme) und werden beim Abschließen ganz normal gespeichert.
  const machById = new Map(S.machines.map((m) => [m.id, m]));
  const stampSnapshot = (e) => {
    const m = machById.get(e.machineId);
    e.labelOverride = ex.name;
    e.exerciseName = ex.name;
    if (m) { e.machineName = m.name; e.unit = m.unit === 'pin' ? 'pin' : 'kg'; }
  };
  for (const d of new Set([S.draft, ...Object.values(S.drafts)])) {
    if (!d) continue;
    if (d.editingSessionId) {
      // Bearbeitung einer gespeicherten Einheit: nichts entfernen, aber Name/Gerät/Einheit festhalten –
      // sonst würde ein in dieser Bearbeitung hinzugefügter Eintrag als „Gelöschtes Gerät · kg“ gespeichert.
      for (const e of d.entries) if (e.exerciseId === exerciseId) stampSnapshot(e);
      continue;
    }
    d.entries = d.entries.filter((e) => {
      if (e.exerciseId !== exerciseId) return true;
      if (!d.touched && !entryHasInput(e)) return false;
      stampSnapshot(e);
      return true;
    });
  }
  S.exercises = S.exercises.filter((e) => e.id !== exerciseId);
  S.machines = S.machines.filter((m) => m.exerciseId !== exerciseId);
  Idx.touch();
  Storage.bg(Promise.all([
    Storage.deleteOne('exercises', exerciseId),
    Storage.deleteMany('machines', machineIds),
    Storage.putMany('splits', touchedSplits),
    Storage.putMany('sessions', changedSessions),
    Persist.draftNow()
  ]));
}

function createMachine(exerciseId, { name, unit, setupNote, bodyweight, bwPct, bwClothingKg, bwBelt }) {
  const mach = { id: uid('m'), exerciseId, name: name.trim(), setupNote: (setupNote || '').trim(), unit: unit === 'pin' ? 'pin' : 'kg' };
  if (typeof bodyweight === 'boolean' && mach.unit !== 'pin') {
    applyBwToMachine(mach, { bodyweight, bwPct, bwClothingKg, bwBelt });
  }
  S.machines.push(mach);
  Idx.touch();
  Storage.bg(Storage.putOne('machines', mach));
  return mach;
}

function updateMachine(machineId, { name, unit, setupNote, bodyweight, bwPct, bwClothingKg, bwBelt }) {
  const m = Idx.mach(machineId);
  if (!m) return;
  if (typeof name === 'string' && name.trim()) m.name = name.trim();
  if (unit === 'kg' || unit === 'pin') m.unit = unit;
  if (typeof setupNote === 'string') m.setupNote = setupNote.trim();
  if (m.unit === 'pin') {
    delete m.bodyweight; delete m.bwPct; delete m.bwClothingKg; delete m.bwBelt;
  } else if (typeof bodyweight === 'boolean') {
    applyBwToMachine(m, { bodyweight, bwPct, bwClothingKg, bwBelt });
  }
  Idx.touch();
  Storage.bg(Storage.putOne('machines', m));
}

function deleteMachine(machineId) {
  const machine = Idx.mach(machineId);
  if (!machine) return;
  const exId = machine.exerciseId;
  const changedSessions = snapshotHistoryRefs((e) => e.machineId === machineId);
  S.machines = S.machines.filter((m) => m.id !== machineId);
  Idx.touch();
  const writes = [Storage.deleteOne('machines', machineId), Storage.putMany('sessions', changedSessions)];

  let remaining = Idx.machinesOf(exId);
  if (!remaining.length) {
    const fallback = { id: uid('m'), exerciseId: exId, name: 'Standard-Gerät', setupNote: '', unit: 'kg' };
    S.machines.push(fallback);
    Idx.touch();
    writes.push(Storage.putOne('machines', fallback));
    remaining = [fallback];
  }
  const replacementId = remaining[0].id;

  const touchedSplits = [];
  for (const sp of S.splits) {
    let hit = false;
    for (const it of sp.items) if (it.defaultMachineId === machineId) { it.defaultMachineId = replacementId; hit = true; }
    if (hit) touchedSplits.push(sp);
  }
  writes.push(Storage.putMany('splits', touchedSplits));

  for (const d of new Set([S.draft, ...Object.values(S.drafts)])) {
    if (!d) continue;
    for (const entry of d.entries) {
      if (entry.machineId !== machineId) continue;
      if (d.editingSessionId) {
        // Bearbeitung einer gespeicherten Einheit: Eintrag bleibt am gelöschten Gerät, mit Name und Einheit als Momentaufnahme
        entry.machineName = machine.name;
        entry.unit = machine.unit === 'pin' ? 'pin' : 'kg';
        continue;
      }
      entry.machineId = replacementId;
      if (!entryHasInput(entry)) entry.sets = buildSetRows(entry.exerciseId, replacementId, entry.targetSets, d.date);
    }
  }
  writes.push(Persist.draftNow());
  Storage.bg(Promise.all(writes));
}

function saveSplit(split) {
  return Storage.bg(Storage.putOne('splits', split));
}
/** Reihenfolge der Trainingstage speichern: geschrieben werden nur die Tage, deren Position sich geändert hat. */
function saveSplitOrder() {
  const before = new Map(S.splits.map((sp) => [sp.id, sp.order]));
  normalizeSplitOrder();
  const changed = S.splits.filter((sp) => before.get(sp.id) !== sp.order);
  return Storage.bg(Storage.putMany('splits', changed));
}

function createSplit({ name, isRest }) {
  const split = { id: uid('day'), order: 0, name: name.trim(), isRest: Boolean(isRest), items: [] };
  S.splits.splice(insertIndexForNewSplit(split.name), 0, split);
  saveSplitOrder();
  return split;
}

function moveSplit(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= S.splits.length) return false;
  [S.splits[index], S.splits[target]] = [S.splits[target], S.splits[index]];
  saveSplitOrder(); // Reihenfolge bleibt jetzt erhalten (vorher sortierte die App sofort zurück)
  return true;
}

function deleteSplit(splitId) {
  if (S.splits.length <= 1) return false;
  S.splits = S.splits.filter((s) => s.id !== splitId);
  normalizeSplitOrder();
  Storage.bg(Promise.all([Storage.deleteOne('splits', splitId), Storage.putMany('splits', S.splits)]));
  // Angefangene Trainings dieses Tages (mit Eingaben) bleiben erhalten – sie lassen sich weiter abschließen.
  // Nur eine noch leere Ansicht des gelöschten Tages wird durch den Tag laut Plan ersetzt.
  if (S.draft && !S.draft.editingSessionId && S.draft.splitId === splitId && !S.draft.touched) openDay(S.draft.date);
  Persist.draftNow();
  return true;
}

function addSplitItem(splitId, exerciseId, targetSets) {
  const split = splitById(splitId);
  const ex = Idx.ex(exerciseId);
  if (!split || !ex) return null;
  const sets = clamp(parseInt(targetSets, 10) || 2, 1, 20);
  const item = {
    exerciseId,
    labelOverride: ex.name,
    targetSets: sets,
    targetRepRange: `${sets} WS`,
    defaultMachineId: ensureMachine(exerciseId).id
  };
  split.isRest = false;
  split.items.push(item);
  saveSplit(split);
  syncDraftWithTemplate(split, { added: item });
  return item;
}

/**
 * Planänderungen wirken auf den geöffneten Entwurf nur, solange dort noch
 * nichts eingetragen ist. Vorher löschte jede Planänderung während des
 * Trainings alle bereits eingetragenen Werte.
 */
function syncDraftWithTemplate(split, { added = null } = {}) {
  const d = S.draft;
  if (!d || d.editingSessionId || d.splitId !== split.id) return;
  if (!d.touched) {
    S.draft = buildDraftForSplit(split.id, d.date);
  } else if (added) {
    d.isRest = false;
    d.entries.push(newDraftEntry(added.exerciseId, {
      targetSets: added.targetSets, targetRepRange: added.targetRepRange,
      preferredMachineId: added.defaultMachineId, date: d.date
    }));
  }
  Persist.draftNow();
}

/* ---------- Backup ---------------------------------------------------------- */
function buildBackupPayload() {
  return {
    app: BACKUP_APP_ID,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    data: {
      exercises: S.exercises,
      machines: S.machines,
      splits: S.splits,
      sessions: S.sessions,
      drafts: S.drafts,
      volumeTargets: S.volumeTargets,
      ...(Nutri.loaded ? { nutrition: { foods: Nutri.foods, entries: Nutri.log, goals: Nutri.goals, weights: Nutri.weights, profile: Nutri.profile, weightGoals: Nutri.weightGoals, ...(Nutri.templates.length ? { templates: Nutri.templates } : {}), ...(Nutri.creatine.length ? { creatine: Nutri.creatine } : {}), dailies: Nutri.dailies, ...(Object.keys(Nutri.dailyLog).length ? { dailyLog: Nutri.dailyLog } : {}) } } : {})
    }
  };
}

/**
 * Prüft ein Backup, bevor irgendetwas überschrieben wird.
 * Rückgabe: { ok: true, data, counts, dropped } oder { ok: false, error }
 */
/**
 * JSON lesen; klappt es nicht, ein zweiter Versuch ohne Zeilenumbrüche. Backups sind kompakt (ohne Umbrüche),
 * in Teilen kopiert und in einer Notiz zusammengesetzt landet aber oft ein Umbruch mitten in einem Wert.
 */
function parseJsonLenient(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch (first) {
    try { return JSON.parse(t.replace(/[\r\n\u2028\u2029]+/g, '')); } catch (_) { throw first; }
  }
}

function parseBackup(jsonStr) {
  if (!jsonStr || !String(jsonStr).trim()) return { ok: false, error: 'Bitte Backup-Daten einfügen.' };
  let parsed;
  try { parsed = parseJsonLenient(jsonStr); } catch (e) {
    return { ok: false, error: 'Das ist kein gültiges JSON. Bitte den kompletten Backup-Text einfügen.' };
  }
  const src = parsed && typeof parsed === 'object' ? (parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed) : null;
  if (!src || !Array.isArray(src.exercises) || !Array.isArray(src.machines) || !Array.isArray(src.splits) || !Array.isArray(src.sessions)) {
    return { ok: false, error: 'Ungültiges Backup-Format: Übungen, Geräte, Plan oder Einheiten fehlen.' };
  }
  const exercises = dedupeById(src.exercises.map(normExercise).filter(Boolean));
  const exIds = new Set(exercises.map((e) => e.id));
  // Geräte ohne (noch vorhandene) Übung bleiben erhalten: der Verlauf braucht ihren Namen und ihre Einheit
  const machines = dedupeById(src.machines.map(normMachine).filter(Boolean));
  const splits = dedupeById(src.splits.map(normSplit).filter(Boolean)).sort((a, b) => a.order - b.order);
  // Erst Backups vor Version 9 kannten keine gespeicherte Reihenfolge – feste Schwelle (nicht BACKUP_VERSION)
  if (!(Number(parsed.version) >= 9)) legacySortSplits(splits);
  splits.forEach((sp) => { sp.items = sp.items.filter((it) => exIds.has(it.exerciseId)); });
  const sessions = dedupeById(src.sessions.map(normSession).filter(Boolean));
  if (!splits.length) return { ok: false, error: 'Das Backup enthält keinen Trainingsplan.' };

  const drafts = {};
  if (src.drafts && typeof src.drafts === 'object') {
    for (const value of Object.values(src.drafts)) {
      const d = normDraft(value);
      if (d && !d.editingSessionId && d.touched) drafts[draftKey(d.date, d.splitId)] = d;
    }
  }
  const volumeTargets = { ...DEFAULT_VOLUME_TARGETS };
  if (src.volumeTargets && typeof src.volumeTargets === 'object') {
    for (const c of CATEGORY_IDS) {
      const v = Number(src.volumeTargets[c]);
      if (Number.isFinite(v) && v >= 0) volumeTargets[c] = Math.round(v);
    }
  }
  // Ernährung (ab Backup-Version 10). Ältere Backups enthalten keine – dann bleiben die vorhandenen unverändert.
  let nutrition = null;
  let nutriDropped = 0;
  // Ein Objekt ohne die Kernlisten (von Hand bearbeitete oder fremde Datei) gilt als „keine Ernährung enthalten“ – sonst würde es alles leeren.
  if (src.nutrition && typeof src.nutrition === 'object' && !Array.isArray(src.nutrition)
      && ['foods', 'entries', 'goals'].some((k) => Array.isArray(src.nutrition[k]))) {
    const rawFoods = Array.isArray(src.nutrition.foods) ? src.nutrition.foods : [];
    const rawEntries = Array.isArray(src.nutrition.entries) ? src.nutrition.entries : [];
    const foods = dedupeById(rawFoods.map(normFood).filter(Boolean));
    const entries = dedupeById(rawEntries.map(normNutriEntry).filter(Boolean));
    // Körpergewicht ab 2.4 – fehlt es im Backup (ältere Fassung), bleibt das vorhandene unverändert
    const rawWeights = Array.isArray(src.nutrition.weights) ? src.nutrition.weights : null;
    const weights = rawWeights ? normWeightList(rawWeights) : null;
    // Größe/Geschlecht ab 2.8 – fehlt das Profil (ältere Fassung), bleibt das vorhandene unverändert
    const profile = src.nutrition.profile && typeof src.nutrition.profile === 'object' ? normBodyProfile(src.nutrition.profile) : null;
    // Gewichtsziele ab 3.4 – fehlen sie (ältere Fassung), bleiben die vorhandenen unverändert
    const weightGoals = src.nutrition.weightGoals && typeof src.nutrition.weightGoals === 'object' ? normWeightGoals(src.nutrition.weightGoals) : null;
    // Mahlzeiten-Vorlagen ab 4.0 – fehlen sie, bleiben vorhandene unverändert
    const templates = Array.isArray(src.nutrition.templates) ? normTemplateList(src.nutrition.templates) : null;
    // Daily Creatine Haken – fehlt die Liste in älteren Backups, bleibt Vorhandenes unverändert
    const creatine = Array.isArray(src.nutrition.creatine) ? normCreatineList(src.nutrition.creatine) : null;
    // Benutzerdefinierte Daily-Haken – fehlen sie in älteren Backups, bleiben vorhandene Daten unberührt
    const dailies = Array.isArray(src.nutrition.dailies) ? normDailyList(src.nutrition.dailies) : null;
    const dailyLog = src.nutrition.dailyLog && typeof src.nutrition.dailyLog === 'object' && !Array.isArray(src.nutrition.dailyLog)
      ? normDailyLog(src.nutrition.dailyLog) : null;
    nutrition = { foods, entries, goals: normGoalList(src.nutrition.goals), weights, profile, weightGoals, templates, creatine, dailies, dailyLog };
    nutriDropped = (rawFoods.length - foods.length) + (rawEntries.length - entries.length);
  }
  const dropped =
    (src.exercises.length - exercises.length) + (src.machines.length - machines.length) +
    (src.splits.length - splits.length) + (src.sessions.length - sessions.length) + nutriDropped;
  return {
    ok: true,
    data: { exercises, machines, splits, sessions, drafts, volumeTargets, nutrition },
    counts: {
      exercises: exercises.length, machines: machines.length, splits: splits.length, sessions: sessions.length,
      nutriEntries: nutrition ? nutrition.entries.length : null, foods: nutrition ? nutrition.foods.length : null,
      weights: nutrition && nutrition.weights ? nutrition.weights.length : null
    },
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
    dropped
  };
}

/**
 * Spielt die automatische Sicherung des Standes vor dem Update unverändert zurück – Datensatz für
 * Datensatz, ohne jede Aufbereitung. Danach lädt die App neu und liest den Stand wie beim ersten Start.
 */
async function restorePreUpdateSnapshot(snap) {
  const d = (snap && snap.payload && snap.payload.data) || null;
  if (!d || !Array.isArray(d.sessions) || !Array.isArray(d.exercises) || !Array.isArray(d.machines) || !Array.isArray(d.splits)) {
    throw new Error('Sicherung ist unvollständig');
  }
  // Ab hier schreibt die laufende App nichts mehr (auch nicht beim Verlassen der Seite) – sonst würde der
  // noch im Speicher liegende Entwurf die zurückgespielten Entwürfe überschreiben.
  Persist.frozen = true;
  Persist.pending = false;
  clearTimeout(Persist._timer);
  try {
    await Storage.replaceStores(
      { exercises: d.exercises, machines: d.machines, splits: d.splits, sessions: d.sessions },
      {
        draftsMap: d.drafts || {},
        volumeTargets: d.volumeTargets || {},
        activeDraft: snap.payload.activeDraft || null,
        appVersion: null // nächster Start behandelt den Stand wieder wie frisch aus der alten Version
      }
    );
  } catch (err) {
    Persist.frozen = false;
    throw err;
  }
}

async function applyBackup(data) {
  // Alles vorbereiten, in EINEM Schritt speichern und erst danach den Arbeitsstand tauschen: schlägt das
  // Speichern fehl (z. B. Speicher voll), ist weder in der Datenbank noch auf dem Bildschirm etwas verändert.
  const machines = data.machines.slice();
  const withMachine = new Set(machines.map((m) => m.exerciseId));
  for (const ex of data.exercises) {
    // Invariante: jede Übung hat ein Gerät
    if (!withMachine.has(ex.id)) machines.push({ id: uid('m'), exerciseId: ex.id, name: 'Standard-Gerät', setupNote: '', unit: 'kg' });
  }
  data.splits.forEach((sp, i) => { sp.order = i + 1; });
  const drafts = data.drafts || {};
  const n = data.nutrition;
  const legacyDailyLog = n && !n.dailyLog && n.creatine ? { ...Nutri.dailyLog, [DAILY_CREATINE_ID]: n.creatine } : null;
  const nutriMeta = n
    ? { nutriFoods: n.foods, nutriLog: n.entries, nutriGoals: n.goals,
        ...(n.weights ? { bodyWeights: n.weights } : {}),
        ...(n.profile ? { bodyProfile: n.profile } : {}),
        ...(n.weightGoals ? { weightGoals: n.weightGoals } : {}),
        ...(n.templates ? { nutriTemplates: n.templates } : {}),
        ...(n.creatine ? { nutriCreatine: n.creatine } : {}),
        ...(n.dailies ? { nutriDailies: n.dailies } : {}),
        ...(n.dailyLog ? { nutriDailyLog: n.dailyLog } : legacyDailyLog ? { nutriDailyLog: legacyDailyLog } : {}) }
    : {};
  await Storage.replaceStores(
    { exercises: data.exercises, machines, splits: data.splits, sessions: data.sessions },
    { volumeTargets: data.volumeTargets, draftsMap: drafts, activeDraft: null, initialized: true, ...nutriMeta }
  );
  if (n) {
    Nutri.foods = n.foods;
    Nutri.log = n.entries;
    Nutri.goals = n.goals;
    if (n.weights) Nutri.weights = n.weights;
    if (n.profile) Nutri.profile = n.profile;
    if (n.weightGoals) Nutri.weightGoals = n.weightGoals;
    if (n.templates) Nutri.templates = n.templates;
    if (n.creatine) Nutri.creatine = n.creatine;
    if (n.dailies) Nutri.dailies = n.dailies;
    if (n.dailyLog) Nutri.dailyLog = n.dailyLog;
    else if (legacyDailyLog) Nutri.dailyLog = legacyDailyLog;
    Nutri.loaded = true;
    Nutri.touch();
  }
  S.exercises = data.exercises;
  S.machines = machines;
  S.splits = data.splits;
  S.sessions = data.sessions;
  S.drafts = drafts;
  S.volumeTargets = data.volumeTargets;
  Persist.aliases = {};
  Persist.markSynced();
  sortSessions();
  Idx.touch();
  openDay(todayIso());
}

/* ---------- Werkzeuge ------------------------------------------------------- */
const hasDemoSessions = () => S.sessions.some((s) => s.demo);

/** Beispiel-Verlauf (als Demo markiert, damit er sich wieder entfernen lässt). */
function seedDemoSessions() {
  const today = todayIso();
  const has = (exId, mId) => Boolean(Idx.ex(exId) && Idx.mach(mId));
  const demo = [];
  const entry = (exerciseId, machineId, sets) => (has(exerciseId, machineId)
    ? { exerciseId, machineId, exerciseName: exerciseName(exerciseId), machineName: machineName(machineId), unit: unitOf(machineId), sets }
    : null);
  const add = (date, splitId, splitName, entries, offset) => {
    const list = entries.filter(Boolean);
    demo.push({
      id: uid('sess'), date, timestamp: isoTs(date) + offset, splitId, splitName,
      isRestDay: list.length === 0, entries: list, demo: true,
      ...(list.length ? { duration: (44 + ((offset * 7 + list.length * 3) % 18)) * 60 } : {})
    });
  };
  [12, 8, 5, 4, 3, 2, 1, 0].forEach((week, prog) => {
    const base = week * 7;
    add(addDays(today, -(base + 3)), 'day_mon_push', 'Montag – Push', [
      entry('ex_shoulder_press', 'm_sp_1', [
        { weight: 4, reps: 10, type: 'warmup', partials: 0, drops: [] },
        { weight: 7 + (prog > 4 ? 1 : 0), reps: 8 + (prog % 2), type: 'normal', partials: 1, drops: [] },
        { weight: 7 + (prog > 4 ? 1 : 0), reps: 7, type: 'normal', partials: 2, drops: [] }
      ]),
      entry('ex_chest_press', 'm_cp_1', [
        { weight: 8 + (prog > 3 ? 1 : 0), reps: 8, type: 'normal', partials: 0, drops: [] },
        { weight: 8 + (prog > 3 ? 1 : 0), reps: 7, type: 'normal', partials: 1, drops: [] }
      ])
    ], 1);
    add(addDays(today, -(base + 2)), 'day_tue_pull', 'Dienstag – Pull', [
      entry('ex_lat_pulldown', 'm_lp_1', [
        { weight: 9 + (prog > 3 ? 1 : 0), reps: 9, type: 'normal', partials: 1, drops: [] },
        { weight: 9 + (prog > 3 ? 1 : 0), reps: 8, type: 'dropset', partials: 1, drops: [{ weight: 6, reps: 7 }] }
      ])
    ], 2);
    add(addDays(today, -(base + 1)), 'day_wed_rest', 'Mittwoch – Pause', [], 3);
    add(addDays(today, -base), 'day_thu_legs', 'Donnerstag – Beine', [
      entry('ex_squat_legpress', 'm_sq_1', [
        { weight: 120, reps: 10, type: 'warmup', partials: 0, drops: [] },
        { weight: 190 + prog * 10, reps: 9, type: 'normal', partials: 0, drops: [] },
        { weight: 190 + prog * 10, reps: 8, type: 'normal', partials: 0, drops: [] }
      ])
    ], 4);
  });
  S.sessions.push(...demo);
  sortSessions();
  Idx.touch();
  Storage.bg(Storage.putMany('sessions', demo));
  return demo.length;
}

function removeDemoSessions() {
  const ids = S.sessions.filter((s) => s.demo).map((s) => s.id);
  S.sessions = S.sessions.filter((s) => !s.demo);
  Idx.touch();
  Storage.bg(Storage.deleteMany('sessions', ids));
  return ids.length;
}

async function clearAllSessions() {
  await Storage.replaceStores({ sessions: [] }, { draftsMap: {}, activeDraft: null });
  S.sessions = [];
  S.drafts = {};
  Persist.aliases = {};
  Persist.markSynced();
  Idx.touch();
  openDay(todayIso());
}

async function factoryReset() {
  const next = { exercises: clone(INITIAL_EXERCISES), machines: clone(INITIAL_MACHINES), splits: clone(INITIAL_SPLITS) };
  next.splits.forEach((sp, i) => { sp.order = i + 1; });
  const targets = { ...DEFAULT_VOLUME_TARGETS };
  await Storage.replaceStores({ ...next, sessions: [] }, { volumeTargets: targets, draftsMap: {}, activeDraft: null, nutriFoods: [], nutriLog: [], nutriGoals: [], bodyWeights: [], bodyProfile: null, weightGoals: null, netAnalysisDraft: null, nutriTemplates: [], nutriCreatine: [], nutriDailies: null, nutriDailyLog: {}, seenChangelogV2: false });
  Nutri.netDraft = null; Nutri.foods = []; Nutri.log = []; Nutri.goals = []; Nutri.weights = []; Nutri.profile = normBodyProfile(null);
  Nutri.templates = []; Nutri.creatine = []; Nutri.dailies = defaultDailies(); Nutri.dailyLog = {}; Nutri.weightGoals = normWeightGoals(null); Nutri.loaded = true; Nutri.touch();
  S.exercises = next.exercises;
  S.machines = next.machines;
  S.splits = next.splits;
  S.sessions = [];
  S.drafts = {};
  S.volumeTargets = targets;
  Persist.aliases = {};
  Persist.markSynced();
  Idx.touch();
  openDay(todayIso());
}

/* ==========================================================================
   05 · OBERFLÄCHEN-KERN
   Ereignis-Delegation, Zurück-Stapel (Android-Zurück / Wischgeste),
   Sheets & Dialoge, Toasts, Formular-Baukasten, Tab-Navigation.
   ========================================================================== */

/* ---------- Fehlerbehandlung ------------------------------------------------ */
function reportError(err, context = '') {
  console.error('[IRONLOG]', context, err);
  try { toast('Da ist etwas schiefgelaufen. Deine Daten sind unverändert.', { type: 'error' }); } catch (_) { /* Toast noch nicht bereit */ }
}

/* ---------- Ereignis-Delegation ----------------------------------------------
   Statt hunderter inline-onclick-Attribute (mit von Hand zusammengesetzten
   Parametern) gibt es genau einen Listener je Ereignistyp. Elemente tragen
   data-act="name" und ihre Parameter als data-Attribute. */
const Actions = {};   // click
const Changes = {};   // change (select, checkbox, date …)
const Inputs = {};    // input (Tippen)

function runHandler(table, name, el, event) {
  const fn = table[name];
  if (!fn) return;
  try {
    const res = fn(el, event);
    if (res && typeof res.catch === 'function') res.catch((e) => reportError(e, name));
  } catch (e) {
    reportError(e, name);
  }
}

/**
 * Mehrere Fenster: Hat ein anderes Fenster der App inzwischen gespeichert, ist der Stand dieses Fensters
 * veraltet. Dann wird er neu geladen, statt mit alten Kopien weiterzuarbeiten – außer hier wird gerade
 * gearbeitet (ungespeicherte Eingaben, offener Dialog): eigene Eingaben gehen vor.
 */
function resyncIfStale() {
  if (!Storage.changedElsewhere() || document.visibilityState !== 'visible') return false;
  if (Persist.frozen || Persist.pending || hasUnsavedEdits() || Sheets.stack.length > 0) return false;
  window.location.reload();
  return true;
}

function initDelegation() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    if (resyncIfStale()) return;      // veralteter Stand → erst neu laden, dann handeln
    runHandler(Actions, el.dataset.act, el, e);
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-change]');
    if (el) runHandler(Changes, el.dataset.change, el, e);
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-input]');
    if (el) runHandler(Inputs, el.dataset.input, el, e);
  });
  // Zahlenfelder: beim Antippen alles markieren → neuer Wert überschreibt direkt
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.hasAttribute('data-select-on-focus')) {
      requestAnimationFrame(() => {
        if (document.activeElement !== el) return;
        try { el.select(); el.setSelectionRange(0, el.value.length); } catch (_) { /* egal */ }
      });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && Sheets.stack.length) {
      const top = Sheets.top();
      if (top && top.opts.dismissible !== false) { e.preventDefault(); Sheets.close(top); }
      return;
    }
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.dataset.enter) {
      e.preventDefault();
      runHandler(Actions, e.target.dataset.enter, e.target, e);
    }
  });
}

/* ---------- Zurück-Stapel ----------------------------------------------------
   Offene Sheets und der Wechsel weg vom Training-Tab sollen von der
   Zurück-Taste/-Geste abgefangen werden: erst das Sheet schließen bzw. zum
   Training zurück, statt die ganze App zu beenden.

   Umsetzung mit GENAU EINEM „Wächter“-Eintrag in der Browser-History, solange
   irgendetwas offen ist. Das vermeidet Wettläufe zwischen history.back() und
   pushState(), wenn ein Dialog schließt und sofort der nächste aufgeht. */
const Back = {
  stack: [],
  seq: 0,
  guard: false,      // liegt unser Wächter-Eintrag gerade in der History?
  releasing: false,  // läuft gerade unser eigenes history.back()?
  timer: null,

  init() {
    // Die App merkt sich die Scroll-Position je Ansicht selbst. Ohne diese Zeile stellt der Browser nach dem
    // Entfernen des Zurück-Wächters (history.back) die beim Anlegen gemerkte Position wieder her – die Ansicht
    // sprang dadurch nach dem Schließen eines Dialogs oder nach einem Tab-Wechsel an eine alte Stelle.
    try { history.scrollRestoration = 'manual'; } catch (_) { /* nicht unterstützt */ }
    window.addEventListener('popstate', () => {
      if (this.releasing) {            // unser eigenes Aufräumen
        this.releasing = false;
        this.guard = false;
        this.sync();
        return;
      }
      this.guard = false;              // Nutzer hat „Zurück“ ausgelöst → Wächter ist verbraucht
      const top = this.stack.pop();
      if (top) { try { top.onBack(); } catch (e) { reportError(e, 'back'); } }
      this.sync();                     // ist noch etwas offen, Wächter erneut setzen
    });
  },

  push(onBack) {
    const id = ++this.seq;
    this.stack.push({ id, onBack });
    this.sync();
    return id;
  },

  /** Eintrag entfernen, weil etwas per Button/Code geschlossen wurde. */
  remove(id) {
    const i = this.stack.findIndex((x) => x.id === id);
    if (i < 0) return;
    this.stack.splice(i, 1);
    this.sync();
  },

  sync() {
    if (this.releasing) return;        // erst das laufende Zurück abwarten
    clearTimeout(this.timer);
    const need = this.stack.length > 0;
    if (need && !this.guard) {
      try { history.pushState({ ironlog: 'guard' }, ''); this.guard = true; } catch (_) { /* z. B. file:// */ }
    } else if (!need && this.guard) {
      // leicht verzögert: „schließen → sofort wieder öffnen“ soll die History nicht anfassen
      this.timer = setTimeout(() => {
        if (this.stack.length === 0 && this.guard && !this.releasing) {
          this.releasing = true;
          try { history.back(); } catch (_) { this.releasing = false; this.guard = false; }
        }
      }, 80);
    }
  }
};

/* ---------- Tastatur-Abstand --------------------------------------------------
   Fixierte Elemente (Sheets, Toasts) würden auf iOS von der Bildschirmtastatur
   verdeckt. --kb enthält die Höhe des verdeckten Bereichs. */
function initViewportTracking() {
  const vv = window.visualViewport;
  if (!vv) return;
  const update = () => {
    const hidden = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    // kleine Werte = Browserleisten; bei Pinch-Zoom schrumpft der sichtbare Bereich ebenfalls → keine Tastatur
    const zoomed = Math.abs((vv.scale || 1) - 1) > 0.01;
    const kb = !zoomed && hidden > 80 ? hidden : 0;
    document.documentElement.style.setProperty('--kb', `${kb}px`);
    document.documentElement.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
    document.documentElement.classList.toggle('kb-open', kb > 0);
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();
}

/* ---------- Toasts ----------------------------------------------------------- */
const TOAST_ICONS = { success: 'check-circle', error: 'alert', warn: 'alert', info: 'info' };
let toastTimer = null;

/**
 * Kurze Rückmeldung am unteren Rand. Optional mit EINER Aktion (z. B. „Rückgängig“).
 * Für alles Wichtige gibt es Dialoge – Toasts verschwinden von selbst.
 */
function toast(message, { type = 'info', action = null, duration = null } = {}) {
  const host = $('#toast-root');
  if (!host) return;
  clearTimeout(toastTimer);
  host.innerHTML = html`
    <div class="${cls('toast', `toast--${type}`, action && String(message).length > 34 && 'toast--stack')}">
      ${icon(TOAST_ICONS[type] || 'info', 'toast-icon')}
      <span class="toast-msg">${message}</span>
      ${action ? html`<button type="button" class="toast-action" data-toast-action>${action.label}</button>` : ''}
    </div>`.s;
  const el = host.firstElementChild;
  const hide = () => {
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    setTimeout(() => { if (el.isConnected) el.remove(); }, 200);
  };
  if (action) {
    el.querySelector('[data-toast-action]').addEventListener('click', () => {
      clearTimeout(toastTimer);
      hide();
      try { action.run(); } catch (e) { reportError(e, 'toast-action'); }
    });
  }
  toastTimer = setTimeout(hide, duration || (action ? 10000 : 4000)); // mit Aktion bewusst lange sichtbar
}

/* ---------- Sheets & Dialoge --------------------------------------------------
   Ein Stapel modaler Ebenen. Jede Ebene: role="dialog", Fokus wird hinein-
   und beim Schließen zurückgesetzt, der Hintergrund ist „inert“ (nicht
   bedienbar, nicht scrollbar), Escape/Zurück/Tippen daneben schließt. */
const Sheets = {
  stack: [],
  seq: 0,

  top() { return this.stack[this.stack.length - 1] || null; },

  /**
   * opts: { title, subtitle, body, footer, variant: 'sheet' | 'dialog',
   *         dismissible, className, onMount(el, handle), onClose(result) }
   */
  open(opts) {
    const root = $('#sheet-root');
    const staleToast = $('#toast-root');
    if (staleToast) staleToast.textContent = ''; // alte Meldungen sollen kein neues Sheet überlagern
    const id = `layer-${++this.seq}`;
    const variant = opts.variant || 'sheet';
    const wrap = document.createElement('div');
    wrap.className = cls('layer', `layer--${variant}`, opts.className);
    wrap.id = id;
    wrap.innerHTML = html`
      <div class="layer-backdrop" data-act="layer-dismiss"></div>
      <section class="panel" role="dialog" aria-modal="true" aria-labelledby="${id}-title" tabindex="-1">
        ${variant === 'sheet' ? html`<div class="panel-grab" aria-hidden="true"><i></i></div>` : ''}
        <header class="panel-head">
          <div class="panel-titles">
            <h2 class="panel-title" id="${id}-title">${opts.title || ''}</h2>
            ${opts.subtitle ? html`<p class="panel-sub">${opts.subtitle}</p>` : ''}
          </div>
          ${opts.dismissible === false ? '' : html`
            <button type="button" class="icon-btn icon-btn--soft" data-act="layer-close" aria-label="Schließen">${icon('x')}</button>`}
        </header>
        <div class="panel-body">${opts.body || ''}</div>
        ${opts.footer ? html`<footer class="panel-foot">${opts.footer}</footer>` : ''}
      </section>`.s;

    const handle = {
      id, el: wrap, opts, closed: false, result: undefined,
      restoreFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      backId: null,
      close: (result) => Sheets.close(handle, result),
      body: () => wrap.querySelector('.panel-body'),
      setBody: (markup) => { patch(wrap.querySelector('.panel-body'), markup); }
    };

    // Hintergrund sperren
    const below = this.top();
    if (below) below.el.setAttribute('inert', '');
    $('#app').setAttribute('inert', '');
    document.documentElement.classList.add('is-locked');

    root.appendChild(wrap);
    this.stack.push(handle);
    handle.backId = Back.push(() => Sheets._dispose(handle));

    if (variant === 'sheet') initSheetDrag(handle);
    if (typeof opts.onMount === 'function') opts.onMount(wrap, handle);

    // Fokus: gewünschtes Feld oder das Panel selbst (synchron, damit iOS die Tastatur zeigt)
    const auto = wrap.querySelector('[data-autofocus]');
    const panel = wrap.querySelector('.panel');
    try { (auto || panel).focus({ preventScroll: true }); } catch (_) { /* egal */ }
    if (auto && typeof auto.select === 'function' && auto.dataset.autofocus === 'select') { try { auto.select(); } catch (_) { /* egal */ } }

    requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('is-open')));
    return handle;
  },

  close(handle = this.top(), result) {
    if (!handle || handle.closed) return;
    // Ebenen darüber zuerst schließen
    while (this.top() && this.top() !== handle) this.close(this.top());
    handle.result = result;
    const backId = handle.backId;
    this._dispose(handle);
    Back.remove(backId);
  },

  closeAll() {
    while (this.top()) this.close(this.top());
  },

  _dispose(handle) {
    if (handle.closed) return;
    handle.closed = true;
    const i = this.stack.indexOf(handle);
    if (i >= 0) this.stack.splice(i, 1);
    const el = handle.el;
    el.classList.remove('is-open');
    el.classList.add('is-closing');
    el.setAttribute('inert', '');
    const below = this.top();
    if (below) below.el.removeAttribute('inert');
    else {
      $('#app').removeAttribute('inert');
      document.documentElement.classList.remove('is-locked');
    }
    const done = () => { if (el.isConnected) el.remove(); };
    setTimeout(done, prefersReducedMotion() ? 0 : 280);
    const rf = handle.restoreFocus;
    if (rf && rf.isConnected && typeof rf.focus === 'function' && !(rf instanceof HTMLInputElement)) {
      try { rf.focus({ preventScroll: true }); } catch (_) { /* egal */ }
    }
    if (typeof handle.opts.onClose === 'function') {
      try { handle.opts.onClose(handle.result); } catch (e) { reportError(e, 'sheet-close'); }
    }
  }
};

Actions['layer-close'] = (el) => {
  const layer = el.closest('.layer');
  const handle = Sheets.stack.find((h) => h.el === layer);
  if (handle) Sheets.close(handle);
};
Actions['layer-dismiss'] = (el) => {
  const layer = el.closest('.layer');
  const handle = Sheets.stack.find((h) => h.el === layer);
  if (handle && handle.opts.dismissible !== false) Sheets.close(handle);
};

/** Sheet am Griff / Kopfbereich nach unten ziehen zum Schließen. */
function initSheetDrag(handle) {
  if (handle.opts.dismissible === false) return;
  const panel = handle.el.querySelector('.panel');
  const zones = [handle.el.querySelector('.panel-grab'), handle.el.querySelector('.panel-head')].filter(Boolean);
  let startY = 0;
  let lastY = 0;
  let lastT = 0;
  let velocity = 0;
  let dragging = false;

  const onMove = (e) => {
    if (!dragging) return;
    const rawDy = e.clientY - startY;
    const dy = rawDy < 0 ? rawDy * 0.16 : rawDy;
    const now = performance.now();
    if (now > lastT) velocity = (e.clientY - lastY) / (now - lastT);
    lastY = e.clientY; lastT = now;
    panel.style.transform = `translate3d(0, ${dy}px, 0)`;
  };
  const onEnd = (e) => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove('is-dragging');
    const dy = Math.max(0, e.clientY - startY);
    panel.style.transform = '';
    if (dy > Math.min(140, panel.offsetHeight * 0.35) || (velocity > 0.6 && dy > 24)) Sheets.close(handle);
  };
  for (const zone of zones) {
    zone.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input, select, a')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      dragging = true;
      startY = lastY = e.clientY;
      lastT = performance.now();
      velocity = 0;
      panel.classList.add('is-dragging');
      try { zone.setPointerCapture(e.pointerId); } catch (_) { /* egal */ }
    });
    zone.addEventListener('pointermove', onMove);
    zone.addEventListener('pointerup', onEnd);
    zone.addEventListener('pointercancel', onEnd);
  }
}

/* ---- Bestätigung -----------------------------------------------------------
   Ersetzt confirm(): klare Überschrift, Folgen im Text, benannte Buttons.
   Rückgabe: Promise<boolean> */
function confirmDialog({ title, message = '', details = null, confirmLabel = 'OK', cancelLabel = 'Abbrechen', danger = false, iconName = null }) {
  return new Promise((resolve) => {
    Sheets.open({
      title,
      variant: 'sheet',
      className: 'layer--confirm',
      body: html`
        ${iconName ? html`<div class="confirm-icon ${danger ? 'is-danger' : ''}">${icon(iconName)}</div>` : ''}
        ${message ? html`<p class="confirm-msg">${message}</p>` : ''}
        ${details || ''}
        <div class="btn-stack">
          <button type="button" class="btn ${danger ? 'btn--danger-soft' : 'btn--primary'} btn--lg btn--wrap" data-confirm="yes">${confirmLabel}</button>
          <button type="button" class="btn ${danger ? 'btn--soft' : 'btn--ghost'} btn--lg" data-confirm="no">${cancelLabel}</button>
        </div>`,
      onMount(el, handle) {
        el.addEventListener('click', (e) => {
          const b = e.target.closest('[data-confirm]');
          if (b) handle.close(b.dataset.confirm === 'yes');
        });
      },
      onClose(result) { resolve(result === true); }
    });
  });
}

/* ---- Auswahl-Menü (ersetzt die Reihen winziger Icon-Buttons) ---------------
   actions: [{ value, label, icon, danger, disabled, hint }] · Rückgabe: Promise<value|null> */
function actionSheet({ title, subtitle = '', actions }) {
  return new Promise((resolve) => {
    Sheets.open({
      title,
      subtitle,
      variant: 'sheet',
      className: 'layer--menu',
      body: html`
        <div class="menu-list">
          ${actions.filter(Boolean).map((a) => (a.separator ? html`<div class="menu-sep" role="separator"></div>` : html`
            <button type="button" class="${cls('menu-item', a.danger && 'is-danger', a.selected && 'is-selected')}" data-value="${a.value}"
                    ${a.disabled ? raw('disabled') : ''} ${a.selected ? raw('aria-current="true"') : ''}>
              ${a.icon ? icon(a.icon, 'menu-icon') : ''}
              <span class="menu-label">${a.label}${a.hint ? html`<small>${a.hint}</small>` : ''}</span>
              ${a.selected ? icon('check', 'menu-check') : ''}
            </button>`))}
        </div>`,
      onMount(el, handle) {
        el.addEventListener('click', (e) => {
          const b = e.target.closest('[data-value]');
          if (b && !b.disabled) handle.close(b.dataset.value);
        });
      },
      onClose(result) { resolve(typeof result === 'string' ? result : null); }
    });
  });
}

/* ---- Formular-Sheet (ersetzt prompt()-Ketten) ------------------------------
   fields: [{ name, label, type: text|textarea|select|choice|stepper|switch|custom,
              value, placeholder, options: [{value,label}], required, hint,
              min, max, autofocus, render, read }]
   Rückgabe: Promise<{…werte} | null> */
function formSheet({ title, subtitle = '', intro = '', fields, submitLabel = 'Speichern', danger = false, extra = null, validate = null, onMount: onFormMount = null }) {
  return new Promise((resolve) => {
    const fid = `form-${++Sheets.seq}`;
    const fieldHtml = (f) => {
      const id = `${fid}-${f.name}`;
      if (f.type === 'custom') return f.render(id);
      const hint = f.hint ? html`<p class="field-hint">${f.hint}</p>` : '';
      if (f.type === 'select') {
        return html`
          <div class="field">
            <label class="field-label" for="${id}">${f.label}</label>
            <div class="select-wrap">
              <select class="input" id="${id}" name="${f.name}">
                ${f.options.map((o) => html`<option value="${o.value}" ${String(o.value) === String(f.value) ? raw('selected') : ''}>${o.label}</option>`)}
              </select>
              ${icon('chevron-down', 'select-chevron')}
            </div>
            ${hint}
          </div>`;
      }
      if (f.type === 'choice') {
        return html`
          <fieldset class="field">
            <legend class="field-label">${f.label}</legend>
            <div class="choice" role="radiogroup">
              ${f.options.map((o) => html`
                <label class="choice-opt">
                  <input type="radio" name="${f.name}" value="${o.value}" ${String(o.value) === String(f.value) ? raw('checked') : ''}>
                  <span><b>${o.label}</b>${o.hint ? html`<small>${o.hint}</small>` : ''}</span>
                </label>`)}
            </div>
            ${hint}
          </fieldset>`;
      }
      if (f.type === 'stepper') {
        return html`
          <div class="field">
            <label class="field-label" for="${id}">${f.label}</label>
            <div class="stepper" data-stepper data-min="${f.min ?? 0}" data-max="${f.max ?? 99}">
              <button type="button" class="stepper-btn" data-step="-1" aria-label="Weniger">${icon('minus')}</button>
              <input class="stepper-input" id="${id}" name="${f.name}" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off"
                     value="${f.value ?? 0}" data-select-on-focus>
              <button type="button" class="stepper-btn" data-step="1" aria-label="Mehr">${icon('plus')}</button>
            </div>
            ${hint}
          </div>`;
      }
      if (f.type === 'switch') {
        return html`
          <label class="switch-row">
            <span class="switch-text"><b>${f.label}</b>${f.hint ? html`<small>${f.hint}</small>` : ''}</span>
            <input type="checkbox" class="switch" name="${f.name}" ${f.value ? raw('checked') : ''}>
          </label>`;
      }
      if (f.type === 'textarea') {
        return html`
          <div class="field">
            <label class="field-label" for="${id}">${f.label}</label>
            <textarea class="input input--area" id="${id}" name="${f.name}" rows="${f.rows || 6}" placeholder="${f.placeholder || ''}"
              autocomplete="off" autocapitalize="off" spellcheck="false" ${f.autofocus ? raw('data-autofocus') : ''}>${f.value || ''}</textarea>
            ${hint}
          </div>`;
      }
      return html`
        <div class="field">
          <label class="field-label" for="${id}">${f.label}</label>
          <input class="input" id="${id}" name="${f.name}" type="text" value="${f.value ?? ''}" placeholder="${f.placeholder || ''}"
                 autocomplete="off" autocapitalize="sentences" enterkeyhint="done" maxlength="${f.maxlength || 80}" ${f.inputmode ? raw(`inputmode="${f.inputmode}"`) : ''}
                 ${f.autofocus ? raw(`data-autofocus="${f.autofocus === 'select' ? 'select' : '1'}"`) : ''}>
          ${hint}
        </div>`;
    };

    Sheets.open({
      title,
      subtitle,
      variant: 'sheet',
      body: html`
        <form class="form" id="${fid}" novalidate>
          ${intro ? html`<p class="form-intro">${intro}</p>` : ''}
          ${fields.filter(Boolean).map(fieldHtml)}
          <p class="form-error" role="alert" hidden></p>
          <button type="submit" class="btn ${danger ? 'btn--danger' : 'btn--primary'} btn--lg btn--block">${submitLabel}</button>
          ${extra || ''}
        </form>`,
      onMount(el, handle) {
        const form = el.querySelector('form');
        const errEl = el.querySelector('.form-error');
        if (typeof onFormMount === 'function') onFormMount(form, el, handle);
        el.addEventListener('click', (e) => {
          const step = e.target.closest('[data-step]');
          if (step) {
            const box = step.closest('[data-stepper]');
            const input = box.querySelector('input');
            const next = clamp((parseInt(input.value, 10) || 0) + Number(step.dataset.step), Number(box.dataset.min), Number(box.dataset.max));
            input.value = String(next);
            haptic();
          }
          const ex = e.target.closest('[data-form-extra]');
          if (ex) handle.close({ __extra: ex.dataset.formExtra });
        });
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const values = {};
          for (const f of fields.filter(Boolean)) {
            if (f.type === 'custom') { if (typeof f.read === 'function') f.read(form, values); }
            else if (f.type === 'switch') values[f.name] = form.elements[f.name].checked;
            else if (f.type === 'choice') values[f.name] = (form.querySelector(`input[name="${f.name}"]:checked`) || {}).value ?? f.value;
            else if (f.type === 'stepper') values[f.name] = clamp(parseInt(form.elements[f.name].value, 10) || 0, f.min ?? 0, f.max ?? 99);
            else values[f.name] = String(form.elements[f.name].value || '').trim();
          }
          let error = null;
          const missing = fields.filter(Boolean).find((f) => f.required && !values[f.name]);
          if (missing) error = `Bitte „${missing.label}“ ausfüllen.`;
          if (!error && typeof validate === 'function') error = validate(values);
          if (error) {
            errEl.textContent = error;
            errEl.hidden = false;
            haptic('warn');
            const bad = missing ? form.elements[missing.name] : null;
            if (bad && bad.focus) bad.focus();
            return;
          }
          handle.close(values);
        });
      },
      onClose(result) { resolve(result && typeof result === 'object' ? result : null); }
    });
  });
}

/* ---------- Tab-Navigation --------------------------------------------------- */
const TABS = {
  workout: { title: 'Training' },
  stats: { title: 'Statistik' },
  nutrition: { title: 'Ernährung' },
  plan: { title: 'Plan' },
  data: { title: 'Daten' }
};
const Views = {};            // name → { render(), header?() }
const tabScroll = {};        // gemerkte Scroll-Position je Tab
let tabBackId = null;

function switchTab(tab, { fromBack = false, keepScroll = false } = {}) {
  if (!TABS[tab]) return;
  const prev = S.ui.tab;
  if (prev !== tab) tabScroll[prev] = window.scrollY;
  S.ui.tab = tab;

  for (const name of Object.keys(TABS)) {
    const view = $(`#view-${name}`);
    if (!view) continue;
    const active = name === tab;
    view.hidden = !active;
    view.classList.toggle('is-entering', active && prev !== tab);
  }
  $$('.tab').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
  });
  const tabIdx = Object.keys(TABS).indexOf(tab);
  const tb = $('.tabbar');
  if (tb && tabIdx >= 0) tb.style.setProperty('--tab-i', String(tabIdx));

  renderView(tab);
  if (prev !== tab) window.scrollTo(0, keepScroll ? (tabScroll[tab] || 0) : 0);

  // Zurück führt von jedem Tab zuerst zum Training
  if (!fromBack) {
    if (tab !== 'workout' && tabBackId === null) {
      tabBackId = Back.push(() => { tabBackId = null; switchTab('workout', { fromBack: true }); });
    } else if (tab === 'workout' && tabBackId !== null) {
      const id = tabBackId;
      tabBackId = null;
      Back.remove(id);
    }
  }
}

function renderView(tab = S.ui.tab) {
  const view = Views[tab];
  if (!view) return;
  try {
    view.render();
    renderAppBar();
    const viewEl = $(`#view-${tab}`);
    animateNumbers(viewEl);
    animateRings(viewEl);
  } catch (e) {
    reportError(e, `render:${tab}`);
  }
}

/** Kopfzeile: Titel, Untertitel, Aktionen und (im Training) der Fortschritt. */
function renderAppBar() {
  const tab = S.ui.tab;
  const view = Views[tab] || {};
  const info = typeof view.header === 'function' ? view.header() : {};
  $('#bar-title').textContent = info.title || TABS[tab].title;
  const sub = $('#bar-sub');
  sub.textContent = info.subtitle || '';
  sub.hidden = !info.subtitle;
  patch($('#bar-actions'), info.actions || '');
  patch($('#bar-extra'), info.extra || '');
  $('#bar-extra').hidden = !info.extra;
  const prog = $('#bar-progress');
  const pct = typeof info.progress === 'number' ? clamp(info.progress, 0, 1) : null;
  prog.hidden = pct === null;
  if (pct !== null) {
    prog.firstElementChild.style.transform = `scaleX(${pct})`;
    prog.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
  }
  const bar = $('#appbar');
  if (bar && bar.offsetHeight) document.documentElement.style.setProperty('--bar-h', `${bar.offsetHeight}px`);
}

Actions['tab'] = (el) => {
  const tab = el.dataset.tab;
  if (tab === S.ui.tab) { window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); return; }
  haptic();
  switchTab(tab, { keepScroll: true });
};

/* ---------- Kleine Bausteine -------------------------------------------------- */
/** Segment-Umschalter mit gleitender Markierung. */
function segmented({ act, value, options, label, small = false }) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  return html`
    <div class="${cls('seg', small && 'seg--sm')}" role="group" aria-label="${label}" style="--seg-n:${options.length};--seg-i:${idx}">
      ${options.map((o) => html`
        <button type="button" class="${cls('seg-btn', o.value === value && 'is-active')}" aria-pressed="${o.value === value ? 'true' : 'false'}"
                data-act="${act}" data-v="${o.value}">${o.label}</button>`)}
    </div>`;
}

/** Fortschritts-Ring als SVG (Anteil 0–1). Die Füllung animiert über stroke-dashoffset. */
/** ⓘ-Erklärung: dezenter Knopf, Text erst auf Wunsch (Zustand je id, bleibt bis zum Neustart). */
function infoNote(id, text, label = 'Erklärung') {
  const open = S.ui.info.has(id);
  return html`
    <div class="info-note" data-key="info-${id}">
      <button type="button" class="info-note-btn" data-act="info-note" data-id="${id}" aria-expanded="${open ? 'true' : 'false'}">${icon('info')}<span>${label}</span></button>
      ${open ? html`<p class="info-note-text">${text}</p>` : ''}
    </div>`;
}

function emptyState({ iconName = 'info', title, text = '', action = null }) {
  return html`
    <div class="empty">
      <div class="empty-icon">${icon(iconName)}</div>
      <h3 class="empty-title">${title}</h3>
      ${text ? html`<p class="empty-text">${text}</p>` : ''}
      ${action || ''}
    </div>`;
}

/* ==========================================================================
   06 · GEMEINSAME DIALOGE
   Übung auswählen / anlegen / bearbeiten, Gerät bearbeiten – von Training
   und Plan gleichermaßen genutzt.
   ========================================================================== */

/** Mehrfachauswahl-Dialog: options = [{ value, label, kind: primary|soft|danger|ghost }] */
function choiceDialog({ title, message = '', details = null, options, iconName = null, danger = false }) {
  return new Promise((resolve) => {
    Sheets.open({
      title,
      variant: 'sheet',
      className: 'layer--confirm',
      body: html`
        ${iconName ? html`<div class="confirm-icon ${danger ? 'is-danger' : ''}">${icon(iconName)}</div>` : ''}
        ${message ? html`<p class="confirm-msg">${message}</p>` : ''}
        ${details || ''}
        <div class="btn-stack">
          ${options.map((o) => html`
            <button type="button" class="btn btn--${o.kind || 'soft'} btn--lg btn--wrap" data-choice="${o.value}">${o.label}</button>`)}
        </div>`,
      onMount(el, handle) {
        el.addEventListener('click', (e) => {
          const b = e.target.closest('[data-choice]');
          if (b) handle.close(b.dataset.choice);
        });
      },
      onClose(result) { resolve(typeof result === 'string' ? result : null); }
    });
  });
}

/* ---------- Übung auswählen --------------------------------------------------- */
/**
 * Rückgabe: Promise<exerciseId | null>. Mit allowCreate lässt sich direkt
 * eine neue Übung anlegen (deren ID wird dann zurückgegeben).
 */
function pickExercise({ title, intro = '', currentId = null, allowCreate = false, endLabel = null }) {
  return new Promise((resolve) => {
    const groups = CATEGORIES.map((cat) => ({
      cat,
      items: S.exercises
        .filter((e) => (e.category || inferCategory(e.name)) === cat.id)
        .sort((a, b) => a.name.localeCompare(b.name, 'de'))
    })).filter((g) => g.items.length);
    const showSearch = S.exercises.length > 12;

    Sheets.open({
      title,
      variant: 'sheet',
      body: html`
        ${intro ? html`<p class="form-intro" style="margin-bottom:14px">${intro}</p>` : ''}
        ${showSearch ? html`
          <div class="field" style="margin-bottom:14px">
            <label class="sr-only" for="pick-search">Übung suchen</label>
            <input class="input" id="pick-search" type="search" placeholder="Übung suchen" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search">
          </div>` : ''}
        ${groups.length ? groups.map((g) => html`
          <div class="pick-group" data-pick-group>
            <p class="overline">${g.cat.name}</p>
            <div class="pick-list">
              ${g.items.map((ex) => {
                const n = Idx.machinesOf(ex.id).length;
                const current = ex.id === currentId;
                return html`
                  <button type="button" class="${cls('pick-item', current && 'is-current')}" data-pick="${ex.id}" data-name="${ex.name.toLowerCase()}">
                    <span class="pick-main">${ex.name}</span>
                    <span class="pick-end">${current ? html`${icon('check')}` : (endLabel || plural(n, 'Gerät', 'Geräte'))}</span>
                  </button>`;
              })}
            </div>
          </div>`) : emptyState({ iconName: 'dumbbell', title: 'Noch keine Übungen', text: 'Lege deine erste Übung an.' })}
        <p class="hint" data-pick-none hidden style="padding:16px 4px">Keine Übung gefunden.</p>
        ${allowCreate ? html`
          <div style="margin-top:20px">
            <button type="button" class="btn btn--tonal btn--lg btn--block" data-pick-create>${icon('plus')} Neue Übung anlegen</button>
          </div>` : ''}`,
      onMount(el, handle) {
        el.addEventListener('click', async (e) => {
          const item = e.target.closest('[data-pick]');
          if (item) { handle.close(item.dataset.pick); return; }
          if (e.target.closest('[data-pick-create]')) {
            const ex = await openCreateExercise();
            if (ex) handle.close(ex.id);
          }
        });
        const search = el.querySelector('#pick-search');
        if (search) {
          search.addEventListener('input', () => {
            const q = search.value.trim().toLowerCase();
            let any = false;
            el.querySelectorAll('[data-pick-group]').forEach((group) => {
              let visible = 0;
              group.querySelectorAll('[data-pick]').forEach((b) => {
                const show = !q || b.dataset.name.includes(q);
                b.hidden = !show;
                if (show) visible++;
              });
              group.hidden = visible === 0;
              if (visible) any = true;
            });
            el.querySelector('[data-pick-none]').hidden = any;
          });
        }
      },
      onClose(result) { resolve(typeof result === 'string' ? result : null); }
    });
  });
}

const UNIT_OPTIONS = [
  { value: 'kg', label: 'Kilogramm (kg)', hint: 'Freie Gewichte, Scheiben, Kurzhanteln' },
  { value: 'pin', label: 'Pin / Stufe', hint: 'Steckgewichte – du trägst die Stufe ein, nicht die Kilos' }
];
const CATEGORY_OPTIONS = CATEGORIES.map((c) => ({ value: c.id, label: c.name }));

/* ---------- Übung anlegen / bearbeiten --------------------------------------- */
function bwFormBlock(cfg, { hasUnit = false } = {}) {
  const pctVal = cfg && Number.isFinite(Number(cfg.pct)) ? cfg.pct : DEFAULT_BW_PCT;
  const clothVal = cfg && Number.isFinite(Number(cfg.clothingKg)) ? cfg.clothingKg : DEFAULT_BW_CLOTHING_KG;
  const enabled = Boolean(cfg && cfg.enabled);
  const belt = Boolean(cfg && cfg.belt);
  return {
    field: {
      name: '_bwBlock',
      type: 'custom',
      render(id) {
        return html`
          <div class="field bw-block">
            <label class="switch-row">
              <span class="switch-text"><b>Körpergewicht mitrechnen</b><small>Holt automatisch dein Gewicht aus „Körper“ als Basis – im Training trägst du nur noch Zusatzgewicht ein.</small></span>
              <input type="checkbox" class="switch" name="bodyweight" ${enabled ? raw('checked') : ''}>
            </label>
            <div class="bw-subfields" data-bw-subfields ${enabled ? '' : raw('hidden')}>
              <div class="bw-two">
                <div class="field">
                  <label class="field-label" for="${id}-bwPct">Anteil vom Körpergewicht</label>
                  <div class="input-unit">
                    <input class="input num" id="${id}-bwPct" name="bwPct" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
                           value="${numToInput(pctVal)}" placeholder="100" data-select-on-focus>
                    <span>%</span>
                  </div>
                </div>
                <div class="field">
                  <label class="field-label" for="${id}-bwCloth">Kleidung</label>
                  <div class="input-unit">
                    <input class="input num" id="${id}-bwCloth" name="bwClothingKg" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
                           value="${numToInput(clothVal)}" placeholder="1,5" data-select-on-focus>
                    <span>kg</span>
                  </div>
                </div>
              </div>
              <p class="field-hint">Standard: 100 % &amp; 1,5 kg (Shirt, Hose, Schuhe). Bei Push-Ups z. B. eigenen Prozentwert eintragen.</p>
              <label class="switch-row">
                <span class="switch-text"><b>Mit Gürtel / Kette (+1 kg)</b><small>Rechnet zusätzlich 1 kg für Dip-Gürtel &amp; Kette ein.</small></span>
                <input type="checkbox" class="switch" name="bwBelt" ${belt ? raw('checked') : ''}>
              </label>
              <div class="bw-preview num" data-bw-preview></div>
            </div>
          </div>`;
      },
      read(form, values) {
        values.bodyweight = Boolean(form.elements.bodyweight && form.elements.bodyweight.checked);
        values.bwPct = String((form.elements.bwPct && form.elements.bwPct.value) || '').trim();
        values.bwClothingKg = String((form.elements.bwClothingKg && form.elements.bwClothingKg.value) || '').trim();
        values.bwBelt = Boolean(form.elements.bwBelt && form.elements.bwBelt.checked);
      }
    },
    validate(values) {
      if (!values.bodyweight) return null;
      const pct = parseNum(values.bwPct);
      if (pct === null || pct < 1 || pct > 200) return 'Anteil vom Körpergewicht: bitte eine Zahl zwischen 1 und 200 % eintragen.';
      const cloth = parseNum(values.bwClothingKg);
      if (cloth === null || cloth < 0 || cloth > 20) return 'Kleidung: bitte einen Wert zwischen 0 und 20 kg eintragen.';
      return null;
    },
    mount(form) {
      const bwCheck = form.elements.bodyweight;
      const sub = form.querySelector('[data-bw-subfields]');
      const pctIn = form.elements.bwPct;
      const clothIn = form.elements.bwClothingKg;
      const beltIn = form.elements.bwBelt;
      const prevEl = form.querySelector('[data-bw-preview]');
      const kgRadio = hasUnit ? form.querySelector('input[name="unit"][value="kg"]') : null;
      const pinRadio = hasUnit ? form.querySelector('input[name="unit"][value="pin"]') : null;
      const updatePreview = () => {
        const isOn = Boolean(bwCheck && bwCheck.checked);
        if (sub) sub.hidden = !isOn;
        if (!isOn || !prevEl) return;
        const bodyKg = weightOn(Nutri.weights, todayIso());
        if (bodyKg === null) {
          prevEl.textContent = 'Noch kein Körpergewicht unter Statistik › Körper eingetragen – Basis wird automatisch berechnet, sobald ein Gewicht vorhanden ist.';
          return;
        }
        const rawPct = parseNum(pctIn && pctIn.value);
        const rawCloth = parseNum(clothIn && clothIn.value);
        const pct = rawPct !== null && Number.isFinite(rawPct) && rawPct > 0 ? Math.round(clamp(rawPct, 1, 200) * 10) / 10 : DEFAULT_BW_PCT;
        const clothingKg = rawCloth !== null && Number.isFinite(rawCloth) && rawCloth >= 0 ? Math.round(clamp(rawCloth, 0, 20) * 100) / 100 : DEFAULT_BW_CLOTHING_KG;
        const withBelt = Boolean(beltIn && beltIn.checked);
        const res = calcBodyweightBase(bodyKg, { enabled: true, pct, clothingKg, belt: withBelt });
        patch(prevEl, res.pct === 100
          ? html`Aktuelle Basis: <b>${fmtNum(res.baseKg, 1)} kg</b> (${fmtNum(res.bodyKg, 1)} kg + ${fmtNum(res.clothingKg, 2)} kg Kleidung${res.belt ? ' + 1 kg Gürtel' : ''})`
          : html`Aktuelle Basis: <b>${fmtNum(res.baseKg, 1)} kg</b> (${fmtNum(res.pct, 1)} % von ${fmtNum(res.rawTotalKg, 1)} kg · ${fmtNum(res.bodyKg, 1)} + ${fmtNum(res.gearKg, 2)} kg)`);
      };
      if (bwCheck) {
        bwCheck.addEventListener('change', () => {
          if (bwCheck.checked && kgRadio && !kgRadio.checked) kgRadio.checked = true;
          updatePreview();
        });
      }
      if (pinRadio && kgRadio) {
        for (const r of [kgRadio, pinRadio]) {
          r.addEventListener('change', () => {
            if (pinRadio.checked && bwCheck && bwCheck.checked) bwCheck.checked = false;
            updatePreview();
          });
        }
      }
      for (const el of [pctIn, clothIn]) if (el) el.addEventListener('input', updatePreview);
      if (beltIn) beltIn.addEventListener('change', updatePreview);
      updatePreview();
    }
  };
}

function secondaryCatFormBlock(initialCats = [], initialPrimary = 'Brust') {
  const selected = new Set(normSecondaryCategories(initialCats, initialPrimary));
  return {
    field: {
      name: 'secondaryCategories',
      type: 'custom',
      render() {
        return html`
          <div class="field">
            <span class="field-label">Sekundäre Muskelgruppen (0,5×)</span>
            <div class="sec-chips" role="group" aria-label="Sekundäre Muskelgruppen">
              ${TARGET_CATEGORIES.map((c) => {
                const isPrim = c.id === initialPrimary;
                const checked = !isPrim && selected.has(c.id);
                return html`
                  <label class="sec-chip">
                    <input type="checkbox" name="secondaryCategories" value="${c.id}" ${checked ? raw('checked') : ''} ${isPrim ? raw('disabled') : ''}>
                    <span>${c.name}</span>
                  </label>`;
              })}
            </div>
            <p class="field-hint">Optional · zählt mit 0,5 Arbeitssätzen pro Satz für Volumen &amp; Heatmap.</p>
          </div>`;
      },
      read(form, values) {
        values.secondaryCategories = [...form.querySelectorAll('input[name="secondaryCategories"]:checked:not(:disabled)')].map((el) => el.value);
      }
    },
    mount(form) {
      const catSel = form.elements.category;
      const syncPrimary = () => {
        const prim = catSel ? catSel.value : initialPrimary;
        for (const cb of form.querySelectorAll('input[name="secondaryCategories"]')) {
          if (cb.value === prim) { cb.checked = false; cb.disabled = true; }
          else cb.disabled = false;
        }
      };
      if (catSel) catSel.addEventListener('change', syncPrimary);
      syncPrimary();
    }
  };
}

async function openCreateExercise() {
  const sec = secondaryCatFormBlock([], 'Brust');
  const bw = bwFormBlock({ enabled: false, pct: DEFAULT_BW_PCT, clothingKg: DEFAULT_BW_CLOTHING_KG, belt: false }, { hasUnit: true });
  const values = await formSheet({
    title: 'Neue Übung',
    submitLabel: 'Übung anlegen',
    fields: [
      { name: 'name', label: 'Name der Übung', placeholder: 'z. B. Schrägbankdrücken', required: true, autofocus: true },
      { name: 'category', label: 'Muskelgruppe', type: 'select', options: CATEGORY_OPTIONS, value: 'Brust' },
      sec.field,
      { name: 'machineName', label: 'Erstes Gerät', value: 'Standard-Gerät', hint: 'Weitere Geräte kannst du später ergänzen.' },
      { name: 'unit', label: 'Einheit', type: 'choice', options: UNIT_OPTIONS, value: 'kg' },
      bw.field
    ],
    validate: bw.validate,
    onMount(form) { sec.mount(form); bw.mount(form); }
  });
  if (!values) return null;
  const ex = createExercise(values);
  toast(`„${ex.name}“ angelegt`, { type: 'success' });
  renderView();
  return ex;
}

async function openEditExercise(exerciseId) {
  const ex = Idx.ex(exerciseId);
  if (!ex) return;
  const primary = ex.category || inferCategory(ex.name);
  const sec = secondaryCatFormBlock(ex.secondaryCategories || [], primary);
  const bw = bwFormBlock(readBwFields(ex) || { enabled: false, pct: DEFAULT_BW_PCT, clothingKg: DEFAULT_BW_CLOTHING_KG, belt: false }, { hasUnit: false });
  const values = await formSheet({
    title: 'Übung bearbeiten',
    submitLabel: 'Speichern',
    fields: [
      { name: 'name', label: 'Name der Übung', value: ex.name, required: true },
      { name: 'category', label: 'Muskelgruppe', type: 'select', options: CATEGORY_OPTIONS, value: primary },
      sec.field,
      bw.field
    ],
    validate: bw.validate,
    onMount(form) { sec.mount(form); bw.mount(form); }
  });
  if (!values) return false;
  updateExercise(exerciseId, values);
  toast('Übung aktualisiert', { type: 'success' });
  renderView();
  return true;
}

async function confirmDeleteExercise(exerciseId) {
  const ex = Idx.ex(exerciseId);
  if (!ex) return false;
  const machines = Idx.machinesOf(exerciseId).length;
  const refs = countHistoryRefs((e) => e.exerciseId === exerciseId);
  const inPlan = S.splits.filter((sp) => sp.items.some((it) => it.exerciseId === exerciseId)).length;
  const ok = await confirmDialog({
    title: `„${ex.name}“ löschen?`,
    iconName: 'trash',
    danger: true,
    message: 'Die Übung wird aus der Übungsliste und aus dem Trainingsplan entfernt. Bereits gespeicherte Einheiten bleiben im Verlauf erhalten.',
    details: html`
      <ul class="confirm-list">
        <li><span>Geräte, die mitgelöscht werden</span><b>${machines}</b></li>
        <li><span>Trainingstage im Plan</span><b>${inPlan}</b></li>
        <li><span>Einheiten im Verlauf (bleiben)</span><b>${refs}</b></li>
      </ul>`,
    confirmLabel: 'Übung löschen'
  });
  if (!ok) return false;
  deleteExercise(exerciseId);
  toast('Übung gelöscht');
  renderView();
  return true;
}

/* ---------- Gerät anlegen / bearbeiten ---------------------------------------- */
async function openCreateMachine(exerciseId) {
  const ex = Idx.ex(exerciseId);
  if (!ex) return null;
  const bw = bwFormBlock(resolveBwConfig(ex, null), { hasUnit: true });
  const values = await formSheet({
    title: 'Neues Gerät',
    subtitle: ex.name,
    submitLabel: 'Gerät anlegen',
    fields: [
      { name: 'name', label: 'Name des Geräts', placeholder: 'z. B. Gym80 Brustpresse', required: true, autofocus: true },
      { name: 'unit', label: 'Einheit', type: 'choice', options: UNIT_OPTIONS, value: 'kg' },
      bw.field,
      { name: 'setupNote', label: 'Einstellung (optional)', placeholder: 'z. B. Sitz 4, Rückenpolster 2', maxlength: 120 }
    ],
    validate: bw.validate,
    onMount: bw.mount
  });
  if (!values) return null;
  const mach = createMachine(exerciseId, values);
  toast('Gerät angelegt', { type: 'success' });
  renderView();
  return mach;
}

/**
 * Gerät bearbeiten: Name, Einheit, Einstellung. Ersetzt den bisherigen
 * Ein-Tipp-Umschalter kg↔Pin, der unbemerkt den gesamten Verlauf umdeutete.
 */
async function openEditMachine(machineId, { focusNote = false, allowDelete = false } = {}) {
  const m = Idx.mach(machineId);
  if (!m) return;
  const ex = Idx.ex(m.exerciseId);
  const refs = countHistoryRefs((e) => e.machineId === machineId);
  const bw = bwFormBlock(resolveBwConfig(ex, m), { hasUnit: true });
  const values = await formSheet({
    title: 'Gerät bearbeiten',
    subtitle: exerciseName(m.exerciseId),
    submitLabel: 'Speichern',
    fields: [
      { name: 'name', label: 'Name des Geräts', value: m.name, required: true },
      { name: 'setupNote', label: 'Einstellung', value: m.setupNote || '', placeholder: 'z. B. Sitz 4, Griff eng', maxlength: 120, autofocus: focusNote ? 'select' : false,
        hint: 'Wird im Training bei diesem Gerät angezeigt.' },
      { name: 'unit', label: 'Einheit', type: 'choice', options: UNIT_OPTIONS, value: m.unit === 'pin' ? 'pin' : 'kg',
        hint: refs ? `Gilt auch für ${plural(refs, 'gespeicherte Einheit', 'gespeicherte Einheiten')} an diesem Gerät – die Zahlen selbst bleiben unverändert.` : '' },
      bw.field
    ],
    validate: bw.validate,
    onMount: bw.mount,
    extra: allowDelete ? html`
      <button type="button" class="btn btn--ghost btn--block" style="color:var(--danger)" data-form-extra="delete">${icon('trash')} Gerät löschen</button>` : null
  });
  if (!values) return false;
  if (values.__extra === 'delete') { await confirmDeleteMachine(machineId); return false; }

  updateMachine(machineId, values);
  toast('Gerät gespeichert', { type: 'success' });
  renderView();
  return true;
}

async function confirmDeleteMachine(machineId) {
  const m = Idx.mach(machineId);
  if (!m) return false;
  const siblings = Idx.machinesOf(m.exerciseId).length;
  const refs = countHistoryRefs((e) => e.machineId === machineId);
  const ok = await confirmDialog({
    title: `„${m.name}“ löschen?`,
    iconName: 'trash',
    danger: true,
    message: [
      refs ? `${plural(refs, 'gespeicherte Einheit bleibt', 'gespeicherte Einheiten bleiben')} im Verlauf erhalten.` : 'Zu diesem Gerät gibt es noch keine gespeicherten Einheiten.',
      siblings === 1 ? 'Da jede Übung ein Gerät braucht, wird automatisch ein „Standard-Gerät“ angelegt.' : ''
    ].filter(Boolean).join(' '),
    confirmLabel: 'Gerät löschen'
  });
  if (!ok) return false;
  deleteMachine(machineId);
  toast('Gerät gelöscht');
  renderView();
  return true;
}

/* ==========================================================================
   07 · TRAINING
   Wochenleiste · Trainingstag-Auswahl · Übungskarten · Satz-Zeilen
   ========================================================================== */

const isRestView = (d) => {
  const split = splitById(d.splitId);
  return Boolean((d.isRest || (split && split.isRest)) && d.entries.length === 0);
};

Views.workout = {
  header() {
    const d = S.draft;
    if (!d) return {};
    const counts = draftSetCounts(d);
    const offToday = d.date !== todayIso();
    return {
      title: 'Training',
      actions: offToday ? html`<button type="button" class="pill-btn pill-btn--accent" data-act="go-today">${icon('undo')}Heute</button>` : '',
      progress: counts.total > 0 ? counts.checked / counts.total : null
    };
  },

  render() {
    if (!S.draft) return;
    patch($('#view-workout'), workoutMarkup());
  }
};

const renderWorkoutSoon = debounce(() => { if (S.ui.tab === 'workout') renderView('workout'); }, 140);

/* ---------- Markup ------------------------------------------------------------ */
function workoutMarkup() {
  const d = S.draft;
  const date = d.date;
  const today = todayIso();
  const monday = mondayOf(date);
  const labels = splitChipLabels();
  const logsToday = Idx.sessionsOn(date);
  const loggedSplitIds = new Set(logsToday.map((s) => s.splitId));
  const counts = draftSetCounts(d);
  const rest = isRestView(d);
  const saved = Boolean(d.editingSessionId);

  const days = WEEKDAYS_SHORT.map((wd, i) => {
    const iso = addDays(monday, i);
    const logs = Idx.sessionsOn(iso);
    const hasWorkout = logs.some(isWorkoutSession);
    const hasRest = logs.length > 0 && !hasWorkout;
    const skipKindOfDay = hasRest ? (logs.find((x) => x.skipKind) || {}).skipKind || null : null;
    const hasDraft = !logs.length && Object.keys(S.drafts).some((k) => k.startsWith(`${iso}_`));
    const state = hasWorkout ? 'Training gespeichert' : skipKindOfDay ? SKIP_META[skipKindOfDay].label : hasRest ? 'Pausentag abgehakt' : hasDraft ? 'Entwurf begonnen' : '';
    return html`
      <button type="button" class="${cls('day', iso === date && 'is-selected', iso === today && 'is-today')}"
              data-act="pick-day" data-date="${iso}" aria-pressed="${iso === date ? 'true' : 'false'}"
              aria-label="${fmtDate(iso, 'full')}${iso === today ? ', heute' : ''}${state ? ', ' + state : ''}">
        <span class="day-wd">${wd}</span>
        <span class="day-num num">${parseIso(iso).getDate()}</span>
        <span class="${cls('day-mark', hasWorkout && 'is-workout', hasRest && !skipKindOfDay && 'is-rest', skipKindOfDay && `is-${skipKindOfDay}`, hasDraft && 'is-draft')}"></span>
      </button>`;
  });

  const chips = S.splits.map((s) => html`
    <button type="button" class="${cls('chip', s.id === d.splitId && 'is-active')}" data-act="pick-split" data-id="${s.id}"
            aria-pressed="${s.id === d.splitId ? 'true' : 'false'}">
      ${s.isRest ? icon('moon') : ''}<span>${labels.get(s.id)}</span>${loggedSplitIds.has(s.id) ? icon('check', 'chip-check') : ''}
    </button>`);

  const rel = relativeDay(date);
  const split = splitById(d.splitId);
  const title = rest ? 'Pausentag' : shortSplitName(saved ? d.splitName : (split ? split.name : d.splitName));
  const statusBadge = saved
    ? (d.editDirty ? html`<span class="badge badge--warn">Ungespeichert</span>` : html`<span class="badge badge--accent">${icon('check')}Gespeichert</span>`)
    : (d.touched ? html`<span class="badge">Entwurf</span>` : '');

  const storageNotice = Storage.mode === 'idb' ? '' : html`
    <div class="notice notice--warn">
      ${icon('alert')}
      <div class="notice-text">
        <b>${Storage.mode === 'memory' ? 'Speichern ist gerade nicht möglich' : 'Die Datenbank ist gerade nicht erreichbar'}</b>
        <span>${Storage.mode === 'memory'
          ? 'Dieser Browser erlaubt kein Speichern – Eingaben gehen beim Schließen verloren.'
          : 'Es wird ein Ersatzspeicher genutzt. Falls hier deine bisherigen Einheiten fehlen: App ganz schließen und neu öffnen – deine Daten sind nicht gelöscht.'}</span>
      </div>
    </div>`;

  const iosTabNotice = iosTabHintDue() ? html`
    <div class="notice notice--warn ios-hint" data-key="ios-tab-hint">
      ${icon('alert')}
      <div class="notice-text"><b>Safari kann diese Daten löschen</b><span>Nach 7 Tagen ohne Besuch entfernt Safari Website-Daten. Leg IRONLOG auf den Home-Bildschirm oder sichere regelmäßig ein Backup.</span></div>
      <button type="button" class="btn btn--sm btn--soft" data-act="install-help">Anleitung</button>
      <button type="button" class="icon-btn" data-act="ios-hint-dismiss" aria-label="Hinweis schließen">${icon('x')}</button>
    </div>` : '';

  syncTimerInterval();
  syncSinceSet();
  const elapsedSec = draftElapsedSec(d);
  const timerRunning = Boolean(d.timerStartedAt);
  const timerPaused = !timerRunning && elapsedSec > 0;
  const savedDur = saved ? (Number(d.duration) || 0) : 0;
  const hasCompletedSets = d.entries.some((e) => e.sets.some((s) => s.completed));
  const showTimer = !rest && (!saved || hasCompletedSets);

  const timerBtn = showTimer ? (saved ? html`
            <button type="button" class="workout-timer is-saved num" data-act="timer-menu"
                    aria-label="${savedDur > 0 ? `Gespeicherte Trainingszeit: ${fmtDurationText(savedDur)}. Tippen zum Anpassen` : 'Trainingszeit nachtragen'}">
              ${icon('history')}
              <span>${savedDur > 0 ? fmtTimer(savedDur) : 'Zeit +'}</span>
            </button>` : html`
            <button type="button" class="${cls('workout-timer num', timerRunning && 'is-running', timerPaused && 'is-paused')}"
                    data-act="timer-menu" aria-label="Trainings-Timer: ${fmtTimer(elapsedSec)}. Tippen zum Steuern">
              <span class="workout-timer-dot" aria-hidden="true"></span>
              <span data-workout-timer>${fmtTimer(elapsedSec)}</span>
            </button>`) : '';

  return html`
    ${storageNotice}
    ${iosTabNotice}
    <div class="weeknav">
      <div class="weekbar">
        <div class="weekbar-label">
          <b>KW ${isoWeek(date)}</b>
          <span class="num">${fmtWeekRange(monday)}</span>
        </div>
        <div class="weekbar-nav">
          <button type="button" class="icon-btn" data-act="week-shift" data-dir="-1" aria-label="Vorherige Woche">${icon('chevron-left')}</button>
          <button type="button" class="icon-btn" data-act="week-shift" data-dir="1" aria-label="Nächste Woche">${icon('chevron-right')}</button>
          <span class="icon-btn datepick">
            ${icon('calendar')}
            <input type="date" class="datepick-input" value="${date}" data-change="pick-date" data-act="open-picker" aria-label="Datum wählen">
          </span>
        </div>
      </div>
      <div class="days" role="group" aria-label="Tag auswählen">${days}</div>
      <div class="chips" id="split-chips" role="group" aria-label="Trainingstag auswählen">${chips}</div>
    </div>

    <div class="session-head">
      <div class="session-titles">
        <p class="overline">${rel ? `${rel} · ` : ''}${fmtDate(date, 'full').replace(/(\d\.) /g, '$1\u00a0')}${saved && savedDur > 0 ? ` · ${fmtDurationShort(savedDur)}` : ''}</p>
        <h2 class="session-title"><span>${title}</span>${statusBadge}</h2>
        ${showTimer ? html`<div class="session-meta">${timerBtn}</div>` : ''}
      </div>
      ${counts.total > 0 ? html`
        <div class="session-figure" role="img" aria-label="${counts.checked} von ${counts.total} Sätzen abgehakt">
          ${raw(ringSvg(counts.checked / counts.total, 72, 7))}
          <span class="session-figure-text"><b class="num">${counts.checked}</b><span class="num">von ${counts.total}</span></span>
        </div>` : ''}
    </div>

    ${saved && d.editDirty ? html`
      <div class="notice notice--warn" data-key="edit-notice">
        ${icon('alert')}
        <div class="notice-text"><b>Ungespeicherte Änderungen</b><span>Speichere unten oder verwirf die Änderungen.</span></div>
        <button type="button" class="btn btn--sm btn--soft" data-act="discard-edits">Verwerfen</button>
      </div>` : ''}

    ${saved && !rest && savedWorkSets(d) > 0 ? html`
      <div class="recap-banner" data-key="recap-banner">
        <div class="recap-banner-text">${d.editDirty ? html`
          <b>Recap nach dem Speichern</b>
          <span>Die Karte zeigt die gespeicherte Fassung – speichere zuerst deine Änderungen.</span>` : html`
          <b>Workout-Recap bereit</b>
          <span>Teile deine Leistungsdaten als Telemetrie-Karte</span>`}
        </div>
        <button type="button" class="btn btn--tonal btn--sm" data-act="open-recap" ${d.editDirty ? raw('disabled') : ''}>${icon('image')}Recap-Karte</button>
      </div>` : ''}

    ${rest ? restCard(d, saved) : (d.entries.length === 0
      ? html`<div class="card">${emptyState({
          iconName: 'dumbbell',
          title: 'Noch keine Übungen',
          text: 'Füge Übungen für diese Einheit hinzu oder ergänze den Trainingstag im Plan.'
        })}</div>`
      : html`<div class="ex-list" data-key="ex-list" data-animate-children>${d.entries.map((e, i) => exerciseCard(e, i, d))}</div>`)}

    <div class="workout-actions" data-key="workout-actions">
      <button type="button" class="btn btn--soft btn--lg btn--block" data-act="add-exercise">${icon('plus')}Übung hinzufügen</button>
      ${rest ? '' : finishButton(d, counts)}
      ${saved
        ? html`<button type="button" class="text-btn text-btn--muted workout-more" data-act="saved-menu">${icon('more')}Weitere Aktionen</button>`
        : (d.touched ? html`<button type="button" class="text-btn text-btn--muted workout-more" data-act="reset-draft">${icon('undo')}Eingaben zurücksetzen</button>` : '')}
    </div>`;
}

/** iPhone im Safari-Tab (nicht installiert, Speicher nicht dauerhaft): Hinweis zeigen – nach „Schließen“ erst in 14 Tagen wieder. */
function iosTabHintDue() {
  if (!App.isIos || App.isStandalone || App.persisted === true || Storage.mode !== 'idb') return false;
  if (!(S.sessions.length > 0 || Nutri.log.length > 0 || Nutri.weights.length > 0)) return false;
  try { return Date.now() - (Number(localStorage.getItem('ironlog_ios_tab_hint')) || 0) > 14 * DAY_MS; } catch (_) { return true; }
}
Actions['ios-hint-dismiss'] = () => {
  try { localStorage.setItem('ironlog_ios_tab_hint', String(Date.now())); } catch (_) { /* dann erscheint der Hinweis eben wieder */ }
  renderView('workout');
};

function finishButton(d, counts) {
  if (d.editingSessionId) {
    return html`
      <button type="button" class="btn btn--primary btn--xl btn--block" data-act="finish" ${d.editDirty ? '' : raw('disabled')}>
        ${icon('check')}${d.editDirty ? 'Änderungen speichern' : 'Gespeichert'}
      </button>`;
  }
  const none = (counts.anyValid || 0) === 0 && counts.checked + counts.filledUnchecked === 0;
  return html`
    <button type="button" class="${cls('btn btn--xl btn--block', none ? 'btn--soft' : 'btn--primary')}" data-act="finish">
      ${icon('flag')}${none ? 'Tag ohne Sätze abhaken' : 'Training abschließen'}
    </button>`;
}

function restCard(d, saved) {
  const savedSess = saved && d.editingSessionId ? S.sessions.find((x) => x.id === d.editingSessionId) : null;
  if (savedSess && savedSess.skipKind) {
    const m = SKIP_META[savedSess.skipKind];
    return html`
      <div class="${cls('card rest-card is-done', `is-${savedSess.skipKind}`)}">
        <div class="rest-icon">${icon(m.iconName)}</div>
        <h3 class="rest-title">${savedSess.skipKind === 'skip' ? 'Tag geskippt' : 'Krank gemeldet'}</h3>
        <p class="rest-text">${savedSess.skipKind === 'skip'
          ? html`„${shortSplitName(savedSess.splitName)}“ wurde ausgelassen und steht so im Kalender.`
          : 'Gute Besserung – der Tag zählt im Kalender nicht gegen deine Quote.'}</p>
        <button type="button" class="btn btn--ghost" data-act="rest-unlog">${icon('undo')}Markierung entfernen</button>
      </div>`;
  }
  if (saved) {
    return html`
      <div class="card rest-card is-done">
        <div class="rest-icon">${icon('check-circle')}</div>
        <h3 class="rest-title">Tag abgehakt</h3>
        <p class="rest-text">${d.splitName && !/pause|rest/i.test(d.splitName) ? html`„${d.splitName.replace(/\s*\(Abgehakt\)\s*$/i, '')}“ wurde ohne Sätze als erledigt markiert.` : 'Dieser Pausentag zählt im Kalender als erledigt.'}</p>
        <button type="button" class="btn btn--ghost" data-act="rest-unlog">${icon('undo')}Haken entfernen</button>
      </div>`;
  }
  return html`
    <div class="card rest-card">
      <div class="rest-icon">${icon('moon')}</div>
      <h3 class="rest-title">Pausentag</h3>
      <p class="rest-text">Laut Plan ist Regeneration angesagt. Hake den Tag ab – oder füge spontan Übungen hinzu.</p>
      <button type="button" class="btn btn--primary btn--lg" data-act="finish">${icon('check')}Pausentag abhaken</button>
    </div>`;
}

function exerciseCard(entry, i, d) {
  const ex = Idx.ex(entry.exerciseId);
  const name = exerciseName(entry.exerciseId, entry);
  const machines = Idx.machinesOf(entry.exerciseId);
  const machine = Idx.mach(entry.machineId);
  const unit = unitOf(entry.machineId, entry);
  const last = lastPerformance(entry.exerciseId, entry.machineId, d.date, d.editingSessionId || null);
  const bw = entryBwState(entry, d.date);
  const bwBase = bw.hasBodyKg ? bw.baseKg : null;
  const workSets = entry.sets.filter((s) => s.type !== 'warmup');
  const done = workSets.filter((s) => s.completed).length;
  const total = workSets.length;
  const allDone = total > 0 && done === total;
  const collapsed = Boolean(entry.collapsed);
  const orphanMachine = !machine;

  // Satz-Marke: Arbeitssätze sind durchnummeriert (Dropsätze zählen mit), W = Aufwärmen, D = Dropsatz
  let workIdx = 0;
  const chipTexts = entry.sets.map((s) => {
    if (s.type === 'warmup') return 'W';
    workIdx++;
    return s.type === 'dropset' ? 'D' : String(workIdx);
  });

  const doneSummary = entry.sets.filter((s) => s.completed).map((s) => fmtSetShort(s, bwBase)).join(' · ');
  const collapsedSub = [machineName(entry.machineId, entry), doneSummary || plural(total, 'Satz geplant', 'Sätze geplant')].join(' · ');
  const bwBar = !bw.enabled ? '' : (bw.hasBodyKg ? html`
    <div class="bw-bar">
      <div class="bw-bar-text">
        <span class="bw-bar-main"><b>Basis ${fmtNum(bw.baseKg, 1)} kg</b></span>
        <span class="bw-bar-sub num">${bw.pct !== 100 && bw.rawTotalKg !== null ? `${fmtNum(bw.pct, 1)} % von ${fmtNum(bw.rawTotalKg, 1)} kg · ` : ''}${bw.bodyKg !== null ? `${fmtNum(bw.bodyKg, 1)} + ${fmtNum(bw.gearKg, 2)} Kleidung${bw.belt ? '/Gürtel' : ''}` : 'gespeicherte Basis'}</span>
      </div>
      ${machine ? html`<button type="button" class="bw-bar-btn" data-act="bw-edit">Anpassen</button>` : ''}
    </div>` : html`
    <div class="bw-bar is-missing">
      <div class="bw-bar-text">
        <span class="bw-bar-main"><b>Körpergewicht fehlt</b></span>
        <span class="bw-bar-sub">Bitte unter Körper eintragen, sonst zählt nur das Zusatzgewicht.</span>
      </div>
      <button type="button" class="bw-bar-btn" data-act="bw-add-weight">Eintragen</button>
    </div>`);

  return html`
    <article class="${cls('ex-card card', allDone && 'is-done', collapsed && 'is-collapsed')}" data-key="${entry.entryId}" data-entry="${i}" id="entry-${entry.entryId}"
             data-cat="${ex ? categoryOf(entry.exerciseId) : ''}">
      <header class="ex-head">
        <button type="button" class="ex-toggle" data-act="toggle-entry" aria-expanded="${collapsed ? 'false' : 'true'}">
          <span class="ex-titles">
            <span class="ex-meta">
              <span class="overline">${ex ? categoryOf(entry.exerciseId) : 'Nicht mehr in der Übungsliste'}</span>
              <span class="${cls('ex-count num', allDone && 'is-done')}" aria-label="${done} von ${total} Sätzen abgehakt">${allDone ? icon('check') : ''}${done}/${total}</span>
            </span>
            <span class="ex-name">${name}</span>
            <span class="ex-sub num">${collapsedSub}</span>
          </span>
          ${icon('chevron-down', 'ex-chevron')}
        </button>
        <button type="button" class="icon-btn" data-act="entry-menu" aria-label="Aktionen für ${name}">${icon('more')}</button>
      </header>

      <div class="ex-body-wrap" ${collapsed ? raw('inert') : ''}>
        <div class="ex-body">
          ${ex ? html`
            <div class="machine">
              <div class="machine-row">
                <div class="select-wrap machine-select">
                  ${icon('weight', 'machine-icon')}
                  <select class="input" aria-label="Gerät für ${name}" data-change="entry-machine">
                    ${orphanMachine ? html`<option value="${entry.machineId}" selected>${machineName(entry.machineId, entry)} (gelöscht)</option>` : ''}
                    ${machines.map((m) => html`<option value="${m.id}" ${m.id === entry.machineId ? raw('selected') : ''}>${m.name}</option>`)}
                  </select>
                  ${icon('chevron-down', 'select-chevron')}
                </div>
                ${machine ? html`
                  <button type="button" class="unit-toggle" data-act="toggle-unit"
                          aria-label="Einheit: ${unit === 'pin' ? 'Pin-Stufen' : 'Kilogramm'}. Tippen wechselt zu ${unit === 'pin' ? 'Kilogramm' : 'Pin-Stufen'}">
                    <span>${unitLabel(unit)}</span>${icon('swap')}
                  </button>` : html`<span class="unit-toggle is-static">${unitLabel(unit)}</span>`}
              </div>
              ${machine && machine.setupNote ? html`
                <button type="button" class="machine-note" data-act="machine-note">
                  ${icon('sliders')}<span>${machine.setupNote}</span>
                </button>` : ''}
              ${(() => {
                if (!last || !last.sets.length) return '';
                const prevWork = last.sets.filter((s) => s.type !== 'warmup');
                const shownSets = prevWork.length ? prevWork : last.sets;
                return html`<p class="machine-last num">Zuletzt (${fmtDate(last.date, 'short')}): <b>${shownSets.map((s) => fmtSetShort(s)).join(' · ')}</b></p>`;
              })()}
            </div>` : html`
            <div class="machine"><p class="hint">${machineName(entry.machineId, entry)} · ${unitLabel(unit)}</p></div>`}

          ${bwBar}

          <div class="set-table">
            <div class="set-head" aria-hidden="true">
              <span>Satz</span><span>${bwBase !== null ? '+ kg' : unitLabel(unit)}</span><span>Wdh.</span><span>Part.</span><span>${icon('check')}</span>
            </div>
            <div class="set-rows" data-animate-children>
              ${entry.sets.map((s, j) => setRow(entry, s, j, chipTexts[j], unit, bw))}
            </div>
          </div>

          <button type="button" class="add-set" data-act="add-set">${icon('plus')}Satz hinzufügen</button>
        </div>
      </div>
    </article>`;
}

/**
 * Bestwert-Vergleich für die laufende (oder bearbeitete) Einheit: nur Einheiten bis zu ihrem Datum (am selben Tag nur
 * vorher gespeicherte), die bearbeitete Einheit tritt nicht gegen sich selbst an.
 */
function draftPrScope() {
  const d = S.draft || {};
  const own = d.editingSessionId ? S.sessions.find((x) => x.id === d.editingSessionId) : null;
  return { excludeSessionId: d.editingSessionId || null, untilDate: d.date || null, untilTs: own ? (own.timestamp || 0) : null };
}
/**
 * Abgehakte Sätze derselben Übung am selben Gerät in der laufenden Einheit, die vor diesem Eintrag stehen (dieselbe
 * Übung kann zweimal im Plan stehen) – mit all = true alle übrigen, für „wurde das heute schon gefeiert?“.
 */
function draftSiblingSets(entry, all = false) {
  const out = [];
  for (const e of (S.draft && S.draft.entries) || []) {
    if (e === entry) { if (all) { out.push(...e.sets); continue; } break; }
    if (e.exerciseId === entry.exerciseId && e.machineId === entry.machineId) out.push(...e.sets);
  }
  return out;
}
/** Marke am Satz: „Gewichts-PR · 70 kg“ zeigt die Last des Satzes, „e1RM-PR · 84 kg“ das geschätzte Maximum. Pin-Geräte ohne e1RM. */
function prChipLabel(pr, unit) {
  if (!pr || !pr.isPR) return '';
  if (pr.isWeightPR) return `${unit === 'pin' ? 'Stufen-PR' : 'Gewichts-PR'} · ${fmtLoad(pr.weight, unit)}`;
  return unit === 'pin' ? `Bestwert · ${fmtLoad(pr.weight, unit)} × ${pr.reps}` : `e1RM-PR · ${fmtLoad(pr.e1rm, unit)}`;
}

function setRow(entry, s, j, chipText, unit, bw = null) {
  const ghost = ghostSet(entry, j);
  const bwBase = bw && bw.hasBodyKg ? bw.baseKg : null;
  const ghostExtra = bwBase !== null && ghost && Number.isFinite(Number(ghost.bwExtra)) ? Number(ghost.bwExtra) : null;
  const placeholderW = bwBase !== null ? (ghostExtra !== null ? numToInput(ghostExtra) : '0') : (ghost ? numToInput(ghost.weight) : '');
  const explicitP = s.partials !== null && s.partials !== undefined;
  const ghostP = ghost ? (Number(ghost.partials) || 0) : 0;
  const shownP = explicitP ? Number(s.partials) : ghostP;
  const pState = explicitP ? (shownP > 0 ? 'is-on' : 'is-zero') : (ghostP > 0 ? 'is-ghost' : 'is-zero');
  const n = j + 1;
  const inputAttrs = raw('autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-select-on-focus');
  const prInfo = s.completed ? detectSetPR({
    sessions: S.sessions,
    exerciseId: entry.exerciseId,
    machineId: entry.machineId,
    set: effectiveDraftSet(s, bwBase),
    ...draftPrScope(),
    earlierSets: draftSiblingSets(entry).concat(entry.sets.slice(0, j)).map((x) => effectiveDraftSet(x, bwBase))
  }) : null;
  let bwLine = '';
  if (bwBase !== null) {
    const typedExtra = parseNum(s.weight);
    const shownExtra = typedExtra !== null ? typedExtra : (ghostExtra !== null ? ghostExtra : 0);
    const isPreview = typedExtra === null;
    const totalKg = calcBodyweightTotal(bwBase, shownExtra);
    const extraText = shownExtra > 0 ? `+${fmtNum(shownExtra, 2)}` : shownExtra < 0 ? `−${fmtNum(Math.abs(shownExtra), 2)}` : '0';
    bwLine = html`
      <div class="${cls('set-bw-line num', isPreview && 'is-preview')}">
        <span>Basis ${fmtNum(bwBase, 1)} · Zusatz ${extraText}</span>
        <span class="set-bw-total">Gesamt <b>${fmtNum(totalKg, 2)} kg</b></span>
      </div>`;
  }

  return html`
    <div class="${cls('set', `set--${s.type}`, s.completed && 'is-done')}" data-key="${s.sid}" data-set="${j}">
      <div class="set-row">
        <button type="button" class="set-chip" data-act="set-menu" aria-label="Satz ${n}: ${SET_TYPE_NAMES[s.type]}. Satztyp ändern, kopieren oder entfernen">${chipText}${sinceSetLabel(entry, s)}</button>
        <input class="set-input num" type="text" inputmode="decimal" enterkeyhint="next" ${inputAttrs}
               value="${s.weight}" placeholder="${placeholderW}"
               aria-label="${bwBase !== null ? `Zusatzgewicht in Kilogramm, Satz ${n}` : `${unit === 'pin' ? 'Pin-Stufe' : 'Gewicht in Kilogramm'}, Satz ${n}`}"
               data-input="set-field" data-field="weight" data-enter="set-next">
        <input class="set-input num" type="text" inputmode="numeric" pattern="[0-9]*" enterkeyhint="done" ${inputAttrs}
               value="${s.reps}" placeholder="${ghost ? numToInput(ghost.reps) : ''}"
               aria-label="Wiederholungen, Satz ${n}"
               data-input="set-field" data-field="reps" data-enter="set-done">
        <button type="button" class="${cls('set-partial num', pState)}" data-act="set-partials"
                aria-label="Partials: ${shownP}${pState === 'is-ghost' ? ' (Vorwert, noch nicht übernommen)' : ''}. Tippen erhöht, nach 5 zurück auf 0">+${shownP}</button>
        <button type="button" class="set-check" data-act="set-toggle" aria-pressed="${s.completed ? 'true' : 'false'}"
                aria-label="${s.completed ? `Satz ${n} wieder öffnen` : `Satz ${n} abhaken`}">${icon('check')}</button>
      </div>
      ${bwLine}
      ${prInfo && prInfo.isPR ? html`<div style="margin-top:4px;padding-left:34px"><span class="pr-badge">${icon('trophy')}${prChipLabel(prInfo, unit)}</span></div>` : ''}
      ${s.type === 'dropset' ? html`
        <div class="drops">
          ${(s.drops || []).map((dr, k) => {
            const g = ghost && ghost.drops && ghost.drops[k] ? ghost.drops[k] : null;
            const dPlaceholderW = bwBase !== null
              ? (g && Number.isFinite(Number(g.bwExtra)) ? numToInput(g.bwExtra) : '0')
              : (g ? numToInput(g.weight) : '');
            return html`
              <div class="drop-row" data-drop="${k}">
                <span class="drop-label" aria-hidden="true">${icon('arrow-down')}</span>
                <input class="set-input num" type="text" inputmode="decimal" enterkeyhint="next" ${inputAttrs}
                       value="${dr.weight}" placeholder="${dPlaceholderW}" aria-label="Drop-Stufe ${k + 1}: ${bwBase !== null ? 'Zusatzgewicht' : (unit === 'pin' ? 'Pin-Stufe' : 'Gewicht')}"
                       data-input="drop-field" data-field="weight">
                <input class="set-input num" type="text" inputmode="numeric" pattern="[0-9]*" enterkeyhint="done" ${inputAttrs}
                       value="${dr.reps}" placeholder="${g ? numToInput(g.reps) : ''}" aria-label="Drop-Stufe ${k + 1}: Wiederholungen"
                       data-input="drop-field" data-field="reps">
                <button type="button" class="icon-btn drop-remove" data-act="drop-remove" aria-label="Drop-Stufe ${k + 1} entfernen">${icon('x')}</button>
              </div>`;
          })}
          <button type="button" class="drop-add" data-act="drop-add">${icon('plus')}Drop-Stufe</button>
        </div>` : ''}
    </div>`;
}

/* ---------- Helfer für Aktionen ----------------------------------------------- */
function entryCtx(el) {
  const card = el.closest('[data-entry]');
  const i = card ? Number(card.dataset.entry) : -1;
  const row = el.closest('[data-set]');
  const j = row ? Number(row.dataset.set) : -1;
  const drop = el.closest('[data-drop]');
  const k = drop ? Number(drop.dataset.drop) : -1;
  const entry = S.draft && S.draft.entries[i] ? S.draft.entries[i] : null;
  const set = entry && j >= 0 ? entry.sets[j] || null : null;
  return { i, j, k, entry, set };
}

function blurActive() {
  const a = document.activeElement;
  if (a && a !== document.body && typeof a.blur === 'function') a.blur();
}

function centerActiveChip() {
  const box = $('#split-chips');
  const act = box && box.querySelector('.chip.is-active');
  if (!box || !act) return;
  const left = act.offsetLeft - (box.clientWidth - act.offsetWidth) / 2;
  box.scrollTo({ left: Math.max(0, left), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

/** Fragt bei ungespeicherten Änderungen an einer gespeicherten Einheit nach. */
async function guardUnsaved() {
  if (!hasUnsavedEdits()) return true;
  const choice = await choiceDialog({
    title: 'Änderungen speichern?',
    iconName: 'alert',
    message: 'Du hast diese gespeicherte Einheit geändert, aber noch nicht gespeichert.',
    options: [
      { value: 'save', label: 'Änderungen speichern', kind: 'primary' },
      { value: 'discard', label: 'Änderungen verwerfen', kind: 'danger-soft' },
      { value: 'cancel', label: 'Zurück', kind: 'ghost' }
    ]
  });
  if (choice === 'save') return finishFlow({ silentScroll: true });
  if (choice === 'discard') { S.draft.editDirty = false; return true; }
  return false;
}

async function goToDay(date, splitId = null) {
  if (!(await guardUnsaved())) return;
  blurActive();
  openDay(date, splitId);
  Persist.draftNow();
  renderView('workout');
  centerActiveChip();
}

/* ---------- Navigation --------------------------------------------------------- */
Actions['pick-day'] = (el) => { haptic(); return goToDay(el.dataset.date); };
Actions['week-shift'] = (el) => goToDay(addDays(S.draft.date, 7 * Number(el.dataset.dir)));
Actions['go-today'] = () => goToDay(todayIso());

async function editSavedDuration(d) {
  if (!d) return;
  const currentMin = d.duration > 0 ? Math.max(1, Math.round(d.duration / 60)) : 45;
  const values = await formSheet({
    title: 'Trainingszeit',
    subtitle: `${fmtDate(d.date, 'full')} · ${shortSplitName(d.splitName)}`,
    intro: d.duration > 0 ? `Gespeicherte Dauer: ${fmtDurationText(d.duration)}` : 'Für diese Einheit ist noch keine Trainingsdauer hinterlegt.',
    submitLabel: 'Dauer speichern',
    fields: [
      { name: 'minutes', label: 'Trainingsdauer in Minuten', type: 'stepper', value: currentMin, min: 0, max: 360, hint: '0 = Trainingsdauer entfernen' }
    ]
  });
  if (!values) return;
  const newSec = Math.max(0, Number(values.minutes) || 0) * 60;
  d.duration = newSec;
  if (d.editingSessionId) {
    const sess = S.sessions.find((s) => s.id === d.editingSessionId);
    if (sess) {
      if (newSec > 0) sess.duration = newSec;
      else delete sess.duration;
      upsertSession(sess);
    }
  }
  Persist.draftNow();
  renderView();
  toast(newSec > 0 ? `Trainingszeit gespeichert: ${fmtDurationShort(newSec)}` : 'Trainingszeit entfernt', { type: 'success' });
}

Actions['timer-menu'] = async () => {
  const d = S.draft;
  if (!d || isRestView(d)) return;
  if (d.editingSessionId) {
    await editSavedDuration(d);
    return;
  }
  const running = Boolean(d.timerStartedAt);
  const elapsed = draftElapsedSec(d);
  if (!running && elapsed === 0) {
    d.timerStartedAt = Date.now();
    d.timerManual = true;
    d.touched = true;
    S.drafts[draftKey(d.date, d.splitId)] = d;
    Persist.draftNow();
    haptic('tap');
    renderView('workout');
    toast('Trainings-Timer gestartet', { type: 'info', duration: 2200 });
    return;
  }
  const choice = await actionSheet({
    title: `Trainings-Timer · ${fmtTimer(elapsed)}`,
    subtitle: running ? 'Läuft gerade' : 'Pausiert',
    actions: [
      running
        ? { value: 'pause', label: 'Timer pausieren', icon: 'history' }
        : { value: 'resume', label: 'Timer fortsetzen', icon: 'bolt' },
      { value: 'set', label: 'Zeit manuell anpassen', icon: 'pencil' },
      { value: 'reset', label: 'Auf 00:00 zurücksetzen', icon: 'undo', danger: true }
    ]
  });
  if (choice === 'pause' && d.timerStartedAt) {
    d.timerElapsed = draftElapsedSec(d);
    delete d.timerStartedAt;
    Persist.draftNow();
    renderView('workout');
  } else if (choice === 'resume' && !d.timerStartedAt) {
    d.timerStartedAt = Date.now();
    d.timerManual = true;
    Persist.draftNow();
    renderView('workout');
  } else if (choice === 'set') {
    const curMin = Math.max(1, Math.round(draftElapsedSec(d) / 60));
    const values = await formSheet({
      title: 'Timer anpassen',
      submitLabel: 'Übernehmen',
      fields: [{ name: 'minutes', label: 'Bisherige Dauer in Minuten', type: 'stepper', value: Math.min(curMin, MAX_TIMER_SEC / 60), min: 0, max: MAX_TIMER_SEC / 60,
        hint: `Höchstens ${fmtDurationShort(MAX_TIMER_SEC)} – längere Timer pausieren automatisch` }]
    });
    if (values) {
      d.timerElapsed = Math.max(0, Number(values.minutes) || 0) * 60;
      if (d.timerStartedAt) d.timerStartedAt = Date.now();
      d.timerManual = true;
      d.touched = true;
      S.drafts[draftKey(d.date, d.splitId)] = d;
      Persist.draftNow();
      renderView('workout');
    }
  } else if (choice === 'reset') {
    delete d.timerStartedAt;
    delete d.timerElapsed;
    delete d.timerManual;
    Persist.draftNow();
    renderView('workout');
    toast('Timer zurückgesetzt');
  }
};
Actions['pick-split'] = (el) => {
  if (el.dataset.id === S.draft.splitId && !S.draft.editingSessionId) return undefined;
  haptic();
  return goToDay(S.draft.date, el.dataset.id);
};
Actions['open-picker'] = (el) => { try { if (typeof el.showPicker === 'function') el.showPicker(); } catch (_) { /* iOS öffnet den Picker selbst */ } };
Changes['pick-date'] = (el) => { if (isValidIso(el.value)) return goToDay(el.value); return undefined; };

/* ---------- Übungskarte -------------------------------------------------------- */
Actions['toggle-entry'] = (el) => {
  const { entry } = entryCtx(el);
  if (!entry) return;
  entry.collapsed = !entry.collapsed;
  Persist.draftSoon();
  renderView('workout');
};

Actions['entry-menu'] = async (el) => {
  const { i, entry } = entryCtx(el);
  if (!entry) return;
  const d = S.draft;
  const hasEx = Boolean(Idx.ex(entry.exerciseId));
  const hasMachine = Boolean(Idx.mach(entry.machineId));
  const last = lastPerformance(entry.exerciseId, entry.machineId, d.date, d.editingSessionId || null);
  const choice = await actionSheet({
    title: exerciseName(entry.exerciseId, entry),
    actions: [
      last && { value: 'fill', label: 'Vorwerte übernehmen', icon: 'copy', hint: `Werte vom ${fmtDate(last.date, 'day')} in alle Sätze eintragen` },
      hasEx && { value: 'swap', label: 'Übung tauschen', icon: 'swap', hint: 'Nur für diese Einheit' },
      hasEx && { value: 'exercise', label: 'Übung bearbeiten', icon: 'pencil', hint: 'Name, Muskelgruppe, Körpergewicht' },
      hasMachine && !(Idx.mach(entry.machineId).setupNote) && { value: 'note', label: 'Einstellung notieren', icon: 'sliders', hint: 'Sitz, Polster … – steht dann unter dem Gerät' },
      hasMachine && { value: 'machine', label: 'Gerät bearbeiten', icon: 'sliders', hint: 'Name, Einheit (kg/Pin), Körpergewicht, Einstellung' },
      hasEx && { value: 'new-machine', label: 'Neues Gerät anlegen', icon: 'plus' },
      { separator: true },
      { value: 'up', label: 'Nach oben', icon: 'arrow-up', disabled: i === 0 },
      { value: 'down', label: 'Nach unten', icon: 'arrow-down', disabled: i === d.entries.length - 1 },
      { value: 'remove', label: 'Aus dieser Einheit entfernen', icon: 'trash', danger: true }
    ]
  });
  if (!choice) return;
  if (choice === 'fill') fillPrevious(entry);
  else if (choice === 'swap') await swapEntryExercise(entry);
  else if (choice === 'exercise') await openEditExercise(entry.exerciseId);
  else if (choice === 'note') await openEditMachine(entry.machineId, { focusNote: true });
  else if (choice === 'machine') await openEditMachine(entry.machineId);
  else if (choice === 'new-machine') {
    const mach = await openCreateMachine(entry.exerciseId);
    if (mach) { setEntryMachine(entry, mach.id); renderView('workout'); }
  } else if (choice === 'up' || choice === 'down') {
    const target = i + (choice === 'up' ? -1 : 1);
    [d.entries[i], d.entries[target]] = [d.entries[target], d.entries[i]];
    touchDraft();
    renderView('workout');
  } else if (choice === 'remove') {
    const removed = d.entries.splice(i, 1)[0];
    reconcileTimerAfterUncheck(d);
    touchDraft();
    renderView('workout');
    toast('Übung entfernt', {
      action: { label: 'Rückgängig', run: () => { d.entries.splice(Math.min(i, d.entries.length), 0, removed); touchDraftOf(d); renderView('workout'); } }
    });
  }
};

function setEntryMachine(entry, machineId) {
  entry.machineId = machineId;
  delete entry.machineName;
  delete entry.unit;
  delete entry.bwBaseSnapshot;
  delete entry.bwLegacyRaw;
  // Zeilen nur neu aufbauen, wenn noch nichts eingetragen ist – Eingaben gehen nie verloren
  if (!entryHasInput(entry)) {
    entry.sets = buildSetRows(entry.exerciseId, machineId, entry.targetSets, S.draft.date, S.draft.editingSessionId || null);
  }
  touchDraft();
}

Changes['entry-machine'] = (el) => {
  const { entry } = entryCtx(el);
  if (!entry) return;
  setEntryMachine(entry, el.value);
  renderView('workout');
};

Actions['machine-note'] = (el) => {
  const { entry } = entryCtx(el);
  if (entry) return openEditMachine(entry.machineId, { focusNote: true });
  return undefined;
};

Actions['bw-edit'] = async (el) => {
  const { entry } = entryCtx(el);
  if (!entry) return;
  let saved = false;
  if (entry.machineId && Idx.mach(entry.machineId)) saved = await openEditMachine(entry.machineId);
  else if (entry.exerciseId && Idx.ex(entry.exerciseId)) saved = await openEditExercise(entry.exerciseId);
  if (saved && entry.bwBaseSnapshot) {
    delete entry.bwBaseSnapshot;
    touchDraft();
    renderView('workout');
  }
};

Actions['bw-add-weight'] = () => openCheckinSheet({});

function fillPrevious(entry) {
  const d = S.draft;
  const last = lastPerformance(entry.exerciseId, entry.machineId, d.date, d.editingSessionId || null);
  if (!last || !last.sets.length) { toast('Für dieses Gerät gibt es noch keine Vorwerte.', { type: 'warn' }); return; }
  const before = entry.sets;
  const bw = entryBwState(entry, d.date);
  const bwBase = bw.hasBodyKg ? bw.baseKg : null;
  entry.sets = last.sets.map((p) => ({
    sid: uid('s'),
    weight: bwBase !== null
      ? (Number.isFinite(Number(p.bwExtra)) ? numToInput(p.bwExtra) : '')
      : numToInput(p.weight),
    reps: numToInput(p.reps),
    type: p.type || 'normal',
    partials: Number(p.partials) || 0,
    drops: p.type === 'dropset' ? (p.drops || []).map((x) => ({
      weight: bwBase !== null ? (Number.isFinite(Number(x.bwExtra)) ? numToInput(x.bwExtra) : '') : numToInput(x.weight),
      reps: numToInput(x.reps)
    })) : [],
    completed: false
  }));
  entry.collapsed = false;
  touchDraft();
  renderView('workout');
  toast('Vorwerte eingetragen – jetzt Satz für Satz abhaken.', {
    type: 'success',
    action: before.some(setHasInput) ? { label: 'Rückgängig', run: () => { entry.sets = before; touchDraftOf(d); renderView('workout'); } } : null
  });
}

/** Einheit des Geräts mit einem Tipp wechseln (kg ↔ Pin) – wie in der bisherigen Version, mit „Rückgängig“. */
Actions['toggle-unit'] = (el) => {
  const { entry } = entryCtx(el);
  const m = entry ? Idx.mach(entry.machineId) : null;
  if (!m) return;
  const prev = m.unit === 'pin' ? 'pin' : 'kg';
  const prevBw = readBwFields(m);
  const next = prev === 'pin' ? 'kg' : 'pin';
  updateMachine(m.id, { unit: next });
  haptic();
  renderView('workout');
  toast(`Jetzt in ${unitLabel(next)}: ${m.name}`, {
    type: 'success',
    action: {
      label: 'Rückgängig',
      run: () => {
        const restore = prevBw
          ? { unit: prev, bodyweight: prevBw.enabled, bwPct: prevBw.pct, bwClothingKg: prevBw.clothingKg, bwBelt: prevBw.belt }
          : { unit: prev };
        updateMachine(m.id, restore);
        renderView();
      }
    }
  });
};

async function swapEntryExercise(entry) {
  const d = S.draft;
  const newId = await pickExercise({
    title: 'Übung tauschen',
    intro: `„${exerciseName(entry.exerciseId, entry)}“ nur für diese Einheit ersetzen. Der Trainingsplan bleibt unverändert.`,
    currentId: entry.exerciseId,
    allowCreate: true
  });
  if (!newId || newId === entry.exerciseId || !Idx.ex(newId)) return;
  if (entryHasInput(entry)) {
    const ok = await confirmDialog({
      title: 'Eingetragene Sätze ersetzen?',
      iconName: 'swap',
      message: 'Für diese Übung sind bereits Werte eingetragen. Beim Tauschen werden sie durch leere Sätze der neuen Übung ersetzt.',
      confirmLabel: 'Übung tauschen'
    });
    if (!ok) return;
  }
  const fresh = newDraftEntry(newId, { targetSets: entry.targetSets || 2, date: d.date, excludeSessionId: d.editingSessionId || null });
  Object.assign(entry, { exerciseId: fresh.exerciseId, labelOverride: fresh.labelOverride, machineId: fresh.machineId, sets: fresh.sets, collapsed: false });
  delete entry.machineName;
  delete entry.unit;
  touchDraft();
  renderView('workout');
  toast(`Getauscht: ${exerciseName(newId)}`, { type: 'success' });
}

/* ---------- Sätze --------------------------------------------------------------- */
Inputs['set-field'] = (el) => {
  const { entry, set } = entryCtx(el);
  if (!set) return;
  set[el.dataset.field] = el.value;
  const bw = entry ? entryBwState(entry, S.draft && S.draft.date) : null;
  const bwBase = bw && bw.hasBodyKg ? bw.baseKg : null;
  if (set.completed && !cleanDraftSet(set, bwBase)) { set.completed = false; reconcileTimerAfterUncheck(); } // Haken ohne gültige Werte ergibt keinen Sinn
  touchDraft();
  renderWorkoutSoon();
};

Inputs['drop-field'] = (el) => {
  const { set, k } = entryCtx(el);
  if (!set || !set.drops || !set.drops[k]) return;
  set.drops[k][el.dataset.field] = el.value;
  touchDraft();
};

Actions['set-next'] = (el) => {
  const row = el.closest('.set-row');
  const next = row && row.querySelector('[data-field="reps"]');
  if (next) next.focus();
};
Actions['set-done'] = (el) => {
  const { set } = entryCtx(el);
  // Enter bzw. „Fertig“ auf der Tastatur: nur abhaken, wenn in der Zeile etwas eingetippt wurde. In einer
  // unberührten Zeile schließt die Taste nur die Tastatur – Vorwerte übernimmt allein der Haken-Knopf.
  const typed = set && (String(set.weight ?? '').trim() !== '' || String(set.reps ?? '').trim() !== '');
  if (set && !set.completed && typed) toggleSet(el);
  else blurActive();
};

function toggleSet(el) {
  const { i, j, entry, set } = entryCtx(el);
  if (!entry || !set) return;
  const d = S.draft;
  const workSetsOf = (ent) => ent.sets.filter((s) => s.type !== 'warmup');
  const wasAllDone = workSetsOf(entry).length > 0 && workSetsOf(entry).every((s) => s.completed);

  let checkedPr = null;
  let tapPoint = null;
  if (!set.completed) {
    const res = completeSet(entry, j);
    if (!res.ok) {
      haptic('warn');
      const row = el.closest('.set');
      const field = row && row.querySelector(`[data-field="${res.missing}"]`);
      if (row) { row.classList.remove('is-shaking'); void row.offsetWidth; row.classList.add('is-shaking'); }
      if (field) field.focus();
      const what = res.missing === 'weight' ? 'Last' : 'Wiederholungszahl';
      toast(res.invalid
        ? `Die ${what} ist keine lesbare Zahl – bitte korrigieren.`
        : (res.missing === 'weight' ? 'Bitte zuerst die Last eintragen.' : 'Bitte zuerst die Wiederholungen eintragen.'), { type: 'warn' });
      return;
    }
    if (!d.editingSessionId) set.doneAt = Date.now();
    if (!d.editingSessionId && !d.timerStartedAt && !(d.timerElapsed > 0) && !isRestView(d)) {
      d.timerStartedAt = Date.now();
      syncTimerInterval();
    }
    const bw = entryBwState(entry, d.date);
    const bwBase = bw.hasBodyKg ? bw.baseKg : null;
    // gefeiert wird nur, was heute noch kein anderer abgehakter Satz dieser Übung geschafft hat (egal in welcher Reihenfolge)
    checkedPr = detectSetPR({
      sessions: S.sessions,
      exerciseId: entry.exerciseId,
      machineId: entry.machineId,
      set: effectiveDraftSet(set, bwBase),
      ...draftPrScope(),
      earlierSets: draftSiblingSets(entry, true).map((x) => effectiveDraftSet(x, bwBase))
    });
    if (checkedPr && checkedPr.isPR) { const r = el.getBoundingClientRect(); tapPoint = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    haptic(checkedPr && checkedPr.isPR ? 'success' : 'tap');
  } else {
    uncompleteSet(set);
    reconcileTimerAfterUncheck(d);
  }
  if (!d.editingSessionId) {
    // Platz der Satzzeit festhalten, damit sie beim Verschieben von Übungen nicht weiterwandert
    const target = sinceSetEntry(d.entries);
    if (target) d.sinceEntryId = target.entryId; else delete d.sinceEntryId;
  }
  blurActive();

  const nowAllDone = workSetsOf(entry).length > 0 && workSetsOf(entry).every((s) => s.completed);
  const advance = !wasAllDone && nowAllDone && !d.editingSessionId;
  if (advance) { entry.collapsed = true; haptic('success'); }

  touchDraft();
  Persist.draftNow();
  renderView('workout');

  if (checkedPr && checkedPr.isPR) {
    const checkBtn = document.querySelector(`#entry-${CSS.escape(entry.entryId)} [data-set="${j}"] .set-check`);
    const unit = unitOf(entry.machineId, entry);
    triggerPrBurst(checkBtn, checkedPr.isWeightPR ? (unit === 'pin' ? 'STUFEN-PR!' : 'GEWICHTS-PR!') : (unit === 'pin' ? 'NEUER BESTWERT!' : 'NEUER e1RM-PR!'), tapPoint);
    toast(checkedPr.isWeightPR
      ? `Neuer PR bei ${exerciseName(entry.exerciseId, entry)}: ${fmtLoad(checkedPr.weight, unit)} (bisher ${fmtLoad(checkedPr.prevBestWeight, unit)})`
      : (unit === 'pin'
        ? `Neuer PR bei ${exerciseName(entry.exerciseId, entry)}: ${fmtLoad(checkedPr.weight, unit)} × ${checkedPr.reps}`
        : `Neuer PR bei ${exerciseName(entry.exerciseId, entry)}: ${fmtNum(checkedPr.e1rm, 1)} kg e1RM (bisher ${fmtNum(checkedPr.prevBestE1rm, 1)} kg)`), { type: 'success', duration: 3200 });
  }

  if (advance) {
    const next = d.entries[i + 1];
    setTimeout(() => {
      const target = next ? document.getElementById(`entry-${next.entryId}`) : $('.workout-actions');
      if (target) target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: next ? 'start' : 'center' });
    }, 160);
  }
}
Actions['set-toggle'] = toggleSet;

Actions['set-partials'] = (el) => {
  const { j, entry, set } = entryCtx(el);
  if (!entry || !set) return;
  const ghost = ghostSet(entry, j);
  const ghostP = ghost ? (Number(ghost.partials) || 0) : 0;
  // Erster Tipp auf die graue Vorschau übernimmt genau den Vorwert, danach wird hochgezählt
  if (set.partials === null || set.partials === undefined) set.partials = ghostP > 0 ? clamp(ghostP, 0, 5) : 1;
  else set.partials = (Number(set.partials) + 1) % 6;
  haptic();
  touchDraft();
  renderView('workout');
};

Actions['set-menu'] = async (el) => {
  const { j, entry, set } = entryCtx(el);
  if (!entry || !set) return;
  const d = S.draft;
  const choice = await actionSheet({
    title: `Satz ${j + 1}`,
    subtitle: 'Satztyp',
    actions: [
      { value: 'type:normal', label: 'Arbeitssatz', icon: 'dumbbell', selected: set.type === 'normal', hint: 'Zählt für Volumen, Wochenziel und 1RM' },
      { value: 'type:warmup', label: 'Aufwärmsatz', icon: 'bolt', selected: set.type === 'warmup', hint: 'Wird protokolliert, zählt aber nicht mit' },
      { value: 'type:dropset', label: 'Dropsatz', icon: 'arrow-down', selected: set.type === 'dropset', hint: 'Mit zusätzlichen Drop-Stufen' },
      { separator: true },
      { value: 'copy', label: 'Nach unten kopieren', icon: 'copy', hint: j + 1 < entry.sets.length ? 'Werte in den nächsten Satz übernehmen' : 'Als neuen Satz anhängen' },
      { value: 'remove', label: 'Satz entfernen', icon: 'trash', danger: true }
    ]
  });
  if (!choice) return;
  if (choice.startsWith('type:')) {
    set.type = choice.slice(5);
    if (set.type === 'dropset' && (!set.drops || !set.drops.length)) set.drops = [{ weight: '', reps: '' }];
    touchDraft();
    renderView('workout');
  } else if (choice === 'copy') {
    copySetDown(entry, j);
  } else if (choice === 'remove') {
    const removed = entry.sets.splice(j, 1)[0];
    reconcileTimerAfterUncheck(d);
    touchDraft();
    renderView('workout');
    toast('Satz entfernt', {
      action: { label: 'Rückgängig', run: () => { entry.sets.splice(Math.min(j, entry.sets.length), 0, removed); touchDraftOf(d); renderView('workout'); } }
    });
  }
};

function copySetDown(entry, j) {
  const cur = entry.sets[j];
  const ghost = ghostSet(entry, j);
  // Ist im aktuellen Satz nichts getippt, wird der graue Vorwert kopiert
  const weight = cur.weight !== '' ? cur.weight : (ghost ? numToInput(ghost.weight) : '');
  const reps = cur.reps !== '' ? cur.reps : (ghost ? numToInput(ghost.reps) : '');
  const partials = cur.partials !== null && cur.partials !== undefined ? cur.partials : (ghost ? (Number(ghost.partials) || 0) : null);
  const drops = cur.type === 'dropset' ? clone(cur.drops || []) : [];
  if (j + 1 < entry.sets.length) {
    const next = entry.sets[j + 1];
    Object.assign(next, { weight, reps, type: cur.type || 'normal', partials, completed: false });
    if (cur.type === 'dropset') next.drops = drops;
    reconcileTimerAfterUncheck();
  } else {
    entry.sets.push({ sid: uid('s'), weight, reps, type: cur.type || 'normal', partials, drops, completed: false });
  }
  touchDraft();
  renderView('workout');
  toast('Satz nach unten kopiert', { type: 'success' });
}

Actions['add-set'] = (el) => {
  const { entry } = entryCtx(el);
  if (!entry) return;
  const last = lastPerformance(entry.exerciseId, entry.machineId, S.draft.date, S.draft.editingSessionId || null);
  const prevWork = last ? last.sets.filter((s) => s.type !== 'warmup') : [];
  const workCount = entry.sets.filter((s) => s.type !== 'warmup').length;
  const ghost = prevWork[workCount] || null;
  entry.sets.push(newDraftSet(ghost ? ghost.type : 'normal', ghost && ghost.type === 'dropset' ? (ghost.drops || []).length : 0));
  haptic();
  touchDraft();
  renderView('workout');
};

Actions['drop-add'] = (el) => {
  const { set } = entryCtx(el);
  if (!set) return;
  if (!Array.isArray(set.drops)) set.drops = [];
  set.drops.push({ weight: '', reps: '' });
  touchDraft();
  renderView('workout');
};
Actions['drop-remove'] = (el) => {
  const { set, k } = entryCtx(el);
  if (!set || !Array.isArray(set.drops)) return;
  set.drops.splice(k, 1);
  touchDraft();
  renderView('workout');
};

/* ---------- Einheit: hinzufügen, abschließen, zurücksetzen ---------------------- */
Actions['add-exercise'] = async () => {
  const d = S.draft;
  const exId = await pickExercise({ title: 'Übung hinzufügen', allowCreate: true });
  if (!exId || !Idx.ex(exId) || S.draft !== d) return;
  const entry = newDraftEntry(exId, { targetSets: 2, date: d.date, excludeSessionId: d.editingSessionId || null });
  d.entries.push(entry);
  touchDraft();
  renderView('workout');
  requestAnimationFrame(() => {
    const card = document.getElementById(`entry-${entry.entryId}`);
    if (card) card.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  });
};

/**
 * Abschließen. Neu: Sätze, die ausgefüllt, aber nicht abgehakt sind, werden
 * nicht mehr stillschweigend mitgespeichert – die App fragt nach.
 */
/** Zu einer Zeile springen und das betroffene Feld markieren (z. B. unvollständige Zeile beim Abschließen). */
function focusSetField({ i, j, missing }) {
  const d = S.draft;
  const entry = d && d.entries[i];
  if (!entry) return;
  if (entry.collapsed) { entry.collapsed = false; renderView('workout'); }
  setTimeout(() => {
    const row = document.querySelector(`#entry-${CSS.escape(entry.entryId)} [data-set="${j}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
    row.classList.remove('is-shaking'); void row.offsetWidth; row.classList.add('is-shaking');
    const field = row.querySelector(`[data-field="${missing}"]`);
    if (field) field.focus({ preventScroll: true });
  }, 120);
}

async function finishFlow({ silentScroll = false } = {}) {
  const d = S.draft;
  if (!d) return false;
  blurActive();
  const counts = draftSetCounts(d);
  // Zeilen mit Eingaben, die so nicht speicherbar sind: mit grauem Vorwert ergänzbar oder wirklich unvollständig
  const pending = pendingRows(d);
  const blockers = pending.filter((p) => p.kind === 'incomplete');
  const ghostable = pending.filter((p) => p.kind === 'ghostable');
  const totalUnchecked = counts.totalUnchecked + ghostable.length;
  const valid = counts.totalChecked + totalUnchecked;
  const hasAnySavable = valid > 0;
  const split = splitById(d.splitId);
  const restDay = Boolean((split && split.isRest) || d.isRest);
  let mode = 'all';

  if (blockers.length) {
    const one = blockers.length === 1;
    const choice = await choiceDialog({
      title: `${plural(blockers.length, 'Zeile ist', 'Zeilen sind')} unvollständig`,
      iconName: 'alert',
      message: one
        ? 'In einer Zeile fehlt die Last oder die Wiederholungszahl – oder eine Zahl ist nicht lesbar. So kann sie nicht gespeichert werden.'
        : 'In diesen Zeilen fehlt die Last oder die Wiederholungszahl – oder eine Zahl ist nicht lesbar. So können sie nicht gespeichert werden.',
      options: [
        { value: 'back', label: 'Zurück und ergänzen', kind: 'primary' },
        { value: 'skip', label: one ? 'Ohne diese Zeile speichern' : 'Ohne diese Zeilen speichern', kind: 'soft' }
      ]
    });
    if (choice !== 'skip') {
      if (choice === 'back') focusSetField(blockers[0]);
      return false;
    }
  }

  if (d.date > todayIso()) {
    const ok = await confirmDialog({
      title: 'Datum liegt in der Zukunft',
      iconName: 'calendar',
      message: `Du trägst gerade für ${fmtDate(d.date, 'long')} ein. Trotzdem speichern?`,
      confirmLabel: 'Trotzdem speichern'
    });
    if (!ok) return false;
  }

  let skipKind = null;
  if (!hasAnySavable) {
    if (!restDay && !d.editingSessionId) {
      // Trainingstag ohne einen einzigen gültigen Satz: bewusst ausgelassen oder krank?
      const choice = await choiceDialog({
        title: 'Kein Training eingetragen',
        iconName: 'calendar',
        message: `Für ${fmtDate(d.date, 'day')} ist kein gültiger Satz eingetragen. Wie soll der Tag im Kalender stehen?`,
        options: [
          { value: 'skip', label: 'Skip – heute ausgelassen', kind: 'soft' },
          { value: 'sick', label: 'Krank', kind: 'soft' },
          { value: 'cancel', label: 'Abbrechen', kind: 'ghost' }
        ]
      });
      if (choice !== 'skip' && choice !== 'sick') return false;
      skipKind = choice;
    } else if (!restDay) {
      const ok = await confirmDialog({
        title: 'Tag ohne Sätze abhaken?',
        iconName: 'check-circle',
        message: `Es sind noch keine Sätze eingetragen. ${fmtDate(d.date, 'day')} wird dann ohne Training als erledigt markiert.`,
        confirmLabel: 'Trotzdem abhaken'
      });
      if (!ok) return false;
    }
  } else if (totalUnchecked > 0) {
    const allLabel = valid === 1 ? 'Diesen Satz speichern' : `Alle ${valid} Sätze speichern`;
    const options = counts.totalChecked > 0
      ? [
        { value: 'all', label: allLabel, kind: 'primary' },
        { value: 'checked', label: counts.totalChecked === 1 ? 'Nur den abgehakten Satz speichern' : `Nur die ${counts.totalChecked} abgehakten speichern`, kind: 'soft' },
        { value: 'cancel', label: 'Zurück zum Training', kind: 'ghost' }
      ]
      : [
        { value: 'all', label: allLabel, kind: 'primary' },
        { value: 'cancel', label: 'Zurück zum Training', kind: 'ghost' }
      ];
    const choice = await choiceDialog({
      title: counts.totalChecked > 0 ? `${plural(totalUnchecked, 'Satz ist', 'Sätze sind')} nicht abgehakt` : 'Kein Satz ist abgehakt',
      iconName: 'flag',
      message: counts.totalChecked > 0
        ? (totalUnchecked === 1
          ? 'Dieser Satz ist ausgefüllt, aber nicht als erledigt markiert. Soll er mitgespeichert werden?'
          : 'Diese Sätze sind ausgefüllt, aber nicht als erledigt markiert. Sollen sie mitgespeichert werden?')
        : (valid === 1
          ? 'Ein Satz ist ausgefüllt, aber nicht abgehakt. Trotzdem als erledigt speichern?'
          : `Es sind ${valid} Sätze ausgefüllt, aber keiner ist abgehakt. Wirklich alle als erledigt speichern?`),
      details: ghostable.length ? html`<p class="hint" style="margin:-8px 0 20px">Wo nur eine Angabe eingetragen ist, wird die andere mit dem grau angezeigten Vorwert ergänzt.</p>` : null,
      options
    });
    if (!choice || choice === 'cancel') return false;
    mode = choice;
  }
  // „Alle speichern“: fehlende Angabe wie beim Abhaken mit dem Vorwert ergänzen
  if (mode === 'all') for (const p of ghostable) completeSet(p.entry, p.j);

  const wasEdit = Boolean(d.editingSessionId);
  const rec = finishDraft(mode, skipKind);
  if (!rec) return false;
  requestPersistence();
  haptic('success');
  renderView('workout');
  if (!silentScroll) window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  syncTimerInterval();
  if (rec.skipKind) toast(SKIP_META[rec.skipKind].toast, { type: rec.skipKind === 'skip' ? 'warn' : 'success', duration: 5000 });
  else if (rec.isRestDay) toast(`${fmtDate(rec.date, 'day')} abgehakt`, { type: 'success' });
  else {
    const sum = sessionSummary(rec);
    const warmupCount = rec.entries.reduce((n, e) => n + e.sets.filter((s) => s.type === 'warmup' && Number(s.reps) > 0).length, 0);
    const setLabel = sum.sets > 0
      ? plural(sum.sets, 'Arbeitssatz', 'Arbeitssätze')
      : (warmupCount > 0 ? plural(warmupCount, 'Aufwärmsatz', 'Aufwärmsätze') : 'ohne Werte abgehakt');
    const durInfo = rec.duration > 0 ? ` · Trainingszeit: ${fmtDurationText(rec.duration)}` : '';
    toast(`${wasEdit ? 'Änderungen gespeichert' : 'Training abgeschlossen'} · ${setLabel}${durInfo}`, { type: 'success', duration: 7500 });
  }
  return true;
}
Actions['finish'] = () => finishFlow();

Actions['discard-edits'] = () => {
  const d = S.draft;
  const sess = d && d.editingSessionId ? S.sessions.find((s) => s.id === d.editingSessionId) : null;
  if (!sess) return;
  S.draft = draftFromSession(sess);
  Persist.draftNow();
  renderView('workout');
  toast('Änderungen verworfen');
};

Actions['reset-draft'] = async () => {
  const d = S.draft;
  if (!d || d.editingSessionId) return;
  const ok = await confirmDialog({
    title: 'Eingaben zurücksetzen?',
    iconName: 'undo',
    danger: true,
    message: `Alle Eingaben für ${fmtDate(d.date, 'day')} werden verworfen und der Tag wird neu aus dem Plan aufgebaut.`,
    confirmLabel: 'Zurücksetzen'
  });
  if (!ok) return;
  delete S.drafts[draftKey(d.date, d.splitId)];
  S.draft = buildDraftForSplit(d.splitId, d.date);
  Persist.draftNow();
  renderView('workout');
  toast('Eingaben zurückgesetzt');
};

function deleteSessionWithUndo(sessionId, after = null) {
  const sess = removeSession(sessionId);
  if (!sess) return;
  if (S.draft && S.draft.editingSessionId === sessionId) { openDay(sess.date); Persist.draftNow(); }
  renderView();
  if (after) after();
  toast(sess.skipKind ? 'Markierung entfernt' : sess.isRestDay ? 'Haken entfernt' : 'Einheit gelöscht', {
    action: {
      label: 'Rückgängig',
      run: () => {
        upsertSession(sess);
        if (S.draft && !S.draft.touched && !S.draft.editingSessionId && S.draft.date === sess.date) { openDay(sess.date); Persist.draftNow(); }
        renderView();
      }
    }
  });
}

Actions['rest-unlog'] = () => {
  const d = S.draft;
  if (d && d.editingSessionId) deleteSessionWithUndo(d.editingSessionId);
};

Actions['saved-menu'] = async () => {
  const d = S.draft;
  if (!d || !d.editingSessionId) return;
  const choice = await actionSheet({
    title: fmtDate(d.date, 'full'),
    subtitle: shortSplitName(d.splitName),
    actions: [
      { value: 'duration', label: d.duration > 0 ? `Trainingszeit ändern (${fmtDurationShort(d.duration)})` : 'Trainingszeit nachtragen', icon: 'history' },
      { value: 'another', label: 'Weitere Einheit an diesem Tag', icon: 'plus',
        hint: startedDraftFor(d.date, d.splitId) ? 'Öffnet den bereits angefangenen Entwurf für diesen Tag' : 'Legt einen zweiten, leeren Entwurf für denselben Tag an' },
      { value: 'delete', label: 'Diese Einheit löschen', icon: 'trash', danger: true }
    ]
  });
  if (choice === 'duration') {
    await editSavedDuration(d);
  } else if (choice === 'another') {
    if (!(await guardUnsaved())) return;
    const split = splitById(d.splitId) || splitForDate(d.date);
    const splitId = split ? split.id : '';
    const started = startedDraftFor(d.date, splitId);   // schon angefangen? Dann dort weitermachen statt überschreiben
    S.draft = started || buildDraftForSplit(splitId, d.date);
    Persist.draftNow();
    renderView('workout');
    window.scrollTo({ top: 0 });
    toast(started ? 'Angefangener Entwurf für diesen Tag geöffnet' : 'Neuer Entwurf für diesen Tag');
  } else if (choice === 'delete') {
    deleteSessionWithUndo(d.editingSessionId);
  }
};

/* ==========================================================================
   08 · STATISTIK
   Übersicht  = laufende Woche (Arbeitssätze je Muskelgruppe) + Monatskalender
   Fortschritt = Verlauf einer Übung je Gerät (vorher zwei sich überlappende
                 Ansichten „Zeitachse“ und „Maschinen“)
   ========================================================================== */

Views.stats = {
  header() {
    return {
      title: 'Statistik',
      subtitle: S.ui.statsTab === 'history' ? HistoryView.subtitle()
        : S.ui.statsTab === 'body' ? (Nutri.weights.length ? plural(Nutri.weights.length, 'Check-in', 'Check-ins') : '') : '',
      extra: segmented({
        act: 'stats-tab', value: S.ui.statsTab, label: 'Bereich der Statistik',
        options: [{ value: 'overview', label: 'Übersicht' }, { value: 'progress', label: 'Fortschritt' }, { value: 'body', label: 'Körper' }, { value: 'history', label: 'Verlauf' }]
      })
    };
  },
  render() {
    const host = $('#view-stats');
    if (S.ui.statsTab === 'history') {
      patch(host, historyMarkup());
    } else if (S.ui.statsTab === 'body') {
      patch(host, bodyMarkup());
    } else if (S.ui.statsTab === 'progress') {
      const pv = S.ui.prog.view === 'exercise' ? 'exercise' : 'week';
      if (pv === 'exercise') {
        const st = progressState();
        patch(host, html`${progressTopSwitch('exercise')}${progressMarkup(st)}`);
        drawProgressChart(st);
      } else {
        patch(host, html`${progressTopSwitch('week')}${weekReviewMarkup()}`);
      }
    } else {
      patch(host, overviewMarkup());
    }
  }
};

Actions['stats-tab'] = (el) => {
  if (S.ui.statsTab === el.dataset.v) return;
  S.ui.statsTab = el.dataset.v;
  haptic();
  renderView('stats');
  window.scrollTo(0, 0);
};

/* ---------- Übersicht ---------------------------------------------------------- */
function overviewMarkup() {
  const vol = weeklyVolume();
  const { calYear: year, calMonth: month } = S.ui;
  const cal = calendarMonth(year, month);
  const now = new Date();
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth();

  const meters = vol.rows.map((r) => {
    const pct = r.target > 0 ? clamp(r.count / r.target, 0, 1) : (r.count > 0 ? 1 : 0);
    const reached = r.target > 0 && r.count >= r.target;
    const countLabel = fmtNum(r.count, 1);
    return html`
      <button type="button" class="${cls('meter', r.count === 0 && 'is-empty')}" data-act="volume-targets" data-cat="${r.id}"
              aria-label="${r.name}: ${countLabel} von ${r.target} Arbeitssätzen${reached ? ', Wochenziel erreicht' : ''}. Tippen, um das Ziel zu ändern">
        <span class="meter-top">
          <span class="meter-name">${r.name}</span>
          <span class="meter-val num">${reached ? icon('check') : ''}${countLabel}<i>/${r.target}</i></span>
        </span>
        <span class="meter-track"><i style="transform:scaleX(${pct.toFixed(3)})"></i></span>
      </button>`;
  });

  const pads = Array.from({ length: cal.offset }, () => html`<span class="cal-pad" aria-hidden="true"></span>`);
  const cells = cal.cells.map((c) => {
    const stateText = { workout: `Training gespeichert${c.label ? `: ${c.label}` : ''}`, rest: 'Pausentag abgehakt', skip: 'geskippt', sick: 'krank', missed: 'offen', future: '', none: '' }[c.kind];
    // Trainingstage zeigen wie bisher, WAS trainiert wurde – als Kürzel unter der Zahl (voller Name im Tages-Blatt)
    const short = c.kind === 'workout' && c.label ? [...c.label].slice(0, 6).join('').trim() : '';
    return html`
      <button type="button" class="${cls('cal-day', `is-${c.kind}`, c.isToday && 'is-today')}" data-act="cal-day" data-date="${c.date}"
              aria-label="${fmtDate(c.date, 'full')}${c.isToday ? ', heute' : ''}${stateText ? ', ' + stateText : ''}">
        <span class="num">${c.day}</span>
        ${short
          ? html`<span class="cal-mark cal-label" aria-hidden="true">${short}</span>`
          : html`<span class="cal-mark">${c.kind === 'rest' ? icon('moon') : c.kind === 'skip' ? icon('skip') : c.kind === 'sick' ? icon('sick') : c.kind === 'missed' ? html`<i></i>` : ''}</span>`}
      </button>`;
  });

  const wkMusclesOpen = isFoldOpen('week-muscles');
  const activeCats = vol.rows.filter((r) => r.count > 0).length;

  return html`
    <section class="card" aria-labelledby="week-title">
      <div class="card-head">
        <div>
          <h2 class="card-title" id="week-title">Diese Woche</h2>
          <p class="card-sub num">KW ${vol.week} · ${fmtWeekRange(vol.monday)}</p>
        </div>
        <button type="button" class="pill-btn" data-act="volume-targets">${icon('target')}Ziele</button>
      </div>
      <div class="card-body">
        <div class="${cls('week-hero', !wkMusclesOpen && 'is-compact')}">
          <div class="week-ring">${raw(ringSvg(vol.totalTarget > 0 ? vol.total / vol.totalTarget : 0, 80, 9))}<span class="week-ring-text num">${vol.totalTarget > 0 ? Math.min(999, Math.round((vol.total / vol.totalTarget) * 100)) : 0}<small>%</small></span></div>
          <p class="week-total"><b class="num">${vol.total}</b><span>von ${vol.totalTarget} Arbeitssätzen</span></p>
        </div>
        <button type="button" class="fold-subrow" data-act="fold-card" data-fold="week-muscles" aria-expanded="${wkMusclesOpen ? 'true' : 'false'}" aria-controls="fold-week-muscles">
          <span class="fold-subrow-main">
            <span class="fold-subrow-title">Muskelgruppen</span>
            <span class="fold-subrow-sub">${wkMusclesOpen
              ? `${vol.rows.length} Bereiche · Antippen für Ziel`
              : `${activeCats} von ${vol.rows.length} trainiert${vol.other > 0 ? ` · +${vol.other} Sonstiges` : ''}`}</span>
          </span>
          ${icon('chevron-down', 'fold-chevron')}
        </button>
        ${wkMusclesOpen ? html`
          <div class="fold-subbody" id="fold-week-muscles">
            <div class="meters">${meters}</div>
            ${vol.other > 0 ? html`<p class="hint" style="margin-top:12px">Dazu ${plural(vol.other, 'Satz', 'Sätze')} in „Sonstiges“ (ohne Wochenziel).</p>` : ''}
          </div>` : ''}
      </div>
    </section>

    <section class="card" aria-labelledby="cal-title">
      <div class="card-head cal-head">
        <button type="button" class="icon-btn" data-act="cal-shift" data-dir="-1" aria-label="Vorheriger Monat">${icon('chevron-left')}</button>
        <h2 class="card-title cal-title" id="cal-title">${MONTHS[month]} ${year}</h2>
        <button type="button" class="icon-btn" data-act="cal-shift" data-dir="1" aria-label="Nächster Monat">${icon('chevron-right')}</button>
      </div>
      <div class="card-body">
        <div class="tiles tiles--rule cal-kpis">
          <div class="tile"><p class="tile-label">Erledigt</p><p class="tile-value">${cal.done}<small>${cal.done === 1 ? 'Tag' : 'Tage'}</small></p></div>
          <div class="tile"><p class="tile-label">Offen</p><p class="tile-value">${cal.missed}<small>${cal.missed === 1 ? 'Tag' : 'Tage'}</small></p></div>
          <div class="tile"><p class="tile-label">Quote</p><p class="tile-value">${cal.rate === null ? '–' : html`${cal.rate}<small>%</small>`}</p></div>
        </div>
        <div class="cal-wd" aria-hidden="true">${WEEKDAYS_SHORT.map((w) => html`<span>${w}</span>`)}</div>
        <div class="cal-grid">${pads}${cells}</div>
        <div class="cal-legend" aria-hidden="true">
          <span><i class="lg lg--workout"></i>Training</span>
          <span><i class="lg lg--rest">${icon('moon')}</i>Pausentag</span>
          <span><i class="lg lg--skip">${icon('skip')}</i>Skip</span>
          <span><i class="lg lg--sick">${icon('sick')}</i>Krank</span>
          <span><i class="lg lg--missed"></i>Offen</span>
        </div>
        ${cal.skipped || cal.sick ? html`<p class="hint cal-skipinfo num">${[cal.skipped ? plural(cal.skipped, 'Tag geskippt', 'Tage geskippt') : '', cal.sick ? `${plural(cal.sick, 'Tag', 'Tage')} krank (zählt nicht zur Quote)` : ''].filter(Boolean).join(' · ')}</p>` : ''}
        <div class="cal-info">${infoNote('cal', 'Tippe auf einen Tag, um ihn zu öffnen oder nachzutragen. Kranktage zählen nicht zur Quote.', 'So funktioniert der Kalender')}</div>
        ${isCurrentMonth ? '' : html`<button type="button" class="text-btn" data-act="cal-today">${icon('undo')}Zum aktuellen Monat</button>`}
      </div>
    </section>

    ${consistencySymmetryMarkup()}`;
}

function consistencySymmetryMarkup() {
  const today = todayIso();
  const cons = calcConsistencyTelemetry(S.sessions, S.machines, today, 12);
  const sym = calcMuscleSymmetry(S.sessions, S.exercises, today, 28);
  const open = isFoldOpen('stats-telem');
  const tonDelta = cons.tonnageDeltaPct !== null
    ? `${cons.tonnageDeltaPct > 0 ? '+' : ''}${cons.tonnageDeltaPct} % vs. Vorperiode`
    : 'Letzte 28 Tage';

  return html`
    <section class="card" aria-labelledby="telem-title">
      <div class="card-head fold-head">
        <button type="button" class="fold-btn" data-act="fold-card" data-fold="stats-telem" aria-expanded="${open ? 'true' : 'false'}" aria-controls="fold-stats-telem">
          <span class="fold-btn-text">
            <h2 class="card-title" id="telem-title">Konsistenz & Symmetrie</h2>
            <p class="card-sub">${open
              ? '12-Wochen-Verlauf & Muskelbalance'
              : `Streak: ${cons.currentStreakWeeks} Wo. · ${cons.workouts28} Einh. (28T) · ${sym.pushPullStatus}`}</p>
          </span>
          ${icon('chevron-down', 'fold-chevron')}
        </button>
        <button type="button" class="pill-btn pill-btn--accent" data-act="goto-heatmap">${icon('flame')}Heatmap</button>
      </div>
      ${open ? html`
        <div class="card-body telem-card" id="fold-stats-telem">
          <div class="telem-kpis num">
            <div class="telem-kpi">
              <p class="telem-kpi-lbl">Streak</p>
              <p class="telem-kpi-val"><span data-anim-num="${cons.currentStreakWeeks}">${cons.currentStreakWeeks}</span> Wo.</p>
              <p class="telem-kpi-sub">Best: ${cons.bestStreakWeeks} Wo.</p>
            </div>
            <div class="telem-kpi">
              <p class="telem-kpi-lbl">Einheiten 28T</p>
              <p class="telem-kpi-val" data-anim-num="${cons.workouts28}">${cons.workouts28}</p>
              <p class="telem-kpi-sub">Vorher: ${cons.prevWorkouts28}</p>
            </div>
            <div class="telem-kpi">
              <p class="telem-kpi-lbl">Tonnage 28T</p>
              <p class="telem-kpi-val">${cons.tonnage28Kg ? `${fmtNum(Math.round(cons.tonnage28Kg / 1000 * 10) / 10, 1)} t` : '–'}</p>
              <p class="telem-kpi-sub">${tonDelta}</p>
            </div>
          </div>

          <div class="streak-matrix" aria-label="Trainingshäufigkeit der letzten 12 Wochen">
            ${cons.weekGrid.map((w) => {
              const pct = w.workouts > 0 ? Math.max(18, Math.round((w.workouts / cons.maxWeekWorkouts) * 100)) : 0;
              return html`
                <div class="streak-col" title="${w.monday}: ${w.workouts} Einheiten">
                  <div class="streak-bar-wrap"><i class="${cls('streak-bar', !w.workouts && 'is-empty')}" style="height:${pct}%"></i></div>
                  <span class="streak-wk num">${w.label}</span>
                </div>`;
            })}
          </div>

          <div class="sym-rows">
            <div class="sym-row">
              <div class="sym-labels">
                <span>Push ${sym.push} · Pull ${sym.pull}</span>
                <em>${sym.pushPullStatus}</em>
              </div>
              <div class="sym-track" aria-hidden="true">
                <i class="sym-fill-a" style="width:${sym.pushShare}%"></i>
                <i class="sym-fill-b" style="width:${sym.pullShare}%"></i>
              </div>
            </div>
            <div class="sym-row">
              <div class="sym-labels">
                <span>Oberkörper ${sym.upper} · Unterkörper ${sym.lower}</span>
                <em>${sym.upperLowerStatus}</em>
              </div>
              <div class="sym-track" aria-hidden="true">
                <i class="sym-fill-a" style="width:${sym.upperShare}%"></i>
                <i class="sym-fill-b" style="width:${sym.lowerShare}%"></i>
              </div>
            </div>
          </div>
        </div>` : ''}
    </section>`;
}

Actions['info-note'] = (el) => {
  const id = el.dataset.id;
  if (S.ui.info.has(id)) S.ui.info.delete(id); else S.ui.info.add(id);
  haptic();
  renderView();
};

Actions['cal-shift'] = (el) => {
  let m = S.ui.calMonth + Number(el.dataset.dir);
  let y = S.ui.calYear;
  if (m < 0) { m = 11; y--; }
  if (m > 11) { m = 0; y++; }
  S.ui.calMonth = m;
  S.ui.calYear = y;
  renderView('stats');
};
Actions['cal-today'] = () => {
  const now = new Date();
  S.ui.calYear = now.getFullYear();
  S.ui.calMonth = now.getMonth();
  renderView('stats');
};

/* ---- Wochenziele ---- */
Actions['volume-targets'] = (el) => {
  const focusCat = el.dataset.cat || null;
  Sheets.open({
    title: 'Wochenziele',
    subtitle: 'Arbeitssätze pro Woche und Muskelgruppe',
    body: html`
      <div class="target-list">
        ${TARGET_CATEGORIES.map((c) => html`
          <div class="${cls('target-row', focusCat === c.id && 'is-focus')}">
            <span class="target-name">${c.name}</span>
            <div class="stepper stepper--compact" data-stepper data-min="0" data-max="60">
              <button type="button" class="stepper-btn" data-step="-1" aria-label="${c.name}: ein Satz weniger">${icon('minus')}</button>
              <input class="stepper-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" data-select-on-focus
                     data-cat="${c.id}" value="${getCategoryTarget(c.id)}" aria-label="${c.name}: Arbeitssätze pro Woche">
              <button type="button" class="stepper-btn" data-step="1" aria-label="${c.name}: ein Satz mehr">${icon('plus')}</button>
            </div>
          </div>`)}
      </div>`,
    footer: html`<button type="button" class="btn btn--primary btn--lg btn--block" data-save-targets>Ziele speichern</button>`,
    onMount(el2, handle) {
      const focusRow = el2.querySelector('.target-row.is-focus');
      if (focusRow) requestAnimationFrame(() => focusRow.scrollIntoView({ block: 'center' }));
      el2.addEventListener('click', (e) => {
        const step = e.target.closest('[data-step]');
        if (step) {
          const box = step.closest('[data-stepper]');
          const input = box.querySelector('input');
          input.value = String(clamp((parseInt(input.value, 10) || 0) + Number(step.dataset.step), 0, 60));
          haptic();
          return;
        }
        if (e.target.closest('[data-save-targets]')) {
          const next = { ...S.volumeTargets };
          el2.querySelectorAll('input[data-cat]').forEach((inp) => {
            const v = parseInt(inp.value, 10);
            next[inp.dataset.cat] = Number.isFinite(v) && v >= 0 ? clamp(v, 0, 60) : DEFAULT_VOLUME_TARGETS[inp.dataset.cat];
          });
          S.volumeTargets = next;
          Storage.bg(Storage.setMeta('volumeTargets', next));
          handle.close();
          renderView('stats');
          toast('Wochenziele gespeichert', { type: 'success' });
        }
      });
    }
  });
};

/* ---- Tages-Sheet aus dem Kalender ---- */
Actions['cal-day'] = (el) => openDaySheet(el.dataset.date);

function openDaySheet(date) {
  const logs = Idx.sessionsOn(date);
  const future = date > todayIso();
  const trainSplits = S.splits.filter((sp) => !sp.isRest && sp.items.length > 0);
  const rel = relativeDay(date);

  const handle = Sheets.open({
    title: fmtDate(date, 'full'),
    subtitle: [rel, String(parseIso(date).getFullYear())].filter(Boolean).join(' · '),
    body: html`
      ${logs.length ? html`
        <div class="sheet-section">
          <p class="overline">Eingetragen</p>
          <div class="day-sheet-logs">
            ${logs.map((l) => {
              const sum = sessionSummary(l);
              const workout = isWorkoutSession(l);
              return html`
                <div class="day-log">
                  <span class="${cls('row-icon', workout && 'row-icon--accent', l.skipKind && `row-icon--${l.skipKind}`)}">${icon(workout ? 'dumbbell' : l.skipKind ? SKIP_META[l.skipKind].iconName : 'moon')}</span>
                  <span class="day-log-main">
                    <b>${workout ? shortSplitName(l.splitName) : l.skipKind ? `${SKIP_META[l.skipKind].label} · ${shortSplitName(l.splitName)}` : (/(abgehakt)/i.test(l.splitName) ? shortSplitName(l.splitName) + ' · ohne Sätze' : 'Pausentag')}</b>
                    <span class="num">${workout ? [plural(sum.exercises, 'Übung', 'Übungen'), sum.sets ? plural(sum.sets, 'Arbeitssatz', 'Arbeitssätze') : 'ohne Werte abgehakt', l.duration ? fmtDurationShort(l.duration) : '', sessionKcalText(l)].filter(Boolean).join(' · ') : l.skipKind === 'skip' ? 'Training ausgelassen' : l.skipKind === 'sick' ? 'Krank – zählt nicht zur Quote' : 'Als erledigt abgehakt'}</span>
                  </span>
                  <button type="button" class="btn btn--sm btn--tonal" data-day-open="${l.id}">Öffnen</button>
                  <button type="button" class="icon-btn" data-day-delete="${l.id}" aria-label="Eintrag löschen">${icon('trash')}</button>
                </div>`;
            })}
          </div>
        </div>` : ''}

      ${!logs.length && !future ? html`
        <div class="sheet-section">
          <p class="overline">Nachtragen</p>
          <div class="pick-list">
            <button type="button" class="pick-item" data-day-rest>
              <span class="row-icon">${icon('moon')}</span>
              <span class="pick-main">Als Pausentag abhaken</span>
            </button>
            ${trainSplits.map((sp) => html`
              <button type="button" class="pick-item" data-day-quick="${sp.id}">
                <span class="row-icon row-icon--accent">${icon('bolt')}</span>
                <span class="pick-main">${sp.name}<small>Mit den letzten Werten abhaken</small></span>
              </button>`)}
          </div>
        </div>` : ''}

      ${!logs.length && future ? html`<p class="form-intro" style="margin-bottom:16px">Dieser Tag liegt in der Zukunft. Du kannst dir den geplanten Trainingstag ansehen.</p>` : ''}

      <div class="sheet-section">
        <button type="button" class="btn ${logs.length ? 'btn--soft' : 'btn--primary'} btn--lg btn--block" data-day-train>
          ${icon('dumbbell')}${future ? 'Geplanten Tag ansehen' : (logs.length ? 'Weitere Einheit eintragen' : 'Im Training eintragen')}
        </button>
      </div>`,
    onMount(el, h) {
      el.addEventListener('click', async (e) => {
        const open = e.target.closest('[data-day-open]');
        const del = e.target.closest('[data-day-delete]');
        const quick = e.target.closest('[data-day-quick]');
        if (open) {
          if (!(await guardUnsaved())) return;
          const sess = S.sessions.find((s) => s.id === open.dataset.dayOpen);
          h.close();
          if (sess) openSessionInWorkout(sess);
        } else if (del) {
          h.close();
          deleteSessionWithUndo(del.dataset.dayDelete);
        } else if (e.target.closest('[data-day-rest]')) {
          h.close();
          const { record } = logRestDay(date);
          afterCalendarLog(record, `${fmtDate(date, 'day')} als Pausentag abgehakt`);
        } else if (quick) {
          const { record, skipped, withoutValues } = quickLogSplit(date, quick.dataset.dayQuick);
          if (!record) {
            toast('Dieser Trainingstag enthält keine Übungen. Trage ihn im Training ein.', { type: 'warn' });
            return;
          }
          h.close();
          afterCalendarLog(record, withoutValues
            ? `${shortSplitName(record.splitName)} ohne Werte abgehakt – es gibt noch keine Vorwerte`
            : `${shortSplitName(record.splitName)} eingetragen${skipped ? ` · ${plural(skipped, 'Übung', 'Übungen')} ohne Vorwerte ausgelassen` : ''}`);
        } else if (e.target.closest('[data-day-train]')) {
          if (!(await guardUnsaved())) return;
          h.close();
          const hasLogs = Idx.sessionsOn(date).length > 0;
          if (hasLogs) {
            const split = splitForDate(date);
            const splitId = split ? split.id : '';
            S.draft = startedDraftFor(date, splitId) || buildDraftForSplit(splitId, date);   // angefangenen Entwurf nicht überschreiben
          } else {
            openDay(date);
          }
          Persist.draftNow();
          switchTab('workout');
        }
      });
    }
  });
  return handle;
}

/** Nach „Abhaken“ im Kalender: Ansicht auffrischen + Rückgängig anbieten. */
function afterCalendarLog(record, message) {
  if (S.draft && !S.draft.editingSessionId && !S.draft.touched && S.draft.date === record.date) { openDay(record.date); Persist.draftNow(); }
  haptic('success');
  renderView();
  toast(message, {
    type: 'success',
    action: {
      label: 'Rückgängig',
      run: () => {
        removeSession(record.id);
        if (S.draft && S.draft.editingSessionId === record.id) { openDay(record.date); Persist.draftNow(); }
        renderView();
      }
    }
  });
}

function openSessionInWorkout(sess) {
  S.draft = draftFromSession(sess);
  Persist.draftNow();
  switchTab('workout');
}

/* ---------- Fortschritt ---------------------------------------------------------- */
const PROGRESS_PAGE = 40;   // Einheiten je Seite in der Liste unter dem Diagramm
const METRICS = {
  e1rm: { label: 'Geschätztes 1RM', short: '1RM', digits: 1 },
  maxWeight: { label: 'Maximale Last', short: 'Max. Last', digits: 2 },
  volume: { label: 'Volumen', short: 'Volumen', digits: 0 }
};

function fmtMetric(metric, value, unit) {
  if (!Number.isFinite(value)) return '–';
  if (metric === 'volume') return unit === 'pin' ? fmtNum(value, 0) : `${fmtNum(value, 0)} kg`;
  const v = fmtNum(value, METRICS[metric].digits);
  return unit === 'pin' ? `Pin ${v}` : `${v} kg`;
}

function progressState() {
  const tracked = trackedExercises();
  const ui = S.ui.prog;
  if (!tracked.length) return { tracked };
  if (!ui.exerciseId || !tracked.some((e) => e.id === ui.exerciseId)) { ui.exerciseId = tracked[0].id; ui.filter = 'AUTO'; }
  if (!METRICS[ui.metric]) ui.metric = 'e1rm';

  const groups = progressionGroups(ui.exerciseId);
  const kg = groups.filter((g) => g.unit === 'kg');
  const pin = groups.filter((g) => g.unit === 'pin');

  // kg und Pin werden nie in einem Diagramm gemischt
  let filter = ui.filter;
  const valid = filter === 'ALL_KG' ? kg.length > 1 : filter === 'ALL_PIN' ? pin.length > 1 : groups.some((g) => g.machineId === filter);
  if (!valid) {
    const lastT = (list) => Math.max(0, ...list.flatMap((g) => g.points.map((p) => p.t)));
    const usePin = pin.length > 0 && (kg.length === 0 || lastT(pin) >= lastT(kg));
    const list = usePin ? pin : kg;
    filter = list.length > 1 ? (usePin ? 'ALL_PIN' : 'ALL_KG') : list[0].machineId;
    ui.filter = filter;
  }
  const shown = (filter === 'ALL_KG' ? kg : filter === 'ALL_PIN' ? pin : groups.filter((g) => g.machineId === filter)).slice(0, VIZ_COLORS.length);
  const unit = shown[0].unit;
  const metric = ui.metric;

  const todayT = isoTs(todayIso());
  const allPoints = shown.flatMap((g) => g.points);
  const earliest = Math.min(...allPoints.map((p) => p.t));
  const latest = Math.max(...allPoints.map((p) => p.t));
  const xMax = Math.max(todayT, latest);
  const xMin = ui.range === '1M' ? xMax - 30 * DAY_MS : ui.range === '1Y' ? xMax - 365 * DAY_MS : Math.min(earliest, xMax - 7 * DAY_MS);

  const series = shown.map((g) => {
    const inWindow = g.points.filter((p) => p.t >= xMin && p.t <= xMax);
    return {
      id: g.machineId, name: g.name, unit: g.unit, color: vizColor(g.slot), all: g.points, inWindow,
      points: inWindow.map((p) => ({ t: p.t, y: p[metric], date: p.date, tip: `Top-Satz ${fmtSetShort(p.topSet)}` }))
    };
  });
  return { tracked, groups, kg, pin, filter, shown, unit, metric, xMin, xMax, series, single: shown.length === 1 };
}

function deltaParts(first, last, metric) {
  const diff = last - first;
  if (!Number.isFinite(diff)) return null;
  const pct = first > 0 ? (diff / first) * 100 : null;
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '±';
  return {
    klass: diff > 0 ? 'is-up' : diff < 0 ? 'is-down' : '',
    abs: `${sign}${fmtNum(Math.abs(diff), METRICS[metric].digits)}`,
    pct: pct !== null ? `${sign}${fmtNum(Math.abs(pct), 1)} %` : ''
  };
}

function deltaMarkup(first, last, metric) {
  const d = deltaParts(first, last, metric);
  if (!d) return '';
  return html`<span class="${d.klass === 'is-up' ? 'delta-up' : d.klass === 'is-down' ? 'delta-down' : ''}">${d.abs}${d.pct ? ` (${d.pct})` : ''}</span>`;
}

function progressMarkup(st) {
  if (!st.tracked.length) {
    return html`<div class="card">${emptyState({
      iconName: 'chart',
      title: 'Noch kein Fortschritt zu sehen',
      text: 'Sobald du Einheiten mit Arbeitssätzen gespeichert hast, erscheint hier der Verlauf jeder Übung.'
    })}</div>`;
  }
  const ui = S.ui.prog;
  const { groups, kg, pin, filter, unit, metric, series, single } = st;
  const m = METRICS[metric];
  const unitText = metric === 'volume'
    ? (unit === 'pin' ? 'Pin-Stufe × Wdh.' : 'kg × Wdh.')
    : (unit === 'pin' ? 'in Pin-Stufen' : 'in kg');

  const chips = [
    kg.length > 1 && html`<button type="button" class="${cls('chip', filter === 'ALL_KG' && 'is-active')}" data-act="prog-filter" data-v="ALL_KG" aria-pressed="${filter === 'ALL_KG' ? 'true' : 'false'}">Alle kg-Geräte (${kg.length})</button>`,
    pin.length > 1 && html`<button type="button" class="${cls('chip', filter === 'ALL_PIN' && 'is-active')}" data-act="prog-filter" data-v="ALL_PIN" aria-pressed="${filter === 'ALL_PIN' ? 'true' : 'false'}">Alle Pin-Geräte (${pin.length})</button>`,
    ...groups.map((g) => html`
      <button type="button" class="${cls('chip', filter === g.machineId && 'is-active')}" data-act="prog-filter" data-v="${g.machineId}" aria-pressed="${filter === g.machineId ? 'true' : 'false'}">
        <span class="chip-dot" style="background:${vizColor(g.slot)}"></span>${g.name}<small class="muted">· ${unitLabel(g.unit)}</small>
      </button>`)
  ];

  // Kennzahlen nur für EIN Gerät – Werte verschiedener Geräte sind nicht vergleichbar
  let tiles = '';
  let bests = '';
  let note = '';
  if (single) {
    const s = series[0];
    const pts = s.points;
    const all = s.all;
    if (pts.length) {
      const first = pts[0].y;
      const last = pts[pts.length - 1].y;
      const dl = pts.length > 1 ? deltaParts(first, last, metric) : null;
      tiles = html`
        <div class="tiles tiles--rule">
          <div class="tile"><p class="tile-label">Start</p><p class="tile-value">${fmtMetric(metric, first, unit)}</p><p class="tile-note num">${fmtDate(pts[0].date, 'short')}</p></div>
          <div class="tile"><p class="tile-label">Aktuell</p><p class="tile-value">${fmtMetric(metric, last, unit)}</p><p class="tile-note num">${fmtDate(pts[pts.length - 1].date, 'short')}</p></div>
          <div class="tile"><p class="tile-label">Veränderung</p><p class="${cls('tile-value', dl && dl.klass)}">${dl ? dl.abs : '–'}</p><p class="tile-note num">${dl ? dl.pct : ''}</p></div>
        </div>`;
    }
    const bestsOpen = isFoldOpen('prog-bests');
    const bestWeight = Math.max(...all.map((p) => p.maxWeight));
    bests = html`
      <section class="card" aria-labelledby="best-title">
        <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="prog-bests" aria-expanded="${bestsOpen ? 'true' : 'false'}" aria-controls="fold-prog-bests">
          <span class="fold-btn-text">
            <h2 class="card-title" id="best-title">Bestwerte</h2>
            <p class="card-sub">${bestsOpen
              ? `Gesamter Zeitraum · ${s.name}`
              : `Max ${fmtMetric('maxWeight', bestWeight, unit)} · ${plural(all.length, 'Einheit', 'Einheiten')} · ${s.name}`}</p>
          </span>
          ${icon('chevron-down', 'fold-chevron')}
        </button>
        ${bestsOpen ? html`
          <div class="card-body" id="fold-prog-bests">
            <div class="tiles tiles--4">
              <div class="tile"><p class="tile-label">Bestes 1RM (geschätzt)</p><p class="tile-value">${fmtMetric('e1rm', Math.max(...all.map((p) => p.e1rm)), unit)}</p></div>
              <div class="tile"><p class="tile-label">Maximale Last</p><p class="tile-value">${fmtMetric('maxWeight', bestWeight, unit)}</p></div>
              <div class="tile"><p class="tile-label">Größtes Volumen</p><p class="tile-value">${fmtMetric('volume', Math.max(...all.map((p) => p.volume)), unit)}</p></div>
              <div class="tile"><p class="tile-label">Einheiten</p><p class="tile-value">${all.length}</p></div>
            </div>
          </div>` : ''}
      </section>`;
    const mach = Idx.mach(s.id);
    if (mach && mach.setupNote) note = html`<div class="notice">${icon('sliders')}<div class="notice-text"><b>Einstellung</b><span>${mach.setupNote}</span></div></div>`;
  }

  const legend = !single ? html`
    <div class="legend">
      ${series.map((s) => {
        const pts = s.points;
        return html`
          <div class="legend-row">
            <span class="legend-key" style="background:${s.color}"></span>
            <span class="legend-name">${s.name}</span>
            <span class="legend-val">${pts.length
              ? html`<b>${fmtMetric(metric, pts[pts.length - 1].y, unit)}</b> ${pts.length > 1 ? deltaMarkup(pts[0].y, pts[pts.length - 1].y, metric) : ''}`
              : 'keine Daten im Zeitraum'}</span>
          </div>`;
      })}
    </div>` : '';

  // Liste = Tabellen-Ansicht des Diagramms (alle Einheiten, unabhängig vom Zeitraum; seitenweise nachladbar)
  const totalRows = series.reduce((n, s) => n + s.all.length, 0);
  const listLimit = Math.max(PROGRESS_PAGE, Number(ui.listLimit) || 0);
  const rows = series
    .flatMap((s) => s.all.map((p) => ({ s, p })))
    .sort((a, b) => b.p.t - a.p.t)
    .slice(0, listLimit);
  const moreRows = totalRows - rows.length;

  return html`
    <div class="field">
      <label class="field-label" for="prog-ex">Übung</label>
      <div class="select-wrap">
        <select class="input" id="prog-ex" data-change="prog-exercise">
          ${st.tracked.map((e) => html`<option value="${e.id}" ${e.id === ui.exerciseId ? raw('selected') : ''}>${e.name} (${e.sessionCount}×)</option>`)}
        </select>
        ${icon('chevron-down', 'select-chevron')}
      </div>
    </div>

    <div class="chips" role="group" aria-label="Gerät auswählen">${chips}</div>

    ${segmented({ act: 'prog-metric', value: metric, label: 'Kennzahl', options: Object.entries(METRICS).map(([value, x]) => ({ value, label: x.short })) })}

    <section class="card chart-card" aria-labelledby="chart-title">
      <div class="card-head">
        <div>
          <h2 class="card-title" id="chart-title">${m.label}</h2>
          <p class="card-sub">${unitText}</p>
        </div>
        ${segmented({ act: 'prog-range', value: ui.range, label: 'Zeitraum', small: true, options: [{ value: '1M', label: '1 M' }, { value: '1Y', label: '1 J' }, { value: 'ALL', label: 'Alle' }] })}
      </div>
      <div class="card-body">
        <div class="chart" id="prog-chart" data-morph-skip></div>
        ${legend}
        ${metric === 'e1rm' ? html`<div class="chart-info">${infoNote('e1rm', 'Das geschätzte 1RM wird aus Last und Wiederholungen berechnet (Partials zählen halb). Es ist ein Vergleichswert, kein getestetes Maximum.', 'Wie wird das berechnet?')}</div>` : ''}
        ${metric === 'volume' ? html`<div class="chart-info">${infoNote('volume', 'Volumen = Last × Wiederholungen aller Arbeitssätze einer Einheit, inklusive Drop-Stufen.', 'Wie wird das berechnet?')}</div>` : ''}
      </div>
    </section>

    ${tiles}
    ${note}
    ${bests}

    ${(() => {
      const histOpen = isFoldOpen('prog-hist');
      const latestRow = rows[0];
      return html`
        <section class="card" aria-labelledby="hist-title">
          <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="prog-hist" aria-expanded="${histOpen ? 'true' : 'false'}" aria-controls="fold-prog-hist">
            <span class="fold-btn-text">
              <h2 class="card-title" id="hist-title">${single ? 'Verlauf an diesem Gerät' : 'Verlauf'}</h2>
              <p class="card-sub">${histOpen
                ? `${plural(totalRows, 'Einheit', 'Einheiten')}${moreRows > 0 ? ` · die letzten ${rows.length} werden angezeigt` : ''}`
                : `${plural(totalRows, 'Einheit', 'Einheiten')}${latestRow ? ` · zuletzt ${fmtDate(latestRow.p.date, 'short')}` : ''}`}</p>
            </span>
            ${icon('chevron-down', 'fold-chevron')}
          </button>
          ${histOpen ? html`
            <div class="card-body" id="fold-prog-hist" style="padding-top:4px">
              <div class="hist-rows">
                ${rows.map(({ s, p }) => html`
                  <div class="hist-row">
                    <div class="hist-row-top">
                      <span class="hist-row-date">${fmtDate(p.date, 'medium')}${!single ? html`<small class="muted" style="font-weight:500"> · ${s.name}</small>` : ''}</span>
                      <span class="hist-row-meta">1RM ${fmtMetric('e1rm', p.e1rm, s.unit)} · Vol. ${fmtMetric('volume', p.volume, s.unit)}</span>
                    </div>
                    <div class="pills">${p.sets.map((x) => setPill(x, s.unit))}</div>
                  </div>`)}
              </div>
              ${moreRows > 0 ? html`
                <button type="button" class="btn btn--soft btn--block hist-rows-more" data-act="prog-more">
                  Ältere Einheiten laden (${fmtNum(moreRows, 0)} weitere)
                </button>` : ''}
            </div>` : ''}
        </section>`;
    })()}`;
}

/** Ein Satz als kompakte Marke: „82,5 kg × 8 +1“ bzw. mit Basis + Zusatz bei Körpergewicht. */
function setPill(s, unit) {
  const tag = s.type === 'warmup' ? 'W' : s.type === 'dropset' ? 'D' : '';
  const hasBw = unit !== 'pin' && Number.isFinite(Number(s.bwBase)) && Number(s.bwBase) > 0 && Number.isFinite(Number(s.bwExtra));
  const load = hasBw
    ? html`${fmtNum(s.weight)} kg <small>(${fmtNum(s.bwBase, 1)} ${Number(s.bwExtra) < 0 ? `−${fmtNum(Math.abs(s.bwExtra), 2)}` : `+${fmtNum(s.bwExtra, 2)}`})</small>`
    : (unit === 'pin' ? `Pin ${fmtNum(s.weight)}` : `${fmtNum(s.weight)} kg`);
  const drops = s.type === 'dropset' && s.drops && s.drops.length
    ? html`<small>↓ ${s.drops.map((d) => `${fmtNum(d.weight)} × ${fmtNum(d.reps)}`).join(' ↓ ')}</small>` : '';
  return html`<span class="${cls('pill', `pill--${s.type}`)}">${tag ? html`<i>${tag}</i>` : ''}${load} × ${fmtNum(s.reps)}${Number(s.partials) > 0 ? html`<small>+${s.partials} P</small>` : ''}${drops}</span>`;
}

function drawProgressChart(st) {
  const host = $('#prog-chart');
  if (!host || !st.tracked.length) return;
  const { metric, unit } = st;
  renderLineChart(host, {
    series: st.series.map((s) => ({ id: s.id, name: s.name, color: s.color, points: s.points })),
    xMin: st.xMin,
    xMax: st.xMax,
    label: `${METRICS[metric].label} – ${exerciseName(S.ui.prog.exerciseId)}`,
    formatValue: (v) => fmtMetric(metric, v, unit),
    formatTick: (v) => fmtNum(v, v % 1 === 0 ? 0 : 1),
    emptyText: 'Keine Einheiten im gewählten Zeitraum. Wähle einen längeren Zeitraum.'
  });
}

Changes['prog-exercise'] = (el) => {
  S.ui.prog.exerciseId = el.value;
  S.ui.prog.filter = 'AUTO';
  S.ui.prog.listLimit = PROGRESS_PAGE;
  renderView('stats');
};
Actions['prog-filter'] = (el) => { S.ui.prog.filter = el.dataset.v; S.ui.prog.listLimit = PROGRESS_PAGE; haptic(); renderView('stats'); };
Actions['prog-more'] = () => { S.ui.prog.listLimit = Math.max(PROGRESS_PAGE, Number(S.ui.prog.listLimit) || 0) + PROGRESS_PAGE; renderView('stats'); };
Actions['prog-metric'] = (el) => { S.ui.prog.metric = el.dataset.v; haptic(); renderView('stats'); };
Actions['prog-range'] = (el) => { S.ui.prog.range = el.dataset.v; haptic(); renderView('stats'); };

/* ---------- Wochenstand (Wochenvergleich ohne e1RM) -------------------------- */
function progressTopSwitch(active) {
  return html`
    <div class="wr-top-switch">
      ${segmented({
        act: 'prog-view',
        value: active,
        label: 'Darstellung im Fortschritt',
        options: [
          { value: 'week', label: 'Wochenstand' },
          { value: 'exercise', label: 'Übungen' }
        ]
      })}
    </div>`;
}

function fmtSigned(n, digits = 0, suffix = '') {
  const num = Number(n) || 0;
  const sign = num > 0 ? '+' : num < 0 ? '−' : '±';
  return `${sign}${fmtNum(Math.abs(num), digits)}${suffix}`;
}

function fmtVolValue(v, unit) {
  return unit === 'pin' ? `${fmtNum(v, 0)} Vol.` : `${fmtNum(v, 0)} kg`;
}

function wrPlanIcon(status) {
  switch (status) {
    case 'done': return icon('check');
    case 'catchup': return icon('refresh');
    case 'sick': return icon('sick');
    case 'skip': return icon('skip');
    case 'missed': return icon('alert');
    case 'extra': return icon('plus');
    default: return icon('calendar');
  }
}

function weekReviewMarkup() {
  const ui = S.ui.prog;
  const review = computeWeekReview({
    sessions: S.sessions,
    exercises: S.exercises,
    machines: S.machines,
    splits: S.splits,
    volumeTargets: S.volumeTargets,
    today: todayIso(),
    weekMonday: ui.weekMonday,
    compareMode: ui.compareMode,
    compareMonday: ui.compareMonday
  });

  if (review.compareMode === 'week' && !ui.compareMonday && review.compareMonday) {
    ui.compareMonday = review.compareMonday;
  }

  const weekOptions = review.availableWeeks.slice();
  if (!weekOptions.some((w) => w.monday === review.targetMonday)) {
    weekOptions.push({
      monday: review.targetMonday,
      sunday: review.targetSunday,
      week: review.targetWeek,
      year: review.targetYear,
      range: review.targetRange,
      workouts: review.totals.workouts,
      isCurrent: review.isCurrentWeek
    });
    weekOptions.sort((a, b) => b.monday.localeCompare(a.monday));
  }
  const multiYear = new Set(weekOptions.map((w) => w.year)).size > 1;
  const compareOptions = review.availableWeeks.filter((w) => w.workouts > 0 && w.monday !== review.targetMonday);
  const cmpMultiYear = new Set(compareOptions.map((w) => w.year)).size > 1;

  const controlsCard = html`
    <section class="card wr-ctrl" aria-label="Woche und Vergleich auswählen">
      <div class="wr-ctrl-row">
        <button type="button" class="icon-btn icon-btn--soft" data-act="wr-shift" data-dir="-1" aria-label="Vorherige Woche">${icon('chevron-left')}</button>
        <div class="select-wrap wr-week-select-wrap">
          <select class="input wr-select" id="wr-week" data-change="wr-week" aria-label="Woche auswählen">
            ${weekOptions.map((w) => html`
              <option value="${w.monday}" ${w.monday === review.targetMonday ? raw('selected') : ''}>
                KW ${w.week}${multiYear ? `/${String(w.year).slice(-2)}` : ''} · ${w.range}${w.isCurrent ? ' · Aktuell' : ''}
              </option>`)}
          </select>
          ${icon('chevron-down', 'select-chevron')}
        </div>
        <button type="button" class="icon-btn icon-btn--soft" data-act="wr-shift" data-dir="1" aria-label="Nächste Woche" ${review.isCurrentWeek ? raw('disabled') : ''}>${icon('chevron-right')}</button>
      </div>

      ${!review.isCurrentWeek ? html`
        <div class="wr-ctrl-today">
          <button type="button" class="pill-btn pill-btn--accent" data-act="wr-today">${icon('undo')}Zur aktuellen Woche</button>
        </div>` : ''}

      <div class="wr-ctrl-mode">
        ${segmented({
          act: 'wr-mode',
          value: review.compareMode,
          small: true,
          label: 'Vergleichen mit',
          options: [
            { value: 'prev', label: 'Vorwoche' },
            { value: 'avg4', label: 'Ø 4 Wo.' },
            { value: 'week', label: 'KW wählen' }
          ]
        })}
      </div>

      ${review.compareMode === 'week' ? html`
        <div class="wr-cmp-pick">
          <label class="wr-cmp-lbl" for="wr-compare-week">Vergleich</label>
          ${compareOptions.length ? html`
            <div class="select-wrap wr-cmp-select-wrap">
              <select class="input wr-select" id="wr-compare-week" data-change="wr-compare-week" aria-label="Vergleichswoche auswählen">
                ${compareOptions.map((w) => html`
                  <option value="${w.monday}" ${w.monday === review.compareMonday ? raw('selected') : ''}>
                    KW ${w.week}${cmpMultiYear ? `/${String(w.year).slice(-2)}` : ''} · ${w.range} (${plural(w.workouts, 'Einh.', 'Einh.')})
                  </option>`)}
              </select>
              ${icon('chevron-down', 'select-chevron')}
            </div>` : html`<span class="wr-cmp-empty">Noch keine weitere Trainingswoche vorhanden</span>`}
        </div>` : ''}
    </section>`;

  const planOpen = isFoldOpen('wr-plan');
  const planSummary = review.plan.plannedCount > 0
    ? `${review.plan.doneCount} von ${review.plan.plannedCount} Einheiten`
    : plural(review.totals.workouts, 'Einheit', 'Einheiten');
  const planBadge = review.plan.catchupItems.length
    ? html`<span class="badge badge--accent">${icon('refresh')}${review.plan.catchupItems.some((c) => /nachgeholt/.test(c.note)) ? 'Nachgeholt' : 'Verschoben'}</span>`
    : '';
  const planCard = review.plan.items.length ? html`
    <section class="card wr-plan-card" aria-labelledby="wr-plan-title">
      <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="wr-plan" aria-expanded="${planOpen ? 'true' : 'false'}" aria-controls="fold-wr-plan">
        <span class="fold-btn-text">
          <h2 class="card-title" id="wr-plan-title">Wochenplan</h2>
          <p class="card-sub">${planSummary}${!planOpen && review.plan.catchupItems.length ? ` · ${review.plan.catchupItems.length} angepasst` : ''}</p>
        </span>
        <span class="fold-toggle-end">
          ${planBadge}
          ${icon('chevron-down', 'fold-chevron')}
        </span>
      </button>
      ${planOpen ? html`
        <div class="card-body" id="fold-wr-plan">
          <div class="wr-plan-list">
            ${review.plan.items.map((p) => html`
              <div class="${cls('wr-plan-item', `is-${p.status}`)}">
                <span class="wr-plan-ico" aria-hidden="true">${wrPlanIcon(p.status)}</span>
                <span class="wr-plan-text">
                  <b>${p.name}</b>
                  <span class="wr-plan-note">${p.note}</span>
                </span>
              </div>`)}
          </div>
          ${review.plan.catchupItems.length ? html`
            <p class="wr-plan-hint">
              ${review.plan.catchupItems.map((c) => `„${c.name}“ (${c.note})`).join(' · ')} – zählt normal im Vergleich.
            </p>` : ''}
        </div>` : ''}
    </section>` : '';

  const t = review.totals;
  if (!t.workouts) {
    return html`
      ${controlsCard}
      <div class="card">
        ${emptyState({
          iconName: 'chart',
          title: `Keine Einheiten in KW ${review.targetWeek}`,
          text: review.isCurrentWeek
            ? 'Sobald du diese Woche trainiert hast, siehst du hier deinen aktiven Vergleich bei Gewicht, Wiederholungen und Volumen.'
            : 'In dieser Kalenderwoche wurden keine Trainingseinheiten gespeichert.'
        })}
      </div>
      ${planCard}`;
  }

  // Hero-Karte: Volumen-KPI & Sätze-KPI
  let volVal = `${fmtNum(t.totalWeekKg, 0)} kg`;
  let volSub = 'Gesamtvolumen dieser Woche';
  let volCls = '';
  if (t.comparedCount > 0 && (t.compKgCur > 0 || t.compKgBase > 0)) {
    volVal = fmtSigned(t.compKgDelta, 0, ' kg');
    volCls = t.compKgDelta > 0 ? 'delta-up' : t.compKgDelta < 0 ? 'delta-down' : '';
    const pctStr = t.compKgPct !== null ? `${fmtSigned(t.compKgPct, 1, ' %')} · ` : '';
    volSub = `${pctStr}${fmtNum(t.compKgCur, 0)} vs. ${fmtNum(t.compKgBase, 0)} kg`;
  } else if (t.comparedCount > 0 && (t.compPinCur > 0 || t.compPinBase > 0)) {
    volVal = t.compPinPct !== null ? fmtSigned(t.compPinPct, 1, ' %') : '±0 %';
    volCls = t.compPinDelta > 0 ? 'delta-up' : t.compPinDelta < 0 ? 'delta-down' : '';
    volSub = `Pin-Volumen · ${fmtNum(t.compPinCur, 0)} vs. ${fmtNum(t.compPinBase, 0)}`;
  }

  const setsSub = t.comparedCount > 0
    ? [
        t.compSetsDelta === 0 ? 'Gleiche Satzzahl' : `${fmtSigned(t.compSetsDelta, 1)} Sätze vs. Vergl.`,
        t.heavierCount > 0 ? `${t.heavierCount}× schwerer` : ''
      ].filter(Boolean).join(' · ')
    : `${plural(t.workouts, 'Einheit', 'Einheiten')}${t.weightPrCount > 0 ? ` · ${t.weightPrCount}× Bestlast` : ''}`;

  const upPct = t.comparedCount > 0 ? (t.upCount / t.comparedCount) * 100 : 0;
  const samePct = t.comparedCount > 0 ? (t.sameCount / t.comparedCount) * 100 : 0;
  const downPct = t.comparedCount > 0 ? Math.max(0, 100 - upPct - samePct) : 0;

  const heroCard = html`
    <section class="card wr-hero" aria-labelledby="wr-hero-title">
      <div class="wr-hero-top">
        <span class="wr-week-pill num">KW ${review.targetWeek} · ${review.targetRange}</span>
        <span class="wr-vs-pill">vs. ${review.compareLabel}</span>
      </div>
      <h2 class="wr-verdict" id="wr-hero-title">${review.headline}</h2>
      <p class="wr-sub">${review.subline}</p>

      ${t.comparedCount > 0 ? html`
        <div class="wr-ratio-wrap">
          <div class="wr-ratio" role="img" aria-label="${t.upCount} stärker, ${t.sameCount} stabil, ${t.downCount} schwächer">
            ${upPct > 0 ? html`<i class="wr-ratio-seg is-up" style="width:${upPct.toFixed(2)}%"></i>` : ''}
            ${samePct > 0 ? html`<i class="wr-ratio-seg is-same" style="width:${samePct.toFixed(2)}%"></i>` : ''}
            ${downPct > 0 ? html`<i class="wr-ratio-seg is-down" style="width:${downPct.toFixed(2)}%"></i>` : ''}
          </div>
          <div class="wr-legend num">
            <span class="wr-leg"><i class="is-up"></i>${t.upCount} stärker</span>
            <span class="wr-leg"><i class="is-same"></i>${t.sameCount} stabil</span>
            <span class="wr-leg"><i class="is-down"></i>${t.downCount} schwächer</span>
            ${t.newCount > 0 ? html`<span class="wr-leg-muted">· ${t.newCount} neu</span>` : ''}
            ${t.noBaselineCount > 0 ? html`<span class="wr-leg-muted">· ${t.noBaselineCount} ohne Vergl.</span>` : ''}
          </div>
        </div>` : ''}

      <div class="wr-kpis num">
        <div class="wr-kpi">
          <p class="wr-kpi-lbl">${t.comparedCount > 0 ? 'Volumen (vergleichbar)' : 'Wochen-Volumen'}</p>
          <p class="${cls('wr-kpi-val', volCls)}">${volVal}</p>
          <p class="wr-kpi-sub">${volSub}</p>
        </div>
        <div class="wr-kpi">
          <p class="wr-kpi-lbl">Arbeitssätze</p>
          <p class="wr-kpi-val">${t.totalWeekSets}<small> Sätze</small></p>
          <p class="wr-kpi-sub">${setsSub}</p>
        </div>
      </div>
    </section>`;

  const musclesOpen = isFoldOpen('wr-muscles');
  const topMuscle = review.muscleRows.length
    ? review.muscleRows.reduce((best, r) => (r.curSets > best.curSets ? r : best), review.muscleRows[0])
    : null;
  const musclesCard = review.muscleRows.length ? html`
    <section class="card wr-muscles-card" aria-labelledby="wr-muscles-title">
      <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="wr-muscles" aria-expanded="${musclesOpen ? 'true' : 'false'}" aria-controls="fold-wr-muscles">
        <span class="fold-btn-text">
          <h2 class="card-title" id="wr-muscles-title">Volumen nach Muskelgruppe</h2>
          <p class="card-sub">${musclesOpen
            ? `Arbeitssätze · vs. ${review.compareLabel}`
            : `${plural(review.muscleRows.length, 'Muskelgruppe', 'Muskelgruppen')}${topMuscle && topMuscle.curSets > 0 ? ` · Top: ${topMuscle.name} (${fmtNum(topMuscle.curSets, 1)} S.)` : ''}`}</p>
        </span>
        ${icon('chevron-down', 'fold-chevron')}
      </button>
      ${musclesOpen ? html`
        <div class="card-body" id="fold-wr-muscles">
          <div class="wr-mrows">
            ${review.muscleRows.map((r) => {
              const curPct = clamp((r.curSets / review.maxMuscleSets) * 100, 0, 100);
              const basePct = clamp((r.baseSets / review.maxMuscleSets) * 100, 0, 100);
              const deltaText = r.delta === 0 ? '±0' : fmtSigned(r.delta, 1);
              return html`
                <div class="wr-mrow">
                  <div class="wr-mhead">
                    <span class="wr-mname-wrap">
                      <span class="wr-mname">${r.name}</span>
                      ${r.pending ? html`<span class="wr-mpend">Einheit offen</span>` : ''}
                    </span>
                    <span class="wr-mvals num">
                      <b>${fmtNum(r.curSets, 1)}</b>
                      <span class="wr-mbase">vs. ${fmtNum(r.baseSets, 1)}</span>
                      <em class="${cls('wr-mdelta', r.delta > 0 && 'is-up', r.delta < 0 && !r.pending && 'is-down')}">${deltaText}</em>
                    </span>
                  </div>
                  <div class="wr-mtrack" aria-hidden="true">
                    ${curPct > 0 ? html`<i class="wr-mfill" style="width:${curPct.toFixed(1)}%"></i>` : ''}
                    ${r.baseSets > 0 ? html`<i class="wr-mtick" style="left:${basePct.toFixed(1)}%"></i>` : ''}
                  </div>
                </div>`;
            })}
          </div>
          <div class="wr-mlegend">
            <span><i class="wr-mleg-bar"></i>KW ${review.targetWeek}</span>
            <span><i class="wr-mleg-tick"></i>${review.compareLabel}</span>
          </div>
        </div>` : ''}
    </section>` : '';

  const exFilter = ui.exFilter || 'all';
  const totalExercises = review.sessionGroups.reduce((n, g) => n + g.items.length, 0);
  const filteredGroups = review.sessionGroups
    .map((g) => ({
      ...g,
      items: exFilter === 'all' ? g.items : g.items.filter((it) => it.status === exFilter)
    }))
    .filter((g) => g.items.length > 0);

  const filterChips = [
    { v: 'all', label: `Alle (${totalExercises})` },
    { v: 'up', label: `↑ Stärker (${t.upCount})` },
    { v: 'down', label: `↓ Schwächer (${t.downCount})` },
    { v: 'same', label: `= Stabil (${t.sameCount})` }
  ];

  const exOpen = isFoldOpen('wr-exercises');
  const exCard = html`
    <section class="card wr-ex-card" aria-labelledby="wr-ex-title">
      <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="wr-exercises" aria-expanded="${exOpen ? 'true' : 'false'}" aria-controls="fold-wr-exercises">
        <span class="fold-btn-text">
          <h2 class="card-title" id="wr-ex-title">Übungen im Vergleich</h2>
          <p class="card-sub">${exOpen
            ? `${plural(totalExercises, 'Übung', 'Übungen')} in KW ${review.targetWeek}`
            : `${plural(totalExercises, 'Übung', 'Übungen')} · ${t.upCount}↑ ${t.sameCount}= ${t.downCount}↓`}</p>
        </span>
        ${icon('chevron-down', 'fold-chevron')}
      </button>
      ${exOpen ? html`
        <div class="card-body wr-ex-card-body" id="fold-wr-exercises">
          <div class="chips wr-filters" role="group" aria-label="Übungen filtern">
            ${filterChips.map((f) => html`
              <button type="button" class="${cls('chip', exFilter === f.v && 'is-active')}" data-act="wr-filter" data-v="${f.v}"
                      aria-pressed="${exFilter === f.v ? 'true' : 'false'}">${f.label}</button>`)}
          </div>

          ${filteredGroups.length ? filteredGroups.map((g) => {
            const grpClosed = ui.grpClosed.has(g.sessionId);
            return html`
              <div class="${cls('wr-grp', grpClosed && 'is-closed')}" data-key="grp-${g.sessionId}">
                <button type="button" class="wr-grp-head" data-act="wr-grp-toggle" data-grp="${g.sessionId}" aria-expanded="${grpClosed ? 'false' : 'true'}">
                  <span class="wr-grp-info">
                    <span class="wr-grp-title">${g.splitName}</span>
                    <span class="wr-grp-date num">${g.wdLabel} · ${fmtDate(g.date, 'short')}${g.catchupLabel ? ` · ${g.catchupLabel}` : ''}</span>
                  </span>
                  ${icon('chevron-down', 'wr-grp-chevron')}
                </button>
                ${grpClosed ? '' : html`
                  <div class="wr-ex-list">
                    ${g.items.map((it) => {
                      const open = ui.exOpen.has(it.key);
                      const subText = it.base
                        ? `${it.base.topLabel} → ${it.cur.topLabel}${it.baseSource.isFallback ? ` · vs. ${it.baseSource.sourceLabel}` : ''}`
                        : `${it.cur.topLabel} · ${plural(it.cur.setCount, 'Satz', 'Sätze')}`;
                      return html`
                        <div class="${cls('wr-ex', open && 'is-open')}" data-key="${it.key}">
                          <button type="button" class="wr-ex-head" data-act="wr-toggle" data-wr-key="${it.key}" aria-expanded="${open ? 'true' : 'false'}">
                            <span class="wr-ex-main">
                              <span class="wr-ex-title-row">
                                <span class="wr-ex-name">${it.exerciseName}</span>
                                ${it.isWeightPR ? html`<span class="pr-badge">${icon('trophy')}Bestlast</span>` : ''}
                              </span>
                              <span class="wr-ex-sub num">${subText}</span>
                            </span>
                            <span class="wr-ex-end">
                              <span class="${cls('wr-badge num', `is-${it.status}`)}">
                                ${it.status === 'up' ? icon('arrow-up') : it.status === 'down' ? icon('arrow-down') : ''}${it.badge}
                              </span>
                              ${icon('chevron-down', 'wr-chevron')}
                            </span>
                          </button>
                          <div class="wr-ex-body-wrap" ${open ? '' : raw('inert')}>
                            <div class="wr-ex-body">
                              <p class="wr-ex-mach">${it.machineName} · ${unitLabel(it.unit)}</p>
                              <div class="wr-ex-block">
                                <span class="wr-ex-lbl">KW ${review.targetWeek} (${fmtVolValue(it.cur.totalVolume, it.unit)})</span>
                                <div class="pills">${it.cur.sets.map((s) => setPill(s, it.unit))}</div>
                              </div>
                              ${it.base ? html`
                                <div class="wr-ex-block">
                                  <span class="wr-ex-lbl">Vergleich: ${it.baseSource.sourceLabel}${it.baseSource.sourceDate ? ` (${fmtDate(it.baseSource.sourceDate, 'short')})` : ''} · ${fmtVolValue(it.base.totalVolume, it.unit)}</span>
                                  ${it.base.sets.length
                                    ? html`<div class="pills">${it.base.sets.map((s) => setPill(s, it.unit))}</div>`
                                    : html`<p class="wr-ex-avg num">Schnitt über ${it.baseSource.sampleWeeks} aktive Wochen: Ø ${fmtNum(it.base.setCount, 1)} Sätze · Ø ${fmtNum(it.base.totalEffReps, 1)} Wdh. gesamt</p>`}
                                </div>
                                ${it.cmp ? html`
                                  <p class="wr-ex-voldelta num">
                                    Volumen-Unterschied:
                                    <b class="${it.cmp.volDiff > 0 ? 'delta-up' : it.cmp.volDiff < 0 ? 'delta-down' : ''}">
                                      ${fmtSigned(it.cmp.volDiff, 0, it.unit === 'pin' ? '' : ' kg')} (${fmtSigned(it.cmp.volPct, 1, ' %')})
                                    </b>
                                  </p>` : ''}` : ''}
                              <button type="button" class="text-btn wr-ex-link" data-act="wr-open-ex" data-ex="${it.exerciseId}" data-mach="${it.machineId}">
                                ${icon('chart')}Übungsverlauf öffnen
                              </button>
                            </div>
                          </div>
                        </div>`;
                    })}
                  </div>`}
              </div>`;
          }) : html`<p class="hint" style="padding:12px 0">Keine Übungen in diesem Filter.</p>`}

          <div class="wr-info">${infoNote('wr-logic', 'Jede Übung wird an demselben Gerät anhand von echtem Gewicht, Wiederholungen (inkl. Partials) und Volumen verglichen. Nachgeholte Einheiten werden automatisch ihrem geplanten Split zugeordnet.', 'So vergleicht der Wochenstand')}</div>
        </div>` : ''}
    </section>`;

  return html`${controlsCard}${heroCard}${planCard}${musclesCard}${exCard}`;
}

Actions['prog-view'] = (el) => {
  const v = el.dataset.v === 'exercise' ? 'exercise' : 'week';
  if (S.ui.prog.view === v) return;
  S.ui.prog.view = v;
  haptic();
  renderView('stats');
};
Actions['wr-shift'] = (el) => {
  const dir = Number(el.dataset.dir) || 0;
  const curMon = mondayOf(todayIso());
  const base = S.ui.prog.weekMonday || curMon;
  const next = addDays(base, 7 * dir);
  if (next > curMon) return;
  S.ui.prog.weekMonday = next === curMon ? null : next;
  S.ui.prog.exOpen.clear();
  S.ui.prog.grpClosed.clear();
  haptic();
  renderView('stats');
};
Actions['wr-today'] = () => {
  S.ui.prog.weekMonday = null;
  S.ui.prog.exOpen.clear();
  S.ui.prog.grpClosed.clear();
  haptic();
  renderView('stats');
};
Changes['wr-week'] = (el) => {
  const curMon = mondayOf(todayIso());
  S.ui.prog.weekMonday = el.value === curMon ? null : el.value;
  S.ui.prog.exOpen.clear();
  S.ui.prog.grpClosed.clear();
  renderView('stats');
};
Actions['wr-mode'] = (el) => {
  const v = el.dataset.v;
  if (!['prev', 'avg4', 'week'].includes(v) || S.ui.prog.compareMode === v) return;
  S.ui.prog.compareMode = v;
  haptic();
  renderView('stats');
};
Changes['wr-compare-week'] = (el) => {
  S.ui.prog.compareMonday = el.value || null;
  renderView('stats');
};
Actions['wr-filter'] = (el) => {
  S.ui.prog.exFilter = el.dataset.v || 'all';
  haptic();
  renderView('stats');
};
Actions['wr-toggle'] = (el) => {
  const key = el.dataset.wrKey;
  if (!key) return;
  if (S.ui.prog.exOpen.has(key)) S.ui.prog.exOpen.delete(key);
  else S.ui.prog.exOpen.add(key);
  haptic();
  renderView('stats');
};
Actions['wr-open-ex'] = (el) => {
  const exId = el.dataset.ex;
  const machId = el.dataset.mach;
  if (!exId) return;
  S.ui.prog.view = 'exercise';
  S.ui.prog.exerciseId = exId;
  S.ui.prog.filter = machId || 'AUTO';
  S.ui.prog.listLimit = PROGRESS_PAGE;
  haptic();
  renderView('stats');
  window.scrollTo(0, 0);
};

/* ==========================================================================
/* ==========================================================================
   10 · VERLAUF
   Nach Monaten gruppiert, kompakt zusammengefasst, Details auf Antippen.
   Es werden zunächst nur die neuesten Einträge aufgebaut (vorher wurde bei
   jedem Öffnen der komplette Verlauf auf einmal gerendert).
   ========================================================================== */

const HISTORY_PAGE = 40;

/* Der Verlauf ist ein Bereich der Statistik (Übersicht · Fortschritt · Verlauf). */
const HistoryView = {
  subtitle() {
    const workouts = S.sessions.filter(isWorkoutSession).length;
    const rest = S.sessions.length - workouts;
    return S.sessions.length ? `${plural(workouts, 'Einheit', 'Einheiten')} · ${plural(rest, 'abgehakter Tag', 'abgehakte Tage')}` : '';
  }
};

function restLabel(sess) {
  if (sess.skipKind) return `${SKIP_META[sess.skipKind].label} · ${shortSplitName(sess.splitName)}`;
  return /\(abgehakt\)/i.test(sess.splitName) ? shortSplitName(sess.splitName) : 'Pausentag';
}

function historyMarkup() {
  if (!S.sessions.length) {
    return html`<div class="card">${emptyState({
      iconName: 'history',
      title: 'Noch keine Einträge',
      text: 'Abgeschlossene Einheiten und abgehakte Pausentage erscheinen hier.',
      action: html`<button type="button" class="btn btn--primary" data-act="tab" data-tab="workout">Zum Training</button>`
    })}</div>`;
  }

  const monthTotals = new Map();
  for (const s of S.sessions) {
    const key = s.date.slice(0, 7);
    if (!monthTotals.has(key)) monthTotals.set(key, { workouts: 0, rest: 0 });
    monthTotals.get(key)[isWorkoutSession(s) ? 'workouts' : 'rest']++;
  }

  const visible = S.sessions.slice(0, S.ui.historyLimit);
  const groups = [];
  for (const s of visible) {
    const key = s.date.slice(0, 7);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, items: [] }; groups.push(g); }
    g.items.push(s);
  }
  const remaining = S.sessions.length - visible.length;

  return html`
    ${groups.map((g) => {
      const [y, m] = g.key.split('-').map(Number);
      const t = monthTotals.get(g.key);
      return html`
        <section class="hist-month" data-key="${g.key}">
          <h2 class="month-head">
            <span>${MONTHS[m - 1]} ${y}</span>
            <span class="num">${plural(t.workouts, 'Einheit', 'Einheiten')}${t.rest ? ` · ${t.rest} abgehakt` : ''}</span>
          </h2>
          <div class="group">${g.items.map(logRow)}</div>
        </section>`;
    })}
    ${remaining > 0 ? html`
      <button type="button" class="btn btn--soft btn--lg btn--block" data-act="hist-more">
        Ältere Einträge laden (${fmtNum(remaining, 0)} weitere)
      </button>` : ''}`;
}

/** „≈ 310 kcal“ Trainingsverbrauch (netto) einer Einheit – mit dem an diesem Tag gültigen Körpergewicht. */
function sessionKcalText(sess) {
  if (!isWorkoutSession(sess)) return '';
  const e = sessionEnergy(sess, weightOn(Nutri.weights, sess.date));
  return e.kcal ? `≈ ${fmtNum(e.kcal, 0)} kcal` : '';
}

function logRow(sess) {
  const open = S.ui.historyOpen.has(sess.id);
  const isWorkout = isWorkoutSession(sess);
  const sum = sessionSummary(sess);
  const title = isWorkout ? shortSplitName(sess.splitName) : restLabel(sess);
  const sub = isWorkout
    ? [plural(sum.exercises, 'Übung', 'Übungen'), sum.sets ? plural(sum.sets, 'Arbeitssatz', 'Arbeitssätze') : 'ohne Werte abgehakt', sess.duration ? fmtDurationShort(sess.duration) : '', sum.volumeKg ? `${fmtNum(sum.volumeKg, 0)} kg` : '', sessionKcalText(sess)].filter(Boolean).join(' · ')
    : sess.skipKind === 'skip' ? 'Training ausgelassen' : sess.skipKind === 'sick' ? 'Krank' : (/\(abgehakt\)/i.test(sess.splitName) ? 'Ohne Sätze abgehakt' : 'Abgehakt');

  return html`
    <div class="${cls('log', isWorkout && 'is-workout', sess.skipKind && `is-${sess.skipKind}`, open && 'is-open')}" data-key="${sess.id}">
      <button type="button" class="log-head" data-act="log-toggle" data-id="${sess.id}" aria-expanded="${open ? 'true' : 'false'}">
        <span class="log-date" aria-hidden="true"><b class="num">${parseIso(sess.date).getDate()}</b><i>${WEEKDAYS_SHORT[weekdayOf(sess.date) - 1]}</i></span>
        <span class="log-main">
          <span class="log-title"><span>${title}</span>${isWorkout ? '' : icon(sess.skipKind ? SKIP_META[sess.skipKind].iconName : 'moon')}${sess.demo ? html`<span class="badge">Demo</span>` : ''}</span>
          <span class="log-sub num"><span class="sr-only">${fmtDate(sess.date, 'long')}, </span>${sub}</span>
        </span>
        ${icon('chevron-down', 'log-chevron')}
      </button>
      <div class="log-body-wrap" ${open ? '' : raw('inert')}>
        <div class="log-body" data-log-body>${open ? logBody(sess) : ''}</div>
      </div>
    </div>`;
}

/** Details eines Eintrags – werden erst beim Aufklappen aufgebaut (hält den Verlauf auch bei Jahren an Daten schnell). */
function logBody(sess) {
  const isWorkout = isWorkoutSession(sess);
  const hasRecap = isWorkout && sessionSummary(sess).sets > 0;
  return html`
    ${isWorkout && sess.duration > 0 ? html`<p class="hint num">Trainingsdauer: ${fmtDurationText(sess.duration)}</p>` : ''}
    ${sess.entries.map((e) => {
      const unit = unitOf(e.machineId, e);
      const real = realSets(e);
      return html`
        <div class="log-entry">
          <div class="log-entry-head">
            <span class="log-entry-name">${exerciseName(e.exerciseId, e)}</span>
            <span class="log-entry-mach">${machineName(e.machineId, e)} · ${unitLabel(unit)}</span>
          </div>
          ${real.length
            ? html`<div class="pills">${real.map((s) => setPill(s, unit))}</div>`
            : html`<p class="hint">Ohne Werte abgehakt</p>`}
        </div>`;
    })}
    <div class="btn-row" style="gap:6px">
      <button type="button" class="btn btn--tonal" style="padding:0 12px;font-size:0.875rem" data-act="log-open" data-id="${sess.id}">${icon('pencil')}${isWorkout ? 'Bearbeiten' : 'Öffnen'}</button>
      ${hasRecap ? html`<button type="button" class="btn btn--soft" style="padding:0 12px;font-size:0.875rem" data-act="log-recap" data-id="${sess.id}">${icon('image')}Recap</button>` : ''}
      ${hasRecap
        // drei Knöpfe: „Löschen“ nur als Symbol, damit „Bearbeiten“ und „Recap“ auch auf kleinen iPhones ganz lesbar bleiben
        ? html`<button type="button" class="btn btn--ghost log-del" style="flex:0 0 48px;padding:0;color:var(--danger)" data-act="log-delete" data-id="${sess.id}" aria-label="Einheit löschen">${icon('trash')}</button>`
        : html`<button type="button" class="btn btn--ghost" style="flex:0 0 auto;padding:0 10px;font-size:0.875rem;color:var(--danger)" data-act="log-delete" data-id="${sess.id}">${icon('trash')}Löschen</button>`}
    </div>`;
}

/** Auf-/Zuklappen direkt am Element (kein komplettes Neu-Rendern nötig). */
function toggleFold(el, set, id, openClass = 'is-open') {
  const box = el.closest('[data-key]');
  if (!box) return;
  const open = !set.has(id);
  if (open) set.add(id); else set.delete(id);
  box.classList.toggle(openClass, open);
  el.setAttribute('aria-expanded', open ? 'true' : 'false');
  const wrap = box.querySelector('.log-body-wrap, .plan-body-wrap, .lib-body-wrap');
  if (wrap) { if (open) wrap.removeAttribute('inert'); else wrap.setAttribute('inert', ''); }
}

Actions['log-toggle'] = (el) => {
  const id = el.dataset.id;
  const box = el.closest('.log');
  const body = box && box.querySelector('[data-log-body]');
  if (!S.ui.historyOpen.has(id) && body && !body.hasChildNodes()) {
    const sess = S.sessions.find((s) => s.id === id);
    if (sess) patch(body, logBody(sess));
    // erst im nächsten Frame aufklappen, damit die Höhe sauber animiert
    requestAnimationFrame(() => { if (!S.ui.historyOpen.has(id)) toggleFold(el, S.ui.historyOpen, id); });
    return;
  }
  toggleFold(el, S.ui.historyOpen, id);
};

Actions['hist-more'] = () => {
  S.ui.historyLimit += HISTORY_PAGE;
  renderView('stats');
};

Actions['log-open'] = async (el) => {
  const sess = S.sessions.find((s) => s.id === el.dataset.id);
  if (!sess) return;
  if (!(await guardUnsaved())) return;
  openSessionInWorkout(sess);
};

Actions['log-delete'] = (el) => {
  S.ui.historyOpen.delete(el.dataset.id);
  deleteSessionWithUndo(el.dataset.id);
};

/* ==========================================================================
   11 · PLAN
   Trainingsplan (Tage + Übungen) und Übungsliste mit Geräten – als zwei klar
   getrennte Bereiche. Vorher lag der Plan unterhalb der kompletten
   Übungsliste und war nur durch langes Scrollen erreichbar.
   ========================================================================== */

Views.plan = {
  header() {
    return {
      title: 'Plan',
      extra: segmented({
        act: 'plan-tab', value: S.ui.planTab, label: 'Bereich im Plan',
        options: [{ value: 'plan', label: 'Training' }, { value: 'library', label: 'Übungen' }, { value: 'goals', label: 'Ernährung' }]
      })
    };
  },
  render() {
    patch($('#view-plan'), S.ui.planTab === 'library' ? libraryMarkup() : S.ui.planTab === 'goals' ? nutriGoalsMarkup() : planMarkup());
  }
};

Actions['plan-tab'] = (el) => {
  if (S.ui.planTab === el.dataset.v) return;
  S.ui.planTab = el.dataset.v;
  haptic();
  renderView('plan');
  window.scrollTo(0, 0);
};

/* ---------- Trainingsplan --------------------------------------------------------- */
function planMarkup() {
  const todaySplit = splitForDate(todayIso());
  return html`
    <div style="padding:0 4px">${infoNote('plan-weekday', html`Steht ein Wochentag im Namen (z. B. „Montag – Push“ oder „Sa &amp; So – Pause“), wird der Tag an diesem Wochentag automatisch vorgeschlagen.`, 'Automatische Tageswahl')}</div>
    <div class="plan-days">${S.splits.map((sp) => planDay(sp, todaySplit))}</div>
    <button type="button" class="btn btn--tonal btn--lg btn--block" data-act="plan-add-day">${icon('plus')}Trainingstag hinzufügen</button>`;
}

/** Besteht ein Namensteil nur aus Wochentagen (und „und/bis“)? */
function isWeekdayOnly(seg) {
  const tokens = String(seg || '').toLowerCase().split(/[^a-zäöüß]+/).filter(Boolean);
  let any = false;
  for (const t of tokens) {
    if (WEEKDAY_WORDS.some(([, names, abbrs]) => names.includes(t) || abbrs.includes(t))) { any = true; continue; }
    if (!WEEKDAY_CONNECTORS.has(t)) return false;
  }
  return any;
}
/**
 * Anzeige eines Plan-Tags: Wochentags-Marke (bei 1–2 Tagen) und Titel. Der Kopf vor „ – “ fällt nur weg, wenn er
 * ausschließlich aus Wochentagen besteht („Montag – Push“ → „Push“); „Push – Montag“ bleibt vollständig.
 */
function planDayDisplay(sp) {
  const wds = [...splitWeekdays(sp)].sort((a, b) => a - b);
  const badge = wds.length >= 1 && wds.length <= 2;
  const parts = String(sp.name || '').split(SPLIT_SEPARATOR);
  const strip = badge && parts.length > 1 && isWeekdayOnly(parts[0]);
  return { wds, badge, title: strip ? shortSplitName(sp.name) : sp.name };
}

function planDay(sp, todaySplit) {
  const open = S.ui.planOpen.has(sp.id);
  const sets = sp.items.reduce((n, it) => n + (it.targetSets || 0), 0);
  const sub = sp.isRest
    ? 'Pausentag'
    : (sp.items.length ? `${plural(sp.items.length, 'Übung', 'Übungen')} · ${plural(sets, 'Satz', 'Sätze')}` : 'Noch keine Übungen');
  // Wochentag(e) aus dem Namen als Marke links; der Titel zeigt dann nur noch den eigentlichen Tag („Push“)
  const { wds, badge: useBadge, title: shortName } = planDayDisplay(sp);
  const isToday = Boolean(todaySplit && todaySplit.id === sp.id);
  const wdToday = wds.includes(weekdayOf(todayIso()));        // Marke nur hervorheben, wenn heute wirklich dieser Wochentag ist
  return html`
    <section class="${cls('card plan-day', open && 'is-open')}" data-key="${sp.id}">
      <header class="plan-day-head">
        <button type="button" class="plan-day-toggle" data-act="plan-toggle" data-id="${sp.id}" aria-expanded="${open ? 'true' : 'false'}">
          ${useBadge
            ? html`<span class="${cls('wd-badge', sp.isRest && 'is-rest', wdToday && 'is-today', wds.length > 1 && 'is-two')}">${wds.map((w) => html`<i>${WEEKDAYS_SHORT[w - 1]}</i>`)}</span>`
            : html`<span class="${cls('row-icon', !sp.isRest && 'row-icon--accent')}">${icon(sp.isRest ? 'moon' : 'dumbbell')}</span>`}
          <span class="row-text">
            <span class="row-title">${shortName}${isToday ? html` <span class="badge badge--accent" style="vertical-align:2px">Heute</span>` : ''}</span>
            <span class="row-sub num">${sub}</span>
          </span>
          ${icon('chevron-down', 'log-chevron')}
        </button>
        <button type="button" class="icon-btn" data-act="plan-day-menu" data-id="${sp.id}" aria-label="Aktionen für ${sp.name}">${icon('more')}</button>
      </header>
      <div class="plan-body-wrap" ${open ? '' : raw('inert')}>
        <div class="plan-body">
          ${sp.isRest && sp.items.length ? html`<p class="hint">Dieser Tag ist als Pausentag markiert – die Übungen werden im Training nicht geladen.</p>` : ''}
          ${sp.isRest && !sp.items.length ? html`<p class="hint">An Pausentagen sind keine Übungen geplant. Wenn du eine Übung hinzufügst, wird daraus ein Trainingstag.</p>` : ''}
          ${sp.items.length ? html`
            <ol class="plan-items" data-sortable="${sp.id}">
              ${sp.items.map((it, k) => {
                const name = exerciseName(it.exerciseId, it);
                const mach = Idx.mach(it.defaultMachineId);
                return html`
                  <li class="plan-item" data-index="${k}">
                    <button type="button" class="drag-handle" data-drag aria-label="${name} verschieben. Zum Sortieren ziehen; alternativ über das Aktionsmenü.">${icon('grip')}</button>
                    <span class="plan-item-main">
                      <span class="plan-item-name">${name}</span>
                      <span class="plan-item-sub num">${plural(it.targetSets, 'Satz', 'Sätze')}${mach ? ` · ${mach.name}` : ''}</span>
                    </span>
                    <button type="button" class="icon-btn" data-act="plan-item-menu" data-id="${sp.id}" data-index="${k}" aria-label="Aktionen für ${name}">${icon('more')}</button>
                  </li>`;
              })}
            </ol>` : ''}
          <button type="button" class="add-set" data-act="plan-add-item" data-id="${sp.id}">${icon('plus')}Übung hinzufügen</button>
        </div>
      </div>
    </section>`;
}

Actions['plan-toggle'] = (el) => toggleFold(el, S.ui.planOpen, el.dataset.id);

function afterPlanChange(split, opts = {}) {
  if (split) syncDraftWithTemplate(split, opts);
  renderView('plan');
}

async function editSplitForm(split = null) {
  const values = await formSheet({
    title: split ? 'Trainingstag bearbeiten' : 'Neuer Trainingstag',
    submitLabel: split ? 'Speichern' : 'Tag anlegen',
    fields: [
      { name: 'name', label: 'Name', value: split ? split.name : '', placeholder: 'z. B. Samstag – Ganzkörper', required: true, autofocus: !split,
        hint: 'Tipp: Mit einem Wochentag im Namen wird der Tag automatisch am richtigen Tag vorgeschlagen.' },
      { name: 'isRest', label: 'Pausentag', type: 'switch', value: split ? split.isRest : false, hint: 'Ohne Übungen – wird im Training nur abgehakt.' }
    ]
  });
  return values;
}

Actions['plan-add-day'] = async () => {
  const values = await editSplitForm();
  if (!values) return;
  const split = createSplit(values);
  S.ui.planOpen.add(split.id);
  renderView('plan');
  toast(`„${split.name}“ angelegt`, { type: 'success' });
};

Actions['plan-day-menu'] = async (el) => {
  const split = splitById(el.dataset.id);
  if (!split) return;
  const i = S.splits.indexOf(split);
  const choice = await actionSheet({
    title: split.name,
    actions: [
      { value: 'edit', label: 'Bearbeiten', icon: 'pencil', hint: 'Name und Pausentag' },
      { value: 'up', label: 'Nach oben', icon: 'arrow-up', disabled: i === 0 },
      { value: 'down', label: 'Nach unten', icon: 'arrow-down', disabled: i === S.splits.length - 1 },
      { value: 'delete', label: 'Trainingstag löschen', icon: 'trash', danger: true, disabled: S.splits.length <= 1,
        hint: S.splits.length <= 1 ? 'Mindestens ein Tag muss bleiben' : '' }
    ]
  });
  if (choice === 'edit') {
    const values = await editSplitForm(split);
    if (!values) return;
    split.name = values.name;
    split.isRest = values.isRest;
    saveSplit(split);
    // Der Name wandert in noch nicht gespeicherte Entwürfe dieses Tages mit
    for (const d of [S.draft, ...Object.values(S.drafts)]) {
      if (d && !d.editingSessionId && d.splitId === split.id) d.splitName = split.name;
    }
    refreshPristineDraft();
    Persist.draftNow();
    renderView('plan');
    toast('Trainingstag gespeichert', { type: 'success' });
  } else if (choice === 'up' || choice === 'down') {
    moveSplit(i, choice === 'up' ? -1 : 1);
    renderView('plan');
  } else if (choice === 'delete') {
    const refs = S.sessions.filter((s) => s.splitId === split.id).length;
    const ok = await confirmDialog({
      title: `„${split.name}“ löschen?`,
      iconName: 'trash',
      danger: true,
      message: `Der Tag wird aus dem Trainingsplan entfernt.${refs ? ` ${plural(refs, 'gespeicherte Einheit bleibt', 'gespeicherte Einheiten bleiben')} im Verlauf erhalten.` : ''}`,
      confirmLabel: 'Trainingstag löschen'
    });
    if (!ok) return;
    S.ui.planOpen.delete(split.id);
    deleteSplit(split.id);
    renderView('plan');
    toast('Trainingstag gelöscht');
  }
};

async function askTargetSets(title, value = 2) {
  const values = await formSheet({
    title,
    submitLabel: 'Übernehmen',
    fields: [{ name: 'sets', label: 'Geplante Arbeitssätze', type: 'stepper', value, min: 1, max: 12, hint: 'So viele Satz-Zeilen werden im Training vorbereitet.' }]
  });
  return values ? values.sets : null;
}

Actions['plan-add-item'] = async (el) => {
  const split = splitById(el.dataset.id);
  if (!split) return;
  const exId = await pickExercise({ title: 'Übung zum Tag hinzufügen', intro: split.name, allowCreate: true });
  if (!exId || !Idx.ex(exId)) return;
  const sets = await askTargetSets(exerciseName(exId), 2);
  if (sets === null) return;
  const item = addSplitItem(split.id, exId, sets);
  S.ui.planOpen.add(split.id);
  renderView('plan');
  if (item) toast(`${exerciseName(exId)} hinzugefügt`, { type: 'success' });
};

Actions['plan-item-menu'] = async (el) => {
  const split = splitById(el.dataset.id);
  const k = Number(el.dataset.index);
  const item = split && split.items[k];
  if (!item) return;
  const name = exerciseName(item.exerciseId, item);
  const choice = await actionSheet({
    title: name,
    subtitle: split.name,
    actions: [
      { value: 'sets', label: 'Anzahl Sätze ändern', icon: 'target', hint: `Aktuell ${plural(item.targetSets, 'Satz', 'Sätze')}` },
      { value: 'swap', label: 'Übung austauschen', icon: 'swap', hint: 'Dauerhaft in diesem Trainingstag' },
      { value: 'up', label: 'Nach oben', icon: 'arrow-up', disabled: k === 0 },
      { value: 'down', label: 'Nach unten', icon: 'arrow-down', disabled: k === split.items.length - 1 },
      { value: 'remove', label: 'Aus dem Tag entfernen', icon: 'trash', danger: true }
    ]
  });
  if (!choice) return;
  if (choice === 'sets') {
    const sets = await askTargetSets(name, item.targetSets || 2);
    if (sets === null) return;
    item.targetSets = sets;
    item.targetRepRange = `${sets} WS`;
    saveSplit(split);
    afterPlanChange(split);
  } else if (choice === 'swap') {
    const newId = await pickExercise({ title: 'Übung austauschen', intro: `„${name}“ dauerhaft in „${split.name}“ ersetzen.`, currentId: item.exerciseId, allowCreate: true });
    const ex = newId ? Idx.ex(newId) : null;
    if (!ex || newId === item.exerciseId) return;
    item.exerciseId = newId;
    item.labelOverride = ex.name;
    item.defaultMachineId = ensureMachine(newId).id;
    saveSplit(split);
    afterPlanChange(split);
    toast('Trainingsplan aktualisiert', { type: 'success' });
  } else if (choice === 'up' || choice === 'down') {
    reorderSplitItem(split, k, k + (choice === 'up' ? -1 : 1));
  } else if (choice === 'remove') {
    split.items.splice(k, 1);
    saveSplit(split);
    afterPlanChange(split);
    toast('Übung aus dem Plan entfernt', {
      action: { label: 'Rückgängig', run: () => { split.items.splice(Math.min(k, split.items.length), 0, item); saveSplit(split); afterPlanChange(split); } }
    });
  }
};

function reorderSplitItem(split, from, to) {
  if (to < 0 || to >= split.items.length || from === to) return;
  const [it] = split.items.splice(from, 1);
  split.items.splice(to, 0, it);
  saveSplit(split);
  afterPlanChange(split);
}

/* ---- Sortieren per Ziehen (mit Tastatur-/Menü-Alternative „Nach oben/unten“) ---- */
function initSortable() {
  document.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-drag]');
    if (!handle || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const item = handle.closest('.plan-item');
    const list = item && item.parentElement;
    if (!list || list.children.length < 2) return;
    e.preventDefault();

    const items = Array.from(list.children);
    const from = items.indexOf(item);
    const rects = items.map((el) => el.getBoundingClientRect());
    const size = rects[from].height + (rects[1].top - rects[0].bottom);
    const startY = e.clientY;
    const scrollStart = window.scrollY;
    let lastY = e.clientY;
    let to = from;
    let raf = 0;
    let done = false;

    item.classList.add('is-dragging');
    items.forEach((el) => { if (el !== item) el.classList.add('is-shifting'); });
    haptic();
    try { handle.setPointerCapture(e.pointerId); } catch (_) { /* egal */ }

    const update = () => {
      const dy = clamp(
        lastY - startY + (window.scrollY - scrollStart),
        rects[0].top - rects[from].top,
        rects[items.length - 1].bottom - rects[from].bottom
      );
      item.style.transform = `translate3d(0, ${dy}px, 0)`;
      // Platz tauschen, sobald die gezogene Zeile die Mitte der Nachbarzeile überdeckt
      const top = rects[from].top + dy;
      const bottom = rects[from].bottom + dy;
      let idx = from;
      items.forEach((el, i) => {
        const mid = rects[i].top + rects[i].height / 2;
        if (i < from && top < mid) idx--;
        else if (i > from && bottom > mid) idx++;
      });
      if (idx !== to) haptic();
      to = idx;
      items.forEach((el, i) => {
        if (i === from) return;
        const shift = from < to && i > from && i <= to ? -size : from > to && i >= to && i < from ? size : 0;
        el.style.transform = shift ? `translate3d(0, ${shift}px, 0)` : '';
      });
    };
    const autoScroll = () => {
      if (done) return;
      const edge = 96;
      if (lastY < edge + 60) window.scrollBy(0, -10);
      else if (lastY > window.innerHeight - edge) window.scrollBy(0, 10);
      update();
      raf = requestAnimationFrame(autoScroll);
    };
    const onMove = (ev) => { lastY = ev.clientY; };
    const finish = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      items.forEach((el) => { el.classList.remove('is-shifting', 'is-dragging'); el.style.transform = ''; });
      const split = splitById(list.dataset.sortable);
      if (split && to !== from) reorderSplitItem(split, from, to);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    raf = requestAnimationFrame(autoScroll);
  });
}

/* ---------- Übungen & Geräte ------------------------------------------------------ */
function libraryMarkup() {
  const groups = CATEGORIES.map((cat) => ({
    cat,
    items: S.exercises
      .filter((e) => (e.category || inferCategory(e.name)) === cat.id)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'))
  })).filter((g) => g.items.length);

  return html`
    <button type="button" class="btn btn--tonal btn--lg btn--block" data-act="lib-add-ex">${icon('plus')}Neue Übung</button>
    ${groups.length ? html`
      <div class="lib">
        ${groups.map((g) => html`
          <section class="lib-cat" data-key="${g.cat.id}">
            <h2 class="section-title">${g.cat.name} <span class="num">· ${g.items.length}</span></h2>
            <div class="group">${g.items.map(libExercise)}</div>
          </section>`)}
      </div>` : html`<div class="card">${emptyState({ iconName: 'dumbbell', title: 'Noch keine Übungen', text: 'Lege deine erste Übung mit einem Gerät an.' })}</div>`}`;
}

function libExercise(ex) {
  const open = S.ui.libOpen.has(ex.id);
  const machines = Idx.machinesOf(ex.id);
  const secLabel = ex.secondaryCategories && ex.secondaryCategories.length ? ` · +0,5× ${ex.secondaryCategories.join(', ')}` : '';
  return html`
    <div class="${cls('lib-ex', open && 'is-open')}" data-key="${ex.id}">
      <button type="button" class="row" data-act="lib-toggle" data-id="${ex.id}" aria-expanded="${open ? 'true' : 'false'}">
        <span class="row-text">
          <span class="row-title">${ex.name}</span>
          <span class="row-sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${plural(machines.length, 'Gerät', 'Geräte')} · ${machines.map((m) => m.name).join(', ')}${secLabel}</span>
        </span>
        <span class="row-end">${icon('chevron-down', 'log-chevron')}</span>
      </button>
      <div class="lib-body-wrap" ${open ? '' : raw('inert')}>
        <div class="lib-body">
          ${machines.map((m) => {
            const bw = resolveBwConfig(ex, m);
            const noteText = m.setupNote || (bw.enabled ? `Mit Körpergewicht (${fmtNum(bw.pct, 1)} %)` : 'Keine Einstellung notiert');
            return html`
            <button type="button" class="mach-row" data-act="lib-machine" data-id="${m.id}" aria-label="Gerät ${m.name} bearbeiten">
              ${icon('weight')}
              <span class="mach-main">
                <span class="mach-name">${m.name}</span>
                <span class="mach-note">${noteText}</span>
              </span>
              ${bw.enabled ? html`<span class="badge badge--accent">${bw.pct !== 100 ? `KG ${fmtNum(bw.pct, 1)}%` : 'KG'}</span>` : ''}
              <span class="badge">${unitLabel(m.unit)}</span>
              ${icon('chevron-right')}
            </button>`;
          })}
          <div class="lib-actions">
            <button type="button" class="btn btn--sm btn--soft" data-act="lib-add-machine" data-id="${ex.id}">${icon('plus')}Gerät</button>
            <button type="button" class="btn btn--sm btn--soft" data-act="lib-edit-ex" data-id="${ex.id}">${icon('pencil')}Übung bearbeiten</button>
            <button type="button" class="btn btn--sm btn--ghost" style="color:var(--danger)" data-act="lib-delete-ex" data-id="${ex.id}">${icon('trash')}Löschen</button>
          </div>
        </div>
      </div>
    </div>`;
}

Actions['lib-toggle'] = (el) => toggleFold(el, S.ui.libOpen, el.dataset.id);
Actions['lib-add-ex'] = async () => {
  const ex = await openCreateExercise();
  if (ex) { S.ui.libOpen.add(ex.id); renderView('plan'); }
};
Actions['lib-edit-ex'] = (el) => openEditExercise(el.dataset.id);
Actions['lib-delete-ex'] = (el) => confirmDeleteExercise(el.dataset.id);
Actions['lib-add-machine'] = (el) => openCreateMachine(el.dataset.id);
Actions['lib-machine'] = (el) => openEditMachine(el.dataset.id, { allowDelete: true });

/* ==========================================================================
   12 · DATEN
   Backup (Datei teilen/sichern, Text), Wiederherstellen mit Prüfung und
   Rückfrage, App-Installation, Speicherstatus und Werkzeuge.
   ========================================================================== */

/* ---------- Farbschema --------------------------------------------------------------------
   Reine Geräte-Einstellung (localStorage „ironlog_theme“), kein Teil des Backups. Die Farben selbst stehen
   im CSS ([data-theme]); hier nur Liste, Anwenden und Merken. */
function storedTheme() {
  try { return themeById(localStorage.getItem(THEME_KEY)).id; } catch (_) { return THEMES[0].id; }
}
/** Schema anwenden: Attribute am <html>, Farbe der Browser-/Statusleiste, native Bedienelemente hell/dunkel. */
function applyTheme(id, { persist = false } = {}) {
  const t = themeById(id);
  const root = document.documentElement;
  if (t.id === THEMES[0].id) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t.id);
  if (t.kind === 'light') root.setAttribute('data-kind', 'light'); else root.removeAttribute('data-kind');
  const css = window.getComputedStyle ? getComputedStyle(root) : null;
  const strip = css ? css.getPropertyValue('--status-strip').trim() : '';
  const bg = css ? css.getPropertyValue('--bg').trim() : '';
  const metaColor = document.querySelector('meta[name="theme-color"]');
  if (metaColor) metaColor.setAttribute('content', (strip && strip !== 'transparent' && App.isIos && App.isStandalone ? strip : bg) || '#000000');
  const metaScheme = document.querySelector('meta[name="color-scheme"]');
  // „only“: Chrome/WebView dürfen die Seite nicht selbst umfärben (Auto-Dunkelmodus, algorithmisches Abdunkeln)
  if (metaScheme) metaScheme.setAttribute('content', `only ${t.kind}`);
  if (persist) { try { localStorage.setItem(THEME_KEY, t.id); } catch (_) { /* gilt dann nur bis zum Schließen */ } }
  return t;
}
Actions['theme'] = (el) => {
  const t = applyTheme(el.dataset.id, { persist: true });
  haptic();
  renderView('data');
  toast(`Farbschema „${t.name}“`, { type: 'success', duration: 1400 });
};
/** Auswahl unter Daten: jede Kachel ist eine kleine Vorschau in ihren eigenen Farben. */
function themePickerMarkup() {
  const cur = document.documentElement.getAttribute('data-theme') || THEMES[0].id;
  const active = THEMES.find((t) => t.id === cur) || THEMES[0];
  const open = isFoldOpen('data-theme');
  return html`
    <section class="card" aria-labelledby="data-theme-title">
      <button type="button" class="card-head fold-toggle fold-theme-head" data-act="fold-card" data-fold="data-theme" aria-expanded="${open ? 'true' : 'false'}" aria-controls="fold-data-theme">
        <span class="fold-btn-text">
          <h3 class="card-title fold-theme-title" id="data-theme-title">
            <span class="fold-theme-dot" aria-hidden="true"></span>
            <span>${active.name}</span>
          </h3>
          <p class="card-sub">${active.note} · ${THEMES.length} Farbschemata</p>
        </span>
        ${icon('chevron-down', 'fold-chevron')}
      </button>
      ${open ? html`
        <div class="themes themes--inside" id="fold-data-theme" role="radiogroup" aria-label="Farbschema">
          ${THEMES.map((t) => html`
            <button type="button" class="${cls('theme-opt', t.id === cur && 'is-active')}" role="radio" aria-checked="${t.id === cur ? 'true' : 'false'}"
                    data-act="theme" data-id="${t.id}" data-theme="${t.id}" data-key="theme-${t.id}">
              <span class="theme-prev" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="theme-name">${t.name}${t.id === cur ? icon('check') : ''}</span>
              <span class="theme-sub">${t.note}</span>
            </button>`)}
        </div>` : ''}
    </section>`;
}

const App = {
  installPrompt: null,
  isIos: /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  isStandalone: false,
  persisted: null,
  updateReady: false,      // eine neue Fassung liegt bereit (Service Worker)
  updateAnnounced: false
};

function detectStandalone() {
  const mm = (q) => (window.matchMedia ? window.matchMedia(q).matches : false);
  App.isStandalone = mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)') || mm('(display-mode: minimal-ui)') || navigator.standalone === true;
  return App.isStandalone;
}

Views.data = {
  header() { return { title: 'Daten' }; },
  render() { patch($('#view-data'), dataMarkup()); }
};

function dataMarkup() {
  const demo = hasDemoSessions();
  const workouts = S.sessions.filter(isWorkoutSession).length;
  const backupSub = S.lastBackupAt
    ? `Letztes Backup: ${fmtAgo(S.lastBackupAt)} (${fmtDate(toIso(new Date(S.lastBackupAt)), 'numeric')})`
    : (S.sessions.length || Nutri.log.length ? 'Noch kein Backup erstellt' : 'Training, Plan, Ziele und Ernährung in einer Datei');
  // Safari löscht Website-Daten nach 7 Tagen ohne Besuch, solange die App nicht auf dem Home-Bildschirm liegt → früher erinnern
  const iosTab = App.isIos && !App.isStandalone && App.persisted !== true;
  const backupDays = iosTab ? 7 : 30;
  const backupOld = (S.sessions.length > 0 || Nutri.log.length > 0) && (!S.lastBackupAt || Date.now() - S.lastBackupAt > backupDays * DAY_MS);

  let storageTitle = 'Speicher';
  let storageSub = 'Daten liegen lokal auf diesem Gerät';
  let storageIcon = 'shield';
  let storageKind = 'accent';
  if (Storage.mode === 'memory') {
    storageSub = 'Dieser Browser erlaubt kein dauerhaftes Speichern – Eingaben gehen beim Schließen verloren.';
    storageIcon = 'alert'; storageKind = 'danger';
  } else if (Storage.mode === 'ls') {
    storageSub = 'Eingeschränkter Ersatzspeicher aktiv. Bitte regelmäßig ein Backup erstellen.';
    storageIcon = 'alert'; storageKind = 'warn';
  } else if (App.persisted === true) {
    storageSub = 'Lokal auf diesem Gerät, vor automatischem Löschen geschützt';
  } else if (App.persisted === false) {
    storageSub = App.isStandalone
      ? 'Lokal auf diesem Gerät gespeichert'
      : (App.isIos
        ? 'Im Safari-Tab gespeichert. Safari löscht diese Daten nach 7 Tagen ohne Besuch – auf dem Home-Bildschirm sind sie geschützt.'
        : 'Lokal im Browser gespeichert. Als App installiert sind die Daten besser geschützt.');
    storageKind = App.isStandalone ? 'accent' : (App.isIos ? 'warn' : 'plain');
  }

  let installRow = '';
  if (App.isStandalone) {
    installRow = html`
      <div class="row">
        <span class="row-icon row-icon--accent">${icon('phone')}</span>
        <span class="row-text"><span class="row-title">Als App installiert</span><span class="row-sub">Startet vom Home-Bildschirm, auch ohne Internet</span></span>
        <span class="row-end" style="color:var(--accent)">${icon('check')}</span>
      </div>`;
  } else if (App.installPrompt) {
    installRow = html`
      <button type="button" class="row" data-act="install-app">
        <span class="row-icon row-icon--accent">${icon('phone')}</span>
        <span class="row-text"><span class="row-title">App installieren</span><span class="row-sub">Auf den Home-Bildschirm legen – startet wie eine normale App</span></span>
        <span class="row-end">${icon('chevron-right')}</span>
      </button>`;
  } else {
    installRow = html`
      <button type="button" class="row" data-act="install-help">
        <span class="row-icon">${icon('phone')}</span>
        <span class="row-text"><span class="row-title">Zum Home-Bildschirm hinzufügen</span><span class="row-sub">So installierst du IRONLOG als App</span></span>
        <span class="row-end">${icon('chevron-right')}</span>
      </button>`;
  }

  return html`
    <section class="data-section" aria-labelledby="sec-backup">
      <h2 class="section-title" id="sec-backup">Backup</h2>
      ${backupOld ? html`
        <div class="notice notice--warn">
          ${icon('alert')}
          <div class="notice-text"><b>${S.lastBackupAt ? `Dein letztes Backup ist über ${iosTab ? 'eine Woche' : 'einen Monat'} alt` : 'Du hast noch kein Backup'}</b><span>${iosTab
            ? 'Safari löscht Website-Daten nach 7 Tagen ohne Besuch. Sichere ein Backup oder leg IRONLOG auf den Home-Bildschirm.'
            : 'Deine Trainings- und Ernährungsdaten liegen nur auf diesem Gerät.'}</span></div>
        </div>` : ''}
      ${S.lsOrphans ? html`
        <div class="notice notice--warn">
          ${icon('alert')}
          <div class="notice-text">
            <b>${plural(S.lsOrphans.sessions.length, 'weiterer Eintrag', 'weitere Einträge')} gefunden</b>
            <span>Aus einer früheren Sitzung, in der die Datenbank nicht erreichbar war.</span>
          </div>
          <button type="button" class="btn btn--sm btn--soft" data-act="ls-rescue">Ansehen</button>
        </div>` : ''}
      <div class="group">
        <button type="button" class="row" data-act="backup-export">
          <span class="row-icon row-icon--accent">${icon('download')}</span>
          <span class="row-text"><span class="row-title">Backup erstellen</span><span class="row-sub">${backupSub}</span></span>
          <span class="row-end">${icon('chevron-right')}</span>
        </button>
        <label class="row file-row">
          <span class="row-icon">${icon('upload')}</span>
          <span class="row-text"><span class="row-title">Backup aus Datei laden</span><span class="row-sub">Gesicherte .json-Datei auswählen</span></span>
          <span class="row-end">${icon('chevron-right')}</span>
          <input type="file" ${App.isIos ? '' : raw('accept=".json,.txt,application/json,text/plain"')} data-change="backup-file" aria-label="Backup-Datei auswählen">
        </label>
        <button type="button" class="row" data-act="nutri-import">
          <span class="row-icon">${icon('apple')}</span>
          <span class="row-text"><span class="row-title">Ernährung & Körper hinzufügen</span><span class="row-sub">JSON, IRONLOG-Backup oder Samsung-Health-CSV · vorhandene Daten bleiben</span></span>
          <span class="row-end">${icon('chevron-right')}</span>
        </button>
        <button type="button" class="row" data-act="backup-paste">
          <span class="row-icon">${icon('clipboard')}</span>
          <span class="row-text"><span class="row-title">Backup als Text einfügen</span><span class="row-sub">Kopierten Backup-Text wiederherstellen</span></span>
          <span class="row-end">${icon('chevron-right')}</span>
        </button>
        ${S.preUpdate ? html`
          <button type="button" class="row" data-act="preupdate-open">
            <span class="row-icon">${icon('shield')}</span>
            <span class="row-text">
              <span class="row-title">Sicherung vor dem Update</span>
              <span class="row-sub">Stand vom ${fmtDate(toIso(new Date(S.preUpdate.takenAt)), 'numeric')} · ${plural(S.preUpdate.sessions, 'Eintrag', 'Einträge')}</span>
            </span>
            <span class="row-end">${icon('chevron-right')}</span>
          </button>` : ''}
      </div>
      <div style="padding:0 6px">${infoNote('backup', 'IRONLOG speichert alles nur auf diesem Gerät – ohne Konto, ohne Cloud. Ein Backup schützt bei Handywechsel oder gelöschten Browserdaten und lässt sich auf einem anderen Gerät wieder einspielen.', 'Warum ein Backup?')}</div>
    </section>

    <section class="data-section" aria-labelledby="sec-theme">
      <h2 class="section-title" id="sec-theme">Farbschema</h2>
      ${themePickerMarkup()}
      ${/SamsungBrowser/i.test(navigator.userAgent) ? html`
        <div class="notice" data-key="samsung-dark">
          ${icon('alert')}
          <div class="notice-text"><b>Farben sehen anders aus oder alles ist dunkel?</b><span>Samsung Internet färbt Websites im Dunkelmodus selbst um – das kann IRONLOG nicht abschalten. Abhilfe: in Samsung Internet unter Einstellungen den Punkt „Dunkelmodus für Webinhalte erzwingen“ (je nach Version unter „Seitenansicht“ oder „Dunkelmodus“) ausschalten – oder IRONLOG in Chrome öffnen.</span></div>
        </div>` : ''}
    </section>

    <section class="data-section" aria-labelledby="sec-app">
      <h2 class="section-title" id="sec-app">App</h2>
      <div class="group">
        ${App.updateReady ? html`
          <button type="button" class="row" data-act="app-reload">
            <span class="row-icon row-icon--accent">${icon('refresh')}</span>
            <span class="row-text"><span class="row-title">Neue Version verfügbar</span><span class="row-sub">Tippen, um die App neu zu laden</span></span>
            <span class="row-end">${icon('chevron-right')}</span>
          </button>` : ''}
        ${installRow}
        <div class="row">
          <span class="${cls('row-icon', storageKind !== 'plain' && `row-icon--${storageKind}`)}">${icon(storageIcon)}</span>
          <span class="row-text"><span class="row-title">${storageTitle}</span><span class="row-sub">${storageSub}</span></span>
        </div>
      </div>
    </section>

    <section class="data-section" aria-labelledby="sec-tools">
      <h2 class="section-title" id="sec-tools">Werkzeuge</h2>
      <div class="group">
        <button type="button" class="row" data-act="demo-toggle">
          <span class="row-icon">${icon('flask')}</span>
          <span class="row-text">
            <span class="row-title">${demo ? 'Demo-Verlauf entfernen' : 'Demo-Verlauf laden'}</span>
            <span class="row-sub">${demo ? 'Löscht nur die Beispiel-Einheiten' : 'Beispiel-Einheiten zum Ausprobieren der Statistik'}</span>
          </span>
          <span class="row-end">${icon('chevron-right')}</span>
        </button>
        <button type="button" class="row is-danger" data-act="clear-sessions" ${S.sessions.length ? '' : raw('disabled')}>
          <span class="row-icon row-icon--danger">${icon('trash')}</span>
          <span class="row-text"><span class="row-title">Alle Einheiten löschen</span><span class="row-sub">Plan, Übungen und Geräte bleiben erhalten</span></span>
        </button>
        <button type="button" class="row is-danger" data-act="nutri-clear" ${Nutri.log.length || Nutri.foods.length || Nutri.goals.length || Nutri.weights.length ? '' : raw('disabled')}>
          <span class="row-icon row-icon--danger">${icon('apple')}</span>
          <span class="row-text"><span class="row-title">Ernährungsdaten löschen</span><span class="row-sub">Einträge, Lebensmittel, Ziele, Gewicht und Körperprofil – Training bleibt erhalten</span></span>
        </button>
        <button type="button" class="row is-danger" data-act="factory-reset">
          <span class="row-icon row-icon--danger">${icon('undo')}</span>
          <span class="row-text"><span class="row-title">Auf Werkseinstellungen zurücksetzen</span><span class="row-sub">Löscht alles und stellt den Start-Plan wieder her</span></span>
        </button>
      </div>
    </section>

    <p class="app-foot">
      <b>IRONLOG</b><br>
      <button type="button" class="text-btn app-foot-btn" data-act="changelog">Version ${APP_VERSION} · Was ist neu?</button><br>
      ${plural(workouts, 'Einheit', 'Einheiten')} · ${plural(S.exercises.length, 'Übung', 'Übungen')} · ${plural(S.machines.length, 'Gerät', 'Geräte')} · ${plural(Nutri.foods.length, 'Lebensmittel', 'Lebensmittel')}
    </p>`;
}

/* ---------- Backup erstellen ------------------------------------------------------ */
function markBackupDone() {
  S.lastBackupAt = Date.now();
  Storage.bg(Storage.setMeta('lastBackupAt', S.lastBackupAt));
  if (S.ui.tab === 'data') renderView('data');
}

/**
 * Download per Link. Gibt nur zurück, ob der Download ANGESTOSSEN werden konnte – ob die Datei wirklich
 * ankommt, kann eine Web-App nicht prüfen (Android-PWAs verschlucken Downloads je nach Browser still).
 * Der Link bleibt kurz im Dokument und die Blob-Adresse lange gültig, damit langsame Geräte sie noch lesen.
 */
function downloadTextFile(filename, text, mime = 'application/json') {
  try {
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); }, 1500);
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    return true;
  } catch (err) {
    console.warn('[IRONLOG] Download nicht möglich:', err);
    return false;
  }
}


/* ---------- Android-App (WebView-Hülle) ------------------------------------------------
   In einer selbst gebauten Android-App (WebView) gibt es weder Downloads noch Teilen-Menü noch
   „Speichern unter“, und die Kamera nur, wenn die App sie freigibt. Stellt die App die Brücke
   window.IronlogNative bereit, speichert IRONLOG darüber direkt als Datei.
   ------------------------------------------------------------------------------------------ */
/** Android-WebView erkennt man am „; wv)“ im User-Agent (Chrome-Tabs/TWA haben das nicht). */
const isAndroidWebView = () => /;\s*wv\)/.test(navigator.userAgent) || Boolean(window.IronlogNative);
const nativeBridge = () => (window.IronlogNative && typeof window.IronlogNative.saveFile === 'function' ? window.IronlogNative : null);
let nativeSaveCallback = null;
/** Rückmeldung der Android-Seite: window.__ironlogNativeSaved(true|false, "Dateiname" | "Fehlertext") */
window.__ironlogNativeSaved = (ok, info) => {
  const cb = nativeSaveCallback;
  nativeSaveCallback = null;
  if (cb) { try { cb(Boolean(ok), String(info || '')); } catch (e) { console.warn('[IRONLOG] Native-Rückmeldung:', e); } }
};

/** Ob „Speichern unter …“ (File System Access) verfügbar ist – dann ist der Erfolg wirklich bestätigt. */
const canSavePicker = () => typeof window.showSaveFilePicker === 'function' && window.isSecureContext !== false;

/** Ob das System-Teilen-Menü Dateien annimmt. */
function shareableBackupFile(json, filename) {
  if (!(navigator.canShare && navigator.share)) return null;
  const candidates = [];
  try {
    candidates.push(new File([json], filename, { type: 'application/json' }));
    candidates.push(new File([json], filename.replace(/\.json$/, '.txt'), { type: 'text/plain' }));
  } catch (_) { return null; }
  return candidates.find((f) => { try { return navigator.canShare({ files: [f] }); } catch (_) { return false; } }) || null;
}

/**
 * Sichern-Dialog für eine Backup-Datei. Erfolg wird NUR gemeldet, wenn er bestätigt ist:
 *  · „Speichern unter …“ – nach dem Schreiben bestätigt
 *  · Teilen – nach Abschluss des Teilen-Menüs bestätigt
 *  · Herunterladen – nur angestoßen; der Nutzer bestätigt selbst, ob die Datei da ist
 *  · Kopieren – nach dem Schreiben in die Zwischenablage bestätigt
 * Kein automatischer Download nach einem fehlgeschlagenen Teilen: ohne frische Nutzeraktion blockieren
 * Browser diesen still – genau das führte zur falschen Meldung „heruntergeladen“.
 */
function openBackupSaveSheet({ json, filename, title = 'Backup sichern', subtitle = '', intro = '', countsAsBackup = true }) {
  const sizeKb = Math.max(1, Math.round(new Blob([json]).size / 1024));
  const native = nativeBridge();
  const inWebView = isAndroidWebView();
  const shareFile = native ? null : shareableBackupFile(json, filename);
  const st = { status: null, msg: '', pendingDownload: false, pendingCopy: null, showText: false, nativeBusy: false, showParts: false, copied: new Set() };
  const canCopyWhole = json.length <= 400000;        // darüber verschluckt die Zwischenablage den Text auf manchen Geräten still
  // Große Backups in Teilen kopieren: Android verschluckt Texte ab ca. 1 MB in Zwischenablage/Teilen still
  const PART = 150000;
  const parts = json.length > PART ? Array.from({ length: Math.ceil(json.length / PART) }, (_, i) => json.slice(i * PART, (i + 1) * PART)) : null;
  // Als Text teilen (wenn Dateien nicht gehen) – nur für kleinere Backups, sonst kommt beim Empfänger nichts an
  const canShareText = !native && !shareFile && typeof navigator.share === 'function' && json.length < 400000;
  const done = (msg) => {
    st.status = 'ok';
    st.msg = msg;
    st.pendingDownload = false;
    st.pendingCopy = null;
    if (countsAsBackup) markBackupDone();
    haptic('success');
  };
  const fail = (msg) => { st.status = 'error'; st.msg = msg; haptic('warn'); };

  const body = () => html`
    ${intro ? html`<p class="form-intro" style="margin-bottom:14px">${intro}</p>` : ''}
    ${st.status ? html`
      <div class="${cls('notice', st.status === 'error' && 'notice--warn', st.status === 'ok' && 'notice--ok')}" role="status">
        ${icon(st.status === 'ok' ? 'check' : 'alert')}<div class="notice-text"><b>${st.status === 'ok' ? 'Gesichert' : 'Hat nicht geklappt'}</b><span>${st.msg}</span></div>
      </div>` : ''}
    ${st.pendingDownload ? html`
      <div class="notice bk-confirm" role="status">
        ${icon('download')}
        <div class="notice-text"><b>Download angestoßen</b><span>Ist „${filename}“ in deinen Downloads bzw. in „Dateien“ angekommen?</span></div>
      </div>
      <div class="btn-row bk-confirm-btns">
        <button type="button" class="btn btn--primary" data-bk="dl-yes">${icon('check')}Ja, Datei ist da</button>
        <button type="button" class="btn btn--soft" data-bk="dl-no">Nein</button>
      </div>` : ''}
    ${st.pendingCopy ? html`
      <div class="notice bk-confirm" role="status">
        ${icon('copy')}
        <div class="notice-text"><b>${st.pendingCopy === 'parts' ? `Alle ${parts.length} Teile kopiert` : 'Text kopiert'} – noch nicht gesichert</b><span>${st.pendingCopy === 'parts'
          ? 'Liegen alle Teile der Reihe nach in einer Notiz?'
          : 'Jetzt in eine Notiz oder Nachricht an dich selbst einfügen. Ist der Text dort angekommen?'}</span></div>
      </div>
      <div class="btn-row bk-confirm-btns">
        <button type="button" class="btn btn--primary" data-bk="copy-yes">${icon('check')}Ja, eingefügt</button>
        <button type="button" class="btn btn--soft" data-bk="copy-no">Noch nicht</button>
      </div>` : ''}
    ${inWebView && !native ? html`
      <div class="notice notice--warn" style="margin-bottom:12px">${icon('info')}<div class="notice-text"><b>Android-App ohne Speicher-Brücke</b><span>Diese App-Hülle kann keine Dateien herunterladen. Nutze „Als Text kopieren“ – oder öffne IRONLOG im Browser (walter-schalter.github.io/Gym-Tracker). Dafür bräuchte die App-Hülle eine Speicher-Brücke.</span></div></div>` : ''}
    <div class="btn-stack" style="margin-top:${st.status || st.pendingDownload || st.pendingCopy ? '14px' : '0'}">
      ${native ? html`<button type="button" class="btn btn--primary btn--lg" data-bk="native" ${st.nativeBusy ? raw('disabled') : ''}>${icon('file')}${st.nativeBusy ? 'Speicherort wählen …' : 'Als Datei speichern'}</button>` : ''}
      ${!native && canSavePicker() ? html`<button type="button" class="btn btn--primary btn--lg" data-bk="save">${icon('file')}Speichern unter …</button>` : ''}
      ${shareFile ? html`<button type="button" class="btn ${canSavePicker() ? 'btn--soft' : 'btn--primary'} btn--lg" data-bk="share">${icon('share')}Teilen / in Dateien sichern</button>` : ''}
      ${native || inWebView || (App.isIos && App.isStandalone && shareFile) ? '' : html`<button type="button" class="btn ${canSavePicker() || shareFile ? 'btn--soft' : 'btn--primary'} btn--lg" data-bk="download">${icon('download')}Herunterladen</button>`}
      ${canShareText ? html`<button type="button" class="btn btn--soft btn--lg" data-bk="share-text">${icon('share')}Als Text teilen</button>` : ''}
      ${canCopyWhole ? html`<button type="button" class="btn ${inWebView && !native && !parts ? 'btn--primary' : 'btn--soft'} btn--lg" data-bk="copy">${icon('copy')}Als Text kopieren</button>` : ''}
      ${parts ? html`<button type="button" class="btn ${inWebView && !native ? 'btn--primary' : 'btn--soft'} btn--lg" data-bk="parts">${icon('layers')}In ${parts.length} Teilen kopieren</button>` : ''}
    </div>
    ${parts && st.showParts ? html`
      <div class="bk-parts">
        <p class="hint">Teile der Reihe nach kopieren und nacheinander in <b>eine</b> Notiz einfügen. Zum Laden alles zusammen unter „Backup als Text einfügen“ einfügen.</p>
        <div class="bk-parts-grid">
          ${parts.map((_, i) => html`<button type="button" class="${cls('btn btn--soft bk-part', st.copied.has(i) && 'is-done')}" data-bk="part" data-i="${i}">
            ${st.copied.has(i) ? icon('check') : ''}Teil ${i + 1}/${parts.length}</button>`)}
        </div>
      </div>` : ''}
    <button type="button" class="text-btn text-btn--muted bk-showtext" data-bk="text">${st.showText ? 'Text ausblenden' : 'Backup-Text anzeigen (zum manuellen Markieren)'}</button>
    ${st.showText ? html`<textarea class="backup-area" readonly aria-label="Backup als Text">${json.length > 400000 ? json.slice(0, 400000) + '\n… (gekürzt – bitte „Als Text kopieren“ oder eine Datei nutzen)' : json}</textarea>` : ''}`;

  Sheets.open({
    title,
    subtitle: subtitle || `${fmtNum(sizeKb, 0)} KB · ${filename}`,
    body: body(),
    onMount(el, handle) {
      const rerender = () => { if (!handle.closed) handle.setBody(body()); };
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-bk]');
        if (!b) return;
        e.preventDefault();
        const what = b.dataset.bk;
        if (what === 'native') {
          // Android-App: Speichern-Dialog des Systems (Speicherzugriffs-Framework) über die Brücke
          if (!native || st.nativeBusy) return;
          st.nativeBusy = true;
          nativeSaveCallback = (ok, info) => {
            st.nativeBusy = false;
            if (ok) done(`Gespeichert${info ? ` als „${info}“` : ''}.`);
            else if (info !== 'abgebrochen') fail(info || 'Speichern fehlgeschlagen. Bitte „Als Text kopieren“ nutzen.');
            rerender();
          };
          try { native.saveFile(filename, 'application/json', json); }
          catch (err) { nativeSaveCallback = null; st.nativeBusy = false; fail('Die App-Brücke hat nicht reagiert. Bitte „Als Text kopieren“ nutzen.'); }
          rerender();
          // Wächter: Ist die App wieder sichtbar und meldet sich die Brücke 8 s lang nicht, wird der Knopf freigegeben.
          // (Solange der Speichern-Dialog offen ist, ist die Seite verdeckt – dann läuft die Zeit nicht.)
          let visibleSince = Date.now();
          const onVis = () => { visibleSince = Date.now(); };
          document.addEventListener('visibilitychange', onVis);
          const watch = setInterval(() => {
            if (!st.nativeBusy || handle.closed) { clearInterval(watch); document.removeEventListener('visibilitychange', onVis); return; }
            if (document.visibilityState === 'visible' && Date.now() - visibleSince > 8000) {
              st.nativeBusy = false;
              fail('Keine Rückmeldung der App. Bitte noch einmal versuchen oder den Text kopieren.');
              rerender();
            }
          }, 1000);
          return;
        }
        if (what === 'save') {
          // Synchron im Tipp starten (Nutzeraktion), Erfolg erst nach dem Schreiben melden
          let picker;
          try {
            picker = window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'IRONLOG Backup', accept: { 'application/json': ['.json'] } }] });
          } catch (err) { fail('„Speichern unter …“ wird hier nicht unterstützt – bitte „Herunterladen“ oder „Teilen“ nutzen.'); rerender(); return; }
          picker.then(async (fh) => {
            const w = await fh.createWritable();
            await w.write(new Blob([json], { type: 'application/json' }));
            await w.close();
            done(`Gespeichert als „${fh.name || filename}“.`);
            rerender();
          }).catch((err) => {
            if (err && err.name === 'AbortError') return;          // abgebrochen – keine Meldung
            fail('Speichern fehlgeschlagen. Bitte „Herunterladen“ oder „Als Text kopieren“ nutzen.');
            rerender();
          });
        } else if (what === 'share') {
          if (!shareFile) return;
          // Wichtig: synchron im Tipp aufrufen – nach einem await verwerfen Browser die Berechtigung
          let p;
          try { p = navigator.share({ files: [shareFile], title: 'IRONLOG Backup' }); } catch (err) { p = Promise.reject(err); }
          p.then(() => { done('Über das Teilen-Menü gesichert.'); rerender(); })
            .catch((err) => {
              if (err && err.name === 'AbortError') return;          // Teilen abgebrochen – keine Meldung
              fail('Das Teilen-Menü hat die Datei nicht angenommen. Bitte „Herunterladen“ oder „Als Text kopieren“ nutzen.');
              rerender();
            });
        } else if (what === 'download') {
          if (downloadTextFile(filename, json)) {
            st.status = null;
            st.pendingDownload = true;
          } else {
            fail('Der Browser lässt hier keinen Download zu. Bitte „Teilen“ oder „Als Text kopieren“ nutzen.');
          }
          rerender();
        } else if (what === 'dl-yes') {
          done(`„${filename}“ ist gespeichert.`);
          rerender();
        } else if (what === 'dl-no') {
          st.pendingDownload = false;
          fail(shareFile
            ? 'Dann bitte „Teilen / in Dateien sichern“ nutzen – dort „In Dateien sichern“ bzw. Google Drive wählen – oder den Text kopieren.'
            : 'Dann bitte „Als Text kopieren“ nutzen und den Text z. B. in eine Notiz oder Nachricht an dich selbst einfügen.');
          rerender();
        } else if (what === 'copy') {
          copyTextAsync(json, el).then((ok) => {
            if (ok) { st.status = null; st.pendingCopy = 'whole'; haptic(); }
            else fail('Kopieren nicht möglich. Bitte „Backup-Text anzeigen“ und den Text manuell markieren.');
            rerender();
          });
        } else if (what === 'copy-yes') {
          done(st.pendingCopy === 'parts'
            ? `Alle ${parts.length} Teile liegen in deiner Notiz.`
            : 'Backup-Text liegt in deiner Notiz bzw. Nachricht.');
          rerender();
        } else if (what === 'copy-no') {
          st.pendingCopy = null;
          st.status = null;
          rerender();
        } else if (what === 'text') {
          st.showText = !st.showText;
          rerender();
        } else if (what === 'parts') {
          st.showParts = !st.showParts;
          rerender();
        } else if (what === 'part') {
          const i = Number(b.dataset.i);
          copyTextAsync(parts[i], el).then((ok) => {
            if (!ok) { fail(`Teil ${i + 1} konnte nicht kopiert werden – bitte nochmal tippen.`); rerender(); return; }
            st.copied.add(i);
            haptic();
            st.status = null;
            if (st.copied.size === parts.length) st.pendingCopy = 'parts';
            rerender();
          });
        } else if (what === 'share-text') {
          let pr;
          try { pr = navigator.share({ title: 'IRONLOG Backup', text: json }); } catch (err) { pr = Promise.reject(err); }
          pr.then(() => { done('Als Text geteilt.'); rerender(); }).catch((err) => {
            if (err && err.name === 'AbortError') return;
            fail('Teilen nicht möglich. Bitte „Als Text kopieren“ nutzen.');
            rerender();
          });
        }
      });
    }
  });
}

/** Text in die Zwischenablage; true nur bei bestätigtem Erfolg. Große Texte ohne sichtbares Textfeld. */
function copyTextAsync(text, scope = document.body) {
  const legacy = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
      scope.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) { return false; }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(() => true, () => legacy());
  }
  return Promise.resolve(legacy());
}

/** Für ältere Aufrufer: Teilen-/Speichern-Dialog statt stiller Automatik. */
function shareBackupFile(json, filename) {
  openBackupSaveSheet({ json, filename, title: 'Datei sichern', countsAsBackup: false });
}

function copyText(text, fallbackEl = null) {
  copyTextAsync(text, (fallbackEl && fallbackEl.parentNode) || document.body).then((ok) => {
    if (ok) toast('Text kopiert', { type: 'success' });
    else toast('Kopieren nicht möglich – bitte den Text manuell markieren.', { type: 'warn' });
  });
}

Actions['backup-export'] = () => {
  // Kompakt (ohne Einrückung): deutlich kleiner, schneller zu teilen und zu kopieren – Import liest beides
  const json = JSON.stringify(buildBackupPayload());
  const filename = `ironlog-backup-${todayIso()}.json`;
  const sizeKb = Math.max(1, Math.round(new Blob([json]).size / 1024));
  openBackupSaveSheet({
    json, filename,
    title: 'Backup erstellen',
    subtitle: `${plural(S.sessions.length, 'Eintrag', 'Einträge')} im Verlauf · ${plural(Nutri.log.length, 'Ernährungseintrag', 'Ernährungseinträge')} · ${fmtNum(sizeKb, 0)} KB`,
    intro: (Nutri.loaded ? '' : 'Achtung: Die Ernährungsdaten konnten gerade nicht gelesen werden und fehlen in diesem Backup. ') + 'Das Backup enthält Verlauf, Trainingsplan, Übungen, Geräte, Ziele, Ernährung und Körper-Check-ins. Bewahre es außerhalb dieses Geräts auf, z. B. in Google Drive oder per Nachricht an dich selbst. Als gesichert zählt es erst, wenn das Speichern bestätigt ist.'
  });
};

/* ---------- Backup laden ----------------------------------------------------------- */
async function startImport(text) {
  const res = parseBackup(text);
  if (!res.ok) {
    await choiceDialog({
      title: 'Backup konnte nicht gelesen werden',
      iconName: 'alert',
      danger: true,
      message: res.error,
      options: [{ value: 'ok', label: 'Verstanden', kind: 'soft' }]
    });
    return false;
  }
  if (res.data.nutrition && (res.data.nutrition.entries.length || (res.data.nutrition.weights || []).length)) {
    const way = await choiceDialog({
      title: 'Wie soll das Backup geladen werden?',
      iconName: 'upload',
      message: 'Du kannst alles ersetzen oder nur Ernährung und Körper-Check-ins zu deinen jetzigen Daten hinzufügen.',
      options: [
        { value: 'merge', label: 'Nur Ernährung & Körper hinzufügen', kind: 'primary' },
        { value: 'replace', label: 'Alles ersetzen (Training + Ernährung)', kind: 'soft' },
        { value: 'cancel', label: 'Abbrechen', kind: 'ghost' }
      ]
    });
    if (way === 'merge') { openNutritionImport({ presetText: text, presetName: 'Backup' }); return false; }
    if (way !== 'replace') return false;
  }
  const c = res.counts;
  const exported = res.exportedAt && !Number.isNaN(Date.parse(res.exportedAt)) ? fmtDate(toIso(new Date(res.exportedAt)), 'numeric') : null;
  const ok = await confirmDialog({
    title: 'Backup wiederherstellen?',
    iconName: 'upload',
    danger: true,
    message: `Alle aktuellen Daten auf diesem Gerät werden durch das Backup${exported ? ` vom ${exported}` : ''} ersetzt.`,
    details: html`
      <ul class="confirm-list">
        <li><span>Einträge im Verlauf</span><b>${S.sessions.length} → ${c.sessions}</b></li>
        <li><span>Übungen</span><b>${S.exercises.length} → ${c.exercises}</b></li>
        <li><span>Geräte</span><b>${S.machines.length} → ${c.machines}</b></li>
        <li><span>Trainingstage</span><b>${S.splits.length} → ${c.splits}</b></li>
        ${c.nutriEntries === null
          ? html`<li><span>Ernährung</span><b>bleibt unverändert</b></li>`
          : html`<li><span>Ernährungseinträge</span><b>${Nutri.log.length} → ${c.nutriEntries}</b></li>
                 <li><span>Lebensmittel</span><b>${Nutri.foods.length} → ${c.foods}</b></li>
                 <li><span>Körper-Check-ins</span><b>${c.weights === null ? 'bleiben unverändert' : `${Nutri.weights.length} → ${c.weights}`}</b></li>`}
      </ul>
      ${res.dropped > 0 ? html`<p class="hint" style="margin:-8px 0 20px">${plural(res.dropped, 'beschädigter Datensatz wird', 'beschädigte Datensätze werden')} übersprungen.</p>` : ''}`,
    confirmLabel: 'Daten ersetzen'
  });
  if (!ok) return false;
  try {
    await applyBackup(res.data);
  } catch (e) {
    reportError(e, 'import');
    return false;
  }
  S.ui.historyOpen.clear();
  S.ui.planOpen.clear();
  S.ui.libOpen.clear();
  S.ui.folds.clear();
  S.ui.prog.exerciseId = null;
  S.ui.prog.weekMonday = null;
  S.ui.prog.compareMonday = null;
  S.ui.prog.exFilter = 'all';
  S.ui.prog.exOpen.clear();
  S.ui.prog.grpClosed.clear();
  S.ui.nutri.open.clear();
  Sheets.closeAll();
  switchTab('workout');
  toast(`Backup geladen · ${plural(c.sessions, 'Eintrag', 'Einträge')}`, { type: 'success' });
  return true;
}

Changes['backup-file'] = (el) => {
  const file = el.files && el.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => { el.value = ''; startImport(String(reader.result || '')).catch((e) => reportError(e, 'import')); };
  reader.onerror = () => { el.value = ''; toast('Die Datei konnte nicht gelesen werden.', { type: 'error' }); };
  reader.readAsText(file);
};

Actions['backup-paste'] = async () => {
  const values = await formSheet({
    title: 'Backup als Text einfügen',
    submitLabel: 'Backup prüfen',
    fields: [{ name: 'json', label: 'Backup-Text', type: 'textarea', placeholder: '{"app":"IRONLOG_GYM_TRACKER", …}', required: true, rows: 7, hint: 'Füge den kompletten kopierten Text ein. In Teilen kopiert? Alle Teile der Reihe nach in dieses Feld einfügen – Zeilenumbrüche dazwischen sind egal. Vor dem Ersetzen siehst du eine Zusammenfassung.' }]
  });
  if (values) await startImport(values.json);
};

/* ---------- Sicherung vor dem Update / Ersatzspeicher-Fund ---------------------------- */
Actions['preupdate-open'] = async () => {
  const snap = await Storage.getMeta('preUpdateSnapshot');
  if (!snap || !snap.payload) { S.preUpdate = null; renderView('data'); return; }
  const json = JSON.stringify(snap.payload, null, 2);
  const date = toIso(new Date(snap.takenAt));
  Sheets.open({
    title: 'Sicherung vor dem Update',
    subtitle: `Stand vom ${fmtDate(date, 'long')}`,
    body: html`
      <p class="form-intro" style="margin-bottom:16px">Beim ersten Start dieser Version wurde der komplette vorherige Datenstand automatisch gesichert. Deine Daten wurden unverändert übernommen – die Sicherung ist nur ein zusätzliches Netz.</p>
      <div class="btn-stack">
        <button type="button" class="btn btn--primary btn--lg" data-pu="file">${icon('share')}Als Datei sichern</button>
        <button type="button" class="btn btn--soft btn--lg" data-pu="restore">${icon('undo')}Diesen Stand wiederherstellen</button>
        <button type="button" class="btn btn--ghost btn--lg" data-pu="remove">Sicherung entfernen</button>
      </div>`,
    onMount(el, handle) {
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-pu]');
        if (!b) return;
        if (b.dataset.pu === 'file') {
          openBackupSaveSheet({ json, filename: `ironlog-vor-update-${date}.json`, title: 'Sicherung vor dem Update', countsAsBackup: false });
        } else if (b.dataset.pu === 'restore') {
          const n = ((snap.payload.data || {}).sessions || []).length;
          const ok = await confirmDialog({
            title: 'Stand vor dem Update wiederherstellen?',
            iconName: 'undo',
            danger: true,
            message: `Alle aktuellen Daten auf diesem Gerät werden durch den gesicherten Stand vom ${fmtDate(date, 'numeric')} ersetzt – unverändert, Datensatz für Datensatz. Alles, was du seitdem eingetragen hast, geht dabei verloren.`,
            details: html`<ul class="confirm-list"><li><span>Einträge im Verlauf</span><b>${S.sessions.length} → ${n}</b></li></ul>`,
            confirmLabel: 'Gesicherten Stand zurückspielen'
          });
          if (!ok) return;
          try {
            await restorePreUpdateSnapshot(snap);
          } catch (err) {
            reportError(err, 'restore-snapshot');
            return;
          }
          window.location.reload();
        } else if (b.dataset.pu === 'remove') {
          const ok = await confirmDialog({
            title: 'Sicherung entfernen?',
            iconName: 'trash',
            danger: true,
            message: 'Die automatische Sicherung des Standes vor dem Update wird gelöscht. Deine aktuellen Daten bleiben unverändert.',
            confirmLabel: 'Sicherung entfernen'
          });
          if (!ok) return;
          S.preUpdate = null;
          Storage.bg(Storage.setMeta('preUpdateSnapshot', null));
          handle.close();
          renderView('data');
          toast('Sicherung entfernt');
        }
      });
    }
  });
};

Actions['ls-rescue'] = async () => {
  const o = S.lsOrphans;
  if (!o) return;
  const dates = o.sessions.map((s) => s.date).sort();
  const choice = await choiceDialog({
    title: `${plural(o.sessions.length, 'Eintrag', 'Einträge')} übernehmen?`,
    iconName: 'history',
    message: `Zeitraum: ${fmtDate(dates[0], 'numeric')} bis ${fmtDate(dates[dates.length - 1], 'numeric')}. Die Einträge werden zusätzlich in deinen Verlauf aufgenommen – es wird nichts ersetzt oder gelöscht.`,
    options: [
      { value: 'adopt', label: 'In den Verlauf übernehmen', kind: 'primary' },
      { value: 'dismiss', label: 'Nicht übernehmen und ausblenden', kind: 'soft' },
      { value: 'later', label: 'Später entscheiden', kind: 'ghost' }
    ]
  });
  if (choice === 'adopt') {
    const n = adoptLocalStorageOrphans();
    refreshPristineDraft();
    renderView('data');
    toast(`${plural(n, 'Eintrag', 'Einträge')} übernommen`, { type: 'success' });
  } else if (choice === 'dismiss') {
    dismissLocalStorageOrphans();
    renderView('data');
  }
};

/* ---------- App ---------------------------------------------------------------------- */
Actions['install-app'] = async () => {
  const p = App.installPrompt;
  if (!p) return;
  p.prompt();
  try {
    const { outcome } = await p.userChoice;
    if (outcome === 'accepted') App.installPrompt = null;
  } catch (_) { /* egal */ }
  renderView('data');
};

Actions['install-help'] = () => {
  Sheets.open({
    title: 'Als App installieren',
    body: App.isIos ? html`
      <ol class="steps">
        <li>Öffne diese Seite in <b>Safari</b>.</li>
        <li>Tippe auf <b>Teilen</b> (Quadrat mit Pfeil nach oben).</li>
        <li>Wähle <b>„Zum Home-Bildschirm“</b> und bestätige mit <b>Hinzufügen</b>.</li>
      </ol>
      <p class="hint" style="margin-top:16px">Wichtig: Die App auf dem Home-Bildschirm hat auf dem iPhone einen eigenen Speicher. Wenn du schon im Browser Einheiten eingetragen hast, erstelle vorher ein Backup und lade es in der installierten App.</p>` : html`
      <ol class="steps">
        <li>Öffne das <b>Browser-Menü</b> (meist ⋮ oben rechts).</li>
        <li>Wähle <b>„App installieren“</b> bzw. <b>„Zum Startbildschirm hinzufügen“</b>.</li>
        <li>Bestätige – IRONLOG erscheint wie eine normale App.</li>
      </ol>
      <p class="hint" style="margin-top:16px">Die Installation funktioniert, wenn die Seite über eine sichere Adresse (https) geöffnet ist.</p>`
  });
};

Actions['app-reload'] = () => { restartApp(); };

/* ---------- Werkzeuge ---------------------------------------------------------------- */
Actions['demo-toggle'] = async () => {
  if (hasDemoSessions()) {
    const n = removeDemoSessions();
    if (S.draft && S.draft.editingSessionId && !S.sessions.some((s) => s.id === S.draft.editingSessionId)) openDay(todayIso());
    else refreshPristineDraft();
    Persist.draftNow();
    renderView('data');
    toast(`${plural(n, 'Demo-Eintrag', 'Demo-Einträge')} entfernt`);
    return;
  }
  const ok = await confirmDialog({
    title: 'Demo-Verlauf laden?',
    iconName: 'flask',
    message: 'Es werden 32 Beispiel-Einträge der letzten Wochen in deinen Verlauf eingefügt. Sie sind als „Demo“ markiert und lassen sich hier jederzeit wieder entfernen – deine echten Einheiten bleiben unberührt.',
    confirmLabel: 'Demo-Verlauf laden'
  });
  if (!ok) return;
  const n = seedDemoSessions();
  refreshPristineDraft();
  Persist.draftNow();
  renderView('data');
  toast(`${plural(n, 'Demo-Eintrag', 'Demo-Einträge')} geladen`, { type: 'success' });
};

Actions['clear-sessions'] = async () => {
  const choice = await choiceDialog({
    title: `Alle ${S.sessions.length} Einträge löschen?`,
    iconName: 'trash',
    danger: true,
    message: 'Der komplette Verlauf inklusive aller abgehakten Tage und angefangenen Entwürfe wird gelöscht. Plan, Übungen und Geräte bleiben erhalten. Das lässt sich nicht rückgängig machen.',
    options: [
      { value: 'backup', label: 'Zuerst Backup erstellen', kind: 'soft' },
      { value: 'delete', label: 'Alle Einträge löschen', kind: 'danger' },
      { value: 'cancel', label: 'Abbrechen', kind: 'ghost' }
    ]
  });
  if (choice === 'backup') { Actions['backup-export'](); return; }
  if (choice !== 'delete') return;
  await clearAllSessions();
  S.ui.historyOpen.clear();
  renderView('data');
  toast('Alle Einträge gelöscht');
};

Actions['factory-reset'] = async () => {
  const first = await choiceDialog({
    title: 'Alles zurücksetzen?',
    iconName: 'alert',
    danger: true,
    message: 'Verlauf, Trainingsplan, Übungen, Geräte, Wochenziele und alle Ernährungsdaten werden gelöscht; der mitgelieferte Start-Plan wird wiederhergestellt.',
    options: [
      { value: 'backup', label: 'Zuerst Backup erstellen', kind: 'soft' },
      { value: 'next', label: 'Weiter zum Zurücksetzen', kind: 'danger-soft' },
      { value: 'cancel', label: 'Abbrechen', kind: 'ghost' }
    ]
  });
  if (first === 'backup') { Actions['backup-export'](); return; }
  if (first !== 'next') return;
  const sure = await confirmDialog({
    title: 'Wirklich alles löschen?',
    iconName: 'trash',
    danger: true,
    message: 'Dieser Schritt lässt sich nicht rückgängig machen.',
    confirmLabel: 'Ja, alles zurücksetzen'
  });
  if (!sure) return;
  await factoryReset();
  S.ui.historyOpen.clear();
  S.ui.planOpen.clear();
  S.ui.libOpen.clear();
  S.ui.folds.clear();
  S.ui.prog.exerciseId = null;
  S.ui.prog.weekMonday = null;
  S.ui.prog.compareMonday = null;
  S.ui.prog.exFilter = 'all';
  S.ui.prog.exOpen.clear();
  S.ui.prog.grpClosed.clear();
  switchTab('workout');
  toast('IRONLOG wurde zurückgesetzt');
};

/* ==========================================================================
   14 · ERNÄHRUNG
   Eigenständiges Modul: Lebensmittel (Produkte und Netto-Analysen), Tages-
   einträge und persönliche Tagesziele. Nutzt dieselbe Infrastruktur wie der
   Trainings-Kern (Speicher, Sheets, Morphing, Backup), ist fachlich aber
   unabhängig davon.

   Speicher: drei Einträge im vorhandenen „meta“-Speicher – bewusst OHNE
   Versionssprung der Datenbank (ein Sprung würde ältere, noch offene Fenster
   bzw. eine zurückgespielte Vorversion aussperren):
     nutriFoods  – [Lebensmittel]   nutriLog – [Einträge]   nutriGoals – [Ziele ab Datum]
   Jede Änderung wird als Operation in EINER Transaktion auf den gespeicherten
   Stand angewendet (lesen → ändern → schreiben). Zwei offene Fenster können
   sich dadurch keine Einträge gegenseitig überschreiben.

   Einträge speichern eine Kopie der 100-g-Werte. Wird ein Produkt später
   korrigiert, bleiben frühere Tage dadurch unverändert.
   Fotos/Kamerabilder werden nie gespeichert – der Scanner liest nur die Zahl.
   ========================================================================== */

const NUTRI_KEYS = ['kcal', 'carbs', 'protein', 'fat', 'fiber'];
const NUTRI_META = {
  kcal: { label: 'Kalorien', short: 'Kalorien', unit: 'kcal', digits: 0, max: 900 },
  carbs: { label: 'Kohlenhydrate', short: 'KH', unit: 'g', digits: 1, max: 100 },
  protein: { label: 'Eiweiß', short: 'Eiweiß', unit: 'g', digits: 1, max: 100 },
  fat: { label: 'Fett', short: 'Fett', unit: 'g', digits: 1, max: 100 },
  fiber: { label: 'Ballaststoffe', short: 'Ballaststoffe', unit: 'g', digits: 1, max: 100 }
};
const NUTRI_MAX_GRAMS = 5000;            // ein Tagebuch-Eintrag
const RECIPE_MAX_GRAMS = 50000;          // Zutat bzw. fertiges Gericht einer Netto-Analyse (Meal-Prep)
const OFF_TIMEOUT_MS = 9000;
const ZXING_SRC = 'vendor/zxing-browser.min.js';   // liegt im Repo und im Offline-Cache (sw.js) – kein CDN
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const r1 = (v) => Math.round((Number(v) || 0) * 10) / 10;
const nowHHMM = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
/** Nährwert formatiert: kcal ohne, Gramm mit einer Nachkommastelle. */
const fmtN = (key, v) => fmtNum(key === 'kcal' ? Math.round(Number(v) || 0) : r1(v), NUTRI_META[key].digits);
const fmtG = (g) => `${fmtNum(r1(g), 1)} g`;

function emptyTotals() { return { kcal: 0, carbs: 0, protein: 0, fat: 0, fiber: 0 }; }

/** Nicht negative Zahl aus beliebiger Eingabe (null = leer bzw. unlesbar). */
function nonNeg(v, max = Infinity) {
  const n = parseNum(v);
  if (n === null || n < 0) return null;
  return Math.min(n, max);
}

/** loose: Schnell-Einträge/-Gerichte (Werte je Portion statt je 100 g) dürfen größer sein. */
function normPer100(p, loose = false) {
  const src = p && typeof p === 'object' ? p : {};
  const out = {};
  for (const k of NUTRI_KEYS) out[k] = r1(nonNeg(src[k], loose ? (k === 'kcal' ? 9000 : 1000) : NUTRI_META[k].max) || 0);
  return out;
}

function normPortion(p) {
  if (!p || typeof p !== 'object') return null;
  const grams = nonNeg(p.grams, RECIPE_MAX_GRAMS);       // „Ganzes Gericht“ kann über 5 kg liegen
  const label = str(p.label).trim().slice(0, 40);
  if (!grams || !label) return null;
  return { id: str(p.id) || uid('por'), label, grams: r1(grams) };
}

function normRecipeItem(it) {
  if (!it || typeof it !== 'object') return null;
  const grams = nonNeg(it.grams, RECIPE_MAX_GRAMS);
  if (!grams) return null;
  return { name: str(it.name).trim().slice(0, 80) || 'Zutat', foodId: str(it.foodId), grams: r1(grams), per100: normPer100(it.per100) };
}

function normFood(f) {
  if (!f || typeof f !== 'object' || !f.id) return null;
  const name = str(f.name).trim().slice(0, 80);
  if (!name) return null;
  const out = {
    id: str(f.id),
    kind: f.kind === 'recipe' ? 'recipe' : 'product',
    name,
    brand: str(f.brand).trim().slice(0, 60),
    barcode: str(f.barcode).replace(/\D/g, '').slice(0, 20),
    per100: normPer100(f.per100, f.quick === true),
    portions: dedupeById((Array.isArray(f.portions) ? f.portions : []).map(normPortion).filter(Boolean)).slice(0, 12),
    createdAt: Number.isFinite(Number(f.createdAt)) ? Number(f.createdAt) : Date.now(),
    updatedAt: Number.isFinite(Number(f.updatedAt)) ? Number(f.updatedAt) : 0,
    lastUsedAt: Number.isFinite(Number(f.lastUsedAt)) ? Number(f.lastUsedAt) : 0,
    uses: Math.max(0, parseInt(f.uses, 10) || 0)
  };
  if (f.quick === true && out.kind === 'product') out.quick = true;
  if (out.kind === 'recipe' && f.recipe && typeof f.recipe === 'object') {
    const items = (Array.isArray(f.recipe.items) ? f.recipe.items : []).map(normRecipeItem).filter(Boolean);
    const net = nonNeg(f.recipe.netWeight, NUTRI_MAX_GRAMS * 10);
    out.recipe = { items, netWeight: net ? r1(net) : r1(items.reduce((n, it) => n + it.grams, 0)) };
  }
  return out;
}

function normNutriEntry(e) {
  if (!e || typeof e !== 'object' || !e.id || !isValidIso(e.date)) return null;
  const grams = nonNeg(e.grams, NUTRI_MAX_GRAMS);
  if (!grams) return null;
  const out = {
    id: str(e.id),
    date: e.date,
    time: TIME_RE.test(e.time) ? e.time : '12:00',
    createdAt: Number.isFinite(Number(e.createdAt)) ? Number(e.createdAt) : isoTs(e.date),
    foodId: str(e.foodId),
    name: str(e.name).trim().slice(0, 80) || 'Lebensmittel',
    grams: r1(grams),
    per100: normPer100(e.per100, e.quick === true)
  };
  if (str(e.brand).trim()) out.brand = str(e.brand).trim().slice(0, 60);
  if (e.kind === 'recipe') out.kind = 'recipe';
  if (e.quick === true) out.quick = true;
  if (e.portion && typeof e.portion === 'object' && str(e.portion.label).trim()) {
    out.portion = { label: str(e.portion.label).trim().slice(0, 40), count: Math.round(clamp(Number(e.portion.count) || 1, 0.01, 99) * 100) / 100 };
  }
  return out;
}

function normGoalValue(k, raw0) {
  const v = nonNeg(k === 'kcal' ? parseKcal(raw0) : raw0, k === 'kcal' ? 20000 : 2000);
  return v ? (k === 'kcal' ? Math.round(v) : r1(v)) : null;
}

/**
 * Ziel-Datensatz ab einem Datum. Optional mit eigenem Ziel für Trainingstage:
 * trainOn = true → an Trainingstagen gelten die Werte aus train (leeres Feld = Wert wie an Ruhetagen).
 */
function normGoal(g) {
  if (!g || typeof g !== 'object' || !isValidIso(g.from)) return null;
  const out = { from: g.from };
  for (const k of NUTRI_KEYS) out[k] = normGoalValue(k, g[k]);
  const src = g.train && typeof g.train === 'object' ? g.train : {};
  out.train = {};
  for (const k of NUTRI_KEYS) out.train[k] = normGoalValue(k, src[k]);
  out.trainOn = g.trainOn === true;
  return out;
}

/**
 * Wurde an einem Tag trainiert? Maßgeblich ist der Trainings-Log: eine Einheit mit Übungen → Trainingstag,
 * ein abgehakter Ruhetag → Ruhetag. Ohne Log zählt für heute (und künftige Tage) der Wochenplan – vergangene
 * Tage ohne Einheit gelten als Ruhetag.
 */
function isTrainingDay(date) {
  const logs = Idx.sessionsOn(date);
  if (logs.some(isWorkoutSession)) return true;
  if (logs.some((x) => x.isRestDay)) return false;
  if (date === todayIso() && S.draft && S.draft.date === date && Array.isArray(S.draft.entries) &&
      S.draft.entries.some((e) => Array.isArray(e.sets) && e.sets.some((st) => st.completed))) return true;
  if (date < todayIso()) return false;
  const wd = weekdayOf(date);
  return S.splits.some((sp) => splitWeekdays(sp).has(wd));
}

/** Zeitlich sortierte, eindeutige Ziel-Liste (je Datum höchstens ein Eintrag). */
function normGoalList(list) {
  const byFrom = new Map();
  for (const g of (Array.isArray(list) ? list : []).map(normGoal).filter(Boolean)) byFrom.set(g.from, g);
  return Array.from(byFrom.values()).sort((a, b) => a.from.localeCompare(b.from));
}

/** Werte eines Eintrags (100-g-Werte × Menge). */
function entryValues(e) {
  const f = (Number(e.grams) || 0) / 100;
  const out = {};
  for (const k of NUTRI_KEYS) out[k] = (Number(e.per100 && e.per100[k]) || 0) * f;
  return out;
}
function sumEntries(list) {
  const t = emptyTotals();
  for (const e of list) {
    const v = entryValues(e);
    for (const k of NUTRI_KEYS) t[k] += v[k];
  }
  return t;
}
function valuesFor(per100, grams) {
  const f = (Number(grams) || 0) / 100;
  const out = {};
  for (const k of NUTRI_KEYS) out[k] = (Number(per100[k]) || 0) * f;
  return out;
}


/* ---------- Körpergewicht: reine Berechnungen (ohne DOM, getestet in tests/) ------------- */
const KCAL_PER_KG = 7700;
const WEIGHT_MIN = 25;
const WEIGHT_MAX = 400;

const CM_MIN = 10;
const CM_MAX = 300;
/**
 * Umfänge: Hals ein Wert; Brust, Schultern, Taille, Hüfte, Oberarm, Unterarm, Oberschenkel, Unterschenkel entspannt (_r)
 * und angespannt (_t). Ältere Check-ins mit nur einem Taillen-/Hüftwert zählen als entspannt (waist → waist_r).
 * Arme und Beine wahlweise für beide Seiten zusammen oder links/rechts getrennt (L/R).
 */
const BODY_SINGLE = [['neck', 'Hals']];
const BODY_PAIRS = [['chest', 'Brust', false], ['shoulders', 'Schultern', false], ['waist', 'Taille', false], ['hip', 'Hüfte', false], ['arm', 'Oberarm', true], ['forearm', 'Unterarm', true], ['thigh', 'Oberschenkel', true], ['calf', 'Unterschenkel', true]];
const BODY_LEGACY = { waist: 'waist_r', hip: 'hip_r' };   // bis 2.7: ein Wert → entspannt
/** Schlüssel eines Seitenwerts („armL_r“, „calfR_t“ …) – aus BODY_PAIRS abgeleitet, damit neue Umfänge nicht vergessen werden. */
const BODY_SIDED_KEY = new RegExp(`^(${BODY_PAIRS.filter((p) => p[2]).map((p) => p[0]).join('|')})[LR]_`);
const hasSidedMeasures = (m) => Object.keys(m || {}).some((k) => BODY_SIDED_KEY.test(k));
const BODY_KEYS = (() => {
  const out = BODY_SINGLE.map(([k, label]) => ({ key: k, label, short: label }));
  for (const [base, label, sided] of BODY_PAIRS) {
    for (const side of sided ? ['', 'L', 'R'] : ['']) {
      for (const [suf, state] of [['r', 'entspannt'], ['t', 'angespannt']]) {
        const sideTxt = side === 'L' ? ' links' : side === 'R' ? ' rechts' : '';
        out.push({ key: `${base}${side}_${suf}`, label: `${label}${sideTxt} ${state}`, short: `${label}${sideTxt}`, state });
      }
    }
  }
  return out;
})();
const BODY_KEY_SET = new Set(BODY_KEYS.map((f) => f.key));

/** Check-in: Datum, optional Gewicht, optional Umfänge (cm), optional Notiz. Ohne einen einzigen Wert: null. */
function normWeight(w) {
  if (!w || typeof w !== 'object' || !isValidIso(w.date)) return null;
  const out = { id: str(w.id) || uid('bw'), date: w.date, createdAt: Number.isFinite(Number(w.createdAt)) ? Number(w.createdAt) : isoTs(w.date) };
  const kg = parseNum(w.kg);
  if (kg !== null && kg >= WEIGHT_MIN && kg <= WEIGHT_MAX) out.kg = Math.round(kg * 100) / 100;
  const m = {};
  if (w.m && typeof w.m === 'object') {
    for (const [k0, v] of Object.entries(w.m)) {
      const k = BODY_LEGACY[k0] && w.m[BODY_LEGACY[k0]] === undefined ? BODY_LEGACY[k0] : k0;
      if (!BODY_KEY_SET.has(k)) continue;
      const cm = parseNum(v);
      if (cm !== null && cm >= CM_MIN && cm <= CM_MAX) m[k] = Math.round(cm * 10) / 10;
    }
  }
  if (Object.keys(m).length) out.m = m;
  if (out.kg === undefined && !out.m) return null;
  const note = str(w.note).trim().slice(0, 80);
  if (note) out.note = note;
  return out;
}
const kgList = (list) => list.filter((w) => w.kg !== undefined);

/** Letzter Wert eines Feldes vor einem Datum ('kg' oder Umfang-Schlüssel); null ohne Vorwert. */
function prevBodyValue(list, date, key) {
  let hit = null;
  for (const c of list) {
    if (c.date >= date) break;
    const v = key === 'kg' ? c.kg : c.m && c.m[key];
    if (v !== undefined && v !== null) hit = v;
  }
  return hit;
}
/** Veränderung jedes Wertes eines Check-ins zum jeweils vorherigen Messwert desselben Feldes. */
function checkinDeltas(list, checkin) {
  const out = {};
  if (checkin.kg !== undefined) {
    const p = prevBodyValue(list, checkin.date, 'kg');
    if (p !== null) out.kg = Math.round((checkin.kg - p) * 100) / 100;
  }
  for (const [k, v] of Object.entries(checkin.m || {})) {
    const p = prevBodyValue(list, checkin.date, k);
    if (p !== null) out[k] = Math.round((v - p) * 10) / 10;
  }
  return out;
}
/** Jüngster Stand je Feld: { key: { value, date, delta } } (delta zum Messwert davor). */
function latestBodyValues(list) {
  const out = {};
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    const fields = { ...(c.kg !== undefined ? { kg: c.kg } : {}), ...(c.m || {}) };
    for (const [k, v] of Object.entries(fields)) {
      if (out[k]) continue;
      const p = prevBodyValue(list, c.date, k);
      out[k] = { value: v, date: c.date, delta: p === null ? null : Math.round((v - p) * (k === 'kg' ? 100 : 10)) / (k === 'kg' ? 100 : 10) };
    }
  }
  return out;
}
/**
 * Zwei Check-ins am selben Tag: der neuere ergänzt bzw. überschreibt nur die Felder, die er enthält
 * (morgens Gewicht, abends Maße → ein Check-in).
 */
function mergeCheckins(older, newer) {
  return normWeight({
    id: older.id, date: older.date, createdAt: newer.createdAt,
    kg: newer.kg !== undefined ? newer.kg : older.kg,
    m: { ...(older.m || {}), ...(newer.m || {}) },
    note: newer.note || older.note
  });
}
/** Nach Datum sortiert, je Datum höchstens ein Wert (der zuletzt angelegte gewinnt). */
function normWeightList(list) {
  const byDate = new Map();
  for (const w of (Array.isArray(list) ? list : []).map(normWeight).filter(Boolean)) {
    const cur = byDate.get(w.date);
    if (!cur || w.createdAt >= cur.createdAt) byDate.set(w.date, w);
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}
/** Gewicht, das an einem Tag galt: letzter Wert ≤ Tag; davor der erste erfasste Wert. Ohne Werte null. */
function weightOn(all, date) {
  const list = kgList(all);
  if (!list.length) return null;
  let hit = null;
  for (const w of list) { if (w.date <= date) hit = w; else break; }
  return (hit || list[0]).kg;
}
/** Steigung der Ausgleichsgeraden (y je Einheit x); null bei weniger als zwei verschiedenen x. */
function linSlope(points) {
  if (points.length < 2) return null;
  const mx = meanOf(points.map((p) => p.x));
  const my = meanOf(points.map((p) => p.y));
  let num = 0;
  let den = 0;
  for (const p of points) { num += (p.x - mx) * (p.y - my); den += (p.x - mx) * (p.x - mx); }
  return den > 0 ? num / den : null;
}

/**
 * Kennzahlen: aktueller Wert, Ø der letzten 7 Tage, Ø der 7 Tage davor, Trend (kg/Woche über bis zu 28 Tage,
 * ab 3 Messungen über mind. 7 Tage) und Veränderung seit der ersten Messung im 28-Tage-Fenster.
 */
function weightStats(all, today) {
  const list = kgList(all);
  if (!list.length) return null;
  const latest = list[list.length - 1];
  const inRange = (from, to) => list.filter((w) => w.date >= from && w.date <= to).map((w) => w.kg);
  const avg7 = meanOf(inRange(addDays(today, -6), today));
  const prev7 = meanOf(inRange(addDays(today, -13), addDays(today, -7)));
  const win = list.filter((w) => w.date >= addDays(today, -27) && w.date <= today);
  const span = win.length ? dayIndex(win[win.length - 1].date) - dayIndex(win[0].date) : 0;
  const slope = win.length >= 3 && span >= 7 ? linSlope(win.map((w) => ({ x: dayIndex(w.date), y: w.kg }))) : null;
  return {
    latest,
    avg7,
    prev7,
    weekDelta: avg7 !== null && prev7 !== null ? avg7 - prev7 : null,
    trendPerWeek: slope === null ? null : slope * 7,
    change28: win.length >= 2 ? win[win.length - 1].kg - win[0].kg : null,
    count28: win.length
  };
}

/* ---------- Gewichtsziele & Prognose -------------------------------------------------------
   Zielgewicht + Zwischenziele (meta „weightGoals“, auch im Backup).
   Trend:    Gewichts-Check-ins der letzten 28 Tage, exponentiell geglättet (10 % je Tag wie in John Walkers
             „The Hacker's Diet“), Rate = Steigung der Ausgleichsgeraden durch die geglätteten Werte.
   Prognose: vereinfachtes (linearisiertes) Modell nach Hall et al., Lancet 2011 – Grundlage des NIH Body Weight
             Planner. Bei gleichbleibender Ernährung lässt das Tempo nach, weil der Verbrauch mit dem Gewicht sinkt
             bzw. steigt (≈ 100 kJ je kg und Tag; 95 % einer Änderung nach ≈ 3 Jahren → Zeitkonstante ≈ 1 Jahr).
             Geeicht wird am gemessenen Trend: Er bildet die tatsächliche Energiebilanz ab, auch wenn
             Kalorien-Einträge fehlen. Die einfache lineare Hochrechnung wird zum Vergleich mitgeliefert.
   Ausgabe:  immer als Spanne (aus der Streuung der Messwerte), nie als Scheingenauigkeit.
   ------------------------------------------------------------------------------------------ */
const WG = {
  windowDays: 28,          // Trendfenster
  minCheckins: 5,          // mindestens so viele Check-ins …
  minSpanDays: 10,         // … über mindestens so viele Tage
  keepPerDay: 0.9,         // Glättung: je Tag bleiben 90 % des alten Trendwerts (10 % Glättung)
  stallPerWeek: 0.1,       // darunter (kg/Woche) gilt der Trend als Stillstand
  tauDays: 365,            // Zeitkonstante, mit der das Tempo nachlässt (Hall et al. 2011)
  reachLimit: 0.95,        // Ziele jenseits von 95 % der erreichbaren Änderung: mit aktuellem Tempo nicht erreichbar
  kcalPerKg: 7700
};

/** Zielgewicht + Zwischenziele in sauberer Form. Fehlendes/Ungültiges fällt weg. */
function normWeightGoals(g) {
  const src = g && typeof g === 'object' && !Array.isArray(g) ? g : {};
  const kgOf = (v) => { const n = parseNum(v); return n !== null && n >= WEIGHT_MIN && n <= WEIGHT_MAX ? Math.round(n * 10) / 10 : null; };
  const t = src.target && typeof src.target === 'object' ? src.target : null;
  const tKg = t ? kgOf(t.kg) : null;
  const target = tKg === null ? null : {
    kg: tKg,
    setAt: isValidIso(t.setAt) ? t.setAt : todayIso(),
    startKg: kgOf(t.startKg),
    startDate: isValidIso(t.startDate) ? t.startDate : null
  };
  const seenKg = new Set();
  const seenId = new Set();
  const milestones = [];
  for (const m of Array.isArray(src.milestones) ? src.milestones : []) {
    const kg = m && typeof m === 'object' ? kgOf(m.kg) : null;
    if (kg === null || seenKg.has(kg)) continue;
    let id = typeof m.id === 'string' && m.id && !seenId.has(m.id) ? m.id : uid('wg');
    seenKg.add(kg); seenId.add(id);
    milestones.push({ id, kg });
  }
  return { target, milestones };
}

/**
 * Neues bzw. geändertes Zielgewicht. Der Start (Gewicht + Datum) bestimmt Richtung und Fortschritt: Er bleibt
 * erhalten, solange das Ziel in dieselbe Richtung zeigt und noch nicht erreicht ist – sonst beginnt die
 * Zählung beim aktuellen Gewicht neu. kg = null löscht Ziel und Zwischenziele.
 */
function withWeightTarget(goals, kg, weights, today) {
  const g = normWeightGoals(goals);
  if (kg === null) return { target: null, milestones: [] };
  const next = Math.round(kg * 10) / 10;
  const st = g.target ? weightGoalStatus(g, weights, today) : null;
  if (st && st.startKg !== null && !st.reached && Math.sign(next - st.startKg) === st.dir) {
    const kept = normWeightGoals({ target: { ...g.target, kg: next, startKg: st.startKg, startDate: st.startDate }, milestones: g.milestones });
    // Liegt das neue Ziel schon hinter dem bisherigen Weg (z. B. von „zunehmen auf 80“ bei 76 kg auf 74), wäre es mit
    // dem alten Start sofort „erreicht“ – dann beginnt die Zählung beim aktuellen Gewicht neu.
    if (!weightGoalStatus(kept, weights, today).reached) return kept;
  }
  const list = kgList(weights).filter((w) => w.date <= today);
  const latest = list.length ? list[list.length - 1] : null;
  return normWeightGoals({ target: { kg: next, setAt: today, startKg: latest ? latest.kg : null, startDate: today }, milestones: g.milestones });
}

/**
 * Stand der Ziele: Richtung (aus Start und Ziel), Fortschritt, alle Etappen in Reihenfolge des Wegs,
 * erreichte Etappen mit Datum (erster Check-in ab Start, der die Marke erreicht) und die nächste offene Etappe.
 */
function weightGoalStatus(goals, weights, today) {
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
  const targetStep = { id: 'target', kind: 'target', kg: t.kg, off: false, reachedAt: null, restKg: null };
  if (startKg === null) {
    out.steps = [targetStep];
    out.next = targetStep;
    return out;
  }
  const dir = t.kg < startKg ? -1 : 1;
  const after = list.filter((w) => w.date >= startDate);
  const reachedOn = (kg) => { const hit = after.find((w) => dir * (w.kg - kg) >= -1e-9); return hit ? hit.date : null; };
  const rest = (kg) => (latest ? Math.max(0, Math.round(dir * (kg - latest.kg) * 100) / 100) : null);
  const steps = g.milestones.map((m) => {
    const off = !(dir * (m.kg - startKg) > 1e-9 && dir * (t.kg - m.kg) > 1e-9);   // liegt nicht zwischen Start und Ziel
    return { id: m.id, kind: 'milestone', kg: m.kg, off, reachedAt: off ? null : reachedOn(m.kg), restKg: off ? null : rest(m.kg) };
  }).sort((a, b) => dir * (a.kg - b.kg));
  targetStep.reachedAt = reachedOn(t.kg);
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
  return out;
}

/** Ausgleichsgerade: Steigung, Achsenabschnitt und Standardfehler der Steigung (null bei weniger als 3 Punkten). */
function linFit(points) {
  const n = points.length;
  if (n < 2) return null;
  const mx = meanOf(points.map((p) => p.x));
  const my = meanOf(points.map((p) => p.y));
  let sxx = 0;
  let sxy = 0;
  for (const p of points) { sxx += (p.x - mx) * (p.x - mx); sxy += (p.x - mx) * (p.y - my); }
  if (!(sxx > 0)) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let sse = 0;
  for (const p of points) { const e = p.y - (intercept + slope * p.x); sse += e * e; }
  return { slope, intercept, se: n > 2 ? Math.sqrt(sse / (n - 2) / sxx) : null, n };
}

/**
 * Gewichtstrend der letzten 28 Tage. Erst glätten (exponentiell gleitender Mittelwert, zeitbewusst bei
 * unregelmäßigem Wiegen), dann die Rate per Ausgleichsgerade über die geglätteten Werte.
 * Der Mittelwert startet „eingeschwungen“ – sonst würde er der Entwicklung anfangs hinterherlaufen und die Rate
 * im kurzen Fenster zu klein ausfallen. trendKg ist das geglättete Gewicht am letzten Check-in ohne diesen Nachlauf.
 * Die Unsicherheit der Rate stammt aus der Streuung der ungeglätteten Messwerte (mindestens ±10 % bzw. ±0,03 kg/Woche).
 */
function weightTrend(weights, today) {
  const from = addDays(today, -(WG.windowDays - 1));
  const pts = kgList(weights).filter((w) => w.date >= from && w.date <= today).map((w) => ({ date: w.date, x: dayIndex(w.date), y: w.kg }));
  const n = pts.length;
  const spanDays = n ? pts[n - 1].x - pts[0].x : 0;
  const out = { ok: false, n, spanDays, from, lastDate: n ? pts[n - 1].date : null, ratePerWeek: null, seRatePerWeek: null, trendKg: null, kcalPerDay: null, smoothed: [] };
  if (n < WG.minCheckins || spanDays < WG.minSpanDays) return out;
  const x0 = pts[0].x;
  const rawFit = linFit(pts.map((p) => ({ x: p.x - x0, y: p.y })));
  const step = spanDays / (n - 1);                          // mittlerer Abstand der Check-ins in Tagen
  const q = Math.pow(WG.keepPerDay, step);
  const lag = (step * q) / (1 - q);                         // Nachlauf des Mittelwerts in Tagen
  let t = (rawFit.intercept - rawFit.slope * step) - lag * rawFit.slope;
  // Der Mittelwert „gehört“ nicht zum Tag des Check-ins, sondern zu einem früheren Zeitpunkt – wie weit früher, hängt von
  // den Abständen ab. tx führt diesen Zeitpunkt mit (derselbe Mittelwert über die Tage). Auf einer Geraden liegt (tx, t)
  // dann bei jedem Wiege-Rhythmus exakt; vorher waren Rate und Prognose nach Wiegepausen verzerrt.
  let tx = -step - lag;
  let prevX = -step;
  const smoothed = [];
  for (const p of pts) {
    const x = p.x - x0;
    const keep = Math.pow(WG.keepPerDay, x - prevX);
    t = keep * t + (1 - keep) * p.y;
    tx = keep * tx + (1 - keep) * x;
    prevX = x;
    smoothed.push({ date: p.date, x: tx, at: x, y: t });
  }
  const fit = linFit(smoothed);
  const rate = fit.slope * 7;
  out.ok = true;
  out.smoothed = smoothed.map((s) => ({ date: s.date, kg: s.y + fit.slope * (s.at - s.x) }));
  out.ratePerWeek = rate;
  out.seRatePerWeek = Math.max(rawFit.se !== null ? rawFit.se * 7 : 0, Math.abs(rate) * 0.1, 0.03);
  out.trendKg = t + fit.slope * (prevX - tx);
  out.kcalPerDay = (rate / 7) * WG.kcalPerKg;
  return out;
}

/**
 * Tage bis zu einer Gewichtsänderung von distKg, wenn das Tempo heute kgPerDay beträgt und nach Hall et al. mit der
 * Zeitkonstante τ abklingt: Δ(t) = v·τ·(1 − e^(−t/τ)). Unendlich, wenn das Ziel jenseits des Plateaus liegt.
 */
function hallDays(distKg, kgPerDay) {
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
function weightForecast(trend, targetKg, today, dir = 0) {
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
  out.days = { min: left(hallDays(dist, (toward + trend.seRatePerWeek) / 7)), mid: left(mid), max: slow > 0 ? left(hallDays(dist, slow / 7)) : Infinity };
  out.linearDays = left(dist / (toward / 7));
  out.date = addDays(today, Math.round(out.days.mid));
  return out;
}

/** Spanne in Worten: „ca. 9–11 Wochen“, „ca. 7–9 Monate“, „mind. 12 Wochen“, „in den nächsten Tagen“. */
function fmtForecastSpan(days) {
  if (!days) return '';
  if (days.mid < 4) return 'in den nächsten Tagen';
  const months = days.mid > 26 * 7;
  const unit = months ? 30.44 : 7;
  const name = (v) => (months ? (v === 1 ? 'Monat' : 'Monate') : (v === 1 ? 'Woche' : 'Wochen'));
  const lo = Math.max(1, Math.round(days.min / unit));
  if (!Number.isFinite(days.max)) return `mind. ${lo} ${name(lo)}`;
  const hi = Math.max(lo, Math.round(days.max / unit));
  return lo === hi ? `ca. ${lo} ${name(lo)}` : `ca. ${lo}–${hi} ${name(hi)}`;
}
/** Ungefähres Datum: nah „um den 28. Dez.“, fern „Mitte April 2027“. */
function fmtApproxDate(iso, today) {
  if (!isValidIso(iso)) return '';
  const away = dayIndex(iso) - dayIndex(today);
  if (away < 4) return '';
  const [y, m, day] = iso.split('-').map(Number);
  const otherYear = y !== Number(today.slice(0, 4));
  if (away <= 56) return `um den ${day}. ${MONTHS_SHORT[m - 1]}${otherYear ? ` ${y}` : ''}`;
  return `${day <= 10 ? 'Anfang' : day <= 20 ? 'Mitte' : 'Ende'} ${MONTHS[m - 1]} ${y}`;
}
/** Rate mit Vorzeichen: „−0,45 kg/Woche“ */
const fmtKgRate = (v) => `${v > 0.004 ? '+' : v < -0.004 ? '−' : '±'}${Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg/Woche`;
/** Kurzer und ausführlicher Hinweis, wenn es (noch) keine Prognose gibt. */
function forecastHint(fc, trend) {
  switch (fc.status) {
    case 'few': return {
      short: trend && trend.n >= WG.minCheckins ? `Prognose ab ${WG.minSpanDays} Tagen` : `Prognose ab ${WG.minCheckins} Check-ins`,
      long: `Für eine Prognose braucht es mindestens ${WG.minCheckins} Gewichts-Check-ins über ${WG.minSpanDays} Tage. In den letzten ${WG.windowDays} Tagen: ${plural(trend ? trend.n : 0, 'Check-in', 'Check-ins')}${trend && trend.n > 1 ? ` über ${plural(trend.spanDays, 'Tag', 'Tage')}` : ''}.` };
    case 'stall': return {
      short: 'aktuell kein Fortschritt',
      long: `Aktuell kein Fortschritt Richtung Ziel – dein Gewicht ist über die letzten ${plural(trend.spanDays, 'Tag', 'Tage')} praktisch stabil (${fmtKgRate(trend.ratePerWeek)}).` };
    case 'wrong': return {
      short: 'Trend geht vom Ziel weg',
      long: `Aktuell kein Fortschritt Richtung Ziel – der Trend geht gerade in die andere Richtung (${fmtKgRate(trend.ratePerWeek)}).` };
    case 'plateau': return {
      short: 'Tempo reicht noch nicht',
      long: `Mit dem aktuellen Tempo (${fmtKgRate(trend.ratePerWeek)}) wird dieses Ziel voraussichtlich nicht erreicht: Das Tempo lässt mit der Zeit nach, die Kurve flacht bei etwa ${fmtKg(fc.plateauKg, 0)} ab.` };
    default: return { short: '', long: '' };
  }
}

/* ---------- Energiebilanz-Engine ---------------------------------------------------------
   Schätzt den realen Tagesverbrauch aus kumulativer Energiebilanz und Körpergewicht und trennt ihn in
     Ruhe  = Grundumsatz + Alltagsbewegung + Verdauung (BMR + NEAT + TEF)
     Training = Ruhe + Trainingsverbrauch einer Einheit (EAT)
   Robust auch bei unregelmäßigen Wiegezeiten (±Wasser-/Mageninhalt) und Lücken:
     · Kumulative Bilanz-Regression über alle Wiegungen statt störanfälliger Tag-zu-Tag-Differenzen
     · Huber-Gewichtung dämpft einzelne Wiege-Ausreißer (z. B. Abend- vs. Morgenmessung) automatisch
     · Weiche Zeitgewichtung statt harter Fensterkante verhindert Sprünge beim Herausfallen alter Tage
     · Bei wenigen Daten sanfte bayessche Mischung mit dem Körperdaten-Anker (BMR × 1,2)
   Alles rein informativ: Ziele werden weder vorgeschlagen noch geändert. Keine neuen Speicherfelder.
   ------------------------------------------------------------------------------------------ */
const ENERGY = {
  alphaTrend: 0.25,        // Anzeige-Trend (≈ 7 Tage)
  alphaEnergy: 0.12,       // Trend für die Energiebilanz (behalten für Abwärtskompatibilität)
  maxKgPerDay: 0.15,       // plausibler Gewebe-Wandel je Tag (≈ ±1.150 kcal)
  minKcalDay: 800,         // darunter gilt ein Tag als unvollständig erfasst
  window: 28,              // Auswertungsfenster
  lookback: 56,            // Rückblick für Gewichtstrend und kumulative Bilanz
  recencyTau: 24,          // Zeitkonstante (Tage) für sanft abklingendes Gewicht älterer Wiegungen
  minScaleSigma: 0.28,     // Mindest-Messrauschen der Waage (kg) bei wechselnden Wiegezeiten
  warmupDays: 4,           // die ersten Tage nach der ersten Messung: Trend noch nicht eingeschwungen
  kalmanR: 350 * 350,      // Messrauschen eines Tages (kcal²)
  kalmanQ: 15 * 15,        // erlaubte Drift des Ruhe-Verbrauchs je Tag (kcal²)
  priorSd: 300,            // Unsicherheit des Körperdaten-Startwerts (kcal)
  defaultKg: 75            // falls (noch) kein Gewicht für die Trainingsschätzung vorliegt
};

/**
 * Geglätteter Gewichtstrend je Tag. Zwischen Messungen linear verbunden, nach der letzten Messung konstant.
 * Jeder Schritt wird auf ±maxKgPerDay × Tage seit der letzten Messung begrenzt (Winsorizing gegen Wasser-Spikes).
 * Rückgabe: Map Datum → Trend-kg (vom ersten bis zum letzten Tag), dazu first/last.
 */
function weightTrendSeries(all, alpha, fromDate, toDate) {
  const pts = kgList(all).filter((w) => w.date >= fromDate && w.date <= toDate);
  const out = new Map();
  if (!pts.length) return { map: out, first: null, last: null, points: [] };
  let trend = pts[0].kg;
  let prev = pts[0].date;
  const anchors = [{ date: prev, kg: trend }];
  for (const w of pts.slice(1)) {
    const gap = Math.max(1, dayIndex(w.date) - dayIndex(prev));
    const a = 1 - Math.pow(1 - alpha, gap);                 // Glättung über Messlücken korrekt fortschreiben
    const cap = ENERGY.maxKgPerDay * gap;
    trend += clamp(a * (w.kg - trend), -cap, cap);
    anchors.push({ date: w.date, kg: trend });
    prev = w.date;
  }
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    out.set(a.date, a.kg);
    if (!b) break;
    const n = dayIndex(b.date) - dayIndex(a.date);
    for (let k = 1; k < n; k++) out.set(addDays(a.date, k), a.kg + ((b.kg - a.kg) * k) / n);
  }
  const last = anchors[anchors.length - 1];
  for (let d = addDays(last.date, 1); d <= toDate; d = addDays(d, 1)) out.set(d, last.kg);
  return { map: out, first: anchors[0].date, last: last.date, points: anchors };
}

/**
 * Netto-Trainingsverbrauch einer Einheit (ohne den ohnehin enthaltenen Ruhe-Anteil, also MET − 1):
 *   Dauer: gespeicherte Dauer, sonst Arbeitssätze × 3,5 min + 10 min Aufwärmen
 *   MET 4,5–6,5 je nach Dichte (Arbeitssätze/min) und bewegtem Volumen je Minute und kg Körpergewicht
 */
function sessionEnergy(sess, bodyKg) {
  const sum = sessionSummary(sess);
  const kg = bodyKg > 0 ? bodyKg : ENERGY.defaultKg;
  const tracked = Number(sess.duration) >= 600 && Number(sess.duration) <= 4 * 3600;
  const minutes = tracked ? Number(sess.duration) / 60 : sum.sets * 3.5 + 10;
  if (!(minutes > 0) || !sum.sets) return { kcal: 0, minutes: 0, met: 0, estimatedDuration: !tracked, sets: sum.sets };
  const density = sum.sets / minutes;                                   // typisch 0,15–0,4
  const volPerMinKg = sum.volumeKg / minutes / kg;                       // typisch 0,5–6
  const met = clamp(4.5 + clamp((density - 0.15) / 0.25, 0, 1) * 1.0 + clamp(volPerMinKg / 6, 0, 1) * 1.0, 4.5, 6.5);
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



/* ---------- Körper-Figur: Maße → Silhouette (rein rechnerisch, getestet) ----------------- */
// Referenzmaße (cm), wenn ein Wert fehlt – mittlere Erwachsene, nur fürs Zeichnen
const FIGURE_REF = {
  m: { heightCm: 178, neck: 39, shoulders: 116, chest: 100, waist: 85, hip: 98, arm: 33, thigh: 56 },
  w: { heightCm: 166, neck: 33, shoulders: 102, chest: 90, waist: 72, hip: 99, arm: 28, thigh: 56 }
};
const FIGURE_PARTS = [
  ['neck', 'Hals', ['neck']],
  ['shoulders', 'Schultern', ['shoulders_r']],
  ['chest', 'Brust', ['chest_r']],
  ['arm', 'Oberarm', ['arm_r', 'armL_r', 'armR_r']],
  ['forearm', 'Unterarm', ['forearm_r', 'forearmL_r', 'forearmR_r']],
  ['waist', 'Taille', ['waist_r']],
  ['hip', 'Hüfte', ['hip_r']],
  ['thigh', 'Oberschenkel', ['thigh_r', 'thighL_r', 'thighR_r']],
  ['calf', 'Unterschenkel', ['calf_r', 'calfL_r', 'calfR_r']]
];
const FIGURE_LIMBS = ['arm', 'forearm', 'thigh', 'calf'];   // je Seite (L/R) geführt
// Ohne eigenen Messwert folgt der Unterarm dem Oberarm und der Unterschenkel dem Oberschenkel (übliche Proportion)
const FIGURE_FOLLOW = { forearm: ['arm', 0.82], calf: ['thigh', 0.66] };

/** Wert eines Körperteils aus einem Werte-Objekt (L/R gemittelt, sonst der gemeinsame Wert). */
function figurePartValue(m, keys) {
  if (!m) return null;
  if (m[keys[0]] !== undefined) return m[keys[0]];
  const sides = keys.slice(1).map((k) => m[k]).filter((v) => v !== undefined);
  return sides.length ? sides.reduce((a, b) => a + b, 0) / sides.length : null;
}

/** Erster und jüngster Wert eines Feldes über alle Check-ins (null, wenn nie gemessen). */
function firstLastValue(all, key) {
  let first = null;
  let last = null;
  for (const c of all) {
    const v = c.m ? c.m[key] : undefined;
    if (v === undefined) continue;
    if (!first) first = { value: v, date: c.date };
    last = { value: v, date: c.date };
  }
  return { first, last };
}

/**
 * Seitenwert (L/R) für Arm/Bein: getrennter Wert, sonst der gemeinsame. Gilt der gemeinsame Wert jünger als
 * der getrennte, gewinnt er (jemand misst wieder beidseitig zusammen).
 */
function sideValue(all, base, side, suf = 'r') {
  const own = firstLastValue(all, `${base}${side}_${suf}`);
  const both = firstLastValue(all, `${base}_${suf}`);
  const pick = (x, y) => (x && (!y || x.date >= y.date) ? x : y);
  const last = pick(own.last, both.last);
  const first = own.first && (!both.first || own.first.date <= both.first.date) ? own.first : both.first;
  return { last, first, sided: !!own.last };
}

/**
 * Modell für die Figur: jüngster Wert je Körperteil (entspannt), Veränderung seit dem ersten Check-in mit
 * diesem Teil, Arme/Beine links und rechts getrennt. Fehlende Teile werden mit Referenzmaßen gezeichnet.
 */
function bodyFigureModel(all, profile) {
  const p = normBodyProfile(profile);
  const sex = p.sex || 'm';
  const ref = FIGURE_REF[sex];
  const parts = {};
  for (const [id, label, keys] of FIGURE_PARTS) {
    let first = null;
    let last = null;
    for (const c of all) {
      const v = figurePartValue(c.m, keys);
      if (v === null) continue;
      if (!first) first = { value: v, date: c.date };
      last = { value: v, date: c.date };
    }
    parts[id] = last
      ? { label, value: Math.round(last.value * 10) / 10, date: last.date, delta: first.date < last.date ? Math.round((last.value - first.value) * 10) / 10 : null, measured: true, draw: last.value, start: first.value }
      : { label, value: null, date: null, delta: null, measured: false, draw: ref[id], start: ref[id] };
  }
  for (const [id, [parent, f]] of Object.entries(FIGURE_FOLLOW)) {
    if (!parts[id].measured) { parts[id].draw = parts[parent].draw * f; parts[id].start = parts[parent].start * f; }
  }
  // Arme/Beine je Seite (L = linke Körperseite)
  const sides = {};
  for (const base of FIGURE_LIMBS) {
    sides[base] = { sided: false };
    const follow = FIGURE_FOLLOW[base];
    for (const side of ['L', 'R']) {
      const v = sideValue(all, base, side);
      const t = sideValue(all, base, side, 't');
      if (v.sided) sides[base].sided = true;
      // nie gemessen: Unterarm/Unterschenkel folgen dem Ober-Teil derselben Seite
      const fallback = (use) => (follow && !parts[base].measured ? sides[follow[0]][side][use] * follow[1] : parts[base][use]);
      sides[base][side] = {
        value: v.last ? Math.round(v.last.value * 10) / 10 : null,
        tensed: t.last && v.last && t.last.date === v.last.date ? t.last.value : null,   // nur aus demselben Check-in vergleichbar
        delta: v.last && v.first && v.first.date < v.last.date ? Math.round((v.last.value - v.first.value) * 10) / 10 : null,
        draw: v.last ? v.last.value : fallback('draw'),
        start: v.first ? v.first.value : fallback('start')
      };
    }
  }
  const tensed = {};
  for (const k of ['shoulders', 'chest']) { const t = firstLastValue(all, `${k}_t`); tensed[k] = t.last && parts[k].measured && t.last.date === parts[k].date ? t.last.value : null; }
  const kgs = kgList(all);
  const kg = kgs.length ? {
    value: kgs[kgs.length - 1].kg,
    delta: kgs.length > 1 && kgs[0].date < kgs[kgs.length - 1].date ? Math.round((kgs[kgs.length - 1].kg - kgs[0].kg) * 10) / 10 : null,
    since: kgs[0].date
  } : null;
  const changed = Object.values(parts).some((x) => x.delta !== null && Math.abs(x.delta) >= 0.5)
    || FIGURE_LIMBS.some((b) => ['L', 'R'].some((sd) => sides[b][sd].delta !== null && Math.abs(sides[b][sd].delta) >= 0.5));
  return { sex, sexKnown: !!p.sex, heightKnown: !!p.heightCm, heightCm: p.heightCm || ref.heightCm, parts, sides, tensed, kg, changed, measuredCount: Object.values(parts).filter((x) => x.measured).length };
}

/**
 * Farb-Einordnung der Zonen – grobe Einschätzung aus Maßband-Werten, keine Messung:
 *   Fett (Bauch & Hüfte): Taille ÷ Größe (Waist-to-Height-Ratio) – unter 0,5 schlank, ab 0,6 hoch.
 *   Muskel (Ober-/Unterarme, Brust, Ober-/Unterschenkel): Unterschied angespannt − entspannt; Schultern: Schulter- zu Taillenumfang.
 */
const FIGURE_CLASSES = {
  'mus-high': { color: '#15803d', label: 'Überdurchschnittlich Muskel', group: 'mus' },
  'mus-mid': { color: '#22c55e', label: 'Durchschnittlich Muskel', group: 'mus' },
  'mus-low': { color: '#bbf7d0', label: 'Wenig Muskel erkennbar', group: 'mus' },
  'fat-low': { color: '#38bdf8', label: 'Schlank', group: 'fat' },
  'fat-mid': { color: '#fde047', label: 'Leicht erhöhter Fettanteil', group: 'fat' },
  'fat-high': { color: '#fb923c', label: 'Erhöhter Fettanteil', group: 'fat' },
  'fat-vhigh': { color: '#dc2626', label: 'Hoher Fettanteil', group: 'fat' },
  none: { color: null, label: 'Keine Einschätzung (Wert fehlt)', group: 'none' }
};
const FIGURE_PUMP = {                                    // cm Unterschied angespannt − entspannt: [viel, durchschnittlich]
  m: { arm: [3, 1.5], forearm: [1.5, 0.7], thigh: [2.5, 1.2], calf: [1.5, 0.7], chest: [3, 1.5] },
  w: { arm: [2, 1], forearm: [1, 0.5], thigh: [2, 1], calf: [1.2, 0.6], chest: [2, 1] }
};

function classifyPump(relaxed, tensed, [hi, mid]) {
  if (relaxed === null || relaxed === undefined || tensed === null || tensed === undefined) return 'none';
  const d = tensed - relaxed;
  if (d < 0) return 'none';                                // vertauschte oder fehlerhafte Werte nicht bewerten
  return d >= hi ? 'mus-high' : d >= mid ? 'mus-mid' : 'mus-low';
}

function bodyFigureZones(model) {
  const P = model.parts;
  const pump = FIGURE_PUMP[model.sex];
  const z = {};
  // Fett: nur mit echter Größe und Taille
  // auf die angezeigte Genauigkeit runden – „0,50“ wird dann auch als 0,50 eingestuft
  const whtr = model.heightKnown && P.waist.measured ? Math.round((P.waist.value / model.heightCm) * 100) / 100 : null;
  const fat = whtr === null ? 'none' : whtr < 0.5 ? 'fat-low' : whtr < 0.55 ? 'fat-mid' : whtr < 0.6 ? 'fat-high' : 'fat-vhigh';
  z.waist = fat;
  z.hip = fat;
  z.whtr = whtr;
  // Schultern: Verhältnis Schulter- zu Taillenumfang
  if (P.shoulders.measured && P.waist.measured) {
    const r = P.shoulders.value / P.waist.value;
    const [hi, mid] = model.sex === 'w' ? [1.4, 1.25] : [1.45, 1.3];
    z.shoulders = r >= hi ? 'mus-high' : r >= mid ? 'mus-mid' : 'mus-low';
  } else z.shoulders = 'none';
  z.chest = classifyPump(P.chest.measured ? P.chest.value : null, model.tensed.chest, pump.chest);
  for (const base of FIGURE_LIMBS) {
    for (const side of ['L', 'R']) {
      const sv = model.sides[base][side];
      z[`${base}${side}`] = classifyPump(sv.value, sv.tensed, pump[base]);
    }
  }
  return z;
}

/** Catmull-Rom → kubische Bézier, glatte Kurve durch alle Punkte. */
function smoothPath(pts, closed = false) {
  if (pts.length < 2) return '';
  const f = (n) => Math.round(n * 10) / 10;
  const at = (i) => pts[closed ? (i + pts.length) % pts.length : Math.max(0, Math.min(pts.length - 1, i))];
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`;
  }
  return closed ? `${d}Z` : d;
}

/**
 * Geometrie der Silhouette (Vorderansicht) in Pixeln. Breiten folgen den Umfängen, Höhen den Proportionen.
 * Vorderansicht: die linke Körperseite (L) liegt im Bild rechts. use = 'draw' (aktuell) | 'start' (erster Check-in).
 */
function bodyFigureGeometry(model, { cx = 170, top = 14, size = 270, use = 'draw' } = {}) {
  const H = model.heightCm;
  const k = size / H;                                    // px pro cm
  const P = {};
  for (const [id, part] of Object.entries(model.parts)) P[id] = part[use];
  const fem = model.sex === 'w';
  const w = {                                            // halbe sichtbare Breiten in cm
    neck: P.neck / Math.PI / 2,
    shoulders: P.shoulders * 0.4 / 2,
    chest: P.chest * 0.32 / 2,
    waist: P.waist * 0.335 / 2,
    hip: P.hip * 0.36 / 2
  };
  const side = (base, sd) => model.sides[base][sd][use] / Math.PI / 2;
  const arm = { L: side('arm', 'L'), R: side('arm', 'R') };
  const forearm = { L: side('forearm', 'L'), R: side('forearm', 'R') };
  const thigh = { L: side('thigh', 'L'), R: side('thigh', 'R') };
  const calfW = { L: side('calf', 'L'), R: side('calf', 'R') };
  const Y = (frac) => top + frac * size;
  const yWaist = fem ? 0.39 : 0.4;
  const yHip = fem ? 0.495 : 0.5;
  // eine Körperhälfte (sgn +1 = Bild rechts = linke Körperseite)
  // Knie und Knöchel folgen Ober- bzw. Unterschenkel; ohne Unterschenkel-Maß ist calf = 0,66 × Oberschenkel (wie bisher)
  const half = (sgn, th, calf) => {
    const legC = Math.max(w.hip - th, th * 0.55);
    const knee = Math.max(th * 0.62, calf * 0.85);
    const ankle = calf * (0.36 / 0.66);
    const inner = (hw) => Math.max(0.6, legC - hw);
    const pts = [
      [w.neck, 0.142], [w.neck * 1.02, 0.163],
      [w.shoulders * 0.72, 0.178], [w.shoulders, 0.198],
      [Math.max(w.chest, w.waist), 0.245],
      [w.chest * (fem ? 1.04 : 1.02), fem ? 0.29 : 0.28],
      [w.waist, yWaist],
      [w.hip, yHip],
      [legC + th, 0.555],
      [legC + knee, 0.725],
      [legC + calf, 0.81],
      [legC + ankle, 0.94],
      [legC + ankle * 1.7, 0.985],
      [legC + ankle * 0.1, 0.99],
      [inner(ankle * 0.9), 0.94],
      [inner(calf * 0.95), 0.81],
      [inner(knee), 0.725],
      [inner(th), 0.575]
    ];
    return { pts: pts.map(([x, y]) => [cx + sgn * x * k, Y(y)]), legC, calf };
  };
  const hl = half(1, thigh.L, calfW.L);
  const hr = half(-1, thigh.R, calfW.R);
  const pts = [...hl.pts, [cx, Y(0.525)], ...hr.pts.slice().reverse()];
  // Arme: hängen leicht schräg neben dem Rumpf
  // Ellbogen, Handgelenk und Hand folgen Ober- bzw. Unterarm; ohne Unterarm-Maß ist fw = 0,82 × Oberarm (wie bisher)
  const armGeo = (sgn, aw, fw) => {
    const x0 = w.shoulders - aw * 0.55;
    const out = Math.max(x0 + aw * 0.3, w.waist + aw * 0.9) - x0;
    const seg = [
      [x0, 0.19, aw * 0.95], [x0 + out * 0.35, 0.265, aw], [x0 + out * 0.6, 0.33, Math.max(aw * 0.78, fw * 0.9)],
      [x0 + out * 0.8, 0.39, fw], [x0 + out, 0.455, fw * (0.5 / 0.82)], [x0 + out * 1.04, 0.51, fw * (0.62 / 0.82)]
    ];
    const outer = seg.map(([x, y, r]) => [cx + sgn * (x + r) * k, Y(y)]);
    const innerS = seg.slice().reverse().map(([x, y, r]) => [cx + sgn * (x - r) * k, Y(y)]);
    return { d: smoothPath([...outer, [cx + sgn * (x0 + out * 1.04) * k, Y(0.535)], ...innerS], true), x: x0 + out * 0.35, w: aw, fx: x0 + out * 0.8, fw };
  };
  const aL = armGeo(1, arm.L, forearm.L);
  const aR = armGeo(-1, arm.R, forearm.R);
  const headRx = (fem ? 7.2 : 7.8) * k;
  const headRy = 11.5 * k;
  const anchors = {                                     // Andockpunkte der Beschriftungen
    neck: [cx + w.neck * k, Y(0.152)],
    shoulders: [cx - (w.shoulders + arm.R * 0.4) * k, Y(0.198)],
    chest: [cx + w.chest * 0.6 * k, Y(0.275)],
    arm: [cx + (aL.x + aL.w) * k, Y(0.265)],
    forearm: [cx + (aL.fx + aL.fw) * k, Y(0.39)],
    waist: [cx - w.waist * k, Y(yWaist)],
    hip: [cx - w.hip * k, Y(yHip)],
    thigh: [cx + (hl.legC + thigh.L) * k, Y(0.6)],
    calf: [cx - (hr.legC + hr.calf) * k, Y(0.81)]          // links im Bild = rechte Körperseite
  };
  // Farbzonen (Pixel-Rechtecke, werden auf die Silhouette zugeschnitten)
  const band = (y0, y1, x0 = cx - 80, x1 = cx + 80) => ({ x: x0, y: Y(y0), w: x1 - x0, h: Y(y1) - Y(y0) });
  const zones = {
    shoulders: band(0.17, 0.225),
    chest: band(0.225, 0.325),
    waist: band(0.325, (yWaist + yHip) / 2),
    hip: band((yWaist + yHip) / 2, 0.545),
    thighL: band(0.545, 0.72, cx, cx + 80),
    thighR: band(0.545, 0.72, cx - 80, cx),
    calfL: band(0.745, 0.925, cx, cx + 80),
    calfR: band(0.745, 0.925, cx - 80, cx),
    armL: band(0.18, 0.35, cx, cx + 120),
    armR: band(0.18, 0.35, cx - 120, cx),
    forearmL: band(0.35, 0.465, cx, cx + 130),
    forearmR: band(0.35, 0.465, cx - 130, cx)
  };
  return {
    body: smoothPath(pts, true),
    armL: aL.d,
    armR: aR.d,
    head: { cx, cy: Y(0.068), rx: headRx, ry: headRy },
    bun: fem ? { cx, cy: Y(0.068) - headRy * 0.95, r: headRx * 0.55 } : null,
    anchors,
    zones,
    widths: { ...w, armL: arm.L, armR: arm.R, forearmL: forearm.L, forearmR: forearm.R, thighL: thigh.L, thighR: thigh.R, calfL: calfW.L, calfR: calfW.R }
  };
}

/* ---------- Physiologischer Anker: KFA, fettfreie Masse, Grundumsatz --------------------- */
const BODY_DEFAULT_AGE = 30;   // Mifflin-St Jeor braucht ein Alter; ohne Angabe ein mittlerer Wert

function normBodyProfile(p) {
  const src = p && typeof p === 'object' ? p : {};
  const h = parseNum(src.heightCm);
  return {
    heightCm: h !== null && h >= 120 && h <= 230 ? Math.round(h) : null,
    sex: src.sex === 'm' || src.sex === 'w' ? src.sex : null
  };
}

/** Körperfettanteil nach US-Navy (Umfänge in cm). null, wenn Maße fehlen oder unplausibel sind. */
function navyBodyFat({ sex, heightCm, neck, waist, hip }) {
  if (!heightCm || !neck || !waist || !sex) return null;
  let bf;
  if (sex === 'm') {
    if (waist - neck <= 0) return null;
    bf = 495 / (1.0324 - 0.19077 * Math.log10(waist - neck) + 0.15456 * Math.log10(heightCm)) - 450;
  } else {
    if (!hip || waist + hip - neck <= 0) return null;
    bf = 495 / (1.29579 - 0.35004 * Math.log10(waist + hip - neck) + 0.221 * Math.log10(heightCm)) - 450;
  }
  return Number.isFinite(bf) && bf >= 3 && bf <= 60 ? Math.round(bf * 10) / 10 : null;
}

/** Relative Fat Mass (Woolcott & Bergman): 64 (m) bzw. 76 (w) − 20 × Größe / Taille. */
function rfmBodyFat({ sex, heightCm, waist }) {
  if (!heightCm || !waist || !sex) return null;
  const bf = (sex === 'm' ? 64 : 76) - 20 * (heightCm / waist);
  return Number.isFinite(bf) && bf >= 3 && bf <= 60 ? Math.round(bf * 10) / 10 : null;
}

/**
 * Körperfettanteil als Mischung: 40 % US-Navy + 60 % RFM – bildet Trainierte mit schmaler Taille und
 * kräftigem Hals realistischer ab als Navy allein. Fehlt Navy (z. B. Hals/Hüfte nicht gemessen), zählt RFM allein.
 */
function hybridBodyFat(input) {
  const navy = navyBodyFat(input);
  const rfm = rfmBodyFat(input);
  if (rfm === null) return null;
  const bf = navy === null ? rfm : 0.4 * navy + 0.6 * rfm;
  return Math.round(bf * 10) / 10;
}

/**
 * Grundumsatz: Katch-McArdle (370 + 21,6 × fettfreie Masse) mit KFA aus den Maßen, sonst Mifflin-St Jeor
 * aus Größe, Gewicht, Geschlecht (Alter 30 angenommen). null ohne Größe/Geschlecht.
 */
function bodyAnchor(profile, kg, measures = {}) {
  const p = normBodyProfile(profile);
  if (!(kg > 0)) return null;
  const bf = hybridBodyFat({ sex: p.sex, heightCm: p.heightCm, neck: measures.neck, waist: measures.waist, hip: measures.hip });
  if (bf !== null) {
    const lbm = kg * (1 - bf / 100);
    return { method: 'katch', bodyFat: bf, lbm: Math.round(lbm * 10) / 10, bmr: Math.round(370 + 21.6 * lbm) };
  }
  if (!p.heightCm || !p.sex) return null;
  const bmr = 10 * kg + 6.25 * p.heightCm - 5 * BODY_DEFAULT_AGE + (p.sex === 'm' ? 5 : -161);
  return { method: 'mifflin', bodyFat: null, lbm: null, bmr: Math.round(bmr) };
}

/**
 * Taillen-Check: Hat sich der Taillenumfang in den ~14 Tagen vor einem Tag nicht vergrößert, ist ein
 * kurzfristiger Gewichtsanstieg eher Wasser/Glykogen als Fett. Liefert true (dämpfen) | false | null (keine Daten).
 */
function waistSteady(all, date) {
  const w = all.filter((c) => c.m && c.m.waist_r !== undefined && c.date <= date);
  if (!w.length) return null;
  const last = w[w.length - 1];
  if (dayIndex(date) - dayIndex(last.date) > 10) return null;              // Messung zu alt
  const ref = w.filter((c) => dayIndex(last.date) - dayIndex(c.date) >= 7 && dayIndex(last.date) - dayIndex(c.date) <= 21).pop();
  if (!ref) return null;
  return last.m.waist_r - ref.m.waist_r <= 0;
}

/**
 * Energiebilanz-Schätzung. kcalByDate: Map Datum → gegessene kcal; sessions: Trainings-Log.
 * Rückgabe (ok=true): tdee (Gesamtschnitt je Tag), rest (Ruhetag), train (Trainingstag inkl. Ø Einheit),
 * eatAvg, sessions, validDays, measurements, sd, confidence { level, label }, avgIntake, slopePerWeek, trendKg.
 */
function estimateTdee(all, kcalByDate, today, sessions = [], profile = null, windowDays = ENERGY.window) {
  const yesterday = addDays(today, -1);                    // der laufende Tag ist noch nicht fertig gegessen
  const from = addDays(today, -windowDays);
  const result = { ok: false, measurements: 0, spanDays: 0, trackedDays: 0, validDays: 0, sessions: 0, trendKg: null, slopePerWeek: null };
  const kgs = kgList(all);
  const winPts = kgs.filter((w) => w.date >= from && w.date <= today);
  result.measurements = winPts.length;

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
  result.sessions = sessionCount;
  result.eatAvg = Math.round(eatAvg);

  const finish = (rest, sd, n, intakeAvg, source) => {
    const floored = rest < floor - 0.5;
    rest = Math.max(rest, floor);
    result.floored = floored;
    const days = windowDays;
    result.ok = true;
    result.source = source;
    result.rest = Math.round(rest / 10) * 10;
    result.train = sessionCount ? Math.round((rest + eatAvg) / 10) * 10 : null;
    result.tdee = Math.round((rest + eatTotal / days) / 10) * 10;
    result.sd = Math.round(sd);
    result.avgIntake = intakeAvg;
    result.balance = intakeAvg === null ? null : Math.round(intakeAvg - result.tdee);
    const level = source === 'prior' ? 'Startwert aus Körperdaten'
      : floored ? 'Untergrenze aus Körperdaten'
      : n >= 21 && winPts.length >= 8 ? 'Hohe Genauigkeit' : n >= 14 && winPts.length >= 5 ? 'Mittlere Genauigkeit' : 'Kalibrierung';
    result.confidence = { level, label: `${level} · ${n} Tage`, days: n };
    return result;
  };

  const priorRest = anchor ? anchor.bmr * 1.2 : null;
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
    const display = weightTrendSeries(kgs, ENERGY.alphaTrend, lookFrom, today);
    const tNow = display.map.get(today);
    const tWeek = display.map.get(addDays(today, -7));
    result.trendKg = tNow === undefined ? null : Math.round(tNow * 10) / 10;
    result.slopePerWeek = tNow !== undefined && tWeek !== undefined ? tNow - tWeek : null;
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
      ? `Für die Schätzung: mind. 3 Wiegungen über 7 Tage – oder Größe & Geschlecht angeben`
      : (result.trackedDays >= 7
        ? 'Kalorien sind genug erfasst – es fehlen aktuelle Wiegungen'
        : `Kalorien an mind. 7 abgeschlossenen Tagen nötig (bisher ${result.trackedDays})`);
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
  let netSum = 0;
  for (let d = d0; d < dLast; d = addDays(d, 1)) {
    const inc = kcalByDate.get(d);
    const cal = inc > ENERGY.minKcalDay ? inc : fillIntake;
    const ex = regEat.get(d);
    const net = cal - (ex ? ex.kcal : 0);
    cum += net;
    netSum += net;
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

  // Taillen-Check nur auf den Netto-Gesamttrend anwenden (vermeidet Aufwärts-Verzerrung durch Wiege-Schwankungen)
  const fittedKgPerDay = (netSum / regSpanDays - b) / KCAL_PER_KG;
  let slopeRest = b;
  if (fittedKgPerDay > 0 && waistSteady(all, yesterday) === true) {
    slopeRest += 0.5 * fittedKgPerDay * KCAL_PER_KG;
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
  const dataRest = clamp(slopeRest, 600, 7000);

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

/** Eiweiß je kg Körpergewicht (null ohne Gewicht). */
function proteinPerKg(grams, kg) {
  return kg > 0 ? (Number(grams) || 0) / kg : null;
}

/**
 * Wie viel passt noch bis zum Kalorienziel – ausschließlich nach Kalorien.
 * Rückgabe: { state: 'nogoal' | 'full' | 'nokcal' | 'ok', max } – max in Gramm bzw. Portionen (perPortion).
 */
function maxAmountForKcal(goalKcal, baseKcal, kcalPerUnit, perPortion = false) {
  // +1e-9: Gleitkomma-Reste (0,29 × 100 = 28,999…) dürfen kein Gramm kosten
  if (!goalKcal) return { state: 'nogoal', max: null };
  const rest = goalKcal - (Number(baseKcal) || 0);
  if (rest <= 0.5) return { state: 'full', max: 0 };
  const kcal = Number(kcalPerUnit) || 0;
  if (kcal <= 0) return { state: 'nokcal', max: null };
  return { state: 'ok', max: perPortion ? Math.floor((rest * 10) / kcal + 1e-9) / 10 : Math.floor((rest * 100) / kcal + 1e-9) };
}

/**
 * Tagesstand nach einem Eintrag: je Kalorien und Eiweiß { after, goal, pct, rest, over }.
 * rest = noch offen bis zum Ziel (≥ 0), over = Überschuss (≥ 0); ohne Ziel: goal/pct/rest/over = null.
 */
function nutriAfter(base, add, goal) {
  const out = {};
  for (const k of ['kcal', 'protein']) {
    const after = (Number(base && base[k]) || 0) + (Number(add && add[k]) || 0);
    const g = goal && goal[k] > 0 ? goal[k] : null;
    out[k] = g === null
      ? { after, goal: null, pct: null, rest: null, over: null }
      : { after, goal: g, pct: Math.round((after / g) * 100), rest: Math.max(0, g - after), over: Math.max(0, after - g) };
  }
  return out;
}

/**
 * Differenz zum Tagesziel für die Kacheln: 'open' (value = noch offen), 'over' (value = Überschuss),
 * 'exact' (Punktlandung, Rundung auf die Anzeige-Genauigkeit) oder 'nogoal'.
 */
function goalGap(key, eaten, goal) {
  if (!(goal > 0)) return { state: 'nogoal', value: null };
  const step = key === 'kcal' ? 1 : 0.1;
  const diff = Math.round(((Number(eaten) || 0) - goal) / step) * step;
  if (Math.abs(diff) < step / 2) return { state: 'exact', value: 0 };
  return diff < 0 ? { state: 'open', value: Math.round(-diff * 10) / 10 } : { state: 'over', value: Math.round(diff * 10) / 10 };
}

/**
 * Netto-Analyse-Entwurf normalisieren (Meta netAnalysisDraft). Leerer Entwurf (kein Name, keine Zutat) → null.
 * Gewichte bleiben als Eingabetext erhalten, damit angefangene Eingaben (z. B. „12,“) nicht verloren gehen.
 */
function normNetDraft(d) {
  if (!d || typeof d !== 'object') return null;
  const items = (Array.isArray(d.items) ? d.items : []).slice(0, 60).map((it) => {
    if (!it || typeof it !== 'object') return null;
    const name = str(it.name).trim().slice(0, 80);
    if (!name) return null;
    return { key: str(it.key) || uid('it'), name, foodId: str(it.foodId), per100: normPer100(it.per100), grams: str(it.grams).slice(0, 12) };
  }).filter(Boolean);
  const name = str(d.name).slice(0, 80);
  if (!name.trim() && !items.length) return null;
  return { name, items, net: str(d.net).slice(0, 12), netTouched: Boolean(d.netTouched), savedAt: Number.isFinite(Number(d.savedAt)) ? Number(d.savedAt) : Date.now() };
}

/** Netto-Analyse: Summen, Brutto, Netto und Werte je 100 g des fertigen Gerichts. */
function netAnalysisCalc(items, netInput, netTouched) {
  let gross = 0;
  const tot = emptyTotals();
  for (const it of items) {
    const g = nonNeg(it.grams, RECIPE_MAX_GRAMS) || 0;
    gross += g;
    const v = valuesFor(it.per100, g);
    for (const k of NUTRI_KEYS) tot[k] += v[k];
  }
  const net = netTouched ? (nonNeg(netInput, RECIPE_MAX_GRAMS) || 0) : gross;
  const per100 = {};
  for (const k of NUTRI_KEYS) per100[k] = net > 0 ? (tot[k] / net) * 100 : 0;
  return { gross, net, tot, per100 };
}


/* ---------- Teil-Import Ernährung & Körper (reine Logik, getestet in tests/) -------------
   Liest: IRONLOG-Backups (nur der Ernährungs-/Körperteil), JSON-Arrays mit Einträgen oder Gewichten und
   CSV-Dateien (Samsung Health: nutrition, food_intake, weight – oder eigene Tabellen mit Spaltenköpfen).
   Vorhandene Daten bleiben; Doppeltes wird erkannt und übersprungen.
   ------------------------------------------------------------------------------------------ */

/** CSV → Zeilen (Trennzeichen , ; oder Tab automatisch; Anführungszeichen und Zeilenumbrüche in Feldern). */
function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const firstLines = src.split(/\r?\n/).slice(0, 3).join('\n');
  const count = (ch) => (firstLines.match(new RegExp(ch === '\t' ? '\t' : `\\${ch}`, 'g')) || []).length;
  const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"' && field === '') q = true;           // Anführungszeichen öffnen nur am Feldanfang (12" Pizza bleibt Text)
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  rows.delim = delim;
  return rows;
}

const IMPORT_FIELDS = {
  date: ['start_time', 'date', 'datum', 'day_time', 'create_time', 'time_stamp', 'timestamp', 'tag'],
  time: ['uhrzeit', 'clock', 'time'],
  offset: ['time_offset', 'offset'],
  name: ['name', 'food_name', 'title', 'lebensmittel', 'produkt', 'description'],
  meal: ['meal_type', 'mahlzeit', 'meal'],
  kcal: ['calorie', 'calories', 'kcal', 'energy', 'kalorien', 'energie'],
  carbs: ['carbohydrate', 'carbohydrates', 'carbs', 'kohlenhydrate', 'kh'],
  protein: ['protein', 'proteins', 'eiweiss', 'eiweiß'],
  fat: ['total_fat', 'fat', 'fett'],
  fiber: ['dietary_fiber', 'fiber', 'fibre', 'ballaststoffe'],
  grams: ['grams', 'gramm', 'menge', 'amount'],
  unit: ['unit', 'einheit'],
  kg: ['weight', 'gewicht', 'kg', 'body_weight'],
  note: ['comment', 'notiz', 'note']
};
const SAMSUNG_MEALS = { 100001: 'Frühstück', 100002: 'Mittagessen', 100003: 'Abendessen', 100004: 'Snack (vormittags)', 100005: 'Snack (nachmittags)', 100006: 'Snack (abends)' };

/** Spaltenname → Feld. Samsung-Präfixe wie „com.samsung.health.nutrition.calorie“ werden abgeschnitten. */
function importFieldOf(header) {
  const h = String(header || '').trim().toLowerCase().replace(/^.*\./, '').replace(/\s+/g, '_').replace(/[()]/g, '');
  for (const [field, names] of Object.entries(IMPORT_FIELDS)) {
    if (names.includes(h)) return field;
  }
  return null;
}

/**
 * Datum/Uhrzeit aus einem Zeitstempel: „2026-11-30 07:45:00.000“, ISO mit Z, „30.11.2026 07:45“, Unix-ms.
 * Samsung speichert UTC plus Spalte time_offset („UTC+0100“) → wird in Ortszeit umgerechnet.
 */
function importDateTime(rawDate, rawTime = '', rawOffset = '') {
  const v = String(rawDate || '').trim();
  if (!v) return null;
  let y, mo, d, hh = 12, mi = 0;
  let m;
  if (/^\d{12,13}$/.test(v)) {
    const dt = new Date(Number(v));
    return { date: toIso(dt), time: `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}` };
  } else if ((m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?/))) {
    [, y, mo, d] = m; if (m[4] !== undefined) { hh = +m[4]; mi = +m[5]; }
    if (/Z$|[+-]\d{2}:?\d{2}$/.test(v)) {                  // echter Zeitstempel mit Zone → Ortszeit
      const dt = new Date(v.replace(' ', 'T'));
      if (!Number.isNaN(dt.getTime())) return { date: toIso(dt), time: `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}` };
    }
  } else if ((m = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/))) {
    [, d, mo, y] = m; if (m[4] !== undefined) { hh = +m[4]; mi = +m[5]; }
  } else return null;
  const tm = String(rawTime || '').match(/^(\d{1,2}):(\d{2})/);
  if (tm) { hh = +tm[1]; mi = +tm[2]; }
  const off = String(rawOffset || '').match(/([+-])(\d{2}):?(\d{2})/);
  if (!isValidIso(`${y}-${pad2(+mo)}-${pad2(+d)}`) || hh > 23 || mi > 59) return null;    // z. B. 31.02. ablehnen statt überrollen
  let dt = new Date(Date.UTC(+y, +mo - 1, +d, hh, mi));
  if (off) {
    // Wert war UTC → Ortszeit laut Offset der Aufnahme
    const sign = off[1] === '-' ? -1 : 1;
    dt = new Date(dt.getTime() + sign * ((+off[2]) * 60 + (+off[3])) * 60000);
  }
  const iso = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  if (!isValidIso(iso)) return null;
  return { date: iso, time: `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}` };
}

/** Ein Datensatz (Objekt mit beliebigen Feldnamen) → Ernährungseintrag oder Check-in. */
function importRecord(rec, opts = {}) {
  // Je Feld gewinnt die Spalte mit dem besten Namen (Reihenfolge in IMPORT_FIELDS), z. B. start_time vor create_time
  const f = {};
  const rank = {};
  for (const [k, v] of Object.entries(rec || {})) {
    const field = importFieldOf(k);
    if (!field || v === undefined || v === null || String(v).trim() === '') continue;
    const r = IMPORT_FIELDS[field].indexOf(String(k).trim().toLowerCase().replace(/^.*\./, '').replace(/\s+/g, '_').replace(/[()]/g, ''));
    if (rank[field] === undefined || r < rank[field]) { f[field] = v; rank[field] = r; }
  }
  // IRONLOG-eigene Felder direkt übernehmen
  if (rec && rec.per100 && typeof rec.per100 === 'object' && rec.grams !== undefined) {
    const e = normNutriEntry({ ...rec, id: rec.id || uid('ne'), createdAt: rec.createdAt || Date.now() });
    return e ? { type: 'entry', value: e } : null;
  }
  const when = importDateTime(f.date, f.time, f.offset);
  if (!when) return null;
  const num = (v) => { const n = parseNum(v); return n === null || n < 0 ? null : n; };
  // Tabellen mit „;“ stammen aus deutschem Excel: „2.100“ kcal ist dort ein Tausenderpunkt
  const kcal = num(opts.deNumbers ? parseKcal(typeof f.kcal === 'string' ? f.kcal : String(f.kcal === undefined ? '' : f.kcal)) : f.kcal);
  const vals = { kcal: kcal || 0, carbs: num(f.carbs) || 0, protein: num(f.protein) || 0, fat: num(f.fat) || 0, fiber: num(f.fiber) || 0 };
  const hasFood = kcal !== null && (kcal > 0 || vals.protein > 0 || vals.carbs > 0 || vals.fat > 0);
  const kg = num(f.kg);
  if (!hasFood && kg !== null && kg >= WEIGHT_MIN && kg <= WEIGHT_MAX) {
    // Mehrere Wägungen am selben Tag: unabhängig von der Zeilenreihenfolge zählt die früheste (morgens)
    const [hh, mi] = String(when.time || '00:00').split(':').map(Number);
    const c = normWeight({ id: uid('bw'), date: when.date, kg, note: f.note || '', createdAt: 1440 - ((hh || 0) * 60 + (mi || 0)) });
    return c ? { type: 'checkin', value: c } : null;
  }
  if (!hasFood) return null;
  const mealName = SAMSUNG_MEALS[String(f.meal || '').trim()] || (f.meal && !/^\d+$/.test(String(f.meal)) ? String(f.meal) : '');
  const name = String(f.name || '').trim() || mealName || 'Importiert';
  // Werte gelten für den ganzen Eintrag → wie „Schnell eintragen“ (je Portion), Gramm nur als Info
  const e = normNutriEntry({
    id: uid('ne'), date: when.date, time: when.time, createdAt: Date.now(), name: name.slice(0, 80),
    grams: 100, per100: vals, quick: true
  });
  return e ? { type: 'entry', value: e } : null;
}

/**
 * Beliebigen Import-Text lesen. Rückgabe: { ok, source, entries, foods, checkins, skipped, error }
 */
function parseNutritionImport(text) {
  const out = { ok: false, source: '', kind: '', entries: [], foods: [], checkins: [], goals: [], profile: null, weightGoals: null, skipped: 0, error: '' };
  const t = String(text || '').trim();
  if (!t) { out.error = 'Die Datei ist leer.'; return out; }
  if (t[0] === '{' || t[0] === '[') {
    let parsed;
    try { parsed = parseJsonLenient(t); } catch (_) { out.error = 'Das ist kein gültiges JSON.'; return out; }
    const data = parsed && !Array.isArray(parsed) && parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    if (data && !Array.isArray(data) && data.nutrition && typeof data.nutrition === 'object') {
      out.source = 'IRONLOG-Backup (nur Ernährung & Körper)';
      const n = data.nutrition;
      out.entries = (Array.isArray(n.entries) ? n.entries : []).map(normNutriEntry).filter(Boolean);
      out.foods = (Array.isArray(n.foods) ? n.foods : []).map(normFood).filter(Boolean);
      out.checkins = normWeightList(n.weights);
      out.goals = normGoalList(n.goals);
      out.profile = n.profile && typeof n.profile === 'object' ? normBodyProfile(n.profile) : null;
      out.weightGoals = n.weightGoals && typeof n.weightGoals === 'object' ? normWeightGoals(n.weightGoals) : null;
      out.kind = 'ironlog';
      out.skipped = (Array.isArray(n.entries) ? n.entries.length : 0) - out.entries.length;
    } else {
      const list = Array.isArray(data) ? data
        : [...(Array.isArray(data.entries) ? data.entries : []), ...(Array.isArray(data.weights) ? data.weights : []), ...(Array.isArray(data.checkins) ? data.checkins : [])];
      out.source = 'JSON-Liste';
      for (const rec of list) {
        if (rec && typeof rec === 'object' && rec.m && rec.date && rec.kg === undefined) {          // Check-in nur mit Maßen
          const c = normWeight({ ...rec, id: rec.id || uid('bw') }); if (c) { out.checkins.push(c); continue; }
        }
        const r = importRecord(rec);
        if (!r) { out.skipped++; continue; }
        if (r.type === 'entry') out.entries.push(r.value); else out.checkins.push(r.value);
      }
    }
  } else {
    let rows = parseCsv(t);
    // Samsung Health: erste Zeile ist eine Kennung („com.samsung.health.nutrition,6313007,…“)
    // (Tabellenprogramme füllen die Kennungszeile beim Speichern mit Trennzeichen auf – leere Zellen zählen nicht.)
    const delim = rows.delim;
    const first = rows[0] || [];
    if (/^com\.samsung\./i.test(String(first[0] || '').trim()) && first.filter((x) => String(x).trim() !== '').length <= 3 && !first.some((h) => importFieldOf(h) === 'date')) {
      const type = String(first[0]).trim().replace(/^com\.samsung\.(s?health)\./i, '');
      out.source = `Samsung Health (${type})`;
      out.kind = type;
      // Nur Mahlzeiten und Gewicht: Schritte, Training oder Tagesübersichten enthalten ebenfalls „calorie“ – das sind verbrannte Kalorien
      if (!/^(nutrition|food_intake|weight)$/.test(type)) {
        out.error = `Samsung-Datei „${type}“ enthält keine Mahlzeiten oder Gewichte – übersprungen. Passend sind „nutrition“, „food_intake“ und „weight“.`;
        return out;
      }
      rows = rows.slice(1);
    } else out.source = 'CSV-Tabelle';
    if (rows.length < 2) { out.error = 'Keine Datenzeilen gefunden.'; return out; }
    const head = rows[0];
    if (!head.some((h) => importFieldOf(h) === 'date')) { out.error = 'Keine Datumsspalte gefunden (z. B. „start_time“ oder „Datum“).'; return out; }
    for (const r of rows.slice(1)) {
      const rec = {};
      head.forEach((h, i) => { rec[h] = r[i]; });
      const x = importRecord(rec, { deNumbers: delim === ';' });
      if (!x) { out.skipped++; continue; }
      if (x.type === 'entry') out.entries.push(x.value); else out.checkins.push(x.value);
    }
  }
  out.checkins = normWeightList(out.checkins);
  out.ok = out.entries.length + out.foods.length + out.checkins.length > 0;
  if (!out.ok && !out.error) out.error = 'Keine verwertbaren Ernährungs- oder Gewichtsdaten gefunden.';
  return out;
}

/** Fingerabdruck eines Eintrags, um Doppeltes auch ohne gleiche ID zu erkennen. */
const entrySignature = (e) => `${e.date}|${e.time}|${String(e.name).toLowerCase()}|${Math.round(entryValues(e).kcal)}`;

/**
 * Zusammenführen ohne Überschreiben. Rückgabe: neue Listen + Zählung.
 * Einträge: neue IDs und neue Fingerabdrücke kommen dazu. Lebensmittel: nur unbekannte IDs/Barcodes.
 * Check-ins: gleiches Datum → vorhandene Werte bleiben, fehlende Felder werden ergänzt.
 */
function mergeNutritionImport(current, incoming) {
  const ids = new Set(current.log.map((e) => e.id));
  const sigs = new Set(current.log.map(entrySignature));
  const addEntries = [];
  let dupEntries = 0;
  for (const e of incoming.entries) {
    const sig = entrySignature(e);
    if (ids.has(e.id) || sigs.has(sig)) { dupEntries++; continue; }
    ids.add(e.id);                 // gleich aussehende Einträge INNERHALB des Imports bleiben (z. B. 2× derselbe Shake)
    addEntries.push(e);
  }
  const foodIds = new Set(current.foods.map((f) => f.id));
  const codes = new Set(current.foods.map((f) => f.barcode).filter(Boolean));
  const addFoods = incoming.foods.filter((f) => !foodIds.has(f.id) && !(f.barcode && codes.has(f.barcode)));
  const byDate = new Map(current.weights.map((c) => [c.date, c]));
  const checkinIds = new Set(current.weights.map((c) => c.id));
  let newCheckins = 0;
  let filledCheckins = 0;
  for (const c of incoming.checkins) {
    const cur = byDate.get(c.date);
    if (!cur) {
      // Dieselbe ID an einem anderen Tag (Check-in wurde auf einem Gerät umdatiert): neue ID, sonst träfe Bearbeiten/Löschen beide
      const add = checkinIds.has(c.id) ? { ...c, id: uid('bw') } : c;
      checkinIds.add(add.id);
      byDate.set(c.date, add);
      newCheckins++;
      continue;
    }
    const merged = mergeCheckins(c, { ...cur, createdAt: cur.createdAt });       // vorhandene Werte gewinnen
    const sameM = (a = {}, b = {}) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
    if (merged.kg !== cur.kg || !sameM(merged.m, cur.m)) {
      byDate.set(c.date, { ...merged, id: cur.id });
      filledCheckins++;
    }
  }
  return {
    addEntries,
    addFoods,
    weights: normWeightList(Array.from(byDate.values())),
    counts: { entries: addEntries.length, dupEntries, foods: addFoods.length, newCheckins, filledCheckins }
  };
}

/* ---------- Speicher-Operationen (lesen → ändern → schreiben in einem Schritt) ---------- */
const upsertById = (list, items) => {
  const arr = Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : [];
  for (const it of items) {
    const i = arr.findIndex((x) => x.id === it.id);
    if (i >= 0) arr[i] = it; else arr.push(it);
  }
  return arr;
};
const removeIds = (list, ids) => {
  const drop = new Set(ids);
  return (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object' && !drop.has(x.id));
};

const normCreatineList = (list) => Array.from(
  new Set((Array.isArray(list) ? list : []).filter((d) => typeof d === 'string' && isValidIso(d)))
).sort();

const utcDayIndex = (iso) => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / DAY_MS);
};
const DAILY_CREATINE_ID = 'daily_creatine';
const DAILY_SUGGESTIONS = ['Creatine', 'Omega 3', 'Vitamin D', 'Magnesium', 'Zink', 'Elektrolyte'];
const defaultDailies = () => ([
  { id: DAILY_CREATINE_ID, name: 'Creatine', schedule: 'daily', interval: 2, weekdays: [1, 2, 3, 4, 5, 6, 7], startDate: '2000-01-01', createdAt: 0 }
]);
function normDailyItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim().slice(0, 60);
  if (!name) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uid('dl');
  const schedule = raw.schedule === 'interval' || raw.schedule === 'weekdays' ? raw.schedule : 'daily';
  const interval = clamp(Math.round(Number(raw.interval) || 2), 2, 30);
  const wdSet = new Set(
    (Array.isArray(raw.weekdays) ? raw.weekdays : []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7)
  );
  const weekdays = wdSet.size ? Array.from(wdSet).sort((a, b) => a - b) : [1, 2, 3, 4, 5, 6, 7];
  const startDate = isValidIso(raw.startDate) ? raw.startDate : todayIso();
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : 0;
  return { id, name, schedule, interval, weekdays, startDate, createdAt };
}
const normDailyList = (list) => dedupeById((Array.isArray(list) ? list : []).map(normDailyItem).filter(Boolean));
function normDailyLog(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!k || typeof k !== 'string') continue;
    const dates = normCreatineList(v);
    if (dates.length) out[k] = dates;
  }
  return out;
}
function isDailyDue(item, date) {
  if (!item || !isValidIso(date) || !isValidIso(item.startDate) || date < item.startDate) return false;
  if (item.schedule === 'daily') return true;
  if (item.schedule === 'interval') {
    const step = Math.max(2, Number(item.interval) || 2);
    return (utcDayIndex(date) - utcDayIndex(item.startDate)) % step === 0;
  }
  if (item.schedule === 'weekdays') {
    return Array.isArray(item.weekdays) && item.weekdays.includes(weekdayOf(date));
  }
  return false;
}
function nextDailyDue(item, fromDate = todayIso()) {
  if (!item || !isValidIso(fromDate) || !isValidIso(item.startDate)) return null;
  const cursor = fromDate < item.startDate ? item.startDate : addDays(fromDate, 1);
  if (item.schedule === 'daily') return cursor;
  if (item.schedule === 'interval') {
    if (fromDate < item.startDate) return item.startDate;
    const step = Math.max(2, Number(item.interval) || 2);
    const diff = utcDayIndex(fromDate) - utcDayIndex(item.startDate);
    return addDays(fromDate, step - (diff % step));
  }
  if (item.schedule === 'weekdays') {
    if (!Array.isArray(item.weekdays) || !item.weekdays.length) return null;
    for (let i = 0; i < 7; i++) {
      const d = addDays(cursor, i);
      if (item.weekdays.includes(weekdayOf(d))) return d;
    }
  }
  return null;
}
function upcomingDailyDates(item, fromDate = todayIso(), count = 3) {
  if (!item || !isValidIso(fromDate) || !isValidIso(item.startDate)) return [];
  const out = [];
  if (isDailyDue(item, fromDate)) out.push(fromDate);
  let cur = fromDate;
  while (out.length < count) {
    const nxt = nextDailyDue(item, cur);
    if (!nxt || nxt <= cur) break;
    out.push(nxt);
    cur = nxt;
  }
  return out;
}
function dailyScheduleLabel(item) {
  if (!item || item.schedule === 'daily') return 'Täglich';
  if (item.schedule === 'interval') return `Alle ${Math.max(2, Number(item.interval) || 2)} Tage`;
  if (item.schedule === 'weekdays') {
    const wd = Array.isArray(item.weekdays) ? item.weekdays : [];
    if (wd.length === 7) return 'Täglich';
    if (wd.length === 5 && wd.join(',') === '1,2,3,4,5') return 'Mo–Fr';
    if (wd.length === 2 && wd.join(',') === '6,7') return 'Sa, So';
    return wd.map((d) => WEEKDAYS_SHORT[d - 1]).filter(Boolean).join(', ') || 'Täglich';
  }
  return 'Täglich';
}
function calcMealStreak(trackedDates, today = todayIso()) {
  if (!isValidIso(today)) return { count: 0, activeToday: false, best: 0 };
  const valid = Array.from(new Set(
    (Array.isArray(trackedDates) ? trackedDates : []).filter((d) => typeof d === 'string' && isValidIso(d) && d <= today)
  )).sort();
  const set = new Set(valid);
  const activeToday = set.has(today);
  let count = 0;
  let cursor = activeToday ? today : addDays(today, -1);
  while (set.has(cursor)) {
    count += 1;
    cursor = addDays(cursor, -1);
  }
  let best = 0;
  let run = 0;
  let prevIdx = null;
  for (const d of valid) {
    const idx = utcDayIndex(d);
    run = prevIdx !== null && idx - prevIdx === 1 ? run + 1 : 1;
    if (run > best) best = run;
    prevIdx = idx;
  }
  return { count, activeToday, best };
}

const Nutri = {
  foods: [],
  log: [],
  goals: [],
  weights: [],
  templates: [],
  creatine: [],
  dailies: defaultDailies(),
  dailyLog: {},
  profile: { heightCm: null, sex: null },
  weightGoals: { target: null, milestones: [] },
  netDraft: null,
  loaded: false,
  loadError: null,
  _byDate: null,

  async load() {
    try {
      const [foods, log, goals, weights, profile, netDraft, weightGoals, templates, creatine, dailies, dailyLog] = await Promise.all([
        Storage.getMeta('nutriFoods'), Storage.getMeta('nutriLog'), Storage.getMeta('nutriGoals'),
        Storage.getMeta('bodyWeights'), Storage.getMeta('bodyProfile'), Storage.getMeta('netAnalysisDraft'),
        Storage.getMeta('weightGoals'), Storage.getMeta('nutriTemplates'), Storage.getMeta('nutriCreatine'),
        Storage.getMeta('nutriDailies'), Storage.getMeta('nutriDailyLog')
      ]);
      this.weightGoals = normWeightGoals(weightGoals);
      this.netDraft = normNetDraft(netDraft);
      this.weights = normWeightList(weights);
      this.profile = normBodyProfile(profile);
      this.templates = normTemplateList(templates);
      this.creatine = normCreatineList(creatine);
      this.dailies = Array.isArray(dailies) ? normDailyList(dailies) : defaultDailies();
      this.dailyLog = dailyLog && typeof dailyLog === 'object' && !Array.isArray(dailyLog) ? normDailyLog(dailyLog) : {};
      if (dailyLog == null && this.creatine.length) {
        this.dailyLog[DAILY_CREATINE_ID] = [...this.creatine];
      }
      this.foods = dedupeById((Array.isArray(foods) ? foods : []).map(normFood).filter(Boolean));
      this.log = dedupeById((Array.isArray(log) ? log : []).map(normNutriEntry).filter(Boolean));
      this.goals = normGoalList(goals);
      this.loaded = true;
      this.loadError = null;
    } catch (err) {
      // Ohne gelesenen Stand wird hier nichts geschrieben: jede Änderung arbeitet ohnehin auf dem
      // gespeicherten Stand, aber die Oberfläche soll keinen leeren Tag als „echt“ zeigen.
      console.error('[IRONLOG] Ernährungsdaten konnten nicht geladen werden:', err);
      this.loadError = err;
    }
    this.touch();
  },

  touch() { this._byDate = null; },

  byDate() {
    if (!this._byDate) {
      const m = new Map();
      for (const e of this.log) {
        if (!m.has(e.date)) m.set(e.date, []);
        m.get(e.date).push(e);
      }
      for (const list of m.values()) list.sort((a, b) => a.time.localeCompare(b.time) || a.createdAt - b.createdAt);
      this._byDate = m;
    }
    return this._byDate;
  },
  entriesOn(date) { return this.byDate().get(date) || []; },
  trackedDates() { return Array.from(this.byDate().keys()).sort(); },
  food(id) { return this.foods.find((f) => f.id === id) || null; },
  foodByBarcode(code) { return code ? this.foods.find((f) => f.barcode === code) || null : null; },

  /** Ziel-Datensatz, der an einem Tag galt: das jüngste mit „ab“ ≤ Tag; davor gilt das erste festgelegte. */
  goalRecord(date) {
    if (!this.goals.length) return null;
    let hit = null;
    for (const g of this.goals) { if (g.from <= date) hit = g; else break; }
    return hit || this.goals[0];
  },
  /** Aufgelöste Zielwerte eines Tages (Trainingstag-Ziel berücksichtigt). { kcal, carbs, …, trainDay } */
  goalFor(date) {
    const g = this.goalRecord(date);
    if (!g) return null;
    const out = { from: g.from, trainDay: false };
    const useTrain = g.trainOn && isTrainingDay(date);
    for (const k of NUTRI_KEYS) out[k] = useTrain && g.train[k] ? g.train[k] : g[k];
    out.trainDay = useTrain;
    return out;
  },
  hasGoals() { return this.goals.some((g) => NUTRI_KEYS.some((k) => g[k] || (g.trainOn && g.train[k]))); },

  _persist(key, op) {
    return Storage.bg(Storage.updateMeta(key, op));
  },

  saveEntries(entries) {
    if (!entries.length) return;
    this.log = upsertById(this.log, entries);
    this.touch();
    this._persist('nutriLog', (stored) => upsertById(stored, entries));
  },
  deleteEntries(ids) {
    if (!ids.length) return;
    this.log = removeIds(this.log, ids);
    this.touch();
    this._persist('nutriLog', (stored) => removeIds(stored, ids));
  },
  saveFood(food) {
    food.updatedAt = Date.now();
    this.foods = upsertById(this.foods, [food]);
    this._persist('nutriFoods', (stored) => upsertById(stored, [food]));
  },
  deleteFood(id) {
    this.foods = removeIds(this.foods, [id]);
    this._persist('nutriFoods', (stored) => removeIds(stored, [id]));
  },
  markUsed(food) {
    if (!food) return;
    const next = { ...food, lastUsedAt: Date.now(), uses: (food.uses || 0) + 1 };
    this.foods = upsertById(this.foods, [next]);
    this._persist('nutriFoods', (stored) => {
      const cur = (Array.isArray(stored) ? stored : []).find((x) => x && x.id === food.id);
      // Gespeicherten Stand des Produkts behalten (könnte in einem anderen Fenster bearbeitet worden sein)
      return upsertById(stored, [cur ? { ...cur, lastUsedAt: next.lastUsedAt, uses: (Number(cur.uses) || 0) + 1 } : next]);
    });
  },
  setGoal(goal) {
    const g = normGoal(goal);
    if (!g) return;
    const apply = (list) => normGoalList([...(Array.isArray(list) ? list : []).filter((x) => !x || x.from !== g.from), g]);
    this.goals = apply(this.goals);
    this._persist('nutriGoals', apply);
  },
  /** Angefangene Netto-Analyse sichern (null = löschen). Fehler stören die Eingabe nicht. */
  setNetDraft(d) {
    this.netDraft = d ? normNetDraft(d) : null;
    Storage.setMeta('netAnalysisDraft', this.netDraft).catch((e) => console.warn('[IRONLOG] Netto-Entwurf nicht gesichert:', e));
  },
  /** Größe/Geschlecht (optional) – Anker für den Grundumsatz. Nur das geänderte Feld wird übernommen. */
  setProfile(patch) {
    const apply = (cur) => normBodyProfile({ ...normBodyProfile(cur), ...patch });
    this.profile = apply(this.profile);
    this._persist('bodyProfile', apply);
  },
  /** Zielgewicht setzen/ändern (kg = null löscht Ziel und Zwischenziele). */
  setWeightTarget(kg, today = todayIso()) {
    const weights = this.weights;
    const apply = (cur) => withWeightTarget(cur, kg, weights, today);
    this.weightGoals = apply(this.weightGoals);
    this._persist('weightGoals', apply);
  },
  /** Zwischenziel anlegen oder ändern ({ id?, kg }). */
  saveMilestone(m) {
    const id = m.id || uid('wg');
    const apply = (cur) => { const g = normWeightGoals(cur); return normWeightGoals({ target: g.target, milestones: [...g.milestones.filter((x) => x.id !== id), { id, kg: m.kg }] }); };
    this.weightGoals = apply(this.weightGoals);
    this._persist('weightGoals', apply);
  },
  deleteMilestone(id) {
    const apply = (cur) => { const g = normWeightGoals(cur); return { target: g.target, milestones: g.milestones.filter((x) => x.id !== id) }; };
    this.weightGoals = apply(this.weightGoals);
    this._persist('weightGoals', apply);
  },
  /** Ein Check-in pro Tag: ein weiterer Check-in am selben Datum ergänzt den vorhandenen (Felder überschreiben). */
  saveWeight(w) {
    const next = normWeight(w);
    if (!next) return;
    const apply = (list) => {
      const arr = (Array.isArray(list) ? list : []).filter((x) => x && x.id !== next.id);
      const sameDay = normWeightList(arr).find((x) => x.date === next.date);
      const merged = sameDay ? mergeCheckins(sameDay, next) : next;
      return normWeightList([...arr.filter((x) => x.date !== next.date), merged]);
    };
    this.weights = apply(this.weights);
    this._persist('bodyWeights', apply);
  },
  deleteWeight(id) {
    this.weights = this.weights.filter((x) => x.id !== id);
    this._persist('bodyWeights', (list) => normWeightList((Array.isArray(list) ? list : []).filter((x) => x && x.id !== id)));
  },
  /** Teil-Import zusammenführen – jeweils auf dem gespeicherten Stand (auch wenn ein anderes Fenster schrieb). */
  async importMerge(incoming) {
    const [log, foods, weights] = await Promise.all([
      Storage.updateMeta('nutriLog', (stored) => {
        const cur = (Array.isArray(stored) ? stored : []).map(normNutriEntry).filter(Boolean);
        const r = mergeNutritionImport({ log: cur, foods: [], weights: [] }, { entries: incoming.entries, foods: [], checkins: [] });
        return [...cur, ...r.addEntries];
      }),
      Storage.updateMeta('nutriFoods', (stored) => {
        const cur = (Array.isArray(stored) ? stored : []).map(normFood).filter(Boolean);
        const r = mergeNutritionImport({ log: [], foods: cur, weights: [] }, { entries: [], foods: incoming.foods, checkins: [] });
        return [...cur, ...r.addFoods];
      }),
      Storage.updateMeta('bodyWeights', (stored) => {
        const cur = normWeightList(stored);
        return mergeNutritionImport({ log: [], foods: [], weights: cur }, { entries: [], foods: [], checkins: incoming.checkins }).weights;
      })
    ]);
    if (incoming.takeGoals && Array.isArray(incoming.goals) && incoming.goals.length) {
      const goals = await Storage.updateMeta('nutriGoals', (stored) => (normGoalList(stored).length ? stored : incoming.goals));
      this.goals = normGoalList(goals);
    }
    if (incoming.takeProfile && incoming.profile && !this.profile.heightCm && !this.profile.sex) this.setProfile(incoming.profile);
    if (incoming.takeWeightGoals && incoming.weightGoals && incoming.weightGoals.target) {
      const wg = await Storage.updateMeta('weightGoals', (stored) => (normWeightGoals(stored).target ? stored : incoming.weightGoals));
      this.weightGoals = normWeightGoals(wg);
    }
    this.log = dedupeById((log || []).map(normNutriEntry).filter(Boolean));
    this.foods = dedupeById((foods || []).map(normFood).filter(Boolean));
    this.weights = normWeightList(weights);
    this.touch();
  },
  saveTemplate(tpl) {
    const clean = normMealTemplate(tpl);
    if (!clean) return;
    this.templates = upsertById(this.templates, [clean]);
    this._persist('nutriTemplates', (stored) => normTemplateList(upsertById(stored, [clean])));
  },
  deleteTemplate(id) {
    this.templates = removeIds(this.templates, [id]);
    this._persist('nutriTemplates', (stored) => normTemplateList(removeIds(stored, [id])));
  },
  hasCreatine(date) { return this.creatine.includes(date); },
  toggleCreatine(date) {
    if (!isValidIso(date)) return false;
    const next = !this.hasCreatine(date);
    const apply = (stored) => {
      const set = new Set(normCreatineList(stored));
      if (next) set.add(date); else set.delete(date);
      return Array.from(set).sort();
    };
    this.creatine = apply(this.creatine);
    this._persist('nutriCreatine', apply);
    return next;
  },
  dailyItem(id) { return this.dailies.find((d) => d.id === id) || null; },
  isDailyDue(itemOrId, date) {
    const item = typeof itemOrId === 'string' ? this.dailyItem(itemOrId) : itemOrId;
    return isDailyDue(item, date);
  },
  isDailyDone(id, date) {
    if (Array.isArray(this.dailyLog[id])) return this.dailyLog[id].includes(date);
    return id === DAILY_CREATINE_ID && this.hasCreatine(date);
  },
  dailyStatusOn(date) {
    const due = [];
    const locked = [];
    let doneCount = 0;
    for (const item of this.dailies) {
      if (isDailyDue(item, date)) {
        due.push(item);
        if (this.isDailyDone(item.id, date)) doneCount += 1;
      } else {
        locked.push(item);
      }
    }
    return { due, locked, doneCount, dueCount: due.length };
  },
  doneDailiesOn(date) {
    return this.dailies.filter((item) => this.isDailyDone(item.id, date));
  },
  toggleDaily(id, date) {
    const item = this.dailyItem(id);
    if (!item || !isValidIso(date) || !isDailyDue(item, date)) return false;
    const next = !this.isDailyDone(id, date);
    const apply = (stored) => {
      const log = normDailyLog(stored);
      const base = Array.isArray(log[id])
        ? log[id]
        : (stored == null && id === DAILY_CREATINE_ID ? normCreatineList(this.creatine) : []);
      const set = new Set(base);
      if (next) set.add(date); else set.delete(date);
      if (set.size) log[id] = Array.from(set).sort();
      else delete log[id];
      return log;
    };
    this.dailyLog = apply(this.dailyLog);
    this._persist('nutriDailyLog', apply);
    if (id === DAILY_CREATINE_ID) {
      const syncCreatine = (stored) => {
        const set = new Set(normCreatineList(stored));
        if (next) set.add(date); else set.delete(date);
        return Array.from(set).sort();
      };
      this.creatine = syncCreatine(this.creatine);
      this._persist('nutriCreatine', syncCreatine);
    }
    return next;
  },
  saveDaily(raw) {
    const clean = normDailyItem(raw);
    if (!clean) return null;
    const base = (stored) => (Array.isArray(stored) ? normDailyList(stored) : defaultDailies());
    this.dailies = upsertById(this.dailies, [clean]);
    this._persist('nutriDailies', (stored) => normDailyList(upsertById(base(stored), [clean])));
    return clean;
  },
  deleteDaily(id) {
    if (!id) return;
    const base = (stored) => (Array.isArray(stored) ? normDailyList(stored) : defaultDailies());
    this.dailies = removeIds(this.dailies, [id]);
    this._persist('nutriDailies', (stored) => normDailyList(removeIds(base(stored), [id])));
    if (this.dailyLog[id]) {
      const nextLog = { ...this.dailyLog };
      delete nextLog[id];
      this.dailyLog = nextLog;
    }
    this._persist('nutriDailyLog', (stored) => {
      const log = normDailyLog(stored);
      delete log[id];
      return log;
    });
  },
  mealStreak(today = todayIso()) {
    return calcMealStreak(this.trackedDates(), today);
  },
  async clearAll() {
    await Storage.replaceStores({}, { nutriFoods: [], nutriLog: [], nutriGoals: [], bodyWeights: [], bodyProfile: null, weightGoals: null, netAnalysisDraft: null, nutriTemplates: [], nutriCreatine: [], nutriDailies: null, nutriDailyLog: {} });
    this.netDraft = null;
    this.templates = [];
    this.creatine = [];
    this.dailies = defaultDailies();
    this.dailyLog = {};
    this.weightGoals = normWeightGoals(null);
    this.weights = [];
    this.profile = normBodyProfile(null);
    this.foods = [];
    this.log = [];
    this.goals = [];
    this.touch();
  }
};

/* ---------- Ansicht ------------------------------------------------------------------ */
const nutriDate = () => (S.ui.nutri.date && isValidIso(S.ui.nutri.date) ? S.ui.nutri.date : todayIso());

Views.nutrition = {
  header() {
    const date = nutriDate();
    let subtitle = '';
    if (S.ui.nutri.tab === 'track') {
      const n = Nutri.entriesOn(date).length;
      subtitle = n ? plural(n, 'Eintrag', 'Einträge') : '';
    }
    return {
      title: 'Ernährung',
      subtitle,
      actions: S.ui.nutri.tab === 'track' && date !== todayIso()
        ? html`<button type="button" class="pill-btn pill-btn--accent" data-act="nutri-today">${icon('undo')}Heute</button>` : '',
      extra: segmented({
        act: 'nutri-tab', value: S.ui.nutri.tab, label: 'Bereich der Ernährung',
        options: [{ value: 'track', label: 'Tracking' }, { value: 'overview', label: 'Übersicht' }]
      })
    };
  },
  render() {
    const host = $('#view-nutrition');
    if (!Nutri.loaded) {
      patch(host, html`<div class="card">${emptyState({
        iconName: 'alert', title: 'Ernährungsdaten nicht erreichbar',
        text: 'Die gespeicherten Einträge konnten gerade nicht gelesen werden. Deine Daten sind unverändert.',
        action: html`<button type="button" class="btn btn--primary" data-act="nutri-retry">Erneut versuchen</button>`
      })}</div>`);
      return;
    }
    if (S.ui.nutri.tab === 'overview') {
      patch(host, nutriOverviewMarkup());
    } else {
      patch(host, nutriTrackMarkup());
    }
  }
};

Actions['nutri-retry'] = async () => { await Nutri.load(); renderView(); };

Actions['nutri-tab'] = (el) => {
  if (S.ui.nutri.tab === el.dataset.v) return;
  S.ui.nutri.tab = el.dataset.v;
  haptic();
  renderView('nutrition');
  window.scrollTo(0, 0);
};

/* ---------- Tracking ---------------------------------------------------------------- */
function nutriMeter(key, eaten, goal, kg = null) {
  const m = NUTRI_META[key];
  const open = S.ui.nutri.detail === key;
  const pct = goal ? eaten / goal : 0;
  const over = goal && pct > 1.0001;
  const pctText = goal ? `${fmtNum(Math.round(pct * 100), 0)} %` : '';
  const gap = goalGap(key, eaten, goal);
  // Fußzeile: Kalorien → Rest bzw. Überschuss; Eiweiß → g/kg (mit Gewicht), sonst ebenfalls der Rest
  let foot = '';
  let footCls = '';
  if (key === 'protein' && kg) {
    foot = `${fmtNum(Math.round(proteinPerKg(eaten, kg) * 100) / 100, 2)}${goal ? ` / ${fmtNum(Math.round(proteinPerKg(goal, kg) * 100) / 100, 2)}` : ''} g/kg`;
  } else if (gap.state === 'open') {
    foot = `noch ${fmtN(key, gap.value)} ${m.unit}`;
  } else if (gap.state === 'over') {
    foot = key === 'kcal' ? `drüber +${fmtN(key, gap.value)} ${m.unit}` : `+${fmtN(key, gap.value)} ${m.unit} über Ziel`;
    footCls = key === 'kcal' ? 'is-over' : 'is-good';
  } else if (gap.state === 'exact') {
    foot = 'Ziel genau erreicht';
    footCls = 'is-good';
  }
  return html`
    <button type="button" class="${cls('nmeter', open && 'is-open', over && key !== 'protein' && 'is-over', over && key === 'protein' && 'is-over-good', !goal && 'no-goal')}" data-act="nutri-meter" data-key="${key}"
            aria-expanded="${open ? 'true' : 'false'}"
            aria-label="${m.label}: ${fmtN(key, eaten)} ${m.unit} gegessen${goal ? `, Ziel ${fmtN(key, goal)} ${m.unit}, ${pctText}` : ', kein Ziel festgelegt'}">
      <span class="nmeter-top">
        <span class="nmeter-head">
          <span class="nmeter-name">${m.label}</span>
          <span class="nmeter-val num"><b>${fmtN(key, eaten)}</b></span>
          <span class="nmeter-goal num">${goal ? `/ ${fmtN(key, goal)} ${m.unit}` : m.unit}</span>
        </span>
        <span class="nmeter-ring">${raw(ringSvg(goal ? pct : 0, 54, 6))}<span class="nmeter-pct num">${goal ? html`${fmtNum(Math.round(pct * 100), 0)}<small>%</small>` : '–'}</span></span>
      </span>
      <span class="${cls('nmeter-foot num', footCls)}">${foot || raw('&nbsp;')}</span>
      <span class="nmeter-detail" ${open ? '' : raw('hidden')}>
        ${goal
          ? html`<span><em>Gegessen</em><b class="num">${fmtN(key, eaten)} ${m.unit}</b></span>
                 <span><em>Ziel</em><b class="num">${fmtN(key, goal)} ${m.unit}</b></span>
                 <span><em>Erreicht</em><b class="num">${pctText}</b></span>
                 ${goalGapRow(key, eaten, goal)}
                 ${key === 'protein' && kg ? html`<span><em>Pro kg (${fmtKg(kg)})</em><b class="num">${fmtNum(Math.round(proteinPerKg(eaten, kg) * 100) / 100, 2)} g/kg</b></span>` : ''}`
          : html`<span class="nmeter-nogoal">Kein Ziel festgelegt – unter Plan › Ernährungsziele eintragen.</span>`}
      </span>
    </button>`;
}

function goalGapRow(key, eaten, goal) {
  const gap = goalGap(key, eaten, goal);
  const unit = NUTRI_META[key].unit;
  if (gap.state === 'open') return html`<span class="nmeter-gap"><em>Noch offen</em><b class="num">${fmtN(key, gap.value)} ${unit}</b></span>`;
  if (gap.state === 'over') return html`<span class="nmeter-gap is-over"><em>Über Ziel</em><b class="num">+${fmtN(key, gap.value)} ${unit}</b></span>`;
  if (gap.state === 'exact') return html`<span class="nmeter-gap is-exact"><em>Über Ziel</em><b class="num">0 ${unit}</b></span>`;
  return '';
}

function nutriMini(key, eaten, goal) {
  const m = NUTRI_META[key];
  const pct = goal ? clamp(eaten / goal, 0, 1) : 0;
  return html`
    <div class="nmini" data-k="${key}">
      <span class="nmini-label">${m.short}</span>
      <span class="nmini-val num"><b>${fmtN(key, eaten)}</b>${goal ? html`<i>/${fmtN(key, goal)}</i>` : ''}<small> g</small></span>
      <span class="nmini-track" ${goal ? '' : raw('hidden')}><i style="transform:scaleX(${pct.toFixed(3)})"></i></span>
    </div>`;
}

function nutriTrackMarkup() {
  const date = nutriDate();
  const today = todayIso();
  const entries = Nutri.entriesOn(date);
  const tot = sumEntries(entries);
  const goal = Nutri.goalFor(date) || {};
  const rel = relativeDay(date);
  const streak = Nutri.mealStreak(today);
  const dailyStat = Nutri.dailyStatusOn(date);
  const rows = entries.map((e) => {
    const v = entryValues(e);
    const amount = e.quick
      ? (e.portion ? `${fmtNum(e.portion.count, 1)} × ${e.portion.label}` : 'Schnell eingetragen')
      : (e.portion ? `${fmtNum(e.portion.count, 1)} × ${e.portion.label} · ${fmtG(e.grams)}` : fmtG(e.grams));
    return html`
      <div class="nrow" data-key="${e.id}">
        <span class="ntime">
          <span class="ntime-text num" aria-hidden="true">${e.time}</span>
          <input type="time" class="ntime-input" value="${e.time}" data-change="nutri-time" data-act="open-picker" data-id="${e.id}"
                 aria-label="Uhrzeit von ${e.name}: ${e.time}. Tippen zum Ändern">
        </span>
        <button type="button" class="nrow-main" data-act="nutri-entry" data-id="${e.id}">
          <span class="nrow-text">
            <span class="nrow-title">${e.name}${e.kind === 'recipe' ? html` <span class="badge">Netto</span>` : ''}</span>
            <span class="nrow-sub num">${amount}</span>
          </span>
          <span class="nrow-end num"><b>${fmtN('kcal', v.kcal)}</b><small>kcal</small><i>${fmtN('protein', v.protein)} g E</i></span>
        </button>
      </div>`;
  });

  return html`
    <div class="weekbar nutri-daybar">
      <div class="weekbar-label">
        <b>${rel || fmtDate(date, 'day')}</b>
        <span class="num">${rel ? fmtDate(date, 'day') : fmtDate(date, 'numeric')}</span>
        <button type="button" class="${cls('nstreak', streak.count > 0 && 'is-on', streak.activeToday && 'is-today')}" data-act="nutri-streak"
                aria-label="Mahlzeiten-Serie: ${plural(streak.count, 'Tag', 'Tage')} in Folge">
          ${icon('flame')}<span class="num">${streak.count}</span>
        </button>
      </div>
      <div class="weekbar-nav">
        <button type="button" class="icon-btn" data-act="nutri-day" data-dir="-1" aria-label="Vorheriger Tag">${icon('chevron-left')}</button>
        <button type="button" class="icon-btn" data-act="nutri-day" data-dir="1" aria-label="Nächster Tag" ${date >= today ? raw('disabled') : ''}>${icon('chevron-right')}</button>
        <span class="icon-btn datepick">
          ${icon('calendar')}
          <input type="date" class="datepick-input" value="${date}" max="${today}" data-change="nutri-pick-date" data-act="open-picker" aria-label="Datum wählen">
        </span>
      </div>
    </div>

    <section class="card nsum" aria-label="Tagesstand">
      <div class="nmeters">
        ${nutriMeter('kcal', tot.kcal, goal.kcal)}
        ${nutriMeter('protein', tot.protein, goal.protein, weightOn(Nutri.weights, date))}
      </div>
      <div class="nminis">
        ${nutriMini('carbs', tot.carbs, goal.carbs)}
        ${nutriMini('fat', tot.fat, goal.fat)}
        ${nutriMini('fiber', tot.fiber, goal.fiber)}
      </div>
      ${goal.trainDay ? html`<p class="nsum-train">${icon('dumbbell')}<span>Trainingstag – es gilt dein Trainingstag-Ziel</span></p>` : ''}
      ${Nutri.hasGoals() ? '' : html`
        <button type="button" class="nsum-hint" data-act="nutri-goto-goals">${icon('target')}<span>Tagesziele festlegen</span>${icon('chevron-right')}</button>`}
    </section>

    <div class="nactions">
      <button type="button" class="btn btn--primary btn--lg" data-act="nutri-add">${icon('plus')}Eintragen</button>
      <button type="button" class="btn btn--tonal btn--lg" data-act="nutri-quick" aria-label="Schnell eintragen: Nährwerte direkt eingeben">${icon('bolt')}Schnell</button>
      <button type="button" class="btn btn--tonal btn--lg" data-act="nutri-scan" aria-label="Barcode scannen">${icon('scan')}Scan</button>
    </div>

    <div class="npower-bar">
      <button type="button" class="${cls('npower-btn', dailyStat.dueCount > 0 && dailyStat.doneCount === dailyStat.dueCount && 'is-done')}" data-act="nutri-dailies">
        ${icon('check-circle')}Daily${dailyStat.dueCount ? html` <span class="${cls('badge num', dailyStat.doneCount === dailyStat.dueCount && 'badge--accent')}">${dailyStat.doneCount}/${dailyStat.dueCount}</span>` : ''}
      </button>
      <button type="button" class="npower-btn" data-act="nutri-paste" aria-label="Import: Nährwerte aus Text oder Zwischenablage einfügen">${icon('clipboard')}Import</button>
    </div>

    ${entries.length ? html`
      <section class="card nlist" aria-label="Einträge">
        <div class="nlist-rows" data-animate-children>${rows}</div>
      </section>` : html`
      <div class="card">${emptyState({
        iconName: 'apple',
        title: date === today ? 'Heute noch nichts eingetragen' : 'Keine Einträge an diesem Tag',
        text: 'Lebensmittel suchen, Barcode scannen oder unter „Eintragen“ Einträge vom Vortag übernehmen.'
      })}</div>`}`;
}

Actions['nutri-meter'] = (el) => {
  const key = el.dataset.key;
  S.ui.nutri.detail = S.ui.nutri.detail === key ? null : key;
  haptic();
  renderView('nutrition');
};

Actions['nutri-streak'] = () => {
  haptic();
  const s = Nutri.mealStreak(todayIso());
  if (!s.count) {
    toast('Noch keine Serie – trage heute eine Mahlzeit ein, um sie zu starten.');
  } else if (s.activeToday) {
    toast(`Mahlzeiten-Serie: ${plural(s.count, 'Tag', 'Tage')} in Folge aktiv (Bestwert: ${plural(s.best, 'Tag', 'Tage')})`, { type: 'success' });
  } else {
    toast(`Serie bei ${plural(s.count, 'Tag', 'Tagen')} – trage heute noch eine Mahlzeit ein, damit sie weiterläuft.`);
  }
};

function setNutriDate(date) {
  const today = todayIso();
  if (!isValidIso(date)) return;
  if (date > today) date = today;
  S.ui.nutri.date = date === today ? null : date;
  renderView('nutrition');
}
Actions['nutri-today'] = () => { haptic(); setNutriDate(todayIso()); };
Actions['nutri-day'] = (el) => { haptic(); setNutriDate(addDays(nutriDate(), Number(el.dataset.dir) || 0)); };
Changes['nutri-pick-date'] = (el) => { if (isValidIso(el.value)) setNutriDate(el.value); };
Actions['nutri-goto-goals'] = () => { S.ui.planTab = 'goals'; switchTab('plan'); };

Changes['nutri-time'] = (el) => {
  const e = Nutri.log.find((x) => x.id === el.dataset.id);
  if (!e) return;
  const t = String(el.value || '');
  if (!TIME_RE.test(t)) { el.value = e.time; return; }
  if (t === e.time) return;
  Nutri.saveEntries([{ ...e, time: t }]);
  if (App.isIos) {
    const txt = el.parentElement && el.parentElement.querySelector('.ntime-text');
    if (txt) txt.textContent = t;
    if (!el.dataset.pendingRender) {
      el.dataset.pendingRender = '1';
      el.addEventListener('blur', () => { delete el.dataset.pendingRender; renderView('nutrition'); }, { once: true });
    }
    return;
  }
  el.blur();
  renderView('nutrition');
};

/* ---------- Lebensmittel suchen / auswählen -------------------------------------------- */
const foldText = (s) => String(s || '').toLocaleLowerCase('de').normalize('NFD').replace(/[̀-ͯ]/g, '');

function searchFoods(query) {
  const q = foldText(query).trim();
  const list = Nutri.foods.slice();
  if (!q) {
    return list.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0) || (b.uses || 0) - (a.uses || 0) || a.name.localeCompare(b.name, 'de'));
  }
  const words = q.split(/\s+/).filter(Boolean);
  const digits = q.replace(/\D/g, '');
  return list
    .map((f) => {
      const hay = foldText(`${f.name} ${f.brand}`);
      if (digits.length >= 4 && f.barcode && f.barcode.includes(digits)) return { f, score: 100 };
      if (!words.every((w) => hay.includes(w))) return null;
      const name = foldText(f.name);
      const score = (name.startsWith(words[0]) ? 20 : 0) + Math.min(10, f.uses || 0);
      return { f, score };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || (b.f.lastUsedAt || 0) - (a.f.lastUsedAt || 0))
    .map((x) => x.f);
}

function foodRow(f) {
  const p = f.per100;
  return html`
    <div class="pick-row" data-key="${f.id}">
      <button type="button" class="pick-food" data-n="pick" data-id="${f.id}">
        <span class="row-icon ${f.kind === 'recipe' ? 'row-icon--accent' : ''}">${icon(f.kind === 'recipe' ? 'layers' : 'apple')}</span>
        <span class="row-text">
          <span class="row-title">${f.name}${f.kind === 'recipe' ? html` <span class="badge">Netto</span>` : ''}</span>
          <span class="row-sub num">${f.brand ? `${f.brand} · ` : ''}${fmtN('kcal', p.kcal)} kcal · ${fmtN('protein', p.protein)} g E / ${f.quick ? 'Portion' : '100 g'}</span>
        </span>
      </button>
      <button type="button" class="icon-btn" data-n="food-menu" data-id="${f.id}" aria-label="Aktionen für ${f.name}">${icon('more')}</button>
    </div>`;
}

/**
 * Such-Sheet. mode 'track' trägt direkt ein; mode 'pick' gibt das gewählte Lebensmittel zurück
 * (Netto-Analyse). onPick(food) wird SYNCHRON im Tipp aufgerufen – so kann das Mengen-Sheet die
 * Tastatur direkt öffnen (iOS erlaubt das nur innerhalb der Nutzeraktion).
 */
function openFoodPicker({ mode = 'track', date = nutriDate(), onPick = null } = {}) {
  let query = '';
  let limit = 40;
  const PICK_STEP = 40;
  // Online-Vorschläge (Open Food Facts): nur nach kurzer Tipp-Pause oder auf Wunsch
  const online = { q: '', status: 'idle', items: [], ctrl: null, timer: 0 };
  const filterOf = () => (['all', 'product', 'recipe'].includes(S.ui.nutri.filter) ? S.ui.nutri.filter : 'all');
  const qTrim = () => query.trim();

  const onlineMarkup = () => {
    const q = qTrim();
    if (filterOf() === 'recipe' || q.length < 3) return '';
    if (online.q === q && online.status === 'loading') {
      return html`<div class="pick-online-head"><span class="nspinner nspinner--sm" aria-hidden="true"></span><span>Suche bei Open Food Facts …</span></div>`;
    }
    if (online.q === q && online.status === 'done') {
      if (!online.items.length) return html`<p class="pick-empty">Open Food Facts: keine passenden Produkte mit Nährwerten.</p>`;
      return html`
        <div class="pick-online-head"><span>Online-Vorschläge · Open Food Facts</span></div>
        ${online.items.map((it, i) => html`
          <div class="pick-row" data-key="off-${it.barcode || i}">
            <button type="button" class="pick-food" data-n="online" data-i="${i}">
              <span class="row-icon">${icon('globe')}</span>
              <span class="row-text">
                <span class="row-title">${it.name}</span>
                <span class="row-sub num">${it.brand ? `${it.brand} · ` : ''}${fmtN('kcal', it.per100.kcal)} kcal${it.per100.protein !== undefined ? ` · ${fmtN('protein', it.per100.protein)} g E` : ''} / 100 g</span>
              </span>
            </button>
          </div>`)}`;
    }
    const failed = online.q === q && (online.status === 'error' || online.status === 'offline');
    return html`
      <button type="button" class="pick-online-btn" data-n="online-search">
        ${icon('globe')}<span>${failed
          ? (online.status === 'offline' ? 'Offline – erneut online suchen' : 'Online-Suche fehlgeschlagen – erneut versuchen')
          : `Online nach „${q}“ suchen`}</span>
      </button>`;
  };

  const listMarkup = () => {
    const f = filterOf();
    const found = searchFoods(query).filter((x) => (f === 'all' || (f === 'recipe' ? x.kind === 'recipe' : x.kind !== 'recipe')) && !(mode === 'pick' && x.quick));
    const shown = found.slice(0, limit);
    let local;
    if (!Nutri.foods.length) {
      local = html`<p class="pick-empty">Noch keine eigenen Lebensmittel. Scanne einen Barcode, suche online oder lege ein Produkt an – es steht danach hier offline zur Verfügung.</p>`;
    } else if (!found.length) {
      local = html`<p class="pick-empty">${qTrim() ? `Nichts Gespeichertes für „${qTrim()}“.` : (f === 'recipe' ? 'Noch keine Netto-Analysen.' : 'Noch keine Produkte.')}</p>`;
    } else {
      local = html`${shown.map(foodRow)}${found.length > shown.length
        ? html`<button type="button" class="btn btn--ghost btn--block pick-more" data-n="more">Weitere anzeigen (${fmtNum(found.length - shown.length, 0)})</button>` : ''}`;
    }
    return html`${local}${onlineMarkup()}`;
  };
  const FILTERS = [['all', 'Alle'], ['product', 'Produkte'], ['recipe', 'Netto']];
  const filterChips = () => html`
    <div class="seg seg--sm pick-filter" role="group" aria-label="Filter" style="--seg-n:3;--seg-i:${Math.max(0, FILTERS.findIndex(([v]) => v === filterOf()))}">
      ${FILTERS.map(([v, l]) => html`
        <button type="button" class="${cls('seg-btn', filterOf() === v && 'is-active')}" data-n="filter" data-v="${v}" aria-pressed="${filterOf() === v ? 'true' : 'false'}">${l}</button>`)}
    </div>`;
  const prevCount = mode === 'track' ? Nutri.entriesOn(addDays(date, -1)).length : 0;
  const bodyMarkup = () => html`
    <div class="pick-search">
      ${icon('search', 'pick-search-icon')}
      <input class="input" type="search" placeholder="Lebensmittel oder Netto-Analyse suchen" value="${query}" data-autofocus
             autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" data-n-input="q" aria-label="Suche">
      <button type="button" class="pick-clear" data-n="clear" aria-label="Suche leeren" ${query ? '' : raw('hidden')}>${icon('x')}</button>
    </div>
    <div class="pick-tools">
      ${mode === 'track' ? html`
        <button type="button" class="pick-tool" data-n="quick" aria-label="Schnell eintragen">${icon('bolt')}<span>Schnell</span></button>
        <button type="button" class="pick-tool" data-n="new" aria-label="Neues Produkt anlegen">${icon('plus')}<span>Neu</span></button>
        <button type="button" class="pick-tool" data-n="net" aria-label="Netto-Analyse">${icon('layers')}<span>Netto</span></button>
        <button type="button" class="pick-tool" data-n="yesterday" aria-label="Einträge vom Vortag übernehmen" ${prevCount ? '' : raw('disabled')}>${icon('copy')}<span>Vortag</span></button>` : html`
        <button type="button" class="pick-tool" data-n="new" aria-label="Neues Produkt anlegen">${icon('plus')}<span>Neu</span></button>
        <button type="button" class="pick-tool" data-n="manual" aria-label="Werte eingeben">${icon('pencil')}<span>Werte</span></button>
        <button type="button" class="pick-tool" data-n="scan" aria-label="Barcode scannen">${icon('scan')}<span>Scan</span></button>`}
    </div>
    <div data-filter>${filterChips()}</div>
    <div class="pick-results" data-results>${listMarkup()}</div>`;

  const cancelOnline = () => {
    clearTimeout(online.timer);
    if (online.ctrl) { try { online.ctrl.abort(); } catch (_) { /* egal */ } }
    online.ctrl = null;
  };

  Sheets.open({
    title: mode === 'pick' ? 'Zutat hinzufügen' : 'Eintragen',
    subtitle: mode === 'track' && date !== todayIso() ? fmtDate(date, 'full') : '',
    className: 'layer--tall',
    body: bodyMarkup(),
    onClose: cancelOnline,
    onMount(el, handle) {
      const refresh = () => {
        if (handle.closed) return;
        patch(el.querySelector('[data-results]'), listMarkup());
        patch(el.querySelector('[data-filter]'), filterChips());
      };
      const runOnline = async () => {
        const q = qTrim();
        if (q.length < 3 || filterOf() === 'recipe') return;
        cancelOnline();
        if (!navigator.onLine) { Object.assign(online, { q, status: 'offline', items: [] }); refresh(); return; }
        const ctrl = new AbortController();
        Object.assign(online, { q, status: 'loading', items: [], ctrl });
        refresh();
        try {
          const items = await searchOpenFoodFacts(q, ctrl.signal);
          if (online.ctrl !== ctrl) return;              // inzwischen neue Suche
          Object.assign(online, { status: 'done', items, ctrl: null });
        } catch (err) {
          if (online.ctrl !== ctrl) return;
          Object.assign(online, { status: 'error', items: [], ctrl: null });
        }
        refresh();
      };
      el.addEventListener('input', (e) => {
        if (!e.target.matches('[data-n-input="q"]')) return;
        query = e.target.value;
        limit = PICK_STEP;
        const clr = el.querySelector('[data-n="clear"]');
        if (clr) clr.hidden = !query;
        cancelOnline();
        if (online.q !== qTrim()) Object.assign(online, { status: 'idle', items: [] });
        refresh();
        if (qTrim().length >= 3) online.timer = setTimeout(runOnline, 700);
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.matches('[data-n-input="q"]')) {
          e.preventDefault();
          const f = filterOf();
          const first = searchFoods(query).find((x) => (f === 'all' || (f === 'recipe' ? x.kind === 'recipe' : x.kind !== 'recipe')) && !(mode === 'pick' && x.quick));
          if (first) choose(first);
          else { e.target.blur(); runOnline(); }
        }
      });
      const choose = (food) => {
        handle.close();
        if (mode === 'pick') { if (onPick) onPick(food); return; }
        openAmountSheet({ food, date });
      };
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-n]');
        if (!b) return;
        e.preventDefault();          // Morphing kann den Knopf umbauen – kein versehentliches Absenden
        const what = b.dataset.n;
        if (what === 'pick') {
          const food = Nutri.food(b.dataset.id);
          if (food) choose(food);
        } else if (what === 'filter') {
          S.ui.nutri.filter = b.dataset.v;
          limit = PICK_STEP;
          haptic();
          refresh();
        } else if (what === 'more') {
          limit += PICK_STEP;
          refresh();
        } else if (what === 'online-search') {
          runOnline();
        } else if (what === 'online') {
          // Pflicht-Prüfdialog: gespeichert wird erst nach Bestätigung
          const it = online.items[Number(b.dataset.i)];
          if (!it) return;
          handle.close();
          openFoodEditor({ prefill: clone(it), source: 'off', then: mode === 'pick' ? 'pick' : 'track', date, onPick });
        } else if (what === 'clear') {
          const inp = el.querySelector('[data-n-input="q"]');
          query = '';
          limit = PICK_STEP;
          cancelOnline();
          Object.assign(online, { q: '', status: 'idle', items: [] });
          b.hidden = true;
          if (inp) { inp.value = ''; try { inp.focus(); } catch (_) { /* egal */ } }
          refresh();
        } else if (what === 'yesterday') {
          if (b.disabled) return;
          handle.close();
          Actions['nutri-copy'](null, null, date);
        } else if (what === 'quick') {
          handle.close();
          openQuickAdd({ date, name: query.trim() });
        } else if (what === 'scan') {
          handle.close();
          openScanner({ mode, date, onPick });
        } else if (what === 'new') {
          handle.close();
          openFoodEditor({ prefill: { name: query.trim() }, then: mode === 'pick' ? 'pick' : 'track', date, onPick });
        } else if (what === 'manual') {
          handle.close();
          openFoodEditor({ prefill: { name: query.trim() }, then: 'pick', saveToDb: false, onPick });
        } else if (what === 'net') {
          handle.close();
          openNetAnalysis({ date });
        } else if (what === 'food-menu') {
          const food = Nutri.food(b.dataset.id);
          if (!food) return;
          const choice = await actionSheet({
            title: food.name,
            subtitle: food.kind === 'recipe' ? 'Netto-Analyse' : (food.brand || 'Produkt'),
            actions: [
              { value: 'edit', label: food.kind === 'recipe' ? 'Netto-Analyse bearbeiten' : 'Werte bearbeiten', icon: 'pencil', hint: 'Frühere Einträge bleiben unverändert' },
              ...(food.kind === 'recipe' ? [{ value: 'dup', label: 'Duplizieren', icon: 'copy', hint: 'Kopie mit allen Zutaten – das Original bleibt unverändert' }] : []),
              { value: 'delete', label: 'Aus der Liste löschen', icon: 'trash', danger: true, hint: 'Einträge im Tagebuch bleiben erhalten' }
            ]
          });
          if (choice === 'dup') {
            handle.close();
            openNetAnalysis({ food, date, duplicate: true });
          } else if (choice === 'edit') {
            handle.close();
            if (food.kind === 'recipe') openNetAnalysis({ food, date, thenTrack: false });
            else if (food.quick) openQuickAdd({ food });
            else openFoodEditor({ food, then: 'none' });
          } else if (choice === 'delete') {
            Nutri.deleteFood(food.id);
            refresh();
            toast(`„${food.name}“ gelöscht`, {
              action: { label: 'Rückgängig', run: () => { Nutri.saveFood(food); if (!handle.closed) refresh(); } }
            });
          }
        }
      });
    }
  });
}

Actions['nutri-add'] = () => openFoodPicker({ mode: 'track', date: nutriDate() });

/* ---------- Menge eintragen ----------------------------------------------------------- */
/** Vorgeschlagene Menge: zuletzt genutzte Menge dieses Lebensmittels, sonst die erste Portion, sonst 100 g. */
function suggestedAmount(food) {
  let last = null;
  for (const e of Nutri.log) {
    if (e.foodId === food.id && (!last || e.createdAt > last.createdAt)) last = e;
  }
  if (last) return { grams: last.grams, portion: last.portion ? food.portions.find((p) => p.label === last.portion.label) || null : null, count: last.portion ? last.portion.count : 1 };
  // Portionen über der Eintragsgrenze (z. B. „Ganzes Gericht“ mit 6 kg) nicht vorschlagen
  const fit = food.portions.find((p) => p.grams <= NUTRI_MAX_GRAMS);
  if (fit) return { grams: fit.grams, portion: fit, count: 1 };
  return { grams: 100, portion: null, count: 1 };
}

/* ---------- Live-Bedarfsdeckung & Kalorien-Grammgrenze --------------------------------- */
/** Summen eines Tages ohne den gerade bearbeiteten Eintrag (dessen Kalorien zählen nicht gegen das Restbudget). */
function nutriDayBase(date, excludeId = null) {
  return sumEntries(Nutri.entriesOn(date).filter((e) => e.id !== excludeId));
}
const nutriDayWord = (date) => {
  const rel = relativeDay(date);
  return rel ? rel.toLowerCase() : `am ${fmtDate(date, 'numeric')}`;
};

/**
 * Live-Vorschau: Im Mittelpunkt steht der Tagesstand DANACH („Danach heute: 1.000 / 2.700 kcal (37 %)“),
 * darunter Eiweiß, Rest bis zum Ziel bzw. Überschuss und – kleiner – was dieser Eintrag selbst beiträgt.
 */
function nutriImpactMarkup({ date, base, add, lead = 'Dieser Eintrag' }) {
  const goal = Nutri.goalFor(date) || {};
  const a = nutriAfter(base, add, goal);
  const pctTxt = (x) => (x.pct !== null ? ` (${fmtNum(x.pct, 0)} %)` : '');
  const k = a.kcal;
  const pr = a.protein;
  const baseFill = k.goal ? clamp((Number(base.kcal) || 0) / k.goal, 0, 1) : 0;
  const afterFill = k.goal ? clamp(k.after / k.goal, 0, 1) : 0;
  const restParts = [];
  if (k.goal) restParts.push(k.over > 0.5 ? html`<b class="is-over">+${fmtN('kcal', k.over)} kcal über Ziel</b>` : html`noch <b>${fmtN('kcal', k.rest)} kcal</b>`);
  if (pr.goal) restParts.push(pr.over > 0.05 ? html`<b class="is-over-soft">+${fmtN('protein', pr.over)} g Eiweiß über Ziel</b>` : html`noch <b>${fmtN('protein', pr.rest)} g Eiweiß</b>`);
  return html`
    <div class="${cls('nimpact num', k.goal && k.over > 0.5 && 'is-over')}">
      <p class="nimpact-head">Danach ${nutriDayWord(date)}</p>
      <p class="nimpact-main"><b>${fmtN('kcal', k.after)}</b>${k.goal ? html`<i> / ${fmtN('kcal', k.goal)}</i>` : ''} kcal<span class="nimpact-pct">${pctTxt(k)}</span></p>
      ${k.goal ? html`<span class="nimpact-bar" aria-hidden="true"><i class="is-base" style="transform:scaleX(${baseFill.toFixed(3)})"></i><i class="is-add" style="transform:scaleX(${afterFill.toFixed(3)})"></i></span>` : ''}
      <p class="nimpact-prot"><b>${fmtN('protein', pr.after)}</b>${pr.goal ? ` / ${fmtN('protein', pr.goal)}` : ''} g Eiweiß${pctTxt(pr)}</p>
      ${restParts.length ? html`<p class="nimpact-rest">${restParts.map((x, i) => html`${i ? ' · ' : ''}${x}`)}</p>` : ''}
      <p class="nimpact-add">${lead}: ${fmtN('kcal', add.kcal)} kcal${goal.kcal ? ` (${fmtNum(Math.round((add.kcal / goal.kcal) * 100), 0)} %)` : ''} · ${fmtN('protein', add.protein)} g Eiweiß</p>
    </div>`;
}

/**
 * Wie viel passt noch bis zum Kalorienziel? Ausschließlich auf Kalorienbasis; ohne Kalorienziel ausgeblendet.
 * current: aktuell gewählte Menge (Gramm bzw. Portionen) – wird markiert, wenn sie über der Grenze liegt.
 * chip: kompakter Knopf zum Übernehmen der Höchstmenge (Mengen-Sheet).
 */
function nutriMaxMarkup({ date, base, per100, perPortion = false, current = null, suffix = '', chip = false }) {
  const goal = Nutri.goalFor(date);
  if (!goal || !goal.kcal) return '';
  const label = `Bis Kalorienziel (${fmtN('kcal', goal.kcal)} kcal${goal.trainDay ? ', Trainingstag' : ''})`;
  const r = maxAmountForKcal(goal.kcal, base.kcal, per100.kcal, perPortion);
  if (r.state === 'full') return html`<p class="nmax is-full">${icon('target')}<span>Kalorienziel bereits erreicht – jede weitere Menge liegt darüber</span></p>`;
  if (r.state === 'nokcal') return html`<p class="nmax">${icon('target')}<span>${label}: enthält keine Kalorien</span></p>`;
  const max = r.max;
  const over = current !== null && current > max + (perPortion ? 0.05 : 0.5);
  const amountTxt = perPortion ? `${fmtNum(max, 1)} ${max === 1 ? 'Portion' : 'Portionen'}` : `${fmtNum(max, 0)} g`;
  // Der Chip übernimmt höchstens, was ein einzelner Eintrag fassen darf
  const chipVal = Math.min(max, perPortion ? 50 : NUTRI_MAX_GRAMS);
  const chipTxt = perPortion ? `${fmtNum(chipVal, 1)} ${chipVal === 1 ? 'Portion' : 'Portionen'}` : `${fmtNum(chipVal, 0)} g`;
  const same = current !== null && Math.abs(current - chipVal) < (perPortion ? 0.05 : 0.5);
  return html`
    <div class="${cls('nmax', over && 'is-over')}">${icon('target')}
      <span>${label}: max. <b class="num">${amountTxt}</b>${suffix} möglich${over ? html`<br><small>Deine Menge liegt ${perPortion ? `${fmtNum(r1((current - max) * 10) / 10, 1)} Portionen` : `${fmtNum(Math.round(current - max), 0)} g`} darüber</small>` : ''}</span>
      ${chip && max > 0 && !same ? html`<button type="button" class="chip chip--sm nmax-chip num" data-n="max-chip" data-g="${String(chipVal)}">${chipTxt} übernehmen</button>` : ''}
    </div>`;
}

/** Zuletzt frei abgewogene Grammzahlen dieses Lebensmittels (ohne 100 g und ohne Portionsgrößen). */
function recentGrams(food, limit = 3) {
  if (!food) return [];
  const skip = new Set([100, ...food.portions.map((p) => p.grams)]);
  const list = Nutri.log.filter((e) => e.foodId === food.id && !e.portion).sort((a, b) => b.createdAt - a.createdAt);
  const out = [];
  for (const e of list) {
    const g = r1(e.grams);
    if (skip.has(g) || out.includes(g)) continue;
    out.push(g);
    if (out.length >= limit) break;
  }
  return out;
}

/** Eintrag mit aktueller Uhrzeit erneut zum selben Tag hinzufügen. */
function repeatNutriEntry(entry) {
  const copy = { ...clone(entry), id: uid('ne'), time: nowHHMM(), createdAt: Date.now() };
  Nutri.saveEntries([copy]);
  const food = Nutri.food(entry.foodId);
  if (food) Nutri.markUsed(food);
  haptic('success');
  if (S.ui.tab === 'nutrition') renderView('nutrition');
  toast(`${entry.name} nochmal eingetragen`, {
    type: 'success',
    action: { label: 'Rückgängig', run: () => { Nutri.deleteEntries([copy.id]); renderView('nutrition'); } }
  });
}

/**
 * Mengen-Sheet für neues (food) oder bestehendes (entry) Tagebuch-Element.
 * Fokus liegt direkt im Grammfeld (Zahlentastatur mit Komma). Bei gewählter Portion gibt es zusätzlich
 * ein frei editierbares Faktor-Feld (z. B. 0,8 × Becher).
 */
function openAmountSheet({ food = null, entry = null, date = nutriDate() }) {
  const per100 = entry ? entry.per100 : food.per100;
  const portions = food ? food.portions : [];
  const name = entry ? entry.name : food.name;
  const start = entry
    ? { grams: entry.grams, portion: entry.portion ? portions.find((p) => p.label === entry.portion.label) || null : null, count: entry.portion ? entry.portion.count : 1 }
    : suggestedAmount(food);
  const st = {
    grams: numToInput(start.grams),
    portion: start.portion,
    factor: numToInput(start.portion ? r1(start.count * 100) / 100 : 1),
    time: entry ? entry.time : nowHHMM()
  };
  // Schnell-Gerichte: Werte gelten je Portion → statt Gramm wird die Anzahl der Portionen eingegeben (1 Portion = 100 Recheneinheiten)
  const perPortion = Boolean((food && food.quick) || (entry && entry.quick));
  if (perPortion) st.grams = numToInput(r1((Number(start.grams) || 100) / 100));
  const gramsOf = () => (perPortion ? (nonNeg(st.grams, 99) || 0) * 100 : (nonNeg(st.grams, NUTRI_MAX_GRAMS) || 0));
  const factorOf = () => nonNeg(st.factor, 99) || 0;
  const recent = perPortion ? [] : recentGrams(food);
  const base = nutriDayBase(date, entry ? entry.id : null);

  const preview = () => {
    const v = valuesFor(per100, gramsOf());
    return html`
      <div class="namount-preview num" aria-live="polite">
        <span class="is-main"><b>${fmtN('kcal', v.kcal)}</b> kcal</span>
        <span><b>${fmtN('protein', v.protein)}</b> g Eiweiß</span>
        <span><b>${fmtN('carbs', v.carbs)}</b> g KH</span>
        <span><b>${fmtN('fat', v.fat)}</b> g Fett</span>
        <span><b>${fmtN('fiber', v.fiber)}</b> g Ballaststoffe</span>
      </div>
      <div class="nlive" aria-live="polite">
        ${nutriImpactMarkup({ date, base, add: v })}
        ${nutriMaxMarkup({ date, base, per100, perPortion, current: perPortion ? (nonNeg(st.grams) || 0) : gramsOf(), chip: true })}
      </div>`;
  };
  const gNum = () => nonNeg(st.grams);
  const chips = () => (perPortion ? '' : html`
    <div class="chips namount-chips" role="group" aria-label="Menge wählen">
      <button type="button" class="${cls('chip', !st.portion && gNum() === 100 && 'is-selected')}" data-n="grams-chip" data-g="100">100 g</button>
      ${portions.map((p) => {
        const sel = st.portion && st.portion.id === p.id;
        return html`<button type="button" class="${cls('chip', sel && 'is-selected')}" data-n="portion" data-id="${p.id}"
                    aria-label="${p.label}, ${fmtG(p.grams)}${sel ? `, Faktor ${fmtNum(factorOf(), 2)}` : ''}">
            <span>${p.label}</span><small class="num">${fmtNum(p.grams, 1)} g</small></button>`;
      })}
      ${recent.map((g) => html`<button type="button" class="${cls('chip chip--recent', !st.portion && gNum() === g && 'is-selected')}" data-n="grams-chip" data-g="${g}"
            aria-label="Zuletzt: ${fmtG(g)}">${icon('history')}<span class="num">${fmtNum(g, 1)} g</span></button>`)}
    </div>`);

  const body = () => html`
    <form class="form namount" novalidate>
      ${chips()}
      <div class="${cls('namount-row', st.portion && !perPortion && 'has-factor')}">
        ${/* Faktor-Feld immer im DOM (nur ausgeblendet): so verschiebt das Morphing nie das fokussierte Grammfeld */ ''}
        <div class="field namount-factor" data-key="factor" ${st.portion && !perPortion ? '' : raw('hidden')}>
          <label class="field-label" for="namount-f">${st.portion ? st.portion.label : 'Portion'}</label>
          <div class="input-unit input-unit--lead">
            <span>×</span>
            <input class="input num" id="namount-f" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
                   value="${st.factor}" data-select-on-focus data-n-input="factor" aria-label="Faktor für ${st.portion ? st.portion.label : 'die Portion'}">
          </div>
        </div>
        <div class="field namount-grams" data-key="grams">
          <label class="field-label" for="namount-g">${perPortion ? 'Portionen' : 'Menge'}</label>
          <div class="input-unit">
            <input class="input num" id="namount-g" name="grams" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
                   value="${st.grams}" data-autofocus="select" data-select-on-focus data-n-input="grams">
            <span>${perPortion ? '×' : 'g'}</span>
          </div>
        </div>
        <div class="field namount-time" data-key="time">
          <label class="field-label" for="namount-t">Uhrzeit</label>
          <input class="input num" id="namount-t" name="time" type="time" value="${st.time}" data-n-input="time">
        </div>
      </div>
      ${preview()}
      <p class="form-error" role="alert" hidden></p>
      <button type="submit" class="btn btn--primary btn--lg btn--block">${entry ? 'Speichern' : 'Eintragen'}</button>
      ${entry ? html`
        <div class="btn-row namount-more">
          <button type="button" class="btn btn--tonal btn--lg" data-n="repeat">${icon('copy')}Nochmal eintragen</button>
          <button type="button" class="btn btn--ghost btn--lg" style="color:var(--danger)" data-n="delete">${icon('trash')}Löschen</button>
        </div>` : ''}
    </form>`;

  Sheets.open({
    title: name,
    subtitle: `${entry ? fmtDate(entry.date, 'day') + ' · ' : (date !== todayIso() ? fmtDate(date, 'day') + ' · ' : '')}${perPortion ? '1 Portion' : '100 g'} = ${fmtN('kcal', per100.kcal)} kcal · ${fmtN('protein', per100.protein)} g Eiweiß`,
    body: body(),
    onMount(el, handle) {
      const rerender = () => handle.setBody(body());
      // Morphing lässt fokussierte Felder in Ruhe – berechnete Werte daher gezielt setzen
      const setField = (sel, v) => { const f = el.querySelector(sel); if (f && f.value !== v) f.value = v; };
      el.addEventListener('input', (e) => {
        const t = e.target;
        if (t.matches('[data-n-input="grams"]')) {
          st.grams = t.value;
          if (!perPortion && st.portion) {
            // Portion bleibt aktiv, solange die Menge einem (Komma-)Vielfachen entspricht – sonst sauber lösen
            const g = nonNeg(t.value) || 0;
            const f = Math.round((g / st.portion.grams) * 100) / 100;
            if (g > 0 && f > 0 && Math.abs(f * st.portion.grams - g) <= 0.05) st.factor = numToInput(f);
            else { st.portion = null; st.factor = '1'; }
          }
          rerender();
        } else if (t.matches('[data-n-input="factor"]')) {
          st.factor = t.value;
          const f = factorOf();
          if (f > 0 && st.portion) st.grams = numToInput(r1(st.portion.grams * f));
          rerender();
          setField('#namount-g', st.grams);
        } else if (t.matches('[data-n-input="time"]')) {
          st.time = t.value;
        }
      });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-n]');
        if (!b) return;
        e.preventDefault();          // Morphing kann den Knopf umbauen – kein versehentliches Absenden
        if (b.dataset.n === 'grams-chip' || b.dataset.n === 'max-chip') {
          st.portion = null; st.factor = '1'; st.grams = numToInput(Number(b.dataset.g));
        } else if (b.dataset.n === 'portion') {
          const p = portions.find((x) => x.id === b.dataset.id);
          if (!p) return;
          // erneuter Tipp auf dieselbe Portion: +1
          if (st.portion && st.portion.id === p.id) st.factor = numToInput(Math.min(99, r1((factorOf() + 1) * 100) / 100));
          else { st.portion = p; st.factor = '1'; }
          st.grams = numToInput(r1(p.grams * factorOf()));
        } else if (b.dataset.n === 'delete') {
          handle.close();
          deleteNutriEntryWithUndo(entry);
          return;
        } else if (b.dataset.n === 'repeat') {
          handle.close();
          repeatNutriEntry(entry);
          return;
        } else return;
        haptic();
        rerender();
        setField('#namount-g', st.grams);
        setField('#namount-f', st.factor);
      });
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const errEl = el.querySelector('.form-error');
        const rawAmount = nonNeg(st.grams);
        const grams = perPortion ? (rawAmount || 0) * 100 : rawAmount;
        if (!grams || grams > NUTRI_MAX_GRAMS || (perPortion && rawAmount > 50)) {
          errEl.textContent = perPortion
            ? (rawAmount > 50 ? 'Höchstens 50 Portionen pro Eintrag.' : 'Bitte die Anzahl der Portionen eintragen.')
            : (grams > NUTRI_MAX_GRAMS ? `Höchstens ${fmtNum(NUTRI_MAX_GRAMS, 0)} g pro Eintrag.` : 'Bitte eine Menge in Gramm eintragen.');
          errEl.hidden = false;
          haptic('warn');
          const g = el.querySelector('#namount-g');
          if (g) g.focus();
          return;
        }
        const time = TIME_RE.test(st.time) ? st.time : (entry ? entry.time : nowHHMM());
        const portion = perPortion
          ? { label: 'Portion', count: r1(rawAmount) }
          : (st.portion ? { label: st.portion.label, count: Math.round((grams / st.portion.grams) * 100) / 100 } : null);
        if (entry) {
          const next = { ...entry, grams: r1(grams), time };
          if (portion) next.portion = portion; else delete next.portion;
          Nutri.saveEntries([next]);
        } else {
          const next = {
            id: uid('ne'), date, time, createdAt: Date.now(), foodId: food.id, name: food.name,
            grams: r1(grams), per100: { ...food.per100 }
          };
          if (food.brand) next.brand = food.brand;
          if (food.kind === 'recipe') next.kind = 'recipe';
          if (food.quick) next.quick = true;
          if (portion) next.portion = portion;
          Nutri.saveEntries([next]);
          Nutri.markUsed(food);
          haptic('success');
        }
        handle.close();
        if (S.ui.tab === 'nutrition') renderView('nutrition');
        if (!entry) toast(`${name} · ${perPortion ? `${fmtNum(r1(rawAmount), 1)} Portion${rawAmount === 1 ? '' : 'en'}` : fmtG(grams)} eingetragen`, { type: 'success', duration: 2200 });
      });
    }
  });
}

function deleteNutriEntryWithUndo(entry) {
  Nutri.deleteEntries([entry.id]);
  renderView('nutrition');
  toast(`„${entry.name}“ gelöscht`, {
    action: { label: 'Rückgängig', run: () => { Nutri.saveEntries([entry]); renderView('nutrition'); } }
  });
}

Actions['nutri-entry'] = (el) => {
  const entry = Nutri.log.find((e) => e.id === el.dataset.id);
  if (!entry) return;
  const food = Nutri.food(entry.foodId);
  if (entry.quick && !food) { openQuickAdd({ entry }); return; }
  // Portionen des Produkts anbieten, aber mit den Werten des Eintrags rechnen (Historie bleibt unverändert)
  openAmountSheet({ entry, food: food ? { ...food, per100: entry.per100 } : null, date: entry.date });
};


/* ---------- Schnell eintragen ------------------------------------------------------------- */
/**
 * Wie „Schnell hinzufügen“ bei Yazio: Kalorien, KH, Eiweiß, Fett und Ballaststoffe EINMAL direkt für das
 * Gericht eingeben – ohne Produkt und ohne Grammzahl. Optional als Gericht merken; es steht danach in der
 * Suche und wird mit einem Tipp (Anzahl Portionen) erneut eingetragen.
 * Modi: neuer Eintrag (prefill = erkannte Werte aus dem Text-Import) | entry = Schnell-Eintrag bearbeiten | food = gemerktes Gericht bearbeiten.
 */
function openQuickAdd({ date = nutriDate(), name = '', entry = null, food = null, prefill = null } = {}) {
  const src = entry ? entry.per100 : (food ? food.per100 : prefill);
  const factor = entry ? (Number(entry.grams) || 100) / 100 : 1;   // Eintrag mit mehreren Portionen: Gesamtwerte zeigen
  const st = {
    name: entry ? entry.name : (food ? food.name : name),
    vals: Object.fromEntries(NUTRI_KEYS.map((k) => [k, src ? numToInput(r1((src[k] || 0) * factor)) : ''])),
    time: entry ? entry.time : nowHHMM(),
    remember: Boolean(food)
  };
  const quickVals = () => {
    const out = {};
    for (const k of NUTRI_KEYS) out[k] = nonNeg(k === 'kcal' ? parseKcal(st.vals[k]) : st.vals[k], k === 'kcal' ? 9000 : 1000) || 0;
    return out;
  };
  const body = () => html`
    <form class="form nquick" novalidate>
      <div class="field">
        <label class="field-label" for="nq-name">Name <small>optional</small></label>
        <input class="input" id="nq-name" type="text" value="${st.name}" maxlength="80" placeholder="z. B. Döner, Kantinenessen" autocomplete="off" autocapitalize="sentences" data-n-input="name">
      </div>
      <fieldset class="field">
        <legend class="field-label">Nährwerte ${food ? 'pro Portion' : 'für das ganze Gericht'}</legend>
        <div class="nfood-grid">
          ${NUTRI_KEYS.map((k) => html`
            <label class="nfood-val">
              <span>${NUTRI_META[k].label}</span>
              <span class="input-unit">
                <input class="input num" type="text" inputmode="decimal" autocomplete="off" value="${st.vals[k]}" placeholder="0" data-n-input="val" data-k="${k}"
                       data-select-on-focus ${k === 'kcal' && !prefill ? raw('data-autofocus') : ''}>
                <span>${NUTRI_META[k].unit}</span>
              </span>
            </label>`)}
        </div>
      </fieldset>
      ${food ? '' : html`<div class="nlive">${nutriImpactMarkup({ date: entry ? entry.date : date, base: nutriDayBase(entry ? entry.date : date, entry ? entry.id : null), add: quickVals() })}</div>`}
      ${food ? '' : html`
        <div class="namount-row">
          <div class="field namount-time">
            <label class="field-label" for="nq-time">Uhrzeit</label>
            <input class="input num" id="nq-time" type="time" value="${st.time}" data-n-input="time">
          </div>
        </div>
        ${entry ? '' : html`
          <label class="switch-row">
            <span class="switch-text"><b>Als Gericht merken</b><small>Erscheint in der Suche und lässt sich mit einem Tipp erneut eintragen</small></span>
            <input type="checkbox" class="switch" data-n-input="remember" ${st.remember ? raw('checked') : ''}>
          </label>`}`}
      <p class="form-error" role="alert" hidden></p>
      <button type="submit" class="btn btn--primary btn--lg btn--block">${food || entry || prefill ? 'Speichern' : 'Eintragen'}</button>
      ${entry ? html`
        <div class="btn-row namount-more">
          <button type="button" class="btn btn--tonal btn--lg" data-n="repeat">${icon('copy')}Nochmal eintragen</button>
          <button type="button" class="btn btn--ghost btn--lg" style="color:var(--danger)" data-n="delete">${icon('trash')}Löschen</button>
        </div>` : ''}
    </form>`;

  Sheets.open({
    title: food ? 'Gericht bearbeiten' : (entry ? 'Schnell-Eintrag' : (prefill ? 'Import prüfen' : 'Schnell eintragen')),
    subtitle: food ? 'Frühere Einträge behalten ihre Werte' : (date !== todayIso() && !entry ? fmtDate(date, 'full') : ''),
    body: body(),
    onMount(el, handle) {
      el.addEventListener('input', (e) => {
        const t = e.target;
        const k = t.dataset.nInput;
        if (k === 'name') st.name = t.value;
        else if (k === 'val') { st.vals[t.dataset.k] = t.value; if (!food) handle.setBody(body()); }
        else if (k === 'time') st.time = t.value;
      });
      el.addEventListener('change', (e) => { if (e.target.dataset.nInput === 'remember') st.remember = e.target.checked; });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-n="delete"]');
        if (b && entry) { handle.close(); deleteNutriEntryWithUndo(entry); return; }
        if (e.target.closest('[data-n="repeat"]') && entry) { handle.close(); repeatNutriEntry(entry); }
      });
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const errEl = el.querySelector('.form-error');
        const fail = (msg, sel) => { errEl.textContent = msg; errEl.hidden = false; haptic('warn'); const f = sel && el.querySelector(sel); if (f) f.focus(); };
        const vals = {};
        for (const k of NUTRI_KEYS) {
          const rv = String(st.vals[k] || '').trim();
          const v = rv === '' ? 0 : nonNeg(k === 'kcal' ? parseKcal(rv) : rv);   // wie die Vorschau: „1.200“ = 1200 kcal
          const max = k === 'kcal' ? 9000 : 1000;
          if (v === null || v > max) return fail(`${NUTRI_META[k].label}: bitte eine Zahl bis ${fmtNum(max, 0)} eintragen.`, `[data-k="${k}"]`);
          vals[k] = r1(v);
        }
        if (!vals.kcal && !vals.carbs && !vals.protein && !vals.fat) return fail('Bitte mindestens die Kalorien eintragen.', '[data-k="kcal"]');
        const label = st.name.trim() || 'Schnell eingetragen';
        const time = TIME_RE.test(st.time) ? st.time : nowHHMM();
        // Gespeichert wird je Portion (1 Portion = 100 Recheneinheiten) – so passen die bestehenden Summen ohne Sonderfall.
        if (food) {
          Nutri.saveFood(normFood({ ...food, name: label, per100: vals }));
          handle.close();
          toast('Gericht gespeichert · frühere Einträge unverändert', { type: 'success' });
          if (S.ui.tab === 'nutrition') renderView('nutrition');
          return;
        }
        if (entry) {
          const next = { ...entry, name: label, time, grams: 100, per100: vals };
          delete next.portion;
          Nutri.saveEntries([next]);
          handle.close();
          renderView('nutrition');
          return;
        }
        let foodId = '';
        if (st.remember) {
          const f = normFood({ id: uid('food'), kind: 'product', quick: true, name: label, per100: vals, portions: [], createdAt: Date.now(), lastUsedAt: Date.now(), uses: 1 });
          Nutri.saveFood(f);
          foodId = f.id;
        }
        const next = { id: uid('ne'), date, time, createdAt: Date.now(), foodId, name: label, grams: 100, per100: vals, quick: true };
        if (foodId) next.portion = { label: 'Portion', count: 1 };
        Nutri.saveEntries([next]);
        haptic('success');
        handle.close();
        if (S.ui.tab === 'nutrition') renderView('nutrition');
        toast(`${st.name.trim() ? `${label} · ` : ''}${fmtN('kcal', vals.kcal)} kcal eingetragen`, { type: 'success', duration: 2200 });
      });
    }
  });
}

Actions['nutri-quick'] = () => openQuickAdd({ date: nutriDate() });

/* ---------- Nährwerte aus Text / Zwischenablage ------------------------------------------- */
Actions['nutri-paste'] = () => {
  const date = nutriDate();
  Sheets.open({
    title: 'Nährwerte importieren',
    subtitle: date !== todayIso() ? fmtDate(date, 'full') : '',
    body: html`
      <form class="form" novalidate>
        <button type="button" class="btn btn--tonal btn--lg btn--block" data-n="clip">${icon('clipboard')}Aus Zwischenablage einfügen</button>
        <div class="field">
          <label class="field-label" for="np-text">Oder Text hier einfügen</label>
          <textarea class="input input--area" id="np-text" rows="6" autocomplete="off" aria-describedby="np-hint" placeholder="Weihnachtsessen&#10;Kalorien: 1250&#10;Kohlenhydrate: 110&#10;Eiweiß: 45&#10;Fett: 55&#10;Ballaststoffe: 8"></textarea>
          <p class="field-hint" id="np-hint">Kurzform: 1250, 110, 45, 55, 8 (Kalorien, Kohlenhydrate, Eiweiß, Fett, Ballaststoffe)</p>
        </div>
        <p class="form-error" role="alert" hidden></p>
        <button type="submit" class="btn btn--primary btn--lg btn--block">Werte prüfen</button>
      </form>`,
    onMount(el, handle) {
      const area = el.querySelector('#np-text');
      const errEl = el.querySelector('.form-error');
      const fail = (msg) => { errEl.textContent = msg; errEl.hidden = false; haptic('warn'); area.focus(); };
      const review = () => {
        if (!area.value.trim()) return fail('Füge zuerst einen Text mit Nährwerten ein.');
        const hit = parseNutriText(area.value);
        if (!hit) return fail('Keine Nährwerte erkannt. Nutze z. B. „Kalorien: 1250“ oder „1250, 110, 45, 55, 8“.');
        handle.close();
        openQuickAdd({ date, name: hit.name, prefill: hit.vals });
      };
      area.addEventListener('input', () => { errEl.hidden = true; });
      el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); review(); });
      el.querySelector('[data-n="clip"]').addEventListener('click', async () => {
        let text;
        try { text = await navigator.clipboard.readText(); } catch (_) { text = null; }      // blockiert, abgelehnt oder nicht vorhanden
        if (handle.closed) return;
        if (text === null) return fail('Kein Zugriff auf die Zwischenablage. Halte das Textfeld gedrückt und wähle „Einfügen“.');
        if (!text.trim()) return fail('Die Zwischenablage enthält keinen Text.');
        area.value = text;
        review();
      });
    }
  });
};

/* ---------- Vortag übernehmen --------------------------------------------------------- */
Actions['nutri-copy'] = (el, ev, forDate) => {
  const date = isValidIso(forDate) ? forDate : nutriDate();
  const from = addDays(date, -1);
  const source = Nutri.entriesOn(from);
  if (!source.length) { toast('Am Vortag gibt es keine Einträge.'); return; }
  const picked = new Set();
  const body = () => html`
    <div class="ncopy">
      <div class="ncopy-head">
        <span class="hint">Einzelne Einträge antippen, die du übernehmen möchtest.</span>
        <button type="button" class="text-btn" data-n="all">${picked.size === source.length ? 'Keine' : 'Alle'}</button>
      </div>
      <div class="group">
        ${source.map((e) => {
          const v = entryValues(e);
          const on = picked.has(e.id);
          return html`
            <button type="button" class="${cls('row ncopy-row', on && 'is-on')}" data-n="toggle" data-id="${e.id}" aria-pressed="${on ? 'true' : 'false'}" data-key="${e.id}">
              <span class="ncopy-check">${on ? icon('check') : ''}</span>
              <span class="row-text">
                <span class="row-title">${e.name}</span>
                <span class="row-sub num">${e.time} · ${e.quick ? (e.portion ? `${fmtNum(e.portion.count, 1)} × ${e.portion.label}` : 'Schnell eingetragen') : `${e.portion ? `${fmtNum(e.portion.count, 1)} × ${e.portion.label} · ` : ''}${fmtG(e.grams)}`}</span>
              </span>
              <span class="row-end num">${fmtN('kcal', v.kcal)} kcal</span>
            </button>`;
        })}
      </div>
      <button type="button" class="btn btn--primary btn--lg btn--block" data-n="apply" ${picked.size ? '' : raw('disabled')}>
        ${picked.size ? `${plural(picked.size, 'Eintrag', 'Einträge')} übernehmen` : 'Einträge auswählen'}
      </button>
    </div>`;
  Sheets.open({
    title: 'Vom Vortag übernehmen',
    subtitle: `${fmtDate(from, 'full')} → ${relativeDay(date) || fmtDate(date, 'day')}`,
    body: body(),
    onMount(el, handle) {
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-n]');
        if (!b) return;
        e.preventDefault();          // Morphing kann den Knopf umbauen – kein versehentliches Absenden
        if (b.dataset.n === 'toggle') {
          if (picked.has(b.dataset.id)) picked.delete(b.dataset.id); else picked.add(b.dataset.id);
          haptic();
        } else if (b.dataset.n === 'all') {
          if (picked.size === source.length) picked.clear(); else source.forEach((x) => picked.add(x.id));
        } else if (b.dataset.n === 'apply') {
          const isToday = date === todayIso();
          const now = Date.now();
          const time = nowHHMM();
          const copies = source.filter((x) => picked.has(x.id)).map((x, i) => {
            const c = { ...clone(x), id: uid('ne'), date, createdAt: now + i };
            // Heute: aktuelle Uhrzeit (wie jeder neue Eintrag); beim Nachtragen eines früheren Tages die ursprüngliche
            if (isToday) c.time = time;
            return c;
          });
          Nutri.saveEntries(copies);
          handle.close();
          renderView('nutrition');
          haptic('success');
          toast(`${plural(copies.length, 'Eintrag', 'Einträge')} übernommen`, {
            type: 'success',
            action: { label: 'Rückgängig', run: () => { Nutri.deleteEntries(copies.map((c) => c.id)); renderView('nutrition'); } }
          });
          return;
        } else return;
        handle.setBody(body());
      });
    }
  });
};

/* ---------- Produkt anlegen / prüfen ----------------------------------------------------- */
/**
 * Prüf-Dialog. Gespeichert wird erst beim Bestätigen – abgebrochene Scans hinterlassen nichts.
 * then: 'track' (danach Menge eintragen) | 'pick' (an Netto-Analyse zurückgeben) | 'none'
 * saveToDb=false: nur Werte erfassen (Zutat einer Netto-Analyse), nichts dauerhaft speichern.
 */
function openFoodEditor({ food = null, prefill = {}, source = '', then = 'none', date = nutriDate(), onPick = null, saveToDb = true, editTitle = '', submitLabel = '' }) {
  const base = food || {};
  const p100 = base.per100 || prefill.per100 || {};
  const st = {
    name: base.name || prefill.name || '',
    brand: base.brand || prefill.brand || '',
    barcode: base.barcode || prefill.barcode || '',
    per: Object.fromEntries(NUTRI_KEYS.map((k) => [k, Number.isFinite(Number(p100[k])) && p100[k] !== null && p100[k] !== '' ? numToInput(r1(p100[k])) : ''])),
    portions: (base.portions || prefill.portions || []).map((p) => ({ id: p.id || uid('por'), label: p.label, grams: numToInput(p.grams) }))
  };

  const plausibility = () => {
    const v = {};
    for (const k of NUTRI_KEYS) v[k] = nonNeg(st.per[k]) || 0;
    const macroSum = v.carbs + v.protein + v.fat + v.fiber;
    if (macroSum > 100.5) return { kind: 'error', text: `KH, Eiweiß, Fett und Ballaststoffe ergeben zusammen ${fmtNum(r1(macroSum), 1)} g – mehr als 100 g sind pro 100 g nicht möglich.` };
    const calc = 4 * v.carbs + 4 * v.protein + 9 * v.fat + 2 * v.fiber;
    if (v.kcal > 0 && calc > 0 && Math.abs(calc - v.kcal) > Math.max(25, v.kcal * 0.2)) {
      return { kind: 'warn', text: `Aus den Makros ergeben sich etwa ${fmtNum(Math.round(calc), 0)} kcal – bitte die Werte prüfen.` };
    }
    return null;
  };

  const body = () => {
    const pl = plausibility();
    return html`
      <form class="form nfood" novalidate>
        ${source === 'off' ? html`
          <div class="notice">${icon('info')}<div class="notice-text"><b>Werte von Open Food Facts</b><span>Bitte mit der Verpackung abgleichen und bei Bedarf korrigieren.</span></div></div>` : ''}
        ${source === 'notfound' ? html`
          <div class="notice notice--warn">${icon('alert')}<div class="notice-text"><b>Produkt nicht gefunden</b><span>${prefill.reason || 'Bitte die Werte von der Verpackung eintragen.'}</span></div></div>` : ''}
        <div class="field">
          <label class="field-label" for="nf-name">Name</label>
          <input class="input" id="nf-name" type="text" value="${st.name}" maxlength="80" autocomplete="off" autocapitalize="sentences" data-n-input="name"
                 ${st.name ? '' : raw('data-autofocus')}>
        </div>
        ${saveToDb ? html`
        <div class="nfood-two">
          <div class="field">
            <label class="field-label" for="nf-brand">Marke <small>optional</small></label>
            <input class="input" id="nf-brand" type="text" value="${st.brand}" maxlength="60" autocomplete="off" data-n-input="brand">
          </div>
          <div class="field">
            <label class="field-label" for="nf-code">Barcode <small>optional</small></label>
            <input class="input num" id="nf-code" type="text" inputmode="numeric" value="${st.barcode}" maxlength="20" autocomplete="off" data-n-input="barcode">
          </div>
        </div>` : ''}
        <fieldset class="field">
          <legend class="field-label">Nährwerte pro 100 g</legend>
          <div class="nfood-grid">
            ${NUTRI_KEYS.map((k) => html`
              <label class="nfood-val">
                <span>${NUTRI_META[k].label}</span>
                <span class="input-unit">
                  <input class="input num" type="text" inputmode="decimal" autocomplete="off" value="${st.per[k]}" data-n-input="per" data-k="${k}"
                         data-select-on-focus placeholder="0" ${st.name && k === 'kcal' && !st.per.kcal ? raw('data-autofocus') : ''}>
                  <span>${NUTRI_META[k].unit}</span>
                </span>
              </label>`)}
          </div>
          ${pl ? html`<p class="${cls('nfood-check', pl.kind === 'error' && 'is-error')}">${icon('alert')}<span>${pl.text}</span></p>` : ''}
        </fieldset>
        ${saveToDb ? html`
        <fieldset class="field">
          <legend class="field-label">Portionen <small>optional, z. B. 1 Becher = 200 g</small></legend>
          <div class="nfood-portions">
            ${st.portions.map((p) => html`
              <div class="nfood-portion" data-key="${p.id}">
                <input class="input" type="text" value="${p.label}" placeholder="z. B. Scoop" maxlength="40" aria-label="Bezeichnung der Portion" data-n-input="plabel" data-id="${p.id}">
                <span class="input-unit">
                  <input class="input num" type="text" inputmode="decimal" value="${p.grams}" placeholder="30" aria-label="Gramm je Portion" data-n-input="pgrams" data-id="${p.id}">
                  <span>g</span>
                </span>
                <button type="button" class="icon-btn" data-n="premove" data-id="${p.id}" aria-label="Portion entfernen">${icon('x')}</button>
              </div>`)}
            <button type="button" class="add-set" data-n="padd">${icon('plus')}Portion hinzufügen</button>
          </div>
        </fieldset>` : ''}
        <p class="form-error" role="alert" hidden></p>
        <button type="submit" class="btn btn--primary btn--lg btn--block">${
          submitLabel || (then === 'track' ? 'Speichern & eintragen' : then === 'pick' ? 'Als Zutat übernehmen' : 'Speichern')}</button>
      </form>`;
  };

  Sheets.open({
    title: editTitle || (food ? 'Werte bearbeiten' : (source === 'off' ? 'Produkt prüfen' : (saveToDb ? 'Neues Produkt' : 'Zutat eingeben'))),
    subtitle: food ? 'Frühere Einträge behalten ihre Werte' : '',
    className: 'layer--tall',
    body: body(),
    onMount(el, handle) {
      const rerender = () => handle.setBody(body());
      el.addEventListener('input', (e) => {
        const t = e.target;
        const k = t.dataset.nInput;
        if (!k) return;
        if (k === 'name') st.name = t.value;
        else if (k === 'brand') st.brand = t.value;
        else if (k === 'barcode') st.barcode = t.value;
        else if (k === 'per') { st.per[t.dataset.k] = t.value; rerender(); }
        else if (k === 'plabel' || k === 'pgrams') {
          const p = st.portions.find((x) => x.id === t.dataset.id);
          if (p) p[k === 'plabel' ? 'label' : 'grams'] = t.value;
        }
      });
      enterMovesOn(el, '[data-n-input="plabel"], [data-n-input="pgrams"]');
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-n]');
        if (!b) return;
        e.preventDefault();          // Morphing kann den Knopf umbauen – kein versehentliches Absenden
        if (b.dataset.n === 'padd') {
          const p = { id: uid('por'), label: '', grams: '' };
          st.portions.push(p);
          rerender();
          const inp = el.querySelector(`[data-n-input="plabel"][data-id="${p.id}"]`);
          if (inp) inp.focus();
        } else if (b.dataset.n === 'premove') {
          st.portions = st.portions.filter((x) => x.id !== b.dataset.id);
          rerender();
        }
      });
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const errEl = el.querySelector('.form-error');
        const fail = (msg, focusSel) => {
          errEl.textContent = msg;
          errEl.hidden = false;
          haptic('warn');
          const f = focusSel && el.querySelector(focusSel);
          if (f) f.focus();
        };
        const name = st.name.trim();
        if (!name) return fail('Bitte einen Namen eintragen.', '#nf-name');
        const per100 = {};
        for (const k of NUTRI_KEYS) {
          const raw0 = String(st.per[k] || '').trim();
          const v = raw0 === '' ? 0 : nonNeg(raw0);
          if (v === null) return fail(`${NUTRI_META[k].label}: bitte eine Zahl eintragen.`, `[data-k="${k}"]`);
          if (v > NUTRI_META[k].max) return fail(`${NUTRI_META[k].label}: höchstens ${NUTRI_META[k].max} ${NUTRI_META[k].unit} pro 100 g.`, `[data-k="${k}"]`);
          per100[k] = r1(v);
        }
        if (String(st.per.kcal || '').trim() === '') return fail('Bitte mindestens die Kalorien eintragen.', '[data-k="kcal"]');
        const pl = plausibility();
        if (pl && pl.kind === 'error') return fail(pl.text, '[data-k="carbs"]');
        const portions = [];
        for (const p of st.portions) {
          const label = String(p.label || '').trim();
          const grams = nonNeg(p.grams, NUTRI_MAX_GRAMS);
          if (!label && !String(p.grams || '').trim()) continue;      // leere Zeile einfach ignorieren
          if (!label || !grams) return fail('Jede Portion braucht eine Bezeichnung und eine Grammzahl.', `[data-id="${p.id}"]`);
          portions.push({ id: p.id, label: label.slice(0, 40), grams: r1(grams) });
        }
        const barcode = String(st.barcode || '').replace(/\D/g, '');
        if (saveToDb && barcode) {
          const dup = Nutri.foodByBarcode(barcode);
          if (dup && (!food || dup.id !== food.id)) return fail(`Dieser Barcode gehört schon zu „${dup.name}“.`, '#nf-code');
        }
        const next = normFood({
          ...(food || {}),
          id: food ? food.id : uid('food'),
          kind: food ? food.kind : 'product',
          name, brand: st.brand, barcode, per100, portions,
          createdAt: food ? food.createdAt : Date.now()
        });
        if (saveToDb) Nutri.saveFood(next);
        handle.close();
        if (then === 'track') openAmountSheet({ food: next, date });
        else if (then === 'pick') { if (onPick) onPick(next); }
        else {
          toast(food ? 'Werte gespeichert · frühere Einträge unverändert' : 'Produkt gespeichert', { type: 'success' });
          if (S.ui.tab === 'nutrition') renderView('nutrition');
        }
      });
    }
  });
}

/* ---------- Barcode-Scanner + Open Food Facts --------------------------------------------- */
let zxingModule = null;
/** ZXing (Barcode-Erkennung ohne BarcodeDetector, z. B. iPhone) als Skript aus dem eigenen Ordner laden. */
function loadZxing() {
  if (window.ZXingBrowser) return Promise.resolve(window.ZXingBrowser);
  if (!zxingModule) {
    zxingModule = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = ZXING_SRC;
      s.async = true;
      s.onload = () => (window.ZXingBrowser ? resolve(window.ZXingBrowser) : reject(new Error('ZXing nicht geladen')));
      s.onerror = () => reject(new Error('ZXing nicht erreichbar'));
      document.head.appendChild(s);
    }).catch((e) => { zxingModule = null; throw e; });
  }
  return zxingModule;
}

const OFF_HOSTS = ['https://de.openfoodfacts.org', 'https://world.openfoodfacts.org'];
const OFF_FIELDS = 'code,product_name,product_name_de,generic_name,brands,nutriments,serving_quantity,serving_size,product_quantity';

/** Open-Food-Facts-Produkt → Vorbelegung für den Prüf-Dialog (100-g-Werte, Portionen). */
function offToPrefill(p, code) {
  const n = (p && p.nutriments) || {};
  const num = (...keys) => { for (const k of keys) { const v = Number(n[k]); if (n[k] !== '' && n[k] !== null && Number.isFinite(v) && v >= 0) return v; } return null; };
  let kcal = num('energy-kcal_100g');
  if (kcal === null) { const kj = num('energy-kj_100g', 'energy_100g'); if (kj !== null) kcal = kj / 4.184; }
  const per100 = { kcal, carbs: num('carbohydrates_100g'), protein: num('proteins_100g'), fat: num('fat_100g'), fiber: num('fiber_100g') };
  const portions = [];
  const sq = Number(p.serving_quantity);
  if (Number.isFinite(sq) && sq > 0 && sq <= NUTRI_MAX_GRAMS) portions.push({ id: uid('por'), label: 'Portion', grams: r1(sq) });
  const pq = Number(p.product_quantity);
  // Ohne Portionsangabe (sq = NaN) ergäbe Math.abs(pq - sq) > 0.5 immer false – dann fehlte auch die Packung
  if (Number.isFinite(pq) && pq > 0 && pq <= NUTRI_MAX_GRAMS && !(portions.length && Math.abs(pq - sq) <= 0.5)) portions.push({ id: uid('por'), label: 'Packung', grams: r1(pq) });
  const name = String(p.product_name_de || p.product_name || p.generic_name || '').trim().slice(0, 80);
  const brand = String(p.brands || '').split(',')[0].trim().slice(0, 60);
  const per = {};
  for (const k of NUTRI_KEYS) per[k] = per100[k] === null ? undefined : Math.min(per100[k], NUTRI_META[k].max);
  return { name, brand, barcode: String(code || p.code || '').replace(/\D/g, '').slice(0, 20), per100: per, portions };
}

/** fetch mit Zeitlimit; ein von außen übergebenes Signal (neue Eingabe, Sheet geschlossen) bricht ebenfalls ab. */
async function fetchJsonTimeout(url, outerSignal, ms = OFF_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onOuter = () => ctrl.abort();
  if (outerSignal) { if (outerSignal.aborted) ctrl.abort(); else outerSignal.addEventListener('abort', onOuter, { once: true }); }
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit', cache: 'no-store' });
    return { status: res.status, ok: res.ok, data: res.ok ? await res.json() : null };
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onOuter);
  }
}

/**
 * Fragt Open Food Facts nach den 100-g-Werten – zuerst die deutsche Instanz (deutsche Namen),
 * dann world als Rückfall. Rückgabe: { ok, prefill } | { ok:false, reason }
 */
async function fetchOpenFoodFacts(code) {
  if (!navigator.onLine) return { ok: false, reason: 'Keine Internetverbindung – die Werte bitte von der Verpackung eintragen.' };
  let reached = false;
  let timedOut = false;
  for (const host of OFF_HOSTS) {
    try {
      const r = await fetchJsonTimeout(`${host}/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`);
      if (r.status === 404) { reached = true; continue; }
      if (!r.ok) continue;
      reached = true;
      const p = r.data && r.data.product;
      if (!p || r.data.status === 0) continue;
      return { ok: true, prefill: offToPrefill(p, code) };
    } catch (err) {
      if (err && err.name === 'AbortError') timedOut = true;
    }
  }
  if (reached) return { ok: false, reason: 'Open Food Facts kennt diesen Barcode nicht – die Werte bitte von der Verpackung eintragen.' };
  return { ok: false, reason: timedOut ? 'Open Food Facts antwortet nicht – die Werte bitte von der Verpackung eintragen.' : 'Open Food Facts ist gerade nicht erreichbar – die Werte bitte von der Verpackung eintragen.' };
}

/**
 * Online-Vorschläge zur Textsuche (de.openfoodfacts.org). Treffer ohne Kalorien und Barcodes, die schon lokal
 * gespeichert sind, fallen heraus. Wirft bei Abbruch AbortError.
 */
async function searchOpenFoodFacts(query, signal) {
  const url = `${OFF_HOSTS[0]}/cgi/search.pl?search_terms=${encodeURIComponent(query)}&search_simple=1&action=process&json=1&page_size=12&fields=${OFF_FIELDS}`;
  const r = await fetchJsonTimeout(url, signal, 12000);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const list = Array.isArray(r.data && r.data.products) ? r.data.products : [];
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const pre = offToPrefill(p, p.code);
    if (!pre.name || !(pre.per100.kcal > 0)) continue;
    if (pre.barcode && (Nutri.foodByBarcode(pre.barcode) || seen.has(pre.barcode))) continue;
    if (pre.barcode) seen.add(pre.barcode);
    out.push(pre);
  }
  return out;
}

/** Ein erkannter oder eingetippter Barcode: lokal → sonst Open Food Facts → Prüf-Dialog. */
async function handleBarcode(code, { mode = 'track', date = nutriDate(), onPick = null } = {}) {
  const clean = String(code || '').replace(/\D/g, '');
  if (clean.length < 6) { toast('Das ist keine gültige Barcode-Nummer.', { type: 'warn' }); return; }
  const known = Nutri.foodByBarcode(clean);
  if (known) {
    if (mode === 'pick') { if (onPick) onPick(known); }
    else openAmountSheet({ food: known, date });
    return;
  }
  const wait = Sheets.open({
    title: 'Produkt wird gesucht …',
    subtitle: `Barcode ${clean}`,
    dismissible: true,
    body: html`<div class="nwait"><span class="nspinner" aria-hidden="true"></span><p class="hint">Abfrage bei Open Food Facts</p></div>`
  });
  const res = await fetchOpenFoodFacts(clean);
  if (wait.closed) return;          // abgebrochen
  wait.close();
  if (res.ok) {
    openFoodEditor({ prefill: res.prefill, source: 'off', then: mode === 'pick' ? 'pick' : 'track', date, onPick });
  } else {
    openFoodEditor({ prefill: { barcode: clean, reason: res.reason }, source: 'notfound', then: mode === 'pick' ? 'pick' : 'track', date, onPick });
  }
}

/**
 * Kamera öffnet sich erst hier (auf Knopfdruck) und schließt sofort nach dem ersten erkannten Code oder
 * beim Schließen des Sheets. Erkennung: BarcodeDetector (Android/Chrome) – sonst ZXing aus dem
 * Offline-Cache (vendor/zxing-browser.min.js). Die Nummer lässt sich immer auch eintippen.
 */
function openScanner({ mode = 'track', date = nutriDate(), onPick = null } = {}) {
  let stream = null;
  let stopped = false;
  let loopTimer = 0;
  let zxControls = null;
  let hintTimer = 0;
  const stop = () => {
    clearTimeout(hintTimer);
    stopped = true;
    clearTimeout(loopTimer);
    try { if (zxControls) zxControls.stop(); } catch (_) { /* egal */ }
    zxControls = null;
    if (stream) { for (const t of stream.getTracks()) { try { t.stop(); } catch (_) { /* egal */ } } }
    stream = null;
  };

  const handle = Sheets.open({
    title: 'Barcode scannen',
    subtitle: 'Strichcode ins Feld halten · etwa 15–25 cm Abstand',
    className: 'layer--scan',
    body: html`
      <div class="nscan">
        <div class="nscan-view">
          <video class="nscan-video" playsinline muted autoplay aria-hidden="true"></video>
          <span class="nscan-frame" aria-hidden="true"></span>
          <button type="button" class="nscan-torch" aria-pressed="false" aria-label="Licht einschalten" hidden>${icon('flash')}</button>
          <p class="nscan-status" role="status">Kamera wird gestartet …</p>
        </div>
        <form class="nscan-manual" novalidate>
          <input class="input num" type="text" inputmode="numeric" autocomplete="off" placeholder="Nummer eintippen" aria-label="Barcode-Nummer" enterkeyhint="search" maxlength="20">
          <button type="submit" class="btn btn--soft">Suchen</button>
        </form>
      </div>`,
    onClose: stop,
    onMount(el, h) {
      const video = el.querySelector('video');
      const status = el.querySelector('.nscan-status');
      const setStatus = (t) => { status.textContent = t; status.hidden = !t; };
      const found = (code) => {
        if (stopped) return;
        stop();                              // Kamera sofort aus
        haptic('success');
        h.close();
        handleBarcode(code, { mode, date, onPick }).catch((e) => reportError(e, 'barcode'));
      };
      el.querySelector('.nscan-manual').addEventListener('submit', (e) => {
        e.preventDefault();
        const v = e.target.querySelector('input').value;
        if (String(v).replace(/\D/g, '').length < 6) { toast('Bitte die komplette Nummer unter dem Strichcode eintippen.', { type: 'warn' }); return; }
        found(v);
      });

      (async () => {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
          setStatus('Kamera wird hier nicht unterstützt – bitte die Nummer eintippen.');
          return;
        }
        try {
          // Höhere Auflösung: Der Strichcode kann weiter weg sein – dort, wo die Kamera noch scharf stellt
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
          // iPhone Pro (ab 13 Pro): Die normale Rückkamera stellt erst ab ca. 20 cm scharf. Die „Dual-Weitwinkel“- bzw.
          // „Triple“-Kamera wechselt nah dran selbst auf Makro – wenn Safari sie anbietet, nehmen wir sie.
          if (App.isIos && navigator.mediaDevices.enumerateDevices) {
            try {
              const cams = (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === 'videoinput');
              const cur = stream.getVideoTracks()[0];
              const curId = cur && cur.getSettings ? cur.getSettings().deviceId : '';
              const macro = cams.find((x) => /dual[\s-]*wi?de|dual[\s-]*weit|triple|dreifach/i.test(x.label || ''));
              if (macro && macro.deviceId && macro.deviceId !== curId && !stopped) {
                const first = stream;
                const next = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: macro.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
                // Wurde der Scanner inzwischen geschlossen, hat stop() die erste Kamera schon beendet – die zweite muss auch aus
                if (first) first.getTracks().forEach((tr) => { try { tr.stop(); } catch (_) { /* egal */ } });
                if (stopped) { next.getTracks().forEach((tr) => { try { tr.stop(); } catch (_) { /* egal */ } }); return; }
                stream = next;
              }
            } catch (_) { /* bei der ersten Kamera bleiben */ }
          }
        } catch (err) {
          const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
          const wv = /;\s*wv\)/.test(navigator.userAgent);
          setStatus(wv
            ? 'Die Android-App gibt die Kamera nicht frei – bitte die Nummer eintippen. (Für den Scanner braucht die App eine Kamera-Freigabe.)'
            : denied ? (App.isIos
              ? 'Kamera nicht erlaubt. In den iPhone-Einstellungen unter „Safari › Kamera“ auf „Fragen“ oder „Erlauben“ stellen und IRONLOG neu öffnen – oder die Nummer eintippen.'
              : 'Kein Kamerazugriff erlaubt – bitte die Nummer eintippen oder den Zugriff in den Einstellungen erlauben.')
            : 'Kamera nicht verfügbar – bitte die Nummer eintippen.');
          return;
        }
        if (stopped) { stop(); return; }
        video.srcObject = stream;
        // Licht/Blitz nur anbieten, wenn Kamera und Browser „torch“ können
        const track = stream.getVideoTracks()[0];
        const torchBtn = el.querySelector('.nscan-torch');
        try {
          const caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
          // Dauer-Autofokus und leichter Zoom (wo möglich): Man hält das Handy weiter weg, der Code bleibt trotzdem groß
          const tune = {};
          if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) tune.focusMode = 'continuous';
          if (caps && caps.zoom && Number(caps.zoom.max) >= 1.5 && Number(caps.zoom.min) <= 1) tune.zoom = Math.min(2, Number(caps.zoom.max));
          if (Object.keys(tune).length) track.applyConstraints({ advanced: [tune] }).catch(() => {});
          if (caps && caps.torch && torchBtn) {
            torchBtn.hidden = false;
            let on = false;
            torchBtn.addEventListener('click', async () => {
              try {
                await track.applyConstraints({ advanced: [{ torch: !on }] });
                on = !on;
                torchBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
                torchBtn.setAttribute('aria-label', on ? 'Licht ausschalten' : 'Licht einschalten');
                haptic();
              } catch (_) {
                torchBtn.hidden = true;
                toast('Licht wird von dieser Kamera nicht unterstützt.');
              }
            });
          }
        } catch (_) { /* ohne Licht weiter */ }
        try { await video.play(); } catch (_) { /* autoplay greift trotzdem */ }
        setStatus('');

        // ZXing: immer verfügbar (liegt im Offline-Cache) – einzige Erkennung auf dem iPhone, sonst Rückfallebene.
        // Gelesen wird ein mittlerer Streifen des Kamerabilds (dort liegt der Rahmen) etwa 8× pro Sekunde, nur EAN/UPC
        // und „gründlich“ – schneller und treffsicherer als das ganze Bild alle 0,5 s nach allen Codearten zu durchsuchen.
        let zxStarted = false;
        const startZxing = async () => {
          if (zxStarted || stopped) return;
          zxStarted = true;
          try {
            if (!detector) setStatus('Scanner wird geladen …');
            const mod = await loadZxing();
            if (stopped) return;
            const F = mod.BarcodeFormat;
            const hints = new Map([[2 /* POSSIBLE_FORMATS */, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E]], [3 /* TRY_HARDER */, true]]);
            const reader = new (mod.BrowserMultiFormatOneDReader || mod.BrowserMultiFormatReader)(hints);
            if (!detector) setStatus('');
            const canvas = document.createElement('canvas');
            const ctx2 = canvas.getContext('2d', { willReadFrequently: true });
            let round = 0;
            let zxTimer = 0;
            zxControls = { stop() { clearTimeout(zxTimer); } };
            const scan = () => {
              if (stopped) return;
              const vw = video.videoWidth; const vh = video.videoHeight;
              if (vw && vh && video.readyState >= 2) {
                // abwechselnd breiter und engerer Streifen um die Bildmitte, auf höchstens 1280 px Breite
                const wide = round++ % 2 === 0;
                const sw = Math.round(vw * (wide ? 0.9 : 0.6)); const sh = Math.round(vh * (wide ? 0.5 : 0.32));
                const sx = Math.round((vw - sw) / 2); const sy = Math.round((vh - sh) / 2);
                const scale = Math.min(1, 1280 / sw);
                canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale);
                ctx2.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
                try {
                  const result = reader.decodeFromCanvas(canvas);
                  const text = String(result && (result.getText ? result.getText() : result.text) || '');
                  if (/^\d{6,14}$/.test(text)) { found(text); return; }
                } catch (_) { /* in diesem Bild kein Strichcode */ }
              }
              zxTimer = setTimeout(scan, 120);
            };
            scan();
          } catch (_) {
            if (!detector) setStatus('Automatisches Erkennen konnte nicht geladen werden – bitte die Nummer eintippen.');
          }
        };
        // Nach ein paar Sekunden ohne Treffer: Tipp zum Abstand (häufigster Grund – zu nah, die Kamera stellt nicht scharf)
        hintTimer = setTimeout(() => { if (!stopped && !status.textContent) setStatus('Unscharf? Etwas weiter weg halten (15–25 cm) – oder die Nummer unten eintippen.'); }, 6000);

        let detector = null;
        if ('BarcodeDetector' in window) {
          try {
            // Leere Liste = der Browser kennt die Schnittstelle, kann aber nichts erkennen (z. B. ohne Google-Play-Dienste)
            const all = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
            const supported = typeof window.BarcodeDetector.getSupportedFormats === 'function' ? await window.BarcodeDetector.getSupportedFormats() : null;
            const want = supported ? all.filter((f) => supported.includes(f)) : all;
            if (want.length) detector = new window.BarcodeDetector({ formats: want });
          } catch (_) { detector = null; }
        }
        if (detector) {
          let fails = 0;
          const startedAt = Date.now();
          const tick = async () => {
            if (stopped) return;
            try {
              if (video.readyState >= 2) {
                const codes = await detector.detect(video);
                fails = 0;
                const hit = codes && codes.find((c) => /^\d{6,14}$/.test(String(c.rawValue || '')));
                if (hit) { found(hit.rawValue); return; }
              }
            } catch (_) {
              // Schlägt die eingebaute Erkennung wiederholt fehl, übernimmt ZXing allein
              if (++fails >= 5) { detector = null; startZxing(); return; }
            }
            // Meldet die eingebaute Erkennung nach einigen Sekunden nichts (Barcode-Modul fehlt oder lädt noch), liest ZXing zusätzlich mit
            if (!zxStarted && Date.now() - startedAt > 7000) startZxing();
            loopTimer = setTimeout(tick, 180);
          };
          tick();
          return;
        }
        await startZxing();
      })().catch((e) => { setStatus('Kamera nicht verfügbar – bitte die Nummer eintippen.'); console.warn('[IRONLOG] Scanner:', e); });
    }
  });
  return handle;
}

Actions['nutri-scan'] = () => openScanner({ mode: 'track', date: nutriDate() });


/**
 * Enter in einem Zwischenfeld soll nicht das ganze Formular absenden (implizites Submit löst sonst den ersten
 * Submit-Knopf aus, z. B. „Speichern & eintragen“) – stattdessen zum nächsten Feld springen bzw. Tastatur schließen.
 */
function enterMovesOn(root, selector) {
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches(selector)) return;
    e.preventDefault();
    const fields = Array.from(root.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([disabled]), textarea'));
    const next = fields[fields.indexOf(e.target) + 1];
    if (next && next.matches(selector)) next.focus(); else e.target.blur();
  });
}
/* ---------- Netto-Analyse ------------------------------------------------------------------ */
/**
 * Selbstgekochtes, Shakes, Mischungen: Zutaten mit Rohgewicht sammeln, am Ende das Nettogewicht des
 * fertigen Gerichts angeben (vorausgefüllt mit dem Bruttogewicht = Summe der Zutaten). Daraus entstehen
 * exakte Werte pro 100 g, gespeichert als nutzbares Lebensmittel.
 */
let netDraftFlush = null;
function openNetAnalysis({ food: source = null, date = nutriDate(), thenTrack = true, duplicate = false } = {}) {
  // Duplizieren: Zutaten/Gewichte der Vorlage übernehmen, aber als NEUES Gericht speichern (Original bleibt)
  const food = duplicate ? null : source;
  // Nur eine NEUE Analyse (ohne Vorlage) arbeitet mit dem automatisch gesicherten Entwurf
  const draftMode = !source;
  const draft = draftMode ? Nutri.netDraft : null;
  const st = draft ? {
    name: draft.name,
    items: draft.items.map((it) => ({ ...it, per100: { ...it.per100 } })),
    net: draft.net,
    netTouched: draft.netTouched
  } : {
    name: source ? (duplicate ? `${source.name} (Kopie)`.slice(0, 80) : source.name) : '',
    items: source && source.recipe ? source.recipe.items.map((it) => ({ key: uid('it'), name: it.name, foodId: it.foodId, per100: { ...it.per100 }, grams: numToInput(it.grams) })) : [],
    net: source && source.recipe ? numToInput(source.recipe.netWeight) : '',
    netTouched: Boolean(source && source.recipe && Math.abs(source.recipe.netWeight - source.recipe.items.reduce((n, it) => n + it.grams, 0)) > 0.05)
  };
  let handleRef = null;
  let resumed = Boolean(draft);
  let draftDone = false;          // nach Speichern/Verwerfen nichts mehr sichern
  let draftTimer = 0;
  const saveDraftNow = () => {
    clearTimeout(draftTimer);
    if (!draftMode || draftDone) return;
    Nutri.setNetDraft({ name: st.name, items: st.items, net: st.net, netTouched: st.netTouched, savedAt: Date.now() });
  };
  const saveDraftSoon = () => { if (!draftMode) return; clearTimeout(draftTimer); draftTimer = setTimeout(saveDraftNow, 500); };
  if (draftMode) netDraftFlush = saveDraftNow;             // wird beim Verlassen der App (pagehide/verdeckt) sofort gesichert

  const calc = () => netAnalysisCalc(st.items, st.net, st.netTouched);

  const body = () => {
    const c = calc();
    const netValue = st.netTouched ? st.net : (c.gross ? numToInput(r1(c.gross)) : '');
    const loss = st.netTouched && c.gross > 0 && c.net > 0 ? (1 - c.net / c.gross) * 100 : 0;
    return html`
      <form class="form nnet" novalidate>
        ${resumed ? html`
          <p class="nnet-draft" data-key="nn-draft">${icon('history')}<span>Angefangenes Gericht fortgesetzt</span>
            <button type="button" class="text-btn" data-n="discard-draft">Entwurf verwerfen</button></p>` : ''}
        <div class="field">
          <label class="field-label" for="nn-name">Name des Gerichts</label>
          <input class="input" id="nn-name" type="text" value="${st.name}" maxlength="80" placeholder="z. B. Proteinshake, Chili" autocomplete="off" data-n-input="name"
                 ${st.name ? '' : raw('data-autofocus')}>
        </div>
        <fieldset class="field">
          <legend class="field-label">Zutaten mit Rohgewicht</legend>
          <div class="nnet-items">
            ${st.items.map((it) => {
              const v = valuesFor(it.per100, nonNeg(it.grams) || 0);
              return html`
                <div class="nnet-item" data-key="${it.key}">
                  <button type="button" class="nnet-item-text" data-n="edit-item" data-id="${it.key}" aria-label="${it.name} bearbeiten">
                    <span class="nnet-item-name">${it.name} ${icon('pencil', 'nnet-edit')}</span>
                    <span class="nnet-item-sub num">${fmtN('kcal', v.kcal)} kcal · ${fmtN('protein', v.protein)} g E · 100 g = ${fmtN('kcal', it.per100.kcal)} kcal</span>
                  </button>
                  <span class="input-unit nnet-grams">
                    <input class="input num" type="text" inputmode="decimal" value="${it.grams}" placeholder="0" aria-label="Rohgewicht von ${it.name} in Gramm"
                           data-n-input="grams" data-id="${it.key}" data-select-on-focus>
                    <span>g</span>
                  </span>
                  <button type="button" class="icon-btn" data-n="remove" data-id="${it.key}" aria-label="${it.name} entfernen">${icon('x')}</button>
                </div>`;
            })}
            <button type="button" class="add-set" data-n="add">${icon('plus')}Zutat hinzufügen</button>
          </div>
        </fieldset>
        <div class="nnet-weights">
          <div class="tile"><p class="tile-label">Brutto (Summe)</p><p class="tile-value num">${fmtNum(r1(c.gross), 1)}<small>g</small></p></div>
          <div class="field nnet-net">
            <label class="field-label" for="nn-net">Nettogewicht fertig</label>
            <span class="input-unit">
              <input class="input num" id="nn-net" type="text" inputmode="decimal" value="${netValue}" placeholder="0" data-n-input="net" data-select-on-focus>
              <span>g</span>
            </span>
          </div>
        </div>
        <p class="field-hint">${st.netTouched
          ? html`${loss > 0.05 ? `Koch-/Wasserverlust ${fmtNum(r1(loss), 1)} %. ` : loss < -0.05 ? `Gewichtszunahme ${fmtNum(r1(-loss), 1)} % (z. B. Wasser beim Kochen). ` : ''}<button type="button" class="text-btn" data-n="net-reset">Wieder Brutto übernehmen</button>`
          : 'Entspricht dem Brutto – nur ändern, wenn beim Kochen Gewicht verloren geht oder Reste bleiben.'}</p>
        <div class="nnet-result">
          <p class="overline">Pro 100 g fertiges Gericht</p>
          <div class="nnet-result-vals num">
            ${NUTRI_KEYS.map((k) => html`<span><b>${fmtN(k, c.per100[k])}</b><small>${k === 'kcal' ? 'kcal' : `g ${NUTRI_META[k].short === 'Ballaststoffe' ? 'Ballast.' : NUTRI_META[k].short}`}</small></span>`)}
          </div>
          ${c.net > 0 ? html`<div class="nlive">
            ${nutriImpactMarkup({ date, base: nutriDayBase(date), add: c.tot, lead: 'Ganzes Gericht' })}
            ${nutriMaxMarkup({ date, base: nutriDayBase(date), per100: c.per100, suffix: ' von diesem Gericht' })}
          </div>` : ''}
          <p class="hint num">Gesamt: ${fmtN('kcal', c.tot.kcal)} kcal · ${fmtN('protein', c.tot.protein)} g Eiweiß · ${fmtN('carbs', c.tot.carbs)} g KH · ${fmtN('fat', c.tot.fat)} g Fett · ${fmtN('fiber', c.tot.fiber)} g Ballaststoffe</p>
        </div>
        <p class="form-error" role="alert" hidden></p>
        <div class="btn-stack">
          ${thenTrack ? html`<button type="submit" class="btn btn--primary btn--lg" data-submit="track">Speichern & eintragen</button>` : ''}
          <button type="submit" class="btn ${thenTrack ? 'btn--soft' : 'btn--primary'} btn--lg" data-submit="save">Speichern</button>
        </div>
      </form>`;
  };

  const addIngredient = (f) => {
    st.items.push({ key: uid('it'), name: f.name, foodId: saveableId(f), per100: { ...f.per100 }, grams: '' });
    if (handleRef && !handleRef.closed) {
      handleRef.setBody(body());
      const last = st.items[st.items.length - 1];
      saveDraftNow();
      const inp = handleRef.el.querySelector(`[data-n-input="grams"][data-id="${last.key}"]`);
      if (inp) { try { inp.focus(); } catch (_) { /* egal */ } }
    }
  };
  // Nur Lebensmittel aus der Liste werden verknüpft; frei eingegebene Werte stehen nur in der Analyse
  const saveableId = (f) => (Nutri.food(f.id) ? f.id : '');

  handleRef = Sheets.open({
    title: food ? 'Netto-Analyse bearbeiten' : (duplicate ? 'Netto-Analyse (Kopie)' : 'Netto-Analyse'),
    subtitle: 'Werte pro 100 g des fertigen Gerichts',
    className: 'layer--tall',
    body: body(),
    onClose() { saveDraftNow(); if (draftMode) netDraftFlush = null; },
    onMount(el, handle) {
      const rerender = () => handle.setBody(body());
      enterMovesOn(el, '[data-n-input="grams"], [data-n-input="net"], [data-n-input="name"]');
      el.addEventListener('input', (e) => {
        const t = e.target;
        const k = t.dataset.nInput;
        if (k === 'name') { st.name = t.value; saveDraftSoon(); return; }
        if (k === 'grams') { const it = st.items.find((x) => x.key === t.dataset.id); if (it) it.grams = t.value; rerender(); saveDraftSoon(); }
        else if (k === 'net') { st.net = t.value; st.netTouched = true; rerender(); saveDraftSoon(); }
      });
      let submitKind = 'save';
      el.addEventListener('click', (e) => {
        const s = e.target.closest('[data-submit]');
        if (s) submitKind = s.dataset.submit;
        const b = e.target.closest('[data-n]');
        if (!b) return;
        e.preventDefault();          // Morphing kann den Knopf umbauen – kein versehentliches Absenden
        if (b.dataset.n === 'add') {
          openFoodPicker({ mode: 'pick', onPick: addIngredient });
        } else if (b.dataset.n === 'edit-item') {
          // Name und 100-g-Werte einer Zutat direkt korrigieren – ohne sie zu löschen und neu anzulegen
          const it = st.items.find((x) => x.key === b.dataset.id);
          if (!it) return;
          openFoodEditor({
            prefill: { name: it.name, per100: { ...it.per100 } },
            then: 'pick', saveToDb: false, editTitle: 'Zutat bearbeiten', submitLabel: 'Übernehmen',
            onPick: (f) => {
              it.name = f.name;
              it.per100 = { ...f.per100 };
              saveDraftNow();
              if (!handle.closed) rerender();
            }
          });
        } else if (b.dataset.n === 'remove') {
          st.items = st.items.filter((x) => x.key !== b.dataset.id);
          saveDraftNow();
          rerender();
        } else if (b.dataset.n === 'net-reset') {
          st.netTouched = false;
          st.net = '';
          saveDraftNow();
          rerender();
        } else if (b.dataset.n === 'discard-draft') {
          clearTimeout(draftTimer);
          Nutri.setNetDraft(null);
          st.name = ''; st.items = []; st.net = ''; st.netTouched = false;
          resumed = false;
          rerender();
          const n = el.querySelector('#nn-name');
          if (n) n.value = '';
          haptic();
          toast('Entwurf verworfen');
        }
      });
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const errEl = el.querySelector('.form-error');
        const fail = (msg, sel) => { errEl.textContent = msg; errEl.hidden = false; haptic('warn'); const f = sel && el.querySelector(sel); if (f) f.focus(); };
        const name = st.name.trim();
        if (!name) return fail('Bitte einen Namen eintragen.', '#nn-name');
        const tooBig = st.items.find((it) => (parseNum(it.grams) || 0) > RECIPE_MAX_GRAMS);
        if (tooBig) return fail(`„${tooBig.name}“: höchstens ${fmtNum(RECIPE_MAX_GRAMS, 0)} g je Zutat.`, `[data-n-input="grams"][data-id="${tooBig.key}"]`);
        const items = st.items.map((it) => normRecipeItem({ name: it.name, foodId: it.foodId, grams: it.grams, per100: it.per100 }));
        const badIdx = items.findIndex((x) => !x);
        if (!st.items.length) return fail('Bitte mindestens eine Zutat hinzufügen.');
        if (badIdx >= 0) return fail(`Bitte das Rohgewicht von „${st.items[badIdx].name}“ eintragen.`, `[data-n-input="grams"][data-id="${st.items[badIdx].key}"]`);
        const c = calc();
        if (!(c.net > 0)) return fail('Bitte das Nettogewicht des fertigen Gerichts eintragen.', '#nn-net');
        // Unmögliche Werte je 100 g (z. B. Nettogewicht 100 statt 1000 g) nicht still kappen, sondern melden
        const over = NUTRI_KEYS.find((k) => c.per100[k] > NUTRI_META[k].max + 0.05);
        if (over) return fail(`Das Nettogewicht passt nicht zu den Zutaten: ${fmtN(over, c.per100[over])} ${NUTRI_META[over].unit} ${NUTRI_META[over].label} je 100 g sind nicht möglich. Bitte das Nettogewicht prüfen.`, '#nn-net');
        const per100 = {};
        for (const k of NUTRI_KEYS) per100[k] = Math.min(NUTRI_META[k].max, c.per100[k]);
        const net = r1(c.net);
        const keepPortions = food ? food.portions.filter((p) => p.label !== 'Ganzes Gericht') : [];
        const next = normFood({
          ...(food || {}),
          id: food ? food.id : uid('food'),
          kind: 'recipe',
          name,
          per100,
          portions: [{ id: uid('por'), label: 'Ganzes Gericht', grams: net }, ...keepPortions],
          recipe: { items, netWeight: net },
          createdAt: food ? food.createdAt : Date.now()
        });
        Nutri.saveFood(next);
        if (draftMode) { draftDone = true; clearTimeout(draftTimer); Nutri.setNetDraft(null); }
        handle.close();
        if (submitKind === 'track' && thenTrack) openAmountSheet({ food: next, date });
        else {
          toast(food ? 'Netto-Analyse gespeichert · frühere Einträge unverändert' : `„${name}“ gespeichert`, { type: 'success' });
          if (S.ui.tab === 'nutrition') renderView('nutrition');
        }
      });
    }
  });
}

/* ---------- Übersicht / Statistik ---------------------------------------------------------- */
const NUTRI_RANGES = [
  { value: '7', label: '7 Tage' },
  { value: '30', label: '30 Tage' },
  { value: 'all', label: 'Alle' },
  { value: 'custom', label: 'Zeitraum' }
];

function nutriRange() {
  const u = S.ui.nutri;
  const today = todayIso();
  const dates = Nutri.trackedDates();
  if (u.range === '7') return { from: addDays(today, -6), to: today };
  if (u.range === '30') return { from: addDays(today, -29), to: today };
  if (u.range === 'all') return { from: dates[0] || today, to: today };
  let from = isValidIso(u.from) ? u.from : addDays(today, -13);
  let to = isValidIso(u.to) ? u.to : today;
  if (from > to) [from, to] = [to, from];
  return { from, to };
}

function daysBetween(from, to) {
  return Math.round((isoTs(to) - isoTs(from)) / DAY_MS) + 1;
}

/** Tage im Zeitraum mit Summen; nur Tage mit Einträgen zählen für Durchschnitte. */
function nutriDays(from, to) {
  const out = [];
  const map = Nutri.byDate();
  const n = daysBetween(from, to);
  for (let i = 0; i < n; i++) {
    const date = addDays(from, i);
    const list = map.get(date);
    out.push({ date, tracked: Boolean(list && list.length), totals: list ? sumEntries(list) : emptyTotals(), goal: Nutri.goalFor(date), count: list ? list.length : 0 });
  }
  return out;
}

function nutriOverviewMarkup() {
  const u = S.ui.nutri;
  const { from, to } = nutriRange();
  const days = nutriDays(from, to);
  const tracked = days.filter((d) => d.tracked);
  const avg = emptyTotals();
  for (const d of tracked) for (const k of NUTRI_KEYS) avg[k] += d.totals[k];
  if (tracked.length) for (const k of NUTRI_KEYS) avg[k] /= tracked.length;
  const goalAvg = {};
  for (const k of NUTRI_KEYS) {
    const gs = tracked.map((d) => d.goal && d.goal[k]).filter((v) => v > 0);
    goalAvg[k] = gs.length ? gs.reduce((a, b) => a + b, 0) / gs.length : null;
  }

  const rangeCtl = html`
    ${segmented({ act: 'nutri-range', value: u.range, options: NUTRI_RANGES, label: 'Zeitraum', small: true })}
    ${u.range === 'custom' ? html`
      <div class="nrange-custom">
        <label class="field"><span class="field-label">Von</span><input class="input num" type="date" value="${from}" max="${to}" data-change="nutri-from"></label>
        <label class="field"><span class="field-label">Bis</span><input class="input num" type="date" value="${to}" min="${from}" max="${todayIso()}" data-change="nutri-to"></label>
      </div>` : ''}`;

  if (!Nutri.log.length) {
    return html`
      ${bodyTeaserMarkup()}
      ${rangeCtl}
      <div class="card">${emptyState({
        iconName: 'chart', title: 'Noch keine Daten',
        text: 'Sobald du Lebensmittel einträgst, siehst du hier Durchschnitte, Verlauf und Tageswerte.',
        action: html`<button type="button" class="btn btn--primary" data-act="nutri-tab" data-v="track">Zum Tracking</button>`
      })}</div>`;
  }

  // Kumulierte Differenz zum Kalorienziel über alle erfassten Tage mit Ziel (Trainingstag-Ziel berücksichtigt)
  // Eiweiß je kg: jeder erfasste Tag mit dem an diesem Tag gültigen Gewicht
  const perKgDays = tracked.map((d) => proteinPerKg(d.totals.protein, weightOn(Nutri.weights, d.date))).filter((v) => v !== null);
  const perKgAvg = meanOf(perKgDays);
  const kgEnd = weightOn(Nutri.weights, to);
  const balance = { sum: 0, days: 0 };
  for (const d of tracked) {
    if (d.goal && d.goal.kcal) { balance.sum += d.totals.kcal - d.goal.kcal; balance.days += 1; }
  }
  const tiles = NUTRI_KEYS.map((k) => {
    const share = goalAvg[k] && tracked.length ? avg[k] / goalAvg[k] : null;
    return html`
      <div class="${cls('navg-row', k === 'kcal' && 'navg-row--main')}" data-k="${k}">
        <div class="navg-top">
          <span class="navg-name">Ø ${NUTRI_META[k].label}</span>
          <span class="navg-val num"><b>${tracked.length ? fmtN(k, avg[k]) : '–'}</b>${goalAvg[k] ? html`<i> / ${fmtN(k, goalAvg[k])}</i>` : ''}<small> ${NUTRI_META[k].unit}</small></span>
        </div>
        ${share !== null ? html`
          <div class="navg-bar"><span class="navg-track"><i style="transform:scaleX(${clamp(share, 0, 1).toFixed(3)})"></i></span><span class="navg-pct num">${fmtNum(Math.round(share * 100), 0)} %</span></div>` : ''}
        ${k === 'protein' && tracked.length && perKgAvg !== null ? html`<p class="navg-note num">Ø ${fmtNum(Math.round(perKgAvg * 100) / 100, 2)} g/kg${goalAvg.protein && kgEnd ? ` · Ziel ${fmtNum(Math.round((goalAvg.protein / kgEnd) * 100) / 100, 2)}` : ''}</p>` : ''}
      </div>`;
  });

  return html`
    ${bodyTeaserMarkup()}
    ${rangeCtl}
    <section class="card card-pad" aria-labelledby="navg-title">
      <div class="nsec-head">
        <h2 class="card-title" id="navg-title">Durchschnitt</h2>
        <span class="card-sub num">${fmtDate(from, 'short')}–${fmtDate(to, 'short')} · ${plural(tracked.length, 'erfasster Tag', 'erfasste Tage')}${days.length > tracked.length ? ` von ${days.length}` : ''}</span>
      </div>
      <div class="navg">${tiles}</div>
      ${balance.days ? html`
        <div class="${cls('nbalance', balance.sum > 0.5 ? 'is-plus' : balance.sum < -0.5 ? 'is-minus' : '')}">
          <span class="nbalance-label">Kalorienbilanz zum Ziel<small>${plural(balance.days, 'erfasster Tag', 'erfasste Tage')} mit Ziel</small></span>
          <b class="num">${balance.sum > 0.5 ? '+' : balance.sum < -0.5 ? '−' : '±'}${fmtNum(Math.abs(Math.round(balance.sum)), 0)} kcal</b>
        </div>` : ''}
      ${days.length > tracked.length && tracked.length ? html`<p class="hint" style="margin-top:12px">Tage ohne Einträge zählen nicht mit.</p>` : ''}
    </section>

    ${nutriChartMarkup(days)}

    ${nutriDayListMarkup(days)}`;
}

Actions['nutri-range'] = (el) => {
  if (S.ui.nutri.range === el.dataset.v) return;
  S.ui.nutri.range = el.dataset.v;
  if (el.dataset.v === 'custom' && !S.ui.nutri.from) {
    S.ui.nutri.from = addDays(todayIso(), -13);
    S.ui.nutri.to = todayIso();
  }
  S.ui.nutri.bar = null;
  S.ui.nutri.listLimit = 30;
  haptic();
  renderView('nutrition');
};
Changes['nutri-from'] = (el) => { if (isValidIso(el.value)) { S.ui.nutri.from = el.value; S.ui.nutri.bar = null; renderView('nutrition'); } };
Changes['nutri-to'] = (el) => { if (isValidIso(el.value)) { S.ui.nutri.to = el.value; S.ui.nutri.bar = null; renderView('nutrition'); } };
Actions['nutri-metric'] = (el) => { S.ui.nutri.metric = el.dataset.v; S.ui.nutri.bar = null; haptic(); renderView('nutrition'); };
Actions['nutri-bar'] = (el) => { S.ui.nutri.bar = S.ui.nutri.bar === el.dataset.k ? null : el.dataset.k; renderView('nutrition'); };

/** Säulendiagramm mit Ziellinie. Ab 63 Tagen werden Wochen zusammengefasst (Ø der erfassten Tage). */
function nutriChartMarkup(days) {
  const metric = NUTRI_KEYS.includes(S.ui.nutri.metric) ? S.ui.nutri.metric : 'kcal';
  const m = NUTRI_META[metric];
  const weekly = days.length > 62;
  let buckets;
  if (weekly) {
    const map = new Map();
    for (const d of days) {
      const key = mondayOf(d.date);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(d);
    }
    buckets = Array.from(map.entries()).map(([key, list]) => {
      const tr = list.filter((d) => d.tracked);
      const val = tr.length ? tr.reduce((n, d) => n + d.totals[metric], 0) / tr.length : null;
      const gs = tr.map((d) => d.goal && d.goal[metric]).filter((v) => v > 0);
      const goal = gs.length ? gs.reduce((a, b) => a + b, 0) / gs.length : (list[0].goal && list[0].goal[metric]) || null;
      return { key, label: `KW ${isoWeek(key)}`, sub: `${fmtDate(list[0].date, 'short')}–${fmtDate(list[list.length - 1].date, 'short')} · Ø aus ${plural(tr.length, 'Tag', 'Tagen')}`, val, goal };
    });
  } else {
    buckets = days.map((d) => ({ key: d.date, label: fmtDate(d.date, 'short'), sub: fmtDate(d.date, 'day'), val: d.tracked ? d.totals[metric] : null, goal: (d.goal && d.goal[metric]) || null }));
  }

  const W = 340;
  const H = 170;
  const padL = 34;
  const padR = 6;
  const padT = 10;
  const padB = 22;
  const maxVal = Math.max(1, ...buckets.map((b) => b.val || 0), ...buckets.map((b) => b.goal || 0));
  const nice = (() => {
    const raw0 = maxVal * 1.08;
    const mag = Math.pow(10, Math.floor(Math.log10(raw0)));
    const steps = [1, 2, 2.5, 5, 10];
    for (const s of steps) if (raw0 <= s * mag) return s * mag;
    return 10 * mag;
  })();
  const n = buckets.length;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const slot = innerW / Math.max(1, n);
  const barW = Math.max(2, Math.min(28, slot * 0.68));
  const y = (v) => padT + innerH - (v / nice) * innerH;
  const ticks = [0, nice / 2, nice];
  const labelEvery = Math.max(1, Math.ceil(n / 7));
  const sel = S.ui.nutri.bar;

  const bars = buckets.map((b, i) => {
    const x = padL + slot * i + (slot - barW) / 2;
    const over = b.goal && b.val !== null && b.val > b.goal * 1.0001;
    return b.val === null ? '' : raw(`<rect class="${cls('nbar', over && 'is-over', sel === b.key && 'is-sel')}" x="${x.toFixed(1)}" y="${y(b.val).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, padT + innerH - y(b.val)).toFixed(1)}" rx="${Math.min(4, barW / 2).toFixed(1)}"/>`);
  });
  const hits = buckets.map((b, i) => raw(`<rect class="nbar-hit" data-act="nutri-bar" data-k="${esc(b.key)}" x="${(padL + slot * i).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${innerH + padB}"><title>${esc(b.sub)}</title></rect>`));
  // Ziellinie als Stufenlinie (Ziele können sich im Zeitraum ändern)
  let goalPath = '';
  buckets.forEach((b, i) => {
    if (!b.goal) return;
    const x0 = padL + slot * i;
    const x1 = x0 + slot;
    const yy = y(b.goal).toFixed(1);
    const prev = buckets[i - 1];
    goalPath += (prev && prev.goal ? `L${x0.toFixed(1)},${yy}` : `M${x0.toFixed(1)},${yy}`) + `L${x1.toFixed(1)},${yy}`;
  });
  const xLabels = buckets.map((b, i) => (i % labelEvery === 0
    ? raw(`<text class="chart-tick" x="${(padL + slot * i + slot / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(weekly ? b.label.replace('KW ', '') : b.label.slice(0, 5))}</text>`)
    : ''));

  const selB = buckets.find((b) => b.key === sel) || null;
  const anyVal = buckets.some((b) => b.val !== null);

  return html`
    <section class="card card-pad chart-card" aria-labelledby="nchart-title">
      <div class="nsec-head">
        <h2 class="card-title" id="nchart-title">${m.label}${weekly ? ' · Wochenschnitt' : ''}</h2>
        <span class="card-sub">${weekly ? 'Ø je Woche aus erfassten Tagen' : 'je Tag'}${buckets.some((b) => b.goal) ? ' · Linie = Ziel' : ''}</span>
      </div>
      <div class="chips nmetric" role="group" aria-label="Wert im Diagramm">
        ${NUTRI_KEYS.map((k) => html`<button type="button" class="${cls('chip', k === metric && 'is-selected')}" data-act="nutri-metric" data-v="${k}" aria-pressed="${k === metric ? 'true' : 'false'}"><span>${NUTRI_META[k].short === 'Ballaststoffe' ? 'Ballaststoffe' : NUTRI_META[k].short}</span></button>`)}
      </div>
      ${anyVal ? html`
        <div class="nchart" data-k="${metric}" role="img" aria-label="${m.label} ${weekly ? 'je Woche' : 'je Tag'} im gewählten Zeitraum">
          <svg viewBox="0 0 ${W} ${H}">
            ${ticks.map((t) => raw(`<line class="chart-grid" x1="${padL}" x2="${W - padR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="chart-tick" x="${padL - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${esc(fmtNum(Math.round(t), 0))}</text>`))}
            ${bars}
            ${goalPath ? raw(`<path class="ngoal-line" d="${goalPath}"/>`) : ''}
            ${xLabels}
            ${hits}
          </svg>
        </div>
        <p class="nchart-cap num" aria-live="polite">${selB
          ? html`<b>${selB.sub}</b> · ${selB.val === null ? 'keine Einträge' : `${fmtN(metric, selB.val)} ${m.unit}`}${selB.goal ? ` · Ziel ${fmtN(metric, selB.goal)} ${m.unit}` : ''}`
          : 'Säule antippen für den genauen Wert'}</p>` : html`<div class="chart-empty">Im gewählten Zeitraum gibt es keine Einträge.</div>`}
    </section>`;
}

function nutriDayListMarkup(days) {
  const tracked = days.filter((d) => d.tracked).reverse();
  if (!tracked.length) return '';
  const open = isFoldOpen('nutri-days');
  const limit = S.ui.nutri.listLimit || 30;
  const shown = tracked.slice(0, limit);
  const latest = tracked[0];
  return html`
    <section class="card nlog-card" aria-labelledby="nlog-title">
      <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="nutri-days" aria-expanded="${open ? 'true' : 'false'}" aria-controls="fold-nutri-days">
        <span class="fold-btn-text">
          <h2 class="card-title" id="nlog-title">Tageswerte</h2>
          <p class="card-sub">${open
            ? `${plural(tracked.length, 'Tag', 'Tage')} · Antippen für Details`
            : `${plural(tracked.length, 'Tag', 'Tage')} · zuletzt ${fmtDate(latest.date, 'short')} (${fmtN('kcal', latest.totals.kcal)} kcal)`}</p>
        </span>
        ${icon('chevron-down', 'fold-chevron')}
      </button>
      ${open ? html`
        <div class="nlog-list" id="fold-nutri-days">
          ${shown.map((d) => {
            const dOpen = S.ui.nutri.open.has(d.date);
            const t = d.totals;
            const g = d.goal || {};
            const [, mm, dd] = d.date.split('-');
            const entries = Nutri.entriesOn(d.date);
            const doneDailies = Nutri.doneDailiesOn(d.date);
            const dailyTag = doneDailies.length === 1 ? doneDailies[0].name : (doneDailies.length > 1 ? `${doneDailies.length} Daily` : '');
            return html`
              <div class="${cls('log nlog', dOpen && 'is-open')}" data-key="${d.date}">
                <button type="button" class="log-head" data-act="nutri-log-toggle" data-id="${d.date}" aria-expanded="${dOpen ? 'true' : 'false'}">
                  <span class="log-date"><b class="num">${Number(dd)}</b><i>${MONTHS_SHORT[Number(mm) - 1]}</i></span>
                  <span class="log-main">
                    <span class="log-title"><span>${relativeDay(d.date) || fmtDate(d.date, 'day')}</span>${dailyTag ? html`<span class="nlog-creatine" aria-label="${doneDailies.map((x) => x.name).join(', ')} erledigt">${icon('check')}${dailyTag}</span>` : ''}</span>
                    <span class="log-sub num">${fmtN('kcal', t.kcal)}${g.kcal ? ` / ${fmtN('kcal', g.kcal)}` : ''} kcal · ${fmtN('protein', t.protein)}${g.protein ? ` / ${fmtN('protein', g.protein)}` : ''} g Eiweiß</span>
                  </span>
                  ${icon('chevron-down', 'log-chevron')}
                </button>
                <div class="log-body-wrap" ${dOpen ? '' : raw('inert')}>
                  <div class="log-body">
                    <div class="nlog-macros num">
                      ${NUTRI_KEYS.map((k) => html`<span><em>${NUTRI_META[k].short}</em><b>${fmtN(k, t[k])}${g[k] ? html`<i> / ${fmtN(k, g[k])}</i>` : ''} ${NUTRI_META[k].unit}</b></span>`)}
                    </div>
                    <ul class="nlog-entries">
                      ${entries.map((e) => html`<li><span class="num">${e.time}</span><span>${e.name}</span><span class="num">${e.quick ? '' : `${fmtG(e.grams)} · `}${fmtN('kcal', entryValues(e).kcal)} kcal</span></li>`)}
                    </ul>
                    <button type="button" class="btn btn--tonal" data-act="nutri-open-day" data-id="${d.date}">${icon('pencil')}Tag öffnen</button>
                  </div>
                </div>
              </div>`;
          })}
        </div>
        ${tracked.length > shown.length ? html`<button type="button" class="btn btn--ghost btn--block" data-act="nutri-log-more">${plural(tracked.length - shown.length, 'weiterer Tag', 'weitere Tage')} anzeigen</button>` : ''}` : ''}
    </section>`;
}

Actions['nutri-log-toggle'] = (el) => toggleFold(el, S.ui.nutri.open, el.dataset.id);
Actions['nutri-log-more'] = () => { S.ui.nutri.listLimit = (S.ui.nutri.listLimit || 30) + 30; renderView('nutrition'); };
Actions['nutri-open-day'] = (el) => {
  S.ui.nutri.tab = 'track';
  setNutriDate(el.dataset.id);
  window.scrollTo(0, 0);
};


/* ---------- Statistik › Körper: Gewicht, Umfänge, Verbrauch -------------------------------
   Check-ins mit Gewicht und/oder Umfängen (alle Felder optional). Form-Fotos werden bewusst NICHT
   gespeichert – weder in der Datenbank noch im Backup (Speicher und Backups bleiben schlank).
   ------------------------------------------------------------------------------------------ */
const fmtKg = (v, d = 1) => `${fmtNum(Math.round(v * Math.pow(10, d)) / Math.pow(10, d), d)} kg`;
const fmtSignedKg = (v) => `${v > 0.005 ? '+' : v < -0.005 ? '−' : '±'}${fmtNum(Math.abs(Math.round(v * 10) / 10), 1)} kg`;
/** Veränderung mit Vorzeichen und fester Nachkommastelle: +0,6 cm · −0,8 kg · ±0,0 cm */
const fmtDelta = (v, unit) => {
  const r = Math.round(Math.abs(v) * 10) / 10;
  const sign = r === 0 ? '±' : v > 0 ? '+' : '−';
  return `${sign}${r.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unit}`;
};
const MUSCLE_BASES = ['shoulders', 'chest', 'arm', 'forearm', 'thigh', 'calf'];
/** 'muscle' für Schultern/Brust/Arme/Beine (auch L/R, entspannt/angespannt), sonst 'fat'. */
const deltaKind = (key) => (MUSCLE_BASES.some((b) => String(key).startsWith(b)) ? 'muscle' : 'fat');
/** Delta-Klasse: fat → Abnahme grün, Zunahme gelb · muscle → Zunahme grün, Abnahme gedämpft */
const deltaClass = (v, kind = 'fat') => (v > 0.04 ? (kind === 'muscle' ? 'is-good' : 'is-up') : v < -0.04 ? (kind === 'muscle' ? 'is-muted' : 'is-down') : '');
const deltaChip = (v, unit, kind = 'fat') => (v === null || v === undefined ? '' : html`<i class="${cls('bdelta', deltaClass(v, kind))}">${fmtDelta(v, unit)}</i>`);
const bodyLabel = (key) => (key === 'kg' ? 'Gewicht' : (BODY_KEYS.find((f) => f.key === key) || { label: key }).label);

function nutriKcalByDate() {
  const m = new Map();
  for (const [date, list] of Nutri.byDate()) if (list.length) m.set(date, sumEntries(list).kcal);
  return m;
}

/** Kleiner Verlauf der letzten 8 Wochen: Messpunkte + gleitender 7-Tage-Schnitt. */
function weightSparkMarkup(all, today) {
  const pts = kgList(all).filter((w) => w.date >= addDays(today, -55));
  if (pts.length < 2) return '';
  const W = 320;
  const H = 64;
  const x0 = dayIndex(pts[0].date);
  const x1 = dayIndex(today);
  const ys = pts.map((p) => p.kg);
  const lo = Math.min(...ys) - 0.3;
  const hi = Math.max(...ys) + 0.3;
  const X = (d) => 4 + ((dayIndex(d) - x0) / Math.max(1, x1 - x0)) * (W - 8);
  const Y = (v) => 6 + (1 - (v - lo) / Math.max(0.1, hi - lo)) * (H - 12);
  const avgPath = pts.map((p, i) => {
    const win = pts.filter((q) => q.date <= p.date && q.date >= addDays(p.date, -6)).map((q) => q.kg);
    return `${i ? 'L' : 'M'}${X(p.date).toFixed(1)},${Y(meanOf(win)).toFixed(1)}`;
  }).join('');
  const dots = pts.map((p) => `<circle class="nw-dot" cx="${X(p.date).toFixed(1)}" cy="${Y(p.kg).toFixed(1)}" r="2.4"/>`).join('');
  return raw(`<svg class="nw-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gewichtsverlauf der letzten 8 Wochen"><path class="nw-avg" d="${avgPath}"/>${dots}</svg>`);
}

/** Umfänge eines Check-ins (oder des jüngsten Stands) gruppiert: Name · entspannt · angespannt */
function bodyMeasureRows(values, deltas) {
  const cell = (key) => {
    const v = values[key];
    if (v === undefined || v === null) return html`<span class="bm-cell is-empty">–</span>`;
    return html`<span class="bm-cell num"><b>${fmtNum(v, 1)}</b>${deltaChip(deltas ? deltas[key] : null, 'cm', deltaKind(key))}</span>`;
  };
  const rows = [];
  for (const [k, label] of BODY_SINGLE) {
    if (values[k] !== undefined) rows.push(html`<div class="bm-row bm-row--single"><span class="bm-name">${label}</span>${cell(k)}</div>`);
  }
  for (const [base, label, sided] of BODY_PAIRS) {
    for (const side of sided ? ['', 'L', 'R'] : ['']) {
      const kr = `${base}${side}_r`;
      const kt = `${base}${side}_t`;
      if (values[kr] === undefined && values[kt] === undefined) continue;
      rows.push(html`<div class="bm-row"><span class="bm-name">${label.replace(/schenkel$/, '\u00ADschenkel')}${side ? html`<small>${side === 'L' ? 'links' : 'rechts'}</small>` : ''}</span>${cell(kr)}${cell(kt)}</div>`);
    }
  }
  if (!rows.length) return '';
  const hasPairs = BODY_PAIRS.some(([base, , sided]) => (sided ? ['', 'L', 'R'] : ['']).some((sd) => values[`${base}${sd}_r`] !== undefined || values[`${base}${sd}_t`] !== undefined));
  return html`
    <div class="bm-table">
      ${hasPairs ? html`<div class="bm-row bm-head"><span></span><span>entspannt</span><span>angespannt</span></div>` : ''}
      ${rows}
    </div>`;
}

function bodyMarkup() {
  const today = todayIso();
  const list = Nutri.weights;
  if (!Nutri.loaded) return html`<div class="card">${emptyState({ iconName: 'alert', title: 'Körperdaten nicht erreichbar', text: 'Bitte die App neu starten.' })}</div>`;
  const st = weightStats(list, today);
  const tdee = estimateTdee(list, nutriKcalByDate(), today, S.sessions, Nutri.profile);
  const latest = latestBodyValues(list);
  const measureValues = {};
  const measureDeltas = {};
  for (const [k, v] of Object.entries(latest)) { if (k !== 'kg') { measureValues[k] = v.value; measureDeltas[k] = v.delta; } }
  const newest = list.slice().reverse();
  const limit = S.ui.body.limit;
  const shown = newest.slice(0, limit);

  const kpis = html`
    <div class="tiles bkpi">
      <button type="button" class="tile tile--btn" data-act="weight-goals" data-key="tile-weight">
        <span class="tile-label">Gewicht${icon('chevron-right', 'tile-go')}</span>
        <span class="tile-value num">${latest.kg ? fmtNum(latest.kg.value, 1) : '–'}<small>kg</small></span>
        <span class="tile-note num">${latest.kg
          ? html`${deltaChip(latest.kg.delta, 'kg')} ${relativeDay(latest.kg.date) ? relativeDay(latest.kg.date).toLowerCase() : fmtDate(latest.kg.date, 'short')}`
          : 'noch kein Wert'}</span>
        ${weightGoalTileMarkup(weightGoalView(today))}
      </button>
      <div class="tile">
        <p class="tile-label">${tdee.ok && tdee.trendKg !== null ? 'Trendgewicht' : 'Ø 7 Tage'}</p>
        <p class="tile-value num">${tdee.ok && tdee.trendKg !== null ? fmtNum(tdee.trendKg, 1) : st && st.avg7 !== null ? fmtNum(Math.round(st.avg7 * 10) / 10, 1) : '–'}<small>kg</small></p>
        <p class="tile-note num">${tdee.ok && tdee.slopePerWeek !== null ? `Trend ${fmtSignedKg(tdee.slopePerWeek)}/Woche`
          : st && st.trendPerWeek !== null ? `Trend ${fmtSignedKg(st.trendPerWeek)}/Woche` : 'Trend ab 3 Messungen'}</p>
      </div>
    </div>`;

  return html`
    <section class="card card-pad bbody" aria-label="Körper">
      ${kpis}
      ${weightSparkMarkup(list, today)}
      ${energyTileMarkup(tdee, 'btdee')}
      <div class="bprofile">
        <label class="input-unit bprofile-h"><input class="input num" type="number" inputmode="numeric" min="120" max="230" step="1" placeholder="Größe" aria-label="Körpergröße in cm" data-change="body-height" data-key="bp-h" value="${Nutri.profile.heightCm !== null ? String(Nutri.profile.heightCm) : ''}"><span>cm</span></label>
        <div class="select-wrap">
          <select class="input bprofile-s" aria-label="Geschlecht" data-change="body-sex" data-key="bp-s">
            <option value="" ${Nutri.profile.sex ? '' : raw('selected')}>Geschlecht –</option>
            <option value="m" ${Nutri.profile.sex === 'm' ? raw('selected') : ''}>männlich</option>
            <option value="w" ${Nutri.profile.sex === 'w' ? raw('selected') : ''}>weiblich</option>
          </select>
          ${icon('chevron-down', 'select-chevron')}
        </div>
      </div>
      <button type="button" class="${cls('info-btn info-btn--row', S.ui.body.info && 'is-open')}" data-act="body-info" aria-expanded="${S.ui.body.info ? 'true' : 'false'}">${icon('info')}<span>So wird gerechnet</span></button>
      ${S.ui.body.info ? html`
        <div class="binfo">
          ${tdee.ok && tdee.anchor ? html`<p class="hint bnote num">Grundumsatz ≈ ${fmtNum(tdee.anchor.bmr, 0)} kcal ${tdee.anchor.method === 'katch' ? `(Katch-McArdle · KFA ${fmtNum(tdee.anchor.bodyFat, 1)} %, Navy/RFM)` : '(Mifflin-St Jeor)'}</p>` : ''}
          <p class="hint bnote">Berechnet aus deiner gesamten Kalorienbilanz und dem Gewichtsverlauf (7.700 kcal ≈ 1 kg) – Ausreißer durch unterschiedliche Wiegezeiten werden automatisch gedämpft. Deine Ernährungsziele bleiben unverändert.</p>
        </div>` : ''}
    </section>

    <button type="button" class="btn btn--primary btn--lg btn--block" data-act="body-checkin">${icon('plus')}Neuer Check-in</button>

    ${Object.keys(measureValues).length ? (() => {
      const bmOpen = isFoldOpen('body-measures');
      const bmCount = Object.keys(measureValues).length;
      return html`
        <section class="card" aria-labelledby="bm-title">
          <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="body-measures" aria-expanded="${bmOpen ? 'true' : 'false'}" aria-controls="fold-body-measures">
            <span class="fold-btn-text">
              <h2 class="card-title" id="bm-title">Aktuelle Maße</h2>
              <p class="card-sub">${bmOpen ? 'cm · zum letzten Messwert' : `${plural(bmCount, 'Messwert', 'Messwerte')} · cm · Antippen zum Öffnen`}</p>
            </span>
            ${icon('chevron-down', 'fold-chevron')}
          </button>
          ${bmOpen ? html`<div class="card-body fold-body-tight" id="fold-body-measures">${bodyMeasureRows(measureValues, measureDeltas)}</div>` : ''}
        </section>`;
    })() : ''}

    ${newest.length ? html`
      <section class="card nlog-card" aria-labelledby="bh-title">
        <button type="button" class="card-head bh-toggle" data-act="body-list-toggle" aria-expanded="${S.ui.body.listOpen ? 'true' : 'false'}" aria-controls="bh-list">
          <div><h2 class="card-title" id="bh-title">Check-ins</h2><p class="card-sub">${plural(newest.length, 'Eintrag', 'Einträge')}${S.ui.body.listOpen ? ' · Antippen für Details' : ` · zuletzt ${fmtDate(newest[0].date, 'short')}`}</p></div>
          ${icon('chevron-down', 'bh-chevron')}
        </button>
        ${S.ui.body.listOpen ? html`
        <div class="nlog-list" id="bh-list">
          ${shown.map((c) => {
            const open = S.ui.body.open.has(c.id);
            const d = checkinDeltas(list, c);
            const mCount = c.m ? Object.keys(c.m).length : 0;
            const [, mm, dd] = c.date.split('-');
            return html`
              <div class="${cls('log nlog', open && 'is-open')}" data-key="${c.id}">
                <button type="button" class="log-head" data-act="body-toggle" data-id="${c.id}" aria-expanded="${open ? 'true' : 'false'}">
                  <span class="log-date"><b class="num">${Number(dd)}</b><i>${MONTHS_SHORT[Number(mm) - 1]}</i></span>
                  <span class="log-main">
                    <span class="log-title"><span class="num">${c.kg !== undefined ? fmtKg(c.kg, 2) : 'Nur Maße'}</span>${c.kg !== undefined ? deltaChip(d.kg, 'kg') : ''}</span>
                    <span class="log-sub">${[relativeDay(c.date) || fmtDate(c.date, 'day'), mCount ? plural(mCount, 'Maß', 'Maße') : '', c.note || ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  ${icon('chevron-down', 'log-chevron')}
                </button>
                <div class="log-body-wrap" ${open ? '' : raw('inert')}>
                  <div class="log-body">
                    ${mCount ? bodyMeasureRows(c.m, d) : html`<p class="hint" style="margin:0 14px">Keine Umfänge bei diesem Check-in.</p>`}
                    <button type="button" class="btn btn--tonal" data-act="body-edit" data-id="${c.id}">${icon('pencil')}Bearbeiten</button>
                  </div>
                </div>
              </div>`;
          })}
        </div>
        ${newest.length > shown.length ? html`<button type="button" class="btn btn--ghost btn--block" data-act="body-more">${plural(newest.length - shown.length, 'weiterer Check-in', 'weitere Check-ins')} anzeigen</button>` : ''}` : ''}
      </section>
      ${bodyVisualizationMarkup(today)}` : html`
      <div class="card">${emptyState({
        iconName: 'target', title: 'Noch keine Check-ins',
        text: 'Trag dein Gewicht und auf Wunsch Umfänge ein – alle Felder sind optional. Morgens nur kurz wiegen reicht.'
      })}</div>
      ${bodyHeatmapSection(today)}`}`;
}

function bodyVisualizationMarkup(today) {
  const viz = S.ui.body.viz || 'figure';
  const open = isFoldOpen('body-viz');
  const vizLabel = viz === 'heatmap' ? 'Heatmap' : 'Figur';
  const model = bodyFigureModel(Nutri.weights, Nutri.profile);
  const kgText = model.kg ? fmtKg(model.kg.value, 1) : '';
  const sub = open
    ? (viz === 'heatmap' ? 'Volumen nach Muskelgruppe' : 'Silhouette & Umfänge')
    : `Figur & Heatmap${kgText ? ` · ${kgText}` : ''} · Antippen zum Öffnen`;
  return html`
    <section class="card" aria-labelledby="body-viz-title">
      <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="body-viz" aria-expanded="${open ? 'true' : 'false'}" aria-controls="fold-body-viz">
        <span class="fold-btn-text">
          <h2 class="card-title" id="body-viz-title">Körper-Analyse</h2>
          <p class="card-sub">${sub}</p>
        </span>
        <span class="fold-toggle-end">
          <span class="badge">${vizLabel}</span>
          ${icon('chevron-down', 'fold-chevron')}
        </span>
      </button>
      ${open ? html`
        <div class="card-body fold-viz-body" id="fold-body-viz">
          <div class="body-viz-switch" role="group" aria-label="Darstellung wählen" style="--seg-n:2;--seg-i:${viz === 'heatmap' ? 1 : 0}">
            <button type="button" class="${cls('body-viz-btn', viz === 'figure' && 'is-active')}" data-act="body-viz" data-v="figure">Figur</button>
            <button type="button" class="${cls('body-viz-btn', viz === 'heatmap' && 'is-active')}" data-act="body-viz" data-v="heatmap">Muskel-Heatmap</button>
          </div>
          ${viz === 'heatmap' ? bodyHeatmapSection(today, { embedded: true }) : bodyFigureMarkup({ inStats: true, embedded: true })}
        </div>` : ''}
    </section>`;
}

function bodyHeatmapSection(today = todayIso(), { embedded = false } = {}) {
  const data = computeMuscleHeatmap({
    sessions: S.sessions,
    exercises: S.exercises,
    machines: S.machines,
    volumeTargets: S.volumeTargets,
    today,
    range: S.ui.body.hmRange || 'week'
  });
  const card = renderHeatmapCard(data, { range: S.ui.body.hmRange || 'week', selectedId: S.ui.body.hmMuscle || 'Brust' });
  if (embedded) {
    return html`
      <div class="nsec-head" style="margin-bottom:8px">
        <h3 class="card-title" id="hm-title">Muskel-Heatmap</h3>
      </div>
      ${card}`;
  }
  const open = isFoldOpen('body-viz');
  return html`
    <section class="card" aria-labelledby="hm-title">
      <button type="button" class="card-head fold-toggle" data-act="fold-card" data-fold="body-viz" aria-expanded="${open ? 'true' : 'false'}" aria-controls="fold-body-viz">
        <span class="fold-btn-text">
          <h2 class="card-title" id="hm-title">Muskel-Heatmap</h2>
          <p class="card-sub">${open ? 'Trainierte Muskelgruppen im Überblick' : 'Volumen nach Muskelgruppe · Antippen zum Öffnen'}</p>
        </span>
        ${icon('chevron-down', 'fold-chevron')}
      </button>
      ${open ? html`<div class="card-body fold-viz-body" id="fold-body-viz">${card}</div>` : ''}
    </section>`;
}

/* ---------- Gewichtsziele: Kachel-Zusatz und ausführliche Ansicht ---------------------------- */
/** Stand, Trend und Prognosen für die Anzeige (Kachel und Sheet rechnen identisch). */
function weightGoalView(today = todayIso()) {
  const status = weightGoalStatus(Nutri.weightGoals, Nutri.weights, today);
  const trend = weightTrend(Nutri.weights, today);
  const fc = (step) => weightForecast(trend, step.kg, today, status.dir);
  const target = status.steps.find((x) => x.kind === 'target') || null;
  return { today, status, trend, fc, nextFc: status.next ? fc(status.next) : null, target, finalFc: target && !status.reached ? fc(target) : null };
}

/** Kompakt in der Kachel „Gewicht“: nächstes (Zwischen-)Ziel, Restabstand, ungefähre Restzeit. */
function weightGoalTileMarkup(v) {
  const s = v.status;
  if (!s.hasTarget) return html`<span class="tgoal tgoal--empty">${icon('target')}Ziel festlegen</span>`;
  if (s.reached) return html`<span class="tgoal"><span class="tgoal-kg">${icon('check-circle')}${fmtKg(s.targetKg)} erreicht</span></span>`;
  const n = s.next;
  const when = v.nextFc.status === 'ok' ? fmtForecastSpan(v.nextFc.days) : forecastHint(v.nextFc, v.trend).short;
  return html`
    <span class="tgoal">
      ${s.progress !== null ? html`<span class="tgoal-bar" aria-hidden="true"><i style="width:${Math.round(s.progress * 100)}%"></i></span>` : ''}
      <span class="tgoal-kg">${icon(n.kind === 'target' ? 'flag' : 'target')}<span class="sr-only">${n.kind === 'target' ? 'Zielgewicht' : 'Nächstes Zwischenziel'} </span>${fmtKg(n.kg)}</span>
      ${n.restKg !== null ? html`<span class="num">noch ${fmtKg(n.restKg)}</span>` : ''}
      <span>${when}</span>
    </span>`;
}

function openWeightGoals() {
  const today = todayIso();
  const st = { info: false };

  const body = () => {
    const v = weightGoalView(today);
    const s = v.status;
    const info = html`
      <button type="button" class="${cls('info-btn info-btn--row', st.info && 'is-open')}" data-n="info" aria-expanded="${st.info ? 'true' : 'false'}">${icon('info')}<span>So wird gerechnet</span></button>
      ${st.info ? html`
        <div class="binfo wg-info">
          <p class="hint"><b>Trend:</b> Gewichts-Check-ins der letzten 28 Tage, zuerst exponentiell geglättet (10 % je Tag – das Verfahren aus „The Hacker’s Diet“), damit Wasserschwankungen nicht durchschlagen. Die Rate in kg pro Woche ist die Steigung der Ausgleichsgeraden durch die geglätteten Werte. Nötig sind mindestens 5 Check-ins über 10 Tage.</p>
          <p class="hint"><b>Prognose:</b> Eine einfache Hochrechnung („das Tempo bleibt gleich“) ist für ferne Ziele zu optimistisch: Mit dem Gewicht sinkt bzw. steigt auch der Verbrauch, das Tempo lässt nach. IRONLOG rechnet deshalb mit dem vereinfachten Modell von Hall et al., auf dem der Body Weight Planner der US-Gesundheitsinstitute (NIH) beruht – rund 24 kcal Verbrauch je kg und Tag, 95 % einer Gewichtsänderung nach etwa drei Jahren. Für nahe Ziele liefern beide Wege fast dasselbe.${v.finalFc && v.finalFc.status === 'ok' && v.finalFc.days.mid >= 14
            ? ` Für dein Zielgewicht: einfach hochgerechnet etwa ${plural(Math.round(v.finalFc.linearDays / 7), 'Woche', 'Wochen')}, mit nachlassendem Tempo etwa ${plural(Math.round(v.finalFc.days.mid / 7), 'Woche', 'Wochen')}.` : ''}</p>
          <p class="hint">Gemessen wird am Gewichtstrend, nicht an den Kalorien-Einträgen: Der Trend zeigt die tatsächliche Bilanz, auch wenn Einträge fehlen. Das vollständige NIH-Modell bräuchte zusätzlich Alter, Aktivität und geplante Kalorien.</p>
          <p class="hint"><b>Spanne:</b> ergibt sich aus der Streuung deiner Messwerte. Voraussetzung ist, dass Ernährung und Bewegung so bleiben wie in den letzten vier Wochen.</p>
          <p class="hint"><b>Quellen:</b> Hall KD et al., „Quantification of the effect of energy imbalance on bodyweight“, The Lancet 2011; 378: 826–837. · Walker J, „The Hacker’s Diet“ (fourmilab.ch/hackdiet).</p>
        </div>` : ''}`;

    if (!s.hasTarget) {
      return html`
        <div class="wg">
          <p class="form-intro">Leg ein Zielgewicht fest. IRONLOG schätzt aus deinem Gewichtstrend, wann du es erreichst – Zwischenziele teilen den Weg in Etappen.</p>
          ${s.currentKg !== null ? html`<p class="wg-trend num">Aktuell <b>${fmtKg(s.currentKg)}</b> · ${relativeDay(s.currentDate) ? relativeDay(s.currentDate).toLowerCase() : fmtDate(s.currentDate, 'short')}</p>` : ''}
          <button type="button" class="btn btn--primary btn--lg btn--block" data-n="target">${icon('flag')}Zielgewicht festlegen</button>
          ${info}
        </div>`;
    }

    const pct = Math.round((s.progress || 0) * 100);
    const pos = (kg) => (s.totalKg > 0 ? clamp((s.dir * (kg - s.startKg)) / s.totalKg, 0, 1) * 100 : 0);
    const head = s.startKg === null
      ? html`<div class="notice">${icon('info')}<div>Ziel: <b>${fmtKg(s.targetKg)}</b>. Trag dein Gewicht ein – ab dem ersten Check-in zählt der Fortschritt.</div></div>`
      : html`
        <section class="wg-card" aria-label="Fortschritt">
          <div class="wg-ends">
            <span><small>Start · ${fmtDate(s.startDate, 'short')}</small><b class="num">${fmtKg(s.startKg)}</b></span>
            <span class="wg-now"><small>Aktuell</small><b class="num">${s.currentKg !== null ? fmtKg(s.currentKg) : '–'}</b></span>
            <span><small>Ziel</small><b class="num">${fmtKg(s.targetKg)}</b></span>
          </div>
          <div class="wg-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Fortschritt zum Zielgewicht">
            <i class="wg-bar-fill" style="width:${pct}%"></i>
            ${s.steps.filter((x) => x.kind === 'milestone' && !x.off).map((x) => html`<i class="wg-tick" style="left:${pos(x.kg).toFixed(1)}%"></i>`)}
          </div>
          <p class="wg-prog num"><b>${pct} %</b> · ${fmtKg(s.doneKg)} von ${fmtKg(s.totalKg)} ${s.dir < 0 ? 'abgenommen' : 'zugenommen'}</p>
        </section>`;

    const kcal = v.trend.ok ? Math.round(Math.abs(v.trend.kcalPerDay) / 10) * 10 : 0;
    const trendLine = v.trend.ok
      ? html`<p class="wg-trend num">Trend: <b>${fmtKgRate(v.trend.ratePerWeek)}</b> · ${plural(v.trend.n, 'Check-in', 'Check-ins')} in 28 Tagen${kcal >= 50 ? ` · entspricht etwa ${v.trend.kcalPerDay > 0 ? '+' : '−'}${fmtNum(kcal, 0)} kcal am Tag` : ''}</p>`
      : '';

    // Hinweise, die für alle Ziele gelten (zu wenige Messungen, Stillstand, falsche Richtung), stehen einmal oben
    const general = !s.reached && v.nextFc && ['few', 'stall', 'wrong'].includes(v.nextFc.status) ? forecastHint(v.nextFc, v.trend) : null;
    const fcRow = (label, step, fc) => {
      const hint = fc.status === 'plateau' ? forecastHint(fc, v.trend) : null;
      return html`
        <div class="${cls('wg-fc', hint && 'is-hint')}" data-key="fc-${step.id}">
          <div class="wg-fc-goal"><small>${label}</small><b class="num">${fmtKg(step.kg)}</b>${step.restKg !== null ? html`<span class="num">noch ${fmtKg(step.restKg)}</span>` : ''}</div>
          ${hint ? html`<p class="wg-fc-hint">${hint.long}</p>`
            : fc.status === 'ok' ? html`<div class="wg-fc-when"><b>${fmtForecastSpan(fc.days)}</b>${fmtApproxDate(fc.date, today) ? html`<span>${fmtApproxDate(fc.date, today)}</span>` : ''}</div>` : ''}
        </div>`;
    };
    const forecast = s.reached
      ? html`<div class="notice notice--success">${icon('check-circle')}<div><b>Zielgewicht erreicht</b> am ${fmtDate(s.reachedAt, 'numeric')}. Stark! Wenn du magst, leg ein neues Ziel fest.</div></div>`
      : html`
        ${general ? html`<div class="${cls('notice', v.nextFc.status !== 'few' && 'notice--warn')}">${icon(v.nextFc.status === 'few' ? 'info' : 'alert')}<div>${general.long}</div></div>` : ''}
        <div class="wg-fcs">
          ${s.next && s.next.kind === 'milestone' ? fcRow('Nächstes Zwischenziel', s.next, v.nextFc) : ''}
          ${fcRow('Zielgewicht', v.target, v.finalFc)}
        </div>`;

    const rows = s.steps.map((x) => {
      const fc = !x.reachedAt && !x.off && !s.reached ? v.fc(x) : null;
      const sub = x.off ? 'liegt nicht zwischen Start und Ziel'
        : x.reachedAt ? `erreicht am ${fmtDate(x.reachedAt, 'numeric')}`
        : [x.restKg !== null ? `noch ${fmtKg(x.restKg)}` : '', fc && fc.status === 'ok' ? fmtForecastSpan(fc.days) : fc && fc.status === 'plateau' ? 'Tempo reicht noch nicht' : ''].filter(Boolean).join(' · ') || 'offen';
      return html`
        <button type="button" class="${cls('row wg-row', x.reachedAt && 'is-done', x.off && 'is-off')}" data-n="${x.kind === 'target' ? 'target' : 'ms'}" data-id="${x.id}" data-key="wg-${x.id}">
          <span class="${cls('row-icon', x.reachedAt && 'row-icon--accent')}">${icon(x.reachedAt ? 'check' : x.kind === 'target' ? 'flag' : 'target')}</span>
          <span class="row-text"><span class="row-title num">${fmtKg(x.kg)}${x.kind === 'target' ? html`<small class="wg-tag">Zielgewicht</small>` : ''}</span><span class="row-sub num">${sub}</span></span>
          <span class="row-end">${icon('pencil')}</span>
        </button>`;
    });

    return html`
      <div class="wg">
        ${head}
        ${trendLine}
        ${forecast}
        <section aria-labelledby="wg-all">
          <h3 class="wg-h" id="wg-all">Alle Ziele</h3>
          <div class="wg-list">${rows}</div>
          <button type="button" class="btn btn--soft btn--lg btn--block" data-n="add">${icon('plus')}Zwischenziel</button>
        </section>
        ${info}
      </div>`;
  };

  const kgError = (kg) => (kg === null || kg < WEIGHT_MIN || kg > WEIGHT_MAX ? `Bitte ein Gewicht zwischen ${WEIGHT_MIN} und ${WEIGHT_MAX} kg eintragen.` : null);

  const editTarget = async () => {
    const s = weightGoalStatus(Nutri.weightGoals, Nutri.weights, today);
    const res = await formSheet({
      title: s.hasTarget ? 'Zielgewicht ändern' : 'Zielgewicht festlegen',
      subtitle: s.currentKg !== null ? `Aktuell ${fmtKg(s.currentKg)}` : 'Noch kein Gewicht erfasst',
      fields: [{ name: 'kg', label: 'Zielgewicht in kg', value: s.hasTarget ? numToInput(s.targetKg) : '', placeholder: 'z. B. 80', inputmode: 'decimal', required: true, autofocus: 'select', maxlength: 6,
        hint: 'Ob Ab- oder Zunahme, ergibt sich aus deinem aktuellen Gewicht.' }],
      extra: s.hasTarget ? html`<button type="button" class="btn btn--ghost btn--lg btn--block" style="color:var(--danger)" data-form-extra="delete">${icon('trash')}Ziel löschen</button>` : null,
      validate: (vals) => {
        const kg = parseNum(vals.kg);
        if (kgError(kg)) return kgError(kg);
        if (s.currentKg !== null && Math.abs(kg - s.currentKg) < 0.05) return 'Das Ziel entspricht deinem aktuellen Gewicht.';
        return null;
      }
    });
    if (!res) return;
    if (res.__extra === 'delete') {
      const ok = await confirmDialog({ title: 'Ziel löschen?', message: 'Zielgewicht und alle Zwischenziele werden entfernt. Deine Check-ins bleiben erhalten.', confirmLabel: 'Löschen', danger: true });
      if (!ok) return;
      Nutri.setWeightTarget(null);
      toast('Ziel gelöscht');
      return;
    }
    Nutri.setWeightTarget(parseNum(res.kg), today);
    haptic('success');
  };

  const editMilestone = async (id, refresh) => {
    const s = weightGoalStatus(Nutri.weightGoals, Nutri.weights, today);
    if (s.startKg === null) { toast('Trag zuerst dein Gewicht ein – dann lassen sich Zwischenziele anlegen.', { type: 'warn' }); return; }
    const cur = id ? Nutri.weightGoals.milestones.find((m) => m.id === id) : null;
    if (id && !cur) return;
    const res = await formSheet({
      title: cur ? 'Zwischenziel ändern' : 'Zwischenziel',
      subtitle: `Zwischen ${fmtKg(s.startKg)} (Start) und ${fmtKg(s.targetKg)} (Ziel)`,
      fields: [{ name: 'kg', label: 'Gewicht in kg', value: cur ? numToInput(cur.kg) : '', placeholder: `z. B. ${numToInput(Math.round((s.currentKg !== null && !s.reached ? (s.currentKg + s.targetKg) / 2 : (s.startKg + s.targetKg) / 2)))}`, inputmode: 'decimal', required: true, autofocus: 'select', maxlength: 6 }],
      extra: cur ? html`<button type="button" class="btn btn--ghost btn--lg btn--block" style="color:var(--danger)" data-form-extra="delete">${icon('trash')}Zwischenziel löschen</button>` : null,
      validate: (vals) => {
        const kg = parseNum(vals.kg);
        if (kgError(kg)) return kgError(kg);
        const r = Math.round(kg * 10) / 10;
        if (!(s.dir * (r - s.startKg) > 1e-9 && s.dir * (s.targetKg - r) > 1e-9)) return `Das Zwischenziel muss zwischen Start (${fmtKg(s.startKg)}) und Ziel (${fmtKg(s.targetKg)}) liegen.`;
        if (Nutri.weightGoals.milestones.some((m) => m.kg === r && (!cur || m.id !== cur.id))) return 'Dieses Zwischenziel gibt es schon.';
        return null;
      }
    });
    if (!res) return;
    if (res.__extra === 'delete') {
      Nutri.deleteMilestone(cur.id);
      toast('Zwischenziel gelöscht', { action: { label: 'Rückgängig', run: () => { Nutri.saveMilestone(cur); refresh(); } } });
      return;
    }
    Nutri.saveMilestone({ id: cur ? cur.id : null, kg: parseNum(res.kg) });
    haptic('success');
  };

  Sheets.open({
    title: 'Gewichtsziele',
    subtitle: 'Zielgewicht, Zwischenziele und Prognose',
    className: 'layer--tall',
    body: body(),
    onMount(el, handle) {
      const refresh = () => { if (!handle.closed) handle.setBody(body()); renderView('stats'); };
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-n]');
        if (!b) return;
        const k = b.dataset.n;
        if (k === 'info') { st.info = !st.info; handle.setBody(body()); return; }
        if (k === 'target') await editTarget();
        else if (k === 'add') await editMilestone(null, refresh);
        else if (k === 'ms') await editMilestone(b.dataset.id, refresh);
        else return;
        refresh();
      });
    }
  });
}
Actions['weight-goals'] = () => openWeightGoals();

Actions['body-toggle'] = (el) => toggleFold(el, S.ui.body.open, el.dataset.id);
Actions['body-list-toggle'] = () => { S.ui.body.listOpen = !S.ui.body.listOpen; renderView('stats'); };
Actions['body-more'] = () => { S.ui.body.limit += 20; renderView('stats'); };
Actions['body-checkin'] = () => openCheckinSheet({});
Changes['body-height'] = (el) => {
  const v = parseNum(el.value);
  if (v !== null && (v < 120 || v > 230)) {
    toast('Größe bitte zwischen 120 und 230 cm eintragen.', { type: 'warn' });
    el.value = Nutri.profile.heightCm !== null ? String(Nutri.profile.heightCm) : '';
    return;
  }
  Nutri.setProfile({ heightCm: v });
  renderView('stats');
};
Changes['body-sex'] = (el) => { Nutri.setProfile({ sex: el.value || null }); renderView('stats'); };
Actions['body-edit'] = (el) => {
  const c = Nutri.weights.find((x) => x.id === el.dataset.id);
  if (c) openCheckinSheet({ checkin: c });
};
// Kompatibel zu 2.4 (Gewicht aus der Ernährungs-Übersicht)
Actions['nutri-weight-add'] = () => openCheckinSheet({});
Actions['goto-body'] = () => { S.ui.statsTab = 'body'; switchTab('stats'); };

/**
 * Check-in-Formular: Datum (Standard heute), Gewicht, Umfänge – alles optional außer mindestens einem Wert.
 * Ein zweiter Check-in am selben Tag ergänzt den vorhandenen.
 */
function openCheckinSheet({ checkin = null }) {
  const today = todayIso();
  const list = Nutri.weights;
  const lastSided = list.slice().reverse().find((c) => c.m && hasSidedMeasures(c.m));
  const st = {
    date: checkin ? checkin.date : today,
    kg: checkin && checkin.kg !== undefined ? numToInput(checkin.kg) : '',
    note: checkin ? checkin.note || '' : '',
    m: Object.fromEntries(Object.entries((checkin && checkin.m) || {}).map(([k, v]) => [k, numToInput(v)])),
    sided: checkin ? hasSidedMeasures(checkin.m) : Boolean(lastSided),
    sidedToggled: false,
    showMeasures: Boolean(checkin && checkin.m)
  };
  const prevOf = (key) => prevBodyValue(Nutri.weights, st.date, key);
  const hintPrev = (key, unit) => {
    const p = prevOf(key);
    return p === null ? '' : `zuletzt ${fmtNum(p, unit === 'kg' ? 2 : 1)}`;
  };
  const liveDelta = (key, raw0, unit) => {
    const v = parseNum(raw0);
    const p = prevOf(key);
    return v === null || p === null ? '' : deltaChip(v - p, unit, deltaKind(key));
  };
  const mInput = (key, label) => html`
    <span class="input-unit bm-in">
      <input class="input num" type="text" inputmode="decimal" autocomplete="off" value="${st.m[key] || ''}" placeholder="${(() => { const p = prevOf(key); return p === null ? '' : numToInput(p); })()}"
             data-n-input="m" data-k="${key}" data-select-on-focus aria-label="${label} in cm">
      <span>cm</span>
    </span>`;
  const body = () => {
    // auch beim Bearbeiten: Wird das Datum auf einen belegten Tag gestellt, werden beide Check-ins zusammengeführt
    const existing = Nutri.weights.find((x) => x.date === st.date && (!checkin || x.id !== checkin.id)) || null;
    return html`
      <form class="form bcheck" novalidate>
        <div class="namount-row">
          <div class="field namount-grams">
            <label class="field-label" for="bc-kg">Gewicht <small>${hintPrev('kg', 'kg')}</small></label>
            <div class="input-unit">
              <input class="input num" id="bc-kg" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
                     value="${st.kg}" data-autofocus="select" data-select-on-focus data-n-input="kg" placeholder="optional">
              <span>kg</span>
            </div>
            <span class="bc-delta" data-delta="kg">${liveDelta('kg', st.kg, 'kg')}</span>
          </div>
          <div class="field namount-time">
            <label class="field-label" for="bc-date">Datum</label>
            <input class="input num" id="bc-date" type="date" value="${st.date}" max="${today}" data-n-input="date">
          </div>
        </div>
        ${existing ? html`<p class="field-hint" style="color:var(--warn)">${checkin
          ? 'An diesem Tag gibt es schon einen Check-in – beim Speichern werden beide zusammengeführt (deine Werte hier ersetzen gleiche Felder).'
          : 'Für diesen Tag gibt es schon einen Check-in – neue Werte ergänzen bzw. ersetzen ihn.'}</p>` : ''}

        ${st.showMeasures ? html`
          <fieldset class="field bm-fields">
            <legend class="field-label">Umfänge <small>alle optional · leer lassen, was du nicht misst</small></legend>
            <div class="bm-grid bm-grid--single">
              ${BODY_SINGLE.map(([k, label]) => html`
                <label class="bm-f"><span>${label} ${raw(`<i class="bc-d" data-delta="${k}">`)}${liveDelta(k, st.m[k], 'cm')}${raw('</i>')}</span>${mInput(k, label)}</label>`)}
            </div>
            <div class="bm-grid bm-grid--pairs">
              <span></span><span class="bm-colhead">entspannt</span><span class="bm-colhead">angespannt</span>
              ${BODY_PAIRS.map(([base, label, sided]) => (sided && st.sided ? ['L', 'R'] : ['']).map((side) => {
                const name = `${label}${side === 'L' ? ' L' : side === 'R' ? ' R' : ''}`;
                return html`
                  <span class="bm-pname">${name}</span>
                  ${mInput(`${base}${side}_r`, `${name} entspannt`)}
                  ${mInput(`${base}${side}_t`, `${name} angespannt`)}`;
              }))}
            </div>
            <label class="switch-row bm-switch">
              <span class="switch-text"><b>Arme & Beine links/rechts getrennt</b><small>Sonst ein Wert für beide Seiten</small></span>
              <input type="checkbox" class="switch" data-n-input="sided" ${st.sided ? raw('checked') : ''}>
            </label>
          </fieldset>` : html`
          <button type="button" class="add-set" data-n="measures">${icon('plus')}Umfänge erfassen (Hals, Brust, Taille …)</button>`}

        <div class="field">
          <label class="field-label" for="bc-note">Notiz <small>optional</small></label>
          <input class="input" id="bc-note" type="text" maxlength="80" value="${st.note}" placeholder="z. B. morgens nüchtern, nach Training" autocomplete="off" data-n-input="note">
        </div>
        <p class="hint bc-photo">${icon('info')} Form-Fotos speichert IRONLOG bewusst nicht – am besten in der Fotos-App mit dem Datum ablegen.</p>
        <p class="form-error" role="alert" hidden></p>
        <button type="submit" class="btn btn--primary btn--lg btn--block">${checkin ? 'Speichern' : 'Check-in speichern'}</button>
        ${checkin ? html`<button type="button" class="btn btn--ghost btn--lg btn--block" style="color:var(--danger)" data-n="delete">${icon('trash')}Check-in löschen</button>` : ''}
      </form>`;
  };

  Sheets.open({
    title: checkin ? 'Check-in bearbeiten' : 'Neuer Check-in',
    subtitle: checkin ? fmtDate(checkin.date, 'full') : 'Gewicht und/oder Umfänge',
    className: 'layer--tall',
    body: body(),
    onMount(el, handle) {
      const rerender = () => handle.setBody(body());
      // Live-Differenz ohne komplettes Neuzeichnen (Fokus bleibt im Feld)
      const updDelta = (key, raw0, unit) => {
        const slot = el.querySelector(`[data-delta="${key}"]`);
        if (slot) patch(slot, liveDelta(key, raw0, unit));
      };
      el.addEventListener('input', (e) => {
        const t = e.target;
        const k = t.dataset.nInput;
        if (k === 'kg') { st.kg = t.value; updDelta('kg', t.value, 'kg'); }
        else if (k === 'note') st.note = t.value;
        else if (k === 'm') { st.m[t.dataset.k] = t.value; updDelta(t.dataset.k, t.value, 'cm'); }
      });
      el.addEventListener('change', (e) => {
        const t = e.target;
        if (t.dataset.nInput === 'date' && isValidIso(t.value)) { st.date = t.value > today ? today : t.value; rerender(); }
        else if (t.dataset.nInput === 'sided') { st.sided = t.checked; st.sidedToggled = true; rerender(); }
      });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-n]');
        if (!b) return;
        e.preventDefault();          // Morphing kann den Knopf umbauen – kein versehentliches Absenden
        if (b.dataset.n === 'measures') {
          st.showMeasures = true;
          rerender();
          const f = el.querySelector('[data-k="neck"]') || el.querySelector('[data-k="waist_r"]');
          if (f) f.focus();
        } else if (b.dataset.n === 'delete' && checkin) {
          handle.close();
          Nutri.deleteWeight(checkin.id);
          renderView();
          toast('Check-in gelöscht', { action: { label: 'Rückgängig', run: () => { Nutri.saveWeight(checkin); renderView(); } } });
        }
      });
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const errEl = el.querySelector('.form-error');
        const fail = (msg, sel) => { errEl.textContent = msg; errEl.hidden = false; haptic('warn'); const f = sel && el.querySelector(sel); if (f) f.focus(); };
        const kgRaw = String(st.kg || '').trim();
        const kg = kgRaw === '' ? null : parseNum(kgRaw);
        if (kgRaw !== '' && (kg === null || kg < WEIGHT_MIN || kg > WEIGHT_MAX)) return fail(`Gewicht: bitte einen Wert zwischen ${WEIGHT_MIN} und ${WEIGHT_MAX} kg eintragen.`, '#bc-kg');
        const m = {};
        // nur sichtbare Felder übernehmen (Umschalten links/rechts ↔ gemeinsam verwirft die ausgeblendeten)
        const visible = new Set(Array.from(el.querySelectorAll('[data-n-input="m"]')).map((x) => x.dataset.k));
        for (const [k, v] of Object.entries(st.m)) {
          if (!visible.has(k)) continue;
          const rv = String(v || '').trim();
          if (rv === '') continue;
          const cm = parseNum(rv);
          if (cm === null || cm < CM_MIN || cm > CM_MAX) return fail(`${bodyLabel(k)}: bitte einen Wert zwischen ${CM_MIN} und ${CM_MAX} cm eintragen.`, `[data-k="${k}"]`);
          m[k] = cm;
        }
        if (kg === null && !Object.keys(m).length) return fail('Bitte mindestens das Gewicht oder ein Maß eintragen.', '#bc-kg');
        const date = isValidIso(st.date) && st.date <= today ? st.date : today;
        // Bearbeiten: ausgeblendete Felder des alten Check-ins bleiben erhalten, wenn die Maße gar nicht geöffnet wurden
        // Bearbeiten: Was das Formular nicht zeigt, bleibt erhalten – außer der Schalter „links/rechts“ wurde bewusst
        // umgelegt (dann ersetzt die neue Ansicht die alte).
        const keepM = checkin && !(st.showMeasures && st.sidedToggled)
          ? Object.fromEntries(Object.entries(checkin.m || {}).filter(([k]) => !visible.has(k))) : {};
        Nutri.saveWeight({ id: checkin ? checkin.id : uid('bw'), date, kg: kg === null ? undefined : kg, m: { ...keepM, ...m }, note: st.note, createdAt: Date.now() });
        haptic('success');
        handle.close();
        renderView();
        toast(checkin ? 'Check-in gespeichert' : `Check-in gespeichert${kg !== null ? ` · ${fmtKg(kg, 2)}` : ''}`, { type: 'success', duration: 1800 });
      });
    }
  });
}


/**
 * Verbrauchs-Kachel: Gesamt ≈ X kcal · „Training Y / Ruhe Z“ · Datenbasis und Genauigkeit.
 * cssClass: 'btdee' (Statistik › Körper) bzw. 'nw-tdee' (Ernährung).
 */
function fmtBalance(v) { return `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmtNum(Math.abs(v), 0)} kcal/Tag`; }

/** Datenbasis-Zeile: „28 Tage · 16 Trainings · Ø Bilanz: +240 kcal/Tag“ */
function energyBasisText(tdee) {
  return [
    tdee.source === 'prior' ? 'Startwert aus Größe & Gewicht' : plural(tdee.confidence.days, 'Tag', 'Tage'),
    plural(tdee.sessions, 'Training', 'Trainings'),
    tdee.balance !== null ? `Ø Bilanz: ${fmtBalance(tdee.balance)}` : '',
    // Die erfassten Kalorien ergäben weniger als den Grundumsatz – dann zählt die Untergrenze, nicht die Daten
    tdee.floored ? 'Untergrenze aus Körperdaten – evtl. fehlen Einträge' : ''
  ].filter(Boolean).join(' · ');
}

function energyTileMarkup(tdee, cssClass = 'btdee') {
  if (!tdee.ok) {
    return html`
      <div class="${cls('tile tile--wide', cssClass)}">
        <p class="tile-label">Geschätzter Tagesverbrauch gesamt</p>
        <p class="tile-note">${tdee.reason}</p>
      </div>`;
  }
  return html`
    <div class="${cls('tile tile--wide is-ok', cssClass)}">
      <p class="tile-label">Geschätzter Tagesverbrauch gesamt</p>
      <p class="tile-value num">≈ ${fmtNum(tdee.tdee, 0)}<small>kcal</small></p>
      <p class="etile-split num">Training <b>${tdee.train !== null ? fmtNum(tdee.train, 0) : '–'}</b> kcal / Ruhe <b>${fmtNum(tdee.rest, 0)}</b> kcal</p>
      <p class="tile-note num">${energyBasisText(tdee)}</p>
    </div>`;
}

/** Kompakter Hinweis in der Ernährungs-Übersicht: Gewicht + Verbrauch, Details unter Statistik › Körper. */
/** Figur in der Ernährungs-Übersicht: Silhouette nach den Maßen, Werte & Veränderung seit Start, Verbrauch. */
function bodyFigureMarkup({ inStats = false, embedded = false } = {}) {
  const model = bodyFigureModel(Nutri.weights, Nutri.profile);
  const g = bodyFigureGeometry(model);
  const zones = bodyFigureZones(model);
  const g0 = model.changed ? bodyFigureGeometry(model, { use: 'start' }) : null;
  const tdee = estimateTdee(Nutri.weights, nutriKcalByDate(), todayIso(), S.sessions, Nutri.profile);
  const shapes = (geo) => `<path d="${geo.armL}"/><path d="${geo.armR}"/><path d="${geo.body}"/>`
    + `<ellipse cx="${geo.head.cx}" cy="${geo.head.cy.toFixed(1)}" rx="${geo.head.rx.toFixed(1)}" ry="${geo.head.ry.toFixed(1)}"/>`
    + (geo.bun ? `<circle cx="${geo.bun.cx}" cy="${geo.bun.cy.toFixed(1)}" r="${geo.bun.r.toFixed(1)}"/>` : '');
  const zoneRect = (id) => {
    const c = FIGURE_CLASSES[zones[id]];
    if (!c || !c.color) return '';
    const r = g.zones[id];
    return `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" fill="${c.color}"/>`;
  };
  const VW = 340;
  const order = { r: ['neck', 'chest', 'arm', 'forearm', 'thigh'], l: ['shoulders', 'waist', 'hip', 'calf'] };
  const limbDot = { arm: 'armL', forearm: 'forearmL', thigh: 'thighL', calf: 'calfR' };   // Seite, an der die Beschriftung andockt
  const dotZone = { neck: null, shoulders: 'shoulders', chest: 'chest', waist: 'waist', hip: 'hip' };
  const sgnTxt = (v) => (v > 0.04 ? '+' : v < -0.04 ? '−' : '±');
  const dSpan = (d, id) => (d === null ? '' : `<tspan class="bfig-d ${deltaClass(d, deltaKind(id))}" dx="4">${esc(`${sgnTxt(d)}${fmtNum(Math.abs(d), 1)}`)}</tspan>`);
  const dotColor = (zid) => { const c = zid && FIGURE_CLASSES[zones[zid]]; return c && c.color ? c.color : null; };
  const labels = [];
  for (const side of ['r', 'l']) {
    let lastY = -99;
    let prevSided = false;
    for (const id of order[side]) {
      const part = model.parts[id];
      const sided = FIGURE_LIMBS.includes(id) && model.sides[id].sided;
      const [ax, ay] = g.anchors[id];
      const y = Math.max(ay, lastY + (prevSided ? 40 : 30));   // nach einer zweizeiligen L/R-Angabe mehr Abstand
      lastY = y;
      prevSided = sided;
      const tx = side === 'r' ? VW - 6 : 6;
      const anchor = side === 'r' ? 'end' : 'start';
      const lineEnd = side === 'r' ? VW - 76 : 76;
      let valueLines;
      if (sided) {
        const sv = model.sides[id];
        const line = (sd, dy) => `<text class="bfig-val bfig-val--sm" x="${tx}" y="${(y + dy).toFixed(1)}" text-anchor="${anchor}"><tspan class="bfig-side">${sd}</tspan> ${esc(sv[sd].value !== null ? `${fmtNum(sv[sd].value, 1)} cm` : '–')}${dSpan(sv[sd].delta, id)}</text>`;
        valueLines = line('L', 9) + line('R', 21);
      } else {
        valueLines = `<text class="bfig-val${part.measured ? '' : ' is-empty'}" x="${tx}" y="${(y + 9).toFixed(1)}" text-anchor="${anchor}">${esc(part.measured ? `${fmtNum(part.value, 1)} cm` : '–')}${dSpan(part.delta, id)}</text>`;
      }
      const col = limbDot[id] ? dotColor(limbDot[id]) : dotColor(dotZone[id]);
      labels.push(`
        <path class="bfig-lead" d="M${ax.toFixed(1)} ${ay.toFixed(1)} L${lineEnd} ${y.toFixed(1)}"/>
        <circle class="bfig-dot${part.measured ? '' : ' is-ref'}" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="2.4"${col ? ` style="fill:${col}"` : ''}/>
        <text class="bfig-name" x="${tx}" y="${(y - 4).toFixed(1)}" text-anchor="${anchor}">${esc(part.label)}</text>
        ${valueLines}`);
    }
  }
  const zoneIds = ['shoulders', 'chest', 'waist', 'hip', 'thighL', 'thighR', 'calfL', 'calfR'];
  const armZoneIds = ['armL', 'armR', 'forearmL', 'forearmR'];
  const anyZone = [...zoneIds, ...armZoneIds].some((id) => FIGURE_CLASSES[zones[id]].color);
  const svg = `
    <svg class="bfig-svg" viewBox="0 0 ${VW} 300" role="img" aria-label="Körperfigur nach deinen Maßen">
      <defs>
        <linearGradient id="bfigGrad" gradientUnits="userSpaceOnUse" x1="0" y1="10" x2="0" y2="290"><stop offset="0" stop-color="var(--accent)" stop-opacity=".95"/><stop offset="1" stop-color="var(--accent-2)" stop-opacity=".28"/></linearGradient>
        <clipPath id="bfigClipBody"><path d="${g.body}"/></clipPath>
        <clipPath id="bfigClipArms"><path d="${g.armL}"/><path d="${g.armR}"/></clipPath>
        <filter id="bfigSoft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.6"/></filter>
      </defs>
      <g class="bfig-stroke">${shapes(g)}</g><g class="bfig-mask">${shapes(g)}</g><g class="bfig-fill">${shapes(g)}</g>
      ${anyZone ? `<g class="bfig-zones" clip-path="url(#bfigClipBody)"><g filter="url(#bfigSoft)">${zoneIds.map(zoneRect).join('')}</g></g>
      <g class="bfig-zones" clip-path="url(#bfigClipArms)"><g filter="url(#bfigSoft)">${armZoneIds.map(zoneRect).join('')}</g></g>` : ''}
      ${g0 ? `<g class="bfig-start"><path d="${g0.body}"/></g>` : ''}
      ${labels.join('')}
    </svg>`;
  const kg = model.kg;
  const bf = tdee.anchor && tdee.anchor.bodyFat !== null ? tdee.anchor.bodyFat : null;
  const legendOpen = S.ui.body.legendOpen;
  const used = new Set(Object.values(zones));
  const legendRow = (id) => {
    const c = FIGURE_CLASSES[id];
    return html`<li class="${cls('bleg-row', !used.has(id) && 'is-unused')}"><i class="bleg-sw" style="${c.color ? `background:${c.color}` : ''}"></i>${c.label}</li>`;
  };
  const wrapTag = embedded ? 'div' : 'section';
  const wrapAttr = embedded ? '' : ' aria-labelledby="bfig-title"';
  const hTag = embedded ? 'h3' : 'h2';
  return html`
    <${raw(wrapTag)} class="${cls(embedded ? 'bfig bfig--embedded' : 'card card-pad bfig', anyZone && 'has-zones')}"${raw(wrapAttr)}>
      <div class="nsec-head">
        <${raw(hTag)} class="card-title" id="bfig-title">${inStats ? 'Figur' : 'Körper'}</${raw(hTag)}>
        <span class="bfig-head-actions">
          <button type="button" class="${cls('info-btn', S.ui.body.figInfo && 'is-open')}" data-act="body-fig-info" aria-expanded="${S.ui.body.figInfo ? 'true' : 'false'}" aria-label="Hinweise zur Figur">${icon('info')}</button>
          ${inStats
            ? html`<button type="button" class="btn btn--tonal btn--sm" data-act="body-checkin">${icon('plus')}Check-in</button>`
            : html`<button type="button" class="btn btn--ghost btn--sm" data-act="goto-body">Details ${icon('chevron-right')}</button>`}
        </span>
      </div>
      <div class="bfig-stats num">
        <div><span>Gewicht</span><b>${kg ? fmtKg(kg.value) : '–'}</b>${kg && kg.delta !== null ? html`<i class="${cls('bdelta', kg.delta > 0.04 && 'is-up', kg.delta < -0.04 && 'is-down')}">${fmtSignedKg(kg.delta)}</i>` : ''}</div>
        <div><span>KFA</span><b>${bf !== null ? `${fmtNum(bf, 1)} %` : '–'}</b>${tdee.anchor && tdee.anchor.lbm ? html`<i class="bfig-sub">${fmtNum(Math.round(tdee.anchor.lbm), 0)} kg fettfrei</i>` : ''}</div>
        <div><span>Ø Bilanz</span><b>${tdee.ok && tdee.balance !== null ? fmtBalance(tdee.balance).replace(' kcal/Tag', '') : '–'}</b>${tdee.ok && tdee.balance !== null ? html`<i class="bdelta">kcal/Tag</i>` : ''}</div>
      </div>
      <div class="bfig-wrap">${raw(svg)}</div>
      <p class="hint bfig-note num" ${S.ui.body.figInfo || !model.measuredCount ? '' : raw('hidden')}>${model.measuredCount
        ? `Veränderung seit dem ersten Check-in${kg && kg.since ? ` (${fmtDate(kg.since, 'short')})` : ''}${model.changed ? ' · gestrichelt: Start' : ''} · Umfänge entspannt · L/R = deine linke/rechte Seite`
        : 'Trag Umfänge im Check-in ein – die Figur passt sich deinen Maßen an.'}${model.sexKnown ? '' : ' · Geschlecht unter Statistik › Körper wählen'}</p>
      <div class="bleg">
        <button type="button" class="bleg-toggle" data-act="body-legend-toggle" aria-expanded="${legendOpen ? 'true' : 'false'}">
          <span>Was die Farben bedeuten</span>${icon('chevron-down', 'bh-chevron')}
        </button>
        ${legendOpen ? html`
          <div class="bleg-body">
            <p class="bleg-h">Muskel <small>Arme, Brust, Beine: angespannt − entspannt · Schultern: Schulter ÷ Taille</small></p>
            <ul class="bleg-list">${['mus-high', 'mus-mid', 'mus-low'].map(legendRow)}</ul>
            <p class="bleg-h">Fett <small>Bauch & Hüfte: Taille ÷ Größe${zones.whtr !== null ? ` = ${fmtNum(zones.whtr, 2)}` : ''} · unter 0,50 schlank</small></p>
            <ul class="bleg-list">${['fat-low', 'fat-mid', 'fat-high', 'fat-vhigh'].map(legendRow)}</ul>
            <ul class="bleg-list">${legendRow('none')}</ul>
            <p class="hint bleg-note">Grobe Einschätzung aus Maßband-Werten – keine Messung von Muskel oder Fett. Für Muskelzonen braucht es den angespannten Wert, für Bauch & Hüfte Größe und Taille.</p>
          </div>` : ''}
      </div>
      ${inStats ? '' : html`<p class="row-sub num nw-tdee">${tdee.ok
        ? html`Verbrauch gesamt ≈ ${fmtNum(tdee.tdee, 0)} kcal<br>Training ${tdee.train !== null ? fmtNum(tdee.train, 0) : '–'} kcal / Ruhe ${fmtNum(tdee.rest, 0)} kcal<br>${energyBasisText(tdee)}`
        : (tdee.reason || '')}</p>`}
    </${raw(wrapTag)}>`;
}
Actions['body-fig-info'] = () => { S.ui.body.figInfo = !S.ui.body.figInfo; renderView(S.ui.tab === 'stats' ? 'stats' : 'nutrition'); };
Actions['body-info'] = () => { S.ui.body.info = !S.ui.body.info; renderView('stats'); };
Actions['body-legend-toggle'] = () => { S.ui.body.legendOpen = !S.ui.body.legendOpen; renderView('stats'); };

function bodyTeaserMarkup() {
  const st = weightStats(Nutri.weights, todayIso());
  const tdee = estimateTdee(Nutri.weights, nutriKcalByDate(), todayIso(), S.sessions, Nutri.profile);
  return html`
    <button type="button" class="card bteaser" data-act="goto-body">
      <span class="bteaser-head"><span class="overline">Körper & Verbrauch</span>${icon('chevron-right')}</span>
      ${st ? html`
        <span class="bteaser-main num"><b>${fmtKg(st.latest.kg)}</b>${st.trendPerWeek !== null ? html`<i>${fmtSignedKg(st.trendPerWeek)} / Woche</i>` : ''}</span>` : html`
        <span class="bteaser-main"><span class="bteaser-empty">Gewicht & Maße unter Statistik › Körper</span></span>`}
      ${tdee.ok ? html`
        <span class="bteaser-split num">
          <span><small>Verbrauch</small><b>≈ ${fmtNum(tdee.tdee, 0)}</b></span>
          <span><small>Training</small><b>${tdee.train !== null ? fmtNum(tdee.train, 0) : '–'}</b></span>
          <span><small>Ruhe</small><b>${fmtNum(tdee.rest, 0)}</b></span>
        </span>
        <span class="row-sub num nw-tdee">${energyBasisText(tdee)}</span>` : (st && tdee.reason ? html`<span class="row-sub nw-tdee">${tdee.reason}</span>` : '')}
    </button>`;
}


/* ---------- Teil-Import: Ansicht --------------------------------------------------------- */
Actions['nutri-import'] = () => openNutritionImport();

function openNutritionImport({ presetText = '', presetName = '' } = {}) {
  const st = { text: presetText, files: presetName ? [presetName] : [], result: null, busy: false };
  const analyse = () => {
    if (!st.text.trim()) { st.result = null; return; }
    // mehrere Dateien: einzeln lesen und zusammenfassen
    const parts = st.text.split('\u0000').filter((x) => x.trim());
    const agg = { ok: false, sources: [], entries: [], foods: [], checkins: [], goals: [], profile: null, weightGoals: null, skipped: 0, errors: [] };
    const results = parts.map(parseNutritionImport);
    // Samsung: „nutrition“ (Summe je Mahlzeit mit Makros) und „food_intake“ (Einzelposten) beschreiben dieselben Mahlzeiten
    const hasNutrition = results.some((r) => r.ok && r.kind === 'nutrition');
    for (const r of results) {
      if (r.ok && hasNutrition && r.kind === 'food_intake') {
        agg.errors.push('„food_intake“ übersprungen – dieselben Mahlzeiten stehen schon in „nutrition“ (sonst zählten sie doppelt).');
        continue;
      }
      if (r.ok) {
        agg.sources.push(r.source); agg.entries.push(...r.entries); agg.foods.push(...r.foods); agg.checkins.push(...r.checkins); agg.skipped += r.skipped;
        if (r.goals && r.goals.length && !agg.goals.length) agg.goals = r.goals;
        if (r.profile && (r.profile.heightCm || r.profile.sex) && !agg.profile) agg.profile = r.profile;
        if (r.weightGoals && r.weightGoals.target && !agg.weightGoals) agg.weightGoals = r.weightGoals;
      } else agg.errors.push(r.error);
    }
    // Ziele und Körperprofil aus einem IRONLOG-Backup: nur übernehmen, wenn hier noch keine vorhanden sind
    agg.takeGoals = agg.goals.length > 0 && Nutri.goals.length === 0;
    agg.takeProfile = Boolean(agg.profile) && !Nutri.profile.heightCm && !Nutri.profile.sex;
    agg.takeWeightGoals = Boolean(agg.weightGoals) && !Nutri.weightGoals.target;
    agg.checkins = normWeightList(agg.checkins);
    agg.ok = agg.entries.length + agg.foods.length + agg.checkins.length > 0;
    agg.preview = agg.ok ? mergeNutritionImport({ log: Nutri.log, foods: Nutri.foods, weights: Nutri.weights }, agg) : null;
    const dates = [...agg.entries.map((e) => e.date), ...agg.checkins.map((c) => c.date)].sort();
    agg.range = dates.length ? [dates[0], dates[dates.length - 1]] : null;
    st.result = agg;
  };
  if (st.text) analyse();

  const body = () => {
    const r = st.result;
    return html`
      <p class="form-intro" style="margin-bottom:12px">Fügt Ernährungseinträge und Körper-Check-ins hinzu, <b>ohne</b> etwas zu überschreiben. Doppeltes wird erkannt und übersprungen.</p>
      <label class="btn btn--tonal btn--lg btn--block file-btn">
        ${icon('upload')}<span>${st.files.length ? st.files.join(', ') : 'Datei(en) wählen'}</span>
        <input type="file" multiple ${App.isIos ? '' : raw('accept=".json,.csv,.txt,application/json,text/csv,text/plain"')} data-n-file aria-label="Import-Dateien wählen">
      </label>
      <div class="field" style="margin-top:12px">
        <label class="field-label" for="ni-text">… oder Text einfügen</label>
        <textarea class="input backup-area ni-text" id="ni-text" rows="4" placeholder='[{"date":"2026-11-30","time":"08:00","name":"Haferflocken","kcal":372,"protein":13.5}]' data-n-input="text">${st.files.length ? '' : st.text}</textarea>
      </div>
      <details class="ni-help">
        <summary class="text-btn text-btn--muted">Welche Formate gehen?</summary>
        <ul class="ni-list">
          <li><b>Samsung Health:</b> In Samsung Health › Einstellungen › „Persönliche Daten herunterladen“. Danach aus dem Ordner die Dateien <code>…nutrition….csv</code> (Mahlzeiten mit Makros) bzw. <code>…food_intake….csv</code> und <code>…weight….csv</code> auswählen – mehrere auf einmal gehen.</li>
          <li><b>JSON-Liste:</b> Objekte mit <code>date</code>, optional <code>time</code>, <code>name</code>, <code>kcal</code>, <code>carbs</code>, <code>protein</code>, <code>fat</code>, <code>fiber</code> – oder <code>kg</code> für Gewicht. Deutsche Namen (<code>Datum</code>, <code>Kalorien</code>, <code>Eiweiß</code> …) gehen auch.</li>
          <li><b>IRONLOG-Backup:</b> übernimmt nur Ernährung, Lebensmittel und Körper-Check-ins – Training bleibt unberührt.</li>
        </ul>
      </details>
      ${r ? (r.ok ? html`
        <div class="ni-preview">
          <p class="overline">Vorschau · ${r.sources.join(' + ')}</p>
          <ul class="confirm-list">
            <li><span>Neue Ernährungseinträge</span><b>${fmtNum(r.preview.counts.entries, 0)}</b></li>
            ${r.preview.counts.dupEntries ? html`<li><span>Schon vorhanden (übersprungen)</span><b>${fmtNum(r.preview.counts.dupEntries, 0)}</b></li>` : ''}
            ${r.foods.length ? html`<li><span>Neue Lebensmittel</span><b>${fmtNum(r.preview.counts.foods, 0)}</b></li>` : ''}
            <li><span>Neue Check-ins</span><b>${fmtNum(r.preview.counts.newCheckins, 0)}</b></li>
            ${r.goals.length ? html`<li><span>Ernährungsziele</span><b>${r.takeGoals ? 'werden übernommen' : 'bleiben unverändert'}</b></li>` : ''}
            ${r.profile ? html`<li><span>Größe & Geschlecht</span><b>${r.takeProfile ? 'werden übernommen' : 'bleiben unverändert'}</b></li>` : ''}
            ${r.weightGoals ? html`<li><span>Gewichtsziele</span><b>${r.takeWeightGoals ? 'werden übernommen' : 'bleiben unverändert'}</b></li>` : ''}
            ${r.preview.counts.filledCheckins ? html`<li><span>Check-ins ergänzt</span><b>${fmtNum(r.preview.counts.filledCheckins, 0)}</b></li>` : ''}
            ${r.range ? html`<li><span>Zeitraum</span><b class="num">${fmtDate(r.range[0], 'numeric')} – ${fmtDate(r.range[1], 'numeric')}</b></li>` : ''}
          </ul>
          ${r.skipped ? html`<p class="hint">${plural(r.skipped, 'Zeile ohne verwertbare Werte wird', 'Zeilen ohne verwertbare Werte werden')} übersprungen.</p>` : ''}
          ${r.errors.length ? html`<p class="hint" style="color:var(--warn)">${r.errors.join(' · ')}</p>` : ''}
          ${r.sources.some((x) => !/IRONLOG/.test(x)) && r.entries.length ? html`<p class="hint">Importierte Mahlzeiten erscheinen wie Schnell-Einträge (Werte für den ganzen Eintrag).</p>` : ''}
        </div>` : html`
        <div class="notice notice--warn">${icon('alert')}<div class="notice-text"><b>Nichts Verwertbares gefunden</b><span>${r.errors.join(' · ') || 'Bitte Format prüfen.'}</span></div></div>`) : ''}
      <p class="form-error" role="alert" hidden></p>
      <button type="button" class="btn btn--primary btn--lg btn--block" data-n="apply" style="margin-top:14px"
              ${r && r.ok && ((r.preview.counts.entries + r.preview.counts.foods + r.preview.counts.newCheckins + r.preview.counts.filledCheckins) > 0 || r.takeGoals || r.takeProfile || r.takeWeightGoals) && !st.busy ? '' : raw('disabled')}>
        ${st.busy ? 'Wird hinzugefügt …' : 'Hinzufügen'}
      </button>`;
  };

  Sheets.open({
    title: 'Ernährung & Körper hinzufügen',
    subtitle: 'Zusammenführen statt ersetzen',
    className: 'layer--tall',
    body: body(),
    onMount(el, handle) {
      const rerender = () => { if (!handle.closed) handle.setBody(body()); };
      const onText = debounce(() => { analyse(); rerender(); }, 350);
      el.addEventListener('input', (e) => {
        if (e.target.dataset.nInput === 'text') { st.text = e.target.value; st.files = []; onText(); }
      });
      el.addEventListener('change', (e) => {
        if (!e.target.matches('[data-n-file]')) return;
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        Promise.all(files.map((f) => f.text ? f.text() : new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = rej; r.readAsText(f); })))
          .then((texts) => {
            st.files = files.map((f) => f.name);
            st.text = texts.join('\u0000');
            e.target.value = '';
            analyse();
            rerender();
          })
          .catch(() => toast('Die Datei konnte nicht gelesen werden.', { type: 'error' }));
      });
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-n="apply"]');
        if (!b || !st.result || !st.result.ok) return;
        e.preventDefault();
        st.busy = true;
        rerender();
        try {
          await Nutri.importMerge(st.result);
        } catch (err) {
          st.busy = false;
          rerender();
          reportError(err, 'nutri-import');
          return;
        }
        const c = st.result.preview.counts;
        handle.close();
        renderView();
        haptic('success');
        toast(`Hinzugefügt: ${plural(c.entries, 'Eintrag', 'Einträge')} · ${plural(c.newCheckins + c.filledCheckins, 'Check-in', 'Check-ins')}`, { type: 'success' });
      });
    }
  });
}

/* ---------- Plan › Ernährungsziele ---------------------------------------------------------- */
function nutriGoalsMarkup() {
  const today = todayIso();
  const rec = Nutri.goalRecord(today);
  const cur = Nutri.goals.filter((x) => x.from <= today).pop() || null;
  const trainOn = Boolean(rec && rec.trainOn);
  const trainToday = isTrainingDay(today);
  const rows = (set, values) => NUTRI_KEYS.map((k) => html`
    <label class="ngoal-row">
      <span class="ngoal-name">${NUTRI_META[k].label}</span>
      <span class="input-unit">
        <input class="input num" type="text" inputmode="decimal" autocomplete="off"
               placeholder="${set === 'train' && rec && rec[k] ? numToInput(rec[k]) : '–'}"
               value="${values && values[k] ? numToInput(values[k]) : ''}"
               data-change="nutri-goal" data-set="${set}" data-k="${k}" data-select-on-focus enterkeyhint="done"
               aria-label="${set === 'train' ? 'Trainingstag-Ziel' : 'Tagesziel'} ${NUTRI_META[k].label} in ${NUTRI_META[k].unit}">
        <span>${NUTRI_META[k].unit}</span>
      </span>
    </label>`);
  const open = S.ui.nutri.goalHistOpen;
  const hist = Nutri.goals.slice().reverse();
  const fmtSet = (g, src) => NUTRI_KEYS.filter((k) => src[k]).map((k) => `${NUTRI_META[k].short} ${fmtN(k, src[k])}${k === 'kcal' ? '' : ' g'}`).join(' · ') || 'kein Ziel';

  return html`
    <section class="card card-pad ngoals" aria-labelledby="ngoals-title">
      <h2 class="card-title" id="ngoals-title">${trainOn ? 'Ruhetage' : 'Tagesziele'}</h2>
      <p class="card-sub" style="margin-bottom:12px">Leer lassen = kein Ziel</p>
      <div class="ngoal-rows">${rows('base', rec)}</div>
    </section>

    <section class="card card-pad ngoals" aria-labelledby="ngoals-train-title">
      <label class="switch-row ngoal-switch">
        <span class="switch-text"><b id="ngoals-train-title">Eigenes Ziel an Trainingstagen</b>
          <small>Erkannt über deine Einheiten im Training-Tab. Heute: ${trainToday ? 'Trainingstag' : 'Ruhetag'}</small></span>
        <input type="checkbox" class="switch" data-change="nutri-goal-train" ${trainOn ? raw('checked') : ''}>
      </label>
      ${trainOn ? html`
        <p class="card-sub" style="margin:12px 0 14px">Leere Felder übernehmen den Wert der Ruhetage.</p>
        <div class="ngoal-rows">${rows('train', rec && rec.train)}</div>` : ''}
    </section>

    <div class="ngoal-valid">
      <p class="hint num">${cur
        ? `Gültig seit ${cur.from === today ? 'heute' : fmtDate(cur.from, 'numeric')}`
        : (Nutri.goals.length ? 'Gilt ab dem ersten festgelegten Tag.' : 'Noch keine Ziele festgelegt.')}</p>
      ${infoNote('goals', 'Änderungen gelten ab heute – frühere Tage behalten ihr damaliges Ziel. Jeder Tag wird mit dem Ziel verglichen, das an diesem Tag galt.', 'Wie gelten Ziele?')}
    </div>

    ${hist.length ? html`
      <section class="${cls('card log ngoal-hist', open && 'is-open')}">
        <button type="button" class="log-head" data-act="nutri-goal-hist" aria-expanded="${open ? 'true' : 'false'}">
          <span class="row-icon">${icon('history')}</span>
          <span class="log-main">
            <span class="log-title"><span>Ziel-Historie</span></span>
            <span class="log-sub">${plural(hist.length, 'Zeitraum', 'Zeiträume')}</span>
          </span>
          ${icon('chevron-down', 'log-chevron')}
        </button>
        <div class="log-body-wrap" ${open ? '' : raw('inert')}>
          <div class="log-body">
            <ul class="ngoal-hist-list">
              ${hist.map((g, i) => {
                const until = i > 0 ? addDays(hist[i - 1].from, -1) : null;
                return html`<li>
                  <b class="num">${fmtDate(g.from, 'numeric')}${until ? ` – ${fmtDate(until, 'numeric')}` : ' – heute'}</b>
                  <span class="num">${fmtSet(g, g)}</span>
                  ${g.trainOn ? html`<span class="num"><em>Training:</em> ${fmtSet(g, Object.fromEntries(NUTRI_KEYS.map((k) => [k, g.train[k] || g[k]])))}</span>` : ''}
                </li>`;
              })}
            </ul>
          </div>
        </div>
      </section>` : ''}`;
}

Actions['nutri-goal-hist'] = () => {
  S.ui.nutri.goalHistOpen = !S.ui.nutri.goalHistOpen;
  renderView('plan');
};

/** Neuer Ziel-Datensatz ab heute auf Basis des aktuell gültigen. */
function nextGoalFromToday() {
  const today = todayIso();
  const rec = Nutri.goalRecord(today);
  const next = { from: today, trainOn: Boolean(rec && rec.trainOn), train: {} };
  for (const k of NUTRI_KEYS) {
    next[k] = (rec && rec[k]) || null;
    next.train[k] = (rec && rec.train && rec.train[k]) || null;
  }
  return next;
}

Changes['nutri-goal'] = (el) => {
  const k = el.dataset.k;
  if (!NUTRI_KEYS.includes(k)) return;
  const rawV = String(el.value || '').trim();
  // Kalorien mit Tausenderpunkt („2.500“) wie überall bei kcal lesen – parseNum allein ergäbe 2,5
  const v = rawV === '' ? null : nonNeg(k === 'kcal' ? parseKcal(rawV) : rawV);
  if (rawV !== '' && v === null) { toast('Bitte eine Zahl eintragen.', { type: 'warn' }); renderView('plan'); return; }
  const next = nextGoalFromToday();
  const isTrain = el.dataset.set === 'train';
  if (isTrain) next.train[k] = v; else next[k] = v;
  Nutri.setGoal(next);
  renderView('plan');
  toast(`${isTrain ? 'Trainingstag · ' : ''}${NUTRI_META[k].label}: ${v ? `${fmtN(k, v)} ${NUTRI_META[k].unit}` : (isTrain ? 'wie Ruhetag' : 'kein Ziel')}`, { type: 'success', duration: 1800 });
};

Changes['nutri-goal-train'] = (el) => {
  const next = nextGoalFromToday();
  next.trainOn = el.checked;
  Nutri.setGoal(next);
  haptic();
  renderView('plan');
};

Actions['nutri-clear'] = async () => {
  const ok = await confirmDialog({
    title: 'Ernährungsdaten löschen?',
    iconName: 'trash',
    danger: true,
    message: `${plural(Nutri.log.length, 'Eintrag', 'Einträge')}, ${plural(Nutri.foods.length, 'Lebensmittel', 'Lebensmittel')}, ${plural(Nutri.weights.length, 'Gewichtseintrag', 'Gewichtseinträge')} und deine Ernährungsziele werden gelöscht. Trainingsdaten bleiben unverändert.`,
    confirmLabel: 'Ernährungsdaten löschen'
  });
  if (!ok) return;
  try { await Nutri.clearAll(); } catch (e) { reportError(e, 'nutri-clear'); return; }
  S.ui.nutri.open.clear();
  renderView('data');
  toast('Ernährungsdaten gelöscht');
};

/* ==========================================================================
   13 · START
   Hochfahren, Lebenszyklus (Hintergrund / Tageswechsel), PWA-Anbindung.
   ========================================================================== */

function showFatal(err) {
  console.error('[IRONLOG] Start fehlgeschlagen:', err);
  const unavailable = err && err.code === 'IDB_UNAVAILABLE';
  const box = document.createElement('div');
  box.className = 'fatal';
  box.innerHTML = html`
    <div class="fatal-box" role="alert">
      <h1>IRONLOG konnte nicht starten</h1>
      <p>${unavailable
        ? 'Deine Daten liegen weiterhin auf diesem Gerät, die Datenbank antwortet aber gerade nicht. Schließe die App vollständig und öffne sie erneut.'
        : 'Beim Laden ist ein Fehler aufgetreten. Deine gespeicherten Daten wurden nicht verändert.'}</p>
      <code>${String((err && (err.message || err.name)) || err)}</code>
      <button type="button" class="btn btn--primary btn--lg btn--block" data-reload>Neu laden</button>
    </div>`.s;
  document.body.appendChild(box);
  box.querySelector('[data-reload]').addEventListener('click', () => window.location.reload());
  document.documentElement.classList.add('is-ready');
}

/* ---------- Lebenszyklus ------------------------------------------------------------ */
function setupLifecycle() {
  let lastActiveDay = todayIso();
  let hiddenAt = 0;

  // Beim Verlassen sichern – aber nur, wenn in DIESEM Fenster noch etwas Ungespeichertes anliegt (so hielt es
  // auch die alte Version). Ein Fenster, das nur angesehen wurde, schreibt nichts: sonst könnte ein alter, im
  // Hintergrund liegender Tab die Entwürfe überschreiben, die die App inzwischen an anderer Stelle gespeichert hat.
  const flush = () => {
    if (Persist.pending) Persist.draftNow();
    if (typeof netDraftFlush === 'function') netDraftFlush();   // offene Netto-Analyse: letzte Eingaben sofort sichern
  };

  // Hat ein anderes Fenster der App gespeichert, lädt dieses seinen Stand neu (siehe resyncIfStale). Kurz
  // gebündelt, damit eine Folge von Schreibvorgängen nur ein Neuladen auslöst.
  let resyncTimer = 0;
  const resyncSoon = () => { clearTimeout(resyncTimer); resyncTimer = setTimeout(resyncIfStale, 400); };
  window.addEventListener('pagehide', flush);
  window.addEventListener('pageshow', (e) => { if (e.persisted) resyncIfStale(); });
  window.addEventListener('focus', () => { resyncIfStale(); });
  window.addEventListener('storage', (e) => {
    if (e.key === Storage.REV_KEY) resyncSoon();
    if (e.key === THEME_KEY) { applyTheme(storedTheme()); if (S.ui.tab === 'data') renderView('data'); }   // Schema in einem anderen Fenster geändert
  });
  resyncSoon();   // falls ein anderes Fenster genau während des eigenen Starts gespeichert hat
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); flush(); return; }
    if (resyncIfStale()) return;
    // Zurück im Vordergrund: Hat inzwischen ein neuer Tag begonnen?
    const today = todayIso();
    if (today === lastActiveDay) return;
    lastActiveDay = today;
    const d = S.draft;
    const longAway = hiddenAt > 0 && Date.now() - hiddenAt > RESUME_WINDOW_MS;
    const nothingOpen = !d || (!d.touched && !hasUnsavedEdits());
    if (d && d.date !== today && (longAway || nothingOpen) && Sheets.stack.length === 0) {
      openDay(today);
      Persist.draftNow();
    }
    renderView();
  });

  // Haarlinie unter der Kopfzeile erst zeigen, wenn Inhalt darunter scrollt
  const bar = $('#appbar');
  let ticking = false;
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { bar.classList.toggle('is-scrolled', window.scrollY > 4); ticking = false; });
  }, { passive: true });

  let lastErrorToast = 0;
  Storage.onWriteError = () => {
    if (Date.now() - lastErrorToast < 8000) return;
    lastErrorToast = Date.now();
    toast('Speichern fehlgeschlagen. Bitte erstelle ein Backup und starte die App neu.', { type: 'error', duration: 7000 });
  };
  window.addEventListener('unhandledrejection', (e) => { console.error('[IRONLOG] Unbehandelter Fehler:', e.reason); });
}

/* ---------- PWA ---------------------------------------------------------------------- */
function iconPngDataUrl(size, maskable) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#0a0a0c';
  g.fillRect(0, 0, size, size);
  const k = (maskable ? 0.72 : 1) * (size / 512);
  const o = (size - 512 * k) / 2;
  g.strokeStyle = '#34d399';
  g.lineWidth = 40 * k;
  g.lineCap = 'round';
  g.beginPath();
  for (const [x1, y1, x2, y2] of [[176, 256, 336, 256], [176, 172, 176, 340], [112, 212, 112, 300], [336, 172, 336, 340], [400, 212, 400, 300]]) {
    g.moveTo(o + x1 * k, o + y1 * k);
    g.lineTo(o + x2 * k, o + y2 * k);
  }
  g.stroke();
  return c.toDataURL('image/png');
}

/* Service Worker (sw.js): Offline-Start und Aktualisierung.
   Ablauf einer Aktualisierung: Der Service Worker liefert die App sofort aus seinem Cache und
   sieht im Hintergrund nach, ob auf dem Server eine neue index.html liegt. Wenn ja, meldet er
   UPDATE_READY – die neue Fassung liegt dann schon bereit und wird mit „Neu starten“ (oder
   beim nächsten Öffnen) aktiv. Damit der Hinweis nie verloren geht, meldet sich die App nach
   dem Start zusätzlich selbst (CLIENT_READY mit ihrer Build-Kennung). */
const SwLink = { reg: null, lastCheck: 0, RECHECK_MS: 30 * 60 * 1000 };

function swAvailable() {
  try { return 'serviceWorker' in navigator && Boolean(navigator.serviceWorker) && /^https?:$/.test(location.protocol); } catch (_) { return false; }
}

/** Hinweis „Neue Version“ – erst zeigen, wenn die Oberfläche steht (sonst holt boot() ihn nach). */
function announceUpdate() {
  if (!App.updateReady || App.updateAnnounced || !document.documentElement.classList.contains('is-ready')) return;
  App.updateAnnounced = true;
  if (S.ui.tab === 'data') renderView('data');
  toast('Neue Version von IRONLOG geladen', { type: 'success', duration: 9000, action: { label: 'Neu starten', run: restartApp } });
}

/** Offene Eingaben sichern, dann neu laden – die neue Fassung liegt bereits im Cache. */
function restartApp() {
  const reload = () => window.location.reload();
  Promise.resolve(Persist.draftNow()).then(reload, reload);
}

/** So früh wie möglich zuhören: Nachrichten des Service Workers dürfen nicht vor dem Laden der Daten verpuffen. */
function listenForUpdates() {
  if (!swAvailable()) return;
  try {
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== 'UPDATE_READY') return;
      App.updateReady = true;
      announceUpdate();
    });
    if (typeof navigator.serviceWorker.startMessages === 'function') navigator.serviceWorker.startMessages();
  } catch (_) { /* ohne Service Worker weiter */ }
}

function swHello(check = false) {
  try {
    const target = navigator.serviceWorker.controller || (SwLink.reg && SwLink.reg.active);
    if (target) target.postMessage({ type: 'CLIENT_READY', build: APP_BUILD, url: location.href.split('#')[0], check });
  } catch (_) { /* Service Worker gerade nicht erreichbar */ }
}

function setupServiceWorker() {
  if (!swAvailable()) return;
  const sw = navigator.serviceWorker;
  sw.addEventListener('controllerchange', () => swHello());        // eine neue sw.js hat übernommen
  sw.register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => { SwLink.reg = reg; return sw.ready; })
    .then((reg) => { SwLink.reg = reg; SwLink.lastCheck = Date.now(); swHello(); })
    .catch(() => { /* keine sw.js neben der Seite (Einzeldatei) → App läuft trotzdem */ });

  // Die App bleibt auf dem Handy oft tagelang im Hintergrund geöffnet: beim Zurückkehren gelegentlich nach Updates sehen
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
    if (!SwLink.reg || Date.now() - SwLink.lastCheck < SwLink.RECHECK_MS) return;
    SwLink.lastCheck = Date.now();
    swHello(true);
    try { SwLink.reg.update().catch(() => {}); } catch (_) { /* nicht unterstützt */ }
  });
}

/** Manifest & Icons: liegen sie als Dateien neben der index.html? Sonst Ersatz erzeugen,
    damit die App auch als einzelne Datei installierbar bleibt. Ohne Netz bleibt alles, wie es ist. */
async function setupManifest() {
  let res;
  try { res = await fetch('manifest.webmanifest', { cache: 'no-cache' }); } catch (_) { return; }
  let valid = false;
  if (res.ok) {
    try { const m = await res.json(); valid = Boolean(m && Array.isArray(m.icons) && m.icons.length); } catch (_) { valid = false; }
  }
  if (valid) return;
  if (res.ok || res.status === 404 || res.status === 410) {
    try {
      const manifest = {
        name: 'IRONLOG', short_name: 'IRONLOG', description: 'Training und Ernährung protokollieren – offline, lokal, ohne Konto.',
        lang: 'de', start_url: location.href.split('#')[0], scope: new URL('./', location.href).href,
        display: 'standalone', orientation: 'portrait', background_color: '#000000', theme_color: '#000000',
        icons: [
          { src: iconPngDataUrl(192, false), sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: iconPngDataUrl(512, false), sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: iconPngDataUrl(512, true), sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      };
      const link = document.getElementById('manifest-link');
      if (link) link.href = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' }));
      const appleLink = document.querySelector('link[rel="apple-touch-icon"]');
      if (appleLink) appleLink.href = iconPngDataUrl(180, false);
    } catch (_e) { /* ohne Manifest weiter */ }
  }
}

async function setupPwa() {
  detectStandalone();
  applyTheme(storedTheme());                    // Leistenfarbe passend zum gespeicherten Farbschema

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    App.installPrompt = e;
    if (S.ui.tab === 'data') renderView('data');
  });
  window.addEventListener('appinstalled', () => {
    App.installPrompt = null;
    detectStandalone();
    if (S.ui.tab === 'data') renderView('data');
  });

  if (navigator.storage && navigator.storage.persisted) {
    try {
      App.persisted = await navigator.storage.persisted();
      // Still nachfragen, wo es ohne Dialog geht (installierte App / Chrome-Heuristik)
      if (!App.persisted && (App.isStandalone || App.isIos) && navigator.storage.persist) App.persisted = await navigator.storage.persist();
    } catch (_) { /* nicht unterstützt */ }
  }

  if (!/^https?:$/.test(location.protocol)) return;        // als lokale Datei geöffnet: kein Manifest, kein Service Worker
  setupServiceWorker();
  await setupManifest();
}

/** Nach dem ersten gespeicherten Eintrag um dauerhaften Speicher bitten (sinnvoller Moment). */
function requestPersistence() {
  if (App.persisted || !navigator.storage || !navigator.storage.persist) return;
  navigator.storage.persist().then((ok) => { App.persisted = ok; }).catch(() => {});
}

/* ---------- Hochfahren ---------------------------------------------------------------- */
async function boot() {
  initDelegation();
  Back.init();
  initViewportTracking();
  initSortable();
  listenForUpdates();
  try {
    await loadState();
    await Nutri.load();       // Fehler hier legen nur das Ernährungsmodul still, nicht die App
  } catch (err) {
    showFatal(err);
    return;
  }
  setupLifecycle();
  switchTab('workout');
  document.documentElement.classList.add('is-ready');
  announceUpdate();
  setupPwa().catch((e) => console.warn('[IRONLOG] PWA-Einrichtung:', e));
  maybeShowChangelogV2().catch((e) => console.warn('[IRONLOG] Start-Meldung:', e));
}

/**
 * Einmalige Willkommens-Meldung. Der Status liegt in meta (seenChangelogV2) und wird schon beim
 * Öffnen gesetzt – so erscheint sie auch nach Abbruch, Reload oder Update nie wieder (nur nach komplettem
 * Zurücksetzen). Wartet, bis kein anderes Sheet offen ist.
 */
async function maybeShowChangelogV2() {
  if (await Storage.getMeta('seenChangelogV2')) return;
  let tries = 0;
  while ((Sheets.stack.length || document.visibilityState === 'hidden') && tries < 120) {
    await new Promise((r) => setTimeout(r, 1000));
    tries += 1;
  }
  if (Sheets.stack.length) return;                                 // nächster Start
  // Zuerst speichern (in einer Transaktion: ein zweites offenes Fenster zeigt sie dann nicht nochmal)
  let first = false;
  await Storage.updateMeta('seenChangelogV2', (cur) => { first = !cur; return true; });
  if (!first) return;
  Sheets.open({
    title: 'Willkommen bei IRONLOG',
    subtitle: 'Das kann die App',
    body: html`
      <ul class="cl-list">
        <li><span class="row-icon row-icon--accent">${icon('apple')}</span><span><b>Ernährung</b>Kalorien und Makros tracken, Barcode-Scan, Online-Suche, Netto-Analyse für Gekochtes – mit eigenen Tageszielen.</span></li>
        <li><span class="row-icon row-icon--accent">${icon('target')}</span><span><b>Körper</b>Check-ins mit Gewicht und Umfängen unter Statistik › Körper, Eiweiß in g/kg und geschätzter Tagesverbrauch.</span></li>
        <li><span class="row-icon row-icon--accent">${icon('shield')}</span><span><b>Backup</b>Zuverlässiger sichern und Ernährung & Körper gezielt hinzufügen, z. B. aus Samsung Health.</span></li>
        <li><span class="row-icon row-icon--accent">${icon('calendar')}</span><span><b>Skip & Krank</b>Trainingstage ohne Sätze als ausgelassen oder krank markieren – mit eigener Farbe im Kalender.</span></li>
      </ul>
      <button type="button" class="btn btn--primary btn--lg btn--block" data-act="layer-close" style="margin-top:16px">Los geht’s</button>`
  });
}

/* ==========================================================================
   15 · IRONLOG 4.0 POWER FEATURES (Heatmap, Recap, Vorlagen)
   ========================================================================== */

/** Bild-Datei fürs Teilen-Menü des iPhones („Bild sichern“ legt die Karte in die Fotos) – null, wo das nicht geht. */
function recapShareFile(blob, filename) {
  if (!blob || !App.isIos || !(navigator.canShare && navigator.share)) return null;
  try {
    const file = new File([blob], filename, { type: 'image/png' });
    return navigator.canShare({ files: [file] }) ? file : null;
  } catch (_) { return null; }
}

function openRecapStudio(session) {
  if (!session) return;
  let style = 'oled';
  const energy = sessionEnergy(session, weightOn(Nutri.weights, session.date));
  const data = buildRecapData({
    session,
    sessions: S.sessions,
    exercises: S.exercises,
    machines: S.machines,
    kcal: energy.kcal
  });
  // Die Karte ist immer dunkel: Akzente der hellen Farbschemata werden dafür aufgehellt
  const accent = recapAccent(window.getComputedStyle ? getComputedStyle(document.documentElement).getPropertyValue('--accent') : '');
  const filename = `ironlog-recap-${session.date}.png`;
  // iPhone: Teilen-Menü (zuverlässig auch in der Home-Bildschirm-App). Android-App (WebView) und iPhone ohne Bild-Teilen:
  // das fertige Bild anzeigen – dort bewirkt ein Download nichts. Sonst wie bisher als PNG herunterladen.
  const canShare = Boolean(recapShareFile(new Blob(['x'], { type: 'image/png' }), filename));
  const inlineOnly = !canShare && (App.isIos || /;\s*wv\)/.test(navigator.userAgent));

  Sheets.open({
    title: 'Workout-Recap',
    subtitle: `${data.splitTitle} · ${data.dateLabel}`,
    className: 'layer--tall',
    body: html`
      <div class="recap-sheet">
        <div class="recap-styles" role="group" aria-label="Kartenstil" style="--seg-n:${RECAP_STYLES.length};--seg-i:0">
          ${RECAP_STYLES.map((st) => html`<button type="button" class="${cls('recap-style-btn', st.id === style && 'is-active')}" data-recap-style="${st.id}">${st.label}</button>`)}
        </div>
        <div class="recap-preview-wrap">
          <canvas class="recap-canvas" id="recap-canvas"></canvas>
        </div>
        <p class="recap-hint" role="status" hidden></p>
      </div>`,
    footer: html`<button type="button" class="btn btn--primary btn--lg btn--block" data-recap-export>${canShare
      ? html`${icon('share')}Recap teilen oder sichern`
      : inlineOnly ? html`${icon('image')}Recap als Bild anzeigen` : html`${icon('download')}Recap als PNG speichern`}</button>`,
    onMount(el) {
      const canvas = el.querySelector('#recap-canvas');
      const hint = el.querySelector('.recap-hint');
      let blob = null;                                  // fertiges Bild liegt bereit – Teilen muss direkt auf das Antippen folgen
      let shown = null;                                 // angezeigtes Bild (Gedrückt-halten-Weg)
      let busy = false;                                 // ein Export zur Zeit – ein Doppeltipp startet keinen zweiten
      const hideImage = () => { if (shown) { shown.remove(); shown = null; } canvas.hidden = false; hint.hidden = true; hint.textContent = ''; };
      const showImage = (png) => new Promise((res) => {
        const fr = new FileReader();
        fr.onload = () => {
          hideImage();
          const img = document.createElement('img');
          img.className = 'recap-canvas recap-img';
          img.alt = `Recap-Karte: ${data.splitTitle}`;
          img.src = String(fr.result);                  // data:-Adresse: lässt sich auf dem iPhone in die Fotos sichern
          canvas.hidden = true;
          canvas.after(img);
          shown = img;
          hint.textContent = App.isIos
            ? 'Bild gedrückt halten und „In Fotos sichern“ wählen.'
            : 'Diese App kann hier keine Bilder speichern – mach ein Bildschirmfoto der Karte oder öffne IRONLOG im Browser.';
          hint.hidden = false;
          res();
        };
        fr.onerror = () => res();
        fr.readAsDataURL(png);
      });
      const draw = () => {
        hideImage();
        renderRecapCanvas(canvas, data, { style, accent });
        blob = null;
        try { canvas.toBlob((b) => { blob = b; }, 'image/png'); } catch (_) { /* Export meldet den Fehler */ }
      };
      draw();
      el.addEventListener('click', async (e) => {
        const sb = e.target.closest('[data-recap-style]');
        if (sb) {
          style = sb.dataset.recapStyle;
          const idx = Math.max(0, RECAP_STYLES.findIndex((st) => st.id === style));
          const seg = el.querySelector('.recap-styles');
          if (seg) seg.style.setProperty('--seg-i', String(idx));
          el.querySelectorAll('[data-recap-style]').forEach((b) => b.classList.toggle('is-active', b.dataset.recapStyle === style));
          draw();
          haptic();
          return;
        }
        if (!e.target.closest('[data-recap-export]') || busy) return;
        busy = true;
        try {
          if (canShare || inlineOnly) {
            const png = blob || await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG-Erzeugung fehlgeschlagen'))), 'image/png'));
            if (inlineOnly) { await showImage(png); return; }
            try {
              await navigator.share({ files: [recapShareFile(png, filename)], title: 'IRONLOG Workout-Recap' });
              haptic('success');
              toast('Recap geteilt', { type: 'success' });
            } catch (err) {
              // Abbrechen im Teilen-Menü: nichts tun. Jeder andere Fehler (z. B. Safari lässt das Teilen nicht zu):
              // kein stiller Download, sondern das Bild zum Gedrückt-halten.
              if (!err || err.name !== 'AbortError') await showImage(png);
            }
            return;
          }
          await exportRecapPng(canvas, filename);
          haptic('success');
          toast('Recap-PNG heruntergeladen', { type: 'success' });
        } catch (_) {
          toast('Export nicht möglich', { type: 'warn' });
        } finally {
          busy = false;
        }
      });
    }
  });
}

/** Arbeitssätze der gespeicherten Fassung der geöffneten Einheit (Recap nur, wenn es etwas zu zeigen gibt). */
function savedWorkSets(d) {
  const sess = d && d.editingSessionId ? S.sessions.find((s) => s.id === d.editingSessionId) : null;
  return sess ? sessionSummary(sess).sets : 0;
}

Actions['open-recap'] = () => {
  const d = S.draft;
  const sess = d && d.editingSessionId ? S.sessions.find((s) => s.id === d.editingSessionId) : null;
  if (d && d.editDirty) { toast('Speichere zuerst deine Änderungen – der Recap zeigt die gespeicherte Einheit.', { type: 'warn' }); return; }
  if (sess) openRecapStudio(sess);
};

Actions['log-recap'] = (el) => {
  const sess = S.sessions.find((s) => s.id === el.dataset.id);
  if (sess) openRecapStudio(sess);
};

Actions['body-viz'] = (el) => {
  S.ui.body.viz = el.dataset.v === 'heatmap' ? 'heatmap' : 'figure';
  haptic();
  renderView('stats');
};

Actions['hm-select'] = (el) => {
  S.ui.body.hmMuscle = el.dataset.muscle || 'Brust';
  haptic();
  renderView('stats');
};

Actions['hm-range'] = (el) => {
  S.ui.body.hmRange = el.dataset.v === '4w' ? '4w' : 'week';
  haptic();
  renderView('stats');
};

function isFoldOpen(id) {
  return S.ui.folds.has(id);
}

Actions['fold-card'] = (el) => {
  const id = el.dataset.fold;
  if (!id) return;
  if (S.ui.folds.has(id)) S.ui.folds.delete(id);
  else S.ui.folds.add(id);
  haptic();
  renderView(S.ui.tab || 'stats');
};

Actions['wr-grp-toggle'] = (el) => {
  const id = el.dataset.grp;
  if (!id) return;
  if (S.ui.prog.grpClosed.has(id)) S.ui.prog.grpClosed.delete(id);
  else S.ui.prog.grpClosed.add(id);
  haptic();
  renderView('stats');
};

Actions['goto-heatmap'] = () => {
  S.ui.statsTab = 'body';
  S.ui.body.viz = 'heatmap';
  S.ui.folds.add('body-viz');
  haptic();
  renderView('stats');
  window.scrollTo(0, 0);
};

function openDailyEditor(existing, date, onChanged) {
  const fid = `daily-form-${++Sheets.seq}`;
  let schedule = existing ? existing.schedule : 'daily';
  let interval = existing ? existing.interval : 2;
  const weekdays = new Set(existing && existing.weekdays.length ? existing.weekdays : [1, 3, 5]);
  let startDate = existing ? existing.startDate : date;

  const existingNames = new Set(Nutri.dailies.map((d) => d.name.toLowerCase()));
  const suggestions = existing ? [] : DAILY_SUGGESTIONS.filter((s) => !existingNames.has(s.toLowerCase()));
  const draftItem = () => ({ id: existing ? existing.id : 'new', name: 'Haken', schedule, interval, weekdays: Array.from(weekdays).sort((a, b) => a - b), startDate });
  const previewText = () => {
    const dates = upcomingDailyDates(draftItem(), date, 3);
    if (!dates.length) return 'Bitte mindestens einen Wochentag wählen.';
    const labels = dates.map((d) => relativeDay(d) || fmtDate(d, 'day'));
    return html`<b>Nächste Termine:</b> ${labels.join(' · ')}`;
  };

  Sheets.open({
    title: existing ? 'Haken bearbeiten' : 'Neuer Daily-Haken',
    subtitle: 'Wird an fälligen Tagen freigegeben',
    body: html`
      <form class="form" id="${fid}" novalidate>
        <div class="field">
          <label class="field-label" for="${fid}-name">Bezeichnung</label>
          <input class="input" id="${fid}-name" name="name" type="text" maxlength="60" placeholder="z. B. Omega 3, Vitamin D, Creatine"
                 value="${existing ? existing.name : ''}" autocomplete="off" autocapitalize="sentences" enterkeyhint="done"
                 ${existing ? '' : raw('data-autofocus')}>
          ${suggestions.length ? html`
            <div class="chips" role="group" aria-label="Vorschläge">
              ${suggestions.map((s) => html`<button type="button" class="chip" data-daily-suggest="${s}"><span>${s}</span></button>`)}
            </div>` : ''}
        </div>

        <div class="field">
          <span class="field-label">Rhythmus</span>
          <div class="ndaily-sched" role="group" aria-label="Rhythmus wählen">
            <button type="button" class="${cls('ndaily-sched-btn', schedule === 'daily' && 'is-active')}" data-daily-sched="daily" aria-pressed="${schedule === 'daily' ? 'true' : 'false'}">Täglich</button>
            <button type="button" class="${cls('ndaily-sched-btn', schedule === 'interval' && 'is-active')}" data-daily-sched="interval" aria-pressed="${schedule === 'interval' ? 'true' : 'false'}">Alle X Tage</button>
            <button type="button" class="${cls('ndaily-sched-btn', schedule === 'weekdays' && 'is-active')}" data-daily-sched="weekdays" aria-pressed="${schedule === 'weekdays' ? 'true' : 'false'}">Wochentage</button>
          </div>
        </div>

        <div class="field" data-daily-interval ${schedule === 'interval' ? '' : raw('hidden')}>
          <label class="field-label" for="${fid}-interval">Abstand in Tagen</label>
          <div class="stepper">
            <button type="button" class="stepper-btn" data-daily-step="-1" aria-label="Abstand verringern">${icon('minus')}</button>
            <input class="stepper-input" id="${fid}-interval" name="interval" type="number" inputmode="numeric" min="2" max="30" value="${interval}">
            <button type="button" class="stepper-btn" data-daily-step="1" aria-label="Abstand erhöhen">${icon('plus')}</button>
          </div>
          <div class="chips" role="group" aria-label="Häufige Abstände">
            ${[2, 3, 7].map((n) => html`<button type="button" class="${cls('chip', interval === n && 'is-selected')}" data-daily-every="${n}" aria-pressed="${interval === n ? 'true' : 'false'}"><span>Alle ${n} Tage</span></button>`)}
          </div>
        </div>

        <div class="field" data-daily-weekdays ${schedule === 'weekdays' ? '' : raw('hidden')}>
          <span class="field-label">Wochentage</span>
          <div class="ndaily-wd-grid" role="group" aria-label="Wochentage wählen">
            ${WEEKDAYS_SHORT.map((lbl, idx) => {
              const wd = idx + 1;
              const on = weekdays.has(wd);
              return html`<button type="button" class="${cls('ndaily-wd', on && 'is-active')}" data-daily-wd="${wd}" aria-pressed="${on ? 'true' : 'false'}">${lbl}</button>`;
            })}
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="${fid}-start">Ab Datum</label>
          <input class="input" id="${fid}-start" name="startDate" type="date" value="${startDate}">
          <p class="field-hint">Ab diesem Tag läuft der Rhythmus automatisch weiter. Zwischentage bleiben bis zur Fälligkeit gesperrt.</p>
        </div>

        <div class="ndaily-preview" data-daily-preview>${previewText()}</div>
        <p class="form-error" role="alert" hidden></p>
      </form>`,
    footer: html`
      <div class="ndaily-foot">
        <button type="submit" form="${fid}" class="btn btn--primary btn--lg btn--block">${existing ? 'Speichern' : 'Haken anlegen'}</button>
        ${existing ? html`<button type="button" class="btn btn--danger-soft btn--lg btn--block" data-daily-delete>Haken löschen</button>` : ''}
      </div>`,
    onMount(el, handle) {
      const form = el.querySelector('form');
      const nameInput = el.querySelector('input[name="name"]');
      const intervalInput = el.querySelector('input[name="interval"]');
      const startInput = el.querySelector('input[name="startDate"]');
      const intervalBox = el.querySelector('[data-daily-interval]');
      const wdBox = el.querySelector('[data-daily-weekdays]');
      const previewEl = el.querySelector('[data-daily-preview]');
      const errEl = el.querySelector('.form-error');

      const syncUi = () => {
        el.querySelectorAll('[data-daily-sched]').forEach((b) => {
          const on = b.dataset.dailySched === schedule;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        if (intervalBox) intervalBox.hidden = schedule !== 'interval';
        if (wdBox) wdBox.hidden = schedule !== 'weekdays';
        if (intervalInput) intervalInput.value = String(interval);
        el.querySelectorAll('[data-daily-every]').forEach((b) => {
          const on = Number(b.dataset.dailyEvery) === interval;
          b.classList.toggle('is-selected', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        el.querySelectorAll('[data-daily-wd]').forEach((b) => {
          const on = weekdays.has(Number(b.dataset.dailyWd));
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        if (previewEl) patch(previewEl, previewText());
      };

      el.addEventListener('click', async (e) => {
        const sug = e.target.closest('[data-daily-suggest]');
        if (sug) {
          if (nameInput) nameInput.value = sug.dataset.dailySuggest;
          if (errEl) errEl.hidden = true;
          haptic();
          return;
        }
        const schedBtn = e.target.closest('[data-daily-sched]');
        if (schedBtn) {
          schedule = schedBtn.dataset.dailySched;
          haptic();
          syncUi();
          return;
        }
        const stepBtn = e.target.closest('[data-daily-step]');
        if (stepBtn) {
          interval = clamp(interval + Number(stepBtn.dataset.dailyStep || 0), 2, 30);
          haptic();
          syncUi();
          return;
        }
        const everyBtn = e.target.closest('[data-daily-every]');
        if (everyBtn) {
          interval = clamp(Number(everyBtn.dataset.dailyEvery || 2), 2, 30);
          haptic();
          syncUi();
          return;
        }
        const wdBtn = e.target.closest('[data-daily-wd]');
        if (wdBtn) {
          const wd = Number(wdBtn.dataset.dailyWd);
          if (weekdays.has(wd)) {
            if (weekdays.size === 1) {
              toast('Mindestens einen Wochentag ausgewählt lassen.');
              return;
            }
            weekdays.delete(wd);
          } else {
            weekdays.add(wd);
          }
          haptic();
          syncUi();
          return;
        }
        if (e.target.closest('[data-daily-delete]') && existing) {
          const ok = await confirmDialog({
            title: `${existing.name} löschen?`,
            message: 'Der Daily-Haken und seine bisherigen Abhak-Tage werden entfernt.',
            confirmLabel: 'Löschen',
            cancelLabel: 'Abbrechen',
            danger: true,
            iconName: 'trash'
          });
          if (!ok) return;
          Nutri.deleteDaily(existing.id);
          haptic();
          handle.close();
          if (onChanged) onChanged();
          renderView('nutrition');
          toast(`${existing.name} gelöscht`);
        }
      });

      if (intervalInput) {
        intervalInput.addEventListener('input', () => {
          const v = Math.round(Number(intervalInput.value));
          if (Number.isFinite(v) && v >= 2 && v <= 30) {
            interval = v;
            if (previewEl) patch(previewEl, previewText());
          }
        });
      }
      if (startInput) {
        startInput.addEventListener('change', () => {
          if (isValidIso(startInput.value)) {
            startDate = startInput.value;
            if (previewEl) patch(previewEl, previewText());
          }
        });
      }

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = String(nameInput ? nameInput.value : '').trim().slice(0, 60);
        if (!name) {
          if (errEl) { errEl.textContent = 'Bitte einen Namen eingeben.'; errEl.hidden = false; }
          if (nameInput) nameInput.focus();
          return;
        }
        const pickedStart = startInput && isValidIso(startInput.value) ? startInput.value : startDate;
        const rawInterval = intervalInput ? Math.round(Number(intervalInput.value)) : interval;
        const cleanInterval = clamp(Number.isFinite(rawInterval) ? rawInterval : interval, 2, 30);
        Nutri.saveDaily({
          id: existing ? existing.id : uid('dl'),
          name,
          schedule,
          interval: cleanInterval,
          weekdays: Array.from(weekdays).sort((a, b) => a - b),
          startDate: pickedStart,
          createdAt: existing ? existing.createdAt : Date.now()
        });
        haptic('success');
        handle.close();
        if (onChanged) onChanged();
        renderView('nutrition');
        toast(existing ? `${name} aktualisiert` : `${name} angelegt`, { type: 'success' });
      });
    }
  });
}

Actions['nutri-dailies'] = () => {
  const date = nutriDate();
  const dayLabel = relativeDay(date) || fmtDate(date, 'day');
  const subtitleFor = () => {
    const stat = Nutri.dailyStatusOn(date);
    if (!Nutri.dailies.length) return 'Eigene Routinen & Supplements verwalten';
    if (!stat.dueCount) return `${dayLabel} · nichts fällig`;
    return `${dayLabel} · ${stat.doneCount} von ${stat.dueCount} erledigt`;
  };

  const renderDailyBody = () => {
    const stat = Nutri.dailyStatusOn(date);
    if (!Nutri.dailies.length) {
      return html`<div class="card">${emptyState({
        iconName: 'check-circle',
        title: 'Noch keine Daily-Haken',
        text: 'Lege z. B. Creatine, Omega 3 oder Vitamin D mit deinem eigenen Rhythmus an.'
      })}</div>`;
    }
    return html`
      <div class="ndaily-list">
        ${stat.due.length ? stat.due.map((item) => {
          const done = Nutri.isDailyDone(item.id, date);
          return html`
            <div class="${cls('ndaily-row', done && 'is-done')}" data-key="${item.id}">
              <button type="button" class="ndaily-main" data-daily-toggle="${item.id}" aria-pressed="${done ? 'true' : 'false'}"
                      aria-label="${item.name} für ${dayLabel}: ${done ? 'erledigt' : 'noch offen'}">
                <span class="ndaily-check" aria-hidden="true">${done ? icon('check') : ''}</span>
                <span class="ndaily-text">
                  <span class="ndaily-title">${item.name}</span>
                  <span class="ndaily-sub">${dailyScheduleLabel(item)} · ${done ? 'Erledigt' : 'Offen'}</span>
                </span>
              </button>
              <button type="button" class="icon-btn ndaily-edit" data-daily-edit="${item.id}" aria-label="${item.name} bearbeiten">${icon('pencil')}</button>
            </div>`;
        }) : html`<p class="ndaily-empty-due">Für ${dayLabel.toLowerCase() === 'heute' ? 'heute' : dayLabel} ist kein Haken fällig.</p>`}

        ${stat.locked.length ? html`
          <p class="overline ndaily-sec-label">${date === todayIso() ? 'Heute nicht fällig' : 'An diesem Tag nicht fällig'}</p>
          ${stat.locked.map((item) => {
            const next = nextDailyDue(item, date);
            const nextRel = next ? relativeDay(next) : null;
            const dueHint = date < item.startDate
              ? `Startet am ${fmtDate(item.startDate, 'day')}`
              : (next ? `Wieder: ${nextRel || fmtDate(next, 'day')}` : 'Pausiert');
            return html`
              <div class="ndaily-row is-locked" data-key="${item.id}">
                <button type="button" class="ndaily-main" disabled aria-label="${item.name}: ${dueHint}, an diesem Tag gesperrt">
                  <span class="ndaily-check is-locked" aria-hidden="true">${icon('calendar')}</span>
                  <span class="ndaily-text">
                    <span class="ndaily-title">${item.name}</span>
                    <span class="ndaily-sub">${dailyScheduleLabel(item)} · ${dueHint}</span>
                  </span>
                </button>
                <button type="button" class="icon-btn ndaily-edit" data-daily-edit="${item.id}" aria-label="${item.name} bearbeiten">${icon('pencil')}</button>
              </div>`;
          })}` : ''}
      </div>`;
  };

  Sheets.open({
    title: 'Daily',
    subtitle: subtitleFor(),
    className: 'layer--tall',
    body: renderDailyBody(),
    footer: html`<button type="button" class="btn btn--primary btn--lg btn--block" data-daily-add>${icon('plus')}Neuen Haken anlegen</button>`,
    onMount(el) {
      const refresh = () => {
        const b = el.querySelector('.panel-body');
        if (b) patch(b, renderDailyBody());
        const sub = el.querySelector('.panel-sub');
        if (sub) sub.textContent = subtitleFor();
      };
      el.addEventListener('click', (e) => {
        const toggleBtn = e.target.closest('[data-daily-toggle]');
        if (toggleBtn && !toggleBtn.disabled) {
          Nutri.toggleDaily(toggleBtn.dataset.dailyToggle, date);
          haptic();
          renderView('nutrition');
          refresh();
          return;
        }
        if (e.target.closest('[data-daily-add]')) {
          openDailyEditor(null, date, refresh);
          return;
        }
        const editBtn = e.target.closest('[data-daily-edit]');
        if (editBtn) {
          const item = Nutri.dailyItem(editBtn.dataset.dailyEdit);
          if (item) openDailyEditor(item, date, refresh);
        }
      });
    }
  });
};

/* ---------- Was ist neu (Changelog) --------------------------------------------------------- */
Actions['changelog'] = () => {
  Sheets.open({
    title: 'Was ist neu?',
    subtitle: `Du nutzt Version ${APP_VERSION}`,
    className: 'layer--tall',
    body: html`
      <div class="clog">
        ${CHANGELOG.map((c) => html`
          <section class="clog-item">
            <h3 class="clog-v num">${c.v}<small>${fmtDate(c.date, 'numeric')}</small></h3>
            <ul>${c.items.map((t) => html`<li>${t}</li>`)}</ul>
          </section>`)}
      </div>`
  });
};

// Kleiner Diagnose-Zugang für die Browser-Konsole (nur lesend gedacht)
window.IRONLOG = { version: APP_VERSION, build: APP_BUILD, get state() { return S; }, get storageMode() { return Storage.mode; } };

// Test-Zugang für tests/run.mjs: nur wenn die Testumgebung ihn VOR dem Laden anfordert – die App startet dann nicht.
if (window.__IRONLOG_TEST__ && typeof window.__IRONLOG_TEST__ === 'object') {
  Object.assign(window.__IRONLOG_TEST__, {
    S, Idx, Nutri, MAX_TIMER_SEC, BACKUP_VERSION, APP_BUILD,
    todayIso, addDays, isValidIso, parseNum,
    normSet, normEntry, normSession, normSplit, normDraft, splitWeekdays, weekdaysInName, isWorkoutSession,
    effectiveReps, calcE1RM, calcSetVolume, lastPerformance,
    capForgottenTimer, draftElapsedSec, fmtTimer,
    buildBackupPayload, parseBackup,
    normFood, normNutriEntry, normGoal, normGoalList, isTrainingDay, entryValues, sumEntries, valuesFor,
    maxAmountForKcal, netAnalysisCalc,
    normWeight, normWeightList, weightOn, weightStats, estimateTdee, proteinPerKg, linSlope,
    prevBodyValue, checkinDeltas, latestBodyValues, mergeCheckins, BODY_KEYS,
    weightTrendSeries, sessionEnergy, eatByDate, ENERGY, parseKcal, planDayDisplay, nutriAfter, goalGap, normNetDraft, normBodyProfile, bodyFigureModel, bodyFigureGeometry, bodyFigureZones, FIGURE_CLASSES, smoothPath, navyBodyFat, rfmBodyFat, hybridBodyFat, bodyAnchor, waistSteady,
    parseCsv, importDateTime, parseNutritionImport, mergeNutritionImport, parseJsonLenient,
    CHANGELOG, THEMES, themeById, WG, normWeightGoals, withWeightTarget, weightGoalStatus, linFit, weightTrend, hallDays, weightForecast, fmtForecastSpan, fmtApproxDate, forecastHint,
    finishDraft, calendarMonth, upsertSession,
    html, raw, esc, sessionSummary, searchFoods, numToInput, fmtNum, RECIPE_MAX_GRAMS, normPortion,
    normMealTemplate, normTemplateList, templateTotals, normCreatineList,
    DAILY_CREATINE_ID, defaultDailies, normDailyItem, normDailyList, normDailyLog, isDailyDue, nextDailyDue, upcomingDailyDates, dailyScheduleLabel, calcMealStreak, applyBackup,
    detectSetPR, computeMuscleHeatmap, hasSidedMeasures, draftSiblingSets, draftPrScope, prChipLabel, factoryReset, savedWorkSets,
    fmtSetShort, offToPrefill, computeWeekReview, listAvailableWeeks,
    normExercise, normMachine, DEFAULT_BW_PCT, DEFAULT_BW_CLOTHING_KG, BW_BELT_KG,
    readBwFields, resolveBwConfig, calcBodyweightBase, calcBodyweightTotal, entryBwState,
    createExercise, updateExercise, createMachine, updateMachine, completeSet, draftFromSession, cleanDraftSet,
    weeklyVolume, sessionPRs, effectiveDraftSet, progressionGroups
  });
} else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
