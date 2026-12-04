// store.js - environment-agnostic state container.
//
// The Store holds deals, per-deal ledger balances and the event log in
// memory. In a browser it also persists a snapshot to localStorage when
// localStorage is available; in plain Node there is no localStorage and
// the store simply stays in memory, which is what the tests use.
//
// Every storage access is wrapped in try/catch: a full, blocked or
// missing localStorage must never break the app.

import { EventLog } from './events.js';

const DEFAULT_KEY = 'escrowpilot-store-v1';

function storageAvailable() {
  try {
    if (typeof globalThis === 'undefined') return null;
    const s = globalThis.localStorage;
    if (!s || typeof s.getItem !== 'function' || typeof s.setItem !== 'function') {
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export class Store {
  constructor(options) {
    const opts = options || {};
    this.storageKey = opts.storageKey || DEFAULT_KEY;
    this.deals = new Map();
    this.balances = {};
    this.events = new EventLog();
    this._dealSeq = 0;
    if (opts.autoload !== false) this.load();
  }

  // Allocate a fresh deal id like "deal-1", "deal-2", ...
  nextDealId() {
    this._dealSeq += 1;
    return `deal-${this._dealSeq}`;
  }

  addDeal(deal) {
    if (!deal || !deal.id) throw new Error('addDeal: deal needs an id');
    this.deals.set(deal.id, deal);
    const n = Number(String(deal.id).replace('deal-', ''));
    if (Number.isFinite(n) && n > this._dealSeq) this._dealSeq = n;
    this.save();
    return deal;
  }

  getDeal(dealId) {
    return this.deals.get(dealId) || null;
  }

  listDeals() {
    return [...this.deals.values()];
  }

  removeAllDeals() {
    this.deals.clear();
    this.balances = {};
    this.save();
  }

  setBalances(dealId, balances) {
    this.balances[dealId] = { ...balances };
    this.save();
  }

  getBalances(dealId) {
    const b = this.balances[dealId];
    return b ? { ...b } : null;
  }

  // Persist a snapshot. Silent no-op when storage is unavailable.
  save() {
    const storage = storageAvailable();
    if (!storage) return false;
    try {
      const snapshot = {
        deals: [...this.deals.values()],
        balances: this.balances,
        events: this.events.toJSON(),
        dealSeq: this._dealSeq,
      };
      storage.setItem(this.storageKey, JSON.stringify(snapshot));
      return true;
    } catch {
      return false;
    }
  }

  // Load a snapshot if one exists. Silent no-op otherwise.
  load() {
    const storage = storageAvailable();
    if (!storage) return false;
    try {
      const raw = storage.getItem(this.storageKey);
      if (!raw) return false;
      const snapshot = JSON.parse(raw);
      this.deals = new Map();
      for (const deal of snapshot.deals || []) {
        if (deal && deal.id) this.deals.set(deal.id, deal);
      }
      this.balances = snapshot.balances || {};
      this.events = new EventLog(snapshot.events || []);
      this._dealSeq = snapshot.dealSeq || this.deals.size;
      return true;
    } catch {
      return false;
    }
  }

  clearPersisted() {
    const storage = storageAvailable();
    if (!storage) return false;
    try {
      storage.removeItem(this.storageKey);
      return true;
    } catch {
      return false;
    }
  }
}
