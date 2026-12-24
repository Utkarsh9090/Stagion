# StageScope Strategy Rules & Indicator Formulas

All indicators and Weinstein stage classifications are pure, deterministic JavaScript functions operating on **completed weekly candles** (`Mon–Fri` aggregated from official NSE Bhavcopy daily OHLCV).

## 1. 30-Week Simple Moving Average (MA30)
- `MA30(t) = (Close(t) + Close(t-1) + ... + Close(t-29)) / 30`
- Requires at least 30 completed weekly candles.

## 2. 30-Week MA Slope
- Default comparison window: **4 completed weeks**.
- `SlopePct(t) = ((MA30(t) - MA30(t-4)) / MA30(t-4)) * 100`
- Classification (configurable):
  - `RISING`: `SlopePct >= +0.25%`
  - `FALLING`: `SlopePct <= -0.25%`
  - `FLAT`: between `-0.25%` and `+0.25%`

## 3. Breakout Volume Ratio
- Baseline excludes the breakout/latest week to avoid self-dilution.
- `AvgBaselineVol = mean(Volume(t-1) ... Volume(t-10))`
- `VolumeRatio = Volume(t) / AvgBaselineVol`
- Strong breakout confirmation threshold: `>= 1.5x` (full points at `>= 2.0x`).

## 4. Mansfield Relative Strength (RS)
- Stock and benchmark (`NIFTY 50`) completed weekly candles are aligned strictly by `weekStart`.
- `Ratio(t) = StockClose(t) / Nifty50Close(t)`
- `MansfieldRS(t) = ((Ratio(t) / SMA_52(Ratio)(t)) - 1) * 100`
- Requires at least 52 aligned completed weekly candles.
- Positive (`> 0`) means the stock is outperforming its 52-week average relative ratio vs Nifty 50.

## 5. Missing Data & Provisional Week Rule
- Any incomplete current-week candle has `isCompleted: false` and is flagged `PROVISIONAL`.
- Confirmed classifications and weekly scans exclude provisional candles.
- Missing data never evaluates as a `PASS` or zero; it becomes `N/A` / `DATA_INSUFFICIENT`.
