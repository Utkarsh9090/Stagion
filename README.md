# StageScope — NSE Weinstein Stage & Capacity-to-Move Research Platform

StageScope analyzes NSE-listed Indian equities using **deterministic Weinstein Stage Analysis** (30-week SMA, MA30 slope, breakout volume ratio, Mansfield RS vs NIFTY 50, base structure, and market regime gating) powered exclusively by **official NSE MCP servers**:

- **NSE Bhavcopy MCP**: `https://mcp.nseindia.in/bhavcopy/cm/mcp` (historical daily OHLCV, breadth, corporate actions)
- **NSE CM Market MCP**: `https://mcp.nseindia.in/cmmkt/mcp` (near real-time snapshots, index constituents, sectoral indices)

> **Research-Only Disclaimer**: StageScope is for educational and research purposes only. It does **not** connect to any broker, place orders, or provide investment advice.

## Quick Start

```powershell
# 1. Install all workspace dependencies
npm install

# 2. Run unit tests
npm test

# 3. Build frontend
npm run build

# 4. Start backend (http://localhost:3001) and frontend (http://localhost:5173)
npm run dev
```

Or run them separately in two terminals:
```powershell
npm run dev:server
npm run dev:client
```

## Project Structure

- `server/` — Node.js + Express API, official NSE MCP Streamable HTTP client/adapter, deterministic indicator/stage/scoring/trade-plan engines, TTL cache, and JSON persistence for watchlists/journal/alerts.
- `client/` — React + Vite + plain CSS research terminal with TradingView Lightweight Charts (Apache-2.0 fallback).
- `docs/NSE_MCP_CAPABILITIES.md` — Verified capability matrix of both official NSE MCP servers.
- `docs/STRATEGY_RULES.md` — Exact formulas for MA30, slope, breakout volume ratio, and Mansfield RS.
- `docs/RELEASE_CHECKLIST.md` — Verification results and known limitations.
- `GEMINI.md` — Engineering guardrails.
