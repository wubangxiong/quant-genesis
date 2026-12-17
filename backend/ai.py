"""DeepSeek 策略生成（受约束 JSON）。

- API Key 优先使用用户自备 Key（请求头传入、仅存于浏览器 localStorage，经内存透传，
  不写入代码/日志/数据库）；未提供时回退后端环境变量 DEEPSEEK_API_KEY。
- 输出经白名单 Schema 校验；禁止 eval 与任意代码执行。
- 未配置 Key 或调用失败时抛出 AIUnavailable，由上层明确回退到本地进化并标记 LOCAL EVOLUTION。
"""
import json
import os
import time

import requests

from strategies import FAMILY_META, validate_strategy_json

DEEPSEEK_URL = "https://api.deepseek.com/chat/completions"
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-chat")
ALLOWED_MODELS = ("deepseek-chat", "deepseek-reasoner")


class AIUnavailable(Exception):
    pass


def resolve_key(key=None):
    k = (key or "").strip()
    if k:
        return k, "user"
    k = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    return k, ("env" if k else "")


def resolve_model(model=None):
    m = (model or "").strip()
    return m if m in ALLOWED_MODELS else DEEPSEEK_MODEL


def ai_status(key=None, model=None):
    k, src = resolve_key(key)
    return {
        "enabled": bool(k),
        "provider": "DeepSeek",
        "key_source": src,
        "model": resolve_model(model),
        "mode": "DEEPSEEK" if k else "LOCAL EVOLUTION",
        "message": ("已使用你的 DeepSeek Key，可由后端生成策略 JSON" if src == "user"
                    else "已配置 DeepSeek，可由后端生成策略 JSON" if src == "env"
                    else "未配置 DeepSeek Key，使用本地进化（LOCAL EVOLUTION）"),
    }


def build_prompt(parents, generation, context):
    fams = "、".join(f"{k}({v['zh']})" for k, v in FAMILY_META.items())
    schema_hint = {
        "strategy_name": "字符串，中文命名",
        "strategy_family": "以下之一: " + ",".join(FAMILY_META.keys()),
        "indicators": ["MA"],
        "parameters": {"示例参数名": 10},
        "entry_conditions": [["close", ">", "ma_filter"]],
        "exit_conditions": [["close", "<", "ma_filter"]],
        "stop_loss": 0.08, "take_profit": 0.30,
        "position_size": 1.0,
        "risk_limits": {"max_drawdown": 0.30},
    }
    ops = ("允许操作数: close,open,high,low,volume,pct,ma_fast,ma_slow,ma_mid,ma_exit,ma_filter,vma,vol_ratio,"
           "rsi,rsi_fast,dif,dea,hist,boll_up,boll_mid,boll_dn,atr,atr_long,atr_ratio,don_up,don_dn,"
           "don_exit_up,don_exit_dn,don_long_up,ret,ret_short,vol20,prev_high,prev_low；比较符仅 > < >= <=。"
           "右值可以是操作数、数值，或 parameters 中已定义的参数名。")
    parent_desc = "; ".join(
        f"{p['strategy_id']}:{p['strategy_family']} params={json.dumps(p['parameters'], ensure_ascii=False)} 评分={p.get('score')}"
        for p in parents[:5]
    )
    return [
        {"role": "system", "content": "你是量化策略研究员。只输出一个严格合法的 JSON 对象，不要 markdown 代码块，不要解释。"},
        {"role": "user", "content": (
            f"第 {generation} 代策略进化。现有领先策略: {parent_desc}。"
            f"近期回测概况: {context}。可选家族: {fams}。{ops} "
            f"请基于领先家族的思想，创新 1 个新的可回测策略参数组合，JSON 结构参考: {json.dumps(schema_hint, ensure_ascii=False)}。"
            "parameters 必须是数值对象；stop_loss 0.02-0.25；take_profit 0.08-1.0；position_size 0.2-1.0。"
            "只输出 JSON。"
        )},
    ]


def generate_strategy(parents, generation, context="", key=None, model=None):
    """调用 DeepSeek 生成 1 个策略；优先用户 Key，失败抛 AIUnavailable。"""
    k, _src = resolve_key(key)
    if not k:
        raise AIUnavailable("未配置 DeepSeek Key（LOCAL EVOLUTION）")
    try:
        r = requests.post(
            DEEPSEEK_URL,
            headers={"Authorization": f"Bearer {k}", "Content-Type": "application/json"},
            json={
                "model": resolve_model(model),
                "messages": build_prompt(parents, generation, context),
                "temperature": 0.9,
                "max_tokens": 1200,
                "response_format": {"type": "json_object"},
            },
            timeout=25,
        )
        if r.status_code != 200:
            raise AIUnavailable(f"DeepSeek HTTP {r.status_code}: {r.text[:120]}")
        data = r.json()
        content = data["choices"][0]["message"]["content"]
    except AIUnavailable:
        raise
    except Exception as e:  # noqa: BLE001
        raise AIUnavailable(f"DeepSeek 调用失败: {type(e).__name__}: {str(e)[:100]}") from e
    try:
        obj = json.loads(content)
    except Exception as e:
        raise AIUnavailable(f"DeepSeek 返回非 JSON: {str(e)[:80]}") from e
    if not isinstance(obj, dict):
        raise AIUnavailable("DeepSeek 返回不是 JSON 对象")
    # 补齐必要字段后校验
    obj.setdefault("indicators", [])
    obj.setdefault("risk_limits", {"max_drawdown": 0.30, "max_position": 1.0, "daily_loss_stop": 0.05})
    obj.setdefault("position_size", 1.0)
    obj["generation"] = generation
    obj["origin"] = "AI_INNOVATION"
    ok, errs = validate_strategy_json(obj)
    if not ok:
        raise AIUnavailable("DeepSeek 策略未通过 Schema 校验: " + "; ".join(errs[:3]))
    return obj
