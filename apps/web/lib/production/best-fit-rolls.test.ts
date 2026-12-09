import { describe, expect, it } from "vitest";
import {
  BEST_FIT_NODE_BUDGET,
  bestFitRollAllocation,
  greedyRollCover,
  type RollCandidate,
} from "./best-fit-rolls";

function rolls(lengths: number[]): RollCandidate[] {
  return lengths.map((remainingLength, i) => ({
    id: `id-${i}`,
    rollCode: `R${i}`,
    rollRef: `R${i}`,
    remainingLength,
  }));
}

describe("bestFitRollAllocation (#577)", () => {
  it("picks an exact single-roll cover when one exists", () => {
    const result = bestFitRollAllocation(rolls([120, 100, 80]), 100);
    expect(result).toMatchObject({
      totalAllocated: 100,
      waste: 0,
      unallocated: 0,
    });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0].rollCode).toBe("R1");
  });

  it("returns every roll when stock is short", () => {
    const result = bestFitRollAllocation(rolls([40, 30]), 100);
    expect(result).toMatchObject({
      totalAllocated: 70,
      waste: 0,
      unallocated: 30,
    });
    expect(result.selected).toHaveLength(2);
  });

  it("greedy seed covers before search when stock is enough", () => {
    const available = rolls([100, 90, 80, 70]).sort((a, b) => b.remainingLength - a.remainingLength);
    const g = greedyRollCover(available, 150);
    expect(g).not.toBeNull();
    expect(g!.sum).toBeGreaterThanOrEqual(150);
  });

  it("finishes a pathological ~40-roll pool well under a second (was multi-minute)", () => {
    // Same shape as the #577 bench: filter caps at ~40; similar lengths need many rolls.
    const pool = rolls(Array.from({ length: 40 }, (_, i) => 100 + (i % 7)));
    const t0 = performance.now();
    const result = bestFitRollAllocation(pool, 1500);
    const ms = performance.now() - t0;

    expect(result.unallocated).toBe(0);
    expect(result.totalAllocated).toBeGreaterThanOrEqual(1500);
    expect(result.waste).toBe(result.totalAllocated - 1500);
    // Greedy alone is 1575; seeded B&B should not be worse than greedy.
    expect(result.totalAllocated).toBeLessThanOrEqual(1575);
    expect(ms).toBeLessThan(500);
  });

  it("respects a tiny node budget by returning at least the greedy cover", () => {
    const pool = rolls(Array.from({ length: 40 }, (_, i) => 100 + (i % 7)));
    const greedy = greedyRollCover(
      pool.filter((r) => r.remainingLength > 0).sort((a, b) => b.remainingLength - a.remainingLength),
      1500,
    );
    expect(greedy).not.toBeNull();

    const result = bestFitRollAllocation(pool, 1500, 50);
    expect(result.unallocated).toBe(0);
    expect(result.totalAllocated).toBeGreaterThanOrEqual(1500);
    expect(result.totalAllocated).toBeLessThanOrEqual(greedy!.sum);
  });

  it("default budget constant stays intentional", () => {
    expect(BEST_FIT_NODE_BUDGET).toBe(200_000);
  });
});
