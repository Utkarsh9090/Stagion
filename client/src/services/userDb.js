import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc
} from 'firebase/firestore';
import { db } from '../firebase.js';

const DEFAULT_STARTING_CASH = 1000000;

function requireDb() {
  if (!db) throw new Error('Firebase Firestore is not configured. Check client/.env.');
  return db;
}

/**
 * Create/update the authenticated user's profile doc in Firestore.
 */
export async function ensureUserProfile(user) {
  if (!user?.uid) return;
  const firestore = requireDb();
  const ref = doc(firestore, 'users', user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      email: user.email || '',
      createdAt: new Date().toISOString()
    });
  }
}

/* ---------------- WATCHLIST (PER USER) ---------------- */

export async function getUserWatchlist(uid) {
  const firestore = requireDb();
  const col = collection(firestore, 'users', uid, 'watchlist');
  const q = query(col, orderBy('addedAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function addUserWatchlistItem(uid, symbol, note = '') {
  const firestore = requireDb();
  const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
  if (!clean) throw new Error('Symbol is required.');
  const item = {
    symbol: clean,
    note: String(note || '').slice(0, 300),
    addedAt: new Date().toISOString()
  };
  await setDoc(doc(firestore, 'users', uid, 'watchlist', clean), item);
  return { id: clean, ...item };
}

export async function removeUserWatchlistItem(uid, symbol) {
  const firestore = requireDb();
  const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
  await deleteDoc(doc(firestore, 'users', uid, 'watchlist', clean));
  return true;
}

/* ---------------- PAPER TRADING (PER USER, DUMMY MONEY ONLY) ---------------- */

export async function getUserPaperPortfolio(uid) {
  const firestore = requireDb();
  const stateRef = doc(firestore, 'users', uid, 'paperPortfolio', 'state');
  const snap = await getDoc(stateRef);

  const state = snap.exists()
    ? snap.data()
    : {
        startingCash: DEFAULT_STARTING_CASH,
        cashBalance: DEFAULT_STARTING_CASH,
        realizedPnl: 0,
        positions: [],
        updatedAt: new Date().toISOString()
      };

  const ordersCol = collection(firestore, 'users', uid, 'paperOrders');
  const ordersSnap = await getDocs(query(ordersCol, orderBy('executedAt', 'desc')));
  const orders = ordersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  return {
    isPaperTrading: true,
    disclaimer: 'Paper trading simulator using dummy virtual money only. Not real orders.',
    startingCash: Number(state.startingCash) || DEFAULT_STARTING_CASH,
    cashBalance: Number.isFinite(Number(state.cashBalance)) ? Number(state.cashBalance) : DEFAULT_STARTING_CASH,
    realizedPnl: Number(state.realizedPnl) || 0,
    positions: Array.isArray(state.positions) ? state.positions : [],
    orders
  };
}

export async function executeUserPaperOrder(uid, { symbol, side, quantity, price, note = '' }) {
  const firestore = requireDb();
  const cleanSymbol = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
  const cleanSide = String(side || '').trim().toUpperCase();
  const qty = Math.floor(Number(quantity));
  const px = Number(price);

  if (!cleanSymbol) throw new Error('Symbol is required.');
  if (cleanSide !== 'BUY' && cleanSide !== 'SELL') throw new Error('Side must be BUY or SELL.');
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantity must be a positive whole number.');
  if (!Number.isFinite(px) || px <= 0) throw new Error('Valid market price is required.');

  const portfolio = await getUserPaperPortfolio(uid);
  const totalValue = Number((qty * px).toFixed(2));
  let cashBalance = portfolio.cashBalance;
  let realizedPnlTotal = portfolio.realizedPnl;
  const positions = [...portfolio.positions];
  let orderRealizedPnl = null;

  if (cleanSide === 'BUY') {
    if (cashBalance < totalValue) {
      throw new Error(
        `Insufficient dummy cash. Need ₹${totalValue.toFixed(2)}, available ₹${cashBalance.toFixed(2)}.`
      );
    }
    cashBalance = Number((cashBalance - totalValue).toFixed(2));
    const idx = positions.findIndex((p) => p.symbol === cleanSymbol);
    if (idx >= 0) {
      const existing = positions[idx];
      const newQty = existing.quantity + qty;
      const newCost = existing.quantity * existing.avgBuyPrice + totalValue;
      positions[idx] = {
        ...existing,
        quantity: newQty,
        avgBuyPrice: Number((newCost / newQty).toFixed(2)),
        updatedAt: new Date().toISOString()
      };
    } else {
      positions.push({
        symbol: cleanSymbol,
        quantity: qty,
        avgBuyPrice: Number(px.toFixed(2)),
        openedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    }
  } else {
    const idx = positions.findIndex((p) => p.symbol === cleanSymbol);
    if (idx === -1 || positions[idx].quantity < qty) {
      const held = idx === -1 ? 0 : positions[idx].quantity;
      throw new Error(`Insufficient shares to sell. Held ${held}, tried to sell ${qty}.`);
    }
    const existing = positions[idx];
    orderRealizedPnl = Number(((px - existing.avgBuyPrice) * qty).toFixed(2));
    cashBalance = Number((cashBalance + totalValue).toFixed(2));
    realizedPnlTotal = Number((realizedPnlTotal + orderRealizedPnl).toFixed(2));
    const remaining = existing.quantity - qty;
    if (remaining === 0) {
      positions.splice(idx, 1);
    } else {
      positions[idx] = {
        ...existing,
        quantity: remaining,
        updatedAt: new Date().toISOString()
      };
    }
  }

  const orderId = `${Date.now()}-${cleanSymbol}`;
  const order = {
    id: orderId,
    symbol: cleanSymbol,
    side: cleanSide,
    quantity: qty,
    price: Number(px.toFixed(2)),
    totalValue,
    realizedPnl: orderRealizedPnl,
    note: String(note || '').slice(0, 300),
    executedAt: new Date().toISOString()
  };

  const stateRef = doc(firestore, 'users', uid, 'paperPortfolio', 'state');
  await setDoc(stateRef, {
    startingCash: portfolio.startingCash,
    cashBalance,
    realizedPnl: realizedPnlTotal,
    positions,
    updatedAt: new Date().toISOString()
  });

  await setDoc(doc(firestore, 'users', uid, 'paperOrders', orderId), order);

  return {
    order,
    portfolio: {
      ...portfolio,
      cashBalance,
      realizedPnl: realizedPnlTotal,
      positions,
      orders: [order, ...portfolio.orders]
    }
  };
}

export async function resetUserPaperAccount(uid, startingCash = DEFAULT_STARTING_CASH) {
  const firestore = requireDb();
  const cleanCash = Number(startingCash);
  if (!Number.isFinite(cleanCash) || cleanCash < 1000) {
    throw new Error('Starting dummy cash must be at least ₹1,000.');
  }
  const stateRef = doc(firestore, 'users', uid, 'paperPortfolio', 'state');
  await setDoc(stateRef, {
    startingCash: Number(cleanCash.toFixed(2)),
    cashBalance: Number(cleanCash.toFixed(2)),
    realizedPnl: 0,
    positions: [],
    updatedAt: new Date().toISOString()
  });
  return getUserPaperPortfolio(uid);
}
