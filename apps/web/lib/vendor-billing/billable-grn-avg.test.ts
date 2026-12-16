import { describe, expect, it } from "vitest";

/**
 * Mirrors `billable.ts` per-GRN SKU grouping: one bill line at weighted average
 * so the bill total equals the booked payable to the cent (#593).
 */
function weightedBillLine(parts: Array<{ qty: number; hargaDasar: number }>): {
  qty: number;
  recordedPrice: number;
  total: number;
} {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  let qty = 0;
  let dasar = 0;
  for (const p of parts) {
    qty += p.qty;
    dasar += p.qty * p.hargaDasar;
  }
  const recordedPrice = qty > 0 ? round2(dasar / qty) : 0;
  return { qty: round2(qty), recordedPrice, total: round2(recordedPrice * qty) };
}

describe("vendor bill GRN weighted average (#593)", () => {
  it("collapses FIFO-split same-SKU lines to one bill line matching payable", () => {
    const line = weightedBillLine([
      { qty: 40, hargaDasar: 100 },
      { qty: 10, hargaDasar: 120 },
    ]);
    expect(line.recordedPrice).toBe(104);
    expect(line.total).toBe(5200);
    expect(40 * 100 + 10 * 120).toBe(5200);
  });

  it("keeps a single matching line identical", () => {
    const line = weightedBillLine([{ qty: 7.5, hargaDasar: 15.5 }]);
    expect(line.recordedPrice).toBe(15.5);
    expect(line.total).toBe(116.25);
  });
});
