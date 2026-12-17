"""统一事件总线：20 类标准事件 + WebSocket 广播 + SQLite 历史持久化。"""
import asyncio
import json
import threading
import time
import uuid

from fastapi import WebSocket, WebSocketDisconnect

from db import insert_event

EVENT_TYPES = {
    "SYSTEM_READY", "DATA_LOADING", "DATA_READY", "AI_GENERATING", "STRATEGY_CREATED",
    "STRATEGY_VALIDATED", "BACKTEST_STARTED", "BAR_ADVANCED", "SIGNAL_BUY", "SIGNAL_SELL",
    "ORDER_FILLED", "POSITION_UPDATED", "EQUITY_UPDATED", "RISK_WARNING", "STRATEGY_ELIMINATED",
    "STRATEGY_PROMOTED", "RANK_UPDATED", "GENERATION_COMPLETED", "EVOLUTION_STARTED", "SYSTEM_ERROR",
    # 辅助性文本事件（仍走同一总线与 9 字段）
    "STAGE_CHANGED", "LOG", "QUOTE_TICK", "STRATEGY_SELECTED", "ROSTER_SYNC",
}


class EventBus:
    def __init__(self):
        self.clients = set()
        self.loop = None
        self.seq = 0
        self.seq_lock = threading.Lock()
        self.history = []  # 内存最近事件（回放可读）
        self.max_history = 4000

    def set_loop(self, loop):
        self.loop = loop

    def _next_seq(self):
        with self.seq_lock:
            self.seq += 1
            return self.seq

    def emit(self, event_type, *, generation_id=None, strategy_id=None, symbol=None,
             market_date=None, payload=None, persist=True):
        ev = {
            "event_id": uuid.uuid4().hex[:16],
            "event_type": event_type,
            "generation_id": generation_id,
            "strategy_id": strategy_id,
            "symbol": symbol,
            "market_date": market_date,
            "sequence": self._next_seq(),
            "timestamp": round(time.time(), 3),
            "payload": payload or {},
        }
        if persist:
            try:
                insert_event(ev)
            except Exception:
                pass
        self.history.append(ev)
        if len(self.history) > self.max_history:
            self.history = self.history[-self.max_history:]
        self._broadcast(ev)
        return ev

    def _broadcast(self, ev):
        loop = self.loop
        if loop is None or loop.is_closed():
            return
        msg = json.dumps(ev, ensure_ascii=False, default=str)
        asyncio.run_coroutine_threadsafe(self._send_all(msg), loop)

    async def _send_all(self, msg):
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)

    async def handle(self, ws: WebSocket):
        await ws.accept()
        self.clients.add(ws)
        try:
            # 连接后补发最近事件（可选），并保持心跳
            recent = self.history[-80:]
            await ws.send_text(json.dumps({"event_type": "SYSTEM_READY", "event_id": "sync",
                                           "generation_id": None, "strategy_id": None, "symbol": None,
                                           "market_date": None, "sequence": 0, "timestamp": time.time(),
                                           "payload": {"type": "snapshot", "events": recent}}, ensure_ascii=False))
            while True:
                txt = await ws.receive_text()
                if txt == "ping":
                    await ws.send_text("pong")
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            self.clients.discard(ws)


bus = EventBus()
