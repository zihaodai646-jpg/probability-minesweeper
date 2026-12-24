/**
 * statsManager.js — Decoupled Professional Minesweeper Analytics & Persistence Module
 *
 * Computes 3BV, Solved 3BV, Time / Est Time (0.001s), 3BV/s, LCL/RCL/DCL/CL,
 * Efficiency (IOE), CPS, STNB, and manages per-difficulty localStorage history
 * & skill tier evaluation.
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'minesweeper_pro_stats_v1';
  const MAX_HISTORY_PER_DIFF = 200;
  const STANDARD_DIFFS = ['beginner', 'intermediate', 'expert'];

  const DIFF_META = {
    beginner: { key: 'beginner', label: '初级 9×9', short: '初级', rows: 9, cols: 9, mines: 10, stnbConst: 47.299 },
    intermediate: { key: 'intermediate', label: '中级 16×16', short: '中级', rows: 16, cols: 16, mines: 40, stnbConst: 153.73 },
    expert: { key: 'expert', label: '高级 30×16', short: '高级', rows: 16, cols: 30, mines: 99, stnbConst: 435.001 },
    custom: { key: 'custom', label: '自定义', short: '自定义', rows: 0, cols: 0, mines: 0, stnbConst: 0 },
  };

  const METRIC_GLOSSARY = [
    {
      key: '3BV',
      name: '3BV（最小左键点击数）',
      desc: '局面本身的客观难度基准 = 0 值连通空片数 + 不与 0 相邻的孤立安全数字格数。数值越高说明局面越碎、越难。',
      tip: '单局 3BV 越低越容易刷新用时纪录；评价真实实力应看 3BV/s 与 STNB。',
    },
    {
      key: '3BV/s',
      name: '3BV/s（真实扫雷速度）',
      desc: '每秒消除的局面难度值（已解 3BV ÷ 用时），排除运气（开局大片空）后的真实速度核心指标。',
      tip: '减少停顿与重复扫视，熟练掌握 1-1、1-2-1 等常见定式可稳步提升 3BV/s。',
    },
    {
      key: 'Efficiency',
      name: 'Efficiency / IOE（操作效率）',
      desc: '有效操作占比 = (已解 3BV ÷ 总点击数 CL) × 100%。因和弦双击可一次打开多格，效率可超过 100%。',
      tip: '减少多余插旗、善用双击和弦开格，熟练后通常可达 90%~110%+。',
    },
    {
      key: 'CPS',
      name: 'CPS（每秒点击数）',
      desc: '总点击数 ÷ 用时（含开空 LCL、标旗 RCL 与和弦 DCL）。结合效率一起看可判断是「无效乱点」还是「高速精准操作」。',
      tip: '高 CPS + 高效率才是真正的高手手速；单纯高 CPS 低效率往往说明冗余标旗过多。',
    },
    {
      key: 'Est Time',
      name: 'Est Time（预测用时）',
      desc: '按当前 3BV/s 速度推算的整局预期用时（用时 ÷ 3BV 完成度），用于评估失败局的发挥水平。',
      tip: '即使残局踩雷，只要 Est Time 与 3BV/s 出色，就说明本局发挥极佳。',
    },
    {
      key: 'STNB',
      name: 'STNB（综合含金量评分）',
      desc: '经典扫雷难度标准化评分（C × 3BV ÷ EstTime^1.7），综合衡量用时与盘面难度，数值越高含金量越强。',
      tip: '高级 60 秒左右对应 STNB ≈ 55~65，进入 40 秒竞技级通常突破 100+。',
    },
  ];

  const SKILL_TIERS = [
    {
      id: 'novice',
      name: '新手入门',
      timeText: '> 180s',
      bvpsText: '< 0.8',
      minTime: 180,
      maxTime: Infinity,
      minBvps: 0,
      maxBvps: 0.8,
      advice: '刚熟悉基础数字逻辑，建议先掌握基础定式（1-1、1-2-1）并多练习不踩雷。',
    },
    {
      id: 'beginner',
      name: '初级玩家',
      timeText: '120s – 180s',
      bvpsText: '0.8 – 1.2',
      minTime: 120,
      maxTime: 180,
      minBvps: 0.8,
      maxBvps: 1.2,
      advice: '能稳定通关，开始形成局部推理习惯；建议多使用双击（Chording）减少无效点击。',
    },
    {
      id: 'intermediate',
      name: '中级玩家',
      timeText: '90s – 120s',
      bvpsText: '1.2 – 1.8',
      minTime: 90,
      maxTime: 120,
      minBvps: 1.2,
      maxBvps: 1.8,
      advice: '掌握常见定式，能突破 100 秒大关；建议减少多余插旗，提升视觉扫描连贯性。',
    },
    {
      id: 'advanced',
      name: '进阶玩家',
      timeText: '60s – 90s',
      bvpsText: '1.8 – 2.6',
      minTime: 60,
      maxTime: 90,
      minBvps: 1.8,
      maxBvps: 2.6,
      advice: '定式基本条件反射，效率与手速平衡；建议尝试无标雷（NF）或半标雷训练提高效率。',
    },
    {
      id: 'master',
      name: '高手（Sub-60）',
      timeText: '40s – 60s',
      bvpsText: '2.6 – 3.8',
      minTime: 40,
      maxTime: 60,
      minBvps: 2.6,
      maxBvps: 3.8,
      advice: '具备极快的路径规划与猜雷概率直觉，操作流畅无明显停顿。',
    },
    {
      id: 'pro',
      name: '顶尖/竞技级',
      timeText: '< 40s',
      bvpsText: '> 3.8',
      minTime: 0,
      maxTime: 40,
      minBvps: 3.8,
      maxBvps: Infinity,
      advice: '职业竞技水准，对复杂残局与高频双击有极致掌控力。',
    },
  ];

  function classifyDifficulty(rows, cols, totalMines) {
    if (rows === 9 && cols === 9 && totalMines === 10) return 'beginner';
    if (rows === 16 && cols === 16 && totalMines === 40) return 'intermediate';
    if (((rows === 16 && cols === 30) || (rows === 30 && cols === 16)) && totalMines === 99) return 'expert';
    return 'custom';
  }

  /**
   * Canonical Minesweeper 3BV calculation:
   * 3BV = (# of 8-connected zero regions / Openings)
   *     + (# of non-mine numbered cells NOT 8-adjacent to any zero cell)
   */
  function computeBoard3BV(mines, numbers, rows, cols) {
    const N = rows * cols;
    const visitedZero = new Uint8Array(N);
    const coveredByOpening = new Uint8Array(N);
    const openings = [];

    const getNeighbors = (idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const out = [];
      for (let dr = -1; dr <= 1; dr++) {
        const nr = r + dr;
        if (nr < 0 || nr >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nc = c + dc;
          if (nc < 0 || nc >= cols) continue;
          out.push(nr * cols + nc);
        }
      }
      return out;
    };

    for (let i = 0; i < N; i++) {
      if (mines[i] || numbers[i] !== 0 || visitedZero[i]) continue;
      const queue = [i];
      visitedZero[i] = 1;
      coveredByOpening[i] = 1;
      const zeroCells = [];

      while (queue.length > 0) {
        const cur = queue.shift();
        zeroCells.push(cur);
        for (const nb of getNeighbors(cur)) {
          if (mines[nb]) continue;
          coveredByOpening[nb] = 1;
          if (numbers[nb] === 0 && !visitedZero[nb]) {
            visitedZero[nb] = 1;
            queue.push(nb);
          }
        }
      }
      openings.push(zeroCells);
    }

    const isolatedCells = [];
    for (let i = 0; i < N; i++) {
      if (!mines[i] && numbers[i] > 0 && !coveredByOpening[i]) {
        isolatedCells.push(i);
      }
    }

    const openingsCount = openings.length;
    const isolatedCount = isolatedCells.length;
    return {
      total3BV: openingsCount + isolatedCount,
      openingsCount,
      isolatedCount,
      openings,
      isolatedCells,
    };
  }

  /**
   * Compute how much 3BV has been solved given the current `revealed` boolean array.
   */
  function computeSolved3BV(revealed, bvMeta) {
    if (!bvMeta || bvMeta.total3BV <= 0) {
      return { solved3BV: 0, total3BV: 0, progress: 0, completionPct: 0 };
    }
    let solved = 0;
    for (let k = 0; k < bvMeta.openings.length; k++) {
      const zeroCells = bvMeta.openings[k];
      for (let j = 0; j < zeroCells.length; j++) {
        if (revealed[zeroCells[j]]) {
          solved++;
          break;
        }
      }
    }
    for (let j = 0; j < bvMeta.isolatedCells.length; j++) {
      if (revealed[bvMeta.isolatedCells[j]]) solved++;
    }
    const progress = solved / bvMeta.total3BV;
    return {
      solved3BV: solved,
      total3BV: bvMeta.total3BV,
      progress,
      completionPct: progress * 100,
    };
  }

  /**
   * Classic STNB formula (Minesweeper.online / Saolei scale):
   *   STNB = C * total3BV / (estTime ^ 1.7)
   * On wins, estTime === timeSec. On losses, estTime = timeSec / (solved3BV / total3BV).
   */
  function computeSTNB(diffKey, rows, cols, totalMines, total3BV, solved3BV, timeSec) {
    if (solved3BV <= 0 || total3BV <= 0 || timeSec <= 0) return 0;
    let C = DIFF_META[diffKey] ? DIFF_META[diffKey].stnbConst : 0;
    if (!C) {
      const area = Math.max(1, rows * cols);
      const density = totalMines / area;
      const expDensity = 99 / 480;
      C = 435.001 * Math.pow(area / 480, 0.85) * Math.max(0.25, density / expDensity);
    }
    const progress = solved3BV / total3BV;
    const estTime = Math.max(0.001, timeSec / progress);
    const val = (C * total3BV) / Math.pow(estTime, 1.7);
    return Number.isFinite(val) ? val : 0;
  }

  function evaluateSkillTier(expertSummary, fallbackSummary) {
    if (expertSummary && expertSummary.bestTime !== null) {
      const t = expertSummary.bestTime;
      let idx = 0;
      if (t < 40) idx = 5;
      else if (t < 60) idx = 4;
      else if (t < 90) idx = 3;
      else if (t < 120) idx = 2;
      else if (t <= 180) idx = 1;
      else idx = 0;
      return {
        tierIndex: idx,
        tier: SKILL_TIERS[idx],
        basis: 'expert_pb_time',
        basisText: `依据标准高级 PB 用时 ${t.toFixed(3)}s 精确评定`,
      };
    }

    const bvpsRef =
      (expertSummary && expertSummary.bestBvps !== null ? expertSummary.bestBvps : null) ??
      (expertSummary && expertSummary.avgBvps20 !== null ? expertSummary.avgBvps20 : null) ??
      (fallbackSummary && fallbackSummary.bestBvps !== null ? fallbackSummary.bestBvps : null) ??
      (fallbackSummary && fallbackSummary.avgBvps20 !== null ? fallbackSummary.avgBvps20 : null);

    if (bvpsRef !== null && bvpsRef > 0) {
      let idx = 0;
      if (bvpsRef > 3.8) idx = 5;
      else if (bvpsRef >= 2.6) idx = 4;
      else if (bvpsRef >= 1.8) idx = 3;
      else if (bvpsRef >= 1.2) idx = 2;
      else if (bvpsRef >= 0.8) idx = 1;
      else idx = 0;
      return {
        tierIndex: idx,
        tier: SKILL_TIERS[idx],
        basis: 'bvps_estimate',
        basisText: `暂无高级通关纪录，当前按 3BV/s (${bvpsRef.toFixed(2)}) 预估段位`,
      };
    }

    return {
      tierIndex: -1,
      tier: null,
      basis: 'none',
      basisText: '完成一局标准难度即可自动评估实力段位',
    };
  }

  function createEmptyBucket() {
    return {
      totalGames: 0,
      wins: 0,
      currentStreak: 0,
      maxStreak: 0,
      bestTime: null,
      bestBvps: null,
      bestStnb: null,
      bestEff: null,
      history: [],
    };
  }

  function createEmptyStore() {
    return {
      version: 1,
      beginner: createEmptyBucket(),
      intermediate: createEmptyBucket(),
      expert: createEmptyBucket(),
    };
  }

  class StatsManager {
    constructor(storage) {
      this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      this.store = this._loadStore();
      this.session = this._newSession(9, 9, 10);
    }

    _newSession(rows, cols, totalMines) {
      return {
        rows,
        cols,
        totalMines,
        diffKey: classifyDifficulty(rows, cols, totalMines),
        lcl: 0,
        rcl: 0,
        dcl: 0,
        bvMeta: null,
        finalized: false,
      };
    }

    _loadStore() {
      const empty = createEmptyStore();
      if (!this.storage) return empty;
      try {
        const raw = this.storage.getItem(STORAGE_KEY);
        if (!raw) return empty;
        const parsed = JSON.parse(raw);
        for (const k of STANDARD_DIFFS) {
          if (parsed && parsed[k] && typeof parsed[k] === 'object') {
            empty[k] = Object.assign(createEmptyBucket(), parsed[k]);
            if (!Array.isArray(empty[k].history)) empty[k].history = [];
          }
        }
      } catch (_) {}
      return empty;
    }

    _saveStore() {
      if (!this.storage) return;
      try {
        this.storage.setItem(STORAGE_KEY, JSON.stringify(this.store));
      } catch (_) {}
    }

    startSession(rows, cols, totalMines) {
      this.session = this._newSession(rows, cols, totalMines);
    }

    onBoardGenerated(mines, numbers, rows, cols) {
      this.session.rows = rows;
      this.session.cols = cols;
      this.session.bvMeta = computeBoard3BV(mines, numbers, rows, cols);
      return this.session.bvMeta;
    }

    recordClick(type) {
      if (this.session.finalized) return;
      if (type === 'lcl') this.session.lcl++;
      else if (type === 'rcl') this.session.rcl++;
      else if (type === 'dcl') this.session.dcl++;
    }

    getLiveSnapshot(revealed, elapsedMs) {
      const cl = this.session.lcl + this.session.rcl + this.session.dcl;
      const timeSec = Math.max(0.001, (elapsedMs || 0) / 1000);
      const bvInfo = this.session.bvMeta
        ? computeSolved3BV(revealed, this.session.bvMeta)
        : { solved3BV: 0, total3BV: 0, progress: 0, completionPct: 0 };
      return {
        ...bvInfo,
        lcl: this.session.lcl,
        rcl: this.session.rcl,
        dcl: this.session.dcl,
        cl,
        bvps: elapsedMs > 0 ? bvInfo.solved3BV / timeSec : 0,
        cps: elapsedMs > 0 ? cl / timeSec : 0,
        efficiency: cl > 0 ? (bvInfo.solved3BV / cl) * 100 : 0,
      };
    }

    finalizeGame({ won, elapsedMs, mines, numbers, revealed, rows, cols, totalMines }) {
      if (this.session.finalized) return null;
      this.session.finalized = true;

      if (!this.session.bvMeta) {
        this.session.bvMeta = computeBoard3BV(mines, numbers, rows, cols);
      }

      const diffKey = classifyDifficulty(rows, cols, totalMines);
      const timeSec = Math.max(0.001, Number(((elapsedMs || 0) / 1000).toFixed(3)));
      const bvInfo = computeSolved3BV(revealed, this.session.bvMeta);
      const solved3BV = won ? bvInfo.total3BV : bvInfo.solved3BV;
      const total3BV = bvInfo.total3BV;
      const progress = total3BV > 0 ? solved3BV / total3BV : 0;
      const completionPct = won ? 100 : Number((progress * 100).toFixed(1));
      const estTimeSec = won
        ? timeSec
        : (progress > 0 ? Number((timeSec / progress).toFixed(3)) : null);

      const lcl = this.session.lcl;
      const rcl = this.session.rcl;
      const dcl = this.session.dcl;
      const cl = Math.max(1, lcl + rcl + dcl);

      const bvps = Number((solved3BV / timeSec).toFixed(2));
      const efficiency = Number(((solved3BV / cl) * 100).toFixed(1));
      const cps = Number((cl / timeSec).toFixed(2));
      const stnb = Number(computeSTNB(diffKey, rows, cols, totalMines, total3BV, solved3BV, timeSec).toFixed(2));

      const record = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        diffKey,
        rows,
        cols,
        totalMines,
        won: Boolean(won),
        timeSec,
        estTimeSec,
        total3BV,
        solved3BV,
        completionPct,
        bvps,
        lcl,
        rcl,
        dcl,
        cl,
        efficiency,
        cps,
        stnb,
      };

      const pbFlags = { time: false, bvps: false, stnb: false };

      if (STANDARD_DIFFS.includes(diffKey)) {
        const bucket = this.store[diffKey];
        bucket.totalGames += 1;
        if (won) {
          bucket.wins += 1;
          bucket.currentStreak += 1;
          if (bucket.currentStreak > bucket.maxStreak) bucket.maxStreak = bucket.currentStreak;

          if (bucket.bestTime === null || timeSec < bucket.bestTime) {
            bucket.bestTime = timeSec;
            pbFlags.time = true;
          }
          if (bucket.bestBvps === null || bvps > bucket.bestBvps) {
            bucket.bestBvps = bvps;
            pbFlags.bvps = true;
          }
          if (bucket.bestStnb === null || stnb > bucket.bestStnb) {
            bucket.bestStnb = stnb;
            pbFlags.stnb = true;
          }
          if (bucket.bestEff === null || efficiency > bucket.bestEff) {
            bucket.bestEff = efficiency;
          }
        } else {
          bucket.currentStreak = 0;
        }

        bucket.history.push(record);
        if (bucket.history.length > MAX_HISTORY_PER_DIFF) {
          bucket.history.splice(0, bucket.history.length - MAX_HISTORY_PER_DIFF);
        }
        this._saveStore();
      }

      return {
        record,
        pbFlags,
        summary: STANDARD_DIFFS.includes(diffKey) ? this.getSummary(diffKey) : null,
      };
    }

    getSummary(diffKey) {
      const key = STANDARD_DIFFS.includes(diffKey) ? diffKey : 'expert';
      const bucket = this.store[key] || createEmptyBucket();
      const history = bucket.history || [];
      const last20 = history.slice(-20);
      const valid20 = last20.filter((g) => g.solved3BV > 0);
      const avgBvps20 = valid20.length > 0
        ? Number((valid20.reduce((s, g) => s + g.bvps, 0) / valid20.length).toFixed(2))
        : null;
      const avgEff20 = valid20.length > 0
        ? Number((valid20.reduce((s, g) => s + g.efficiency, 0) / valid20.length).toFixed(1))
        : null;
      const winRate = bucket.totalGames > 0
        ? Number(((bucket.wins / bucket.totalGames) * 100).toFixed(1))
        : 0;

      return {
        diffKey: key,
        meta: DIFF_META[key],
        totalGames: bucket.totalGames,
        wins: bucket.wins,
        losses: Math.max(0, bucket.totalGames - bucket.wins),
        winRate,
        currentStreak: bucket.currentStreak,
        maxStreak: bucket.maxStreak,
        bestTime: bucket.bestTime,
        bestBvps: bucket.bestBvps,
        bestStnb: bucket.bestStnb,
        bestEff: bucket.bestEff,
        avgBvps20,
        avgEff20,
        recentGames: history.slice(-30),
      };
    }

    clearDifficulty(diffKey) {
      if (!STANDARD_DIFFS.includes(diffKey)) return;
      this.store[diffKey] = createEmptyBucket();
      this._saveStore();
    }

    clearAll() {
      this.store = createEmptyStore();
      this._saveStore();
    }
  }

  const api = {
    STORAGE_KEY,
    DIFF_META,
    METRIC_GLOSSARY,
    SKILL_TIERS,
    classifyDifficulty,
    computeBoard3BV,
    computeSolved3BV,
    computeSTNB,
    evaluateSkillTier,
    StatsManager,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MinesweeperStats = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
