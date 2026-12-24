# GEMINI.md — StageScope Engineering Rules

1. **Follow Phase Gates**: Build and verify each phase (schema/adapter -> indicators -> stage detection -> scoring/trade plan -> APIs/cache -> frontend -> chart -> detail/alerts/verification) with passing tests before moving forward.
2. **yfinance Data Source (User-Directed)**: Yahoo Finance via Python `yfinance` (`*.NS` for NSE equities, `^NSEI` for NIFTY 50) is the configured market-data source, replacing NSE MCP per user direction. Always use `auto_adjust=True` for split/bonus-adjusted OHLCV.
3. **No Fabricated Data**: Never invent prices, OHLCV, order-book depth, news, timestamps, or MCP tool names.
4. **Secrets & Security**: Keep all secrets/config server-side; never commit `.env`.
5. **Deterministic Calculations**: All indicator, Weinstein stage, scoring, and trade-plan calculations must be pure, deterministic JavaScript functions — never LLM guesses.
6. **Machine-Readable Evidence**: Every stage classification and score must include exact rule IDs, actual values, expected conditions, and reasons.
7. **Completed Weekly Candles**: Confirmed classifications and weekly scans must use **completed** weekly candles only. Any current-week preview must be explicitly marked `provisional` (`isCompleted: false`).
8. **Missing Data Handling**: Missing or insufficient data must become `N/A` / `DATA_INSUFFICIENT`, never a pass or zero-filled value.
9. **Research-Only (No Execution)**: No broker execution, order placement, or invented account balances.
10. **Unsupported Capabilities**: Features not provided by NSE MCP (such as order-book depth or news headlines) must return structured `CAPABILITY_UNAVAILABLE` responses and display calm unavailable states.
11. **Testing & Maintainability**: Write unit and integration tests for every calculation and adapter. Keep code modular, readable, and beginner-maintainable using JavaScript (React + Vite client, Node.js + Express server, plain CSS).
