import { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { api } from './api.js';
import { getFirebaseAuth, initFirebase } from './firebase.js';
import {
  addUserWatchlistItem,
  removeUserWatchlistItem,
  subscribeRtdbConnection,
  subscribeUserPaperOrders,
  subscribeUserPaperState,
  subscribeUserWatchlist
} from './services/userDb.js';
import StockDetail from './components/StockDetail.jsx';
import PaperTradingPanel from './components/PaperTradingPanel.jsx';
import ScreenerTable, { getStageMeta } from './components/ScreenerTable.jsx';
import WatchlistPanel from './components/WatchlistPanel.jsx';
import AuthModal from './components/AuthModal.jsx';
import PaperOrderModal from './components/PaperOrderModal.jsx';
import MarketwatchSidebar from './components/MarketwatchSidebar.jsx';

export default function App() {
  const [tab, setTab] = useState('screener');
  const [selectedSymbol, setSelectedSymbol] = useState(null);
  const [capabilities, setCapabilities] = useState(null);
  const [overview, setOverview] = useState(null);
  const [screener, setScreener] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [dbError, setDbError] = useState(null);

  // Firebase Auth & server-loaded config state
  const [firebaseReady, setFirebaseReady] = useState(false);
  const [rtdbConfigured, setRtdbConfigured] = useState(false);
  const [firebaseConfigError, setFirebaseConfigError] = useState(null);
  const [user, setUser] = useState(null);
  const [authModalMode, setAuthModalMode] = useState(null); // null | 'login' | 'signup'

  // Shared Paper Trading state (live-synced via Firebase Realtime Database)
  const [paperState, setPaperState] = useState({
    startingCash: null,
    cashBalance: null,
    realizedPnl: 0,
    positions: [],
    updatedAt: ''
  });
  const [paperOrders, setPaperOrders] = useState([]);
  const [rtdbStatus, setRtdbStatus] = useState('connecting'); // 'connected' | 'connecting' | 'disconnected' | 'unconfigured'
  const [syncRetryKey, setSyncRetryKey] = useState(0);

  useEffect(() => {
    let active = true;
    let unsubAuth = null;

    initFirebase({ force: syncRetryKey > 0 }).then((state) => {
      if (!active) return;
      setFirebaseReady(true);
      setRtdbConfigured(Boolean(state?.isRtdbConfigured));
      setFirebaseConfigError(state?.error || null);

      const authInstance = state?.auth || getFirebaseAuth();
      if (authInstance) {
        unsubAuth = onAuthStateChanged(authInstance, (firebaseUser) => {
          setUser(firebaseUser || null);
          if (!firebaseUser) {
            setWatchlists([]);
          }
        });
      } else {
        setUser(null);
        setWatchlists([]);
      }
    });

    return () => {
      active = false;
      unsubAuth?.();
    };
  }, [syncRetryKey]);

  // Screener controls
  const [universe, setUniverse] = useState('ALL_CAPS');
  const [limit, setLimit] = useState(150);
  const [search, setSearch] = useState('');
  const [directLookup, setDirectLookup] = useState('');
  const [lookupResults, setLookupResults] = useState([]);
  const [totalEqCount, setTotalEqCount] = useState(null);
  const [stageFilter, setStageFilter] = useState('ALL');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('score');
  const [sortDir, setSortDir] = useState('desc');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  // Watchlist, journal, alerts
  const [watchlists, setWatchlists] = useState([]);
  const [tradePlans, setTradePlans] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const screenerReqIdRef = useRef(0);

  const [orderModal, setOrderModal] = useState(null); // null | { symbol, side, hintPrice }
  const [toastMsg, setToastMsg] = useState('');
  const toastTimerRef = useRef(null);

  const positionsBySymbol = useMemo(() => {
    const map = new Map();
    for (const pos of paperState.positions || []) {
      map.set(pos.symbol, pos);
    }
    return map;
  }, [paperState.positions]);

  // Shared live/delayed quote store for all watchlist + holding stocks
  const [quotesBySymbol, setQuotesBySymbol] = useState({});
  const [quotesLoading, setQuotesLoading] = useState(false);
  const [quotesUpdatedAt, setQuotesUpdatedAt] = useState(null);
  const [quotesError, setQuotesError] = useState(null);
  const quotesRef = useRef({});
  quotesRef.current = quotesBySymbol;

  const trackedQuoteSymbols = useMemo(() => {
    const held = (paperState.positions || []).map((p) => p.symbol);
    const watched = (watchlists || []).map((w) => w.symbol);
    return Array.from(new Set([...held, ...watched]));
  }, [paperState.positions, watchlists]);

  async function refreshTrackedQuotes({ forceAll = false, refreshServer = false } = {}) {
    if (!user?.uid || trackedQuoteSymbols.length === 0) {
      if (trackedQuoteSymbols.length === 0) {
        setQuotesBySymbol({});
        setQuotesUpdatedAt(null);
      }
      return;
    }
    const targetSymbols = forceAll
      ? trackedQuoteSymbols
      : trackedQuoteSymbols.filter((sym) => !quotesRef.current[sym]);
    if (targetSymbols.length === 0) return;

    setQuotesLoading(true);
    setQuotesError(null);
    try {
      const res = await api.getQuotesBatch(targetSymbols, { refresh: refreshServer });
      const fetched = res?.quotes || {};
      setQuotesBySymbol((prev) => ({ ...prev, ...fetched }));
      setQuotesUpdatedAt(res?.fetchedAt || new Date().toISOString());
    } catch (err) {
      setQuotesError(err.message);
    } finally {
      setQuotesLoading(false);
    }
  }

  // Fetch missing quotes whenever holdings or watchlist symbols change
  useEffect(() => {
    refreshTrackedQuotes({ forceAll: false, refreshServer: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, trackedQuoteSymbols.join(',')]);

  // Sync holding & watchlist quotes whenever Screener refreshes
  useEffect(() => {
    if (!user?.uid || !screener?.fetchedAt || trackedQuoteSymbols.length === 0) return;
    refreshTrackedQuotes({ forceAll: true, refreshServer: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screener?.fetchedAt]);

  // Auto-refresh holding & watchlist quotes every 60s while tab is visible
  useEffect(() => {
    if (!user?.uid || trackedQuoteSymbols.length === 0) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshTrackedQuotes({ forceAll: true, refreshServer: true });
      }
    }, 60000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, trackedQuoteSymbols.join(',')]);

  function showToast(msg) {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 4500);
  }

  function syncPaperState(portfolio) {
    if (!portfolio) return;
    setPaperState({
      startingCash: Number.isFinite(Number(portfolio.startingCash)) ? Number(portfolio.startingCash) : null,
      cashBalance: Number.isFinite(Number(portfolio.cashBalance)) ? Number(portfolio.cashBalance) : null,
      realizedPnl: Number.isFinite(Number(portfolio.realizedPnl)) ? Number(portfolio.realizedPnl) : 0,
      positions: Array.isArray(portfolio.positions) ? portfolio.positions : [],
      updatedAt: portfolio.updatedAt || ''
    });
  }

  function handleOpenOrder({ symbol, side = 'BUY', hintPrice = null }) {
    if (!user?.uid) {
      setAuthModalMode('login');
      return;
    }
    const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
    if (!clean) return;
    setOrderModal({ symbol: clean, side: side === 'SELL' ? 'SELL' : 'BUY', hintPrice });
  }

  function handleOrderSuccess(res) {
    if (res?.portfolio) syncPaperState(res.portfolio);
    if (res?.message) showToast(res.message);
  }

  // Track Realtime Database WebSocket connection state
  useEffect(() => {
    if (!firebaseReady) return undefined;
    if (!rtdbConfigured) {
      setRtdbStatus('unconfigured');
      return undefined;
    }
    const unsub = subscribeRtdbConnection((status) => {
      setRtdbStatus(status);
    });
    return () => unsub?.();
  }, [firebaseReady, rtdbConfigured, syncRetryKey]);

  // Live reactive subscriptions for watchlist, paper portfolio, and order history
  useEffect(() => {
    if (!firebaseReady) return undefined;
    if (!user?.uid) {
      setWatchlists([]);
      setPaperState({
        startingCash: null,
        cashBalance: null,
        realizedPnl: 0,
        positions: [],
        updatedAt: ''
      });
      setPaperOrders([]);
      setDbError(null);
      return undefined;
    }

    if (!rtdbConfigured) {
      setDbError(
        firebaseConfigError ||
        'Firebase Realtime Database is not configured. Add FIREBASE_DATABASE_URL (or VITE_FIREBASE_DATABASE_URL) to the root .env file and restart the server.'
      );
      return undefined;
    }

    const errorsBySource = { watchlist: null, portfolio: null, orders: null };
    const publishErrors = () => {
      const uniqueMsgs = Array.from(new Set(Object.values(errorsBySource).filter(Boolean)));
      setDbError(uniqueMsgs.length > 0 ? uniqueMsgs.join(' | ') : null);
    };

    const unsubWatchlist = subscribeUserWatchlist(
      user.uid,
      (items) => {
        errorsBySource.watchlist = null;
        publishErrors();
        setWatchlists(items);
      },
      (err) => {
        console.error('Watchlist Realtime Database error:', err);
        errorsBySource.watchlist = err?.message || 'Failed to sync watchlist.';
        publishErrors();
      }
    );

    const unsubPortfolio = subscribeUserPaperState(
      user.uid,
      (pf) => {
        errorsBySource.portfolio = null;
        publishErrors();
        syncPaperState(pf);
      },
      (err) => {
        console.error('Paper portfolio Realtime Database error:', err);
        errorsBySource.portfolio = err?.message || 'Failed to sync paper portfolio.';
        publishErrors();
      }
    );

    const unsubOrders = subscribeUserPaperOrders(
      user.uid,
      (orders) => {
        errorsBySource.orders = null;
        publishErrors();
        setPaperOrders(orders);
      },
      (err) => {
        console.error('Paper orders Realtime Database error:', err);
        errorsBySource.orders = err?.message || 'Failed to sync paper orders.';
        publishErrors();
      }
    );

    return () => {
      unsubWatchlist?.();
      unsubPortfolio?.();
      unsubOrders?.();
    };
  }, [firebaseReady, rtdbConfigured, firebaseConfigError, user?.uid, syncRetryKey]);

  async function loadJournalLists() {
    const [tp, al] = await Promise.all([
      api.getTradePlans().catch(() => ({ items: [] })),
      api.getAlerts().catch(() => ({ items: [] }))
    ]);
    setTradePlans(tp.items || []);
    setAlerts(al.items || []);
  }

  // Load journal lists once on mount
  useEffect(() => {
    loadJournalLists();
  }, []);

  // Fetch capabilities & market overview independently so KPI cards render immediately
  async function loadMarketMeta({ refresh = false } = {}) {
    api.getCapabilities({ force: refresh })
      .then((caps) => setCapabilities(caps))
      .catch(() => {});
    api.getMarketOverview({ force: refresh })
      .then((ov) => setOverview(ov))
      .catch((err) => setError((prev) => prev || err.message));
  }

  async function loadScreener({ refresh = false } = {}) {
    const reqId = ++screenerReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const scr = await api.getScreener({ universe, limit, refresh });
      if (reqId !== screenerReqIdRef.current) return;
      setScreener(scr);
      setPage(1);
    } catch (err) {
      if (reqId !== screenerReqIdRef.current) return;
      setError(err.message);
    } finally {
      if (reqId === screenerReqIdRef.current) setLoading(false);
    }
  }

  function loadDashboard({ refresh = false } = {}) {
    loadMarketMeta({ refresh });
    loadScreener({ refresh });
    if (refresh) {
      loadJournalLists();
    }
  }

  // Initial market metadata fetch (only once on mount)
  useEffect(() => {
    loadMarketMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Only re-fetch screener when universe or limit changes
  useEffect(() => {
    loadScreener();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universe, limit]);

  const watchlistSymbols = useMemo(() => watchlists.map((w) => w.symbol), [watchlists]);
  const watchlistSet = useMemo(() => new Set(watchlistSymbols), [watchlistSymbols]);
  const screenerRowsBySymbol = useMemo(() => {
    const map = new Map();
    for (const r of screener?.rows || []) {
      map.set(r.symbol, r);
    }
    return map;
  }, [screener]);

  // Instant optimistic add (0ms UI feedback, rollback on Realtime Database failure)
  async function handleAddWatchlist(rawSym) {
    if (!user?.uid) {
      setAuthModalMode('login');
      return;
    }
    const sym = String(rawSym || '').trim().toUpperCase().replace(/\.NS$/, '');
    if (!sym || watchlistSet.has(sym)) return;

    const optimisticItem = { id: sym, symbol: sym, note: '', addedAt: new Date().toISOString() };
    const previous = watchlists;
    setWatchlists((prev) => (prev.some((w) => w.symbol === sym) ? prev : [optimisticItem, ...prev]));
    setError(null);
    setDbError(null);
    try {
      await addUserWatchlistItem(user.uid, sym);
    } catch (err) {
      setWatchlists(previous);
      setDbError(err.message);
      setError(`Failed to save ${sym} to watchlist: ${err.message}`);
      throw err;
    }
  }

  // Instant optimistic toggle (no full trade-plan / alert reload; RTDB onValue confirms)
  async function handleToggleWatchlist(rawSym) {
    if (!user?.uid) {
      setAuthModalMode('login');
      return;
    }
    const sym = String(rawSym || '').trim().toUpperCase().replace(/\.NS$/, '');
    if (!sym) return;

    const removing = watchlistSet.has(sym);
    const previous = watchlists;

    if (removing) {
      setWatchlists((prev) => prev.filter((w) => w.symbol !== sym));
    } else {
      const optimisticItem = { id: sym, symbol: sym, note: '', addedAt: new Date().toISOString() };
      setWatchlists((prev) => (prev.some((w) => w.symbol === sym) ? prev : [optimisticItem, ...prev]));
    }

    setError(null);
    setDbError(null);
    try {
      if (removing) {
        await removeUserWatchlistItem(user.uid, sym);
      } else {
        await addUserWatchlistItem(user.uid, sym);
      }
    } catch (err) {
      setWatchlists(previous);
      setDbError(err.message);
      setError(`Failed to update watchlist for ${sym}: ${err.message}`);
    }
  }

  async function handleSignOut() {
    const authInstance = getFirebaseAuth();
    if (!authInstance) return;
    await signOut(authInstance);
    setStageFilter('ALL');
  }

  async function handleDeletePlan(id) {
    setTradePlans((prev) => prev.filter((p) => p.id !== id));
    try {
      await api.deleteTradePlan(id);
    } catch {
      loadJournalLists();
    }
  }

  async function handleMarkAlertRead(id) {
    setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, read: true } : a)));
    try {
      await api.markAlertRead(id);
    } catch {
      loadJournalLists();
    }
  }

  const filteredRows = useMemo(() => {
    const rows = screener?.rows || [];
    const q = search.trim().toUpperCase();
    return rows
      // Authorization: guests CANNOT view 1->2 Transition stocks
      .filter((r) => (user ? true : r.stage !== 'STAGE_1_TO_2_TRANSITION'))
      .filter((r) => (!q ? true : r.symbol.includes(q)))
      .filter((r) => (stageFilter === 'ALL' ? true : r.stage === stageFilter))
      .filter((r) => (actionFilter === 'ALL' ? true : r.action === actionFilter))
      .sort((a, b) => {
        const av = a[sortBy];
        const bv = b[sortBy];
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        if (typeof av === 'string') return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
        return sortDir === 'asc' ? av - bv : bv - av;
      });
  }, [screener, user, search, stageFilter, actionFilter, sortBy, sortDir]);

  async function handleDirectLookup(e) {
    e.preventDefault();
    const q = directLookup.trim().toUpperCase();
    if (!q) return;
    try {
      const res = await api.searchUniverse(q, 10);
      setTotalEqCount(res.totalEquityCount);
      setLookupResults(res.results || []);
      if (res.results?.length === 1) {
        openStock(res.results[0].symbol);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const pagedRows = filteredRows.slice((page - 1) * pageSize, page * pageSize);

  function toggleSort(col) {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('desc');
    }
  }

  function openStock(sym) {
    setSelectedSymbol(sym);
    setTab('detail');
  }

  const unreadAlerts = alerts.filter((a) => !a.read).length;
  const niftyClose = overview?.benchmark?.close ?? null;
  const niftyMa30 = overview?.benchmark?.ma30 ?? null;
  const niftyDiffPct = niftyClose !== null && niftyMa30 ? ((niftyClose - niftyMa30) / niftyMa30) * 100 : null;
  const niftyIsBull = overview?.marketContext?.isBullish;

  return (
    <div className="stg-app">
      <header className="stg-topbar">
        <div className="stg-topbar-left">
          <div className="stg-ticker-item">
            <span className="stg-ticker-name">NIFTY 50</span>
            <span className={`stg-ticker-val tabular ${niftyDiffPct === null ? '' : niftyDiffPct >= 0 ? 'pos-text' : 'neg-text'}`}>
              {niftyClose !== null ? Number(niftyClose).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—'}
            </span>
            {niftyDiffPct !== null && (
              <span className="stg-ticker-chg tabular">
                {niftyDiffPct > 0 ? '+' : ''}{niftyDiffPct.toFixed(2)}% vs MA30
              </span>
            )}
          </div>
          <div className="stg-ticker-divider" />
          <div className="stg-ticker-item">
            <span className="stg-ticker-name">REGIME</span>
            <span className={`stg-ticker-val ${overview?.marketContext?.hardBlock ? 'neg-text' : niftyIsBull ? 'pos-text' : ''}`}>
              {overview?.marketContext?.hardBlock ? 'BLOCKED' : niftyIsBull ? 'SUPPORTIVE' : 'NEUTRAL'}
            </span>
          </div>
        </div>

        <div className="stg-topbar-right">
          <button
            type="button"
            className="stg-brand"
            onClick={() => setTab('screener')}
            title="Stagion — NSE Weinstein Stage Terminal"
          >
            <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
              <path d="M16 3L29 14L16 29L3 14Z" fill="#ff5722" />
              <path d="M16 3L29 14L16 17Z" fill="#ff8a65" />
            </svg>
            <strong>Stagion</strong>
          </button>

          <nav className="stg-nav" aria-label="Primary navigation">
            <button className={tab === 'screener' || tab === 'detail' ? 'active' : ''} onClick={() => setTab('screener')}>
              Screener
            </button>
            <button className={tab === 'paper' ? 'active' : ''} onClick={() => setTab('paper')}>
              Holdings &amp; Paper
            </button>
            <button className={tab === 'journal' ? 'active' : ''} onClick={() => setTab('journal')}>
              Watchlist &amp; Journal {unreadAlerts > 0 ? `(${unreadAlerts})` : ''}
            </button>
          </nav>

          <div className="top-right-area">
            <div className="data-health">
              {capabilities?.sources?.map((s) => (
                <span key={s.id} className={`health-dot ${s.healthy ? 'ok' : 'down'}`} title={s.url}>
                  {s.id === 'yfinance' ? 'yfinance' : s.name}
                </span>
              ))}
              {user && (
                <span
                  className={`health-dot ${rtdbStatus === 'connected' ? 'ok' : rtdbStatus === 'unconfigured' ? 'down' : ''}`}
                  title="Firebase Realtime Database live sync status"
                >
                  {rtdbStatus === 'connected'
                    ? 'RTDB Live'
                    : rtdbStatus === 'unconfigured'
                      ? 'RTDB Not Set'
                      : rtdbStatus === 'disconnected'
                        ? 'RTDB Offline'
                        : 'RTDB Syncing'}
                </span>
              )}
            </div>
            {user ? (
              <div className="user-bar">
                <span className="stg-avatar" title={user.email}>
                  {(user.email || 'U').slice(0, 2).toUpperCase()}
                </span>
                <span className="small user-email" title={user.email}>{user.email}</span>
                <button className="btn btn-secondary small" type="button" onClick={handleSignOut}>
                  Logout
                </button>
              </div>
            ) : (
              <div className="user-bar">
                <button className="btn btn-secondary small" type="button" onClick={() => setAuthModalMode('login')}>
                  Sign In
                </button>
                <button className="btn small" type="button" onClick={() => setAuthModalMode('signup')}>
                  Sign Up
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="stg-shell">
        <MarketwatchSidebar
          user={user}
          watchlists={watchlists}
          screenerRowsBySymbol={screenerRowsBySymbol}
          quotesBySymbol={quotesBySymbol}
          positionsBySymbol={positionsBySymbol}
          selectedSymbol={tab === 'detail' ? selectedSymbol : null}
          onOpenStock={openStock}
          onToggleWatchlist={handleToggleWatchlist}
          onAddWatchlist={handleAddWatchlist}
          onOpenOrder={handleOpenOrder}
          onRequireAuth={(mode) => setAuthModalMode(mode)}
        />

        <main className="main-content stg-workspace">
        {dbError && (
          <div className="panel error-box toast-banner" role="alert">
            <span><strong>Firebase Sync Error:</strong> {dbError}</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {user?.uid && (
                <button
                  type="button"
                  className="btn btn-secondary small"
                  onClick={() => setSyncRetryKey((k) => k + 1)}
                >
                  Retry Sync
                </button>
              )}
              <button type="button" className="chip-del" aria-label="Dismiss" onClick={() => setDbError(null)}>×</button>
            </div>
          </div>
        )}
        {toastMsg && (
          <div className="panel ok-box toast-banner" role="status">
            <span>{toastMsg}</span>
            <button type="button" className="chip-del" aria-label="Dismiss" onClick={() => setToastMsg('')}>×</button>
          </div>
        )}
        {tab === 'detail' && selectedSymbol ? (
          <StockDetail
            user={user}
            symbol={selectedSymbol}
            previewRow={screenerRowsBySymbol.get(selectedSymbol) || null}
            onBack={() => setTab('screener')}
            watchlistSymbols={watchlistSymbols}
            watchlistSet={watchlistSet}
            onToggleWatchlist={handleToggleWatchlist}
            paperCash={paperState.cashBalance}
            positionsBySymbol={positionsBySymbol}
            onOpenOrder={handleOpenOrder}
            onOrderSuccess={handleOrderSuccess}
            onRequireAuth={(mode) => setAuthModalMode(mode)}
          />
        ) : tab === 'paper' ? (
          <PaperTradingPanel
            user={user}
            screenerRowsBySymbol={screenerRowsBySymbol}
            quotesBySymbol={quotesBySymbol}
            quotesLoading={quotesLoading}
            quotesUpdatedAt={quotesUpdatedAt}
            quotesError={quotesError}
            onRefreshQuotes={() => refreshTrackedQuotes({ forceAll: true, refreshServer: true })}
            paperState={paperState}
            paperOrders={paperOrders}
            rtdbStatus={rtdbStatus}
            onOpenStock={openStock}
            onOpenOrder={handleOpenOrder}
            onOrderSuccess={handleOrderSuccess}
            onPortfolioSync={syncPaperState}
            onRequireAuth={(mode) => setAuthModalMode(mode)}
          />
        ) : tab === 'journal' ? (
          <div className="journal-view">
            <WatchlistPanel
              user={user}
              watchlists={watchlists}
              screenerRowsBySymbol={screenerRowsBySymbol}
              positionsBySymbol={positionsBySymbol}
              onOpenStock={openStock}
              onToggleWatchlist={handleToggleWatchlist}
              onAddWatchlist={handleAddWatchlist}
              onOpenOrder={handleOpenOrder}
              onRequireAuth={(mode) => setAuthModalMode(mode)}
            />

            <div className="panel">
              <h3>Research Trade-Plan Journal ({tradePlans.length})</h3>
              {tradePlans.length === 0 ? (
                <p className="muted">No saved plans yet.</p>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Symbol</th><th>Trigger</th><th>Stop</th><th>Risk/Sh</th><th>Shares</th><th>Notes</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {tradePlans.map((p) => (
                      <tr key={p.id}>
                        <td><button className="link-btn" onClick={() => openStock(p.symbol)}>{p.symbol}</button></td>
                        <td>{p.triggerLevel ?? 'N/A'}</td>
                        <td>{p.stopReference ?? 'N/A'}</td>
                        <td>{p.riskPerShare ?? 'N/A'}</td>
                        <td>{p.totalShares ?? 'N/A'}</td>
                        <td className="small">{p.notes}</td>
                        <td><button className="btn btn-secondary small" onClick={() => handleDeletePlan(p.id)}>Delete</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="panel">
              <h3>In-App Alerts ({alerts.length})</h3>
              {alerts.length === 0 ? (
                <p className="muted">No alerts recorded yet. Alerts fire on stage changes across completed weekly candles.</p>
              ) : (
                <table className="data-table">
                  <thead><tr><th>Week</th><th>Symbol</th><th>Message</th><th></th></tr></thead>
                  <tbody>
                    {alerts.map((a) => (
                      <tr key={a.id} className={a.read ? 'muted' : ''}>
                        <td>{a.asOfTimestamp || 'N/A'}</td>
                        <td>{a.symbol}</td>
                        <td>{a.message}</td>
                        <td>
                          {!a.read && (
                            <button className="btn btn-secondary small" onClick={() => handleMarkAlertRead(a.id)}>Mark Read</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : (
          <>
            {error && <div className="panel error-box">Error: {error}</div>}

            <div className="summary-grid">
              <div className="kpi-card">
                <div className="kpi-label">NIFTY 50 Stage</div>
                <div className="kpi-value">{overview?.benchmark?.stage?.replaceAll('_', ' ') || 'N/A'}</div>
                <div className="kpi-sub">
                  Close: {overview?.benchmark?.close ?? 'N/A'} | MA30: {overview?.benchmark?.ma30?.toFixed(1) ?? 'N/A'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Market Regime Gate</div>
                <div className="kpi-value">
                  {overview?.marketContext?.hardBlock ? 'BLOCKED' : overview?.marketContext?.isBullish ? 'SUPPORTIVE' : 'NEUTRAL'}
                </div>
                <div className="kpi-sub">As of: {overview?.benchmark?.asOfTimestamp || 'N/A'}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Scanned ({screener?.universe || universe})</div>
                <div className="kpi-value">{screener?.totalScanned ?? 0}</div>
                <div className="kpi-sub">Completed weekly candles only</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Buy Candidates</div>
                <div className="kpi-value">
                  {(screener?.rows || []).filter((r) => r.action === 'BUY_CANDIDATE').length}
                </div>
                <div className="kpi-sub">Research-only (no execution)</div>
              </div>
            </div>

            {overview?.sectors?.length > 0 && (
              <div className="panel">
                <h3>Sector Overview (NSE CM Market Snapshot — Delayed)</h3>
                <div className="sector-strip">
                  {overview.sectors.slice(0, 10).map((sec) => (
                    <div key={sec.indexName} className="sector-chip">
                      <div className="small muted">{sec.indexName}</div>
                      <strong className={sec.percentChange >= 0 ? 'pos' : 'neg'}>
                        {sec.percentChange !== null && sec.percentChange !== undefined ? `${sec.percentChange > 0 ? '+' : ''}${sec.percentChange}%` : 'N/A'}
                      </strong>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="panel">
              <h3>Search Any NSE Stock by Name or Symbol {totalEqCount ? `(${totalEqCount} preset + all NSE via yfinance)` : ''}</h3>
              <form className="inline-form" onSubmit={handleDirectLookup}>
                <input
                  type="text"
                  placeholder="Type name or symbol (e.g. Dmart, Avenue, Tata, RELIANCE)..."
                  value={directLookup}
                  onChange={(e) => setDirectLookup(e.target.value)}
                />
                <button className="btn" type="submit">Find &amp; Analyze</button>
                <span className="small muted">
                  Powered by Yahoo Finance (<code>yfinance</code>, adjusted OHLCV for splits/bonuses).
                </span>
              </form>
              {lookupResults.length > 0 && (
                <div className="chip-row">
                  {lookupResults.map((item) => (
                    <button key={item.symbol} className="watch-chip link-btn" onClick={() => openStock(item.symbol)}>
                      <strong>{item.symbol}</strong>
                      <span className="small muted">{item.name || ''}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="panel">
              <div className="controls-bar">
                <input
                  type="text"
                  placeholder="Filter table..."
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                />
                <select value={universe} onChange={(e) => setUniverse(e.target.value)}>
                  <option value="ALL_CAPS">All Caps (Large + Mid + Small — 150)</option>
                  <option value="LARGE_CAP">Large Cap (50)</option>
                  <option value="MID_CAP">Mid Cap (50)</option>
                  <option value="SMALL_CAP">Small Cap (50)</option>
                </select>
                <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                  <option value={25}>Scan 25</option>
                  <option value={50}>Scan 50</option>
                  <option value={100}>Scan 100</option>
                  <option value={150}>Scan 150 (All)</option>
                </select>
                <select
                  value={stageFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'STAGE_1_TO_2_TRANSITION' && !user) {
                      setAuthModalMode('login');
                      return;
                    }
                    setStageFilter(val);
                    setPage(1);
                  }}
                >
                  <option value="ALL">All Stages</option>
                  <option value="STAGE_1_TO_2_TRANSITION">
                    {user ? '1→2 Transition' : '🔒 1→2 Transition (Sign In)'}
                  </option>
                  <option value="STAGE_2_CONTINUATION_BREAKOUT">Stage 2 Breakout</option>
                  <option value="STAGE_2_ADVANCING">Stage 2 Advancing</option>
                  <option value="STAGE_2_PULLBACK">Stage 2 Pullback</option>
                  <option value="STAGE_1_BASE">Stage 1 Base</option>
                  <option value="STAGE_3_TOPPING">Stage 3 Topping</option>
                  <option value="STAGE_4_DECLINING">Stage 4 Declining</option>
                </select>
                <select value={actionFilter} onChange={(e) => { setActionFilter(e.target.value); setPage(1); }}>
                  <option value="ALL">All Actions</option>
                  <option value="BUY_CANDIDATE">BUY_CANDIDATE</option>
                  <option value="WATCH">WATCH</option>
                  <option value="AVOID">AVOID</option>
                </select>
                <button className="btn" onClick={() => loadDashboard({ refresh: true })} disabled={loading}>
                  {loading ? 'Scanning...' : 'Refresh Scan'}
                </button>
              </div>

              {screener?.stageCounts && (
                <div className="stage-pills-bar">
                  <button
                    type="button"
                    className={`stage-pill-btn ${stageFilter === 'ALL' ? 'active' : ''}`}
                    onClick={() => { setStageFilter('ALL'); setPage(1); }}
                  >
                    All <span>{screener.totalScanned ?? 0}</span>
                  </button>
                  {[
                    'STAGE_1_TO_2_TRANSITION',
                    'STAGE_2_CONTINUATION_BREAKOUT',
                    'STAGE_2_ADVANCING',
                    'STAGE_2_PULLBACK',
                    'STAGE_1_BASE',
                    'STAGE_3_TOPPING',
                    'STAGE_4_DECLINING'
                  ].map((stKey) => {
                    const isLocked = stKey === 'STAGE_1_TO_2_TRANSITION' && !user;
                    const cnt = screener.stageCounts[stKey] || 0;
                    const meta = getStageMeta(stKey);
                    return (
                      <button
                        key={stKey}
                        type="button"
                        className={`stage-pill-btn ${stageFilter === stKey ? 'active' : ''} ${cnt === 0 ? 'zero' : ''} ${isLocked ? 'locked-pill' : ''}`}
                        onClick={() => {
                          if (isLocked) {
                            setAuthModalMode('login');
                            return;
                          }
                          setStageFilter(stageFilter === stKey ? 'ALL' : stKey);
                          setPage(1);
                        }}
                      >
                        {isLocked ? '🔒 ' : ''}{meta.label} <span>{isLocked ? 'Sign In' : cnt}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {loading && !screener?.rows?.length ? (
                <div className="empty-state">
                  <p className="muted">Scanning {universe.replace('_', ' ')} via Yahoo Finance (yfinance)...</p>
                </div>
              ) : (
                <>
                  {loading && (
                    <div className="small muted" style={{ marginBottom: 8 }}>
                      Refreshing {universe.replace('_', ' ')} scan in background...
                    </div>
                  )}
                  <ScreenerTable
                    rows={pagedRows}
                    sortBy={sortBy}
                    sortDir={sortDir}
                    onSort={toggleSort}
                    onOpenStock={openStock}
                    watchlistSymbols={watchlistSymbols}
                    watchlistSet={watchlistSet}
                    onToggleWatchlist={handleToggleWatchlist}
                    positionsBySymbol={positionsBySymbol}
                    mode="screener"
                    emptyMessage={`No stocks match "${stageFilter === 'ALL' ? 'All Stages' : getStageMeta(stageFilter).label}" with current filters. Try switching universe to All Caps or clicking Reset Filters.`}
                    onResetFilters={() => {
                      setSearch('');
                      setStageFilter('ALL');
                      setActionFilter('ALL');
                      setPage(1);
                    }}
                  />

                  <div className="pagination">
                    <span className="muted small">
                      Showing {pagedRows.length} of {filteredRows.length} stocks (Page {page} / {totalPages})
                    </span>
                    <div>
                      <button className="btn btn-secondary small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>{' '}
                      <button className="btn btn-secondary small" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </>
        )}
        </main>
      </div>

      {authModalMode && (
        <AuthModal
          initialMode={authModalMode}
          onClose={() => setAuthModalMode(null)}
          onSuccess={(firebaseUser) => {
            setUser(firebaseUser);
          }}
        />
      )}

      {orderModal && user && (
        <PaperOrderModal
          user={user}
          symbol={orderModal.symbol}
          initialSide={orderModal.side}
          hintPrice={orderModal.hintPrice}
          cashBalance={paperState.cashBalance}
          heldQty={positionsBySymbol.get(orderModal.symbol)?.quantity || 0}
          onClose={() => setOrderModal(null)}
          onSuccess={handleOrderSuccess}
        />
      )}
    </div>
  );
}
