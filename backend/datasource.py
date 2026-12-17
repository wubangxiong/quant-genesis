"""真实行情数据源：腾讯前复权日线 + 腾讯实时报价 + 新浪股票列表（带重试/限流/缓存/回退）。

无任何随机生成数据；任何接口失败会抛 DataSourceError，由上层明确标记状态。
"""
import json
import threading
import time
from datetime import datetime

import requests

from db import execute, executemany, query

_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) QuantGenesis/1.0"
_session = requests.Session()
_session.headers.update({"User-Agent": _UA})
_rate_lock = threading.Lock()
_last_req = [0.0]
MIN_INTERVAL = 0.12  # 约 8 次/秒，避免被限流


class DataSourceError(Exception):
    pass


def _throttle():
    with _rate_lock:
        wait = _last_req[0] + MIN_INTERVAL - time.time()
        if wait > 0:
            time.sleep(wait)
        _last_req[0] = time.time()


def _get(url, encoding=None, retries=3, timeout=12):
    err = None
    for i in range(retries):
        _throttle()
        try:
            r = _session.get(url, timeout=timeout)
            if r.status_code == 200:
                if encoding:
                    r.encoding = encoding
                return r.text
            err = f"HTTP {r.status_code}"
        except Exception as e:  # noqa: BLE001
            err = str(e)
        time.sleep(0.6 * (i + 1))
    raise DataSourceError(f"请求失败 {url.split('?')[0]} -> {err}")


# ---------- 腾讯前复权日线 ----------
def fetch_kline_remote(symbol, count=650):
    """返回 [{date, open, high, low, close, volume}] 按日期升序。"""
    url = f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={symbol},day,,,{count},qfq"
    txt = _get(url)
    try:
        data = json.loads(txt)
    except Exception as e:
        raise DataSourceError(f"日线 JSON 解析失败 {symbol}: {e}") from e
    node = (data.get("data") or {}).get(symbol) or {}
    rows = node.get("qfqday") or node.get("day") or []
    out = []
    for r in rows:
        if not isinstance(r, (list, tuple)) or len(r) < 6:
            continue
        try:
            out.append({
                "date": str(r[0])[:10],
                "open": float(r[1]), "close": float(r[2]),
                "high": float(r[3]), "low": float(r[4]),
                "volume": float(r[5]),
            })
        except (TypeError, ValueError):
            continue
    if not out:
        raise DataSourceError(f"无日线数据 {symbol}")
    # 去重 + 排序 + 校验 OHLC 合法性
    seen = {}
    for b in out:
        if b["open"] > 0 and b["close"] > 0 and b["high"] >= b["low"]:
            seen[b["date"]] = b
    return [seen[d] for d in sorted(seen)]


def get_kline(symbol, count=650, allow_remote=True):
    """优先读 SQLite 缓存；缓存不足或过期才请求远端并回写。"""
    rows = query(
        "SELECT date,open,high,low,close,volume FROM klines WHERE symbol=? ORDER BY date DESC LIMIT ?",
        (symbol, count),
    )
    rows = rows[::-1]
    if rows and len(rows) >= count:
        return rows, "cache"
    if not rows and not allow_remote:
        raise DataSourceError(f"无缓存行情 {symbol}")
    # 缓存少于需求：从远端拉取更完整数据
    try:
        fresh = fetch_kline_remote(symbol, max(count, 650))
    except DataSourceError:
        if rows:
            return rows, "cache-stale"
        raise
    executemany(
        "INSERT INTO klines(symbol,date,open,high,low,close,volume) VALUES(?,?,?,?,?,?,?) "
        "ON CONFLICT(symbol,date) DO UPDATE SET open=excluded.open,high=excluded.high,low=excluded.low,"
        "close=excluded.close,volume=excluded.volume",
        [(symbol, b["date"], b["open"], b["high"], b["low"], b["close"], b["volume"]) for b in fresh],
    )
    return fresh[-count:], "remote"


# ---------- 腾讯实时报价 ----------
def fetch_quotes(symbols):
    """批量实时报价，返回 {symbol: {name, price, prev_close, open, high, low, volume, amount, pct, time}}。"""
    out = {}
    if not symbols:
        return out
    for i in range(0, len(symbols), 50):
        chunk = symbols[i:i + 50]
        txt = _get("https://qt.gtimg.cn/q=" + ",".join(chunk), encoding="gbk")
        for line in txt.strip().split(";"):
            line = line.strip()
            if not line.startswith("v_"):
                continue
            try:
                key, val = line.split("=", 1)
                sym = key[2:]
                p = val.strip().strip('"').split("~")
                if len(p) < 38:
                    continue
                price = float(p[3] or 0)
                prev = float(p[4] or 0)
                out[sym] = {
                    "symbol": sym, "name": p[1], "price": price, "prev_close": prev,
                    "open": float(p[5] or 0), "high": float(p[33] or 0), "low": float(p[34] or 0),
                    "volume": float(p[6] or 0), "amount": float(p[37] or 0),
                    "change": float(p[31] or 0), "pct": float(p[32] or 0) if p[32] else (
                        round((price / prev - 1) * 100, 2) if prev else 0.0),
                    "time": p[30] if len(p) > 30 else "",
                }
            except Exception:
                continue
    return out


# ---------- 新浪股票列表 ----------
def fetch_sina_node(node, page=1, num=100, sort="symbol", asc=1):
    url = (
        "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
        f"Market_Center.getHQNodeData?page={page}&num={num}&sort={sort}&asc={asc}"
        f"&node={node}&symbol=&_s_r_a=init"
    )
    txt = _get(url)
    try:
        data = json.loads(txt) if txt.strip() not in ("", "null") else []
    except Exception as e:
        raise DataSourceError(f"列表解析失败 node={node}: {e}") from e
    out = []
    for it in data or []:
        sym = str(it.get("symbol", "")).lower()
        code = str(it.get("code", ""))
        name = str(it.get("name", ""))
        if not sym or not code:
            continue
        # 只用沪深交易标的（排除北交所/指数/ST）
        if not (sym.startswith("sh") or sym.startswith("sz")):
            continue
        if name.upper().startswith(("ST", "*ST", "退")) or "退" in name:
            continue
        out.append({"symbol": sym, "code": code, "name": name})
    return out


def fetch_sina_count(node):
    url = (
        "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
        f"Market_Center.getHQNodeStockCount?node={node}"
    )
    txt = _get(url).strip()
    try:
        v = json.loads(txt)
        return int(v) if isinstance(v, (int, float)) else (int(v[0]) if v else 0)
    except Exception:
        try:
            return int(float(txt))
        except Exception:
            return 0


def fetch_industry_names():
    """新浪行业节点中文名映射 {node_key: {name, count}}（实时抓取，失败返回空）。"""
    try:
        txt = _get("https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php", encoding="gbk")
        s = txt.find("{")
        e = txt.rfind("}")
        if s < 0 or e < 0:
            return {}
        raw = txt[s:e + 1]
        data = json.loads(raw)
        out = {}
        for k, v in data.items():
            p = str(v).split(",")
            if len(p) >= 3:
                try:
                    out[k] = {"name": p[1], "count": int(p[2])}
                except ValueError:
                    pass
        return out
    except Exception:
        return {}


def record_quote_ticks(quotes):
    """把实时报价写入事件便于审计（不落 klines，避免污染日线）。"""
    from db import insert_event
    for q in quotes.values():
        insert_event({
            "event_type": "QUOTE_TICK", "generation_id": None, "strategy_id": None,
            "symbol": q["symbol"], "market_date": datetime.now().strftime("%Y-%m-%d"),
            "sequence": 0, "timestamp": time.time(),
            "payload": {"price": q["price"], "pct": q["pct"]},
        })
