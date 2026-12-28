/**
 * Pure, deterministic holding valuation & P&L calculator.
 * Keeps Holdings, Positions, Marketwatch, and Screener prices completely synchronized.
 *
 * Day's P&L accurately splits each open position into:
 * - Carry-forward shares (held before today): qty * (LTP - prevClose)
 * - Shares bought today: qty * (LTP - today's buy fill price)
 * Never attributes pre-purchase intraday gains from before today's buy to Day's P&L,
 * and never fabricates missing prices (returns null when unavailable).
 */

function round2(n) {
  return Number(Number(n).toFixed(2));
}

function toFinite(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

/**
 * Return local calendar date key `YYYY-MM-DD` for an ISO timestamp or Date.
 */
export function toLocalDateKey(value = new Date()) {
  if (!value) return null;
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Resolve the best available price for a symbol:
 * 1. Live/delayed batch quote (`quotesBySymbol[sym].price`)
 * 2. Latest Screener weekly close (`screenerRowsBySymbol.get(sym).weeklyClose`)
 */
export function resolveStockQuote(symbol, quotesBySymbol = {}, screenerRowsBySymbol = null) {
  const quote = quotesBySymbol?.[symbol] || null;
  const scrRow = screenerRowsBySymbol?.get?.(symbol) || null;

  const livePrice = toFinite(quote?.price);
  const scrPrice = toFinite(scrRow?.weeklyClose);
  const price = livePrice !== null && livePrice > 0
    ? livePrice
    : scrPrice !== null && scrPrice > 0
      ? scrPrice
      : null;

  const priceSource = livePrice !== null && livePrice > 0
    ? 'quote'
    : scrPrice !== null && scrPrice > 0
      ? 'screener'
      : null;

  const prevClose = toFinite(quote?.prevClose);
  const explicitChange = toFinite(quote?.change);
  const dayChangePerShare = explicitChange !== null
    ? explicitChange
    : (livePrice !== null && prevClose !== null ? round2(livePrice - prevClose) : null);

  const explicitPct = toFinite(quote?.percentChange);
  const dayChangePct = explicitPct !== null
    ? explicitPct
    : (dayChangePerShare !== null && prevClose !== null && prevClose > 0
        ? round2((dayChangePerShare / prevClose) * 100)
        : null);

  return {
    price,
    priceSource,
    prevClose,
    dayChangePerShare,
    dayChangePct,
    sourceTimestamp: quote?.sourceTimestamp || scrRow?.asOfTimestamp || null
  };
}

/**
 * Reconstruct open FIFO lots for a symbol so today's BUY shares are valued against
 * their actual fill price while carry-forward shares are valued against `prevClose`.
 */
function buildPositionDayPnl(pos, quoteInfo, symbolOrders, todayKey) {
  const totalQty = Math.floor(Number(pos?.quantity) || 0);
  const ltp = quoteInfo.price;
  if (totalQty <= 0 || ltp === null) {
    return { dayPnl: null, boughtTodayQty: 0, carryForwardQty: totalQty };
  }

  // Case 1: Position was opened today (all shares were acquired today)
  if (pos?.openedAt && toLocalDateKey(pos.openedAt) === todayKey) {
    return {
      dayPnl: round2((ltp - pos.avgBuyPrice) * totalQty),
      boughtTodayQty: totalQty,
      carryForwardQty: 0
    };
  }

  // Case 2: Reconstruct FIFO lots from chronological order history (if available)
  if (Array.isArray(symbolOrders) && symbolOrders.length > 0) {
    const chrono = [...symbolOrders].sort((a, b) =>
      String(a.executedAt || '').localeCompare(String(b.executedAt || ''))
    );

    const lots = [];
    for (const ord of chrono) {
      const qty = Math.floor(Number(ord?.quantity) || 0);
      const px = toFinite(ord?.price);
      if (qty <= 0 || px === null) continue;
      const side = String(ord.side || '').toUpperCase();
      if (side === 'BUY') {
        lots.push({
          qty,
          price: px,
          isToday: toLocalDateKey(ord.executedAt) === todayKey
        });
      } else if (side === 'SELL') {
        let toSell = qty;
        while (toSell > 0 && lots.length > 0) {
          const head = lots[0];
          if (head.qty <= toSell) {
            toSell -= head.qty;
            lots.shift();
          } else {
            head.qty -= toSell;
            toSell = 0;
          }
        }
      }
    }

    const totalLotQty = lots.reduce((sum, lot) => sum + lot.qty, 0);
    // Use reconstructed lots only when they account for the open position cleanly
    if (totalLotQty === totalQty) {
      let pnl = 0;
      let boughtTodayQty = 0;
      let carryForwardQty = 0;

      for (const lot of lots) {
        if (lot.isToday) {
          boughtTodayQty += lot.qty;
          pnl += lot.qty * (ltp - lot.price);
        } else {
          if (quoteInfo.dayChangePerShare === null) {
            return { dayPnl: null, boughtTodayQty, carryForwardQty: totalQty - boughtTodayQty };
          }
          carryForwardQty += lot.qty;
          pnl += lot.qty * quoteInfo.dayChangePerShare;
        }
      }

      return {
        dayPnl: round2(pnl),
        boughtTodayQty,
        carryForwardQty
      };
    }

    // If order history only partially matches (e.g. account reset/manual edit),
    // still check whether the most recent unmatched shares were bought today.
    const todayBuys = chrono.filter(
      (ord) => String(ord.side || '').toUpperCase() === 'BUY' && toLocalDateKey(ord.executedAt) === todayKey
    );
    if (todayBuys.length > 0) {
      let remaining = totalQty;
      let boughtTodayQty = 0;
      let pnl = 0;
      for (let i = todayBuys.length - 1; i >= 0 && remaining > 0; i--) {
        const ord = todayBuys[i];
        const qty = Math.min(remaining, Math.floor(Number(ord.quantity) || 0));
        const px = toFinite(ord.price);
        if (qty <= 0 || px === null) continue;
        remaining -= qty;
        boughtTodayQty += qty;
        pnl += qty * (ltp - px);
      }
      if (remaining === 0) {
        return { dayPnl: round2(pnl), boughtTodayQty, carryForwardQty: 0 };
      }
      if (quoteInfo.dayChangePerShare === null) {
        return { dayPnl: null, boughtTodayQty, carryForwardQty: remaining };
      }
      pnl += remaining * quoteInfo.dayChangePerShare;
      return { dayPnl: round2(pnl), boughtTodayQty, carryForwardQty: remaining };
    }
  }

  // Case 3: Pure carry-forward position held from before today
  if (quoteInfo.dayChangePerShare === null) {
    return { dayPnl: null, boughtTodayQty: 0, carryForwardQty: totalQty };
  }
  return {
    dayPnl: round2(totalQty * quoteInfo.dayChangePerShare),
    boughtTodayQty: 0,
    carryForwardQty: totalQty
  };
}

/**
 * Compute live holding metrics from RTDB paper portfolio state + latest quotes/screener data.
 */
export function computeLivePortfolioMetrics({
  paperState = {},
  paperOrders = [],
  quotesBySymbol = {},
  screenerRowsBySymbol = null,
  todayDateKey = null
}) {
  const rawPositions = Array.isArray(paperState?.positions) ? paperState.positions : [];
  const ordersList = Array.isArray(paperOrders) ? paperOrders : [];
  const todayKey = todayDateKey || toLocalDateKey(new Date());

  const cashBalance = toFinite(paperState?.cashBalance);
  const startingCash = toFinite(paperState?.startingCash);
  const realizedPnl = toFinite(paperState?.realizedPnl) ?? 0;

  // Group orders by symbol once (O(orders))
  const ordersBySymbol = new Map();
  for (const ord of ordersList) {
    const sym = String(ord?.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    if (!ordersBySymbol.has(sym)) ordersBySymbol.set(sym, []);
    ordersBySymbol.get(sym).push(ord);
  }

  let totalInvested = 0;
  let totalMarketValue = 0;
  let totalDayPnl = 0;
  let allPriced = true;
  let anyDayPnl = false;
  let allDayPnl = true;

  const positions = rawPositions.map((pos) => {
    const q = resolveStockQuote(pos.symbol, quotesBySymbol, screenerRowsBySymbol);
    const investedValue = round2(pos.quantity * pos.avgBuyPrice);
    totalInvested += investedValue;

    const marketValue = q.price !== null ? round2(pos.quantity * q.price) : null;
    if (marketValue !== null) {
      totalMarketValue += marketValue;
    } else {
      allPriced = false;
    }

    const unrealizedPnl = marketValue !== null ? round2(marketValue - investedValue) : null;
    const unrealizedPnlPct = unrealizedPnl !== null && investedValue > 0
      ? round2((unrealizedPnl / investedValue) * 100)
      : null;

    const { dayPnl, boughtTodayQty, carryForwardQty } = buildPositionDayPnl(
      pos,
      q,
      ordersBySymbol.get(pos.symbol),
      todayKey
    );

    if (dayPnl !== null) {
      anyDayPnl = true;
      totalDayPnl += dayPnl;
    } else {
      allDayPnl = false;
    }

    return {
      ...pos,
      currentPrice: q.price,
      priceSource: q.priceSource,
      prevClose: q.prevClose,
      dayChangePerShare: q.dayChangePerShare,
      dayChangePct: q.dayChangePct,
      dayPnl,
      boughtTodayQty,
      carryForwardQty,
      investedValue,
      marketValue,
      unrealizedPnl,
      unrealizedPnlPct
    };
  });

  const roundedInvested = round2(totalInvested);
  const roundedMarket = round2(totalMarketValue);
  const totalUnrealizedPnl = rawPositions.length === 0
    ? 0
    : (allPriced ? round2(roundedMarket - roundedInvested) : null);
  const totalUnrealizedPct = rawPositions.length === 0
    ? 0
    : (totalUnrealizedPnl !== null && roundedInvested > 0
        ? round2((totalUnrealizedPnl / roundedInvested) * 100)
        : null);

  const computedDayPnl = rawPositions.length === 0
    ? 0
    : (anyDayPnl && allDayPnl ? round2(totalDayPnl) : null);

  const totalEquity = cashBalance !== null ? round2(cashBalance + roundedMarket) : null;

  return {
    startingCash,
    cashBalance,
    realizedPnl: round2(realizedPnl),
    positions,
    orders: ordersList,
    totalInvested: roundedInvested,
    totalMarketValue: roundedMarket,
    totalEquity,
    totalUnrealizedPnl,
    totalUnrealizedPct,
    totalDayPnl: computedDayPnl
  };
}
