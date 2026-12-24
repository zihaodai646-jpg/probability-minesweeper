import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MS = require('./statsManager.js');

function computeNums(mines, rows, cols) {
  const nums = new Array(rows * cols).fill(0);
  for (let i = 0; i < rows * cols; i++) {
    if (mines[i]) { nums[i] = -1; continue; }
    const r = Math.floor(i / cols), c = i % cols;
    let cnt = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && mines[nr * cols + nc]) cnt++;
      }
    }
    nums[i] = cnt;
  }
  return nums;
}

function makeMockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

// Test 1: Canonical 3BV calculation (openings + isolated numbers)
{
  // 4x5 board:
  // M . . . .
  // . M . . .
  // . . M . .
  // M . . . M
  // Let's craft a clean 3x5 board with 2 openings and 1 isolated number:
  // Row 0: 0  1  M  1  0
  // Row 1: 0  2  M  2  0
  // Row 2: 0  2  M  2  0  (all zeros on left = 1 opening, all zeros on right = 1 opening; no isolated)
  const rows = 3, cols = 5;
  const mines = new Array(15).fill(false);
  mines[2] = mines[7] = mines[12] = true;
  const nums = computeNums(mines, rows, cols);
  const meta = MS.computeBoard3BV(mines, nums, rows, cols);
  assert.equal(meta.openingsCount, 2);
  assert.equal(meta.isolatedCount, 0);
  assert.equal(meta.total3BV, 2);

  // Now put mines on col 1 & col 3 of row 0..2 so center col 2 is completely isolated from any 0!
  // 3x5:
  // 0 1 M 2 M -> wait col 4 has no zero if mines at (0,3),(1,3),(2,3) -> (0,4),(1,4),(2,4) are numbers (2,3,2), NOT touching any 0!
  const mines2 = new Array(15).fill(false);
  mines2[3] = mines2[8] = mines2[13] = true; // col 3 all mines
  // col 0..1 are 0s (1 opening covering cols 0,1,2); col 4 cells (4,9,14) are isolated numbers (3 isolated)
  const nums2 = computeNums(mines2, rows, cols);
  const meta2 = MS.computeBoard3BV(mines2, nums2, rows, cols);
  assert.equal(meta2.openingsCount, 1);
  assert.equal(meta2.isolatedCount, 3);
  assert.equal(meta2.total3BV, 4);

  // Partial 3BV Done check: reveal opening (cell 0) + 1 isolated cell (cell 4) -> 2 / 4 = 50%
  const rev = new Array(15).fill(false);
  rev[0] = true; rev[4] = true;
  const solved = MS.computeSolved3BV(rev, meta2);
  assert.equal(solved.solved3BV, 2);
  assert.equal(solved.total3BV, 4);
  assert.equal(solved.completionPct, 50);
  console.log('✓ Test 1 (3BV & partial 3BV Done) passed');
}

// Test 2: STNB calibration on standard Expert (16x30, 99 mines, 3BV=135)
{
  const s60 = MS.computeSTNB('expert', 16, 30, 99, 135, 135, 60);
  const s40 = MS.computeSTNB('expert', 16, 30, 99, 135, 135, 40);
  const s180 = MS.computeSTNB('expert', 16, 30, 99, 135, 135, 180);
  assert.ok(s60 > 50 && s60 < 65, `Expected Sub-60 STNB ~55, got ${s60}`);
  assert.ok(s40 > 100 && s40 < 125, `Expected Sub-40 STNB ~111, got ${s40}`);
  assert.ok(s180 > 5 && s180 < 15, `Expected 180s STNB ~8.6, got ${s180}`);
  // Failed game at 50% progress in 30s -> Est Time = 60s -> same STNB as 60s full game
  const sFail = MS.computeSTNB('expert', 16, 30, 99, 135, 67.5, 30);
  assert.ok(Math.abs(sFail - s60) < 0.01);
  console.log(`✓ Test 2 (STNB calibration: 180s=${s180.toFixed(1)}, 60s=${s60.toFixed(1)}, 40s=${s40.toFixed(1)}) passed`);
}

// Test 3: Session recording, Efficiency > 100%, Est Time, PB flags, Streak & Persistence
{
  const storage = makeMockStorage();
  const mgr = new MS.StatsManager(storage);

  // Simulate an Expert 16x30 win with scattered mines (realistic high 3BV)
  const rows = 16, cols = 30, totalMines = 99;
  const mines = new Array(rows * cols).fill(false);
  let placed = 0;
  for (let i = 0; i < rows * cols && placed < totalMines; i += 4) {
    mines[i] = true;
    placed++;
  }
  const nums = computeNums(mines, rows, cols);
  const revAll = mines.map((m) => !m);

  mgr.startSession(rows, cols, totalMines);
  const bvMeta = mgr.onBoardGenerated(mines, nums, rows, cols);
  assert.ok(bvMeta.total3BV >= 20, `Expected high 3BV, got ${bvMeta.total3BV}`);
  // Fewer clicks than 3BV via chording -> efficiency > 100%
  for (let i = 0; i < Math.max(1, bvMeta.total3BV - 5); i++) mgr.recordClick('lcl');
  mgr.recordClick('rcl');
  mgr.recordClick('dcl');

  const res1 = mgr.finalizeGame({
    won: true,
    elapsedMs: 52345,
    mines,
    numbers: nums,
    revealed: revAll,
    rows,
    cols,
    totalMines,
  });

  assert.equal(res1.record.diffKey, 'expert');
  assert.equal(res1.record.timeSec, 52.345);
  assert.equal(res1.record.estTimeSec, 52.345);
  assert.equal(res1.record.completionPct, 100);
  assert.equal(res1.record.rcl, 1);
  assert.equal(res1.record.dcl, 1);
  assert.ok(res1.record.efficiency > 100, `Expected Eff > 100%, got ${res1.record.efficiency}`);
  assert.equal(res1.pbFlags.time, true);
  assert.equal(res1.pbFlags.bvps, true);
  assert.equal(res1.pbFlags.stnb, true);

  // Skill tier should now be Master (Sub-60: 40s - 60s)
  const expSum = mgr.getSummary('expert');
  assert.equal(expSum.wins, 1);
  assert.equal(expSum.currentStreak, 1);
  const tierEval = MS.evaluateSkillTier(expSum, expSum);
  assert.equal(tierEval.tier.id, 'master');

  // Simulate a failed game at partial 3BV -> resets streak, calculates Est Time
  mgr.startSession(rows, cols, totalMines);
  mgr.onBoardGenerated(mines, nums, rows, cols);
  mgr.recordClick('lcl');
  mgr.recordClick('lcl');
  const revPartial = new Array(rows * cols).fill(false);
  if (bvMeta.openings.length > 0) revPartial[bvMeta.openings[0][0]] = true;
  else if (bvMeta.isolatedCells.length > 0) revPartial[bvMeta.isolatedCells[0]] = true;

  const res2 = mgr.finalizeGame({
    won: false,
    elapsedMs: 10500,
    mines,
    numbers: nums,
    revealed: revPartial,
    rows,
    cols,
    totalMines,
  });
  assert.equal(res2.record.won, false);
  assert.ok(res2.record.solved3BV >= 1);
  assert.ok(res2.record.estTimeSec > res2.record.timeSec);
  assert.equal(mgr.getSummary('expert').currentStreak, 0);
  assert.equal(mgr.getSummary('expert').maxStreak, 1);
  assert.equal(mgr.getSummary('expert').winRate, 50);

  // Reload from storage to confirm persistence
  const mgr2 = new MS.StatsManager(storage);
  assert.equal(mgr2.getSummary('expert').totalGames, 2);
  assert.equal(mgr2.getSummary('expert').bestTime, 52.345);

  // Clear difficulty
  mgr2.clearDifficulty('expert');
  assert.equal(mgr2.getSummary('expert').totalGames, 0);
  assert.equal(mgr2.getSummary('expert').bestTime, null);

  console.log('✓ Test 3 (session metrics, Eff>100%, EstTime, PB, Streak, Tier & Persistence) passed');
}

console.log('All StatsManager tests passed!');
