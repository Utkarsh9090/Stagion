import { useMemo, useState } from 'react';
import { resetUserPaperAccount } from '../services/userDb.js';
import {
  DEFAULT_ORDER_QTY,
  formatInr as fmtInr,
  submitUnifiedPaperOrder
} from '../services/paperOrderHelper.js';
import { computeLivePortfolioMetrics } from '../services/portfolioMath.js';

const ALLOC_COLORS = [
  '#4184f3',
  '#ff5722',
  '#4caf50',
  '#9c27b0',
  '#00bcd4',
  '#ff9800',
  '#795548',
  '#607d8b'
];

function fmtPlain(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  return Number(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function fmtSignedInr(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  const num = Number(val);
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}₹${Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function fmtPct(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  const num = Number(val);
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
}

export default function PaperTradingPanel({
  user = null,
  screenerRowsBySymbol = null,
  quotesBySymbol = {},
  quotesLoading = false,
  quotesUpdatedAt = null,
  quotesError = null,
  onRefreshQuotes = null,
  paperState = { startingCash: null, cashBalance: null, realizedPnl: 0, positions: [] },
  paperOrders = [],
  rtdbStatus = 'connecting',
  onOpenStock,
  onOpenOrder,
  onOrderSuccess,
  onPortfolioSync,
  onRequireAuth
}) {
  const [subTab, setSubTab] = useState('holdings'); // 'holdings' | 'positions' | 'orders' | 'funds'
  const [search, setSearch] = useState('');
  const [orderSideFilter, setOrderSideFilter] = useState('ALL');
  const [error, setError] = useState(null);
  const [message, setMessage] = useState('');

  const [symbol, setSymbol] = useState('');
  const [side, setSide] = useState('BUY');
  const [quantity, setQuantity] = useState(String(DEFAULT_ORDER_QTY));
  const [submitting, setSubmitting] = useState(false);
  const [resetCash, setResetCash] = useState('1000000');

  const portfolio = useMemo(() => {
    if (!user?.uid) return null;
    return computeLivePortfolioMetrics({
      paperState,
      paperOrders,
      quotesBySymbol,
      screenerRowsBySymbol
    });
  }, [user?.uid, paperState, paperOrders, quotesBySymbol, screenerRowsBySymbol]);

  const filteredPositions = useMemo(() => {
    const q = search.trim().toUpperCase();
    const list = portfolio?.positions || [];
    if (!q) return list;
    return list.filter((pos) => pos.symbol.includes(q));
  }, [portfolio?.positions, search]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toUpperCase();
    return (portfolio?.orders || [])
      .filter((o) => (orderSideFilter === 'ALL' ? true : o.side === orderSideFilter))
      .filter((o) => (!q ? true : o.symbol.includes(q)));
  }, [portfolio?.orders, search, orderSideFilter]);

  const allocationSegments = useMemo(() => {
    if (!portfolio) return [];
    const items = [];
    for (let i = 0; i < portfolio.positions.length; i++) {
      const pos = portfolio.positions[i];
      const val = pos.marketValue ?? pos.investedValue;
      if (val > 0) {
        items.push({
          key: pos.symbol,
          label: pos.symbol,
          value: val,
          color: ALLOC_COLORS[i % ALLOC_COLORS.length]
        });
      }
    }
    if (portfolio.cashBalance && portfolio.cashBalance > 0) {
      items.push({
        key: '__CASH__',
        label: 'Cash',
        value: portfolio.cashBalance,
        color: '#d9dde3'
      });
    }
    const total = items.reduce((acc, it) => acc + it.value, 0);
    if (total <= 0) return [];
    return items.map((it) => ({
      ...it,
      pct: Number(((it.value / total) * 100).toFixed(1))
    }));
  }, [portfolio]);

  if (!user) {
    return (
      <div className="panel locked-panel">
        <div className="lock-icon">🔒</div>
        <h3>Holdings &amp; Paper Trading — Sign In Required</h3>
        <p className="muted">
          Sign in or create an account to practice buying and selling NSE stocks with virtual cash, live-synced to Firebase Realtime Database.
        </p>
        <div className="lock-actions">
          <button className="btn" type="button" onClick={() => onRequireAuth?.('login')}>Sign In</button>
          <button className="btn btn-secondary" type="button" onClick={() => onRequireAuth?.('signup')}>Create Account</button>
        </div>
      </div>
    );
  }

  async function handleOrder(e) {
    e.preventDefault();
    setMessage('');
    setError(null);
    setSubmitting(true);
    try {
      const res = await submitUnifiedPaperOrder({ user, symbol, side, quantity });
      setMessage(res.message);
      setSymbol('');
      setQuantity(String(DEFAULT_ORDER_QTY));
      onOrderSuccess?.(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickSell(pos) {
    setMessage('');
    setError(null);
    try {
      const res = await submitUnifiedPaperOrder({
        user,
        symbol: pos.symbol,
        side: 'SELL',
        quantity: pos.quantity,
        fallbackPrice: pos.currentPrice,
        note: 'Closed full position'
      });
      setMessage(res.message);
      onOrderSuccess?.(res);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleReset() {
    const val = Number(resetCash);
    if (!Number.isFinite(val) || val < 1000) return;
    setError(null);
    setMessage('');
    try {
      const resetPf = await resetUserPaperAccount(user.uid, val);
      setMessage(`Paper account reset to ${fmtInr(val)} virtual cash.`);
      onPortfolioSync?.(resetPf);
    } catch (err) {
      setError(err.message);
    }
  }

  const pnlTone = (val) => (val === null || val === undefined ? '' : val > 0 ? 'pos-text' : val < 0 ? 'neg-text' : '');

  return (
    <div className="stg-pf-page">
      {/* Sub-navigation bar for Portfolio & Orders tabs */}
      <div className="stg-pf-subnav">
        <div className="stg-pf-tabs" role="tablist" aria-label="Portfolio sections">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'holdings'}
            className={subTab === 'holdings' ? 'active' : ''}
            onClick={() => setSubTab('holdings')}
          >
            Holdings <span>{portfolio?.positions?.length || 0}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'positions'}
            className={subTab === 'positions' ? 'active' : ''}
            onClick={() => setSubTab('positions')}
          >
            Positions <span>{portfolio?.positions?.length || 0}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'orders'}
            className={subTab === 'orders' ? 'active' : ''}
            onClick={() => setSubTab('orders')}
          >
            Orders <span>{portfolio?.orders?.length || 0}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'funds'}
            className={subTab === 'funds' ? 'active' : ''}
            onClick={() => setSubTab('funds')}
          >
            Funds
          </button>
        </div>

        <div className="stg-pf-mode-note">
          <span className="stg-dummy-pill">PAPER • DUMMY MONEY</span>
          <span className="small muted">RTDB: {rtdbStatus}</span>
        </div>
      </div>

      {(error || quotesError) && (
        <div className="panel error-box toast-banner">
          <span>{error || quotesError}</span>
          {error && <button type="button" className="chip-del" onClick={() => setError(null)}>×</button>}
        </div>
      )}
      {message && <div className="panel ok-box toast-banner"><span>{message}</span><button type="button" className="chip-del" onClick={() => setMessage('')}>×</button></div>}

      {/* ---------------- HOLDINGS VIEW (PORTFOLIO LAYOUT) ---------------- */}
      {subTab === 'holdings' && (
        <div className="stg-pf-card">
          <div className="stg-pf-header">
            <div className="stg-pf-title-wrap">
              <h2>Holdings <span className="muted">({portfolio?.positions?.length || 0})</span></h2>
              <span className="small muted">
                Auto-sync 60s &amp; with Screener{quotesUpdatedAt ? ` • Updated ${new Date(quotesUpdatedAt).toLocaleTimeString()}` : ''}
              </span>
            </div>
            <div className="stg-pf-tools">
              <div className="stg-inline-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="text"
                  placeholder="Search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value.toUpperCase())}
                />
              </div>
              <button className="btn btn-secondary small" type="button" onClick={() => onRefreshQuotes?.()} disabled={quotesLoading}>
                {quotesLoading ? 'Refreshing...' : '↻ Refresh'}
              </button>
              <button className="btn btn-buy small" type="button" onClick={() => setSubTab('funds')}>
                + New Order
              </button>
            </div>
          </div>

          <div className="stg-holdings-summary">
            <div className="stg-sum-block">
              <div className="stg-sum-label">Total investment</div>
              <div className="stg-sum-val tabular">{fmtPlain(portfolio?.totalInvested)}</div>
            </div>
            <div className="stg-sum-block">
              <div className="stg-sum-label">Current value</div>
              <div className="stg-sum-val tabular">{fmtPlain(portfolio?.totalMarketValue)}</div>
            </div>
            <div className="stg-sum-block">
              <div className="stg-sum-label">Day&apos;s P&amp;L</div>
              <div className={`stg-sum-val tabular ${pnlTone(portfolio?.totalDayPnl)}`}>
                {portfolio?.totalDayPnl !== null ? fmtSignedInr(portfolio?.totalDayPnl) : 'N/A'}
              </div>
            </div>
            <div className="stg-sum-block">
              <div className="stg-sum-label">Total P&amp;L</div>
              <div className={`stg-sum-val tabular ${pnlTone(portfolio?.totalUnrealizedPnl)}`}>
                {fmtSignedInr(portfolio?.totalUnrealizedPnl)}
                {portfolio?.totalUnrealizedPct !== null && portfolio?.totalUnrealizedPct !== undefined && (
                  <span className={`stg-sum-pct ${pnlTone(portfolio.totalUnrealizedPct)}`}>
                    {fmtPct(portfolio.totalUnrealizedPct)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="stg-pf-subline small muted">
            <span>Available virtual cash: <strong className="tabular">{fmtInr(portfolio?.cashBalance)}</strong></span>
            <span>Realized P&amp;L: <strong className={`tabular ${pnlTone(portfolio?.realizedPnl)}`}>{fmtSignedInr(portfolio?.realizedPnl)}</strong></span>
            <span>Total equity: <strong className="tabular">{fmtInr(portfolio?.totalEquity)}</strong></span>
          </div>

          {filteredPositions.length === 0 ? (
            <div className="empty-state" style={{ margin: '18px 0' }}>
              <p className="muted">
                {portfolio?.positions?.length === 0
                  ? 'No holdings yet. Use the Marketwatch sidebar (hover a stock → B) or + New Order to place a dummy paper BUY.'
                  : 'No holdings match your search.'}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table stg-pf-table">
                <thead>
                  <tr>
                    <th>Instrument</th>
                    <th className="num">Qty.</th>
                    <th className="num">Avg. cost</th>
                    <th className="num">LTP</th>
                    <th className="num">Invested</th>
                    <th className="num">Cur. val</th>
                    <th className="num">P&amp;L</th>
                    <th className="num">Net chg.</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPositions.map((pos) => (
                    <tr key={pos.symbol} className="stg-pf-row">
                      <td className="stg-inst-cell">
                        <div className="stg-inst-inner">
                          <button type="button" className="symbol-btn" onClick={() => onOpenStock?.(pos.symbol)}>
                            {pos.symbol}
                          </button>
                          <span className="stg-exch-tag">NSE</span>
                          <div className="stg-row-hover-opts">
                            <button
                              type="button"
                              className="stg-act-btn stg-act-buy"
                              title={`Buy more ${pos.symbol}`}
                              onClick={() => onOpenOrder?.({ symbol: pos.symbol, side: 'BUY', hintPrice: pos.currentPrice })}
                            >
                              B
                            </button>
                            <button
                              type="button"
                              className="stg-act-btn stg-act-sell"
                              title={`Sell ${pos.symbol}`}
                              onClick={() => onOpenOrder?.({ symbol: pos.symbol, side: 'SELL', hintPrice: pos.currentPrice })}
                            >
                              S
                            </button>
                            <button
                              type="button"
                              className="stg-act-btn stg-act-neutral"
                              title={`Exit full ${pos.symbol} position`}
                              onClick={() => handleQuickSell(pos)}
                            >
                              Exit
                            </button>
                          </div>
                        </div>
                      </td>
                      <td className="num tabular">{pos.quantity}</td>
                      <td className="num tabular">{fmtPlain(pos.avgBuyPrice)}</td>
                      <td className="num tabular">{fmtPlain(pos.currentPrice)}</td>
                      <td className="num tabular">{fmtPlain(pos.investedValue)}</td>
                      <td className="num tabular">{fmtPlain(pos.marketValue)}</td>
                      <td className={`num tabular ${pnlTone(pos.unrealizedPnl)}`}>
                        {pos.unrealizedPnl !== null ? fmtSignedInr(pos.unrealizedPnl) : 'N/A'}
                      </td>
                      <td className={`num tabular ${pnlTone(pos.unrealizedPnlPct)}`}>
                        {pos.unrealizedPnlPct !== null ? fmtPct(pos.unrealizedPnlPct) : 'N/A'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="stg-total-row">
                    <td><strong>Total</strong></td>
                    <td className="num tabular">
                      {filteredPositions.reduce((sum, p) => sum + p.quantity, 0)}
                    </td>
                    <td className="num muted">—</td>
                    <td className="num muted">—</td>
                    <td className="num tabular">{fmtPlain(portfolio?.totalInvested)}</td>
                    <td className="num tabular">{fmtPlain(portfolio?.totalMarketValue)}</td>
                    <td className={`num tabular ${pnlTone(portfolio?.totalUnrealizedPnl)}`}>
                      {portfolio?.totalUnrealizedPnl !== null ? fmtSignedInr(portfolio?.totalUnrealizedPnl) : 'N/A'}
                    </td>
                    <td className={`num tabular ${pnlTone(portfolio?.totalUnrealizedPct)}`}>
                      {portfolio?.totalUnrealizedPct !== null ? fmtPct(portfolio?.totalUnrealizedPct) : 'N/A'}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {/* Portfolio Allocation Bar */}
          {allocationSegments.length > 0 && (
            <div className="stg-alloc-wrap">
              <div className="stg-alloc-bar" aria-label="Portfolio allocation">
                {allocationSegments.map((seg) => (
                  <div
                    key={seg.key}
                    className="stg-alloc-seg"
                    style={{ width: `${Math.max(seg.pct, 0.8)}%`, background: seg.color }}
                    title={`${seg.label}: ${fmtInr(seg.value)} (${seg.pct}%)`}
                  />
                ))}
              </div>
              <div className="stg-alloc-legend">
                {allocationSegments.map((seg) => (
                  <span key={seg.key} className="stg-alloc-item">
                    <span className="stg-alloc-dot" style={{ background: seg.color }} />
                    <span>{seg.label}</span>
                    <strong className="tabular">{seg.pct}%</strong>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------------- POSITIONS VIEW (PORTFOLIO LAYOUT) ---------------- */}
      {subTab === 'positions' && (
        <div className="stg-pf-card">
          <div className="stg-pf-header">
            <div className="stg-pf-title-wrap">
              <h2>Positions <span className="muted">({filteredPositions.length})</span></h2>
              <span className="small muted">Virtual CNC equity positions • Live-synced</span>
            </div>
            <div className="stg-pf-tools">
              <div className="stg-inline-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="text"
                  placeholder="Search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value.toUpperCase())}
                />
              </div>
              <button className="btn btn-secondary small" type="button" onClick={() => onRefreshQuotes?.()} disabled={quotesLoading}>
                {quotesLoading ? 'Refreshing...' : '↻ Refresh'}
              </button>
            </div>
          </div>

          <div className="stg-holdings-summary">
            <div className="stg-sum-block">
              <div className="stg-sum-label">Open positions</div>
              <div className="stg-sum-val tabular">{portfolio?.positions?.length || 0}</div>
            </div>
            <div className="stg-sum-block">
              <div className="stg-sum-label">Market value</div>
              <div className="stg-sum-val tabular">{fmtPlain(portfolio?.totalMarketValue)}</div>
            </div>
            <div className="stg-sum-block">
              <div className="stg-sum-label">Unrealized P&amp;L</div>
              <div className={`stg-sum-val tabular ${pnlTone(portfolio?.totalUnrealizedPnl)}`}>
                {portfolio?.totalUnrealizedPnl !== null ? fmtSignedInr(portfolio?.totalUnrealizedPnl) : 'N/A'}
              </div>
            </div>
            <div className="stg-sum-block">
              <div className="stg-sum-label">Realized P&amp;L</div>
              <div className={`stg-sum-val tabular ${pnlTone(portfolio?.realizedPnl)}`}>
                {fmtSignedInr(portfolio?.realizedPnl)}
              </div>
            </div>
          </div>

          {filteredPositions.length === 0 ? (
            <div className="empty-state" style={{ margin: '18px 0' }}>
              <p className="muted">No open paper positions.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table stg-pf-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Instrument</th>
                    <th className="num">Qty.</th>
                    <th className="num">Avg.</th>
                    <th className="num">LTP</th>
                    <th className="num">P&amp;L</th>
                    <th className="num">Chg.</th>
                    <th className="actions-col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPositions.map((pos) => (
                    <tr key={pos.symbol} className="stg-pf-row">
                      <td><span className="stg-product-tag">CNC</span></td>
                      <td>
                        <button type="button" className="symbol-btn" onClick={() => onOpenStock?.(pos.symbol)}>
                          {pos.symbol}
                        </button>{' '}
                        <span className="stg-exch-tag">NSE</span>
                      </td>
                      <td className="num tabular">{pos.quantity}</td>
                      <td className="num tabular">{fmtPlain(pos.avgBuyPrice)}</td>
                      <td className="num tabular">{fmtPlain(pos.currentPrice)}</td>
                      <td className={`num tabular ${pnlTone(pos.unrealizedPnl)}`}>
                        {pos.unrealizedPnl !== null ? fmtSignedInr(pos.unrealizedPnl) : 'N/A'}
                      </td>
                      <td className={`num tabular ${pnlTone(pos.unrealizedPnlPct)}`}>
                        {pos.unrealizedPnlPct !== null ? fmtPct(pos.unrealizedPnlPct) : 'N/A'}
                      </td>
                      <td className="actions-col">
                        <div className="row-action-group">
                          <button
                            type="button"
                            className="icon-action btn-buy-sm"
                            onClick={() => onOpenOrder?.({ symbol: pos.symbol, side: 'BUY', hintPrice: pos.currentPrice })}
                          >
                            B
                          </button>
                          <button
                            type="button"
                            className="icon-action btn-sell-sm"
                            onClick={() => onOpenOrder?.({ symbol: pos.symbol, side: 'SELL', hintPrice: pos.currentPrice })}
                          >
                            S
                          </button>
                          <button
                            type="button"
                            className="icon-action"
                            onClick={() => handleQuickSell(pos)}
                          >
                            Exit
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="stg-total-row">
                    <td colSpan={5} className="num"><strong>Total P&amp;L</strong></td>
                    <td className={`num tabular ${pnlTone(portfolio?.totalUnrealizedPnl)}`}>
                      {portfolio?.totalUnrealizedPnl !== null ? fmtSignedInr(portfolio?.totalUnrealizedPnl) : 'N/A'}
                    </td>
                    <td className={`num tabular ${pnlTone(portfolio?.totalUnrealizedPct)}`}>
                      {portfolio?.totalUnrealizedPct !== null ? fmtPct(portfolio?.totalUnrealizedPct) : 'N/A'}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ---------------- ORDERS VIEW (ORDERBOOK LAYOUT) ---------------- */}
      {subTab === 'orders' && (
        <div className="stg-pf-card">
          <div className="stg-pf-header">
            <div className="stg-pf-title-wrap">
              <h2>Executed orders <span className="muted">({filteredOrders.length})</span></h2>
              <span className="small muted">Recorded live in Firebase Realtime Database</span>
            </div>
            <div className="stg-pf-tools">
              <div className="stg-inline-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="text"
                  placeholder="Search symbol"
                  value={search}
                  onChange={(e) => setSearch(e.target.value.toUpperCase())}
                />
              </div>
              <select
                className="stg-slim-select"
                value={orderSideFilter}
                onChange={(e) => setOrderSideFilter(e.target.value)}
              >
                <option value="ALL">All Types</option>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </select>
            </div>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="empty-state" style={{ margin: '18px 0' }}>
              <p className="muted">No executed paper orders found.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table stg-pf-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Type</th>
                    <th>Instrument</th>
                    <th>Product</th>
                    <th className="num">Qty.</th>
                    <th className="num">Avg. price</th>
                    <th className="num">Order val</th>
                    <th className="num">Realized P&amp;L</th>
                    <th className="actions-col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.map((o) => (
                    <tr key={o.id}>
                      <td className="small muted tabular nowrap">{new Date(o.executedAt).toLocaleString()}</td>
                      <td>
                        <span className={`stg-side-tag ${o.side === 'BUY' ? 'is-buy' : 'is-sell'}`}>
                          {o.side}
                        </span>
                      </td>
                      <td>
                        <button type="button" className="symbol-btn" onClick={() => onOpenStock?.(o.symbol)}>
                          {o.symbol}
                        </button>{' '}
                        <span className="stg-exch-tag">NSE</span>
                      </td>
                      <td><span className="stg-product-tag">CNC</span></td>
                      <td className="num tabular">{o.quantity}</td>
                      <td className="num tabular">{fmtPlain(o.price)}</td>
                      <td className="num tabular">{fmtPlain(o.totalValue)}</td>
                      <td className={`num tabular ${pnlTone(o.realizedPnl)}`}>
                        {o.realizedPnl === null ? '—' : fmtSignedInr(o.realizedPnl)}
                      </td>
                      <td className="actions-col">
                        <span className="stg-status-complete">COMPLETE</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ---------------- FUNDS / VIRTUAL ACCOUNT VIEW ---------------- */}
      {subTab === 'funds' && (
        <div className="two-col">
          <div className="stg-pf-card">
            <div className="stg-pf-header">
              <h2>Equity <span className="small muted">(Virtual Dummy Cash)</span></h2>
            </div>
            <div className="stg-funds-big">
              <div className="stg-sum-label">Available cash</div>
              <div className="stg-funds-amount tabular">{fmtInr(portfolio?.cashBalance)}</div>
            </div>
            <div className="stg-funds-rows">
              <div className="stg-funds-row">
                <span>Starting virtual cash</span>
                <strong className="tabular">{fmtInr(portfolio?.startingCash)}</strong>
              </div>
              <div className="stg-funds-row">
                <span>Invested margin</span>
                <strong className="tabular">{fmtInr(portfolio?.totalInvested)}</strong>
              </div>
              <div className="stg-funds-row">
                <span>Current holdings value</span>
                <strong className="tabular">{fmtInr(portfolio?.totalMarketValue)}</strong>
              </div>
              <div className="stg-funds-row">
                <span>Total equity</span>
                <strong className="tabular">{fmtInr(portfolio?.totalEquity)}</strong>
              </div>
              <div className="stg-funds-row">
                <span>Realized P&amp;L</span>
                <strong className={`tabular ${pnlTone(portfolio?.realizedPnl)}`}>{fmtSignedInr(portfolio?.realizedPnl)}</strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="stg-pf-card">
              <h3 style={{ margin: '0 0 12px', fontSize: 14 }}>Quick Paper Order (Dummy Money)</h3>
              <form className="inline-form" onSubmit={handleOrder} style={{ marginBottom: 0 }}>
                <input
                  type="text"
                  placeholder="NSE Symbol (e.g. TCS)"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  required
                />
                <select value={side} onChange={(e) => setSide(e.target.value)}>
                  <option value="BUY">BUY</option>
                  <option value="SELL">SELL</option>
                </select>
                <input
                  type="number"
                  min="1"
                  step="1"
                  placeholder="Qty"
                  style={{ width: 84 }}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  required
                />
                <button
                  className={`btn ${side === 'BUY' ? 'btn-buy' : 'btn-sell'}`}
                  type="submit"
                  disabled={submitting}
                >
                  {submitting ? 'Executing...' : `${side}`}
                </button>
              </form>
            </div>

            <div className="stg-pf-card">
              <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>Reset Virtual Account</h3>
              <p className="small muted" style={{ margin: '0 0 12px' }}>
                Clears open positions and sets a fresh dummy cash balance. Order history is preserved.
              </p>
              <div className="inline-form" style={{ marginBottom: 0 }}>
                <input
                  type="number"
                  min="1000"
                  step="10000"
                  value={resetCash}
                  onChange={(e) => setResetCash(e.target.value)}
                />
                <button className="btn btn-secondary" type="button" onClick={handleReset}>
                  Reset Account
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
