/**
 * Pure, deterministic helpers for Firebase Realtime Database data structures
 * and paper-trading portfolio calculations.
 *
 * Kept free of Firebase SDK imports so all logic can be unit-tested directly.
 */

export const DEFAULT_STARTING_CASH = 1000000;
export const PAPER_DISCLAIMER =
  'Paper trading simulator using dummy virtual money only. Not real orders.';

const INVALID_RTDB_KEY_RE = /[.$#[\]/\u0000-\u001F\u007F]/;

export function sanitizeSymbol(symbol) {
  return String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
}

export function assertValidSymbolKey(symbol) {
  const clean = sanitizeSymbol(symbol);
  if (!clean) {
    throw new Error('Symbol is required.');
  }
  if (INVALID_RTDB_KEY_RE.test(clean)) {
    throw new Error(`Invalid stock symbol "${clean}" for Realtime Database key.`);
  }
  return clean;
}

export function round2(value) {
  return Number(Number(value).toFixed(2));
}

export function createDefaultPaperStateNode(nowIso = new Date().toISOString()) {
  return {
    startingCash: DEFAULT_STARTING_CASH,
    cashBalance: DEFAULT_STARTING_CASH,
    realizedPnl: 0,
    updatedAt: nowIso
  };
}

/**
 * Normalize raw RTDB value at `/users/{uid}/watchlist` into an array sorted newest-first.
 */
export function normalizeWatchlistSnapshot(rawVal) {
  if (!rawVal || typeof rawVal !== 'object') return [];
  const items = [];
  for (const [key, entry] of Object.entries(rawVal)) {
    if (!entry || typeof entry !== 'object') continue;
    const symbol = sanitizeSymbol(entry.symbol || key);
    if (!symbol) continue;
    items.push({
      id: key,
      symbol,
      note: typeof entry.note === 'string' ? entry.note : '',
      addedAt: typeof entry.addedAt === 'string' ? entry.addedAt : '',
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : (entry.addedAt || '')
    });
  }
  return items.sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
}

/**
 * Normalize raw RTDB value at `/users/{uid}/paperPortfolio` into UI portfolio state.
 * Accepts `{ state: {...}, positions: { SYM: {...} } }` and gracefully handles legacy array positions.
 */
export function normalizePaperPortfolioNode(rawVal) {
  const stateNode = rawVal?.state && typeof rawVal.state === 'object' ? rawVal.state : {};
  const startingCash = Number(stateNode.startingCash);
  const cashBalance = Number(stateNode.cashBalance);
  const realizedPnl = Number(stateNode.realizedPnl);

  const positionsRaw = rawVal?.positions;
  const positions = [];
  if (Array.isArray(positionsRaw)) {
    for (const pos of positionsRaw) {
      if (!pos || typeof pos !== 'object') continue;
      const symbol = sanitizeSymbol(pos.symbol);
      const quantity = Math.floor(Number(pos.quantity));
      const avgBuyPrice = Number(pos.avgBuyPrice);
      if (!symbol || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(avgBuyPrice) || avgBuyPrice <= 0) {
        continue;
      }
      positions.push({
        symbol,
        quantity,
        avgBuyPrice: round2(avgBuyPrice),
        openedAt: pos.openedAt || '',
        updatedAt: pos.updatedAt || pos.openedAt || ''
      });
    }
  } else if (positionsRaw && typeof positionsRaw === 'object') {
    for (const [key, pos] of Object.entries(positionsRaw)) {
      if (!pos || typeof pos !== 'object') continue;
      const symbol = sanitizeSymbol(pos.symbol || key);
      const quantity = Math.floor(Number(pos.quantity));
      const avgBuyPrice = Number(pos.avgBuyPrice);
      if (!symbol || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(avgBuyPrice) || avgBuyPrice <= 0) {
        continue;
      }
      positions.push({
        symbol,
        quantity,
        avgBuyPrice: round2(avgBuyPrice),
        openedAt: pos.openedAt || '',
        updatedAt: pos.updatedAt || pos.openedAt || ''
      });
    }
  }

  positions.sort((a, b) => a.symbol.localeCompare(b.symbol));

  return {
    isPaperTrading: true,
    disclaimer: PAPER_DISCLAIMER,
    startingCash: Number.isFinite(startingCash) && startingCash > 0 ? round2(startingCash) : DEFAULT_STARTING_CASH,
    cashBalance: Number.isFinite(cashBalance) ? round2(cashBalance) : DEFAULT_STARTING_CASH,
    realizedPnl: Number.isFinite(realizedPnl) ? round2(realizedPnl) : 0,
    updatedAt: typeof stateNode.updatedAt === 'string' ? stateNode.updatedAt : '',
    positions
  };
}

/**
 * Normalize raw RTDB value at `/users/{uid}/paperOrders` into an array sorted newest-first.
 */
export function normalizePaperOrdersSnapshot(rawVal) {
  if (!rawVal || typeof rawVal !== 'object') return [];
  const orders = [];
  for (const [key, entry] of Object.entries(rawVal)) {
    if (!entry || typeof entry !== 'object') continue;
    const symbol = sanitizeSymbol(entry.symbol);
    const side = String(entry.side || '').toUpperCase();
    if (!symbol || (side !== 'BUY' && side !== 'SELL')) continue;
    orders.push({
      id: entry.id || key,
      symbol,
      side,
      quantity: Math.floor(Number(entry.quantity)) || 0,
      price: round2(Number(entry.price) || 0),
      totalValue: round2(Number(entry.totalValue) || 0),
      realizedPnl: entry.realizedPnl === null || entry.realizedPnl === undefined
        ? null
        : round2(Number(entry.realizedPnl)),
      note: typeof entry.note === 'string' ? entry.note : '',
      executedAt: typeof entry.executedAt === 'string' ? entry.executedAt : ''
    });
  }
  return orders.sort((a, b) => String(b.executedAt || '').localeCompare(String(a.executedAt || '')));
}

/**
 * Convert normalized positions array into an RTDB map keyed by symbol.
 * Returns null when empty so RTDB cleanly removes the empty node.
 */
export function positionsArrayToMap(positions = []) {
  const map = {};
  for (const pos of positions) {
    if (!pos || !pos.symbol || pos.quantity <= 0) continue;
    map[pos.symbol] = {
      symbol: pos.symbol,
      quantity: Math.floor(Number(pos.quantity)),
      avgBuyPrice: round2(pos.avgBuyPrice),
      openedAt: pos.openedAt || '',
      updatedAt: pos.updatedAt || pos.openedAt || ''
    };
  }
  return Object.keys(map).length > 0 ? map : null;
}

/**
 * Pure paper-order transition function for RTDB `runTransaction()` on `/users/{uid}/paperPortfolio`.
 * Throws explicit validation errors on invalid inputs, insufficient cash, or insufficient shares.
 */
export function applyPaperOrderToPortfolioNode(
  currentNode,
  { symbol, side, quantity, price, note = '', orderId = null, nowIso = new Date().toISOString() }
) {
  const cleanSymbol = assertValidSymbolKey(symbol);
  const cleanSide = String(side || '').trim().toUpperCase();
  const qty = Math.floor(Number(quantity));
  const px = Number(price);

  if (cleanSide !== 'BUY' && cleanSide !== 'SELL') {
    throw new Error('Side must be BUY or SELL.');
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Quantity must be a positive whole number.');
  }
  if (!Number.isFinite(px) || px <= 0) {
    throw new Error('Valid market price is required.');
  }

  const normalized = normalizePaperPortfolioNode(currentNode);
  const positionsMap = positionsArrayToMap(normalized.positions) || {};
  const totalValue = round2(qty * px);
  let cashBalance = normalized.cashBalance;
  let realizedPnlTotal = normalized.realizedPnl;
  let orderRealizedPnl = null;

  if (cleanSide === 'BUY') {
    if (cashBalance < totalValue) {
      throw new Error(
        `Insufficient dummy cash. Need ₹${totalValue.toFixed(2)}, available ₹${cashBalance.toFixed(2)}.`
      );
    }
    cashBalance = round2(cashBalance - totalValue);
    const existing = positionsMap[cleanSymbol];
    if (existing) {
      const newQty = existing.quantity + qty;
      const newCost = existing.quantity * existing.avgBuyPrice + totalValue;
      positionsMap[cleanSymbol] = {
        ...existing,
        quantity: newQty,
        avgBuyPrice: round2(newCost / newQty),
        updatedAt: nowIso
      };
    } else {
      positionsMap[cleanSymbol] = {
        symbol: cleanSymbol,
        quantity: qty,
        avgBuyPrice: round2(px),
        openedAt: nowIso,
        updatedAt: nowIso
      };
    }
  } else {
    const existing = positionsMap[cleanSymbol];
    if (!existing || existing.quantity < qty) {
      const held = existing ? existing.quantity : 0;
      throw new Error(`Insufficient shares to sell. Held ${held}, tried to sell ${qty}.`);
    }
    orderRealizedPnl = round2((px - existing.avgBuyPrice) * qty);
    cashBalance = round2(cashBalance + totalValue);
    realizedPnlTotal = round2(realizedPnlTotal + orderRealizedPnl);
    const remaining = existing.quantity - qty;
    if (remaining === 0) {
      delete positionsMap[cleanSymbol];
    } else {
      positionsMap[cleanSymbol] = {
        ...existing,
        quantity: remaining,
        updatedAt: nowIso
      };
    }
  }

  const nextPositionsNode = Object.keys(positionsMap).length > 0 ? positionsMap : null;
  const nextPortfolioNode = {
    state: {
      startingCash: normalized.startingCash,
      cashBalance,
      realizedPnl: realizedPnlTotal,
      updatedAt: nowIso
    },
    positions: nextPositionsNode
  };

  const finalOrderId = orderId || `${Date.now()}-${cleanSymbol}`;
  const order = {
    id: finalOrderId,
    symbol: cleanSymbol,
    side: cleanSide,
    quantity: qty,
    price: round2(px),
    totalValue,
    realizedPnl: orderRealizedPnl,
    note: String(note || '').slice(0, 300),
    executedAt: nowIso
  };

  return {
    nextPortfolioNode,
    nextPortfolio: normalizePaperPortfolioNode(nextPortfolioNode),
    order
  };
}

/**
 * Pure helper for resetting a user's virtual paper account.
 * Clears open positions and resets cash/realized P&L while preserving historical order logs.
 */
export function buildResetPaperPortfolioNode(
  startingCash = DEFAULT_STARTING_CASH,
  nowIso = new Date().toISOString()
) {
  const cleanCash = Number(startingCash);
  if (!Number.isFinite(cleanCash) || cleanCash < 1000) {
    throw new Error('Starting dummy cash must be at least ₹1,000.');
  }
  const rounded = round2(cleanCash);
  const nextPortfolioNode = {
    state: {
      startingCash: rounded,
      cashBalance: rounded,
      realizedPnl: 0,
      updatedAt: nowIso
    },
    positions: null
  };
  return {
    nextPortfolioNode,
    nextPortfolio: normalizePaperPortfolioNode(nextPortfolioNode)
  };
}
