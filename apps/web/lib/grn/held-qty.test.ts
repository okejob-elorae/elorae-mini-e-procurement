import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { agregatHeldDariBaris, heldUntukKunci } from "./held-qty";
import { hitungKelebihanTerhadapPosted } from "./bangun-baris-terima";

describe("agregatHeldDariBaris", () => {
  it("sums by SKU key only", () => {
    const a = agregatHeldDariBaris([
      { itemId: "i1", variantSku: null, qty: 10 },
      { itemId: "i1", variantSku: "", qty: 5 },
      { itemId: "i2", variantSku: "V", qty: 3 },
    ]);
    expect(a.get("i1\t")!.toNumber()).toBe(15);
    expect(a.get("i2\tV")!.toNumber()).toBe(3);
  });
});

describe("heldUntukKunci", () => {
  it("reads the key map", () => {
    const held = new Map([["i1\t", new Decimal(3)]]);
    expect(heldUntukKunci(held, "i1", null).toNumber()).toBe(3);
    expect(heldUntukKunci(held, "i1", "").toNumber()).toBe(3);
    expect(heldUntukKunci(held, "x", null).toNumber()).toBe(0);
  });
});

describe("hitungKelebihanTerhadapPosted", () => {
  const t0 = new Date("2026-01-01T00:00:00Z");
  it("returns excess over posted remaining capacity", () => {
    const lebih = hitungKelebihanTerhadapPosted(
      [
        {
          itemId: "i1",
          variantKey: null,
          variantSku: null,
          qty: 80,
          formUnitCost: 10,
          itemType: "ACCESSORIES",
          uomId: "u",
          overReceiveThreshold: null,
          overReceiveTolerancePercent: null,
          rolls: [],
        },
      ],
      [
        {
          id: "p1",
          itemId: "i1",
          variantSku: null,
          qty: 100,
          receivedQty: 40,
          price: 10,
          lineNo: 1,
          createdAt: t0,
        },
      ],
    );
    expect(lebih).toHaveLength(1);
    expect(lebih[0]!.qty).toBe(20);
  });

  it("is empty when within remaining", () => {
    const lebih = hitungKelebihanTerhadapPosted(
      [
        {
          itemId: "i1",
          variantKey: null,
          variantSku: null,
          qty: 50,
          formUnitCost: 10,
          itemType: "ACCESSORIES",
          uomId: "u",
          overReceiveThreshold: null,
          overReceiveTolerancePercent: null,
          rolls: [],
        },
      ],
      [
        {
          id: "p1",
          itemId: "i1",
          variantSku: null,
          qty: 100,
          receivedQty: 40,
          price: 10,
          lineNo: 1,
          createdAt: t0,
        },
      ],
    );
    expect(lebih).toHaveLength(0);
  });
});
