import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { addUserWatchlistItem } from '../services/userDb.js';
import ScreenerTable, { getStageMeta } from './ScreenerTable.jsx';

export default function WatchlistPanel({
  user = null,
  watchlists = [],
  onOpenStock,
  onToggleWatchlist,
  onRefreshLists,
  onRequireAuth
}) {
  const [rows, setRows] = useState([]);
  const [stageCounts, setStageCounts] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [fetchedAt, setFetchedAt] = useState(null);

  const [newSymbol, setNewSymbol] = useState('');
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('score');
  const [sortDir, setSortDir] = useState('desc');

  const watchlistSymbols = useMemo(() => watchlists.map((w) => w.symbol), [watchlists]);

  async function loadAnalysis() {
    if (!user || watchlistSymbols.length === 0) {
      setRows([]);
      setStageCounts({});
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await api.analyzeBatch(watchlistSymbols);
      setRows(data.rows || []);
      setStageCounts(data.stageCounts || {});
      setFetchedAt(data.fetchedAt || null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAnalysis();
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
    try {
      await addUserWatchlistItem(user.uid, sym);
      setNewSymbol('');
      await onRefreshLists();
    } catch (err) {
      setError(err.message);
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
            Synced privately to Firebase for <strong>{user.email}</strong> — full Weinstein Stage &amp; score analysis via yfinance.
          </p>
        </div>
        <button className="btn btn-secondary" type="button" onClick={loadAnalysis} disabled={loading}>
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
        <button className="btn" type="submit">+ Add to Watchlist</button>
        {fetchedAt && (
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
          onToggleWatchlist={onToggleWatchlist}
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
