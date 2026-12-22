import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { prisma, seededId, seededIds } from "@elorae/db";
import {
  AKSI_GABUNG_BARIS_PO,
  arahkanUlangBarisGrn,
  gabungBarisPoGanda,
  rencanaGabungBaris,
  type BarisPoGabung,
} from "./gabung-baris-ganda";

const baris = (id: string, qty: number, receivedQty: number, lain: Partial<BarisPoGabung> = {}): BarisPoGabung => ({
  id,
  itemId: "i",
  variantSku: null,
  qty,
  receivedQty,
  price: 1000,
  ppnIncluded: true,
  uomId: "u",
  notes: null,
  ...lain,
});
const rencana = (b: BarisPoGabung[], grn: number, status = "PARTIAL", ditutupManual = false) =>
  rencanaGabungBaris({ status, ditutupManual, baris: b, diterimaGrn: new Map([["i\t", new Decimal(grn)]]) });

describe("rencanaGabungBaris (#593)", () => {
  it("merges same price into the first line and adds up qty and receipts", () => {
    const r = rencana([baris("a", 10.1, 10.1, { notes: "x" }), baris("b", 20.2, 4.9, { notes: "y" })], 15);
    expect(r.gabungan).toEqual([
      expect.objectContaining({ simpanId: "a", hapusIds: ["b"], qty: 30.3, receivedQty: 15, notes: "x / y", terimaDibetulkan: false }),
    ]);
    expect(r.dilewati).toEqual([]);
  });

  it("leaves different prices and different variants alone", () => {
    expect(rencana([baris("a", 10, 0), baris("b", 10, 0, { price: 1200 })], 0).gabungan).toEqual([]);
    expect(rencana([baris("a", 10, 0), baris("b", 10, 0, { variantSku: "V" })], 0).gabungan).toEqual([]);
  });

  it("uses the GRN total when one receipt had raised both lines", () => {
    const r = rencana([baris("a", 100, 50), baris("b", 100, 50)], 50);
    expect(r.gabungan[0]).toMatchObject({ qty: 200, receivedQty: 50, terimaDibetulkan: true });
    expect(r.statusBaru).toBeNull();
  });

  it("turns a falsely OVER PO into CLOSED once the doubled receipt is corrected", () => {
    const r = rencana([baris("a", 100, 200), baris("b", 100, 200)], 200, "OVER");
    expect(r.gabungan[0]).toMatchObject({ qty: 200, receivedQty: 200 });
    expect(r.statusBaru).toBe("CLOSED");
  });

  it("does not reopen a PO that closed on doubled receipts, unless it was closed by hand", () => {
    const b = [baris("a", 100, 100), baris("b", 100, 100)];
    expect(rencana(b, 100, "CLOSED")).toMatchObject({ gabungan: [], dilewati: [{ alasan: "PO_AKAN_TERBUKA_LAGI" }] });
    expect(rencana(b, 100, "CLOSED", true)).toMatchObject({ gabungan: [{ receivedQty: 100 }], statusBaru: null });
  });

  it("reports what does not reconcile instead of guessing", () => {
    expect(rencana([baris("a", 100, 60), baris("b", 100, 20)], 60).dilewati).toEqual([
      expect.objectContaining({ alasan: "PENERIMAAN_TIDAK_COCOK", diterimaDiPo: 80, diterimaDiGrn: 60 }),
    ]);
    expect(rencana([baris("a", 1, 0), baris("b", 1, 0, { ppnIncluded: false })], 0).dilewati).toEqual([
      expect.objectContaining({ alasan: "PPN_ATAU_SATUAN_BEDA" }),
    ]);
  });

  it("keeps a combined note within the column", () => {
    const r = rencana([baris("a", 1, 0, { notes: "x".repeat(150) }), baris("b", 1, 0, { notes: "y".repeat(150) })], 0);
    expect(r.gabungan[0]!.notes).toHaveLength(191);
  });
});

describe("arahkanUlangBarisGrn", () => {
  it("re-points only affected lines and keeps the stored form", () => {
    const peta = new Map([["b", "a"]]);
    const isi = [{ poItemId: "b", qty: 1 }, { poItemId: "c", qty: 2 }];
    const jadi = [{ poItemId: "a", qty: 1 }, { poItemId: "c", qty: 2 }];
    expect(arahkanUlangBarisGrn(isi, peta)).toEqual(jadi);
    expect(arahkanUlangBarisGrn(JSON.stringify(isi), peta)).toBe(JSON.stringify(jadi));
    expect(arahkanUlangBarisGrn([{ poItemId: "c" }], peta)).toBeNull();
  });
});

const url = process.env.DATABASE_URL ?? "";
const d = url.includes(":3307") || url.includes("api.elorae.cloud") ? describe.skip : describe;

d("gabungBarisPoGanda (test bed only)", () => {
  const token = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  let userId = "";
  let typeId = "";
  let supplierId = "";
  let uomId = "";
  let itemId = "";
  let poId = "";
  let grnId = "";
  let billId = "";
  let requestId = "";

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `gabung-${token}@uji.local`, name: "Uji" } })).id;
    typeId = (await prisma.supplierType.create({ data: { code: `TGB-${token}`, name: `Jenis ${token}` } })).id;
    supplierId = (
      await prisma.supplier.create({ data: { code: `SUP-GB-${token}`, name: "Pemasok uji", typeId, status: "ACTIVE" } })
    ).id;
    uomId = (await prisma.uOM.create({ data: { code: `B${token}`.slice(0, 10), nameId: "Uji", nameEn: "Test" } })).id;
    itemId = (
      await prisma.item.create({
        data: { sku: `GB-UJI-${token}`, nameId: "Kancing uji", nameEn: "Test button", type: "ACCESSORIES", uomId },
      })
    ).id;
    const po = await prisma.purchaseOrder.create({
      data: {
        docNumber: `PO-GB-${token}`,
        supplierId,
        status: "PARTIAL",
        totalAmount: 30_000,
        grandTotal: 30_000,
        createdById: userId,
        items: {
          create: [
            { itemId, qty: 10, receivedQty: 10, price: 1_000, uomId, lineNo: 1 },
            { itemId, qty: 20, receivedQty: 5, price: 1_000, uomId, lineNo: 2 },
          ],
        },
      },
      include: { items: { orderBy: { lineNo: "asc" } } },
    });
    poId = po.id;
    const [a, b] = po.items;
    grnId = (
      await prisma.gRN.create({
        data: {
          docNumber: `GRN-GB-${token}`,
          poId,
          supplierId,
          receivedBy: "Uji",
          totalAmount: 15_000,
          items: [
            { itemId, variantSku: null, qty: 10, poItemId: a!.id },
            { itemId, variantSku: null, qty: 5, poItemId: b!.id },
          ],
        },
      })
    ).id;
    billId = (
      await prisma.vendorBill.create({
        data: {
          docNumber: `VB-GB-${token}`,
          supplierId,
          vendorInvoiceNo: `INV-${token}`,
          billDate: new Date(),
          dueDate: new Date(),
          total: 5_000,
          createdById: userId,
          lines: {
            create: [{ type: "GRN_ITEM", grnId, itemId, poItemId: b!.id, qty: 5, price: 1_000, amount: 5_000, refPrice: 1_000 }],
          },
        },
      })
    ).id;
    requestId = (
      await prisma.itemRequest.create({
        data: {
          docNumber: `IR-GB-${token}`,
          createdById: userId,
          lines: { create: [{ itemId, qty: 20, uomId, status: "CONVERTED", poId, poItemId: b!.id }] },
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.itemRequestLine.deleteMany({ where: { requestId: seededId(requestId) } });
    await prisma.itemRequest.deleteMany({ where: { id: seededId(requestId) } });
    await prisma.vendorBillLine.deleteMany({ where: { billId: seededId(billId) } });
    await prisma.vendorBill.deleteMany({ where: { id: seededId(billId) } });
    await prisma.gRN.deleteMany({ where: { id: seededId(grnId) } });
    await prisma.pOItem.deleteMany({ where: { poId: { in: seededIds([poId]) } } });
    await prisma.purchaseOrder.deleteMany({ where: { id: seededId(poId) } });
    await prisma.item.deleteMany({ where: { id: seededId(itemId) } });
    await prisma.uOM.deleteMany({ where: { id: seededId(uomId) } });
    await prisma.supplier.deleteMany({ where: { id: seededId(supplierId) } });
    await prisma.supplierType.deleteMany({ where: { id: seededId(typeId) } });
    await prisma.auditLog.deleteMany({ where: { userId: seededId(userId) } });
    await prisma.user.deleteMany({ where: { id: seededId(userId) } });
  });

  it("dry run writes nothing; applying moves the receipt, bill and request links; a rerun finds nothing", async () => {
    const kering = await gabungBarisPoGanda({ terapkan: false, userId, poIds: [poId] });
    expect(kering).toMatchObject([{ barisTagihan: 1, gabungan: [{ qty: 30, receivedQty: 15 }] }]);
    expect(await prisma.pOItem.count({ where: { poId } })).toBe(2);

    await gabungBarisPoGanda({ terapkan: true, userId, poIds: [poId] });
    const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { items: true } });
    expect(po.status).toBe("PARTIAL");
    expect(Number(po.grandTotal)).toBe(30_000);
    expect(po.items).toHaveLength(1);
    const sisa = po.items[0]!;
    expect([Number(sisa.qty), Number(sisa.receivedQty), sisa.lineNo]).toEqual([30, 15, 1]);
    const grn = await prisma.gRN.findUniqueOrThrow({ where: { id: grnId } });
    expect((grn.items as Array<{ poItemId: string }>).map((l) => l.poItemId)).toEqual([sisa.id, sisa.id]);
    expect((await prisma.vendorBillLine.findFirstOrThrow({ where: { billId } })).poItemId).toBe(sisa.id);
    expect((await prisma.itemRequestLine.findFirstOrThrow({ where: { requestId } })).poItemId).toBe(sisa.id);
    expect(await prisma.auditLog.count({ where: { entityId: poId, action: AKSI_GABUNG_BARIS_PO } })).toBe(1);

    expect(await gabungBarisPoGanda({ terapkan: true, userId, poIds: [poId] })).toEqual([]);
  });
});
