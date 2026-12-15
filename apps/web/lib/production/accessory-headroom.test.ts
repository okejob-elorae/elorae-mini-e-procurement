import { describe, expect, it } from "vitest";
import { accessoryHeadroom, isOverIssued, sumIssuedForKey } from "./accessory-headroom";

const line = {
  itemId: "btn",
  itemType: "ACCESSORIES",
  qtyRequired: 4,
  wastePercent: 0,
  unlockAfterStepId: "sew",
};

describe("accessoryHeadroom", () => {
  it("1000 sew × BOM 4 → 4000 headroom before any issue", () => {
    expect(accessoryHeadroom({ planLine: line, unlockOkQty: 1000, issuedQty: 0 })).toBe(4000);
  });

  it("rounds once cumulatively (ceil of product), not per event", () => {
    // 10.2 OK × 1.5 × 1.1 = 16.83 → ceil 17
    expect(
      accessoryHeadroom({
        planLine: { ...line, qtyRequired: 1.5, wastePercent: 10 },
        unlockOkQty: 10.2,
        issuedQty: 0,
      })
    ).toBe(17);
  });

  it("subtracts issued; negative = over-issued", () => {
    expect(accessoryHeadroom({ planLine: line, unlockOkQty: 1000, issuedQty: 4100 })).toBe(-100);
    expect(isOverIssued(-100)).toBe(true);
  });

  it("ungated / non-accessory → infinite headroom", () => {
    expect(
      accessoryHeadroom({
        planLine: { ...line, unlockAfterStepId: null },
        unlockOkQty: 0,
        issuedQty: 0,
      })
    ).toBe(Number.POSITIVE_INFINITY);
    expect(
      accessoryHeadroom({
        planLine: { ...line, itemType: "FABRIC" },
        unlockOkQty: 0,
        issuedQty: 0,
      })
    ).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("sumIssuedForKey", () => {
  it("sums per item+supplier", () => {
    expect(
      sumIssuedForKey(
        [
          { itemId: "btn", supplierId: "a", qty: 100 },
          { itemId: "btn", supplierId: "b", qty: 50 },
          { itemId: "btn", supplierId: "a", qty: 25 },
        ],
        "btn",
        "a"
      )
    ).toBe(125);
  });
});
