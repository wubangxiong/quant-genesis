"""QUANT GENESIS 研究引擎：真实行情 → 真实回测 → 评分淘汰 → 晋级/进化 → 历史回放。

每轮固定流程（自动循环约 60-90 秒）：
AI 苏醒 → 策略诞生(110) → 真实行情载入 → 全面回测 → 风险淘汰 → 冠军诞生 → 历史回放 → 下一代进化
"""
import json
import threading
import time
import uuid
from datetime import datetime

import numpy as np

from ai import AIUnavailable, ai_status, generate_strategy
from backtest import INITIAL_CAPITAL, run_backtest
from datasource import DataSourceError, get_kline
from db import execute, executemany, query, query_one, set_setting, get_setting
from evolution import evolve
from indicators import compute_all
from scoring import PROMOTE_SCORE, classify, score_strategy, select_promotions
from strategies import build_builtin_strategies, validate_strategy_json
from universes import refresh_universe, sample_symbols, universe_counts, universe_status
from ws import bus

STAGE_ORDER = [
    ("AI_WAKE", "AI 苏醒", "AI AWAKENING"),
    ("DATA_LOAD", "行情载入", "MARKET DATA LOADING"),
    ("STRATEGY_BIRTH", "策略诞生", "STRATEGY GENESIS"),
    ("BACKTEST", "全面回测", "FULL BACKTEST"),
    ("ELIMINATION", "风险淘汰", "RISK ELIMINATION"),
    ("CHAMPION", "冠军诞生", "CHAMPION CROWNED"),
    ("REPLAY", "历史回放", "HISTORICAL REPLAY"),
    ("EVOLUTION", "下一代进化", "NEXT GENERATION"),
]


def _stage_zh(stage):
    for k, zh, en in STAGE_ORDER:
        if k == stage:
            return zh, en
    return stage, stage


class Engine:
    def __init__(self):
        self.lock = threading.RLock()
        self.thread = None
        self.cancel_token = 0
        self.replay_paused = False
        self.replay_speed = 12.0
        self.auto_loop = False
        # 用户自备 DeepSeek Key/模型：仅保存在进程内存，供后台自动循环线程使用；
        # 不落盘、不写日志/数据库（多浏览器共享同一后端时会以最近一次请求为准）。
        self._user_key = ""
        self._user_model = ""
        # 单轮约 45-50s，间隔 15s → 完整展示循环约 60-65s（规范建议 60-90s）
        self.auto_wait = 15.0
        self.state = {
            "ready": False,
            "running": False,
            "auto_loop": False,
            "stage": "IDLE",
            "stage_zh": "待机",
            "stage_en": "IDLE",
            "progress": 0.0,
            "generation": self._gen(),
            "round_id": None,
            "universe": "hs300",
            "universe_label": "沪深300",
            "sample_count": 12,
            "candidates": 0,
            "validated": 0,
            "eliminated": 0,
            "promoted": [],
            "champion": None,
            "strategies": [],
            "rankings": [],
            "featured": None,
            "symbols": [],
            "market": {"ready": False, "source": "", "bars": 0},
            "replay": {"symbol": None, "strategy_id": None, "total": 0, "index": 0,
                       "playing": False, "speed": 12.0, "paused": False},
            "ai": ai_status(),
            "evolution": {},
            "last_message": "",
            "error": None,
            "updated_at": time.time(),
        }
        # 服务启动时清理上次异常退出遗留的 RUNNING 轮次，避免历史列表永久显示"运行中"
        try:
            execute("UPDATE rounds SET status=?, finished_at=? WHERE status=?",
                    ("CANCELLED", time.time(), "RUNNING"))
        except Exception:
            pass

    @staticmethod
    def _gen():
        try:
            return int(get_setting("generation", 0))
        except Exception:
            return 0

    # ---------- 状态快照 ----------
    def snapshot(self, key=None, model=None):
        with self.lock:
            s = json.loads(json.dumps(self.state, ensure_ascii=False, default=str))
        k = key if key is not None else self._user_key
        m = model if model is not None else self._user_model
        s["ai"] = ai_status(key=k or None, model=m or None)
        return s

    def _set_stage(self, stage, progress=None):
        zh, en = _stage_zh(stage)
        with self.lock:
            self.state["stage"] = stage
            self.state["stage_zh"] = zh
            self.state["stage_en"] = en
            self.state["updated_at"] = time.time()
            if progress is not None:
                self.state["progress"] = round(progress, 3)
        bus.emit("STAGE_CHANGED", generation_id=self.state["generation"], payload={
            "stage": stage, "stage_zh": zh, "stage_en": en,
            "progress": self.state["progress"], "round_id": self.state["round_id"],
        })

    def _set(self, **kw):
        with self.lock:
            self.state.update(kw)
            self.state["updated_at"] = time.time()
            self.state["replay"]["speed"] = self.replay_speed
            self.state["replay"]["paused"] = self.replay_paused

    def _cancelled(self, token):
        return token != self.cancel_token

    # ---------- 控制接口 ----------
    def start_round(self, universe="hs300", sample_n=12, speed_bps=12.0, user_key=None, user_model=None):
        if user_key is not None:
            self._user_key = (user_key or "").strip()
        if user_model is not None:
            self._user_model = (user_model or "").strip()
        # 自选股为空时回退到沪深300，避免空池导致每轮立即失败、行情与 K 线停滞
        if universe == "custom" and not sample_symbols("custom", 1):
            bus.emit("LOG", payload={"channel": "system", "message": "自选股为空，已自动回退沪深300 股票池"})
            universe = "hs300"
        with self.lock:
            if self.thread and self.thread.is_alive():
                self.cancel_token += 1
                old = self.thread
            else:
                old = None
        if old is not None:
            old.join(timeout=2.5)
        self.replay_speed = max(5.0, min(15.0, float(speed_bps or 12)))
        self.replay_paused = False
        with self.lock:
            token = self.cancel_token
            generation = self._gen()
            gen_id = generation + 1
            round_id = f"G{gen_id}-{uuid.uuid4().hex[:6]}"
            self.state.update({
                "running": True, "generation": gen_id, "round_id": round_id,
                "universe": universe, "sample_count": int(sample_n),
                "progress": 0.0, "error": None, "promoted": [], "champion": None,
                "symbols": [], "market": {"ready": False, "source": "", "bars": 0},
                "replay": {"symbol": None, "strategy_id": None, "total": 0, "index": 0,
                           "playing": False, "speed": self.replay_speed, "paused": False},
            })
        execute("INSERT OR REPLACE INTO rounds(id,generation,started_at,status,meta) VALUES(?,?,?,?,?)",
                (round_id, gen_id, time.time(), "RUNNING", "{}"))
        self.thread = threading.Thread(
            target=self._run_round, args=(token, round_id, generation, universe, int(sample_n)),
            daemon=True, name="qg-round")
        self.thread.start()
        return {"ok": True, "round_id": round_id, "generation": gen_id}

    def start_auto(self, universe="hs300", sample_n=12, speed_bps=12.0, user_key=None, user_model=None):
        with self.lock:
            self.auto_loop = True
            self.state["auto_loop"] = True
        return self.start_round(universe, sample_n, speed_bps, user_key=user_key, user_model=user_model)

    def stop_auto(self):
        with self.lock:
            self.auto_loop = False
            self.state["auto_loop"] = False
        bus.emit("LOG", payload={"channel": "system", "message": "自动循环研究模式已停止"})
        return {"ok": True}

    def set_replay_speed(self, bps):
        self.replay_speed = max(5.0, min(15.0, float(bps)))
        with self.lock:
            self.state["replay"]["speed"] = self.replay_speed
        bus.emit("LOG", payload={"channel": "system", "message": f"回放速度调整为 {self.replay_speed:.0f} 根/秒"})
        return {"ok": True, "speed": self.replay_speed}

    def pause_replay(self, paused):
        self.replay_paused = bool(paused)
        with self.lock:
            self.state["replay"]["paused"] = self.replay_paused
        return {"ok": True}

    # ---------- 主流程 ----------
    def _run_round(self, token, round_id, generation, universe, sample_n):
        try:
            self._round_body(token, round_id, generation, universe, sample_n)
            execute("UPDATE rounds SET status=?, finished_at=?, meta=? WHERE id=?",
                    ("DONE", time.time(), json.dumps({"generation": generation + 1, "universe": universe},
                                                     ensure_ascii=False), round_id))
        except _Cancelled:
            execute("UPDATE rounds SET status=?, finished_at=? WHERE id=?", ("CANCELLED", time.time(), round_id))
        except Exception as e:  # noqa: BLE001
            import traceback
            msg = f"{type(e).__name__}: {e}"
            traceback.print_exc()
            with self.lock:
                self.state["error"] = msg
            bus.emit("SYSTEM_ERROR", generation_id=generation + 1,
                     payload={"message": msg, "where": "round", "round_id": round_id})
            execute("UPDATE rounds SET status=?, finished_at=?, meta=? WHERE id=?",
                    ("FAILED", time.time(), json.dumps({"error": msg}, ensure_ascii=False), round_id))
        finally:
            with self.lock:
                self.state["running"] = False
                if self.state.get("replay"):
                    self.state["replay"]["playing"] = False
                self.state["updated_at"] = time.time()
                keep_auto = self.auto_loop
            if keep_auto and not self._cancelled(token):
                # 自动循环：由独立线程等待后进入下一代（不能在 qg-round 线程内 join 自身）
                threading.Thread(target=self._auto_next, args=(token, universe, sample_n),
                                 daemon=True, name="qg-auto").start()

    def _auto_next(self, token, universe, sample_n):
        waited = 0.0
        while waited < self.auto_wait and self.auto_loop and not self._cancelled(token):
            time.sleep(0.25)
            waited += 0.25
        if self.auto_loop and not self._cancelled(token):
            self.start_round(universe, sample_n, self.replay_speed,
                             user_key=self._user_key, user_model=self._user_model)

    def _check(self, token):
        if self._cancelled(token):
            raise _Cancelled()

    def _round_body(self, token, round_id, generation, universe, sample_n):
        gen_id = generation + 1  # 展示用世代编号（第 1 代 = 首批）
        self._check(token)
        # 1) AI 苏醒
        self._set_stage("AI_WAKE", 0.02)
        key = self._user_key or None
        model = self._user_model or None
        ai_st = ai_status(key=key, model=model)
        bus.emit("AI_GENERATING", generation_id=gen_id, payload={
            "mode": ai_st["mode"], "provider": ai_st["provider"],
            "message": "AI 核心自检完成，准备生成下一代创新策略" if ai_st["enabled"]
            else "未配置 DeepSeek API Key，使用本地进化引擎 LOCAL EVOLUTION（非 AI 调用）",
            "enabled": ai_st["enabled"],
        })
        bus.emit("LOG", generation_id=gen_id, payload={
            "channel": "ai", "message": f"AI 模式：{ai_st['mode']} · {ai_st['message']}"})
        self._sleep(token, 1.2)

        # 2) 策略诞生：基础池（首代 100 内置；后续代沿用上一代幸存池）+ 新增 10
        self._set_stage("STRATEGY_BIRTH", 0.06)
        if generation == 0:
            base = build_builtin_strategies()
            for i, s in enumerate(base):
                s["generation"] = gen_id
                s["origin"] = "BUILTIN"
                self._validate_and_store(s, round_id, gen_id, emit=True)
                if i % 10 == 0:
                    self._check(token)
                    self._set_stage("STRATEGY_BIRTH", 0.06 + 0.12 * (i + 1) / len(base))
                    self._set(candidates=len(base))
            self._set(validated=len(base))
            bus.emit("LOG", generation_id=gen_id, payload={
                "channel": "strategy", "message": f"载入 {len(base)} 个内置策略（10 家族 × 10 参数）"})
        else:
            # 基础种群维护：存活/晋级策略优先；其余按家族轮转保留多样性研究样本；
            # 不足 100 时用合法内置探索策略补足（每轮 = 100 基础 + 10 新增 = 110 候选）
            rows = query("SELECT json, status, score, generation FROM strategies ORDER BY COALESCE(score,0) DESC")
            parsed = []
            for r in rows:
                sj = json.loads(r["json"])
                if r["score"] is not None:
                    sj["score"] = r["score"]
                sj["_prev_status"] = r["status"]
                parsed.append(sj)
            alive_states = ("ACTIVE", "ELITE", "PROMOTED")
            survivors = [s for s in parsed if s.get("_prev_status") in alive_states]
            others = [s for s in parsed if s.get("_prev_status") not in alive_states]
            base, seen_ids = [], set()

            def _take(s):
                if len(base) >= 100 or s["strategy_id"] in seen_ids:
                    return False
                seen_ids.add(s["strategy_id"])
                base.append(s)
                return True

            for s in survivors:
                _take(s)
            fams = {}
            for s in others:
                fams.setdefault(s.get("strategy_family"), []).append(s)
            fam_keys = sorted(k for k in fams if k)
            while len(base) < 100 and fam_keys:
                progressed = False
                for fk in list(fam_keys):
                    if len(base) >= 100:
                        break
                    lst = fams[fk]
                    while lst and lst[0]["strategy_id"] in seen_ids:
                        lst.pop(0)
                    if not lst:
                        fam_keys.remove(fk)
                        continue
                    _take(lst.pop(0))
                    progressed = True
                if not progressed:
                    break
            replenished = 0
            if len(base) < 100:
                for s in build_builtin_strategies():
                    if len(base) >= 100:
                        break
                    if s["strategy_id"] in seen_ids:
                        continue
                    s = dict(s)
                    s["generation"] = gen_id
                    self._validate_and_store(s, round_id, gen_id, emit=False)
                    base.append(s)
                    seen_ids.add(s["strategy_id"])
                    replenished += 1
            n_surv = min(len(survivors), len(base))
            with self.lock:
                self.state["candidates"] = len(base)
            bus.emit("LOG", generation_id=gen_id, payload={
                "channel": "strategy",
                "message": f"基础种群 {len(base)} 个（存活 {n_surv} · 多样性补充 {len(base) - n_surv - replenished} · 探索补充 {replenished}），准备生成 10 个新策略"})

        # 生成新策略（DeepSeek 并行，最多等待 7 秒；失败明确回退本地）
        parents_sorted = sorted(base, key=lambda x: -(x.get("score") or 0))
        ai_candidate = None
        ai_note = ""
        if ai_st["enabled"]:
            box = {}

            def _call_ai():
                try:
                    nxt = gen_id
                    box["s"] = generate_strategy(
                        [{"strategy_id": p["strategy_id"], "strategy_family": p["strategy_family"],
                          "parameters": p["parameters"], "score": p.get("score")}
                         for p in parents_sorted[:5]],
                        nxt, f"universe={universe}, sample={sample_n}, generation={gen_id}",
                        key=key, model=model)
                except AIUnavailable as e:
                    box["err"] = str(e)
                except Exception as e:  # noqa: BLE001
                    box["err"] = str(e)

            t_ai = threading.Thread(target=_call_ai, daemon=True)
            t_ai.start()
            t_ai.join(timeout=7.0)
            if box.get("s"):
                ai_candidate = box["s"]
                ai_note = "DeepSeek 生成 1 个创新策略并通过 Schema 校验"
            else:
                ai_note = box.get("err") or "DeepSeek 超时，回退本地进化"
                bus.emit("LOG", generation_id=gen_id, payload={
                    "channel": "ai", "message": f"DeepSeek 不可用：{ai_note}；本代 AI 创新位使用本地进化"})
        else:
            ai_note = "未配置 Key，AI 创新位使用本地进化（LOCAL EVOLUTION）"

        existing_keys = set()
        for s in base:
            existing_keys.add(s["strategy_family"] + "|" + json.dumps(
                {k: round(float(v), 4) for k, v in sorted(s["parameters"].items())}, sort_keys=True))
        new_list, evo_stats = evolve(gen_id, parents_sorted, existing_keys, ai_strategy=ai_candidate)
        for s in new_list:
            s["generation"] = gen_id
            self._validate_and_store(s, round_id, gen_id, emit=True)
        candidates = base + new_list
        with self.lock:
            self.state["strategies"] = [self._summary(s) for s in candidates]
            self.state["candidates"] = len(candidates)
            self.state["validated"] = len(candidates)
            self.state["evolution"] = evo_stats
            self.state["last_ai_note"] = ai_note
        bus.emit("STRATEGY_VALIDATED", generation_id=gen_id, payload={
            "total": len(candidates), "new": len(new_list), "builtin": len(base) - len(new_list) if generation == 0 else len(base),
            "plan": evo_stats.get("by_origin"), "ai_note": ai_note,
        })
        bus.emit("ROSTER_SYNC", generation_id=gen_id, payload={
            "strategies": [self._summary(s) for s in candidates]})
        self._sleep(token, 0.6)

        # 3) 真实行情载入
        self._set_stage("DATA_LOAD", 0.22)
        rows = sample_symbols(universe, sample_n, offset=generation * sample_n)
        if not rows:
            bus.emit("DATA_LOADING", generation_id=gen_id, payload={
                "universe": universe, "message": "股票池为空，正在从新浪抓取真实成分股…"})
            try:
                refresh_universe(universe, limit=300)
            except Exception as e:  # noqa: BLE001
                raise RuntimeError(f"股票池抓取失败：{e}") from e
            rows = sample_symbols(universe, sample_n, offset=generation * sample_n)
            if not rows:
                raise RuntimeError("股票池仍为空，无法回测")
        sample = [{"symbol": r["symbol"], "code": r["code"], "name": r["name"]} for r in rows]
        bus.emit("DATA_LOADING", generation_id=gen_id, payload={
            "universe": universe, "symbols": [s["symbol"] for s in sample],
            "message": f"载入 {len(sample)} 只真实股票 650 日前复权日线（150 预热 + 500 回测）"})
        data_map, sources, failed = {}, {}, []
        for i, it in enumerate(sample):
            self._check(token)
            try:
                kl, src = get_kline(it["symbol"], 650)
            except DataSourceError as e:
                failed.append({"symbol": it["symbol"], "name": it["name"], "reason": str(e)})
                continue
            if len(kl) < 200:
                failed.append({"symbol": it["symbol"], "name": it["name"], "reason": f"日线不足（{len(kl)} 根）"})
                continue
            data_map[it["symbol"]] = {"klines": kl, "prepared": compute_all(kl), "name": it["name"], "code": it["code"]}
            sources[it["symbol"]] = src
            self._set_stage("DATA_LOAD", 0.22 + 0.10 * (i + 1) / len(sample))
            bus.emit("LOG", generation_id=gen_id, symbol=it["symbol"], payload={
                "channel": "system", "message": f"行情 {it['symbol']} {it['name']}：{len(kl)} 根 {kl[0]['date']}~{kl[-1]['date']}（{src}）"})

        # 若全部失败，尝试刷新股票池换一批
        if not data_map:
            err = "；".join(f"{f['symbol']}:{f['reason']}" for f in failed[:3])
            raise RuntimeError(f"所选样本行情全部不可用：{err}")
        sym_meta = []
        for it in sample:
            if it["symbol"] in data_map:
                kl = data_map[it["symbol"]]["klines"]
                sym_meta.append({"symbol": it["symbol"], "code": it["code"], "name": it["name"],
                                 "bars": len(kl), "first": kl[0]["date"], "last": kl[-1]["date"],
                                 "source": sources[it["symbol"]]})
        bus.emit("DATA_READY", generation_id=gen_id, payload={
            "symbols": sym_meta, "failed": failed, "count": len(sym_meta)})
        with self.lock:
            self.state["symbols"] = sym_meta
            self.state["market"] = {
                "ready": True, "source": "腾讯前复权日线 + SQLite 缓存",
                "bars": min(s["bars"] for s in sym_meta),
                "first": min(s["first"] for s in sym_meta), "last": max(s["last"] for s in sym_meta),
                "universe": universe,
            }

        # 4) 全面回测
        self._set_stage("BACKTEST", 0.34)
        bus.emit("BACKTEST_STARTED", generation_id=gen_id, payload={
            "strategies": len(candidates), "symbols": [s["symbol"] for s in sym_meta],
            "period": "500 交易日（训练300/验证100/测试100，前150预热）",
            "rules": "T+1 / 整手 / 涨跌停限制 / 次日开盘成交 / 佣金万2.5双边 / 印花税卖出 / 滑点0.05%",
            "initial_capital": INITIAL_CAPITAL})
        results = []  # 每个策略聚合结果
        n_cand = len(candidates)
        for si, strat in enumerate(candidates):
            self._check(token)
            val_segs, test_segs, full_metrics, per_symbol = [], [], [], []
            error = None
            for sym, dm in data_map.items():
                try:
                    bt = run_backtest(sym, dm["klines"], strat, prepared=dm["prepared"])
                    val_segs.append(bt["segment_metrics"].get("val", {}))
                    test_segs.append(bt["segment_metrics"].get("test", {}))
                    full_metrics.append(bt["metrics"])
                    per_symbol.append({"symbol": sym, "name": dm["name"],
                                       "total_return": bt["metrics"]["total_return"],
                                       "max_drawdown": bt["metrics"]["max_drawdown"],
                                       "sharpe": bt["metrics"]["sharpe"], "trades": bt["metrics"]["trades"]})
                except Exception as e:  # noqa: BLE001
                    error = str(e)
            if not val_segs:
                score, dims = 0.0, {}
                status, reason = "ELIMINATED", f"回测失败: {error}"
                agg = {"annual_return": 0, "max_drawdown": 0, "sharpe": 0, "trades": 0,
                       "win_rate": 0, "total_return": 0, "calmar": 0, "volatility": 0, "cost_ratio": 0}
            else:
                score, dims = score_strategy(val_segs)
                agg = _aggregate(full_metrics)
                status, reason = classify(score, agg["max_drawdown"], agg["trades"])
            test_agg = _aggregate([t for t in test_segs if t]) if test_segs else {}
            results.append({
                "strategy": strat, "score": score, "dims": dims, "status": status, "reason": reason,
                "agg": agg, "test": {k: round(v, 4) if isinstance(v, float) else v for k, v in test_agg.items()},
                "per_symbol": per_symbol,
            })
            if si % 5 == 0 or si == n_cand - 1:
                p = 0.34 + 0.30 * (si + 1) / n_cand
                self._set_stage("BACKTEST", p)
                bus.emit("LOG", generation_id=gen_id, payload={
                    "channel": "backtest", "progress": round((si + 1) / n_cand, 3),
                    "message": f"回测进度 {si + 1}/{n_cand} · 当前 {strat['strategy_id']} {strat['strategy_name']}"})

        # 5) 淘汰 / 排名
        self._set_stage("ELIMINATION", 0.66)
        results.sort(key=lambda r: (-r["score"], r["strategy"]["strategy_id"]))
        for rank, r in enumerate(results, 1):
            r["rank"] = rank
        eliminated = [r for r in results if r["status"] == "ELIMINATED"]
        candidates_pool = [{"strategy_id": r["strategy"]["strategy_id"], "score": r["score"],
                            "maxdd": r["agg"]["max_drawdown"], "trades": r["agg"]["trades"]}
                           for r in results if r["status"] != "ELIMINATED"]
        promoted, promo_msg = select_promotions(candidates_pool)
        promo_ids = {p["strategy_id"] for p in promoted}

        # 写库 + 广播淘汰/晋级/排名
        rankings = []
        for r in results:
            s = r["strategy"]
            sid = s["strategy_id"]
            final_status = "ELIMINATED" if r["status"] == "ELIMINATED" else (
                "PROMOTED" if sid in promo_ids else "ACTIVE")
            r["final_status"] = final_status
            execute("UPDATE strategies SET status=?, score=?, rank=?, round_id=?, updated_at=?, json=?, generation=? WHERE strategy_id=?",
                    (final_status, r["score"], r["rank"], round_id, time.time(),
                     json.dumps(_clean_strategy(s), ensure_ascii=False), s.get("generation", gen_id), sid))
            rankings.append({
                "strategy_id": sid, "name": s["strategy_name"], "family": s["strategy_family"],
                "family_zh": s["family_zh"], "origin": s.get("origin", "BUILTIN"),
                "generation": s.get("generation", gen_id), "parent_strategy_id": s.get("parent_strategy_id"),
                "score": r["score"], "dims": r["dims"], "rank": r["rank"], "status": final_status,
                "reason": r["reason"], "metrics": r["agg"], "test": r["test"],
                "parameters": s["parameters"], "stop_loss": s["stop_loss"], "take_profit": s["take_profit"],
                "entry_conditions": s["entry_conditions"], "exit_conditions": s["exit_conditions"],
                "description": s.get("description", ""),
            })
        # 冠军必须是存活策略（未淘汰）；若全部淘汰则本轮不产生冠军，避免把淘汰策略当冠军展示
        champion = next((r for r in rankings if r["status"] != "ELIMINATED"), None)
        with self.lock:
            self.state["rankings"] = rankings
            self.state["champion"] = champion
            self.state["eliminated"] = len(eliminated)
            self.state["promoted"] = [{"strategy_id": p["strategy_id"], "score": p["score"]} for p in promoted]
            self.state["strategies"] = [self._summary(r["strategy"], r) for r in results]

        bus.emit("LOG", generation_id=gen_id, payload={
            "channel": "backtest",
            "message": f"回测完成 {len(candidates)} 个策略 × {len(data_map)} 只股票 = {len(candidates) * len(data_map)} 次真实回测"})
        for i, r in enumerate(results[:n_cand]):
            self._check(token)
            s = r["strategy"]
            sid = s["strategy_id"]
            if r["final_status"] == "ELIMINATED":
                bus.emit("STRATEGY_ELIMINATED", generation_id=gen_id, strategy_id=sid, payload={
                    "reason": r["reason"], "score": r["score"], "rank": r["rank"],
                    "dims": r["dims"], "metrics": r["agg"], "name": s["strategy_name"],
                    "family": s["strategy_family"], "family_zh": s["family_zh"],
                })
                if r["agg"]["max_drawdown"] > 0.30 and r["agg"]["trades"] >= 3:
                    bus.emit("RISK_WARNING", generation_id=gen_id, strategy_id=sid, payload={
                        "type": "MAX_DRAWDOWN", "severity": "high",
                        "message": f"{s['strategy_name']} 验证段最大回撤 {r['agg']['max_drawdown'] * 100:.1f}% 触发风控",
                        "max_drawdown": r["agg"]["max_drawdown"]})
            elif r["final_status"] == "PROMOTED":
                bus.emit("STRATEGY_PROMOTED", generation_id=gen_id, strategy_id=sid, payload={
                    "score": r["score"], "rank": r["rank"], "dims": r["dims"],
                    "name": s["strategy_name"], "family": s["strategy_family"], "family_zh": s["family_zh"],
                })
            if i % 12 == 0:
                self._set_stage("ELIMINATION", 0.66 + 0.08 * (i + 1) / n_cand)
                self._sleep(token, 0.04)
        bus.emit("LOG", generation_id=gen_id, payload={
            "channel": "strategy", "message": f"淘汰 {len(eliminated)} 个 · 晋级结果：{promo_msg}"})
        bus.emit("RANK_UPDATED", generation_id=gen_id, payload={
            "rankings": rankings, "champion": champion["strategy_id"] if champion else None,
            "promoted": list(promo_ids), "promoted_message": promo_msg})
        self._set_stage("ELIMINATION", 0.74)
        self._sleep(token, 0.8)

        # 6) 冠军诞生 + 存储详细回测（前 12 名）
        self._set_stage("CHAMPION", 0.78)
        if champion:
            bus.emit("LOG", generation_id=gen_id, strategy_id=champion["strategy_id"], payload={
                "channel": "ai",
                "message": f"本轮冠军：{champion['name']}（{champion['family_zh']}）综合评分 {champion['score']:.1f}",
                "champion": champion})
        else:
            bus.emit("LOG", generation_id=gen_id, payload={
                "channel": "ai", "message": "本轮无存活策略，不产生冠军"})
        featured = champion

        def _best_symbol(res, default_sym):
            cand = [p for p in (res or {}).get("per_symbol", []) if p["symbol"] in data_map]
            if not cand:
                return default_sym
            best = max(cand, key=lambda p: (p["trades"], p["total_return"]))
            return best["symbol"] if best["trades"] > 0 else default_sym

        default_symbol = next((s["symbol"] for s in sym_meta), None)
        fresult = next((r for r in results if r["strategy"]["strategy_id"] == featured["strategy_id"]), None) if featured else None
        featured_symbol = _best_symbol(fresult, default_symbol) if featured else None
        detail = None
        if featured and featured_symbol:
            fstrat = fresult["strategy"]
            dm = data_map[featured_symbol]
            detail = self._store_detail(fstrat, featured_symbol, dm, round_id)
            with self.lock:
                self.state["featured"] = {
                    "strategy_id": featured["strategy_id"], "name": featured["name"],
                    "family": featured["family"], "family_zh": featured["family_zh"],
                    "symbol": featured_symbol, "symbol_name": dm["name"],
                    "metrics": detail["metrics"], "trades": len(detail["trades"]),
                    "signals": detail["signals"][-40:], "score": featured["score"],
                }
            # 其余前 12 名也存储，供排行榜点击查看
            for rk in rankings[1:12]:
                try:
                    pos = next(r for r in results if r["strategy"]["strategy_id"] == rk["strategy_id"])
                    rsym = _best_symbol(pos, featured_symbol)
                    self._store_detail(pos["strategy"], rsym, data_map[rsym], round_id)
                except Exception:
                    continue
        gen_payload = {
            "generation": gen_id, "round_id": round_id, "universe": universe,
            "candidates": len(candidates), "eliminated": len(eliminated),
            "survivors": len(candidates) - len(eliminated),
            "promoted": [p["strategy_id"] for p in promoted], "promoted_message": promo_msg,
            "champion": {k: champion[k] for k in ("strategy_id", "name", "family_zh", "score", "dims", "metrics")} if champion else None,
            "ai_mode": ai_st["mode"], "ai_note": ai_note,
            "sample_symbols": [s["symbol"] for s in sym_meta],
            "market": self.state["market"],
        }
        bus.emit("GENERATION_COMPLETED", generation_id=gen_id, payload=gen_payload)
        self._sleep(token, 0.5)

        # 7) 历史回放：严格按时间顺序逐根 BAR_ADVANCED，不提前暴露未来
        if detail and featured_symbol:
            self._set_stage("REPLAY", 0.82)
            self._replay(token, gen_id, featured["strategy_id"], featured_symbol, detail, data_map[featured_symbol])
            self._set_stage("REPLAY", 0.97)

        # 8) 下一代进化（记录血缘与存活池）
        self._set_stage("EVOLUTION", 0.985)
        next_gen = gen_id + 1
        set_setting("generation", gen_id)
        with self.lock:
            self.state["generation"] = gen_id
        bus.emit("EVOLUTION_STARTED", generation_id=gen_id, payload={
            "next_generation": next_gen, "carry_survivors": min(100, len(candidates) - len(eliminated)),
            "add_new": 10,
            "plan": {"MUTATION": 4, "CROSSOVER": 3, "EXPLORATION": 2, "AI_INNOVATION": 1},
            "ai_mode": ai_st["mode"], "parents": [r["strategy"]["strategy_id"] for r in results[:5]],
            "note": promo_msg,
        })
        bus.emit("LOG", generation_id=gen_id, payload={
            "channel": "system",
            "message": f"第 {gen_id} 代完成，存活 {len(candidates) - len(eliminated)} 个；下一代将承接前 100 并新增 10 个"})

    # ---------- 工具 ----------
    def _sleep(self, token, seconds):
        end = time.time() + seconds
        while time.time() < end:
            self._check(token)
            time.sleep(min(0.1, max(0.0, end - time.time())))

    def _validate_and_store(self, s, round_id, gen_id, emit=False):
        ok, errs = validate_strategy_json(s)
        if not ok:
            bus.emit("SYSTEM_ERROR", generation_id=gen_id, strategy_id=s.get("strategy_id"),
                     payload={"message": "策略 Schema 校验失败: " + "; ".join(errs[:3]), "where": "validate"})
            return False
        clean = _clean_strategy(s)
        execute(
            "INSERT INTO strategies(strategy_id,generation,family,name,json,origin,parent_strategy_id,status,round_id,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(strategy_id) DO UPDATE SET generation=excluded.generation,"
            "json=excluded.json,status=excluded.status,round_id=excluded.round_id,updated_at=excluded.updated_at",
            (clean["strategy_id"], s.get("generation", gen_id), clean["strategy_family"], clean["strategy_name"],
             json.dumps(clean, ensure_ascii=False), clean["origin"], clean.get("parent_strategy_id"),
             "ACTIVE", round_id, time.time()))
        if emit:
            bus.emit("STRATEGY_CREATED", generation_id=gen_id, strategy_id=clean["strategy_id"], payload={
                "strategy": clean, "origin": clean["origin"], "generation": s.get("generation", gen_id),
                "parent_strategy_id": clean.get("parent_strategy_id"),
                "is_new": clean["origin"] != "BUILTIN",
            })
        return True

    def _summary(self, s, result=None):
        d = {
            "strategy_id": s["strategy_id"], "name": s["strategy_name"], "family": s["strategy_family"],
            "family_zh": s["family_zh"], "origin": s.get("origin", "BUILTIN"),
            "generation": s.get("generation"), "parent_strategy_id": s.get("parent_strategy_id"),
            "parameters": s["parameters"], "description": s.get("description", ""),
            "status": result["final_status"] if result else "ACTIVE",
        }
        if result:
            d.update({"score": result["score"], "dims": result["dims"], "rank": result["rank"],
                      "metrics": result["agg"], "reason": result["reason"]})
        elif s.get("score") is not None:
            d["score"] = s["score"]
        return d

    def _store_detail(self, strat, symbol, dm, round_id):
        bt = run_backtest(symbol, dm["klines"], strat, prepared=dm["prepared"])
        warmup = bt["split"]["warmup"]
        kl = dm["klines"]
        start = min(warmup, max(0, len(kl) - 20))
        end = min(len(kl), warmup + sum((bt["split"]["train"], bt["split"]["val"], bt["split"]["test"])))
        prep = dm["prepared"]
        bars = []
        for i in range(start, end):
            bars.append({
                "date": prep["date"][i], "open": round(float(prep["open"][i]), 3),
                "high": round(float(prep["high"][i]), 3), "low": round(float(prep["low"][i]), 3),
                "close": round(float(prep["close"][i]), 3), "volume": round(float(prep["volume"][i]), 1),
                "ma5": _num(prep["ma5"][i]), "ma10": _num(prep["ma10"][i]),
                "ma20": _num(prep["ma20"][i]), "ma60": _num(prep["ma60"][i]),
                "boll_up": _num(prep["boll20"][0][i]), "boll_mid": _num(prep["boll20"][1][i]),
                "boll_dn": _num(prep["boll20"][2][i]),
                "rsi14": _num(prep["rsi14"][i]), "dif": _num(prep["macd"][0][i]),
                "dea": _num(prep["macd"][1][i]),
            })
        detail = {"symbol": symbol, "strategy_id": strat["strategy_id"], "dates": bt["dates"], "bars": bars,
                  "equity": bt["equity"], "benchmark": bt["benchmark"], "signals": bt["signals"],
                  "trades": bt["trades"], "metrics": bt["metrics"], "segment_metrics": bt["segment_metrics"],
                  "split": bt["split"]}
        execute(
            "INSERT OR REPLACE INTO backtests(strategy_id,round_id,symbol,composite,metrics,equity,trades,signals,split) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (strat["strategy_id"], round_id, symbol, None,
             json.dumps({"metrics": bt["metrics"], "segment_metrics": bt["segment_metrics"], "bars": bars,
                         "benchmark": bt["benchmark"], "dates": bt["dates"], "split": bt["split"]}, ensure_ascii=False),
             json.dumps(bt["equity"]), json.dumps(bt["trades"], ensure_ascii=False),
             json.dumps(bt["signals"], ensure_ascii=False), json.dumps(bt["split"])))
        detail["_equity"] = None
        # 返回给回放使用（不返回 bars 到前端状态，事件流逐根推送）
        return detail

    def _replay(self, token, gen_id, strategy_id, symbol, detail, dm):
        bars = detail["bars"]
        equity = detail["equity"]
        bench = detail["benchmark"]
        dates = detail["dates"]
        signals = detail["signals"]
        trades = detail["trades"]
        n = len(bars)
        with self.lock:
            self.state["replay"] = {"symbol": symbol, "strategy_id": strategy_id, "total": n, "index": 0,
                                    "playing": True, "speed": self.replay_speed, "paused": False}
        bus.emit("LOG", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol, payload={
            "channel": "system",
            "message": f"开始历史回放：{strategy_id} @ {symbol}，共 {n} 根日线（{dates[0]} → {dates[-1]}），严格按时间顺序"})
        sig_by_date = {}
        for sg in signals:
            sig_by_date.setdefault(sg["date"], []).append(sg)
        # 执行成交按执行日期索引（BUY/SELL 记录的 date 为成交日）
        fills_by_date = {}
        for sg in signals:
            if sg["type"] in ("BUY", "SELL"):
                fills_by_date.setdefault(sg["date"], []).append(sg)
        shares = 0
        cash = INITIAL_CAPITAL
        cost_basis = 0.0
        entry_idx = 0
        peak_eq = INITIAL_CAPITAL
        interval = 1.0 / max(5.0, min(15.0, self.replay_speed))
        t_next = time.time()
        for i in range(n):
            self._check(token)
            while self.replay_paused and not self._cancelled(token):
                time.sleep(0.08)
            bar = bars[i]
            date = bar["date"]
            # 先处理当日执行的成交（开盘价成交，信号来自前一交易日）
            for f in fills_by_date.get(date, []):
                if f["type"] == "BUY" and shares == 0:
                    shares = int(f.get("shares", 0))
                    fee = max(5.0, shares * f["price"] * 0.00025) + shares * f["price"] * 0.00001
                    cash -= shares * f["price"] + fee
                    cost_basis = f["price"]
                    entry_idx = i
                    bus.emit("ORDER_FILLED", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                             market_date=date, payload={
                                 "side": "BUY", "price": f["price"], "shares": shares,
                                 "amount": round(shares * f["price"], 2), "fee": round(fee, 2),
                                 "reason": f.get("reason", ""), "market_date": date})
                    bus.emit("POSITION_UPDATED", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                             market_date=date, payload={
                                 "shares": shares, "cash": round(cash, 2),
                                 "market_value": round(shares * bar["close"], 2),
                                 "position_pct": round(shares * bar["close"] / max(1.0, equity[i]) * 100, 1),
                                 "cost_basis": cost_basis})
                elif f["type"] == "SELL" and shares > 0:
                    qty = min(shares, int(f.get("shares", shares)))
                    fee = max(5.0, qty * f["price"] * 0.00025) + qty * f["price"] * 0.00001 + qty * f["price"] * 0.0005
                    cash += qty * f["price"] - fee
                    shares -= qty
                    pnl = (f["price"] - cost_basis) * qty
                    if shares == 0:
                        cost_basis = 0.0
                    bus.emit("ORDER_FILLED", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                             market_date=date, payload={
                                 "side": "SELL", "price": f["price"], "shares": qty,
                                 "amount": round(qty * f["price"], 2), "fee": round(fee, 2),
                                 "pnl": round(pnl, 2), "reason": f.get("reason", ""), "market_date": date})
                    if f.get("reason") in ("STOP_LOSS", "TAKE_PROFIT"):
                        bus.emit("RISK_WARNING", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                                 market_date=date, payload={
                                     "type": f["reason"], "severity": "medium",
                                     "message": ("止损触发" if f["reason"] == "STOP_LOSS" else "止盈触发")
                                     + f"：{f['reason']} @ {f['price']}",
                                     "pnl": round(pnl, 2)})
                    bus.emit("POSITION_UPDATED", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                             market_date=date, payload={
                                 "shares": shares, "cash": round(cash, 2),
                                 "market_value": round(shares * bar["close"], 2),
                                 "position_pct": round(shares * bar["close"] / max(1.0, equity[i]) * 100, 1),
                                 "cost_basis": cost_basis})
            # 当日收盘信号（次日开盘执行）
            for sg in sig_by_date.get(date, []):
                if sg["type"] == "BUY_SIGNAL":
                    bus.emit("SIGNAL_BUY", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                             market_date=date, payload={
                                 "price": sg["price"], "reason": sg.get("reason", ""),
                                 "exec": "次日开盘", "signal_date": date})
                elif sg["type"] == "SELL_SIGNAL":
                    bus.emit("SIGNAL_SELL", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                             market_date=date, payload={
                                 "price": sg["price"], "reason": sg.get("reason", ""),
                                 "exec": "次日开盘", "signal_date": date})
            eq = equity[i] if i < len(equity) else INITIAL_CAPITAL
            peak_eq = max(peak_eq, eq)
            dd = eq / peak_eq - 1.0
            bus.emit("BAR_ADVANCED", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                     market_date=date, payload={
                         "index": i, "total": n, "bar": bar,
                         "equity": round(eq, 2), "benchmark": round(bench[i], 2) if i < len(bench) else None,
                         "return_pct": round((eq / INITIAL_CAPITAL - 1) * 100, 2),
                         "benchmark_pct": round((bench[i] / INITIAL_CAPITAL - 1) * 100, 2) if i < len(bench) else None,
                         "drawdown": round(dd * 100, 2),
                         "position": shares, "split": ("train" if i < 300 else "val" if i < 400 else "test"),
                     })
            bus.emit("EQUITY_UPDATED", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol,
                     market_date=date, payload={
                         "equity": round(eq, 2), "benchmark": round(bench[i], 2) if i < len(bench) else None,
                         "return_pct": round((eq / INITIAL_CAPITAL - 1) * 100, 2), "index": i})
            with self.lock:
                self.state["replay"]["index"] = i + 1
                self.state["progress"] = round(0.82 + 0.14 * (i + 1) / n, 3)
            # 节拍控制（按调优后的速度）
            t_next += interval
            dt = t_next - time.time()
            if dt > 0:
                slept = 0.0
                while slept < dt and not self._cancelled(token):
                    time.sleep(min(0.05, dt - slept))
                    slept += 0.05
                t_next = max(t_next, time.time())
        with self.lock:
            self.state["replay"]["playing"] = False
        bus.emit("LOG", generation_id=gen_id, strategy_id=strategy_id, symbol=symbol, payload={
            "channel": "system",
            "message": f"回放结束：{strategy_id} 共 {n} 根，最终净值 {equity[-1]:.0f}（{detail['metrics']['total_return'] * 100:+.2f}%），成交 {len(trades)} 笔"})


class _Cancelled(Exception):
    pass


def _clean_strategy(s):
    out = {k: v for k, v in s.items() if not k.startswith("_") and k != "score"}
    out.setdefault("origin", "BUILTIN")
    return out


def _num(x):
    try:
        if x is None or (isinstance(x, float) and (np.isnan(x) or np.isinf(x))):
            return None
        return round(float(x), 3)
    except Exception:
        return None


def _aggregate(metrics_list):
    keys = ["total_return", "annual_return", "max_drawdown", "volatility", "sharpe", "sortino",
            "calmar", "win_rate", "profit_factor", "trades", "avg_hold_days", "turnover",
            "cost_ratio", "exposure", "benchmark_return", "excess_return", "monthly_win_rate", "stability"]
    out = {}
    n = len(metrics_list)
    if not n:
        return {k: 0 for k in keys}
    for k in keys:
        vals = [float(m.get(k, 0) or 0) for m in metrics_list]
        out[k] = round(sum(vals) / n, 6)
    out["trades"] = round(out["trades"], 1)
    return out


engine = Engine()
