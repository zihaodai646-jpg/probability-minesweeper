import fs from 'node:fs';
import { solveMinesweeperProbabilities } from './solver.js';

const DIFFICULTIES = [
  { id: 'beginner', name: '初级', rows: 9, cols: 9, mines: 10 },
  { id: 'intermediate', name: '中级', rows: 16, cols: 16, mines: 40 },
  { id: 'expert', name: '高级', rows: 16, cols: 30, mines: 99 },
];

const CATEGORIES = [
  { id: 'opening', name: '不利开局' },
  { id: 'midring', name: '中圈训练' },
  { id: 'edge', name: '边值问题' },
  { id: 'corner', name: '角落残局' },
];

// Deterministic PRNG for reproducible high-quality bank
let seed = 20261224;
function rand() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 0x100000000;
}

function getNeighbors(idx, rows, cols) {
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
}

function createRandomBoard(rows, cols, totalMines, excludeSet) {
  const N = rows * cols;
  const pool = [];
  for (let i = 0; i < N; i++) {
    if (!excludeSet.has(i)) pool.push(i);
  }
  for (let i = 0; i < totalMines; i++) {
    const j = i + Math.floor(rand() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const mines = new Uint8Array(N);
  const mineList = [];
  for (let i = 0; i < totalMines; i++) {
    mines[pool[i]] = 1;
    mineList.push(pool[i]);
  }
  mineList.sort((a, b) => a - b);

  const numbers = new Int8Array(N);
  for (let i = 0; i < N; i++) {
    if (mines[i]) {
      numbers[i] = -1;
      continue;
    }
    let cnt = 0;
    for (const nb of getNeighbors(i, rows, cols)) cnt += mines[nb];
    numbers[i] = cnt;
  }

  return { rows, cols, totalMines, mines, mineList, numbers };
}

function revealWithFlood(board, revealed, idx) {
  if (board.mines[idx] || revealed[idx]) return false;
  const queue = [idx];
  revealed[idx] = true;
  while (queue.length > 0) {
    const cur = queue.shift();
    if (board.numbers[cur] === 0) {
      for (const nb of getNeighbors(cur, board.rows, board.cols)) {
        if (!revealed[nb] && !board.mines[nb]) {
          revealed[nb] = true;
          queue.push(nb);
        }
      }
    }
  }
  return true;
}

/**
 * Advances all 0% guaranteed safe cells until a genuine guess-required state is reached.
 */
function advanceUntilGuess(board, revealed, maxSteps = 40) {
  let res = null;
  for (let step = 0; step < maxSteps; step++) {
    res = solveMinesweeperProbabilities({
      rows: board.rows,
      cols: board.cols,
      totalMines: board.totalMines,
      revealed,
      numbers: board.numbers,
    }, { maxStatesPerComp: 35000 });

    if (!res.exact) return null;

    // Check if won
    let revCount = 0;
    for (let i = 0; i < revealed.length; i++) if (revealed[i]) revCount++;
    if (revCount >= board.rows * board.cols - board.totalMines) return null;

    if (res.safeCount === 0) {
      return res; // Genuine guess state!
    }

    // Reveal all 0% safe cells in outer 2 layers
    let openedAny = false;
    for (const [idx, info] of res.cells.entries()) {
      if (info.certainty === 'safe' && !revealed[idx]) {
        if (board.mines[idx]) return null; // Should never happen
        revealWithFlood(board, revealed, idx);
        openedAny = true;
      }
    }
    if (!openedAny) break;
  }
  return null;
}

function isCornerRegion(r, c, rows, cols) {
  const dr = Math.min(r, rows - 1 - r);
  const dc = Math.min(c, cols - 1 - c);
  return dr <= 2 && dc <= 2;
}

function isEdgeCell(r, c, rows, cols) {
  return r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
}

function evaluateCandidate(board, revealed, res, categoryId, diffId) {
  if (!res || !res.exact || res.safeCount !== 0) return null;

  const { rows, cols, totalMines } = board;
  const N = rows * cols;
  let revCount = 0;
  for (let i = 0; i < N; i++) if (revealed[i]) revCount++;
  const hiddenCount = N - revCount;

  // Collect uncertain cells (0% < p < 100%) in outer 2 layers & specifically Layer 1
  const uncertainAll = [];
  const uncertainL1 = [];
  let l1Min = Infinity, l1Max = -Infinity;
  let allMin = Infinity, allMax = -Infinity;

  for (const info of res.cells.values()) {
    if (info.certainty === 'uncertain') {
      uncertainAll.push(info);
      if (info.value < allMin) allMin = info.value;
      if (info.value > allMax) allMax = info.value;
      if (info.layer === 1) {
        uncertainL1.push(info);
        if (info.value < l1Min) l1Min = info.value;
        if (info.value > l1Max) l1Max = info.value;
      }
    }
  }

  // Requirement 1: Layer 1 cannot be completely solved -> must have >= 2 uncertain cells in Layer 1
  if (uncertainL1.length < 2) return null;
  if (uncertainAll.length < 3) return null;

  // Requirement 2 & 3: Distinct probabilities with CLEAR spread
  const distinctLabels = new Set(uncertainAll.map((c) => c.label));
  if (distinctLabels.size < 3 && categoryId !== 'opening') return null;
  if (distinctLabels.size < 2) return null;

  const spreadAll = allMax - allMin;
  const spreadL1 = l1Max - l1Min;

  // Require strong spread across outer-2-layer candidates (>= 16% spread, or >= 12% for opening)
  const minSpread = categoryId === 'opening' ? 12 : 16;
  if (spreadAll < minSpread) return null;

  // Also ensure the best cells aren't trivially almost all cells (meaningful choice!)
  const bestCount = res.minRiskCells.size;
  const bestRatio = bestCount / uncertainAll.length;
  if (bestRatio > 0.72) return null;

  // Ensure second-best probability is clearly distinct from best (>= 3.5% gap if possible, or high median gap)
  const sortedVals = uncertainAll.map((c) => c.value).sort((a, b) => a - b);
  const medianVal = sortedVals[Math.floor(sortedVals.length / 2)];
  const secondDistinct = sortedVals.find((v) => v > allMin + 0.05);
  if (secondDistinct === undefined) return null;
  const gapToNext = secondDistinct - allMin;
  if (gapToNext < 2.5 && medianVal - allMin < 6) return null;

  // Category-specific geometric & gameplay validation
  const l1Coords = uncertainL1.map((c) => ({ r: c.r, c: c.c }));
  const edgeUncertainCount = l1Coords.filter((p) => isEdgeCell(p.r, p.c, rows, cols)).length;
  const cornerUncertainCount = l1Coords.filter((p) => isCornerRegion(p.r, p.c, rows, cols)).length;
  const margin = diffId === 'beginner' ? 1 : 2;
  const interiorUncertainCount = l1Coords.filter(
    (p) => p.r >= margin && p.r <= rows - 1 - margin && p.c >= margin && p.c <= cols - 1 - margin
  ).length;

  // Remaining unrevealed non-mine cells (for endgame feel)
  const remSafe = hiddenCount - totalMines;
  if (remSafe <= 1) return null;

  if (categoryId === 'opening') {
    // Realistic natural openings: beginner 3~18 cells, intermediate 8~36 cells, expert 16~75 cells
    const minRev = diffId === 'beginner' ? 3 : diffId === 'intermediate' ? 8 : 16;
    const maxRev = diffId === 'beginner' ? 18 : diffId === 'intermediate' ? 36 : 75;
    if (revCount < minRev || revCount > maxRev) return null;
    if (spreadL1 < 10 && spreadAll < 15) return null;
  } else if (categoryId === 'midring') {
    // Substantial mid-board revealed island/ring, uncertain frontier primarily in interior
    const minRev = diffId === 'beginner' ? 8 : diffId === 'intermediate' ? 35 : 65;
    if (revCount < minRev) return null;
    if (interiorUncertainCount < Math.max(3, Math.ceil(uncertainL1.length * 0.55))) return null;
    if (spreadL1 < 12) return null;
  } else if (categoryId === 'edge') {
    // Uncertain frontier sits along a board edge (away from corners)
    const minRev = diffId === 'beginner' ? 10 : diffId === 'intermediate' ? 24 : 45;
    if (revCount < minRev) return null;
    if (edgeUncertainCount < 2) return null;
    if (cornerUncertainCount > Math.floor(uncertainL1.length * 0.35)) return null;
    if (spreadL1 < 12) return null;
  } else if (categoryId === 'corner') {
    // Focus on corner endgame (uncertain frontier concentrated in corner region)
    const minRev = diffId === 'beginner' ? 10 : diffId === 'intermediate' ? 30 : 55;
    if (revCount < minRev) return null;
    if (cornerUncertainCount < Math.max(2, Math.ceil(uncertainL1.length * 0.5))) return null;
    if (spreadAll < 14) return null;
  }

  // Quality score: reward clear spread, moderate bestRatio, distinct probabilities, and interesting total-mine effects
  const score =
    spreadAll * 1.2 +
    spreadL1 * 1.0 +
    gapToNext * 1.8 +
    distinctLabels.size * 4 -
    bestRatio * 18;

  // Build concise tactical explanation hint tag
  const bestLayer = res.bestGuess.layer;
  let tacticHint = '';
  if (bestLayer === 2) {
    tacticHint = `外二层基础雷率（${res.outsideProb.label}）明显低于边界格（最低 ${l1Min.toFixed(2)}%），应果断跳出边界点外二层。`;
  } else if (res.outsideCount > 0 && res.outsideProb.value > allMin + 5) {
    tacticHint = `第 1 层局部弱约束格最低仅 ${res.bestGuess.fmt.label}，远优于外二层雷率（${res.outsideProb.label}），应留在边界破局。`;
  } else {
    tacticHint = `边界内部存在明显耦合差异（${l1Min.toFixed(2)}% ~ ${l1Max.toFixed(2)}%），结合重叠约束与余雷权重可锁定最优安全格。`;
  }

  return {
    score,
    spreadAll: Number(spreadAll.toFixed(2)),
    spreadL1: Number(spreadL1.toFixed(2)),
    minProb: Number(allMin.toFixed(2)),
    maxProb: Number(allMax.toFixed(2)),
    gapToNext: Number(gapToNext.toFixed(2)),
    distinctCount: distinctLabels.size,
    bestLayer,
    revCount,
    hiddenCount,
    l1Uncertain: uncertainL1.length,
    mineCertain: res.mineCount,
    tacticHint,
  };
}

function attemptGenerate(diff, categoryId) {
  const { rows, cols, mines: totalMines, id: diffId } = diff;
  const N = rows * cols;

  if (categoryId === 'opening') {
    // Realistic natural opening: guarantee a natural 0-opening (or corner/side/interior start)
    // and advance deterministic logic until the first real early-game probability stall!
    const style = rand();
    let startR, startC;
    if (style < 0.35) {
      // Near corner or edge opening (very common in real expert Minesweeper)
      startR = rand() < 0.5 ? Math.floor(rand() * 3) : rows - 1 - Math.floor(rand() * 3);
      startC = rand() < 0.5 ? Math.floor(rand() * 4) : cols - 1 - Math.floor(rand() * 4);
    } else {
      // Interior natural opening
      startR = 2 + Math.floor(rand() * Math.max(1, rows - 4));
      startC = 2 + Math.floor(rand() * Math.max(1, cols - 4));
    }
    const p0 = startR * cols + startC;
    const exclude = new Set([p0]);
    // Most real openings hit a 0-zone to open a playable pocket (especially on intermediate & expert)
    if (diffId !== 'beginner' || rand() < 0.75) {
      for (const nb of getNeighbors(p0, rows, cols)) exclude.add(nb);
    }
    const board = createRandomBoard(rows, cols, totalMines, exclude);
    const revealed = new Array(N).fill(false);
    revealWithFlood(board, revealed, p0);

    // On expert/intermediate, players often open a second pocket if the first opening is tiny
    let revSoFar = 0;
    for (let i = 0; i < N; i++) if (revealed[i]) revSoFar++;
    if (diffId === 'expert' && revSoFar < 14) {
      const r2 = 2 + Math.floor(rand() * (rows - 4));
      const c2 = 2 + Math.floor(rand() * (cols - 4));
      const p2 = r2 * cols + c2;
      if (!board.mines[p2] && !revealed[p2]) revealWithFlood(board, revealed, p2);
    }

    const res = advanceUntilGuess(board, revealed, 22);
    const ev = evaluateCandidate(board, revealed, res, categoryId, diffId);
    if (!ev) return null;
    return { board, revealed, ev };
  }

  if (categoryId === 'midring') {
    // Start in the center with a guaranteed 0-zone so a nice central island forms
    const cr = Math.floor(rows / 2) + Math.floor(rand() * 3) - 1;
    const cc = Math.floor(cols / 2) + Math.floor(rand() * 3) - 1;
    const center = cr * cols + cc;
    const exclude = new Set([center, ...getNeighbors(center, rows, cols)]);
    const board = createRandomBoard(rows, cols, totalMines, exclude);
    const revealed = new Array(N).fill(false);
    revealWithFlood(board, revealed, center);
    const res = advanceUntilGuess(board, revealed, 30);
    const ev = evaluateCandidate(board, revealed, res, categoryId, diffId);
    if (!ev) return null;
    return { board, revealed, ev };
  }

  if (categoryId === 'edge') {
    // Start along the middle of top or bottom edge (away from corners)
    const topOrBottom = rand() < 0.5 ? 0 : rows - 1;
    const cc = 3 + Math.floor(rand() * Math.max(1, cols - 6));
    const start = topOrBottom * cols + cc;
    const exclude = new Set([start, ...getNeighbors(start, rows, cols)]);
    const board = createRandomBoard(rows, cols, totalMines, exclude);
    const revealed = new Array(N).fill(false);
    revealWithFlood(board, revealed, start);
    const res = advanceUntilGuess(board, revealed, 30);
    const ev = evaluateCandidate(board, revealed, res, categoryId, diffId);
    if (!ev) return null;
    return { board, revealed, ev };
  }

  if (categoryId === 'corner') {
    // Create a true corner endgame: either open from slightly outside a corner pushing inward,
    // OR reveal a large safe region leaving the corner pocket as the active endgame!
    const useLateEndgame = rand() < 0.55;
    if (useLateEndgame) {
      // Pick top-left corner pocket (later UI can mirror to any of 4 corners)
      // Reveal a large safe area outside the top-left 4x4 pocket, then advance logic!
      const pocketR = diffId === 'beginner' ? 3 : 4;
      const pocketC = diffId === 'beginner' ? 3 : 4;
      const exclude = new Set();
      // Pick a safe seed right outside the corner pocket
      const seedR = pocketR;
      const seedC = pocketC;
      const seedIdx = seedR * cols + seedC;
      exclude.add(seedIdx);
      for (const nb of getNeighbors(seedIdx, rows, cols)) exclude.add(nb);

      const board = createRandomBoard(rows, cols, totalMines, exclude);
      const revealed = new Array(N).fill(false);
      // Reveal most safe cells outside the top-left pocket so remaining mines concentrate near the corner
      const cutR = diffId === 'beginner' ? 4 : diffId === 'intermediate' ? 5 : 6;
      const cutC = diffId === 'beginner' ? 4 : diffId === 'intermediate' ? 5 : 7;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (r >= cutR || c >= cutC) {
            const idx = r * cols + c;
            if (!board.mines[idx]) revealed[idx] = true;
          }
        }
      }
      const res = advanceUntilGuess(board, revealed, 30);
      const ev = evaluateCandidate(board, revealed, res, categoryId, diffId);
      if (!ev) return null;
      return { board, revealed, ev };
    } else {
      // Natural corner opening: start at (1,1) or (2,2) and advance until corner stall
      const r0 = 1 + Math.floor(rand() * 2);
      const c0 = 1 + Math.floor(rand() * 2);
      const start = r0 * cols + c0;
      const exclude = new Set([start, ...getNeighbors(start, rows, cols)]);
      const board = createRandomBoard(rows, cols, totalMines, exclude);
      const revealed = new Array(N).fill(false);
      revealWithFlood(board, revealed, start);
      const res = advanceUntilGuess(board, revealed, 25);
      const ev = evaluateCandidate(board, revealed, res, categoryId, diffId);
      if (!ev) return null;
      return { board, revealed, ev };
    }
  }

  return null;
}

function encodeBitmask(boolArrOrIndices, totalCells, isIndices = false) {
  const bytes = new Uint8Array(Math.ceil(totalCells / 8));
  if (isIndices) {
    for (const idx of boolArrOrIndices) {
      bytes[idx >> 3] |= 1 << (idx & 7);
    }
  } else {
    for (let i = 0; i < totalCells; i++) {
      if (boolArrOrIndices[i]) bytes[i >> 3] |= 1 << (i & 7);
    }
  }
  return Buffer.from(bytes).toString('base64');
}

const TARGET_PER_BUCKET = 5;
const bank = {};

for (const diff of DIFFICULTIES) {
  bank[diff.id] = {};
  const totalCells = diff.rows * diff.cols;
  for (const cat of CATEGORIES) {
    const candidates = [];
    const maxAttempts = diff.id === 'beginner' ? 4500 : diff.id === 'intermediate' ? 2200 : 1200;

    for (let attempt = 0; attempt < maxAttempts && candidates.length < TARGET_PER_BUCKET * 3; attempt++) {
      const hit = attemptGenerate(diff, cat.id);
      if (hit) {
        candidates.push(hit);
      }
    }

    // Sort by quality score and pick diverse top puzzles (preferring a mix of bestLayer=1 and bestLayer=2 if available)
    candidates.sort((a, b) => b.ev.score - a.ev.score);

    const chosen = [];
    const l2Cands = candidates.filter((c) => c.ev.bestLayer === 2);
    const l1Cands = candidates.filter((c) => c.ev.bestLayer === 1);

    // Try to include up to 2 bestLayer=2 puzzles if available for strategic variety
    for (const c of l2Cands.slice(0, 2)) chosen.push(c);
    for (const c of l1Cands) {
      if (chosen.length >= TARGET_PER_BUCKET) break;
      chosen.push(c);
    }
    for (const c of candidates) {
      if (chosen.length >= TARGET_PER_BUCKET) break;
      if (!chosen.includes(c)) chosen.push(c);
    }

    bank[diff.id][cat.id] = chosen.map((item, i) => ({
      id: `${diff.id}_${cat.id}_${i + 1}`,
      m: encodeBitmask(item.board.mineList, totalCells, true),
      r: encodeBitmask(item.revealed, totalCells, false),
      hint: item.ev.tacticHint,
      meta: {
        minP: item.ev.minProb,
        maxP: item.ev.maxProb,
        spread: item.ev.spreadAll,
        bestLayer: item.ev.bestLayer,
      },
    }));

    console.log(
      `[${diff.name} / ${cat.name}] generated ${chosen.length}/${TARGET_PER_BUCKET} puzzles` +
      (chosen.length > 0
        ? ` | spreads: ${chosen.map((c) => `${c.ev.minProb}%~${c.ev.maxProb}%(L${c.ev.bestLayer})`).join(', ')}`
        : ' | NONE!')
    );
  }
}

fs.writeFileSync(
  '/home/antigravity/minesweeper/puzzle_bank.json',
  JSON.stringify(bank)
);
const sizeKB = (fs.statSync('/home/antigravity/minesweeper/puzzle_bank.json').size / 1024).toFixed(1);
console.log(`\nSaved puzzle_bank.json (${sizeKB} KB)`);
