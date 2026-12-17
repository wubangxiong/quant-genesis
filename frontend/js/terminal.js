// QUANT GENESIS 终端总控：组件初始化、状态恢复、事件路由、控件与快捷键
import { EventBus } from './bus.js';
import { SurvivalBridge } from './gpu.js';
import { OverlayFX } from './overlay.js';
import { AICore } from './aiCore.js';
import { KlineChart } from './kline.js';
import { Leaderboard } from './leaderboard.js';
import { SignalPanel } from './signal.js';
import { Logs } from './logs.js';
import {
  loadKey, saveKey, clearKey, keyValid, maskKey, loadModel, saveModel,
  getKeyHeader, getModelHeader,
} from './aiKey.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => (v === undefined || v === null || !isFinite(v)) ? '--' : Number(v).toFixed(2);
const pct = v => (v === undefined || v === null || !isFinite(v)) ? '--' : (v >= 0 ? '+' : '') + (Number(v) * 100).toFixed(2) + '%';
const fmtTime = ts => {
  const d = ts ? new Date(ts * 1000) : new Date();
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const STAGES = [
  ['AI_WAKE', 'AI 苏醒'], ['STRATEGY_BIRTH', '策略诞生'], ['DATA_LOAD', '真实行情'],
  ['BACKTEST', '全面回测'], ['ELIMINATION', '淘汰晋级'], ['CHAMPION', '冠军诞生'],
  ['REPLAY', '历史回放'], ['EVOLUTION', '下一代进化'],
];
const DIM_ZH = {
  return: '收益能力', drawdown: '回撤控制', risk_adjusted: '风险调整',
  stability: '稳定性', sample: '样本充足', cost: '交易成本',
};
const SEG_ZH = { train: '训练段', val: '验证段', test: '测试段' };

// ---------- 全局状态 ----------
const S = {
  generation: 0, stage: 'IDLE', running: false, auto: false, paused: false, muted: false,
  speed: 12, universe: 'hs300', sampleN: 12,
  candidates: 0, validated: 0, eliminated: 0, created: 0, newCount: 0, promotedCount: 0,
  backtestsDone: 0, totalStrategies: 0,
  symbols: [], symbolsByCode: {}, featured: null, rankings: [], selected: null,
  lastReplayGen: -1, lastSignalDate: null, sigTimer: null, birthAt: 0, elimAt: 0, lastProgress: 0,
};
let uniCounts = [];

// ---------- 组件初始化 ----------
const bus = new EventBus();
const overlay = new OverlayFX($('fx'));
const aiCore = new AICore($('ai-core'));
const kline = new KlineChart({ canvas: $('kline-canvas'), tip: $('kline-tip'), legend: $('mk-legend') });
const signal = new SignalPanel({
  lightEl: $('sig-light'), stateEl: $('sig-state'), reasonEl: $('sig-reason'), gaugeSvg: $('risk-gauge'),
  riskVal: $('risk-val'), retEl: $('ss-ret'), winEl: $('ss-win'), ddEl: $('ss-dd'), sharpeEl: $('ss-sharpe'),
});
const logs = new Logs({ engineEl: $('log-engine') });
const leaderboard = new Leaderboard({
  el: $('leaderboard'), championEl: $('champion-card'), promoEl: $('promo-note'),
  lockBtn: $('btn-lock'), exportBtn: $('btn-export'),
  onSelect: item => onStrategySelect(item),
  onExport: () => { window.location.href = '/api/csv?kind=rankings'; toast('正在导出当前排行榜 CSV'); },
});
const gpu = new SurvivalBridge($('survival-frame'), st => { S.anim = st; });
$('split-band').innerHTML = '<div class="train" title="训练段 300 日"></div><div class="val" title="验证段 100 日"></div><div class="test" title="测试段 100 日"></div>';

// ---------- 小工具 ----------
let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}
function setPill(el, text, cls = '') {
  if (!el) return;
  el.className = 'status-pill ' + cls;
  const sp = el.querySelector('span');
  if (sp) sp.textContent = text;
}
function setProgress(p) {
  const v = Math.max(0, Math.min(1, Number(p) || 0));
  S.lastProgress = v;
  $('cp-progress').style.width = (v * 100).toFixed(1) + '%';
}
function renderStages(stage) {
  const cur = STAGES.findIndex(s => s[0] === stage);
  $('stage-list').innerHTML = STAGES.map(([k, zh], i) => {
    const cls = i < cur ? 'done' : i === cur ? 'active' : '';
    return `<div class="stage-item ${cls}"><i></i>${esc(zh)}</div>`;
  }).join('');
}
function updateAlive() {
  const alive = Math.max(0, S.candidates - S.eliminated);
  $('cp-alive').textContent = S.candidates ? alive : '--';
  $('cp-surv').textContent = S.candidates ? alive : '--';
  $('cp-flow').textContent = `${S.candidates} 候选 → 校验 ${S.validated} → 回测 → 淘汰 ${S.eliminated} → 晋级 ${S.promotedCount}`;
}
function updateModePill() {
  $('st-mode').textContent = S.running ? (S.auto ? '自动循环' : '手动研究') : (S.auto ? '自动循环 · 等待' : '待机');
  setPill($('st-engine'), S.running ? '回测引擎 运行中' : '回测引擎 ONLINE', S.running ? 'ok' : 'ok');
  const qa = $('qd-auto');
  if (qa) qa.classList.toggle('active', S.running && S.auto);
}
function updatePauseBtn() {
  const b = $('btn-pause');
  b.textContent = S.paused ? '▶' : '❚❚';
  b.classList.toggle('active', S.paused);
  const q = $('qd-pause');
  if (q) {
    q.textContent = S.paused ? '▶ 继续' : '❚❚ 暂停';
    q.classList.toggle('active', S.paused);
  }
}
function qdSet(id, text, title) {
  const el = $(id);
  if (!el) return;
  el.textContent = text ?? '--';
  if (title !== undefined) el.title = title;
}
function setMkProgress(txt) {
  const el = $('mk-progress');
  if (el) el.textContent = txt;
  qdSet('qd-progress', txt);
}
function syncQdSymbol() {
  const name = ($('mk-name')?.textContent || '').trim();
  const code = ($('mk-code')?.textContent || '').trim();
  qdSet('qd-symbol', `${name} ${code}`.trim() || '--');
}
function setQdTicker(id, text, side) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.title = text;
  el.className = 'qd-line' + (side === 'BUY' ? ' buy' : side === 'SELL' ? ' sell' : '');
}
function resetQdTicker() {
  setQdTicker('qd-last-sig', '最新信号：--');
  setQdTicker('qd-last-trade', '最新成交：--');
}
function updateMkStrategy() {
  if (S.stage === 'REPLAY' && S.featured) {
    $('mk-strategy').textContent = `${S.featured.name} · ${S.featured.strategy_id}`;
  } else if (S.selected) {
    $('mk-strategy').textContent = `${S.selected.name} · ${S.selected.strategy_id}`;
  } else {
    $('mk-strategy').textContent = '--';
  }
  qdSet('qd-strategy', $('mk-strategy').textContent, $('mk-strategy').textContent);
}
function onStrategySelect(item) {
  if (!item) return;
  S.selected = item;
  if (item.metrics) signal.setMetrics(item);
  updateMkStrategy();
}
function updateAiPill(ai) {
  if (!ai) return;
  S.ai = ai;
  const on = !!ai.enabled;
  setPill($('st-ai'), on ? 'AI DeepSeek' : 'AI 本地进化', on ? 'ai-on' : '');
  $('ai-badge').textContent = ai.mode || (on ? 'DEEPSEEK' : 'LOCAL EVOLUTION');
  $('ai-badge').classList.toggle('deepseek', on);
}
function updateApiBtn() {
  const btn = $('btn-api-key');
  if (!btn) return;
  const has = !!loadKey();
  btn.classList.toggle('ok', has);
  btn.textContent = has ? 'API ✓' : 'API';
  btn.title = has ? `已配置本机 DeepSeek Key（${maskKey(loadKey())}）· 点击修改` : '配置你自己的 DeepSeek API Key（仅保存在本机）';
}
function symbolMeta(symbol) {
  return S.symbols.find(s => s.symbol === symbol) || {};
}

// ---------- 状态应用 ----------
function applyState(st, opts = {}) {
  if (!st) return;
  S.generation = st.generation || 0;
  S.running = !!st.running;
  S.auto = !!st.auto_loop;
  S.universe = st.universe || 'hs300';
  S.sampleN = st.sample_count || 12;
  S.candidates = st.candidates || 0;
  S.validated = st.validated || 0;
  S.eliminated = st.eliminated || 0;
  S.promotedCount = (st.promoted || []).length;
  S.symbols = st.symbols || [];
  S.featured = st.featured || null;
  S.rankings = st.rankings || [];
  S.stage = st.stage || 'IDLE';
  S.speed = st.replay?.speed || S.speed || 12;
  S.paused = !!st.replay?.paused;
  if (S.paused) gpu.setPaused(true);
  updatePauseBtn();

  $('st-gen').textContent = S.generation || '--';
  $('cp-gen').textContent = S.generation || '--';
  $('cp-round').textContent = st.round_id || '--';
  const stgZh = st.stage_zh || (STAGES.find(x => x[0] === S.stage) || [])[1] || '待机';
  $('cp-stage').textContent = st.stage ? stgZh : '待机';
  qdSet('qd-stage', $('cp-stage').textContent);
  renderStages(st.stage || '');
  setProgress(st.progress || 0);
  updateModePill();
  updateAlive();
  $('cp-cand').textContent = S.candidates || '--';
  $('cp-elim').textContent = S.eliminated || '--';
  $('cp-promo').textContent = S.promotedCount || '--';
  $('ai-candidates').textContent = S.validated || S.candidates || '--';
  $('ai-valid').textContent = S.validated || '--';
  if (S.validated) S.created = S.validated;

  // 股票池选择与样本数
  const sel = $('universe-select');
  if (sel && [...sel.options].some(o => o.value === S.universe)) sel.value = S.universe;
  const ss = $('sample-select');
  if (ss && [...ss.options].some(o => Number(o.value) === S.sampleN)) ss.value = String(S.sampleN);
  renderUniverse();

  // AI
  updateAiPill(st.ai);
  if (st.ai) {
    aiCore.setState({ mode: st.ai.mode, enabled: !!st.ai.enabled, active: !!S.running, text: st.ai.message || '' });
    if (st.ai.message) $('ai-caption').textContent = st.ai.message;
  }
  if (st.market?.ready) {
    setPill($('st-market'), `行情 ONLINE · ${S.symbols.length || 1}只`, 'ok');
    $('mk-source').textContent = `数据源 ${S.symbols[0]?.source || st.market.source || '--'}`;
  } else {
    setPill($('st-market'), '行情 WAIT', 'warn');
  }

  // 排行 / 冠军
  if (S.rankings.length) {
    const champ = leaderboard.setRankings(S.rankings, {
      promoted: st.promoted || [], promoted_message: '', champion: st.champion?.strategy_id,
    });
    const top = S.rankings.find(r => r.strategy_id === (st.champion?.strategy_id)) || champ;
    if (top) {
      leaderboard.select(top.strategy_id, 'auto');
      signal.setMetrics(top);
    }
  }
  updateMkStrategy();
  if (S.symbols[0] && !S.featured) {
    $('mk-name').textContent = S.symbols[0].name;
    $('mk-code').textContent = S.symbols[0].code;
  }
  syncQdSymbol();
  const rp = st.replay || {};
  if (rp.total) setMkProgress(`${rp.index || 0} / ${rp.total}`);
  $('st-queue').textContent = S.validated || S.candidates ? `${S.candidates} 策略 × ${S.symbols.length || 0} 股票` : '--';
  if (S.rankings.length && S.symbols.length) {
    S.backtestsDone = S.candidates * S.symbols.length;
    $('st-backtests').textContent = S.backtestsDone;
  }

  // 刷新恢复：只恢复到回放当前位置，绝不提前展示未来
  if (!opts.skipKline && S.featured && rp.strategy_id) {
    restoreKline(S.featured, rp);
  }
}

async function restoreKline(feat, rp) {
  try {
    const r = await bus.api('/api/backtest/' + encodeURIComponent(feat.strategy_id));
    const b = r.backtest || {};
    const mm = b.metrics || {};
    const bars = mm.bars || [];
    const total = rp.total || bars.length;
    const upto = Math.max(0, Math.min(bars.length, rp.index || 0));
    S.lastReplayGen = S.generation;
    kline.setStrategyLabel(feat.name);
    const sigs = b.signals || [];
    const trs = b.trades || [];
    kline.loadHistory(bars, b.equity || [], mm.benchmark || [], sigs, trs, upto);
    setMkProgress(`${upto} / ${total}`);
    // 信号流 / 成交记录回填：仅回填已揭示区间（≤ 当前回放位置），严禁泄露未来
    if (upto > 0) {
      const visible = new Set(bars.slice(0, upto).map(x => x.date));
      const pnlByExit = new Map();
      trs.forEach(t => { if (t.exit_date) pnlByExit.set(t.exit_date, t.pnl); });
      const sLogs = [], tLogs = [];
      sigs.forEach(sg => {
        if (!visible.has(sg.date)) return;
        if (sg.type === 'BUY_SIGNAL' || sg.type === 'SELL_SIGNAL') {
          sLogs.push({ side: sg.type === 'BUY_SIGNAL' ? 'BUY' : 'SELL', msg: `${sg.date} 收 ${num(sg.price)} · ${sg.reason || ''} · 次日开盘成交` });
        } else if (sg.type === 'BUY' || sg.type === 'SELL') {
          const pnl = sg.type === 'SELL' ? (pnlByExit.get(sg.date) ?? null) : null;
          const pnlTxt = pnl !== null ? ` · 盈亏 ${pnl >= 0 ? '+' : ''}${num(pnl)}` : '';
          tLogs.push({ side: sg.type, msg: `${sg.date} ${sg.type === 'BUY' ? '买入' : '卖出'} ${sg.shares}股 @ ${num(sg.price)}${pnlTxt} · ${sg.reason || ''}` });
        }
      });
      sLogs.forEach(x => logs.signalLog(x.side, x.msg));
      tLogs.forEach(x => logs.tradeLog(x.side, x.msg));
      const lastSig = sLogs.length ? sLogs[sLogs.length - 1] : null;
      const lastTrd = tLogs.length ? tLogs[tLogs.length - 1] : null;
      if (lastSig) setQdTicker('qd-last-sig', '最新信号：' + lastSig.msg, lastSig.side);
      if (lastTrd) setQdTicker('qd-last-trade', '最新成交：' + lastTrd.msg, lastTrd.side);
    }
    if (upto > 0 && bars[upto - 1]) {
      const bar = bars[upto - 1];
      const meta = symbolMeta(rp.symbol || feat.symbol) || {};
      $('mk-name').textContent = meta.name || feat.symbol_name || feat.symbol || '--';
      $('mk-code').textContent = meta.code || rp.symbol || feat.symbol || '';
      if (meta.source) $('mk-source').textContent = `数据源 ${meta.source}`;
      $('mk-price').textContent = num(bar.close);
      $('mk-date').textContent = bar.date || '--';
      $('mk-chg').textContent = '--';
      $('mk-chg').style.color = '';
      syncQdSymbol();
    }
  } catch (e) { /* 尚无回测记录 */ }
}

// ---------- 股票池 ----------
async function loadUniverses() {
  try {
    const d = await bus.api('/api/universes');
    uniCounts = d.counts || [];
    const sel = $('universe-select');
    const cur = S.universe || sel.value || 'hs300';
    sel.innerHTML = uniCounts.map(u => `<option value="${esc(u.key)}">${esc(u.label)} · ${esc(u.type)}</option>`).join('');
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    renderUniverse();
  } catch (e) { /* 忽略 */ }
}
function renderUniverse() {
  const list = $('universe-list');
  if (!list || !uniCounts.length) return;
  list.innerHTML = uniCounts.map(u => {
    const active = u.key === S.universe ? 'active' : '';
    const cnt = u.count ? `<span class="cnt">${u.count}</span>` : '<span class="cnt na">未抓取</span>';
    return `<div class="uni-item ${active}" data-key="${esc(u.key)}" title="${esc(u.source)}"><span>${esc(u.label)}</span>${cnt}</div>`;
  }).join('');
}
$('universe-list').addEventListener('click', e => {
  const it = e.target.closest('.uni-item');
  if (!it) return;
  S.universe = it.dataset.key;
  $('universe-select').value = S.universe;
  renderUniverse();
});
$('universe-select').addEventListener('change', e => {
  S.universe = e.target.value;
  renderUniverse();
});
$('sample-select').addEventListener('change', e => { S.sampleN = Number(e.target.value) || 12; });
$('btn-refresh-uni').addEventListener('click', async () => {
  const btn = $('btn-refresh-uni');
  const key = S.universe;
  btn.disabled = true; btn.textContent = '刷新中…';
  try {
    const r = await bus.api('/api/universes/refresh', { method: 'POST', body: JSON.stringify({ key, limit: 300 }) });
    toast(`已从新浪抓取 ${key} 成分股 ${r.count} 只`);
    await loadUniverses();
  } catch (e) {
    toast('股票池刷新失败：' + e.message);
  } finally {
    btn.disabled = false; btn.textContent = '刷新';
  }
});

// ---------- 运行控制 ----------
async function startRound(auto = false) {
  if (S.running) {
    // 本地状态可能滞后（停止/轮次收尾），以服务端真实状态为准再决定是否拦截
    try {
      const st = await bus.api('/api/state');
      S.running = !!st.running; S.auto = !!st.auto_loop;
      updateModePill();
    } catch (e) { /* 忽略，按原状态拦截 */ }
  }
  if (S.running) { toast('当前已有研究轮次运行中，请先停止'); return; }
  stopLocalReplay();
  let universe = $('universe-select').value || S.universe || 'hs300';
  const uInfo = uniCounts.find(u => u.key === universe);
  if (universe === 'custom' && (!uInfo || !uInfo.count)) {
    universe = 'hs300';
    S.universe = 'hs300';
    if ($('universe-select')) $('universe-select').value = 'hs300';
    renderUniverse();
  }
  const sample_n = Number($('sample-select').value) || S.sampleN || 12;
  const speed = Math.max(5, Math.min(15, Number(S.speed) || 12));
  try { sessionStorage.removeItem('qg-user-stop'); } catch (e) { /* 忽略 */ }
  try {
    const res = await bus.api(auto ? '/api/round/auto' : '/api/round/start', {
      method: 'POST', body: JSON.stringify({ universe, sample_n, speed }),
    });
    S.auto = auto;
    S.candidates = 0; S.validated = 0; S.eliminated = 0; S.created = 0; S.newCount = 0;
    S.promotedCount = 0; S.backtestsDone = 0; S.featured = null; S.lastReplayGen = -1;
    S.lastSignalDate = null; clearTimeout(S.sigTimer);
    S.universe = universe; S.sampleN = sample_n;
    logs.clearAll(); kline.reset(); signal.reset();
    resetQdTicker();
    qdSet('qd-progress', '0 / 500');
    qdSet('qd-stage', 'AI 苏醒');
    leaderboard.rankings = []; leaderboard.mode = 'idle'; leaderboard.selectedId = null;
    leaderboard.setRankings([], { promoted: [], promoted_message: '' });
    $('ai-new').textContent = '+0'; $('ai-candidates').textContent = '--';
    $('ai-valid').textContent = '--'; $('ai-innovation').textContent = '--';
    $('cp-cand').textContent = '--'; $('cp-elim').textContent = '--'; $('cp-promo').textContent = '--';
    $('st-backtests').textContent = '0';
    if (res && res.state) applyState(res.state, { skipKline: true });
    S.running = true; updateModePill();
    toast(auto ? '自动循环研究已启动' : '研究轮次已启动');
  } catch (e) {
    toast('启动失败：' + e.message);
  }
}
async function stopRound() {
  stopLocalReplay();
  try {
    const res = await bus.api('/api/round/stop', { method: 'POST' });
    try { sessionStorage.setItem('qg-user-stop', '1'); } catch (e) { /* 忽略 */ }
    S.auto = false; S.running = false;
    if (S.paused) setPaused(false);
    updateModePill();
    toast('已停止研究 / 自动循环');
  } catch (e) { toast('停止失败：' + e.message); }
}
async function setPaused(paused) {
  S.paused = !!paused;
  updatePauseBtn();
  gpu.setPaused(S.paused);
  try { await bus.api('/api/replay/pause', { method: 'POST', body: JSON.stringify({ paused: S.paused }) }); } catch (e) { /* 忽略 */ }
  toast(S.paused ? '已暂停回放与动画' : '继续运行');
}
async function setSpeed(v) {
  const sp = Math.max(5, Math.min(15, Number(v) || 12));
  S.speed = sp;
  try { await bus.api('/api/replay/speed', { method: 'POST', body: JSON.stringify({ speed: sp }) }); } catch (e) { /* 忽略 */ }
  toast(`回放速度 ${sp} 根/秒`);
}
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (e) { toast('浏览器不允许进入全屏'); }
}

$('btn-start').addEventListener('click', () => startRound(false));
$('btn-auto').addEventListener('click', () => startRound(true));
$('btn-stop').addEventListener('click', () => stopRound());
$('btn-pause').addEventListener('click', () => setPaused(!S.paused));
$('btn-full').addEventListener('click', () => toggleFullscreen());
$('btn-ind').addEventListener('click', () => {
  const m = kline.toggleIndicator();
  $('btn-ind').textContent = `指标：${m === 'MA' ? 'MA' : 'BOLL'}`;
});
$('btn-curve').addEventListener('click', () => {
  const m = kline.toggleCurve();
  $('btn-curve').textContent = `曲线：${m === 'equity' ? '策略净值' : '基准'}`;
});
$('btn-csv').addEventListener('click', () => {
  window.location.href = '/api/csv?kind=rankings';
  toast('正在导出排行榜 CSV');
});
$('btn-ind').textContent = '指标：MA';
$('btn-curve').textContent = '曲线：策略净值';

// ---------- 视图切换（避免浮层遮挡） ----------
const VIEWS = ['standard', 'nohud', 'kline', 'minimal'];
const VIEW_ZH = { standard: '标准视图', nohud: '隐藏中央浮层/图例', kline: 'K线放大', minimal: '极简视图' };
function applyView(v) {
  const val = VIEWS.includes(v) ? v : 'standard';
  const app = $('app');
  VIEWS.forEach(x => app.classList.remove('view-' + x));
  if (val !== 'standard') app.classList.add('view-' + val);
  const sel = $('view-select');
  if (sel && sel.value !== val) sel.value = val;
  setTimeout(() => { try { kline._resize(); } catch (e) { /* 忽略 */ } }, 80);
}
$('view-select').addEventListener('change', e => {
  const v = e.target.value || 'standard';
  applyView(v);
  toast('已切换视图：' + (VIEW_ZH[v] || v));
});

// ---------- 快捷交互台按钮 ----------
$('qd-auto').addEventListener('click', () => startRound(true));
$('qd-stop').addEventListener('click', () => stopRound());
$('qd-pause').addEventListener('click', () => setPaused(!S.paused));
$('qd-replay').addEventListener('click', () => replayCurrent());

// ---------- 个股 AI 分析 ----------
const STOCK_INPUT = $('stock-code');
const STOCK_BTN = $('btn-stock-analyze');
const STOCK_BOX = $('stock-result');
const STOCK_TAG = $('stock-engine-tag');

function stockFmt(v, d = 2) {
  return (v === undefined || v === null || !isFinite(v)) ? '--' : Number(v).toFixed(d);
}
function stockPct(v, d = 2, alreadyPct = false) {
  if (v === undefined || v === null || !isFinite(v)) return '--';
  const n = Number(v) * (alreadyPct ? 1 : 100);
  return (n >= 0 ? '+' : '') + n.toFixed(d) + '%';
}
function stockToneCls(v) {
  if (v === undefined || v === null || !isFinite(v)) return '';
  return Number(v) > 0 ? 'up' : Number(v) < 0 ? 'down' : '';
}
function setStockEngineTag(engine) {
  if (!STOCK_TAG) return;
  STOCK_TAG.textContent = engine || 'LOCAL RULES';
  STOCK_TAG.classList.toggle('deepseek', engine === 'DEEPSEEK');
}

function renderStockResult(d) {
  const ind = d.indicators || {};
  const q = d.quote || null;
  const livePx = q && q.price !== undefined && q.price !== null && Number(q.price) > 0 ? Number(q.price) : null;
  const px = livePx !== null ? livePx : Number(d.price);
  const pctV = q && q.pct !== undefined && q.pct !== null ? Number(q.pct) : null;
  const pCls = stockToneCls(pctV);
  const biasCls = d.bias === '偏多' ? 'up' : d.bias === '偏空' ? 'down' : 'neutral';
  const cells = [
    ['MA5', stockFmt(ind.ma5)], ['MA10', stockFmt(ind.ma10)],
    ['MA20', stockFmt(ind.ma20)], ['MA60', stockFmt(ind.ma60)],
    ['RSI6', stockFmt(ind.rsi6, 1)], ['RSI14', stockFmt(ind.rsi14, 1)],
    ['DIF', stockFmt(ind.dif, 3)], ['DEA', stockFmt(ind.dea, 3)],
    ['MACD柱', stockFmt(ind.hist, 3)],
    ['BOLL上', stockFmt(ind.boll_up)], ['BOLL中', stockFmt(ind.boll_mid)], ['BOLL下', stockFmt(ind.boll_dn)],
    ['BOLL %b', stockFmt(ind.boll_pctb)],
    ['ATR14', (ind.atr14 === undefined || ind.atr14 === null) ? '--' : `${stockFmt(ind.atr14)} (${stockFmt(ind.atr_pct)}%)`],
    ['量比', stockFmt(ind.vol_ratio)],
    ['20日波动', (ind.vol20 === undefined || ind.vol20 === null) ? '--' : (Number(ind.vol20) * 100).toFixed(2) + '%'],
    ['5日收益', stockPct(ind.ret5), stockToneCls(ind.ret5)],
    ['20日收益', stockPct(ind.ret20), stockToneCls(ind.ret20)],
    ['60日收益', stockPct(ind.ret60), stockToneCls(ind.ret60)],
    ['60日回撤', stockPct(ind.drawdown60), 'down'],
    ['60日位置', (ind.pos60 === undefined || ind.pos60 === null) ? '--' : (Number(ind.pos60) * 100).toFixed(0) + '%'],
  ];
  const sigs = (d.signals || []).map(s => {
    const tone = ['up', 'down', 'neutral'].includes(s.tone) ? s.tone : 'neutral';
    return `<div class="stock-sig ${tone}" title="${esc(s.note || '')}"><b>${esc(s.label || '')}</b>${esc(s.note || '')}</div>`;
  }).join('');
  const meta = [
    d.market || '',
    d.as_of ? '截至 ' + d.as_of : '',
    d.source ? '数据源 ' + d.source : '',
    d.bars ? d.bars + ' 根日线' : '',
    q && q.time ? '行情 ' + q.time : '',
  ].filter(Boolean).join(' · ');
  let html = '';
  html += `<div class="stock-head">
    <span class="stock-name">${esc(d.name || d.code || d.symbol || '--')}</span>
    <span class="stock-code-lbl">${esc(d.code || '')}${d.market ? ' · ' + esc(d.market) : ''}</span>
    <span class="stock-price ${pCls}">${stockFmt(px)}</span>
    ${pctV === null ? '' : `<span class="stock-chg ${pCls}">${stockPct(pctV, 2, true)}</span>`}
    <span class="stock-bias ${biasCls}">${esc(d.bias || '--')}</span>
    <span class="stock-bias neutral">风险 ${esc((d.risk && d.risk.level) || '--')}</span>
  </div>`;
  html += `<div class="stock-meta">${esc(meta)}</div>`;
  html += `<div class="stock-grid">${cells.map(([k, v, c]) => `<div><span>${k}</span><b class="${c || ''}">${esc(v)}</b></div>`).join('')}</div>`;
  html += `<div class="stock-sigs">${sigs}</div>`;
  if (d.ai_narrative) html += `<div class="stock-ai-narr">${esc(d.ai_narrative)}</div>`;
  if (d.summary) html += `<div class="stock-summary">${esc(d.summary)}</div>`;
  const note = [d.ai_note, d.disclaimer].filter(Boolean).join(' · ');
  if (note) html += `<div class="stock-note">${esc(note)}</div>`;
  STOCK_BOX.innerHTML = html;
}

let stockBusy = false;
async function analyzeStock() {
  if (stockBusy) return;
  const raw = (STOCK_INPUT.value || '').trim();
  if (!raw) {
    STOCK_BOX.innerHTML = '<div class="err">请输入 6 位 A 股代码，如 600519 / 000001。</div>';
    STOCK_INPUT.focus();
    return;
  }
  stockBusy = true;
  STOCK_BTN.disabled = true;
  const oldTxt = STOCK_BTN.textContent;
  STOCK_BTN.textContent = '分析中…';
  STOCK_BOX.innerHTML = `<div class="empty">正在拉取 ${esc(raw)} 真实日线与实时报价并计算指标…</div>`;
  try {
    const res = await fetch('/api/stock/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getKeyHeader(), ...getModelHeader() },
      body: JSON.stringify({ code: raw }),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || !data || data.ok === false) {
      const msg = (data && data.error) ? data.error : `请求失败（HTTP ${res.status}）`;
      STOCK_BOX.innerHTML = `<div class="err">${esc(msg)}</div>`;
      toast('个股分析失败：' + msg);
      return;
    }
    setStockEngineTag(data.engine);
    renderStockResult(data);
    logs.engineLog({ channel: 'system', message: `个股分析 ${data.name || ''}(${data.code}) 完成 · 引擎 ${data.engine} · 倾向 ${data.bias} · 风险 ${(data.risk && data.risk.level) || '--'}` });
    STOCK_INPUT.value = data.code || raw;
  } catch (e) {
    STOCK_BOX.innerHTML = `<div class="err">网络错误：${esc(e.message || String(e))}</div>`;
    toast('个股分析请求失败');
  } finally {
    stockBusy = false;
    STOCK_BTN.disabled = false;
    STOCK_BTN.textContent = oldTxt || '分析';
  }
}
STOCK_BTN.addEventListener('click', analyzeStock);
STOCK_INPUT.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); analyzeStock(); }
});

// ---------- 事件路由 ----------
bus.on('STAGE_CHANGED', msg => {
  const p = msg.payload || {};
  stopLocalReplay();
  S.running = true;
  S.stage = p.stage || S.stage;
  if (msg.generation_id) S.generation = msg.generation_id;
  $('st-gen').textContent = S.generation || '--';
  $('cp-gen').textContent = S.generation || '--';
  $('cp-round').textContent = p.round_id || S.roundId || '--';
  if (p.round_id) S.roundId = p.round_id;
  $('cp-stage').textContent = p.stage_zh || (STAGES.find(x => x[0] === p.stage) || [])[1] || p.stage || '';
  qdSet('qd-stage', $('cp-stage').textContent);
  renderStages(p.stage);
  if (p.progress !== undefined) setProgress(p.progress);
  updateModePill();
  if (p.stage === 'REPLAY') {
    if (S.lastReplayGen !== S.generation) {
      S.lastReplayGen = S.generation;
      kline.reset();
      signal.reset();
      S.lastSignalDate = null;
      if (S.featured) kline.setStrategyLabel(S.featured.name);
      updateMkStrategy();
      setPill($('st-engine'), '回测引擎 历史回放', 'ok');
      if (S.paused) gpu.setPaused(true);
    }
  } else if (p.stage === 'ELIMINATION') {
    setPill($('st-engine'), '回测引擎 运行中', 'ok');
  }
});

bus.on('LOG', msg => {
  const p = msg.payload || {};
  logs.engineLog(p, msg.timestamp);
  if (p.channel === 'backtest' && p.progress !== undefined) {
    const total = S.candidates * Math.max(1, S.symbols.length);
    S.backtestsDone = Math.round(p.progress * total);
    $('st-backtests').textContent = S.backtestsDone;
    if (!S.progressHeld) setProgress(0.34 + 0.30 * p.progress);
  }
  if (msg.payload?.message && /回放结束/.test(msg.payload.message)) {
    S.runningTailCheck = true;
    setTimeout(syncTail, 1800);
  }
});

bus.on('STRATEGY_CREATED', msg => {
  const p = msg.payload || {};
  S.created = (S.created || 0) + 1;
  const isNew = p.is_new;
  if (isNew) {
    S.newCount = (S.newCount || 0) + 1;
    $('ai-new').textContent = '+' + S.newCount;
  }
  if (S.stage === 'STRATEGY_BIRTH' || S.stage === 'AI_WAKE' || S.stage === '') {
    S.candidates = Math.max(S.candidates, S.created);
    $('ai-candidates').textContent = S.created;
    $('cp-cand').textContent = S.created;
  }
  const now = performance.now();
  if (now - S.birthAt > 140) { S.birthAt = now; overlay.birth(6); }
  if (p.strategy) {
    const s = p.strategy;
    logs.strategyLog(`${isNew ? '新生' : '载入'} ${s.strategy_id} ${s.strategy_name || ''} · ${s.family_zh || s.strategy_family || ''}`, 'strategy', msg.timestamp);
  }
  updateAlive();
});

bus.on('STRATEGY_VALIDATED', msg => {
  const p = msg.payload || {};
  S.candidates = p.total || S.candidates;
  S.validated = p.total || S.validated;
  $('ai-candidates').textContent = p.total ?? '--';
  $('ai-valid').textContent = p.total ?? '--';
  $('cp-cand').textContent = p.total ?? '--';
  const plan = p.plan || {};
  const aiN = plan.AI_INNOVATION ?? 1;
  $('ai-innovation').textContent = `${aiN} 位 · ${p.ai_note ? (String(p.ai_note).includes('DeepSeek') && !String(p.ai_note).includes('未配置') ? 'DeepSeek' : '本地进化') : '本地进化'}`;
  $('ai-innovation').title = p.ai_note || '';
  if (p.ai_note) $('ai-caption').textContent = p.ai_note;
  if (p.new !== undefined) $('ai-new').textContent = '+' + p.new;
  updateAlive();
});

bus.on('ROSTER_SYNC', msg => {
  const p = msg.payload || {};
  leaderboard.setRoster(p.strategies || []);
});

bus.on('AI_GENERATING', msg => {
  const p = msg.payload || {};
  const on = !!p.enabled;
  aiCore.setState({ mode: p.mode, enabled: on, active: true, text: p.message });
  $('ai-badge').textContent = p.mode || (on ? 'DEEPSEEK' : 'LOCAL EVOLUTION');
  $('ai-badge').classList.toggle('deepseek', on);
  $('ai-caption').textContent = p.message || '等待引擎启动…';
  updateAiPill({ enabled: on, mode: p.mode, provider: p.provider });
});

bus.on('DATA_LOADING', msg => {
  const p = msg.payload || {};
  if (p.message) logs.strategyLog(p.message, 'system', msg.timestamp);
});

bus.on('DATA_READY', msg => {
  const p = msg.payload || {};
  S.symbols = p.symbols || [];
  S.symbolsByCode = {};
  S.symbols.forEach(s => { S.symbolsByCode[s.symbol] = s; });
  setPill($('st-market'), `行情 ONLINE · ${p.count || S.symbols.length}只`, 'ok');
  const first = S.symbols[0] || {};
  if (first.source) $('mk-source').textContent = `数据源 ${first.source}`;
  $('mk-period').textContent = '日线 · 前复权';
  if (first.name && !S.featured) {
    $('mk-name').textContent = first.name;
    $('mk-code').textContent = first.code || '';
  }
  syncQdSymbol();
  $('st-queue').textContent = `${S.candidates} 策略 × ${S.symbols.length} 股票`;
  logs.strategyLog(`真实行情就绪：${p.count} 只（日线 650 根 = 150 预热 + 500 回测）`, 'system', msg.timestamp);
});

bus.on('BACKTEST_STARTED', msg => {
  const p = msg.payload || {};
  S.backtestsDone = 0;
  $('st-backtests').textContent = '0';
  $('st-queue').textContent = `${p.strategies || S.candidates} 策略 × ${(p.symbols || []).length || S.symbols.length} 股票`;
  logs.strategyLog(`全面回测开始：${p.strategies} 策略 · ${p.period || ''}`, 'backtest', msg.timestamp);
});

bus.on('STRATEGY_ELIMINATED', msg => {
  const p = msg.payload || {};
  S.eliminated += 1;
  $('cp-elim').textContent = S.eliminated;
  updateAlive();
  const now = performance.now();
  if (now - S.elimAt > 110) { S.elimAt = now; overlay.eliminate(7); }
  if (S.eliminated % 8 === 1) {
    logs.strategyLog(`淘汰 #${p.rank ?? '--'} ${p.name || ''}（评分 ${num(p.score)}）· ${p.reason || ''}`, 'strategy', msg.timestamp);
  }
});

bus.on('STRATEGY_PROMOTED', msg => {
  const p = msg.payload || {};
  S.promotedCount += 1;
  $('cp-promo').textContent = S.promotedCount;
  overlay.promote(12);
  logs.strategyLog(`晋级 #${p.rank ?? '--'} ${p.name || ''}（${p.family_zh || ''}）评分 ${num(p.score)}`, 'strategy', msg.timestamp);
});

bus.on('RANK_UPDATED', msg => {
  const p = msg.payload || {};
  S.rankings = p.rankings || [];
  S.promotedCount = (p.promoted || []).length;
  $('cp-promo').textContent = S.promotedCount;
  const survivors = S.rankings.filter(r => r.status !== 'ELIMINATED').length;
  if (S.rankings.length) {
    $('cp-surv').textContent = survivors;
    $('cp-alive').textContent = survivors;
  }
  const champ = leaderboard.setRankings(S.rankings, {
    promoted: p.promoted || [], promoted_message: p.promoted_message || '', champion: p.champion,
  });
  const top = S.rankings.find(r => r.strategy_id === p.champion) || champ;
  if (top) {
    leaderboard.select(top.strategy_id, 'auto');
    signal.setMetrics(top);
  }
  updateMkStrategy();
  logs.strategyLog(`排行榜更新：共 ${S.rankings.length} 个策略 · ${p.promoted_message || ''}`, 'strategy', msg.timestamp);
});

bus.on('GENERATION_COMPLETED', msg => {
  const p = msg.payload || {};
  S.generation = p.generation || S.generation;
  S.candidates = p.candidates || S.candidates;
  S.eliminated = p.eliminated || S.eliminated;
  S.promotedCount = (p.promoted || []).length;
  $('st-gen').textContent = S.generation;
  $('cp-gen').textContent = S.generation;
  $('cp-cand').textContent = S.candidates;
  $('cp-elim').textContent = S.eliminated;
  $('cp-promo').textContent = S.promotedCount;
  $('cp-surv').textContent = p.survivors ?? Math.max(0, S.candidates - S.eliminated);
  $('cp-alive').textContent = p.survivors ?? Math.max(0, S.candidates - S.eliminated);
  if (p.champion) {
    // 等待 featured（含回放标的信息）在下一事件补充
    S.championInfo = p.champion;
  }
  logs.strategyLog(`第 ${S.generation} 代完成：候选 ${p.candidates} · 淘汰 ${p.eliminated} · 存活 ${p.survivors} · 晋级 ${(p.promoted || []).length}`, 'ai', msg.timestamp);
  refreshCounts();
});

bus.on('EVOLUTION_STARTED', msg => {
  const p = msg.payload || {};
  overlay.dna(12);
  logs.strategyLog(`进化：下一代承接 ${p.carry_survivors} 个幸存策略 + 新增 ${p.add_new} 个（变异 ${p.plan?.MUTATION ?? '-'} / 交叉 ${p.plan?.CROSSOVER ?? '-'} / 探索 ${p.plan?.EXPLORATION ?? '-'} / AI创新 ${p.plan?.AI_INNOVATION ?? '-'}）`, 'ai', msg.timestamp);
  setTimeout(syncTail, 2600);
});

bus.on('RISK_WARNING', msg => {
  const p = msg.payload || {};
  if (!p.message) return;
  logs.riskLog(p.message, msg.timestamp);
  overlay.shock();
});

bus.on('SIGNAL_BUY', msg => handleSignal(msg, 'BUY'));
bus.on('SIGNAL_SELL', msg => handleSignal(msg, 'SELL'));
function handleSignal(msg, side) {
  const p = msg.payload || {};
  const date = msg.market_date || p.signal_date || '';
  if (!date) return;
  S.lastSignalDate = date;
  kline.addSignal({ side, date, price: p.price, reason: p.reason, exec: p.exec || '次日开盘' });
  signal.showSignal({ side, price: p.price, reason: p.reason, date, exec: p.exec || '次日开盘' });
  overlay.resonance(side);
  logs.signalLog(side, `${date} 收 ${num(p.price)} · ${p.reason || '规则触发'} · 次日开盘成交`, msg.timestamp);
  setQdTicker('qd-last-sig', `最新信号：${date} ${side === 'BUY' ? '买入' : '卖出'} @ ${num(p.price)} · ${p.reason || '规则触发'}`, side);
  clearTimeout(S.sigTimer);
  S.sigTimer = setTimeout(() => signal.clearSignal(), 1600);
}

bus.on('ORDER_FILLED', msg => {
  const p = msg.payload || {};
  const side = p.side || 'BUY';
  const date = msg.market_date || p.market_date || '';
  kline.addFill({ side, date, price: p.price, shares: p.shares, pnl: p.pnl, reason: p.reason, fee: p.fee });
  const pnlTxt = p.pnl !== undefined && p.pnl !== null ? ` · 盈亏 ${p.pnl >= 0 ? '+' : ''}${num(p.pnl)}` : '';
  logs.tradeLog(side, `${date} ${side === 'BUY' ? '买入' : '卖出'} ${p.shares}股 @ ${num(p.price)} · 金额 ${num(p.amount)} · 费用 ${num(p.fee)}${pnlTxt} · ${p.reason || ''}`, msg.timestamp);
  setQdTicker('qd-last-trade', `最新成交：${date} ${side === 'BUY' ? '买入' : '卖出'} ${p.shares}股 @ ${num(p.price)}${pnlTxt}`, side);
});

bus.on('POSITION_UPDATED', msg => {
  const p = msg.payload || {};
  signal.setPosition((p.shares || 0) > 0);
});

bus.on('BAR_ADVANCED', msg => {
  const p = msg.payload || {};
  const bar = p.bar || {};
  kline.addBar(p);
  const meta = symbolMeta(msg.symbol) || {};
  if (meta.name) $('mk-name').textContent = meta.name;
  if (meta.code) $('mk-code').textContent = meta.code;
  if (meta.source) $('mk-source').textContent = `数据源 ${meta.source}`;
  if (bar.date) $('mk-date').textContent = bar.date;
  if (bar.close !== undefined) {
    $('mk-price').textContent = num(bar.close);
    if (S.prevClose) {
      const chg = (bar.close / S.prevClose - 1) * 100;
      $('mk-chg').textContent = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%';
      $('mk-chg').style.color = chg >= 0 ? '#FF4D5E' : '#00C98D';
    }
    S.prevClose = bar.close;
  }
  setMkProgress(`${(p.index ?? 0) + 1} / ${p.total ?? 0}`);
  if (S.featured) {
    const metaStr = `${bar.date || ''} · ${SEG_ZH[p.split] || p.split || ''}`;
    $('mk-period').textContent = `日线 · 前复权 · ${SEG_ZH[p.split] || '回放'}`;
    $('mk-period').title = metaStr;
    if (S.stage === 'REPLAY') $('mk-strategy').textContent = `${S.featured.name} · ${S.featured.strategy_id}`;
  }
  signal.setPosition((p.position || 0) > 0);
  signal.updateReplay({ returnPct: p.return_pct, drawdownPct: p.drawdown });
  if (p.total) setProgress(0.82 + 0.14 * ((p.index + 1) / p.total));
});

bus.on('EQUITY_UPDATED', msg => {
  // 净值已由 BAR_ADVANCED 同步给 K 线，此处仅做兜底
  const p = msg.payload || {};
  if (p.return_pct !== undefined && S.stage === 'REPLAY') signal.updateReplay({ returnPct: p.return_pct });
});

bus.on('SYSTEM_ERROR', msg => {
  const p = msg.payload || {};
  logs.riskLog('系统错误：' + (p.message || '未知错误'), msg.timestamp);
  toast('系统错误：' + (p.message || '见引擎日志'));
  S.running = false; S.auto = false;
  updateModePill();
  // 等引擎复位 running 后再同步真实状态（顶栏行情/阶段如实显示）
  setTimeout(() => {
    bus.api('/api/state').then(st => applyState(st, { skipKline: true })).catch(() => {});
  }, 400);
});

// ---------- 尾部同步（轮次结束/自动循环状态） ----------
let busyTail = false;
async function syncTail() {
  if (busyTail) return;
  busyTail = true;
  try {
    const st = await bus.api('/api/state');
    S.running = !!st.running;
    S.auto = !!st.auto_loop;
    updateModePill();
    if (st.featured) S.featured = st.featured;
  } catch (e) { /* 忽略 */ }
  busyTail = false;
}

// ---------- 排行榜 / 冠军详情 ----------
$('leaderboard').addEventListener('dblclick', e => {
  const row = e.target.closest('.lb-row');
  if (row) openDetail(row.dataset.sid);
});
$('champion-card').addEventListener('click', () => {
  const sid = leaderboard.selectedId || S.rankings[0]?.strategy_id;
  if (sid) openDetail(sid);
});
$('leaderboard').title = '单击选中查看指标 · 双击查看策略详情与族谱';

const detailModal = $('detail-modal');
$('detail-close').addEventListener('click', closeDetail);
detailModal.addEventListener('click', e => { if (e.target === detailModal) closeDetail(); });

function closeDetail() { detailModal.classList.add('hidden'); }

// ---------- DeepSeek Key / 专业量化 弹窗 ----------
const PRO_SEEN_KEY = 'quant-genesis.pro.seen';
const keyModal = $('key-modal');
const proModal = $('pro-modal');

function refreshKeyUi() {
  const k = loadKey();
  const input = $('key-input');
  const state = $('key-state');
  if (input) {
    input.placeholder = k ? '已保存，粘贴新 Key 可覆盖' : 'sk-... （留空 = 规则引擎）';
  }
  if (state) {
    if (k) {
      state.className = 'qx-state ok';
      state.textContent = `已设置（${maskKey(k)}）· AI 分析将走 DeepSeek`;
    } else {
      state.className = 'qx-state';
      state.textContent = '未设置 · 使用内置规则引擎（非 AI 生成）';
    }
  }
  const seg = $('key-model-seg');
  if (seg) {
    const m = loadModel();
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.model === m));
  }
  updateApiBtn();
}

function setKeyState(cls, text) {
  const state = $('key-state');
  if (!state) return;
  state.className = 'qx-state ' + cls;
  state.textContent = text;
}

function modalOpen() {
  return !!(keyModal && !keyModal.classList.contains('hidden')) || !!(proModal && !proModal.classList.contains('hidden'));
}

function syncModalClass() {
  document.body.classList.toggle('qx-modal-open', modalOpen());
}

function openKeyModal() {
  if (!keyModal) return;
  refreshKeyUi();
  keyModal.classList.remove('hidden');
  syncModalClass();
  $('key-input').value = '';
  setTimeout(() => { try { $('key-input').focus(); } catch (e) { /* 忽略 */ } }, 60);
}

function closeKeyModal() {
  if (!keyModal) return;
  keyModal.classList.add('hidden');
  syncModalClass();
}

function openProModal() {
  if (!proModal) return;
  proModal.classList.remove('hidden');
  syncModalClass();
}

function closeProModal() {
  if (!proModal) return;
  proModal.classList.add('hidden');
  syncModalClass();
}

async function refreshAiStatusFromServer() {
  try {
    const ai = await bus.api('/api/ai');
    updateAiPill(ai);
    if (ai && ai.message) $('ai-caption').textContent = ai.message;
  } catch (e) { /* 忽略 */ }
}

function doSaveKey() {
  const input = $('key-input');
  const v = String((input && input.value) || '').trim();
  if (!v) { setKeyState('warn', '请先粘贴 DeepSeek API Key（sk- 开头）'); return; }
  if (!keyValid(v)) { setKeyState('err', 'Key 格式不对：应以 sk- 开头，且长度不少于 20 位'); return; }
  saveKey(v);
  if (loadKey() !== v) { setKeyState('err', '浏览器禁用了本地存储，Key 无法保存'); return; }
  input.value = '';
  refreshKeyUi();
  setKeyState('ok', '已保存到本机 · 全站 AI 分析将走 DeepSeek');
  toast('已保存 DeepSeek Key 到本机（仅浏览器 localStorage）');
  refreshAiStatusFromServer();
}

function doClearKey() {
  clearKey();
  const input = $('key-input');
  if (input) input.value = '';
  refreshKeyUi();
  setKeyState('warn', '已清除本机 Key · 回退为内置规则引擎');
  toast('已清除本机 DeepSeek Key');
  refreshAiStatusFromServer();
}

if (keyModal) {
  $('key-modal-close').addEventListener('click', closeKeyModal);
  $('key-done').addEventListener('click', closeKeyModal);
  $('key-save').addEventListener('click', doSaveKey);
  $('key-clear').addEventListener('click', doClearKey);
  $('key-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); doSaveKey(); }
  });
  keyModal.addEventListener('click', e => { if (e.target === keyModal) closeKeyModal(); });
  $('key-model-seg').addEventListener('click', e => {
    const b = e.target.closest('button[data-model]');
    if (!b) return;
    saveModel(b.dataset.model);
    refreshKeyUi();
    toast(b.dataset.model === 'deepseek-reasoner' ? '已切换 DeepSeek R1 · 推理模型' : '已切换 DeepSeek V3 · 通用模型');
    refreshAiStatusFromServer();
  });
}
if (proModal) {
  $('pro-modal-close').addEventListener('click', closeProModal);
  $('pro-close').addEventListener('click', closeProModal);
  $('pro-start').addEventListener('click', closeProModal);
  proModal.addEventListener('click', e => { if (e.target === proModal) closeProModal(); });
}
if ($('btn-api-key')) $('btn-api-key').addEventListener('click', openKeyModal);
if ($('btn-pro')) $('btn-pro').addEventListener('click', openProModal);
updateApiBtn();

// 弹窗打开时：Esc 关闭弹窗并屏蔽其他全局快捷键
document.addEventListener('keydown', e => {
  if (!modalOpen()) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeKeyModal();
    closeProModal();
  }
}, true);

function metricTable(m) {
  const defs = [
    ['total_return', '总收益', 1], ['annual_return', '年化收益', 1], ['max_drawdown', '最大回撤', 1],
    ['sharpe', '夏普比率', 0], ['calmar', '卡玛比率', 0], ['win_rate', '交易胜率', 1],
    ['trades', '交易笔数', 2], ['volatility', '年化波动', 1], ['cost_ratio', '成本占比', 1],
  ];
  return defs.map(([k, label, kind]) => {
    const v = m ? m[k] : undefined;
    let txt = '--';
    if (v !== undefined && v !== null && isFinite(v)) {
      if (kind === 1) txt = (k === 'max_drawdown' ? '-' : (k === 'total_return' || k === 'annual_return') && v > 0 ? '+' : '') + (Math.abs(Number(v)) * 100).toFixed(2) + '%';
      else if (kind === 2) txt = String(Math.round(Number(v)));
      else txt = Number(v).toFixed(2);
    }
    return `<tr><td>${label}</td><td class="mono">${txt}</td></tr>`;
  }).join('');
}

function segTable(seg) {
  const keys = ['train', 'val', 'test'];
  const rows = [
    ['总收益', 'total_return', v => pct(v)],
    ['最大回撤', 'max_drawdown', v => v === undefined || v === null ? '--' : '-' + (v * 100).toFixed(2) + '%'],
    ['夏普', 'sharpe', v => num(v)],
    ['交易笔数', 'trades', v => v === undefined || v === null ? '--' : String(Math.round(v))],
  ];
  const head = `<tr><th>分段</th>${keys.map(k => `<th>${SEG_ZH[k]}</th>`).join('')}</tr>`;
  const body = rows.map(([label, key, fn]) =>
    `<tr><td>${label}</td>${keys.map(k => `<td class="mono">${fn(seg?.[k]?.[key])}</td>`).join('')}</tr>`).join('');
  return `<table class="dim-table">${head}${body}</table>`;
}

function tradesTable(trades) {
  if (!trades || !trades.length) return '<div class="empty">暂无成交记录</div>';
  const rows = trades.slice(-14).reverse().map(t => {
    const pnlCls = (t.pnl ?? 0) >= 0 ? 'up' : 'down';
    return `<tr>
      <td class="mono">${esc(t.entry_date || '')}</td>
      <td class="mono">${esc(t.exit_date || '')}</td>
      <td class="mono">${num(t.entry_price)}</td>
      <td class="mono">${num(t.exit_price)}</td>
      <td class="mono">${t.shares ?? '--'}</td>
      <td class="mono ${pnlCls}">${t.pnl === undefined || t.pnl === null ? '--' : (t.pnl >= 0 ? '+' : '') + num(t.pnl)}</td>
      <td class="mono ${pnlCls}">${pct(t.return)}</td>
      <td class="mono">${t.hold_days ?? '--'}</td>
      <td>${esc(t.reason || '')}</td>
    </tr>`;
  }).join('');
  return `<table class="dim-table"><tr><th>买入日</th><th>卖出日</th><th>买价</th><th>卖价</th><th>股数</th><th>盈亏</th><th>收益</th><th>持仓天</th><th>原因</th></tr>${rows}</table>`;
}

function lineageHtml(lineage) {
  if (!lineage || !lineage.length) return '<div class="empty">无血缘记录（首代内置策略）</div>';
  return `<div class="lineage">${lineage.slice().reverse().map(n =>
    `<span class="node">${esc(n.name || n.strategy_id)} · G${n.generation ?? '--'} · ${esc(n.origin || '')}</span>`).join('<span class="arrow">→</span>')}</div>`;
}

async function openDetail(sid) {
  if (!sid) return;
  detailModal.classList.remove('hidden');
  $('detail-title').textContent = '策略详情 · ' + sid;
  $('detail-body').innerHTML = '<div class="empty">正在读取真实回测数据…</div>';
  const [rSt, rBt, rLin] = await Promise.allSettled([
    bus.api('/api/strategies/' + encodeURIComponent(sid)),
    bus.api('/api/backtest/' + encodeURIComponent(sid)),
    bus.api('/api/strategies/' + encodeURIComponent(sid) + '/lineage'),
  ]);
  const srow = rSt.status === 'fulfilled' ? (rSt.value.strategy || {}) : {};
  const sj = srow.json || {};
  const bt = rBt.status === 'fulfilled' ? (rBt.value.backtest || null) : null;
  const mm = bt ? (bt.metrics || {}) : {};
  const metrics = mm.metrics || {};
  const seg = mm.segment_metrics || {};
  const trades = bt ? (bt.trades || []) : [];
  const lineage = rLin.status === 'fulfilled' ? (rLin.value.lineage || []) : [];
  const rk = (S.rankings || []).find(r => r.strategy_id === sid);
  const dims = rk?.dims || {};

  $('detail-title').textContent = `${sj.strategy_name || srow.name || sid} · ${sj.family_zh || ''} · ${sid}`;
  let html = '';
  html += `<div class="kv-row"><span>策略编号</span><b class="mono">${esc(sid)}</b></div>`;
  html += `<div class="kv-row"><span>家族 / 来源</span><b>${esc(sj.family_zh || srow.family || '')} · ${esc(srow.origin || sj.origin || '')}</b></div>`;
  html += `<div class="kv-row"><span>世代 / 状态</span><b>第 ${srow.generation ?? '--'} 代 · ${esc(srow.status || '--')}${srow.score !== undefined && srow.score !== null ? ' · 评分 ' + Number(srow.score).toFixed(2) : ''}</b></div>`;
  if (sj.description) html += `<div class="kv-row"><span>说明</span><b>${esc(sj.description)}</b></div>`;
  if (Object.keys(dims).length) {
    html += '<h4>六维评分（选择仅用训练+验证段，测试段不参与）</h4><div class="dims">' +
      Object.entries(dims).map(([k, v]) => `<div class="dim-item">${esc(DIM_ZH[k] || k)} <b>${num(v)}</b></div>`).join('') + '</div>';
  }
  html += '<h4>完整回测指标（500 交易日 / 真实成本规则）</h4><table class="dim-table"><tr><th>指标</th><th>数值</th></tr>' + metricTable(metrics) + '</table>';
  if (Object.keys(seg).length) html += '<h4>分段指标（训练 / 验证 / 测试）</h4>' + segTable(seg);
  if (trades.length) html += `<h4>成交明细（最近 ${Math.min(14, trades.length)} 笔 / 共 ${trades.length} 笔）</h4>` + tradesTable(trades);
  html += '<h4>策略参数</h4><pre>' + esc(JSON.stringify(sj.parameters || {}, null, 2)) + '</pre>';
  html += `<h4>止损 / 止盈</h4><div class="kv-row"><span>stop_loss / take_profit</span><b class="mono">${esc(JSON.stringify({ stop_loss: sj.stop_loss, take_profit: sj.take_profit }))}</b></div>`;
  html += '<h4>入场 / 出场条件</h4><pre>' + esc(JSON.stringify({ entry: sj.entry_conditions, exit: sj.exit_conditions }, null, 2)) + '</pre>';
  html += '<h4>策略族谱（血缘回溯）</h4>' + lineageHtml(lineage);
  $('detail-body').innerHTML = html;
}

// ---------- 键盘快捷键 ----------
document.addEventListener('keydown', e => {
  if (document.body.classList.contains('qx-modal-open')) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { e.preventDefault(); toggleFullscreen(); }
  else if (k === ' ' || e.code === 'Space') { e.preventDefault(); setPaused(!S.paused); }
  else if (k === 'r') { e.preventDefault(); replayCurrent(); }
  else if (k === 'h') { e.preventDefault(); $('app').classList.toggle('hide-ui'); toast($('app').classList.contains('hide-ui') ? '已隐藏控件（按 H 恢复）' : '已显示控件'); }
  else if (k === 'm') { e.preventDefault(); S.muted = !S.muted; gpu.mute(); toast(S.muted ? '已静音' : '取消静音'); }
  else if (k === 'c') { e.preventDefault(); gpu.cycleShot(); toast('切换中央镜头'); }
  else if (k === 'a') { e.preventDefault(); startRound(true); }
  else if (k === 'v') { e.preventDefault(); toggleOrientation(); }
  else if (k === '1') { e.preventDefault(); setSpeed(5); }
  else if (k === '2') { e.preventDefault(); setSpeed(10); }
  else if (k === '3') { e.preventDefault(); setSpeed(15); }
  else if (k === 'escape') { closeDetail(); }
});

document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement;
  $('btn-full').textContent = on ? '⛶' : '⛶';
  $('btn-full').title = on ? '退出全屏 (F)' : '全屏 (F)';
});

async function toggleOrientation() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    const cur = screen.orientation?.type || '';
    const next = cur.startsWith('portrait') ? 'landscape' : 'portrait';
    await screen.orientation.lock(next);
    toast(next === 'portrait' ? '已切换为竖屏' : '已切换为横屏');
  } catch (e) {
    toast('当前环境不支持锁定横竖屏');
  }
}

// 双击中央：进入 / 退出原有大逃杀全屏
$('survival-wrap').addEventListener('dblclick', e => {
  e.preventDefault();
  const app = $('app');
  app.classList.toggle('center-full');
  toast(app.classList.contains('center-full') ? '大逃杀全屏（再次双击恢复）' : '已恢复量化终端布局');
});

// ---------- 当前轮重播（本地按真实回测数据逐根重放） ----------
let localReplay = null;
function stopLocalReplay() {
  if (localReplay) { clearInterval(localReplay.timer); localReplay = null; }
}
function replayCurrent() {
  if (S.running) { toast('研究进行中，暂不能重播'); return; }
  stopLocalReplay();
  const feat = S.featured;
  if (!feat || !feat.strategy_id) { toast('暂无可重播的回放'); return; }
  const sid = feat.strategy_id;
  bus.api('/api/backtest/' + encodeURIComponent(sid)).then(r => {
    const b = r.backtest || {};
    const mm = b.metrics || {};
    const bars = mm.bars || [];
    const eq = b.equity || [];
    const bench = mm.benchmark || [];
    const signals = b.signals || [];
    const trades = b.trades || [];
    if (!bars.length) { toast('该策略暂无 K 线回放数据'); return; }
    const initCap = eq[0] || 100000;
    kline.reset(); signal.reset();
    S.lastSignalDate = null; S.prevClose = null;
    S.stage = 'REPLAY';
    $('cp-stage').textContent = '历史回放';
    qdSet('qd-stage', '历史回放');
    resetQdTicker();
    renderStages('REPLAY');
    const meta = symbolMeta(b.symbol || feat.symbol) || {};
    $('mk-name').textContent = meta.name || feat.symbol_name || feat.symbol || '--';
    $('mk-code').textContent = meta.code || b.symbol || feat.symbol || '';
    if (meta.source) $('mk-source').textContent = `数据源 ${meta.source}`;
    $('mk-strategy').textContent = `${feat.name} · ${feat.strategy_id}`;
    syncQdSymbol();
    qdSet('qd-strategy', $('mk-strategy').textContent);
    setMkProgress(`0 / ${bars.length}`);
    kline.setStrategyLabel(feat.name);
    if (S.paused) setPaused(false);

    const sigByDate = new Map();
    const fillByDate = new Map();
    signals.forEach(sg => {
      const key = sg.date;
      if (sg.type === 'BUY_SIGNAL' || sg.type === 'SELL_SIGNAL') {
        if (!sigByDate.has(key)) sigByDate.set(key, []);
        sigByDate.get(key).push({ side: sg.type === 'BUY_SIGNAL' ? 'BUY' : 'SELL', price: sg.price, reason: sg.reason || '' });
      } else if (sg.type === 'BUY' || sg.type === 'SELL') {
        if (!fillByDate.has(key)) fillByDate.set(key, []);
        fillByDate.get(key).push(sg);
      }
    });
    const pnlByExit = new Map();
    trades.forEach(t => { if (t.exit_date) pnlByExit.set(t.exit_date, t.pnl); });

    let i = 0, peak = initCap;
    const total = bars.length;
    const speed = Math.max(5, Math.min(15, S.speed || 12));
    const step = () => {
      if (S.paused) return;
      if (i >= total) {
        clearInterval(localReplay.timer); localReplay = null;
        S.running = false; updateModePill();
        setProgress(0.96);
        logs.strategyLog(`本地重播结束：${sid} 共 ${total} 根日线`, 'system');
        toast('当前轮回放重播完成');
        return;
      }
      const bar = bars[i];
      const date = bar.date;
      // 先处理执行成交（前一日信号，次日开盘）
      (fillByDate.get(date) || []).forEach(f => {
        const side = f.type;
        const pnl = side === 'SELL' ? (pnlByExit.get(date) ?? null) : null;
        kline.addFill({ side, date, price: f.price, shares: f.shares, pnl, reason: f.reason, fee: 0 });
        signal.setPosition(side === 'BUY');
        const pnlTxt = pnl !== null ? ` · 盈亏 ${pnl >= 0 ? '+' : ''}${num(pnl)}` : '';
        logs.tradeLog(side, `${date} ${side === 'BUY' ? '买入' : '卖出'} ${f.shares}股 @ ${num(f.price)}${pnlTxt} · ${f.reason || ''}`);
      });
      // 再处理当日收盘信号
      (sigByDate.get(date) || []).forEach(sg => {
        S.lastSignalDate = date;
        kline.addSignal({ side: sg.side, date, price: sg.price, reason: sg.reason, exec: '次日开盘' });
        signal.showSignal({ side: sg.side, price: sg.price, reason: sg.reason, date, exec: '次日开盘' });
        logs.signalLog(sg.side, `${date} 收 ${num(sg.price)} · ${sg.reason} · 次日开盘成交`);
      });
      // 逐根推进 K 线
      const e = eq[i] ?? initCap;
      const bm = bench[i] ?? initCap;
      peak = Math.max(peak, e);
      const dd = (e / peak - 1) * 100;
      kline.addBar({
        bar, equity: e, benchmark: bm,
        return_pct: (e / initCap - 1) * 100, benchmark_pct: (bm / initCap - 1) * 100,
        drawdown: dd, position: 0,
        index: i, total,
      });
      $('mk-date').textContent = date;
      $('mk-price').textContent = num(bar.close);
      if (S.prevClose) {
        const chg = (bar.close / S.prevClose - 1) * 100;
        $('mk-chg').textContent = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%';
        $('mk-chg').style.color = chg >= 0 ? '#FF4D5E' : '#00C98D';
      }
      S.prevClose = bar.close;
      setMkProgress(`${i + 1} / ${total}`);
      $('mk-period').textContent = `日线 · 前复权 · ${i < 300 ? '训练段' : i < 400 ? '验证段' : '测试段'}`;
      signal.updateReplay({ returnPct: (e / initCap - 1) * 100, drawdownPct: dd });
      if (S.lastSignalDate !== date) signal.clearSignal();
      setProgress(0.82 + 0.14 * ((i + 1) / total));
      i += 1;
    };
    S.running = true; updateModePill();
    setPill($('st-engine'), '回测引擎 历史回放', 'ok');
    logs.strategyLog(`开始本地重播：${sid} @ ${b.symbol || feat.symbol}，共 ${total} 根日线（按真实回测记录逐根揭示）`, 'system');
    toast('正在重播当前回放');
    step();
    if (i < total) localReplay = { timer: setInterval(step, 1000 / speed) };
  }).catch(() => toast('读取回测记录失败'));
}

// ---------- 顶栏计数 / 初始化 ----------
async function refreshCounts() {
  try {
    const d = await bus.api('/api/strategies?limit=1000');
    S.totalStrategies = Math.max((d.strategies || []).length, S.totalStrategies || 0);
    $('st-total').textContent = S.totalStrategies;
  } catch (e) { /* 忽略 */ }
}

// 刷新后从持久化事件中恢复最近的引擎日志（仅历史记录，不伪造）
async function hydrateLogs() {
  try {
    const d = await bus.api('/api/events?limit=24&event_type=LOG');
    (d.events || []).filter(e => e.payload?.message).forEach(e => {
      logs.engineLog({ channel: e.payload.channel || 'system', message: e.payload.message }, e.timestamp);
    });
  } catch (e) { /* 忽略 */ }
}

bus.onStatus(s => {
  setPill($('st-ws'), `WS ${s}`, s === 'ONLINE' ? 'ok' : s === 'CONNECTING' ? 'warn' : 'bad');
});

setInterval(() => { $('clock').textContent = fmtTime(); }, 1000);
$('clock').textContent = fmtTime();

(async function init() {
  renderStages('');
  logs.engineLog({ channel: 'system', message: 'QUANT GENESIS 终端初始化，正在连接引擎…' });
  await loadUniverses();
  try {
    const st = await bus.api('/api/state');
    applyState(st);
    if (!st.running && !st.stage) $('cp-stage').textContent = '待机';
  } catch (e) {
    toast('无法连接后端，请确认已运行 python run.py');
  }
  hydrateLogs();
  refreshCounts();
  // 首次进入自动弹出一次「专业量化」弹窗（sessionStorage 去重）
  let proSeen = false;
  try { proSeen = sessionStorage.getItem(PRO_SEEN_KEY) === '1'; } catch (e) { /* 忽略 */ }
  if (!proSeen) {
    setTimeout(() => {
      openProModal();
      try { sessionStorage.setItem(PRO_SEEN_KEY, '1'); } catch (e) { /* 忽略 */ }
    }, 1200);
  }
  // 默认进入自动研究模式（用户本次会话主动停止过则不自动重启）
  let userStopped = false;
  try { userStopped = sessionStorage.getItem('qg-user-stop') === '1'; } catch (e) { /* 忽略 */ }
  if (!S.running && !userStopped) setTimeout(() => { if (!S.running) startRound(true); }, 800);
})();
