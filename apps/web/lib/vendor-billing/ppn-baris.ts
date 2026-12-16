/**
 * Perhitungan DPP dan PPN per baris Vendor Billing — MURNI, aman untuk komponen klien.
 *
 * Dipakai bersama oleh pratinjau pembuatan tagihan (`NewVendorBillClient`) dan
 * tampilan detail (`VendorBillDetailClient` lewat `getVendorBillDetail`) supaya
 * angka per baris dan ringkasan bawah selalu konsisten.
 *
 * Aturan dasar:
 * - Harga INCLUDE PPN tidak pernah dibaca sebagai DPP dan tidak pernah ditambah PPN dua kali:
 *   `total = qty × price`, lalu DPP dan PPN dipisah lewat `pisahPpn(..., { termasukPpn: true })`.
 * - Harga EXCLUDE PPN menempatkan `qty × price` sebagai DPP dan menambahkan PPN di atasnya.
 * - Baris tanpa PPN (pemasok non-PKP, GRN tanpa PO, atau PO lama tanpa tarif PPN) memberi
 *   `dpp = qty × price`, `ppn = 0`, `total = qty × price`.
 * - Selalu terpenuhi: `round2(dpp + ppn) === total` pada setiap baris barang/jasa.
 * - Potongan klaim aksesori CMT (`potonganKlaimCmt`) hanya mengurangi yang dibayar: DPP dan PPN tetap
 *   penuh, dan ringkasan memenuhi `dpp + ppn + potonganKlaim === grandTotal`.
 */
import { pisahPpn, tarifEfektif, type PengaturanPpn } from "@/lib/finance/pajak/ppn";

export type BasisPpnBaris = "INCLUDE" | "EXCLUDE" | "TANPA_PPN";
export type JenisPpnBaris = "GRN_ITEM" | "PO_ITEM" | "WO_STEP";

export type MasukanPpnBaris = {
  type: JenisPpnBaris;
  qty: number;
  price: number;
  ppnMode?: "PPN_MASUKAN" | "PPN_MODAL" | "TANPA";
  ppnIncluded: boolean | null;
  tarifPo?: number | null;
  pemasokPkp: boolean | null;
  tanggal: string | Date;
  pengaturan: PengaturanPpn;
};

export type HasilPpnBaris = {
  basis: BasisPpnBaris;
  nilaiMasukan: number;
  dpp: number;
  ppn: number;
  total: number;
  tarifPersen: number;
  /** Baris potongan klaim CMT: `total` negatif, tanpa DPP/PPN. */
  klaim?: true;
};

export type RingkasanPpnTagihan = {
  dpp: number;
  ppn: number;
  /** Nol atau negatif. */
  potonganKlaim: number;
  grandTotal: number;
  totalDicatat: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function parseTanggal(tanggal: string | Date): Date {
  if (tanggal instanceof Date) return Number.isNaN(tanggal.getTime()) ? new Date(0) : tanggal;
  const s = tanggal.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00.000+07:00`);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

function pengaturanPemasokAktif(pengaturan: PengaturanPpn): PengaturanPpn {
  return { ...pengaturan, statusPkp: "PKP", berlakuSejak: null };
}

function pengaturanDariTarif(tarifPo: number | null | undefined, pengaturan: PengaturanPpn): PengaturanPpn {
  const aktif = pengaturanPemasokAktif(pengaturan);
  if (tarifPo == null || !Number.isFinite(tarifPo) || tarifPo <= 0) return aktif;
  if (Math.abs(tarifPo - tarifEfektif(aktif)) < 1e-6) return aktif;
  return {
    statusPkp: "PKP",
    tarifPersen: tarifPo,
    pakaiDppNilaiLain: false,
    hargaJualTermasukPpn: false,
    berlakuSejak: null,
  };
}

function hitungModalExclude(nilaiMasukan: number, tarif: number): HasilPpnBaris {
  const sen = Math.round(Number((nilaiMasukan * 100).toFixed(4)));
  const ppn = Math.floor((sen * tarif) / 100 / 100);
  return {
    basis: "EXCLUDE",
    nilaiMasukan,
    dpp: nilaiMasukan,
    ppn,
    total: round2(nilaiMasukan + ppn),
    tarifPersen: tarif,
  };
}

function tanpaPpn(nilaiMasukan: number): HasilPpnBaris {
  return {
    basis: "TANPA_PPN",
    nilaiMasukan,
    dpp: nilaiMasukan,
    ppn: 0,
    total: nilaiMasukan,
    tarifPersen: 0,
  };
}

export function hitungPpnBaris(input: MasukanPpnBaris): HasilPpnBaris {
  const qty = Number.isFinite(input.qty) && input.qty > 0 ? input.qty : 0;
  const price = Number.isFinite(input.price) && input.price > 0 ? input.price : 0;
  const nilaiMasukan = round2(qty * price);
  const tarifPo = input.tarifPo != null && Number.isFinite(input.tarifPo) ? input.tarifPo : null;

  if (input.type === "WO_STEP") {
    if (input.pemasokPkp === false) return tanpaPpn(nilaiMasukan);
    const termasukPpn = input.ppnIncluded !== false;
    const basis: BasisPpnBaris = termasukPpn ? "INCLUDE" : "EXCLUDE";
    const peng = pengaturanPemasokAktif(input.pengaturan);
    const tarif = tarifEfektif(peng);
    if (nilaiMasukan <= 0) {
      return { basis, nilaiMasukan: 0, dpp: 0, ppn: 0, total: 0, tarifPersen: tarif };
    }
    const r = pisahPpn(nilaiMasukan, { termasukPpn, pengaturan: peng, tanggal: new Date(0) });
    return {
      basis,
      nilaiMasukan,
      dpp: r.dpp,
      ppn: r.ppn,
      total: r.total,
      tarifPersen: tarif,
    };
  }

  if (input.type === "GRN_ITEM") {
    if (input.ppnMode === "PPN_MASUKAN") {
      const peng = pengaturanDariTarif(tarifPo, input.pengaturan);
      const tarif = tarifEfektif(peng);
      if (nilaiMasukan <= 0) {
        return { basis: "EXCLUDE", nilaiMasukan: 0, dpp: 0, ppn: 0, total: 0, tarifPersen: tarif };
      }
      const r = pisahPpn(nilaiMasukan, {
        termasukPpn: false,
        pengaturan: peng,
        tanggal: parseTanggal(input.tanggal),
      });
      return {
        basis: "EXCLUDE",
        nilaiMasukan,
        dpp: r.dpp,
        ppn: r.ppn,
        total: r.total,
        tarifPersen: tarif,
      };
    }

    if (input.ppnMode === "PPN_MODAL") {
      const tarif = tarifPo != null && tarifPo > 0 ? tarifPo : tarifEfektif(input.pengaturan);
      if (nilaiMasukan <= 0) {
        return { basis: "EXCLUDE", nilaiMasukan: 0, dpp: 0, ppn: 0, total: 0, tarifPersen: tarif };
      }
      return hitungModalExclude(nilaiMasukan, tarif);
    }

    // ppnMode === "TANPA" (or omitted): GRN without PO, non-PKP supplier, legacy PO without rate, or PO inclusive PPN.
    if (input.pemasokPkp === false || tarifPo == null || tarifPo <= 0 || input.ppnIncluded === null) {
      return tanpaPpn(nilaiMasukan);
    }

    const peng = pengaturanDariTarif(tarifPo, input.pengaturan);
    const tarif = tarifEfektif(peng);
    const termasukPpn = input.ppnIncluded;
    const basis: BasisPpnBaris = termasukPpn ? "INCLUDE" : "EXCLUDE";
    if (nilaiMasukan <= 0) {
      return { basis, nilaiMasukan: 0, dpp: 0, ppn: 0, total: 0, tarifPersen: tarif };
    }
    const r = pisahPpn(nilaiMasukan, { termasukPpn, pengaturan: peng, tanggal: new Date(0) });
    return {
      basis,
      nilaiMasukan,
      dpp: r.dpp,
      ppn: r.ppn,
      total: r.total,
      tarifPersen: tarif,
    };
  }

  // Legacy PO_ITEM lines (recorded before GRN-based billing).
  if (input.pemasokPkp === false || tarifPo == null || tarifPo <= 0 || input.ppnIncluded === null) {
    return tanpaPpn(nilaiMasukan);
  }
  const peng = pengaturanDariTarif(tarifPo, input.pengaturan);
  const tarif = tarifEfektif(peng);
  const termasukPpn = input.ppnIncluded;
  const basis: BasisPpnBaris = termasukPpn ? "INCLUDE" : "EXCLUDE";
  if (nilaiMasukan <= 0) {
    return { basis, nilaiMasukan: 0, dpp: 0, ppn: 0, total: 0, tarifPersen: tarif };
  }
  const r = pisahPpn(nilaiMasukan, { termasukPpn, pengaturan: peng, tanggal: new Date(0) });
  return {
    basis,
    nilaiMasukan,
    dpp: r.dpp,
    ppn: r.ppn,
    total: r.total,
    tarifPersen: tarif,
  };
}

/** PO bermode "Tanpa PPN" menyimpan barisnya sebagai include; di tagihan baris itu bukan harga yang memuat PPN. */
export function ppnIncludedBarisPo(ppnMode: string | null | undefined, ppnIncluded: boolean | null): boolean | null {
  return ppnMode === "NONE" ? null : ppnIncluded;
}

/** Potongan nota debet aksesori; tanda nominal masukan diabaikan (layar memakai positif, baris tersimpan negatif). */
export function potonganKlaimCmt(nominal: number): HasilPpnBaris {
  const total = Number.isFinite(nominal) && nominal !== 0 ? -round2(Math.abs(nominal)) : 0;
  return { basis: "TANPA_PPN", nilaiMasukan: total, dpp: 0, ppn: 0, total, tarifPersen: 0, klaim: true };
}

export function ringkasPpnTagihan(baris: readonly HasilPpnBaris[]): RingkasanPpnTagihan {
  const dpp = round2(baris.reduce((s, b) => s + b.dpp, 0));
  const ppn = round2(baris.reduce((s, b) => s + b.ppn, 0));
  const potonganKlaim = round2(baris.reduce((s, b) => s + (b.klaim ? b.total : 0), 0));
  const grandTotal = round2(dpp + ppn + potonganKlaim);
  const totalDicatat = round2(baris.reduce((s, b) => s + b.nilaiMasukan, 0));
  return { dpp, ppn, potonganKlaim, grandTotal, totalDicatat };
}
