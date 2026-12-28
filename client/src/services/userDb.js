import {
  get,
  onValue,
  ref,
  remove,
  runTransaction,
  set,
  update
} from 'firebase/database';
import { getFirebaseDb } from '../firebase.js';
import {
  DEFAULT_STARTING_CASH,
  applyPaperOrderToPortfolioNode,
  assertValidSymbolKey,
  buildResetPaperPortfolioNode,
  createDefaultPaperStateNode,
  normalizePaperOrdersSnapshot,
  normalizePaperPortfolioNode,
  normalizeWatchlistSnapshot
} from './rtdbState.js';

const RTDB_TIMEOUT_MS = 15000;

function requireDb() {
  const db = getFirebaseDb();
  if (!db) {
    throw new Error(
      'Firebase Realtime Database is not configured. Add FIREBASE_DATABASE_URL (or VITE_FIREBASE_DATABASE_URL) to the root .env file and restart the server.'
    );
  }
  return db;
}

export function describeDatabaseError(err, action = 'sync with Realtime Database') {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '');
  const upperMsg = msg.toUpperCase();

  if (code === 'PERMISSION_DENIED' || upperMsg.includes('PERMISSION_DENIED')) {
    return `Realtime Database permission denied while trying to ${action}. Publish database.rules.json in Firebase Console → Realtime Database → Rules.`;
  }
  if (
    msg.includes('FIREBASE_DATABASE_URL') ||
    msg.includes('VITE_FIREBASE_DATABASE_URL') ||
    msg.includes('Realtime Database is not configured')
  ) {
    return msg;
  }
  if (
    code === 'DEADLINE_EXCEEDED' ||
    code === 'NETWORK_ERROR' ||
    code === 'DISCONNECTED' ||
    code === 'AUTH/NETWORK-REQUEST-FAILED' ||
    msg.includes('timed out') ||
    msg.includes('offline')
  ) {
    return `Could not reach Firebase Realtime Database to ${action} (network/offline). Your change was NOT confirmed in the database. Check your internet/VPN/firewall and retry.`;
  }
  return `Realtime Database error while trying to ${action}: ${msg || code || 'unknown error'}`;
}

async function runRtdbOp(promiseFactory, action, timeoutMs = RTDB_TIMEOUT_MS) {
  let timer = null;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`Firebase Realtime Database timed out after ${Math.round(timeoutMs / 1000)}s`);
        err.code = 'DEADLINE_EXCEEDED';
        reject(err);
      }, timeoutMs);
    });
    return await Promise.race([promiseFactory(), timeoutPromise]);
  } catch (err) {
    // Preserve clear user-facing validation errors (insufficient cash / shares / invalid symbol)
    if (err?.isValidationError) throw err;
    const wrapped = new Error(describeDatabaseError(err, action));
    wrapped.code = err?.code || 'unknown';
    wrapped.cause = err;
    throw wrapped;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Subscribe to Firebase Realtime Database WebSocket connection state (`.info/connected`).
 */
export function subscribeRtdbConnection(onStatus) {
  const db = getFirebaseDb();
  if (!db) {
    onStatus?.('unconfigured');
    return () => {};
  }
  const connectedRef = ref(db, '.info/connected');
  return onValue(
    connectedRef,
    (snap) => {
      onStatus?.(snap.val() === true ? 'connected' : 'connecting');
    },
    () => {
      onStatus?.('disconnected');
    }
  );
}

/**
 * Create/update the authenticated user's profile node in Realtime Database.
 */
export async function ensureUserProfile(user) {
  if (!user?.uid) return;
  const rtdb = requireDb();
  const profileRef = ref(rtdb, `users/${user.uid}/profile`);
  await runRtdbOp(async () => {
    const snap = await get(profileRef);
    const nowIso = new Date().toISOString();
    if (!snap.exists()) {
      await set(profileRef, {
        email: user.email || '',
        createdAt: nowIso,
        lastLoginAt: nowIso
      });
    } else {
      await update(profileRef, {
        email: user.email || snap.val()?.email || '',
        lastLoginAt: nowIso
      });
    }
  }, 'save user profile');
}

/* ---------------- WATCHLIST (PER USER, REAL-TIME) ---------------- */

/**
 * Live listener for `/users/{uid}/watchlist`.
 * Reacts automatically to any add, edit, or delete from any tab/device/Console.
 */
export function subscribeUserWatchlist(uid, onData, onError) {
  let rtdb;
  try {
    rtdb = requireDb();
  } catch (err) {
    onError?.(err);
    return () => {};
  }
  const wlRef = ref(rtdb, `users/${uid}/watchlist`);
  return onValue(
    wlRef,
    (snap) => {
      onData?.(normalizeWatchlistSnapshot(snap.val()));
    },
    (err) => {
      const wrapped = new Error(describeDatabaseError(err, 'subscribe to watchlist'));
      wrapped.code = err?.code || 'unknown';
      onError?.(wrapped);
    }
  );
}

export async function getUserWatchlist(uid) {
  const rtdb = requireDb();
  const wlRef = ref(rtdb, `users/${uid}/watchlist`);
  const snap = await runRtdbOp(() => get(wlRef), 'load watchlist');
  return normalizeWatchlistSnapshot(snap.val());
}

export async function addUserWatchlistItem(uid, symbol, note = '') {
  const rtdb = requireDb();
  const clean = assertValidSymbolKey(symbol);
  const nowIso = new Date().toISOString();
  const item = {
    symbol: clean,
    note: String(note || '').slice(0, 300),
    addedAt: nowIso,
    updatedAt: nowIso
  };
  await runRtdbOp(
    () => set(ref(rtdb, `users/${uid}/watchlist/${clean}`), item),
    `save ${clean} to watchlist`
  );
  return { id: clean, ...item };
}

export async function updateUserWatchlistNote(uid, symbol, note = '') {
  const rtdb = requireDb();
  const clean = assertValidSymbolKey(symbol);
  const nowIso = new Date().toISOString();
  await runRtdbOp(
    () => update(ref(rtdb, `users/${uid}/watchlist/${clean}`), {
      note: String(note || '').slice(0, 300),
      updatedAt: nowIso
    }),
    `update note for ${clean}`
  );
  return true;
}

export async function removeUserWatchlistItem(uid, symbol) {
  const rtdb = requireDb();
  const clean = assertValidSymbolKey(symbol);
  await runRtdbOp(
    () => remove(ref(rtdb, `users/${uid}/watchlist/${clean}`)),
    `remove ${clean} from watchlist`
  );
  return true;
}

/* ---------------- PAPER TRADING (PER USER, REAL-TIME, DUMMY MONEY ONLY) ---------------- */

/**
 * Live listener for `/users/{uid}/paperPortfolio` (`state` + `positions`).
 */
export function subscribeUserPaperState(uid, onData, onError) {
  let rtdb;
  try {
    rtdb = requireDb();
  } catch (err) {
    onError?.(err);
    return () => {};
  }
  const pfRef = ref(rtdb, `users/${uid}/paperPortfolio`);
  return onValue(
    pfRef,
    (snap) => {
      onData?.(normalizePaperPortfolioNode(snap.val()));
    },
    (err) => {
      const wrapped = new Error(describeDatabaseError(err, 'subscribe to paper portfolio'));
      wrapped.code = err?.code || 'unknown';
      onError?.(wrapped);
    }
  );
}

/**
 * Live listener for `/users/{uid}/paperOrders`.
 */
export function subscribeUserPaperOrders(uid, onData, onError) {
  let rtdb;
  try {
    rtdb = requireDb();
  } catch (err) {
    onError?.(err);
    return () => {};
  }
  const ordersRef = ref(rtdb, `users/${uid}/paperOrders`);
  return onValue(
    ordersRef,
    (snap) => {
      onData?.(normalizePaperOrdersSnapshot(snap.val()));
    },
    (err) => {
      const wrapped = new Error(describeDatabaseError(err, 'subscribe to paper order history'));
      wrapped.code = err?.code || 'unknown';
      onError?.(wrapped);
    }
  );
}

export async function getUserPaperState(uid) {
  const rtdb = requireDb();
  const pfRef = ref(rtdb, `users/${uid}/paperPortfolio`);
  const snap = await runRtdbOp(() => get(pfRef), 'load paper portfolio');
  return normalizePaperPortfolioNode(snap.val());
}

export async function getUserPaperPortfolio(uid) {
  const rtdb = requireDb();
  const pfRef = ref(rtdb, `users/${uid}/paperPortfolio`);
  const ordersRef = ref(rtdb, `users/${uid}/paperOrders`);

  const [pfSnap, ordersSnap] = await runRtdbOp(
    () => Promise.all([get(pfRef), get(ordersRef)]),
    'load paper portfolio and order history'
  );

  return {
    ...normalizePaperPortfolioNode(pfSnap.val()),
    orders: normalizePaperOrdersSnapshot(ordersSnap.val())
  };
}

/**
 * Atomically executes a dummy-money BUY/SELL paper order in Realtime Database:
 * 1. Validates inputs locally.
 * 2. Warms the portfolio snapshot via `get()` (prevents RTDB's initial `null` transaction pass from falsely rejecting SELL orders).
 * 3. Runs `runTransaction()` on `/users/{uid}/paperPortfolio` so concurrent tabs cannot corrupt cash/positions.
 * 4. Persists the immutable order record to `/users/{uid}/paperOrders/{orderId}`.
 */
export async function executeUserPaperOrder(uid, { symbol, side, quantity, price, note = '' }) {
  const rtdb = requireDb();
  const cleanSymbol = assertValidSymbolKey(symbol);
  const cleanSide = String(side || '').trim().toUpperCase();
  const qty = Math.floor(Number(quantity));
  const px = Number(price);

  if (cleanSide !== 'BUY' && cleanSide !== 'SELL') {
    const err = new Error('Side must be BUY or SELL.');
    err.isValidationError = true;
    throw err;
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    const err = new Error('Quantity must be a positive whole number.');
    err.isValidationError = true;
    throw err;
  }
  if (!Number.isFinite(px) || px <= 0) {
    const err = new Error('Valid market price is required.');
    err.isValidationError = true;
    throw err;
  }

  const pfRef = ref(rtdb, `users/${uid}/paperPortfolio`);
  const orderId = `${Date.now()}-${cleanSymbol}`;

  return runRtdbOp(async () => {
    // Warm local RTDB cache with latest server state before running transaction
    await get(pfRef);

    let validationErr = null;
    let committedResult = null;

    const txResult = await runTransaction(
      pfRef,
      (currentData) => {
        validationErr = null;
        const baseNode = currentData || {
          state: createDefaultPaperStateNode(),
          positions: null
        };
        try {
          committedResult = applyPaperOrderToPortfolioNode(baseNode, {
            symbol: cleanSymbol,
            side: cleanSide,
            quantity: qty,
            price: px,
            note,
            orderId,
            nowIso: new Date().toISOString()
          });
          return committedResult.nextPortfolioNode;
        } catch (err) {
          validationErr = err;
          return undefined; // Abort transaction cleanly
        }
      },
      { applyLocally: false }
    );

    if (validationErr) {
      validationErr.isValidationError = true;
      throw validationErr;
    }

    if (!txResult.committed || !committedResult) {
      throw new Error(`Order transaction for ${cleanSymbol} was aborted. Please retry.`);
    }

    const orderRef = ref(rtdb, `users/${uid}/paperOrders/${committedResult.order.id}`);
    await set(orderRef, committedResult.order);

    return {
      order: committedResult.order,
      portfolio: committedResult.nextPortfolio
    };
  }, `save ${cleanSide} order for ${cleanSymbol}`);
}

export async function resetUserPaperAccount(uid, startingCash = DEFAULT_STARTING_CASH) {
  const rtdb = requireDb();
  let resetPayload;
  try {
    resetPayload = buildResetPaperPortfolioNode(startingCash);
  } catch (err) {
    err.isValidationError = true;
    throw err;
  }

  const pfRef = ref(rtdb, `users/${uid}/paperPortfolio`);
  await runRtdbOp(
    () => set(pfRef, resetPayload.nextPortfolioNode),
    'reset paper account'
  );
  return getUserPaperPortfolio(uid);
}
