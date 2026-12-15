// Bukan aksi server — pembaca custody aksesori WO (CUSTODY) untuk aksi produksi, Tutup custody dan
// notifikasi. KHUSUS SERVER: komponen klien hanya boleh `import type` dari berkas ini.

import { prisma, type Prisma } from "@elorae/db";
import { barisHargaPengeluaran, SUMBER_KEMBALI_BAHAN } from "./kembali-bahan";
import { effectiveOkQtyForStep, sumOkQtyForStepKind, type ExistingStageEvent } from "./stage-events";
import {
  projectAccessoryCustody,
  type CustodyIssueRow,
  type CustodyPlanLine,
  type CustodyProjectionRow,
  type CustodyReturnRow,
  type CustodyWaiverRow,
} from "./cmt-accessory-custody";

type Db = Prisma.TransactionClient | typeof prisma;

export function parseCustodyPlan(raw: unknown): CustodyPlanLine[] {
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x) => ({
      itemId: String(x.itemId ?? ""),
      itemType: String(x.itemType ?? ""),
      qtyRequired: Number(x.qtyRequired) || 0,
      wastePercent: Number(x.wastePercent) || 0,
      unlockAfterStepId: typeof x.unlockAfterStepId === "string" ? x.unlockAfterStepId : null,
      consumedByStepId: typeof x.consumedByStepId === "string" ? x.consumedByStepId : null,
    }))
    .filter((x) => x.itemId);
}

/** The WO row lock every custody writer takes first (issue, return, ack, waiver, stage event, Tutup, receipt). */
export async function lockWorkOrder(tx: Prisma.TransactionClient, woId: string): Promise<void> {
  await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${woId} FOR UPDATE`;
}

export function toStageEvents(
  rows: ReadonlyArray<{ stepId: string; disposition: string; qtyConfirmed: unknown; kind?: string | null; voidedAt?: Date | null }>
): ExistingStageEvent[] {
  return rows.map((e) => ({
    stepId: e.stepId,
    disposition: e.disposition as ExistingStageEvent["disposition"],
    qtyConfirmed: Number(e.qtyConfirmed),
    kind: (e.kind ?? undefined) as ExistingStageEvent["kind"],
    voidedAt: e.voidedAt ?? null,
  }));
}

/** Issue rows per supplier; issues without a supplier belong to the header vendor (the migration backfill). */
export function toIssueRows(
  issues: ReadonlyArray<{ id: string; issueType: string; supplierId: string | null; items: unknown; acknowledged: boolean }>,
  vendorId: string
): CustodyIssueRow[] {
  const out: CustodyIssueRow[] = [];
  for (const iss of issues) {
    for (const b of barisHargaPengeluaran(iss.items)) {
      out.push({
        id: iss.id,
        supplierId: iss.supplierId ?? vendorId,
        itemId: b.itemId,
        qty: Number(b.qty),
        unitCost: b.harga ? Number(b.harga) : 0,
        acknowledged: iss.acknowledged,
        issueType: iss.issueType,
      });
    }
  }
  return out;
}

/** WO material returns per supplier; rows written before the supplier was recorded go to the header vendor. */
export async function readWoReturns(db: Db, woId: string, vendorId: string): Promise<CustodyReturnRow[]> {
  const rows = await db.stockAdjustment.findMany({
    where: { source: SUMBER_KEMBALI_BAHAN, externalRef: woId },
    select: { itemId: true, qtyChange: true, supplierId: true },
  });
  return rows.map((r) => ({ supplierId: r.supplierId ?? vendorId, itemId: r.itemId, qty: Math.abs(Number(r.qtyChange)) }));
}

/** Net held per supplier for one item: issued − returned (holders at or below 0 dropped). */
export function netHeldBySupplier(
  issues: ReadonlyArray<{ supplierId: string; itemId: string; qty: number }>,
  returns: ReadonlyArray<{ supplierId: string; itemId: string; qty: number }>,
  itemId: string
): Map<string, number> {
  const out = new Map<string, number>();
  for (const i of issues) if (i.itemId === itemId) out.set(i.supplierId, (out.get(i.supplierId) ?? 0) + i.qty);
  for (const r of returns) if (r.itemId === itemId) out.set(r.supplierId, (out.get(r.supplierId) ?? 0) - r.qty);
  for (const [k, v] of out) if (v <= 0.005) out.delete(k);
  return out;
}

export type CustodyProjection = {
  custodyMode: "LEGACY" | "CUSTODY";
  custodyClosedAt: Date | null;
  status: string;
  vendorId: string;
  plannedQty: number;
  actualQty: number;
  issuedAt: Date | null;
  actualLeadDays: number | null;
  completedAt: Date | null;
  lastReceiptAt: Date | null;
  rows: CustodyProjectionRow[];
  steps: Array<{ id: string; sequence: number; supplierId: string; stepName: string | null }>;
  /** Effective OK per step (`effectiveOkQtyForStep`). */
  stageOk: Record<string, number>;
  unackIssues: Array<{ id: string; supplierId: string; docNumber: string }>;
  accessoryIssueCount: number;
  supplierNames: Record<string, string>;
  itemNames: Record<string, string>;
};

/**
 * The provisional custody projection of one WO, read with the caller's client — Tutup passes its
 * transaction so the gate and the debit notes are decided on what that transaction sees.
 */
export async function loadCustodyProjection(db: Db, woId: string): Promise<CustodyProjection | null> {
  const wo = await db.workOrder.findUnique({
    where: { id: woId },
    select: {
      custodyMode: true,
      custodyClosedAt: true,
      status: true,
      vendorId: true,
      plannedQty: true,
      actualQty: true,
      issuedAt: true,
      actualLeadDays: true,
      completedAt: true,
      consumptionPlan: true,
      steps: { select: { id: true, sequence: true, supplierId: true, stepName: true }, orderBy: { sequence: "asc" } },
      issues: {
        select: { id: true, docNumber: true, issueType: true, supplierId: true, items: true, acknowledged: true },
      },
      receipts: { select: { qtyReceived: true, receivedAt: true } },
      stageEvents: { select: { stepId: true, disposition: true, qtyConfirmed: true, kind: true, voidedAt: true } },
    },
  });
  if (!wo) return null;

  const events = toStageEvents(wo.stageEvents);
  const stageOk: Record<string, number> = {};
  const handoffOkByStepId: Record<string, number> = {};
  for (const step of wo.steps) {
    stageOk[step.id] = effectiveOkQtyForStep(events, step.id);
    // Consume proof counts receiver handoffs only; unlock reports gate issuing, they do not prove use.
    handoffOkByStepId[step.id] = sumOkQtyForStepKind(events, step.id, "HANDOFF");
  }

  const issues = toIssueRows(wo.issues, wo.vendorId);
  const returns = await readWoReturns(db, woId, wo.vendorId);
  const waiversDb = await db.cmtMaterialClaimWaiver.findMany({
    where: { woId },
    select: { supplierId: true, itemId: true, qty: true },
  });
  const waivers: CustodyWaiverRow[] = waiversDb.map((w) => ({ supplierId: w.supplierId, itemId: w.itemId, qty: Number(w.qty) }));

  const rows = projectAccessoryCustody({
    planLines: parseCustodyPlan(wo.consumptionPlan),
    steps: wo.steps,
    handoffOkByStepId,
    fgQtyReceived: wo.receipts.reduce((s, r) => s + Number(r.qtyReceived), 0),
    issues,
    returns,
    waivers,
  });

  const accIssues = wo.issues.filter((i) => i.issueType === "ACCESSORIES");
  const unackIssues = accIssues
    .filter((i) => !i.acknowledged)
    .map((i) => ({ id: i.id, supplierId: i.supplierId ?? wo.vendorId, docNumber: i.docNumber }));

  const supplierIds = [...new Set([wo.vendorId, ...wo.steps.map((s) => s.supplierId), ...rows.map((r) => r.supplierId)])];
  const itemIds = [...new Set(rows.map((r) => r.itemId))];
  const [suppliers, items] = await Promise.all([
    db.supplier.findMany({ where: { id: { in: supplierIds } }, select: { id: true, name: true } }),
    itemIds.length ? db.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, nameId: true } }) : Promise.resolve([]),
  ]);

  const lastReceiptAt = wo.receipts.reduce<Date | null>((m, r) => (m == null || r.receivedAt > m ? r.receivedAt : m), null);
  return {
    custodyMode: wo.custodyMode,
    custodyClosedAt: wo.custodyClosedAt,
    status: wo.status,
    vendorId: wo.vendorId,
    plannedQty: Number(wo.plannedQty),
    actualQty: wo.actualQty == null ? 0 : Number(wo.actualQty),
    issuedAt: wo.issuedAt,
    actualLeadDays: wo.actualLeadDays,
    completedAt: wo.completedAt,
    lastReceiptAt,
    rows,
    steps: wo.steps,
    stageOk,
    unackIssues,
    accessoryIssueCount: accIssues.length,
    supplierNames: Object.fromEntries(suppliers.map((s) => [s.id, s.name])),
    itemNames: Object.fromEntries(items.map((i) => [i.id, i.nameId])),
  };
}
