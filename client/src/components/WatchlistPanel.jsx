import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import ScreenerTable, { getStageMeta } from './ScreenerTable.jsx';

function computeStageCounts(rows = []) {
  const counts = {};
  for (const r of rows) {
    counts[r.stage] = (counts[r.stage] || 0) + 1;
  }
  return counts;
}

export default function WatchlistPanel({
  user = null,
  watchlists = [],
  screenerRowsBySymbol = null,
  positionsBySymbol = null,
  onOpenStock,
  onToggleWatchlist,
  onAddWatchlist,
  onOpenOrder,
  onRequireAuth
}) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState(null);
  const [fetchedAt, setFetchedAt] = useState(null);

  const [newSymbol, setNewSymbol] = useState('');
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('score');
  const [sortDir, setSortDir] = useState('desc');

  const rowsRef = useRef([]);
  rowsRef.current = rows;
  const reqIdRef = useRef(0);

  const watchlistSymbols = useMemo(() => watchlists.map((w) => w.symbol), [watchlists]);
  const watchlistSet = useMemo(() => new Set(watchlistSymbols), [watchlistSymbols]);
  const stageCounts = useMemo(() => computeStageCounts(rows), [rows]);

  // Full refresh across all watchlist symbols (user clicked "Refresh Analysis")
  async function loadFullAnalysis({ force = false } = {}) {
    if (!user || watchlistSymbols.length === 0) {
      setRows([]);
      return;
    }
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await api.analyzeBatch(watchlistSymbols, { refresh: force });
      if (reqId !== reqIdRef.current) return;
      setRows(data.rows || []);
      setFetchedAt(data.fetchedAt || null);
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      setError(err.message);
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }

  // Incremental sync: reuse already-analyzed rows & screener data; only fetch missing symbols
  useEffect(() => {
    if (!user || watchlistSymbols.length === 0) {
      reqIdRef.current += 1;
      setRows([]);
      setLoading(false);
      return;
    }

    const existingMap = new Map(rowsRef.current.map((r) => [r.symbol, r]));
    const nextRows = [];
    const missing = [];

    for (const sym of watchlistSymbols) {
      if (existingMap.has(sym)) {
        nextRows.push(existingMap.get(sym));
      } else if (screenerRowsBySymbol?.has(sym)) {
        nextRows.push(screenerRowsBySymbol.get(sym));
      } else {
        missing.push(sym);
      }
    }

    // Immediately show everything we already have (0ms remove & 0ms screener-reuse add)
    setRows(nextRows);

    if (missing.length === 0) {
      setLoading(false);
      return;
    }

    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    api.analyzeBatch(missing)
      .then((data) => {
        if (reqId !== reqIdRef.current) return;
        const fetched = data?.rows || [];
        const fetchedMap = new Map(fetched.map((r) => [r.symbol, r]));
        setRows((prev) => {
          const prevMap = new Map(prev.map((r) => [r.symbol, r]));
          for (const [k, v] of fetchedMap.entries()) prevMap.set(k, v);
          return watchlistSymbols
            .map((sym) => prevMap.get(sym))
            .filter(Boolean);
        });
        setFetchedAt(data.fetchedAt || null);
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current) return;
        setError(err.message);
      })
      .finally(() => {
        if (reqId === reqIdRef.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, watchlistSymbols.join(',')]);

  async function handleAddSymbol(e) {
    e.preventDefault();
    if (!user) {
      onRequireAuth?.('login');
      return;
    }
    const sym = newSymbol.trim().toUpperCase().replace(/\.NS$/, '');
    if (!sym) return;
    setError(null);
    setNewSymbol('');
    setAdding(true);
    try {
      if (onAddWatchlist) {
        await onAddWatchlist(sym);
      } else {
        await onToggleWatchlist?.(sym);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setAdding(false);
    }
  }

  function handleSort(col) {
    if (sortBy === col) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(col);
      setSortDir('desc');
    }
  }

  const filteredRows = useMemo(() => {
    const q = search.trim().toUpperCase();
    return rows
      .filter((r) => (!q ? true : r.symbol.includes(q)))
      .filter((r) => (stageFilter === 'ALL' ? true : r.stage === stageFilter))
      .sort((a, b) => {
        const av = a[sortBy];
        const bv = b[sortBy];
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        if (typeof av === 'string') return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
        return sortDir === 'asc' ? av - bv : bv - av;
      });
  }, [rows, search, stageFilter, sortBy, sortDir]);

  if (!user) {
    return (
      <div className="panel locked-panel">
        <div className="lock-icon">🔒</div>
        <h3>Personal Watchlist — Sign In Required</h3>
        <p className="muted">
          Create a free account or sign in to save NSE stocks to your personal Firebase watchlist and track their live Weinstein Stage analysis.
        </p>
        <div className="lock-actions">
          <button className="btn" type="button" onClick={() => onRequireAuth?.('login')}>Sign In</button>
          <button className="btn btn-secondary" type="button" onClick={() => onRequireAuth?.('signup')}>Create Account</button>
        </div>
      </div>
    );
  }

  return (
    <div className="panel">
      <div className="panel-header-row">
        <div>
          <h3>My Watchlist ({watchlists.length})</h3>
          <p className="muted small" style={{ margin: 0 }}>
            Live-synced to Firebase Realtime Database for <strong>{user.email}</strong> — full Weinstein Stage &amp; score analysis via yfinance.
          </p>
        </div>
        <button className="btn btn-secondary" type="button" onClick={() => loadFullAnalysis({ force: true })} disabled={loading}>
          {loading ? 'Analyzing...' : '↻ Refresh Analysis'}
        </button>
      </div>

      <form className="inline-form" onSubmit={handleAddSymbol} style={{ marginTop: 12 }}>
        <input
          type="text"
          placeholder="Add NSE symbol (e.g. DMART, TRENT, CDSL)..."
          value={newSymbol}
          onChange={(e) => setNewSymbol(e.target.value.toUpperCase())}
        />
        <button className="btn" type="submit" disabled={adding}>
          {adding ? 'Adding...' : '+ Add to Watchlist'}
        </button>
        {loading && rows.length > 0 && (
          <span className="small muted">Analyzing new stock(s)...</span>
        )}
        {fetchedAt && !loading && (
          <span className="small muted">Updated: {new Date(fetchedAt).toLocaleTimeString()}</span>
        )}
      </form>

      {error && <div className="error-inline">{error}</div>}

      {watchlists.length > 0 && (
        <div className="stage-pills-bar">
          <button
            type="button"
            className={`stage-pill-btn ${stageFilter === 'ALL' ? 'active' : ''}`}
            onClick={() => setStageFilter('ALL')}
          >
            All <span>{rows.length}</span>
          </button>
          {Object.entries(stageCounts).map(([stageKey, cnt]) => {
            const meta = getStageMeta(stageKey);
            return (
              <button
                key={stageKey}
                type="button"
                className={`stage-pill-btn ${stageFilter === stageKey ? 'active' : ''}`}
                onClick={() => setStageFilter(stageFilter === stageKey ? 'ALL' : stageKey)}
              >
                {meta.label} <span>{cnt}</span>
              </button>
            );
          })}
        </div>
      )}

      {watchlists.length > 0 && (
        <div className="controls-bar">
          <input
            type="text"
            placeholder="Filter watchlist..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
            <option value="ALL">All Stages</option>
            <option value="STAGE_1_TO_2_TRANSITION">1→2 Transition</option>
            <option value="STAGE_2_CONTINUATION_BREAKOUT">Stage 2 Breakout</option>
            <option value="STAGE_2_ADVANCING">Stage 2 Advancing</option>
            <option value="STAGE_2_PULLBACK">Stage 2 Pullback</option>
            <option value="STAGE_1_BASE">Stage 1 Base</option>
            <option value="STAGE_3_TOPPING">Stage 3 Topping</option>
            <option value="STAGE_4_DECLINING">Stage 4 Declining</option>
          </select>
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="empty-state">
          <p className="muted">Analyzing your watchlist stocks via yfinance...</p>
        </div>
      ) : (
        <ScreenerTable
          rows={filteredRows}
          sortBy={sortBy}
          sortDir={sortDir}
          onSort={handleSort}
          onOpenStock={onOpenStock}
          watchlistSymbols={watchlistSymbols}
          watchlistSet={watchlistSet}
          onToggleWatchlist={onToggleWatchlist}
          onOpenOrder={onOpenOrder}
          positionsBySymbol={positionsBySymbol}
          mode="watchlist"
          emptyMessage={
            watchlists.length === 0
              ? 'Your watchlist is empty. Add any stock above or click ☆ in the Screener.'
              : 'No watchlist stocks match your current filter.'
          }
          onResetFilters={watchlists.length > 0 ? () => { setSearch(''); setStageFilter('ALL'); } : null}
        />
      )}
    </div>
  );
}
