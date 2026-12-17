// 右侧优胜策略排行榜：FLIP 动画、点击选中、自动轮播、锁定、冠军卡与晋级说明
function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function pct(v, digits = 1) {
  if (v === null || v === undefined || !isFinite(v)) return '--';
  return (v >= 0 ? '+' : '') + (v * 100).toFixed(digits) + '%';
}
function ddTxt(v) {
  if (v === null || v === undefined || !isFinite(v)) return '--';
  return (v * 100).toFixed(1) + '%';
}

export class Leaderboard {
  constructor({ el, championEl, promoEl, lockBtn, exportBtn, onSelect, onExport }) {
    this.el = el;
    this.championEl = championEl;
    this.promoEl = promoEl;
    this.lockBtn = lockBtn;
    this.exportBtn = exportBtn;
    this.onSelect = onSelect || (() => {});
    this.onExport = onExport || (() => { window.location.href = '/api/csv?kind=rankings'; });
    this.mode = 'idle';     // idle | roster | ranking
    this.rankings = [];
    this.roster = [];
    this.selectedId = null;
    this.locked = false;
    this.autoIdx = 0;
    this.maxRows = 9;
    this.carouselMs = 4200;
    this.el.addEventListener('click', e => {
      const row = e.target.closest('.lb-row');
      if (!row) return;
      this.select(row.dataset.sid, 'user');
      this.autoIdx = 0;
    });
    if (lockBtn) {
      lockBtn.addEventListener('click', () => this.toggleLock());
    }
    if (exportBtn) exportBtn.addEventListener('click', () => this.onExport());
    this.timer = setInterval(() => this._autoTick(), this.carouselMs);
  }

  toggleLock() {
    this.locked = !this.locked;
    if (this.lockBtn) {
      this.lockBtn.textContent = this.locked ? '已锁定' : '锁定';
      this.lockBtn.classList.toggle('active', this.locked);
    }
    return this.locked;
  }

  _autoTick() {
    if (this.locked || this.mode !== 'ranking' || this.rankings.length < 2) return;
    const pool = this._visibleRows().filter(r => r.status !== 'ELIMINATED');
    if (pool.length < 2) return;
    this.autoIdx = (this.autoIdx + 1) % pool.length;
    this.select(pool[this.autoIdx].strategy_id, 'auto');
  }

  _visibleRows() {
    if (this.mode === 'ranking') return this.rankings.slice(0, this.maxRows);
    if (this.mode === 'roster') return this.roster.slice(0, this.maxRows);
    return [];
  }

  // 等待回测时展示本代新生成策略（来自 STRATEGY_CREATED / ROSTER_SYNC）
  setRoster(strategies) {
    this.roster = (strategies || []).filter(s => s.origin && s.origin !== 'BUILTIN')
      .sort((a, b) => (b.generation || 0) - (a.generation || 0))
      .map(s => ({
        strategy_id: s.strategy_id, name: s.name, family_zh: s.family_zh || s.family,
        origin: s.origin, generation: s.generation, score: s.score ?? null,
        status: 'ACTIVE', rank: null, metrics: null,
      }));
    if (this.mode !== 'ranking' || !this.rankings.length) {
      this.mode = this.roster.length ? 'roster' : 'idle';
      this._render();
    }
  }

  // RANK_UPDATED / 状态恢复
  setRankings(rankings, opts = {}) {
    this.rankings = rankings || [];
    this.mode = this.rankings.length ? 'ranking' : 'idle';
    if (opts.promoted_message !== undefined) this.setPromo(opts.promoted_message, (opts.promoted || []).length > 0);
    const champ = (opts.champion && this.rankings.find(r => r.strategy_id === opts.champion))
      || this.rankings.find(r => r.status !== 'ELIMINATED') || null;
    if (this.selectedId && !this.rankings.some(r => r.strategy_id === this.selectedId)) this.selectedId = null;
    if (!this.selectedId && champ) this.selectedId = champ.strategy_id;
    this._render();
    this.setChampion(champ);
    return champ;
  }

  setChampion(champ) {
    if (!this.championEl) return;
    if (!champ) {
      this.championEl.innerHTML = '<span class="empty">等待本轮回测结果…</span>';
      return;
    }
    const m = champ.metrics || {};
    this.championEl.innerHTML =
      `冠军 <b>${esc(champ.name)}</b> · ${esc(champ.family_zh || champ.family)} · ` +
      `评分 <b>${(champ.score ?? 0).toFixed(2)}</b> · 收益 <b>${pct(m.total_return)}</b> · 回撤 ${ddTxt(m.max_drawdown)}`;
  }

  setPromo(text, ok = false) {
    if (!this.promoEl) return;
    this.promoEl.textContent = text || '晋级规则：验证段综合评分 ≥ 72，最多 8 个；无合格者显示提示';
    this.promoEl.style.color = ok ? '#FFE2A6' : '#9CC3DA';
    this.promoEl.style.borderColor = ok ? 'rgba(255,211,106,.35)' : 'rgba(22,50,73,.6)';
  }

  select(sid, source = 'user') {
    if (!sid) return;
    const item = this._visibleRows().find(r => r.strategy_id === sid)
      || this.rankings.find(r => r.strategy_id === sid);
    this.selectedId = sid;
    this.el.querySelectorAll('.lb-row').forEach(row => {
      row.classList.toggle('selected', row.dataset.sid === sid);
    });
    if (item) this.onSelect(item, source);
  }

  _rowHtml(r) {
    const m = r.metrics || {};
    const rank = r.rank ?? '--';
    const isNew = r.origin && r.origin !== 'BUILTIN';
    const originTag = r.status === 'ELIMINATED'
      ? '<span class="lb-origin ELIMINATED">ELIMINATED</span>'
      : r.origin === 'AI_INNOVATION' ? '<span class="lb-origin AI">AI</span>'
        : isNew ? '<span class="lb-origin NEW">NEW</span>' : '';
    const cls = [
      'lb-row',
      r.status === 'PROMOTED' ? 'promoted' : '',
      r.status === 'ELIMINATED' ? 'eliminated' : '',
      r.rank === 1 ? 'top1' : '',
      r.strategy_id === this.selectedId ? 'selected' : '',
    ].filter(Boolean).join(' ');
    const ret = m.total_return;
    const retCls = ret === undefined || ret === null ? '' : ret >= 0 ? 'pos' : 'neg';
    const meta = m && m.trades !== undefined
      ? `<span class="${retCls}">${pct(ret)}</span> · 回撤 ${ddTxt(m.max_drawdown)} · S ${(m.sharpe ?? 0).toFixed(2)} · ${m.trades ?? 0}笔`
      : (r.reason || (this.mode === 'roster' ? '待回测 · 本代新策略' : ''));
    return `<div class="${cls}" data-sid="${esc(r.strategy_id)}" title="${esc(r.name)} · ${esc(r.family_zh || r.family || '')}">
      <div class="lb-rank">${rank}</div>
      <div class="lb-name">${esc(r.name)}${originTag}</div>
      <div class="lb-score">${r.score === null || r.score === undefined ? '--' : Number(r.score).toFixed(1)}</div>
      <div class="lb-meta">${meta}</div>
    </div>`;
  }

  _render() {
    const rows = this._visibleRows();
    // FLIP：记录旧位置
    const old = new Map();
    this.el.querySelectorAll('.lb-row').forEach(el => {
      old.set(el.dataset.sid, el.getBoundingClientRect());
    });
    if (!rows.length) {
      this.el.innerHTML = `<div style="padding:10px 6px;font-size:11px;color:#7592AB;line-height:1.7">
        等待研究开始…<br>排行榜将在真实回测完成后按综合评分排序显示。</div>`;
      return;
    }
    this.el.innerHTML = rows.map(r => this._rowHtml(r)).join('');
    // FLIP：新位置与旧位置差值做位移动画
    const now = new Map();
    this.el.querySelectorAll('.lb-row').forEach(el => now.set(el.dataset.sid, el.getBoundingClientRect()));
    now.forEach((rect, sid) => {
      const prev = old.get(sid);
      if (!prev) {
        const el = this.el.querySelector(`.lb-row[data-sid="${CSS.escape(sid)}"]`);
        if (el) el.animate(
          [{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'translateX(0)' }],
          { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
        return;
      }
      const dy = prev.top - rect.top;
      if (Math.abs(dy) > 1) {
        const el = this.el.querySelector(`.lb-row[data-sid="${CSS.escape(sid)}"]`);
        if (el) el.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    });
  }
}
