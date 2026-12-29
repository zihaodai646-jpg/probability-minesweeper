import assert from 'node:assert/strict';
import {
  solveMinesweeperProbabilities,
  formatExactPercent,
  trySafeSwapOnSymmetricComponent,
  solveExactSmallEndgame,
  computeAIRecommendation,
} from './solver.js';

/**
 * Brute-force ground-truth solver for small boards (enumerates all valid mine subsets).
 */
function bruteForceSolve(board) {
  const { rows, cols, totalMines, revealed, numbers } = board;
  const N = rows * cols;
  const hidden = [];
  for (let i = 0; i < N; i++) {
    if (!revealed[i]) hidden.push(i);
  }

  const neighborsOf = (idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const res = [];
    for (let dr = -1; dr <= 1; dr++) {
      const nr = r + dr;
      if (nr < 0 || nr >= rows) continue;
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nc = c + dc;
        if (nc < 0 || nc >= cols) continue;
        res.push(nr * cols + nc);
      }
    }
    return res;
  };

  const checks = [];
  for (let i = 0; i < N; i++) {
    if (revealed[i]) {
      checks.push({ nbrs: neighborsOf(i), need: numbers[i] });
    }
  }

  let totalWays = 0n;
  const mineCounts = new Array(N).fill(0n);
  const isMine = new Uint8Array(N);

  const dfs = (hIdx, remMines) => {
    if (remMines === 0) {
      for (const ch of checks) {
        let cnt = 0;
        for (const nb of ch.nbrs) cnt += isMine[nb];
        if (cnt !== ch.need) return;
      }
      totalWays += 1n;
      for (const h of hidden) {
        if (isMine[h]) mineCounts[h] += 1n;
      }
      return;
    }
    if (hIdx >= hidden.length || hidden.length - hIdx < remMines) return;

    // Place mine
    isMine[hidden[hIdx]] = 1;
    dfs(hIdx + 1, remMines - 1);
    isMine[hidden[hIdx]] = 0;

    // Skip mine
    dfs(hIdx + 1, remMines);
  };

  dfs(0, totalMines);
  return { totalWays, mineCounts };
}

function makeBoardFromMines(rows, cols, mineIndices, revealedIndices) {
  const N = rows * cols;
  const mines = new Uint8Array(N);
  for (const m of mineIndices) mines[m] = 1;
  const revealed = new Array(N).fill(false);
  for (const r of revealedIndices) revealed[r] = true;
  const numbers = new Array(N).fill(0);

  for (let i = 0; i < N; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    let cnt = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
          cnt += mines[nr * cols + nc];
        }
      }
    }
    numbers[i] = cnt;
  }

  return { rows, cols, totalMines: mineIndices.length, revealed, numbers };
}

// 1. Test Case A: Total mine count forces Layer 2 to 0%
{
  // 1x4 board, 1 mine at index 1. Reveal index 0 (shows 1).
  // Layer 1: index 1 -> 100%
  // Layer 2: index 2 -> 0% (because totalMines=1 is already exhausted!)
  // Index 3 -> Layer 3 (should NOT be in cells map)
  const board = makeBoardFromMines(1, 4, [1], [0]);
  const res = solveMinesweeperProbabilities(board);
  assert.equal(res.exact, true);
  assert.equal(res.cells.size, 2);
  assert.equal(res.cells.get(1).label, '100%');
  assert.equal(res.cells.get(1).layer, 1);
  assert.equal(res.cells.get(2).label, '0%');
  assert.equal(res.cells.get(2).layer, 2);
  assert.equal(res.cells.has(3), false);
  console.log('✓ Test Case A (exhausted mine count -> Layer 2 is 0%) passed');
}

// 2. Test Case B: High total mine count forces Layer 2 to 100%
{
  // 1x4 board, 3 mines at [1, 2, 3]. Reveal index 0 (shows 1).
  // Index 1 is 100%, remaining outside cells [2, 3] must hold 2 mines -> index 2 is 100%!
  const board = makeBoardFromMines(1, 4, [1, 2, 3], [0]);
  const res = solveMinesweeperProbabilities(board);
  assert.equal(res.exact, true);
  assert.equal(res.cells.get(1).label, '100%');
  assert.equal(res.cells.get(2).label, '100%');
  console.log('✓ Test Case B (high mine count -> Layer 2 is 100%) passed');
}

// 3. Test Case C: Total mine count biases ambiguous frontier probabilities (90.91% vs 9.09%)
{
  // Build a board where frontier has 2 solutions:
  //   Sol1 (1 mine): A=1, B=0, C=0
  //   Sol2 (2 mines): A=0, B=1, C=1
  // Row 0: [rev 1, rev 1, rev 0, hidden...]
  // Actually simpler: 2 rows x 7 cols (14 cells), reveal (0,0)=1 and (0,2)=1, (0,1)=1?
  // Let's construct explicitly:
  // Row 0: [rev(0,0)=1, rev(0,1)=1, rev(0,2)=1] -> wait:
  // (0,0) neighbors: (1,0), (1,1). Need=1 => x0 + x1 = 1
  // (0,2) neighbors: (1,1), (1,2). Need=1 => x1 + x2 = 1
  // Solutions to (x0+x1=1, x1+x2=1):
  //   x1=1, x0=0, x2=0 (1 mine!)
  //   x1=0, x0=1, x2=1 (2 mines!)
  // Now add 10 outside hidden cells by making board 2 rows x 8 cols (16 cells),
  // reveal (0,0), (0,2), AND to isolate (1,0..2) from (0,3..7), let's make 3x6 board:
  // Wait: if we just reveal (0,0)=1 and (0,2)=1 and also reveal (0,1)=1? No, (0,1) sees x0,x1,x2, so if (0,1) is NOT revealed, (0,1) is hidden!
  // Let's make 2x7 board where (0,1) IS revealed? Wait if (0,1) is hidden, (0,0) sees (0,1),(1,0),(1,1).
  // Even easier: 1x15 board!
  // Indices: 0(hidden x0), 1(rev=1), 2(hidden x1), 3(rev=1), 4(hidden x2), 5..14(10 outside cells, with 5 being Layer 2)!
  // Let's verify:
  //   rev 1 sees {0, 2}: x0 + x1 = 1
  //   rev 3 sees {2, 4}: x1 + x2 = 1
  //   Layer 1 = {0, 2, 4} (3 cells), outside = {5..14} (10 cells), Layer 2 = {5}.
  //   Total mines = 2 (true mines at [2, 10]).
  //   When frontier uses 1 mine (x1=1, x0=0, x2=0): outside has C(10, 1) = 10 ways.
  //   When frontier uses 2 mines (x1=0, x0=1, x2=1): outside has C(10, 0) = 1 way.
  //   Total = 11 ways!
  //   P(x1=1) = 10/11 = 90.91%, P(x0=1) = P(x2=1) = 1/11 = 9.09%, P(cell 5) = 1/11 = 9.09%!
  const board = makeBoardFromMines(1, 15, [2, 10], [1, 3]);
  const res = solveMinesweeperProbabilities(board);
  assert.equal(res.exact, true);
  assert.equal(res.totalConfigurations, 11n);
  assert.equal(res.cells.get(2).label, '90.91%');
  assert.equal(res.cells.get(0).label, '9.09%');
  assert.equal(res.cells.get(4).label, '9.09%');
  assert.equal(res.cells.get(5).label, '9.09%');
  assert.equal(res.cells.get(5).layer, 2);

  // Now change totalMines = 1 (true mine at [2]):
  // Frontier CANNOT use 2 mines -> x1=100%, x0=0%, x2=0%, cell 5=0%!
  const board1 = makeBoardFromMines(1, 15, [2], [1, 3]);
  const res1 = solveMinesweeperProbabilities(board1);
  assert.equal(res1.exact, true);
  assert.equal(res1.cells.get(2).label, '100%');
  assert.equal(res1.cells.get(0).label, '0%');
  assert.equal(res1.cells.get(4).label, '0%');
  assert.equal(res1.cells.get(5).label, '0%');
  console.log('✓ Test Case C (total mine count weighting 90.91%/9.09% & M=1 deduction) passed');
}

// 4. Test Case D: Extreme percentage formatting (<0.01% vs 0%, >99.99% vs 100%)
{
  assert.equal(formatExactPercent(0n, 100000n).label, '0%');
  assert.equal(formatExactPercent(1n, 100000n).label, '<0.01%');
  assert.equal(formatExactPercent(99999n, 100000n).label, '>99.99%');
  assert.equal(formatExactPercent(100000n, 100000n).label, '100%');
  assert.equal(formatExactPercent(1n, 3n).label, '33.33%');
  assert.equal(formatExactPercent(2n, 3n).label, '66.67%');
  console.log('✓ Test Case D (exact percentage rounding & extreme guards) passed');
}

// 5. Randomized Fuzz Testing against Brute-Force Ground Truth (200 random boards!)
{
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  let totalCheckedCells = 0;
  for (let trial = 0; trial < 200; trial++) {
    const rows = 3 + Math.floor(rand() * 3); // 3..5
    const cols = 3 + Math.floor(rand() * 3); // 3..5
    const N = rows * cols;
    // Keep hidden cells <= 17 so brute-force finishes fast
    const revealTarget = Math.max(1, N - 14 + Math.floor(rand() * 8));
    const maxMines = Math.max(1, N - revealTarget);
    const totalMines = 1 + Math.floor(rand() * Math.min(maxMines, Math.ceil(N * 0.45)));

    // Pick mines randomly
    const perm = Array.from({ length: N }, (_, i) => i);
    for (let i = N - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    const mineIndices = perm.slice(0, totalMines);
    const safeIndices = perm.slice(totalMines);
    const revealedIndices = safeIndices.slice(0, Math.min(revealTarget, safeIndices.length));

    const board = makeBoardFromMines(rows, cols, mineIndices, revealedIndices);
    const solverRes = solveMinesweeperProbabilities(board);
    const bfRes = bruteForceSolve(board);

    assert.equal(solverRes.exact, true, `Trial ${trial}: expected exact solution`);
    assert.equal(
      solverRes.totalConfigurations,
      bfRes.totalWays,
      `Trial ${trial}: totalWays mismatch (${solverRes.totalConfigurations} vs ${bfRes.totalWays})`
    );

    for (const [idx, cellInfo] of solverRes.cells.entries()) {
      const lhs = cellInfo.num * bfRes.totalWays;
      const rhs = bfRes.mineCounts[idx] * cellInfo.den;
      assert.equal(
        lhs,
        rhs,
        `Trial ${trial}, cell ${idx} (layer ${cellInfo.layer}): exact fraction mismatch (${cellInfo.num}/${cellInfo.den} vs ${bfRes.mineCounts[idx]}/${bfRes.totalWays})`
      );
      totalCheckedCells++;
    }
  }
  console.log(`✓ Fuzz test passed: 200 random boards (${totalCheckedCells} cell probabilities matched brute-force exact BigInt!)`);
}

// 6. Performance benchmark on realistic 16x30 Expert board (99 mines)
{
  const rows = 16;
  const cols = 30;
  const N = rows * cols;
  const totalMines = 99;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  let maxMs = 0;
  let exactCount = 0;
  for (let b = 0; b < 20; b++) {
    const perm = Array.from({ length: N }, (_, i) => i);
    for (let i = N - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    const mines = perm.slice(0, totalMines);
    const mineSet = new Set(mines);
    // Flood-fill reveal from a 0-cell or several safe cells to create a realistic mid-game frontier
    const revealed = [];
    const startR = 4 + Math.floor(rand() * 8);
    const startC = 6 + Math.floor(rand() * 18);
    for (let r = Math.max(0, startR - 4); r <= Math.min(rows - 1, startR + 4); r++) {
      for (let c = Math.max(0, startC - 6); c <= Math.min(cols - 1, startC + 6); c++) {
        const idx = r * cols + c;
        if (!mineSet.has(idx)) revealed.push(idx);
      }
    }
    const board = makeBoardFromMines(rows, cols, mines, revealed);
    const t0 = performance.now();
    const res = solveMinesweeperProbabilities(board);
    const dt = performance.now() - t0;
    if (dt > maxMs) maxMs = dt;
    if (res.exact) exactCount++;
  }
  console.log(`✓ Benchmark (20x Expert 16x30/99): ${exactCount}/20 exact, max solve time = ${maxMs.toFixed(2)} ms`);
}

// 7. Symmetric Equal-Probability Connected Component Safe-Swap Tests
{
  function verifyBoardConsistency(board, origRevealedNums) {
    const { rows, cols, mines, numbers, revealed, totalMines } = board;
    let mCnt = 0;
    for (let i = 0; i < mines.length; i++) if (mines[i]) mCnt++;
    assert.equal(mCnt, totalMines, 'Total mine count must stay identical');
    for (let i = 0; i < revealed.length; i++) {
      if (!revealed[i]) continue;
      assert.equal(mines[i], false, 'Revealed cell cannot become a mine');
      const r = Math.floor(i / cols), c = i % cols;
      let cnt = 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && mines[nr * cols + nc]) cnt++;
      }
      assert.equal(cnt, origRevealedNums[i], `Revealed cell ${i} clue must remain ${origRevealedNums[i]}`);
    }
  }

  // 7a: Classic 2-cell 50/50 corner tie
  {
    // 2x3 board, mines at [0], hidden [0, 1], revealed [2, 3, 4, 5]
    // Revealed (1,0)=1 sees {0,1}; (1,1)=1 sees {0,1}; (0,2)=0? Wait if mine at 0, (0,2) sees 1 (0 mines) -> 0.
    // Let's make 2x2 board: hidden {0, 1}, revealed {2, 3}, mine at 0 -> both 2 and 3 show 1 -> exact 50/50 on {0, 1}!
    const b = makeBoardFromMines(2, 2, [0], [2, 3]);
    b.mines = [true, false, false, false];
    const origNums = b.numbers.slice();
    const res = solveMinesweeperProbabilities(b);
    assert.equal(res.cells.get(0).label, '50.00%');
    assert.equal(res.cells.get(1).label, '50.00%');

    // Click cell 0 (which is originally a mine!) -> must safely swap to cell 1!
    const swap = trySafeSwapOnSymmetricComponent(b, res, 0);
    assert.equal(swap.triggered, true);
    assert.equal(swap.swapped, true);
    assert.equal(swap.optionCount, 2);
    assert.equal(b.mines[0], false);
    assert.equal(b.mines[1], true);
    verifyBoardConsistency(b, origNums);
  }

  // 7b: Classic 2x2 four-cell diagonal 50/50 inside a 4x4 board
  {
    // 4x4 board, hidden center 2x2 = {5, 6, 9, 10}, mines at {5, 10} (diagonal!)
    // All 12 outer cells revealed!
    // Check clues: corners (0,0)=1 sees {5}, wait if (0,0) sees {5} then (0,0) breaks symmetry!
    // For true 2x2 50/50, put hidden 2x2 at bottom-right {10,11,14,15} of 4x4? Wait: (1,1) sees {10} -> breaks symmetry.
    // Classic true 2x2 50/50: 3x3 board with center revealed = 2, wait no: 2x4 board where hidden = {1,2,5,6}, mines={1,6}, revealed={0,3,4,7}:
    // 0 sees {1,5}=1; 4 sees {1,5}=1; 3 sees {2,6}=1; 7 sees {2,6}=1!
    // Both diagonals {1,6} and {2,5} satisfy ALL 4 revealed clues -> exact 50/50 on all 4 cells!
    const b = makeBoardFromMines(2, 4, [1, 6], [0, 3, 4, 7]);
    b.mines = [false, true, false, false, false, false, true, false];
    const origNums = b.numbers.slice();
    const res = solveMinesweeperProbabilities(b);
    for (const idx of [1, 2, 5, 6]) assert.equal(res.cells.get(idx).label, '50.00%');

    const swap = trySafeSwapOnSymmetricComponent(b, res, 1);
    assert.equal(swap.triggered, true);
    assert.equal(swap.swapped, true);
    assert.equal(b.mines[1], false);
    assert.equal(b.mines[5], true);
    assert.equal(b.mines[2] !== b.mines[6], true);
    verifyBoardConsistency(b, origNums);
  }

  // 7c: Mixed component (100% mine + 50/50 pair) -> clicking 100% mine must NOT swap, clicking 50/50 MUST swap
  {
    // 2x3 board: hidden {0, 1, 2}, revealed {3, 4, 5}, mines at {0, 2}
    // Let's check clues:
    // 3=(1,0) sees {0,1} -> 1
    // 4=(1,1) sees {0,1,2} -> 2
    // 5=(1,2) sees {1,2} -> 1
    // Wait: {0,1}=1 and {0,1,2}=2 => cell 2 = 100% mine! Then {1,2}=1 => cell 1 = 0% safe! Not 50/50.
    // Instead: mines at {0, 1}, hidden {0, 1, 2}, revealed {3, 4, 5} with 3=(1,0) sees {0,1}=2 (both 100%).
    // How to get 100% mine + 50/50 pair in same connected block?
    // 3x3 board: hidden {0, 1, 3}, revealed {2, 4, 5, 6, 7, 8}, mines at {0, 3}:
    // Wait: 6=(2,0) sees {3} -> forces 3=100%! Then 4=(1,1) sees {0,1,3}=2 -> {0,1}=1! 2=(0,2) sees {1} -> breaks symmetry.
    // Put 2x4 board: hidden {0, 1, 2}, revealed {3, 4, 5, 6, 7}, mines at {0, 1} -> wait:
    // If revealed = {4, 5, 6, 7} and hidden = {0, 1, 2, 3}, with mines at {0, 2}:
    // 4=(1,0) sees {0,1}=1; 5=(1,1) sees {0,1,2}=2 => cell 2=100%!
    // 6=(1,2) sees {1,2,3}=1 => cell 1=0% safe!
    // Simpler: hidden {0(mine 100%), 1(50%), 2(50%)} with 1x5 board?
    // 2x3 board, hidden {0, 3, 2}? No, 2x3 board where (0,0)=0, (1,0)=3(hidden), (0,1)=1(hidden), (1,1)=4(hidden):
    // Even simpler: 3x3 board, revealed {0, 1, 2, 3, 4, 5} (top 2 rows), hidden {6, 7, 8} (bottom row), mines at {6, 7}:
    // 3=(1,0) sees {6,7}=2 -> {6,7}=100%! Not 50/50.
    // Reveal {0, 1, 2, 4, 5, 6} -> hidden {3, 7, 8}, mines at {3, 7}:
    // 0=(0,0) sees {3}=1 -> cell 3 is 100% mine!
    // 4=(1,1) sees {3, 7, 8}=2 -> {7, 8}=1 (50/50)!
    // 5=(1,2) sees {7, 8}=1 -> {7, 8}=1 (50/50)!
    // 6=(2,0) sees {3, 7}=2? Wait 6 sees 3 and 7 -> breaks symmetry! Keep 6 hidden? No, reveal {0, 1, 2, 4, 5}, hide {3, 6, 7, 8}?
    // Put cell 3 at top-left (0,0), hidden {0, 2, 5} not connected. Put hidden {0(100%), 1(50%), 4(50%)}!
    // 3x3: hidden {0, 1, 4}, revealed {2, 3, 5, 6, 7, 8}:
    // 3=(1,0) sees {0, 1, 4}=2; 6=(2,0) sees {4} -> breaks symmetry.
    // Easy! 1x5 board: [0(rev=1), 1(hidden 100%), 2(hidden 50%), 3(hidden 50%), 4(rev=1)]?
    // 0 sees {1}=1 -> cell 1 = 100% mine!
    // 4 sees {3}=1 -> cell 3 = 100%!
    // 2x4 board: Row 0 = [rev(0)=1, hid(1), hid(2), hid(3)], Row 1 = [rev(4)=1, rev(5)=2, rev(6)=2, rev(7)=1] with mines at {1, 2}:
    // Wait: 0 sees {1}=1 -> cell 1 = 100%!
    // 4 sees {1}=1 (satisfied!)
    // 5 sees {1, 2}=2 -> cell 2 = 100%! (5 sees 1 and 2!)
    // Make row 1: 4 sees {1}=1; 5 NOT adjacent to 2? Impossible.
    // Use 3x3 with mines at {0, 2}: hidden {0(100%), 1(50%), 2(50%)}? No, just make {0, 3, 4} hidden where:
    // 3x3 board: revealed {1, 2, 5, 6, 7, 8}, hidden {0, 3, 4}?
    // 1=(0,1) sees {0,3,4}; 2=(0,2) sees {4};
    // Oh!! Total mine count creates 100% + 50/50 effortlessly!
    // 1x4 board: [0(rev=1), 1(hid 100%), 2(hid 50%), 3(hid 50%)], totalMines = 2, mines at {1, 2}!
    // Check: 0 sees {1}=1 => cell 1 is 100% mine! Remaining 1 mine in {2, 3} => cells 2 & 3 are EXACT 50/50!
    // And {1, 2, 3} is a single connected hidden component of size 3!
    const b = makeBoardFromMines(1, 4, [1, 2], [0]);
    b.mines = [false, true, true, false];
    const origNums = b.numbers.slice();
    const res = solveMinesweeperProbabilities(b);
    assert.equal(res.cells.get(1).label, '100%');
    assert.equal(res.cells.get(2).label, '50.00%');
    assert.equal(res.outsideProb.label, '50.00%');

    // Clicking 100% mine (cell 1) MUST NOT trigger safe-swap!
    assert.equal(trySafeSwapOnSymmetricComponent(b, res, 1).triggered, false);

    // Clicking 50/50 cell 2 (currently a mine) MUST safely swap mine to cell 3!
    const swap = trySafeSwapOnSymmetricComponent(b, res, 2);
    assert.equal(swap.triggered, true);
    assert.equal(swap.swapped, true);
    assert.equal(b.mines[1], true);
    assert.equal(b.mines[2], false);
    assert.equal(b.mines[3], true);
    verifyBoardConsistency(b, origNums);
  }

  // 7d: Asymmetric component (90.91% vs 9.09%) MUST NOT trigger safe-swap!
  {
    const b = makeBoardFromMines(1, 15, [2, 10], [1, 3]);
    b.mines = Array.from({ length: 15 }, (_, i) => i === 2 || i === 10);
    const res = solveMinesweeperProbabilities(b);
    assert.equal(trySafeSwapOnSymmetricComponent(b, res, 2).triggered, false);
  }

  // 7e: Component with 0% safe cell MUST NOT trigger safe-swap!
  {
    const b = makeBoardFromMines(1, 4, [1], [0]);
    b.mines = [false, true, false, false];
    const res = solveMinesweeperProbabilities(b);
    assert.equal(trySafeSwapOnSymmetricComponent(b, res, 1).triggered, false);
  }

  // 7f: Regression test for user's top-left corner:
  //     Two independent 50/50 pockets {(0,0),(1,0)} and {(3,0),(4,0)} separated by 100% mine walls
  //     that connect to a huge (>16) 100% mine cluster!
  {
    const rows = 7, cols = 10;
    const idx = (r, c) => r * cols + c;
    // Pocket A: {(0,0) mine, (1,0) safe}
    // Pocket B: {(3,0) mine, (4,0) safe}
    // 100% mine wall separating them and extending right (>16 mines):
    // Row 2: (2,0), (2,1), (2,2); Row 3: (3,2); Row 5: (5,0)..(5,9) (10 mines); Row 6: (6,0)..(6,9) (10 mines)
    const mineList = [
      idx(0, 0),
      idx(2, 0), idx(2, 1), idx(2, 2),
      idx(3, 0), idx(3, 2),
      ...Array.from({ length: 10 }, (_, c) => idx(5, c)),
      ...Array.from({ length: 10 }, (_, c) => idx(6, c)),
    ];
    const mineSet = new Set(mineList);
    // Reveal everything except mines and the two safe counterparts (1,0) and (4,0)
    const revealedList = [];
    for (let i = 0; i < rows * cols; i++) {
      if (!mineSet.has(i) && i !== idx(1, 0) && i !== idx(4, 0)) revealedList.push(i);
    }
    const b = makeBoardFromMines(rows, cols, mineList, revealedList);
    b.mines = Array.from({ length: rows * cols }, (_, i) => mineSet.has(i));
    const origNums = b.numbers.slice();
    const res = solveMinesweeperProbabilities(b);

    assert.equal(res.cells.get(idx(3, 0)).label, '50.00%');
    assert.equal(res.cells.get(idx(4, 0)).label, '50.00%');
    assert.equal(res.cells.get(idx(2, 0)).certainty, 'mine');
    assert.equal(res.cells.get(idx(5, 0)).certainty, 'mine');

    // Clicking (3,0) (currently a mine) MUST isolate Pocket B = {(3,0),(4,0)} (size 2) and swap safely!
    const swap = trySafeSwapOnSymmetricComponent(b, res, idx(3, 0));
    assert.equal(swap.triggered, true);
    assert.equal(swap.swapped, true);
    assert.equal(swap.groupSize, 2);
    assert.equal(swap.optionCount, 2);
    assert.equal(b.mines[idx(3, 0)], false);
    assert.equal(b.mines[idx(4, 0)], true);
    // Pocket A untouched
    assert.equal(b.mines[idx(0, 0)], true);
    assert.equal(b.mines[idx(1, 0)], false);
    verifyBoardConsistency(b, origNums);
  }

  console.log('✓ Test 7 (symmetric connected component safe-swap & negative guards) passed!');
}

// ---------------------------------------------------------------------------
// Test 8: AI #1 Entropy + Progress Recommendation & Exact Endgame Win-Rate Tree
// ---------------------------------------------------------------------------
{
  // 8a: Classic 2-cell 50/50 -> exact win rate = 50.00%
  {
    const b = makeBoardFromMines(2, 3, [0], [1, 2, 4, 5]);
    const res = solveMinesweeperProbabilities(b);
    const tree = solveExactSmallEndgame(b, res);
    assert.ok(tree && tree.exact);
    assert.ok(Math.abs(tree.winRate - 0.5) < 1e-9, `Expected 0.50, got ${tree.winRate}`);
    const ai = computeAIRecommendation(b, res);
    assert.ok(ai && ai.winRate.exact);
    assert.equal(ai.winRate.label, '50.00%');
  }

  // 8b: Two isolated 50/50 pockets (like Test 7f) -> exact win rate = 25.00%
  {
    const rows = 5, cols = 5;
    const idx = (r, c) => r * cols + c;
    // Pocket A: (0,0) mine, (1,0) safe; Pocket B: (3,0) mine, (4,0) safe; wall at row 2: (2,0),(2,1),(2,2)
    const mineList = [idx(0, 0), idx(2, 0), idx(2, 1), idx(2, 2), idx(3, 0)];
    const mineSet = new Set(mineList);
    const revList = [];
    for (let i = 0; i < rows * cols; i++) {
      if (!mineSet.has(i) && i !== idx(1, 0) && i !== idx(4, 0)) revList.push(i);
    }
    const b = makeBoardFromMines(rows, cols, mineList, revList);
    const res = solveMinesweeperProbabilities(b);
    const tree = solveExactSmallEndgame(b, res);
    assert.ok(tree && tree.exact);
    assert.ok(Math.abs(tree.winRate - 0.25) < 1e-9, `Expected 0.25 for double 50/50, got ${tree.winRate}`);
    const ai = computeAIRecommendation(b, res);
    assert.equal(ai.winRate.label, '25.00%');
  }

  // 8c: 3-cell 1-mine line where middle cell breaks symmetry vs end cells?
  // Better: 1x4 classic [? ? ? ?] with 1 mine:
  // Actually let's build a 2x4 board where 3 cells in row 0 have 1 mine:
  // Row 0: (0,0) (0,1) (0,2) unknown (1 mine total among them), (0,3) revealed
  // Row 1: (1,0)=1, (1,1)=1, (1,2)=1, (1,3)=0 -> wait (1,1) touches all 3 -> total 1 mine in {(0,0),(0,1),(0,2)}!
  // Let's test (1,0) NOT revealed? No: reveal ONLY (1,1)=1, (1,3)=0, (0,3)=0, (1,2)=1 ->
  // Wait: if (0,0), (0,1), (0,2) have 1 mine, and (1,0) is revealed as 1? No that forces (0,2)=0.
  // Construct the famous 2x3 "3-choice 1-mine" board:
  // Row 0: (0,0), (0,1), (0,2) hidden (1 mine total).
  // Row 1: (1,1) revealed as '1' (touches all 3!), (1,0) and (1,2) also hidden? No, make 3x3:
  // Row 0: (0,0)=?, (0,1)=?, (0,2)=?  (1 mine total among these 3!)
  // Row 1: (1,0)=?, (1,1)=1, (1,2)=? -> no, simpler:
  // 1x3 board with 1 mine, nothing revealed? hasRevealed=false.
  // 2x3 board: Row 0: (0,0)=?, (0,1)=?, (0,2)=? (1 mine in row 0); Row 1: (1,0) revealed, (1,1) revealed, (1,2) revealed?
  // Wait: if (1,1)=1, (1,0)=1, (1,2)=0 -> (0,2)=0 safe.
  // Instead: 3x3 board, 1 mine in {(0,0),(0,1),(0,2)}:
  // Reveal (1,1)=1, (2,0)=0, (2,1)=0, (2,2)=0, (1,0)=?, (1,2)=? -> (1,0) touches (0,0),(0,1); (1,2) touches (0,1),(0,2).
  // Look at a 3-config symmetric 2x3 where middle (0,1) gives 0/1 info:
  // Suppose Row 0: (0,0)=?, (0,1)=?, (0,2)=? (1 mine total), and ONLY (1,1)=1 is revealed, and totalMines=1 on 2x3?
  // Then (1,0) and (1,2) are also touched by (1,1)=1 -> 5 cells have 1 mine!
  // Let's test exact win rate on 2x3 with 1 mine and ONLY (1,1)=1 revealed (5 equal 20% cells):
  // Clicking (0,1) touches ALL 4 other cells -> if safe, ALWAYS shows '1' (entropy = 0 bit, zero info!!).
  // Clicking (0,0) touches (0,1) and (1,0) -> if safe, shows '0' (rules out 2 cells!) or '1' (rules out 2 other cells!) -> entropy = 1.0 bit, higher win rate!!
  {
    const b = makeBoardFromMines(2, 3, [0], [4]); // (1,1)=1 is idx 4, mine at (0,0)=0
    const res = solveMinesweeperProbabilities(b);
    assert.equal(res.safeCount, 0);
    // All 5 hidden cells have EXACTLY 20.00% mine risk!
    for (const i of [0, 1, 2, 3, 5]) {
      assert.equal(res.cells.get(i).label, '20.00%');
    }
    const ai = computeAIRecommendation(b, res);
    assert.ok(ai && ai.winRate.exact);
    // (0,1) = idx 1 touches all 4 other cells so it ALWAYS shows 1 (0 info, 0 progress!)
    const mid = ai.candidates.get(1);
    const corner = ai.candidates.get(0);
    assert.ok(mid.entropy < 1e-6, `Expected 0 entropy for fully symmetric middle cell, got ${mid.entropy}`);
    assert.ok(corner.entropy > 0.9, `Expected ~1.0 bit entropy for symmetry-breaking corner, got ${corner.entropy}`);
    assert.notEqual(ai.best.idx, 1, 'AI #1 must NEVER pick zero-information symmetric middle cell over symmetry-breaking corner!');
    assert.ok(ai.winRate.value > 55, `Expected exact win rate > 55% (actually 60.00%), got ${ai.winRate.value}`);
  }

  // 8d: Larger Expert 16x30 heuristic endgame performance & validity test
  {
    const rows = 16, cols = 30, totalMines = 99;
    const mines = new Array(rows * cols).fill(false);
    // Place 99 mines deterministically away from (8,15)
    let placed = 0;
    for (let i = 0; i < rows * cols && placed < totalMines; i++) {
      const r = Math.floor(i / cols), c = i % cols;
      if (Math.abs(r - 8) <= 1 && Math.abs(c - 15) <= 1) continue;
      if ((r * 7 + c * 11) % 4 === 0 || placed < 99 && i > 320) {
        mines[i] = true;
        placed++;
      }
    }
    const numbers = new Array(rows * cols).fill(0);
    for (let i = 0; i < rows * cols; i++) {
      if (mines[i]) { numbers[i] = -1; continue; }
      const r = Math.floor(i / cols), c = i % cols;
      let cnt = 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && mines[nr * cols + nc]) cnt++;
      }
      numbers[i] = cnt;
    }
    // Reveal single cell (8,15) which has number > 0 or create a small non-zero revealed pocket with safeCount=0
    const revealed = new Array(rows * cols).fill(false);
    // Pick a single non-zero safe cell so safeCount === 0 immediately
    let seed = -1;
    for (let i = 0; i < rows * cols; i++) {
      if (!mines[i] && numbers[i] === 1) { seed = i; break; }
    }
    revealed[seed] = true;
    const b = { rows, cols, totalMines: placed, revealed, numbers };
    const res = solveMinesweeperProbabilities(b);
    assert.equal(res.safeCount, 0);
    const ai = computeAIRecommendation(b, res);
    assert.ok(ai && ai.best && ai.winRate);
    assert.ok(ai.elapsedMs < 120, `Expected fast AI advice, took ${ai.elapsedMs}ms`);
    assert.ok(ai.winRate.value > 0 && ai.winRate.value < 100);
    // Should prefer an outside corner (3 neighbors -> highest 0-opening chance) or low-risk frontier cell
    console.log(`✓ Test 8 (AI #1 entropy + exact Expectimax 50%/25%/60% + Expert 16x30 in ${ai.elapsedMs.toFixed(1)}ms) passed!`);
  }
}


