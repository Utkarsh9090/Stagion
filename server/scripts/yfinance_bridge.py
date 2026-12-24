"""
Deterministic yfinance bridge for StageScope.
Returns pure JSON to stdout for NSE-listed equities (*.NS) and NIFTY 50 (^NSEI).
"""

import json
import sys
import math
from datetime import datetime, timezone
import yfinance as yf


def to_yf_symbol(symbol: str) -> str:
    s = str(symbol or "").strip().upper()
    if s in ("^NSEI", "NIFTY 50", "NIFTY50", "NIFTY"):
        return "^NSEI"
    if s.startswith("^") or s.endswith(".NS") or s.endswith(".BO"):
        return s
    return f"{s}.NS"


def strip_ns(symbol: str) -> str:
    s = str(symbol or "").strip().upper()
    if s == "^NSEI":
        return "NIFTY 50"
    return s[:-3] if s.endswith(".NS") else s


def safe_float(val):
    try:
        f = float(val)
        return None if (math.isnan(f) or math.isinf(f)) else round(f, 4)
    except Exception:
        return None


def market_cap_tier(mcap_inr):
    if mcap_inr is None or mcap_inr <= 0:
        return None
    cr = mcap_inr / 1e7
    if cr >= 20000:
        return "LARGE_CAP"
    if cr >= 5000:
        return "MID_CAP"
    return "SMALL_CAP"


def format_history_df(df, clean_symbol: str, timeframe: str):
    if df is None or df.empty:
        return []
    now_utc = datetime.now(timezone.utc)
    today_iso = now_utc.strftime("%Y-%m-%d")
    current_ym = now_utc.strftime("%Y-%m")
    # Compute Monday of current UTC week
    iso_year, iso_week, iso_day = now_utc.isocalendar()
    # Subtract (iso_day - 1) days to get Monday
    from datetime import timedelta
    current_monday = (now_utc - timedelta(days=iso_day - 1)).strftime("%Y-%m-%d")

    candles = []
    for idx, row in df.iterrows():
        ts = idx.strftime("%Y-%m-%d")
        o = safe_float(row.get("Open"))
        h = safe_float(row.get("High"))
        l = safe_float(row.get("Low"))
        c = safe_float(row.get("Close"))
        v = safe_float(row.get("Volume"))
        if o is None or h is None or l is None or c is None or o <= 0 or h <= 0 or l <= 0 or c <= 0:
            continue
        if h < l:
            continue

        # Determine weekStart / completed flag
        dt = datetime.strptime(ts, "%Y-%m-%d")
        wk_monday = (dt - timedelta(days=dt.weekday())).strftime("%Y-%m-%d")

        if timeframe == "1W":
            is_completed = wk_monday < current_monday or (wk_monday == current_monday and now_utc.weekday() >= 5)
        elif timeframe == "1M":
            is_completed = ts[:7] < current_ym
        else:
            is_completed = ts <= today_iso

        candles.append({
            "symbol": clean_symbol,
            "timeframe": timeframe,
            "timestamp": ts,
            "weekStart": wk_monday,
            "open": round(o, 2),
            "high": round(h, 2),
            "low": round(l, 2),
            "close": round(c, 2),
            "volume": int(v) if v is not None and v >= 0 else None,
            "isCompleted": bool(is_completed),
            "source": "yfinance"
        })
    return candles


def extract_info(ticker, clean_symbol: str, last_close=None, prev_close=None):
    info = {}
    try:
        info = ticker.info or {}
    except Exception:
        info = {}

    mcap = safe_float(info.get("marketCap"))
    mcap_cr = round(mcap / 1e7, 2) if mcap is not None else None
    ltp = safe_float(info.get("currentPrice") or info.get("regularMarketPrice")) or last_close
    prev = safe_float(info.get("previousClose") or info.get("regularMarketPreviousClose")) or prev_close
    change = round(ltp - prev, 2) if (ltp is not None and prev is not None) else None
    pct = round((change / prev) * 100, 2) if (change is not None and prev and prev > 0) else None

    return {
        "symbol": clean_symbol,
        "name": info.get("shortName") or info.get("longName") or clean_symbol,
        "sector": info.get("sector") or None,
        "industry": info.get("industry") or None,
        "marketCap": mcap,
        "marketCapCr": mcap_cr,
        "capTier": market_cap_tier(mcap),
        "ltp": round(ltp, 2) if ltp is not None else None,
        "prevClose": round(prev, 2) if prev is not None else None,
        "change": change,
        "percentChange": pct,
        "volume": safe_float(info.get("volume") or info.get("regularMarketVolume")),
        "fiftyTwoWeekHigh": safe_float(info.get("fiftyTwoWeekHigh")),
        "fiftyTwoWeekLow": safe_float(info.get("fiftyTwoWeekLow")),
        "tickSize": None
    }


def cmd_history(symbol: str, period: str = "2y", interval: str = "1wk", include_info: bool = True):
    yf_sym = to_yf_symbol(symbol)
    clean = strip_ns(yf_sym)
    tf_map = {"1d": "1D", "1wk": "1W", "1mo": "1M"}
    tf = tf_map.get(interval, "1W")

    ticker = yf.Ticker(yf_sym)
    df = ticker.history(period=period, interval=interval, auto_adjust=True)
    candles = format_history_df(df, clean, tf)

    last_close = candles[-1]["close"] if candles else None
    prev_close = candles[-2]["close"] if len(candles) >= 2 else None
    meta = extract_info(ticker, clean, last_close, prev_close) if (include_info and yf_sym != "^NSEI") else {
        "symbol": clean,
        "name": clean,
        "sector": None,
        "marketCapCr": None,
        "capTier": None,
        "ltp": last_close,
        "prevClose": prev_close
    }

    return {
        "symbol": clean,
        "yfSymbol": yf_sym,
        "timeframe": tf,
        "candles": candles,
        "meta": meta,
        "sourceTimestamp": candles[-1]["timestamp"] if candles else None,
        "fetchedAt": datetime.now(timezone.utc).isoformat()
    }


def cmd_quote(symbol: str):
    yf_sym = to_yf_symbol(symbol)
    clean = strip_ns(yf_sym)
    ticker = yf.Ticker(yf_sym)
    df = ticker.history(period="5d", interval="1d", auto_adjust=True)
    candles = format_history_df(df, clean, "1D")
    last_close = candles[-1]["close"] if candles else None
    prev_close = candles[-2]["close"] if len(candles) >= 2 else None
    meta = extract_info(ticker, clean, last_close, prev_close)
    return {
        "symbol": clean,
        "quote": meta,
        "sourceTimestamp": candles[-1]["timestamp"] if candles else None,
        "fetchedAt": datetime.now(timezone.utc).isoformat()
    }


def cmd_search(query: str, max_results: int = 15):
    q = str(query or "").strip()
    if not q:
        return {"query": q, "results": []}
    results = []
    seen = set()
    try:
        s = yf.Search(q, max_results=max_results * 2)
        quotes = getattr(s, "quotes", []) or []
        for item in quotes:
            sym = str(item.get("symbol") or "").upper()
            if not sym.endswith(".NS"):
                continue
            clean = strip_ns(sym)
            if clean in seen:
                continue
            seen.add(clean)
            results.append({
                "symbol": clean,
                "yfSymbol": sym,
                "name": item.get("shortname") or item.get("longname") or clean,
                "sector": item.get("sector") or None,
                "exchange": item.get("exchange") or "NSI"
            })
            if len(results) >= max_results:
                break
    except Exception:
        pass
    return {"query": q, "results": results}


def cmd_batch_history(symbols_csv: str, period: str = "2y", interval: str = "1wk"):
    raw_syms = [s.strip().upper() for s in symbols_csv.split(",") if s.strip()]
    yf_syms = [to_yf_symbol(s) for s in raw_syms]
    tf_map = {"1d": "1D", "1wk": "1W", "1mo": "1M"}
    tf = tf_map.get(interval, "1W")

    if not yf_syms:
        return {"timeframe": tf, "data": {}}

    df = yf.download(
        tickers=yf_syms,
        period=period,
        interval=interval,
        group_by="ticker",
        auto_adjust=True,
        threads=True,
        progress=False
    )

    out = {}
    single = len(yf_syms) == 1
    for yf_sym in yf_syms:
        clean = strip_ns(yf_sym)
        try:
            sub = df if single else df[yf_sym]
            if sub is not None and not sub.empty:
                sub = sub.dropna(subset=["Close"])
                out[clean] = format_history_df(sub, clean, tf)
            else:
                out[clean] = []
        except Exception:
            out[clean] = []

    return {
        "timeframe": tf,
        "data": out,
        "fetchedAt": datetime.now(timezone.utc).isoformat()
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing command"}))
        sys.exit(1)

    cmd = sys.argv[1]
    try:
        if cmd == "history":
            sym = sys.argv[2]
            period = sys.argv[3] if len(sys.argv) > 3 else "2y"
            interval = sys.argv[4] if len(sys.argv) > 4 else "1wk"
            include_info = (sys.argv[5] if len(sys.argv) > 5 else "true").lower() == "true"
            print(json.dumps(cmd_history(sym, period, interval, include_info)))
        elif cmd == "quote":
            sym = sys.argv[2]
            print(json.dumps(cmd_quote(sym)))
        elif cmd == "search":
            q = sys.argv[2] if len(sys.argv) > 2 else ""
            lim = int(sys.argv[3]) if len(sys.argv) > 3 else 15
            print(json.dumps(cmd_search(q, lim)))
        elif cmd == "batch_history":
            syms = sys.argv[2]
            period = sys.argv[3] if len(sys.argv) > 3 else "2y"
            interval = sys.argv[4] if len(sys.argv) > 4 else "1wk"
            print(json.dumps(cmd_batch_history(syms, period, interval)))
        else:
            print(json.dumps({"error": f"Unknown command: {cmd}"}))
            sys.exit(1)
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
