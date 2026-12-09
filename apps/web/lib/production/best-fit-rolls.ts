/**
 * Whole-roll best-fit for WO Suggest best-fit (#577).
 *
 * Unseeded branch-and-bound over ~40 similar-length rolls can burn minutes of CPU
 * (measured: 40×~100-length rolls, need 1500 → still improving after 10s / 250M nodes).
 * Seed with a greedy cover and cap the search so the server action always returns quickly;
 * when the budget runs out, return the best cover found so far (at least the greedy one).
 */

export type RollCandidate = {
  id: string;
  rollCode: string;
  rollRef: string;
  remainingLength: number;
};

export type RollAllocationResult = {
  selected: Array<{ rollId: string; rollCode: string; rollRef: string; qty: number }>;
  totalAllocated: number;
  waste: number;
  unallocated: number;
};

/** Soft cap: enough for exact small pools; aborts pathological pools in a few ms. */
export const BEST_FIT_NODE_BUDGET = 200_000;

function resultFromMask(
  available: RollCandidate[],
  mask: boolean[],
  totalAllocated: number,
  requiredQty: number,
): RollAllocationResult {
  const selected = available
    .filter((_, i) => mask[i])
    .map((r) => ({
      rollId: r.id,
      rollCode: r.rollCode,
      rollRef: r.rollRef,
      qty: r.remainingLength,
    }));
  return {
    selected,
    totalAllocated,
    waste: Math.max(0, totalAllocated - requiredQty),
    unallocated: Math.max(0, requiredQty - totalAllocated),
  };
}

function allRollsResult(available: RollCandidate[], requiredQty: number): RollAllocationResult {
  const totalAvailable = available.reduce((s, r) => s + r.remainingLength, 0);
  return resultFromMask(
    available,
    available.map(() => true),
    totalAvailable,
    requiredQty,
  );
}

/** Largest-first cover — initial upper bound for waste (and fallback if search is capped). */
export function greedyRollCover(
  available: RollCandidate[],
  requiredQty: number,
): { sum: number; mask: boolean[] } | null {
  let sum = 0;
  const mask = available.map(() => false);
  for (let i = 0; i < available.length; i++) {
    mask[i] = true;
    sum += available[i].remainingLength;
    if (sum >= requiredQty) return { sum, mask };
  }
  return null;
}

/**
 * Minimum-waste whole-roll subset (≥ requiredQty). Sync + pure so specs can time it without
 * going through a Server Action.
 */
export function bestFitRollAllocation(
  rolls: RollCandidate[],
  requiredQty: number,
  nodeBudget: number = BEST_FIT_NODE_BUDGET,
): RollAllocationResult {
  const available = rolls
    .filter((r) => r.remainingLength > 0)
    .sort((a, b) => b.remainingLength - a.remainingLength);

  const totalAvailable = available.reduce((s, r) => s + r.remainingLength, 0);
  const n = available.length;

  if (totalAvailable < requiredQty) {
    return allRollsResult(available, requiredQty);
  }

  if (totalAvailable === requiredQty) {
    return allRollsResult(available, requiredQty);
  }

  const suffixSum = new Array<number>(n + 1);
  suffixSum[n] = 0;
  for (let i = n - 1; i >= 0; i--) {
    suffixSum[i] = suffixSum[i + 1] + available[i].remainingLength;
  }

  const greedy = greedyRollCover(available, requiredQty);
  let bestSum = greedy ? greedy.sum : Infinity;
  const bestMask = greedy ? greedy.mask.slice() : new Array<boolean>(n).fill(false);
  const currentMask = new Array<boolean>(n).fill(false);
  let nodes = 0;
  let capped = false;

  function search(index: number, currentSum: number): void {
    nodes += 1;
    if (nodes > nodeBudget) {
      capped = true;
      return;
    }
    if (currentSum >= requiredQty) {
      if (currentSum < bestSum) {
        bestSum = currentSum;
        for (let i = 0; i < n; i++) bestMask[i] = currentMask[i];
      }
      return;
    }
    if (index >= n) return;
    if (currentSum + suffixSum[index] < requiredQty) return;
    if (currentSum >= bestSum) return;

    const rollQty = available[index].remainingLength;
    // Include cannot beat bestSum → skip that branch.
    if (currentSum + rollQty < bestSum) {
      currentMask[index] = true;
      search(index + 1, currentSum + rollQty);
      if (capped) return;
      currentMask[index] = false;
    }
    search(index + 1, currentSum);
  }

  search(0, 0);

  if (bestSum === Infinity) {
    return allRollsResult(available, requiredQty);
  }

  return resultFromMask(available, bestMask, bestSum, requiredQty);
}
