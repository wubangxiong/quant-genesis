"""真实股票池管理：新浪列表节点抓取 + SQLite 持久化 + 搜索/轮巡 + 自选股。

股票池数量与成分完全来自新浪财经接口；行业类池标注来源，不虚构成分。
"""
import threading
import time

from db import execute, executemany, query
from datasource import DataSourceError, fetch_sina_node

UNIVERSES = {
    "hs300": {"label": "沪深300", "type": "指数成分", "nodes": ["hs300"], "source": "新浪 hs300 成分"},
    "zz500": {"label": "中证500", "type": "指数成分", "nodes": ["zhishu_000905"], "source": "新浪指数成分 000905"},
    "sz50": {"label": "上证50", "type": "指数成分", "nodes": ["zhishu_000016"], "source": "新浪指数成分 000016"},
    "cyb": {"label": "创业板", "type": "板块", "nodes": ["cyb"], "source": "新浪创业板"},
    "kcb": {"label": "科创板", "type": "板块", "nodes": ["kcb"], "source": "新浪科创板"},
    "hs_a": {"label": "沪深A股", "type": "全市场", "nodes": ["hs_a"], "source": "新浪沪深A股"},
    "ai": {"label": "人工智能", "type": "行业主题", "nodes": ["new_dzxx"], "source": "新浪电子信息行业成分"},
    "semi": {"label": "半导体", "type": "行业主题", "nodes": ["new_dzqj"], "source": "新浪电子器件行业成分"},
    "newenergy": {"label": "新能源", "type": "行业主题", "nodes": ["new_dqhy", "new_fdsb"], "source": "新浪电器+发电设备行业成分"},
    "bank": {"label": "银行金融", "type": "行业主题", "nodes": ["new_jrhy"], "source": "新浪金融行业成分"},
    "pharma": {"label": "医药", "type": "行业主题", "nodes": ["new_swzz"], "source": "新浪生物制药行业成分"},
    "custom": {"label": "自选股", "type": "自选", "nodes": [], "source": "本地自选"},
}

_status = {}
_status_lock = threading.Lock()


def universe_status():
    with _status_lock:
        return dict(_status)


def universe_counts():
    rows = query("SELECT universe, COUNT(*) AS n FROM symbols GROUP BY universe")
    m = {r["universe"]: r["n"] for r in rows}
    out = []
    for key, meta in UNIVERSES.items():
        out.append({
            "key": key, "label": meta["label"], "type": meta["type"],
            "source": meta["source"], "count": m.get(key, 0),
        })
    return out


def refresh_universe(key, limit=300, progress_cb=None):
    """抓取真实成分股列表并入库。返回入库数量。"""
    meta = UNIVERSES.get(key)
    if not meta:
        raise ValueError(f"未知股票池 {key}")
    if key == "custom":
        return query("SELECT COUNT(*) AS n FROM symbols WHERE universe='custom'")[0]["n"]
    with _status_lock:
        _status[key] = {"state": "loading", "loaded": 0, "total": limit, "message": f"抓取 {meta['label']}"}
    fetched = {}
    nodes = meta["nodes"]
    per = max(1, limit // max(1, len(nodes))) + 20
    try:
        for node in nodes:
            page = 1
            while len(fetched) < limit and page <= 20:
                batch = fetch_sina_node(node, page=page, num=100)
                if not batch:
                    break
                for it in batch:
                    fetched.setdefault(it["symbol"], it)
                with _status_lock:
                    _status[key] = {"state": "loading", "loaded": len(fetched), "total": limit,
                                    "message": f"{node} 第 {page} 页"}
                if progress_cb:
                    progress_cb(key, len(fetched), limit, node, page)
                page += 1
                if len(fetched) >= per * len(nodes):
                    break
    except DataSourceError as e:
        with _status_lock:
            _status[key] = {"state": "error", "loaded": len(fetched), "total": limit, "message": str(e)}
        if not fetched:
            raise
    items = list(fetched.values())[:limit]
    now = time.time()
    executemany(
        "INSERT INTO symbols(universe,symbol,code,name,updated_at) VALUES(?,?,?,?,?) "
        "ON CONFLICT(universe,symbol) DO UPDATE SET code=excluded.code,name=excluded.name,updated_at=excluded.updated_at",
        [(key, it["symbol"], it["code"], it["name"], now) for it in items],
    )
    with _status_lock:
        _status[key] = {"state": "ready", "loaded": len(items), "total": len(items), "message": meta["source"]}
    return len(items)


def list_symbols(key, limit=2000):
    return query(
        "SELECT symbol, code, name FROM symbols WHERE universe=? ORDER BY code LIMIT ?", (key, limit)
    )


def add_custom(symbol, name=None):
    s = symbol.strip().lower()
    if s.startswith("6"):
        s = "sh" + s
    elif s.startswith(("0", "3")):
        s = "sz" + s
    if not (s.startswith("sh") or s.startswith("sz")) or len(s) != 8:
        raise ValueError("代码格式无效，请输入 6 位 A 股代码，如 600519")
    existing = query("SELECT name FROM symbols WHERE universe='custom' AND symbol=?", (s,))
    if existing:
        return {"symbol": s, "name": existing[0]["name"], "added": False}
    nm = name
    if not nm:
        try:
            from datasource import fetch_quotes
            q = fetch_quotes([s])
            nm = q.get(s, {}).get("name") or s
        except Exception:
            nm = s
    execute(
        "INSERT INTO symbols(universe,symbol,code,name,updated_at) VALUES('custom',?,?,?,?) "
        "ON CONFLICT(universe,symbol) DO UPDATE SET name=excluded.name",
        (s, s[2:], nm, time.time()),
    )
    return {"symbol": s, "name": nm, "added": True}


def remove_custom(symbol):
    execute("DELETE FROM symbols WHERE universe='custom' AND symbol=?", (symbol,))


def search_symbols(q, limit=30):
    q = q.strip().lower()
    if not q:
        return []
    like = f"%{q}%"
    return query(
        "SELECT DISTINCT symbol, code, name FROM symbols WHERE symbol LIKE ? OR code LIKE ? OR name LIKE ? LIMIT ?",
        (like, like, like, limit),
    )


def sample_symbols(key, n, offset=0):
    """确定性轮巡抽样：按代码排序取 n 只（无随机）。"""
    rows = query("SELECT symbol, code, name FROM symbols WHERE universe=? ORDER BY symbol", (key,))
    if not rows:
        return []
    n = max(1, min(int(n), len(rows)))
    start = int(offset) % len(rows)
    out = []
    added = 0
    while added < n:
        it = rows[(start + added) % len(rows)]
        if it not in out:
            out.append(it)
        added += 1
        if len(out) >= len(rows):
            break
    return out
