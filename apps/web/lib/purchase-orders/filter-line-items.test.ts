import { describe, expect, it } from "vitest";
import { filterPoLineItems, type PoLineSearchItem } from "./filter-line-items";
import { hitungTotalPo } from "./ppn";

const ITEMS: PoLineSearchItem[] = [
  {
    id: "item-1",
    sku: "FAB-KATUN-30S",
    nameId: "Kain Katun Combed 30s Premium Super Lembut Lebar 180cm",
    nameEn: "Premium Soft Cotton Combed 30s Fabric 180cm",
    variants: [
      { sku: "FAB-KATUN-30S-MRH", warna: "Merah Marun", pantone: "19-1655 TCX" },
      { sku: "FAB-KATUN-30S-HTM", warna: "Hitam Pekat", pantone: "19-4005 TCX" },
    ],
  },
  {
    id: "item-2",
    sku: "ACC-KNC-15MM",
    nameId: "Kancing Kemeja Mutiara 15mm",
    nameEn: "Pearl Shirt Button 15mm",
    variants: [{ sku: "ACC-KNC-15MM-PTH", warna: "Putih Tulang" }],
  },
  {
    id: "item-3",
    sku: "BNT-ELASTIS-2CM",
    nameId: "Karet Elastis Pinggang 2cm",
    nameEn: "Waist Elastic Band 2cm",
  },
];

const ITEMS_BY_ID = new Map(ITEMS.map((item) => [item.id, item]));

const LINES = [
  { id: "line-0", itemId: "item-1", variantSku: "FAB-KATUN-30S-MRH", qty: 50, price: 85000, ppnIncluded: true, notes: "urgent batch A" },
  { id: "line-1", itemId: "item-1", variantSku: "FAB-KATUN-30S-HTM", qty: 30, price: 85000, ppnIncluded: true, notes: "" },
  { id: "line-2", itemId: "item-2", variantSku: "ACC-KNC-15MM-PTH", qty: 500, price: 450, ppnIncluded: false, notes: "kancing cadangan" },
  { id: "line-3", itemId: "item-3", variantSku: undefined, qty: 100, price: 2500, ppnIncluded: true, notes: "" },
  { id: "line-4", itemId: "", variantSku: undefined, qty: 0, price: 0, ppnIncluded: true, notes: "" },
];

describe("filterPoLineItems", () => {
  it("returns all lines with original indices when query is blank", () => {
    const res = filterPoLineItems(LINES, ITEMS_BY_ID, "   ");
    expect(res).toHaveLength(LINES.length);
    expect(res.map((r) => r.index)).toEqual([0, 1, 2, 3, 4]);
  });

  it("matches by item SKU or Indonesian/English name", () => {
    expect(filterPoLineItems(LINES, ITEMS_BY_ID, "ACC-KNC").map((r) => r.line.id)).toEqual(["line-2"]);
    expect(filterPoLineItems(LINES, ITEMS_BY_ID, "karet elastis").map((r) => r.line.id)).toEqual(["line-3"]);
    expect(filterPoLineItems(LINES, ITEMS_BY_ID, "cotton fabric").map((r) => r.line.id)).toEqual(["line-0", "line-1"]);
  });

  it("matches by variant SKU, variant colour attribute, or Pantone code", () => {
    expect(filterPoLineItems(LINES, ITEMS_BY_ID, "marun").map((r) => r.line.id)).toEqual(["line-0"]);
    expect(filterPoLineItems(LINES, ITEMS_BY_ID, "19-4005").map((r) => r.line.id)).toEqual(["line-1"]);
    expect(filterPoLineItems(LINES, ITEMS_BY_ID, "katun hitam").map((r) => r.line.id)).toEqual(["line-1"]);
  });

  it("matches by line notes and preserves original line index", () => {
    const res = filterPoLineItems(LINES, ITEMS_BY_ID, "cadangan");
    expect(res).toHaveLength(1);
    expect(res[0].line.id).toBe("line-2");
    expect(res[0].index).toBe(2);
  });

  it("does not mutate source lines or change document totals", () => {
    const beforeTotal = hitungTotalPo(LINES, 11);
    const snapshot = structuredClone(LINES);

    const filtered = filterPoLineItems(LINES, ITEMS_BY_ID, "kancing");
    expect(filtered).toHaveLength(1);
    expect(LINES).toEqual(snapshot);

    const afterTotal = hitungTotalPo(LINES, 11);
    expect(afterTotal).toEqual(beforeTotal);
  });

  it("returns empty array when nothing matches", () => {
    expect(filterPoLineItems(LINES, ITEMS_BY_ID, "tidak-ada-xyz")).toEqual([]);
  });

  it("matches the colour when variants are stored as JSON text with upper-case keys", () => {
    const item: PoLineSearchItem = {
      id: "item-x",
      sku: "FAB-X",
      nameId: "Kain X",
      nameEn: "Fabric X",
      variants: JSON.stringify([{ SKU: "FAB-X-01", warna: "Biru Laut" }]),
    };
    const lines = [{ id: "a", itemId: "item-x", variantSku: "FAB-X-01" }];
    expect(filterPoLineItems(lines, new Map([[item.id, item]]), "biru")).toHaveLength(1);
  });
});
