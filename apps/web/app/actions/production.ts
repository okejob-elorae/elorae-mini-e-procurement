'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { Decimal } from 'decimal.js';
import { prisma, moveMainStock } from '@elorae/db';
import type { StockLedgerRefType } from '@elorae/db';
import { decimalKeAngka } from '@/lib/db/decimal-ke-angka';
import { antrekanPushStok } from "@/lib/jubelio/antre-push-stok";
import { generateDocNumber } from '@/lib/docNumber';
import { docNumberPeriod } from "@/lib/doc-numbers/period";
import { maxIssuedNumber, resyncedCounter } from "@/lib/doc-numbers/recover";
import { normalizePrefix } from "@/lib/doc-numbers/validate";
import {
  generateMaterialPlan,
  resolvePlanStepPointers,
  type MaterialPlanItem,
  type MaterialPlanOptions,
} from '@/lib/production/planning';
import { accessoryHeadroomPerItem, qtyPerItem } from '@/lib/production/accessory-headroom';
import { lockWorkOrder, parseCustodyPlan, readWoReturns, toIssueRows, toStageEvents } from '@/lib/production/custody-reader';
import { MaterialPlanBlockedError } from '@/lib/production/scoped-bom';
import { rollShortfalls, rollsForItem, withRollItemIds, type RollEntry, type RollKeluar } from '@/lib/production/roll-allocation';
import { fabricShortfalls, type FabricShortfall } from '@/lib/work-orders/fabric-gate';
import { distinctWoVendors, pemasokJahit, resolveWoHeaderVendorId } from '@/lib/work-orders/vendor-resolve';
import {
  bestFitRollAllocation,
  type RollAllocationResult,
  type RollCandidate,
} from "@/lib/production/best-fit-rolls";
import { reconcileWorkOrder } from '@/lib/production/reconciliation';
import { calculateMovingAverage } from '@/lib/inventory/costing';
import { notifyWOCreated, notifyWOStatusUpdated, notifyWOMaterialsIssued, notifyWOCompleted } from '@/lib/notifications/events';
import { getActorName } from "@/lib/notifications/actor-name";
import { auth } from '@/lib/auth';
import { assertActor } from "@/lib/auth/assert-actor";
import { logAudit } from '@/lib/audit';
import { requirePermission, hasPermission, PERMISSIONS } from '@/lib/rbac';
import { postFgReceiptJournalAman, type HasilPostingPenerimaanFG } from '@/lib/production/fg-receipt-journal-aman';
import {
  listWorkOrders as listWorkOrdersLib,
  type ListWorkOrdersFilters,
  type ListWorkOrdersOpts,
} from '@/lib/work-orders/queries';
import { resolveWoLeadTimeFields } from '@/lib/leadtime/wo-snapshot';
import { computeActualLeadDays } from '@/lib/leadtime/calculations';
import { formatDateOnlyJakarta } from '@/lib/date-only';
import { getWoShortages, woMasihButuhBahan, type WoShortage } from '@/lib/item-requests/shortage';
import { cancelOpenLinesForWo, ensureRequestForWo, getUncoveredShortages, syncRequestForWo } from '@/lib/item-requests/mutations';
import { applyChainSignal } from '@/lib/leadtime/auto-confirm';
import { toReceiptRefusal, type ReceiptRefusal, type ReceiptRefusalCode } from "@/lib/inventory/receipt-refusal";
import { WorkOrderNotFoundError } from "@/lib/inventory/receipt-errors";
import { runSerializable } from "@/lib/db/tx-retry";
import { bentrokKunciKiriman } from "@/lib/receivables/idempoten";
import { bagiBiayaPerBaris, rincianBiayaPenerimaan, type DasarBiayaPenerimaan } from "@/lib/production/biaya-penerimaan";
import { bacaDasarBiayaPenerimaan } from "@/lib/production/biaya-penerimaan-queries";
import { ProduksiDitolakError, type KodeTolakProduksi } from "@/lib/production/galat-produksi";
import { bacaSisaBahanWo, kembalikanBahanWo, type HasilKembaliBahan } from "@/lib/production/kembali-bahan-writer";
import { BATAS_ALASAN_BATAL_WO, bahanMasihDiCmt, barisPengeluaran, type KodeTolakKembaliBahan } from "@/lib/production/kembali-bahan";
import { ringkasanBahanWo, type RingkasanBahanWo } from "@/lib/production/kembali-bahan-queries";

// Prisma uses CUID, not UUID - accept non-empty string for IDs
const idStr = z.string().min(1);

/** Siapa pun yang membuat/mengelola perintah kerja juga boleh membacanya. */
const IZIN_BACA_WO = [
  PERMISSIONS.WORK_ORDERS_VIEW,
  PERMISSIONS.WORK_ORDERS_CREATE,
  PERMISSIONS.WORK_ORDERS_MANAGE,
];

/**
 * Pagar aksi BACA di berkas ini. Setiap ekspor `"use server"` adalah titik akhir
 * yang bisa dipanggil siapa pun yang sudah masuk — tanpa pagar ini akun
 * salesman/SPG bisa membaca perintah kerja, biaya bahan, dan nota CMT. Cukup
 * SALAH SATU izin; melempar seperti `requirePermission` supaya bentuk kembalian
 * untuk yang sah tidak berubah. Dipasang sebelum satu kueri pun berjalan.
 */
async function wajibBolehBaca(izin: readonly string[]): Promise<void> {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");
  const punya = session.user.permissions ?? [];
  if (!izin.some((kode) => hasPermission(punya, kode))) {
    throw Object.assign(new Error("Forbidden: Insufficient permissions"), { status: 403 });
  }
}

/** Parse consumptionPlan from DB (Json = string or object) to array for client. */
function parseConsumptionPlan(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Item row included on WO (e.g. finishedGood) — every Decimal field becomes a number (`decimalKeAngka`). */
function serializeIncludedItemForClient(item: unknown): unknown {
  if (item == null || typeof item !== 'object') return item;
  return decimalKeAngka(item as Record<string, unknown>);
}

/** VendorReturn row on WO — totalValue and optional linked GRN.totalAmount. */
function serializeVendorReturnForClient(ret: unknown): unknown {
  if (ret == null || typeof ret !== 'object') return ret;
  const r = ret as Record<string, unknown>;
  const grn = r.grn;
  let serializedGrn: unknown = grn;
  if (grn != null && typeof grn === 'object') {
    const g = grn as Record<string, unknown>;
    serializedGrn = {
      ...g,
      totalAmount: g.totalAmount != null ? Number(g.totalAmount) : null,
    };
  }
  return {
    ...r,
    totalValue: r.totalValue != null ? Number(r.totalValue) : 0,
    grn: serializedGrn,
  };
}

/** Serialize WO (and optional includes) to plain object for Client Components (no Prisma Decimal). */
function serializeWorkOrder(wo: {
  id: string;
  docNumber: string;
  poId?: string | null;
  vendorId: string;
  finishedGoodId: string;
  consumptionMaterialId?: string | null;
  outputMode: string;
  plannedQty: unknown;
  expectedConsumption?: unknown;
  actualQty?: unknown;
  targetDate: Date | null;
  status: string;
  issuedAt: Date | null;
  completedAt: Date | null;
  canceledAt: Date | null;
  canceledReason: string | null;
  consumptionPlan: unknown;
  skuBreakdown?: unknown;
  rollBreakdown?: unknown;
  notes: string | null;
  syncStatus?: string;
  custodyMode?: "LEGACY" | "CUSTODY" | string;
  custodyClosedAt?: Date | null;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  po?: { id: string; docNumber: string } | null;
  vendor?: unknown;
  finishedGood?: unknown;
  issues?: Array<{ id: string; docNumber: string; issueType: string; totalCost: unknown; issuedAt: Date; [k: string]: unknown }>;
  receipts?: Array<{ id: string; docNumber: string; qtyReceived: unknown; qtyRejected?: unknown; qtyAccepted: unknown; materialCost?: unknown; serviceCost?: unknown; additionalCost?: unknown; avgCostPerUnit?: unknown; totalCostValue?: unknown; receivedAt: Date; [k: string]: unknown }>;
  returns?: unknown[];
  steps?: Array<{
    id: string;
    sequence: number;
    supplierId: string;
    stepName: string | null;
    servicePrice: unknown;
    qty: unknown;
    totalCost: unknown;
    issueDocNumber: string | null;
    receiptDocNumber: string | null;
    issuedAt: Date | null;
    receivedAt: Date | null;
    notes: string | null;
    supplier?: { id: string; name: string; code: string } | null;
  }>;
}) {
  const plan = parseConsumptionPlan(wo.consumptionPlan);
  const out: Record<string, unknown> = {
    id: wo.id,
    docNumber: wo.docNumber,
    poId: wo.poId ?? null,
    po: wo.po ?? null,
    vendorId: wo.vendorId,
    finishedGoodId: wo.finishedGoodId,
    consumptionMaterialId: (wo as { consumptionMaterialId?: string | null }).consumptionMaterialId ?? null,
    custodyMode: wo.custodyMode === "CUSTODY" ? "CUSTODY" : "LEGACY",
    custodyClosedAt: wo.custodyClosedAt ?? null,
    outputMode: wo.outputMode,
    plannedQty: Number(wo.plannedQty),
    expectedConsumption: wo.expectedConsumption != null ? Number(wo.expectedConsumption) : null,
    actualQty: wo.actualQty != null ? Number(wo.actualQty) : null,
    targetDate: wo.targetDate,
    status: wo.status,
    issuedAt: wo.issuedAt,
    completedAt: wo.completedAt,
    canceledAt: wo.canceledAt,
    canceledReason: wo.canceledReason,
    consumptionPlan: plan,
    skuBreakdown: (() => {
      const raw = wo.skuBreakdown;
      if (raw == null) return null;
      const parsed = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
      return parsed && typeof parsed === 'object' ? parsed : null;
    })(),
    rollBreakdown: (() => {
      const raw = wo.rollBreakdown;
      if (raw == null) return null;
      const parsed = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
      return Array.isArray(parsed) ? parsed : null;
    })(),
    notes: wo.notes,
    chainSnapshot: (wo as { chainSnapshot?: unknown }).chainSnapshot ?? null,
    chainTotalDays: (wo as { chainTotalDays?: number | null }).chainTotalDays ?? null,
    chainConfirmedStepIndex:
      (wo as { chainConfirmedStepIndex?: number | null }).chainConfirmedStepIndex ?? null,
    chainConfirmedAt: (wo as { chainConfirmedAt?: Date | null }).chainConfirmedAt ?? null,
    chainConfirmedSource:
      (wo as { chainConfirmedSource?: string | null }).chainConfirmedSource ?? null,
    actualLeadDays: (wo as { actualLeadDays?: number | null }).actualLeadDays ?? null,
    syncStatus: wo.syncStatus,
    createdById: wo.createdById,
    createdAt: wo.createdAt,
    updatedAt: wo.updatedAt,
    vendor: wo.vendor ?? undefined,
    /** Distinct header + step vendors for detail/print (#604). */
    vendors: distinctWoVendors(
      wo.vendor && typeof wo.vendor === "object" && "id" in (wo.vendor as object)
        ? (wo.vendor as { id: string; name: string; code: string })
        : wo.vendorId
          ? { id: wo.vendorId, name: "", code: "" }
          : null,
      (wo.steps ?? []).map((s) => s.supplier ?? null),
    ),
    finishedGood: serializeIncludedItemForClient(wo.finishedGood) as typeof wo.finishedGood,
    issues: (wo.issues ?? []).map((iss) => {
      const row = iss as Record<string, unknown>;
      return {
        id: iss.id,
        docNumber: iss.docNumber,
        woId: typeof row.woId === "string" ? row.woId : "",
        issueType: iss.issueType,
        isPartial: Boolean(row.isPartial),
        items: row.items ?? null,
        totalCost: Number(iss.totalCost),
        issuedAt: iss.issuedAt,
        notes: typeof row.notes === "string" ? row.notes : null,
        acknowledged: Boolean(row.acknowledged),
      };
    }),
    receipts: (wo.receipts ?? []).map((r) => ({
      id: r.id,
      docNumber: r.docNumber,
      woId: r.woId,
      receiptType: r.receiptType,
      qtyReceived: Number(r.qtyReceived),
      qtyRejected: r.qtyRejected != null ? Number(r.qtyRejected) : 0,
      qtyAccepted: Number(r.qtyAccepted),
      skuBreakdown: r.skuBreakdown ?? null,
      qcPassed: r.qcPassed ?? null,
      qcNotes: r.qcNotes ?? null,
      qcPhotos: r.qcPhotos ?? null,
      materialCost: r.materialCost != null ? Number(r.materialCost) : null,
      // Ongkos jahit & biaya tambahan (null = penerimaan sebelum keduanya masuk HPP).
      serviceCost: r.serviceCost != null ? Number(r.serviceCost) : null,
      additionalCost: r.additionalCost != null ? Number(r.additionalCost) : null,
      avgCostPerUnit: r.avgCostPerUnit != null ? Number(r.avgCostPerUnit) : null,
      totalCostValue: r.totalCostValue != null ? Number(r.totalCostValue) : null,
      receivedById: r.receivedById,
      receivedAt: r.receivedAt,
      syncStatus: r.syncStatus ?? null,
    })),
    returns: (wo.returns ?? []).map((r) => serializeVendorReturnForClient(r)),
    steps: (wo.steps ?? []).map((s) => ({
      ...s,
      servicePrice: Number(s.servicePrice),
      qty: s.qty != null ? Number(s.qty) : null,
      totalCost: s.totalCost != null ? Number(s.totalCost) : null,
    })),
  };
  return out;
}

const rollBreakdownItemSchema = z.object({
  /** The roll's material (#437); absent on entries made before rolls were per material = consumptionMaterialId. */
  itemId: idStr.optional(),
  rollRef: z.string(),
  qty: z.number().nonnegative(),
  notes: z.string().optional(),
});
const skuBreakdownSingleSchema = z.object({
  variantSku: z.string().min(1),
  attributes: z.record(z.string(), z.string()).optional(),
});
const skuBreakdownRatioArraySchema = z
  .array(z.object({ variantSku: z.string().min(1), ratioPercent: z.number().min(0).max(100) }))
  .min(1)
  .refine((arr) => Math.abs(arr.reduce((s, x) => s + x.ratioPercent, 0) - 100) < 0.01, { message: 'Variant ratios must sum to 100%' });
const skuBreakdownSchema = z.union([skuBreakdownSingleSchema, skuBreakdownRatioArraySchema]);
const woStepSchema = z.object({
  sequence: z.number().int().positive(),
  /** Each service names its own supplier. Sewing's supplier is the CMT. */
  supplierId: z.string(),
  serviceTypeId: idStr,
  stepName: z.string().optional(),
  servicePrice: z.number().min(0).default(0),
  servicePpnIncluded: z.boolean().default(false),
  qty: z.number().positive().optional(),
  notes: z.string().optional(),
});
const woSchema = z
  .object({
    /** Stored CMT. The server overwrites this with the sewing step's supplier. */
    vendorId: z.string().optional().default(""),
    outputMode: z.enum(['GENERIC', 'SKU']),
    plannedQty: z.number().positive(),
    expectedConsumption: z.number().positive().optional(),
    consumptionMaterialId: idStr.optional(),
    targetDate: z.date().optional(),
    finishedGoodId: idStr,
    poId: idStr.optional(),
    notes: z.string().optional(),
    skuBreakdown: skuBreakdownSchema.optional(),
    steps: z.array(woStepSchema).min(1),
    // Markup per WO dihapus (P4a): harga rekomendasi hanya dari pengaturan barang. Kolom
    // `WorkOrder.hppMarginPercent` tetap ada di skema tanpa dibaca, sampai dibuang kemudian.
    hppAdditionalCost: z.number().min(0).optional(),
  })
  .refine(
    (data) => {
      if (data.outputMode !== 'SKU') return true;
      if (data.skuBreakdown == null) return false;
      if (Array.isArray(data.skuBreakdown)) return data.skuBreakdown.length > 0;
      return (data.skuBreakdown as { variantSku?: string }).variantSku != null && (data.skuBreakdown as { variantSku: string }).variantSku.length > 0;
    },
    { message: 'Variant (SKU) is required when Output Mode is SKU', path: ['skuBreakdown'] }
  )
  .transform((data) => {
    const steps = data.steps.map((s, i) => ({
      ...s,
      sequence: s.sequence || i + 1,
      supplierId: (s.supplierId || "").trim(),
    }));
    return {
      ...data,
      steps,
      vendorId: resolveWoHeaderVendorId(data.vendorId, steps) ?? "",
    };
  })
  .refine((data) => data.steps.every((s) => s.supplierId.length > 0), {
    message: "Setiap jasa harus punya pemasoknya sendiri",
    path: ["steps"],
  });

export type WOFormData = z.infer<typeof woSchema>;

/** A WO's consumptionPlan line; `byColor` is each colour's share (#410). */
function planSnapshotLine(m: MaterialPlanItem) {
  return {
    itemId: m.itemId,
    itemName: m.itemName,
    itemType: m.itemType,
    uomId: m.uomId,
    uomCode: m.uomCode,
    qtyRequired: m.qtyRequired.toNumber(),
    wastePercent: m.wastePercent.toNumber(),
    plannedQty: m.plannedQty.toNumber(),
    byColor: m.byColor?.map((c) => ({ colorId: c.colorId, colorName: c.colorName, plannedQty: c.plannedQty.toNumber() })),
    unlockAfterServiceTypeId: m.unlockAfterServiceTypeId ?? null,
    consumedByServiceTypeId: m.consumedByServiceTypeId ?? null,
    unlockAfterStepId: null as string | null,
    consumedByStepId: null as string | null,
    issuedQty: 0,
    returnedQty: 0,
  };
}

export async function createWorkOrder(
  data: WOFormData,
  userId: string,
  options?: { skipStockCheck?: boolean }
) {
  const session = await auth();
  if (!session) throw new Error('Unauthorized');
  requirePermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_CREATE);
  assertActor(session.user.id, userId);

  data = woSchema.parse(data);

  const plannedOutput = new Decimal(data.plannedQty);
  const materialPlan = await generateMaterialPlan(data.finishedGoodId, plannedOutput, {
    skuBreakdown: data.outputMode === 'SKU' ? data.skuBreakdown : null,
  });
  // A short WO is saved as DRAFT; fabric short blocks Terbitkan (#576), not Create.
  // `skipStockCheck` (planning callers) is kept for their signature and no longer changes anything.
  void options;
  const shortageCount = materialPlan.filter((m) => m.shortage.gt(0)).length;

  async function runCreateTx(docNumber: string) {
    return prisma.$transaction(async (tx) => {

      const createData: Record<string, unknown> = {
        docNumber,
        vendorId: data.vendorId,
        finishedGoodId: data.finishedGoodId,
        consumptionMaterialId: data.consumptionMaterialId ?? null,
        outputMode: data.outputMode,
        plannedQty: data.plannedQty,
        expectedConsumption: data.expectedConsumption ?? undefined,
        targetDate: data.targetDate,
        poId: data.poId ?? null,
        notes: data.notes,
        hppAdditionalCost: data.hppAdditionalCost ?? null,
        createdById: userId,
        custodyMode: "CUSTODY",
        consumptionPlan: JSON.stringify(
          materialPlan.map(planSnapshotLine)
        ),
      };
      if (data.outputMode === 'SKU' && data.skuBreakdown) {
        createData.skuBreakdown = JSON.stringify(data.skuBreakdown);
      }
      const typeIds = [...new Set(data.steps.map((s) => s.serviceTypeId))];
      const types = await tx.serviceType.findMany({
        where: { id: { in: typeIds }, isActive: true },
        select: { id: true, name: true, code: true },
      });
      if (types.length !== typeIds.length) throw new Error("Jenis jasa tidak valid");
      createData.vendorId = pemasokJahit(data.steps, types);
      const namaJenis = new Map(types.map((t) => [t.id, t.name]));
      const wo = await tx.workOrder.create({
        data: createData as any,
      });

      await tx.workOrderStep.createMany({
        data: data.steps.map((step) => ({
          woId: wo.id,
          sequence: step.sequence,
          supplierId: step.supplierId,
          serviceTypeId: step.serviceTypeId,
          stepName: step.stepName?.trim() || namaJenis.get(step.serviceTypeId) || null,
          servicePrice: step.servicePrice,
          servicePpnIncluded: step.servicePpnIncluded ?? false,
          qty: null,
          totalCost: null,
          notes: step.notes ?? null,
        })),
      });

      const createdSteps = await tx.workOrderStep.findMany({
        where: { woId: wo.id },
        select: { id: true, serviceTypeId: true, sequence: true },
        orderBy: { sequence: "asc" },
      });
      const planWithSteps = resolvePlanStepPointers(
        materialPlan.map(planSnapshotLine) as Array<Record<string, unknown>>,
        createdSteps
      );
      await tx.workOrder.update({
        where: { id: wo.id },
        data: { consumptionPlan: JSON.stringify(planWithSteps) },
      });

      return { id: wo.id, docNumber: wo.docNumber };
    });
  }

  // Generate doc number outside the transaction so atomic UPDATE runs on main connection (avoids adapter/tx raw-query issues)
  let docNumber: string;
  let result: { id: string; docNumber: string };
  try {
    docNumber = await generateDocNumber('WO');
    result = await runCreateTx(docNumber);
    logAudit({
      userId,
      action: 'CREATE',
      entityType: 'WorkOrder',
      entityId: result.id,
      changes: { after: { docNumber: result.docNumber } },
    }).catch(() => {});
  } catch (err: unknown) {
    const isWorkOrderUniqueViolation =
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002' &&
      ((err as { meta?: { modelName?: string; target?: string[] } }).meta?.modelName === 'WorkOrder' ||
        (err as { meta?: { target?: string[] } }).meta?.target?.includes('docNumber'));
    if (!isWorkOrderUniqueViolation) throw err;

    /**
     * Resync the counter from the config as stored, not from assumptions about it: Settings →
     * Document Numbering edits the prefix and the reset period, so the numbers to scan and the
     * period they carry both follow the row. The failed `generateDocNumber` already created it.
     * The write never lowers the counter — rewinding would re-issue a number — and is a
     * compare-and-set, so a caller that advanced it meanwhile is not overwritten.
     */
    const config = await prisma.docNumberConfig.findUniqueOrThrow({ where: { docType: "WO" } });
    const period = docNumberPeriod(new Date());
    const existing = await prisma.workOrder.findMany({
      where: { docNumber: { startsWith: normalizePrefix(config.prefix) } },
      select: { docNumber: true },
    });
    const next = resyncedCounter(
      config,
      maxIssuedNumber(
        existing.map((row) => row.docNumber),
        config,
        period,
      ),
      period,
    );
    await prisma.docNumberConfig.updateMany({
      where: { docType: "WO", lastNumber: config.lastNumber },
      data: next,
    });
    docNumber = await generateDocNumber('WO');
    result = await runCreateTx(docNumber);
  }

  getActorName(userId)
    .then((triggeredByName) => notifyWOCreated(result.id, result.docNumber, triggeredByName))
    .catch(() => {});
  return { ...result, shortageCount };
}

/*
 * Ubah WO (hanya DRAFT). Penolakan DIKEMBALIKAN sebagai `{ ok:false, code }`
 * (`productionErrors.<kode>` di i18n) — pesan lemparan aksi server disamarkan
 * di build produksi.
 *
 * Penjaga DRAFT dibaca DI DALAM `runSerializable` yang sama dengan tulisannya:
 * dulu dibaca di luar transaksi, jadi bahan yang dikeluarkan di antaranya
 * (keluarkan bahan boleh untuk WO draf dan menjadikannya IN_PRODUCTION) hilang
 * karena rencana ditulis ulang dengan issuedQty 0. Kini salah satunya konflik
 * dan diulang; yang diulang melihat IN_PRODUCTION dan ditolak. issuedQty /
 * returnedQty yang sudah tercatat di rencana juga dipertahankan per barang.
 */
export type KodeTolakUbahWo =
  | 'TANPA_AKSES'
  | 'DATA_TIDAK_VALID'
  | 'WO_TIDAK_DITEMUKAN'
  | 'WO_BUKAN_DRAF'
  | 'LANGKAH_TERKUNCI'
  | 'GAGAL';
export type UbahWorkOrderResult =
  | { ok: true; id: string; docNumber: string }
  | { ok: false; code: KodeTolakUbahWo };

class UbahWoDitolak extends Error {
  constructor(readonly code: 'WO_TIDAK_DITEMUKAN' | 'WO_BUKAN_DRAF' | 'LANGKAH_TERKUNCI') {
    super(code);
    this.name = 'UbahWoDitolak';
  }
}

export async function updateWorkOrder(woId: string, data: WOFormData, _userId?: string): Promise<UbahWorkOrderResult> {
  void _userId;
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: 'TANPA_AKSES' };
  }
  const parsed = woSchema.safeParse(data);
  if (!parsed.success) return { ok: false, code: 'DATA_TIDAK_VALID' };
  data = parsed.data;

  let docNumber: string;
  try {
    // Rencana bahan di luar transaksi: hanya membaca BOM & stok. WO yang kurang stok tetap
    // bisa disimpan dan diterbitkan; pengeluaran bahan memakai stok yang ada.
    const plannedOutput = new Decimal(data.plannedQty);
    const materialPlan = await generateMaterialPlan(data.finishedGoodId, plannedOutput, {
      skuBreakdown: data.outputMode === 'SKU' ? data.skuBreakdown : null,
    });

    docNumber = await runSerializable(async (tx) => {
      // The lock Request Item conversion takes, so it cannot claim lines sized for the old plan
      // between this edit and the request resize below.
      await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${woId} FOR UPDATE`;
      const existing = await tx.workOrder.findUnique({
        where: { id: woId },
        select: {
          status: true,
          docNumber: true,
          vendorId: true,
          consumptionPlan: true,
          steps: { select: { id: true, sequence: true, supplierId: true, serviceTypeId: true } },
        },
      });
      if (!existing) throw new UbahWoDitolak('WO_TIDAK_DITEMUKAN');
      if (existing.status !== 'DRAFT') throw new UbahWoDitolak('WO_BUKAN_DRAF');

      // Recreating steps would cascade-delete their stage events and orphan step-linked issues, so once
      // either exists the steps are kept and only their price/name/notes may change.
      const langkahTerkunci =
        (await tx.workOrderStageEvent.count({ where: { woId } })) > 0 ||
        (await tx.materialIssue.count({ where: { woId, stepId: { not: null } } })) > 0;
      const langkahSama =
        existing.steps.length === data.steps.length &&
        data.steps.every((s) =>
          existing.steps.some(
            (o) => o.sequence === s.sequence && o.supplierId === s.supplierId && o.serviceTypeId === s.serviceTypeId
          )
        );
      if (langkahTerkunci && !langkahSama) {
        throw new UbahWoDitolak("LANGKAH_TERKUNCI");
      }

      // Qty keluar/kembali yang sudah tercatat per barang tidak ditimpa 0.
      const sudahTercatat = new Map<string, { issuedQty: number; returnedQty: number }>();
      for (const baris of parseConsumptionPlan(existing.consumptionPlan) as Array<Record<string, unknown> | null>) {
        if (!baris || typeof baris.itemId !== 'string') continue;
        const sebelum = sudahTercatat.get(baris.itemId) ?? { issuedQty: 0, returnedQty: 0 };
        sudahTercatat.set(baris.itemId, {
          issuedQty: sebelum.issuedQty + (Number(baris.issuedQty) || 0),
          returnedQty: sebelum.returnedQty + (Number(baris.returnedQty) || 0),
        });
      }

      // Inactive types still OK on an existing draft (picker only lists active).
      const typeIds = [...new Set(data.steps.map((s) => s.serviceTypeId))];
      const types = await tx.serviceType.findMany({
        where: { id: { in: typeIds } },
        select: { id: true, name: true, code: true },
      });
      if (types.length !== typeIds.length) throw new Error("Jenis jasa tidak valid");
      // Locked steps keep the stored CMT. Requiring Jahit here would refuse a draft whose
      // first step is not sewing, and the form is not allowed to reorder those steps.
      const vendorJahit = langkahTerkunci && langkahSama ? existing.vendorId : pemasokJahit(data.steps, types);
      const namaJenis = new Map(types.map((t) => [t.id, t.name]));

      if (langkahTerkunci) {
        for (const step of data.steps) {
          const old = existing.steps.find((o) => o.sequence === step.sequence)!;
          await tx.workOrderStep.update({
            where: { id: old.id },
            data: {
              stepName: step.stepName?.trim() || namaJenis.get(step.serviceTypeId) || null,
              servicePrice: step.servicePrice,
              servicePpnIncluded: step.servicePpnIncluded ?? false,
              notes: step.notes ?? null,
            },
          });
        }
      } else {
        await tx.workOrderStep.deleteMany({ where: { woId } });
        await tx.workOrderStep.createMany({
          data: data.steps.map((step) => ({
            woId,
            sequence: step.sequence,
            supplierId: step.supplierId,
            serviceTypeId: step.serviceTypeId,
            stepName: step.stepName?.trim() || namaJenis.get(step.serviceTypeId) || null,
            servicePrice: step.servicePrice,
            servicePpnIncluded: step.servicePpnIncluded ?? false,
            qty: null,
            totalCost: null,
            notes: step.notes ?? null,
          })),
        });
      }
      const createdSteps = await tx.workOrderStep.findMany({
        where: { woId },
        select: { id: true, serviceTypeId: true, sequence: true },
        orderBy: { sequence: "asc" },
      });
      const planResolved = resolvePlanStepPointers(
        materialPlan.map((m) => ({
          ...planSnapshotLine(m),
          issuedQty: sudahTercatat.get(m.itemId)?.issuedQty ?? 0,
          returnedQty: sudahTercatat.get(m.itemId)?.returnedQty ?? 0,
        })) as Array<Record<string, unknown>>,
        createdSteps
      );

      const updateData: Record<string, unknown> = {
        vendorId: vendorJahit,
        finishedGoodId: data.finishedGoodId,
        consumptionMaterialId: data.consumptionMaterialId ?? null,
        outputMode: data.outputMode,
        plannedQty: data.plannedQty,
        expectedConsumption: data.expectedConsumption ?? undefined,
        targetDate: data.targetDate ?? null,
        poId: data.poId ?? null,
        notes: data.notes ?? null,
        consumptionPlan: JSON.stringify(planResolved),
      };
      if (data.outputMode === 'SKU' && data.skuBreakdown) {
        updateData.skuBreakdown = JSON.stringify(data.skuBreakdown);
      } else {
        updateData.skuBreakdown = null;
      }

      await tx.workOrder.update({
        where: { id: woId },
        data: updateData as any,
      });

      // An OPEN Request Item was sized for the old plan; resize it so purchasing buys the new gap.
      await syncRequestForWo(tx, woId);

      return existing.docNumber;
    }, { timeout: 20_000 });
  } catch (error) {
    if (error instanceof UbahWoDitolak) return { ok: false, code: error.code };
    console.error('[updateWorkOrder]', error);
    return { ok: false, code: 'GAGAL' };
  }

  revalidatePath('/backoffice/work-orders');
  revalidatePath(`/backoffice/work-orders/${woId}`);
  return { ok: true, id: woId, docNumber };
}

/**
 * Biaya tambahan HPP per WO. Markup per WO sudah dihapus (P4a: satu harga rekomendasi, dari
 * pengaturan barang), jadi hanya `hppAdditionalCost` yang ditulis dan masuk jejak.
 */
export async function updateWOHppAdjustments(
  woId: string,
  data: { hppAdditionalCost?: number }
) {
  const session = await auth();
  if (!session) throw new Error('Unauthorized');
  if (session.user.role !== 'ADMIN') {
    throw new Error('Only owner/admin can update HPP adjustments');
  }
  const existing = await prisma.workOrder.findUnique({
    where: { id: woId },
    select: { hppAdditionalCost: true },
  });
  if (!existing) throw new Error('Work order not found');

  const updated = await prisma.workOrder.update({
    where: { id: woId },
    data: {
      hppAdditionalCost: data.hppAdditionalCost ?? null,
    },
  });

  const before = {
    hppAdditionalCost: existing.hppAdditionalCost != null ? Number(existing.hppAdditionalCost) : null,
  };
  const after = {
    hppAdditionalCost: updated.hppAdditionalCost != null ? Number(updated.hppAdditionalCost) : null,
  };
  await logAudit({
    userId: session.user.id,
    action: 'UPDATE_HPP',
    entityType: 'WorkOrder',
    entityId: woId,
    changes: { before, after },
  });

  revalidatePath(`/backoffice/work-orders/${woId}`);
  return serializeWorkOrder(updated as any);
}

/**
 * Kode penolakan dari galat yang dilempar — hanya bila kodenya ada di `pesan`
 * (galat Prisma juga membawa `code`, mis. P2002, dan itu bukan penolakan).
 */
function kodeTolakDari<K extends string>(error: unknown, pesan: Record<K, string>): K | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(pesan, code) ? (code as K) : null;
}

/** Penolakan berkode untuk menerbitkan WO (DRAFT → ISSUED). */
const PESAN_TOLAK_TERBIT_WO = {
  WO_TIDAK_DITEMUKAN: 'Perintah kerja tidak ditemukan.',
  WO_SUDAH_DIBATALKAN: 'Perintah kerja ini sudah dibatalkan, jadi tidak bisa diterbitkan.',
  WO_SUDAH_TERBIT: 'Perintah kerja ini sudah diterbitkan.',
  STOK_BELUM_CUKUP: 'Stok bahan belum cukup untuk menerbitkan perintah kerja ini.',
  KAIN_BELUM_CUKUP: 'Kain belum cukup untuk menerbitkan perintah kerja ini.',
} as const;

function tolakTerbitWo(code: keyof typeof PESAN_TOLAK_TERBIT_WO, extra?: { kain?: FabricShortfall[] }) {
  return Object.assign(new Error(PESAN_TOLAK_TERBIT_WO[code]), { code, ...extra });
}

export type KodeTolakTerbitWo = 'TANPA_AKSES' | keyof typeof PESAN_TOLAK_TERBIT_WO | 'GAGAL';
export type TerbitkanWorkOrderResult =
  | { ok: true }
  | { ok: false; code: KodeTolakTerbitWo; kain?: FabricShortfall[] };

/**
 * Fabric shortfalls that block Terbitkan / fabric issue (#576).
 * Always use the caller's tx client inside a write transaction — never the global prisma.
 */
async function loadFabricShortfallsForWo(
  wo: {
    finishedGoodId: string;
    plannedQty: unknown;
    outputMode: string;
    skuBreakdown: unknown;
  },
  client: Pick<typeof prisma, "inventoryValue"> = prisma,
): Promise<FabricShortfall[]> {
  const rawSku = typeof wo.skuBreakdown === "string" ? JSON.parse(wo.skuBreakdown) : wo.skuBreakdown;
  const plan = await generateMaterialPlan(wo.finishedGoodId, new Decimal(String(wo.plannedQty)), {
    skuBreakdown: wo.outputMode === "SKU" ? (rawSku as MaterialPlanOptions["skuBreakdown"]) : null,
  });
  const fabricLines = plan.filter((m) => m.itemType === "FABRIC");
  if (fabricLines.length === 0) return [];
  const stockRows = await client.inventoryValue.findMany({
    where: { itemId: { in: fabricLines.map((m) => m.itemId) } },
    select: { itemId: true, qtyOnHand: true },
  });
  const onHand = new Map<string, number>();
  for (const r of stockRows) {
    onHand.set(r.itemId, (onHand.get(r.itemId) ?? 0) + Number(r.qtyOnHand));
  }
  return fabricShortfalls({
    needs: fabricLines.map((m) => ({ itemId: m.itemId, itemName: m.itemName, qty: m.plannedQty.toNumber() })),
    onHandByItem: onHand,
  });
}

/**
 * DRAFT → ISSUED. Penjaga DRAFT dibaca DI DALAM `runSerializable` yang sama
 * dengan penulisannya: dulu dibaca di luar transaksi, jadi "terbitkan" yang
 * kalah cepat dari pembatalan menghidupkan WO batal menjadi ISSUED. Kini
 * salah satunya konflik dan diulang; yang diulang melihat CANCELLED/ISSUED.
 *
 * Penolakan DILEMPAR ber-`code` untuk pemanggil lama yang menangkap lemparan;
 * layar sebaiknya memakai `terbitkanWorkOrder`. Pelaku notifikasi dari sesi.
 */
export async function issueWorkOrder(id: string, claimedUserId?: string) {
  const session = await auth();
  if (!session) throw new Error('Unauthorized');
  requirePermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_MANAGE);
  if (claimedUserId) assertActor(session.user.id, claimedUserId);
  const userId = session.user.id;

  const { docNumber, permintaan } = await runSerializable(async (tx) => {
    // Re-read under the WO row lock: serializes a double click and a concurrent WO edit or a
    // Request Item conversion. The stock re-check reads committed on-hand without locking it, so
    // it narrows but does not close the window for a stock move (no reservation on Issue).
    await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${id} FOR UPDATE`;
    const wo = await tx.workOrder.findUnique({
      where: { id },
      select: {
        status: true,
        docNumber: true,
        vendorId: true,
        plannedQty: true,
        finishedGoodId: true,
        outputMode: true,
        skuBreakdown: true,
      },
    });
    if (!wo) throw tolakTerbitWo('WO_TIDAK_DITEMUKAN');
    if (wo.status === 'CANCELLED') throw tolakTerbitWo('WO_SUDAH_DIBATALKAN');
    if (wo.status !== 'DRAFT') throw tolakTerbitWo('WO_SUDAH_TERBIT');

    // Fabric short blocks Terbitkan (#576); accessories short only warn + Item Request after.
    const kain = await loadFabricShortfallsForWo(wo, tx);
    if (kain.length > 0) throw tolakTerbitWo('KAIN_BELUM_CUKUP', { kain });

    // From the locked row, so a vendor or qty edit made meanwhile is what gets snapshotted.
    const lt = await resolveWoLeadTimeFields(tx, wo.vendorId, Number(wo.plannedQty));

    await tx.workOrder.update({
      where: { id },
      data: {
        status: 'ISSUED',
        issuedAt: new Date(),
        ...(lt.chainSnapshot
          ? {
              chainSnapshot: lt.chainSnapshot,
              chainTotalDays: lt.chainTotalDays,
            }
          : {}),
      }
    });
    // What is still short after the fabric check becomes an Item Request with the publish.
    return { docNumber: wo.docNumber, permintaan: await ensureRequestForWo(tx, id, userId) };
  });
  if (permintaan) {
    await logAudit({
      userId,
      action: 'CREATE',
      entityType: 'ItemRequest',
      entityId: permintaan.id,
      changes: { after: { docNumber: permintaan.docNumber, sourceWoId: id } },
    });
    revalidatePath('/backoffice/item-requests');
  }

  getActorName(userId)
    .then((triggeredByName) =>
      notifyWOStatusUpdated(id, docNumber, 'DRAFT', 'ISSUED', triggeredByName)
    )
    .catch(() => {});

  revalidatePath('/backoffice/work-orders');
  revalidatePath(`/backoffice/work-orders/${id}`);
}

/**
 * BOM shortages for a WO that still needs materials, its Request Item (the OPEN one, else the
 * latest live one), and what purchasing can do: `create` a request for a gap nothing covers, or
 * `update` the OPEN request when its lines no longer match the gap (a stock move or PO change).
 * Publish needs its fabric covered, not its accessories; a short WO can run and still raise requests.
 */
export async function getWorkOrderShortages(woId: string): Promise<{
  shortages: WoShortage[];
  /** Uncovered gap the Create/Update dialog prefills (BOM short less inbound PO). */
  uncovered: WoShortage[];
  request: { id: string; docNumber: string; status: string } | null;
  requestAction: 'create' | 'update' | null;
}> {
  const session = await auth();
  if (!session) throw new Error('Unauthorized');
  requirePermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_VIEW);

  const wo = await prisma.workOrder.findUnique({
    where: { id: woId },
    select: {
      status: true,
      finishedGoodId: true,
      plannedQty: true,
      outputMode: true,
      skuBreakdown: true,
      consumptionPlan: true,
    },
  });
  if (!wo || !woMasihButuhBahan(wo.status)) {
    return { shortages: [], uncovered: [], request: null, requestAction: null };
  }

  const [shortages, requests] = await Promise.all([
    getWoShortages(wo),
    prisma.itemRequest.findMany({
      where: { sourceWoId: woId, status: { not: 'CANCELLED' } },
      select: {
        id: true,
        docNumber: true,
        status: true,
        lines: { where: { status: { in: ['OPEN', 'CANCELLED'] } }, select: { itemId: true, qty: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  const uncovered = await getUncoveredShortages(prisma, woId, shortages);
  const open = requests.find((r) => r.status === 'OPEN');
  const shown = open ?? requests[0] ?? null;
  const request = shown ? { id: shown.id, docNumber: shown.docNumber, status: shown.status } : null;
  if (!open) {
    return { shortages, uncovered, request, requestAction: uncovered.length > 0 ? 'create' : null };
  }

  // Same rule as the sync: a material purchasing cancelled on this request is not wanted back.
  const cancelled = new Set(open.lines.filter((l) => l.status === 'CANCELLED').map((l) => l.itemId));
  const openLines = open.lines.filter((l) => l.status === 'OPEN');
  const want = new Map(uncovered.filter((u) => !cancelled.has(u.itemId)).map((u) => [u.itemId, u.shortage]));
  const inSync =
    openLines.length === want.size && openLines.every((l) => want.get(l.itemId) === Number(l.qty));
  return { shortages, uncovered, request, requestAction: inSync ? null : 'update' };
}

/**
 * `issueWorkOrder` untuk layar: penolakan DIKEMBALIKAN sebagai
 * `{ ok:false, code }` — di build produksi Next menyamarkan pesan lemparan
 * aksi server, jadi layar hanya bisa menjelaskan alasannya lewat kode.
 */
export async function terbitkanWorkOrder(id: string): Promise<TerbitkanWorkOrderResult> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: 'TANPA_AKSES' };
  }
  try {
    await issueWorkOrder(id);
    return { ok: true };
  } catch (error) {
    const code = kodeTolakDari(error, PESAN_TOLAK_TERBIT_WO);
    if (code) {
      const kain = (error as { kain?: FabricShortfall[] }).kain;
      return kain ? { ok: false, code, kain } : { ok: false, code };
    }
    console.error('[terbitkanWorkOrder]', error);
    return { ok: false, code: 'GAGAL' };
  }
}

/** Preview fabric shortfalls for the Terbitkan dialog (#576). */
export async function getFabricShortfallsAction(woId: string): Promise<FabricShortfall[]> {
  const session = await auth();
  if (!session) throw new Error('Unauthorized');
  requirePermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_VIEW);
  const wo = await prisma.workOrder.findUnique({
    where: { id: woId },
    select: {
      finishedGoodId: true,
      plannedQty: true,
      outputMode: true,
      skuBreakdown: true,
      status: true,
    },
  });
  if (!wo || wo.status !== "DRAFT") return [];
  return loadFabricShortfallsForWo(wo);
}

const issueSchema = z.object({
  woId: idStr,
  items: z
    .array(
      z.object({
        itemId: idStr,
        variantSku: z.string().optional(),
        qty: z.number().positive(),
        uomId: idStr,
        unitPrice: z.number().positive().optional()
      })
    )
    .min(1),
  issueType: z.enum(['FABRIC', 'ACCESSORIES']),
  supplierId: idStr.optional(),
  stepId: idStr.optional(),
  isPartial: z.boolean().default(false),
  parentIssueId: idStr.optional(),
  notes: z.string().optional(),
  rollBreakdown: z.array(rollBreakdownItemSchema).optional(),
  /** Kunci idempotensi per isian formulir (dibuat sekali di layar, dipakai ulang saat simpan diulang). */
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
});

export type IssueFormData = z.infer<typeof issueSchema>;

/*
 * Kunci idempotensi pengeluaran bahan: kolom unik `MaterialIssue.idempotencyKey`
 * berisi `<woId>:<kunci>` — kunci formulir berlaku per WO, jadi kunci yang sama
 * di WO lain tetap isian baru. Dua kiriman kembar yang lolos pembacaan kunci
 * bersamaan bentrok di indeks unik, dan yang kalah membaca pemenangnya.
 *
 * Sebelum kolom itu ada (2026-10-06), kuncinya hanya di `AuditLog`
 * (`MATERIAL_ISSUED`, entitas = WO, metadata membawa kunci + hasilnya). Baris itu
 * tetap ditulis sebagai jejak, dan tetap dibaca sebagai cadangan supaya kunci
 * pengeluaran lama yang dikirim ulang dikenali.
 */
const AKSI_KELUAR_BAHAN = 'MATERIAL_ISSUED';
type HasilKeluarBahan = { id: string; docNumber: string; totalCost: number; isPartial: boolean };

/** Nilai kolom `MaterialIssue.idempotencyKey` untuk kunci formulir di satu WO. */
function kunciKolomPengeluaran(woId: string, kunci: string): string {
  return `${woId}:${kunci}`;
}

async function pengeluaranDenganKunci(
  client: Pick<typeof prisma, 'auditLog' | 'materialIssue'>,
  woId: string,
  kunci: string
): Promise<HasilKeluarBahan | null> {
  const baris = await client.materialIssue.findUnique({
    where: { idempotencyKey: kunciKolomPengeluaran(woId, kunci) },
    select: { id: true, docNumber: true, totalCost: true, isPartial: true },
  });
  if (baris) {
    return {
      id: baris.id,
      docNumber: baris.docNumber,
      totalCost: Number(baris.totalCost),
      isPartial: baris.isPartial,
    };
  }

  // Cadangan untuk pengeluaran lama (sebelum kolom kunci): dicocokkan di JS —
  // penyaringan jalur JSON tidak andal di semua adaptor; barisnya sedikit per WO.
  const jejak = await client.auditLog.findMany({
    where: { entityType: 'WorkOrder', entityId: woId, action: AKSI_KELUAR_BAHAN },
    select: { metadata: true },
  });
  for (const j of jejak) {
    let meta: unknown = j.metadata;
    if (typeof meta === 'string') {
      try {
        meta = JSON.parse(meta);
      } catch {
        continue;
      }
    }
    const m = meta as {
      kunciIdempotensi?: unknown;
      issueId?: unknown;
      docNumber?: unknown;
      totalCost?: unknown;
      isPartial?: unknown;
    } | null;
    if (m?.kunciIdempotensi === kunci && typeof m.issueId === 'string') {
      return {
        id: m.issueId,
        docNumber: String(m.docNumber ?? ''),
        totalCost: Number(m.totalCost ?? 0),
        isPartial: m.isPartial === true,
      };
    }
  }
  return null;
}

/**
 * Penolakan berkode untuk mengeluarkan bahan. `issueMaterials` MELEMPARnya
 * (pemanggil lain, mis. `issueAdditionalMaterials`, menangkap lemparan);
 * layar keluarkan bahan memakai `keluarkanBahan`, yang mengembalikannya sebagai
 * `{ ok:false, code, ...rincian }`.
 */
const PESAN_TOLAK_KELUAR_BAHAN = {
  WO_TIDAK_DITEMUKAN: 'Perintah kerja tidak ditemukan.',
  BAHAN_WO_DIBATALKAN: 'Perintah kerja ini sudah dibatalkan, jadi bahan tidak bisa dikeluarkan.',
  BAHAN_WO_SELESAI: 'Perintah kerja ini sudah menerima barang jadi atau selesai, jadi bahan tidak bisa dikeluarkan lagi.',
  STOK_BAHAN_KURANG: 'Stok bahan tidak mencukupi.',
  KAIN_BELUM_CUKUP: 'Kain belum cukup — sama dengan syarat Terbitkan.',
  HEADROOM_AKSESORIS: 'Qty aksesoris melebihi jatah dari hasil tahap (BOM × qty OK) untuk WO ini.',
  CUSTODY_DITUTUP: 'Custody aksesori WO ini sudah ditutup. Buka lagi custody dulu untuk mencatat pergerakan bahan.',
  PEMASOK_BUKAN_WO: 'Pemasok penerima atau langkah tidak ada di WO ini.',
  ROLL_BELUM_DIPILIH: 'Pilih roll kain yang dikeluarkan dulu.',
  ROLL_KURANG_DARI_KAIN: 'Total roll kurang dari qty kain yang dikeluarkan.',
  ROLL_TIDAK_CUKUP: 'Roll yang dipilih tidak cukup untuk qty kain yang dikeluarkan.',
} as const;

/** Rincian penolakan yang ikut ke layar (nama barang, qty roll vs kain, daftar shortfall kain). */
type RincianTolakKeluarBahan = {
  barang?: string;
  roll?: number;
  /** Qty kain pada penolakan roll (bukan daftar shortfall). */
  kain?: number;
  kurang?: number;
  /** Daftar shortfall kain (#576) — terpisah dari `kain` angka pada error roll. */
  daftarKain?: FabricShortfall[];
};

function tolakKeluarBahan(
  code: keyof typeof PESAN_TOLAK_KELUAR_BAHAN,
  rincian?: RincianTolakKeluarBahan,
  pesan: string = PESAN_TOLAK_KELUAR_BAHAN[code],
) {
  return Object.assign(new Error(pesan), { code, rincian });
}

export type KodeTolakKeluarBahan = 'TANPA_AKSES' | keyof typeof PESAN_TOLAK_KELUAR_BAHAN | 'GAGAL';
export type KeluarkanBahanResult =
  | { ok: true; id: string; docNumber: string; totalCost: number; isPartial: boolean }
  | ({ ok: false; code: KodeTolakKeluarBahan } & RincianTolakKeluarBahan);

/**
 * Penjaga status WO, pengurangan stok bahan, dan penulisan IN_PRODUCTION satu
 * `runSerializable`: dulu read-committed, jadi pembatalan WO yang commit di
 * tengahnya tertimpa IN_PRODUCTION. Kini salah satunya konflik dan diulang;
 * yang diulang melihat CANCELLED dan ditolak sebelum stok disentuh.
 */
export async function issueMaterials(data: IssueFormData, claimedUserId?: string) {
  const session = await auth();
  if (!session?.user?.id) throw new Error('Unauthorized');
  requirePermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_MANAGE);
  if (claimedUserId) assertActor(session.user.id, claimedUserId);
  // Pelaku dari sesi, bukan dari argumen kiriman pemanggil.
  const userId = session.user.id;

  const validated = issueSchema.parse(data);
  const kunci = validated.idempotencyKey ?? null;

  const keluarkan = () => runSerializable(async (tx) => {
    // Kunci PALING DULU: pengeluaran yang sudah tercatat dikembalikan apa adanya,
    // sebelum penjaga status/stok (WO bisa sudah berubah sejak simpan pertama).
    if (kunci) {
      const lama = await pengeluaranDenganKunci(tx, validated.woId, kunci);
      if (lama) return { hasil: lama, ulangan: true };
    }

    // Row-lock WO before headroom + issue write (CUSTODY accessory race).
    await lockWorkOrder(tx, validated.woId);

    const wo = await tx.workOrder.findUnique({
      where: { id: data.woId },
      select: {
        status: true,
        consumptionPlan: true,
        docNumber: true,
        poId: true,
        consumptionMaterialId: true,
        rollBreakdown: true,
        custodyMode: true,
        custodyClosedAt: true,
        vendorId: true,
        finishedGoodId: true,
        plannedQty: true,
        outputMode: true,
        skuBreakdown: true,
        steps: { select: { id: true, sequence: true, supplierId: true }, orderBy: { sequence: "asc" } },
      },
    });

    if (!wo) throw tolakKeluarBahan('WO_TIDAK_DITEMUKAN');
    if (wo.status === 'CANCELLED') throw tolakKeluarBahan('BAHAN_WO_DIBATALKAN');
    if (!['DRAFT', 'ISSUED', 'IN_PRODUCTION'].includes(wo.status)) {
      throw tolakKeluarBahan('BAHAN_WO_SELESAI');
    }
    if (wo.custodyClosedAt) throw tolakKeluarBahan('CUSTODY_DITUTUP');

    // Any issue from a DRAFT puts the WO in production, so it must pass the Terbitkan gate (#576).
    // Issuing accessories first would otherwise start a WO whose fabric is not there.
    const dariDraf = wo.status === "DRAFT";
    if (dariDraf) {
      const kain = await loadFabricShortfallsForWo(wo, tx);
      if (kain.length > 0) {
        throw tolakKeluarBahan(
          "KAIN_BELUM_CUKUP",
          { daftarKain: kain, barang: kain[0].itemName, kurang: kain[0].shortfall },
          PESAN_TOLAK_KELUAR_BAHAN.KAIN_BELUM_CUKUP,
        );
      }
    }

    const receivingSupplierId = validated.supplierId ?? wo.vendorId;
    if (receivingSupplierId !== wo.vendorId && !wo.steps.some((s) => s.supplierId === receivingSupplierId)) {
      throw tolakKeluarBahan('PEMASOK_BUKAN_WO');
    }
    if (validated.stepId && !wo.steps.some((s) => s.id === validated.stepId)) {
      throw tolakKeluarBahan('PEMASOK_BUKAN_WO');
    }

    if (wo.custodyMode === "CUSTODY" && validated.issueType === "ACCESSORIES") {
      const stageEvents = await tx.workOrderStageEvent.findMany({
        where: { woId: validated.woId },
        select: { stepId: true, disposition: true, qtyConfirmed: true, kind: true, voidedAt: true },
      });
      const existingIssues = await tx.materialIssue.findMany({
        where: { woId: validated.woId, issueType: "ACCESSORIES" },
        select: { id: true, issueType: true, supplierId: true, items: true, acknowledged: true },
      });
      const headroom = accessoryHeadroomPerItem({
        planLines: parseCustodyPlan(wo.consumptionPlan),
        stepIds: wo.steps.map((s) => s.id),
        events: toStageEvents(stageEvents),
        issued: toIssueRows(existingIssues, wo.vendorId),
        returned: await readWoReturns(tx, validated.woId, wo.vendorId),
      });
      for (const [itemId, qty] of qtyPerItem(validated.items)) {
        const sisa = headroom.get(itemId);
        if (sisa === undefined || qty <= sisa + 1e-9) continue;
        const nama = await tx.item.findUnique({ where: { id: itemId }, select: { nameId: true } });
        throw tolakKeluarBahan("HEADROOM_AKSESORIS", { barang: nama?.nameId ?? itemId, kurang: qty - Math.max(0, sisa) });
      }
    }

    const docNumber = await generateDocNumber('ISSUE', tx);
    let totalCost = new Decimal(0);
    let stockCappedPartial = false;
    const issueItemsForJson: Array<{
      itemId: string;
      qty: number;
      uomId: string;
      avgCostAtIssue: number;
      ppnIncluded?: boolean;
      totalCost: number;
      sellingPrice?: number;
      totalSellingPrice?: number;
      rolls?: RollKeluar[];
    }> = [];
    const kainKeluar = new Map<string, string>();

    // Created ahead of the deduction loop so its id is a real ledger ref for the moveMainStock
    // calls below — the same read-then-write ordering per row as before this row existed, so a
    // duplicate item/variant in one payload still re-reads post-deduction stock on its second
    // occurrence. items/totalCost are placeholders patched in below once the loop has computed
    // them (mirrors the tx.gRN.update patch in grn.ts for the same reason).
    const issue = await tx.materialIssue.create({
      data: {
        docNumber,
        woId: data.woId,
        issueType: data.issueType,
        supplierId: receivingSupplierId,
        stepId: validated.stepId ?? null,
        isPartial: data.isPartial,
        parentIssueId: data.parentIssueId ?? undefined,
        notes: data.notes ?? undefined,
        items: JSON.stringify([]),
        totalCost: 0,
        issuedById: userId,
        idempotencyKey: kunci ? kunciKolomPengeluaran(data.woId, kunci) : null,
      }
    });

    for (const item of validated.items) {
      const variantKey = item.variantSku != null && item.variantSku !== '' ? item.variantSku : '';
      const itemRow = await tx.item.findUnique({
        where: { id: item.itemId },
        select: { nameId: true, defaultPpnIncluded: true, type: true }
      });
      if (itemRow?.type === 'FABRIC') kainKeluar.set(item.itemId, itemRow.nameId);

      // Multi-variant / aggregate fallback: use total stock across all variant rows when no single row or single row has insufficient qty (matches material plan)
      const allRows = await tx.inventoryValue.findMany({
        where: { itemId: item.itemId },
      });
      const normalized = allRows.map((r) => ({
        id: r.id,
        itemId: r.itemId,
        variantSku: r.variantSku,
        qtyOnHand: Number(r.qtyOnHand),
        avgCost: Number(r.avgCost),
      }));
      const totalStock = normalized.reduce((s, r) => s + r.qtyOnHand, 0);
      // Cap to on-hand so a short WO can still run; remainder stays on consumptionPlan.
      if (totalStock <= 0) {
        stockCappedPartial = true;
        item.qty = 0;
        continue;
      }
      if (totalStock < item.qty) {
        item.qty = totalStock;
        stockCappedPartial = true;
      }
      // Prefer exact match (variantKey or null) then ''/null first, then by qty desc
      const preferOrder = (r: { variantSku: string | null }) => {
        if (variantKey === '' && (r.variantSku == null || r.variantSku === '')) return 0;
        if (r.variantSku == null || r.variantSku === '') return 1;
        if (r.variantSku === variantKey) return 0;
        return 2;
      };
      const rowsToUse = normalized.sort((a, b) => {
        const pa = preferOrder(a);
        const pb = preferOrder(b);
        if (pa !== pb) return pa - pb;
        return b.qtyOnHand - a.qtyOnHand;
      });

      // Nilai yang dicatat = nilai yang BENAR-BENAR keluar dari stok (qty × biaya
      // rata-rata baris gudangnya, dalam sen) — sama dengan kartu stok bahan, jadi
      // biaya bahan yang dipikul barang jadi (dan dikredit dari persediaan bahan
      // di jurnal penerimaan) sama dengan yang keluar dari gudang. Dulu dicatat
      // dengan harga ketik / harga PO (+PPN), yang menyimpang dari kartu stok.
      let remainingToDeduct = item.qty;
      let nilaiKeluarBaris = new Decimal(0);
      for (const row of rowsToUse) {
        if (remainingToDeduct <= 0) break;
        const take = Math.min(row.qtyOnHand, remainingToDeduct);
        if (take <= 0) continue;
        const newQty = row.qtyOnHand - take;
        const newValue = newQty * row.avgCost;
        const nilaiGerak = new Decimal(take).mul(row.avgCost).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const effectiveSku = row.variantSku ?? '';
        await moveMainStock(tx, {
          itemId: item.itemId,
          variantSku: effectiveSku,
          qtyDelta: -take,
          totalValue: newValue,
          totalCost: nilaiGerak.toNumber(),
          balanceValue: newValue,
          // Pins the write to the exact row this iteration just read — two rows in the same
          // null/"" bucket would otherwise let moveMainStock's own re-resolution collapse both
          // iterations onto one row, double-decrementing it.
          inventoryValueId: row.id,
          refType: 'MaterialIssue' satisfies StockLedgerRefType,
          refId: issue.id,
          refDocNumber: docNumber,
          createdById: userId,
        });
        nilaiKeluarBaris = nilaiKeluarBaris.plus(nilaiGerak);
        remainingToDeduct -= take;
      }

      const avgCostNum = item.qty > 0 ? nilaiKeluarBaris.div(item.qty).toNumber() : (rowsToUse[0]?.avgCost ?? 0);
      // Penanda PPN baris (dari PO WO ini, atau bawaan barang) hanya untuk
      // tampilan laporan HPP; tidak lagi mengubah nilai yang dicatat.
      let ppnIncluded = itemRow?.defaultPpnIncluded ?? true;
      if (wo.poId) {
        const poItem = await tx.pOItem.findFirst({
          where: { poId: wo.poId, itemId: item.itemId },
          select: { ppnIncluded: true },
        });
        if (poItem) ppnIncluded = poItem.ppnIncluded;
      }
      totalCost = totalCost.plus(nilaiKeluarBaris);

      // Opsional: dulu layar keluarkan bahan bisa kirim harga ketik (tersimpan
      // sebagai sellingPrice). Layar itu sudah dihapus kolomnya — nilai bahan
      // selalu dari avgCost gudang; surat jalan CMT juga qty-only. Tetap diterima
      // bila pemanggil lama masih mengirim unitPrice.
      const sellingPrice = item.unitPrice != null && item.unitPrice > 0 ? item.unitPrice : undefined;
      const totalSellingPrice = sellingPrice != null ? sellingPrice * item.qty : undefined;
      issueItemsForJson.push({
        itemId: item.itemId,
        qty: item.qty,
        uomId: item.uomId,
        avgCostAtIssue: avgCostNum,
        ppnIncluded,
        totalCost: nilaiKeluarBaris.toNumber(),
        ...(sellingPrice != null && { sellingPrice, totalSellingPrice }),
      });
    }

    // Deduct from this issue's rolls; a caller that sends no roll field at all falls back to the
    // picks an old WO still carries. Never write WorkOrder.rollBreakdown: rolls belong to the issue
    // (#576). Rolls are per material (#437): each issued item draws only the rolls named for it.
    const consumptionMaterialId = (wo as { consumptionMaterialId?: string | null }).consumptionMaterialId ?? null;
    const parseRolls = (raw: unknown): RollEntry[] | null => {
      if (raw == null) return null;
      const arr = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
      return Array.isArray(arr) ? arr as RollEntry[] : null;
    };
    const explicitRolls = validated.rollBreakdown;
    const payloadRolls = explicitRolls != null && explicitRolls.length > 0 ? explicitRolls : null;
    const rollsToDeduct = explicitRolls !== undefined
      ? payloadRolls
      : parseRolls((wo as { rollBreakdown?: unknown }).rollBreakdown);

    if (payloadRolls) {
      const issuedByItem = new Map<string, number>();
      for (const item of validated.items) issuedByItem.set(item.itemId, (issuedByItem.get(item.itemId) ?? 0) + item.qty);
      const short = rollShortfalls(
        [...issuedByItem].map(([itemId, qty]) => ({ itemId, qty })),
        withRollItemIds(payloadRolls, consumptionMaterialId)
      )[0];
      if (short) {
        throw tolakKeluarBahan(
          'ROLL_KURANG_DARI_KAIN',
          { roll: short.allocated, kain: short.required },
          `Total roll (${short.allocated}) is less than issued qty (${short.required})`
        );
      }
    }

    for (const item of validated.items) {
      const itemRolls = rollsToDeduct != null ? rollsForItem(rollsToDeduct, item.itemId, consumptionMaterialId) : [];
      let remainingToAllocate = item.qty;
      if (itemRolls.length > 0) {
        const rollTerpakai: RollKeluar[] = [];
        for (const entry of itemRolls) {
          if (remainingToAllocate <= 0) break;
          const roll = await tx.fabricRoll.findFirst({
            where: {
              itemId: item.itemId,
              remainingLength: { gt: 0 },
              isClosed: false,
              OR: [
                { rollCode: entry.rollRef },
                { rollRef: entry.rollRef }
              ]
            },
            select: { id: true, remainingLength: true, rollCode: true, rollRef: true }
          });
          if (!roll) continue;
          const currentRemaining = new Decimal(roll.remainingLength.toString());
          const deduct = Decimal.min(new Decimal(remainingToAllocate), currentRemaining).toNumber();
          if (deduct <= 0) continue;
          const newRemaining = currentRemaining.minus(deduct).toNumber();
          await tx.fabricRoll.update({
            where: { id: roll.id },
            data: { remainingLength: newRemaining }
          });
          remainingToAllocate -= deduct;
          rollTerpakai.push({
            rollCode: roll.rollCode,
            rollRef: roll.rollRef,
            qty: deduct,
            ...(entry.notes?.trim() ? { notes: entry.notes.trim() } : {}),
          });
        }
        const barisDokumen = issueItemsForJson.find((b) => b.itemId === item.itemId && !b.rolls);
        if (barisDokumen && rollTerpakai.length > 0) barisDokumen.rolls = rollTerpakai;
        if (payloadRolls != null && remainingToAllocate > 1e-6) {
          throw tolakKeluarBahan(
            'ROLL_TIDAK_CUKUP',
            { kurang: remainingToAllocate },
            `Selected rolls cannot cover issued qty (short ${remainingToAllocate})`
          );
        }
      }
      // Issue is the only place rolls are picked (#576): fabric that still has open rolls may not leave
      // without naming them, or roll lengths drift from stock. That includes an old WO's picks that are
      // used up or closed. Stock without rolls may leave.
      if (remainingToAllocate > 1e-6 && kainKeluar.has(item.itemId)) {
        const adaRoll = await tx.fabricRoll.findFirst({
          where: { itemId: item.itemId, remainingLength: { gt: 0 }, isClosed: false },
          select: { id: true },
        });
        if (adaRoll) throw tolakKeluarBahan('ROLL_BELUM_DIPILIH', { barang: kainKeluar.get(item.itemId) });
      }
    }

    if (issueItemsForJson.length === 0) {
      const barang = validated.items[0]
        ? (await tx.item.findUnique({ where: { id: validated.items[0].itemId }, select: { nameId: true } }))?.nameId
          ?? validated.items[0].itemId
        : data.woId;
      throw tolakKeluarBahan('STOK_BAHAN_KURANG', { barang }, `Stok tidak mencukupi untuk ${barang}`);
    }

    // Patches in the real snapshot now that the loop above has computed it — the row itself
    // (and every moveMainStock ledger entry's refId) was already created before that loop.
    const patchedIssue = await tx.materialIssue.update({
      where: { id: issue.id },
      data: {
        items: JSON.stringify(issueItemsForJson),
        totalCost: totalCost.toNumber(),
        isPartial: data.isPartial || stockCappedPartial,
      },
      select: { totalCost: true },
    });

    const plan = parseConsumptionPlan(wo.consumptionPlan) as Array<{ itemId: string; issuedQty?: number }>;
    for (const issued of validated.items) {
      if (!(issued.qty > 0)) continue;
      const planItem = plan.find((p) => p.itemId === issued.itemId);
      if (planItem) {
        planItem.issuedQty = (planItem.issuedQty || 0) + issued.qty;
      }
    }

    await tx.workOrder.update({
      where: { id: data.woId },
      data: {
        consumptionPlan: JSON.stringify(plan),
        status: 'IN_PRODUCTION'
      }
    });
    // Stock left the warehouse — resize / drop OPEN Request Item lines to the new uncovered gap.
    // Straight from a DRAFT there was no Terbitkan to raise the request, so this does it.
    if (dariDraf) await ensureRequestForWo(tx, data.woId, userId);
    else await syncRequestForWo(tx, data.woId);

    const hasil: HasilKeluarBahan = {
      id: issue.id,
      docNumber: issue.docNumber,
      // Reads the value as persisted (Decimal(15,2), rounded by the DB) from the patch update's
      // own return, not the unrounded totalCost accumulator — the two can differ past 2dp.
      totalCost: Number(patchedIssue.totalCost),
      isPartial: data.isPartial || stockCappedPartial,
    };
    if (kunci) {
      await tx.auditLog.create({
        data: {
          userId,
          action: AKSI_KELUAR_BAHAN,
          entityType: 'WorkOrder',
          entityId: data.woId,
          metadata: {
            kunciIdempotensi: kunci,
            issueId: hasil.id,
            docNumber: hasil.docNumber,
            totalCost: hasil.totalCost,
            isPartial: hasil.isPartial,
          },
        },
      });
    }
    return { hasil, ulangan: false };
  });
  let hasilTx: Awaited<ReturnType<typeof keluarkan>>;
  try {
    hasilTx = await keluarkan();
  } catch (err) {
    // Kembarannya commit lebih dulu dan bentrok di kolom kunci (tidak diulang
    // runSerializable): percobaan ini membaca kunci yang kini tercatat.
    if (!kunci || !bentrokKunciKiriman(err)) throw err;
    hasilTx = await keluarkan();
  }
  const { hasil: issueResult, ulangan } = hasilTx;
  revalidatePath(`/backoffice/work-orders/${data.woId}`);
  // Ulangan: bahan tidak keluar lagi, jadi notifikasi & sinyal tidak dikirim lagi.
  if (ulangan) return issueResult;

  const wo = await prisma.workOrder.findUnique({
    where: { id: data.woId },
    select: { docNumber: true },
  });
  if (wo) {
    getActorName(userId)
      .then((triggeredByName) =>
        notifyWOMaterialsIssued(data.woId, wo.docNumber, triggeredByName)
      )
      .catch(() => {});
  }
  void applyChainSignal(
    { type: "WO", id: data.woId },
    { kind: "MATERIAL_ISSUE" },
    userId
  ).catch((err) => {
    console.warn("[leadtime] auto-confirm after material issue failed", err);
  });
  return issueResult;
}

/**
 * The WO's accessories with their quantity per piece, from the WO's own material plan rather
 * than the current BOM: a colour/size-scoped rule (#437) only covers some of the WO's variants,
 * and the plan already averaged it over the WO's variant mix.
 */
async function accessoryPlanLines(consumptionPlan: unknown) {
  const plan = parseConsumptionPlan(consumptionPlan) as Array<{ itemId?: string; qtyRequired?: number }>;
  const ids = plan.map((line) => line.itemId).filter((id): id is string => !!id);
  const items = await prisma.item.findMany({
    where: { id: { in: ids }, type: 'ACCESSORIES' },
    select: { id: true, uomId: true, nameId: true },
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  return plan
    .filter((line) => line.itemId != null && byId.has(line.itemId))
    .map((line) => ({
      materialId: line.itemId!,
      qtyRequired: Number(line.qtyRequired ?? 0),
      material: byId.get(line.itemId!)!,
    }));
}

/**
 * `issueMaterials` untuk layar keluarkan bahan: penolakan berkode (WO batal,
 * stok kurang, roll kurang, …) DIKEMBALIKAN sebagai `{ ok:false, code }` beserta
 * rinciannya — di build produksi Next menyamarkan pesan lemparan aksi server.
 * Pelaku dari sesi. Galat lain dicatat dan menjadi `GAGAL`.
 */
export async function keluarkanBahan(data: IssueFormData): Promise<KeluarkanBahanResult> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: 'TANPA_AKSES' };
  }
  try {
    const hasil = await issueMaterials(data, session.user.id);
    return { ok: true, ...hasil };
  } catch (error) {
    const code = kodeTolakDari(error, PESAN_TOLAK_KELUAR_BAHAN);
    if (code) {
      const rincian = (error as { rincian?: RincianTolakKeluarBahan }).rincian;
      return { ok: false, code, ...rincian };
    }
    console.error('[keluarkanBahan]', error);
    return { ok: false, code: 'GAGAL' };
  }
}

/** Preview: accessory items and qty needed for additional pcs + stock availability. Used by Issue Additional Materials UI. */
export async function getAdditionalMaterialsPreview(woId: string, additionalQty: number) {
  await wajibBolehBaca(IZIN_BACA_WO);
  const wo = await prisma.workOrder.findUnique({
    where: { id: woId },
    select: { status: true, consumptionPlan: true },
  });
  if (!wo) throw new Error('Work Order not found');
  if (wo.status !== 'IN_PRODUCTION') {
    throw new Error('Issue Additional Materials is only available for work orders in production');
  }
  if (!Number.isInteger(additionalQty) || additionalQty <= 0) {
    throw new Error('Additional qty must be a positive integer');
  }

  const accessoryRules = await accessoryPlanLines(wo.consumptionPlan);
  if (accessoryRules.length === 0) {
    return { lines: [], totalAdditionalQty: additionalQty };
  }

  const lines: Array<{
    itemId: string;
    itemName: string;
    uomId: string;
    qtyNeeded: number;
    qtyOnHand: number;
    sufficient: boolean;
  }> = [];

  for (const rule of accessoryRules) {
    const qtyRequired = Number(rule.qtyRequired);
    const qtyNeeded = Math.ceil(qtyRequired * additionalQty);
    const stock = await prisma.inventoryValue.aggregate({
      where: { itemId: rule.materialId },
      _sum: { qtyOnHand: true },
    });
    const qtyOnHand = Number(stock._sum.qtyOnHand ?? 0);
    lines.push({
      itemId: rule.materialId,
      itemName: rule.material.nameId,
      uomId: rule.material.uomId,
      qtyNeeded,
      qtyOnHand,
      sufficient: qtyOnHand >= qtyNeeded,
    });
  }

  return { lines, totalAdditionalQty: additionalQty };
}

/*
 * Keluarkan aksesori tambahan untuk kelebihan produksi (plannedQty tetap).
 * Penolakan DIKEMBALIKAN sebagai kode (`productionErrors.<kode>`); stok dicek
 * oleh `issueMaterials` di dalam transaksinya (STOK_BAHAN_KURANG), bukan di
 * sini dari baca yang bisa basi. Pelaku dari sesi (`claimedUserId`, kalau dikirim, harus sama).
 */
export type KodeTolakBahanTambahan = 'WO_BUKAN_PRODUKSI' | 'QTY_TAMBAHAN_TIDAK_VALID' | 'TANPA_AKSESORI_BOM';
export type BahanTambahanResult = KeluarkanBahanResult | { ok: false; code: KodeTolakBahanTambahan };

export async function issueAdditionalMaterials(
  woId: string,
  additionalQty: number,
  claimedUserId?: string,
  idempotencyKey?: string
): Promise<BahanTambahanResult> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: 'TANPA_AKSES' };
  }
  if (claimedUserId) assertActor(session.user.id, claimedUserId);
  const kunci = idempotencyKey?.trim() || null;

  let items: Array<{ itemId: string; qty: number; uomId: string }>;
  try {
    // Simpan ulang dengan kunci yang sama: hasil pertama, apa pun keadaan WO sekarang.
    if (kunci) {
      const lama = await pengeluaranDenganKunci(prisma, woId, kunci);
      if (lama) return { ok: true, ...lama };
    }
    if (!Number.isInteger(additionalQty) || additionalQty <= 0) {
      return { ok: false, code: 'QTY_TAMBAHAN_TIDAK_VALID' };
    }

    const wo = await prisma.workOrder.findUnique({
      where: { id: woId },
      select: { status: true, consumptionPlan: true },
    });
    if (!wo) return { ok: false, code: 'WO_TIDAK_DITEMUKAN' };
    if (wo.status !== 'IN_PRODUCTION') return { ok: false, code: 'WO_BUKAN_PRODUKSI' };

    // Accessories per piece come from the WO's own plan (#437), not the current BOM.
    const accessoryRules = await accessoryPlanLines(wo.consumptionPlan);
    if (accessoryRules.length === 0) return { ok: false, code: 'TANPA_AKSESORI_BOM' };

    items = accessoryRules.map((rule) => ({
      itemId: rule.materialId,
      qty: Math.ceil(Number(rule.qtyRequired) * additionalQty),
      uomId: rule.material.uomId,
    }));
  } catch (error) {
    console.error('[issueAdditionalMaterials]', error);
    return { ok: false, code: 'GAGAL' };
  }

  return keluarkanBahan({
    woId,
    items,
    issueType: 'ACCESSORIES',
    isPartial: true,
    notes: `Additional accessories for +${additionalQty} pcs over-production`,
    ...(kunci ? { idempotencyKey: kunci } : {}),
  });
}

/** Split allocation (PD6): create child issues linked to parent. Minimal stub. */
/* eslint-disable @typescript-eslint/no-unused-vars -- stub; params reserved for future impl */
export async function splitMaterialIssue(
  _originalIssueId: string,
  _splits: Array<{
    vendorId?: string;
    items: Array<{ itemId: string; qty: number }>;
  }>,
  _userId: string
): Promise<void> {
  throw new Error('Split material issue not yet implemented');
}
/* eslint-enable @typescript-eslint/no-unused-vars */

const receiptSkuBreakdownItemSchema = z.object({
  variantSku: z.string().min(1),
  qty: z.number().min(0),
});
const receiptSchema = z
  .object({
    woId: idStr,
    qtyReceived: z.number().positive(),
    qtyRejected: z.number().default(0),
    qcNotes: z.string().optional(),
    qcPhotos: z.array(z.string()).optional(),
    skuBreakdown: z.array(receiptSkuBreakdownItemSchema).optional(),
    rejectedSkuBreakdown: z.array(receiptSkuBreakdownItemSchema).optional(),
  })
  .refine(
    (data) => {
      if (data.skuBreakdown == null || data.skuBreakdown.length === 0) return true;
      const qtyAccepted = data.qtyReceived - (data.qtyRejected || 0);
      const sum = data.skuBreakdown.reduce((s, x) => s + x.qty, 0);
      return Math.abs(sum - qtyAccepted) < 0.01;
    },
    { message: 'Sum of variant qtys must equal total qty received', path: ['skuBreakdown'] }
  )
  .refine(
    (data) => {
      if (data.rejectedSkuBreakdown == null || data.rejectedSkuBreakdown.length === 0) return true;
      const qtyRejected = data.qtyRejected || 0;
      const sum = data.rejectedSkuBreakdown.reduce((s, x) => s + x.qty, 0);
      return Math.abs(sum - qtyRejected) < 0.01;
    },
    { message: 'Sum of rejected variant qtys must equal total qty rejected', path: ['rejectedSkuBreakdown'] }
  );

export type ReceiptFormData = z.infer<typeof receiptSchema>;

export type ReceiveFGResult =
  | { success: true; id: string; docNumber: string }
  | ReceiptRefusal;

export async function receiveFG(data: ReceiptFormData, claimedUserId?: string): Promise<ReceiveFGResult> {
  try {
    return { success: true, ...(await receiveFGInner(data, claimedUserId)) };
  } catch (error) {
    const refusal = toReceiptRefusal(error);
    if (refusal) return refusal;
    throw error;
  }
}

/**
 * Penerima selalu pengguna sesi; `claimedUserId`, kalau dikirim, harus sama
 * dengannya (`assertActor`).
 *
 * Penjaga status WO dan pembebanan biaya berjalan di `runSerializable`: batal
 * yang serentak membuat salah satunya konflik dan diulang dengan keadaan baru.
 */
async function receiveFGInner(data: ReceiptFormData, claimedUserId?: string) {
  const session = await auth();
  if (!session?.user?.id) throw new Error('Unauthorized');
  requirePermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_MANAGE);
  if (claimedUserId) assertActor(session.user.id, claimedUserId);
  const userId = session.user.id;

  // Cacat adalah bagian dari setoran: tidak boleh negatif atau melebihi
  // setoran (dulu hanya dicegah layar; lewat aksi langsung qtyAccepted negatif).
  const cacatSetoran = Number(data?.qtyRejected ?? 0);
  if (!Number.isFinite(cacatSetoran) || cacatSetoran < 0 || cacatSetoran > Number(data?.qtyReceived)) {
    throw new ProduksiDitolakError('CACAT_MELEBIHI_SETORAN');
  }
  receiptSchema.parse(data);

  const receiveResult = await runSerializable(async (tx) => {
    // First statement, before any plain read fixes the snapshot: serializes with
    // completeWorkOrder so a close-short committing mid-receipt is seen, not overwritten.
    await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${data.woId} FOR UPDATE`;
    const qtyAccepted = data.qtyReceived - (data.qtyRejected || 0);

    const wo = await tx.workOrder.findUnique({
      where: { id: data.woId },
    });

    if (!wo) throw new WorkOrderNotFoundError();
    if (wo.status === 'CANCELLED') throw new ProduksiDitolakError('WO_DIBATALKAN');
    if (wo.status === 'DRAFT') throw new ProduksiDitolakError('WO_BELUM_TERBIT');
    if (wo.custodyClosedAt) throw new ProduksiDitolakError('CUSTODY_DITUTUP');
    // An open CUSTODY WO with accessories out stays PARTIAL at target; Tutup custody completes it.
    const tahanDiCustody =
      wo.custodyMode === 'CUSTODY' &&
      wo.status !== 'COMPLETED' &&
      (await tx.materialIssue.count({ where: { woId: data.woId, issueType: 'ACCESSORIES' } })) > 0;

    const docNumber = await generateDocNumber('RECEIPT', tx);

    // Biaya lengkap penerimaan ini (keputusan sementara pemilik 34 — ongkos
    // jahit masuk HPP): bahan sebanding setoran (penerimaan penutup memikul
    // sisanya; bahan yang sudah kembali ke gudang tidak ikut), jasa langkah WO
    // dan biaya tambahan per pcs lolos. Dasarnya dibaca di transaksi ini juga.
    const dasarBiaya = await bacaDasarBiayaPenerimaan(tx, data.woId);
    if (!dasarBiaya) throw new ProduksiDitolakError('WO_TIDAK_DITEMUKAN');
    const tanggalTerima = new Date();
    const rincian = rincianBiayaPenerimaan(dasarBiaya, {
      qtyDiterima: data.qtyReceived,
      qtyLolos: Math.max(qtyAccepted, 0),
      tanggal: tanggalTerima,
    });
    const receiptCost = rincian.total;
    const avgCostPerUnit = rincian.perUnit;

    const receipt = await tx.fGReceipt.create({
      data: {
        docNumber,
        woId: data.woId,
        receiptType: wo.outputMode,
        qtyReceived: data.qtyReceived,
        qtyRejected: data.qtyRejected || 0,
        qtyAccepted,
        qcPassed: true,
        qcNotes: data.qcNotes,
        qcPhotos: data.qcPhotos ? JSON.stringify(data.qcPhotos) : null,
        skuBreakdown:
          data.skuBreakdown && data.skuBreakdown.length > 0
            ? data.skuBreakdown
            : undefined,
        // `serviceCost` = TAGIHAN jasa pemasok (hutang, termasuk PPN yang dipungutnya);
        // PPN Masukan = bahan + jasa + tambahan − totalCostValue (`komponenJurnalPenerimaan`).
        materialCost: rincian.bahan.toNumber(),
        serviceCost: rincian.jasa.tagihan.toNumber(),
        additionalCost: rincian.tambahan.toNumber(),
        avgCostPerUnit: avgCostPerUnit.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
        totalCostValue: receiptCost.toNumber(),
        receivedById: userId,
        receivedAt: tanggalTerima,
      }
    });

    const newActualQty =
      (wo.actualQty?.toString() ? Number(wo.actualQty) : 0) + qtyAccepted;
    const plannedQty = Number(wo.plannedQty);
    const meetsTarget = newActualQty >= plannedQty;
    // A WO closed short by `completeWorkOrder` stays COMPLETED when a late receipt still
    // leaves it under plan, instead of dropping back to PARTIAL with a null completedAt.
    const completedNow = (meetsTarget && !tahanDiCustody) || wo.status === 'COMPLETED';
    const completedAt = completedNow ? (wo.completedAt ?? new Date()) : null;
    let actualLeadDays: number | undefined;
    if (
      completedNow &&
      wo.actualLeadDays == null &&
      wo.issuedAt != null
    ) {
      actualLeadDays = computeActualLeadDays(
        wo.issuedAt,
        completedAt ?? new Date()
      );
    }
    await tx.workOrder.update({
      where: { id: data.woId },
      data: {
        actualQty: newActualQty,
        status: completedNow ? 'COMPLETED' : 'PARTIAL',
        // Set once when WO first reaches Completed; keep on later over-production receipts
        completedAt,
        ...(actualLeadDays !== undefined ? { actualLeadDays } : {}),
      }
    });

    // Ringkasan per langkah di halaman WO: pcs lolos × harga per pcs (nilai jasa
    // sebelum PPN yang ditambahkan pemasok). Hutang jasa yang sebenarnya dijurnal
    // per penerimaan (`FGReceipt.serviceCost`, `lib/production/hutang-jasa-queries.ts`).
    const steps = await tx.workOrderStep.findMany({
      where: { woId: data.woId },
      select: { id: true, servicePrice: true },
    });
    for (const step of steps) {
      await tx.workOrderStep.update({
        where: { id: step.id },
        data: {
          qty: newActualQty,
          totalCost: new Decimal(step.servicePrice.toString())
            .mul(newActualQty)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toNumber(),
        },
      });
    }

    if (qtyAccepted > 0 && wo.finishedGoodId) {
      const hasPerVariantBreakdown = data.skuBreakdown && data.skuBreakdown.length > 0;
      if (hasPerVariantBreakdown) {
        // Biaya penerimaan dibagi per varian dalam sen (sisa terbesar): Σ kartu stok = biaya penerimaan.
        const rows = data.skuBreakdown!;
        const biayaBaris = bagiBiayaPerBaris(
          receiptCost,
          rows.map((row) => Math.max(row.qty, 0))
        );
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          if (row.qty <= 0) continue;
          const rowCost = biayaBaris[i];
          const rowUnitCost = rowCost.div(row.qty);
          await calculateMovingAverage(
            wo.finishedGoodId,
            new Decimal(row.qty),
            rowUnitCost,
            tx,
            row.variantSku,
            { refType: 'FGReceipt' satisfies StockLedgerRefType, refId: receipt.id, refDocNumber: docNumber, createdById: userId }
          );
        }
      } else {
        const fgVariantSku =
          wo.outputMode === 'SKU'
            ? (() => {
                const raw = typeof wo.skuBreakdown === 'string' ? JSON.parse(wo.skuBreakdown) : wo.skuBreakdown;
                if (Array.isArray(raw) && raw.length > 0) return (raw[0] as { variantSku?: string }).variantSku ?? null;
                return (raw as { variantSku?: string } | null)?.variantSku ?? null;
              })()
            : null;
        await calculateMovingAverage(
          wo.finishedGoodId,
          new Decimal(qtyAccepted),
          avgCostPerUnit,
          tx,
          fgVariantSku,
          { refType: 'FGReceipt' satisfies StockLedgerRefType, refId: receipt.id, refDocNumber: docNumber, createdById: userId }
        );
      }
    }

    if (data.qtyRejected > 0 && wo.finishedGoodId) {
      const hasRejectedBreakdown = data.rejectedSkuBreakdown && data.rejectedSkuBreakdown.length > 0;
      if (hasRejectedBreakdown) {
        for (const row of data.rejectedSkuBreakdown!) {
          if (row.qty <= 0) continue;
          await tx.rejectedGoodsLedger.create({
            data: {
              itemId: wo.finishedGoodId,
              variantSku: row.variantSku,
              qty: row.qty,
              refType: 'FG_RECEIPT',
              refId: receipt.id,
              refDocNumber: docNumber,
              woId: data.woId,
              receivedAt: receipt.receivedAt,
              notes: data.qcNotes ?? null,
            },
          });
        }
      } else {
        await tx.rejectedGoodsLedger.create({
          data: {
            itemId: wo.finishedGoodId,
            qty: data.qtyRejected,
            refType: 'FG_RECEIPT',
            refId: receipt.id,
            refDocNumber: docNumber,
            woId: data.woId,
            receivedAt: receipt.receivedAt,
            notes: data.qcNotes ?? null,
          },
        });
      }
    }

    const woCompleted = newActualQty >= Number(wo.plannedQty);

    // Harga jual TIDAK disentuh: pemilik mengisinya sendiri dari HPP (keputusan
    // pemilik 2026-10-08). HPP per pcs tampil di formulir barang.

    // Barang jadi yang stoknya bertambah — untuk push stok ke Jubelio sesudah commit.
    const fgStokBerubah = qtyAccepted > 0 ? wo.finishedGoodId : null;
    return { receipt, woCompleted, fgStokBerubah };
  });

  // Sesudah commit: kirim stok barang jadi ke Jubelio (best-effort, tidak pernah melempar).
  await antrekanPushStok([receiveResult.fgStokBerubah], {
    sumber: "FG_RECEIPT",
    ref: receiveResult.receipt.docNumber,
    userId,
  });

  if (receiveResult.woCompleted) {
    notifyWOCompleted(data.woId, userId).catch(() => {});
  } else {
    void applyChainSignal(
      { type: "WO", id: data.woId },
      { kind: "FG_PARTIAL" },
      userId
    ).catch((err) => {
      console.warn("[leadtime] auto-confirm after FG partial failed", err);
    });
  }
  // Jurnal sesudah commit, best-effort: tidak pernah menggagalkan penerimaan.
  // Gagal → JOURNAL_PENDING (posting ulang dari halaman WO, atau oleh sapuan).
  await postFgReceiptJournalAman(receiveResult.receipt.id, userId);

  return {
    id: receiveResult.receipt.id,
    docNumber: receiveResult.receipt.docNumber,
  };
}

export type TerimaBarangJadiResult =
  | { ok: true; id: string; docNumber: string }
  | { ok: false; code: KodeTolakProduksi | Exclude<ReceiptRefusalCode, 'WORK_ORDER_NOT_FOUND'>; detail?: string };

/**
 * `receiveFG` untuk layar terima barang jadi: penolakan berkode (WO batal, WO
 * draf, …) DIKEMBALIKAN, bukan dilempar — di build produksi Next menyamarkan
 * pesan lemparan aksi server. Penolakan penerimaan stok (`receiptRefusal.*`:
 * penerimaan serentak, varian, …) ikut dikembalikan beserta `detail`-nya.
 * Galat lain (izin, validasi) tetap dilempar.
 */
export async function terimaBarangJadi(data: ReceiptFormData): Promise<TerimaBarangJadiResult> {
  try {
    const r = await receiveFG(data);
    if (!r.success) {
      if (r.code === 'WORK_ORDER_NOT_FOUND') return { ok: false, code: 'WO_TIDAK_DITEMUKAN' };
      return { ok: false, code: r.code, ...(r.detail ? { detail: r.detail } : {}) };
    }
    return { ok: true, id: r.id, docNumber: r.docNumber };
  } catch (error) {
    if (error instanceof ProduksiDitolakError) return { ok: false, code: error.code };
    throw error;
  }
}

export async function postFgReceiptJournalAction(
  receiptId: string,
): Promise<HasilPostingPenerimaanFG | { ok: false; code: "FORBIDDEN" | "BAD_STATE" }> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.JOURNALS_MANAGE)) {
    return { ok: false, code: "FORBIDDEN" };
  }

  const receipt = await prisma.fGReceipt.findUnique({ where: { id: receiptId }, select: { woId: true } });
  if (!receipt) return { ok: false, code: "BAD_STATE" };

  // Berhasil → tanda "Jurnal gagal" penerimaan ini selesai (Beranda); gagal →
  // JOURNAL_PENDING (tanpa dobel). Tidak pernah melempar.
  const r = await postFgReceiptJournalAman(receiptId, session.user.id);
  revalidatePath(`/backoffice/work-orders/${receipt.woId}`);
  return r;
}

/**
 * Dasar pratinjau biaya di layar Terima barang jadi — angka yang sama dengan
 * yang akan dicatat `receiveFG` (`rincianBiayaPenerimaan`), termasuk ongkos
 * jahit dan pengaturan PPN. Izin sama dengan menerima barang jadi.
 */
export async function getDasarBiayaPenerimaan(woId: string): Promise<DasarBiayaPenerimaan | null> {
  await wajibBolehBaca([PERMISSIONS.WORK_ORDERS_MANAGE]);
  return bacaDasarBiayaPenerimaan(prisma, woId);
}

export type KodeTolakBatalWo =
  | 'TANPA_AKSES'
  | 'ALASAN_WAJIB'
  | 'ALASAN_TERLALU_PANJANG'
  | 'WO_TIDAK_DITEMUKAN'
  | 'WO_SUDAH_DIBATALKAN'
  | 'WO_SUDAH_ADA_PENERIMAAN'
  /** Masih ada bahan di CMT — kembalikan dulu lewat "Kembalikan bahan". */
  | 'WO_SUDAH_KELUAR_BAHAN'
  /** CUSTODY mode: Tutup custody dulu (ack + residual explained / debit note). */
  | 'WO_CUSTODY_BELUM_TUTUP'
  | 'GAGAL';

/** Bahan yang masih di CMT, disebut di penolakan pembatalan. */
export type BahanBelumKembali = { nama: string; qty: number; satuan: string };

export type CancelWorkOrderResult =
  | { ok: true }
  | { ok: false; code: Exclude<KodeTolakBatalWo, 'WO_SUDAH_KELUAR_BAHAN'> }
  | { ok: false; code: 'WO_SUDAH_KELUAR_BAHAN'; sisa: BahanBelumKembali[] };


/**
 * Penolakan DIKEMBALIKAN sebagai `{ ok:false, code }` — di build produksi Next
 * menyamarkan pesan lemparan aksi server, jadi tombol batal hanya bisa
 * menjelaskan alasannya lewat kode.
 *
 * Penjaga "belum ada penerimaan" dan "tidak ada bahan di CMT" dibaca DI DALAM
 * transaksi serializable yang sama dengan pembaruannya: penerimaan,
 * pengeluaran, atau pengembalian bahan yang commit di antara baca dan tulis
 * membuat salah satunya konflik dan diulang dengan keadaan baru.
 *
 * Bahan yang sudah keluar tidak lagi menghalangi selamanya: bila SEMUANYA
 * sudah kembali ke gudang ("Kembalikan bahan"), WO boleh dibatalkan. Selama
 * masih ada sisa di CMT, penolakannya menyebut bahan dan qty-nya. Alasan wajib.
 */
export async function cancelWorkOrder(
  id: string,
  claimedUserId: string,
  reason?: string
): Promise<CancelWorkOrderResult> {
  const session = await auth();
  if (!session?.user?.id) return { ok: false, code: 'TANPA_AKSES' };
  if (!hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: 'TANPA_AKSES' };
  }
  if (claimedUserId) assertActor(session.user.id, claimedUserId);
  const userId = session.user.id;
  const alasan = (reason ?? '').trim();
  if (!alasan) return { ok: false, code: 'ALASAN_WAJIB' };
  if (alasan.length > BATAS_ALASAN_BATAL_WO) return { ok: false, code: 'ALASAN_TERLALU_PANJANG' };

  type HasilTx = { ok: true; docNumber: string; status: string } | Exclude<CancelWorkOrderResult, { ok: true }>;
  let hasil: HasilTx;
  try {
    hasil = await runSerializable(async (tx): Promise<HasilTx> => {
      // The lock Request Item conversion takes: a conversion in flight finishes before the cancel.
      await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${id} FOR UPDATE`;
      const found = await tx.workOrder.findUnique({
        where: { id },
        select: {
          docNumber: true,
          status: true,
          custodyMode: true,
          custodyClosedAt: true,
          receipts: { select: { id: true }, take: 1 },
          issues: { select: { items: true, issueType: true } },
        },
      });
      if (!found) return { ok: false, code: 'WO_TIDAK_DITEMUKAN' };
      if (found.status === 'CANCELLED') return { ok: false, code: 'WO_SUDAH_DIBATALKAN' };
      if (found.receipts.length > 0) return { ok: false, code: 'WO_SUDAH_ADA_PENERIMAAN' };
      const aksesoriKeluar = found.issues.filter((i) => i.issueType === 'ACCESSORIES');
      if (found.custodyMode === "CUSTODY" && !found.custodyClosedAt && aksesoriKeluar.length > 0) {
        return { ok: false, code: "WO_CUSTODY_BELUM_TUTUP" };
      }
      if (found.issues.length > 0) {
        // After Tutup the accessory residual is settled by debit notes/waivers, not by a return.
        const aksesoriSelesai =
          found.custodyMode === 'CUSTODY' && found.custodyClosedAt
            ? new Set(aksesoriKeluar.flatMap((i) => barisPengeluaran(i.items).map((b) => b.itemId)))
            : new Set<string>();
        const diCmt = bahanMasihDiCmt(await bacaSisaBahanWo(tx, id, found.issues)).filter(
          (d) => !aksesoriSelesai.has(d.itemId)
        );
        if (diCmt.length > 0) {
          const barang = await tx.item.findMany({
            where: { id: { in: diCmt.map((d) => d.itemId) } },
            select: { id: true, nameId: true, uom: { select: { code: true } } },
          });
          const per = new Map(barang.map((b) => [b.id, b]));
          return {
            ok: false,
            code: 'WO_SUDAH_KELUAR_BAHAN',
            sisa: diCmt.map((d) => ({
              nama: per.get(d.itemId)?.nameId ?? d.itemId,
              qty: d.sisa.toNumber(),
              satuan: per.get(d.itemId)?.uom?.code ?? '',
            })),
          };
        }
      }

      await tx.workOrder.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          canceledAt: new Date(),
          canceledReason: alasan
        }
      });
      await cancelOpenLinesForWo(tx, id);
      await tx.auditLog.create({
        data: {
          userId,
          action: 'WO_CANCELLED',
          entityType: 'WorkOrder',
          entityId: id,
          reason: alasan,
          changes: { status: { sebelum: found.status, sesudah: 'CANCELLED' } },
        },
      });
      return { ok: true, docNumber: found.docNumber, status: found.status };
    });
  } catch (error) {
    console.error('[cancelWorkOrder]', error);
    return { ok: false, code: 'GAGAL' };
  }
  if (!hasil.ok) return hasil;

  const { docNumber, status: statusSebelum } = hasil;
  getActorName(userId)
    .then((triggeredByName) =>
      notifyWOStatusUpdated(id, docNumber, statusSebelum, 'CANCELLED', triggeredByName)
    )
    .catch(() => {});

  revalidatePath('/backoffice/work-orders');
  revalidatePath(`/backoffice/work-orders/${id}`);
  return { ok: true };
}

export type KembalikanBahanInput = {
  woId: string;
  baris: Array<{ itemId: string; qty: number | string }>;
  catatan?: string;
  /** Kunci idempotensi per isian formulir (dibuat sekali di layar, dipakai ulang saat simpan diulang). */
  kunci: string;
  /** Pemasok yang mengembalikan (wajib bila bahannya dipegang lebih dari satu pemasok). */
  supplierId?: string | null;
};

export type KembalikanBahanResult =
  | Extract<HasilKembaliBahan, { ok: true }>
  | { ok: false; code: KodeTolakKembaliBahan; itemId?: string; sisa?: number; dokumen?: string[] };

/**
 * Bahan kembali dari CMT ke gudang (sisa potong, WO yang akan dibatalkan).
 * Penulisnya `kembalikanBahanWo` (lib/production/kembali-bahan-writer.ts);
 * penolakan DIKEMBALIKAN sebagai `{ ok:false, code }`. Pelaku dari sesi.
 * Harga yang diambil dari dokumen pengeluaran (kartu stok tanpa nilai) ditandai
 * `barangHargaDokumen`; tanpa harga di keduanya → `HARGA_KELUAR_TIDAK_DIKETAHUI`
 * beserta nomor dokumennya (`dokumen`).
 */
export async function kembalikanBahan(data: KembalikanBahanInput): Promise<KembalikanBahanResult> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE)) {
    return { ok: false, code: 'TANPA_AKSES' };
  }
  const kunci = typeof data?.kunci === 'string' ? data.kunci.trim() : '';
  const woId = typeof data?.woId === 'string' ? data.woId : '';
  // Kunci tanpa ":" — kunci baris disusun "woret:<wo>:<kunci>:<barang>" dan dicari per awalan.
  if (!woId || !/^[A-Za-z0-9_-]{8,100}$/.test(kunci) || !Array.isArray(data.baris)) {
    return { ok: false, code: 'QTY_TIDAK_VALID' };
  }
  const baris = data.baris
    .filter((b) => b && typeof b.itemId === 'string' && b.itemId)
    .map((b) => ({ itemId: b.itemId, qty: b.qty }));
  try {
    const hasil = await kembalikanBahanWo({
      woId,
      baris,
      catatan: typeof data.catatan === 'string' ? data.catatan : null,
      kunci,
      userId: session.user.id,
      supplierId: typeof data.supplierId === 'string' && data.supplierId ? data.supplierId : null,
    });
    if (hasil.ok && !hasil.ulangan) {
      revalidatePath(`/backoffice/work-orders/${woId}`);
      revalidatePath('/backoffice/work-orders');
    }
    return hasil;
  } catch (error) {
    console.error('[kembalikanBahan]', error);
    return { ok: false, code: 'GAGAL' };
  }
}

/** Tabel bahan WO (rencana, keluar, kembali, di CMT) + riwayat bahan kembali. */
export async function getBahanWo(woId: string): Promise<RingkasanBahanWo | null> {
  await wajibBolehBaca(IZIN_BACA_WO);
  return ringkasanBahanWo(woId);
}

/**
 * Sisa jatah aksesori per barang untuk WO (issued − returned semua pemasok), sama dengan penjaga
 * `issueMaterials`. `null` bila WO bukan CUSTODY; barang tanpa batas tahap tidak ikut.
 * `supplierId` diabaikan (jatah tidak per penerima) — tetap diterima agar pemanggil lama tidak pecah.
 */
export async function getSisaJatahAksesori(
  woId: string,
  _supplierId?: string | null
): Promise<{ supplierId: string; sisa: Record<string, number> } | null> {
  void _supplierId;
  await wajibBolehBaca(IZIN_BACA_WO);
  const wo = await prisma.workOrder.findUnique({
    where: { id: woId },
    select: {
      custodyMode: true,
      vendorId: true,
      consumptionPlan: true,
      steps: { select: { id: true } },
      stageEvents: { select: { stepId: true, disposition: true, qtyConfirmed: true, kind: true, voidedAt: true } },
      issues: {
        where: { issueType: "ACCESSORIES" },
        select: { id: true, issueType: true, supplierId: true, items: true, acknowledged: true },
      },
    },
  });
  if (!wo || wo.custodyMode !== "CUSTODY") return null;
  const headroom = accessoryHeadroomPerItem({
    planLines: parseCustodyPlan(wo.consumptionPlan),
    stepIds: wo.steps.map((s) => s.id),
    events: toStageEvents(wo.stageEvents),
    issued: toIssueRows(wo.issues, wo.vendorId),
    returned: await readWoReturns(prisma, woId, wo.vendorId),
  });
  const sisa: Record<string, number> = {};
  for (const [itemId, h] of headroom) if (Number.isFinite(h)) sisa[itemId] = h;
  return { supplierId: wo.vendorId, sisa };
}

const completeReasonSchema = z.string().trim().min(1).max(500);

/**
 * Closes a PARTIAL work order short: the CMT will not deliver the rest of the plan. No stock or
 * journal effect — `actualQty` stays at what was received, and leftover material goes through the
 * vendor return / reconciliation flows. The reason is appended to `notes` and the audit log.
 */
export async function completeWorkOrder(id: string, userId: string, reason: string) {
  const session = await auth();
  if (!session) throw new Error('Unauthorized');
  requirePermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_MANAGE);
  assertActor(session.user.id, userId);
  const trimmedReason = completeReasonSchema.parse(reason);

  const now = new Date();
  const wo = await prisma.$transaction(async (tx) => {
    // Same row lock receiveFG takes first, so the two never decide status from stale reads.
    await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${id} FOR UPDATE`;
    const current = await tx.workOrder.findUnique({
      where: { id },
      select: {
        docNumber: true,
        status: true,
        notes: true,
        issuedAt: true,
        actualLeadDays: true,
        receipts: { select: { id: true } },
      },
    });
    if (!current) throw new Error('Work Order not found');
    if (current.status !== 'PARTIAL' || current.receipts.length === 0) {
      throw new Error('Only a PARTIAL work order can be completed manually');
    }
    const custody = await tx.workOrder.findUnique({
      where: { id },
      select: { custodyMode: true, custodyClosedAt: true },
    });
    if (
      custody?.custodyMode === "CUSTODY" &&
      !custody.custodyClosedAt &&
      (await tx.materialIssue.count({ where: { woId: id, issueType: "ACCESSORIES" } })) > 0
    ) {
      throw new Error("Tutup custody dulu sebelum menutup perintah kerja");
    }

    const actualLeadDays =
      current.actualLeadDays == null && current.issuedAt != null
        ? computeActualLeadDays(current.issuedAt, now)
        : undefined;
    const note = `[Closed short ${formatDateOnlyJakarta(now)}] ${trimmedReason}`;

    // Compare-and-swap on status so a receipt or cancel committing in between is not overwritten.
    const updated = await tx.workOrder.updateMany({
      where: { id, status: 'PARTIAL' },
      data: {
        status: 'COMPLETED',
        completedAt: now,
        notes: current.notes ? `${current.notes}\n${note}` : note,
        ...(actualLeadDays !== undefined ? { actualLeadDays } : {}),
      },
    });
    if (updated.count === 0) throw new Error('Work Order status changed, refresh and try again');
    return current;
  });

  await logAudit({
    userId: session.user.id,
    action: 'COMPLETE_SHORT',
    entityType: 'WorkOrder',
    entityId: id,
    changes: { before: { status: 'PARTIAL' }, after: { status: 'COMPLETED', reason: trimmedReason } },
  });

  getActorName(userId)
    .then((triggeredByName) =>
      notifyWOStatusUpdated(id, wo.docNumber, 'PARTIAL', 'COMPLETED', triggeredByName)
    )
    .catch(() => {});

  revalidatePath('/backoffice/work-orders');
  revalidatePath(`/backoffice/work-orders/${id}`);
}

export async function getWorkOrders(
  filters?: ListWorkOrdersFilters,
  opts?: ListWorkOrdersOpts
) {
  // Halaman retur pemasok memuat daftar WO untuk pilihannya.
  await wajibBolehBaca([...IZIN_BACA_WO, PERMISSIONS.VENDOR_RETURNS_VIEW]);
  return listWorkOrdersLib(filters, opts);
}

export async function getWorkOrderById(id: string) {
  await wajibBolehBaca(IZIN_BACA_WO);
  const raw = await prisma.workOrder.findUnique({
    where: { id },
    include: {
      po: { select: { id: true, docNumber: true } },
      vendor: true,
      finishedGood: {
        include: { uom: true }
      },
      issues: {
        orderBy: { issuedAt: 'desc' }
      },
      receipts: {
        orderBy: { receivedAt: 'desc' }
      },
      returns: true,
      steps: {
        include: {
          supplier: { select: { id: true, name: true, code: true } },
          serviceType: { select: { id: true, name: true, code: true } },
        },
        orderBy: { sequence: 'asc' },
      },
    }
  });
  if (!raw) return null;
  const serialized = serializeWorkOrder(raw as Parameters<typeof serializeWorkOrder>[0]) as Record<string, unknown>;
  const [jumlahTahap, jumlahIsuLangkah] = await Promise.all([
    prisma.workOrderStageEvent.count({ where: { woId: id } }),
    prisma.materialIssue.count({ where: { woId: id, stepId: { not: null } } }),
  ]);
  serialized.langkahTerkunci = jumlahTahap > 0 || jumlahIsuLangkah > 0;

  const receiptRows = (serialized.receipts ?? []) as Array<{ id: string; qtyAccepted: number; totalCostValue: number | null }>;
  const receiptIds = receiptRows.map((r) => r.id);
  const receiptJournals = receiptIds.length
    ? await prisma.journal.findMany({
        where: { sourceType: "FG_RECEIPT", sourceId: { in: receiptIds } },
        select: { id: true, sourceId: true },
      })
    : [];
  const journalBySource = new Map(receiptJournals.map((j) => [j.sourceId, j.id]));
  serialized.receipts = receiptRows.map((r) => {
    const journalId = journalBySource.get(r.id) ?? null;
    const value = r.totalCostValue == null ? 0 : Number(r.totalCostValue);
    return {
      ...r,
      journalId,
      hasPostableJournal: Number(r.qtyAccepted) > 0 && Math.abs(value) >= 0.01 && journalId == null,
    };
  });

  return serialized;
}

export type BarisRollWo = {
  itemName: string | null;
  colorName: string | null;
  rollRef: string;
  qty: number;
  notes: string | null;
  /** The issue document the roll left on; null = picked on an old WO, not recorded on an issue. */
  docNumber: string | null;
  initialLength: number | null;
  remainingLength: number | null;
  used: number | null;
};

/**
 * Rolls of a WO: those its issue documents recorded (#576), then picks an older WO still carries
 * that no issue names. `used` is what left the roll in total, other WOs included.
 */
export async function getRollWorkOrder(woId: string): Promise<BarisRollWo[]> {
  await wajibBolehBaca(IZIN_BACA_WO);
  const wo = await prisma.workOrder.findUnique({
    where: { id: woId },
    select: {
      consumptionMaterialId: true,
      rollBreakdown: true,
      issues: { select: { docNumber: true, items: true }, orderBy: [{ issuedAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!wo) return [];
  const larik = (raw: unknown): unknown[] => {
    const arr = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : raw;
    return Array.isArray(arr) ? arr : [];
  };

  type Dasar = { itemId: string; colorId: string | null; rollCode: string; rollRef: string; qty: number; notes: string | null; docNumber: string | null };
  const dasar: Dasar[] = wo.issues.flatMap((issue) =>
    (larik(issue.items) as Array<{ itemId: string; rolls?: RollKeluar[] }>).flatMap((b) =>
      (b.rolls ?? []).map((r) => ({
        itemId: b.itemId,
        colorId: null,
        rollCode: r.rollCode,
        rollRef: r.rollRef,
        qty: Number(r.qty),
        notes: r.notes ?? null,
        docNumber: issue.docNumber,
      })),
    ),
  );
  const tercatat = new Set(dasar.flatMap((r) => [`${r.itemId}|${r.rollCode}`, `${r.itemId}|${r.rollRef}`]));
  for (const e of withRollItemIds(larik(wo.rollBreakdown) as RollEntry[], wo.consumptionMaterialId)) {
    const ref = e.rollRef ?? "";
    if (tercatat.has(`${e.itemId}|${ref}`)) continue;
    dasar.push({
      itemId: e.itemId,
      colorId: e.colorId ?? null,
      rollCode: ref,
      rollRef: ref,
      qty: Number(e.qty ?? 0),
      notes: e.notes ?? null,
      docNumber: null,
    });
  }
  if (dasar.length === 0) return [];

  const itemIds = [...new Set(dasar.map((r) => r.itemId))];
  const refs = [...new Set(dasar.flatMap((r) => [r.rollCode, r.rollRef]))];
  const colorIds = [...new Set(dasar.map((r) => r.colorId).filter((id): id is string => !!id))];
  const [items, colors, rolls] = await Promise.all([
    prisma.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, nameId: true } }),
    colorIds.length === 0
      ? Promise.resolve([])
      : prisma.variantColor.findMany({ where: { id: { in: colorIds } }, select: { id: true, name: true } }),
    prisma.fabricRoll.findMany({
      where: { itemId: { in: itemIds }, OR: [{ rollCode: { in: refs } }, { rollRef: { in: refs } }] },
      select: { itemId: true, rollCode: true, rollRef: true, initialLength: true, remainingLength: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const itemNames = new Map(items.map((i) => [i.id, i.nameId]));
  const colorNames = new Map(colors.map((c) => [c.id, c.name] as const));

  return dasar.map((r) => {
    const milik = rolls.filter((x) => x.itemId === r.itemId);
    const roll = milik.find((x) => x.rollCode === r.rollCode) ?? milik.find((x) => x.rollRef === r.rollRef);
    const initial = roll ? Number(roll.initialLength) : null;
    const remaining = roll ? Number(roll.remainingLength) : null;
    return {
      itemName: itemNames.get(r.itemId) ?? null,
      colorName: r.colorId ? colorNames.get(r.colorId) ?? null : null,
      rollRef: r.rollCode || r.rollRef,
      qty: r.qty,
      notes: r.notes,
      docNumber: r.docNumber,
      initialLength: initial,
      remainingLength: remaining,
      used: initial != null && remaining != null ? initial - remaining : null,
    };
  });
}

type PlanSkuBreakdown = MaterialPlanOptions['skuBreakdown'];

/**
 * Compute planned qty (pieces) from consumption of one material.
 * plannedQty = floor(consumptionAmount / consumptionPerPiece), with remainder.
 * Per piece = the material's plan for one piece of the given variant ratio, so a colour/size-scoped
 * rule (#437) counts only for the variants it covers; with no ratio it is split evenly (estimate).
 */
export async function computePlannedQtyFromConsumption(
  finishedGoodId: string,
  materialId: string,
  consumptionAmount: number,
  skuBreakdown?: PlanSkuBreakdown
): Promise<{
  plannedQty: number;
  remainder: number;
  actualConsumption: number;
  consumptionPerPiece: number;
  uomCode: string;
}> {
  await wajibBolehBaca(IZIN_BACA_WO);
  const plan = await generateMaterialPlan(finishedGoodId, new Decimal(1), {
    skuBreakdown,
    fallbackToEqualSplit: true,
  });
  const line = plan.find((m) => m.itemId === materialId);
  if (!line || line.plannedQty.isZero()) {
    throw new Error('Consumption rule not found for this finished good and material');
  }
  const consumptionPerPiece = line.plannedQty;
  const amount = new Decimal(consumptionAmount);
  const plannedQtyDecimal = amount.div(consumptionPerPiece).floor();
  const plannedQty = plannedQtyDecimal.toNumber();
  const actualConsumption = plannedQtyDecimal.mul(consumptionPerPiece).toNumber();
  const remainder = amount.minus(actualConsumption).toNumber();
  return {
    plannedQty,
    remainder,
    actualConsumption,
    consumptionPerPiece: consumptionPerPiece.toNumber(),
    uomCode: line.uomCode,
  };
}

/**
 * Get material plan for a finished good and planned qty (for WO create form). `blocked` carries
 * why a colour/size-scoped BOM cannot be planned (#437) — returned, not thrown, because a thrown
 * server-action message does not reach the browser in production.
 */
export async function getMaterialPlan(
  finishedGoodId: string,
  plannedQty: number,
  skuBreakdown?: PlanSkuBreakdown
) {
  await wajibBolehBaca(IZIN_BACA_WO);
  let plan;
  try {
    plan = await generateMaterialPlan(finishedGoodId, new Decimal(plannedQty), { skuBreakdown });
  } catch (err) {
    if (err instanceof MaterialPlanBlockedError) return { lines: [], blocked: err.message };
    throw err;
  }
  const lines = plan.map((m) => ({
    itemId: m.itemId,
    itemName: m.itemName,
    itemType: m.itemType,
    byColor: m.byColor?.map((c) => ({ colorId: c.colorId, colorName: c.colorName, plannedQty: c.plannedQty.toNumber() })),
    uomId: m.uomId,
    uomCode: m.uomCode,
    qtyRequired: m.qtyRequired.toNumber(),
    wastePercent: m.wastePercent.toNumber(),
    plannedQty: m.plannedQty.toNumber(),
    availableStock: m.availableStock.toNumber(),
    shortage: m.shortage.toNumber()
  }));
  return { lines, blocked: null };
}

/** List available fabric rolls for an item (for dropdown). */
export async function getAvailableFabricRolls(itemId: string) {
  await wajibBolehBaca(IZIN_BACA_WO);
  const rolls = await prisma.fabricRoll.findMany({
    where: {
      itemId,
      isClosed: false,
      remainingLength: { gt: 0 },
    },
    orderBy: { remainingLength: 'desc' },
    select: {
      id: true,
      rollCode: true,
      rollRef: true,
      remainingLength: true,
    },
  });
  return rolls.map((r) => ({
    rollId: r.id,
    rollCode: r.rollCode,
    rollRef: r.rollRef,
    remainingLength: Number(r.remainingLength),
  }));
}

// --- Roll allocation best-fit (two-phase) ---
// Phase 2 solver: lib/production/best-fit-rolls.ts (#577 — node budget + greedy seed).

/**
 * Phase 1: Filter roll candidates in the database. Returns a small pool (typically ≤ 50 rolls) for branch-and-bound.
 */
async function filterRollCandidates(
  itemId: string,
  requiredQty: number,
  excludeRollCodes: string[] = []
): Promise<{ candidates: RollCandidate[]; bestSingle: RollCandidate | null }> {
  const baseWhere = {
    itemId,
    isClosed: false,
    remainingLength: { gt: 0 },
    ...(excludeRollCodes.length > 0 ? { rollCode: { notIn: excludeRollCodes } } : {}),
  };
  const selectFields = { id: true, rollCode: true, rollRef: true, remainingLength: true };

  // Pass 1: Single-roll shortcut — smallest roll that can cover the requirement alone
  const bestSingleRow = await prisma.fabricRoll.findFirst({
    where: { ...baseWhere, remainingLength: { gte: requiredQty } },
    orderBy: { remainingLength: 'asc' },
    select: selectFields,
  });
  const bestSingle = bestSingleRow
    ? { ...bestSingleRow, remainingLength: Number(bestSingleRow.remainingLength) }
    : null;
  const wasteCeiling = bestSingle ? bestSingle.remainingLength - requiredQty : Infinity;

  // Pass 2: Greedy K — largest rolls below target to estimate how many rolls are needed
  const topRolls = await prisma.fabricRoll.findMany({
    where: { ...baseWhere, remainingLength: { lt: requiredQty } },
    orderBy: { remainingLength: 'desc' },
    take: 100,
    select: selectFields,
  });

  let sum = 0;
  let K = 0;
  for (const r of topRolls) {
    sum += Number(r.remainingLength);
    K++;
    if (sum >= requiredQty) break;
  }

  const bulkCount = Math.min(K * 3, 40);
  const bulk = topRolls.slice(0, bulkCount);
  const bulkIds = new Set(bulk.map((r) => r.id));

  let gapFillers: typeof topRolls = [];
  if (wasteCeiling < Infinity && wasteCeiling > 0) {
    gapFillers = await prisma.fabricRoll.findMany({
      where: {
        ...baseWhere,
        remainingLength: { lte: wasteCeiling },
        id: { notIn: Array.from(bulkIds) },
      },
      orderBy: { remainingLength: 'desc' },
      take: 10,
      select: selectFields,
    });
  }

  const seen = new Set<string>();
  const candidates: RollCandidate[] = [];

  const addRoll = (r: { id: string; rollCode: string; rollRef: string; remainingLength: unknown }) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    candidates.push({
      id: r.id,
      rollCode: r.rollCode,
      rollRef: r.rollRef,
      remainingLength: Number(r.remainingLength),
    });
  };

  if (bestSingle) addRoll(bestSingle);
  for (const r of bulk) addRoll(r);
  for (const r of gapFillers) addRoll(r);

  return { candidates, bestSingle };
}

/**
 * Suggest allocation using whole rolls only. Two-phase: DB filter to ~50 candidates, then
 * budgeted branch-and-bound for minimum waste (#577).
 * `excludeRollCodes`: rolls another colour section of the same WO already took (#410).
 */
export async function suggestFabricRollAllocation(
  itemId: string,
  requiredQty: number,
  excludeRollCodes: string[] = []
): Promise<RollAllocationResult> {
  await wajibBolehBaca(IZIN_BACA_WO);
  const { candidates, bestSingle } = await filterRollCandidates(itemId, requiredQty, excludeRollCodes);

  if (candidates.length === 0) {
    return {
      selected: [],
      totalAllocated: 0,
      waste: 0,
      unallocated: requiredQty,
    };
  }

  if (bestSingle && bestSingle.remainingLength === requiredQty) {
    return {
      selected: [
        {
          rollId: bestSingle.id,
          rollCode: bestSingle.rollCode,
          rollRef: bestSingle.rollRef,
          qty: bestSingle.remainingLength,
        },
      ],
      totalAllocated: requiredQty,
      waste: 0,
      unallocated: 0,
    };
  }

  return bestFitRollAllocation(candidates, requiredQty);
}

/** Get reconciliation data for a WO (serialized for client). */
export async function getReconciliation(woId: string) {
  await wajibBolehBaca(IZIN_BACA_WO);
  const { lines, summary } = await reconcileWorkOrder(woId);
  return {
    lines: lines.map((l) => ({
      itemId: l.itemId,
      itemName: l.itemName,
      itemSku: l.itemSku,
      uomCode: l.uomCode,
      plannedQty: l.plannedQty.toNumber(),
      issuedQty: l.issuedQty.toNumber(),
      returnedQty: l.returnedQty.toNumber(),
      actualUsed: l.actualUsed.toNumber(),
      theoreticalUsage: l.theoreticalUsage.toNumber(),
      variance: l.variance.toNumber(),
      variancePercent: l.variancePercent.toNumber(),
      varianceValue: l.varianceValue.toNumber(),
      issuedValue: l.issuedValue.toNumber(),
      usedValue: l.usedValue.toNumber(),
      status: l.status
    })),
    summary: {
      totalIssuedValue: summary.totalIssuedValue.toNumber(),
      totalUsedValue: summary.totalUsedValue.toNumber(),
      netVarianceValue: summary.netVarianceValue.toNumber()
    }
  };
}

/** Get material issues for CMT register (filter by vendor and/or date). */
export async function getMaterialIssuesForCMTRegister(
  filters?: {
    vendorId?: string;
    dateFrom?: Date;
    dateTo?: Date;
    issueType?: 'FABRIC' | 'ACCESSORIES';
  },
  opts?: { page: number; pageSize: number }
) {
  // Register nota CMT punya izinnya sendiri.
  await wajibBolehBaca([...IZIN_BACA_WO, PERMISSIONS.NOTA_REGISTER_VIEW]);
  const where: any = {};
  if (filters?.vendorId) {
    where.wo = { vendorId: filters.vendorId };
  }
  if (filters?.dateFrom || filters?.dateTo) {
    where.issuedAt = {};
    if (filters.dateFrom) where.issuedAt.gte = filters.dateFrom;
    if (filters.dateTo) where.issuedAt.lte = filters.dateTo;
  }
  if (filters?.issueType) {
    where.issueType = filters.issueType as 'FABRIC' | 'ACCESSORIES';
  }

  // Surat Jalan CMT: a delivery note to the CMT, so no material cost leaves the server.
  const mapIssue = (i: { id: string; docNumber: string; issueType: string; issuedAt: Date; wo?: { docNumber?: string; vendor?: { name?: string; code?: string } } }) => {
    const wo = i.wo;
    return {
      id: i.id,
      docNumber: i.docNumber,
      issueType: i.issueType,
      issuedAt: i.issuedAt,
      woId: (i as { woId?: string }).woId ?? '',
      woDocNumber: wo?.docNumber ?? '',
      vendorName: wo?.vendor?.name ?? wo?.vendor?.code ?? '',
    };
  };

  if (opts?.page != null && opts?.pageSize != null && opts.pageSize > 0) {
    const [issues, totalCount] = await Promise.all([
      prisma.materialIssue.findMany({
        where,
        skip: (opts.page - 1) * opts.pageSize,
        take: opts.pageSize,
        include: {
          wo: {
            select: {
              docNumber: true,
              vendorId: true,
              vendor: { select: { name: true, code: true } },
            },
          },
        },
        orderBy: { issuedAt: 'desc' },
      }),
      prisma.materialIssue.count({ where }),
    ]);
    return { items: issues.map((i) => mapIssue(i as any)), totalCount };
  }

  const issues = await prisma.materialIssue.findMany({
    where,
    include: {
      wo: {
        select: {
          docNumber: true,
          vendorId: true,
          vendor: { select: { name: true, code: true } },
        },
      },
    },
    orderBy: { issuedAt: 'desc' },
    take: 500,
  });
  return issues.map((i) => mapIssue(i as any));
}

type MaterialIssuePrintItemLine = { itemId: string; qty: number; uomId: string };

function parseMaterialIssueItems(rawItems: unknown): MaterialIssuePrintItemLine[] {
  let parsed: unknown = rawItems;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = null;
    }
  }
  const isLine = (i: unknown): i is MaterialIssuePrintItemLine =>
    i != null && typeof i === "object" && typeof (i as { itemId?: unknown }).itemId === "string";
  if (Array.isArray(parsed)) return parsed.filter(isLine);
  if (parsed && typeof parsed === "object") return (Object.values(parsed) as unknown[]).filter(isLine);
  return [];
}

async function mapMaterialIssuesForPrint(
  issues: Array<{
    id: string;
    docNumber: string;
    issueType: string;
    issuedAt: Date;
    items: unknown;
    wo: { docNumber: string; vendor: { name: string | null; code: string | null } | null };
  }>
) {
  const allLines = issues.map((issue) => ({ issue, items: parseMaterialIssueItems(issue.items) }));
  const itemIds = [...new Set(allLines.flatMap(({ items }) => items.map((i) => i.itemId).filter(Boolean)))];
  const uomIds = [...new Set(allLines.flatMap(({ items }) => items.map((i) => i.uomId).filter(Boolean)))];
  const [itemRows, uomRows] = await Promise.all([
    itemIds.length ? prisma.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, nameId: true, sku: true } }) : [],
    uomIds.length ? prisma.uOM.findMany({ where: { id: { in: uomIds } }, select: { id: true, code: true } }) : [],
  ]);
  const itemMap = new Map(itemRows.map((i) => [i.id, i]));
  const uomMap = new Map(uomRows.map((u) => [u.id, u]));
  return allLines.map(({ issue, items }) => ({
    id: issue.id,
    docNumber: issue.docNumber,
    issueType: issue.issueType,
    issuedAt: issue.issuedAt,
    woDocNumber: issue.wo.docNumber,
    vendorName: issue.wo.vendor?.name ?? issue.wo.vendor?.code ?? "",
    lines: items.map((line) => ({
      itemName: itemMap.get(line.itemId)?.nameId ?? itemMap.get(line.itemId)?.sku ?? line.itemId,
      itemSku: itemMap.get(line.itemId)?.sku ?? "",
      qty: Number(line.qty ?? 0),
      uomCode: line.uomId ? uomMap.get(line.uomId)?.code ?? "" : "",
    })),
  }));
}

/** Get a single material issue for print (Surat Jalan CMT): quantities only, no cost. */
export async function getMaterialIssueForPrint(issueId: string) {
  await wajibBolehBaca([...IZIN_BACA_WO, PERMISSIONS.NOTA_REGISTER_VIEW]);
  const issue = await prisma.materialIssue.findUnique({
    where: { id: issueId },
    include: {
      wo: {
        select: {
          docNumber: true,
          vendor: { select: { name: true, code: true } },
        },
      },
    },
  });
  if (!issue) return null;
  const [mapped] = await mapMaterialIssuesForPrint([issue]);
  const { id: _id, ...rest } = mapped;
  return rest;
}

/**
 * Several material issues for one combined Surat Jalan. All ids must belong to the same WO.
 * Returns payloads in the order requested (caller merges / reorders for print).
 */
export async function getMaterialIssuesForPrint(issueIds: string[]) {
  await wajibBolehBaca([...IZIN_BACA_WO, PERMISSIONS.NOTA_REGISTER_VIEW]);
  const ids = [...new Set(issueIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return [];

  const issues = await prisma.materialIssue.findMany({
    where: { id: { in: ids } },
    include: {
      wo: {
        select: {
          docNumber: true,
          vendor: { select: { name: true, code: true } },
        },
      },
    },
  });
  if (issues.length !== ids.length) return null;
  const woIds = new Set(issues.map((i) => i.woId));
  if (woIds.size !== 1) return null;

  const mapped = await mapMaterialIssuesForPrint(issues);
  const byId = new Map(mapped.map((m) => [m.id, m]));
  return ids.map((id) => {
    const row = byId.get(id)!;
    const { id: _id, ...rest } = row;
    return rest;
  });
}

// Get production statistics
export async function getProductionStats() {
  await wajibBolehBaca(IZIN_BACA_WO);
  const [
    totalWOs,
    draftWOs,
    inProductionWOs,
    completedWOs,
    totalIssues,
    totalReceipts
  ] = await Promise.all([
    prisma.workOrder.count(),
    prisma.workOrder.count({ where: { status: 'DRAFT' } }),
    prisma.workOrder.count({ where: { status: 'IN_PRODUCTION' } }),
    prisma.workOrder.count({ where: { status: 'COMPLETED' } }),
    prisma.materialIssue.count(),
    prisma.fGReceipt.count()
  ]);
  
  return {
    totalWOs,
    draftWOs,
    inProductionWOs,
    completedWOs,
    totalIssues,
    totalReceipts
  };
}
