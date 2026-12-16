import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, seededId, seededIds } from "@elorae/db";
import type { PoImportPlannedOrder } from "./types";

const tarif = vi.hoisted(() => ({ persen: 11 }));
vi.mock("@/app/actions/settings/ppn", () => ({ getPpnRatePercent: async () => tarif.persen }));

const { createPurchaseOrderFromImport, PurchaseOrderDocNumberExistsError } = await import("./writer");
const { findSimilarPos } = await import("./lookups");

const url = process.env.DATABASE_URL ?? "";
const d = url.includes(":3307") || url.includes("api.elorae.cloud") ? describe.skip : describe;

d("createPurchaseOrderFromImport (test bed only)", () => {
  const token = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  let userId = "";
  let typeId = "";
  let supplierId = "";
  let uomId = "";
  let itemSimpleId = "";
  let itemVariantId = "";
  let poIds: string[] = [];

  beforeAll(async () => {
    userId = "";
    typeId = "";
    supplierId = "";
    uomId = "";
    itemSimpleId = "";
    itemVariantId = "";

    userId = (await prisma.user.create({ data: { email: `po-imp-${token}@uji.local` }, select: { id: true } })).id;
    typeId = (
      await prisma.supplierType.create({ data: { code: `TPI-${token}`, name: `Jenis Imp ${token}` }, select: { id: true } })
    ).id;
    supplierId = (
      await prisma.supplier.create({
        data: { code: `SUP-IMP-${token}`, name: "Pemasok Import Uji", typeId, status: "ACTIVE", paymentTermsDays: 14 },
        select: { id: true },
      })
    ).id;
    uomId = (
      await prisma.uOM.create({ data: { code: `I${token}`.slice(0, 10), nameId: "Uji", nameEn: "Test" }, select: { id: true } })
    ).id;
    itemSimpleId = (
      await prisma.item.create({
        data: { sku: `IMP-SMP-${token}`, nameId: "Kancing Uji", nameEn: "Test Button", type: "ACCESSORIES", uomId },
        select: { id: true },
      })
    ).id;
    itemVariantId = (
      await prisma.item.create({
        data: {
          sku: `IMP-VAR-${token}`,
          nameId: "Kain Uji",
          nameEn: "Test Fabric",
          type: "FABRIC",
          uomId,
          variants: [{ Warna: "Merah", sku: `IMP-VAR-${token}-MRH` }],
        },
        select: { id: true },
      })
    ).id;
  });

  beforeEach(() => {
    poIds = [];
    tarif.persen = 11;
  });

  afterEach(async () => {
    await prisma.pOStatusHistory.deleteMany({ where: { poId: { in: seededIds(poIds) } } });
    await prisma.pOItem.deleteMany({ where: { poId: { in: seededIds(poIds) } } });
    await prisma.purchaseOrder.deleteMany({ where: { id: { in: seededIds(poIds) } } });
  });

  afterAll(async () => {
    await prisma.item.deleteMany({ where: { id: { in: seededIds([itemSimpleId, itemVariantId]) } } });
    await prisma.uOM.deleteMany({ where: { id: seededId(uomId) } });
    await prisma.supplier.deleteMany({ where: { id: seededId(supplierId) } });
    await prisma.supplierType.deleteMany({ where: { id: seededId(typeId) } });
    await prisma.user.deleteMany({ where: { id: seededId(userId) } });
  });

  it("creates DRAFT POs with a typed or automatic number, PPN mode, supplier terms inheritance, and status history", async () => {
    const orders: PoImportPlannedOrder[] = [
          {
            docNumber: `PO/IMP/${token}-1`,
            poGroup: "PO-1",
            supplierId,
            supplierName: "Pemasok Import Uji",
            etaDate: "2026-12-20",
            paymentTermsDays: undefined, // should inherit supplier's 14 days
            paymentDueDate: null,
            notes: "Import batch 1",
            terms: "Net 14",
            ppnMode: "EXCLUSIVE",
            items: [
              {
                itemId: itemVariantId,
                variantSku: `IMP-VAR-${token}-MRH`,
                qty: 10,
                price: 100_000,
                ppnIncluded: false,
                uomId,
                notes: "Roll A",
              },
              {
                itemId: itemSimpleId,
                variantSku: undefined,
                qty: 20,
                price: 5_000,
                ppnIncluded: false,
                uomId,
                notes: undefined,
              },
            ],
          },
          {
            docNumber: "",
            poGroup: "PO-2",
            supplierId,
            supplierName: "Pemasok Import Uji",
            etaDate: null,
            paymentTermsDays: 30,
            paymentDueDate: null,
            notes: undefined,
            terms: undefined,
            ppnMode: "INCLUSIVE",
            items: [
              {
                itemId: itemSimpleId,
                variantSku: undefined,
                qty: 5,
                price: 10_000,
                ppnIncluded: true,
                uomId,
                notes: undefined,
              },
            ],
          },
    ];
    const created = [];
    for (const order of orders) created.push(await createPurchaseOrderFromImport(order, userId));

    poIds.push(...created.map((c) => c.id));
    expect(created).toHaveLength(2);
    expect(created[0].docNumber).toBe(`PO/IMP/${token}-1`);
    expect(created[1].docNumber).toMatch(/^PO\/\d{4}\/\d+$/);
    // EXCLUSIVE both lines: 10*100k + 20*5k = 1,100,000; tax 11% = 121,000 → 1,221,000
    expect(created[0].grandTotal).toBe(1_221_000);
    expect(created[1].grandTotal).toBe(50_000);

    const dbPo1 = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: seededId(created[0].id) },
      include: { items: true, statusHistory: true },
    });
    expect(dbPo1.status).toBe("DRAFT");
    expect(dbPo1.ppnMode).toBe("EXCLUSIVE");
    expect(dbPo1.paymentTermsDays).toBe(14);
    expect(dbPo1.items).toHaveLength(2);
    expect(dbPo1.statusHistory).toHaveLength(1);
    expect(dbPo1.statusHistory[0].status).toBe("DRAFT");

    const dbPo2 = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: seededId(created[1].id) },
      select: { paymentTermsDays: true, status: true },
    });
    expect(dbPo2.paymentTermsDays).toBe(30);
    expect(dbPo2.status).toBe("DRAFT");
  });

  const simpleOrder = (over: Partial<PoImportPlannedOrder> = {}): PoImportPlannedOrder => ({
    docNumber: "",
    poGroup: "PO-1",
    supplierId,
    supplierName: "Pemasok Import Uji",
    etaDate: null,
    paymentTermsDays: undefined,
    paymentDueDate: null,
    notes: undefined,
    terms: undefined,
    ppnMode: "INCLUSIVE",
    items: [
      { itemId: itemSimpleId, variantSku: undefined, qty: 5, price: 10_000, ppnIncluded: true, uomId, notes: undefined },
    ],
    ...over,
  });

  it("refuses a typed number that is already used, whatever its case", async () => {
    const docNumber = `PO/IMP/${token}-A`;
    poIds.push((await createPurchaseOrderFromImport(simpleOrder({ docNumber }), userId)).id);
    await expect(
      createPurchaseOrderFromImport(simpleOrder({ docNumber: docNumber.toLowerCase() }), userId),
    ).rejects.toBeInstanceOf(PurchaseOrderDocNumberExistsError);
  });

  it("creates one PO when two requests race for the same typed number", async () => {
    const order = simpleOrder({ docNumber: `PO/IMP/${token}-R` });
    const results = await Promise.allSettled([
      createPurchaseOrderFromImport(order, userId),
      createPurchaseOrderFromImport(order, userId),
    ]);
    const ok = results.filter((x) => x.status === "fulfilled");
    poIds.push(...ok.map((x) => x.value.id));
    expect(ok).toHaveLength(1);
    expect(results.find((x) => x.status === "rejected")?.reason).toBeInstanceOf(PurchaseOrderDocNumberExistsError);
  });

  it("skips a typed number when the automatic counter reaches it", async () => {
    const first = await createPurchaseOrderFromImport(simpleOrder(), userId);
    poIds.push(first.id);
    const [, prefix, n] = /^(.*\/)(\d+)$/.exec(first.docNumber)!;
    const next = `${prefix}${String(Number(n) + 1).padStart(n.length, "0")}`;
    poIds.push((await createPurchaseOrderFromImport(simpleOrder({ docNumber: next }), userId)).id);
    const auto = await createPurchaseOrderFromImport(simpleOrder(), userId);
    poIds.push(auto.id);
    expect(Number(auto.docNumber.slice(prefix.length))).toBeGreaterThan(Number(n) + 1);
  });

  it("warns only for an unnumbered PO with the same supplier and identical lines", async () => {
    const saved = await createPurchaseOrderFromImport(simpleOrder(), userId);
    poIds.push(saved.id);
    const otherQty = { ...simpleOrder().items[0], qty: 6 };
    const similar = await findSimilarPos([
      simpleOrder({ poGroup: "same" }),
      simpleOrder({ poGroup: "numbered", docNumber: `PO/IMP/${token}-N` }),
      simpleOrder({ poGroup: "different", items: [otherQty] }),
    ]);
    expect([...similar]).toEqual([["same", saved.docNumber]]);

    await prisma.purchaseOrder.update({ where: { id: seededId(saved.id) }, data: { status: "CANCELLED" } });
    expect((await findSimilarPos([simpleOrder()])).size).toBe(0);
  });
});
