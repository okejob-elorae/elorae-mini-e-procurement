import { PERMISSIONS } from "@/lib/rbac";

/**
 * Penjelasan setiap izin untuk editor Peran & Izin.
 *
 * Pemilik membuat peran sendiri dan tidak bisa menebak arti kode seperti
 * `field_sales_orders:approve`. Di sini setiap kode diberi grup menurut BIDANG
 * KERJA (bukan modul kode), label dan satu kalimat keterangan (kunci i18n di
 * namespace `izinPeran`), dan halaman kantor yang dibukanya.
 *
 * `halaman` mencantumkan setiap rute `ROUTE_PERMISSIONS` milik izin itu
 * (dijaga `penjelasan-izin.test.ts`) ditambah halaman yang memagari dirinya
 * sendiri dengan izin itu. Izin tindakan (buat/ubah/setujui) yang bekerja di
 * halaman milik izin lain memakai `butuh`, supaya editor bisa mengingatkan.
 *
 * Murni — tanpa React, tanpa Prisma — supaya bisa dites dan dimuat di klien.
 */

/** Izin aplikasi HP: dicek langsung sebagai teks, tidak ada di `PERMISSIONS`. */
export const IZIN_AKSES_HP = "pwa:access";

export type KodeIzin = (typeof PERMISSIONS)[keyof typeof PERMISSIONS] | typeof IZIN_AKSES_HP;

/** Urutan grup di editor dan di ringkasan kartu peran. */
export const GRUP_IZIN = [
  "beranda",
  "marketplace",
  "pesananLapangan",
  "timLapangan",
  "spg",
  "piutang",
  "konsinyasi",
  "keuangan",
  "pembelian",
  "gudang",
  "produksi",
  "kreatif",
  "dataMaster",
  "pengaturan",
  "sistem",
] as const;

export type GrupIzin = (typeof GRUP_IZIN)[number];

/** Kode yang ada di basis data tapi belum dijelaskan di sini. */
export const GRUP_LAINNYA = "lainnya";
export type GrupTampil = GrupIzin | typeof GRUP_LAINNYA;

export type PenjelasanIzin = {
  grup: GrupIzin;
  /** Kunci i18n relatif ke namespace `izinPeran`. */
  label: string;
  /** Kunci i18n relatif ke namespace `izinPeran`. */
  keterangan: string;
  /** Rute halaman yang dibuka izin ini ("/pwa" = aplikasi HP). */
  halaman: readonly string[];
  /** Izin lain yang perlu ikut dipilih supaya izin ini bisa dipakai. */
  butuh?: KodeIzin;
  /**
   * Izin persetujuan/keputusan manager. "Manager" = admin (keputusan pemilik
   * 2026-10-29), jadi bawaannya hanya admin, kecuali yang diputuskan pemilik di
   * `PERSETUJUAN_BAWAAN_PERAN_KANTOR` — selebihnya pemilik yang memberikannya
   * di Peran & izin.
   */
  persetujuan?: true;
};

type Isian = { grup: GrupIzin; halaman?: readonly string[]; butuh?: KodeIzin; persetujuan?: true };

const P = PERMISSIONS;

/** Rute modul piutang yang memagari dirinya sendiri (`lib/receivables/izin.ts`). */
const HALAMAN_BACA_PIUTANG = [
  "/backoffice/pelunasan-dasbor",
  "/backoffice/piutang",
  "/backoffice/kontrabon",
  "/backoffice/pelunasan",
  "/backoffice/retur-toko",
  "/backoffice/beban-selisih",
] as const;

/*
 * Urutan kunci = urutan tampil di dalam grup: lihat dulu, lalu tindakannya.
 * Kunci objek berupa teks (bukan angka) mempertahankan urutan sisipnya.
 */
const ISIAN: Record<KodeIzin, Isian> = {
  // ── Beranda & laporan ──
  [P.DASHBOARD_VIEW]: { grup: "beranda", halaman: ["/backoffice/dashboard", "/backoffice/laporan"] },
  [P.REPORTS_HPP_VIEW]: { grup: "beranda", halaman: ["/backoffice/reports/hpp"] },

  // ── Penjualan marketplace ──
  [P.SALES_ORDERS_VIEW]: {
    grup: "marketplace",
    halaman: [
      "/backoffice/sales-orders",
      "/backoffice/sales-orders/[id]/pick-list",
      "/backoffice/sales-orders/[id]/packing-slip",
      "/backoffice/fulfillment",
    ],
  },
  [P.SALES_ORDERS_FULFILL]: { grup: "marketplace", butuh: P.SALES_ORDERS_VIEW },
  // Menu "Pengembalian" ada di grup Penjualan, yang hanya tampil dengan izin pesanan.
  [P.SALES_RETURNS_VIEW]: {
    grup: "marketplace",
    halaman: ["/backoffice/returns", "/backoffice/returns/[id]"],
    butuh: P.SALES_ORDERS_VIEW,
  },
  [P.SALES_RETURNS_DECIDE]: { grup: "marketplace", butuh: P.SALES_RETURNS_VIEW, persetujuan: true },
  // Harga baru masuk Jubelio hanya sesudah dikonfirmasi (keputusan pemilik 2026-11-02). Izinnya
  // sendiri membuka halamannya, jadi tanpa `butuh`. Persetujuan — bawaannya hanya admin.
  [P.JUBELIO_PRICES_CONFIRM]: { grup: "marketplace", halaman: ["/backoffice/jubelio/harga"], persetujuan: true },

  // ── Pesanan lapangan & toko ──
  [P.FIELD_SALES_ORDERS_VIEW]: {
    grup: "pesananLapangan",
    halaman: [
      "/backoffice/field-sales-orders",
      "/backoffice/inden",
      "/backoffice/sales-lapangan",
      "/backoffice/jadwal-kunjungan",
      "/backoffice/pengumuman",
      "/backoffice/absensi",
      "/backoffice/izin",
      "/backoffice/target-sales",
      "/backoffice/biaya-perjalanan",
      "/backoffice/tukar-barang",
      "/backoffice/settings/salesman",
    ],
  },
  [P.FIELD_SALES_ORDERS_APPROVE]: {
    grup: "pesananLapangan",
    halaman: ["/backoffice/laporan/komisi-salesman", "/backoffice/tukar-barang"],
    butuh: P.FIELD_SALES_ORDERS_VIEW,
    persetujuan: true,
  },
  [P.FIELD_SALES_ORDERS_DELIVER]: { grup: "pesananLapangan", butuh: P.FIELD_SALES_ORDERS_VIEW },
  // Tidak jadi dikirim untuk pengiriman putus yang sudah bernota: Admin Penjualan menekannya
  // sendiri, alasan wajib, Keuangan langsung dikabari (keputusan pemilik 2026-11-02, P41a). Bukan
  // persetujuan. Tombolnya hanya ada di register /backoffice/deliveries (dan dialognya), dengan
  // aturan `bolehBatal` yang sama dengan `cancelShipmentAction`; rincian pengiriman hanya baca, dan
  // rincian pesanan lapangan tidak punya tombol ini.
  [P.DELIVERIES_CANCEL_NOTA]: { grup: "pesananLapangan", halaman: ["/backoffice/deliveries"] },
  [P.FIELD_SALES_ORDERS_CREDIT_OVERRIDE]: { grup: "pesananLapangan", butuh: P.FIELD_SALES_ORDERS_APPROVE, persetujuan: true },
  [P.STORES_VIEW]: {
    grup: "pesananLapangan",
    halaman: [
      "/backoffice/stores",
      "/backoffice/stores/usulan",
      "/backoffice/checklist-toko",
      "/backoffice/checklist-toko/laporan",
      "/backoffice/panduan-display",
      "/backoffice/harga-pesaing",
    ],
  },
  [P.STORES_MANAGE]: {
    grup: "pesananLapangan",
    halaman: ["/backoffice/stores/new", "/backoffice/spg-requests"],
    butuh: P.STORES_VIEW,
  },
  // Persetujuan — bawaannya hanya admin (keputusan pemilik 2026-11-01).
  [P.STORE_STOCKTAKES_APPROVE]: { grup: "pesananLapangan", butuh: P.STORES_VIEW, persetujuan: true },
  [P.PROMOS_VIEW]: { grup: "pesananLapangan", halaman: ["/backoffice/promos", "/backoffice/promo-konter"] },
  [P.PROMOS_MANAGE]: {
    grup: "pesananLapangan",
    halaman: ["/backoffice/promos/new", "/backoffice/promo-konter/baru"],
    butuh: P.PROMOS_VIEW,
  },
  [P.CANVASSING_MANAGE]: {
    grup: "pesananLapangan",
    halaman: [
      "/backoffice/canvassing",
      "/backoffice/canvassing/reconcile/[id]",
      "/backoffice/van-sales",
      "/backoffice/van-sales/[id]",
    ],
  },

  // ── Tim lapangan (HP) ──
  [IZIN_AKSES_HP]: { grup: "timLapangan", halaman: ["/pwa"] },
  [P.COLLECTIONS_COLLECT]: { grup: "timLapangan", butuh: IZIN_AKSES_HP },
  [P.COLLECTIONS_AMPLOP]: { grup: "timLapangan", butuh: IZIN_AKSES_HP },
  [P.SETTLEMENTS_SUBMIT]: { grup: "timLapangan", butuh: IZIN_AKSES_HP },
  [P.DELIVERIES_POD]: { grup: "timLapangan" },

  // ── SPG ──
  [P.SPG_SALES_RECORD]: { grup: "spg", butuh: IZIN_AKSES_HP },
  [P.SPG_SALES_VIEW]: {
    grup: "spg",
    halaman: [
      "/backoffice/spg-sales",
      "/backoffice/spg-sales/[id]",
      "/backoffice/retur-spg",
      "/backoffice/retur-spg/[id]",
      "/backoffice/kinerja-spg",
      "/backoffice/spg-tutup-hari",
      "/backoffice/spg-pelanggan",
      "/backoffice/jadwal-spg",
      "/backoffice/komisi-spg",
      "/backoffice/komisi-spg/catatan-hadir",
      "/backoffice/spg-requests",
      "/backoffice/spg-lost-sales",
      "/backoffice/spg-transfers",
      "/backoffice/spg-transfers/[id]",
      "/backoffice/spg-kiriman-rusak",
      "/backoffice/barang-hilang",
      "/backoffice/settings/spg",
      "/backoffice/spg-commission",
    ],
  },
  [P.SPG_COMMISSION_MANAGE]: {
    grup: "spg",
    halaman: ["/backoffice/settings/spg-commission"],
    butuh: P.SPG_SALES_VIEW,
  },
  // Persetujuan dan pembayaran. Bawaannya admin dan Keuangan (keputusan pemilik 2026-11-02, Q9),
  // dan izin ini sendiri membuka halaman Komisi SPG — tanpa Awasi SPG, jadi Keuangan tidak melihat
  // layar SPG lain (P28). Karena itu tanpa `butuh`.
  [P.SPG_COMMISSION_PAY]: { grup: "spg", halaman: ["/backoffice/komisi-spg"], persetujuan: true },
  // Jadwal kerja bulanan yang diisi SPG di HP, disetujui kantor (P7c). Persetujuan — bawaannya
  // hanya admin. Tab "Jadwal bulanan" ada di halaman Jadwal & shift milik Awasi SPG.
  [P.SPG_SCHEDULES_APPROVE]: { grup: "spg", butuh: P.SPG_SALES_VIEW, persetujuan: true },
  // Catatan check-in toko dari kertas/Excel bila SPG tidak mengisi jadwalnya: dimasukkan admin
  // kantor (bawaannya Admin Penjualan, P7e) dan diperiksa orang lain (bawaannya Keuangan, P61a).
  // Keduanya membuka halaman catatannya sendiri; bukan persetujuan.
  [P.SPG_ATTENDANCE_RECORD]: { grup: "spg", halaman: ["/backoffice/komisi-spg/catatan-hadir"] },
  [P.SPG_ATTENDANCE_VERIFY]: { grup: "spg", halaman: ["/backoffice/komisi-spg/catatan-hadir"] },
  // Dua layar: mutasi SPG (/backoffice/spg-transfers, pagar spg_sales:view) dan Transfer Toko kantor
  // (/backoffice/store-transfers, pagar stores:view). `butuh` hanya satu kode dan stores:view tidak selalu perlu,
  // jadi prasyarat kedua ditulis di keterangannya.
  [P.STORE_TRANSFERS_APPROVE]: { grup: "spg", butuh: P.SPG_SALES_VIEW, persetujuan: true },
  [P.STORE_TRANSFERS_DECIDE_SHORTFALL]: { grup: "spg", butuh: P.SPG_SALES_VIEW, persetujuan: true },
  // Retur pembeli yang dilaporkan SPG baru berlaku sesudah disetujui. Persetujuan — bawaannya admin
  // DAN Admin Penjualan (keputusan pemilik 2026-11-02, `PERSETUJUAN_BAWAAN_PERAN_KANTOR`).
  [P.SPG_RETURNS_APPROVE]: { grup: "spg", butuh: P.SPG_SALES_VIEW, persetujuan: true },

  // ── Piutang & pelunasan ──
  [P.RECEIVABLES_VIEW]: {
    grup: "piutang",
    halaman: [
      ...HALAMAN_BACA_PIUTANG,
      "/backoffice/tugas-tagih",
      "/backoffice/arsip-retur",
      "/backoffice/archive",
      "/backoffice/finance/piutang",
    ],
  },
  [P.RECEIVABLES_MANAGE]: {
    grup: "piutang",
    halaman: [
      ...HALAMAN_BACA_PIUTANG,
      "/backoffice/piutang/impor",
      "/backoffice/barang-hilang",
      "/backoffice/settings/jenis-potongan",
      "/backoffice/settings/piutang",
    ],
    butuh: P.RECEIVABLES_VIEW,
  },
  // Persetujuan — bawaannya hanya admin (keputusan pemilik 2026-11-01). Sejak 2026-11-02 (P22)
  // hanya barang hilang — di toko SPG maupun di perjalanan pengiriman — dan halaman Barang hilang
  // memagari dirinya dengan izin ini, jadi tanpa `butuh`. Selisih retur toko pindah ke izin di
  // bawahnya.
  [P.RECEIVABLES_DECIDE_BEARER]: {
    grup: "piutang",
    halaman: ["/backoffice/barang-hilang"],
    persetujuan: true,
  },
  // Selisih retur toko, dipecah dari izin di atas (keputusan pemilik 2026-11-02, P22). Persetujuan —
  // bawaannya hanya admin. Halaman retur toko dan beban selisih dibuka lewat Lihat piutang.
  [P.STORE_RETURNS_DECIDE_SHORTFALL]: { grup: "piutang", butuh: P.RECEIVABLES_VIEW, persetujuan: true },
  // Hanya MENERIMA pengingat jatuh tempo kantor (keputusan pemilik 2026-11-02, P48). Tautan
  // pengingatnya membuka faktur, jadi perlu Lihat piutang. Bukan persetujuan.
  [P.RECEIVABLES_OVERDUE_REMINDER]: { grup: "piutang", butuh: P.RECEIVABLES_VIEW },
  // Periksa pembayaran (BKM, giro): admin dan keuangan. Pembaca BKM dan nota
  // retur (`bolehMembacaPelunasan`/`bolehMembacaRetur`, lib/receivables/izin.ts).
  // Juga memverifikasi setoran penagih dan menyetujui pelunasan toko (keduanya
  // memagari dirinya), dan memeriksa pembayaran utang SPG yang sudah berhenti di
  // halaman Komisi SPG (`bolehMembukaKomisiSpg`). Pemeriksaan uang klaim ekspedisi TIDAK
  // dicantumkan: tombolnya di halaman Barang hilang, yang tidak dibuka Keuangan (P28 —
  // "Keuangan hanya halaman Komisi SPG", pertanyaannya menyebut barang hilang) sampai pemilik
  // memutuskan lain.
  [P.PAYMENTS_VERIFY]: {
    grup: "piutang",
    halaman: [
      "/backoffice/pelunasan",
      "/backoffice/retur-toko",
      "/backoffice/finance/collections",
      "/backoffice/finance/pelunasan",
      "/backoffice/komisi-spg",
    ],
  },
  [P.PAYMENTS_MANAGE]: { grup: "piutang", halaman: ["/backoffice/finance/payments"] },
  // Pengaturan → Piutang pindah ke Kelola piutang (keputusan pemilik 2026-11-02, Q14).
  [P.COLLECTIONS_MANAGE]: {
    grup: "piutang",
    halaman: ["/backoffice/finance/collections", "/backoffice/finance/pelunasan"],
  },

  // ── Konsinyasi ──
  [P.CONSIGNMENT_VIEW]: { grup: "konsinyasi", halaman: ["/backoffice/konsinyasi"] },
  [P.CONSIGNMENT_MANAGE]: { grup: "konsinyasi", butuh: P.CONSIGNMENT_VIEW },
  // Tiga nomor berdampingan, tiga pemilik (keputusan pemilik 2026-11-01).
  [P.CONSIGNMENT_NOTE_NUMBER]: { grup: "konsinyasi", butuh: P.CONSIGNMENT_VIEW },
  [P.CONSIGNMENT_TAX_NUMBER]: { grup: "konsinyasi", butuh: P.CONSIGNMENT_VIEW },
  // Persetujuan — bawaannya hanya admin.
  [P.CONSIGNMENT_LOCK]: { grup: "konsinyasi", butuh: P.CONSIGNMENT_VIEW, persetujuan: true },

  // ── Keuangan & pajak ──
  [P.JOURNALS_VIEW]: {
    grup: "keuangan",
    halaman: [
      "/backoffice/finance/journals",
      "/backoffice/finance/account-mapping",
      "/backoffice/finance/cash-flow-sections",
      "/backoffice/finance/pph-dipotong",
      "/backoffice/finance/kas",
      "/backoffice/finance/rekonsiliasi-bank",
      "/backoffice/finance/tutup-buku",
      "/backoffice/finance/integritas",
      "/backoffice/finance/mulai-buku-besar",
      "/backoffice/finance/pajak",
      "/backoffice/finance/rekonsiliasi-piutang",
      "/backoffice/finance/rekonsiliasi-persediaan",
      "/backoffice/finance/saldo-awal",
      "/backoffice/finance/aset-tetap",
      "/backoffice/finance/jurnal-berulang",
      "/backoffice/finance/journals/ledger",
      "/backoffice/finance/anggaran",
    ],
  },
  [P.JOURNALS_MANAGE]: {
    grup: "keuangan",
    halaman: ["/backoffice/finance/journals/new", "/backoffice/finance/kas/baru", "/backoffice/biaya-perjalanan"],
  },
  [P.COA_VIEW]: { grup: "keuangan", halaman: ["/backoffice/finance/coa"] },
  [P.COA_MANAGE]: { grup: "keuangan", butuh: P.COA_VIEW },
  [P.SETTLEMENTS_VIEW]: { grup: "keuangan", halaman: ["/backoffice/finance/settlements"] },
  [P.SETTLEMENTS_MANAGE]: { grup: "keuangan", butuh: P.SETTLEMENTS_VIEW },
  [P.FINANCE_REPORTS_VIEW]: {
    grup: "keuangan",
    halaman: [
      "/backoffice/finance/reports/trial-balance",
      "/backoffice/finance/reports/income-statement",
      "/backoffice/finance/reports/balance-sheet",
      "/backoffice/finance/reports/cash-flow",
      "/backoffice/finance/reports/perbandingan",
      "/backoffice/finance/reports/rasio",
      "/backoffice/finance/reports/laba-kanal",
      "/backoffice/finance/anggaran/realisasi",
    ],
  },
  [P.TAX_INVOICES_VIEW]: { grup: "keuangan", halaman: ["/backoffice/finance/faktur-pajak", "/backoffice/finance/pajak/faktur-keluaran"] },
  [P.TAX_INVOICES_MANAGE]: { grup: "keuangan", butuh: P.TAX_INVOICES_VIEW },

  // ── Pembelian & pemasok ──
  [P.PURCHASE_ORDERS_VIEW]: { grup: "pembelian", halaman: ["/backoffice/purchase-orders", "/backoffice/archive"] },
  [P.PURCHASE_ORDERS_CREATE]: {
    grup: "pembelian",
    halaman: ["/backoffice/purchase-orders/new"],
    butuh: P.PURCHASE_ORDERS_VIEW,
  },
  [P.PURCHASE_ORDERS_EDIT]: {
    grup: "pembelian",
    halaman: ["/backoffice/settings/purchasing"],
    butuh: P.PURCHASE_ORDERS_VIEW,
  },
  [P.PURCHASE_ORDERS_APPROVE]: { grup: "pembelian", butuh: P.PURCHASE_ORDERS_VIEW, persetujuan: true },
  [P.SUPPLIER_PAYMENTS_VIEW]: {
    grup: "pembelian",
    halaman: ["/backoffice/supplier-payments", "/backoffice/vendor-payments"],
  },
  [P.SUPPLIER_PAYMENTS_CREATE]: { grup: "pembelian", halaman: ["/backoffice/supplier-payments/baru"], butuh: P.SUPPLIER_PAYMENTS_VIEW },
  [P.SUPPLIER_PAYMENTS_EDIT]: { grup: "pembelian", butuh: P.SUPPLIER_PAYMENTS_VIEW },
  [P.ITEM_REQUESTS_VIEW]: { grup: "pembelian", halaman: ["/backoffice/item-requests"] },
  [P.ITEM_REQUESTS_MANAGE]: { grup: "pembelian", butuh: P.ITEM_REQUESTS_VIEW },
  [P.VENDOR_BILLS_VIEW]: {
    grup: "pembelian",
    halaman: ["/backoffice/vendor-bills", "/backoffice/vendor-bills/belum-ditagih", "/backoffice/vendor-bills/selisih-harga"],
  },
  [P.VENDOR_BILLS_MANAGE]: {
    grup: "pembelian",
    halaman: ["/backoffice/vendor-bills/new"],
    butuh: P.VENDOR_BILLS_VIEW,
  },
  // Selisih harga invoice vs utang tercatat (keputusan pemilik 2026-11-02, P27 + P53). Persetujuan —
  // bawaannya hanya admin. Halamannya berada di bawah Tagihan pemasok (`vendor_bills:view`).
  [P.VENDOR_BILLS_DECIDE_PRICE]: {
    grup: "pembelian",
    halaman: ["/backoffice/vendor-bills/selisih-harga"],
    butuh: P.VENDOR_BILLS_VIEW,
    persetujuan: true,
  },
  [P.VENDOR_RETURNS_VIEW]: { grup: "pembelian", halaman: ["/backoffice/vendor-returns"] },
  [P.VENDOR_RETURNS_CREATE]: {
    grup: "pembelian",
    halaman: ["/backoffice/vendor-returns/new"],
    butuh: P.VENDOR_RETURNS_VIEW,
  },
  [P.VENDOR_RETURNS_MANAGE]: { grup: "pembelian", butuh: P.VENDOR_RETURNS_VIEW },
  [P.SUPPLIERS_VIEW]: { grup: "pembelian", halaman: ["/backoffice/suppliers"] },
  [P.SUPPLIERS_CREATE]: { grup: "pembelian", butuh: P.SUPPLIERS_VIEW },
  [P.SUPPLIERS_EDIT]: { grup: "pembelian", butuh: P.SUPPLIERS_VIEW },
  [P.SUPPLIERS_DELETE]: { grup: "pembelian", butuh: P.SUPPLIERS_VIEW },
  [P.SUPPLIERS_APPROVE]: { grup: "pembelian", butuh: P.SUPPLIERS_VIEW, persetujuan: true },
  [P.SUPPLIER_TYPES_VIEW]: { grup: "pembelian", halaman: ["/backoffice/suppliers/types"] },
  [P.SUPPLIER_TYPES_CREATE]: { grup: "pembelian", butuh: P.SUPPLIER_TYPES_VIEW },
  [P.SUPPLIER_TYPES_EDIT]: { grup: "pembelian", butuh: P.SUPPLIER_TYPES_VIEW },
  [P.SUPPLIER_TYPES_DELETE]: { grup: "pembelian", butuh: P.SUPPLIER_TYPES_VIEW },
  [P.LEAD_TIME_VIEW]: { grup: "pembelian", halaman: ["/backoffice/lead-time"] },
  [P.LEAD_TIME_MANAGE]: { grup: "pembelian", butuh: P.LEAD_TIME_VIEW },

  // ── Gudang & stok ──
  [P.INVENTORY_VIEW]: { grup: "gudang", halaman: ["/backoffice/inventory", "/backoffice/gudang-rusak"] },
  [P.INVENTORY_MANAGE]: {
    grup: "gudang",
    halaman: [
      "/backoffice/inventory/grn/new",
      "/backoffice/inventory/adjustment/new",
      "/backoffice/spg-kiriman-rusak",
      "/backoffice/tukar-barang",
    ],
    butuh: P.INVENTORY_VIEW,
  },
  // Penerimaan barang tanpa PO baru diproses sesudah dikonfirmasi (keputusan pemilik 2026-11-02,
  // P51a). Persetujuan — bawaannya hanya admin. Kartu konfirmasinya ada di rincian GRN.
  [P.GOODS_RECEIPTS_CONFIRM_NO_PO]: {
    grup: "gudang",
    halaman: ["/backoffice/inventory/grn/[id]"],
    butuh: P.INVENTORY_VIEW,
    persetujuan: true,
  },
  [P.INVENTORY_OPNAME_VIEW]: { grup: "gudang", halaman: ["/backoffice/inventory/stock-opname"] },
  [P.INVENTORY_OPNAME_COUNT]: {
    grup: "gudang",
    halaman: ["/backoffice/inventory/stock-opname/new", "/gudang-retur", "/backoffice/retur-toko"],
    butuh: P.INVENTORY_OPNAME_VIEW,
  },
  [P.INVENTORY_OPNAME_APPROVE]: { grup: "gudang", butuh: P.INVENTORY_OPNAME_VIEW, persetujuan: true },
  [P.INVENTORY_RECONCILIATION_VIEW]: { grup: "gudang", halaman: ["/backoffice/inventory/reconciliation"] },
  [P.INVENTORY_RECONCILIATION_MANAGE]: { grup: "gudang", butuh: P.INVENTORY_RECONCILIATION_VIEW },
  [P.DELIVERIES_SHIP]: { grup: "gudang" },
  [P.FIELD_RETURNS_MANAGE]: { grup: "gudang" },
  [P.FIELD_RETURNS_WRITEOFF]: { grup: "gudang", butuh: P.FIELD_RETURNS_MANAGE, persetujuan: true },
  [P.PACKER_MENU]: { grup: "gudang", halaman: ["/packer", "/packer/record"] },
  [P.PACKER_RECORD]: { grup: "gudang", butuh: P.PACKER_MENU },
  [P.PACKER_EDIT]: { grup: "gudang", butuh: P.PACKER_MENU },

  // ── Produksi ──
  [P.FORECAST_VIEW]: { grup: "produksi", halaman: ["/backoffice/forecast", "/backoffice/forecast/reconciliation"] },
  [P.FORECAST_MANAGE]: { grup: "produksi", halaman: ["/backoffice/forecast/import"], butuh: P.FORECAST_VIEW },
  [P.PRODUCTION_PLANNING_VIEW]: {
    grup: "produksi",
    halaman: ["/backoffice/production/planning", "/backoffice/production/follow-up"],
  },
  [P.PRODUCTION_PLANNING_MANAGE]: { grup: "produksi", butuh: P.PRODUCTION_PLANNING_VIEW },
  [P.WORK_ORDERS_VIEW]: {
    grup: "produksi",
    halaman: ["/backoffice/work-orders", "/backoffice/settings/service-types", "/backoffice/service-types"],
  },
  [P.WORK_ORDERS_CREATE]: { grup: "produksi", halaman: ["/backoffice/work-orders/new"], butuh: P.WORK_ORDERS_VIEW },
  [P.WORK_ORDERS_MANAGE]: { grup: "produksi", butuh: P.WORK_ORDERS_VIEW },
  // Nota debet kekurangan aksesoris CMT (WO custody) — finalize Tutup + apply on vendor bills.
  [P.CMT_MATERIAL_CLAIMS_DECIDE]: {
    grup: "produksi",
    butuh: P.WORK_ORDERS_VIEW,
    persetujuan: true,
  },
  [P.NOTA_REGISTER_VIEW]: { grup: "produksi", halaman: ["/backoffice/work-orders/nota-register"] },
  [P.PRODUCTION_COLORS_VIEW]: {
    grup: "produksi",
    halaman: ["/backoffice/production/colors", "/backoffice/production/palette"],
  },
  [P.PRODUCTION_COLORS_MANAGE]: { grup: "produksi", butuh: P.PRODUCTION_COLORS_VIEW },

  // ── Kreatif ──
  [P.CREATIVE_VIEW]: {
    grup: "kreatif",
    halaman: [
      "/backoffice/kreatif",
      "/backoffice/kreatif/kolaborasi",
      "/backoffice/kreatif/kol",
      "/backoffice/kreatif/campaign",
      "/backoffice/kreatif/sampel",
      "/backoffice/kreatif/konten-kol",
      "/backoffice/kreatif/performa",
      "/backoffice/kreatif/brand",
      "/backoffice/kreatif/pembayaran",
      "/backoffice/kreatif/kalender",
      "/backoffice/kreatif/laporan",
      "/backoffice/kreatif/konten",
      "/backoffice/kreatif/pemantauan",
      "/backoffice/kreatif/periksa",
      "/backoffice/kreatif/pengaturan",
    ],
  },
  [P.CREATIVE_MANAGE]: { grup: "kreatif", butuh: P.CREATIVE_VIEW },

  // ── Data master ──
  [P.ITEMS_VIEW]: {
    grup: "dataMaster",
    halaman: [
      "/backoffice/items",
      "/backoffice/items/categories",
      "/backoffice/items/size-charts",
      "/backoffice/items/labels",
    ],
  },
  [P.ITEMS_CREATE]: { grup: "dataMaster", halaman: ["/backoffice/items/new"], butuh: P.ITEMS_VIEW },
  [P.ITEMS_EDIT]: { grup: "dataMaster", butuh: P.ITEMS_VIEW },
  [P.ITEMS_DELETE]: { grup: "dataMaster", butuh: P.ITEMS_VIEW },
  [P.ITEMS_MANAGE]: { grup: "dataMaster", butuh: P.ITEMS_VIEW },

  // ── Pengaturan & keamanan ──
  [P.SETTINGS_SECURITY_VIEW]: {
    grup: "pengaturan",
    halaman: [
      "/backoffice/settings",
      "/backoffice/settings/security",
      "/backoffice/jubelio/settings",
      "/backoffice/jubelio/categories",
      "/backoffice/jubelio/migration",
      "/backoffice/jubelio/couriers",
    ],
  },
  [P.SETTINGS_SECURITY_MANAGE]: {
    grup: "pengaturan",
    halaman: ["/backoffice/settings/users"],
    butuh: P.SETTINGS_SECURITY_VIEW,
  },
  [P.SETTINGS_RBAC_VIEW]: { grup: "pengaturan", halaman: ["/backoffice/settings/rbac"] },
  [P.SETTINGS_RBAC_MANAGE]: { grup: "pengaturan", butuh: P.SETTINGS_RBAC_VIEW },
  [P.SETTINGS_DOCUMENTS_VIEW]: {
    grup: "pengaturan",
    halaman: ["/backoffice/settings/documents", "/backoffice/settings/item-codes"],
  },
  [P.SETTINGS_DOCUMENTS_MANAGE]: { grup: "pengaturan", butuh: P.SETTINGS_DOCUMENTS_VIEW },
  [P.SETTINGS_TAX_VIEW]: { grup: "pengaturan", halaman: ["/backoffice/settings/tax"] },
  [P.SETTINGS_TAX_MANAGE]: { grup: "pengaturan", butuh: P.SETTINGS_TAX_VIEW },
  [P.SETTINGS_UOM_VIEW]: { grup: "pengaturan", halaman: ["/backoffice/settings/uom"] },
  [P.SETTINGS_UOM_MANAGE]: { grup: "pengaturan", butuh: P.SETTINGS_UOM_VIEW },
  [P.SETTINGS_PACK_RATIO_VIEW]: { grup: "pengaturan", halaman: ["/backoffice/settings/pack-ratio"] },
  [P.SETTINGS_PACK_RATIO_MANAGE]: { grup: "pengaturan", butuh: P.SETTINGS_PACK_RATIO_VIEW },

  // ── Sistem ──
  [P.AUDIT_TRAIL_VIEW]: { grup: "sistem", halaman: ["/backoffice/audit-trail"] },
  [P.JUBELIO_ADMIN_VIEW]: { grup: "sistem", halaman: ["/backoffice/jubelio/admin"] },
  // Asisten VIRA: tidak membuka halaman kantor; VIRA hanya membaca yang sudah boleh dibaca lewat izin lain.
  [P.VIRA_USE]: { grup: "sistem" },
  // Menerapkan perubahan lewat VIRA (setelah konfirmasi); tidak membuka halaman kantor.
  [P.VIRA_WRITE]: { grup: "sistem" },
};

/** Kode izin → potongan kunci i18n (titik dua tidak dipakai di kunci). */
export function kunciIzin(kode: string): string {
  return kode.replace(/:/g, "_");
}

export const PENJELASAN_IZIN: Readonly<Record<KodeIzin, PenjelasanIzin>> = Object.fromEntries(
  Object.entries(ISIAN).map(([kode, isian]) => {
    const k = kunciIzin(kode);
    const entri: PenjelasanIzin = {
      grup: isian.grup,
      label: `izin.${k}.label`,
      keterangan: `izin.${k}.keterangan`,
      halaman: isian.halaman ?? [],
      ...(isian.butuh ? { butuh: isian.butuh } : {}),
      ...(isian.persetujuan ? { persetujuan: true as const } : {}),
    };
    return [kode, entri];
  }),
) as Record<KodeIzin, PenjelasanIzin>;

const URUTAN_KODE = new Map(Object.keys(ISIAN).map((kode, i) => [kode, i]));

/** Kode izin persetujuan, berurutan seperti di editor. */
export const IZIN_PERSETUJUAN: readonly KodeIzin[] = (Object.keys(ISIAN) as KodeIzin[]).filter(
  (kode) => ISIAN[kode].persetujuan === true,
);

/**
 * Izin persetujuan yang SENGAJA dipegang peran kantor sejak awal, karena pemilik
 * memutuskannya sendiri — selebihnya persetujuan bawaannya hanya admin. Dua pengecualian,
 * keduanya keputusan pemilik 2026-11-02: retur pembeli SPG disetujui admin dan Admin
 * Penjualan, dan Keuangan menandai gaji & komisi SPG dibayar (Q9) — dari halaman Komisi SPG
 * saja, tanpa layar SPG lain (P28).
 *
 * `peran-kantor.test.ts` mewajibkan izin persetujuan tiap peran kantor di `seed.ts` dan
 * di kedua `seed-office-roles-permissions.sql` sama PERSIS dengan daftar ini, jadi
 * pengecualian baru harus ditulis di sini dulu — tidak bisa menyelinap lewat seed.
 */
export const PERSETUJUAN_BAWAAN_PERAN_KANTOR: Readonly<
  Record<"KEUANGAN" | "ADMIN_PENJUALAN" | "ADMIN_PAJAK", readonly KodeIzin[]>
> = {
  KEUANGAN: [P.SPG_COMMISSION_PAY],
  ADMIN_PENJUALAN: [P.SPG_RETURNS_APPROVE],
  ADMIN_PAJAK: [],
};

export function penjelasanIzin(kode: string): PenjelasanIzin | null {
  return Object.prototype.hasOwnProperty.call(PENJELASAN_IZIN, kode)
    ? PENJELASAN_IZIN[kode as KodeIzin]
    : null;
}

export function grupIzin(kode: string): GrupTampil {
  return penjelasanIzin(kode)?.grup ?? GRUP_LAINNYA;
}

/** Urutan tampil: grup menurut `GRUP_IZIN` (lainnya di akhir), lalu urutan entri. */
export function bandingkanIzin(a: string, b: string): number {
  const ga = grupIzin(a);
  const gb = grupIzin(b);
  const ia = ga === GRUP_LAINNYA ? GRUP_IZIN.length : GRUP_IZIN.indexOf(ga);
  const ib = gb === GRUP_LAINNYA ? GRUP_IZIN.length : GRUP_IZIN.indexOf(gb);
  if (ia !== ib) return ia - ib;
  const ua = URUTAN_KODE.get(a) ?? Number.MAX_SAFE_INTEGER;
  const ub = URUTAN_KODE.get(b) ?? Number.MAX_SAFE_INTEGER;
  return ua !== ub ? ua - ub : a.localeCompare(b);
}

/** Grup pekerjaan yang tercakup sekumpulan kode izin, berurutan, tanpa ganda. */
export function grupTercakup(kode: readonly string[]): GrupTampil[] {
  const ada = new Set<GrupTampil>(kode.map(grupIzin));
  const urutan: readonly GrupTampil[] = [...GRUP_IZIN, GRUP_LAINNYA];
  return urutan.filter((g) => ada.has(g));
}

/**
 * Rute untuk baris "Membuka": rute rincian (`[id]`) dibuang bila halaman
 * induknya sudah tercantum — "Pesanan" sudah mencakup daftar ambilnya.
 */
export function halamanRingkas(halaman: readonly string[]): string[] {
  const unik = [...new Set(halaman)];
  return unik.filter(
    (r) => !r.includes("[") || !unik.some((lain) => lain !== r && !lain.includes("[") && r.startsWith(`${lain}/`)),
  );
}

/** Pohon menu kantor seperlunya (`navItems` di BackofficeShell). */
export type MenuRingkas = readonly {
  labelKey: string;
  href: string;
  children?: readonly { labelKey: string; href: string }[];
}[];

/**
 * Letak sebuah rute di menu samping, sebagai daftar kunci `navigation.*`
 * (grup lalu anak). `tepat` = rute itu sendiri entri menu; selain itu entri
 * menu dengan awalan terpanjang, dan pemanggil menambahkan nama halamannya.
 * Null bila rute tidak berada di bawah menu mana pun.
 */
export function letakDiMenu(
  rute: string,
  menu: MenuRingkas,
): { jalur: string[]; tepat: boolean } | null {
  let terbaik: { jalur: string[]; panjang: number; tepat: boolean } | null = null;
  const pertimbangkan = (href: string, jalur: string[]) => {
    const tepat = rute === href;
    if (!tepat && !rute.startsWith(`${href}/`)) return;
    if (!terbaik || href.length > terbaik.panjang || (href.length === terbaik.panjang && jalur.length > terbaik.jalur.length)) {
      terbaik = { jalur, panjang: href.length, tepat };
    }
  };
  for (const item of menu) {
    if (item.children?.length) {
      for (const anak of item.children) {
        // Anak yang namanya sama dengan grupnya (Inventori › Inventori) cukup sekali.
        pertimbangkan(anak.href, anak.labelKey === item.labelKey ? [item.labelKey] : [item.labelKey, anak.labelKey]);
      }
    }
    pertimbangkan(item.href, [item.labelKey]);
  }
  const hasil = terbaik as { jalur: string[]; panjang: number; tepat: boolean } | null;
  return hasil ? { jalur: hasil.jalur, tepat: hasil.tepat } : null;
}

/** Pencarian tanpa membedakan huruf besar dan tanda aksen; semua kata harus ada. */
export function cocokCari(kueri: string, teks: readonly string[]): boolean {
  const rata = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase();
  const kata = rata(kueri).split(/\s+/).filter(Boolean);
  if (kata.length === 0) return true;
  const isi = rata(teks.join(" "));
  return kata.every((k) => isi.includes(k));
}

/**
 * Keterangan bawaan seed (bahasa Inggris) untuk peran yang dibuat sistem.
 * Hanya bila keterangan di basis data SAMA PERSIS dengan ini, layar memakai
 * terjemahannya — keterangan yang diketik pemilik tidak pernah ditimpa.
 * Tiga peran kantor ditulis juga oleh `seed-office-roles-permissions.sql`
 * dengan teks yang sama persis.
 */
export const DESKRIPSI_PERAN_BAWAAN: Readonly<Record<string, string>> = {
  ADMIN: "System administrator with full access",
  PURCHASER: "Purchasing staff - manages suppliers, POs, and payments",
  WAREHOUSE: "Warehouse staff - manages inventory",
  PRODUCTION: "Production staff - manages work orders",
  SALESMAN: "Field salesman — PWA-only access",
  SPG: "In-store promoter — PWA-only access, fixed to one store",
  PACKER: "Packer — Record Packer video packing surface",
  KEUANGAN: "Finance — verifies payments against the bank statement, journals and financial reports",
  ADMIN_PENJUALAN: "Sales admin — records the sales-note number on consignment cycles",
  ADMIN_PAJAK: "Tax admin — records tax-invoice numbers for billing notes and consignment",
};

/** Kunci i18n (namespace `izinPeran`) terjemahan keterangan peran bawaan, atau null. */
export function kunciDeskripsiPeran(nama: string, deskripsi: string | null | undefined): string | null {
  const bawaan = Object.prototype.hasOwnProperty.call(DESKRIPSI_PERAN_BAWAAN, nama) ? DESKRIPSI_PERAN_BAWAAN[nama] : null;
  if (!bawaan || (deskripsi ?? "").trim() !== bawaan) return null;
  return `peranBawaan.${nama}`;
}
