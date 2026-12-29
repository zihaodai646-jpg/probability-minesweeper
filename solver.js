/**
 * Exact Minesweeper Probability Solver
 *
 * Computes exact posterior mine probabilities for all cells within 2 Chebyshev
 * layers of revealed cells, strictly accounting for:
 *  - Revealed cell numbers (ignoring player flags so misflags never corrupt math)
 *  - Exact total remaining mine count via BigInt combinatorics & polynomial convolution
 *  - Deterministic constraint propagation (subset reduction)
 *  - Equivalent variable merging (super-variables)
 *  - Frontier-width Dynamic Programming (Forward-Backward DAG DP) per connected component
 *  - Graceful fallback with bounded-budget exact/sampling hybrid only on pathological huge components
 */

export function buildCombinatorics(maxN) {
  const C = Array.from({ length: maxN + 1 }, () => []);
  for (let n = 0; n <= maxN; n++) {
    C[n] = new Array(n + 1);
    C[n][0] = 1n;
    C[n][n] = 1n;
    for (let k = 1; k < n; k++) {
      C[n][k] = C[n - 1][k - 1] + C[n - 1][k];
    }
  }
  return C;
}

export function nCr(n, k, C) {
  if (k < 0 || k > n) return 0n;
  if (C && n < C.length) return C[n][k];
  if (k > n - k) k = n - k;
  let res = 1n;
  for (let i = 1; i <= k; i++) {
    res = (res * BigInt(n - k + i)) / BigInt(i);
  }
  return res;
}

/**
 * Formats an exact rational num/den (BigInt, 0 <= num <= den, den > 0)
 * as a percentage string with at least 2 decimal places (or exact 0% / 100%).
 */
export function formatExactPercent(num, den) {
  if (den <= 0n) {
    return {
      label: '—',
      detail: '—',
      value: NaN,
      certainty: 'unknown',
    };
  }
  if (num === 0n) {
    return {
      label: '0%',
      detail: '0.00%（确定非雷）',
      value: 0,
      certainty: 'safe',
    };
  }
  if (num === den) {
    return {
      label: '100%',
      detail: '100.00%（确定为雷）',
      value: 100,
      certainty: 'mine',
    };
  }

  // Round to 2 decimal places in percentage (basis points: num * 10000 / den)
  const bp = (num * 20000n + den) / (2n * den);
  // 4 decimal places for detail view
  const bp4 = (num * 2000000n + den) / (2n * den);

  let label;
  if (bp === 0n) {
    label = '<0.01%';
  } else if (bp === 10000n) {
    label = '>99.99%';
  } else {
    const intPart = bp / 100n;
    const decPart = (bp % 100n).toString().padStart(2, '0');
    label = `${intPart}.${decPart}%`;
  }

  let detailPct;
  if (bp4 === 0n) {
    detailPct = '<0.0001%';
  } else if (bp4 === 1000000n) {
    detailPct = '>99.9999%';
  } else {
    const i4 = bp4 / 10000n;
    const d4 = (bp4 % 10000n).toString().padStart(4, '0');
    detailPct = `${i4}.${d4}%`;
  }

  // Float value for color gradient / min-risk comparison (scaled via BigInt for precision)
  const value = Number(bp4) / 10000;

  return {
    label,
    detail: detailPct,
    value,
    certainty: 'uncertain',
  };
}

/**
 * Convolves two sparse polynomials represented as Map<int, BigInt> or Array<BigInt>,
 * truncating degree above maxDeg.
 */
function convolvePoly(a, b, maxDeg) {
  const res = new Map();
  for (const [da, va] of a.entries()) {
    if (va === 0n || da > maxDeg) continue;
    for (const [db, vb] of b.entries()) {
      const d = da + db;
      if (vb === 0n || d > maxDeg) continue;
      res.set(d, (res.get(d) || 0n) + va * vb);
    }
  }
  return res;
}

/**
 * Computes exact probabilities for cells within 2 Chebyshev layers of revealed cells.
 *
 * @param {Object} board
 * @param {number} board.rows
 * @param {number} board.cols
 * @param {number} board.totalMines
 * @param {boolean[]} board.revealed - length rows*cols
 * @param {number[]} board.numbers - adjacent mine count for revealed cells (0..8)
 * @param {Object} [options]
 * @param {number} [options.maxStatesPerComp=80000]
 * @returns {Object} solver result
 */
export function solveMinesweeperProbabilities(board, options = {}) {
  const { rows, cols, totalMines, revealed, numbers } = board;
  const maxStatesPerComp = options.maxStatesPerComp ?? 80000;
  const N = rows * cols;

  // Helper to get 8-neighbors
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

  // Identify revealed cells and layer 1 (frontier) & layer 2 unrevealed cells
  const layer = new Int8Array(N); // 0 = revealed or >=3, 1 = layer1, 2 = layer2
  let revealedCount = 0;
  let unrevealedCount = 0;

  for (let i = 0; i < N; i++) {
    if (revealed[i]) revealedCount++;
    else unrevealedCount++;
  }

  // If no cell is revealed yet, no outer layers exist; return global prior info
  if (revealedCount === 0) {
    return {
      exact: true,
      hasRevealed: false,
      totalConfigurations: nCr(N, totalMines),
      globalPrior: formatExactPercent(BigInt(totalMines), BigInt(N)),
      cells: new Map(),
      layer1Count: 0,
      layer2Count: 0,
      outsideCount: N,
      outsideProb: formatExactPercent(BigInt(totalMines), BigInt(N)),
      safeCount: 0,
      mineCount: 0,
      bestGuess: null,
      fallbackComponents: 0,
    };
  }

  // Mark Layer 1: unrevealed cells adjacent to at least one revealed cell
  const frontierSet = new Set();
  const rawConstraints = []; // { vars: Set<cellIdx>, need: number }

  for (let i = 0; i < N; i++) {
    if (!revealed[i]) continue;
    const nbrs = neighborsOf(i);
    const hiddenNbrs = [];
    for (const nb of nbrs) {
      if (!revealed[nb]) {
        hiddenNbrs.push(nb);
        layer[nb] = 1;
        frontierSet.add(nb);
      }
    }
    if (hiddenNbrs.length > 0) {
      rawConstraints.push({
        vars: new Set(hiddenNbrs),
        need: numbers[i],
      });
    }
  }

  // Mark Layer 2: unrevealed cells not in Layer 1, adjacent to at least one Layer 1 cell
  const layer2Cells = [];
  for (const fIdx of frontierSet) {
    for (const nb of neighborsOf(fIdx)) {
      if (!revealed[nb] && layer[nb] === 0) {
        layer[nb] = 2;
        layer2Cells.push(nb);
      }
    }
  }

  const frontierCells = Array.from(frontierSet);
  const outsideCount = unrevealedCount - frontierCells.length;

  // Step 1: Deterministic constraint propagation (basics + pairwise subset reduction)
  // fixedVal: Map<cellIdx, 0 | 1>
  const fixedVal = new Map();
  let constraints = rawConstraints.map((c) => ({
    vars: new Set(c.vars),
    need: c.need,
  }));

  const assignFixed = (cellIdx, val) => {
    if (fixedVal.has(cellIdx)) {
      return fixedVal.get(cellIdx) === val;
    }
    fixedVal.set(cellIdx, val);
    return true;
  };

  let changed = true;
  let inconsistent = false;
  while (changed && !inconsistent) {
    changed = false;

    // Substitute known fixed variables
    const nextConstraints = [];
    const seenKeys = new Set();

    for (const eq of constraints) {
      for (const v of Array.from(eq.vars)) {
        if (fixedVal.has(v)) {
          eq.vars.delete(v);
          eq.need -= fixedVal.get(v);
        }
      }
      if (eq.need < 0 || eq.need > eq.vars.size) {
        inconsistent = true;
        break;
      }
      if (eq.vars.size === 0) continue;

      if (eq.need === 0) {
        for (const v of eq.vars) {
          if (!assignFixed(v, 0)) inconsistent = true;
        }
        changed = true;
        continue;
      }
      if (eq.need === eq.vars.size) {
        for (const v of eq.vars) {
          if (!assignFixed(v, 1)) inconsistent = true;
        }
        changed = true;
        continue;
      }

      // Deduplicate identical variable sets
      const sortedVars = Array.from(eq.vars).sort((a, b) => a - b);
      const key = sortedVars.join(',');
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        nextConstraints.push(eq);
      }
    }
    constraints = nextConstraints;
    if (inconsistent || changed) continue;

    // Pairwise difference / subset reduction between overlapping constraints
    // Build var -> constraint indices map so we only compare overlapping pairs
    const varToEqs = new Map();
    for (let i = 0; i < constraints.length; i++) {
      for (const v of constraints[i].vars) {
        if (!varToEqs.has(v)) varToEqs.set(v, []);
        varToEqs.get(v).push(i);
      }
    }

    const checkedPairs = new Set();
    outer: for (let i = 0; i < constraints.length; i++) {
      const eqA = constraints[i];
      const candidateSet = new Set();
      for (const v of eqA.vars) {
        for (const j of varToEqs.get(v)) {
          if (j > i) candidateSet.add(j);
        }
      }

      for (const j of candidateSet) {
        const pairKey = i * 100000 + j;
        if (checkedPairs.has(pairKey)) continue;
        checkedPairs.add(pairKey);

        const eqB = constraints[j];
        const diffAB = [];
        const diffBA = [];
        for (const v of eqA.vars) if (!eqB.vars.has(v)) diffAB.push(v);
        for (const v of eqB.vars) if (!eqA.vars.has(v)) diffBA.push(v);

        // If eqA.need - eqB.need === diffAB.length => diffAB all mines, diffBA all safe
        if (eqA.need - eqB.need === diffAB.length) {
          for (const v of diffAB) if (!assignFixed(v, 1)) inconsistent = true;
          for (const v of diffBA) if (!assignFixed(v, 0)) inconsistent = true;
          if (diffAB.length > 0 || diffBA.length > 0) {
            changed = true;
            break outer;
          }
        }
        // Symmetric: eqB.need - eqA.need === diffBA.length => diffBA all mines, diffAB all safe
        if (eqB.need - eqA.need === diffBA.length) {
          for (const v of diffBA) if (!assignFixed(v, 1)) inconsistent = true;
          for (const v of diffAB) if (!assignFixed(v, 0)) inconsistent = true;
          if (diffAB.length > 0 || diffBA.length > 0) {
            changed = true;
            break outer;
          }
        }
        // Strict subset deduction: if diffAB is empty (A subset of B), add reduced constraint B\A
        if (diffAB.length === 0 && diffBA.length > 0 && diffBA.length < eqB.vars.size) {
          const newNeed = eqB.need - eqA.need;
          if (newNeed < 0 || newNeed > diffBA.length) {
            inconsistent = true;
            break outer;
          }
          const k = diffBA.slice().sort((a, b) => a - b).join(',');
          if (!seenKeys.has(k)) {
            seenKeys.add(k);
            constraints.push({ vars: new Set(diffBA), need: newNeed });
            changed = true;
            break outer;
          }
        } else if (diffBA.length === 0 && diffAB.length > 0 && diffAB.length < eqA.vars.size) {
          const newNeed = eqA.need - eqB.need;
          if (newNeed < 0 || newNeed > diffAB.length) {
            inconsistent = true;
            break outer;
          }
          const k = diffAB.slice().sort((a, b) => a - b).join(',');
          if (!seenKeys.has(k)) {
            seenKeys.add(k);
            constraints.push({ vars: new Set(diffAB), need: newNeed });
            changed = true;
            break outer;
          }
        }
      }
    }
  }

  // Remaining mines after fixed frontier mines
  let fixedMines = 0;
  for (const val of fixedVal.values()) {
    if (val === 1) fixedMines++;
  }
  const remMines = totalMines - fixedMines;

  // Remaining unfixed frontier variables
  const unfixedVars = frontierCells.filter((v) => !fixedVal.has(v));
  const C = buildCombinatorics(32);
  const nCrCache = new Map();
  const fastNCr = (n, k) => {
    if (k < 0 || k > n) return 0n;
    if (n <= 32) return C[n][k];
    const kk = k > n - k ? n - k : k;
    const key = n * 100000 + kk;
    let cached = nCrCache.get(key);
    if (cached !== undefined) return cached;
    cached = nCr(n, kk);
    nCrCache.set(key, cached);
    return cached;
  };

  // If no unfixed frontier variables remain, everything is immediately exact!
  if (unfixedVars.length === 0) {
    const totalWays = fastNCr(outsideCount, remMines);
    const outsideMineWays =
      outsideCount > 0 && remMines > 0 ? fastNCr(outsideCount - 1, remMines - 1) : 0n;
    const outsideProb =
      outsideCount > 0
        ? formatExactPercent(outsideMineWays, totalWays)
        : formatExactPercent(0n, 1n);

    return buildFinalResult({
      rows,
      cols,
      frontierCells,
      layer2Cells,
      outsideCount,
      fixedVal,
      varProbMap: new Map(),
      outsideProb,
      outsideMineWays,
      totalWays,
      exact: !inconsistent && totalWays > 0n,
      fallbackComponents: 0,
    });
  }

  // Step 2: Merge equivalent variables (variables appearing in the exact same set of constraints)
  const varEqSig = new Map();
  for (const v of unfixedVars) varEqSig.set(v, []);
  for (let ei = 0; ei < constraints.length; ei++) {
    for (const v of constraints[ei].vars) {
      if (varEqSig.has(v)) varEqSig.get(v).push(ei);
    }
  }

  // Group cells by their constraint signature
  const sigToGroup = new Map();
  const groups = []; // { id, cells: [], weight: number, eqs: number[] }
  for (const v of unfixedVars) {
    const eqList = varEqSig.get(v);
    const sig = eqList.join(',');
    if (!sigToGroup.has(sig)) {
      const gId = groups.length;
      sigToGroup.set(sig, gId);
      groups.push({ id: gId, cells: [v], weight: 1, eqs: eqList });
    } else {
      const g = groups[sigToGroup.get(sig)];
      g.cells.push(v);
      g.weight++;
    }
  }

  // Rewrite constraints in terms of group IDs
  const groupConstraints = constraints.map((eq) => {
    const gSet = new Set();
    for (const v of eq.vars) {
      const sig = varEqSig.get(v).join(',');
      gSet.add(sigToGroup.get(sig));
    }
    return {
      groups: Array.from(gSet),
      need: eq.need,
    };
  });

  // Step 3: Split groups into independent connected components
  const visitedGroup = new Uint8Array(groups.length);
  const components = []; // { groupIds: [], eqIds: [] }

  for (let g = 0; g < groups.length; g++) {
    if (visitedGroup[g]) continue;
    const queue = [g];
    visitedGroup[g] = 1;
    const compGroups = [];
    const compEqSet = new Set();

    while (queue.length > 0) {
      const curr = queue.shift();
      compGroups.push(curr);
      for (const ei of groups[curr].eqs) {
        if (!compEqSet.has(ei)) {
          compEqSet.add(ei);
          for (const nbG of groupConstraints[ei].groups) {
            if (!visitedGroup[nbG]) {
              visitedGroup[nbG] = 1;
              queue.push(nbG);
            }
          }
        }
      }
    }

    components.push({
      groupIds: compGroups,
      eqIds: Array.from(compEqSet),
    });
  }

  // Step 4: Solve each connected component using Frontier-Width Forward-Backward DP
  const compResults = []; // { exact, polyW: Map<m, BigInt>, groupMinePoly: Map<gId, Map<m, BigInt>> }
  let allExact = !inconsistent;
  let fallbackComponents = 0;

  for (const comp of components) {
    const res = solveComponentFrontierDP(
      comp,
      groups,
      groupConstraints,
      remMines,
      C,
      maxStatesPerComp
    );
    if (!res.exact) {
      allExact = false;
      fallbackComponents++;
    }
    compResults.push(res);
  }

  // Step 5: Combine all components with global mine count & outside cells using prefix/suffix convolution
  const K = compResults.length;
  const prefix = new Array(K + 1);
  prefix[0] = new Map([[0, 1n]]);
  for (let i = 0; i < K; i++) {
    prefix[i + 1] = convolvePoly(prefix[i], compResults[i].polyW, remMines);
  }

  const suffix = new Array(K + 1);
  suffix[K] = new Map([[0, 1n]]);
  for (let i = K - 1; i >= 0; i--) {
    suffix[i] = convolvePoly(suffix[i + 1], compResults[i].polyW, remMines);
  }

  const totalFrontierPoly = prefix[K];

  // Global total configurations Z and outside mine ways
  let totalWays = 0n;
  let outsideMineWays = 0n;

  for (const [s, ways] of totalFrontierPoly.entries()) {
    const remOut = remMines - s;
    if (remOut < 0 || remOut > outsideCount) continue;
    const outWays = fastNCr(outsideCount, remOut);
    totalWays += ways * outWays;
    if (outsideCount > 0 && remOut > 0) {
      outsideMineWays += ways * fastNCr(outsideCount - 1, remOut - 1);
    }
  }

  // Per-variable exact probabilities across all components
  const varProbMap = new Map(); // cellIdx -> { num: BigInt, den: BigInt, fmt }

  for (let i = 0; i < K; i++) {
    const otherPoly = convolvePoly(prefix[i], suffix[i + 1], remMines);

    // Precompute E_other[m]: ways for all other components + outside to reach remMines when comp i has m mines
    const compPoly = compResults[i].polyW;
    const E_other = new Map();
    for (const m of compPoly.keys()) {
      let sum = 0n;
      for (const [so, oWays] of otherPoly.entries()) {
        const remOut = remMines - m - so;
        if (remOut < 0 || remOut > outsideCount) continue;
        sum += oWays * fastNCr(outsideCount, remOut);
      }
      if (sum > 0n) E_other.set(m, sum);
    }

    for (const gId of components[i].groupIds) {
      const minePoly = compResults[i].groupMinePoly.get(gId) || new Map();
      let cellMineWays = 0n;
      for (const [m, ways] of minePoly.entries()) {
        const mult = E_other.get(m);
        if (mult) {
          cellMineWays += ways * mult;
        }
      }
      const fmt = formatExactPercent(cellMineWays, totalWays);
      for (const cellIdx of groups[gId].cells) {
        varProbMap.set(cellIdx, {
          num: cellMineWays,
          den: totalWays,
          fmt,
          exact: compResults[i].exact,
        });
      }
    }
  }

  const outsideProb =
    outsideCount > 0
      ? formatExactPercent(outsideMineWays, totalWays)
      : formatExactPercent(0n, 1n);

  return buildFinalResult({
    rows,
    cols,
    frontierCells,
    layer2Cells,
    outsideCount,
    fixedVal,
    varProbMap,
    outsideProb,
    outsideMineWays,
    totalWays,
    exact: allExact && totalWays > 0n,
    fallbackComponents,
  });
}

/**
 * Solves a single connected component of super-variables via Frontier-Width Forward-Backward DP.
 * Returns { exact, polyW, groupMinePoly }.
 */
function solveComponentFrontierDP(comp, groups, groupConstraints, maxTotalMines, C, maxStates) {
  const { groupIds, eqIds } = comp;
  const n = groupIds.length;
  const mEq = eqIds.length;

  // Map global IDs to local 0..n-1 and 0..mEq-1
  const localGIndex = new Map();
  groupIds.forEach((gId, i) => localGIndex.set(gId, i));
  const localEqIndex = new Map();
  eqIds.forEach((eId, i) => localEqIndex.set(eId, i));

  // Build local incidence lists
  const eqVars = eqIds.map((eId) => groupConstraints[eId].groups.map((gId) => localGIndex.get(gId)));
  const eqNeeds = eqIds.map((eId) => groupConstraints[eId].need);
  const gWeights = groupIds.map((gId) => groups[gId].weight);
  const gEqs = groupIds.map((gId) =>
    groups[gId].eqs.filter((eId) => localEqIndex.has(eId)).map((eId) => localEqIndex.get(eId))
  );

  // If no constraints (unconstrained variable? Shouldn't happen in frontier, handle defensively)
  if (mEq === 0) {
    const polyW = new Map([[0, 1n]]);
    const groupMinePoly = new Map();
    for (let i = 0; i < n; i++) {
      const w = gWeights[i];
      const nextPoly = new Map();
      for (let v = 0; v <= w; v++) {
        const ways = nCr(w, v, C);
        for (const [m, pw] of polyW.entries()) {
          if (m + v <= maxTotalMines) {
            nextPoly.set(m + v, (nextPoly.get(m + v) || 0n) + pw * ways);
          }
        }
      }
      polyW.clear();
      for (const [k, v] of nextPoly.entries()) polyW.set(k, v);
    }
    for (let i = 0; i < n; i++) {
      const mp = new Map();
      // Approximate/exact trivial
      const w = gWeights[i];
      for (let v = 1; v <= Math.min(w, maxTotalMines); v++) {
        mp.set(v, nCr(w - 1, v - 1, C));
      }
      groupMinePoly.set(groupIds[i], mp);
    }
    return { exact: true, polyW, groupMinePoly };
  }

  // Greedy min-frontier ordering of local variables 0..n-1
  const order = computeMinFrontierOrder(n, mEq, gEqs, eqVars);
  const orderedGIds = order.map((li) => groupIds[li]);
  const orderedWeights = order.map((li) => gWeights[li]);
  const orderedGEqs = order.map((li) => gEqs[li]);

  // For each equation, find its first and last variable step in `order`
  const eqFirst = new Int32Array(mEq).fill(n);
  const eqLast = new Int32Array(mEq).fill(-1);
  for (let step = 0; step < n; step++) {
    for (const e of orderedGEqs[step]) {
      if (step < eqFirst[e]) eqFirst[e] = step;
      if (step > eqLast[e]) eqLast[e] = step;
    }
  }

  // Remaining capacity of each equation AFTER step (strictly > step)
  const eqRemCapAfter = Array.from({ length: n }, () => new Int32Array(mEq));
  const runningCap = new Int32Array(mEq);
  for (let step = n - 1; step >= 0; step--) {
    for (let e = 0; e < mEq; e++) {
      eqRemCapAfter[step][e] = runningCap[e];
    }
    const w = orderedWeights[step];
    for (const e of orderedGEqs[step]) {
      runningCap[e] += w;
    }
  }

  // Active equations BEFORE step `s` (equations started < s and ending >= s)
  const activeBefore = Array.from({ length: n + 1 }, () => []);
  const activePos = Array.from({ length: n + 1 }, () => new Int32Array(mEq).fill(-1));
  for (let s = 0; s <= n; s++) {
    for (let e = 0; e < mEq; e++) {
      if (eqFirst[e] < s && eqLast[e] >= s) {
        activePos[s][e] = activeBefore[s].length;
        activeBefore[s].push(e);
      }
    }
  }

  // Forward pass building a layered DAG of reachable states
  // layers[s]: Map<stateKey, nodeId>
  // nodes: { step, state: Int8Array, fwd: Map<m, BigInt>, outEdges: [] }
  const nodes = [];
  const initNode = {
    id: 0,
    step: 0,
    state: new Int8Array(0),
    fwd: new Map([[0, 1n]]),
    outEdges: [],
  };
  nodes.push(initNode);

  let currentLayer = new Map([['', 0]]);
  let overflow = false;

  for (let step = 0; step < n; step++) {
    const nextLayer = new Map();
    const w = orderedWeights[step];
    const touchedEqs = orderedGEqs[step];
    const nextActive = activeBefore[step + 1];
    const curPos = activePos[step];

    // Precompute which touched equations are active before `step`, and which start at `step`
    for (const nodeId of currentLayer.values()) {
      const node = nodes[nodeId];
      const curState = node.state;

      // Determine tight bounds [minV, maxV] for variable `step` from touched equations
      let minV = 0;
      let maxV = Math.min(w, maxTotalMines);

      // Compute current remaining need for each touched equation
      const baseNeed = new Int32Array(touchedEqs.length);
      for (let ti = 0; ti < touchedEqs.length; ti++) {
        const e = touchedEqs[ti];
        const pos = curPos[e];
        const need = pos >= 0 ? curState[pos] : eqNeeds[e];
        baseNeed[ti] = need;
        const capAfter = eqRemCapAfter[step][e];
        // need - v >= 0 => v <= need
        if (need < maxV) maxV = need;
        // need - v <= capAfter => v >= need - capAfter
        const lb = need - capAfter;
        if (lb > minV) minV = lb;
      }

      if (minV > maxV) continue;

      for (let v = minV; v <= maxV; v++) {
        const combW = nCr(w, v, C);

        // Build next state vector for activeBefore[step + 1]
        const nextState = new Int8Array(nextActive.length);
        let keyStr = '';
        for (let k = 0; k < nextActive.length; k++) {
          const e = nextActive[k];
          const pos = curPos[e];
          let need = pos >= 0 ? curState[pos] : eqNeeds[e];
          // Check if e is touched at this step
          // Since touchedEqs is tiny (<=8), linear check is super fast
          for (let ti = 0; ti < touchedEqs.length; ti++) {
            if (touchedEqs[ti] === e) {
              need -= v;
              break;
            }
          }
          nextState[k] = need;
          keyStr += String.fromCharCode(48 + need);
        }

        let nextNodeId = nextLayer.get(keyStr);
        if (nextNodeId === undefined) {
          if (nodes.length >= maxStates) {
            overflow = true;
            break;
          }
          nextNodeId = nodes.length;
          nodes.push({
            id: nextNodeId,
            step: step + 1,
            state: nextState,
            fwd: new Map(),
            outEdges: [],
          });
          nextLayer.set(keyStr, nextNodeId);
        }

        // Propagate forward polynomial
        const nextNode = nodes[nextNodeId];
        let propagatedAny = false;
        for (const [m, ways] of node.fwd.entries()) {
          const nm = m + v;
          if (nm > maxTotalMines) continue;
          nextNode.fwd.set(nm, (nextNode.fwd.get(nm) || 0n) + ways * combW);
          propagatedAny = true;
        }

        if (propagatedAny) {
          node.outEdges.push({ to: nextNodeId, v, combW });
        }
      }
      if (overflow) break;
    }

    if (overflow) break;
    currentLayer = nextLayer;
    if (currentLayer.size === 0) break;
  }

  if (overflow) {
    // Graceful fallback: bounded Monte Carlo / randomized valid assignment estimation
    return solveComponentFallback(
      orderedGIds,
      orderedWeights,
      orderedGEqs,
      eqNeeds,
      eqRemCapAfter,
      maxTotalMines,
      C
    );
  }

  // Check if terminal node exists (at step n, activeBefore[n] is empty => key '')
  const endNodeId = currentLayer.get('');
  if (endNodeId === undefined) {
    return {
      exact: true,
      polyW: new Map(),
      groupMinePoly: new Map(),
    };
  }

  const polyW = nodes[endNodeId].fwd;

  // Backward pass to compute bwd[nodeId] = Map<remMinesFromHere, BigInt>
  const bwd = new Array(nodes.length);
  bwd[endNodeId] = new Map([[0, 1n]]);

  // Process nodes in reverse topological order (steps n-1 down to 0)
  // Since nodes were created strictly layer by layer, reverse nodeId order is a valid reverse topological order!
  for (let id = nodes.length - 1; id >= 0; id--) {
    if (id === endNodeId) continue;
    const node = nodes[id];
    if (node.outEdges.length === 0) continue;
    const bMap = new Map();
    for (const edge of node.outEdges) {
      const toBwd = bwd[edge.to];
      if (!toBwd || toBwd.size === 0) continue;
      for (const [bm, ways] of toBwd.entries()) {
        const nm = bm + edge.v;
        if (nm > maxTotalMines) continue;
        bMap.set(nm, (bMap.get(nm) || 0n) + ways * edge.combW);
      }
    }
    if (bMap.size > 0) bwd[id] = bMap;
  }

  // Accumulate per-group mine polynomials across all valid edges
  const groupMinePoly = new Map();
  for (const gId of orderedGIds) {
    groupMinePoly.set(gId, new Map());
  }

  for (let id = 0; id < nodes.length; id++) {
    const node = nodes[id];
    if (node.step >= n || node.outEdges.length === 0) continue;
    const gId = orderedGIds[node.step];
    const w = orderedWeights[node.step];
    const targetPoly = groupMinePoly.get(gId);

    for (const edge of node.outEdges) {
      if (edge.v === 0) continue; // contributes 0 mines to cells in this group
      const toBwd = bwd[edge.to];
      if (!toBwd || toBwd.size === 0) continue;

      // For a specific cell in a super-variable of size w with v mines,
      // number of internal placements where that specific cell is a mine is C(w-1, v-1).
      const cellMineComb = nCr(w - 1, edge.v - 1, C);

      for (const [fm, fWays] of node.fwd.entries()) {
        for (const [bm, bWays] of toBwd.entries()) {
          const totalM = fm + edge.v + bm;
          if (totalM > maxTotalMines) continue;
          const add = fWays * bWays * cellMineComb;
          targetPoly.set(totalM, (targetPoly.get(totalM) || 0n) + add);
        }
      }
    }
  }

  return {
    exact: true,
    polyW,
    groupMinePoly,
  };
}

/**
 * Greedy min-frontier variable ordering to keep active equation width minimal.
 */
function computeMinFrontierOrder(n, mEq, gEqs, eqVars) {
  const placed = new Uint8Array(n);
  const eqRemaining = new Int32Array(mEq);
  const eqStarted = new Uint8Array(mEq);
  for (let e = 0; e < mEq; e++) eqRemaining[e] = eqVars[e].length;

  // Start from the variable with fewest incident equations (usually an end of the boundary chain)
  let start = 0;
  let bestDeg = Infinity;
  for (let i = 0; i < n; i++) {
    if (gEqs[i].length < bestDeg) {
      bestDeg = gEqs[i].length;
      start = i;
    }
  }

  const order = [];
  const selectVar = (v) => {
    placed[v] = 1;
    order.push(v);
    for (const e of gEqs[v]) {
      eqStarted[e] = 1;
      eqRemaining[e]--;
    }
  };

  selectVar(start);

  for (let step = 1; step < n; step++) {
    let bestV = -1;
    let bestScore = Infinity;

    for (let v = 0; v < n; v++) {
      if (placed[v]) continue;
      let touchesActive = 0;
      let closesEq = 0;
      let opensNew = 0;

      for (const e of gEqs[v]) {
        if (eqStarted[e] && eqRemaining[e] > 0) {
          touchesActive++;
          if (eqRemaining[e] === 1) closesEq++;
        } else if (!eqStarted[e]) {
          if (eqRemaining[e] > 1) opensNew++;
        }
      }

      // Strongly prefer variables that touch current active frontier, close equations, and open few new ones
      const score =
        (touchesActive === 0 ? 1000 : 0) +
        (opensNew - closesEq) * 10 -
        touchesActive * 2 +
        gEqs[v].length * 0.1;

      if (score < bestScore) {
        bestScore = score;
        bestV = v;
      }
    }
    selectVar(bestV);
  }

  return order;
}

/**
 * Fallback solver only triggered for pathological gigantic components exceeding MAX_STATES.
 * Runs a bounded backtracking sample collector so UI never freezes.
 */
function solveComponentFallback(
  orderedGIds,
  orderedWeights,
  orderedGEqs,
  eqNeeds,
  eqRemCapAfter,
  maxTotalMines,
  C
) {
  const n = orderedGIds.length;
  const mEq = eqNeeds.length;
  const curNeed = Int32Array.from(eqNeeds);
  const vals = new Int32Array(n);
  const polyW = new Map();
  const groupMinePoly = new Map();
  for (const gId of orderedGIds) groupMinePoly.set(gId, new Map());

  let visitedNodes = 0;
  const MAX_VISITS = 250000;
  let truncated = false;

  const dfs = (step, usedMines, weightProd) => {
    if (visitedNodes++ > MAX_VISITS) {
      truncated = true;
      return;
    }
    if (step === n) {
      polyW.set(usedMines, (polyW.get(usedMines) || 0n) + weightProd);
      for (let i = 0; i < n; i++) {
        if (vals[i] > 0) {
          const gId = orderedGIds[i];
          const w = orderedWeights[i];
          // weightProd / C(w, v) * C(w-1, v-1) = weightProd * v / w
          const contrib = (weightProd * BigInt(vals[i])) / BigInt(w);
          const mp = groupMinePoly.get(gId);
          mp.set(usedMines, (mp.get(usedMines) || 0n) + contrib);
        }
      }
      return;
    }

    const w = orderedWeights[step];
    const eqs = orderedGEqs[step];
    let minV = 0;
    let maxV = Math.min(w, maxTotalMines - usedMines);

    for (let i = 0; i < eqs.length; i++) {
      const e = eqs[i];
      if (curNeed[e] < maxV) maxV = curNeed[e];
      const lb = curNeed[e] - eqRemCapAfter[step][e];
      if (lb > minV) minV = lb;
    }
    if (minV > maxV) return;

    for (let v = minV; v <= maxV; v++) {
      vals[step] = v;
      for (let i = 0; i < eqs.length; i++) curNeed[eqs[i]] -= v;
      dfs(step + 1, usedMines + v, weightProd * nCr(w, v, C));
      for (let i = 0; i < eqs.length; i++) curNeed[eqs[i]] += v;
      if (truncated) return;
    }
  };

  dfs(0, 0, 1n);

  return {
    exact: !truncated,
    polyW,
    groupMinePoly,
  };
}

function buildFinalResult({
  rows,
  cols,
  frontierCells,
  layer2Cells,
  outsideCount,
  fixedVal,
  varProbMap,
  outsideProb,
  outsideMineWays,
  totalWays,
  exact,
  fallbackComponents,
}) {
  const cells = new Map();
  let safeCount = 0;
  let mineCount = 0;

  let bestGuess = null; // lowest non-100% probability cell (prioritizing 0% safe, else min num/den)
  const minRiskCells = new Set();

  const considerBest = (idx, layerNum, num, den, fmt) => {
    if (fmt.certainty === 'mine') return;
    if (!bestGuess) {
      bestGuess = { idx, layer: layerNum, num, den, fmt };
      minRiskCells.clear();
      minRiskCells.add(idx);
      return;
    }
    // Exact rational comparison: num / den < best.num / best.den
    const lhs = num * bestGuess.den;
    const rhs = bestGuess.num * den;
    if (lhs < rhs) {
      bestGuess = { idx, layer: layerNum, num, den, fmt };
      minRiskCells.clear();
      minRiskCells.add(idx);
    } else if (lhs === rhs) {
      minRiskCells.add(idx);
      if (layerNum < bestGuess.layer) {
        bestGuess = { idx, layer: layerNum, num, den, fmt };
      }
    }
  };

  // Layer 1 cells
  for (const idx of frontierCells) {
    let num, den, fmt, cellExact;
    if (fixedVal.has(idx)) {
      const val = fixedVal.get(idx);
      num = val === 1 ? 1n : 0n;
      den = 1n;
      fmt = formatExactPercent(num, den);
      cellExact = true;
    } else if (varProbMap.has(idx)) {
      const entry = varProbMap.get(idx);
      num = entry.num;
      den = entry.den;
      fmt = entry.fmt;
      cellExact = entry.exact;
    } else {
      num = 0n;
      den = 0n;
      fmt = formatExactPercent(0n, 0n);
      cellExact = false;
    }

    if (fmt.certainty === 'safe') safeCount++;
    if (fmt.certainty === 'mine') mineCount++;
    if (den > 0n) considerBest(idx, 1, num, den, fmt);

    cells.set(idx, {
      idx,
      r: Math.floor(idx / cols),
      c: idx % cols,
      layer: 1,
      num,
      den,
      ...fmt,
      exact: cellExact,
    });
  }

  // Layer 2 cells (all share exact outsideProb)
  for (const idx of layer2Cells) {
    if (outsideProb.certainty === 'safe') safeCount++;
    if (outsideProb.certainty === 'mine') mineCount++;
    if (totalWays > 0n) considerBest(idx, 2, outsideMineWays, totalWays, outsideProb);

    cells.set(idx, {
      idx,
      r: Math.floor(idx / cols),
      c: idx % cols,
      layer: 2,
      num: outsideMineWays,
      den: totalWays,
      ...outsideProb,
      exact,
    });
  }

  return {
    exact,
    hasRevealed: true,
    totalConfigurations: totalWays,
    cells,
    layer1Count: frontierCells.length,
    layer2Count: layer2Cells.length,
    outsideCount,
    outsideMineWays,
    outsideProb,
    safeCount,
    mineCount,
    minRiskCells,
    bestGuess,
    fallbackComponents,
  };
}

/**
 * Checks if `targetIdx` belongs to a finite connected component of unrevealed cells
 * (connected via 8-adjacency OR shared revealed-cell constraint) where:
 *  - No 0% guaranteed safe cell exists in the component
 *  - All uncertain candidate cells (0% < p < 100%) have the EXACT same BigInt probability
 *  - There are >= 2 equal-probability options and `targetIdx` is one of them
 *
 * If so and `board.mines[targetIdx]` is true, legally relocates mines strictly within
 * that component (preserving exact component mine count & every revealed number on the board)
 * so that `targetIdx` becomes safe.
 */
export function trySafeSwapOnSymmetricComponent(board, solverRes, targetIdx, options = {}) {
  const maxBlockSize = options.maxBlockSize ?? 16;
  const { rows, cols, mines, numbers, revealed } = board;
  const N = rows * cols;

  if (!solverRes || !solverRes.hasRevealed || !solverRes.exact) return { triggered: false };
  if (targetIdx < 0 || targetIdx >= N || revealed[targetIdx]) return { triggered: false };

  const neighborsOf = (idx) => {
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

  const getExactFrac = (idx) => {
    const info = solverRes.cells.get(idx);
    if (info) return info;
    return {
      num: solverRes.outsideMineWays,
      den: solverRes.totalConfigurations,
      certainty: solverRes.outsideProb.certainty,
      label: solverRes.outsideProb.label,
    };
  };

  // Target cell must itself be an uncertain cell (never 0% safe or 100% mine)
  const targetFrac = getExactFrac(targetIdx);
  if (targetFrac.certainty !== 'uncertain') {
    return { triggered: false };
  }

  // Only traverse active unrevealed cells (exclude 100% guaranteed mines, which are fixed walls)
  const isActiveUnrevealed = (idx) => !revealed[idx] && getExactFrac(idx).certainty !== 'mine';

  // 1. BFS to collect the active unrevealed connected component containing targetIdx
  //    (connected by 8-adjacency OR sharing a revealed numbered cell, isolated by 100% mine walls)
  const visited = new Uint8Array(N);
  const visitedRev = new Uint8Array(N);
  const queue = [targetIdx];
  visited[targetIdx] = 1;
  const group = [];
  const touchedRevealed = [];

  while (queue.length > 0) {
    const cur = queue.shift();
    group.push(cur);
    if (group.length > maxBlockSize) {
      return { triggered: false };
    }
    for (const nb of neighborsOf(cur)) {
      if (isActiveUnrevealed(nb)) {
        if (!visited[nb]) {
          visited[nb] = 1;
          queue.push(nb);
        }
      } else if (revealed[nb] && !visitedRev[nb]) {
        visitedRev[nb] = 1;
        touchedRevealed.push(nb);
        // Any other active unrevealed neighbor of this revealed cell shares its constraint -> same component
        for (const rnb of neighborsOf(nb)) {
          if (isActiveUnrevealed(rnb) && !visited[rnb]) {
            visited[rnb] = 1;
            queue.push(rnb);
          }
        }
      }
    }
  }

  // 2. Verify equal-probability symmetry within the component
  const candidates = [];
  for (const idx of group) {
    const f = getExactFrac(idx);
    if (f.certainty === 'safe') {
      // A 0% guaranteed safe cell exists in this component -> not a forced equal guess
      return { triggered: false };
    }
    if (f.certainty === 'uncertain') {
      candidates.push({ idx, frac: f });
    }
  }

  if (candidates.length < 2) return { triggered: false };
  const targetCand = candidates.find((c) => c.idx === targetIdx);
  if (!targetCand) return { triggered: false };

  const ref = candidates[0].frac;
  for (let i = 1; i < candidates.length; i++) {
    const f = candidates[i].frac;
    if (f.num * ref.den !== ref.num * f.den) {
      return { triggered: false }; // Probabilities are NOT identical
    }
  }

  // Already safe — symmetry verified, no swap needed
  if (!mines[targetIdx]) {
    return {
      triggered: true,
      swapped: false,
      groupSize: group.length,
      optionCount: candidates.length,
      probLabel: ref.label,
    };
  }

  // 3. Relocate mines strictly within `group` so targetIdx becomes safe while keeping:
  //    - exact same mine count inside `group`
  //    - every touched revealed cell's number 100% satisfied
  let groupMineCount = 0;
  const localIdxOf = new Map();
  group.forEach((cellIdx, i) => {
    localIdxOf.set(cellIdx, i);
    if (mines[cellIdx]) groupMineCount++;
  });

  // Build local equations for all touched revealed cells
  const localEqs = [];
  for (const rIdx of touchedRevealed) {
    const vars = [];
    let fixedOutsideMines = 0;
    for (const nb of neighborsOf(rIdx)) {
      if (localIdxOf.has(nb)) {
        vars.push(localIdxOf.get(nb));
      } else if (mines[nb]) {
        fixedOutsideMines++;
      }
    }
    localEqs.push({ vars, need: numbers[rIdx] - fixedOutsideMines });
  }

  const n = group.length;
  const targetLocal = localIdxOf.get(targetIdx);
  const varToEqs = Array.from({ length: n }, () => []);
  localEqs.forEach((eq, ei) => {
    for (const v of eq.vars) varToEqs[v].push(ei);
  });

  // Precompute remaining unassigned variable count per equation at each step
  const eqNeed = localEqs.map((e) => e.need);
  const eqRem = localEqs.map((e) => e.vars.length);
  const assign = new Uint8Array(n);
  const solutions = [];
  const MAX_SOLUTIONS = 64;

  const dfs = (step, remMines) => {
    if (solutions.length >= MAX_SOLUTIONS) return;
    if (remMines < 0 || remMines > n - step) return;
    if (step === n) {
      if (remMines !== 0) return;
      for (let ei = 0; ei < localEqs.length; ei++) {
        if (eqNeed[ei] !== 0) return;
      }
      solutions.push(Uint8Array.from(assign));
      return;
    }

    const eqs = varToEqs[step];
    const allowedVals = step === targetLocal ? [0] : [0, 1];

    for (const val of allowedVals) {
      let ok = true;
      for (let i = 0; i < eqs.length; i++) {
        const ei = eqs[i];
        eqNeed[ei] -= val;
        eqRem[ei] -= 1;
        if (eqNeed[ei] < 0 || eqNeed[ei] > eqRem[ei]) ok = false;
      }
      if (ok) {
        assign[step] = val;
        dfs(step + 1, remMines - val);
      }
      for (let i = 0; i < eqs.length; i++) {
        const ei = eqs[i];
        eqNeed[ei] += val;
        eqRem[ei] += 1;
      }
    }
  };

  dfs(0, groupMineCount);

  if (solutions.length === 0) {
    return { triggered: false };
  }

  // Pick a random valid solution and apply in-place
  const chosen = solutions[Math.floor(Math.random() * solutions.length)];
  for (let i = 0; i < n; i++) {
    mines[group[i]] = Boolean(chosen[i]);
  }
  // Recompute numbers for cells inside `group` (all revealed cells remain 100% unchanged)
  for (const idx of group) {
    if (mines[idx]) {
      numbers[idx] = -1;
    } else {
      let cnt = 0;
      for (const nb of neighborsOf(idx)) if (mines[nb]) cnt++;
      numbers[idx] = cnt;
    }
  }

  return {
    triggered: true,
    swapped: true,
    groupSize: group.length,
    optionCount: candidates.length,
    probLabel: ref.label,
  };
}

// ============================================================================
// AI #1 RECOMMENDATION (1-PLY INFORMATION ENTROPY + PROGRESS) & ENDGAME WIN RATE
// ============================================================================

function getNeighborsList(idx, rows, cols) {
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

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  if (k === 0 || k === n) return 0;
  k = Math.min(k, n - k);
  let res = 0;
  for (let i = 1; i <= k; i++) {
    res += Math.log(n - k + i) - Math.log(i);
  }
  return res;
}

/**
 * Exact Bellman / Expectimax endgame solver for small endgames
 * (total exact configurations <= 48 and active uncertain cells <= 18).
 * Returns exact maximum achievable win probability and Bellman-optimal move.
 */
export function solveExactSmallEndgame(board, solverRes, options = {}) {
  const { rows, cols, totalMines, revealed, numbers } = board;
  const maxConfigs = options.maxConfigs ?? 48;
  const maxActiveCells = options.maxActiveCells ?? 18;
  const maxNodes = options.maxNodes ?? 20000;

  if (!solverRes || !solverRes.exact || !solverRes.hasRevealed) return null;
  if (solverRes.totalConfigurations <= 0n || solverRes.totalConfigurations > BigInt(maxConfigs)) {
    return null;
  }

  const N = rows * cols;
  const getFrac = (idx) => {
    const info = solverRes.cells.get(idx);
    if (info) return info;
    return solverRes.outsideProb;
  };

  const activeCells = [];
  const certainMines = new Set();
  for (let i = 0; i < N; i++) {
    if (revealed[i]) continue;
    const f = getFrac(i);
    if (f && f.certainty === 'mine') certainMines.add(i);
    else activeCells.push(i);
  }

  if (activeCells.length === 0) {
    return { exact: true, winRate: 1.0, bestIdx: -1, cellWinRates: new Map(), configCount: 1, configs: [], activeCells: [] };
  }
  if (activeCells.length > maxActiveCells) return null;

  const remMines = totalMines - certainMines.size;
  if (remMines < 0 || remMines > activeCells.length) return null;

  const activeMap = new Map();
  activeCells.forEach((cellIdx, localIdx) => activeMap.set(cellIdx, localIdx));

  // Build equations from revealed cells touching activeCells
  const eqs = [];
  for (let i = 0; i < N; i++) {
    if (!revealed[i]) continue;
    const vars = [];
    let knownM = 0;
    for (const nb of getNeighborsList(i, rows, cols)) {
      if (certainMines.has(nb)) knownM++;
      else if (activeMap.has(nb)) vars.push(activeMap.get(nb));
    }
    if (vars.length > 0) {
      eqs.push({ vars, need: numbers[i] - knownM });
    }
  }

  const A = activeCells.length;
  const varToEqs = Array.from({ length: A }, () => []);
  eqs.forEach((eq, ei) => {
    for (const v of eq.vars) varToEqs[v].push(ei);
  });
  const eqNeed = eqs.map((e) => e.need);
  const eqRem = eqs.map((e) => e.vars.length);
  const assign = new Uint8Array(A);
  const configs = [];

  const dfs = (step, leftM) => {
    if (configs.length > maxConfigs) return;
    if (leftM < 0 || leftM > A - step) return;
    if (step === A) {
      if (leftM !== 0) return;
      for (let ei = 0; ei < eqs.length; ei++) {
        if (eqNeed[ei] !== 0) return;
      }
      configs.push(Uint8Array.from(assign));
      return;
    }
    const inc = varToEqs[step];
    for (let val = 0; val <= 1; val++) {
      let ok = true;
      for (let k = 0; k < inc.length; k++) {
        const ei = inc[k];
        eqNeed[ei] -= val;
        eqRem[ei] -= 1;
        if (eqNeed[ei] < 0 || eqNeed[ei] > eqRem[ei]) ok = false;
      }
      if (ok) {
        assign[step] = val;
        dfs(step + 1, leftM - val);
      }
      for (let k = 0; k < inc.length; k++) {
        const ei = inc[k];
        eqNeed[ei] += val;
        eqRem[ei] += 1;
      }
    }
  };

  dfs(0, remMines);
  if (configs.length === 0 || configs.length > maxConfigs) return null;

  const K = configs.length;
  // Precompute neighbor lists within activeCells + fixed certainMines count per active cell
  const fixedMineNbrs = new Uint8Array(A);
  const activeNbrs = Array.from({ length: A }, () => []);
  for (let u = 0; u < A; u++) {
    for (const nb of getNeighborsList(activeCells[u], rows, cols)) {
      if (certainMines.has(nb)) fixedMineNbrs[u]++;
      else if (activeMap.has(nb)) activeNbrs[u].push(activeMap.get(nb));
    }
  }

  // Precompute digit[c][u] for every config c and active cell u
  const digits = Array.from({ length: K }, (_, c) => {
    const arr = new Uint8Array(A);
    const cfg = configs[c];
    for (let u = 0; u < A; u++) {
      let cnt = fixedMineNbrs[u];
      const nbs = activeNbrs[u];
      for (let j = 0; j < nbs.length; j++) cnt += cfg[nbs[j]];
      arr[u] = cnt;
    }
    return arr;
  });

  const memo = new Map();
  let nodes = 0;
  let aborted = false;

  const popCountBig = (mask) => {
    let cnt = 0;
    let x = mask;
    while (x > 0n) {
      x &= x - 1n;
      cnt++;
    }
    return cnt;
  };

  const solveState = (cfgMask, openMask) => {
    if (aborted) return 0;
    const key = `${cfgMask.toString(36)}:${openMask}`;
    if (memo.has(key)) return memo.get(key);
    if (++nodes > maxNodes) {
      aborted = true;
      return 0;
    }

    const totalC = popCountBig(cfgMask);
    if (totalC <= 1) {
      memo.set(key, 1.0);
      return 1.0;
    }

    // Collect config indices in cfgMask
    const cList = [];
    for (let c = 0; c < K; c++) {
      if ((cfgMask >> BigInt(c)) & 1n) cList.push(c);
    }

    // 1. Check for any 0% guaranteed safe unopened cell -> open deterministically!
    for (let u = 0; u < A; u++) {
      if ((openMask >> u) & 1) continue;
      let hasMine = false;
      for (let j = 0; j < cList.length; j++) {
        if (configs[cList[j]][u]) { hasMine = true; break; }
      }
      if (!hasMine) {
        const buckets = new Map();
        for (let j = 0; j < cList.length; j++) {
          const c = cList[j];
          const d = digits[c][u];
          buckets.set(d, (buckets.get(d) || 0n) | (1n << BigInt(c)));
        }
        let wr = 0;
        const nextOpen = openMask | (1 << u);
        for (const subMask of buckets.values()) {
          wr += (popCountBig(subMask) / totalC) * solveState(subMask, nextOpen);
          if (aborted) return 0;
        }
        memo.set(key, wr);
        return wr;
      }
    }

    // 2. No 0% safe cell -> evaluate every uncertain unopened cell and take max win rate
    let bestWR = 0;
    for (let u = 0; u < A; u++) {
      if ((openMask >> u) & 1) continue;
      let safeCount = 0;
      const buckets = new Map();
      for (let j = 0; j < cList.length; j++) {
        const c = cList[j];
        if (!configs[c][u]) {
          safeCount++;
          const d = digits[c][u];
          buckets.set(d, (buckets.get(d) || 0n) | (1n << BigInt(c)));
        }
      }
      if (safeCount === 0) continue; // 100% mine in this state
      let wr = 0;
      const nextOpen = openMask | (1 << u);
      for (const subMask of buckets.values()) {
        wr += (popCountBig(subMask) / totalC) * solveState(subMask, nextOpen);
        if (aborted) return 0;
      }
      if (wr > bestWR) bestWR = wr;
      if (bestWR >= 0.999999) break;
    }

    memo.set(key, bestWR);
    return bestWR;
  };

  const fullCfgMask = (1n << BigInt(K)) - 1n;
  const cellWinRates = new Map();
  let bestLocal = -1;
  let bestWR = -1;
  let bestTieEntropy = -1;

  for (let u = 0; u < A; u++) {
    let safeCount = 0;
    const buckets = new Map();
    for (let c = 0; c < K; c++) {
      if (!configs[c][u]) {
        safeCount++;
        const d = digits[c][u];
        buckets.set(d, (buckets.get(d) || 0n) | (1n << BigInt(c)));
      }
    }
    if (safeCount === 0) continue;
    let wr = 0;
    let ent = 0;
    for (const subMask of buckets.values()) {
      const cnt = popCountBig(subMask);
      const q = cnt / safeCount;
      if (q > 0) ent -= q * Math.log2(q);
      wr += (cnt / K) * solveState(subMask, 1 << u);
      if (aborted) return null;
    }
    cellWinRates.set(activeCells[u], wr);
    if (wr > bestWR + 1e-9 || (Math.abs(wr - bestWR) <= 1e-9 && ent > bestTieEntropy)) {
      bestWR = wr;
      bestLocal = u;
      bestTieEntropy = ent;
    }
  }

  return {
    exact: true,
    winRate: Math.max(0, Math.min(1, bestWR)),
    bestIdx: bestLocal >= 0 ? activeCells[bestLocal] : -1,
    cellWinRates,
    configCount: K,
    configs,
    digits,
    activeCells,
    activeMap,
  };
}

/**
 * Counts isolated unavoidable symmetric deadlocks (e.g. isolated 50/50 components)
 * excluding the component containing `excludeIdx`, for mid/large endgame win-rate estimation.
 */
function findExtraIsolatedDeadlocks(board, solverRes, excludeIdx) {
  const { rows, cols, revealed } = board;
  const N = rows * cols;
  const getFrac = (idx) => {
    const info = solverRes.cells.get(idx);
    if (info) return info;
    return {
      num: solverRes.outsideMineWays,
      den: solverRes.totalConfigurations,
      certainty: solverRes.outsideProb.certainty,
      value: solverRes.outsideProb.value,
    };
  };
  const isActive = (idx) => !revealed[idx] && getFrac(idx).certainty !== 'mine';

  const visited = new Uint8Array(N);
  const visitedRev = new Uint8Array(N);
  let prod = 1.0;
  let deadlockCount = 0;
  let deadlockCells = 0;

  for (let start = 0; start < N; start++) {
    if (visited[start] || !isActive(start)) continue;
    const queue = [start];
    visited[start] = 1;
    const comp = [];
    let containsExclude = false;
    while (queue.length > 0) {
      const cur = queue.shift();
      comp.push(cur);
      if (cur === excludeIdx) containsExclude = true;
      for (const nb of getNeighborsList(cur, rows, cols)) {
        if (isActive(nb)) {
          if (!visited[nb]) {
            visited[nb] = 1;
            queue.push(nb);
          }
        } else if (revealed[nb] && !visitedRev[nb]) {
          visitedRev[nb] = 1;
          for (const rnb of getNeighborsList(nb, rows, cols)) {
            if (isActive(rnb) && !visited[rnb]) {
              visited[rnb] = 1;
              queue.push(rnb);
            }
          }
        }
      }
    }

    if (containsExclude || comp.length < 2 || comp.length > 8) continue;
    // Check if every cell in this small isolated component has identical uncertain probability
    const f0 = getFrac(comp[0]);
    if (f0.certainty !== 'uncertain') continue;
    let allEqual = true;
    for (let k = 1; k < comp.length; k++) {
      const fk = getFrac(comp[k]);
      if (fk.certainty !== 'uncertain' || fk.num * f0.den !== f0.num * fk.den) {
        allEqual = false;
        break;
      }
    }
    if (allEqual) {
      const p = f0.value / 100;
      prod *= Math.max(0.05, 1 - p);
      deadlockCount++;
      deadlockCells += comp.length;
    }
  }
  return { prod, deadlockCount, deadlockCells };
}

/**
 * Computes AI #1 recommended move (combining survival rate, 1-ply exact conditional
 * Shannon entropy, 1-ply progress probability P_prog, expected newly deduced 0% cells,
 * and exact/heuristic endgame win-rate estimation) when no 0% guaranteed safe cell exists.
 */
export function computeAIRecommendation(board, solverRes, options = {}) {
  const { rows, cols, totalMines, revealed, numbers } = board;
  const maxCandidates = options.maxCandidates ?? 10;
  const timeBudgetMs = options.timeBudgetMs ?? 45;

  if (!solverRes || !solverRes.hasRevealed || solverRes.safeCount > 0) {
    return null;
  }

  const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const N = rows * cols;
  const LOG2_9 = Math.log2(9);

  // Step 1: Attempt exact small-endgame Expectimax tree if configuration space is small
  const exactTree = solveExactSmallEndgame(board, solverRes);

  // Step 2: Gather candidate cells (lowest-risk L1/L2 + strategic corner/edge outside cells)
  const probOf = (idx) => {
    const info = solverRes.cells.get(idx);
    if (info) return info.value / 100;
    return solverRes.outsideProb ? solverRes.outsideProb.value / 100 : 0.2;
  };
  const certaintyOf = (idx) => {
    const info = solverRes.cells.get(idx);
    if (info) return info.certainty;
    return solverRes.outsideProb ? solverRes.outsideProb.certainty : 'uncertain';
  };

  const frontierCands = [];
  for (const [idx, info] of solverRes.cells.entries()) {
    if (info.certainty === 'uncertain') {
      frontierCands.push({ idx, risk: info.value / 100, layer: info.layer });
    }
  }
  frontierCands.sort((a, b) => a.risk - b.risk || a.layer - b.layer || a.idx - b.idx);

  const minRisk = solverRes.bestGuess
    ? solverRes.bestGuess.fmt.value / 100
    : (frontierCands.length > 0 ? frontierCands[0].risk : solverRes.outsideProb.value / 100);

  const selectedSet = new Set();
  const candidateList = [];
  const addCand = (idx, isOutside = false) => {
    if (idx < 0 || selectedSet.has(idx) || revealed[idx] || certaintyOf(idx) === 'mine') return;
    selectedSet.add(idx);
    candidateList.push({ idx, risk: probOf(idx), isOutside });
  };

  if (exactTree && exactTree.exact && exactTree.bestIdx >= 0) {
    addCand(exactTree.bestIdx, !solverRes.cells.has(exactTree.bestIdx));
  }

  for (const fc of frontierCands) {
    if (candidateList.length >= Math.max(4, maxCandidates - 2)) break;
    if (candidateList.length >= 4 && fc.risk > minRisk + 0.14) break;
    addCand(fc.idx, false);
  }

  // Add up to 2 strategic outside cells (prefer corner with 3 neighbors, then edge with 5)
  if (solverRes.outsideCount > 0 && solverRes.outsideProb.certainty === 'uncertain') {
    const outRisk = solverRes.outsideProb.value / 100;
    if (outRisk <= minRisk + 0.10 || candidateList.length < 3) {
      let bestCorner = -1;
      let bestEdge = -1;
      let bestInterior = -1;
      for (let i = 0; i < N; i++) {
        if (revealed[i] || solverRes.cells.has(i)) continue;
        const deg = getNeighborsList(i, rows, cols).length;
        if (deg <= 3 && bestCorner < 0) bestCorner = i;
        else if (deg <= 5 && bestEdge < 0) bestEdge = i;
        else if (bestInterior < 0) bestInterior = i;
        if (bestCorner >= 0 && bestEdge >= 0) break;
      }
      if (bestCorner >= 0) addCand(bestCorner, true);
      if (bestEdge >= 0 && candidateList.length < maxCandidates) addCand(bestEdge, true);
      else if (bestCorner < 0 && bestInterior >= 0 && candidateList.length < maxCandidates) addCand(bestInterior, true);
    }
  }

  if (candidateList.length === 0) return null;

  const p0 = solverRes.outsideProb ? solverRes.outsideProb.value / 100 : 0.2;
  const fallbackNextRisk = frontierCands.length >= 2
    ? Math.min(frontierCands[1].risk, Math.max(minRisk, p0))
    : Math.max(minRisk, p0);

  // Helper: fast Poisson-Binomial / Hypergeometric fallback for a candidate
  const evalFastApprox = (idx, risk, isOutside) => {
    const nbrs = getNeighborsList(idx, rows, cols);
    const hiddenUncertain = [];
    for (const nb of nbrs) {
      if (!revealed[nb] && certaintyOf(nb) === 'uncertain') hiddenUncertain.push(nb);
    }
    const k = hiddenUncertain.length;
    const survival = Math.max(0, 1 - risk);

    // Exact Hypergeometric for pure outside cells, or Poisson-Binomial for mixed neighbors
    let dist;
    if (isOutside && solverRes.outsideCount > k) {
      const U = Math.max(k + 1, solverRes.outsideCount - 1);
      const R = Math.max(0, Math.min(U, Math.round(U * p0)));
      dist = new Array(k + 1).fill(0);
      const logDen = logChoose(U, k);
      for (let v = 0; v <= k; v++) {
        if (v <= R && k - v <= U - R) {
          dist[v] = Math.exp(logChoose(R, v) + logChoose(U - R, k - v) - logDen);
        }
      }
    } else {
      dist = [1];
      for (const nb of hiddenUncertain) {
        const p = Math.max(0, Math.min(1, probOf(nb)));
        const next = new Array(dist.length + 1).fill(0);
        for (let j = 0; j < dist.length; j++) {
          next[j] += dist[j] * (1 - p);
          next[j + 1] += dist[j] * p;
        }
        dist = next;
      }
    }

    let entropy = 0;
    for (let v = 0; v < dist.length; v++) {
      if (dist[v] > 1e-12) entropy -= dist[v] * Math.log2(dist[v]);
    }
    const q0 = dist[0] || 0;
    const progressProb = k > 0 ? q0 : 0;
    const expectedNewSafe = k * q0;
    const twoStepSurvival = survival * (progressProb + (1 - progressProb) * (1 - fallbackNextRisk));
    const normEnt = entropy / LOG2_9;
    const aiScore = twoStepSurvival * (1 + 0.025 * normEnt + 0.015 * Math.log(1 + expectedNewSafe));

    return {
      idx,
      mineRisk: risk,
      survival,
      entropy,
      progressProb,
      expectedNewSafe,
      twoStepSurvival,
      aiScore,
      exact1Ply: isOutside,
      exactWinRate: exactTree ? exactTree.cellWinRates.get(idx) ?? null : null,
      isCorner: nbrs.length <= 3,
      isOutside,
    };
  };

  // Helper: exact 1-ply evaluation using exactTree configs OR exact BigInt solver
  const evalExact1Ply = (idx, risk, isOutside) => {
    const nbrs = getNeighborsList(idx, rows, cols);
    const touchesFrontier = nbrs.some((nb) => revealed[nb] || solverRes.cells.has(nb));
    if (isOutside && !touchesFrontier) {
      return evalFastApprox(idx, risk, true);
    }

    const survival = Math.max(0, 1 - risk);

    // Fast exact path if exactTree already enumerated all valid configs
    if (exactTree && exactTree.exact && exactTree.activeMap.has(idx)) {
      const u = exactTree.activeMap.get(idx);
      const { configs, digits, activeCells } = exactTree;
      const K = configs.length;
      const buckets = new Map();
      let safeTotal = 0;
      for (let c = 0; c < K; c++) {
        if (!configs[c][u]) {
          safeTotal++;
          const d = digits[c][u];
          if (!buckets.has(d)) buckets.set(d, []);
          buckets.get(d).push(c);
        }
      }
      if (safeTotal === 0) return evalFastApprox(idx, risk, isOutside);

      let entropy = 0;
      let progressProb = 0;
      let expectedNewSafe = 0;
      let expectedNextSurv = 0;

      for (const cArr of buckets.values()) {
        const q = cArr.length / safeTotal;
        if (q > 1e-12) entropy -= q * Math.log2(q);
        // Count newly guaranteed 0% safe cells in this digit branch
        let newSafe = 0;
        let minNextRisk = 1.0;
        for (let a = 0; a < activeCells.length; a++) {
          if (a === u) continue;
          let mCnt = 0;
          for (let j = 0; j < cArr.length; j++) mCnt += configs[cArr[j]][a];
          if (mCnt === 0) newSafe++;
          else if (mCnt < cArr.length) {
            const r = mCnt / cArr.length;
            if (r < minNextRisk) minNextRisk = r;
          }
        }
        if (newSafe > 0) {
          progressProb += q;
          expectedNewSafe += q * newSafe;
          expectedNextSurv += q * 1.0;
        } else {
          expectedNextSurv += q * (1 - (minNextRisk < 1 ? minNextRisk : fallbackNextRisk));
        }
      }

      const twoStepSurvival = survival * expectedNextSurv;
      const normEnt = entropy / LOG2_9;
      const aiScore = twoStepSurvival * (1 + 0.025 * normEnt + 0.015 * Math.log(1 + expectedNewSafe));
      return {
        idx,
        mineRisk: risk,
        survival,
        entropy,
        progressProb,
        expectedNewSafe,
        twoStepSurvival,
        aiScore,
        exact1Ply: true,
        exactWinRate: exactTree.cellWinRates.get(idx) ?? null,
        isCorner: nbrs.length <= 3,
        isOutside,
      };
    }

    // General exact 1-ply via BigInt totalConfigurations ratio
    let knownMines = 0;
    let uncertainCnt = 0;
    for (const nb of nbrs) {
      if (revealed[nb]) continue;
      const cert = certaintyOf(nb);
      if (cert === 'mine') knownMines++;
      else if (cert === 'uncertain') uncertainCnt++;
    }

    if (uncertainCnt === 0) {
      const twoStepSurvival = survival * (1 - fallbackNextRisk);
      return {
        idx,
        mineRisk: risk,
        survival,
        entropy: 0,
        progressProb: 0,
        expectedNewSafe: 0,
        twoStepSurvival,
        aiScore: twoStepSurvival,
        exact1Ply: true,
        exactWinRate: null,
        isCorner: nbrs.length <= 3,
        isOutside,
      };
    }

    const rev2 = revealed.slice();
    const num2 = numbers.slice();
    rev2[idx] = true;

    const branches = [];
    let sumWays = 0n;
    let allExact = true;

    for (let v = knownMines; v <= knownMines + uncertainCnt; v++) {
      if (nowMs() - tStart > timeBudgetMs) {
        allExact = false;
        break;
      }
      num2[idx] = v;
      const resV = solveMinesweeperProbabilities({
        rows,
        cols,
        totalMines,
        revealed: rev2,
        numbers: num2,
      });
      if (!resV.exact) {
        allExact = false;
        break;
      }
      if (resV.totalConfigurations > 0n) {
        sumWays += resV.totalConfigurations;
        const nextBestRisk = resV.safeCount > 0
          ? 0
          : (resV.bestGuess ? resV.bestGuess.fmt.value / 100 : fallbackNextRisk);
        branches.push({
          v,
          ways: resV.totalConfigurations,
          newSafe: resV.safeCount,
          nextBestRisk,
        });
      }
    }

    if (!allExact || sumWays === 0n) {
      return evalFastApprox(idx, risk, isOutside);
    }

    let entropy = 0;
    let progressProb = 0;
    let expectedNewSafe = 0;
    let expectedNextSurv = 0;
    const SCALE = 1000000n;

    for (const br of branches) {
      const q = Number((br.ways * SCALE) / sumWays) / 1000000;
      if (q > 1e-12) entropy -= q * Math.log2(q);
      if (br.newSafe > 0) {
        progressProb += q;
        expectedNewSafe += q * br.newSafe;
        expectedNextSurv += q * 1.0;
      } else {
        expectedNextSurv += q * (1 - br.nextBestRisk);
      }
    }

    const twoStepSurvival = survival * expectedNextSurv;
    const normEnt = entropy / LOG2_9;
    const aiScore = twoStepSurvival * (1 + 0.025 * normEnt + 0.015 * Math.log(1 + expectedNewSafe));

    return {
      idx,
      mineRisk: risk,
      survival,
      entropy,
      progressProb,
      expectedNewSafe,
      twoStepSurvival,
      aiScore,
      exact1Ply: true,
      exactWinRate: null,
      isCorner: nbrs.length <= 3,
      isOutside,
    };
  };

  const evaluated = [];
  const candidateMap = new Map();
  for (const c of candidateList) {
    const useExact = nowMs() - tStart <= timeBudgetMs;
    const ev = useExact ? evalExact1Ply(c.idx, c.risk, c.isOutside) : evalFastApprox(c.idx, c.risk, c.isOutside);
    evaluated.push(ev);
    candidateMap.set(ev.idx, ev);
  }

  // Pick AI #1 recommendation
  let best = evaluated[0];
  if (exactTree && exactTree.exact && exactTree.bestIdx >= 0 && candidateMap.has(exactTree.bestIdx)) {
    best = candidateMap.get(exactTree.bestIdx);
  } else {
    for (let i = 1; i < evaluated.length; i++) {
      const cur = evaluated[i];
      if (cur.aiScore > best.aiScore + 1e-9 || (Math.abs(cur.aiScore - best.aiScore) <= 1e-9 && cur.mineRisk < best.mineRisk)) {
        best = cur;
      }
    }
  }

  // Build concise human-readable reason comparing AI #1 vs pure lowest-risk pick
  const lowestIdx = solverRes.bestGuess ? solverRes.bestGuess.idx : best.idx;
  const differsFromLowest = best.idx !== lowestIdx;
  let reason = '';
  if (exactTree && exactTree.exact) {
    reason = differsFromLowest
      ? `精确残局树最优：虽雷率略高，但通关胜率 ${(exactTree.winRate * 100).toFixed(2)}% 高于最低雷率格`
      : `精确残局树最优解：理论最高通关胜率 ${(exactTree.winRate * 100).toFixed(2)}%`;
  } else if (differsFromLowest) {
    reason = `破局力更强：点开后 ${(best.progressProb * 100).toFixed(0)}% 概率立刻出 0% 安全格（熵 ${best.entropy.toFixed(2)} bit），两步生还率优于纯最低雷率格`;
  } else if (best.isCorner && best.isOutside) {
    reason = `外层角落优选：3 邻格出 0 开片概率 ${(best.progressProb * 100).toFixed(0)}%，兼顾低风险与破局收益`;
  } else {
    reason = `综合最优：生还率 ${(best.survival * 100).toFixed(1)}% · 破局率 ${(best.progressProb * 100).toFixed(0)}% · 信息熵 ${best.entropy.toFixed(2)} bit`;
  }

  // Step 4: Exact or Heuristic Endgame Win-Rate Estimation
  let winRateInfo;
  if (exactTree && exactTree.exact) {
    const pct = exactTree.winRate * 100;
    winRateInfo = {
      exact: true,
      value: pct,
      label: `${pct.toFixed(2)}%`,
      method: 'exact_tree',
      configCount: exactTree.configCount,
      deadlockCount: 0,
    };
  } else {
    let unrevealedCnt = 0;
    let certainMineCnt = 0;
    for (let i = 0; i < N; i++) {
      if (!revealed[i]) {
        unrevealedCnt++;
        if (certaintyOf(i) === 'mine') certainMineCnt++;
      }
    }
    const { prod: deadlockProd, deadlockCount, deadlockCells } = findExtraIsolatedDeadlocks(board, solverRes, best.idx);
    const activeUnknown = Math.max(0, unrevealedCnt - certainMineCnt - deadlockCells - Math.round(best.expectedNewSafe));
    const estExtraGuesses = Math.max(0, (activeUnknown - 8) / 30);
    const eta = 0.75;
    const rawEst = best.twoStepSurvival * deadlockProd * Math.pow(Math.max(0.05, 1 - eta * p0), estExtraGuesses);
    const pct = Math.max(0.1, Math.min(99.9, rawEst * 100));
    winRateInfo = {
      exact: false,
      value: pct,
      label: `~${pct.toFixed(1)}%`,
      method: 'heuristic',
      deadlockCount,
      estExtraGuesses,
    };
  }

  return {
    best,
    reason,
    differsFromLowest,
    winRate: winRateInfo,
    candidates: candidateMap,
    evaluatedCount: evaluated.length,
    elapsedMs: nowMs() - tStart,
  };
}

