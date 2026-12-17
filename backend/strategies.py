"""策略定义与条件求值：10 家族 × 10 参数变体 = 100 个内置策略。

策略全部以白名单 JSON 描述；条件由固定词表的操作数 + 比较符组成，
绝不使用 eval/exec/动态代码执行。
"""
import copy
import hashlib
import json

import numpy as np

from indicators import atr, boll, donchian, ema, macd, rsi, sma

# 允许的操作数与比较符（白名单）
OPERANDS = {
    "close", "open", "high", "low", "volume", "pct",
    "ma_fast", "ma_slow", "ma_mid", "ma_exit", "ma_filter",
    "vma", "vol_ratio", "rsi", "rsi_fast",
    "dif", "dea", "hist",
    "boll_up", "boll_mid", "boll_dn",
    "atr", "atr_long", "atr_ratio",
    "don_up", "don_dn", "don_exit_up", "don_exit_dn", "don_long_up",
    "ret", "ret_short", "vol20", "prev_high", "prev_low",
}
OPS = {">", "<", ">=", "<="}
FAMILY_META = {
    "ma_cross": {"zh": "双均线趋势", "en": "MA CROSS TREND"},
    "macd": {"zh": "MACD", "en": "MACD MOMENTUM"},
    "rsi_reversion": {"zh": "RSI均值回归", "en": "RSI MEAN REVERSION"},
    "boll": {"zh": "布林带", "en": "BOLLINGER BANDS"},
    "donchian": {"zh": "唐奇安通道突破", "en": "DONCHIAN BREAKOUT"},
    "turtle": {"zh": "海龟趋势", "en": "TURTLE TREND"},
    "atr_vol": {"zh": "ATR波动率", "en": "ATR VOLATILITY"},
    "momentum": {"zh": "动量轮动", "en": "MOMENTUM ROTATION"},
    "volume_break": {"zh": "成交量突破", "en": "VOLUME BREAKOUT"},
    "multifactor": {"zh": "多因子组合", "en": "MULTI-FACTOR"},
}

# 每个家族的 10 个参数变体（参数名 -> 值）
FAMILY_GRID = {
    "ma_cross": [
        {"fast": 5, "slow": 10}, {"fast": 5, "slow": 20}, {"fast": 10, "slow": 20},
        {"fast": 10, "slow": 30}, {"fast": 10, "slow": 60}, {"fast": 20, "slow": 60},
        {"fast": 5, "slow": 30}, {"fast": 15, "slow": 40}, {"fast": 20, "slow": 50},
        {"fast": 30, "slow": 120},
    ],
    "macd": [
        {"fast": 12, "slow": 26, "signal": 9}, {"fast": 6, "slow": 13, "signal": 5},
        {"fast": 8, "slow": 17, "signal": 9}, {"fast": 10, "slow": 20, "signal": 7},
        {"fast": 12, "slow": 26, "signal": 5}, {"fast": 5, "slow": 34, "signal": 5},
        {"fast": 6, "slow": 19, "signal": 6}, {"fast": 9, "slow": 21, "signal": 8},
        {"fast": 13, "slow": 30, "signal": 10}, {"fast": 16, "slow": 40, "signal": 12},
    ],
    "rsi_reversion": [
        {"rsi_n": 6, "buy": 20, "sell": 80}, {"rsi_n": 6, "buy": 25, "sell": 75},
        {"rsi_n": 14, "buy": 25, "sell": 75}, {"rsi_n": 14, "buy": 30, "sell": 70},
        {"rsi_n": 14, "buy": 20, "sell": 80}, {"rsi_n": 12, "buy": 25, "sell": 75},
        {"rsi_n": 9, "buy": 25, "sell": 75}, {"rsi_n": 14, "buy": 15, "sell": 85},
        {"rsi_n": 7, "buy": 20, "sell": 80}, {"rsi_n": 21, "buy": 30, "sell": 70},
    ],
    "boll": [
        {"boll_n": 20, "boll_k": 2.0, "reversion": 1}, {"boll_n": 20, "boll_k": 1.5, "reversion": 1},
        {"boll_n": 20, "boll_k": 2.5, "reversion": 1}, {"boll_n": 26, "boll_k": 2.0, "reversion": 1},
        {"boll_n": 15, "boll_k": 2.0, "reversion": 1}, {"boll_n": 20, "boll_k": 1.8, "reversion": 0},
        {"boll_n": 30, "boll_k": 2.0, "reversion": 0}, {"boll_n": 10, "boll_k": 2.0, "reversion": 0},
        {"boll_n": 20, "boll_k": 2.2, "reversion": 0}, {"boll_n": 25, "boll_k": 1.8, "reversion": 0},
    ],
    "donchian": [
        {"entry_n": 20, "exit_n": 10}, {"entry_n": 55, "exit_n": 20}, {"entry_n": 10, "exit_n": 5},
        {"entry_n": 15, "exit_n": 8}, {"entry_n": 30, "exit_n": 15}, {"entry_n": 40, "exit_n": 20},
        {"entry_n": 60, "exit_n": 30}, {"entry_n": 25, "exit_n": 12}, {"entry_n": 35, "exit_n": 18},
        {"entry_n": 45, "exit_n": 20},
    ],
    "turtle": [
        {"entry_n": 20, "exit_n": 10, "atr_stop": 1.5}, {"entry_n": 20, "exit_n": 10, "atr_stop": 2.0},
        {"entry_n": 55, "exit_n": 20, "atr_stop": 1.5}, {"entry_n": 55, "exit_n": 20, "atr_stop": 2.0},
        {"entry_n": 55, "exit_n": 20, "atr_stop": 2.5}, {"entry_n": 30, "exit_n": 15, "atr_stop": 2.0},
        {"entry_n": 40, "exit_n": 20, "atr_stop": 1.8}, {"entry_n": 20, "exit_n": 10, "atr_stop": 2.5},
        {"entry_n": 60, "exit_n": 30, "atr_stop": 2.0}, {"entry_n": 45, "exit_n": 20, "atr_stop": 1.6},
    ],
    "atr_vol": [
        {"entry_n": 20, "atr_mult": 1.0, "exit_ma": 10}, {"entry_n": 20, "atr_mult": 1.2, "exit_ma": 10},
        {"entry_n": 10, "atr_mult": 1.0, "exit_ma": 5}, {"entry_n": 10, "atr_mult": 1.3, "exit_ma": 10},
        {"entry_n": 15, "atr_mult": 1.1, "exit_ma": 10}, {"entry_n": 30, "atr_mult": 1.0, "exit_ma": 20},
        {"entry_n": 20, "atr_mult": 0.9, "exit_ma": 20}, {"entry_n": 25, "atr_mult": 1.4, "exit_ma": 15},
        {"entry_n": 40, "atr_mult": 1.2, "exit_ma": 20}, {"entry_n": 20, "atr_mult": 1.6, "exit_ma": 10},
    ],
    "momentum": [
        {"mom_n": 5, "thr": 0.02}, {"mom_n": 10, "thr": 0.03}, {"mom_n": 20, "thr": 0.05},
        {"mom_n": 60, "thr": 0.08}, {"mom_n": 10, "thr": 0.05}, {"mom_n": 20, "thr": 0.03},
        {"mom_n": 3, "thr": 0.015}, {"mom_n": 30, "thr": 0.06}, {"mom_n": 15, "thr": 0.04},
        {"mom_n": 40, "thr": 0.07},
    ],
    "volume_break": [
        {"vol_n": 5, "vol_mult": 1.5, "exit_ma": 10}, {"vol_n": 5, "vol_mult": 2.0, "exit_ma": 10},
        {"vol_n": 5, "vol_mult": 2.5, "exit_ma": 10}, {"vol_n": 10, "vol_mult": 2.0, "exit_ma": 10},
        {"vol_n": 20, "vol_mult": 1.8, "exit_ma": 20}, {"vol_n": 5, "vol_mult": 3.0, "exit_ma": 10},
        {"vol_n": 10, "vol_mult": 1.5, "exit_ma": 20}, {"vol_n": 20, "vol_mult": 2.2, "exit_ma": 20},
        {"vol_n": 10, "vol_mult": 3.0, "exit_ma": 5}, {"vol_n": 5, "vol_mult": 1.8, "exit_ma": 20},
    ],
    "multifactor": [
        {"ma_filter": 20, "mom_n": 20, "thr": 0.00, "rsi_lo": 45, "rsi_hi": 75},
        {"ma_filter": 20, "mom_n": 20, "thr": 0.02, "rsi_lo": 45, "rsi_hi": 75},
        {"ma_filter": 60, "mom_n": 20, "thr": 0.00, "rsi_lo": 40, "rsi_hi": 75},
        {"ma_filter": 60, "mom_n": 60, "thr": 0.05, "rsi_lo": 45, "rsi_hi": 80},
        {"ma_filter": 20, "mom_n": 10, "thr": 0.01, "rsi_lo": 40, "rsi_hi": 70},
        {"ma_filter": 20, "mom_n": 5, "thr": 0.00, "rsi_lo": 40, "rsi_hi": 75},
        {"ma_filter": 30, "mom_n": 20, "thr": 0.03, "rsi_lo": 45, "rsi_hi": 70},
        {"ma_filter": 60, "mom_n": 10, "thr": 0.02, "rsi_lo": 40, "rsi_hi": 80},
        {"ma_filter": 20, "mom_n": 20, "thr": 0.03, "rsi_lo": 50, "rsi_hi": 75},
        {"ma_filter": 60, "mom_n": 20, "thr": 0.02, "rsi_lo": 45, "rsi_hi": 70},
    ],
}

# 每个家族的条件模板（操作数 -> 数据库）；reversion 双模式由参数决定
CONDITIONS = {
    "ma_cross": {
        "entry": [["ma_fast", ">", "ma_slow"]],
        "exit": [["ma_fast", "<", "ma_slow"]],
        "stop_loss": 0.08, "take_profit": 0.30,
    },
    "macd": {
        "entry": [["dif", ">", "dea"], ["hist", ">", 0]],
        "exit": [["dif", "<", "dea"]],
        "stop_loss": 0.08, "take_profit": 0.35,
    },
    "rsi_reversion": {
        "entry": [["rsi", "<", "buy"]],
        "exit": [["rsi", ">", "sell"]],
        "stop_loss": 0.07, "take_profit": 0.20,
    },
    "boll": {
        "entry": [["close", "<", "boll_dn"]],
        "exit": [["close", ">", "boll_mid"]],
        "stop_loss": 0.08, "take_profit": 0.25,
    },
    "donchian": {
        "entry": [["close", ">", "don_up"]],
        "exit": [["close", "<", "don_dn"]],
        "stop_loss": 0.10, "take_profit": 0.40,
    },
    "turtle": {
        "entry": [["close", ">", "don_long_up"]],
        "exit": [["close", "<", "don_dn"]],
        "stop_loss": 0.10, "take_profit": 0.50,
    },
    "atr_vol": {
        "entry": [["close", ">", "don_up"], ["atr_ratio", "<", "atr_mult"]],
        "exit": [["close", "<", "ma_exit"]],
        "stop_loss": 0.08, "take_profit": 0.30,
    },
    "momentum": {
        "entry": [["ret", ">", "thr"]],
        "exit": [["ret", "<", 0]],
        "stop_loss": 0.09, "take_profit": 0.30,
    },
    "volume_break": {
        "entry": [["vol_ratio", ">", "vol_mult"], ["close", ">", "ma_filter"]],
        "exit": [["close", "<", "ma_exit"]],
        "stop_loss": 0.08, "take_profit": 0.30,
    },
    "multifactor": {
        "entry": [["close", ">", "ma_filter"], ["ret", ">", "thr"], ["rsi", ">", "rsi_lo"], ["rsi", "<", "rsi_hi"]],
        "exit": [["close", "<", "ma_filter"]],
        "stop_loss": 0.08, "take_profit": 0.35,
    },
}


def make_strategy_json(family, params, generation=0, strategy_id=None, parent=None, origin="builtin", name_suffix=""):
    tpl = CONDITIONS[family]
    p = dict(params)
    # 布林带：reversion=0 时改为突破模式
    entry = copy.deepcopy(tpl["entry"])
    exit_ = copy.deepcopy(tpl["exit"])
    if family == "boll" and int(p.get("reversion", 1)) == 0:
        entry = [["close", ">", "boll_up"]]
        exit_ = [["close", "<", "boll_mid"]]
    # 条件里 right 为参数字符串且不存在于操作数白名单时，视为参数名（数值）
    sid = strategy_id or "S-" + hashlib.md5(
        json.dumps([family, sorted(p.items())], ensure_ascii=False, default=str).encode()
    ).hexdigest()[:8].upper()
    meta = FAMILY_META[family]
    desc = " / ".join(f"{k}={v}" for k, v in p.items())
    return {
        "strategy_id": sid,
        "strategy_name": f"{meta['zh']} {name_suffix}".strip() + (f" #{sid[-4:]}" if not name_suffix else ""),
        "strategy_family": family,
        "family_zh": meta["zh"],
        "family_en": meta["en"],
        "description": desc,
        "indicators": _family_indicators(family),
        "parameters": p,
        "entry_conditions": entry,
        "exit_conditions": exit_,
        "stop_loss": float(p.get("stop_loss", tpl["stop_loss"])),
        "take_profit": float(p.get("take_profit", tpl["take_profit"])),
        "position_size": 1.0,
        "risk_limits": {"max_drawdown": 0.30, "max_position": 1.0, "daily_loss_stop": 0.05},
        "parent_strategy_id": parent,
        "generation": generation,
        "origin": origin,
    }


def _family_indicators(family):
    return {
        "ma_cross": ["MA"], "macd": ["EMA", "MACD"], "rsi_reversion": ["RSI"],
        "boll": ["BOLL"], "donchian": ["DONCHIAN"], "turtle": ["DONCHIAN", "ATR"],
        "atr_vol": ["DONCHIAN", "ATR", "MA"], "momentum": ["ROC"],
        "volume_break": ["VOLUME_MA", "MA"], "multifactor": ["MA", "ROC", "RSI"],
    }[family]


def build_builtin_strategies():
    """生成 100 个内置策略 JSON（10 家族 × 10 变体），确定性且已去重。"""
    out, seen = [], set()
    for family, grid in FAMILY_GRID.items():
        for i, params in enumerate(grid):
            s = make_strategy_json(family, params, generation=0, origin="builtin",
                                   name_suffix=f"V{i + 1:02d}")
            key = (family, json.dumps(s["parameters"], sort_keys=True))
            if key in seen:
                continue
            seen.add(key)
            out.append(s)
    return out


# ---------- 条件求值 ----------
def _shift(x, n):
    out = np.full(len(x), np.nan)
    if n < len(x):
        out[n:] = x[:len(x) - n]
    return out


def resolve_operand(data, params, name, cache):
    """把操作数名解析为按 bar 对齐的 np 数组；cache 复用同参数计算。"""
    if name in cache:
        return cache[name]
    close, high, low, vol = data["close"], data["high"], data["low"], data["volume"]
    p = params
    v = None
    if name in ("close", "open", "high", "low", "volume", "pct"):
        v = data[name]
    elif name == "ma_fast":
        v = sma(close, p.get("fast", p.get("rsi_n", 10)))
    elif name == "ma_slow":
        v = sma(close, p.get("slow", 20))
    elif name == "ma_mid":
        v = sma(close, p.get("mid", 20))
    elif name == "ma_exit":
        v = sma(close, p.get("exit_ma", 10))
    elif name == "ma_filter":
        v = sma(close, p.get("ma_filter", 20))
    elif name == "vma":
        v = sma(vol, p.get("vol_n", 20))
    elif name == "vol_ratio":
        base = sma(vol, p.get("vol_n", 20))
        v = np.divide(vol, base, out=np.full_like(vol, np.nan), where=base > 0)
    elif name == "rsi":
        v = rsi(close, p.get("rsi_n", 14))
    elif name == "rsi_fast":
        v = rsi(close, 6)
    elif name in ("dif", "dea", "hist"):
        dif, dea, hist = macd(close, p.get("fast", 12), p.get("slow", 26), p.get("signal", 9))
        cache.update({"dif": dif, "dea": dea, "hist": hist})
        v = cache[name]
    elif name in ("boll_up", "boll_mid", "boll_dn"):
        up, mid, dn = boll(close, p.get("boll_n", 20), p.get("boll_k", 2.0))
        cache.update({"boll_up": up, "boll_mid": mid, "boll_dn": dn})
        v = cache[name]
    elif name == "atr":
        v = atr(high, low, close, p.get("atr_n", 14))
    elif name == "atr_long":
        v = atr(high, low, close, max(30, p.get("atr_n", 14) * 4))
    elif name == "atr_ratio":
        a = atr(high, low, close, 14)
        al = atr(high, low, close, 56)
        cache["atr"], cache["atr_long"] = a, al
        v = np.divide(a, al, out=np.full_like(a, np.nan), where=al > 0)
    elif name in ("don_up", "don_dn"):
        up, dn = donchian(high, low, p.get("entry_n", 20))
        cache.update({"don_up": up, "don_dn": dn})
        v = cache[name]
    elif name in ("don_exit_up", "don_exit_dn"):
        up, dn = donchian(high, low, p.get("exit_n", 10))
        cache.update({"don_exit_up": up, "don_exit_dn": dn})
        v = cache[name]
    elif name == "don_long_up":
        up, _ = donchian(high, low, p.get("entry_n", 55))
        cache["don_long_up"] = up
        v = up
    elif name == "ret":
        n = int(p.get("mom_n", 20))
        prev = _shift(close, n + 1)
        v = np.divide(close, prev, out=np.full_like(close, np.nan), where=prev > 0) - 1.0
    elif name == "ret_short":
        prev = _shift(close, 6)
        v = np.divide(close, prev, out=np.full_like(close, np.nan), where=prev > 0) - 1.0
    elif name == "vol20":
        v = np.full(len(close), np.nan)
        for i in range(20, len(close)):
            v[i] = np.std(data["pct"][i - 19:i + 1])
    elif name == "prev_high":
        v = np.maximum(_shift(high, 1), _shift(high, 2))
        v = np.fmax(v, _shift(high, 3))
    elif name == "prev_low":
        v = np.minimum(_shift(low, 1), _shift(low, 2))
        v = np.fmin(v, _shift(low, 3))
    if v is None:
        raise ValueError(f"未知操作数 {name}")
    cache[name] = v
    return v


def _cmp(lhs, op, rhs):
    if op == ">":
        return lhs > rhs
    if op == "<":
        return lhs < rhs
    if op == ">=":
        return lhs >= rhs
    if op == "<=":
        return lhs <= rhs
    raise ValueError(f"非法比较符 {op}")


def evaluate_conditions(data, strategy, mode="entry"):
    """返回逐 bar 布尔数组；mode=entry 时全部条件同时满足，exit 时任一满足。"""
    cache = {}
    params = strategy.get("parameters", {})
    conds = strategy.get("entry_conditions" if mode == "entry" else "exit_conditions", [])
    n = len(data["close"])
    res = np.zeros(n, dtype=bool) if mode == "entry" else np.zeros(n, dtype=bool)
    first = True
    for left, op, right in conds:
        lhs = resolve_operand(data, params, left, cache)
        if isinstance(right, str) and right not in OPERANDS:
            # 参数名或数值字符串
            if right in params:
                rhs = float(params[right])
            else:
                try:
                    rhs = float(right)
                except ValueError:
                    rhs = resolve_operand(data, params, right, cache)
        elif isinstance(right, str):
            rhs = resolve_operand(data, params, right, cache)
        else:
            rhs = float(right)
        with np.errstate(invalid="ignore"):
            c = _cmp(lhs, op, rhs)
        c = c & ~np.isnan(lhs)
        if isinstance(rhs, np.ndarray):
            c = c & ~np.isnan(rhs)
        res = (res | c) if mode == "exit" else (res & c if not first else c)
        first = False
    return res


# ---------- JSON 校验（AI 生成与本地进化共用） ----------
def validate_strategy_json(obj):
    """严格校验策略 JSON；返回 (ok, errors)。禁止可执行内容。"""
    errors = []
    if not isinstance(obj, dict):
        return False, ["策略必须是 JSON 对象"]
    required = ["strategy_name", "strategy_family", "indicators", "parameters",
                "entry_conditions", "exit_conditions", "stop_loss", "take_profit",
                "position_size", "risk_limits"]
    for k in required:
        if k not in obj:
            errors.append(f"缺少字段 {k}")
    fam = obj.get("strategy_family")
    if fam not in FAMILY_META:
        errors.append(f"未知策略家族 {fam}")
    params = obj.get("parameters")
    if not isinstance(params, dict) or not params:
        errors.append("parameters 必须是非空对象")
    else:
        for k, v in params.items():
            if not isinstance(k, str) or not k.replace("_", "").isalnum():
                errors.append(f"非法参数名 {k}")
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                errors.append(f"参数 {k} 必须为数值")
            elif not (-1000 <= float(v) <= 100000):
                errors.append(f"参数 {k} 超出范围")
    for field in ("entry_conditions", "exit_conditions"):
        conds = obj.get(field)
        if not isinstance(conds, list) or not conds:
            errors.append(f"{field} 必须是非空数组")
            continue
        for c in conds:
            if not isinstance(c, (list, tuple)) or len(c) != 3:
                errors.append(f"{field} 条件格式须为 [left, op, right]")
                continue
            left, op, right = c
            if left not in OPERANDS:
                errors.append(f"不允许的操作数 {left}")
            if op not in OPS:
                errors.append(f"不允许的比较符 {op}")
            if isinstance(right, str) and right not in OPERANDS and right not in (params or {}):
                errors.append(f"条件右值不允许: {right}")
            if not isinstance(right, (str, int, float)) or isinstance(right, bool):
                errors.append("条件右值类型非法")
    for field, lo, hi in (("stop_loss", 0.005, 0.5), ("take_profit", 0.01, 3.0), ("position_size", 0.05, 1.0)):
        v = obj.get(field)
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not (lo <= float(v) <= hi):
            errors.append(f"{field} 须在 {lo}~{hi} 之间")
    rl = obj.get("risk_limits")
    if not isinstance(rl, dict):
        errors.append("risk_limits 必须是对象")
    return (len(errors) == 0), errors
