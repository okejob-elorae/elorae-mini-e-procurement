/**
 * Cumulative accessory issue headroom from unlock-stage OK × frozen plan.
 * Round once at the end — never per event.
 */

export type PlanLineForHeadroom = {
  itemId: string;
  itemType: string;
  qtyRequired: number;
  wastePercent: number;
  unlockAfterStepId?: string | null;
  consumedByStepId?: string | null;
};

export type IssuedQty = { itemId: string; supplierId: string; qty: number };

/**
 * headroom = ceil(ΣOK(unlockAfterStep) × qtyRequired × (1+waste/100)) − Σissued
 * Negative means over-issued (UI only until Tutup custody).
 */
export function accessoryHeadroom(args: {
  planLine: PlanLineForHeadroom;
  unlockOkQty: number;
  issuedQty: number;
}): number {
  const { planLine, unlockOkQty, issuedQty } = args;
  if (planLine.itemType !== "ACCESSORIES") return Number.POSITIVE_INFINITY;
  if (!planLine.unlockAfterStepId) return Number.POSITIVE_INFINITY;
  const factor = 1 + (Number(planLine.wastePercent) || 0) / 100;
  const allowedIssue = Math.ceil(unlockOkQty * Number(planLine.qtyRequired) * factor);
  return allowedIssue - issuedQty;
}

export function sumIssuedForKey(
  issued: IssuedQty[],
  itemId: string,
  supplierId: string
): number {
  let n = 0;
  for (const row of issued) {
    if (row.itemId === itemId && row.supplierId === supplierId) n += row.qty;
  }
  return n;
}

export function isOverIssued(headroom: number): boolean {
  return Number.isFinite(headroom) && headroom < 0;
}
