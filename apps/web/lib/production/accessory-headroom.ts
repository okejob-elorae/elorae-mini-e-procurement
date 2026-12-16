/**
 * Cumulative accessory issue headroom from unlock-stage OK × frozen plan.
 * Round once at the end — never per event.
 */

import { effectiveOkQtyForStep, type ExistingStageEvent } from "./stage-events";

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
 * headroom = ceil(ΣOK(unlockAfterStep) × qtyRequired × (1+waste/100)) − (Σissued − Σreturned)
 * Negative means over-issued (UI only until Tutup custody).
 * Null/missing unlock step → ungated (infinite), same as a pointer naming no WO step.
 */
export function accessoryHeadroom(args: {
  planLine: PlanLineForHeadroom;
  unlockOkQty: number;
  issuedQty: number;
  /** Net of returns for that supplier (default 0). */
  returnedQty?: number;
}): number {
  const { planLine, unlockOkQty, issuedQty } = args;
  const returnedQty = args.returnedQty ?? 0;
  if (planLine.itemType !== "ACCESSORIES") return Number.POSITIVE_INFINITY;
  if (!planLine.unlockAfterStepId) return Number.POSITIVE_INFINITY;
  const factor = 1 + (Number(planLine.wastePercent) || 0) / 100;
  const allowedIssue = Math.ceil(unlockOkQty * Number(planLine.qtyRequired) * factor);
  return allowedIssue - (issuedQty - returnedQty);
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

/** Net issued (or returned) of one item across every supplier on the WO. */
export function sumIssuedForItem(issued: IssuedQty[], itemId: string): number {
  let n = 0;
  for (const row of issued) {
    if (row.itemId === itemId) n += row.qty;
  }
  return n;
}

export function isOverIssued(headroom: number): boolean {
  return Number.isFinite(headroom) && headroom < 0;
}

/**
 * Remaining issue headroom per accessory for the WO: effective OK of the unlock step against
 * issued − returned summed over ALL suppliers. Choosing a different receiver must not hand out the
 * allowance again. Custody attribution and returns stay per supplier elsewhere.
 * An unlock pointer naming no step on this WO is ungated (Infinity).
 */
export function accessoryHeadroomPerItem(args: {
  planLines: PlanLineForHeadroom[];
  stepIds: readonly string[];
  events: ExistingStageEvent[];
  issued: IssuedQty[];
  returned: IssuedQty[];
}): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of args.planLines) {
    if (line.itemType !== "ACCESSORIES") continue;
    const unlock = line.unlockAfterStepId && args.stepIds.includes(line.unlockAfterStepId) ? line.unlockAfterStepId : null;
    out.set(
      line.itemId,
      accessoryHeadroom({
        planLine: { ...line, unlockAfterStepId: unlock },
        unlockOkQty: unlock ? effectiveOkQtyForStep(args.events, unlock) : 0,
        issuedQty: sumIssuedForItem(args.issued, line.itemId),
        returnedQty: sumIssuedForItem(args.returned, line.itemId),
      })
    );
  }
  return out;
}

/** Sums request rows per item, so two rows of one accessory in one payload count together. */
export function qtyPerItem(rows: ReadonlyArray<{ itemId: string; qty: number }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.itemId, (out.get(r.itemId) ?? 0) + r.qty);
  return out;
}
