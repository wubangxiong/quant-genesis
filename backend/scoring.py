"""六维评分与晋级/淘汰规则（收益25 / 回撤25 / 风险调整20 / 稳定15 / 样本10 / 成本5）。

选择仅使用训练+验证段（前 400 根）指标；测试段（后 100 根）只展示不参与选择，
避免未来数据泄漏。
"""
import numpy as np

WEIGHTS = {"return": 25, "drawdown": 25, "risk_adjusted": 20, "stability": 15, "sample": 10, "cost": 5}
DIM_ZH = {
    "return": "收益能力", "drawdown": "回撤控制", "risk_adjusted": "风险调整",
    "stability": "稳定性", "sample": "样本充足", "cost": "交易成本",
}
ELIMINATE_SCORE = 42.0
PROMOTE_SCORE = 72.0
PROMOTE_MAX = 8
MAX_DD_LIMIT = 0.38
MIN_TRADES = 3


def _clamp01(x):
    return max(0.0, min(1.0, float(x)))


def aggregate_segment(segment_list, key):
    vals = [s.get(key) for s in segment_list if isinstance(s, dict) and s.get(key) is not None]
    if not vals:
        return 0.0
    return float(np.mean(vals))


def score_strategy(seg_metrics_list):
    """seg_metrics_list: 每只抽样股票在验证段的 metrics（选择用，不含测试段）。"""
    annual = aggregate_segment(seg_metrics_list, "annual_return")
    maxdd = aggregate_segment(seg_metrics_list, "max_drawdown")
    sharpe = aggregate_segment(seg_metrics_list, "sharpe")
    sortino = aggregate_segment(seg_metrics_list, "sortino")
    calmar = aggregate_segment(seg_metrics_list, "calmar")
    stability = aggregate_segment(seg_metrics_list, "stability")
    monthly_win = aggregate_segment(seg_metrics_list, "monthly_win_rate")
    win_rate = aggregate_segment(seg_metrics_list, "win_rate")
    trades = aggregate_segment(seg_metrics_list, "trades")
    cost_ratio = aggregate_segment(seg_metrics_list, "cost_ratio")
    excess = aggregate_segment(seg_metrics_list, "excess_return")
    exposure = aggregate_segment(seg_metrics_list, "exposure")

    # 收益：年化 -20% → 0，40% → 100；超额收益加成
    s_return = 100 * _clamp01((annual + 0.20) / 0.60) * 0.75 + 100 * _clamp01((excess + 0.20) / 0.60) * 0.25
    # 回撤：<=5% 满分，>=50% 零分
    s_drawdown = 100 * _clamp01(1.0 - max(0.0, maxdd - 0.05) / 0.45)
    # 风险调整：Sharpe + Sortino + Calmar 混合
    s_sharpe = _clamp01((sharpe + 0.5) / 3.0)
    s_sortino = _clamp01((sortino + 0.5) / 4.0)
    s_calmar = _clamp01(calmar / 3.0)
    s_risk = 100 * (0.45 * s_sharpe + 0.30 * s_sortino + 0.25 * s_calmar)
    # 稳定性：月度收益稳定性 + 月胜率 + 单笔胜率
    s_stab = 100 * (0.40 * _clamp01((stability + 0.3) / 2.0) + 0.35 * _clamp01(monthly_win) + 0.25 * _clamp01(win_rate))
    # 样本充足：交易次数 3→0 分，30→100 分；含持仓暴露
    s_sample = 100 * _clamp01((trades - MIN_TRADES) / 27.0) * 0.7 + 100 * _clamp01(exposure / 0.5) * 0.3
    # 成本：成本/本金比越低越好，>=5% 零分
    s_cost = 100 * _clamp01(1.0 - cost_ratio / 0.05)

    dims = {
        "return": round(s_return, 2), "drawdown": round(s_drawdown, 2),
        "risk_adjusted": round(s_risk, 2), "stability": round(s_stab, 2),
        "sample": round(s_sample, 2), "cost": round(s_cost, 2),
    }
    composite = sum(dims[k] * WEIGHTS[k] / 100.0 for k in WEIGHTS)
    return round(composite, 2), dims


def classify(score, maxdd, trades):
    """返回 (状态, 原因)。仅依据选择段指标。"""
    if trades < MIN_TRADES:
        return "ELIMINATED", f"样本不足（交易 {int(trades)} 笔 < {MIN_TRADES}）"
    if maxdd > MAX_DD_LIMIT:
        return "ELIMINATED", f"最大回撤 {maxdd * 100:.1f}% 超过风控阈值 {MAX_DD_LIMIT * 100:.0f}%"
    if score < ELIMINATE_SCORE:
        return "ELIMINATED", f"综合评分 {score:.1f} 低于淘汰线 {ELIMINATE_SCORE:.0f}"
    if score >= PROMOTE_SCORE:
        return "ELIGIBLE", "达到晋级候选标准"
    return "ACTIVE", "通过淘汰筛选"


def select_promotions(candidates):
    """candidates: [{strategy_id, score}] 已通过筛选的。返回晋级列表与说明。"""
    eligible = sorted([c for c in candidates if c["score"] >= PROMOTE_SCORE],
                      key=lambda x: -x["score"])
    promoted = eligible[:PROMOTE_MAX]
    if not promoted:
        return [], "本轮无策略达到晋级标准"
    return promoted, f"共 {len(promoted)} 个策略晋级（评分 ≥ {PROMOTE_SCORE:.0f}，上限 {PROMOTE_MAX}）"
