/* ==========================================================================
   02 · SPEICHER
   IndexedDB mit denselben Namen, Stores und Schlüsseln wie bisher
   (Datenbank „GymProgressDB“, Version 1). Bestehende Daten werden 1:1
   weiterverwendet – ohne Migration oder Datenverlust.
   ========================================================================== */

import { clone } from './utils.js';

export const Storage = {
  DB_NAME: 'GymProgressDB',
  DB_VERSION: 1,
  STORES: ['exercises', 'machines', 'splits', 'sessions', 'meta'],
  IDB_MARKER: 'ironlog_idb_ok',

  db: null,
  mode: 'memory', // 'idb' | 'ls' | 'memory'
  mem: new Map(),
  onWriteError: null,

  REV_KEY: 'ironlog_rev',
  rev: null,
  stale: false,
  revBroken: false,

  _stamp() {
    if (this.mode === 'memory') return;
    try {
      if (this.revBroken) return;
      if (localStorage.getItem(this.REV_KEY) !== this.rev) this.stale = true;
      const v = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
      localStorage.setItem(this.REV_KEY, v);
      if (localStorage.getItem(this.REV_KEY) !== v) { this.revBroken = true; this.stale = false; return; }
      this.rev = v;
    } catch (_) { this.revBroken = true; this.stale = false; }
  },

  syncRev() {
    try { this.rev = localStorage.getItem(this.REV_KEY); } catch (_) { this.rev = null; }
    this.stale = false;
  },

  changedElsewhere() {
    if (this.revBroken) return false;
    if (this.stale) return true;
    try {
      const v = localStorage.getItem(this.REV_KEY);
      return v !== null && v !== this.rev;
    } catch (_) { return false; }
  },

  async init() {
    let hadIdbBefore = false;
    try { hadIdbBefore = localStorage.getItem(this.IDB_MARKER) === '1'; } catch (_) { /* egal */ }

    let lastErr = null;
    for (let attempt = 0; attempt < 2 && !this.db; attempt++) {
      try { this.db = await this._open(); } catch (e) { lastErr = e; }
    }
    if (this.db) {
      this.mode = 'idb';
      try { localStorage.setItem(this.IDB_MARKER, '1'); } catch (_) { /* egal */ }
      return;
    }
    if (hadIdbBefore) {
      const err = new Error('Die lokale Datenbank ist gerade nicht erreichbar.');
      err.cause = lastErr;
      err.code = 'IDB_UNAVAILABLE';
      throw err;
    }
    try {
      localStorage.setItem('ironlog__probe', '1');
      localStorage.removeItem('ironlog__probe');
      this.mode = 'ls';
    } catch (_) {
      this.mode = 'memory';
    }
  },

  _open() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window) || !window.indexedDB) { reject(new Error('IndexedDB fehlt')); return; }
      let req;
      try { req = indexedDB.open(this.DB_NAME, this.DB_VERSION); } catch (e) { reject(e); return; }
      const timer = setTimeout(() => reject(new Error('IndexedDB antwortet nicht')), 5000);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('exercises')) db.createObjectStore('exercises', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('machines')) db.createObjectStore('machines', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('splits')) db.createObjectStore('splits', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        const db = req.result;
        db.onversionchange = () => { try { db.close(); } catch (_) { /* egal */ } if (Storage.db === db) Storage.db = null; };
        db.onclose = () => { if (Storage.db === db) Storage.db = null; };
        resolve(db);
      };
      req.onerror = () => { clearTimeout(timer); reject(req.error || new Error('IndexedDB-Fehler')); };
    });
  },

  async _tx(stores, mode, work) {
    const run = () => new Promise((resolve, reject) => {
      let tx;
      try { tx = this.db.transaction(stores, mode); } catch (e) { reject(e); return; }
      let out;
      tx.oncomplete = () => resolve(out && typeof out === 'object' && 'result' in out ? out.result : out);
      tx.onerror = () => reject(tx.error || new Error('Transaktion fehlgeschlagen'));
      tx.onabort = () => reject(tx.error || new Error('Transaktion abgebrochen'));
      try { out = work(tx); } catch (e) { try { tx.abort(); } catch (_) { /* egal */ } reject(e); }
    });
    const done = (value) => { if (mode === 'readwrite') this._stamp(); return value; };
    try {
      if (!this.db) this.db = await this._open();
      return done(await run());
    } catch (e) {
      const name = e && e.name;
      if (name === 'InvalidStateError' || name === 'UnknownError' || name === 'TransactionInactiveError' || !this.db) {
        try { if (this.db) this.db.close(); } catch (_) { /* egal */ }
        this.db = await this._open();
        return done(await run());
      }
      throw e;
    }
  },

  _lsGet(key) {
    if (this.mode === 'memory') return this.mem.has(key) ? this.mem.get(key) : null;
    const rawVal = localStorage.getItem(key);
    if (rawVal === null) return null;
    try { return JSON.parse(rawVal); } catch (_) { return null; }
  },

  /**
   * Liste zum Ändern lesen (Ersatzspeicher). Ein vorhandener, aber unlesbarer Eintrag wird nicht als leere Liste
   * behandelt – sonst würde das Zurückschreiben alle Einträge überschreiben. Der Fehler kommt über Storage.bg an.
   */
  _lsGetListForWrite(key) {
    if (this.mode === 'memory') return this._lsGet(key) || [];
    const rawVal = localStorage.getItem(key);
    if (rawVal === null) return [];
    let list;
    try { list = JSON.parse(rawVal); } catch (_) { list = undefined; }
    if (list === null) return [];
    if (!Array.isArray(list)) {
      throw new Error(`Ersatzspeicher „${key}“ ist beschädigt und wurde nicht überschrieben.`);
    }
    return list;
  },

  _lsSet(key, value) {
    if (this.mode === 'memory') { this.mem.set(key, clone(value)); return; }
    localStorage.setItem(key, JSON.stringify(value));
    this._stamp();
  },

  async getAll(storeName) {
    if (this.mode !== 'idb') return this._lsGet(`ironlog_${storeName}`) || [];
    const res = await this._tx(storeName, 'readonly', (tx) => tx.objectStore(storeName).getAll());
    return res || [];
  },

  async putOne(storeName, item) {
    if (this.mode !== 'idb') {
      const list = this._lsGetListForWrite(`ironlog_${storeName}`);
      const idx = list.findIndex((x) => x.id === item.id);
      if (idx >= 0) list[idx] = item; else list.push(item);
      this._lsSet(`ironlog_${storeName}`, list);
      return;
    }
    await this._tx(storeName, 'readwrite', (tx) => { tx.objectStore(storeName).put(item); });
  },

  async putMany(storeName, items) {
    if (!items.length) return;
    if (this.mode !== 'idb') {
      const list = this._lsGetListForWrite(`ironlog_${storeName}`);
      for (const item of items) {
        const idx = list.findIndex((x) => x.id === item.id);
        if (idx >= 0) list[idx] = item; else list.push(item);
      }
      this._lsSet(`ironlog_${storeName}`, list);
      return;
    }
    await this._tx(storeName, 'readwrite', (tx) => {
      const store = tx.objectStore(storeName);
      for (const item of items) store.put(item);
    });
  },

  async deleteOne(storeName, id) {
    if (this.mode !== 'idb') {
      const list = this._lsGetListForWrite(`ironlog_${storeName}`);
      this._lsSet(`ironlog_${storeName}`, list.filter((x) => x.id !== id));
      return;
    }
    await this._tx(storeName, 'readwrite', (tx) => { tx.objectStore(storeName).delete(id); });
  },

  async deleteMany(storeName, ids) {
    if (!ids.length) return;
    if (this.mode !== 'idb') {
      const drop = new Set(ids);
      const list = this._lsGetListForWrite(`ironlog_${storeName}`);
      this._lsSet(`ironlog_${storeName}`, list.filter((x) => !drop.has(x.id)));
      return;
    }
    await this._tx(storeName, 'readwrite', (tx) => {
      const store = tx.objectStore(storeName);
      for (const id of ids) store.delete(id);
    });
  },

  async putAll(storeName, items) {
    if (this.mode !== 'idb') { this._lsSet(`ironlog_${storeName}`, items); return; }
    await this._tx(storeName, 'readwrite', (tx) => {
      const store = tx.objectStore(storeName);
      store.clear();
      for (const item of items) store.put(item);
    });
  },

  async replaceStores(map, meta = null) {
    const names = Object.keys(map);
    const metaEntries = meta ? Object.entries(meta) : [];
    if (this.mode !== 'idb') {
      for (const n of names) this._lsSet(`ironlog_${n}`, map[n]);
      for (const [key, value] of metaEntries) this._lsSet(`ironlog_meta_${key}`, value);
      return;
    }
    await this._tx(metaEntries.length ? [...names, 'meta'] : names, 'readwrite', (tx) => {
      for (const n of names) {
        const store = tx.objectStore(n);
        store.clear();
        for (const item of map[n]) store.put(item);
      }
      if (metaEntries.length) {
        const ms = tx.objectStore('meta');
        for (const [key, value] of metaEntries) ms.put({ key, value });
      }
    });
  },

  async saveActiveDraft(activeDraft) {
    if (this.mode !== 'idb') { this._lsSet('ironlog_meta_activeDraft', activeDraft); return; }
    await this._tx('meta', 'readwrite', (tx) => {
      tx.objectStore('meta').put({ key: 'activeDraft', value: activeDraft });
      if (typeof tx.commit === 'function') tx.commit();
    });
  },

  async mergeDrafts(changes) {
    if (!Object.keys(changes).length) return;
    const apply = (stored) => {
      const map = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
      for (const [k, v] of Object.entries(changes)) {
        if (v === null) delete map[k]; else map[k] = v;
      }
      return map;
    };
    if (this.mode !== 'idb') { this._lsSet('ironlog_meta_draftsMap', apply(this._lsGet('ironlog_meta_draftsMap'))); return; }
    await this._tx('meta', 'readwrite', (tx) => {
      const store = tx.objectStore('meta');
      const req = store.get('draftsMap');
      req.onsuccess = () => { store.put({ key: 'draftsMap', value: apply(req.result ? req.result.value : null) }); };
    });
  },

  async saveDrafts(changes, activeDraft) {
    const done = await Promise.allSettled([this.saveActiveDraft(activeDraft), this.mergeDrafts(changes)]);
    const failed = done.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  },

  async getMeta(key) {
    if (this.mode !== 'idb') return this._lsGet(`ironlog_meta_${key}`);
    const rec = await this._tx('meta', 'readonly', (tx) => tx.objectStore('meta').get(key));
    return rec ? rec.value : null;
  },

  async updateMeta(key, fn) {
    if (this.mode !== 'idb') {
      const next = fn(this._lsGet(`ironlog_meta_${key}`));
      this._lsSet(`ironlog_meta_${key}`, next);
      return next;
    }
    let next;
    await this._tx('meta', 'readwrite', (tx) => {
      const store = tx.objectStore('meta');
      const req = store.get(key);
      req.onsuccess = () => {
        next = fn(req.result ? req.result.value : null);
        store.put({ key, value: next });
      };
    });
    return next;
  },

  async setMeta(key, value) {
    if (this.mode !== 'idb') { this._lsSet(`ironlog_meta_${key}`, value); return; }
    await this._tx('meta', 'readwrite', (tx) => { tx.objectStore('meta').put({ key, value }); });
  },

  bg(promise) {
    return Promise.resolve(promise).catch((err) => {
      console.error('[IRONLOG] Speichern fehlgeschlagen:', err);
      if (typeof this.onWriteError === 'function') this.onWriteError(err);
    });
  }
};
