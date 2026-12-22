import { describe, expect, it } from "vitest";
import { fabricShortfalls, roundFabricQty } from "./fabric-gate";

describe("fabricShortfalls (#576)", () => {
  it("reports a fabric whose stock is below its total need", () => {
    expect(
      fabricShortfalls({
        needs: [{ itemId: "k1", itemName: "Kain Hitam", qty: 100 }],
        onHandByItem: new Map([["k1", 40]]),
      }),
    ).toEqual([{ itemId: "k1", itemName: "Kain Hitam", need: 100, shortfall: 60 }]);
  });

  it("sums needs of one fabric — two of 60 fail with 100 on hand", () => {
    const needs = [
      { itemId: "k1", itemName: "Kain", qty: 60 },
      { itemId: "k1", itemName: "Kain", qty: 60 },
    ];
    expect(fabricShortfalls({ needs, onHandByItem: new Map([["k1", 100]]) })).toEqual([
      { itemId: "k1", itemName: "Kain", need: 120, shortfall: 20 },
    ]);
    expect(fabricShortfalls({ needs, onHandByItem: new Map([["k1", 120]]) })).toEqual([]);
  });

  it("ignores a sub-2dp rounding tail so it does not block publish", () => {
    expect(roundFabricQty(10.001)).toBe(10);
    expect(
      fabricShortfalls({
        needs: [{ itemId: "k1", itemName: "Kain", qty: 10.004 }],
        onHandByItem: new Map([["k1", 10]]),
      }),
    ).toEqual([]);
  });
});
