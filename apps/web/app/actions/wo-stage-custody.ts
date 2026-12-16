"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@elorae/db";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { runSerializable } from "@/lib/db/tx-retry";
import { computeActualLeadDays } from "@/lib/leadtime/calculations";
import {
  validateStageEventInput,
  wouldVoidBreakLaterSteps,
  type StageEventInput,
} from "@/lib/production/stage-events";
import { custodyCloseGate, type CustodyProjectionRow } from "@/lib/production/cmt-accessory-custody";
import { loadCustodyProjection, lockWorkOrder, toStageEvents } from "@/lib/production/custody-reader";

const round2 = (n: number) => Math.round(n * 100) / 100;
const EPS = 0.005;
const IZIN_BACA_WO = [PERMISSIONS.WORK_ORDERS_VIEW, PERMISSIONS.WORK_ORDERS_CREATE, PERMISSIONS.WORK_ORDERS_MANAGE];
const IZIN_BACA_TAGIHAN = [PERMISSIONS.VENDOR_BILLS_VIEW, PERMISSIONS.VENDOR_BILLS_MANAGE];
const alasanSchema = z.string().trim().min(1).max(191);

async function sesiDengan(izin: readonly string[]) {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");
  if (!izin.some((p) => hasPermission(session.user.permissions ?? [], p))) {
    throw Object.assign(new Error("Forbidden"), { status: 403 });
  }
  return session;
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
      await lockWorkOrder(tx, input.woId);
      const wo = await tx.workOrder.findUnique({
        where: { id: input.woId },
        select: {
          id: true,
          status: true,
          custodyClosedAt: true,
          steps: { select: { id: true, sequence: true, supplierId: true }, orderBy: { sequence: "asc" } },
        },
      });
      if (!wo) return { ok: false, code: "WO_TIDAK_DITEMUKAN" };
      // A draft's steps are recreated on edit, which would cascade its events away.
      if (wo.status === "DRAFT") return { ok: false, code: "WO_DRAF" };
      if (wo.status === "CANCELLED" || wo.status === "COMPLETED") return { ok: false, code: "WO_STATUS" };
      if (wo.custodyClosedAt) return { ok: false, code: "CUSTODY_DITUTUP" };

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
        select: { stepId: true, disposition: true, qtyConfirmed: true, kind: true, voidedAt: true },
      });
      const refuse = validateStageEventInput(wo.steps, toStageEvents(prior), input);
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

      // An unlock report is the CMT's own count, not a handoff to the next party.
      if (input.disposition === "OK" && input.kind === "HANDOFF") {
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

/**
 * Audited void of a stage event: the row stays (with who, when and why) and drops out of every sum.
 * Refused when a later step's effective OK would then exceed this step's.
 */
export async function voidWorkOrderStageEvent(args: {
  eventId: string;
  reason: string;
}): Promise<{ ok: true } | { ok: false; code: string }> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: "TANPA_AKSES" };
  }
  const alasan = alasanSchema.safeParse(args.reason);
  if (!alasan.success) return { ok: false, code: "ALASAN_WAJIB" };
  const actorId = session.user.id;
  const ev = await prisma.workOrderStageEvent.findUnique({ where: { id: args.eventId }, select: { woId: true } });
  if (!ev) return { ok: false, code: "TIDAK_DITEMUKAN" };

  try {
    return await runSerializable(async (tx) => {
      await lockWorkOrder(tx, ev.woId);
      const wo = await tx.workOrder.findUnique({
        where: { id: ev.woId },
        select: {
          custodyClosedAt: true,
          steps: { select: { id: true, sequence: true, supplierId: true } },
          stageEvents: { select: { id: true, stepId: true, disposition: true, qtyConfirmed: true, kind: true, voidedAt: true } },
        },
      });
      if (!wo) return { ok: false, code: "WO_TIDAK_DITEMUKAN" };
      if (wo.custodyClosedAt) return { ok: false, code: "CUSTODY_DITUTUP" };
      const target = wo.stageEvents.find((e) => e.id === args.eventId);
      if (!target) return { ok: false, code: "TIDAK_DITEMUKAN" };
      if (target.voidedAt) return { ok: true };
      const events = wo.stageEvents.map((e) => ({ ...toStageEvents([e])[0]!, id: e.id }));
      if (
        wouldVoidBreakLaterSteps({
          steps: wo.steps,
          events,
          voidEventId: args.eventId,
          getEventId: (e) => e.id,
        })
      ) {
        return { ok: false, code: "TAHAP_BERIKUT_LEBIH" };
      }
      await tx.workOrderStageEvent.update({
        where: { id: args.eventId },
        data: { voidedAt: new Date(), voidedById: actorId, voidReason: alasan.data },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: "WO_STAGE_EVENT_VOIDED",
          entityType: "WorkOrder",
          entityId: ev.woId,
          reason: alasan.data,
          changes: { eventId: args.eventId, stepId: target.stepId, qty: Number(target.qtyConfirmed) },
        },
      });
      return { ok: true };
    });
  } catch (e) {
    console.error("[voidWorkOrderStageEvent]", e);
    return { ok: false, code: "GAGAL" };
  } finally {
    revalidatePath(`/backoffice/work-orders/${ev.woId}`);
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
  const issue = await prisma.materialIssue.findUnique({ where: { id: args.issueId }, select: { woId: true } });
  if (!issue) return { ok: false, code: "TIDAK_DITEMUKAN" };
  try {
    await runSerializable(async (tx) => {
      // Serializes with Tutup, which reads the acknowledged flags in its own transaction.
      await lockWorkOrder(tx, issue.woId);
      await tx.materialIssue.updateMany({
        where: { id: args.issueId, acknowledged: false },
        data: { acknowledged: true, ackAt: new Date(), ackPhotoUrl: args.ackPhotoUrl?.trim() || null },
      });
    });
  } catch (e) {
    console.error("[acknowledgeMaterialIssue]", e);
    return { ok: false, code: "GAGAL" };
  }
  revalidatePath(`/backoffice/work-orders/${issue.woId}`);
  return { ok: true };
}

export async function getWoAccessoryCustody(woId: string) {
  await sesiDengan(IZIN_BACA_WO);
  const loaded = await loadCustodyProjection(prisma, woId);
  if (!loaded) return null;
  const gate = custodyCloseGate({
    custodyMode: loaded.custodyMode,
    custodyClosedAt: loaded.custodyClosedAt,
    rows: loaded.rows,
  });
  const claims = await prisma.cmtMaterialClaim.findMany({
    where: { woId },
    orderBy: { finalizedAt: "asc" },
    select: { id: true, docNumber: true, supplierId: true, status: true, totalAmount: true, openAmount: true, appliedAmount: true },
  });
  return {
    ...loaded,
    gate,
    claims: claims.map((c) => ({
      ...c,
      totalAmount: Number(c.totalAmount),
      openAmount: Number(c.openAmount),
      appliedAmount: Number(c.appliedAmount),
    })),
  };
}

export type TutupCustodyResult =
  | { ok: true; claimIds: string[] }
  | { ok: false; code: string; blockers?: string[] };

/**
 * Finalize accessory custody. Without `postClaims` it only closes when nothing is chargeable; with it
 * (`cmt_material_claims:decide`), each supplier's chargeable residual becomes a debit note
 * (`CmtMaterialClaim`), rounded to 2 decimals. Read inside the transaction under the WO lock. A WO
 * held at PARTIAL by the custody gate (`receiveFG`) becomes COMPLETED here when its target is met,
 * with lead days to its last receipt.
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
  if (postClaims && !hasPermission(session.user.permissions ?? [], PERMISSIONS.CMT_MATERIAL_CLAIMS_DECIDE)) {
    return { ok: false, code: "TANPA_AKSES_NOTA_DEBET" };
  }

  try {
    return await runSerializable(async (tx) => {
      await lockWorkOrder(tx, woId);
      const loaded = await loadCustodyProjection(tx, woId);
      if (!loaded) return { ok: false, code: "WO_TIDAK_DITEMUKAN" };

      const gate = custodyCloseGate({
        custodyMode: loaded.custodyMode,
        custodyClosedAt: loaded.custodyClosedAt,
        rows: loaded.rows,
      });
      const tersisa = gate.blockers.filter((b) => !(postClaims && b === "UNEXPLAINED_RESIDUAL"));
      if (tersisa.length > 0) return { ok: false, code: "GATE", blockers: tersisa };

      const claimIds: string[] = [];
      if (postClaims) {
        const bySupplier = new Map<string, CustodyProjectionRow[]>();
        for (const row of loaded.rows) {
          if (row.chargeableQty <= EPS) continue;
          const list = bySupplier.get(row.supplierId) ?? [];
          list.push(row);
          bySupplier.set(row.supplierId, list);
        }
        // Numbered after every claim the WO ever had, so reopening and closing again never reuses a number.
        let seq = await tx.cmtMaterialClaim.count({ where: { woId } });
        for (const [supplierId, lines] of bySupplier) {
          seq += 1;
          const baris = lines.map((l) => ({
            itemId: l.itemId,
            qty: l.chargeableQty,
            unitCost: round2(l.avgUnitCost),
            amount: round2(l.chargeableRp),
          }));
          const totalAmount = round2(baris.reduce((s, l) => s + l.amount, 0));
          const claim = await tx.cmtMaterialClaim.create({
            data: {
              docNumber: `NDB/${woId.slice(-6)}/${supplierId.slice(-4)}/${seq}`,
              woId,
              supplierId,
              status: "DISETUJUI",
              totalAmount,
              openAmount: totalAmount,
              appliedAmount: 0,
              finalizedById: userId,
              lines: { create: baris },
            },
            select: { id: true },
          });
          claimIds.push(claim.id);
        }
      }

      const selesai = loaded.status === "PARTIAL" && loaded.actualQty >= loaded.plannedQty;
      const completedAt = loaded.lastReceiptAt ?? new Date();
      await tx.workOrder.update({
        where: { id: woId },
        data: {
          custodyClosedAt: new Date(),
          custodyClosedById: userId,
          ...(selesai
            ? {
                status: "COMPLETED",
                completedAt,
                ...(loaded.actualLeadDays == null && loaded.issuedAt
                  ? { actualLeadDays: computeActualLeadDays(loaded.issuedAt, completedAt) }
                  : {}),
              }
            : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: "WO_CUSTODY_CLOSED",
          entityType: "WorkOrder",
          entityId: woId,
          changes: { claimIds, completed: selesai },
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

/**
 * "Buka lagi custody": cancels the WO's unapplied debit notes (DIBATALKAN) and reopens custody, so a
 * late receipt, issue or return can be recorded and Tutup run again. Refused while any claim has an
 * applied amount — void the bill that deducted it first. A WO that Tutup completed drops back to PARTIAL.
 */
export async function bukaLagiCustodyWo(args: {
  woId: string;
  reason: string;
}): Promise<{ ok: true } | { ok: false; code: string }> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.CMT_MATERIAL_CLAIMS_DECIDE)) {
    return { ok: false, code: "TANPA_AKSES" };
  }
  const alasan = alasanSchema.safeParse(args.reason);
  if (!alasan.success) return { ok: false, code: "ALASAN_WAJIB" };
  const userId = session.user.id;
  try {
    return await runSerializable(async (tx) => {
      await lockWorkOrder(tx, args.woId);
      const wo = await tx.workOrder.findUnique({
        where: { id: args.woId },
        select: { custodyClosedAt: true, status: true },
      });
      if (!wo) return { ok: false, code: "WO_TIDAK_DITEMUKAN" };
      if (!wo.custodyClosedAt) return { ok: false, code: "CUSTODY_BELUM_DITUTUP" };
      if (wo.status === "CANCELLED") return { ok: false, code: "WO_STATUS" };
      const ids = (
        await tx.cmtMaterialClaim.findMany({
          where: { woId: args.woId, status: { not: "DIBATALKAN" } },
          select: { id: true },
          orderBy: { id: "asc" },
        })
      ).map((c) => c.id);
      // Same lock createVendorBill takes before applying a claim.
      for (const id of ids) await tx.$queryRaw`SELECT \`id\` FROM \`CmtMaterialClaim\` WHERE \`id\` = ${id} FOR UPDATE`;
      const locked = await tx.cmtMaterialClaim.findMany({ where: { id: { in: ids } }, select: { id: true, appliedAmount: true } });
      if (locked.some((c) => Number(c.appliedAmount) > EPS)) return { ok: false, code: "NOTA_DEBET_SUDAH_DIPOTONG" };
      if (ids.length > 0) {
        await tx.cmtMaterialClaim.updateMany({ where: { id: { in: ids } }, data: { status: "DIBATALKAN", openAmount: 0 } });
      }
      await tx.workOrder.update({
        where: { id: args.woId },
        data: {
          custodyClosedAt: null,
          custodyClosedById: null,
          ...(wo.status === "COMPLETED" ? { status: "PARTIAL", completedAt: null, actualLeadDays: null } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: "WO_CUSTODY_REOPENED",
          entityType: "WorkOrder",
          entityId: args.woId,
          reason: alasan.data,
          changes: { cancelledClaimIds: ids, statusBefore: wo.status },
        },
      });
      return { ok: true };
    });
  } catch (e) {
    console.error("[bukaLagiCustodyWo]", e);
    return { ok: false, code: "GAGAL" };
  } finally {
    revalidatePath(`/backoffice/work-orders/${args.woId}`);
  }
}

/** Waive part of a supplier's unexplained accessory residual (audited, reason required). */
export async function catatPembebasanAksesori(args: {
  woId: string;
  supplierId: string;
  itemId: string;
  qty: number;
  reason: string;
}): Promise<{ ok: true } | { ok: false; code: string; residual?: number }> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.CMT_MATERIAL_CLAIMS_DECIDE)) {
    return { ok: false, code: "TANPA_AKSES" };
  }
  const alasan = alasanSchema.safeParse(args.reason);
  if (!alasan.success) return { ok: false, code: "ALASAN_WAJIB" };
  if (!(Number.isFinite(args.qty) && args.qty > 0)) return { ok: false, code: "QTY_TIDAK_VALID" };
  const userId = session.user.id;
  try {
    return await runSerializable(async (tx) => {
      await lockWorkOrder(tx, args.woId);
      const loaded = await loadCustodyProjection(tx, args.woId);
      if (!loaded) return { ok: false, code: "WO_TIDAK_DITEMUKAN" };
      if (loaded.custodyMode !== "CUSTODY") return { ok: false, code: "LEGACY_MODE" };
      if (loaded.custodyClosedAt) return { ok: false, code: "CUSTODY_DITUTUP" };
      const row = loaded.rows.find((r) => r.supplierId === args.supplierId && r.itemId === args.itemId);
      const residual = row?.chargeableQty ?? 0;
      if (args.qty > residual + EPS) return { ok: false, code: "MELEBIHI_SISA", residual };
      const w = await tx.cmtMaterialClaimWaiver.create({
        data: {
          woId: args.woId,
          supplierId: args.supplierId,
          itemId: args.itemId,
          qty: args.qty,
          reason: alasan.data,
          createdById: userId,
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: "WO_ACCESSORY_WAIVED",
          entityType: "WorkOrder",
          entityId: args.woId,
          reason: alasan.data,
          changes: { waiverId: w.id, supplierId: args.supplierId, itemId: args.itemId, qty: args.qty },
        },
      });
      return { ok: true };
    });
  } catch (e) {
    console.error("[catatPembebasanAksesori]", e);
    return { ok: false, code: "GAGAL" };
  } finally {
    revalidatePath(`/backoffice/work-orders/${args.woId}`);
  }
}

export async function listStageEvents(woId: string) {
  await sesiDengan(IZIN_BACA_WO);
  const rows = await prisma.workOrderStageEvent.findMany({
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
      reworkToStepId: true,
      voidedAt: true,
      voidReason: true,
    },
  });
  return rows.map((r) => ({ ...r, qtyConfirmed: Number(r.qtyConfirmed) }));
}

/** Open debit notes for a supplier (for VendorBill deduction picker). */
export async function listOpenCmtMaterialClaims(supplierId: string) {
  await sesiDengan(IZIN_BACA_TAGIHAN);
  const rows = await prisma.cmtMaterialClaim.findMany({
    where: {
      supplierId,
      status: { in: ["DISETUJUI", "SEBAGIAN"] },
      openAmount: { gt: 0 },
    },
    select: {
      id: true,
      docNumber: true,
      woId: true,
      wo: { select: { docNumber: true } },
      openAmount: true,
      totalAmount: true,
      status: true,
    },
    orderBy: { finalizedAt: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    docNumber: r.docNumber,
    woId: r.woId,
    woDocNumber: r.wo.docNumber,
    openAmount: Number(r.openAmount),
    totalAmount: Number(r.totalAmount),
    status: r.status,
  }));
}
