/**
 * Provisional accessory custody projector (read-only until Tutup custody).
 * Accessories only. Uses qtyReceived (not accepted) when consumedByStep is last.
 */

export type CustodyPlanLine = {
  itemId: string;
  itemType: string;
  qtyRequired: number;
  wastePercent: number;
  unlockAfterStepId?: string | null;
  consumedByStepId?: string | null;
};

export type CustodyIssueRow = {
  id: string;
  supplierId: string;
  itemId: string;
  qty: number;
  unitCost: number;
  acknowledged: boolean;
  issueType: string;
};

export type CustodyReturnRow = {
  supplierId: string;
  itemId: string;
  qty: number;
};

export type CustodyWaiverRow = {
  supplierId: string;
  itemId: string;
  qty: number;
};

export type CustodyStep = {
  id: string;
  sequence: number;
  supplierId: string;
};

export type CustodyProjectionRow = {
  supplierId: string;
  itemId: string;
  issuedAck: number;
  issuedUnack: number;
  returned: number;
  allowed: number;
  waived: number;
  chargeableQty: number;
  chargeableRp: number;
  avgUnitCost: number;
  overProduction: boolean;
  unackBlocker: boolean;
};

export type CustodyGate = {
  canTutup: boolean;
  blockers: Array<"UNACK_ISSUE" | "UNEXPLAINED_RESIDUAL" | "ALREADY_CLOSED" | "LEGACY_MODE">;
  unexplained: Array<{ supplierId: string; itemId: string; residualQty: number }>;
};

function factor(wastePercent: number): number {
  return 1 + (Number(wastePercent) || 0) / 100;
}

export function consumeBaseQty(args: {
  planLine: CustodyPlanLine;
  steps: CustodyStep[];
  handoffOkByStepId: Record<string, number>;
  fgQtyReceived: number;
}): number {
  const stepId = args.planLine.consumedByStepId;
  if (!stepId) return 0;
  const ordered = [...args.steps].sort((a, b) => a.sequence - b.sequence);
  const last = ordered[ordered.length - 1];
  if (last && last.id === stepId) return args.fgQtyReceived;
  return args.handoffOkByStepId[stepId] ?? 0;
}

export function projectAccessoryCustody(args: {
  planLines: CustodyPlanLine[];
  steps: CustodyStep[];
  handoffOkByStepId: Record<string, number>;
  fgQtyReceived: number;
  issues: CustodyIssueRow[];
  returns: CustodyReturnRow[];
  waivers: CustodyWaiverRow[];
}): CustodyProjectionRow[] {
  const accLines = args.planLines.filter((l) => l.itemType === "ACCESSORIES");
  const keys = new Map<string, { supplierId: string; itemId: string; line: CustodyPlanLine }>();

  for (const issue of args.issues) {
    if (issue.issueType !== "ACCESSORIES") continue;
    const line = accLines.find((l) => l.itemId === issue.itemId);
    if (!line) continue;
    const k = `${issue.supplierId}|${issue.itemId}`;
    if (!keys.has(k)) keys.set(k, { supplierId: issue.supplierId, itemId: issue.itemId, line });
  }
  for (const line of accLines) {
    // Ensure plan accessories appear even with zero issues when a consume step is set.
    if (!line.consumedByStepId) continue;
    const step = args.steps.find((s) => s.id === line.consumedByStepId);
    if (!step) continue;
    const k = `${step.supplierId}|${line.itemId}`;
    if (!keys.has(k)) keys.set(k, { supplierId: step.supplierId, itemId: line.itemId, line });
  }

  const rows: CustodyProjectionRow[] = [];
  for (const { supplierId, itemId, line } of keys.values()) {
    let issuedAck = 0;
    let issuedUnack = 0;
    let costAckQty = 0;
    let costAckValue = 0;
    for (const issue of args.issues) {
      if (issue.issueType !== "ACCESSORIES") continue;
      if (issue.supplierId !== supplierId || issue.itemId !== itemId) continue;
      if (issue.acknowledged) {
        issuedAck += issue.qty;
        costAckQty += issue.qty;
        costAckValue += issue.qty * issue.unitCost;
      } else {
        issuedUnack += issue.qty;
      }
    }
    let returned = 0;
    for (const r of args.returns) {
      if (r.supplierId === supplierId && r.itemId === itemId) returned += r.qty;
    }
    let waived = 0;
    for (const w of args.waivers) {
      if (w.supplierId === supplierId && w.itemId === itemId) waived += w.qty;
    }
    const base = consumeBaseQty({
      planLine: line,
      steps: args.steps,
      handoffOkByStepId: args.handoffOkByStepId,
      fgQtyReceived: args.fgQtyReceived,
    });
    const allowed = base * Number(line.qtyRequired) * factor(line.wastePercent);
    const rawChargeable = issuedAck - returned - allowed - waived;
    const overProduction = allowed > issuedAck + 1e-9;
    const chargeableQty = Math.max(0, rawChargeable);
    const avgUnitCost = costAckQty > 0 ? costAckValue / costAckQty : 0;
    rows.push({
      supplierId,
      itemId,
      issuedAck,
      issuedUnack,
      returned,
      allowed,
      waived,
      chargeableQty,
      chargeableRp: chargeableQty * avgUnitCost,
      avgUnitCost,
      overProduction,
      unackBlocker: issuedUnack > 0,
    });
  }
  return rows.sort((a, b) => a.supplierId.localeCompare(b.supplierId) || a.itemId.localeCompare(b.itemId));
}

export function custodyCloseGate(args: {
  custodyMode: "LEGACY" | "CUSTODY";
  custodyClosedAt: Date | null;
  rows: CustodyProjectionRow[];
}): CustodyGate {
  if (args.custodyMode === "LEGACY") {
    return { canTutup: false, blockers: ["LEGACY_MODE"], unexplained: [] };
  }
  if (args.custodyClosedAt) {
    return { canTutup: false, blockers: ["ALREADY_CLOSED"], unexplained: [] };
  }
  const blockers: CustodyGate["blockers"] = [];
  const unexplained: CustodyGate["unexplained"] = [];
  for (const row of args.rows) {
    if (row.unackBlocker) blockers.push("UNACK_ISSUE");
    // Unexplained residual = still positive chargeable (must charge/waive/return before close).
    if (row.chargeableQty > 1e-9) {
      unexplained.push({
        supplierId: row.supplierId,
        itemId: row.itemId,
        residualQty: row.chargeableQty,
      });
    }
  }
  if (unexplained.length > 0) blockers.push("UNEXPLAINED_RESIDUAL");
  const unique = [...new Set(blockers)];
  return {
    canTutup: unique.length === 0,
    blockers: unique,
    unexplained,
  };
}
