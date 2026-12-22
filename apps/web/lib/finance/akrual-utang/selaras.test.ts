import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, seededId, seededIds } from "@elorae/db";
import { sumberSapuanTerdaftar } from "@/lib/finance/sapuan/semua";
import { restoreMappings, snapshotMappings, type MappingSnapshot } from "@/lib/finance/journals/mapping-test-fixture";
import { saldoHutangUsahaBukuBesarSen } from "@/lib/purchasing/pembayaran-hutang-queries";
import { createVendorBill, voidVendorBill } from "@/lib/vendor-billing/bill-writer";
import { MEMO_BELUM_TERTAGIH, SUMBER_AKRUAL_UTANG, type UnitAkrual } from "./aturan";
import { kaitAkrualUtang, unitDariRujukan } from "./kait";
import { cariAkrualBelumSelaras } from "./sapuan";
import { selaraskanAkrual } from "./selaras";
import { susunRiwayatAkrual } from "./susun-riwayat";

const url = process.env.DATABASE_URL ?? "";
const d = url.includes(":3307") || url.includes("api.elorae.cloud") ? describe.skip : describe;
const wib = (t: string) => new Date(`${t}T10:00:00+07:00`);

d("akrual utang belum tertagih (test bed only)", () => {
  let tag = "";
  let snapshot: MappingSnapshot = {};
  const ids = { user: "", type: "", supplier: "", uom: "", item: "", fg: "", po: "", grn: "", wo: "", step: "", fgr: "", ap: "", belum: "", lawan: "" };

  beforeEach(async () => {
    Object.keys(ids).forEach((k) => (ids[k as keyof typeof ids] = ""));
    tag = `AK${Math.floor(Math.random() * 10_000_000)}`;
    snapshot = await snapshotMappings(["AP", "AP_UNBILLED"]);
    ids.user = (await prisma.user.create({ data: { email: `${tag}@uji.local`, name: "Uji" } })).id;
    ids.type = (await prisma.supplierType.create({ data: { code: `ST-${tag}`, name: tag } })).id;
    ids.supplier = (await prisma.supplier.create({ data: { code: `SUP-${tag}`, name: "Pemasok uji", typeId: ids.type } })).id;
    ids.uom = (await prisma.uOM.create({ data: { code: `U-${tag}`, nameId: "yard", nameEn: "yard" } })).id;
    const barang = (sku: string, type: "FABRIC" | "FINISHED_GOOD") =>
      prisma.item.create({ data: { sku: `${tag}-${sku}`, nameId: sku, nameEn: sku, type, uomId: ids.uom } });
    ids.item = (await barang("FAB", "FABRIC")).id;
    ids.fg = (await barang("FG", "FINISHED_GOOD")).id;
    const akun = (n: string, type: "LIABILITAS" | "ASET") =>
      prisma.chartAccount.create({ data: { code: `9${tag}${n}`, name: `${tag} ${n}`, type, depth: 1, isActive: true } });
    ids.ap = (await akun("1", "LIABILITAS")).id;
    ids.belum = (await akun("2", "LIABILITAS")).id;
    ids.lawan = (await akun("3", "ASET")).id;
    await petakan("AP", ids.ap);
    await prisma.journalAccountMapping.deleteMany({ where: { role: "AP_UNBILLED" } });

    ids.po = (
      await prisma.purchaseOrder.create({
        data: {
          docNumber: `PO-${tag}`,
          supplierId: ids.supplier,
          createdById: ids.user,
          status: "PARTIAL",
          items: { create: { itemId: ids.item, qty: 2000, receivedQty: 1566, price: 1000, uomId: ids.uom } },
        },
      })
    ).id;
    ids.grn = (
      await prisma.gRN.create({
        data: {
          docNumber: `GRN-${tag}`,
          poId: ids.po,
          supplierId: ids.supplier,
          receivedBy: ids.user,
          grnDate: wib("2026-10-01"),
          totalAmount: 1_566_000,
          items: [{ itemId: ids.item, variantSku: null, qty: 1566, unitCost: 1000, totalCost: 1_566_000 }],
        },
      })
    ).id;
    await jurnal("GRN", ids.grn, "2026-10-01", 1_566_000);

    ids.wo = (
      await prisma.workOrder.create({
        data: {
          docNumber: `WO-${tag}`,
          vendorId: ids.supplier,
          finishedGoodId: ids.fg,
          plannedQty: 80,
          status: "PARTIAL",
          consumptionPlan: [],
          createdById: ids.user,
          steps: { create: { sequence: 1, stepName: "Jahit", supplierId: ids.supplier, servicePrice: 12_000, qty: 80 } },
        },
      })
    ).id;
    ids.step = (await prisma.workOrderStep.findFirstOrThrow({ where: { woId: ids.wo } })).id;
    ids.fgr = (
      await prisma.fGReceipt.create({
        data: {
          docNumber: `FGR-${tag}`,
          woId: ids.wo,
          receiptType: "GENERIC",
          qtyReceived: 80,
          qtyAccepted: 80,
          materialCost: 0,
          serviceCost: 960_000,
          additionalCost: 0,
          totalCostValue: 960_000,
          receivedAt: wib("2026-10-03"),
          receivedById: ids.user,
        },
      })
    ).id;
    await jurnal("FG_RECEIPT", ids.fgr, "2026-10-03", 960_000);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const jurnalIds = ids.user ? (await prisma.journal.findMany({ where: { postedById: seededId(ids.user) }, select: { id: true } })).map((j) => j.id) : [];
    await prisma.journalLine.deleteMany({ where: { journalId: { in: seededIds(jurnalIds) } } });
    await prisma.journal.deleteMany({ where: { id: { in: seededIds(jurnalIds) } } });
    await restoreMappings(snapshot);
    const bayar = (await prisma.supplierPayment.findMany({ where: { supplierId: seededId(ids.supplier) }, select: { id: true } })).map((p) => p.id);
    await prisma.supplierPaymentAllocation.deleteMany({ where: { paymentId: { in: seededIds(bayar) } } });
    await prisma.supplierPayment.deleteMany({ where: { id: { in: seededIds(bayar) } } });
    await prisma.vendorBillLine.deleteMany({ where: { bill: { supplierId: seededId(ids.supplier) } } });
    await prisma.vendorBill.deleteMany({ where: { supplierId: seededId(ids.supplier) } });
    await prisma.auditLog.deleteMany({ where: { userId: seededId(ids.user) } });
    await prisma.fGReceipt.deleteMany({ where: { woId: seededId(ids.wo) } });
    await prisma.workOrderStep.deleteMany({ where: { woId: seededId(ids.wo) } });
    await prisma.workOrder.deleteMany({ where: { id: seededId(ids.wo) } });
    await prisma.gRN.deleteMany({ where: { poId: seededId(ids.po) } });
    await prisma.pOItem.deleteMany({ where: { poId: seededId(ids.po) } });
    await prisma.purchaseOrder.deleteMany({ where: { id: seededId(ids.po) } });
    await prisma.chartAccount.deleteMany({ where: { id: { in: seededIds([ids.ap, ids.belum, ids.lawan]) } } });
    await prisma.item.deleteMany({ where: { id: { in: seededIds([ids.item, ids.fg]) } } });
    await prisma.uOM.deleteMany({ where: { id: seededId(ids.uom) } });
    await prisma.supplier.deleteMany({ where: { id: seededId(ids.supplier) } });
    await prisma.supplierType.deleteMany({ where: { id: seededId(ids.type) } });
    await prisma.user.deleteMany({ where: { id: seededId(ids.user) } });
  });

  const petakan = (role: "AP" | "AP_UNBILLED", chartAccountId: string) =>
    prisma.journalAccountMapping.upsert({ where: { role }, create: { role, chartAccountId }, update: { chartAccountId } });
  const jurnal = (sourceType: string, sourceId: string, tanggal: string, nilai: number) =>
    prisma.journal.create({
      data: {
        date: wib(tanggal),
        description: `uji ${tag}`,
        sourceType,
        sourceId,
        postedById: ids.user,
        lines: { create: [{ chartAccountId: ids.lawan, debit: nilai, credit: 0 }, { chartAccountId: ids.ap, debit: 0, credit: nilai }] },
      },
    });
  const saldo = async (chartAccountId: string) => {
    const r = await prisma.journalLine.aggregate({ where: { chartAccountId }, _sum: { debit: true, credit: true } });
    return Number(r._sum.credit ?? 0) - Number(r._sum.debit ?? 0);
  };
  const grnUnit = (): UnitAkrual => ({ jenis: "GRN", id: ids.grn });
  const langkahUnit = (): UnitAkrual => ({ jenis: "WO_STEP", id: ids.step });
  const gerakan = async (u: UnitAkrual) =>
    (
      await prisma.journal.findMany({
        where: { sourceType: SUMBER_AKRUAL_UTANG, sourceId: { startsWith: `${u.jenis}|${u.id}#` } },
        orderBy: { sourceId: "asc" },
        select: { date: true, lines: { where: { memo: MEMO_BELUM_TERTAGIH }, select: { debit: true, credit: true } } },
      })
    ).map((j) => [new Date(j.date.getTime() + 7 * 3_600_000).toISOString().slice(0, 10), Number(j.lines[0]!.credit) - Number(j.lines[0]!.debit)]);
  const tagih = (no: string, qty: number, tanggal: string) =>
    createVendorBill(
      { supplierId: ids.supplier, vendorInvoiceNo: `${no}-${tag}`, billDate: wib(tanggal), lines: [{ type: "GRN_ITEM", grnId: ids.grn, itemId: ids.item, variantSku: null, qty, price: 1000 }] },
      ids.user,
    );

  it("does nothing until the account is mapped, and leaves an old receipt to the restating script", async () => {
    expect(await selaraskanAkrual([grnUnit()], ids.user, { bolehPertama: true })).toBe(0);
    await petakan("AP_UNBILLED", ids.belum);
    expect(await selaraskanAkrual([grnUnit()], ids.user)).toBe(0);
    expect(await saldo(ids.belum)).toBe(0);
  });

  it("restates old goods and CMT on their own dates without changing what is owed, once", async () => {
    await petakan("AP_UNBILLED", ids.belum);
    await tagih("A", 1550, "2026-10-20");
    await createVendorBill(
      { supplierId: ids.supplier, vendorInvoiceNo: `J-${tag}`, billDate: wib("2026-10-25"), lines: [{ type: "WO_STEP", sourceId: ids.step, qty: 30, price: 12_000 }] },
      ids.user,
    );
    const units = [grnUnit(), langkahUnit()];
    const total = await saldoHutangUsahaBukuBesarSen();

    const kering = await susunRiwayatAkrual({ terapkan: false, olehUserId: null, units });
    expect(kering.baris.map((b) => b.gerak)).toEqual([
      [{ tanggal: "2026-10-01", deltaSen: 156_600_000 }, { tanggal: "2026-10-20", deltaSen: -155_000_000 }],
      [{ tanggal: "2026-10-03", deltaSen: 96_000_000 }, { tanggal: "2026-10-25", deltaSen: -36_000_000 }],
    ]);
    expect(await saldo(ids.belum)).toBe(0);

    expect((await susunRiwayatAkrual({ terapkan: true, olehUserId: ids.user, units })).jurnalDiposting).toBe(4);
    expect(await gerakan(grnUnit())).toEqual([["2026-10-01", 1_566_000], ["2026-10-20", -1_550_000]]);
    expect(await saldo(ids.belum)).toBe(16_000 + 600_000);
    expect(await saldo(ids.ap)).toBe(1_550_000 + 360_000);
    expect(await saldoHutangUsahaBukuBesarSen()).toBe(total);

    expect((await susunRiwayatAkrual({ terapkan: true, olehUserId: ids.user, units })).jurnalDiposting).toBe(0);
  });

  it("follows bills, voids and early payments, and the sweep finds what a hook missed", async () => {
    await petakan("AP_UNBILLED", ids.belum);
    await selaraskanAkrual([grnUnit()], ids.user, { bolehPertama: true });
    expect(await saldo(ids.belum)).toBe(1_566_000);

    const bill = await tagih("A", 1550, "2026-10-20");
    expect(await unitDariRujukan({ billId: bill.id })).toEqual([grnUnit()]);
    const kunci = `GRN|${ids.grn}`;
    const rentang = { sejak: wib("2026-10-01"), sampai: wib("2026-10-02"), batas: 10, ids: [kunci] };
    expect((await cariAkrualBelumSelaras(rentang)).map((x) => x.id)).toEqual([kunci]);
    await selaraskanAkrual([grnUnit()], ids.user);
    expect(await cariAkrualBelumSelaras(rentang)).toEqual([]);
    expect(await saldo(ids.belum)).toBe(16_000);

    await voidVendorBill(bill.id, "salah catat", ids.user);
    await selaraskanAkrual([grnUnit()], ids.user);
    expect(await saldo(ids.belum)).toBe(1_566_000);

    // Paid before any invoice came: the paid part leaves "belum tertagih", so Hutang Usaha stays at zero.
    await prisma.supplierPayment.create({
      data: {
        docNumber: `BYR-${tag}`,
        supplierId: ids.supplier,
        date: wib("2026-10-22"),
        grossAmount: 1_000_000,
        netAmount: 1_000_000,
        createdById: ids.user,
        allocations: { create: { targetType: "GRN", targetId: ids.grn, amount: 1_000_000 } },
      },
    });
    await selaraskanAkrual([grnUnit()], ids.user);
    expect(await saldo(ids.belum)).toBe(566_000);

    // The invoice for the paid pieces arrives: nothing left to move but the 16 pieces no invoice names.
    await tagih("B", 1550, "2026-10-28");
    await selaraskanAkrual([grnUnit()], ids.user);
    expect(await saldo(ids.belum)).toBe(16_000);
  });

  const terimaJadi = async (n: string, tanggal: string, qty: number, jasa: number) => {
    const f = await prisma.fGReceipt.create({
      data: {
        docNumber: `FGR-${tag}-${n}`,
        woId: ids.wo,
        receiptType: "GENERIC",
        qtyReceived: qty,
        qtyAccepted: qty,
        materialCost: 0,
        serviceCost: jasa,
        additionalCost: 0,
        totalCostValue: jasa,
        receivedAt: wib(tanggal),
        receivedById: ids.user,
      },
    });
    await jurnal("FG_RECEIPT", f.id, tanggal, jasa);
    return f.id;
  };

  it("a new receipt opens only its own history, not that of older receipts beside it", async () => {
    vi.stubEnv("UJI_KAIT_AKRUAL_UTANG", "1");
    await petakan("AP_UNBILLED", ids.belum);
    const baru = await prisma.gRN.create({
      data: {
        docNumber: `GRN-${tag}-2`,
        poId: ids.po,
        supplierId: ids.supplier,
        receivedBy: ids.user,
        grnDate: wib("2026-11-05"),
        totalAmount: 100_000,
        items: [{ itemId: ids.item, variantSku: null, qty: 100, unitCost: 1000, totalCost: 100_000 }],
      },
    });
    await jurnal("GRN", baru.id, "2026-11-05", 100_000);
    await kaitAkrualUtang({ grnIds: [baru.id] }, ids.user, { penerimaanBaru: true });
    expect(await gerakan({ jenis: "GRN", id: baru.id })).toEqual([["2026-11-05", 100_000]]);
    expect(await gerakan(grnUnit())).toEqual([]);

    const jadi = await terimaJadi("2", "2026-11-06", 10, 120_000);
    await kaitAkrualUtang({ fgReceiptId: jadi }, ids.user, { penerimaanBaru: true });
    expect(await gerakan(langkahUnit())).toEqual([]);
  });

  it("the first costed receipt of a work order opens its step", async () => {
    vi.stubEnv("UJI_KAIT_AKRUAL_UTANG", "1");
    await petakan("AP_UNBILLED", ids.belum);
    await kaitAkrualUtang({ fgReceiptId: ids.fgr }, ids.user, { penerimaanBaru: true });
    expect(await gerakan(langkahUnit())).toEqual([["2026-10-03", 960_000]]);
  });

  it("dates pieces received at no service cost on their own day, since the price per piece covers them", async () => {
    await petakan("AP_UNBILLED", ids.belum);
    await terimaJadi("0", "2026-10-10", 20, 0);
    await prisma.workOrderStep.update({ where: { id: ids.step }, data: { qty: 100 } });
    const kering = await susunRiwayatAkrual({ terapkan: false, olehUserId: null, units: [langkahUnit()] });
    expect(kering.baris.map((b) => b.gerak)).toEqual([
      [{ tanggal: "2026-10-03", deltaSen: 76_800_000 }, { tanggal: "2026-10-10", deltaSen: 19_200_000 }],
    ]);
  });

  it("the sweep reports the standing journal when a hook caught up first", async () => {
    await petakan("AP_UNBILLED", ids.belum);
    await selaraskanAkrual([grnUnit()], ids.user, { bolehPertama: true });
    const sumber = sumberSapuanTerdaftar().find((x) => x.sourceType === SUMBER_AKRUAL_UTANG)!;
    expect(await sumber.posting(`GRN|${ids.grn}`, ids.user)).toMatchObject({ ok: true, created: false });
  });

  it("two writers at once post the move only once", async () => {
    await petakan("AP_UNBILLED", ids.belum);
    await Promise.all([
      selaraskanAkrual([grnUnit()], ids.user, { bolehPertama: true }),
      selaraskanAkrual([grnUnit()], ids.user, { bolehPertama: true }),
    ]);
    expect(await saldo(ids.belum)).toBe(1_566_000);
  });
});
