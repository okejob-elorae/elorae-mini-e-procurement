// Bukan aksi server — KHUSUS SERVER. Mesin akrual "Hutang yang Belum Tertagih" (#600); aturannya di `aturan.ts`.
import { prisma, type Prisma } from "@elorae/db";
import { formatDateOnlyJakarta, parseDateOnly } from "@/lib/date-only";
import { runSerializable } from "@/lib/db/tx-retry";
import { generateAutoJournal } from "@/lib/finance/journal";
import { resolveAccount, UnmappedRoleError } from "@/lib/finance/journals/mapping";
import { hariIniWib } from "@/lib/tanggal-isian";
import { kunciDokumenHutang } from "@/lib/purchasing/pembayaran-aturan";
import { SARING_PEMBAYARAN_DOKUMEN } from "@/lib/purchasing/pembayaran-dokumen-po";
import { sisaHutangPerGrn } from "@/lib/purchasing/pembayaran-hutang-queries";
import { daftarHutangJasa } from "@/lib/production/hutang-jasa-queries";
import { bacaTagihanSumber, nilaiBelumDitagih } from "@/lib/vendor-billing/belum-ditagih-queries";
import { grnLineKey, readGrnLines } from "@/lib/vendor-billing/bill-paid-rule";
import { rincianLunasPerSumber } from "@/lib/vendor-billing/supplier-paid";
import {
  kunciUnit,
  MEMO_BELUM_TERTAGIH,
  riwayatAkrual,
  SUMBER_AKRUAL_UTANG,
  targetBelumTertagih,
  unitDariSumber,
  type GerakAkrual,
  type KejadianAkrual,
  type UnitAkrual,
} from "./aturan";

type Db = Prisma.TransactionClient | typeof prisma;

/** "true" once the past has been restated: from then on a receipt without accrual journals is a gap to fill. */
export const KUNCI_RIWAYAT_DISUSUN = "finance.payableAccrualRestated";

const sen = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const wib = (d: Date) => formatDateOnlyJakarta(d);

function potong<T>(arr: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** Both accounts mapped, and to different accounts. Until then nothing accrues. */
export async function akrualAktif(db: Db = prisma): Promise<boolean> {
  try {
    const [ap, belum] = [await resolveAccount("AP", db), await resolveAccount("AP_UNBILLED", db)];
    return ap !== belum;
  } catch (e) {
    if (e instanceof UnmappedRoleError) return false;
    throw e;
  }
}

export async function riwayatSudahDisusun(db: Db = prisma): Promise<boolean> {
  return (await db.systemSetting.findUnique({ where: { key: KUNCI_RIWAYAT_DISUSUN }, select: { value: true } }))?.value === "true";
}

/** Unbilled balance and number of accrual journals per receipt, from the journals themselves. */
async function saldoAkrual(db: Db, units: readonly UnitAkrual[]): Promise<Map<string, { saldoSen: number; generasi: number }>> {
  const out = new Map<string, { saldoSen: number; generasi: number }>();
  for (const bagian of potong(units, 100)) {
    const jurnal = await db.journal.findMany({
      where: { sourceType: SUMBER_AKRUAL_UTANG, OR: bagian.map((u) => ({ sourceId: { startsWith: `${kunciUnit(u)}#` } })) },
      select: { sourceId: true, lines: { where: { memo: MEMO_BELUM_TERTAGIH }, select: { debit: true, credit: true } } },
    });
    for (const j of jurnal) {
      const u = unitDariSumber(j.sourceId);
      if (!u) continue;
      const cur = out.get(kunciUnit(u)) ?? { saldoSen: 0, generasi: 0 };
      cur.generasi += 1;
      cur.saldoSen += j.lines.reduce((s, l) => s + sen(l.credit) - sen(l.debit), 0);
      out.set(kunciUnit(u), cur);
    }
  }
  return out;
}

export type KeadaanAkrual = {
  unit: UnitAkrual;
  nomor: string;
  targetSen: number;
  saldoSen: number;
  generasi: number;
  /** Date of the receipt's own (first) journal, "YYYY-MM-DD" WIB. */
  tanggal: string;
};

/**
 * What each receipt's unbilled balance is and should be. A receipt whose own journal is missing is left
 * out: nothing is owed on the ledger yet, and the journal sweep posts it first.
 */
export async function keadaanAkrual(units: readonly UnitAkrual[], db: Db = prisma): Promise<KeadaanAkrual[]> {
  const out: KeadaanAkrual[] = [];
  const saldo = await saldoAkrual(db, units);
  for (const bagian of potong(units, 500)) {
    const grnIds = bagian.filter((u) => u.jenis === "GRN").map((u) => u.id);
    const stepIds = bagian.filter((u) => u.jenis === "WO_STEP").map((u) => u.id);
    const tagihan = await bacaTagihanSumber(db, bagian);
    const nilai = await nilaiBelumDitagih(db, [...tagihan.values()]);
    const tanggal = new Map<string, string>();
    const sisa = new Map<string, number>();

    if (grnIds.length > 0) {
      const jurnal = await db.journal.findMany({
        where: { sourceType: "GRN", sourceId: { in: grnIds }, status: "POSTED" },
        select: { sourceId: true, date: true },
      });
      for (const j of jurnal) tanggal.set(kunciUnit({ jenis: "GRN", id: j.sourceId! }), wib(j.date));
      for (const [id, n] of await sisaHutangPerGrn(grnIds, db)) sisa.set(kunciUnit({ jenis: "GRN", id }), n);
    }
    if (stepIds.length > 0) {
      const steps = await db.workOrderStep.findMany({
        where: { id: { in: stepIds } },
        select: { id: true, woId: true, wo: { select: { receipts: { select: { id: true, qtyAccepted: true, serviceCost: true } } } } },
      });
      const receiptIds = [...new Set(steps.flatMap((s) => s.wo.receipts.map((r) => r.id)))];
      const jurnal = new Map(
        (
          await db.journal.findMany({
            where: { sourceType: "FG_RECEIPT", sourceId: { in: receiptIds }, status: "POSTED" },
            select: { sourceId: true, date: true },
          })
        ).map((j) => [j.sourceId!, wib(j.date)]),
      );
      const ledger = new Map(
        (await daftarHutangJasa({ woIds: [...new Set(steps.map((s) => s.woId))] }, db)).flatMap((p) => p.langkah.map((l) => [l.stepId, sen(l.sisa)] as const)),
      );
      for (const s of steps) {
        const berjasa = s.wo.receipts.filter((r) => Number(r.qtyAccepted) > 0 && Number(r.serviceCost ?? 0) > 0);
        if (berjasa.length === 0 || berjasa.some((r) => !jurnal.has(r.id))) continue;
        const k = kunciUnit({ jenis: "WO_STEP", id: s.id });
        tanggal.set(k, berjasa.map((r) => jurnal.get(r.id)!).sort()[0]!);
        sisa.set(k, ledger.get(s.id) ?? 0);
      }
    }

    for (const u of bagian) {
      const k = kunciUnit(u);
      const dok = kunciDokumenHutang(u.jenis, u.id);
      const t = tagihan.get(dok);
      const tgl = tanggal.get(k);
      if (!t || !tgl) continue;
      const s = saldo.get(k) ?? { saldoSen: 0, generasi: 0 };
      out.push({
        unit: u,
        nomor: t.nomor,
        targetSen: t.mati ? 0 : targetBelumTertagih(nilai.get(dok)?.totalSen ?? 0, sisa.get(k) ?? 0),
        saldoSen: s.saldoSen,
        generasi: s.generasi,
        tanggal: tgl,
      });
    }
  }
  return out;
}

/** The dated accrual history of a receipt that has none yet, ending on its live figure. */
export async function riwayatUnit(k: KeadaanAkrual, db: Db = prisma): Promise<GerakAkrual[]> {
  const { unit } = k;
  const grn = unit.jenis === "GRN";
  const rinci = (await rincianLunasPerSumber(db, { grnIds: grn ? [unit.id] : [], woStepIds: grn ? [] : [unit.id] })).get(
    kunciDokumenHutang(unit.jenis, unit.id),
  );
  if (!rinci) return [];
  const kejadian: KejadianAkrual[] = [];
  const [bills, bebas, bayar] = await Promise.all([
    db.vendorBillLine.findMany({
      where: { ...(grn ? { grnId: unit.id } : { woStepId: unit.id }), bill: { status: { not: "VOID" } } },
      select: { itemId: true, variantSku: true, qty: true, bill: { select: { billDate: true } } },
    }),
    db.supplierInvoiceWaiver.findMany({
      where: { sourceType: unit.jenis, sourceId: unit.id, cancelledAt: null },
      select: { itemId: true, variantSku: true, qty: true, createdAt: true },
    }),
    db.supplierPaymentAllocation.findMany({
      where: { targetType: unit.jenis, targetId: unit.id, payment: SARING_PEMBAYARAN_DOKUMEN },
      select: { amount: true, payment: { select: { date: true } } },
    }),
  ]);
  const key = (r: { itemId: string | null; variantSku: string | null }) => (grn ? grnLineKey(r.itemId ?? "", r.variantSku) : "");
  for (const b of bills) kejadian.push({ tanggal: wib(b.bill.billDate), jenis: "TAGIH", key: key(b), qty: Number(b.qty) });
  for (const w of bebas) kejadian.push({ tanggal: wib(w.createdAt), jenis: "BEBAS", key: key(w), qty: Number(w.qty) });
  for (const b of bayar) kejadian.push({ tanggal: wib(b.payment.date), jenis: "BAYAR", sen: sen(b.amount) });

  let tanggalSisa = hariIniWib();
  if (grn) {
    for (const [kunci, qty] of rinci.qtyPerKunci) kejadian.push({ tanggal: k.tanggal, jenis: "TERIMA", key: kunci, qty });
    const [retur, g] = await Promise.all([
      db.vendorReturn.findMany({ where: { grnId: unit.id, status: "COMPLETED" }, select: { lines: true, completedAt: true, createdAt: true } }),
      db.gRN.findUnique({ where: { id: unit.id }, select: { ownerDeclinedAt: true, po: { select: { paidAt: true } } } }),
    ]);
    for (const r of retur) {
      for (const l of readGrnLines(r.lines)) {
        kejadian.push({ tanggal: wib(r.completedAt ?? r.createdAt), jenis: "RETUR", key: l.key, qty: l.qty });
      }
    }
    const akhir = g?.ownerDeclinedAt ?? g?.po?.paidAt;
    if (akhir) tanggalSisa = wib(akhir);
  } else {
    const step = await db.workOrderStep.findUnique({
      where: { id: unit.id },
      select: { wo: { select: { receipts: { where: { serviceCost: { not: null } }, select: { receivedAt: true, qtyAccepted: true } } } } },
    });
    for (const r of step?.wo.receipts ?? []) {
      const t = wib(r.receivedAt);
      kejadian.push({ tanggal: t < k.tanggal ? k.tanggal : t, jenis: "TERIMA", key: "", qty: Number(r.qtyAccepted) });
    }
  }
  return riwayatAkrual({ perPotongSen: rinci.perPotongSen, kejadian, targetAkhirSen: k.targetSen, tanggalSisa });
}

/** Posts the moves as one unit; false when another writer got there first (the caller reads again). */
async function postingGerak(k: KeadaanAkrual, gerak: readonly GerakAkrual[], olehUserId: string): Promise<boolean> {
  return runSerializable(async (tx) => {
    const kini = (await saldoAkrual(tx, [k.unit])).get(kunciUnit(k.unit)) ?? { saldoSen: 0, generasi: 0 };
    if (kini.generasi !== k.generasi) return false;
    let gen = kini.generasi;
    for (const g of gerak) {
      gen += 1;
      const nilai = Math.abs(g.deltaSen) / 100;
      const naik = g.deltaSen > 0;
      const r = await generateAutoJournal(
        tx,
        SUMBER_AKRUAL_UTANG,
        `${kunciUnit(k.unit)}#${gen}`,
        [
          { role: naik ? "AP" : "AP_UNBILLED", debit: nilai, credit: 0, ...(naik ? {} : { memo: MEMO_BELUM_TERTAGIH }) },
          { role: naik ? "AP_UNBILLED" : "AP", debit: 0, credit: nilai, ...(naik ? { memo: MEMO_BELUM_TERTAGIH } : {}) },
        ],
        {
          date: parseDateOnly(g.tanggal) ?? new Date(),
          description: naik ? `Hutang belum tertagih ${k.nomor}` : `Pengakuan hutang usaha ${k.nomor}`,
          postedById: olehUserId,
        },
      );
      if (!r.ok) throw new Error(`Jurnal akrual utang ${k.nomor} gagal (${r.code})`);
      if (!r.created) throw new Error(`Jurnal akrual utang ${k.nomor} #${gen} sudah ada`);
    }
    return true;
  });
}

export type RencanaAkrual = { keadaan: KeadaanAkrual; gerak: GerakAkrual[] };

/**
 * The moves still missing. A receipt with accrual journals gets one move dated today. One without any
 * gets its whole dated history, but only when `bolehPertama` (a receipt just posted, the restating
 * script, or everything once the past is restated); otherwise it is an old receipt still waiting for
 * the script, and touching it here would date its past on today.
 */
export async function rencanaAkrual(units: readonly UnitAkrual[], opsi: { bolehPertama: boolean }, db: Db = prisma): Promise<RencanaAkrual[]> {
  const out: RencanaAkrual[] = [];
  for (const k of await keadaanAkrual(units, db)) {
    if (k.generasi > 0) {
      if (k.targetSen !== k.saldoSen) out.push({ keadaan: k, gerak: [{ tanggal: hariIniWib(), deltaSen: k.targetSen - k.saldoSen }] });
    } else if (opsi.bolehPertama) {
      const gerak = await riwayatUnit(k, db);
      if (gerak.length > 0) out.push({ keadaan: k, gerak });
    }
  }
  return out;
}

const MAKS_COBA = 3;

/** Brings the receipts' unbilled balances to where they belong; returns the number of journals posted. */
export async function selaraskanAkrual(units: readonly UnitAkrual[], olehUserId: string, opsi: { bolehPertama?: boolean } = {}): Promise<number> {
  if (units.length === 0 || !(await akrualAktif())) return 0;
  const bolehPertama = opsi.bolehPertama === true || (await riwayatSudahDisusun());
  let sisa = [...new Map(units.map((u) => [kunciUnit(u), u])).values()];
  let jumlah = 0;
  for (let i = 0; i < MAKS_COBA && sisa.length > 0; i++) {
    const ulang: UnitAkrual[] = [];
    for (const r of await rencanaAkrual(sisa, { bolehPertama })) {
      if (await postingGerak(r.keadaan, r.gerak, olehUserId)) jumlah += r.gerak.length;
      else ulang.push(r.keadaan.unit);
    }
    sisa = ulang;
  }
  if (sisa.length > 0) throw new Error(`Akrual utang ${sisa.map(kunciUnit).join(", ")} terus berubah saat diselaraskan`);
  return jumlah;
}
