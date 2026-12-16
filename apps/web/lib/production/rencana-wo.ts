// Bukan aksi server: aturan formulir perintah kerja baru dan ubah (aman untuk klien).
//
// Formulir baru dan formulir ubah dulu punya salinan aturan masing-masing;
// formulir ubah tidak punya pilihan "ketik jumlah pcs". Keduanya kini memakai
// fungsi di sini.

/** Cara mengisi jumlah: ketik pcs langsung, atau hitung pcs dari bahan utama yang tersedia. */
export type CaraIsiWo = "pcs" | "bahan";

/** `expectedConsumption` disimpan Decimal(10,2): selisih pembulatan paling besar setengah sen. */
const TOLERANSI_SIMPAN = 0.005 + 1e-9;

/**
 * Cara isi yang dipakai saat membuka WO draf yang sudah ada.
 *
 * WO yang dibuat dengan "ketik jumlah pcs" menyimpan kebutuhan = pcs × konsumsi
 * per pcs; WO yang dibuat dari jumlah bahan menyimpan jumlah bahan yang
 * diketik (biasanya bersisa). Membuka WO dengan cara yang sama menjaga
 * angkanya tidak berubah saat disimpan ulang tanpa diubah.
 */
export function caraIsiAwalWo(m: {
  plannedQty: number;
  expectedConsumption: number | null | undefined;
  konsumsiPerPcs: number | null | undefined;
}): CaraIsiWo {
  if (m.expectedConsumption == null || !Number.isFinite(m.expectedConsumption)) return "pcs";
  if (m.konsumsiPerPcs == null || !(m.konsumsiPerPcs > 0)) return "bahan";
  const dariPcs = m.plannedQty * m.konsumsiPerPcs;
  return Math.abs(m.expectedConsumption - dariPcs) <= TOLERANSI_SIMPAN ? "pcs" : "bahan";
}

export type KeadaanFormulirWo = {
  barangJadi: boolean;
  /** Mode hasil "SKU (per varian)". */
  modeSku: boolean;
  /** Barang jadi sudah selesai dimuat variannya dan ternyata tidak punya varian. */
  tanpaVarian: boolean;
  /** Lebih dari satu varian: isi rasio %, bukan memilih satu. */
  pakaiRasio: boolean;
  totalRasio: number;
  varianTerpilih: boolean;
  /** Barang jadi punya aturan konsumsi (BOM). */
  adaBom: boolean;
  bahanUtama: boolean;
  caraIsi: CaraIsiWo;
  pcs: number;
  jumlahBahan: number;
  menghitung: boolean;
  /** Hasil hitungan sudah ada. */
  adaHasil: boolean;
  jumlahRencana: number;
  /** Jahit/CMT di urutan pertama beserta pemasoknya, dan setiap jasa lain punya pemasok sendiri. */
  jasa: boolean;
};

export type AlasanSimpanWo =
  | "BARANG_JADI"
  | "TANPA_VARIAN"
  | "RASIO"
  | "VARIAN"
  | "BOM"
  | "BAHAN_UTAMA"
  | "JUMLAH_PCS"
  | "PCS_WARNA"
  | "JUMLAH_BAHAN"
  | "MENGHITUNG"
  | "BAHAN_KURANG_SATU_PCS"
  | "JASA";

/**
 * Kekurangan PERTAMA menurut urutan isian formulir, atau null bila perintah
 * kerja boleh disimpan. Tombol simpan aktif tepat saat fungsi ini null, jadi
 * kalimat di bawah tombol tidak pernah berbeda dengan keadaan tombolnya.
 *
 * Stok / roll / satu ukuran kurang tidak menghalangi simpan DRAFT (#576) —
 * formulir menampilkan peringatan; hard-block di Terbitkan / Keluarkan kain.
 */
export function alasanSimpanWo(k: KeadaanFormulirWo): AlasanSimpanWo | null {
  if (!k.barangJadi) return "BARANG_JADI";
  if (k.modeSku) {
    if (k.tanpaVarian) return "TANPA_VARIAN";
    if (k.pakaiRasio) {
      // Tanpa pcs, rasionya juga 0%: yang kurang jumlahnya, bukan rasionya.
      if (!(k.jumlahRencana > 0)) return "PCS_WARNA";
      if (Math.abs(k.totalRasio - 100) >= 0.01) return "RASIO";
    } else if (!k.varianTerpilih) {
      return "VARIAN";
    }
  }
  if (!k.adaBom) return "BOM";
  if (!k.bahanUtama) return "BAHAN_UTAMA";
  if (k.caraIsi === "pcs" && !(k.pcs > 0)) return "JUMLAH_PCS";
  if (k.caraIsi === "bahan" && !(k.jumlahBahan > 0) && !k.pakaiRasio) return "JUMLAH_BAHAN";
  if (k.menghitung || (!k.adaHasil && !k.pakaiRasio)) return "MENGHITUNG";
  if (!(k.jumlahRencana > 0)) return "BAHAN_KURANG_SATU_PCS";
  if (!k.jasa) return "JASA";
  return null;
}

/** What still blocks leaving this step. Step 3 uses `alasanSimpanWo`. */
export function halanganLanjutWo(langkah: 1 | 2, k: KeadaanFormulirWo): AlasanSimpanWo | null {
  if (!k.barangJadi) return "BARANG_JADI";
  if (!k.jasa) return "JASA";
  if (langkah === 1) return null;
  if (k.modeSku) {
    if (k.tanpaVarian) return "TANPA_VARIAN";
    if (k.pakaiRasio) {
      if (!(k.jumlahRencana > 0)) return "PCS_WARNA";
      if (Math.abs(k.totalRasio - 100) >= 0.01) return "RASIO";
    } else if (!k.varianTerpilih) {
      return "VARIAN";
    }
  }
  return null;
}
