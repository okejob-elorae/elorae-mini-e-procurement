// Sumber sapuan "akrual utang belum selaras" (#600). Diimpor oleh `lib/finance/sapuan/semua.ts`.
import { prisma } from "@elorae/db";
import { daftarkanSumberSapuan, type DokumenTanpaJurnal, type OpsiCariSapuan } from "@/lib/finance/sapuan/registri";
import { parseDateOnly } from "@/lib/date-only";
import { kunciUnit, SUMBER_AKRUAL_UTANG, type UnitAkrual } from "./aturan";
import { akrualAktif, rencanaAkrual, riwayatSudahDisusun, selaraskanAkrual } from "./selaras";

const bacaKunci = (id: string): UnitAkrual | null => {
  const [jenis, ...sisa] = id.split("|");
  const dok = sisa.join("|");
  return (jenis === "GRN" || jenis === "WO_STEP") && dok ? { jenis, id: dok } : null;
};

/** Receipts dated in the range whose accrual is behind. `id` = `<jenis>|<id>`, without a generation. */
export async function cariAkrualBelumSelaras(opsi: OpsiCariSapuan): Promise<DokumenTanpaJurnal[]> {
  if (!(await akrualAktif())) return [];
  const rentang = { gte: opsi.sejak, lte: opsi.sampai };
  const units: UnitAkrual[] = opsi.ids
    ? opsi.ids.map(bacaKunci).filter((u): u is UnitAkrual => u !== null)
    : [
        ...(await prisma.gRN.findMany({ where: { grnDate: rentang }, select: { id: true }, orderBy: { grnDate: "asc" } })).map((g) => ({ jenis: "GRN" as const, id: g.id })),
        ...(
          await prisma.workOrderStep.findMany({
            where: { wo: { receipts: { some: { receivedAt: rentang, serviceCost: { gt: 0 } } } } },
            select: { id: true },
            orderBy: { id: "asc" },
          })
        ).map((s) => ({ jenis: "WO_STEP" as const, id: s.id })),
      ];
  const out: DokumenTanpaJurnal[] = [];
  const bolehPertama = await riwayatSudahDisusun();
  for (let i = 0; i < units.length && out.length < opsi.batas; i += 200) {
    for (const r of await rencanaAkrual(units.slice(i, i + 200), { bolehPertama })) {
      if (out.length >= opsi.batas) break;
      out.push({ id: kunciUnit(r.keadaan.unit), tanggal: parseDateOnly(r.keadaan.tanggal) ?? new Date(), label: r.keadaan.nomor });
    }
  }
  return out;
}

daftarkanSumberSapuan({
  sourceType: SUMBER_AKRUAL_UTANG,
  label: "Akrual utang belum tertagih",
  cariTanpaJurnal: cariAkrualBelumSelaras,
  async posting(id, olehUserId) {
    const unit = bacaKunci(id);
    if (!unit) return { ok: false, code: "NOTHING_TO_POST" };
    const jumlah = await selaraskanAkrual([unit], olehUserId);
    const j = await prisma.journal.findFirst({
      where: { sourceType: SUMBER_AKRUAL_UTANG, sourceId: { startsWith: `${id}#` } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    // A hook may have caught up first. NOTHING_TO_POST would hide this receipt from the closing check for good.
    return j ? { ok: true, journalId: j.id, created: jumlah > 0 } : { ok: false, code: "NOTHING_TO_POST" };
  },
});
