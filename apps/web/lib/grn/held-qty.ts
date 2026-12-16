import { Decimal } from "decimal.js";
import type { Prisma } from "@elorae/db";
import { kunciSkuPo } from "@/lib/purchase-orders/baris-ganda";

/**
 * Qty on held over-receipt GRNs (#597) counted per SKU key for the over-receipt
 * check of a NEW receipt. Never keyed by `poItemId` (ids change on PO edit).
 * Allocation and approve-time excess use posted `receivedQty` only.
 */

export type HeldQtyDb = Pick<Prisma.TransactionClient, "gRN">;

export type BarisHeldGrn = {
  itemId?: string;
  variantSku?: string | null;
  qty?: unknown;
};

export function parseBarisHeld(raw: unknown): BarisHeldGrn[] {
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr as BarisHeldGrn[];
}

/** Aggregate held qty by SKU key only. */
export function agregatHeldDariBaris(baris: readonly BarisHeldGrn[]): Map<string, Decimal> {
  const byKey = new Map<string, Decimal>();
  for (const b of baris) {
    const qty = new Decimal(b.qty == null ? 0 : String(b.qty));
    if (!qty.isFinite() || qty.lte(0)) continue;
    if (typeof b.itemId !== "string" || !b.itemId) continue;
    const k = kunciSkuPo(b.itemId, b.variantSku);
    byKey.set(k, (byKey.get(k) ?? new Decimal(0)).plus(qty));
  }
  return byKey;
}

/**
 * Held quantities on a PO, excluding one GRN id (the row being decided).
 * Only `heldForApproval` rows that are not owner-declined.
 */
export async function qtyHeldPadaPo(
  db: HeldQtyDb,
  poId: string,
  opts?: { kecualiGrnId?: string },
): Promise<Map<string, Decimal>> {
  const rows = await db.gRN.findMany({
    where: {
      poId,
      heldForApproval: true,
      ownerDeclinedAt: null,
      ...(opts?.kecualiGrnId ? { id: { not: opts.kecualiGrnId } } : {}),
    },
    select: { items: true },
  });
  const byKey = new Map<string, Decimal>();
  for (const r of rows) {
    for (const [k, q] of agregatHeldDariBaris(parseBarisHeld(r.items))) {
      byKey.set(k, (byKey.get(k) ?? new Decimal(0)).plus(q));
    }
  }
  return byKey;
}

export function heldUntukKunci(held: Map<string, Decimal>, itemId: string, variantSku?: string | null): Decimal {
  return held.get(kunciSkuPo(itemId, variantSku)) ?? new Decimal(0);
}
