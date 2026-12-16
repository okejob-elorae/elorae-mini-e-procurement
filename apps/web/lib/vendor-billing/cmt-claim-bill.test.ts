import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { prisma, seededId } from "@elorae/db";
import { createVendorBill, voidVendorBill, VendorBillError } from "./bill-writer";
import { daftarHutangJasa } from "@/lib/production/hutang-jasa-queries";
import { snapshotMappings, restoreMappings, type MappingSnapshot } from "../finance/journals/mapping-test-fixture";

/**
 * DB specs for accessory debit notes on vendor bills (Dr AP / Cr CMT_MATERIAL_CLAIM).
 * Gated off prod; cannot run here (no .env / :3308). Seeded and cleaned like bill-writer.test.ts.
 */

const url = process.env.DATABASE_URL ?? "";
const isProd = url.includes(":3307") || url.includes("api.elorae.cloud");
const d = isProd ? describe.skip : describe;

d("CMT claim on vendor bill (test bed only)", () => {
  let tag = "";
  const ids = {
    user: "",
    supplierType: "",
    supplier: "",
    uom: "",
    fg: "",
    acc: "",
    wo: "",
    step: "",
    receipt: "",
    service: "",
    ap: "",
    claimAcc: "",
    claim: "",
  };
  let mappingSnapshot: MappingSnapshot;

  beforeEach(async () => {
    tag = `CL${Math.floor(Math.random() * 10_000_000)}`;
    mappingSnapshot = await snapshotMappings(["PRODUCTION_SERVICE_COST", "AP", "CMT_MATERIAL_CLAIM"]);
    ids.user = (await prisma.user.create({ data: { email: `${tag}@test.local`, name: "Test Claim" } })).id;
    ids.supplierType = (await prisma.supplierType.create({ data: { code: `ST-${tag}`, name: "Test Type" } })).id;
    ids.supplier = (
      await prisma.supplier.create({ data: { code: `SUP-${tag}`, name: "Test CMT", typeId: ids.supplierType, paymentTermsDays: 14 } })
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

    ids.wo = (
      await prisma.workOrder.create({
        data: {
          docNumber: `WO-${tag}`,
          vendorId: ids.supplier,
          finishedGoodId: ids.fg,
          plannedQty: 100,
          actualQty: 80,
          status: "PARTIAL",
          custodyMode: "CUSTODY",
          consumptionPlan: [],
          createdById: ids.user,
          steps: { create: { sequence: 1, stepName: "Jahit", supplierId: ids.supplier, servicePrice: 12_000, qty: 80 } },
        },
        select: { id: true },
      })
    ).id;
    ids.step = (await prisma.workOrderStep.findFirstOrThrow({ where: { woId: ids.wo } })).id;
    ids.receipt = (
      await prisma.fGReceipt.create({
        data: {
          docNumber: `RCPT-${tag}`,
          woId: ids.wo,
          receiptType: "GENERIC",
          qtyReceived: 80,
          qtyAccepted: 80,
          materialCost: 0,
          serviceCost: 960_000,
          additionalCost: 0,
          totalCostValue: 960_000,
          receivedById: ids.user,
        },
        select: { id: true },
      })
    ).id;

    ids.service = (
      await prisma.chartAccount.create({ data: { code: `9${tag}1`, name: "Biaya Jasa (test)", type: "HPP", depth: 1, isActive: true } })
    ).id;
    ids.ap = (
      await prisma.chartAccount.create({ data: { code: `9${tag}2`, name: "Hutang (test)", type: "LIABILITAS", depth: 1, isActive: true } })
    ).id;
    ids.claimAcc = (
      await prisma.chartAccount.create({
        data: { code: `9${tag}3`, name: "Klaim bahan CMT (test)", type: "LIABILITAS", depth: 1, isActive: true },
      })
    ).id;
    for (const [role, chartAccountId] of [
      ["PRODUCTION_SERVICE_COST", ids.service],
      ["AP", ids.ap],
      ["CMT_MATERIAL_CLAIM", ids.claimAcc],
    ] as const) {
      await prisma.journalAccountMapping.upsert({ where: { role }, create: { role, chartAccountId }, update: { chartAccountId } });
    }

    ids.claim = (
      await prisma.cmtMaterialClaim.create({
        data: {
          docNumber: `NDB-${tag}`,
          woId: ids.wo,
          supplierId: ids.supplier,
          status: "DISETUJUI",
          totalAmount: 80_000,
          openAmount: 80_000,
          appliedAmount: 0,
          finalizedById: ids.user,
          lines: { create: [{ itemId: ids.acc, qty: 8, unitCost: 10_000, amount: 80_000 }] },
        },
        select: { id: true },
      })
    ).id;
  });

  afterEach(async () => {
    if (ids.user) {
      const journals = await prisma.journal.findMany({ where: { postedById: seededId(ids.user) }, select: { id: true } });
      if (journals.length > 0) {
        await prisma.journalLine.deleteMany({ where: { journalId: { in: journals.map((j) => seededId(j.id)) } } });
        await prisma.journal.deleteMany({ where: { id: { in: journals.map((j) => seededId(j.id)) } } });
      }
    }
    await restoreMappings(mappingSnapshot);
    if (ids.supplier) {
      await prisma.vendorBillLine.deleteMany({ where: { bill: { supplierId: seededId(ids.supplier) } } });
      await prisma.vendorBill.deleteMany({ where: { supplierId: seededId(ids.supplier) } });
    }
    if (ids.claim) {
      await prisma.cmtMaterialClaimLine.deleteMany({ where: { claimId: seededId(ids.claim) } });
      await prisma.cmtMaterialClaim.deleteMany({ where: { id: seededId(ids.claim) } });
    }
    if (ids.wo) {
      await prisma.fGReceipt.deleteMany({ where: { woId: seededId(ids.wo) } });
      await prisma.workOrderStep.deleteMany({ where: { woId: seededId(ids.wo) } });
      await prisma.workOrder.deleteMany({ where: { id: seededId(ids.wo) } });
    }
    const accounts = [ids.service, ids.ap, ids.claimAcc].filter(Boolean);
    if (accounts.length > 0) await prisma.chartAccount.deleteMany({ where: { id: { in: accounts.map(seededId) } } });
    const items = [ids.fg, ids.acc].filter(Boolean);
    if (items.length > 0) await prisma.item.deleteMany({ where: { id: { in: items.map(seededId) } } });
    if (ids.uom) await prisma.uOM.deleteMany({ where: { id: seededId(ids.uom) } });
    if (ids.supplier) await prisma.supplier.deleteMany({ where: { id: seededId(ids.supplier) } });
    if (ids.supplierType) await prisma.supplierType.deleteMany({ where: { id: seededId(ids.supplierType) } });
    if (ids.user) {
      await prisma.auditLog.deleteMany({ where: { userId: seededId(ids.user) } });
      await prisma.user.deleteMany({ where: { id: seededId(ids.user) } });
    }
    Object.keys(ids).forEach((k) => (ids[k as keyof typeof ids] = ""));
  });

  const base = () => ({
    supplierId: ids.supplier,
    vendorInvoiceNo: `INV-${tag}`,
    billDate: new Date("2026-12-01"),
  });

  const journalOf = (billId: string, sourceType: string) =>
    prisma.journal.findUnique({
      where: { sourceType_sourceId: { sourceType, sourceId: billId } },
      include: { lines: true },
    });

  it("applies a claim: Dr AP / Cr CMT_MATERIAL_CLAIM and lowers the step payable by the same amount", async () => {
    const before = await daftarHutangJasa({ supplierId: ids.supplier });
    const stepBefore = before.find((p) => p.supplierId === ids.supplier)?.langkah.find((l) => l.stepId === ids.step);
    expect(stepBefore).toBeTruthy();
    const sisaSebelum = stepBefore!.sisa;

    const bill = await createVendorBill(
      {
        ...base(),
        lines: [
          { type: "WO_STEP", sourceId: ids.step, qty: 80, price: 12_000 },
          { type: "CMT_MATERIAL_CLAIM", claimId: ids.claim, amount: 80_000 },
        ],
      },
      ids.user
    );

    const saved = await prisma.vendorBill.findUniqueOrThrow({ where: { id: bill.id }, include: { lines: true } });
    expect(Number(saved.total)).toBe(80 * 12_000 - 80_000);
    expect(saved.lines.some((l) => l.type === "CMT_MATERIAL_CLAIM" && Number(l.amount) === -80_000)).toBe(true);

    const j = await journalOf(bill.id, "VENDOR_BILL_CMT_CLAIM");
    expect(j).toBeTruthy();
    const byAcc = new Map(j!.lines.map((l) => [l.chartAccountId, { debit: Number(l.debit), credit: Number(l.credit) }]));
    expect(byAcc.get(ids.ap)).toEqual({ debit: 80_000, credit: 0 });
    expect(byAcc.get(ids.claimAcc)).toEqual({ debit: 0, credit: 80_000 });

    const claim = await prisma.cmtMaterialClaim.findUniqueOrThrow({ where: { id: ids.claim } });
    expect(Number(claim.openAmount)).toBe(0);
    expect(Number(claim.appliedAmount)).toBe(80_000);
    expect(claim.status).toBe("LUNAS");

    const after = await daftarHutangJasa({ supplierId: ids.supplier });
    const stepAfter = after.find((p) => p.supplierId === ids.supplier)?.langkah.find((l) => l.stepId === ids.step);
    expect(stepAfter?.potongan).toBe(80_000);
    expect(stepAfter!.sisa).toBeCloseTo(sisaSebelum - 80_000, 2);
  });

  it("refuses when CMT_MATERIAL_CLAIM is unmapped and writes nothing", async () => {
    await prisma.journalAccountMapping.deleteMany({ where: { role: "CMT_MATERIAL_CLAIM" } });
    const openBefore = Number((await prisma.cmtMaterialClaim.findUniqueOrThrow({ where: { id: ids.claim } })).openAmount);
    const billsBefore = await prisma.vendorBill.count({ where: { supplierId: ids.supplier } });

    await expect(
      createVendorBill(
        {
          ...base(),
          lines: [
            { type: "WO_STEP", sourceId: ids.step, qty: 80, price: 12_000 },
            { type: "CMT_MATERIAL_CLAIM", claimId: ids.claim, amount: 80_000 },
          ],
        },
        ids.user
      )
    ).rejects.toThrow(/CMT_MATERIAL_CLAIM|Pemetaan Akun/);

    expect(await prisma.vendorBill.count({ where: { supplierId: ids.supplier } })).toBe(billsBefore);
    expect(Number((await prisma.cmtMaterialClaim.findUniqueOrThrow({ where: { id: ids.claim } })).openAmount)).toBe(openBefore);
  });

  it("refuses a deduction above the bill's WO step lines", async () => {
    await expect(
      createVendorBill(
        {
          ...base(),
          lines: [
            { type: "WO_STEP", sourceId: ids.step, qty: 1, price: 12_000 },
            { type: "CMT_MATERIAL_CLAIM", claimId: ids.claim, amount: 80_000 },
          ],
        },
        ids.user
      )
    ).rejects.toMatchObject({ code: "POTONGAN_MELEBIHI_TAGIHAN" } satisfies Partial<VendorBillError>);
  });

  it("void restores the claim openAmount and mirrors the claim journal", async () => {
    const bill = await createVendorBill(
      {
        ...base(),
        lines: [
          { type: "WO_STEP", sourceId: ids.step, qty: 80, price: 12_000 },
          { type: "CMT_MATERIAL_CLAIM", claimId: ids.claim, amount: 80_000 },
        ],
      },
      ids.user
    );
    await voidVendorBill(bill.id, "uji batal potongan", ids.user);

    const claim = await prisma.cmtMaterialClaim.findUniqueOrThrow({ where: { id: ids.claim } });
    expect(Number(claim.openAmount)).toBe(80_000);
    expect(Number(claim.appliedAmount)).toBe(0);
    expect(claim.status).toBe("DISETUJUI");

    const rev = await journalOf(bill.id, "VENDOR_BILL_CMT_CLAIM_REVERSAL");
    expect(rev).toBeTruthy();
    const byAcc = new Map(rev!.lines.map((l) => [l.chartAccountId, { debit: Number(l.debit), credit: Number(l.credit) }]));
    expect(byAcc.get(ids.ap)).toEqual({ debit: 0, credit: 80_000 });
    expect(byAcc.get(ids.claimAcc)).toEqual({ debit: 80_000, credit: 0 });
  });
});
