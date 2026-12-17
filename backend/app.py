"""QUANT GENESIS 后端入口：FastAPI REST + WebSocket + 静态托管。"""
import asyncio
import csv
import io
import json
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from ai import ai_status
from db import get_conn, init_db, query, query_one
from engine import engine
from stock_analysis import analyze_stock
from universes import (
    add_custom, list_symbols, refresh_universe, remove_custom,
    sample_symbols, search_symbols, universe_counts, universe_status,
)
from ws import bus

BASE = Path(__file__).resolve().parent.parent
FRONT = BASE / "frontend"

app = FastAPI(title="QUANT GENESIS", version="1.0.0")
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
)


@app.on_event("startup")
def _startup():
    bus.set_loop(asyncio.get_running_loop())
    init_db()
    engine.state["ready"] = True
    engine.state["generation"] = engine._gen()
    bus.emit("SYSTEM_READY", generation_id=engine.state["generation"], payload={
        "message": "QUANT GENESIS 引擎就绪", "ai": engine.snapshot()["ai"],
    })


# ---------- 请求模型 ----------
class RoundStart(BaseModel):
    universe: str = "hs300"
    sample_n: int = 12
    speed: float = 12.0


class AutoStart(BaseModel):
    universe: str = "hs300"
    sample_n: int = 12
    speed: float = 12.0


class SpeedBody(BaseModel):
    speed: float = 12.0


class PauseBody(BaseModel):
    paused: bool = True


class CustomBody(BaseModel):
    symbol: str
    name: str = ""


class CustomRemove(BaseModel):
    symbol: str


class RefreshBody(BaseModel):
    key: str
    limit: int = 300


class StockAnalyzeBody(BaseModel):
    code: str


# ---------- 用户自备 Key（请求头透传，不落盘/不写日志） ----------
def _user_key(request):
    return (request.headers.get("x-deepseek-key") or "").strip()


def _user_model(request):
    return (request.headers.get("x-deepseek-model") or "").strip()


# ---------- 基础状态 ----------
@app.get("/api/health")
def health():
    return {"ok": True, "time": time.time(), "generation": engine._gen()}


@app.get("/api/state")
def api_state(request: Request):
    return engine.snapshot(key=_user_key(request), model=_user_model(request))


@app.get("/api/ai")
def api_ai(request: Request):
    return ai_status(key=_user_key(request), model=_user_model(request))


# ---------- 股票池 ----------
@app.get("/api/universes")
def api_universes():
    return {"universes": universe_status(), "counts": universe_counts()}


@app.get("/api/universes/{key}/symbols")
def api_universe_symbols(key: str, limit: int = 100, offset: int = 0):
    return {"key": key, "symbols": sample_symbols(key, limit, offset), "total": len(list_symbols(key))}


@app.post("/api/universes/refresh")
def api_universe_refresh(body: RefreshBody):
    try:
        n = refresh_universe(body.key, limit=max(1, min(1000, body.limit)))
        return {"ok": True, "key": body.key, "count": n}
    except Exception as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)


@app.get("/api/symbols/search")
def api_symbols_search(q: str = "", limit: int = 30):
    return {"query": q, "results": search_symbols(q, limit)}


@app.post("/api/custom/add")
def api_custom_add(body: CustomBody):
    try:
        item = add_custom(body.symbol, body.name)
        return {"ok": True, "symbol": item}
    except Exception as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)


@app.post("/api/custom/remove")
def api_custom_remove(body: CustomRemove):
    remove_custom(body.symbol)
    return {"ok": True}


# ---------- 个股分析 ----------
@app.post("/api/stock/analyze")
def api_stock_analyze(body: StockAnalyzeBody, request: Request):
    try:
        return analyze_stock(body.code, key=_user_key(request), model=_user_model(request))
    except ValueError as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)
    except Exception as e:
        return JSONResponse({"ok": False, "error": f"分析失败：{e}"}, status_code=400)


# ---------- 引擎控制 ----------
@app.post("/api/round/start")
def api_round_start(body: RoundStart, request: Request):
    key, model = _user_key(request), _user_model(request)
    res = engine.start_round(body.universe, max(1, min(50, body.sample_n)), body.speed, user_key=key, user_model=model)
    return {**res, "state": engine.snapshot(key=key, model=model)}


@app.post("/api/round/auto")
def api_round_auto(body: AutoStart, request: Request):
    key, model = _user_key(request), _user_model(request)
    res = engine.start_auto(body.universe, max(1, min(50, body.sample_n)), body.speed, user_key=key, user_model=model)
    return {**res, "state": engine.snapshot(key=key, model=model)}


@app.post("/api/round/stop")
def api_round_stop():
    engine.stop_auto()
    with engine.lock:
        engine.cancel_token += 1
    return {"ok": True, "state": engine.snapshot()}


@app.post("/api/replay/speed")
def api_replay_speed(body: SpeedBody):
    engine.set_replay_speed(body.speed)
    return {"ok": True, "speed": engine.replay_speed}


@app.post("/api/replay/pause")
def api_replay_pause(body: PauseBody):
    engine.pause_replay(body.paused)
    return {"ok": True, "paused": engine.replay_paused}


# ---------- 策略 / 回测 / 事件 ----------
@app.get("/api/strategies")
def api_strategies(status: str = "", family: str = "", limit: int = 200, offset: int = 0):
    sql = "SELECT * FROM strategies WHERE 1=1"
    params = []
    if status:
        sql += " AND status=?"
        params.append(status)
    if family:
        sql += " AND family=?"
        params.append(family)
    sql += " ORDER BY COALESCE(score, -1) DESC, strategy_id LIMIT ? OFFSET ?"
    params += [limit, offset]
    rows = query(sql, params)
    out = []
    for r in rows:
        item = dict(r)
        try:
            item["json"] = json.loads(item.get("json") or "{}")
        except Exception:
            item["json"] = {}
        out.append(item)
    return {"strategies": out, "total": len(out)}


@app.get("/api/strategies/{sid}")
def api_strategy_detail(sid: str):
    row = query_one("SELECT * FROM strategies WHERE strategy_id=?", (sid,))
    if not row:
        return JSONResponse({"ok": False, "error": "策略不存在"}, status_code=404)
    item = dict(row)
    try:
        item["json"] = json.loads(item.get("json") or "{}")
    except Exception:
        item["json"] = {}
    return {"ok": True, "strategy": item}


@app.get("/api/strategies/{sid}/lineage")
def api_strategy_lineage(sid: str):
    chain = []
    cur = sid
    seen = set()
    while cur and cur not in seen and len(chain) < 20:
        seen.add(cur)
        row = query_one("SELECT strategy_id, name, family, generation, origin, parent_strategy_id, score, status FROM strategies WHERE strategy_id=?", (cur,))
        if not row:
            break
        chain.append(dict(row))
        cur = row["parent_strategy_id"]
    return {"lineage": chain}


@app.get("/api/backtest/{sid}")
def api_backtest(sid: str, round_id: str = "", symbol: str = ""):
    sql = "SELECT * FROM backtests WHERE strategy_id=?"
    params = [sid]
    if round_id:
        sql += " AND round_id=?"
        params.append(round_id)
    if symbol:
        sql += " AND symbol=?"
        params.append(symbol)
    sql += " ORDER BY composite DESC LIMIT 1"
    row = query_one(sql, params)
    if not row:
        return JSONResponse({"ok": False, "error": "无回测记录"}, status_code=404)
    item = dict(row)
    for k in ("metrics", "equity", "trades", "signals", "split"):
        try:
            item[k] = json.loads(item.get(k) or "null")
        except Exception:
            pass
    return {"ok": True, "backtest": item}


@app.get("/api/rounds")
def api_rounds(limit: int = 30):
    rows = query("SELECT * FROM rounds ORDER BY started_at DESC LIMIT ?", (limit,))
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["meta"] = json.loads(d.get("meta") or "{}")
        except Exception:
            d["meta"] = {}
        out.append(d)
    return {"rounds": out}


@app.get("/api/events")
def api_events(limit: int = 200, generation_id: int = 0, event_type: str = ""):
    sql = "SELECT * FROM events WHERE 1=1"
    params = []
    if generation_id:
        sql += " AND generation_id=?"
        params.append(generation_id)
    if event_type:
        sql += " AND event_type=?"
        params.append(event_type)
    sql += " ORDER BY sequence DESC LIMIT ?"
    params.append(min(2000, max(1, limit)))
    rows = query(sql, params)
    out = []
    for r in reversed(rows):
        d = dict(r)
        try:
            d["payload"] = json.loads(d.get("payload") or "{}")
        except Exception:
            d["payload"] = {}
        out.append(d)
    return {"events": out}


@app.get("/api/csv")
def api_csv(kind: str = "rankings"):
    buf = io.StringIO()
    w = csv.writer(buf)
    if kind == "strategies":
        w.writerow(["strategy_id", "name", "family", "generation", "origin", "status", "score", "parent_strategy_id"])
        for r in query("SELECT * FROM strategies ORDER BY COALESCE(score,-1) DESC"):
            w.writerow([r["strategy_id"], r["name"], r["family"], r["generation"], r["origin"],
                        r["status"], r["score"], r["parent_strategy_id"]])
        fname = "strategies.csv"
    elif kind == "events":
        w.writerow(["event_id", "event_type", "generation_id", "strategy_id", "symbol", "market_date", "sequence", "timestamp", "payload"])
        for r in query("SELECT * FROM events ORDER BY sequence DESC LIMIT 5000"):
            w.writerow([r["event_id"], r["event_type"], r["generation_id"], r["strategy_id"],
                        r["symbol"], r["market_date"], r["sequence"], r["timestamp"], r["payload"]])
        fname = "events.csv"
    else:
        w.writerow(["rank", "strategy_id", "name", "family", "generation", "origin", "status", "score",
                    "total_return", "annual_return", "max_drawdown", "sharpe", "trades", "test_return", "parent_strategy_id"])
        snap = engine.snapshot()
        for x in snap.get("rankings", []):
            m = x.get("metrics") or {}
            t = x.get("test") or {}
            w.writerow([x.get("rank"), x.get("strategy_id"), x.get("name"), x.get("family"),
                        x.get("generation"), x.get("origin"), x.get("status"), x.get("score"),
                        m.get("total_return"), m.get("annual_return"), m.get("max_drawdown"),
                        m.get("sharpe"), m.get("trades"), t.get("total_return"), x.get("parent_strategy_id")])
        fname = "rankings.csv"
    data = "\ufeff" + buf.getvalue()
    return StreamingResponse(iter([data.encode("utf-8")]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{fname}"'})


# ---------- WebSocket ----------
@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await bus.handle(ws)


# ---------- 静态资源 ----------
if (FRONT / "survival").exists():
    app.mount("/survival", StaticFiles(directory=str(FRONT / "survival"), html=True), name="survival")


@app.get("/favicon.ico")
def favicon():
    return JSONResponse({}, status_code=204)


@app.get("/")
def index():
    f = FRONT / "index.html"
    if f.exists():
        return FileResponse(str(f))
    return JSONResponse({"ok": True, "message": "QUANT GENESIS backend running; frontend not built yet"})


if FRONT.exists():
    app.mount("/", StaticFiles(directory=str(FRONT), html=True), name="frontend")
