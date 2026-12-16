import { JournalError, konsiTransferKeyForLine, postJournal, prisma, type Prisma, type PrismaClient } from "@elorae/db";
import type { PostingRole } from "@/lib/constants/journal-roles";
import { generateAutoJournal, type AutoJournalLine } from "@/lib/finance/journal";
import { KANAL_JURNAL, type KanalJurnal } from "@/lib/finance/journals/kanal";
import { resolveAccount, UnmappedRoleError } from "@/lib/finance/journals/mapping";
import { gabungBaris, keSen, type BarisBertanda } from "@/lib/finance/lapangan/aturan";
import { bacaBahanRetur } from "@/lib/finance/lapangan/jurnal";
import { selaraskanJurnal, type HasilSelaras, type SasaranDokumen } from "@/lib/finance/lapangan/selaras";
import { bacaPengaturanPpn } from "@/lib/finance/pajak/ppn-pengaturan";
import { readGlCutover } from "@/lib/finance/sales/sweep";
import { gerakStokPerDokumen } from "@/lib/inventory/kartu-stok-queries";
import { hitungKreditRetur } from "@/lib/purchase-orders/kredit-retur";
import { kurangPerBarang } from "@/lib/receivables/selisih-retur";
import { REF_KOMISI_KONSI, REF_KOMISI_SPG_PUTUS } from "@/lib/spg/hilang";
import { parseVendorReturnLines } from "@/lib/vendor-returns/baris-retur";
import {
  akhirBulanWib,
  bacaIdKomisiSpg,
  bacaPeriode,
  barisBarangHilang,
  barisBarangHilangGudang,
  barisBayarBiayaPerjalanan,
  barisBayarKomisiSpg,
  barisBayarTambahanSpg,
  barisBiayaPerjalanan,
  barisGudangRusak,
  barisKomisi,
  barisPindahKonsi,
  barisPindahKonsiPengiriman,
  barisPemulihanKlaim,
  barisPenerimaanUtangSpg,
  barisPotongSales,
  barisReturKonsi,
  barisReturPemasok,
  barisSiklusKonsi,
  barisStokManual,
  idKomisiSpg,
  keBarisJurnalOperasional,
  nilaiBiayaKonsi,
  SUMBER_OPERASIONAL,
  tanggalPeriode,
  type KeputusanRusak,
  type SumberOperasional,
} from "./aturan";
import { biayaSatuanKonsi, petaBiaya } from "./biaya-konsi";
import { nilaiKeluarGerak } from "./nilai-rusak-queries";

/*
 * Penulis jurnal OPERASIONAL — KHUSUS SERVER. Aturan barisnya murni di
 * `aturan.ts`. Dipanggil SESUDAH dokumennya di-commit (kait `kait.ts`,
 * sapuan, tombol posting ulang di Keuangan → Rekonsiliasi persediaan);
 * tidak pernah dari dalam transaksi dokumennya, dan tidak pernah mengubah
 * dokumennya — hanya membaca.
 *
 * DUA BENTUK:
 * - SEKALI POSTING (`postSekali`): dokumen yang tidak berubah lagi sesudah
 *   sah (kiriman titipan, pindah barang konsinyasi per pengiriman, pesanan
 *   konsinyasi lama yang stoknya pindah saat disetujui, retur lapangan toko
 *   konsinyasi disetujui, pembayaran gaji/komisi — termasuk koreksi komisi SPG
 *   yang diterapkan padanya —, potongan beban sales,
 *   keputusan gudang rusak, penyesuaian stok manual, retur pemasok selesai,
 *   biaya perjalanan disetujui/dibayar).
 * - DISELARASKAN (`selaraskanJurnal`, generasi `<id>`, `<id>#2`, …): dokumen
 *   yang keadaannya bisa berubah sesudah dijurnal — siklus konsinyasi (kunci
 *   dibuka/dikunci ulang), gaji SPG konsinyasi per siklus, pembayaran toko
 *   (dibatalkan), komisi SPG toko putus per toko × bulan (ditetapkan ulang),
 *   barang hilang (keputusan dibatalkan), hitungan retur toko konsinyasi
 *   (dipindah toko). Jurnal TIDAK pernah diubah atau dihapus.
 *
 * GERBANG TANGGAL MULAI sama dengan jurnal lapangan: dokumen sebelum
 * `finance.glCutoverDate` tidak dijurnal (masuk saldo awal); tanpa tanggal
 * mulai tidak ada yang dijurnal. Jurnal yang sudah ada tetap diselaraskan.
 */

type Klien = PrismaClient | Prisma.TransactionClient;

export type KodeGagalOperasional =
  | "UNMAPPED_ROLE"
  | "UNBALANCED"
  /** Nilai nol / dokumen bukan untuk dijurnal — tidak ada yang dijurnal. */
  | "NOTHING_TO_POST"
  /** Belum boleh dijurnal: sebelum tanggal mulai buku besar, atau belum final. */
  | "BELUM_BERLAKU"
  | "GL_CUTOVER_NOT_CONFIGURED"
  /** Nilai barang yang bergerak tidak ditemukan di kartu stok. */
  | "BIAYA_TIDAK_DIKETAHUI";

export type HasilJurnalOperasional =
  | { ok: true; journalId: string | null; created: boolean }
  | { ok: false; code: KodeGagalOperasional; role?: string; detail?: string };

/** Kode yang bukan kegagalan — tidak menulis `JOURNAL_PENDING`. */
export const KODE_BUKAN_GAGAL_OPERASIONAL: ReadonlySet<KodeGagalOperasional> = new Set([
  "NOTHING_TO_POST",
  "BELUM_BERLAKU",
  "GL_CUTOVER_NOT_CONFIGURED",
]);

const angka = (v: unknown): number => Number(v ?? 0);

function bolehMulai(mulai: Date | null, tanggal: Date): boolean {
  return mulai !== null && tanggal.getTime() >= mulai.getTime();
}

function dariSelaras(r: HasilSelaras, adaCutover: boolean): HasilJurnalOperasional {
  if (r.ok) return { ok: true, journalId: r.journalId, created: r.berubah };
  if (r.code === "BELUM_BERLAKU") return { ok: false, code: adaCutover ? "BELUM_BERLAKU" : "GL_CUTOVER_NOT_CONFIGURED" };
  return { ok: false, code: r.code, ...(r.role ? { role: r.role } : {}) };
}

/** Nilai satu penyesuaian stok (qty × harga rata-rata saat itu), selalu positif. */
function nilaiPenyesuaian(a: { qtyChange: unknown; prevAvgCost: unknown }): number {
  return Math.abs(angka(a.qtyChange)) * angka(a.prevAvgCost);
}

// ── Posting ─────────────────────────────────────────────────────────────────

/**
 * Seperti `generateAutoJournal`, tetapi peran tertentu boleh diganti akun
 * pilihan (rekening kas/bank yang dipilih saat membayar). Tanpa pengganti =
 * `generateAutoJournal` persis.
 */
export async function postJurnalOperasional(
  client: Klien,
  sourceType: string,
  sourceId: string,
  lines: AutoJournalLine[],
  meta: { date: Date; description: string; postedById: string },
  akunGanti: Partial<Record<PostingRole, string>> = {},
): Promise<{ ok: true; journalId: string; created: boolean } | { ok: false; code: "UNMAPPED_ROLE" | "UNBALANCED" | "NOTHING_TO_POST"; role?: string }> {
  if (Object.keys(akunGanti).length === 0) return generateAutoJournal(client, sourceType, sourceId, lines, meta);
  if (lines.length === 0) return { ok: false, code: "NOTHING_TO_POST" };
  const akun = new Map<PostingRole, string>();
  try {
    for (const role of new Set(lines.map((l) => l.role))) akun.set(role, akunGanti[role] ?? (await resolveAccount(role, client)));
  } catch (e) {
    if (e instanceof UnmappedRoleError) return { ok: false, code: "UNMAPPED_ROLE", role: e.role };
    throw e;
  }
  try {
    const r = await postJournal(client, {
      source: { type: sourceType, id: sourceId },
      date: meta.date,
      description: meta.description,
      postedById: meta.postedById,
      closedPeriod: "shift",
      lines: lines.map((l) => ({
        chartAccountId: akun.get(l.role)!,
        debit: l.debit,
        credit: l.credit,
        ...(l.memo ? { memo: l.memo } : {}),
        ...(l.channel ? { channel: l.channel } : {}),
        ...(l.storeId ? { storeId: l.storeId } : {}),
      })),
    });
    return { ok: true, journalId: r.journalId, created: r.created };
  } catch (e) {
    if (e instanceof JournalError && e.code === "UNBALANCED") return { ok: false, code: "UNBALANCED" };
    throw e;
  }
}

type BahanSekali = {
  tanggal: Date;
  deskripsi: string;
  baris?: BarisBertanda[];
  /** Dokumen belum bisa dijurnal (biaya tidak diketahui, belum final). */
  gagal?: { code: KodeGagalOperasional; detail?: string };
  dppMasukan?: number;
  akunGanti?: Partial<Record<PostingRole, string>>;
};

/**
 * Jurnal sekali posting, idempoten per (sourceType, id dokumen). `muat`
 * mengembalikan null bila dokumennya tidak ada / bukan untuk dijurnal.
 */
async function postSekali(
  client: Klien,
  sourceType: SumberOperasional,
  id: string,
  postedById: string,
  muat: () => Promise<BahanSekali | null>,
): Promise<HasilJurnalOperasional> {
  const ada = await client.journal.findUnique({ where: { sourceType_sourceId: { sourceType, sourceId: id } }, select: { id: true } });
  if (ada) return { ok: true, journalId: ada.id, created: false };
  const b = await muat();
  if (!b) return { ok: false, code: "NOTHING_TO_POST" };
  const mulai = await readGlCutover();
  if (!mulai) return { ok: false, code: "GL_CUTOVER_NOT_CONFIGURED" };
  if (!bolehMulai(mulai, b.tanggal)) return { ok: false, code: "BELUM_BERLAKU" };
  if (b.gagal) return { ok: false, code: b.gagal.code, ...(b.gagal.detail ? { detail: b.gagal.detail } : {}) };
  const baris = gabungBaris(b.baris ?? []);
  if (baris.length === 0) return { ok: false, code: "NOTHING_TO_POST" };
  const r = await postJurnalOperasional(
    client,
    sourceType,
    id,
    keBarisJurnalOperasional(baris, { dppMasukan: b.dppMasukan }),
    { date: b.tanggal, description: b.deskripsi, postedById },
    b.akunGanti,
  );
  if (r.ok) return { ok: true, journalId: r.journalId, created: r.created };
  return { ok: false, code: r.code, ...(r.role ? { role: r.role } : {}) };
}

async function selaras(
  sourceType: SumberOperasional,
  entityId: string,
  postedById: string,
  susun: (tx: Prisma.TransactionClient, terposting: BarisBertanda[], mulai: Date | null) => Promise<SasaranDokumen>,
): Promise<HasilJurnalOperasional> {
  const mulai = await readGlCutover();
  const r = await selaraskanJurnal({ sourceType, entityId, postedById, susun: (tx, terposting) => susun(tx, terposting, mulai) });
  return dariSelaras(r, mulai !== null);
}

// ── Konsinyasi: barang berangkat ke toko ────────────────────────────────────

/** Kunci penyesuaian stok satu baris kiriman titipan (`kirimTitipan`). */
export function kunciKirimTitipan(shipmentItemId: string): string {
  return `konsi-kirim-${shipmentItemId}`;
}

export function postJurnalKirimKonsi(shipmentId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.KIRIM_KONSI, shipmentId, postedById, async () => {
    const s = await client.consignmentShipment.findUnique({
      where: { id: shipmentId },
      select: { noKirim: true, storeId: true, shippedAt: true, store: { select: { name: true } }, items: { select: { id: true } } },
    });
    if (!s) return null;
    const adj = s.items.length
      ? await client.stockAdjustment.findMany({
          where: { source: "KONSI_TRANSFER", idempotencyKey: { in: s.items.map((i) => kunciKirimTitipan(i.id)) } },
          select: { qtyChange: true, prevAvgCost: true, item: { select: { type: true } } },
        })
      : [];
    return {
      tanggal: s.shippedAt,
      deskripsi: `Kiriman titipan ${s.noKirim} ke ${s.store.name}`,
      baris: barisPindahKonsi({ storeId: s.storeId, keluar: adj.map((a) => ({ tipeBarang: a.item.type, nilai: nilaiPenyesuaian(a) })) }),
    };
  });
}

/**
 * Pesanan konsinyasi LAMA yang stoknya pindah saat disetujui, lewat penulis
 * berkunci `konsi-transfer-line-<baris>` (`transferKonsiFieldSalesOrder`, kini
 * tanpa pemanggil). Persetujuan sekarang hanya mencadangkan; stoknya pindah per
 * pengiriman dan dijurnal `postJurnalPindahKonsi`.
 *
 * Kedua sumber tidak pernah menjurnal barang yang sama: yang ini hanya membaca
 * penyesuaian stok BERKUNCI itu, yang tidak pernah ditulis `issueKonsiTransfer`
 * (penyesuaiannya tanpa kunci) dan tidak pernah membuat `KonsiTransfer`; yang
 * per pengiriman hanya membaca `KonsiTransferLine`. Satu baris pesanan pun tidak
 * bisa lewat keduanya — `issueKonsiTransfer` menuntut cadangan RESERVED,
 * sedangkan penulis lama hanya memindahkan baris TANPA cadangan dan menandainya
 * dengan cadangan CONSUMED.
 */
export function postJurnalPesananKonsi(orderId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.PESANAN_KONSI, orderId, postedById, async () => {
    const o = await client.fieldSalesOrder.findUnique({
      where: { id: orderId },
      select: { orderNo: true, orderType: true, approvedAt: true, storeId: true, store: { select: { name: true } }, lines: { select: { id: true } } },
    });
    if (!o || o.orderType !== "KONSI" || !o.approvedAt) return null;
    const adj = o.lines.length
      ? await client.stockAdjustment.findMany({
          where: { source: "KONSI_TRANSFER", idempotencyKey: { in: o.lines.map((l) => konsiTransferKeyForLine(l.id)) } },
          select: { qtyChange: true, prevAvgCost: true, item: { select: { type: true } } },
        })
      : [];
    return {
      tanggal: o.approvedAt,
      deskripsi: `Kiriman konsinyasi ${o.orderNo} ke ${o.store.name}`,
      baris: barisPindahKonsi({ storeId: o.storeId, keluar: adj.map((a) => ({ tipeBarang: a.item.type, nilai: nilaiPenyesuaian(a) })) }),
    };
  });
}

/**
 * Barang pesanan konsinyasi pindah ke toko saat PENGIRIMAN SELESAI: satu
 * `KonsiTransfer` per pengiriman (`issueKonsiTransfer`), jadi pesanan yang
 * dikirim 60 lalu 40 dijurnal dua kali, masing-masing pada hari barangnya
 * pindah (`createdAt` transfernya, ditulis di transaksi penyelesaiannya — sama
 * dengan saat kartu stoknya bergerak).
 *   DR INVENTORY_CONSIGNMENT / CR persediaan gudang (per tipe barang)
 * Nilai = Σ qty × `unitCost` baris transfer (harga rata-rata gudang saat pindah),
 * sama dengan nilai keluar kartu stok gudang utama dokumen itu. Transfer lama
 * yang dibuat saat persetujuan (sebelum ada pengiriman) ikut dijurnal dengan
 * cara yang sama; tanggalnya jatuh sebelum tanggal mulai buku besar.
 *
 * Transfer KONFIRMASI SAMPAI pesanan konsinyasi lama (`oldOrderArrival`, tanpa
 * pengiriman) juga satu jurnal per transfer, bertanggal konfirmasinya, dengan
 * gerbang tanggal mulai yang sama. Barisnya yang barangnya sudah diopname di
 * gudang sendiri sesudah pesanan disetujui (`mainCountedByOpnameId`) tidak
 * memotong kartu stok gudang, jadi mengkredit INVENTORY_VARIANCE — akun yang
 * sudah didebit jurnal opname itu — bukan persediaan gudang.
 */
export function postJurnalPindahKonsi(transferId: string, postedById: string, _client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return selaraskanJurnalPindahKonsi(transferId, postedById);
}

/**
 * Jurnal pindah barang konsinyasi, DISELARASKAN bergenerasi (`<id>`, `<id>#2`, …, R18): sasarannya
 * Σ (qty − returnedQty) × `unitCost` baris transfer — yang benar-benar meninggalkan gudang dan
 * tidak kembali. Penolakan di pintu dan "tidak jadi dikirim" menurunkannya; transfer yang
 * DIBATALKAN bersasaran kosong (seluruh jurnalnya dibalik). Generasi pertama digerbang tanggal
 * mulai buku besar pada tanggal transfernya; generasi berikutnya bertanggal saat berubah.
 */
export async function selaraskanJurnalPindahKonsi(transferId: string, postedById: string): Promise<HasilJurnalOperasional> {
  return selaras(SUMBER_OPERASIONAL.PINDAH_KONSI, transferId, postedById, (tx, _t, mulai) => sasaranPindahKonsi(tx, transferId, mulai));
}

/**
 * Sasaran jurnal pindah barang konsinyasi satu transfer. Satu penyusun untuk penyelarasnya dan
 * pencari jurnal yang tertinggal dari keadaan transfernya (`cariPindahKonsiTertinggal` di
 * `sapuan.ts`), jadi yang dicari = yang akan diposting.
 */
export async function sasaranPindahKonsi(tx: Klien, transferId: string, mulai: Date | null): Promise<SasaranDokumen> {
  const t = await tx.konsiTransfer.findUnique({
    where: { id: transferId },
    select: {
      docNo: true,
      storeId: true,
      status: true,
      createdAt: true,
      adjustedAt: true,
      cancelledAt: true,
      store: { select: { name: true } },
      order: { select: { orderNo: true } },
      oldOrderArrival: true,
      lines: { select: { qty: true, returnedQty: true, unitCost: true, mainCountedByOpnameId: true, item: { select: { type: true } } } },
    },
  });
  if (!t) return { sasaran: [], bolehMulai: false, tanggal: new Date(), deskripsi: `Pindah barang konsinyasi ${transferId}` };
  const deskripsi = t.oldOrderArrival
    ? `Barang pesanan konsinyasi lama ${t.order.orderNo} sampai di ${t.store.name} (${t.docNo})`
    : `Pindah barang konsinyasi ${t.docNo} (${t.order.orderNo}) ke ${t.store.name}`;
  const batal = t.status === "CANCELLED";
  return {
    sasaran: batal
      ? []
      : barisPindahKonsiPengiriman({
          storeId: t.storeId,
          baris: t.lines.map((l) => ({
            qty: angka(l.qty) - l.returnedQty,
            unitCost: angka(l.unitCost),
            tipeBarang: l.item.type,
            // Hanya transfer konfirmasi sampai yang boleh membawa tanda ini (penulisnya menolak yang lain).
            sudahDiopname: t.oldOrderArrival && Boolean(l.mainCountedByOpnameId),
          })),
        }),
    bolehMulai: !batal && bolehMulai(mulai, t.createdAt),
    tanggal: t.cancelledAt ?? t.adjustedAt ?? t.createdAt,
    deskripsi,
  };
}

// ── Konsinyasi: barang kembali dari toko (NRI) ──────────────────────────────

/**
 * Barang yang KURANG dari nota toko pasangan hitungan ini, hanya bila beban selisihnya sudah
 * diputuskan (beban bernilai > 0 dengan `decidedAt`) dan hitungan asli sudah final. Hanya baris
 * yang menunjuk barang katalog. Hitungan susulan (tanpa pasangan) mengembalikan [].
 */
async function kurangDiputuskanNota(tx: Klien, nriId: string): Promise<Array<{ itemId: string; qty: number }>> {
  const nri = await tx.warehouseReturn.findUnique({
    where: { id: nriId },
    select: {
      status: true,
      items: { select: { itemId: true, variantSku: true, itemName: true, qty: true } },
      storeReturn: {
        select: {
          status: true,
          items: { select: { itemId: true, variantSku: true, itemName: true, qty: true } },
          followUps: { where: { status: "FINAL" }, select: { items: { select: { itemId: true, variantSku: true, itemName: true, qty: true } } } },
          charges: { where: { amount: { gt: 0 } }, select: { decidedAt: true } },
        },
      },
    },
  });
  const nota = nri?.storeReturn;
  if (!nri || nri.status !== "FINAL" || !nota || nota.status === "BATAL") return [];
  if (!nota.charges.some((c) => c.decidedAt !== null)) return [];
  const hitungan = [...nri.items, ...nota.followUps.flatMap((f) => f.items)];
  return kurangPerBarang(nota.items, hitungan)
    .filter((k) => k.itemId && k.qtyKurang > 0)
    .map((k) => ({ itemId: k.itemId as string, qty: k.qtyKurang }));
}

/** Biaya gudang rusak yang sudah dijurnal untuk dokumen ini (dibekukan sejak jurnal pertama). */
function rusakTerposting(terposting: readonly BarisBertanda[]): number | null {
  const sen = terposting.filter((b) => b.role === "INVENTORY_DAMAGED").reduce((s, b) => s + b.sen, 0);
  return sen === 0 ? null : sen / 100;
}

/**
 * Hitungan gudang (NRI) dari toko KONSINYASI — pasangan jurnal retur toko
 * putus milik `lib/finance/lapangan` (yang menghasilkan sasaran kosong untuk
 * toko konsinyasi, dan sebaliknya di sini). Hitungan yang dipindah toko dari
 * konsinyasi ke putus dibalik di sini dan dijurnal di sana.
 *
 * Hitungan yang BERPASANGAN dengan nota toko juga membawa barang yang KURANG dari nota itu begitu
 * bebannya diputuskan: nota toko sudah mengeluarkan seluruh klaim dari buku toko, sedangkan
 * persediaan konsinyasi di buku besar hanya dikredit sebesar yang dihitung gudang — sisanya hilang:
 *   DR LOSS_EXPENSE / CR INVENTORY_CONSIGNMENT (`barisBarangHilang`, biaya konsi saat dikirim).
 * Kurangnya = klaim − hitungan asli − setiap hitungan susulan yang final (`kurangPerBarang`, aturan
 * yang sama dengan `kurangReturPerToko`), jadi menyusut sendiri begitu barang susulan datang — sumber
 * ini bergenerasi; penulis selisih retur menyelaraskan ulang jurnal hitungan ASLI sesudah hitungan
 * susulan atau keputusan beban berubah.
 */
export async function selaraskanJurnalReturKonsi(nriId: string, postedById: string): Promise<HasilJurnalOperasional> {
  return selaras(SUMBER_OPERASIONAL.RETUR_KONSI, nriId, postedById, async (tx, terposting, mulai) => {
    const b = await bacaBahanRetur(tx, nriId);
    if (!b) return { sasaran: [], bolehMulai: false, tanggal: new Date(), deskripsi: `Retur toko konsinyasi ${nriId}` };
    const deskripsi = `Retur toko konsinyasi ${b.noNri}${b.noNrt ? ` (${b.noNrt})` : ""}${b.storeName ? ` — ${b.storeName}` : ""}`;
    if (!b.konsinyasi || !b.final) return { sasaran: [], bolehMulai: false, tanggal: b.tanggal, deskripsi };
    const items = await tx.warehouseReturnItem.findMany({ where: { warehouseReturnId: nriId }, select: { itemId: true, qty: true } });
    const biaya = await biayaSatuanKonsi(
      tx,
      items.flatMap((i) => (i.itemId ? [i.itemId] : [])),
      b.tanggal,
    );
    const sasaran = barisReturKonsi({
      storeId: b.storeId,
      stokLayak: b.stokLayak,
      rusak: rusakTerposting(terposting) ?? b.rusak,
      biayaKonsi: nilaiBiayaKonsi(items, petaBiaya(biaya)),
    });
    const kurang = await kurangDiputuskanNota(tx, nriId);
    if (b.storeId && kurang.length > 0) {
      const biayaKurang = await biayaSatuanKonsi(tx, kurang.map((k) => k.itemId), b.tanggal);
      sasaran.push(...barisBarangHilang({ storeId: b.storeId, biaya: nilaiBiayaKonsi(kurang, petaBiaya(biayaKurang)) }));
    }
    return { sasaran: gabungBaris(sasaran), bolehMulai: bolehMulai(mulai, b.tanggal), tanggal: b.tanggal, deskripsi };
  });
}

/**
 * Retur LAPANGAN (`FieldReturn`, versi tim) dari toko KONSINYASI yang sudah
 * disetujui: barang kembali dari toko ke gudang utama. Barang konsinyasi
 * didebit ke `INVENTORY_CONSIGNMENT` saat pengirimannya selesai, jadi barang
 * yang kembali harus mengkreditnya lagi — tanpa jurnal ini akun itu hanya
 * bertambah dan persediaan gudang kurang sebesar barang yang kembali.
 *   DR persediaan gudang (barang layak, nilai masuk kartu stok gudang utama)
 *   CR INVENTORY_CONSIGNMENT (yang keluar dari toko × biaya saat dikirim)
 *   selisih → INVENTORY_VARIANCE (`barisReturKonsi`)
 * Yang keluar dari toko = `creditedQty` setiap baris: angka yang sama yang
 * dikurangkan penyetujuannya dari stok toko (retur asal kantor sebagian sudah
 * saat diterima; jumlah bersihnya tetap `creditedQty`). Barang yang ditolak
 * gudang (`RejectedGoodsLedger`, tanpa nilai) dan kekurangan yang ditanggung
 * sales atau dihapus tidak masuk kartu stok, jadi biayanya jatuh ke selisih.
 * Retur yang sudah disetujui tidak berubah lagi (koreksi hitungan hanya sebelum
 * disetujui), jadi cukup sekali posting. Retur toko putus tidak dijurnal di sini.
 * Syarat menolak/bernilai di bawah ditiru `cariReturLapanganKonsiTanpaJurnal`
 * (`sapuan.ts`): ubah keduanya bersama.
 */
export function postJurnalReturLapanganKonsi(returnId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.RETUR_LAPANGAN_KONSI, returnId, postedById, async () => {
    const r = await client.fieldReturn.findUnique({
      where: { id: returnId },
      select: {
        docNo: true,
        status: true,
        approvedAt: true,
        storeId: true,
        store: { select: { name: true, termsType: true } },
        lines: { select: { id: true, itemId: true, creditedQty: true, sellableQty: true, rejectedQty: true } },
      },
    });
    if (!r || r.status !== "APPROVED" || !r.approvedAt || r.store.termsType !== "KONSI") return null;
    /*
     * Q25/P23: barang yang DITOLAK dari retur toko konsinyasi masuk Gudang Barang Rusak bernilai
     * qty × biaya konsinyasinya (`masukkanGudangRusakDariReturLapangan`). Nilai itu didebit ke
     * INVENTORY_DAMAGED, dan potongnya ikut keluar dari persediaan konsinyasi pada biaya yang sama.
     */
    const rusakGerak = await client.damagedStockMovement.findMany({
      where: { refType: "FieldReturnLine", refId: { in: r.lines.map((l) => l.id) } },
      select: { refId: true, value: true },
    });
    const barisRusak = new Set(rusakGerak.map((g) => g.refId));
    const nilaiRusak = rusakGerak.reduce((n, g) => n + angka(g.value), 0);
    const masuk = await client.stockLedgerEntry.findMany({
      where: { refType: "FieldReturn", refId: returnId, locationType: "MAIN" },
      select: { itemId: true, totalCost: true },
    });
    // Barang layak yang masuk gudang tanpa nilai tercatat tidak ditebak nol.
    const adaLayak = r.lines.some((l) => (l.sellableQty ?? 0) > 0);
    if (masuk.some((m) => m.totalCost === null) || (adaLayak && masuk.length === 0)) {
      return { tanggal: r.approvedAt, deskripsi: "", gagal: { code: "BIAYA_TIDAK_DIKETAHUI", detail: r.docNo } };
    }
    // Buku besar stok tidak berelasi ke Item: tipe barangnya dibaca terpisah.
    const tipeBarang = new Map<string, string>();
    const barangIds = [...new Set(masuk.map((m) => m.itemId))];
    if (barangIds.length) {
      for (const b of await client.item.findMany({ where: { id: { in: barangIds } }, select: { id: true, type: true } })) tipeBarang.set(b.id, b.type);
    }
    const keluar = r.lines.map((l) => ({ itemId: l.itemId, qty: (l.creditedQty ?? 0) + (barisRusak.has(l.id) ? (l.rejectedQty ?? 0) : 0) }));
    const biaya = await biayaSatuanKonsi(
      client,
      keluar.flatMap((l) => (l.qty > 0 ? [l.itemId] : [])),
      r.approvedAt,
    );
    return {
      tanggal: r.approvedAt,
      deskripsi: `Retur lapangan konsinyasi ${r.docNo} — ${r.store.name}`,
      baris: barisReturKonsi({
        storeId: r.storeId,
        stokLayak: masuk.map((m) => ({ tipeBarang: tipeBarang.get(m.itemId), nilai: angka(m.totalCost) })),
        rusak: nilaiRusak,
        biayaKonsi: nilaiBiayaKonsi(keluar, petaBiaya(biaya)),
      }),
    };
  });
}

// ── Konsinyasi: siklus dikunci ──────────────────────────────────────────────

export async function selaraskanJurnalSiklusKonsi(cycleId: string, postedById: string): Promise<HasilJurnalOperasional> {
  return selaras(SUMBER_OPERASIONAL.SIKLUS_KONSI, cycleId, postedById, async (tx, _t, mulai) => {
    const c = await tx.consignmentCycle.findUnique({
      where: { id: cycleId },
      select: {
        noKonsi: true,
        storeId: true,
        periodYear: true,
        periodMonth: true,
        lockedAt: true,
        promoBorneByElorae: true,
        lossChargedToStore: true,
        vatApplied: true,
        store: { select: { name: true, consignmentVat: true } },
        sold: { select: { itemId: true, qty: true, amount: true } },
      },
    });
    if (!c) return { sasaran: [], bolehMulai: false, tanggal: new Date(), deskripsi: `Siklus konsinyasi ${cycleId}` };
    const tanggal = tanggalPeriode(c.periodYear, c.periodMonth, c.lockedAt);
    const deskripsi = `Penjualan konsinyasi ${c.noKonsi} — ${c.store.name}`;
    if (!c.lockedAt) return { sasaran: [], bolehMulai: false, tanggal, deskripsi };
    const biaya = await biayaSatuanKonsi(
      tx,
      c.sold.flatMap((s) => (s.itemId ? [s.itemId] : [])),
      c.lockedAt,
    );
    const sasaran = barisSiklusKonsi({
      storeId: c.storeId,
      lakuResmi: c.sold.reduce((n, s) => n + angka(s.amount), 0),
      promoElorae: angka(c.promoBorneByElorae),
      bebanHilang: angka(c.lossChargedToStore),
      hpp: nilaiBiayaKonsi(c.sold, petaBiaya(biaya)),
      pengaturanPpn: await bacaPengaturanPpn(tx),
      // Dibekukan saat dikunci; sakelar toko hanya cadangan untuk baris lama.
      pakaiPpn: c.vatApplied ?? c.store.consignmentVat,
      tanggal,
    });
    return { sasaran, bolehMulai: bolehMulai(mulai, tanggal), tanggal, deskripsi };
  });
}

/**
 * Sasaran akrual gaji + komisi SPG satu siklus (semua barisnya), selama siklusnya dikunci.
 * Satu penyusun untuk penyelarasnya dan pencari akrual yang tertinggal dari pembayaran
 * (`akrualTertinggal` di `sapuan.ts`), jadi yang dicari = yang akan diposting.
 */
export async function sasaranKomisiKonsi(client: Klien, cycleId: string, mulai: Date | null): Promise<SasaranDokumen> {
  const c = await client.consignmentCycle.findUnique({
    where: { id: cycleId },
    select: {
      noKonsi: true,
      storeId: true,
      periodYear: true,
      periodMonth: true,
      lockedAt: true,
      store: { select: { name: true } },
      commissions: { select: { total: true, deduction: true } },
    },
  });
  if (!c) return { sasaran: [], bolehMulai: false, tanggal: new Date(), deskripsi: `Gaji SPG konsinyasi ${cycleId}` };
  const tanggal = tanggalPeriode(c.periodYear, c.periodMonth, c.lockedAt);
  const deskripsi = `Gaji & komisi SPG ${c.noKonsi} — ${c.store.name}`;
  if (!c.lockedAt) return { sasaran: [], bolehMulai: false, tanggal, deskripsi };
  const sasaran = barisKomisi({
    peranBeban: "SPG_COMMISSION_EXPENSE",
    bruto: c.commissions.reduce((n, k) => n + angka(k.total), 0),
    potongan: c.commissions.reduce((n, k) => n + angka(k.deduction), 0),
    storeId: c.storeId,
    kanal: "KONSINYASI",
  });
  return { sasaran, bolehMulai: bolehMulai(mulai, tanggal), tanggal, deskripsi };
}

/** Gaji + komisi SPG satu siklus (semua barisnya), selama siklusnya dikunci. */
export async function selaraskanJurnalKomisiKonsi(cycleId: string, postedById: string): Promise<HasilJurnalOperasional> {
  return selaras(SUMBER_OPERASIONAL.KOMISI_KONSI, cycleId, postedById, (tx, _t, mulai) => sasaranKomisiKonsi(tx, cycleId, mulai));
}

// ── Koreksi komisi SPG pada pembayaran ──────────────────────────────────────

type KoreksiBayar = { jumlah: number; storeId: string; kanal: KanalJurnal };

/**
 * Koreksi komisi SPG yang diterapkan pada SATU pembayaran (`SpgCommissionCorrection`,
 * ditulis di transaksi pembayarannya; `paidRefType` = `REF_KOMISI_SPG_PUTUS` atau
 * `REF_KOMISI_KONSI`, `paidRefId` = baris yang dibayar). Toko dan kanal yang dibebani
 * = laporan ASAL koreksinya, bukan baris yang membawanya.
 */
async function koreksiPembayaran(client: Klien, paidRefType: typeof REF_KOMISI_SPG_PUTUS | typeof REF_KOMISI_KONSI, paidRefId: string): Promise<KoreksiBayar[]> {
  const rows = await client.spgCommissionCorrection.findMany({
    where: { paidRefType, paidRefId },
    select: { amount: true, sourceKind: true, sourceStoreId: true },
  });
  return rows
    .map((r) => ({
      jumlah: angka(r.amount),
      storeId: r.sourceStoreId,
      kanal: r.sourceKind === "KONSI" ? KANAL_JURNAL.KONSINYASI : KANAL_JURNAL.PUTUS,
    }))
    .filter((k) => keSen(k.jumlah) !== 0);
}

type PengurangBayar = Pick<Parameters<typeof barisBayarKomisiSpg>[0], "beban" | "utang" | "kembali">;

/**
 * Pengurang dan penambah yang ditulis transaksi pembayaran SATU baris gaji/komisi SPG
 * (`terapkanPembayaran`, `lib/spg/komisi-bayar.ts`), selain koreksi dan potongan barang hilang:
 * - beban retur pembeli yang dipotong (`SpgChargeDeduction` ber-`paidRefType`/`paidRefId` baris
 *   itu — potongan yang dipindah ke utang SPG ber-`paidRefType` `SpgDebt`, jadi tidak ikut);
 * - utang SPG yang dipotong (`SpgDebtSettlement` ber-`refType`/`refId` baris itu, tidak dibatalkan),
 *   pada toko + kanal asal utangnya;
 * - uang beban yang dikembalikan ke SPG (`SpgCharge.paybackPaidRefType`/`paybackPaidRefId`).
 * Toko beban dan pengembaliannya = toko bebannya; kanalnya = kanal baris yang dibayar (R15).
 */
async function pengurangPembayaran(
  client: Klien,
  paidRefType: typeof REF_KOMISI_SPG_PUTUS | typeof REF_KOMISI_KONSI,
  paidRefId: string,
  kanal: KanalJurnal,
): Promise<PengurangBayar> {
  const [beban, potongUtang, kembali] = await Promise.all([
    client.spgChargeDeduction.findMany({ where: { paidRefType, paidRefId }, select: { amount: true, charge: { select: { storeId: true } } } }),
    client.spgDebtSettlement.findMany({ where: { refType: paidRefType, refId: paidRefId, voidedAt: null }, select: { debtId: true, amount: true } }),
    client.spgCharge.findMany({ where: { paybackPaidRefType: paidRefType, paybackPaidRefId: paidRefId }, select: { storeId: true, paybackAmount: true } }),
  ]);
  const asal = await asalUtangSpg(client, potongUtang.map((u) => u.debtId));
  return {
    beban: beban.map((b) => ({ jumlah: angka(b.amount), storeId: b.charge.storeId, kanal })),
    utang: potongUtang.map((u) => {
      const a = asal.get(u.debtId);
      return { jumlah: angka(u.amount), jenis: a?.jenis ?? "", storeId: a?.storeId ?? null, kanal: a?.kanal ?? null };
    }),
    kembali: kembali.map((k) => ({ jumlah: angka(k.paybackAmount), storeId: k.storeId, kanal })),
  };
}

/**
 * Jurnal pembayaran gaji/komisi SPG (`barisBayarKomisiSpg`): koreksi yang dibawanya (beban di toko
 * + kanal asalnya), beban retur dan utang yang dipotong, uang beban yang dikembalikan, lalu bank
 * sebesar yang benar-benar keluar. Hutang komisi tetap lunas sebesar akrual barisnya sendiri.
 */
function barisBayarDenganKoreksi(neto: number, koreksi: readonly KoreksiBayar[], pengurang: PengurangBayar): BarisBertanda[] {
  return barisBayarKomisiSpg({ neto, koreksi, ...pengurang });
}

const tandaKoreksi = (koreksi: readonly KoreksiBayar[], pengurang: PengurangBayar) =>
  (koreksi.length > 0 ? " + koreksi" : "") + (pengurang.beban.some((b) => keSen(b.jumlah) !== 0) ? " − beban retur" : "");

export function postJurnalBayarGajiKonsi(commissionId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.BAYAR_GAJI_KONSI, commissionId, postedById, async () => {
    const k = await client.consignmentCommission.findUnique({
      where: { id: commissionId },
      select: { paidAt: true, total: true, deduction: true, spgUser: { select: { name: true } }, cycle: { select: { noKonsi: true } } },
    });
    if (!k?.paidAt) return null;
    const [koreksi, pengurang] = await Promise.all([
      koreksiPembayaran(client, REF_KOMISI_KONSI, commissionId),
      pengurangPembayaran(client, REF_KOMISI_KONSI, commissionId, KANAL_JURNAL.KONSINYASI),
    ]);
    return {
      tanggal: k.paidAt,
      deskripsi: `Pembayaran gaji & komisi SPG ${k.spgUser.name ?? ""} — ${k.cycle.noKonsi}`.replace(/\s+—/, " —") + tandaKoreksi(koreksi, pengurang),
      baris: barisBayarDenganKoreksi(angka(k.total) - angka(k.deduction), koreksi, pengurang),
    };
  });
}

// ── Komisi SPG toko putus (per toko × bulan) ────────────────────────────────

/**
 * Sasaran akrual komisi SPG toko putus satu toko × bulan. Satu penyusun untuk penyelarasnya
 * dan pencari akrual yang tertinggal dari pembayaran (`akrualTertinggal` di `sapuan.ts`).
 * Periode yang tidak terbaca: null.
 */
export async function sasaranKomisiSpg(client: Klien, storeId: string, periode: string, mulai: Date | null): Promise<SasaranDokumen | null> {
  const p = bacaPeriode(periode);
  if (!p) return null;
  const [rows, toko] = await Promise.all([
    client.spgCommission.findMany({ where: { storeId, period: periode }, select: { commission: true, baseSalary: true, deduction: true } }),
    client.store.findUnique({ where: { id: storeId }, select: { name: true } }),
  ]);
  const tanggal = akhirBulanWib(p[0], p[1]);
  const sasaran = barisKomisi({
    peranBeban: "SPG_COMMISSION_EXPENSE",
    // Komisi + gaji pokok (komisi-gaji-spg): keduanya hutang komisi yang dibayarkan bersama.
    bruto: rows.reduce((n, r) => n + angka(r.commission) + angka(r.baseSalary), 0),
    potongan: rows.reduce((n, r) => n + angka(r.deduction), 0),
    storeId,
    kanal: "PUTUS",
  });
  return { sasaran, bolehMulai: rows.length > 0 && bolehMulai(mulai, tanggal), tanggal, deskripsi: `Komisi SPG ${periode} — ${toko?.name ?? storeId}` };
}

export async function selaraskanJurnalKomisiSpg(storeId: string, periode: string, postedById: string): Promise<HasilJurnalOperasional> {
  if (!bacaPeriode(periode)) return { ok: false, code: "NOTHING_TO_POST" };
  return selaras(SUMBER_OPERASIONAL.KOMISI_SPG, idKomisiSpg(storeId, periode), postedById, async (tx, _t, mulai) => {
    const s = await sasaranKomisiSpg(tx, storeId, periode, mulai);
    // Periodenya sudah dibaca di atas. Sasaran kosong di sini akan MEMBALIK akrualnya, jadi lempar.
    if (!s) throw new Error(`Periode komisi SPG tidak terbaca: ${periode}`);
    return s;
  });
}

export function postJurnalBayarKomisiSpg(commissionId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.BAYAR_KOMISI_SPG, commissionId, postedById, async () => {
    const k = await client.spgCommission.findUnique({
      where: { id: commissionId },
      select: { paidAt: true, commission: true, baseSalary: true, deduction: true, period: true, storeId: true, userId: true },
    });
    if (!k?.paidAt) return null;
    const [orang, toko, koreksi, pengurang] = await Promise.all([
      client.user.findUnique({ where: { id: k.userId }, select: { name: true } }),
      client.store.findUnique({ where: { id: k.storeId }, select: { name: true } }),
      koreksiPembayaran(client, REF_KOMISI_SPG_PUTUS, commissionId),
      pengurangPembayaran(client, REF_KOMISI_SPG_PUTUS, commissionId, KANAL_JURNAL.PUTUS),
    ]);
    return {
      tanggal: k.paidAt,
      deskripsi:
        `Pembayaran komisi SPG ${orang?.name ?? ""} ${k.period} — ${toko?.name ?? ""}`.replace(/\s+/g, " ").trim() + tandaKoreksi(koreksi, pengurang),
      baris: barisBayarDenganKoreksi(angka(k.commission) + angka(k.baseSalary) - angka(k.deduction), koreksi, pengurang),
    };
  });
}

// ── Utang SPG yang berhenti ─────────────────────────────────────────────────

const REF_BAYAR_UTANG_SPG = "SpgDebtPayment";
const REF_BAYAR_TAMBAHAN_SPG = "SpgExtraPayout";

/** Toko + kanal asal setiap utang (untuk baris pemulihannya). */
async function asalUtangSpg(client: Klien, debtIds: readonly string[]) {
  const utang = debtIds.length
    ? await client.spgDebt.findMany({ where: { id: { in: [...new Set(debtIds)] } }, select: { id: true, kind: true, sourceStoreId: true } })
    : [];
  const tokoIds = [...new Set(utang.map((u) => u.sourceStoreId).filter((x): x is string => Boolean(x)))];
  const toko = tokoIds.length ? await client.store.findMany({ where: { id: { in: tokoIds } }, select: { id: true, termsType: true } }) : [];
  const syarat = new Map(toko.map((t) => [t.id, t.termsType]));
  return new Map(
    utang.map((u) => [
      u.id,
      {
        jenis: u.kind,
        storeId: u.sourceStoreId,
        kanal: u.sourceStoreId ? (syarat.get(u.sourceStoreId) === "KONSI" ? KANAL_JURNAL.KONSINYASI : KANAL_JURNAL.PUTUS) : null,
      },
    ]),
  );
}

/**
 * Penerimaan utang SPG, DISELARASKAN: sasarannya hanya berdiri selama pembayarannya TERVERIFIKASI
 * dan tidak dibatalkan (dikembalikan pemeriksa atau dibatalkan → dibalik). Bertanggal saat dicek.
 */
export async function selaraskanJurnalPenerimaanUtangSpg(paymentId: string, postedById: string): Promise<HasilJurnalOperasional> {
  return selaras(SUMBER_OPERASIONAL.BAYAR_UTANG_SPG, paymentId, postedById, async (tx, _t, mulai) => {
    const p = await tx.spgDebtPayment.findUnique({
      where: { id: paymentId },
      select: { status: true, voidedAt: true, method: true, checkedAt: true, createdAt: true, spgUserId: true },
    });
    if (!p) return { sasaran: [], bolehMulai: false, tanggal: new Date(), deskripsi: `Penerimaan utang SPG ${paymentId}` };
    const orang = await tx.user.findUnique({ where: { id: p.spgUserId }, select: { name: true } });
    const tanggal = p.checkedAt ?? p.createdAt;
    const deskripsi = `Penerimaan utang SPG ${orang?.name ?? ""}`.trim();
    const berlaku = p.status === "TERVERIFIKASI" && p.voidedAt === null;
    if (!berlaku) return { sasaran: [], bolehMulai: false, tanggal, deskripsi };
    const lunas = await tx.spgDebtSettlement.findMany({
      where: { refType: REF_BAYAR_UTANG_SPG, refId: paymentId, voidedAt: null },
      select: { debtId: true, amount: true },
    });
    const asal = await asalUtangSpg(tx, lunas.map((l) => l.debtId));
    return {
      sasaran: barisPenerimaanUtangSpg(
        lunas.map((l) => {
          const a = asal.get(l.debtId);
          return { jumlah: angka(l.amount), jenis: a?.jenis ?? "", storeId: a?.storeId ?? null, kanal: a?.kanal ?? null, cara: p.method };
        }),
      ),
      bolehMulai: bolehMulai(mulai, tanggal),
      tanggal,
      deskripsi,
    };
  });
}

/**
 * Pembayaran tambahan SPG yang berhenti (koreksi plus sesudah pembayaran akhir), sekali posting:
 * koreksinya, bagian yang diimbangkan dengan utangnya, dan uang yang dibayarkan.
 */
export function postJurnalBayarTambahanSpg(payoutId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.BAYAR_TAMBAHAN_SPG, payoutId, postedById, async () => {
    const p = await client.spgExtraPayout.findUnique({
      where: { id: payoutId },
      select: { amount: true, offsetAmount: true, method: true, createdAt: true, spgUserId: true },
    });
    if (!p) return null;
    const [orang, koreksiRows, imbang] = await Promise.all([
      client.user.findUnique({ where: { id: p.spgUserId }, select: { name: true } }),
      client.spgCommissionCorrection.findMany({
        where: { paidRefType: REF_BAYAR_TAMBAHAN_SPG, paidRefId: payoutId },
        select: { amount: true, sourceKind: true, sourceStoreId: true },
      }),
      client.spgDebtSettlement.findMany({
        where: { refType: REF_BAYAR_TAMBAHAN_SPG, refId: payoutId, voidedAt: null },
        select: { debtId: true, amount: true },
      }),
    ]);
    const asal = await asalUtangSpg(client, imbang.map((i) => i.debtId));
    return {
      tanggal: p.createdAt,
      deskripsi: `Pembayaran tambahan SPG ${orang?.name ?? ""}`.trim(),
      baris: barisBayarTambahanSpg({
        koreksi: koreksiRows
          .map((r) => ({
            jumlah: angka(r.amount),
            storeId: r.sourceStoreId,
            kanal: r.sourceKind === "KONSI" ? KANAL_JURNAL.KONSINYASI : KANAL_JURNAL.PUTUS,
          }))
          .filter((k) => keSen(k.jumlah) !== 0),
        imbang: imbang.map((i) => {
          const a = asal.get(i.debtId);
          return { jumlah: angka(i.amount), jenis: a?.jenis ?? "", storeId: a?.storeId ?? null, kanal: a?.kanal ?? null };
        }),
        // `amount` = uang yang dibayarkan, SUDAH bersih dari `offsetAmount` (`terapkanKoreksiPlusSesudahAkhir`).
        tunai: angka(p.amount),
        cara: p.method,
      }),
    };
  });
}

// ── Barang hilang ───────────────────────────────────────────────────────────

const STATUS_HILANG_DIPUTUSKAN = new Set(["DITETAPKAN", "SELESAI"]);

/**
 * Biaya keluar barang PUTUS yang hilang dari sebuah nota: per baris hilang, qty × avgCost saat baris
 * nota itu dikonsumsi (StockAdjustment konsumsinya), dengan tipe barangnya. Null bila ada baris yang
 * biaya konsumsinya tidak ditemukan (jurnalnya menunggu, tidak ditebak).
 */
async function biayaKeluarNota(
  tx: Klien,
  deliveryId: string,
  hilang: ReadonlyArray<{ itemId: string | null; variantSku: string; qty: number }>,
): Promise<Array<{ tipeBarang: string | null; nilai: number }> | null> {
  const nota = await tx.fieldSalesDelivery.findUnique({
    where: { id: deliveryId },
    select: {
      order: { select: { orderNo: true } },
      lines: { select: { orderLineId: true, itemId: true, variantSku: true, item: { select: { type: true } } } },
    },
  });
  if (!nota) return null;
  const kunci = nota.lines.map((b) => `fieldsales-${nota.order.orderNo}-delivery-${deliveryId}-line-${b.orderLineId}`);
  const adj = await tx.stockAdjustment.findMany({ where: { idempotencyKey: { in: kunci } }, select: { idempotencyKey: true, prevAvgCost: true } });
  const biayaKunci = new Map(adj.map((a) => [a.idempotencyKey as string, angka(a.prevAvgCost)]));
  const keluar: Array<{ tipeBarang: string | null; nilai: number }> = [];
  for (const h of hilang) {
    if (!h.itemId || !(h.qty > 0)) continue;
    const baris = nota.lines.find((b) => b.itemId === h.itemId && (b.variantSku ?? "") === (h.variantSku ?? ""));
    if (!baris) return null;
    const biaya = biayaKunci.get(`fieldsales-${nota.order.orderNo}-delivery-${deliveryId}-line-${baris.orderLineId}`);
    if (biaya === undefined) return null;
    keluar.push({ tipeBarang: baris.item.type, nilai: h.qty * biaya });
  }
  return keluar;
}

/**
 * Barang hilang di toko konsinyasi yang sudah diputuskan: barangnya masih
 * milik Elorae, jadi persediaan konsinyasi berkurang sebesar biayanya.
 * Barang putus yang hilang di perjalanan sebuah PENGIRIMAN (penerimaan nota
 * yang dikoreksi, R18): biayanya keluar dari persediaan gudang pada biaya
 * konsumsinya. Barang hilang lain di toko putus (barangnya sudah milik toko,
 * termasuk nota yang dicatat tangan tanpa pengiriman) dan catatan tanpa toko
 * (gudang utama memakai penyesuaian stok) tidak dijurnal di sini. Penggantian
 * dari ekspedisi menyertai keduanya sesudah pembayarannya dicek sah (R20).
 */
export async function selaraskanJurnalBarangHilang(lossId: string, postedById: string): Promise<HasilJurnalOperasional> {
  return selaras(SUMBER_OPERASIONAL.BARANG_HILANG, lossId, postedById, (tx, _t, mulai) => sasaranBarangHilang(tx, lossId, mulai));
}

/**
 * Sasaran jurnal satu catatan barang hilang. Satu penyusun untuk penyelarasnya dan pencari jurnal
 * yang tertinggal dari klaim ekspedisinya (`cariBarangHilangTertinggal` di `sapuan.ts`).
 */
export async function sasaranBarangHilang(tx: Klien, lossId: string, mulai: Date | null): Promise<SasaranDokumen> {
  const l = await tx.stockLoss.findUnique({
    where: { id: lossId },
    select: {
      status: true,
      storeId: true,
      source: true,
      sourceId: true,
      decidedAt: true,
      createdAt: true,
      sourceDocNo: true,
      lines: { select: { itemId: true, variantSku: true, qty: true } },
    },
  });
  if (!l) return { sasaran: [], bolehMulai: false, tanggal: new Date(), deskripsi: `Barang hilang ${lossId}` };
  const toko = l.storeId ? await tx.store.findUnique({ where: { id: l.storeId }, select: { name: true, termsType: true } }) : null;
  const tanggal = l.decidedAt ?? l.createdAt;
  const deskripsi = `Barang hilang${toko ? ` di ${toko.name}` : ""}${l.sourceDocNo ? ` (${l.sourceDocNo})` : ""}`;
  if (!l.storeId || !STATUS_HILANG_DIPUTUSKAN.has(l.status)) {
    return { sasaran: [], bolehMulai: false, tanggal, deskripsi };
  }
  /*
   * Penggantian ekspedisi: hanya bagian EKSPEDISI yang pembayarannya sudah DICEK sah (DIBAYAR),
   * dibayar transfer atau tunai (R20). Potong tagihan ongkir tidak dijurnal di sini.
   */
  const klaim = await tx.stockLossShare.findMany({
    where: { lossId, bearer: "EKSPEDISI", claimStatus: "DIBAYAR", claimPaidMethod: { in: ["transfer", "tunai"] } },
    select: { amount: true, claimPaidMethod: true },
  });
  const pemulihan = (kanal: KanalJurnal) =>
    barisPemulihanKlaim(
      klaim.map((k) => ({ nilai: angka(k.amount), cara: k.claimPaidMethod === "tunai" ? ("tunai" as const) : ("transfer" as const) })),
      { storeId: l.storeId, kanal },
    );

  const terima =
    l.source === "PENERIMAAN" && l.sourceId
      ? await tx.storeReceipt.findUnique({ where: { id: l.sourceId }, select: { sourceType: true, sourceId: true } })
      : null;
  /*
   * Hanya nota sebuah PENGIRIMAN: notanya dikoreksi di penerimaan, jadi barang yang hilang sudah
   * keluar dari HPP dan biayanya baru keluar dari persediaan di sini. Nota yang dicatat tangan
   * (tanpa pengiriman, R24) tidak dikoreksi — barang hilangnya tetap ditagih dan ada di HPP —
   * jadi tidak dijurnal di sini (seperti barang hilang toko putus sebelumnya).
   */
  const notaPengiriman =
    terima?.sourceType === "PUTUS_DELIVERY"
      ? (await tx.deliveryShipment.findUnique({ where: { deliveryId: terima.sourceId }, select: { id: true } })) !== null
      : false;
  if (terima?.sourceType === "PUTUS_DELIVERY" && !notaPengiriman) return { sasaran: [], bolehMulai: false, tanggal, deskripsi };
  if (terima?.sourceType === "PUTUS_DELIVERY") {
    // Barang putus yang hilang di perjalanan: biayanya keluar dari persediaan gudang pada biaya konsumsinya.
    const keluar = await biayaKeluarNota(tx, terima.sourceId, l.lines);
    // Biaya konsumsinya tidak ditemukan: tidak ditebak — belum dijurnal (generasi pertama tertahan).
    if (keluar === null) return { sasaran: [], bolehMulai: false, tanggal, deskripsi };
    return {
      sasaran: gabungBaris([...barisBarangHilangGudang({ storeId: l.storeId, keluar }), ...pemulihan(KANAL_JURNAL.PUTUS)]),
      bolehMulai: bolehMulai(mulai, tanggal),
      tanggal,
      deskripsi,
    };
  }
  if (toko?.termsType !== "KONSI") return { sasaran: [], bolehMulai: false, tanggal, deskripsi };
  const biaya = await biayaSatuanKonsi(
    tx,
    l.lines.flatMap((b) => (b.itemId ? [b.itemId] : [])),
    l.createdAt,
  );
  return {
    sasaran: gabungBaris([
      ...barisBarangHilang({ storeId: l.storeId, biaya: nilaiBiayaKonsi(l.lines, petaBiaya(biaya)) }),
      ...pemulihan(KANAL_JURNAL.KONSINYASI),
    ]),
    bolehMulai: bolehMulai(mulai, tanggal),
    tanggal,
    deskripsi,
  };
}

/** `StockLossDeduction.refType` potongan beban SALES (`REF_KOMISI_SALESMAN`). */
const REF_POTONG_SALES = "KomisiSalesman";

export function postJurnalPotongSales(deductionId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.POTONG_SALES, deductionId, postedById, async () => {
    const d = await client.stockLossDeduction.findUnique({
      where: { id: deductionId },
      select: { refType: true, refId: true, amount: true, createdAt: true },
    });
    if (!d || d.refType !== REF_POTONG_SALES) return null;
    const bulan = d.refId.split(":")[1] ?? "";
    return {
      tanggal: d.createdAt,
      deskripsi: `Potongan beban barang hilang dari komisi sales${bulan ? ` ${bulan}` : ""}`,
      baris: barisPotongSales(angka(d.amount)),
    };
  });
}

/**
 * Potongan beban SELISIH RETUR sales dari komisinya (`tandaiBebanReturDipotong`), atau kelebihan
 * potong yang dikembalikan (`tandaiKelebihanReturDikembalikan`, `amount` negatif). Satu jurnal per
 * baris `ReturnChargeDeduction` — sama dengan potongan beban barang hilang (`barisPotongSales`),
 * bertanda: potongan DR SALES_COMMISSION_EXPENSE / CR LOSS_RECOVERY; pengembalian sebaliknya.
 */
export function postJurnalPotongSalesRetur(deductionId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.POTONG_SALES_RETUR, deductionId, postedById, async () => {
    const d = await client.returnChargeDeduction.findUnique({
      where: { id: deductionId },
      select: { refType: true, refId: true, amount: true, createdAt: true, chargeId: true },
    });
    if (!d || d.refType !== REF_POTONG_SALES) return null;
    const bagian = d.refId.replace(/^kembali:/, "").split(":");
    const bulan = bagian[1] ?? "";
    const kembali = d.refId.startsWith("kembali:");
    /* Dibaca terpisah: tanpa kunci asing, beban yang tak ada tidak boleh menggagalkan jurnalnya. */
    const beban = await client.returnCharge.findUnique({ where: { id: d.chargeId }, select: { storeReturn: { select: { noNrt: true } } } });
    const nota = beban?.storeReturn?.noNrt ?? "";
    return {
      tanggal: d.createdAt,
      deskripsi: `${kembali ? "Pengembalian kelebihan potong" : "Potongan"} beban selisih retur dari komisi sales${bulan ? ` ${bulan}` : ""}${nota ? ` · ${nota}` : ""}`,
      baris: barisPotongSales(angka(d.amount)),
    };
  });
}

// ── Gudang barang rusak ─────────────────────────────────────────────────────

const KEPUTUSAN_RUSAK = new Set<string>(["PERBAIKI", "JUAL_OBRAL", "MUSNAHKAN"]);

export function postJurnalGudangRusak(gerakId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.GUDANG_RUSAK, gerakId, postedById, async () => {
    const g = await client.damagedStockMovement.findUnique({
      where: { id: gerakId },
      select: { kind: true, itemId: true, productName: true, value: true, refType: true, refId: true, createdAt: true },
    });
    if (!g || !KEPUTUSAN_RUSAK.has(g.kind)) return null;
    const keputusan = g.kind as KeputusanRusak;
    const biaya = (await nilaiKeluarGerak(client, gerakId)) ?? 0;
    let masuk: { tipeBarang: string | null; nilai: number } | null = null;
    if (keputusan === "PERBAIKI") {
      const adj = g.refType === "StockAdjustment" && g.refId
        ? await client.stockAdjustment.findUnique({ where: { id: g.refId }, select: { qtyChange: true, prevAvgCost: true, item: { select: { type: true } } } })
        : null;
      if (!adj) {
        return { tanggal: g.createdAt, deskripsi: "", gagal: { code: "BIAYA_TIDAK_DIKETAHUI", detail: g.productName } };
      }
      masuk = { tipeBarang: adj.item.type, nilai: nilaiPenyesuaian(adj) };
    }
    const kata = keputusan === "PERBAIKI" ? "diperbaiki" : keputusan === "JUAL_OBRAL" ? "dijual obral" : "dimusnahkan";
    return {
      tanggal: g.createdAt,
      deskripsi: `Gudang barang rusak ${kata} — ${g.productName}`,
      baris: barisGudangRusak({
        keputusan,
        biaya,
        masuk,
        hasilJual: keputusan === "JUAL_OBRAL" && g.value !== null ? angka(g.value) : null,
        pengaturanPpn: await bacaPengaturanPpn(client),
        tanggal: g.createdAt,
      }),
    };
  });
}

// ── Penyesuaian stok manual ─────────────────────────────────────────────────

/** Awalan alasan impor stok awal UMKM (`lib/reconciliation/umkm-opening-stock.ts`) — bagian saldo awal, bukan penyesuaian. */
export const AWALAN_STOK_AWAL_UMKM = "UMKM opening balance reconciliation (one-time)";

/** Penyesuaian stok yang dibuat orang kantor lewat layar Penyesuaian (sumber `ERP`). */
export function penyesuaianManual(a: { source: string; reason: string }): boolean {
  return a.source === "ERP" && !a.reason.startsWith(AWALAN_STOK_AWAL_UMKM);
}

export function postJurnalStokManual(adjustmentId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.STOK_MANUAL, adjustmentId, postedById, async () => {
    const a = await client.stockAdjustment.findUnique({
      where: { id: adjustmentId },
      select: {
        docNumber: true,
        source: true,
        reason: true,
        prevQty: true,
        newQty: true,
        prevAvgCost: true,
        newAvgCost: true,
        createdAt: true,
        item: { select: { type: true, nameId: true } },
      },
    });
    if (!a || !penyesuaianManual(a)) return null;
    // Perubahan nilai kartu stok (penyesuaian manual tidak menggeser harga rata-rata).
    const nilai = angka(a.newQty) * angka(a.newAvgCost) - angka(a.prevQty) * angka(a.prevAvgCost);
    return {
      tanggal: a.createdAt,
      deskripsi: `Penyesuaian stok ${a.docNumber} — ${a.item.nameId}`,
      baris: barisStokManual({ tipeBarang: a.item.type, nilai }),
    };
  });
}

// ── Retur ke pemasok ────────────────────────────────────────────────────────

export function postJurnalReturPemasok(returnId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.RETUR_PEMASOK, returnId, postedById, async () => {
    const r = await client.vendorReturn.findUnique({
      where: { id: returnId },
      select: {
        docNumber: true,
        status: true,
        completedAt: true,
        poId: true,
        poCreditAmount: true,
        grnId: true,
        lines: true,
        vendor: { select: { name: true } },
      },
    });
    if (!r || r.status !== "COMPLETED" || !r.completedAt) return null;
    // Persediaan dikredit sebesar yang keluar dari kartu stok; nilai yang tidak tercatat tidak ditebak.
    const gerak = (await gerakStokPerDokumen(client, "VendorReturn", [returnId])).get(returnId);
    if (gerak === null) {
      return { tanggal: r.completedAt, deskripsi: "", gagal: { code: "BIAYA_TIDAK_DIKETAHUI", detail: r.docNumber } };
    }
    const barisGerak = gerak?.baris ?? [];
    // Buku besar stok tidak berelasi ke Item: tipe barangnya dibaca terpisah.
    const tipeBarang = new Map<string, string>();
    if (barisGerak.length) {
      const barang = await client.item.findMany({
        where: { id: { in: [...new Set(barisGerak.map((g) => g.itemId))] } },
        select: { id: true, type: true },
      });
      for (const b of barang) tipeBarang.set(b.id, b.type);
    }
    const kredit = r.poId ? angka(r.poCreditAmount) : 0;
    // PPN masukan GRN-nya dikreditkan (PKP, baris "Exclude PPN") → bagian PPN kredit dibalik.
    let ppn = 0;
    let dpp = 0;
    if (kredit > 0 && r.grnId) {
      const grn = await client.gRN.findUnique({ where: { id: r.grnId }, select: { ppnAmount: true } });
      if (angka(grn?.ppnAmount) > 0 && r.poId) {
        const po = await client.purchaseOrder.findUnique({
          where: { id: r.poId },
          select: { ppnRatePercent: true, items: { select: { itemId: true, variantSku: true, price: true, ppnIncluded: true, qty: true } } },
        });
        if (po) {
          const h = hitungKreditRetur(
            po.items,
            po.ppnRatePercent == null ? null : Number(po.ppnRatePercent),
            parseVendorReturnLines(r.lines).flatMap((l) => (l.itemId && l.qty != null ? [{ itemId: l.itemId, variantSku: l.variantSku ?? null, qty: l.qty }] : [])),
          );
          ppn = h.ppn;
          dpp = h.dasar;
        }
      }
    }
    return {
      tanggal: r.completedAt,
      deskripsi: `Retur ke pemasok ${r.docNumber} — ${r.vendor.name}`,
      baris: barisReturPemasok({
        kredit,
        ppnMasukan: ppn,
        keluar: barisGerak.map((g) => ({ tipeBarang: tipeBarang.get(g.itemId), nilai: Math.abs(g.totalCost) })),
      }),
      dppMasukan: dpp,
    };
  });
}

// ── Biaya perjalanan ────────────────────────────────────────────────────────

const STATUS_BIAYA_DISETUJUI = new Set(["DISETUJUI", "DIBAYAR"]);

export function postJurnalBiayaPerjalanan(claimId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.BIAYA_PERJALANAN, claimId, postedById, async () => {
    const k = await client.expenseClaim.findUnique({
      where: { id: claimId },
      select: { status: true, amount: true, reviewedAt: true, spentAt: true, category: true, userId: true },
    });
    if (!k || !STATUS_BIAYA_DISETUJUI.has(k.status)) return null;
    const orang = await client.user.findUnique({ where: { id: k.userId }, select: { name: true } });
    return {
      tanggal: k.reviewedAt ?? k.spentAt,
      deskripsi: `Biaya perjalanan ${orang?.name ?? ""} (${k.category.toLowerCase()})`.replace(/\s+\(/, " ("),
      baris: barisBiayaPerjalanan(angka(k.amount)),
    };
  });
}

export function postJurnalBayarBiayaPerjalanan(claimId: string, postedById: string, client: Klien = prisma): Promise<HasilJurnalOperasional> {
  return postSekali(client, SUMBER_OPERASIONAL.BAYAR_BIAYA_PERJALANAN, claimId, postedById, async () => {
    const k = await client.expenseClaim.findUnique({
      where: { id: claimId },
      select: { status: true, amount: true, paidAt: true, paidAccountId: true, category: true, userId: true },
    });
    if (!k || k.status !== "DIBAYAR" || !k.paidAt) return null;
    const orang = await client.user.findUnique({ where: { id: k.userId }, select: { name: true } });
    return {
      tanggal: k.paidAt,
      deskripsi: `Pembayaran biaya perjalanan ${orang?.name ?? ""} (${k.category.toLowerCase()})`.replace(/\s+\(/, " ("),
      baris: barisBayarBiayaPerjalanan(angka(k.amount)),
      ...(k.paidAccountId ? { akunGanti: { CASH: k.paidAccountId } } : {}),
    };
  });
}

// ── Satu pintu ──────────────────────────────────────────────────────────────

export function jurnalOperasional(sumber: SumberOperasional, id: string, postedById: string): Promise<HasilJurnalOperasional> {
  switch (sumber) {
    case SUMBER_OPERASIONAL.KIRIM_KONSI:
      return postJurnalKirimKonsi(id, postedById);
    case SUMBER_OPERASIONAL.PESANAN_KONSI:
      return postJurnalPesananKonsi(id, postedById);
    case SUMBER_OPERASIONAL.PINDAH_KONSI:
      return selaraskanJurnalPindahKonsi(id, postedById);
    case SUMBER_OPERASIONAL.RETUR_KONSI:
      return selaraskanJurnalReturKonsi(id, postedById);
    case SUMBER_OPERASIONAL.RETUR_LAPANGAN_KONSI:
      return postJurnalReturLapanganKonsi(id, postedById);
    case SUMBER_OPERASIONAL.SIKLUS_KONSI:
      return selaraskanJurnalSiklusKonsi(id, postedById);
    case SUMBER_OPERASIONAL.KOMISI_KONSI:
      return selaraskanJurnalKomisiKonsi(id, postedById);
    case SUMBER_OPERASIONAL.BAYAR_GAJI_KONSI:
      return postJurnalBayarGajiKonsi(id, postedById);
    case SUMBER_OPERASIONAL.KOMISI_SPG: {
      const k = bacaIdKomisiSpg(id);
      return k ? selaraskanJurnalKomisiSpg(k.storeId, k.periode, postedById) : Promise.resolve({ ok: false, code: "NOTHING_TO_POST" });
    }
    case SUMBER_OPERASIONAL.BAYAR_KOMISI_SPG:
      return postJurnalBayarKomisiSpg(id, postedById);
    case SUMBER_OPERASIONAL.BARANG_HILANG:
      return selaraskanJurnalBarangHilang(id, postedById);
    case SUMBER_OPERASIONAL.POTONG_SALES:
      return postJurnalPotongSales(id, postedById);
    case SUMBER_OPERASIONAL.POTONG_SALES_RETUR:
      return postJurnalPotongSalesRetur(id, postedById);
    case SUMBER_OPERASIONAL.GUDANG_RUSAK:
      return postJurnalGudangRusak(id, postedById);
    case SUMBER_OPERASIONAL.STOK_MANUAL:
      return postJurnalStokManual(id, postedById);
    case SUMBER_OPERASIONAL.RETUR_PEMASOK:
      return postJurnalReturPemasok(id, postedById);
    case SUMBER_OPERASIONAL.BIAYA_PERJALANAN:
      return postJurnalBiayaPerjalanan(id, postedById);
    case SUMBER_OPERASIONAL.BAYAR_BIAYA_PERJALANAN:
      return postJurnalBayarBiayaPerjalanan(id, postedById);
    case SUMBER_OPERASIONAL.BAYAR_UTANG_SPG:
      return selaraskanJurnalPenerimaanUtangSpg(id, postedById);
    case SUMBER_OPERASIONAL.BAYAR_TAMBAHAN_SPG:
      return postJurnalBayarTambahanSpg(id, postedById);
  }
}
