import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, seededId } from "@elorae/db";
import { SUMBER_KEMBALI_BAHAN } from "./kembali-bahan";

/**
 * DB specs for WO stage / accessory custody writers (CUSTODY mode).
 * Gated off prod; cannot run here (no .env / :3308). Auth + revalidate mocked.
 */

const sesi = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: sesi.id, permissions: ["*", "work_orders:manage", "cmt_material_claims:decide"] },
  })),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/notifications/events", () => ({
  notifyWOStatusUpdated: async () => {},
}));
vi.mock("@/lib/notifications/actor-name", () => ({ getActorName: async () => "Uji" }));

const { confirmWorkOrderStageEvent, tutupCustodyWo, bukaLagiCustodyWo } = await import(
  "@/app/actions/wo-stage-custody"
);
const { cancelWorkOrder } = await import("@/app/actions/production");
const { kembalikanBahanWo } = await import("./kembali-bahan-writer");

const url = process.env.DATABASE_URL ?? "";
const isProd = url.includes(":3307") || url.includes("api.elorae.cloud");
const d = isProd ? describe.skip : describe;

d("WO stage custody writers (test bed only)", () => {
  let tag = "";
  const ids = {
    user: "",
    supplierType: "",
    supplier: "",
    supplierB: "",
    uom: "",
    fg: "",
    acc: "",
    wo: "",
    step1: "",
    step2: "",
    issue: "",
    issueB: "",
  };

  beforeEach(async () => {
    tag = `CU${Math.floor(Math.random() * 10_000_000)}`;
    ids.user = (await prisma.user.create({ data: { email: `${tag}@test.local`, name: "Test Custody" } })).id;
    sesi.id = ids.user;
    ids.supplierType = (await prisma.supplierType.create({ data: { code: `ST-${tag}`, name: "Test Type" } })).id;
    ids.supplier = (
      await prisma.supplier.create({ data: { code: `SUPA-${tag}`, name: "CMT A", typeId: ids.supplierType } })
    ).id;
    ids.supplierB = (
      await prisma.supplier.create({ data: { code: `SUPB-${tag}`, name: "CMT B", typeId: ids.supplierType } })
    ).id;
    ids.uom = (await prisma.uOM.create({ data: { code: `U-${tag}`, nameId: "pcs", nameEn: "pcs" } })).id;
    ids.fg = (
      await prisma.item.create({
        data: { sku: `${tag}-FG`, nameId: `FG ${tag}`, nameEn: "FG", type: "FINISHED_GOOD", uomId: ids.uom, isActive: true },
      })
    ).id;
    ids.acc = (
      await prisma.item.create({
        data: { sku: `${tag}-ACC`, nameId: `ACC ${tag}`, nameEn: "ACC", type: "ACCESSORIES", uomId: ids.uom, isActive: true },
      })
    ).id;
  });

  afterEach(async () => {
    if (ids.wo) {
      await prisma.stockAdjustment.deleteMany({ where: { externalRef: seededId(ids.wo), source: SUMBER_KEMBALI_BAHAN } });
      await prisma.cmtMaterialClaimWaiver.deleteMany({ where: { woId: seededId(ids.wo) } });
      const claims = await prisma.cmtMaterialClaim.findMany({ where: { woId: seededId(ids.wo) }, select: { id: true } });
      if (claims.length > 0) {
        await prisma.cmtMaterialClaimLine.deleteMany({ where: { claimId: { in: claims.map((c) => seededId(c.id)) } } });
        await prisma.cmtMaterialClaim.deleteMany({ where: { id: { in: claims.map((c) => seededId(c.id)) } } });
      }
      await prisma.workOrderStageEvent.deleteMany({ where: { woId: seededId(ids.wo) } });
      await prisma.materialIssue.deleteMany({ where: { woId: seededId(ids.wo) } });
      await prisma.fGReceipt.deleteMany({ where: { woId: seededId(ids.wo) } });
      await prisma.workOrderStep.deleteMany({ where: { woId: seededId(ids.wo) } });
      await prisma.auditLog.deleteMany({ where: { entityType: "WorkOrder", entityId: seededId(ids.wo) } });
      await prisma.workOrder.deleteMany({ where: { id: seededId(ids.wo) } });
    }
    if (ids.acc) {
      await prisma.stockLedgerEntry.deleteMany({ where: { itemId: seededId(ids.acc) } });
      await prisma.inventoryValue.deleteMany({ where: { itemId: seededId(ids.acc) } });
    }
    const items = [ids.fg, ids.acc].filter(Boolean);
    if (items.length > 0) await prisma.item.deleteMany({ where: { id: { in: items.map(seededId) } } });
    if (ids.uom) await prisma.uOM.deleteMany({ where: { id: seededId(ids.uom) } });
    const suppliers = [ids.supplier, ids.supplierB].filter(Boolean);
    if (suppliers.length > 0) await prisma.supplier.deleteMany({ where: { id: { in: suppliers.map(seededId) } } });
    if (ids.supplierType) await prisma.supplierType.deleteMany({ where: { id: seededId(ids.supplierType) } });
    if (ids.user) {
      await prisma.auditLog.deleteMany({ where: { userId: seededId(ids.user) } });
      await prisma.user.deleteMany({ where: { id: seededId(ids.user) } });
    }
    sesi.id = "";
    Object.keys(ids).forEach((k) => (ids[k as keyof typeof ids] = ""));
  });

  async function buatWoDuaLangkah(opts?: {
    status?: "ISSUED" | "PARTIAL" | "IN_PRODUCTION";
    plannedQty?: number;
    actualQty?: number;
  }) {
    const plannedQty = opts?.plannedQty ?? 100;
    const wo = await prisma.workOrder.create({
      data: {
        docNumber: `WO-${tag}`,
        vendorId: ids.supplier,
        finishedGoodId: ids.fg,
        plannedQty,
        actualQty: opts?.actualQty ?? 0,
        status: opts?.status ?? "IN_PRODUCTION",
        custodyMode: "CUSTODY",
        issuedAt: new Date(),
        consumptionPlan: [
          {
            itemId: ids.acc,
            itemType: "ACCESSORIES",
            qtyRequired: 1,
            wastePercent: 0,
            unlockAfterStepId: null,
            consumedByStepId: null,
          },
        ],
        createdById: ids.user,
        steps: {
          create: [
            { sequence: 1, stepName: "Potong", supplierId: ids.supplier, servicePrice: 1_000 },
            { sequence: 2, stepName: "Jahit", supplierId: ids.supplierB, servicePrice: 2_000 },
          ],
        },
      },
      select: { id: true },
    });
    ids.wo = wo.id;
    const steps = await prisma.workOrderStep.findMany({ where: { woId: ids.wo }, orderBy: { sequence: "asc" } });
    ids.step1 = steps[0]!.id;
    ids.step2 = steps[1]!.id;
    return wo.id;
  }

  async function isuAksesori(supplierId: string, qty: number, acknowledged: boolean, suffix: string) {
    return prisma.materialIssue.create({
      data: {
        docNumber: `ISS-${tag}-${suffix}`,
        woId: ids.wo,
        issueType: "ACCESSORIES",
        supplierId,
        items: [{ itemId: ids.acc, qty, avgCostAtIssue: 1_000 }],
        totalCost: qty * 1_000,
        issuedById: ids.user,
        acknowledged,
        ackAt: acknowledged ? new Date() : null,
      },
      select: { id: true },
    });
  }

  it("stage event max rule refuses OK beyond the prior step through the action", async () => {
    await buatWoDuaLangkah();
    const ok1 = await confirmWorkOrderStageEvent({
      woId: ids.wo,
      stepId: ids.step1,
      supplierId: ids.supplier,
      kind: "HANDOFF",
      disposition: "OK",
      qtyConfirmed: 10,
      countedByParty: "NEXT_VENDOR",
      idempotencyKey: `${tag}-s1`,
    });
    expect(ok1).toEqual({ ok: true, id: expect.any(String) });

    const terlalu = await confirmWorkOrderStageEvent({
      woId: ids.wo,
      stepId: ids.step2,
      supplierId: ids.supplierB,
      kind: "HANDOFF",
      disposition: "OK",
      qtyConfirmed: 11,
      countedByParty: "NEXT_VENDOR",
      idempotencyKey: `${tag}-s2-over`,
    });
    expect(terlalu).toEqual({ ok: false, code: "PRIOR_STEP_SHORT" });
    expect(await prisma.workOrderStageEvent.count({ where: { woId: ids.wo } })).toBe(1);
  });

  it("FG at target with accessories out stays PARTIAL; Tutup completes it", async () => {
    await buatWoDuaLangkah({ status: "PARTIAL", plannedQty: 50, actualQty: 50 });
    await prisma.fGReceipt.create({
      data: {
        docNumber: `RCPT-${tag}`,
        woId: ids.wo,
        receiptType: "GENERIC",
        qtyReceived: 50,
        qtyAccepted: 50,
        materialCost: 0,
        serviceCost: 0,
        additionalCost: 0,
        totalCostValue: 0,
        receivedById: ids.user,
      },
    });
    // No residual: issued qty matches allowed (consume at FG = qtyReceived × 1).
    ids.issue = (await isuAksesori(ids.supplier, 50, true, "A")).id;

    const sebelum = await prisma.workOrder.findUniqueOrThrow({ where: { id: ids.wo } });
    expect(sebelum.status).toBe("PARTIAL");
    expect(sebelum.custodyClosedAt).toBeNull();

    const tutup = await tutupCustodyWo(ids.wo, { postClaims: false });
    expect(tutup).toEqual({ ok: true, claimIds: [] });

    const sesudah = await prisma.workOrder.findUniqueOrThrow({ where: { id: ids.wo } });
    expect(sesudah.status).toBe("COMPLETED");
    expect(sesudah.custodyClosedAt).not.toBeNull();
  });

  it("reopen cancels unapplied claims and is refused once one is applied; new claim number is unique", async () => {
    await buatWoDuaLangkah({ status: "PARTIAL", plannedQty: 10, actualQty: 10 });
    await prisma.fGReceipt.create({
      data: {
        docNumber: `RCPT-${tag}`,
        woId: ids.wo,
        receiptType: "GENERIC",
        qtyReceived: 10,
        qtyAccepted: 10,
        materialCost: 0,
        serviceCost: 0,
        additionalCost: 0,
        totalCostValue: 0,
        receivedById: ids.user,
      },
    });
    // Residual 5 → Tutup with claims creates one NDB.
    ids.issue = (await isuAksesori(ids.supplier, 15, true, "A")).id;
    const tutup = await tutupCustodyWo(ids.wo, { postClaims: true });
    expect(tutup.ok).toBe(true);
    if (!tutup.ok) return;
    expect(tutup.claimIds).toHaveLength(1);
    const claimId = tutup.claimIds[0]!;
    const doc1 = (await prisma.cmtMaterialClaim.findUniqueOrThrow({ where: { id: claimId } })).docNumber;

    const buka = await bukaLagiCustodyWo({ woId: ids.wo, reason: "koreksi sisa" });
    expect(buka).toEqual({ ok: true });
    expect((await prisma.cmtMaterialClaim.findUniqueOrThrow({ where: { id: claimId } })).status).toBe("DIBATALKAN");
    expect((await prisma.workOrder.findUniqueOrThrow({ where: { id: ids.wo } })).custodyClosedAt).toBeNull();

    const tutup2 = await tutupCustodyWo(ids.wo, { postClaims: true });
    expect(tutup2.ok).toBe(true);
    if (!tutup2.ok) return;
    const claim2 = await prisma.cmtMaterialClaim.findUniqueOrThrow({ where: { id: tutup2.claimIds[0]! } });
    expect(claim2.docNumber).not.toBe(doc1);
    expect(claim2.status).toBe("DISETUJUI");

    await prisma.cmtMaterialClaim.update({
      where: { id: claim2.id },
      data: { appliedAmount: 1_000, openAmount: Number(claim2.openAmount) - 1_000, status: "SEBAGIAN" },
    });
    const ditolak = await bukaLagiCustodyWo({ woId: ids.wo, reason: "sudah dipotong" });
    expect(ditolak).toEqual({ ok: false, code: "NOTA_DEBET_SUDAH_DIPOTONG" });
  });

  it("cancels a CUSTODY WO that never issued accessories", async () => {
    await buatWoDuaLangkah({ status: "IN_PRODUCTION" });
    const hasil = await cancelWorkOrder(ids.wo, ids.user, "batal uji tanpa aksesori");
    expect(hasil).toMatchObject({ ok: true });
    expect((await prisma.workOrder.findUniqueOrThrow({ where: { id: ids.wo } })).status).toBe("CANCELLED");
  });

  it("refuses cancel while accessories are still out and custody is open", async () => {
    await buatWoDuaLangkah({ status: "IN_PRODUCTION" });
    ids.issue = (await isuAksesori(ids.supplier, 5, true, "A")).id;
    const hasil = await cancelWorkOrder(ids.wo, ids.user, "masih ada aksesori");
    expect(hasil).toEqual({ ok: false, code: "WO_CUSTODY_BELUM_TUTUP" });
  });

  it("return is booked to the chosen supplier and limited to what that supplier holds", async () => {
    await buatWoDuaLangkah({ status: "IN_PRODUCTION" });
    ids.issue = (await isuAksesori(ids.supplier, 10, true, "A")).id;
    ids.issueB = (await isuAksesori(ids.supplierB, 4, true, "B")).id;

    const terlalu = await kembalikanBahanWo({
      woId: ids.wo,
      userId: ids.user,
      kunci: `${tag}-over`,
      supplierId: ids.supplier,
      baris: [{ itemId: ids.acc, qty: 11 }],
    });
    expect(terlalu).toMatchObject({ ok: false, code: "MELEBIHI_SISA_PEMASOK" });

    const ok = await kembalikanBahanWo({
      woId: ids.wo,
      userId: ids.user,
      kunci: `${tag}-ok`,
      supplierId: ids.supplier,
      baris: [{ itemId: ids.acc, qty: 3 }],
    });
    expect(ok.ok).toBe(true);

    const adj = await prisma.stockAdjustment.findMany({
      where: { externalRef: ids.wo, source: SUMBER_KEMBALI_BAHAN },
      select: { supplierId: true, qtyChange: true, itemId: true },
    });
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ supplierId: ids.supplier, itemId: ids.acc });
    expect(Number(adj[0]!.qtyChange)).toBe(3);
  });
});
