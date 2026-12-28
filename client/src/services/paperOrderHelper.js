import { api } from '../api.js';
import { executeUserPaperOrder } from './userDb.js';

export const DEFAULT_ORDER_QTY = 10;

export function formatInr(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  return `₹${Number(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

/**
 * Single unified paper-trading order executor used across Stock Detail,
 * Watchlist, Paper Trading panel, and the shared Buy/Sell Order Modal.
 * Dummy virtual money only — zero real broker execution.
 */
export async function submitUnifiedPaperOrder({
  user,
  symbol,
  side,
  quantity = DEFAULT_ORDER_QTY,
  fallbackPrice = null,
  note = ''
}) {
  if (!user?.uid) {
    throw new Error('Please sign in to place paper orders.');
  }

  const cleanSymbol = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
  const cleanSide = String(side || '').trim().toUpperCase();
  const qty = Math.floor(Number(quantity));

  if (!cleanSymbol) throw new Error('Stock symbol is required.');
  if (cleanSide !== 'BUY' && cleanSide !== 'SELL') throw new Error('Side must be BUY or SELL.');
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Enter a valid positive whole number quantity.');
  }

  // Always fetch latest delayed quote; fall back to screen price only if quote lookup returns null
  let price = null;
  try {
    const q = await api.getStockQuote(cleanSymbol);
    if (q?.price !== null && q?.price !== undefined && Number(q.price) > 0) {
      price = Number(q.price);
    }
  } catch {
    // fallback handled below
  }

  if (price === null && fallbackPrice !== null && fallbackPrice !== undefined && Number(fallbackPrice) > 0) {
    price = Number(fallbackPrice);
  }

  if (!price) {
    throw new Error(`Could not fetch current price for ${cleanSymbol} from yfinance.`);
  }

  const res = await executeUserPaperOrder(user.uid, {
    symbol: cleanSymbol,
    side: cleanSide,
    quantity: qty,
    price,
    note
  });

  const pnlSuffix =
    cleanSide === 'SELL' && res.order.realizedPnl !== null
      ? ` | P&L: ${formatInr(res.order.realizedPnl)}`
      : '';

  const message = `Paper ${res.order.side} executed: ${res.order.quantity} ${res.order.symbol} @ ${formatInr(res.order.price)}${pnlSuffix} (Dummy money)`;

  return {
    order: res.order,
    portfolio: res.portfolio,
    message
  };
}
