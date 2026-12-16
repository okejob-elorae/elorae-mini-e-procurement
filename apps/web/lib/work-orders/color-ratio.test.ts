import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { buildVariantMix } from "@/lib/production/scoped-bom";
import {
  evenRatios,
  fabricsForColor,
  formatRatioPercent,
  groupVariantsByColor,
  piecesFromColorFabrics,
  piecesFromPlannedRatios,
  piecesToRatioRows,
  roundRatioPercent,
  splitPiecesByRatio,
  storeRatioPercent,
  weightsFromPieces,
  type FabricRuleRow,
  type VariantAxisRow,
} from "./color-ratio";

const row = (variantSku: string, colorKey: string, size: string | null): VariantAxisRow => ({
  variantSku,
  colorKey,
  colorName: colorKey,
  size,
});

describe("colour-first WO ratio (#410)", () => {
  it("groups variants by colour and orders sizes like garments", () => {
    const groups = groupVariantsByColor([
      row("40-L", "black", "L"),
      row("40-M", "black", "M"),
      row("41-S", "grey", "S"),
      row("40-S", "black", "S"),
      row("40-XL", "black", "XL"),
      row("40-X", "black", null),
    ]);
    expect(groups.map((g) => g.colorKey)).toEqual(["black", "grey"]);
    expect(groups[0].variants.map((v) => v.variantSku)).toEqual(["40-S", "40-M", "40-L", "40-XL", "40-X"]);
  });

  it("splits evenly in whole percents summing to 100", () => {
    expect(evenRatios(["a", "b", "c"]).map((r) => r.ratioPercent)).toEqual([34, 33, 33]);
    expect(evenRatios([])).toEqual([]);
  });
});

describe("WO ratio percent display (#578)", () => {
  it("rounds IEEE residue to 2dp", () => {
    expect(roundRatioPercent(100 / 3)).toBe(33.33);
    expect(roundRatioPercent(33.333333333333336)).toBe(33.33);
    expect(roundRatioPercent(34)).toBe(34);
  });

  it("formats without float garbage", () => {
    expect(formatRatioPercent(100 / 3)).toBe("33.33");
    expect(formatRatioPercent(33.333333333333336)).toBe("33.33");
    expect(formatRatioPercent(34)).toBe("34");
    expect(formatRatioPercent(33.3)).toBe("33.3");
  });
});

describe("size ratio and fabric pcs (#576)", () => {
  const kain = (o: Partial<FabricRuleRow>): FabricRuleRow => ({
    materialId: "k1", materialName: "Kain A", materialType: "FABRIC", colorId: null, size: null, qtyRequired: 1, wastePercent: 0, ...o,
  });
  const satu = [{ key: "M", size: "M", weight: 1 }];

  it("floors fabric qty by per-piece consumption including waste, without float loss", () => {
    const pcs = (qty: number, qtyRequired: number, wastePercent = 0) =>
      piecesFromColorFabrics([kain({ qtyRequired, wastePercent })], "black", satu, { k1: qty });
    expect(pcs(100, 1.5)).toBe(66);
    expect(pcs(33, 1.1)).toBe(30);
    expect(pcs(0.3, 0.1)).toBe(3);
    expect(pcs(33, 1.5, 10)).toBe(20);
    expect(pcs(0, 1.5)).toBe(0);
  });

  it("takes the smallest result over several fabrics and ignores one left empty", () => {
    const rules = [kain({ qtyRequired: 1.5 }), kain({ materialId: "k2", materialName: "Kain B" })];
    expect(piecesFromColorFabrics(rules, "black", satu, { k1: 100, k2: 50 })).toBe(50);
    expect(piecesFromColorFabrics(rules, "black", satu, { k1: 100 })).toBe(66);
  });

  it("costs the size split when the BOM differs per size", () => {
    const rules = [kain({ size: "S", qtyRequired: 1 }), kain({ size: "M", qtyRequired: 2 })];
    const sizes = [{ key: "S", size: "S", weight: 1 }, { key: "M", size: "M", weight: 1 }];
    // 33 S + 33 M = 99; a 67th piece goes to M and needs 101.
    expect(piecesFromColorFabrics(rules, "black", sizes, { k1: 100 })).toBe(66);
    expect(fabricsForColor(rules, "black", sizes)).toEqual([{ key: "k1", label: "Kain A", uomCode: "" }]);
    expect(fabricsForColor([kain({ uomCode: "YRD" })], "black", sizes)).toEqual([{ key: "k1", label: "Kain A", uomCode: "YRD" }]);
  });

  it("offers a colour only the fabrics its BOM rules cover", () => {
    const rules = [kain({}), kain({ materialId: "k2", materialName: "Kain B", colorId: "black" }), kain({ materialId: "btn", materialType: "ACCESSORIES" })];
    expect(fabricsForColor(rules, "black", satu).map((f) => f.key)).toEqual(["k1", "k2"]);
    expect(fabricsForColor(rules, "grey", satu).map((f) => f.key)).toEqual(["k1"]);
  });

  it("splits 1:2:2:1 with remainder on M", () => {
    const out = splitPiecesByRatio(100, [
      { key: "S", size: "S", weight: 1 },
      { key: "M", size: "M", weight: 2 },
      { key: "L", size: "L", weight: 2 },
      { key: "XL", size: "XL", weight: 1 },
    ]);
    expect(out.map((r) => r.qty)).toEqual([16, 35, 33, 16]);
    expect(out.reduce((s, r) => s + r.qty, 0)).toBe(100);
  });

  it("folds free-text size names and zeros; remainder prefers M then L then largest weight", () => {
    const withM = splitPiecesByRatio(10, [
      { key: "s", size: " s ", weight: 1 },
      { key: "m", size: "m", weight: 1 },
      { key: "l", size: " L ", weight: 1 },
    ]);
    expect(withM.find((r) => r.key === "m")?.qty).toBe(4);
    expect(withM.reduce((s, r) => s + r.qty, 0)).toBe(10);

    const noM = splitPiecesByRatio(10, [
      { key: "s", size: "S", weight: 1 },
      { key: "l", size: "L", weight: 1 },
      { key: "xl", size: "XL", weight: 0 },
    ]);
    expect(noM.find((r) => r.key === "l")?.qty).toBe(5);
    expect(noM.find((r) => r.key === "xl")?.qty).toBe(0);

    const largest = splitPiecesByRatio(4, [
      { key: "a", size: "XS", weight: 1 },
      { key: "b", size: "XL", weight: 3 },
      { key: "c", size: "XXL", weight: 1 },
    ]);
    // floors 0+2+0, remainder 2 → largest weight (b)
    expect(largest.map((r) => r.qty)).toEqual([0, 4, 0]);
  });

  it("piecesToRatioRows keeps a 100% sum at store precision", () => {
    const rows = piecesToRatioRows([
      { variantSku: "a", qty: 1 },
      { variantSku: "b", qty: 2 },
      { variantSku: "c", qty: 1 },
    ]);
    expect(rows.reduce((s, r) => s + r.ratioPercent, 0)).toBeCloseTo(100, 8);
    expect(storeRatioPercent(100 / 3)).toBe(33.33333333);
  });

  it("pieces → percent → plan pieces round-trips for 3 and 7 equal shares up to 100_000", () => {
    for (const n of [3, 7]) {
      for (const total of [n, 97, 150, 10_000, 100_000]) {
        const base = Math.floor(total / n);
        const rem = total - base * n;
        const pieces = Array.from({ length: n }, (_, i) => ({
          variantSku: `v${i}`,
          qty: base + (i < rem ? 1 : 0),
        }));
        expect(pieces.reduce((s, p) => s + p.qty, 0)).toBe(total);
        const rows = piecesToRatioRows(pieces);
        expect(rows.reduce((s, r) => s + r.ratioPercent, 0)).toBeCloseTo(100, 8);
        // Same path as export / edit rebuild (apportion), not raw Decimal multiply.
        const back = piecesFromPlannedRatios(total, rows);
        expect(back.map((b) => b.qty)).toEqual(pieces.map((p) => p.qty));
        // The material plan reads the same whole pieces back from the stored shares.
        const mix = buildVariantMix(new Decimal(total), rows, [], { byId: new Map(), byLabel: new Map() } as never);
        expect(mix!.map((m) => m.qty.toNumber())).toEqual(pieces.map((p) => p.qty));
      }
    }
  });

  it("weightsFromPieces reduces to lowest terms", () => {
    expect(weightsFromPieces([
      { key: "S", qty: 16 },
      { key: "M", qty: 32 },
      { key: "L", qty: 16 },
    ]).map((w) => w.weight)).toEqual([1, 2, 1]);
  });
});
