"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@elorae/db";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { runSerializable } from "@/lib/db/tx-retry";
import {
  sumOkQtyForStep,
  validateStageEventInput,
  type StageEventInput,
} from "@/lib/production/stage-events";
import { barisHargaPengeluaran } from "@/lib/production/kembali-bahan";
import {
  custodyCloseGate,
  projectAccessoryCustody,
  type CustodyIssueRow,
  type CustodyPlanLine,
  type CustodyProjectionRow,
  type CustodyWaiverRow,
} from "@/lib/production/cmt-accessory-custody";

function parsePlan(raw: unknown): CustodyPlanLine[] {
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

export type ConfirmStageResult =
  | { ok: true; id: string; ulangan?: boolean }
  | { ok: false; code: string };

export async function confirmWorkOrderStageEvent(
  input: StageEventInput & { woId: string }
): Promise<ConfirmStageResult> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: "TANPA_AKSES" };
  }
  const actorId = session.user.id;

  try {
    return await runSerializable(async (tx) => {
      await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${input.woId} FOR UPDATE`;
      const wo = await tx.workOrder.findUnique({
        where: { id: input.woId },
        select: {
          id: true,
          custodyMode: true,
          status: true,
          steps: { select: { id: true, sequence: true, supplierId: true }, orderBy: { sequence: "asc" } },
        },
      });
      if (!wo) return { ok: false, code: "WO_TIDAK_DITEMUKAN" };
      if (wo.status === "CANCELLED" || wo.status === "COMPLETED") return { ok: false, code: "WO_STATUS" };

      const existingKey = await tx.workOrderStageEvent.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        select: { id: true, woId: true },
      });
      if (existingKey) {
        if (existingKey.woId !== input.woId) return { ok: false, code: "KUNCI_BENTROK" };
        return { ok: true, id: existingKey.id, ulangan: true };
      }

      const prior = await tx.workOrderStageEvent.findMany({
        where: { woId: input.woId },
        select: { stepId: true, disposition: true, qtyConfirmed: true },
      });
      const refuse = validateStageEventInput(
        wo.steps,
        prior.map((e) => ({
          stepId: e.stepId,
          disposition: e.disposition,
          qtyConfirmed: Number(e.qtyConfirmed),
        })),
        input
      );
      if (refuse) return { ok: false, code: refuse };

      const row = await tx.workOrderStageEvent.create({
        data: {
          woId: input.woId,
          stepId: input.stepId,
          supplierId: input.supplierId,
          kind: input.kind,
          disposition: input.disposition,
          qtyConfirmed: input.qtyConfirmed,
          countedByParty: input.countedByParty,
          countedById: input.countedById ?? null,
          actorId,
          notes: input.notes?.trim() || null,
          reworkToStepId: input.reworkToStepId ?? null,
          idempotencyKey: input.idempotencyKey,
        },
        select: { id: true },
      });

      if (input.disposition === "OK") {
        await tx.workOrderStep.update({
          where: { id: input.stepId },
          data: { receivedAt: new Date() },
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: "WO_STAGE_EVENT",
          entityType: "WorkOrder",
          entityId: input.woId,
          changes: {
            stepId: input.stepId,
            kind: input.kind,
            disposition: input.disposition,
            qty: input.qtyConfirmed,
          },
        },
      });

      return { ok: true, id: row.id };
    });
  } catch (e) {
    console.error("[confirmWorkOrderStageEvent]", e);
    return { ok: false, code: "GAGAL" };
  } finally {
    revalidatePath(`/backoffice/work-orders/${input.woId}`);
  }
}

export async function acknowledgeMaterialIssue(args: {
  issueId: string;
  ackPhotoUrl?: string | null;
}): Promise<{ ok: true } | { ok: false; code: string }> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: "TANPA_AKSES" };
  }
  const issue = await prisma.materialIssue.findUnique({
    where: { id: args.issueId },
    select: { id: true, woId: true, acknowledged: true },
  });
  if (!issue) return { ok: false, code: "TIDAK_DITEMUKAN" };
  if (issue.acknowledged) return { ok: true };
  await prisma.materialIssue.update({
    where: { id: issue.id },
    data: {
      acknowledged: true,
      ackAt: new Date(),
      ackPhotoUrl: args.ackPhotoUrl?.trim() || null,
    },
  });
  revalidatePath(`/backoffice/work-orders/${issue.woId}`);
  return { ok: true };
}

async function loadCustodyProjection(woId: string): Promise<{
  custodyMode: "LEGACY" | "CUSTODY";
  custodyClosedAt: Date | null;
  rows: CustodyProjectionRow[];
  steps: Array<{ id: string; sequence: number; supplierId: string; stepName: string | null }>;
  stageOk: Record<string, number>;
  unackIssues: Array<{ id: string; supplierId: string; docHint: string }>;
} | null> {
  const wo = await prisma.workOrder.findUnique({
    where: { id: woId },
    select: {
      custodyMode: true,
      custodyClosedAt: true,
      consumptionPlan: true,
      steps: {
        select: { id: true, sequence: true, supplierId: true, stepName: true },
        orderBy: { sequence: "asc" },
      },
      issues: {
        select: { id: true, issueType: true, supplierId: true, items: true, acknowledged: true },
      },
      receipts: { select: { qtyReceived: true } },
      stageEvents: {
        select: { stepId: true, disposition: true, qtyConfirmed: true, kind: true },
      },
    },
  });
  if (!wo) return null;

  const planLines = parsePlan(wo.consumptionPlan);
  const handoffOkByStepId: Record<string, number> = {};
  const allOkEvents = wo.stageEvents.map((e) => ({
    stepId: e.stepId,
    disposition: e.disposition,
    qtyConfirmed: Number(e.qtyConfirmed),
  }));
  // Consume base uses receiver handoffs only; unlock headroom counts every OK (incl. unlock reports).
  const handoffOnly = wo.stageEvents
    .filter((e) => e.kind === "HANDOFF")
    .map((e) => ({
      stepId: e.stepId,
      disposition: e.disposition,
      qtyConfirmed: Number(e.qtyConfirmed),
    }));
  for (const step of wo.steps) {
    handoffOkByStepId[step.id] = sumOkQtyForStep(handoffOnly, step.id);
  }
  // Unlock headroom for issue writers uses all OK events (see issueMaterials).
  void allOkEvents;

  const issues: CustodyIssueRow[] = [];
  for (const iss of wo.issues) {
    const supplierId = iss.supplierId ?? "";
    for (const b of barisHargaPengeluaran(iss.items)) {
      issues.push({
        id: iss.id,
        supplierId,
        itemId: b.itemId,
        qty: Number(b.qty),
        unitCost: b.harga ? Number(b.harga) : 0,
        acknowledged: iss.acknowledged,
        issueType: iss.issueType,
      });
    }
  }

  const returns = await prisma.stockAdjustment.findMany({
    where: { source: "WO_MATERIAL_RETURN", externalRef: woId },
    select: { itemId: true, qtyChange: true },
  });
  // Legacy returns are WO-scoped without supplier; attribute to header issues' suppliers via item only → use first issue supplier for item.
  const supplierByItem = new Map<string, string>();
  for (const i of issues) {
    if (!supplierByItem.has(i.itemId) && i.supplierId) supplierByItem.set(i.itemId, i.supplierId);
  }
  const returnRows = returns.map((r) => ({
    supplierId: supplierByItem.get(r.itemId) ?? "",
    itemId: r.itemId,
    qty: Math.abs(Number(r.qtyChange)),
  }));

  const waiversDb = await prisma.cmtMaterialClaimWaiver.findMany({
    where: { woId },
    select: { supplierId: true, itemId: true, qty: true },
  });
  const waivers: CustodyWaiverRow[] = waiversDb.map((w) => ({
    supplierId: w.supplierId,
    itemId: w.itemId,
    qty: Number(w.qty),
  }));

  const fgQtyReceived = wo.receipts.reduce((s, r) => s + Number(r.qtyReceived), 0);
  const rows = projectAccessoryCustody({
    planLines,
    steps: wo.steps,
    handoffOkByStepId,
    fgQtyReceived,
    issues,
    returns: returnRows,
    waivers,
  });

  const unackIssues = wo.issues
    .filter((i) => i.issueType === "ACCESSORIES" && !i.acknowledged)
    .map((i) => ({ id: i.id, supplierId: i.supplierId ?? "", docHint: i.id.slice(-8) }));

  return {
    custodyMode: wo.custodyMode,
    custodyClosedAt: wo.custodyClosedAt,
    rows,
    steps: wo.steps,
    stageOk: handoffOkByStepId,
    unackIssues,
  };
}

export async function getWoAccessoryCustody(woId: string) {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");
  const boleh = [PERMISSIONS.WORK_ORDERS_VIEW, PERMISSIONS.WORK_ORDERS_CREATE, PERMISSIONS.WORK_ORDERS_MANAGE];
  if (!boleh.some((p) => hasPermission(session.user.permissions ?? [], p))) {
    throw Object.assign(new Error("Forbidden"), { status: 403 });
  }
  const loaded = await loadCustodyProjection(woId);
  if (!loaded) return null;
  const gate = custodyCloseGate({
    custodyMode: loaded.custodyMode,
    custodyClosedAt: loaded.custodyClosedAt,
    rows: loaded.rows,
  });
  return { ...loaded, gate };
}

export type TutupCustodyResult =
  | { ok: true; claimIds: string[] }
  | { ok: false; code: string; blockers?: string[] };

/**
 * Finalize accessory custody. Phase 3a: mark closed when residuals are clear (no money).
 * Phase 3b: also posts CmtMaterialClaim debit notes for chargeable rows (after waive/return).
 * For 3a gates, chargeable must be 0 — so Tutup with money is 3b when we allow posting claims for residual.
 *
 * Implementation: if chargeable > 0 and `postClaims` true, create debit notes then close.
 * Close/cancel callers use gate with chargeable must be explained — for 3b, posting IS explaining.
 */
export async function tutupCustodyWo(
  woId: string,
  opts?: { postClaims?: boolean }
): Promise<TutupCustodyResult> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: "TANPA_AKSES" };
  }
  const userId = session.user.id;
  const postClaims = opts?.postClaims === true;
  if (
    postClaims &&
    !hasPermission(session.user.permissions ?? [], PERMISSIONS.CMT_MATERIAL_CLAIMS_DECIDE)
  ) {
    return { ok: false, code: "TANPA_AKSES_NOTA_DEBET" };
  }

  try {
    return await runSerializable(async (tx) => {
      await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${woId} FOR UPDATE`;
      const loaded = await loadCustodyProjection(woId);
      if (!loaded) return { ok: false, code: "WO_TIDAK_DITEMUKAN" };

      if (!postClaims) {
        const gate = custodyCloseGate({
          custodyMode: loaded.custodyMode,
          custodyClosedAt: loaded.custodyClosedAt,
          rows: loaded.rows,
        });
        if (!gate.canTutup) {
          return { ok: false, code: "GATE", blockers: gate.blockers };
        }
        await tx.workOrder.update({
          where: { id: woId },
          data: { custodyClosedAt: new Date(), custodyClosedById: userId },
        });
        return { ok: true, claimIds: [] };
      }

      // 3b: unack still blocks; unexplained residual becomes debit notes.
      if (loaded.custodyMode === "LEGACY") return { ok: false, code: "LEGACY_MODE" };
      if (loaded.custodyClosedAt) return { ok: false, code: "ALREADY_CLOSED" };
      if (loaded.rows.some((r) => r.unackBlocker)) {
        return { ok: false, code: "GATE", blockers: ["UNACK_ISSUE"] };
      }

      const claimIds: string[] = [];
      const bySupplier = new Map<string, CustodyProjectionRow[]>();
      for (const row of loaded.rows) {
        if (row.chargeableQty <= 0) continue;
        const list = bySupplier.get(row.supplierId) ?? [];
        list.push(row);
        bySupplier.set(row.supplierId, list);
      }

      let seq = 0;
      for (const [supplierId, lines] of bySupplier) {
        seq += 1;
        const totalAmount = lines.reduce((s, l) => s + l.chargeableRp, 0);
        const docNumber = `NDB/${woId.slice(-6)}/${supplierId.slice(-4)}/${seq}`;
        const claim = await tx.cmtMaterialClaim.create({
          data: {
            docNumber,
            woId,
            supplierId,
            status: "DISETUJUI",
            totalAmount,
            openAmount: totalAmount,
            appliedAmount: 0,
            finalizedById: userId,
            lines: {
              create: lines.map((l) => ({
                itemId: l.itemId,
                qty: l.chargeableQty,
                unitCost: l.avgUnitCost,
                amount: l.chargeableRp,
              })),
            },
          },
          select: { id: true },
        });
        claimIds.push(claim.id);
      }

      await tx.workOrder.update({
        where: { id: woId },
        data: { custodyClosedAt: new Date(), custodyClosedById: userId },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: "WO_CUSTODY_CLOSED",
          entityType: "WorkOrder",
          entityId: woId,
          changes: { claimIds },
        },
      });
      return { ok: true, claimIds };
    });
  } catch (e) {
    console.error("[tutupCustodyWo]", e);
    return { ok: false, code: "GAGAL" };
  } finally {
    revalidatePath(`/backoffice/work-orders/${woId}`);
  }
}

export async function listStageEvents(woId: string) {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");
  return prisma.workOrderStageEvent.findMany({
    where: { woId },
    orderBy: { confirmedAt: "asc" },
    select: {
      id: true,
      stepId: true,
      supplierId: true,
      kind: true,
      disposition: true,
      qtyConfirmed: true,
      countedByParty: true,
      countedById: true,
      notes: true,
      confirmedAt: true,
      idempotencyKey: true,
    },
  });
}

/** Open debit notes for a supplier (for VendorBill deduction picker). */
export async function listOpenCmtMaterialClaims(supplierId: string) {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");
  return prisma.cmtMaterialClaim.findMany({
    where: {
      supplierId,
      status: { in: ["DISETUJUI", "SEBAGIAN"] },
      openAmount: { gt: 0 },
    },
    select: {
      id: true,
      docNumber: true,
      woId: true,
      openAmount: true,
      totalAmount: true,
      status: true,
    },
    orderBy: { finalizedAt: "asc" },
  });
}
