/**
 * statsUI.js — Decoupled Settlement Card, Professional Stats Dashboard,
 * Lightweight Pure-SVG Trend Chart, Metric Tooltips & Skill Tier Reference UI.
 *
 * Depends only on `window.MinesweeperStats` (statsManager.js).
 */
(function (root) {
  'use strict';

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtSec(val) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return `${val.toFixed(3)}s`;
  }

  function renderTrendSVG(games) {
    if (!games || games.length === 0) {
      return `<div class="stats-chart-empty">暂无该难度对局记录，完成任意一局（胜或负）后将自动绘制 3BV/s 与用时趋势图。</div>`;
    }

    const pts = games.slice(-25);
    const n = pts.length;
    const W = 680;
    const H = 190;
    const padL = 44;
    const padR = 46;
    const padT = 20;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const bvpsVals = pts.map((g) => g.bvps || 0);
    const timeVals = pts.map((g) => (g.won ? g.timeSec : (g.estTimeSec || g.timeSec)));

    const maxBvps = Math.max(1.0, Math.ceil(Math.max(...bvpsVals) * 1.15 * 10) / 10);
    const minBvps = 0;

    const rawMaxT = Math.max(...timeVals, 10);
    const maxTime = Math.ceil((rawMaxT * 1.12) / 5) * 5;
    const minTime = 0;

    const xOf = (i) => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
    const yBvps = (v) => padT + plotH - ((v - minBvps) / Math.max(0.001, maxBvps - minBvps)) * plotH;
    const yTime = (v) => padT + plotH - ((v - minTime) / Math.max(0.001, maxTime - minTime)) * plotH;

    // Horizontal grid lines (4 intervals)
    let gridLines = '';
    for (let k = 0; k <= 4; k++) {
      const y = padT + (k / 4) * plotH;
      const bvLabel = (maxBvps * (1 - k / 4)).toFixed(1);
      const tLabel = Math.round(maxTime * (1 - k / 4));
      gridLines += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.12" stroke-dasharray="3 3" />`;
      gridLines += `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#2563eb" font-weight="700">${bvLabel}</text>`;
      gridLines += `<text x="${W - padR + 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" font-size="10" fill="#d97706" font-weight="700">${tLabel}s</text>`;
    }

    const bvpsCoords = pts.map((g, i) => `${xOf(i).toFixed(1)},${yBvps(g.bvps || 0).toFixed(1)}`).join(' ');
    const timeCoords = pts.map((g, i) => `${xOf(i).toFixed(1)},${yTime(g.won ? g.timeSec : (g.estTimeSec || g.timeSec)).toFixed(1)}`).join(' ');

    // Subtle area fill under 3BV/s curve
    const areaCoords = n > 1
      ? `${xOf(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${bvpsCoords} ${xOf(n - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`
      : '';

    let dots = '';
    let xTicks = '';
    const stepX = Math.max(1, Math.ceil(n / 8));
    pts.forEach((g, i) => {
      const x = xOf(i);
      const yb = yBvps(g.bvps || 0);
      const tVal = g.won ? g.timeSec : (g.estTimeSec || g.timeSec);
      const yt = yTime(tVal);
      const titleText = `#${i + 1} ${g.won ? '胜' : '负'} · 3BV/s: ${g.bvps.toFixed(2)} · ${g.won ? '用时' : '预测'}: ${tVal.toFixed(2)}s · 效率: ${g.efficiency.toFixed(1)}%`;

      dots += `<circle cx="${x.toFixed(1)}" cy="${yb.toFixed(1)}" r="${g.won ? 4 : 3.5}" fill="${g.won ? '#2563eb' : '#ffffff'}" stroke="#2563eb" stroke-width="2"><title>${escHtml(titleText)}</title></circle>`;
      dots += `<circle cx="${x.toFixed(1)}" cy="${yt.toFixed(1)}" r="${g.won ? 3.2 : 2.8}" fill="${g.won ? '#d97706' : '#ffffff'}" stroke="#d97706" stroke-width="1.8"><title>${escHtml(titleText)}</title></circle>`;

      if (i % stepX === 0 || i === n - 1) {
        xTicks += `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.65">#${i + 1}</text>`;
      }
    });

    return `
      <svg viewBox="0 0 ${W} ${H}" class="stats-svg-chart" role="img" aria-label="3BV/s 与用时趋势折线图">
        ${gridLines}
        ${areaCoords ? `<polygon points="${areaCoords}" fill="#2563eb" fill-opacity="0.08" />` : ''}
        ${n > 1 ? `<polyline points="${timeCoords}" fill="none" stroke="#d97706" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round" />` : ''}
        ${n > 1 ? `<polyline points="${bvpsCoords}" fill="none" stroke="#2563eb" stroke-width="2.4" stroke-linejoin="round" />` : ''}
        ${dots}
        ${xTicks}
        <text x="${padL}" y="12" font-size="10" font-weight="700" fill="#2563eb">3BV/s ↑</text>
        <text x="${W - padR}" y="12" text-anchor="end" font-size="10" font-weight="700" fill="#d97706">用时/Est ↑</text>
      </svg>
    `;
  }

  class StatsUIController {
    constructor({ statsManager, onRestart, getCurrentDiff, onReviewProb, onReviewPreClean }) {
      this.stats = statsManager;
      this.onRestart = onRestart || (() => {});
      this.getCurrentDiff = getCurrentDiff || (() => 'expert');
      this.onReviewProb = typeof onReviewProb === 'function' ? onReviewProb : null;
      this.onReviewPreClean = typeof onReviewPreClean === 'function' ? onReviewPreClean : null;
      this.activeDiff = 'expert';
      this.activeTooltipKey = null;
      this.glossaryExpanded = false;
      this.confirmClearScope = null; // null | 'diff' | 'all'

      this._mountModals();
    }

    _mountModals() {
      if (document.getElementById('pro-settlement-overlay')) return;

      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <!-- Post-Game Settlement Modal -->
        <div id="pro-settlement-overlay" class="stats-modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="settle-title">
          <div class="stats-modal-card stats-modal-sm">
            <div class="stats-modal-header">
              <div class="flex items-center gap-2 min-w-0">
                <span id="settle-icon" class="text-lg">🎉</span>
                <div class="min-w-0">
                  <h2 id="settle-title" class="text-sm font-bold truncate">排雷成功</h2>
                  <p id="settle-sub" class="text-xs text-[var(--muted-foreground)] truncate"></p>
                </div>
              </div>
              <button id="btn-settle-close" type="button" class="stats-icon-btn" aria-label="关闭">✕</button>
            </div>
            <div id="settle-pb-row" class="hidden flex flex-wrap gap-1.5"></div>
            <div id="settle-grid" class="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono tabular-nums text-xs"></div>
            <div id="settle-extra" class="text-xs text-[var(--muted-foreground)] leading-relaxed"></div>
            <div class="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--card-border)] text-xs">
              <button id="btn-settle-reviewclean" type="button" class="hidden px-3 py-1.5 rounded-lg font-semibold cursor-pointer border" style="background:rgba(217,119,6,0.12);color:#b45309;border-color:rgba(217,119,6,0.45);">⏪ 踩雷前原盘</button>
              <button id="btn-settle-reviewprob" type="button" class="hidden px-3 py-1.5 rounded-lg font-semibold cursor-pointer border" style="background:rgba(37,99,235,0.12);color:#2563eb;border-color:rgba(37,99,235,0.45);">🔍 复盘外两层概率</button>
              <button id="btn-settle-viewboard" type="button" class="px-3 py-1.5 rounded-lg bg-[var(--secondary)] text-[var(--secondary-foreground)] border border-[var(--border)] font-semibold cursor-pointer">查看棋盘</button>
              <button id="btn-settle-openstats" type="button" class="px-3 py-1.5 rounded-lg bg-[var(--secondary)] text-[var(--secondary-foreground)] border border-[var(--border)] font-semibold cursor-pointer">📊 数据看板</button>
              <button id="btn-settle-restart" type="button" class="px-3.5 py-1.5 rounded-lg btn-vivid-primary font-semibold cursor-pointer">再来一局</button>
            </div>
          </div>
        </div>

        <!-- Professional Stats & Skill Evaluation Modal -->
        <div id="pro-stats-overlay" class="stats-modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="stats-modal-title">
          <div class="stats-modal-card stats-modal-lg">
            <div class="stats-modal-header">
              <div class="flex items-center gap-2 min-w-0">
                <span class="text-base" aria-hidden="true">📊</span>
                <div class="min-w-0">
                  <h2 id="stats-modal-title" class="text-sm sm:text-base font-bold truncate">扫雷专业数据统计与实力评估</h2>
                  <p class="text-xs text-[var(--muted-foreground)] truncate">3BV · 3BV/s · Efficiency (IOE) · CPS · Est Time · STNB</p>
                </div>
              </div>
              <button id="btn-stats-close" type="button" class="stats-icon-btn" aria-label="关闭">✕</button>
            </div>

            <!-- Difficulty Switch Tabs -->
            <div class="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[var(--background)] border border-[var(--border)] text-xs font-semibold" role="tablist" aria-label="战绩难度切换">
              <button type="button" data-stats-diff="beginner" class="stats-diff-tab py-1.5 px-2 rounded-md cursor-pointer transition">初级 9×9</button>
              <button type="button" data-stats-diff="intermediate" class="stats-diff-tab py-1.5 px-2 rounded-md cursor-pointer transition">中级 16×16</button>
              <button type="button" data-stats-diff="expert" class="stats-diff-tab py-1.5 px-2 rounded-md cursor-pointer transition">高级 30×16</button>
            </div>

            <!-- Scrollable Dashboard Body -->
            <div id="stats-modal-body" class="stats-modal-body space-y-3 text-xs">
              <!-- Summary KPI Cards -->
              <div id="stats-kpi-grid" class="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono tabular-nums"></div>

              <!-- Interactive Metric Tooltip Box -->
              <div id="stats-tooltip-box" class="hidden rounded-lg border px-3 py-2 text-xs leading-relaxed"></div>

              <!-- Trend Line Chart -->
              <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-3 space-y-1.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="font-bold">📈 近期 3BV/s 与用时趋势（最多最近 25 局）</span>
                  <div class="flex items-center gap-3 text-xs text-[var(--muted-foreground)]">
                    <span class="inline-flex items-center gap-1"><span class="stats-dot-blue"></span>3BV/s</span>
                    <span class="inline-flex items-center gap-1"><span class="stats-dot-amber"></span>用时 / Est（空心点=失败局）</span>
                  </div>
                </div>
                <div id="stats-chart-wrap"></div>
              </div>

              <!-- Collapsible Metric Glossary -->
              <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-3 space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-bold">❓ 核心专业参数含义与提升建议</span>
                  <button id="btn-toggle-glossary" type="button" class="px-2 py-0.5 rounded-md bg-[var(--secondary)] text-[var(--secondary-foreground)] border border-[var(--border)] font-semibold cursor-pointer">展开说明</button>
                </div>
                <div id="stats-glossary-list" class="hidden grid grid-cols-1 sm:grid-cols-2 gap-2"></div>
              </div>

              <!-- Skill Tier Reference Table -->
              <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-3 space-y-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="font-bold">🏅 实力段位速查表（以标准高级 30×16 · 99雷为基准）</span>
                  <span id="stats-tier-badge" class="px-2 py-0.5 rounded-full font-bold"></span>
                </div>
                <p id="stats-tier-basis" class="text-[var(--muted-foreground)]"></p>
                <div class="overflow-x-auto">
                  <table class="w-full text-left border-collapse">
                    <thead>
                      <tr class="border-b border-[var(--card-border)] text-[var(--muted-foreground)]">
                        <th class="py-1.5 pr-2">实力段位</th>
                        <th class="py-1.5 px-2">高级用时参考</th>
                        <th class="py-1.5 px-2">对应 3BV/s</th>
                        <th class="py-1.5 pl-2">核心特征与提升建议</th>
                      </tr>
                    </thead>
                    <tbody id="stats-tier-tbody"></tbody>
                  </table>
                </div>
              </div>

              <!-- Recent 10 Games Table -->
              <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-3 space-y-2">
                <span class="font-bold block">🕒 最近 10 局详细记录</span>
                <div id="stats-recent-wrap" class="overflow-x-auto"></div>
              </div>
            </div>

            <!-- Footer with Two-Step Clear Confirmation -->
            <div class="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--card-border)] text-xs">
              <div id="stats-clear-controls" class="flex flex-wrap items-center gap-1.5"></div>
              <button id="btn-stats-done" type="button" class="px-3.5 py-1.5 rounded-lg btn-vivid-primary font-semibold cursor-pointer ml-auto">关闭面板</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(wrap);

      this.elSettleOverlay = document.getElementById('pro-settlement-overlay');
      this.elSettleIcon = document.getElementById('settle-icon');
      this.elSettleTitle = document.getElementById('settle-title');
      this.elSettleSub = document.getElementById('settle-sub');
      this.elSettlePbRow = document.getElementById('settle-pb-row');
      this.elSettleGrid = document.getElementById('settle-grid');
      this.elSettleExtra = document.getElementById('settle-extra');
      this.elBtnSettleReviewClean = document.getElementById('btn-settle-reviewclean');
      this.elBtnSettleReviewProb = document.getElementById('btn-settle-reviewprob');

      this.elStatsOverlay = document.getElementById('pro-stats-overlay');
      this.elKpiGrid = document.getElementById('stats-kpi-grid');
      this.elTooltipBox = document.getElementById('stats-tooltip-box');
      this.elChartWrap = document.getElementById('stats-chart-wrap');
      this.elGlossaryList = document.getElementById('stats-glossary-list');
      this.elBtnToggleGlossary = document.getElementById('btn-toggle-glossary');
      this.elTierBadge = document.getElementById('stats-tier-badge');
      this.elTierBasis = document.getElementById('stats-tier-basis');
      this.elTierTbody = document.getElementById('stats-tier-tbody');
      this.elRecentWrap = document.getElementById('stats-recent-wrap');
      this.elClearControls = document.getElementById('stats-clear-controls');

      // Event bindings
      document.getElementById('btn-settle-close').addEventListener('click', () => this.closeSettlement());
      document.getElementById('btn-settle-viewboard').addEventListener('click', () => this.closeSettlement());
      if (this.elBtnSettleReviewClean) {
        this.elBtnSettleReviewClean.addEventListener('click', () => {
          this.closeSettlement();
          if (this.onReviewPreClean) this.onReviewPreClean();
        });
      }
      if (this.elBtnSettleReviewProb) {
        this.elBtnSettleReviewProb.addEventListener('click', () => {
          this.closeSettlement();
          if (this.onReviewProb) this.onReviewProb();
        });
      }
      document.getElementById('btn-settle-restart').addEventListener('click', () => {
        this.closeSettlement();
        this.onRestart();
      });
      document.getElementById('btn-settle-openstats').addEventListener('click', () => {
        const cur = this._lastRecordDiff;
        this.closeSettlement();
        this.openDashboard(cur && cur !== 'custom' ? cur : this.getCurrentDiff());
      });
      this.elSettleOverlay.addEventListener('click', (e) => {
        if (e.target === this.elSettleOverlay) this.closeSettlement();
      });

      document.getElementById('btn-stats-close').addEventListener('click', () => this.closeDashboard());
      document.getElementById('btn-stats-done').addEventListener('click', () => this.closeDashboard());
      this.elStatsOverlay.addEventListener('click', (e) => {
        if (e.target === this.elStatsOverlay) this.closeDashboard();
      });

      document.querySelectorAll('.stats-diff-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.activeDiff = btn.dataset.statsDiff || 'expert';
          this.confirmClearScope = null;
          this.renderDashboard();
        });
      });

      this.elBtnToggleGlossary.addEventListener('click', () => {
        this.glossaryExpanded = !this.glossaryExpanded;
        this.elGlossaryList.classList.toggle('hidden', !this.glossaryExpanded);
        this.elBtnToggleGlossary.textContent = this.glossaryExpanded ? '收起说明' : '展开说明';
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (!this.elStatsOverlay.classList.contains('hidden')) this.closeDashboard();
          else if (!this.elSettleOverlay.classList.contains('hidden')) this.closeSettlement();
        }
      });

      this._renderGlossaryStatic();
    }

    _renderGlossaryStatic() {
      const MS = root.MinesweeperStats;
      if (!MS) return;
      this.elGlossaryList.innerHTML = MS.METRIC_GLOSSARY.map((item) => `
        <div class="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border)] space-y-1">
          <div class="font-bold text-xs">${escHtml(item.name)}</div>
          <p class="text-[var(--muted-foreground)] leading-relaxed">${escHtml(item.desc)}</p>
          <p class="text-xs font-medium" style="color:#2563eb">💡 ${escHtml(item.tip)}</p>
        </div>
      `).join('');
    }

    showSettlement(result, extraNote) {
      if (!result || !result.record) return;
      const { record, pbFlags } = result;
      const MS = root.MinesweeperStats;
      this._lastRecordDiff = record.diffKey;

      const diffLabel = MS && MS.DIFF_META[record.diffKey] && record.diffKey !== 'custom'
        ? MS.DIFF_META[record.diffKey].label
        : `自定义 ${record.rows}×${record.cols} (${record.totalMines}雷)`;

      this.elSettleIcon.textContent = record.won ? '🎉' : '💥';
      this.elSettleTitle.textContent = record.won ? '排雷成功 · 本局战绩结算' : '踩到地雷 · 本局发挥结算';
      this.elSettleTitle.style.color = record.won ? '#16a34a' : '#dc2626';
      this.elSettleSub.textContent = `${diffLabel} · 完成度 ${record.completionPct.toFixed(1)}%`;

      const badges = [];
      if (pbFlags && pbFlags.time) badges.push('<span class="stats-pb-badge stats-pb-gold">🏆 新最佳用时 PB</span>');
      if (pbFlags && pbFlags.bvps) badges.push('<span class="stats-pb-badge stats-pb-blue">⚡ 新最高 3BV/s PB</span>');
      if (pbFlags && pbFlags.stnb) badges.push('<span class="stats-pb-badge stats-pb-purple">💎 新最高 STNB PB</span>');
      if (badges.length > 0) {
        this.elSettlePbRow.innerHTML = badges.join('');
        this.elSettlePbRow.classList.remove('hidden');
      } else {
        this.elSettlePbRow.innerHTML = '';
        this.elSettlePbRow.classList.add('hidden');
      }

      const timeSub = record.won
        ? '精确到 0.001 秒'
        : `预测用时 Est ${fmtSec(record.estTimeSec)}`;

      this.elSettleGrid.innerHTML = `
        <div class="stats-mini-kpi">
          <div class="stats-kpi-label">用时 Time</div>
          <div class="stats-kpi-val">${fmtSec(record.timeSec)}</div>
          <div class="stats-kpi-sub">${escHtml(timeSub)}</div>
        </div>
        <div class="stats-mini-kpi">
          <div class="stats-kpi-label">3BV 进度</div>
          <div class="stats-kpi-val">${record.solved3BV} / ${record.total3BV}</div>
          <div class="stats-kpi-sub">完成度 ${record.completionPct.toFixed(1)}%</div>
        </div>
        <div class="stats-mini-kpi">
          <div class="stats-kpi-label">真实速度 3BV/s</div>
          <div class="stats-kpi-val" style="color:#2563eb">${record.bvps.toFixed(2)}</div>
          <div class="stats-kpi-sub">CPS ${record.cps.toFixed(2)}/s</div>
        </div>
        <div class="stats-mini-kpi">
          <div class="stats-kpi-label">效率 Efficiency</div>
          <div class="stats-kpi-val" style="color:${record.efficiency >= 95 ? '#16a34a' : 'var(--foreground)'}">${record.efficiency.toFixed(1)}%</div>
          <div class="stats-kpi-sub">IOE = 3BV ÷ CL</div>
        </div>
        <div class="stats-mini-kpi">
          <div class="stats-kpi-label">点击数 CL</div>
          <div class="stats-kpi-val">${record.cl}</div>
          <div class="stats-kpi-sub">开${record.lcl} · 旗${record.rcl} · 和${record.dcl}</div>
        </div>
        <div class="stats-mini-kpi">
          <div class="stats-kpi-label">综合评分 STNB</div>
          <div class="stats-kpi-val" style="color:#7c3aed">${record.stnb.toFixed(2)}</div>
          <div class="stats-kpi-sub">${record.won ? '通关含金量' : '按 Est 推算'}</div>
        </div>
      `;

      this.elSettleExtra.textContent = extraNote || (record.diffKey === 'custom'
        ? '提示：当前为自定义棋盘，战绩已展示但不计入标准初/中/高级排行榜。'
        : '提示：本局已自动记入对应难度历史战绩与趋势图。');

      if (this.elBtnSettleReviewClean) {
        this.elBtnSettleReviewClean.classList.toggle('hidden', record.won || !this.onReviewPreClean);
      }
      if (this.elBtnSettleReviewProb) {
        this.elBtnSettleReviewProb.classList.toggle('hidden', record.won || !this.onReviewProb);
      }

      this.elSettleOverlay.classList.remove('hidden');
    }

    closeSettlement() {
      if (this.elSettleOverlay) this.elSettleOverlay.classList.add('hidden');
    }

    openDashboard(preferredDiff) {
      const d = preferredDiff || this.getCurrentDiff();
      this.activeDiff = ['beginner', 'intermediate', 'expert'].includes(d) ? d : 'expert';
      this.confirmClearScope = null;
      this.activeTooltipKey = null;
      this.elTooltipBox.classList.add('hidden');
      this.renderDashboard();
      this.elStatsOverlay.classList.remove('hidden');
    }

    closeDashboard() {
      if (this.elStatsOverlay) this.elStatsOverlay.classList.add('hidden');
      this.confirmClearScope = null;
    }

    _showMetricTooltip(key) {
      const MS = root.MinesweeperStats;
      if (!MS) return;
      if (this.activeTooltipKey === key && !this.elTooltipBox.classList.contains('hidden')) {
        this.activeTooltipKey = null;
        this.elTooltipBox.classList.add('hidden');
        return;
      }
      const item = MS.METRIC_GLOSSARY.find((m) => m.key === key);
      if (!item) return;
      this.activeTooltipKey = key;
      this.elTooltipBox.style.backgroundColor = 'rgba(37, 99, 235, 0.08)';
      this.elTooltipBox.style.borderColor = '#2563eb';
      this.elTooltipBox.innerHTML = `
        <div class="flex items-start justify-between gap-2">
          <div>
            <strong style="color:#2563eb">${escHtml(item.name)}</strong>：${escHtml(item.desc)}
            <span class="block mt-0.5 text-[var(--muted-foreground)]">💡 提升建议：${escHtml(item.tip)}</span>
          </div>
          <button type="button" id="btn-close-tip" class="text-[var(--muted-foreground)] cursor-pointer shrink-0">✕</button>
        </div>
      `;
      this.elTooltipBox.classList.remove('hidden');
      const closeBtn = document.getElementById('btn-close-tip');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          this.activeTooltipKey = null;
          this.elTooltipBox.classList.add('hidden');
        });
      }
    }

    renderDashboard() {
      const MS = root.MinesweeperStats;
      if (!MS) return;

      document.querySelectorAll('.stats-diff-tab').forEach((btn) => {
        const active = btn.dataset.statsDiff === this.activeDiff;
        btn.classList.toggle('btn-vivid-primary', active);
        btn.style.backgroundColor = active ? '' : 'transparent';
        btn.style.color = active ? '' : 'var(--muted-foreground)';
      });

      const sum = this.stats.getSummary(this.activeDiff);
      const expSum = this.stats.getSummary('expert');

      const helpBtn = (key, title) =>
        `<button type="button" class="stats-help-q" data-tip-key="${key}" title="${escHtml(title)}" aria-label="查看 ${key} 说明">?</button>`;

      this.elKpiGrid.innerHTML = `
        <div class="stats-kpi-card">
          <div class="stats-kpi-head"><span>总胜率 Win Rate</span></div>
          <div class="stats-kpi-val" style="color:#16a34a">${sum.totalGames > 0 ? `${sum.winRate.toFixed(1)}%` : '—'}</div>
          <div class="stats-kpi-sub">${sum.wins} 胜 / ${sum.totalGames} 局</div>
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-head"><span>连胜 Streak</span></div>
          <div class="stats-kpi-val" style="color:#d97706">${sum.currentStreak} <span class="text-xs font-normal text-[var(--muted-foreground)]">/ 最高 ${sum.maxStreak}</span></div>
          <div class="stats-kpi-sub">当前连续通关数</div>
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-head"><span>最佳用时 Best Time</span>${helpBtn('Est Time', '点击查看用时与预测用时说明')}</div>
          <div class="stats-kpi-val">${fmtSec(sum.bestTime)}</div>
          <div class="stats-kpi-sub">精确到 0.001 秒</div>
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-head"><span>最佳 3BV/s · STNB</span>${helpBtn('STNB', '点击查看 STNB 说明')}</div>
          <div class="stats-kpi-val" style="color:#2563eb">${sum.bestBvps !== null ? sum.bestBvps.toFixed(2) : '—'} <span class="text-xs font-bold" style="color:#7c3aed">${sum.bestStnb !== null ? `· ${sum.bestStnb.toFixed(1)}` : ''}</span></div>
          <div class="stats-kpi-sub">单局最高速度与含金量</div>
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-head"><span>近 20 局均速 3BV/s</span>${helpBtn('3BV/s', '点击查看 3BV/s 说明')}</div>
          <div class="stats-kpi-val">${sum.avgBvps20 !== null ? sum.avgBvps20.toFixed(2) : '—'}</div>
          <div class="stats-kpi-sub">排除运气后的稳态速度</div>
        </div>
        <div class="stats-kpi-card">
          <div class="stats-kpi-head"><span>近 20 局平均效率</span>${helpBtn('Efficiency', '点击查看效率与 CPS 说明')}</div>
          <div class="stats-kpi-val">${sum.avgEff20 !== null ? `${sum.avgEff20.toFixed(1)}%` : '—'}</div>
          <div class="stats-kpi-sub">最高单局 ${sum.bestEff !== null ? `${sum.bestEff.toFixed(1)}%` : '—'}</div>
        </div>
      `;

      this.elKpiGrid.querySelectorAll('.stats-help-q').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this._showMetricTooltip(btn.dataset.tipKey);
        });
      });

      // Trend chart
      this.elChartWrap.innerHTML = renderTrendSVG(sum.recentGames);

      // Skill Tier Evaluation & Reference Table
      const tierEval = MS.evaluateSkillTier(expSum, sum);
      if (tierEval.tier) {
        this.elTierBadge.textContent = `👑 当前段位：${tierEval.tier.name}`;
        this.elTierBadge.style.backgroundColor = 'rgba(37, 99, 235, 0.14)';
        this.elTierBadge.style.color = '#2563eb';
      } else {
        this.elTierBadge.textContent = '待定级';
        this.elTierBadge.style.backgroundColor = 'var(--secondary)';
        this.elTierBadge.style.color = 'var(--muted-foreground)';
      }
      this.elTierBasis.textContent = tierEval.basisText;

      this.elTierTbody.innerHTML = MS.SKILL_TIERS.map((tier, idx) => {
        const isCurrent = idx === tierEval.tierIndex;
        return `
          <tr class="border-b border-[var(--card-border)] ${isCurrent ? 'stats-tier-active' : ''}">
            <td class="py-2 pr-2 font-bold whitespace-nowrap">
              ${escHtml(tier.name)}
              ${isCurrent ? '<span class="stats-current-pill">当前</span>' : ''}
            </td>
            <td class="py-2 px-2 font-mono tabular-nums whitespace-nowrap">${escHtml(tier.timeText)}</td>
            <td class="py-2 px-2 font-mono tabular-nums whitespace-nowrap">${escHtml(tier.bvpsText)}</td>
            <td class="py-2 pl-2 text-[var(--muted-foreground)] leading-relaxed">${escHtml(tier.advice)}</td>
          </tr>
        `;
      }).join('');

      // Recent 10 games table
      const latest10 = sum.recentGames.slice(-10).reverse();
      if (latest10.length === 0) {
        this.elRecentWrap.innerHTML = '<p class="text-[var(--muted-foreground)] py-2">暂无对局记录。</p>';
      } else {
        this.elRecentWrap.innerHTML = `
          <table class="w-full text-left border-collapse font-mono tabular-nums">
            <thead>
              <tr class="border-b border-[var(--card-border)] text-[var(--muted-foreground)]">
                <th class="py-1 pr-2">结果</th>
                <th class="py-1 px-2">用时 / Est</th>
                <th class="py-1 px-2">3BV</th>
                <th class="py-1 px-2">3BV/s</th>
                <th class="py-1 px-2">效率</th>
                <th class="py-1 px-2">CL (CPS)</th>
                <th class="py-1 pl-2">STNB</th>
              </tr>
            </thead>
            <tbody>
              ${latest10.map((g) => `
                <tr class="border-b border-[var(--card-border)]">
                  <td class="py-1.5 pr-2 font-bold" style="color:${g.won ? '#16a34a' : '#dc2626'}">${g.won ? '✓ 胜' : '× 负'}</td>
                  <td class="py-1.5 px-2">${fmtSec(g.timeSec)}${!g.won && g.estTimeSec ? ` <span class="text-[var(--muted-foreground)]">(${g.estTimeSec.toFixed(1)}s)</span>` : ''}</td>
                  <td class="py-1.5 px-2">${g.solved3BV}/${g.total3BV}</td>
                  <td class="py-1.5 px-2 font-bold" style="color:#2563eb">${g.bvps.toFixed(2)}</td>
                  <td class="py-1.5 px-2">${g.efficiency.toFixed(1)}%</td>
                  <td class="py-1.5 px-2">${g.cl} <span class="text-[var(--muted-foreground)]">(${g.cps.toFixed(1)})</span></td>
                  <td class="py-1.5 pl-2 font-bold" style="color:#7c3aed">${g.stnb.toFixed(1)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `;
      }

      this._renderClearControls();
    }

    _renderClearControls() {
      const diffName = root.MinesweeperStats.DIFF_META[this.activeDiff]?.short || '当前';
      if (this.confirmClearScope) {
        const label = this.confirmClearScope === 'all' ? '全部难度战绩' : `${diffName}难度战绩`;
        this.elClearControls.innerHTML = `
          <span class="font-bold" style="color:#dc2626">⚠ 确定清空${escHtml(label)}？不可恢复</span>
          <button type="button" id="btn-clear-confirm" class="px-2.5 py-1 rounded-lg font-bold cursor-pointer" style="background:#dc2626;color:#fff">确认清除</button>
          <button type="button" id="btn-clear-cancel" class="px-2.5 py-1 rounded-lg bg-[var(--secondary)] text-[var(--secondary-foreground)] border border-[var(--border)] font-semibold cursor-pointer">取消</button>
        `;
        document.getElementById('btn-clear-confirm').addEventListener('click', () => {
          if (this.confirmClearScope === 'all') this.stats.clearAll();
          else this.stats.clearDifficulty(this.activeDiff);
          this.confirmClearScope = null;
          this.renderDashboard();
        });
        document.getElementById('btn-clear-cancel').addEventListener('click', () => {
          this.confirmClearScope = null;
          this.renderDashboard();
        });
      } else {
        this.elClearControls.innerHTML = `
          <button type="button" id="btn-clear-diff" class="px-2.5 py-1 rounded-lg bg-[var(--secondary)] text-[var(--secondary-foreground)] border border-[var(--border)] font-semibold cursor-pointer hover:border-[var(--primary)]">🗑 清除${escHtml(diffName)}记录</button>
          <button type="button" id="btn-clear-all" class="px-2.5 py-1 rounded-lg bg-[var(--background)] text-[var(--muted-foreground)] border border-[var(--border)] font-medium cursor-pointer hover:text-[var(--foreground)]">清空全部</button>
        `;
        document.getElementById('btn-clear-diff').addEventListener('click', () => {
          this.confirmClearScope = 'diff';
          this._renderClearControls();
        });
        document.getElementById('btn-clear-all').addEventListener('click', () => {
          this.confirmClearScope = 'all';
          this._renderClearControls();
        });
      }
    }
  }

  const api = { StatsUIController, renderTrendSVG };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MinesweeperStatsUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
