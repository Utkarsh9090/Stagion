# NSE MCP Capabilities Report — StageScope

**Inspected Endpoints (Official NSE Streamable HTTP MCP Servers):**
1. **NSE Bhavcopy MCP (`nse-bhavcopy`)**: `https://mcp.nseindia.in/bhavcopy/cm/mcp` (`nse-bhavcopy-redis-mcp v1.0.0`, 25 tools)
2. **NSE CM Market MCP (`nse-cmmkt`)**: `https://mcp.nseindia.in/cmmkt/mcp` (18 tools)

Configured in Antigravity global MCP config (`~/.gemini/config/mcp_config.json`) as Streamable HTTP servers. Both endpoints accept standard JSON-RPC 2.0 `POST` requests with `Content-Type: application/json` and `Accept: application/json, text/event-stream`. No API key or authentication is required.

> [!NOTE]
> Raw `curl.exe` User-Agent requests are blocked (`403 Forbidden` via AkamaiGHost), whereas standard Node.js `fetch` / MCP Streamable HTTP clients connect with `200 OK`.

---

## Capability Matrix

| Capability | Status | Source Server & Tool(s) | Evidence & Limitations |
| :--- | :--- | :--- | :--- |
| **Historical Daily OHLCV (Equities)** | **SUPPORTED** | `nse-bhavcopy`: `get_stock_history(symbol, months, endDate)` | Returns daily `open`, `high`, `low`, `close`, `prevClose`, `ltp`, `volume`, `totalTradedValue`, `date` (`yyyy-MM-dd`). Hot tier caches 2 years; cold tier up to 5 years. **Unadjusted** for splits/bonuses. |
| **Historical Weekly OHLCV** | **PARTIAL** | Derived from `get_stock_history` / `get_index_history` | Server returns daily candles only. Backend must deterministically aggregate Mon–Fri (IST) trading days into weekly candles, marking the current incomplete week as `provisional` and using only completed weeks for confirmed signals. |
| **Benchmark & Sector Index History** | **SUPPORTED** | `nse-bhavcopy`: `get_index_history(indexName, months, endDate)` | Returns daily `open`, `high`, `low`, `close`, `pointsChange`, `pctChange`, `volume`, `turnoverCr`, `pe`, `pb`, `divYield`, `date` for `NIFTY 50` and sectoral indices. |
| **Live / Near-Real-Time Quotes** | **SUPPORTED** | `nse-cmmkt`: `cm_get_stock_quote(symbol)` | Returns `openPrice`, `highPrice`, `lowPrice`, `preClosePrice`, `lastTradedPrice`, `change`, `perChange`, `volume`, `value`, `fiftyTwoWeekHigh`, `fiftyTwoWeekLow`, `perChange30d`, `latestTimestamp`, `updatedAt`. Lagged ~1–3 min during market hours; static after close. |
| **Live Index & Sector Snapshots** | **SUPPORTED** | `nse-cmmkt`: `cm_get_live_indices(group, nameFilter)`, `cm_get_index_quote(indexName)` | Covers ~140 indices across `derivatives`, `broad`, `sectoral`, `strategy`, `thematic`, `fixed_income` with `nseTimestamp` and `updatedAt`. |
| **Stock Universe & Index Constituents** | **SUPPORTED** | `nse-cmmkt`: `cm_get_live_market_data(index)`, `cm_get_equity_stocks(limit, symbolFilter)`<br>`nse-bhavcopy`: `nse_lookup_symbol(query)`, `search_symbols(query)` | Can list index constituents (e.g. `NIFTY 50`, `NIFTY 500`) and ~1500–5000 NSE equities. |
| **Market Breadth & Mood** | **SUPPORTED** | `nse-bhavcopy`: `get_market_breadth(date)`, `get_market_mood(date)` | Provides advance/decline counts, India VIX level/direction, and index breadth. |
| **Corporate Actions (Splits/Bonus)** | **SUPPORTED** | `nse-bhavcopy`: `get_corporate_actions(symbol, fromDate, toDate)` | Useful for flagging unadjusted price drops caused by splits/bonuses. |
| **Data Freshness / Health** | **SUPPORTED** | `nse-cmmkt`: `cm_get_data_status()`, `cm_get_allstocks_status()`<br>`nse-bhavcopy`: `get_cache_status()` | Exposes `lastCrawled`, `crawlIntervalMinutes` (5m), `redisTtlMinutes` (15m), and cache status. |
| **Order Book / Market Depth** | **NOT SUPPORTED** | None | Neither NSE MCP server exposes bid/ask depth or L2/L3 order book. Must return `CAPABILITY_UNAVAILABLE`. |
| **News / Corporate Announcements** | **NOT SUPPORTED** | None | Neither NSE MCP server exposes news headlines or exchange announcements. Must display "Not provided by configured NSE MCP". |
| **Tick Size Metadata** | **NOT SUPPORTED** | None | Not returned in quote or history payloads. Stop-reference tick buffer is omitted when unavailable. |

---

## Key Tool Schemas (Verified)

### `nse-bhavcopy` (`https://mcp.nseindia.in/bhavcopy/cm/mcp`)
- `get_stock_history({ symbol: string, months: integer, endDate: string })`
- `get_index_history({ indexName: string, months: integer, endDate: string })`
- `get_stock_vs_index({ symbol: string, indexName: string, months: integer, date: string })`
- `get_corporate_actions({ symbol: string, fromDate: string, toDate: string })`
- `get_market_breadth({ date: string })`
- `get_market_mood({ date: string })`
- `get_52_week_high_low({ symbol: string })`
- `get_volume_analysis({ symbol: string, days: integer })`
- `get_bulk_quote({ symbols: string[] })`
- `nse_lookup_symbol({ query: string })`

### `nse-cmmkt` (`https://mcp.nseindia.in/cmmkt/mcp`)
- `cm_get_stock_quote({ symbol: string })`
- `cm_get_live_indices({ group: string, nameFilter: string })`
- `cm_get_index_quote({ indexName: string })`
- `cm_get_live_market_data({ index: string })`
- `cm_get_equity_stocks({ limit: integer, symbolFilter: string })`
- `nse_get_market_movers({ indexName: string, limit: integer })`
- `cm_get_data_status({})`
- `cm_get_allstocks_status({})`

---

## Normalized Data Mapping

1. **Normalized Candle (`Candle`)**:
   - `symbol`: `string`
   - `timeframe`: `'1D' | '1W'`
   - `timestamp`: ISO date string (`yyyy-MM-dd` for daily; week-ending Friday `yyyy-MM-dd` for weekly)
   - `open`, `high`, `low`, `close`, `volume`: `number`
   - `isCompleted`: `boolean` (`true` for historical daily & completed Mon–Fri weeks; `false` for in-progress current week)
   - `source`: `'nse-bhavcopy'`
2. **Normalized DataStatus (`DataStatus`)**:
   - `available`: `boolean`
   - `status`: `'OK' | 'PROVISIONAL' | 'STALE' | 'DATA_INSUFFICIENT' | 'CAPABILITY_UNAVAILABLE'`
   - `sourceTimestamp`: `string | null` (from `nseTimestamp` / `latestTimestamp` / candle `date`)
   - `fetchedAt`: ISO UTC timestamp
   - `isDelayed`: `boolean` (always `true` for NSE MCP snapshots/EOD)
   - `warnings`: `string[]`
