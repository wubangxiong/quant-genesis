"""SQLite 持久层：行情缓存 / 股票池 / 策略 / 回测 / 轮次 / 事件 / 设置。"""
import json
import os
import sqlite3
import threading
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "quant_genesis.db"

_local = threading.local()
_write_lock = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS symbols (
  universe TEXT NOT NULL,
  symbol TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  updated_at REAL NOT NULL,
  PRIMARY KEY (universe, symbol)
);
CREATE TABLE IF NOT EXISTS klines (
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  open REAL, high REAL, low REAL, close REAL, volume REAL,
  PRIMARY KEY (symbol, date)
);
CREATE TABLE IF NOT EXISTS strategies (
  strategy_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  family TEXT NOT NULL,
  name TEXT NOT NULL,
  json TEXT NOT NULL,
  origin TEXT NOT NULL,
  parent_strategy_id TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  score REAL,
  rank INTEGER,
  round_id TEXT,
  updated_at REAL
);
CREATE TABLE IF NOT EXISTS backtests (
  strategy_id TEXT NOT NULL,
  round_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  composite REAL,
  metrics TEXT NOT NULL,
  equity TEXT NOT NULL,
  trades TEXT NOT NULL,
  signals TEXT NOT NULL,
  split TEXT NOT NULL,
  PRIMARY KEY (strategy_id, round_id)
);
CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  started_at REAL,
  finished_at REAL,
  status TEXT NOT NULL,
  meta TEXT
);
CREATE TABLE IF NOT EXISTS events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  generation_id INTEGER,
  strategy_id TEXT,
  symbol TEXT,
  market_date TEXT,
  sequence INTEGER,
  timestamp REAL,
  payload TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_round ON events(generation_id, sequence);
"""


def get_conn():
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(str(DB_PATH), timeout=20, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        _local.conn = conn
    return conn


def init_db():
    with _write_lock:
        conn = get_conn()
        conn.executescript(SCHEMA)
        conn.commit()


def query(sql, params=()):
    return [dict(r) for r in get_conn().execute(sql, params).fetchall()]


def query_one(sql, params=()):
    r = get_conn().execute(sql, params).fetchone()
    return dict(r) if r else None


def execute(sql, params=()):
    with _write_lock:
        conn = get_conn()
        cur = conn.execute(sql, params)
        conn.commit()
        return cur.lastrowid


def executemany(sql, rows):
    with _write_lock:
        conn = get_conn()
        conn.executemany(sql, rows)
        conn.commit()


def set_setting(key, value):
    execute(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, json.dumps(value, ensure_ascii=False)),
    )


def get_setting(key, default=None):
    row = query_one("SELECT value FROM settings WHERE key=?", (key,))
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except Exception:
        return default


def insert_event(ev):
    """写入标准事件；ev 必须包含 9 个标准字段。"""
    with _write_lock:
        conn = get_conn()
        cur = conn.execute(
            """INSERT INTO events(event_type,generation_id,strategy_id,symbol,market_date,sequence,timestamp,payload)
               VALUES(?,?,?,?,?,?,?,?)""",
            (
                ev.get("event_type"), ev.get("generation_id"), ev.get("strategy_id"),
                ev.get("symbol"), ev.get("market_date"), ev.get("sequence"),
                ev.get("timestamp", time.time()),
                json.dumps(ev.get("payload", {}), ensure_ascii=False, default=str),
            ),
        )
        conn.commit()
        return cur.lastrowid
