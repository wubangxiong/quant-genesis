"""个股分析：输入股票代码，基于真实前复权日线 + 实时报价计算真实技术指标。

- 优先使用用户自备 DeepSeek Key（请求头传入，不落盘、不写日志）；未配置或调用失败时，
  明确标记为 LOCAL RULES（本地规则分析），绝不伪造 AI。
- 所有数值均来自 datasource/indicators 的真实计算；不构成投资建议。
"""
import json
import math
import os
import re

import numpy as np
import requests

from ai import DEEPSEEK_MODEL, DEEPSEEK_URL, resolve_key, resolve_model
from datasource import DataSourceError, fetch_quotes, get_kline
from db import query_one
from indicators import compute_all


def normalize_symbol(raw):
    s = str(raw or "").strip().lower().replace(" ", "")
    if not s:
        raise ValueError("请输入股票代码")
    m = re.match(r"^(sh|sz)(\d{6})$", s)
    if m:
        return m.group(1) + m.group(2), m.group(2), m.group(1).upper()
    m = re.match(r"^(\d{6})\.(sh|sz|ss)$", s)
    if m:
        mk = "sh" if m.group(2) in ("sh", "ss") else "sz"
        return mk + m.group(1), m.group(1), mk.upper()
    m = re.match(r"^(\d{6})$", s)
    if m:
        d = m.group(1)
        if d[0] in ("6", "9"):
            return "sh" + d, d, "SH"
        if d[0] in ("0", "3"):
            return "sz" + d, d, "SZ"
        raise ValueError("暂只支持沪深 A 股代码（60/68/00/30 开头）")
    raise ValueError("股票代码格式不正确，请输入 6 位数字代码，如 600519")


def _last(arr):
    if arr is None or len(arr) == 0:
        return None
    v = float(arr[-1])
    return None if not np.isfinite(v) else round(v, 4)


def _round(v, digits=4):
    if v is None or not isinstance(v, (int, float)) or not math.isfinite(v):
        return None
    return round(float(v), digits)


def _symbol_name(symbol):
    try:
        row = query_one("SELECT name FROM symbols WHERE symbol=? LIMIT 1", (symbol,))
        return (row or {}).get("name") or ""
    except Exception:
        return ""


def _local_summary(f):
    ind = f["indicators"]
    parts = [
        f"{f['name'] or f['code']}({f['code']}) 截至 {f['as_of']} 收盘 {f['price']:.2f}",
        f"近5日 {_pct_txt(ind.get('ret5'))}、近20日 {_pct_txt(ind.get('ret20'))}",
        f"股价{'高于' if (ind.get('ma20') and f['price'] > ind['ma20']) else '低于'}MA20（{ind.get('ma20')}）",
        f"MA5/MA20 {'多头' if (ind.get('ma5') or 0) > (ind.get('ma20') or 0) else '空头'}排列",
        f"MACD柱 {'为正' if (ind.get('hist') or 0) >= 0 else '为负'}（DIF {ind.get('dif')} / DEA {ind.get('dea')}）",
        f"RSI14 {ind.get('rsi14')}",
        f"BOLL %b {ind.get('boll_pctb')}",
        f"ATR14 占价格 {ind.get('atr_pct')}%",
        f"60日最大回撤 {_pct_txt(ind.get('drawdown60'))}",
        f"技术面倾向：{f['bias']}",
    ]
    return "；".join(parts) + "。以上为基于真实历史日线的规则化技术分析，不构成投资建议。"


def _pct_txt(v):
    if v is None:
        return "--"
    return (f"+{v * 100:.2f}%" if v >= 0 else f"{v * 100:.2f}%")


def _deepseek_narrative(f, key=None, model=None):
    k, _src = resolve_key(key)
    if not k:
        return None, "未配置 DeepSeek Key，使用本地规则分析（LOCAL RULES）"
    facts = {
        "symbol": f["symbol"], "name": f["name"], "as_of": f["as_of"], "price": f["price"],
        "indicators": f["indicators"], "signals": [s["label"] + ":" + s["note"] for s in f["signals"]],
        "bias": f["bias"], "risk": f["risk"],
    }
    try:
        r = requests.post(
            DEEPSEEK_URL,
            headers={"Authorization": f"Bearer {k}", "Content-Type": "application/json"},
            json={
                "model": resolve_model(model),
                "messages": [
                    {"role": "system", "content": "你是严谨的量化技术分析师。只根据给定真实数据做客观技术面解读，不得编造数据，不给出买卖指令，控制在160字内。"},
                    {"role": "user", "content": "基于以下真实行情计算结果写一段简洁技术面解读：" + json.dumps(facts, ensure_ascii=False)},
                ],
                "temperature": 0.3,
                "max_tokens": 400,
            },
            timeout=25,
        )
        if r.status_code != 200:
            return None, f"DeepSeek HTTP {r.status_code}，已回退本地规则分析"
        data = r.json()
        txt = (data.get("choices") or [{}])[0].get("message", {}).get("content", "").strip()
        if not txt:
            return None, "DeepSeek 返回为空，已回退本地规则分析"
        return txt, "由 DeepSeek 基于上述真实指标生成解读"
    except Exception as e:  # noqa: BLE001
        return None, f"DeepSeek 调用失败（{type(e).__name__}），已回退本地规则分析"


def analyze_stock(raw_code, key=None, model=None):
    symbol, code, market = normalize_symbol(raw_code)
    klines, source = get_kline(symbol, 650)
    if len(klines) < 30:
        raise DataSourceError(f"{symbol} 日线数据不足（{len(klines)} 根）")
    d = compute_all(klines)
    close = d["close"]
    high = d["high"]
    low = d["low"]
    vol = d["volume"]
    n = len(close)
    c = float(close[-1])

    quote = None
    try:
        q = fetch_quotes([symbol]).get(symbol)
        if q and q.get("price") and q["price"] > 0:
            quote = q
    except Exception:
        quote = None

    name = (quote or {}).get("name") or _symbol_name(symbol) or ""

    def ret(nb):
        if n <= nb:
            return None
        p0 = float(close[-1 - nb])
        return (c / p0 - 1) if p0 > 0 else None

    macd_t = d["macd"]
    dif, dea, hist = _last(macd_t[0]), _last(macd_t[1]), _last(macd_t[2])
    boll_up, boll_mid, boll_dn = _last(d["boll20"][0]), _last(d["boll20"][1]), _last(d["boll20"][2])
    ma5, ma10, ma20, ma60 = _last(d["ma5"]), _last(d["ma10"]), _last(d["ma20"]), _last(d["ma60"])
    rsi6, rsi14 = _last(d["rsi6"]), _last(d["rsi14"])
    atr14 = _last(d["atr14"])
    vma20 = _last(d["vma20"])
    vol_ratio = (float(vol[-1]) / vma20) if vma20 and vma20 > 0 else None

    win = close[-60:] if n >= 60 else close
    peak = np.maximum.accumulate(win)
    dd60 = float(np.min(win / peak - 1))
    vol20 = None
    if n > 21:
        rets = np.diff(close[-21:]) / np.maximum(close[-21:-1], 1e-9)
        vol20 = float(np.std(rets) * math.sqrt(252))
    lo60 = float(np.min(low[-60:])) if n >= 60 else float(np.min(low))
    hi60 = float(np.max(high[-60:])) if n >= 60 else float(np.max(high))
    pos60 = (c - lo60) / (hi60 - lo60) if hi60 > lo60 else None
    boll_pctb = ((c - boll_dn) / (boll_up - boll_dn)) if (boll_up is not None and boll_dn is not None and boll_up > boll_dn) else None

    indicators = {
        "ma5": ma5, "ma10": ma10, "ma20": ma20, "ma60": ma60,
        "rsi6": rsi6, "rsi14": rsi14,
        "dif": dif, "dea": dea, "hist": hist,
        "boll_up": boll_up, "boll_mid": boll_mid, "boll_dn": boll_dn, "boll_pctb": _round(boll_pctb),
        "atr14": atr14, "atr_pct": _round((atr14 / c * 100) if atr14 and c else None, 2),
        "vol_ratio": _round(vol_ratio, 2),
        "ret5": _round(ret(5)), "ret20": _round(ret(20)), "ret60": _round(ret(60)),
        "vol20": _round(vol20), "drawdown60": _round(dd60), "pos60": _round(pos60),
    }

    signals = []
    score = 0

    if ma20 is not None:
        above = c > ma20
        score += 1 if above else -1
        signals.append({"label": "MA20", "tone": "up" if above else "down",
                        "note": f"收盘 {c:.2f} {'站上' if above else '跌破'} MA20 {ma20:.2f}"})
    else:
        signals.append({"label": "MA20", "tone": "neutral", "note": "样本不足，无法计算 MA20"})
    if ma5 is not None and ma20 is not None:
        bull = ma5 > ma20
        score += 1 if bull else -1
        signals.append({"label": "均线排列", "tone": "up" if bull else "down",
                        "note": f"MA5 {ma5:.2f} {'高于' if bull else '低于'} MA20 {ma20:.2f}（{'短期多头' if bull else '短期空头'}）"})
    if ma60 is not None:
        above60 = c > ma60
        score += 1 if above60 else -1
        signals.append({"label": "MA60", "tone": "up" if above60 else "down",
                        "note": f"收盘 {'位于' if above60 else '低于'} MA60 {ma60:.2f} {'上方' if above60 else '下方'}"})
    if hist is not None:
        hpos = hist >= 0
        score += 1 if hpos else -1
        signals.append({"label": "MACD", "tone": "up" if hpos else "down",
                        "note": f"柱体 {'红柱' if hpos else '绿柱'} {hist:.3f}，DIF {dif} / DEA {dea}"})
    if rsi14 is not None:
        if rsi14 >= 70:
            tone, txt = "down", f"RSI14 {rsi14:.1f} 进入超买区（≥70），短线回调风险上升"
            score -= 1
        elif rsi14 <= 30:
            tone, txt = "up", f"RSI14 {rsi14:.1f} 进入超卖区（≤30），关注超跌反弹"
            score += 1
        else:
            tone, txt = "neutral", f"RSI14 {rsi14:.1f} 处于中性区间"
        signals.append({"label": "RSI", "tone": tone, "note": txt})
    if boll_pctb is not None:
        if boll_pctb > 1:
            tone, txt = "down", f"收盘突破 BOLL 上轨（%b {boll_pctb:.2f}），短线偏离较大"
        elif boll_pctb < 0:
            tone, txt = "up", f"收盘跌破 BOLL 下轨（%b {boll_pctb:.2f}），短线超跌"
        else:
            tone, txt = "neutral", f"BOLL %b {boll_pctb:.2f}，运行于通道内（上 {boll_up} / 中 {boll_mid} / 下 {boll_dn}）"
        signals.append({"label": "BOLL", "tone": tone, "note": txt})
    if vol_ratio is not None:
        if vol_ratio >= 1.5:
            tone, txt = "up", f"量比 {vol_ratio:.2f}，较 20 日均量明显放量"
        elif vol_ratio <= 0.7:
            tone, txt = "neutral", f"量比 {vol_ratio:.2f}，较 20 日均量缩量"
        else:
            tone, txt = "neutral", f"量比 {vol_ratio:.2f}，成交量接近 20 日均量"
        signals.append({"label": "量能", "tone": tone, "note": txt})

    if score >= 2:
        bias = "偏多"
    elif score <= -2:
        bias = "偏空"
    else:
        bias = "震荡"

    atr_pct = indicators["atr_pct"] or 0.0
    if atr_pct >= 4.5 or abs(dd60) >= 0.25:
        risk_level = "高"
    elif atr_pct >= 2.5 or abs(dd60) >= 0.12:
        risk_level = "中"
    else:
        risk_level = "低"

    facts = {
        "ok": True,
        "symbol": symbol, "code": code, "name": name, "market": market,
        "as_of": klines[-1]["date"],
        "source": source,
        "bars": n,
        "price": _round(c, 2),
        "quote": ({k: quote.get(k) for k in ("price", "pct", "prev_close", "open", "high", "low", "volume", "amount", "time")}
                  if quote else None),
        "indicators": indicators,
        "signals": signals,
        "bias": bias,
        "bias_score": score,
        "risk": {"level": risk_level, "atr_pct": indicators["atr_pct"], "drawdown60": indicators["drawdown60"]},
        "disclaimer": "仅基于真实历史行情的量化技术指标分析，不构成投资建议。",
    }
    facts["summary"] = _local_summary(facts)

    narrative, note = _deepseek_narrative(facts, key=key, model=model)
    if narrative:
        facts["engine"] = "DEEPSEEK"
        facts["ai_narrative"] = narrative
        facts["ai_note"] = note
    else:
        facts["engine"] = "LOCAL RULES"
        facts["ai_narrative"] = None
        facts["ai_note"] = note
    facts["key_source"] = resolve_key(key)[1]
    return facts
