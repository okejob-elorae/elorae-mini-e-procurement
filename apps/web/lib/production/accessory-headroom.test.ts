import { describe, expect, it } from "vitest";
import {
  accessoryHeadroom,
  accessoryHeadroomPerItem,
  isOverIssued,
  qtyPerItem,
  sumIssuedForItem,
  sumIssuedForKey,
} from "./accessory-headroom";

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

describe("accessoryHeadroomPerItem", () => {
  const events = [
    { stepId: "sew", disposition: "OK" as const, qtyConfirmed: 100, kind: "HANDOFF" as const },
    { stepId: "sew", disposition: "OK" as const, qtyConfirmed: 50, kind: "HANDOFF" as const, voidedAt: new Date() },
  ];

  it("sums issued − returned over ALL suppliers on the WO; voided OK excluded", () => {
    const out = accessoryHeadroomPerItem({
      planLines: [line],
      stepIds: ["sew"],
      events,
      issued: [
        { itemId: "btn", supplierId: "a", qty: 300 },
        { itemId: "btn", supplierId: "b", qty: 400 },
      ],
      returned: [{ itemId: "btn", supplierId: "a", qty: 50 }],
    });
    // 100 OK × 4 = 400 − ((300 + 400) − 50) = −250
    expect(out.get("btn")).toBe(-250);
  });

  it("does not hand the full allowance to a second receiver", () => {
    const args = {
      planLines: [line],
      stepIds: ["sew"],
      events: [{ stepId: "sew", disposition: "OK" as const, qtyConfirmed: 1000, kind: "HANDOFF" as const }],
      issued: [{ itemId: "btn", supplierId: "a", qty: 4000 }],
      returned: [] as Array<{ itemId: string; supplierId: string; qty: number }>,
    };
    // A already took the full 4000; B must see 0 remaining, not another 4000.
    expect(accessoryHeadroomPerItem(args).get("btn")).toBe(0);
  });

  it("an unlock pointer naming no step on this WO is ungated", () => {
    const out = accessoryHeadroomPerItem({
      planLines: [line],
      stepIds: ["other"],
      events,
      issued: [],
      returned: [],
    });
    expect(out.get("btn")).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("qtyPerItem", () => {
  it("sums duplicate rows of one item so they share one allowance", () => {
    const out = qtyPerItem([
      { itemId: "btn", qty: 2 },
      { itemId: "zip", qty: 1 },
      { itemId: "btn", qty: 3 },
    ]);
    expect(out.get("btn")).toBe(5);
    expect(out.get("zip")).toBe(1);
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

describe("sumIssuedForItem", () => {
  it("sums one item across every supplier", () => {
    expect(
      sumIssuedForItem(
        [
          { itemId: "btn", supplierId: "a", qty: 100 },
          { itemId: "btn", supplierId: "b", qty: 50 },
          { itemId: "zip", supplierId: "a", qty: 9 },
        ],
        "btn"
      )
    ).toBe(150);
  });
});
