import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, seededId, seededIds } from "@elorae/db";

/*
 * Over-receipts held for the owner (#597) and the allocation over PO lines (#593),
 * against a real test database: nothing moves before the decision, approval books
 * once against the PO as it is then, rejection is always possible.
 */

const sesi = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => ({ user: { id: sesi.id, email: null, permissions: ["*"] } })) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/notifications/actor-name", () => ({ getActorName: async () => "Penguji" }));
const kabarTiba = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/notifications/events", () => ({ notifyGRNCreated: async () => {}, notifyMaterialArrivedForPo: kabarTiba }));
vi.mock("@/lib/jubelio/antre-push-stok", () => ({ antrekanPushStok: vi.fn(async () => {}) }));
const jurnal = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@/lib/inventory/grn-journal", () => ({ postGrnJournal: jurnal, postGrnReversalJournal: vi.fn(async () => ({ ok: true })) }));
const lonceng = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notifications/admin-fanout", () => ({ fanOutAdminNotification: lonceng }));

const { createGRN, putuskanGRNPemilik } = await import("./grn");
const { batalkanPurchaseOrder } = await import("@/lib/purchase-orders/batal");

const url = process.env.DATABASE_URL ?? "";
const d = url.includes(":3307") || url.includes("api.elorae.cloud") ? describe.skip : describe;

d("GRN terima-lebih ditahan (test bed only)", () => {
  const token = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  let userId = "";
  let typeId = "";
  let supplierId = "";
  let uomId = "";
  let aksesori = "";
  let kain = "";
  let urut = 0;

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `grn-tahan-${token}@uji.local`, name: "Pemilik uji", role: "ADMIN" } })).id;
    sesi.id = userId;
    typeId = (await prisma.supplierType.create({ data: { code: `TGT-${token}`, name: `Jenis ${token}` } })).id;
    supplierId = (await prisma.supplier.create({ data: { code: `SGT-${token}`, name: "Pemasok uji", typeId, status: "ACTIVE" } })).id;
    uomId = (await prisma.uOM.create({ data: { code: `T${token}`.slice(0, 10), nameId: "Uji", nameEn: "Test" } })).id;
  });

  beforeEach(async () => {
    urut += 1;
    vi.clearAllMocks();
    aksesori = (await prisma.item.create({ data: { sku: `TA-${token}-${urut}`, nameId: "Aksesori", nameEn: "Accessory", type: "ACCESSORIES", uomId } })).id;
    kain = (await prisma.item.create({ data: { sku: `TK-${token}-${urut}`, nameId: "Kain", nameEn: "Fabric", type: "FABRIC", uomId } })).id;
  });

  afterAll(async () => {
    const grnIds = (await prisma.gRN.findMany({ where: { supplierId: seededId(supplierId) }, select: { id: true } })).map((g) => g.id);
    const poIds = (await prisma.purchaseOrder.findMany({ where: { supplierId: seededId(supplierId) }, select: { id: true } })).map((p) => p.id);
    const itemIds = (await prisma.item.findMany({ where: { uomId: seededId(uomId) }, select: { id: true } })).map((i) => i.id);
    const kabar = await prisma.adminNotification.findMany({ where: { category: "GRN_OVER_RECEIVE_PENDING" }, select: { id: true, metadata: true } });
    const milik = kabar.filter((n) => grnIds.includes(String((n.metadata as { grnId?: unknown } | null)?.grnId ?? ""))).map((n) => n.id);
    await prisma.adminNotification.deleteMany({ where: { id: { in: seededIds(milik) } } });
    await prisma.vendorReturn.deleteMany({ where: { vendorId: seededId(supplierId) } });
    await prisma.stockLedgerEntry.deleteMany({ where: { itemId: { in: seededIds(itemIds) } } });
    await prisma.fabricRoll.deleteMany({ where: { grnId: { in: seededIds(grnIds) } } });
    await prisma.gRN.deleteMany({ where: { id: { in: seededIds(grnIds) } } });
    await prisma.pOStatusHistory.deleteMany({ where: { poId: { in: seededIds(poIds) } } });
    await prisma.pOItem.deleteMany({ where: { poId: { in: seededIds(poIds) } } });
    await prisma.purchaseOrder.deleteMany({ where: { id: { in: seededIds(poIds) } } });
    await prisma.inventoryValue.deleteMany({ where: { itemId: { in: seededIds(itemIds) } } });
    await prisma.item.deleteMany({ where: { id: { in: seededIds(itemIds) } } });
    await prisma.uOM.deleteMany({ where: { id: seededId(uomId) } });
    await prisma.supplier.deleteMany({ where: { id: seededId(supplierId) } });
    await prisma.supplierType.deleteMany({ where: { id: seededId(typeId) } });
    await prisma.auditLog.deleteMany({ where: { userId: seededId(userId) } });
    await prisma.user.deleteMany({ where: { id: seededId(userId) } });
  });

  async function buatPo(itemId: string, baris: Array<[qty: number, price: number]>): Promise<string> {
    const po = await prisma.purchaseOrder.create({
      data: {
        docNumber: `PO-TAHAN-${token}-${urut}`,
        supplierId,
        status: "SUBMITTED",
        createdById: userId,
        items: { create: baris.map(([qty, price], i) => ({ itemId, qty, price, uomId, lineNo: i + 1 })) },
      },
    });
    return po.id;
  }

  async function terima(poId: string, itemId: string, qty: number, unitCost: number, rolls?: number[]) {
    const r = await createGRN({
      supplierId,
      poId,
      items: [{ itemId, qty, unitCost, ...(rolls ? { rolls: rolls.map((length, i) => ({ rollRef: `R${i}`, length })) } : {}) }],
    });
    if (!r.success) throw new Error(`GRN ditolak: ${r.code}`);
    return r.grn;
  }

  const baris = async (poId: string) =>
    (await prisma.pOItem.findMany({ where: { poId }, orderBy: { lineNo: "asc" } })).map((l) => Number(l.receivedQty));
  const statusPo = async (poId: string) => (await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).status;
  async function stok(itemId: string) {
    const v = await prisma.inventoryValue.findMany({ where: { itemId } });
    return { qty: v.reduce((s, x) => s + Number(x.qtyOnHand), 0), nilai: Math.round(v.reduce((s, x) => s + Number(x.totalValue), 0)) };
  }

  it("nothing moves before the decision; approving books once at each line's own price", async () => {
    const poId = await buatPo(aksesori, [[60, 200], [40, 250]]);
    const g = await terima(poId, aksesori, 120, 999);
    expect(g.menungguKonfirmasi).toBe(true);
    expect(await stok(aksesori)).toEqual({ qty: 0, nilai: 0 });
    expect(await baris(poId)).toEqual([0, 0]);
    expect(await statusPo(poId)).toBe("SUBMITTED");
    expect(jurnal).not.toHaveBeenCalled();
    expect(kabarTiba).not.toHaveBeenCalled();
    expect(lonceng).toHaveBeenCalledTimes(1);

    const hasil = await Promise.all([putuskanGRNPemilik(g.id, "setuju"), putuskanGRNPemilik(g.id, "setuju")]);
    expect(hasil.filter((h) => h.ok)).toHaveLength(1);
    expect(await stok(aksesori)).toEqual({ qty: 120, nilai: 60 * 200 + 60 * 250 });
    expect(await baris(poId)).toEqual([60, 60]);
    expect(await statusPo(poId)).toBe("OVER");
    expect(jurnal).toHaveBeenCalledTimes(1);
    expect(kabarTiba).toHaveBeenCalledTimes(1);
  });

  it("approval follows the PO as it is now, even when its lines were rebuilt", async () => {
    const poId = await buatPo(aksesori, [[60, 200], [40, 250]]);
    const g = await terima(poId, aksesori, 120, 999);
    await prisma.pOItem.deleteMany({ where: { poId: seededId(poId) } });
    await prisma.pOItem.createMany({
      data: [
        { poId, itemId: aksesori, qty: 50, price: 100, uomId, lineNo: 1 },
        { poId, itemId: aksesori, qty: 70, price: 300, uomId, lineNo: 2 },
      ],
    });
    expect(await putuskanGRNPemilik(g.id, "setuju")).toMatchObject({ ok: true });
    expect(await baris(poId)).toEqual([50, 70]);
    expect(await statusPo(poId)).toBe("CLOSED");
    expect(await stok(aksesori)).toEqual({ qty: 120, nilai: 50 * 100 + 70 * 300 });
    const tersimpan = await prisma.gRN.findUniqueOrThrow({ where: { id: g.id } });
    expect(Number(tersimpan.totalAmount)).toBe(26000);
  });

  it("approve and return the excess books everything and drafts a return for the excess only", async () => {
    const poId = await buatPo(aksesori, [[100, 200]]);
    const g = await terima(poId, aksesori, 130, 200);
    const r = await putuskanGRNPemilik(g.id, "setuju_retur");
    expect(r).toMatchObject({ ok: true });
    expect((await stok(aksesori)).qty).toBe(130);
    const retur = await prisma.vendorReturn.findMany({ where: { grnId: g.id } });
    expect(retur).toHaveLength(1);
    expect(retur[0].status).toBe("DRAFT");
    const isi = typeof retur[0].lines === "string" ? JSON.parse(retur[0].lines) : retur[0].lines;
    expect(isi).toHaveLength(1);
    expect(isi[0]).toMatchObject({ itemId: aksesori, type: "ACCESSORIES", qty: 30, costValue: 6000 });
  });

  it("a second waiting receipt is held too, and does not change the first one's excess", async () => {
    const poId = await buatPo(aksesori, [[100, 200]]);
    const a = await terima(poId, aksesori, 110, 200);
    const b = await terima(poId, aksesori, 20, 200);
    expect(b.menungguKonfirmasi).toBe(true);
    expect(await putuskanGRNPemilik(a.id, "setuju_retur")).toMatchObject({ ok: true });
    const retur = await prisma.vendorReturn.findFirstOrThrow({ where: { grnId: a.id } });
    const isi = typeof retur.lines === "string" ? JSON.parse(retur.lines) : retur.lines;
    expect(isi[0].qty).toBe(10);
    expect(await putuskanGRNPemilik(b.id, "tolak", { alasan: "Dobel kirim" })).toMatchObject({ ok: true });
    expect((await stok(aksesori)).qty).toBe(110);
  });

  it("rejecting needs a reason, moves nothing, works on a closed PO, and frees the PO to be cancelled", async () => {
    const poId = await buatPo(aksesori, [[100, 200]]);
    const g = await terima(poId, aksesori, 130, 200);
    expect(await putuskanGRNPemilik(g.id, "tolak", { alasan: " " })).toEqual({ ok: false, code: "ALASAN_WAJIB" });
    expect(await batalkanPurchaseOrder({ poId, userId })).toMatchObject({ ok: false, code: "SUDAH_ADA_PENERIMAAN" });
    await prisma.purchaseOrder.update({ where: { id: poId }, data: { status: "CLOSED" } });
    expect(await putuskanGRNPemilik(g.id, "setuju")).toEqual({ ok: false, code: "PO_DITUTUP" });
    expect(await putuskanGRNPemilik(g.id, "tolak", { alasan: "Tidak dipesan" })).toMatchObject({ ok: true });
    expect(await stok(aksesori)).toEqual({ qty: 0, nilai: 0 });
    expect(await baris(poId)).toEqual([0]);
    expect((await prisma.gRN.findUniqueOrThrow({ where: { id: g.id } })).ownerDeclineReason).toBe("Tidak dipesan");
    await prisma.purchaseOrder.update({ where: { id: poId }, data: { status: "SUBMITTED" } });
    expect(await batalkanPurchaseOrder({ poId, userId })).toMatchObject({ ok: true });
  });

  it("a roll across two PO lines stays whole and the PO still closes", async () => {
    const poId = await buatPo(kain, [[60, 200], [40, 250]]);
    const g = await terima(poId, kain, 100, 999, [50, 50]);
    expect(g.menungguKonfirmasi).toBe(false);
    expect(await baris(poId)).toEqual([60, 40]);
    expect(await statusPo(poId)).toBe("CLOSED");
    expect(await stok(kain)).toEqual({ qty: 100, nilai: 60 * 200 + 40 * 250 });
    const rol = await prisma.fabricRoll.findMany({ where: { grnId: g.id } });
    expect(rol.map((r) => Number(r.initialLength))).toEqual([50, 50]);
  });
});
