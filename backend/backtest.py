"""真实 A 股撮合回测引擎（信号收盘确认 → 次日开盘成交，T+1、整手、涨跌停、费用、滑点）。

输入必须为真实前复权日线；本模块不使用任何随机或模拟价格。
"""
import math

import numpy as np

from indicators import compute_all
from strategies import evaluate_conditions

INITIAL_CAPITAL = 100000.0
LOT = 100
SLIPPAGE = 0.0005
COMMISSION_RATE = 0.00025
COMMISSION_MIN = 5.0
TRANSFER_RATE = 0.00001
STAMP_RATE = 0.001
STAMP_RATE_AFTER_20230828 = 0.0005


def _limit_pct(symbol):
    code = symbol[-6:]
    if code.startswith(("300", "301", "688", "689")):
        return 0.20
    if code.startswith(("8", "4", "92")):
        return 0.30
    return 0.10


def _is_limit_up(symbol, price, prev_close):
    pct = _limit_pct(symbol)
    return prev_close > 0 and price >= prev_close * (1 + pct) - 0.01


def _is_limit_down(symbol, price, prev_close):
    pct = _limit_pct(symbol)
    return prev_close > 0 and price <= prev_close * (1 - pct) + 0.01


def _stamp_rate(date):
    return STAMP_RATE_AFTER_20230828 if date >= "2023-08-28" else STAMP_RATE


def run_backtest(symbol, klines, strategy, warmup=150, split=(300, 100, 100), prepared=None):
    """对单只股票、单个策略执行 500 根回测。klines 须 >= warmup+500 根。"""
    n_all = len(klines)
    if n_all < warmup + 20:
        raise ValueError(f"{symbol} 行情不足（{n_all} 根）")
    data = prepared if prepared is not None else compute_all(klines)
    entry_sig = evaluate_conditions(data, strategy, "entry")
    exit_sig = evaluate_conditions(data, strategy, "exit")
    dates = data["date"]
    o, h, l, c = data["open"], data["high"], data["low"], data["close"]
    start = min(warmup, max(0, n_all - 20))
    end = min(n_all, warmup + sum(split))
    stop_loss = float(strategy.get("stop_loss", 0.08))
    take_profit = float(strategy.get("take_profit", 0.30))
    pos_size = float(strategy.get("position_size", 1.0))

    cash = INITIAL_CAPITAL
    shares = 0
    cost_basis = 0.0
    entry_idx = None
    entry_date = None
    pending = None  # (side, reason, signal_date)
    trades = []
    signals = []
    equity = np.zeros(end - start)
    benchmark = np.zeros(end - start)
    exposure_bars = 0
    total_cost = 0.0
    turnover = 0.0
    bench0 = c[start] if start < end else 0.0

    for i in range(start, end):
        prev_i = i - 1
        # 1) 执行上一根收盘确认的挂单（次日开盘成交）
        if pending is not None and i < n_all:
            side, reason, sdate = pending
            pending = None
            px_open = o[i]
            if px_open > 0 and prev_i >= 0:
                prev_close = c[prev_i]
                if side == "BUY" and shares == 0:
                    if not _is_limit_up(symbol, px_open, prev_close):
                        fill = px_open * (1 + SLIPPAGE)
                        budget = cash * pos_size
                        lots = int(budget // (fill * LOT * (1 + COMMISSION_RATE)))
                        if lots > 0:
                            qty = lots * LOT
                            amount = qty * fill
                            comm = max(COMMISSION_MIN, amount * COMMISSION_RATE)
                            transfer = amount * TRANSFER_RATE
                            total = amount + comm + transfer
                            if total <= cash:
                                cash -= total
                                shares = qty
                                cost_basis = total / qty
                                entry_idx = i
                                entry_date = dates[i]
                                total_cost += comm + transfer
                                turnover += amount
                                signals.append({
                                    "date": dates[i], "type": "BUY", "price": round(fill, 3),
                                    "shares": qty, "reason": reason, "signal_date": sdate,
                                })
                elif side == "SELL" and shares > 0:
                    if not _is_limit_down(symbol, px_open, prev_close):
                        fill = px_open * (1 - SLIPPAGE)
                        amount = shares * fill
                        comm = max(COMMISSION_MIN, amount * COMMISSION_RATE)
                        transfer = amount * TRANSFER_RATE
                        stamp = amount * _stamp_rate(dates[i])
                        proceeds = amount - comm - transfer - stamp
                        pnl = proceeds - cost_basis * shares
                        hold_days = max(1, i - entry_idx) if entry_idx is not None else 1
                        cash += proceeds
                        total_cost += comm + transfer + stamp
                        turnover += amount
                        trades.append({
                            "entry_date": entry_date, "exit_date": dates[i],
                            "entry_price": round(cost_basis, 3), "exit_price": round(fill, 3),
                            "shares": shares, "pnl": round(pnl, 2),
                            "return": round(pnl / (cost_basis * shares), 4) if cost_basis * shares else 0.0,
                            "hold_days": hold_days, "reason": reason,
                        })
                        signals.append({
                            "date": dates[i], "type": "SELL", "price": round(fill, 3),
                            "shares": shares, "reason": reason, "signal_date": sdate,
                        })
                        shares = 0
                        cost_basis = 0.0
                        entry_idx = None
                        entry_date = None

        # 2) 风控检查（收盘触发 → 次日开盘执行）
        if shares > 0 and entry_idx is not None and i > entry_idx and pending is None:
            ret_now = c[i] / cost_basis - 1.0 if cost_basis > 0 else 0.0
            if ret_now <= -stop_loss:
                pending = ("SELL", "STOP_LOSS", dates[i])
                if not any(s["date"] == dates[i] and s["type"] == "SELL" for s in signals):
                    signals.append({"date": dates[i], "type": "SELL_SIGNAL", "price": round(c[i], 3),
                                    "shares": 0, "reason": "止损触发（次日开盘执行）", "signal_date": dates[i]})
            elif ret_now >= take_profit:
                pending = ("SELL", "TAKE_PROFIT", dates[i])
                if not any(s["date"] == dates[i] and s["type"] == "SELL" for s in signals):
                    signals.append({"date": dates[i], "type": "SELL_SIGNAL", "price": round(c[i], 3),
                                    "shares": 0, "reason": "止盈触发（次日开盘执行）", "signal_date": dates[i]})

        # 3) 收盘信号（仅在无挂单时产生，避免重复）
        if pending is None:
            if shares == 0 and entry_sig[i] and not np.isnan(c[i]):
                pending = ("BUY", _describe_entry(strategy, i), dates[i])
                signals.append({"date": dates[i], "type": "BUY_SIGNAL", "price": round(c[i], 3),
                                "shares": 0, "reason": pending[1] + "（次日开盘执行）", "signal_date": dates[i]})
            elif shares > 0 and exit_sig[i] and i > (entry_idx or i) - 1:
                pending = ("SELL", _describe_exit(strategy), dates[i])
                signals.append({"date": dates[i], "type": "SELL_SIGNAL", "price": round(c[i], 3),
                                "shares": 0, "reason": pending[1] + "（次日开盘执行）", "signal_date": dates[i]})

        # 4) 收盘估值
        k = i - start
        equity[k] = cash + shares * c[i]
        benchmark[k] = INITIAL_CAPITAL * (c[i] / bench0) if bench0 > 0 else INITIAL_CAPITAL
        if shares > 0:
            exposure_bars += 1

    # 期末强制按收盘价估值平仓仅用于统计（不产生交易费用）
    bar_returns = np.diff(equity) / np.maximum(equity[:-1], 1e-9)
    m = compute_metrics(equity, benchmark, trades, bar_returns, exposure_bars, total_cost, turnover, start, end)
    # 分段指标（训练/验证/测试隔离）
    seg_metrics = {}
    tr, va, te = split
    for name, lo, hi in (("train", 0, tr), ("val", tr, tr + va), ("test", tr + va, tr + va + te)):
        hi = min(hi, len(equity))
        lo = min(lo, max(0, hi - 1))
        if hi - lo > 1:
            seg_eq = equity[lo:hi] / equity[lo] * INITIAL_CAPITAL
            seg_ret = np.diff(seg_eq) / np.maximum(seg_eq[:-1], 1e-9)
            seg_metrics[name] = compute_metrics(seg_eq, benchmark[lo:hi] / max(benchmark[lo], 1e-9) * INITIAL_CAPITAL,
                                                [], seg_ret, 0, 0.0, 0.0, 0, 0)
    return {
        "symbol": symbol,
        "dates": dates[start:end],
        "equity": [round(float(x), 2) for x in equity],
        "benchmark": [round(float(x), 2) for x in benchmark],
        "close": [round(float(x), 3) for x in c[start:end]],
        "signals": signals,
        "trades": trades,
        "metrics": m,
        "segment_metrics": seg_metrics,
        "split": {"train": tr, "val": va, "test": te, "warmup": warmup},
        "initial_capital": INITIAL_CAPITAL,
    }


def _describe_entry(strategy, i):
    parts = []
    params = strategy.get("parameters", {})
    for left, op, right in strategy.get("entry_conditions", []):
        r = params.get(right, right) if isinstance(right, str) and right in params else right
        if isinstance(r, float):
            r = round(r, 4)
        parts.append(f"{left}{op}{r}")
    return "入场: " + " 且 ".join(parts)


def _describe_exit(strategy):
    parts = []
    params = strategy.get("parameters", {})
    for left, op, right in strategy.get("exit_conditions", []):
        r = params.get(right, right) if isinstance(right, str) and right in params else right
        if isinstance(r, float):
            r = round(r, 4)
        parts.append(f"{left}{op}{r}")
    return "出场: " + " 或 ".join(parts)


def compute_metrics(equity, benchmark, trades, bar_returns, exposure_bars, total_cost, turnover, start, end):
    eq = np.asarray(equity, dtype=float)
    if len(eq) < 2 or eq[0] <= 0:
        return _empty_metrics()
    total_return = float(eq[-1] / INITIAL_CAPITAL - 1.0)
    years = (len(eq) - 1) / 252.0
    annual = float((eq[-1] / INITIAL_CAPITAL) ** (1 / years) - 1) if years > 0 and eq[-1] > 0 else total_return
    peak = np.maximum.accumulate(eq)
    dd = eq / np.maximum(peak, 1e-9) - 1.0
    max_dd = float(-dd.min())
    dd_series = dd
    # 最长回撤持续期
    longest_dd = 0
    cur = 0
    for v in dd:
        if v < -1e-6:
            cur += 1
            longest_dd = max(longest_dd, cur)
        else:
            cur = 0
    r = bar_returns[np.isfinite(bar_returns)] if len(bar_returns) else np.array([])
    vol = float(np.std(r) * math.sqrt(252)) if len(r) > 1 else 0.0
    rf_daily = 0.02 / 252
    if len(r) > 1 and np.std(r) > 0:
        sharpe = float((np.mean(r) - rf_daily) / np.std(r) * math.sqrt(252))
    else:
        sharpe = 0.0
    downside = r[r < rf_daily]
    if len(downside) > 1 and np.std(downside) > 0:
        sortino = float((np.mean(r) - rf_daily) / np.std(downside) * math.sqrt(252))
    else:
        sortino = 0.0
    calmar = float(annual / max_dd) if max_dd > 1e-6 else (999.0 if annual > 0 else 0.0)
    wins = [t for t in trades if t["pnl"] > 0]
    losses = [t for t in trades if t["pnl"] <= 0]
    gross_win = sum(t["pnl"] for t in wins)
    gross_loss = -sum(t["pnl"] for t in losses)
    win_rate = len(wins) / len(trades) if trades else 0.0
    profit_factor = (gross_win / gross_loss) if gross_loss > 1e-9 else (float("inf") if gross_win > 0 else 0.0)
    if not math.isfinite(profit_factor):
        profit_factor = 99.0
    avg_hold = float(np.mean([t["hold_days"] for t in trades])) if trades else 0.0
    ann_trades = len(trades) / years if years > 0 else 0.0
    benchmark_return = float(benchmark[-1] / benchmark[0] - 1.0) if len(benchmark) and benchmark[0] > 0 else 0.0
    exposure = exposure_bars / max(1, len(eq) - 1)
    cost_ratio = total_cost / INITIAL_CAPITAL
    # 月度胜率（按 21 交易日近似月）
    month_rets = []
    for i in range(21, len(eq), 21):
        month_rets.append(eq[i] / eq[i - 21] - 1.0)
    monthly_win = float(np.mean([1.0 if x > 0 else 0.0 for x in month_rets])) if month_rets else 0.0
    stability = 0.0
    if len(month_rets) > 1 and np.mean(month_rets) > 0:
        stability = float(np.mean(month_rets) / (np.std(month_rets) + 1e-9))
    # 综合风险调整指标：Sharpe + Calmar 混合（仅展示）
    return {
        "total_return": round(total_return, 6),
        "annual_return": round(annual, 6),
        "max_drawdown": round(max_dd, 6),
        "longest_drawdown_days": int(longest_dd),
        "volatility": round(vol, 6),
        "sharpe": round(sharpe, 4),
        "sortino": round(sortino, 4),
        "calmar": round(min(calmar, 99.0), 4),
        "win_rate": round(win_rate, 4),
        "profit_factor": round(profit_factor, 4),
        "trades": len(trades),
        "ann_trades": round(ann_trades, 2),
        "avg_hold_days": round(avg_hold, 2),
        "turnover": round(turnover / INITIAL_CAPITAL, 4),
        "cost_ratio": round(cost_ratio, 6),
        "exposure": round(exposure, 4),
        "benchmark_return": round(benchmark_return, 6),
        "excess_return": round(total_return - benchmark_return, 6),
        "monthly_win_rate": round(monthly_win, 4),
        "stability": round(stability, 4),
        "bars": int(max(0, end - start)) if end else len(eq),
    }


def _empty_metrics():
    return {
        "total_return": 0.0, "annual_return": 0.0, "max_drawdown": 0.0, "longest_drawdown_days": 0,
        "volatility": 0.0, "sharpe": 0.0, "sortino": 0.0, "calmar": 0.0, "win_rate": 0.0,
        "profit_factor": 0.0, "trades": 0, "ann_trades": 0.0, "avg_hold_days": 0.0,
        "turnover": 0.0, "cost_ratio": 0.0, "exposure": 0.0, "benchmark_return": 0.0,
        "excess_return": 0.0, "monthly_win_rate": 0.0, "stability": 0.0, "bars": 0,
    }
