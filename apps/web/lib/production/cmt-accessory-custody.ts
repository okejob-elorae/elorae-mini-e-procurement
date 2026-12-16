/**
 * Provisional accessory custody projector (read-only until Tutup custody).
 * Accessories only. Uses qtyReceived (not accepted) when consumedByStep is last
 * or unresolved (null / missing on this WO).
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

/** Same cumulative ceil as accessory issue headroom. */
export function allowedAccessoryQty(args: {
  baseQty: number;
  qtyRequired: number;
  wastePercent: number;
}): number {
  return Math.ceil(args.baseQty * Number(args.qtyRequired) * factor(args.wastePercent));
}

/**
 * Consume proof base: OK of consumedByStep when it is on this WO and not the last
 * step; otherwise finished-goods qtyReceived (null pointer, missing step, or last step).
 */
export function consumeBaseQty(args: {
  planLine: CustodyPlanLine;
  steps: CustodyStep[];
  handoffOkByStepId: Record<string, number>;
  fgQtyReceived: number;
}): number {
  const stepId = args.planLine.consumedByStepId;
  if (!stepId) return args.fgQtyReceived;
  const ordered = [...args.steps].sort((a, b) => a.sequence - b.sequence);
  const step = ordered.find((s) => s.id === stepId);
  if (!step) return args.fgQtyReceived;
  const last = ordered[ordered.length - 1];
  if (last && last.id === stepId) return args.fgQtyReceived;
  return args.handoffOkByStepId[stepId] ?? 0;
}

export function isFinishedGoodsConsume(args: {
  planLine: CustodyPlanLine;
  steps: CustodyStep[];
}): boolean {
  const stepId = args.planLine.consumedByStepId;
  if (!stepId) return true;
  const ordered = [...args.steps].sort((a, b) => a.sequence - b.sequence);
  const step = ordered.find((s) => s.id === stepId);
  if (!step) return true;
  const last = ordered[ordered.length - 1];
  return !!last && last.id === stepId;
}

/**
 * Allowance once per item, water-filled across holders, each capped at net held (issued − returned).
 * Non-FG consume → the consuming step's supplier first; proven use beyond what it holds came from the
 * other holders, so it clears them next. Whatever nobody holds stays on the consuming supplier, where
 * the over-production check reads it.
 */
export function allocateAllowedOnce(args: {
  totalAllowed: number;
  consumeSupplierId: string | null;
  finishedGoodsFallback: boolean;
  holders: Array<{ supplierId: string; netHeld: number }>;
}): Map<string, number> {
  const out = new Map<string, number>();
  if (args.totalAllowed <= 0) return out;
  const utama = args.finishedGoodsFallback ? null : args.consumeSupplierId;
  if (!args.finishedGoodsFallback && !utama) return out;
  let remaining = args.totalAllowed;
  const ordered = [...args.holders].sort(
    (a, b) => Number(b.supplierId === utama) - Number(a.supplierId === utama) || a.supplierId.localeCompare(b.supplierId)
  );
  for (const h of ordered) {
    if (remaining <= 0) break;
    const take = Math.min(Math.max(0, h.netHeld), remaining);
    if (take > 0) out.set(h.supplierId, take);
    remaining -= take;
  }
  if (utama && remaining > 0) out.set(utama, (out.get(utama) ?? 0) + remaining);
  return out;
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
    const fg = isFinishedGoodsConsume({ planLine: line, steps: args.steps });
    if (!fg && line.consumedByStepId) {
      const step = args.steps.find((s) => s.id === line.consumedByStepId);
      if (step) {
        const k = `${step.supplierId}|${line.itemId}`;
        if (!keys.has(k)) keys.set(k, { supplierId: step.supplierId, itemId: line.itemId, line });
      }
    }
  }

  type Agg = {
    supplierId: string;
    itemId: string;
    line: CustodyPlanLine;
    issuedAck: number;
    issuedUnack: number;
    costAckQty: number;
    costAckValue: number;
    returned: number;
    waived: number;
  };
  const aggs = new Map<string, Agg>();
  for (const { supplierId, itemId, line } of keys.values()) {
    const k = `${supplierId}|${itemId}`;
    aggs.set(k, {
      supplierId,
      itemId,
      line,
      issuedAck: 0,
      issuedUnack: 0,
      costAckQty: 0,
      costAckValue: 0,
      returned: 0,
      waived: 0,
    });
  }
  for (const issue of args.issues) {
    if (issue.issueType !== "ACCESSORIES") continue;
    const k = `${issue.supplierId}|${issue.itemId}`;
    const a = aggs.get(k);
    if (!a) continue;
    if (issue.acknowledged) {
      a.issuedAck += issue.qty;
      a.costAckQty += issue.qty;
      a.costAckValue += issue.qty * issue.unitCost;
    } else {
      a.issuedUnack += issue.qty;
    }
  }
  for (const r of args.returns) {
    const a = aggs.get(`${r.supplierId}|${r.itemId}`);
    if (a) a.returned += r.qty;
  }
  for (const w of args.waivers) {
    const a = aggs.get(`${w.supplierId}|${w.itemId}`);
    if (a) a.waived += w.qty;
  }

  const byItem = new Map<string, Agg[]>();
  for (const a of aggs.values()) {
    const list = byItem.get(a.itemId) ?? [];
    list.push(a);
    byItem.set(a.itemId, list);
  }

  const allowedByKey = new Map<string, number>();
  const overItems = new Set<string>();
  for (const [itemId, list] of byItem) {
    const line = list[0]!.line;
    const base = consumeBaseQty({
      planLine: line,
      steps: args.steps,
      handoffOkByStepId: args.handoffOkByStepId,
      fgQtyReceived: args.fgQtyReceived,
    });
    const totalAllowed = allowedAccessoryQty({
      baseQty: base,
      qtyRequired: Number(line.qtyRequired),
      wastePercent: line.wastePercent,
    });
    const fg = isFinishedGoodsConsume({ planLine: line, steps: args.steps });
    const consumeStep = line.consumedByStepId
      ? args.steps.find((s) => s.id === line.consumedByStepId)
      : undefined;
    const allocated = allocateAllowedOnce({
      totalAllowed,
      consumeSupplierId: consumeStep?.supplierId ?? null,
      finishedGoodsFallback: fg,
      holders: list.map((a) => ({
        supplierId: a.supplierId,
        netHeld: Math.max(0, a.issuedAck - a.returned),
      })),
    });
    for (const a of list) {
      allowedByKey.set(`${a.supplierId}|${itemId}`, allocated.get(a.supplierId) ?? 0);
    }
    // The finished-goods share is capped at what each holder holds, so the anomaly reads the uncapped total.
    if (fg && totalAllowed > list.reduce((s, a) => s + a.issuedAck, 0) + 1e-9) overItems.add(itemId);
  }

  const rows: CustodyProjectionRow[] = [];
  for (const a of aggs.values()) {
    const allowed = allowedByKey.get(`${a.supplierId}|${a.itemId}`) ?? 0;
    const rawChargeable = a.issuedAck - a.returned - allowed - a.waived;
    const overProduction = overItems.has(a.itemId) || allowed > a.issuedAck + 1e-9;
    const chargeableQty = Math.max(0, rawChargeable);
    const avgUnitCost = a.costAckQty > 0 ? a.costAckValue / a.costAckQty : 0;
    rows.push({
      supplierId: a.supplierId,
      itemId: a.itemId,
      issuedAck: a.issuedAck,
      issuedUnack: a.issuedUnack,
      returned: a.returned,
      allowed,
      waived: a.waived,
      chargeableQty,
      chargeableRp: Math.round(chargeableQty * avgUnitCost * 100) / 100,
      avgUnitCost,
      overProduction,
      unackBlocker: a.issuedUnack > 0,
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
