"""本地进化引擎：每代新增 10 个策略（4 变异 + 3 交叉 + 2 探索 + 1 AI 创新/本地创新）。

候选去重（同家族同参数视为重复），保留父代族谱，所有参数受白名单边界约束。
"""
import json
import random

from strategies import FAMILY_GRID, FAMILY_META, make_strategy_json, validate_strategy_json

PARAM_BOUNDS = {
    "fast": (3, 60), "slow": (5, 200), "signal": (3, 30),
    "rsi_n": (2, 30), "buy": (10, 45), "sell": (55, 90),
    "boll_n": (5, 60), "boll_k": (1.0, 3.5), "reversion": (0, 1),
    "entry_n": (5, 90), "exit_n": (3, 45),
    "atr_stop": (0.8, 4.0), "atr_mult": (0.5, 3.0), "exit_ma": (3, 40),
    "mom_n": (2, 120), "thr": (0.005, 0.15),
    "vol_n": (3, 40), "vol_mult": (1.1, 4.0),
    "ma_filter": (5, 120), "rsi_lo": (20, 60), "rsi_hi": (55, 90),
}
INT_PARAMS = {"fast", "slow", "signal", "rsi_n", "boll_n", "reversion", "entry_n", "exit_n", "exit_ma",
              "mom_n", "vol_n", "ma_filter", "rsi_lo", "rsi_hi"}


def _param_key(family, params):
    return family + "|" + json.dumps({k: round(float(v), 4) for k, v in sorted(params.items())}, sort_keys=True)


def _fix_relations(family, p):
    p = dict(p)
    if family in ("ma_cross", "macd"):
        if p.get("fast", 1) >= p.get("slow", 2):
            p["fast"], p["slow"] = max(2, p["slow"] // 2), max(p["fast"] + 5, p["slow"])
        if family == "macd" and p.get("signal", 1) >= p.get("slow", 10):
            p["signal"] = max(3, p["slow"] // 3)
    if family == "rsi_reversion":
        if p.get("buy", 30) >= p.get("sell", 70):
            p["buy"], p["sell"] = 30, 70
    if family in ("donchian", "turtle"):
        if p.get("exit_n", 10) >= p.get("entry_n", 20):
            p["exit_n"] = max(3, p["entry_n"] // 2)
    if family == "multifactor" and p.get("rsi_lo", 40) >= p.get("rsi_hi", 75):
        p["rsi_lo"], p["rsi_hi"] = 40, 75
    for k in list(p.keys()):
        if k in INT_PARAMS:
            p[k] = int(round(p[k]))
        elif k in PARAM_BOUNDS:
            lo, hi = PARAM_BOUNDS[k]
            p[k] = round(max(lo, min(hi, float(p[k]))), 4)
    return p


def _clamp_params(family, p):
    out = {}
    for k, v in p.items():
        if k not in PARAM_BOUNDS:
            out[k] = v
            continue
        lo, hi = PARAM_BOUNDS[k]
        v = max(lo, min(hi, float(v)))
        out[k] = int(round(v)) if k in INT_PARAMS else round(v, 4)
    return _fix_relations(family, out)


def _mutate(rng, parent, strength=1.0):
    fam = parent["strategy_family"]
    p = dict(parent["parameters"])
    keys = [k for k in p if k in PARAM_BOUNDS and k != "reversion"]
    if fam == "boll" and "reversion" in p:
        keys.append("reversion")
    if not keys:
        keys = list(p.keys())
    n_mut = 1 if rng.random() < 0.65 else 2
    for k in rng.sample(keys, min(n_mut, len(keys))):
        lo, hi = PARAM_BOUNDS.get(k, (0, 1))
        span = hi - lo
        if k == "reversion":
            p[k] = 1 - int(p.get(k, 1))
        elif k in ("thr", "rsi_lo", "rsi_hi", "vol_mult", "atr_stop", "atr_mult", "boll_k"):
            delta = rng.gauss(0, span * 0.12 * strength)
            p[k] = float(p[k]) + delta
        elif k in ("buy", "sell"):
            p[k] = float(p[k]) + rng.gauss(0, 4 * strength)
        else:
            delta = int(round(rng.gauss(0, max(1, span * 0.08) * strength)))
            if delta == 0:
                delta = rng.choice([-2, -1, 1, 2])
            p[k] = int(p[k]) + delta
    # 15% 概率微调止损/止盈
    extra = {}
    if rng.random() < 0.25:
        extra["stop_loss"] = round(min(0.25, max(0.02, parent["stop_loss"] * rng.uniform(0.8, 1.25))), 4)
    if rng.random() < 0.25:
        extra["take_profit"] = round(min(1.5, max(0.08, parent["take_profit"] * rng.uniform(0.8, 1.3))), 4)
    p = _clamp_params(fam, p)
    return fam, p, extra


def _crossover(rng, a, b):
    fam = a["strategy_family"]
    p = {}
    keys = set(a["parameters"]) | set(b["parameters"])
    for k in keys:
        if k in a["parameters"] and k in b["parameters"]:
            p[k] = (a if rng.random() < 0.5 else b)["parameters"][k]
        elif k in a["parameters"]:
            p[k] = a["parameters"][k]
        else:
            p[k] = b["parameters"][k]
    extra = {
        "stop_loss": a["stop_loss"] if rng.random() < 0.5 else b["stop_loss"],
        "take_profit": a["take_profit"] if rng.random() < 0.5 else b["take_profit"],
    }
    return fam, _clamp_params(fam, p), extra


def _explore(rng, family):
    grid = FAMILY_GRID[family]
    base = dict(rng.choice(grid))
    # 在合法边界内随机扰动形成新探索个体
    for k in list(base.keys()):
        lo, hi = PARAM_BOUNDS[k]
        if k == "reversion":
            base[k] = rng.randint(0, 1)
        elif k in INT_PARAMS:
            base[k] = int(round(lo + (hi - lo) * rng.random()))
        else:
            base[k] = round(lo + (hi - lo) * rng.random(), 4)
    if family == "rsi_reversion":
        base["buy"] = rng.randint(15, 35)
        base["sell"] = rng.randint(65, 85)
    if family == "momentum":
        base["thr"] = round(rng.uniform(0.01, 0.09), 4)
    if family == "multifactor":
        base["thr"] = round(max(0.0, rng.uniform(0.0, 0.06)), 4)
        base["rsi_lo"] = rng.randint(35, 50)
        base["rsi_hi"] = rng.randint(65, 80)
    return family, _clamp_params(family, base), {}


def evolve(generation, parents, existing_keys, ai_strategy=None):
    """生成下一代的 10 个新策略。

    parents: 上一轮按评分排序的活跃策略（至少 1 个也可）；existing_keys: 已存在策略去重集合。
    返回 (new_strategies, stats) 或 ([], {"reason": ...})。
    """
    if not parents:
        return [], {"reason": "无可用父代策略"}
    rng = random.Random(0x51A7 + generation * 7919)
    top = parents[:max(4, min(20, len(parents)))]
    seen = set(existing_keys)
    out = []
    plan = [("MUTATION", 4), ("CROSSOVER", 3), ("EXPLORATION", 2), ("AI_INNOVATION", 1)]
    origin_zh = {"MUTATION": "变异", "CROSSOVER": "交叉", "EXPLORATION": "探索", "AI_INNOVATION": "AI创新"}
    made = {}
    attempts = 0
    for origin, count in plan:
        made_n = 0
        guard = 0
        while made_n < count and guard < 40:
            guard += 1
            attempts += 1
            extra = {}
            parent_id = None
            fam = None
            p = None
            if origin == "AI_INNOVATION":
                if made_n == 0 and ai_strategy is not None:
                    cand = ai_strategy
                    fam = cand["strategy_family"]
                    p = dict(cand["parameters"])
                    extra = {"stop_loss": cand["stop_loss"], "take_profit": cand["take_profit"]}
                    parent_id = cand.get("parent_strategy_id")
                else:
                    origin_eff_local = True
                    # 本地创新：从表现最好策略的家族出发做较大步长变异
                    base = rng.choice(top[:min(5, len(top))])
                    fam, p, extra = _mutate(rng, base, strength=2.2)
            elif origin == "MUTATION":
                base = rng.choice(top[:min(8, len(top))])
                parent_id = base["strategy_id"]
                fam, p, extra = _mutate(rng, base, strength=1.0 if rng.random() < 0.7 else 1.6)
            elif origin == "CROSSOVER":
                if len(top) >= 2:
                    a, b = rng.sample(top[:min(10, len(top))], 2)
                    parent_id = a["strategy_id"]
                    fam, p, extra = _crossover(rng, a, b)
                else:
                    base = top[0]
                    parent_id = base["strategy_id"]
                    fam, p, extra = _mutate(rng, base, strength=1.3)
            else:  # EXPLORATION
                fam = rng.choice(list(FAMILY_META.keys()))
                fam, p, extra = _explore(rng, fam)
            # 确保参数族与条件一致
            key = _param_key(fam, p)
            if key in seen:
                continue
            seen.add(key)
            s = make_strategy_json(fam, p, generation=generation, parent=parent_id,
                                   origin=origin, name_suffix="·" + origin_zh[origin])
            if extra:
                if "stop_loss" in extra:
                    s["stop_loss"] = float(extra["stop_loss"])
                if "take_profit" in extra:
                    s["take_profit"] = float(extra["take_profit"])
            ok, errs = validate_strategy_json(s)
            if not ok:
                continue
            if s["strategy_id"] in [x["strategy_id"] for x in out]:
                continue
            out.append(s)
            made_n += 1
            if made_n >= count:
                break
        if len(out) >= 10:
            break
    stats = {
        "requested": 10, "created": len(out), "attempts": attempts,
        "by_origin": {o: len([s for s in out if s["origin"] == o]) for o in ("MUTATION", "CROSSOVER", "EXPLORATION", "AI_INNOVATION")},
        "generation": generation,
    }
    return out, stats
