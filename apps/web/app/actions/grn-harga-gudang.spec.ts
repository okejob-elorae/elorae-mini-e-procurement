import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma, seededId, seededIds } from "@elorae/db";

/*
 * Warehouse receiving without purchase prices (#596), against the test bed: what a warehouse session
 * is sent never contains the price, and what it sends as a cost never reaches the books.
 */

const sesi = vi.hoisted(() => ({ id: "", izin: [] as string[] }));
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => (sesi.id ? { user: { id: sesi.id, permissions: sesi.izin } } : null)),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/notifications/events", () => ({
  notifyGRNCreated: vi.fn(async () => {}),
  notifyMaterialArrivedForPo: vi.fn(async () => {}),
}));
vi.mock("@/lib/notifications/admin-fanout", () => ({ fanOutAdminNotification: vi.fn(async () => {}) }));
vi.mock("@/lib/inventory/grn-journal", () => ({
  postGrnJournal: vi.fn(async () => ({ ok: true })),
  postGrnReversalJournal: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/jubelio/antre-push-stok", () => ({ antrekanPushStok: vi.fn(async () => {}) }));

const { createGRN, simpanGRN, getGRNs, getGRNById, getRincianGRN } = await import("./grn");
const { barangUntukTerima, daftarPoUntukTerima, poUntukTerima } = await import("./grn-form");

const GUDANG = ["inventory:view", "inventory:manage", "suppliers:view"];
const HARGA = 77_123;

const url = process.env.DATABASE_URL ?? "";
const d = url.includes(":3307") || url.includes("api.elorae.cloud") ? describe.skip : describe;

d("GRN gudang tanpa harga beli (test bed only)", () => {
  const token = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  let userId = "";
  let typeId = "";
  let supplierId = "";
  let uomId = "";
  let itemId = "";
  let itemBaru = "";
  let poId = "";

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `grn-harga-${token}@uji.local`, name: "Gudang uji" } })).id;
    typeId = (await prisma.supplierType.create({ data: { code: `TGH-${token}`, name: `Jenis ${token}` } })).id;
    supplierId = (
      await prisma.supplier.create({ data: { code: `SUP-GH-${token}`, name: "Pemasok uji", typeId, status: "ACTIVE" } })
    ).id;
    uomId = (await prisma.uOM.create({ data: { code: `H${token}`.slice(0, 10), nameId: "Uji", nameEn: "Test" } })).id;
    const barang = (akhiran: string) =>
      prisma.item.create({
        data: { sku: `GH-${akhiran}-${token}`, nameId: "Kancing uji", nameEn: "Test button", type: "ACCESSORIES", uomId },
      });
    itemId = (await barang("A")).id;
    itemBaru = (await barang("B")).id;
    poId = (
      await prisma.purchaseOrder.create({
        data: {
          docNumber: `PO-GH-${token}`,
          supplierId,
          status: "SUBMITTED",
          totalAmount: 10 * HARGA,
          grandTotal: 10 * HARGA,
          createdById: userId,
          items: { create: [{ itemId, qty: 10, price: HARGA, uomId, lineNo: 1 }] },
        },
      })
    ).id;
    sesi.id = userId;
    sesi.izin = GUDANG;
  });

  afterAll(async () => {
    const itemIds = [itemId, itemBaru];
    const grnIds = (await prisma.gRN.findMany({ where: { supplierId: seededId(supplierId) }, select: { id: true } })).map((g) => g.id);
    await prisma.stockLedgerEntry.deleteMany({ where: { itemId: { in: seededIds(itemIds) } } });
    await prisma.gRN.deleteMany({ where: { id: { in: seededIds(grnIds) } } });
    await prisma.pOStatusHistory.deleteMany({ where: { poId: seededId(poId) } });
    await prisma.pOItem.deleteMany({ where: { poId: seededId(poId) } });
    await prisma.purchaseOrder.deleteMany({ where: { id: seededId(poId) } });
    await prisma.inventoryValue.deleteMany({ where: { itemId: { in: seededIds(itemIds) } } });
    await prisma.item.deleteMany({ where: { id: { in: seededIds(itemIds) } } });
    await prisma.uOM.deleteMany({ where: { id: seededId(uomId) } });
    await prisma.supplier.deleteMany({ where: { id: seededId(supplierId) } });
    await prisma.supplierType.deleteMany({ where: { id: seededId(typeId) } });
    await prisma.auditLog.deleteMany({ where: { userId: seededId(userId) } });
    await prisma.user.deleteMany({ where: { id: seededId(userId) } });
  });

  it("the form's PO read carries no price for the warehouse, and the price for purchasing", async () => {
    const gudang = await poUntukTerima(poId);
    expect(gudang?.items).toHaveLength(1);
    expect(JSON.stringify(gudang)).not.toContain(String(HARGA));
    expect((await daftarPoUntukTerima()).find((p) => p.id === poId)).toEqual({
      id: poId,
      docNumber: `PO-GH-${token}`,
      supplierId,
      namaPemasok: "Pemasok uji",
    });
    const barang = (await barangUntukTerima()).find((b) => b.id === itemId);
    expect(Object.keys(barang ?? {})).not.toEqual(expect.arrayContaining(["sellingPrice"]));
    expect(JSON.stringify(barang)).not.toMatch(/avgCost|totalValue|price/i);

    sesi.izin = [...GUDANG, "purchase_orders:view"];
    expect((await poUntukTerima(poId))?.items[0]?.harga).toBe(HARGA);
    sesi.izin = GUDANG;
  });

  it("ignores a cost sent by the warehouse, books the PO price, and never sends it back", async () => {
    const hasil = await createGRN({ poId, supplierId, items: [{ itemId, qty: 4, unitCost: 1 }] });
    if (!hasil.success) throw new Error("GRN ditolak");
    expect(hasil.grn.totalAmount).toBeNull();
    expect(JSON.stringify(hasil)).not.toContain(String(HARGA));

    const grn = await prisma.gRN.findUniqueOrThrow({ where: { id: hasil.grn.id } });
    expect(Number(grn.totalAmount)).toBe(4 * HARGA);

    for (const isi of [
      await getRincianGRN(grn.id),
      await getGRNById(grn.id),
      await getGRNs({ supplierId }),
      await getGRNs({ supplierId }, { page: 1, pageSize: 10 }),
    ]) {
      const teks = JSON.stringify(isi);
      expect(teks).toContain(grn.docNumber);
      expect(teks).not.toContain(String(HARGA));
      expect(teks).not.toContain(String(4 * HARGA));
      expect(teks).not.toContain(String(10 * HARGA));
    }

    sesi.izin = [...GUDANG, "purchase_orders:view"];
    expect(await getRincianGRN(grn.id)).toMatchObject({ totalAmount: 4 * HARGA, baris: [{ hargaSatuan: HARGA, total: 4 * HARGA }] });
    sesi.izin = GUDANG;
  });

  it("without a PO it takes the warehouse average, and refuses goods that never had a price", async () => {
    const hasil = await simpanGRN({ supplierId, items: [{ itemId, qty: 2, unitCost: 0 }] });
    if (!hasil.ok) throw new Error(hasil.code);
    expect(hasil.menungguKonfirmasi).toBe(true);
    expect(Number((await prisma.gRN.findUniqueOrThrow({ where: { id: hasil.id } })).totalAmount)).toBe(2 * HARGA);

    expect(await simpanGRN({ supplierId, items: [{ itemId: itemBaru, qty: 2, unitCost: 0 }] })).toEqual({
      ok: false,
      code: "HARGA_BELUM_ADA",
    });
  });
});
