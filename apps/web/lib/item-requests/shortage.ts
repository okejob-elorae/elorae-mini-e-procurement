import { Decimal } from "decimal.js";
import { generateMaterialPlan, type MaterialPlanOptions } from "@/lib/production/planning";

export type WoShortage = { itemId: string; itemName: string; uomId: string; uomCode: string; shortage: number };

type WoForShortage = {
  finishedGoodId: string;
  plannedQty: Decimal.Value | { toString(): string };
  outputMode: string;
  skuBreakdown: unknown;
  /** When set, gap is remaining (planned − issued) vs on hand — same idea as Beranda “Bahan kurang”. */
  consumptionPlan?: unknown;
};

/** WO statuses that may still need materials bought or issued. */
export const WO_STATUS_BISA_BAHAN = ["DRAFT", "ISSUED", "IN_PRODUCTION", "PARTIAL"] as const;
export type WoStatusBisaBahan = (typeof WO_STATUS_BISA_BAHAN)[number];
export function woMasihButuhBahan(status: string): status is WoStatusBisaBahan {
  return (WO_STATUS_BISA_BAHAN as readonly string[]).includes(status);
}

function issuedByItem(raw: unknown): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  const arr =
    typeof raw === "string"
      ? (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return null;
          }
        })()
      : raw;
  if (!Array.isArray(arr)) return out;
  for (const row of arr) {
    if (!row || typeof row !== "object") continue;
    const itemId = (row as { itemId?: unknown }).itemId;
    if (typeof itemId !== "string" || !itemId) continue;
    const issued = new Decimal(String((row as { issuedQty?: unknown }).issuedQty ?? 0));
    out.set(itemId, (out.get(itemId) ?? new Decimal(0)).plus(issued));
  }
  return out;
}

/**
 * Materials the WO still needs beyond what is on hand right now. Same plan `createWorkOrder`
 * builds; when `consumptionPlan` is present, need is remaining (planned − issued) so a partial
 * issue does not overstate the purchase gap. Inside a transaction pass it as `db`: after an issue
 * the plan and the on-hand must come from the same moment.
 */
export async function getWoShortages(wo: WoForShortage, db?: MaterialPlanOptions["db"]): Promise<WoShortage[]> {
  const raw = typeof wo.skuBreakdown === "string" ? JSON.parse(wo.skuBreakdown) : wo.skuBreakdown;
  const plan = await generateMaterialPlan(wo.finishedGoodId, new Decimal(wo.plannedQty.toString()), {
    skuBreakdown: wo.outputMode === "SKU" ? ((raw ?? null) as MaterialPlanOptions["skuBreakdown"]) : null,
    db,
  });
  const issued = wo.consumptionPlan !== undefined ? issuedByItem(wo.consumptionPlan) : null;
  return plan
    .map((m) => {
      const remaining = issued
        ? Decimal.max(m.plannedQty.minus(issued.get(m.itemId) ?? 0), 0)
        : m.plannedQty;
      const shortage = remaining.gt(m.availableStock) ? remaining.minus(m.availableStock) : new Decimal(0);
      return { m, shortage };
    })
    .filter(({ shortage }) => shortage.gt(0))
    .map(({ m, shortage }) => ({
      itemId: m.itemId,
      itemName: m.itemName,
      uomId: m.uomId,
      uomCode: m.uomCode,
      // Round up so a request never asks for less than the gap.
      shortage: shortage.toDecimalPlaces(2, Decimal.ROUND_UP).toNumber(),
    }));
}

export function formatShortages(shortages: WoShortage[]): string {
  return shortages.map((s) => `${s.itemName} (kurang ${s.shortage.toFixed(2)} ${s.uomCode})`).join(", ");
}
