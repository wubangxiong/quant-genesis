"""向量化技术指标（NumPy）：全部基于真实前复权日线计算，无前视泄漏。"""
import numpy as np


def sma(x, n):
    n = int(n)
    out = np.full(len(x), np.nan)
    if n <= 0 or len(x) < n:
        return out
    cs = np.cumsum(np.insert(x, 0, 0.0))
    out[n - 1:] = (cs[n:] - cs[:-n]) / n
    return out


def ema(x, n):
    n = int(n)
    out = np.full(len(x), np.nan)
    if n <= 0 or len(x) == 0:
        return out
    k = 2.0 / (n + 1.0)
    out[0] = x[0]
    for i in range(1, len(x)):
        out[i] = x[i] * k + out[i - 1] * (1 - k)
    # 前 n-1 根置空，避免未收敛值参与信号
    if n > 1:
        out[:n - 1] = np.nan
    return out


def macd(close, fast=12, slow=26, signal=9):
    ef, es = ema(close, fast), ema(close, slow)
    dif = ef - es
    # DEA 基于 DIF 有效部分计算
    dea = np.full(len(close), np.nan)
    valid = np.where(~np.isnan(dif))[0]
    if len(valid):
        s = valid[0]
        dea[s:] = ema(dif[s:], signal)
    hist = (dif - dea) * 2.0
    return dif, dea, hist


def rsi(close, n=14):
    n = int(n)
    out = np.full(len(close), np.nan)
    if len(close) <= n:
        return out
    diff = np.diff(close, prepend=close[0])
    up = np.where(diff > 0, diff, 0.0)
    dn = np.where(diff < 0, -diff, 0.0)
    au = sma(up, n)
    ad = sma(dn, n)
    rs = np.divide(au, ad, out=np.full_like(au, np.inf), where=ad > 0)
    out = 100.0 - 100.0 / (1.0 + rs)
    out[np.isnan(au)] = np.nan
    return out


def boll(close, n=20, k=2.0):
    mid = sma(close, n)
    std = np.full(len(close), np.nan)
    for i in range(n - 1, len(close)):
        std[i] = np.std(close[i - n + 1:i + 1])
    up = mid + k * std
    dn = mid - k * std
    return up, mid, dn


def atr(high, low, close, n=14):
    n = int(n)
    out = np.full(len(close), np.nan)
    if len(close) < 2:
        return out
    prev = np.roll(close, 1)
    prev[0] = close[0]
    tr = np.maximum(high - low, np.maximum(np.abs(high - prev), np.abs(low - prev)))
    tr[0] = high[0] - low[0]
    out = sma(tr, n)
    return out


def donchian(high, low, n=20):
    n = int(n)
    up = np.full(len(high), np.nan)
    dn = np.full(len(low), np.nan)
    for i in range(n - 1, len(high)):
        # 不含当日，避免用当日高点判断突破
        if i >= n:
            up[i] = np.max(high[i - n:i])
            dn[i] = np.min(low[i - n:i])
    return up, dn


def compute_all(klines):
    """klines: [{date,open,high,low,close,volume}] -> np 数组字典（含衍生指标缓存）。"""
    close = np.array([b["close"] for b in klines], dtype=float)
    open_ = np.array([b["open"] for b in klines], dtype=float)
    high = np.array([b["high"] for b in klines], dtype=float)
    low = np.array([b["low"] for b in klines], dtype=float)
    vol = np.array([b["volume"] for b in klines], dtype=float)
    d = {
        "date": [b["date"] for b in klines],
        "open": open_, "high": high, "low": low, "close": close, "volume": vol,
        "ma5": sma(close, 5), "ma10": sma(close, 10),
        "ma20": sma(close, 20), "ma60": sma(close, 60),
        "vma5": sma(vol, 5), "vma20": sma(vol, 20),
        "rsi6": rsi(close, 6), "rsi14": rsi(close, 14),
        "atr14": atr(high, low, close, 14),
        "boll20": boll(close, 20, 2.0),
        "donchian20": donchian(high, low, 20),
        "donchian55": donchian(high, low, 55),
        "macd": macd(close, 12, 26, 9),
        "pct": np.concatenate(([0.0], np.diff(close) / np.maximum(close[:-1], 1e-9))),
    }
    return d
