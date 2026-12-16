/**
 * Unit tests for #593 same-SKU PO lines. Callers: PO form + writers.
 */
import { describe, expect, it } from "vitest";
import { hargaSamaBaru, temukanBarisGanda } from "./baris-ganda";

describe("temukanBarisGanda", () => {
  it("refuses same key + same price", () => {
    const { hargaSama, hargaBeda } = temukanBarisGanda([
      { itemId: "a", variantSku: " S ", price: 1000.004, baris: 1, label: "SKU-A" },
      { itemId: "a", variantSku: "S", price: 1000, baris: 2, label: "SKU-A" },
    ]);
    expect(hargaSama).toHaveLength(1);
    expect(hargaBeda).toHaveLength(0);
    expect(hargaSama[0]).toMatchObject({ barisA: 1, barisB: 2, priceA: 1000, priceB: 1000 });
  });

  it("allows same key + different price", () => {
    const { hargaSama, hargaBeda } = temukanBarisGanda([
      { itemId: "a", variantSku: null, price: 1000, baris: 1 },
      { itemId: "a", variantSku: "", price: 1100, baris: 2 },
    ]);
    expect(hargaSama).toHaveLength(0);
    expect(hargaBeda).toHaveLength(1);
  });

  it("different variants are never duplicates", () => {
    const r = temukanBarisGanda([
      { itemId: "a", variantSku: "M", price: 1000, baris: 1 },
      { itemId: "a", variantSku: "L", price: 1000, baris: 2 },
    ]);
    expect(r.hargaSama).toHaveLength(0);
    expect(r.hargaBeda).toHaveLength(0);
  });
});

describe("hargaSamaBaru", () => {
  it("allows legacy same-price duplicates that were already present", () => {
    const lama = [
      { itemId: "a", price: 1000, baris: 1 },
      { itemId: "a", price: 1000, baris: 2 },
    ];
    const baru = [
      { itemId: "a", price: 1000, baris: 1 },
      { itemId: "a", price: 1000, baris: 2 },
      { itemId: "b", price: 500, baris: 3 },
    ];
    expect(hargaSamaBaru(lama, baru)).toHaveLength(0);
  });

  it("refuses a newly introduced same-price duplicate", () => {
    const lama = [{ itemId: "a", price: 1000, baris: 1 }];
    const baru = [
      { itemId: "a", price: 1000, baris: 1 },
      { itemId: "a", price: 1000, baris: 2 },
    ];
    expect(hargaSamaBaru(lama, baru)).toHaveLength(1);
  });
});
