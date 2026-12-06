/*
 * store.js — a tiny transactional document store.
 *
 * Data lives in named collections (arrays of records). Every change made inside
 * store.tx(fn) is journaled; if fn throws, all changes are undone (atomicity),
 * otherwise they are written to storage in one step. A revision counter in a
 * separate key lets several browser tabs (student tab + office tab) notice each
 * other's writes and reload before they start a transaction.
 *
 * Rule for callers: never mutate a record object directly; use update().
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  const { AppError } = TF.util;

  class LocalStorageAdapter {
    read(k) { return globalThis.localStorage.getItem(k); }
    write(k, v) { globalThis.localStorage.setItem(k, v); }
    remove(k) { globalThis.localStorage.removeItem(k); }
  }

  class MemoryAdapter {
    constructor() { this.m = new Map(); }
    read(k) { return this.m.has(k) ? this.m.get(k) : null; }
    write(k, v) { this.m.set(k, String(v)); }
    remove(k) { this.m.delete(k); }
  }

  class Store {
    /**
     * @param {{adapter?: object, key: string, persist?: boolean}} opts
     *   persist=false keeps everything in memory (used by tests and the load test).
     */
    constructor(opts) {
      this.adapter = opts.adapter || null;
      this.key = opts.key;
      this.persist = opts.persist !== false && !!this.adapter;
      this.journal = null;
      this.listeners = [];
      this.load();
    }

    load() {
      this.data = { _seq: {}, meta: null };
      this.rev = 0;
      if (!this.persist) return;
      const raw = this.adapter.read(this.key);
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        this.data = parsed.data || this.data;
        if (!this.data._seq) this.data._seq = {};
        this.rev = parsed.rev || 0;
      } catch (e) {
        console.warn('Stored data for ' + this.key + ' is unreadable; starting fresh.', e);
      }
    }

    /** Reload if another tab committed since we last read. Returns true if reloaded. */
    refreshIfStale() {
      if (!this.persist || this.journal) return false;
      const r = Number(this.adapter.read(this.key + '.rev') || 0);
      if (r !== this.rev) { this.load(); return true; }
      return false;
    }

    isEmpty() { return !this.data.meta; }

    coll(name) {
      if (!this.data[name]) this.data[name] = [];
      return this.data[name];
    }
    all(name) { return this.coll(name); }
    get(name, id) { return this.coll(name).find((r) => r.id === id) || null; }
    find(name, pred) { return this.coll(name).find(pred) || null; }
    filter(name, pred) { return this.coll(name).filter(pred); }

    insert(name, rec) {
      const c = this.coll(name);
      if (!rec.id) rec.id = TF.util.uid(name.slice(0, 3));
      if (c.some((r) => r.id === rec.id)) throw new AppError('DUPLICATE_ID', 'Duplicate id ' + rec.id + ' in ' + name);
      c.push(rec);
      this._record(() => { const i = c.indexOf(rec); if (i >= 0) c.splice(i, 1); });
      return rec;
    }

    update(name, id, patch) {
      const r = this.get(name, id);
      if (!r) throw new AppError('NOT_FOUND', name + ' ' + id + ' not found');
      const before = Object.assign({}, r);
      Object.assign(r, patch);
      this._record(() => {
        Object.keys(r).forEach((k) => delete r[k]);
        Object.assign(r, before);
      });
      return r;
    }

    remove(name, id) {
      const c = this.coll(name);
      const i = c.findIndex((r) => r.id === id);
      if (i < 0) return false;
      const [rec] = c.splice(i, 1);
      this._record(() => c.splice(Math.min(i, c.length), 0, rec));
      return true;
    }

    setMeta(patch) {
      const before = this.data.meta ? Object.assign({}, this.data.meta) : null;
      this.data.meta = Object.assign({}, this.data.meta || {}, patch);
      this._record(() => { this.data.meta = before; });
      return this.data.meta;
    }

    /** Next value of a named counter (receipt numbers etc.). Rolled back with the tx. */
    seq(name) {
      const prev = this.data._seq[name] || 0;
      this.data._seq[name] = prev + 1;
      this._record(() => { this.data._seq[name] = prev; });
      return prev + 1;
    }

    _record(undo) {
      if (this.journal) this.journal.push(undo);
      else this._commit(); // change outside a tx: save immediately
    }

    /** Run fn atomically. Nested calls join the outer transaction. */
    tx(fn) {
      if (this.journal) return fn();
      this.refreshIfStale();
      this.journal = [];
      try {
        const result = fn();
        if (result && typeof result.then === 'function') {
          throw new AppError('ASYNC_TX', 'Transactions must be synchronous');
        }
        if (this.journal.length) this._commit();
        this.journal = null;
        return result;
      } catch (e) {
        const j = this.journal || [];
        this.journal = null;
        for (let i = j.length - 1; i >= 0; i--) j[i]();
        throw e;
      }
    }

    _commit() {
      this.rev++;
      if (this.persist) {
        try {
          this.adapter.write(this.key, JSON.stringify({ rev: this.rev, data: this.data }));
          this.adapter.write(this.key + '.rev', String(this.rev));
        } catch (e) {
          this.rev--;
          throw new AppError('STORAGE_FAILED', 'Could not save data (browser storage full or blocked).');
        }
      }
      this.listeners.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
    }

    onChange(f) { this.listeners.push(f); }

    /** Replace all data at once (restore from backup). Saved immediately. */
    replaceAll(data) {
      if (this.journal) throw new AppError('IN_TX', 'Cannot restore inside a transaction');
      const before = this.data;
      this.data = JSON.parse(JSON.stringify(data));
      if (!this.data._seq) this.data._seq = {};
      try { this._commit(); } catch (e) { this.data = before; throw e; }
    }

    wipe() {
      if (this.persist) { this.adapter.remove(this.key); this.adapter.remove(this.key + '.rev'); }
      this.load();
    }
  }

  /** Real clock with an optional persisted offset, so a demo can "jump" in time. */
  class SimClock {
    constructor(adapter, key) {
      this.adapter = adapter || null;
      this.key = key || 'tfps.clockOffset';
      this.offset = 0;
      this.reload();
    }
    reload() { this.offset = this.adapter ? Number(this.adapter.read(this.key) || 0) : 0; }
    now() { return Date.now() + this.offset; }
    setOffset(ms) {
      this.offset = Math.round(ms);
      if (this.adapter) this.adapter.write(this.key, String(this.offset));
    }
    set(ts) { this.setOffset(ts - Date.now()); }
    advance(ms) { this.setOffset(this.offset + ms); }
    reset() { this.setOffset(0); }
    isShifted() { return Math.abs(this.offset) > 1000; }
  }

  /** Fully manual clock for automated tests. */
  class ManualClock {
    constructor(t) { this.t = t; }
    now() { return this.t; }
    set(t) { this.t = t; }
    advance(ms) { this.t += ms; }
    isShifted() { return false; }
  }

  TF.LocalStorageAdapter = LocalStorageAdapter;
  TF.MemoryAdapter = MemoryAdapter;
  TF.Store = Store;
  TF.SimClock = SimClock;
  TF.ManualClock = ManualClock;
})();
