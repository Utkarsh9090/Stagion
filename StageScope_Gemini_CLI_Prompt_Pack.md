# Gemini CLI Build Prompt Pack — StageScope

Use this with the `PRD.md` in the project root. Work phase by phase. Do not ask Gemini CLI to build the entire product in one giant prompt.

## Before starting

1. Create a new folder, for example `D:\Workspace\Projects\StageScope`.
2. Put `PRD.md` in the root.
3. Open PowerShell in that folder and start Gemini CLI.
4. Paste Prompt 0 first. Review its report before allowing implementation.

---

## Prompt 0 — Read requirements and inspect the NSE MCP (NO CODING)

You are the lead engineer for StageScope. Read `PRD.md` completely.

Do not write application code yet.

First inspect the configured MCP servers and discover the actual NSE MCP tools available in this Gemini CLI environment. For every relevant tool, document:
- exact tool name and description
- exact input schema
- response structure and representative sanitized output
- whether it returns historical OHLCV, weekly/daily candles, quote, index data, sector indices, market depth/order book, news/corporate announcements, breadth, timestamps, delay metadata
- rate limits, pagination, and streaming/polling behavior if documented

Do not invent tools, fields, endpoints, or data. Do not use another market-data provider, NSE website scraping, or unofficial APIs.

Create `docs/NSE_MCP_CAPABILITIES.md` with a capability matrix: SUPPORTED / PARTIAL / NOT SUPPORTED / UNKNOWN. Include evidence and limitations.

Then produce:
1. feasibility report against every PRD feature;
2. blockers and decisions needed;
3. proposed exact data mapping into the PRD's normalized Candle/DataStatus models;
4. a safe implementation plan.

Stop after the report. Wait for my approval before coding.

## Prompt 1 — Project foundation and engineering rules

Read `PRD.md`, `docs/NSE_MCP_CAPABILITIES.md`, and create a root `GEMINI.md`.

The `GEMINI.md` must enforce:
- Follow PRD scope and phase gates.
- NSE MCP is the only market-data source.
- Never invent prices, OHLCV, order-book depth, news, timestamps, or MCP tool names.
- Never scrape NSE or bypass authentication/licensing.
- Keep all secrets server-side; never commit `.env`.
- Strategy calculations must be deterministic code, not LLM guesses.
- Every signal must have machine-readable evidence.
- Use completed weekly candles for confirmed classifications.
- Missing data must become N/A / DATA_INSUFFICIENT, never a pass.
- No broker execution or order placement in MVP.
- Do not silently change formulas or scoring weights.
- Write tests for each calculation.
- Keep code modular, readable, and beginner-maintainable. Explain commands and important decisions in README.
- Use JavaScript for the initial stack unless a dependency strictly requires otherwise.

Set up the monorepo described in the PRD with React + Vite client and Node.js + Express server. Use plain CSS or CSS modules; do not introduce a large UI framework without asking. Add health endpoint, lint/test scripts, `.env.example`, and README. Do not implement strategy logic yet.

Before finishing, run the available install/build/test commands and report exact results. Do not claim a command passed unless it was run.

## Prompt 2 — Define normalized schemas and NSE adapter

Read the MCP capability report and inspect actual tool schemas again if needed.

Implement:
- normalized Candle and DataStatus schemas;
- `NseMcpClient` using only the actual discovered MCP integration mechanism;
- `NseMcpAdapter` to map raw responses into normalized models;
- capability endpoint `GET /api/data/capabilities`;
- health/data-health endpoint;
- robust validation, timeout handling, retries within documented limits, and structured errors.

Do not assume an MCP tool can be called directly from the web server. Verify the actual runtime architecture. If Gemini CLI's MCP connection is only available to the coding agent and not the deployed application, STOP and explain the gap. Do not fake a runtime bridge. Propose the smallest compliant way to run an MCP client/server integration while keeping NSE MCP the only data source.

Add sanitized adapter tests using fixtures based on real observed response shapes. Do not include credentials or personal data in fixtures.

## Prompt 3 — Build and test the weekly indicator engine

Implement pure, deterministic JavaScript functions in `server/src/services/indicators/`:
1. weekly candle normalization/aggregation only if actual input supports it;
2. 30-week SMA;
3. 30-week MA slope using the PRD's default four-week comparison and configurable thresholds;
4. weekly volume average and breakout volume ratio, excluding the breakout candle from its baseline;
5. Mansfield RS using aligned stock and Nifty 50 weekly closes and a 52-week average of the relative ratio.

Requirements:
- Use completed candles for confirmed signals.
- Handle missing, duplicate, out-of-order, zero, and invalid data safely.
- Return values plus input timestamps and availability metadata.
- Never fill missing market data with made-up values.
- Add unit tests for normal, edge, and insufficient-history cases.
- Add a short `docs/STRATEGY_RULES.md` explaining each formula and assumptions.

Do not build UI in this phase. Run tests and report results.

## Prompt 4 — Implement Weinstein stage detection

Implement the stage engine as deterministic, configurable heuristics, not an LLM classification.

Support:
- Stage 1 base;
- Stage 1-to-2 transition;
- Stage 2 advancing;
- Stage 2 pullback;
- Stage 2 continuation breakout;
- Stage 3 topping;
- Stage 4 declining;
- Unclassified / insufficient data.

Use price vs MA30, MA slope, swing structure, support/resistance, volume, and RS where available. Price above MA30 alone must never be enough for Stage 2 or BUY.

For each classification, return:
- stage and confidence/coverage (do not call it probability);
- base high/low and detection window;
- swing-high/swing-low evidence;
- MA30 value/slope;
- volume and RS status;
- exact rule IDs, actual values, expected conditions, and reasons.

Build synthetic test fixtures with clearly labelled synthetic data. Never mix synthetic fixtures with live production data. Test false breakouts, incomplete weekly candles, flat MA, falling MA, missing RS, and market/sector gate failures.

Do not create buy/sell execution code.

## Prompt 5 — Implement transparent scoring and trade-plan calculations

Implement the PRD scoring model:
- stage/MA: 25;
- Mansfield RS: 20;
- breakout structure: 15;
- volume: 15;
- market/sector alignment: 15;
- overhead resistance: 10.

Make missing data N/A and expose score coverage. Document the normalization method. Market/sector hard blocks must override the score. Stage 1 and Stage 4 must never generate a long BUY_CANDIDATE.

Implement research-only plan calculations:
- trigger level;
- structural invalidation;
- stop reference and tick buffer if tick size is available;
- risk per share;
- optional 50/50 tranche planning;
- user-entered risk amount and position sizing.

Do not place orders, connect to a broker, or invent account balance. Add unit tests and evidence records for every decision.

## Prompt 6 — Backend APIs, caching, and weekly scan job

Implement PRD API routes:
- market overview;
- sectors;
- screener;
- stock detail;
- candles;
- analysis;
- order book only if MCP supports it;
- news only if MCP supports it;
- watchlists and trade plans after database setup.

Add caching and refresh policies that respect actual MCP rate limits. Record source timestamps and fetched timestamps. Weekly stage scan must use completed weekly candles. Any current-week preview must be marked provisional.

If a requested API depends on an unsupported MCP capability, return a structured `CAPABILITY_UNAVAILABLE` response. Do not use placeholder market values.

Add integration tests using sanitized fixtures. Keep all MCP calls on the server side.

## Prompt 7 — Build the frontend dashboard and screener

Build the React UI according to the PRD:
- light-first, minimal, classic research-terminal style;
- dashboard with market stage, sector overview, stage counts, top candidates, data-health status;
- ranking table with symbol, sector, weekly close, MA30 distance/slope, stage, Mansfield RS, breakout volume ratio, overhead resistance, score, coverage, action, timestamp;
- search, sorting, filtering, pagination;
- clear PASS / FAIL / N/A explanations;
- responsive desktop-first layout.

Use backend APIs only. Do not calculate separate, conflicting indicators in the browser. Do not hardcode stocks or market values as production data. If you need UI fixtures, label them DEMO DATA and isolate them from production.

## Prompt 8 — Add TradingView chart integration

First check whether official TradingView Advanced Charts access and license are available in this project. Do not download the library from unofficial mirrors or commit restricted library files to a public repository.

Implement a chart datafeed that obtains candle data from the backend, where the backend uses only NSE MCP. The weekly chart is the default.

Display:
- weekly candlesticks;
- volume;
- 30-week SMA;
- detected base support/resistance;
- breakout markers;
- stage annotations;
- data timestamp/status.

If Advanced Charts is not available, use the PRD-approved fallback and explain its limitations. Never claim live charting unless the MCP source and datafeed actually provide real-time updates. Verify chart candle and MA values against backend calculations.

## Prompt 9 — Stock detail, order book, news, and watchlists

Build the stock detail page with:
- chart;
- stage and score summary;
- rule evidence;
- stage history;
- trade-plan panel;
- watchlist actions.

Add order-book panel only if the NSE MCP capability report proves the available depth level. Label it precisely (best bid/ask, 5-level, 20-level, full order book). Add news/corporate announcements only if NSE MCP exposes them. Otherwise display a calm “Not provided by configured NSE MCP” state.

Do not add external news or market-data services. Do not invent headlines or depth levels.

## Prompt 10 — Alerts, journal, validation, and release readiness

Implement in-app alerts and trade-plan journal from the PRD. Alerts should trigger from recorded rule events and completed weekly candles by default.

Run:
- unit tests;
- API integration tests;
- frontend build;
- lint/type checks if configured;
- data-quality tests;
- manual calculation checks on selected symbols using the same source candles.

Review for:
- look-ahead bias;
- incomplete weekly candles used as confirmed signals;
- missing data treated as positive;
- duplicate or stale candles;
- AI explanations unsupported by evidence;
- exposed credentials;
- misleading “live” labels;
- unlicensed data display;
- accidental broker execution.

Create `docs/RELEASE_CHECKLIST.md` and update README with setup, environment variables, MCP runtime requirements, limitations, and run commands. Report exact tests and build commands executed, failures, and unresolved risks. Do not claim production readiness if data licensing, MCP runtime connectivity, or TradingView access remains unresolved.

---

## How to work with Gemini CLI

- Run one phase prompt at a time.
- Review generated files and diffs after each phase.
- Do not approve the next phase while the current phase has failing tests or unresolved architecture blockers.
- If Gemini proposes a different market-data provider, reject that change.
- If the actual NSE MCP cannot provide a required field, keep the feature unavailable rather than fabricating data.
- Keep `PRD.md`, `GEMINI.md`, and `docs/NSE_MCP_CAPABILITIES.md` in the project root/docs and commit them with the source.
