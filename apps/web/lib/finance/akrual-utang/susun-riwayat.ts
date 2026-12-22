import { prisma } from "@elorae/db";
import type { GerakAkrual, UnitAkrual } from "./aturan";
import { akrualAktif, KUNCI_RIWAYAT_DISUSUN, rencanaAkrual, selaraskanAkrual } from "./selaras";

/**
 * Restates every receipt booked before the accrual existed (#600: no cutover, from the first receipt).
 * Each gets its own dated history — accrued on its receipt date, moved on each bill's, return's or
 * payment's date. Posted journals are never touched, and a rerun finds nothing left.
 */

export type BarisRiwayat = { unit: UnitAkrual; nomor: string; gerak: GerakAkrual[]; saldoAkhirSen: number };
export type LaporanRiwayat = {
  aktif: boolean;
  penerimaan: number;
  baris: BarisRiwayat[];
  /** "YYYY-MM" → net amount moved into (+) or out of (−) "Hutang yang belum tertagih" that month. */
  perBulanSen: Map<string, number>;
  /** Months of the plan that are closed: their journals would shift to the next open month. */
  bulanTertutup: string[];
  jurnalDiposting: number;
};

async function semuaUnit(): Promise<UnitAkrual[]> {
  const [grn, langkah] = await Promise.all([
    prisma.journal.findMany({ where: { sourceType: "GRN", status: "POSTED", sourceId: { not: null } }, select: { sourceId: true }, orderBy: [{ date: "asc" }, { id: "asc" }] }),
    prisma.workOrderStep.findMany({
      where: { wo: { receipts: { some: { serviceCost: { gt: 0 } } } } },
      select: { id: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  return [...grn.map((j) => ({ jenis: "GRN" as const, id: j.sourceId! })), ...langkah.map((s) => ({ jenis: "WO_STEP" as const, id: s.id }))];
}

export async function susunRiwayatAkrual(o: {
  terapkan: boolean;
  olehUserId: string | null;
  /** Limits the run; a spec must pass it. A limited run never marks the past as restated. */
  units?: UnitAkrual[];
}): Promise<LaporanRiwayat> {
  const kosong: LaporanRiwayat = { aktif: false, penerimaan: 0, baris: [], perBulanSen: new Map(), bulanTertutup: [], jurnalDiposting: 0 };
  if (!(await akrualAktif())) return kosong;
  const units = o.units ?? (await semuaUnit());
  const baris: BarisRiwayat[] = [];
  const perBulanSen = new Map<string, number>();
  for (let i = 0; i < units.length; i += 200) {
    for (const r of await rencanaAkrual(units.slice(i, i + 200), { bolehPertama: true })) {
      baris.push({ unit: r.keadaan.unit, nomor: r.keadaan.nomor, gerak: r.gerak, saldoAkhirSen: r.keadaan.targetSen });
      for (const g of r.gerak) {
        const bulan = g.tanggal.slice(0, 7);
        perBulanSen.set(bulan, (perBulanSen.get(bulan) ?? 0) + g.deltaSen);
      }
    }
  }
  const tertutup = new Set(
    (await prisma.accountingPeriod.findMany({ where: { status: "CLOSED" }, select: { year: true, month: true } })).map(
      (p) => `${p.year}-${String(p.month).padStart(2, "0")}`,
    ),
  );
  const laporan: LaporanRiwayat = {
    aktif: true,
    penerimaan: units.length,
    baris,
    perBulanSen,
    bulanTertutup: [...perBulanSen.keys()].filter((b) => tertutup.has(b)).sort(),
    jurnalDiposting: 0,
  };
  if (!o.terapkan) return laporan;
  if (!o.olehUserId) throw new Error("Tidak ada admin sistem untuk memposting jurnalnya");
  if (laporan.bulanTertutup.length > 0) {
    throw new Error(`Bulan ${laporan.bulanTertutup.join(", ")} sudah ditutup. Minta Keuangan membukanya dulu supaya jurnalnya memakai tanggal asli.`);
  }
  for (const b of baris) laporan.jurnalDiposting += await selaraskanAkrual([b.unit], o.olehUserId, { bolehPertama: true });
  if (!o.units) {
    await prisma.systemSetting.upsert({
      where: { key: KUNCI_RIWAYAT_DISUSUN },
      create: { key: KUNCI_RIWAYAT_DISUSUN, value: "true" },
      update: { value: "true" },
    });
  }
  return laporan;
}
