# StageScope Release Checklist

## Verification Summary
- **Unit Tests**: `npm test` — 14 / 14 passed (`adapter`, `indicators`, `stage-and-scoring`).
- **Frontend Production Build**: `npm run build` — succeeded cleanly (`client/dist/`).
- **Live NSE MCP Integration**:
  - `nse-bhavcopy` (`https://mcp.nseindia.in/bhavcopy/cm/mcp`): healthy (`200 OK` via Node `fetch`).
  - `nse-cmmkt` (`https://mcp.nseindia.in/cmmkt/mcp`): healthy (`200 OK` via Node `fetch`).
  - Verified 3-month backward pagination via `endDate` on `get_stock_history` (`RELIANCE` returned 100% score coverage: MA30, 4-week slope, 52-week Mansfield RS, volume ratio, and base levels).
  - Both MCP endpoints configured in `C:\Users\Utkarsh\.gemini\config\mcp_config.json`.

## Guardrail Review
- **Look-ahead bias**: Completed weekly candles only (`isCompleted: true`); current incomplete week marked provisional.
- **Missing data**: Mapped to `null` / `N/A` / `DATA_INSUFFICIENT`; reduces coverage instead of passing.
- **Unsupported features**: Order book depth and news headlines return structured `CAPABILITY_UNAVAILABLE`.
- **No broker execution**: Research-only trade-plan calculator only.
- **Charting**: Uses TradingView Lightweight Charts (official Apache-2.0 open-source library) since commercial Advanced Charts license is not configured.
- **Data disclaimer**: Quotes and snapshots are delayed (not tick-by-tick real-time). Bhavcopy history is unadjusted for splits/bonuses.
