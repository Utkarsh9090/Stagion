import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STORE_PATH = path.resolve(__dirname, '../../data/stagescope-store.json');

const DEFAULT_PAPER_CASH = 1000000;

const EMPTY_PAPER = {
  startingCash: DEFAULT_PAPER_CASH,
  cashBalance: DEFAULT_PAPER_CASH,
  realizedPnl: 0,
  positions: [],
  orders: []
};

const EMPTY_STORE = {
  watchlists: [],
  tradePlans: [],
  alerts: [],
  stageHistory: {},
  paper: EMPTY_PAPER
};

export class JsonStore {
  constructor(filePath = DEFAULT_STORE_PATH) {
    this.filePath = filePath;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const paper = parsed.paper && typeof parsed.paper === 'object'
          ? {
              startingCash: Number(parsed.paper.startingCash) || DEFAULT_PAPER_CASH,
              cashBalance: Number.isFinite(Number(parsed.paper.cashBalance)) ? Number(parsed.paper.cashBalance) : DEFAULT_PAPER_CASH,
              realizedPnl: Number(parsed.paper.realizedPnl) || 0,
              positions: Array.isArray(parsed.paper.positions) ? parsed.paper.positions : [],
              orders: Array.isArray(parsed.paper.orders) ? parsed.paper.orders : []
            }
          : structuredClone(EMPTY_PAPER);

        return {
          watchlists: Array.isArray(parsed.watchlists) ? parsed.watchlists : [],
          tradePlans: Array.isArray(parsed.tradePlans) ? parsed.tradePlans : [],
          alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
          stageHistory: parsed.stageHistory && typeof parsed.stageHistory === 'object' ? parsed.stageHistory : {},
          paper
        };
      }
    } catch {
      // fall through to empty store
    }
    return structuredClone(EMPTY_STORE);
  }

  _save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }

  // Watchlists
  getWatchlists() {
    return this.data.watchlists;
  }

  addToWatchlist({ symbol, note = '' }) {
    const cleanSymbol = String(symbol || '').trim().toUpperCase();
    if (!cleanSymbol) throw new Error('Symbol is required');
    const existing = this.data.watchlists.find((w) => w.symbol === cleanSymbol);
    if (existing) return existing;
    const item = {
      id: crypto.randomUUID(),
      symbol: cleanSymbol,
      note: String(note || '').slice(0, 300),
      addedAt: new Date().toISOString()
    };
    this.data.watchlists.unshift(item);
    this._save();
    return item;
  }

  removeFromWatchlist(symbol) {
    const cleanSymbol = String(symbol || '').trim().toUpperCase();
    const before = this.data.watchlists.length;
    this.data.watchlists = this.data.watchlists.filter((w) => w.symbol !== cleanSymbol);
    if (this.data.watchlists.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  // Trade Plans (research-only journal)
  getTradePlans() {
    return this.data.tradePlans;
  }

  saveTradePlan(plan) {
    const record = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      ...plan
    };
    this.data.tradePlans.unshift(record);
    this._save();
    return record;
  }

  deleteTradePlan(id) {
    const before = this.data.tradePlans.length;
    this.data.tradePlans = this.data.tradePlans.filter((p) => p.id !== id);
    if (this.data.tradePlans.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  // Alerts
  getAlerts() {
    return this.data.alerts;
  }

  _addAlertNoSave({ symbol, type, message, stage = null, asOfTimestamp = null }) {
    const dedupeKey = `${symbol}:${type}:${stage || ''}:${asOfTimestamp || ''}`;
    const exists = this.data.alerts.find((a) => a.dedupeKey === dedupeKey);
    if (exists) return { alert: exists, changed: false };
    const alert = {
      id: crypto.randomUUID(),
      dedupeKey,
      symbol: String(symbol || '').toUpperCase(),
      type,
      stage,
      message,
      asOfTimestamp,
      read: false,
      createdAt: new Date().toISOString()
    };
    this.data.alerts.unshift(alert);
    // keep latest 200 alerts
    if (this.data.alerts.length > 200) {
      this.data.alerts = this.data.alerts.slice(0, 200);
    }
    return { alert, changed: true };
  }

  addAlert(payload) {
    const { alert, changed } = this._addAlertNoSave(payload);
    if (changed) this._save();
    return alert;
  }

  markAlertRead(id) {
    const found = this.data.alerts.find((a) => a.id === id);
    if (!found) return null;
    found.read = true;
    this._save();
    return found;
  }

  // Stage history tracking for completed weekly scans
  _recordStageSnapshotNoSave(symbol, { stage, score, asOfTimestamp }) {
    const cleanSymbol = String(symbol || '').toUpperCase();
    if (!asOfTimestamp) return { alert: null, changed: false };
    if (!this.data.stageHistory[cleanSymbol]) {
      this.data.stageHistory[cleanSymbol] = [];
    }
    const history = this.data.stageHistory[cleanSymbol];
    const prev = history.length > 0 ? history[history.length - 1] : null;
    if (prev && prev.asOfTimestamp === asOfTimestamp) {
      return { alert: null, changed: false };
    }
    history.push({ stage, score, asOfTimestamp, recordedAt: new Date().toISOString() });
    if (history.length > 52) {
      this.data.stageHistory[cleanSymbol] = history.slice(-52);
    }

    if (prev && prev.stage !== stage) {
      const { alert } = this._addAlertNoSave({
        symbol: cleanSymbol,
        type: 'STAGE_CHANGE',
        stage,
        asOfTimestamp,
        message: `${cleanSymbol} shifted from ${prev.stage} to ${stage} on completed weekly candle ${asOfTimestamp}.`
      });
      return { alert, changed: true };
    }
    return { alert: null, changed: true };
  }

  recordStageSnapshot(symbol, payload) {
    const { alert, changed } = this._recordStageSnapshotNoSave(symbol, payload);
    if (changed) this._save();
    return alert;
  }

  recordStageSnapshotsBatch(entries = []) {
    if (!Array.isArray(entries) || entries.length === 0) return [];
    let anyChanged = false;
    const alerts = [];
    for (const entry of entries) {
      if (!entry?.symbol) continue;
      const { alert, changed } = this._recordStageSnapshotNoSave(entry.symbol, entry);
      if (changed) anyChanged = true;
      if (alert) alerts.push(alert);
    }
    if (anyChanged) this._save();
    return alerts;
  }

  getStageHistory(symbol) {
    return this.data.stageHistory[String(symbol || '').toUpperCase()] || [];
  }

  // Paper Trading (DUMMY MONEY ONLY — no broker execution)
  getPaperPortfolio() {
    return {
      isPaperTrading: true,
      disclaimer: 'Paper trading simulator using dummy virtual money only. Not real orders.',
      ...this.data.paper
    };
  }

  resetPaperAccount(startingCash = DEFAULT_PAPER_CASH) {
    const cleanCash = Number(startingCash);
    if (!Number.isFinite(cleanCash) || cleanCash < 1000) {
      throw new Error('Starting dummy cash must be at least ₹1,000.');
    }
    this.data.paper = {
      startingCash: Number(cleanCash.toFixed(2)),
      cashBalance: Number(cleanCash.toFixed(2)),
      realizedPnl: 0,
      positions: [],
      orders: []
    };
    this._save();
    return this.getPaperPortfolio();
  }

  executePaperOrder({ symbol, side, quantity, price, note = '' }) {
    const cleanSymbol = String(symbol || '').trim().toUpperCase();
    const cleanSide = String(side || '').trim().toUpperCase();
    const qty = Math.floor(Number(quantity));
    const px = Number(price);

    if (!cleanSymbol) throw new Error('Symbol is required.');
    if (cleanSide !== 'BUY' && cleanSide !== 'SELL') throw new Error('Side must be BUY or SELL.');
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantity must be a positive whole number.');
    if (!Number.isFinite(px) || px <= 0) throw new Error('Valid market price is required.');

    const totalValue = Number((qty * px).toFixed(2));
    const paper = this.data.paper;
    let realizedPnl = 0;

    if (cleanSide === 'BUY') {
      if (paper.cashBalance < totalValue) {
        throw new Error(
          `Insufficient dummy cash. Need ₹${totalValue.toFixed(2)}, available ₹${paper.cashBalance.toFixed(2)}.`
        );
      }
      paper.cashBalance = Number((paper.cashBalance - totalValue).toFixed(2));
      const existing = paper.positions.find((p) => p.symbol === cleanSymbol);
      if (existing) {
        const newQty = existing.quantity + qty;
        const newCost = existing.quantity * existing.avgBuyPrice + totalValue;
        existing.quantity = newQty;
        existing.avgBuyPrice = Number((newCost / newQty).toFixed(2));
        existing.updatedAt = new Date().toISOString();
      } else {
        paper.positions.push({
          symbol: cleanSymbol,
          quantity: qty,
          avgBuyPrice: Number(px.toFixed(2)),
          openedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
      }
    } else {
      const existingIdx = paper.positions.findIndex((p) => p.symbol === cleanSymbol);
      if (existingIdx === -1 || paper.positions[existingIdx].quantity < qty) {
        const held = existingIdx === -1 ? 0 : paper.positions[existingIdx].quantity;
        throw new Error(`Insufficient shares to sell. Held ${held}, tried to sell ${qty}.`);
      }
      const pos = paper.positions[existingIdx];
      realizedPnl = Number(((px - pos.avgBuyPrice) * qty).toFixed(2));
      paper.cashBalance = Number((paper.cashBalance + totalValue).toFixed(2));
      paper.realizedPnl = Number((paper.realizedPnl + realizedPnl).toFixed(2));
      pos.quantity -= qty;
      pos.updatedAt = new Date().toISOString();
      if (pos.quantity === 0) {
        paper.positions.splice(existingIdx, 1);
      }
    }

    const order = {
      id: crypto.randomUUID(),
      symbol: cleanSymbol,
      side: cleanSide,
      quantity: qty,
      price: Number(px.toFixed(2)),
      totalValue,
      realizedPnl: cleanSide === 'SELL' ? realizedPnl : null,
      note: String(note || '').slice(0, 300),
      executedAt: new Date().toISOString()
    };

    paper.orders.unshift(order);
    if (paper.orders.length > 500) {
      paper.orders = paper.orders.slice(0, 500);
    }

    this._save();
    return { order, portfolio: this.getPaperPortfolio() };
  }
}
