import { describe, expect, it } from "vitest";
import { fabricShortfalls, roundFabricQty } from "./fabric-gate";

describe("fabricShortfalls (#576)", () => {
  it("judges on-hand only when the fabric has no rolls in the system", () => {
    const short = fabricShortfalls({
      needs: [{ itemId: "k1", itemName: "Kain Hitam", colorId: "c1", colorName: "Hitam", qty: 100 }],
      rolls: [],
      onHandByItem: { k1: 40 },
      itemsWithRollsInSystem: [],
    });
    expect(short).toEqual([
      {
        itemId: "k1",
        itemName: "Kain Hitam",
        colorId: null,
        colorName: null,
        need: 100,
        shortfall: 60,
        reason: "stock",
      },
    ]);
  });

  it("treats missing roll allocation as short when the fabric has rolls in the system", () => {
    const short = fabricShortfalls({
      needs: [{ itemId: "k1", itemName: "Kain", colorId: "c1", colorName: "Hitam", qty: 50 }],
      rolls: [],
      onHandByItem: { k1: 100 },
      itemsWithRollsInSystem: ["k1"],
    });
    expect(short).toEqual([
      expect.objectContaining({ reason: "rolls", shortfall: 50, need: 50, colorId: "c1" }),
    ]);
  });

  it("passes when rolls and stock cover the colour need", () => {
    expect(
      fabricShortfalls({
        needs: [{ itemId: "k1", itemName: "Kain", colorId: "c1", qty: 40 }],
        rolls: [{ itemId: "k1", colorId: "c1", rollRef: "R1", qty: 40 }],
        onHandByItem: { k1: 40 },
        itemsWithRollsInSystem: ["k1"],
      }),
    ).toEqual([]);
  });

  it("sums colour needs for stock — two colours of 60 fail with 100 on hand", () => {
    const short = fabricShortfalls({
      needs: [
        { itemId: "k1", itemName: "Kain", colorId: "c1", colorName: "Hitam", qty: 60 },
        { itemId: "k1", itemName: "Kain", colorId: "c2", colorName: "Abu", qty: 60 },
      ],
      rolls: [
        { itemId: "k1", colorId: "c1", rollRef: "R1", qty: 60 },
        { itemId: "k1", colorId: "c2", rollRef: "R2", qty: 60 },
      ],
      onHandByItem: { k1: 100 },
      itemsWithRollsInSystem: ["k1"],
    });
    expect(short).toEqual([
      {
        itemId: "k1",
        itemName: "Kain",
        colorId: null,
        colorName: null,
        need: 120,
        shortfall: 20,
        reason: "stock",
      },
    ]);
  });

  it("reports a roll gap for one colour only when the other colour's rolls cover it", () => {
    const short = fabricShortfalls({
      needs: [
        { itemId: "k1", itemName: "Kain", colorId: "c1", colorName: "Hitam", qty: 50 },
        { itemId: "k1", itemName: "Kain", colorId: "c2", colorName: "Abu", qty: 40 },
      ],
      rolls: [
        { itemId: "k1", colorId: "c1", rollRef: "R1", qty: 20 },
        { itemId: "k1", colorId: "c2", rollRef: "R2", qty: 40 },
      ],
      onHandByItem: { k1: 100 },
      itemsWithRollsInSystem: ["k1"],
    });
    expect(short).toEqual([
      expect.objectContaining({ reason: "rolls", colorId: "c1", shortfall: 30, need: 50 }),
    ]);
  });

  it("ignores a sub-2dp rounding tail so it does not block publish", () => {
    expect(roundFabricQty(10.001)).toBe(10);
    expect(
      fabricShortfalls({
        needs: [{ itemId: "k1", itemName: "Kain", colorId: "c1", qty: 10.004 }],
        rolls: [],
        onHandByItem: { k1: 10 },
        itemsWithRollsInSystem: [],
      }),
    ).toEqual([]);
  });
});
