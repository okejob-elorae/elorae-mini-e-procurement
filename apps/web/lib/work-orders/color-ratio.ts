import Decimal from "decimal.js";
import { sizeMatchKey } from "@elorae/db/variant-axes";
import { apportion } from "@/lib/work-orders/export/apportion";
import { ruleCoversVariant } from "@/lib/production/scoped-bom";

/** A finished-good variant with its resolved colour and size, for the colour-first WO ratio (#410). */
export type VariantAxisRow = {
  variantSku: string;
  /** Colour master id, or `label:<matchKey>` for a colour text the master does not know, or `none`. */
  colorKey: string;
  colorName: string | null;
  size: string | null;
};

export type RatioRow = { variantSku: string; ratioPercent: number };

/** Size share as a whole-number weight (1:2:2:1), #576. */
export type SizeWeightRow = { key: string; size: string | null; weight: number };

const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "4XL", "5XL", "ALLSIZE", "FREESIZE"];

/** Storage / plan precision for WO ratio % (#576 fix): 2dp display must not feed fractional pcs. */
const RATIO_STORE_DP = 8;
const RATIO_STORE_SCALE = 10 ** RATIO_STORE_DP;

function sizeRank(size: string | null): number {
  if (!size) return SIZE_ORDER.length + 1;
  const i = SIZE_ORDER.indexOf(sizeMatchKey(size));
  return i === -1 ? SIZE_ORDER.length : i;
}

/**
 * Split whole pieces by size weights (1:2:2:1). Remainder goes to M, else L, else the largest
 * weight (first on a tie). Free-text size names fold via sizeMatchKey ("m", " L ").
 */
export function splitPiecesByRatio(
  totalPieces: number,
  sizes: SizeWeightRow[],
): Array<{ key: string; qty: number }> {
  const total = Number.isFinite(totalPieces) ? Math.max(0, Math.floor(totalPieces)) : 0;
  if (sizes.length === 0) return [];
  const weights = sizes.map((s) => ({
    key: s.key,
    size: s.size,
    weight: Number.isFinite(s.weight) && s.weight > 0 ? s.weight : 0,
  }));
  const weightSum = weights.reduce((s, w) => s + w.weight, 0);
  if (total === 0 || weightSum <= 0) {
    return weights.map((w) => ({ key: w.key, qty: 0 }));
  }

  const base = weights.map((w) => ({
    key: w.key,
    size: w.size,
    weight: w.weight,
    qty: Math.floor((total * w.weight) / weightSum),
  }));
  const remainder = total - base.reduce((s, r) => s + r.qty, 0);

  const remainderTargetIndex = (): number => {
    const m = base.findIndex((r) => r.weight > 0 && sizeMatchKey(r.size ?? "") === "M");
    if (m >= 0) return m;
    const l = base.findIndex((r) => r.weight > 0 && sizeMatchKey(r.size ?? "") === "L");
    if (l >= 0) return l;
    let best = -1;
    let bestW = -1;
    for (let i = 0; i < base.length; i++) {
      if (base[i].weight <= 0) continue;
      if (base[i].weight > bestW) {
        bestW = base[i].weight;
        best = i;
      }
    }
    return best >= 0 ? best : 0;
  };

  if (remainder > 0) {
    base[remainderTargetIndex()].qty += remainder;
  }

  return base.map((r) => ({ key: r.key, qty: r.qty }));
}

/** Variants grouped by colour in first-seen order, each colour's sizes in garment order (S, M, L, XL…). */
export function groupVariantsByColor(rows: VariantAxisRow[]): Array<{ colorKey: string; colorName: string | null; variants: VariantAxisRow[] }> {
  const groups: Array<{ colorKey: string; colorName: string | null; variants: VariantAxisRow[] }> = [];
  for (const row of rows) {
    let g = groups.find((x) => x.colorKey === row.colorKey);
    if (!g) {
      g = { colorKey: row.colorKey, colorName: row.colorName, variants: [] };
      groups.push(g);
    }
    g.variants.push(row);
  }
  // Array.prototype.sort is stable, so sizes the order does not know keep their listed order.
  for (const g of groups) g.variants.sort((a, b) => sizeRank(a.size) - sizeRank(b.size));
  return groups;
}

/** Whole-percent even split that sums to 100; the remainder goes to the first variant. */
export function evenRatios(variantSkus: string[]): RatioRow[] {
  if (variantSkus.length === 0) return [];
  const each = Math.floor(100 / variantSkus.length);
  const remainder = 100 - each * variantSkus.length;
  return variantSkus.map((variantSku, i) => ({ variantSku, ratioPercent: i === 0 ? each + remainder : each }));
}

/** Round a WO ratio % to 2dp (display/entry); clamps IEEE residue from 100/n style math. */
export function roundRatioPercent(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

/** Persist WO ratio % at ≥8dp so scoped-bom / apportion recover whole pieces (#576). */
export function storeRatioPercent(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * RATIO_STORE_SCALE) / RATIO_STORE_SCALE;
}

/**
 * Display a WO ratio % without float garbage (#578 stopgap).
 * Up to 2 fraction digits; trailing zeros dropped (`34`, `33.33`).
 */
export function formatRatioPercent(n: number): string {
  const rounded = roundRatioPercent(n);
  return String(rounded);
}

/** Turn absolute piece counts into WO ratio % rows that sum to 100 (≥8dp); empty → []. */
export function piecesToRatioRows(pieces: Array<{ variantSku: string; qty: number }>): RatioRow[] {
  const total = pieces.reduce((s, p) => s + (Number.isFinite(p.qty) ? Math.max(0, p.qty) : 0), 0);
  if (total <= 0) return pieces.map((p) => ({ variantSku: p.variantSku, ratioPercent: 0 }));
  const rows = pieces.map((p) => ({
    variantSku: p.variantSku,
    ratioPercent: storeRatioPercent((Math.max(0, p.qty) / total) * 100),
  }));
  const sum = rows.reduce((s, r) => s + r.ratioPercent, 0);
  const drift = storeRatioPercent(100 - sum);
  if (drift !== 0 && rows.length > 0) {
    const i = rows.reduce((best, r, idx, arr) => (r.ratioPercent > arr[best].ratioPercent ? idx : best), 0);
    rows[i] = { ...rows[i], ratioPercent: storeRatioPercent(rows[i].ratioPercent + drift) };
  }
  return rows;
}

/** Whole pieces per variant from planned qty × saved % — same largest-remainder as export. */
export function piecesFromPlannedRatios(
  plannedQty: number,
  rows: Array<{ variantSku: string; ratioPercent: number }>,
): Array<{ variantSku: string; qty: number }> {
  if (rows.length === 0) return [];
  const total = Number.isFinite(plannedQty) ? Math.max(0, Math.floor(plannedQty)) : 0;
  const parts = apportion(
    total,
    rows.map((r) => (Number.isFinite(r.ratioPercent) ? r.ratioPercent : 0)),
  );
  return rows.map((r, i) => ({ variantSku: r.variantSku, qty: parts[i] ?? 0 }));
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.floor(a));
  let y = Math.abs(Math.floor(b));
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/** Lowest-term whole weights from piece counts (zeros stay 0; all-zero → all 1). */
export function weightsFromPieces(pieces: Array<{ key: string; qty: number }>): Array<{ key: string; weight: number }> {
  const qtys = pieces.map((p) => (Number.isFinite(p.qty) && p.qty > 0 ? Math.floor(p.qty) : 0));
  const positive = qtys.filter((q) => q > 0);
  if (positive.length === 0) return pieces.map((p) => ({ key: p.key, weight: 1 }));
  const g = positive.reduce((a, b) => gcd(a, b));
  return pieces.map((p, i) => ({ key: p.key, weight: qtys[i] > 0 ? qtys[i] / g : 0 }));
}

export type FabricRuleRow = {
  materialId: string;
  materialName: string;
  materialType: string;
  colorId: string | null;
  size: string | null;
  qtyRequired: number;
  wastePercent: number;
  uomCode?: string;
};

/** Fabric per piece of one size of a colour, incl. waste: the BOM rules that cover it, added up. */
function fabricPerPiece(rules: FabricRuleRow[], materialId: string, colorKey: string, size: string | null): Decimal {
  return rules
    .filter((r) => r.materialId === materialId && r.materialType === "FABRIC" && ruleCoversVariant(r, { colorId: colorKey, size }))
    .reduce(
      (sum, r) => sum.plus(new Decimal(r.qtyRequired).mul(new Decimal(1).plus(new Decimal(r.wastePercent).div(100)))),
      new Decimal(0),
    );
}

/** The fabrics a colour's sizes draw, in BOM order, one entry per material. */
export function fabricsForColor(
  rules: FabricRuleRow[],
  colorKey: string,
  sizes: Array<{ size: string | null }>,
): Array<{ key: string; label: string; uomCode: string }> {
  const out: Array<{ key: string; label: string; uomCode: string }> = [];
  for (const r of rules) {
    if (r.materialType !== "FABRIC" || out.some((f) => f.key === r.materialId)) continue;
    if (sizes.some((s) => fabricPerPiece(rules, r.materialId, colorKey, s.size).gt(0))) {
      out.push({ key: r.materialId, label: r.materialName, uomCode: r.uomCode ?? "" });
    }
  }
  return out;
}

/**
 * The most whole pieces of one colour its fabric can cut at the given size ratio (#576). Sizes may
 * draw different amounts, so the split itself is costed, remainder included. With several fabrics
 * the smallest result wins; a fabric left empty does not limit the result.
 */
export function piecesFromColorFabrics(
  rules: FabricRuleRow[],
  colorKey: string,
  sizes: SizeWeightRow[],
  qtyByFabric: Record<string, number>,
): number {
  const weightSum = sizes.reduce((s, x) => s + (x.weight > 0 ? x.weight : 0), 0);
  if (weightSum <= 0) return 0;
  let min: number | null = null;
  for (const fabric of fabricsForColor(rules, colorKey, sizes)) {
    const qty = qtyByFabric[fabric.key] ?? 0;
    if (!(qty > 0)) continue;
    const rates = new Map(sizes.map((s) => [s.key, fabricPerPiece(rules, fabric.key, colorKey, s.size)]));
    const perPiece = sizes
      .reduce((sum, s) => sum.plus(rates.get(s.key)!.mul(s.weight > 0 ? s.weight : 0)), new Decimal(0))
      .div(weightSum);
    if (!perPiece.gt(0)) continue;
    const needFor = (pieces: number) =>
      splitPiecesByRatio(pieces, sizes).reduce((sum, r) => sum.plus(rates.get(r.key)!.mul(r.qty)), new Decimal(0));
    let pieces = new Decimal(qty).div(perPiece).floor().toNumber() + sizes.length;
    while (pieces > 0 && needFor(pieces).gt(qty)) pieces -= 1;
    if (min == null || pieces < min) min = pieces;
  }
  return min ?? 0;
}
