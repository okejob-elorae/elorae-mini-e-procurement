import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/*
 * `jurnal-tertunda.ts` dan `admin-fanout.ts` menarik Prisma/Firebase — di sini
 * hanya fungsi murninya yang dipakai, jadi modul basis datanya ditiru.
 */
vi.mock("@elorae/db", () => ({ prisma: {} }));
vi.mock("./recipients", () => ({ getUsersWithPermission: vi.fn(), sendNotificationToUsers: vi.fn() }));

import { NOTIFICATION_TYPES, getNotificationHref } from "./navigation";
import { JENIS_KABAR } from "./kabar-pengguna";
import { toFcmData } from "./admin-fanout";
import { sumberNotifikasiJurnal } from "@/lib/finance/jurnal-tertunda";
import { JENIS_TERTUNDA_LAPANGAN } from "@/lib/finance/lapangan/aturan";
import { JENIS_TERTUNDA_OPERASIONAL } from "@/lib/finance/operasional/aturan";

describe("getNotificationHref — field sales order rejection", () => {
  it("opens the rejected order on the salesman's phone, else its store, else his orders", () => {
    expect(getNotificationHref("FIELD_SALES_ORDER_REJECTED", { orderId: "o1", storeId: "s1" }, "pwa")).toBe("/pwa/orders/o1");
    expect(getNotificationHref("FIELD_SALES_ORDER_REJECTED", { storeId: "s1" }, "pwa")).toBe("/pwa/stores/s1");
    expect(getNotificationHref("FIELD_SALES_ORDER_REJECTED", {}, "pwa")).toBe("/pwa/orders");
  });

  it("opens the konsi order an admin pushed, on the salesman's phone", () => {
    expect(getNotificationHref("KONSI_ORDER_PUSHED", { orderId: "o1", storeId: "s1" }, "pwa")).toBe("/pwa/orders/o1");
    expect(getNotificationHref("KONSI_ORDER_PUSHED", { storeId: "s1" }, "pwa")).toBe("/pwa/stores/s1");
    expect(getNotificationHref("KONSI_ORDER_PUSHED", {}, "pwa")).toBe("/pwa/orders");
  });
});

describe("getNotificationHref — collector assignment and settlement approval", () => {
  it("opens the assigned receivable, else the queue, in the PWA", () => {
    expect(getNotificationHref("COLLECTOR_ASSIGNED", { receivableId: "r1", count: "1" }, "pwa")).toBe("/pwa/collections/r1");
    expect(getNotificationHref("COLLECTOR_ASSIGNED", { count: "3" }, "pwa")).toBe("/pwa/collections");
    expect(getNotificationHref("COLLECTOR_ASSIGNED", { receivableId: "", count: "3" }, "pwa")).toBe("/pwa/collections");
  });

  it("opens the store's settlements for an approval, like a rejection", () => {
    expect(getNotificationHref("SETTLEMENT_APPROVED", { settlementId: "s1", storeId: "st1" }, "pwa")).toBe("/pwa/pelunasan/st1");
    expect(getNotificationHref("SETTLEMENT_APPROVED", {}, "pwa")).toBe("/pwa/pelunasan");
  });
});

describe("getNotificationHref — types without a destination", () => {
  it("returns null for a known type that has no screen and for an unrecognised type", () => {
    expect(getNotificationHref("CREDIT_LIMIT_HOLD", { orderId: "o1" })).toBeNull();
    expect(getNotificationHref("SOMETHING_NEW", { id: "x" })).toBeNull();
  });
});

describe("getNotificationHref — field retur count mismatch", () => {
  it("opens the store in the PWA, for the salesman who raised the retur", () => {
    expect(getNotificationHref("FIELD_RETURN_MISMATCH", { storeId: "s1", returnId: "r1" }, "pwa")).toBe("/pwa/stores/s1");
    // Tanpa toko tidak ada layar HP-nya: ketukannya hanya menandai dibaca (dan push jatuh ke Kabar).
    expect(getNotificationHref("FIELD_RETURN_MISMATCH", { returnId: "r1" }, "pwa")).toBeNull();
    expect(getNotificationHref("FIELD_RETURN_MISMATCH", { storeId: "", returnId: "r1" }, "pwa")).toBeNull();
  });

  it("keeps opening the retur in the backoffice", () => {
    expect(getNotificationHref("FIELD_RETURN_MISMATCH", { storeId: "s1", returnId: "r1" })).toBe("/backoffice/field-returns/r1");
    expect(getNotificationHref("FIELD_RETURN_MISMATCH", { storeId: "s1" }, "backoffice")).toBe("/backoffice/field-returns");
  });
});

describe("getNotificationHref — konsi count schedule and report categories", () => {
  it("opens the stocktake a count notification names, in the backoffice", () => {
    expect(getNotificationHref("KONSI_COUNT_DUE", { storeId: "s1", stocktakeId: "st1" })).toBe("/backoffice/store-stocktakes/st1");
    expect(getNotificationHref("KONSI_COUNT_OVERDUE", { storeId: "s1", stocktakeId: "st1" })).toBe("/backoffice/store-stocktakes/st1");
  });

  it("falls back to the store when an overdue alert names no open stocktake, and to the register when it names nothing", () => {
    expect(getNotificationHref("KONSI_COUNT_OVERDUE", { storeId: "s1", stocktakeId: "" })).toBe("/backoffice/stores/s1");
    expect(getNotificationHref("KONSI_COUNT_OVERDUE", {})).toBe("/backoffice/store-stocktakes");
  });

  it("sends the SPG to the PWA count screen", () => {
    expect(getNotificationHref("KONSI_COUNT_DUE", { storeId: "s1", stocktakeId: "st1" }, "pwa")).toBe("/pwa/spg/stocktake");
  });

  it("opens the auto-created report for READY and HELD", () => {
    expect(getNotificationHref("KONSI_REPORT_READY", { sellThroughId: "slt1" })).toBe("/backoffice/konsi-sell-through/slt1");
    expect(getNotificationHref("KONSI_REPORT_HELD", { sellThroughId: "slt1" })).toBe("/backoffice/konsi-sell-through/slt1");
    expect(getNotificationHref("KONSI_REPORT_READY", {})).toBe("/backoffice/konsi-sell-through");
  });

  it("opens the closing stocktake for BLOCKED, where the refusal and the create button live", () => {
    expect(getNotificationHref("KONSI_REPORT_BLOCKED", { stocktakeId: "st1", code: "DRAFT_EXISTS" })).toBe("/backoffice/store-stocktakes/st1");
    expect(getNotificationHref("KONSI_REPORT_BLOCKED", {})).toBe("/backoffice/store-stocktakes");
  });
});

describe("getNotificationHref — order approval and store change", () => {
  it("opens the order awaiting approval, else the register", () => {
    expect(getNotificationHref("PENDING_ORDER_APPROVAL", { orderId: "o1" })).toBe("/backoffice/field-sales-orders/o1");
    expect(getNotificationHref("PENDING_ORDER_APPROVAL", {})).toBe("/backoffice/field-sales-orders");
    expect(getNotificationHref("PENDING_ORDER_APPROVAL", { orderId: "" })).toBe("/backoffice/field-sales-orders");
  });

  it("opens the store a change request names, else the store list", () => {
    expect(getNotificationHref("STORE_CHANGE_REQUEST", { storeId: "s1" })).toBe("/backoffice/stores/s1");
    expect(getNotificationHref("STORE_CHANGE_REQUEST", {})).toBe("/backoffice/stores");
    expect(getNotificationHref("STORE_CHANGE_REQUEST", { storeId: "" })).toBe("/backoffice/stores");
  });
});

describe("getNotificationHref — JOURNAL_PENDING", () => {
  const fallback = "/backoffice/finance/journals?status=tertunda";
  const href = (data: Record<string, unknown>) => getNotificationHref("JOURNAL_PENDING", data);

  it("opens the sales order for a sales sweep failure", () => {
    expect(href({ orderId: "o1", kind: "revenue" })).toBe("/backoffice/sales-orders/o1");
    expect(href({ orderId: "o1", kind: "cogs" })).toBe("/backoffice/sales-orders/o1");
  });

  it("opens the sales return, not an order, when the metadata carries salesReturnId", () => {
    expect(href({ salesReturnId: "r1", kind: "revenue" })).toBe("/backoffice/returns/r1");
    expect(href({ salesReturnId: "r1", kind: "cogs" })).toBe("/backoffice/returns/r1");
  });

  it("opens the opname, which carries no kind", () => {
    expect(href({ opnameId: "op1" })).toBe("/backoffice/inventory/stock-opname/op1");
  });

  it("opens the work order for an fg_receipt", () => {
    expect(href({ woId: "w1", receiptId: "rc1", kind: "fg_receipt" })).toBe("/backoffice/work-orders/w1");
  });

  it("opens the GRN tab for receipt and reversal", () => {
    expect(href({ grnId: "g1", kind: "receipt" })).toBe("/backoffice/inventory?tab=grn");
    expect(href({ grnId: "g1", kind: "reversal" })).toBe("/backoffice/inventory?tab=grn");
  });

  it("opens the purchase order for supplier payment kinds", () => {
    expect(href({ docId: "po1", kind: "supplier_payment" })).toBe("/backoffice/purchase-orders/po1");
    expect(href({ docId: "po1", kind: "supplier_payment_reversal" })).toBe("/backoffice/purchase-orders/po1");
  });

  it("opens the payment for ar_payment kinds", () => {
    expect(href({ docId: "p1", kind: "ar_payment" })).toBe("/backoffice/finance/payments/p1");
    expect(href({ docId: "p1", kind: "ar_payment_void" })).toBe("/backoffice/finance/payments/p1");
  });

  it("opens the sell-through report for every konsi kind", () => {
    expect(href({ docId: "slt1", kind: "konsi_sell_through_revenue" })).toBe("/backoffice/konsi-sell-through/slt1");
    expect(href({ docId: "slt1", kind: "konsi_sell_through_shrinkage_void" })).toBe("/backoffice/konsi-sell-through/slt1");
  });

  it("opens the receivable for a field delivery when it is known, else the register", () => {
    expect(href({ docId: "d1", kind: "field_delivery_revenue", receivableId: "rv1" })).toBe("/backoffice/finance/piutang/rv1");
    expect(href({ docId: "d1", kind: "field_delivery_cogs", receivableId: "rv1" })).toBe("/backoffice/finance/piutang/rv1");
    expect(href({ docId: "d1", kind: "field_delivery_revenue" })).toBe("/backoffice/finance/piutang");
    expect(href({ docId: "d1", kind: "field_delivery_revenue", receivableId: "" })).toBe("/backoffice/finance/piutang");
  });

  it("opens the van sale and the van reconcile", () => {
    expect(href({ docId: "vs1", kind: "van_sale" })).toBe("/backoffice/van-sales/vs1");
    expect(href({ docId: "vr1", kind: "van_reconcile" })).toBe("/backoffice/canvassing/reconcile/vr1");
  });

  it("opens the canvasser for a van_load when known, else the canvassing list", () => {
    expect(href({ docId: "vl1", kind: "van_load", canvasserId: "c1" })).toBe("/backoffice/canvassing/c1");
    expect(href({ docId: "vl1", kind: "van_load" })).toBe("/backoffice/canvassing");
  });

  it("falls back to the journal register for an unknown kind or a missing id", () => {
    expect(href({ docId: "x1", kind: "something_new" })).toBe(fallback);
    expect(href({})).toBe(fallback);
    expect(href({ kind: "van_sale" })).toBe(fallback);
    expect(href({ docId: "", kind: "ar_payment" })).toBe(fallback);
    expect(href({ orderId: "", kind: "revenue" })).toBe(fallback);
    expect(href({ grnId: "", kind: "receipt" })).toBe(fallback);
  });
});

describe("getNotificationHref — PO payment reminder", () => {
  it("opens the PO, and falls back to the PO list when the id is missing", () => {
    expect(getNotificationHref("PO_PAYMENT_DUE", { poId: "po1" })).toBe("/backoffice/purchase-orders/po1");
    expect(getNotificationHref("PO_PAYMENT_DUE", {})).toBe("/backoffice/purchase-orders");
    expect(getNotificationHref("PO_PAYMENT_DUE", { poId: "" })).toBe("/backoffice/purchase-orders");
  });
});

describe("getNotificationHref — new sales return", () => {
  it("opens the return, and falls back to the returns list when the id is missing", () => {
    expect(getNotificationHref("SALES_RETURN_RECEIVED", { salesReturnId: "sr1" })).toBe("/backoffice/returns/sr1");
    expect(getNotificationHref("SALES_RETURN_RECEIVED", {})).toBe("/backoffice/returns");
    expect(getNotificationHref("SALES_RETURN_RECEIVED", { salesReturnId: "" })).toBe("/backoffice/returns");
  });
});

/**
 * Isi `data` baris lonceng persis seperti yang ditulis `fanOutAdminNotification`:
 * metadata `AdminNotification` diratakan oleh `toFcmData` (null dibuang, angka
 * jadi teks) ditambah `adminNotificationId`.
 */
function dataLonceng(metadata: Record<string, unknown>): Record<string, unknown> {
  return { adminNotificationId: "notif-1", ...toFcmData(metadata) };
}

// Jurnal yang gagal diposting tidak ada di daftar terposting — cadangannya tab Tertunda.
const FALLBACK_JURNAL = "/backoffice/finance/journals?status=tertunda";

/*
 * Bentuk metadata nyata dari setiap penulis JOURNAL_PENDING (dibaca dari
 * penulisnya: post-van-journal-safely, post-supplier-payment-journal-safely,
 * actions/grn, actions/production, actions/stock-opname,
 * actions/sales-return-decision, finance/sales/sweep).
 */
const KASUS_JURNAL: { nama: string; metadata: Record<string, unknown>; href: string }[] = [
  {
    nama: "penjualan van",
    metadata: { docId: "sale-1", kind: "van_sale", reason: "UNMAPPED_ROLE", role: "CASH" },
    href: "/backoffice/van-sales/sale-1",
  },
  {
    nama: "rekonsiliasi van",
    metadata: { docId: "rec-1", kind: "van_reconcile", reason: "ERROR", role: null },
    href: "/backoffice/canvassing/reconcile/rec-1",
  },
  {
    nama: "muat van (kanvaser dilengkapi route)",
    metadata: { docId: "load-1", kind: "van_load", reason: "UNMAPPED_ROLE", role: "INVENTORY_VAN", canvasserId: "user-9" },
    href: "/backoffice/canvassing/user-9",
  },
  {
    nama: "pembayaran pemasok",
    metadata: { docId: "po-1", kind: "supplier_payment", reason: "GRN_JOURNALS_INCOMPLETE", role: null },
    href: "/backoffice/purchase-orders/po-1",
  },
  {
    nama: "pembalikan pembayaran pemasok",
    metadata: { docId: "po-2", kind: "supplier_payment_reversal", reason: "UNMAPPED_ROLE", role: "AP" },
    href: "/backoffice/purchase-orders/po-2",
  },
  {
    nama: "GRN",
    metadata: { grnId: "grn-1", kind: "receipt", reason: "UNMAPPED_ROLE", role: "AP" },
    href: "/backoffice/inventory?tab=grn",
  },
  {
    nama: "pembalikan GRN",
    metadata: { grnId: "grn-2", kind: "reversal", reason: "ERROR", role: null },
    href: "/backoffice/inventory?tab=grn",
  },
  {
    nama: "penerimaan barang jadi",
    metadata: { receiptId: "fg-1", woId: "wo-1", kind: "fg_receipt", reason: "UNMAPPED_ROLE", role: "INVENTORY_FG" },
    href: "/backoffice/work-orders/wo-1",
  },
  {
    nama: "opname",
    metadata: { opnameId: "op-1", reason: "UNMAPPED_ROLE", role: "INVENTORY" },
    href: "/backoffice/inventory/stock-opname/op-1",
  },
  {
    nama: "retur penjualan (pendapatan)",
    metadata: { salesReturnId: "sr-1", kind: "revenue", reason: "UNMAPPED_ROLE", role: "AR" },
    href: "/backoffice/returns/sr-1",
  },
  {
    nama: "retur penjualan (HPP)",
    metadata: { salesReturnId: "sr-2", kind: "cogs", reason: "ERROR", role: null },
    href: "/backoffice/returns/sr-2",
  },
  {
    nama: "pesanan marketplace (pendapatan)",
    metadata: { orderId: "so-1", kind: "revenue", reason: "UNMAPPED_ROLE", role: "SALES_REVENUE" },
    href: "/backoffice/sales-orders/so-1",
  },
  {
    nama: "pesanan marketplace (HPP)",
    metadata: { orderId: "so-2", kind: "cogs", reason: "UNMAPPED_ROLE", role: "COGS" },
    href: "/backoffice/sales-orders/so-2",
  },
  {
    nama: "fee/pembayaran KOL (jurnal-kol)",
    metadata: { docId: "kolab-1", kind: "kol_kolaborasi", reason: "UNMAPPED_ROLE", role: "KOL_EXPENSE", docNo: "BRIEF/2026/0001" },
    href: "/backoffice/kreatif/kolaborasi/kolab-1?tab=pembayaran",
  },
  {
    nama: "sampel KOL (jurnal-kol)",
    metadata: { docId: "kirim-1", kind: "kol_sampel", reason: "UNMAPPED_ROLE", role: "KOL_EXPENSE", collabId: "kolab-1" },
    href: "/backoffice/kreatif/kolaborasi/kolab-1?tab=pembayaran",
  },
  // Jurnal lapangan (lib/finance/lapangan/tertunda.ts): posting ulang di layar rekonsiliasi piutang.
  // Daftarnya diambil dari kontraknya (`JENIS_TERTUNDA_LAPANGAN`), sama seperti jurnal operasional di bawah.
  ...Object.values(JENIS_TERTUNDA_LAPANGAN).map((kind) => ({
    nama: `jurnal lapangan ${kind}`,
    metadata: { docId: `${kind}-1`, kind, reason: "UNMAPPED_ROLE", role: "AR_STORE", docNo: "X/1" },
    href: "/backoffice/finance/rekonsiliasi-piutang#tertunda",
  })),
  /*
   * Jurnal operasional (lib/finance/operasional/tertunda.ts): posting ulang di layar rekonsiliasi
   * persediaan. Daftarnya DIAMBIL dari kontraknya (`JENIS_TERTUNDA_OPERASIONAL`), bukan diketik:
   * daftar ketikan pernah tertinggal `konsi_pindah` dan `konsi_retur_lapangan`, sehingga jurnal
   * keduanya yang gagal membuka buku jurnal umum — tanpa tombol posting ulang — dan tidak ada tes
   * yang gagal.
   */
  ...Object.values(JENIS_TERTUNDA_OPERASIONAL).map((kind) => ({
    nama: `jurnal operasional ${kind}`,
    metadata: { docId: `${kind}-1`, kind, reason: "UNMAPPED_ROLE", role: "INVENTORY_CONSIGNMENT", docNo: "X/1" },
    href: "/backoffice/finance/rekonsiliasi-persediaan#tertunda",
  })),
];

describe("getNotificationHref — JOURNAL_PENDING menaut ke dokumennya", () => {
  for (const k of KASUS_JURNAL) {
    it(k.nama, () => {
      expect(getNotificationHref("JOURNAL_PENDING", dataLonceng(k.metadata))).toBe(k.href);
    });
  }

  it("muat van tanpa kanvaser (route belum melengkapi) → daftar kanvasing", () => {
    expect(
      getNotificationHref("JOURNAL_PENDING", dataLonceng({ docId: "load-1", kind: "van_load", reason: "ERROR" })),
    ).toBe("/backoffice/canvassing");
  });

  it("penerimaan barang jadi tanpa woId → daftar SPK", () => {
    expect(
      getNotificationHref("JOURNAL_PENDING", dataLonceng({ receiptId: "fg-1", kind: "fg_receipt", reason: "ERROR" })),
    ).toBe("/backoffice/work-orders");
  });

  it("bentuk tak dikenal (mis. baris isian ulang yang hanya membawa adminNotificationId) → buku jurnal", () => {
    expect(getNotificationHref("JOURNAL_PENDING", { adminNotificationId: "n1" })).toBe(FALLBACK_JURNAL);
    expect(getNotificationHref("JOURNAL_PENDING", dataLonceng({ docId: "x", kind: "lain" }))).toBe(FALLBACK_JURNAL);
  });

  /*
   * `sumberNotifikasiJurnal` adalah pembaca metadata yang sudah dipakai
   * Beranda. Tidak bisa diimpor ke tautan ini (menarik Prisma ke bundel
   * klien), jadi tes ini menjaga keduanya tetap sepakat: setiap bentuk yang
   * dikenali Beranda juga punya tautan ke dokumen, bukan cadangan umum.
   */
  it("setiap bentuk yang dikenali sumberNotifikasiJurnal punya tautan dokumen", () => {
    for (const k of KASUS_JURNAL) {
      const data = dataLonceng(k.metadata);
      expect(sumberNotifikasiJurnal(data), k.nama).not.toBeNull();
      expect(getNotificationHref("JOURNAL_PENDING", data), k.nama).not.toBe(FALLBACK_JURNAL);
    }
  });

  it("id di-encode, bukan ditempel mentah", () => {
    expect(getNotificationHref("JOURNAL_PENDING", dataLonceng({ opnameId: "a/b?c" }))).toBe(
      "/backoffice/inventory/stock-opname/a%2Fb%3Fc",
    );
  });
});

describe("getNotificationHref — persetujuan pesanan dan perubahan toko", () => {
  it("PENDING_ORDER_APPROVAL → rincian pesanan lapangan", () => {
    const data = dataLonceng({
      orderId: "fso-1",
      orderNo: "PUTUS/2026/00001",
      orderType: "PUTUS",
      storeId: "st-1",
      total: 125000,
      kreditDitahan: false,
      remoteChannel: null,
    });
    expect(getNotificationHref("PENDING_ORDER_APPROVAL", data)).toBe("/backoffice/field-sales-orders/fso-1");
  });

  it("PENDING_ORDER_APPROVAL tanpa orderId → daftar pesanan lapangan", () => {
    expect(getNotificationHref("PENDING_ORDER_APPROVAL", { adminNotificationId: "n1" })).toBe(
      "/backoffice/field-sales-orders",
    );
  });

  it("STORE_CHANGE_REQUEST → rincian toko (kartu tinjauan ada di sana)", () => {
    const data = dataLonceng({ storeChangeRequestId: "scr-1", storeId: "st-7" });
    expect(getNotificationHref("STORE_CHANGE_REQUEST", data)).toBe("/backoffice/stores/st-7");
  });

  it("STORE_CHANGE_REQUEST tanpa storeId → daftar toko", () => {
    expect(getNotificationHref("STORE_CHANGE_REQUEST", { adminNotificationId: "n1" })).toBe("/backoffice/stores");
  });
});

describe("getNotificationHref — jenis lain", () => {
  it("GRN_CREATED membuka tab GRN, bukan tab stok", () => {
    expect(getNotificationHref("GRN_CREATED", { grnId: "g1", docNumber: "GRN/1" })).toBe(
      "/backoffice/inventory?tab=grn",
    );
  });

  it("data kosong (null) tetap membawa ke daftar untuk jenis yang dikenal", () => {
    expect(getNotificationHref("DOC_NUMBER_ALTERED", null)).toBe("/backoffice/settings/documents");
    expect(getNotificationHref("PO_OVERDUE", null)).toBe("/backoffice/purchase-orders");
  });

  it("data berupa teks JSON dibaca seperti objek", () => {
    expect(getNotificationHref("PENDING_ORDER_APPROVAL", JSON.stringify({ orderId: "fso-9" }))).toBe(
      "/backoffice/field-sales-orders/fso-9",
    );
  });

  it("jenis tak dikenal tetap null (ketukan hanya menandai dibaca)", () => {
    expect(getNotificationHref("JENIS_ANEH", { a: "b" })).toBeNull();
  });

  it("jenis lama tidak berubah", () => {
    expect(getNotificationHref("PO_CREATED", { poId: "p1" })).toBe("/backoffice/purchase-orders/p1");
    expect(getNotificationHref("WO_OVERDUE", { woId: "w1" })).toBe("/backoffice/work-orders/w1");
    expect(getNotificationHref("TAX_INVOICE_PENDING", {})).toBe("/backoffice/finance/faktur-pajak");
  });
});

/*
 * Kabar (`kabariPengguna`) untuk orang kantor. BKM dan NRT yang dicatat dari
 * kantor membuat pencatatnya jadi "pelapor" (`buatKlaimAction`: salesmanId =
 * pengguna sesi), jadi keputusan keuangan/gudang tiba di LONCENG KANTOR-nya.
 * Tautan HP-nya (`tautanKabar`, /pwa/…) tidak berguna di sana; dokumen yang sama
 * punya halaman kantor. Kabar khusus HP (jadwal, SPG, ringkasan) tetap null.
 */
describe("getNotificationHref — kabar yang sampai ke lonceng kantor", () => {
  it.each([
    ["PELUNASAN_TERVERIFIKASI", { claimId: "pc-1" }, "/backoffice/pelunasan/pc-1"],
    ["PELUNASAN_DITOLAK", { claimId: "pc-2" }, "/backoffice/pelunasan/pc-2"],
    ["PELUNASAN_DIBATALKAN", { claimId: "pc-3" }, "/backoffice/pelunasan/pc-3"],
    ["GIRO_CAIR", { claimId: "pc-4" }, "/backoffice/pelunasan/pc-4"],
    ["GIRO_DITOLAK", { claimId: "pc-5" }, "/backoffice/pelunasan/pc-5"],
    ["RETUR_DIHITUNG", { returnId: "nrt-1" }, "/backoffice/retur-toko/nrt-1"],
    ["RETUR_DIPINDAH_TOKO", { returnId: "nrt-2" }, "/backoffice/retur-toko/nrt-2"],
    ["RETUR_DIBATALKAN", { returnId: "nrt-3" }, "/backoffice/retur-toko/nrt-3"],
    ["RETUR_DIBEBANKAN", { chargeId: "ch-1", returnId: "nrt-4" }, "/backoffice/retur-toko/nrt-4"],
    ["PESANAN_DISETUJUI", { orderId: "fso-1" }, "/backoffice/field-sales-orders/fso-1"],
    ["PESANAN_DITOLAK", { orderId: "fso-2" }, "/backoffice/field-sales-orders/fso-2"],
    ["PESANAN_DIKIRIM", { orderId: "fso-3", deliveryId: "d-1" }, "/backoffice/field-sales-orders/fso-3"],
    ["PESANAN_DITUTUP", { orderId: "fso-4" }, "/backoffice/field-sales-orders/fso-4"],
    ["PESANAN_PORTAL", { orderId: "fso-5" }, "/backoffice/field-sales-orders/fso-5"],
  ])("%s → dokumennya di kantor", (jenis, data, href) => {
    expect(getNotificationHref(jenis, data)).toBe(href);
  });

  it.each([
    ["PELUNASAN_DITOLAK", "/backoffice/pelunasan"],
    ["GIRO_CAIR", "/backoffice/pelunasan"],
    ["RETUR_DIHITUNG", "/backoffice/retur-toko"],
    ["PESANAN_DISETUJUI", "/backoffice/field-sales-orders"],
  ])("%s tanpa id → daftarnya", (jenis, href) => {
    expect(getNotificationHref(jenis, {})).toBe(href);
  });

  it("beban retur tanpa nota retur → daftar beban selisih", () => {
    expect(getNotificationHref("RETUR_DIBEBANKAN", { chargeId: "ch-1" })).toBe("/backoffice/beban-selisih");
  });

  it("id kabar di-encode", () => {
    expect(getNotificationHref("PELUNASAN_DITOLAK", { claimId: "a/b" })).toBe("/backoffice/pelunasan/a%2Fb");
  });

  it.each([
    "RINGKASAN_HARIAN",
    "JADWAL_KUNJUNGAN",
    "KIRIMAN_MENUNGGU",
    "TUKAR_SHIFT_DIMINTA",
    "KOMISI_SPG",
    "RETUR_PEMBELI_DISETUJUI",
    "RETUR_PEMBELI_DITOLAK",
    "KIRIMAN_DIBATALKAN",
    "RETUR_SELISIH_CEK",
    "RETUR_DITANGGUNG_TOKO",
  ])(
    "kabar khusus HP %s tetap tanpa tautan kantor",
    (jenis) => {
      expect(getNotificationHref(jenis, { tanggal: "2026-10-06", storeId: "st-1" })).toBeNull();
    },
  );
});

/*
 * Laporan retur pembeli SPG yang menunggu persetujuan kantor (keputusan pemilik 2026-11-02):
 * lonceng penyetujunya membuka laporannya; HP tidak punya layar persetujuan.
 */
describe("getNotificationHref — retur pembeli SPG menunggu persetujuan", () => {
  it("dengan returnId → rincian laporannya di kantor", () => {
    expect(getNotificationHref("RETUR_PEMBELI_MENUNGGU", { returnId: "rp-1", spgSaleId: "s-1" })).toBe(
      "/backoffice/retur-spg/rp-1",
    );
  });

  it("tanpa returnId → tab Menunggu di daftarnya", () => {
    expect(getNotificationHref("RETUR_PEMBELI_MENUNGGU", {})).toBe("/backoffice/retur-spg?status=MENUNGGU");
    expect(getNotificationHref("RETUR_PEMBELI_MENUNGGU", { returnId: "  " })).toBe("/backoffice/retur-spg?status=MENUNGGU");
    expect(getNotificationHref("RETUR_PEMBELI_MENUNGGU", null)).toBe("/backoffice/retur-spg?status=MENUNGGU");
  });

  it("id di-encode", () => {
    expect(getNotificationHref("RETUR_PEMBELI_MENUNGGU", { returnId: "a/b" })).toBe("/backoffice/retur-spg/a%2Fb");
  });

  it("di HP tidak ke mana-mana (pekerjaan kantor)", () => {
    expect(getNotificationHref("RETUR_PEMBELI_MENUNGGU", { returnId: "rp-1" }, "pwa")).toBeNull();
  });
});

/*
 * Kategori lonceng kantor baru dari jawaban pemilik putaran 4 (2026-11-02 malam). Masing-masing membuka
 * dokumennya bila metadata membawa id-nya, dan daftar yang tepat bila tidak. Di HP tidak ke mana-mana.
 */
describe("getNotificationHref — kategori kantor putaran 4", () => {
  it.each([
    // Penerimanya Keuangan dan admin pajak, yang tidak bisa membuka rincian pesanan: ke antrean faktur pajak,
    // dicari ke nomor notanya.
    ["DELIVERY_NOTA_VOIDED", { orderId: "fso-1", deliveryId: "d-1", docNo: "DLV/1" }, "/backoffice/finance/faktur-pajak?q=DLV%2F1"],
    ["DELIVERY_NOTA_CORRECTED", { orderId: "fso-2", deliveryId: "d-2", docNo: "DLV/2" }, "/backoffice/finance/faktur-pajak?q=DLV%2F2"],
    [
      "TAX_INVOICE_NOTA_CHANGED",
      { orderId: "fso-3", deliveryId: "d-3", docNo: "DLV/3", taxInvoiceId: "ti-1", invoiceNo: "010.000-26.00000001", jenis: "BATAL" },
      "/backoffice/finance/faktur-pajak?q=DLV%2F3",
    ],
    ["VENDOR_BILL_PRICE_DIFFERENCE", { billId: "vb-1" }, "/backoffice/vendor-bills/vb-1"],
    ["SUPPLIER_INVOICE_OVERDUE", { supplierId: "sp-1" }, "/backoffice/vendor-bills/belum-ditagih?tab=permintaan&status=terlambat&pemasok=sp-1"],
    ["GRN_NO_PO_PENDING", { grnId: "g-1", supplierId: "sp-1", docNumber: "GRN/1" }, "/backoffice/inventory/grn/g-1"],
    ["GRN_OVER_RECEIVE_PENDING", { grnId: "g-2", supplierId: "sp-1", docNumber: "GRN/2" }, "/backoffice/inventory/grn/g-2"],
    ["RETUR_SELISIH", { storeReturnId: "nrt-1", chargeId: "c-1", storeId: "s-1" }, "/backoffice/retur-toko/nrt-1"],
    ["SPG_SCHEDULE_SUBMITTED", { userId: "u-1", storeId: "s-1", bulan: "2026-11" }, "/backoffice/jadwal-spg?tab=bulanan"],
    ["SPG_ATTENDANCE_NEEDED", { userId: "u-1", bulan: "2026-11" }, "/backoffice/komisi-spg/catatan-hadir?perlu=masukkan"],
    ["SPG_ATTENDANCE_SUBMITTED", { recordId: "r-1" }, "/backoffice/komisi-spg/catatan-hadir?perlu=periksa"],
    ["SPG_ATTENDANCE_RETURNED", { recordId: "r-1" }, "/backoffice/komisi-spg/catatan-hadir?perlu=dikembalikan"],
    ["SPG_DEBT_PAYMENT_SUBMITTED", { paymentId: "p-1", spgUserId: "u-1" }, "/backoffice/komisi-spg#utang"],
    ["SPG_DEBT_PAYMENT_RETURNED", { paymentId: "p-1", spgUserId: "u-1" }, "/backoffice/komisi-spg#utang"],
    ["JUBELIO_PRICE_DIFFERS", { itemId: "i-1", sku: "KAOS-01" }, "/backoffice/jubelio/harga?jenis=BEDA&cari=KAOS-01"],
  ])("%s → dokumennya di kantor", (jenis, data, href) => {
    expect(getNotificationHref(jenis, data)).toBe(href);
  });

  it.each([
    ["DELIVERY_NOTA_VOIDED", "/backoffice/finance/faktur-pajak"],
    ["DELIVERY_NOTA_CORRECTED", "/backoffice/finance/faktur-pajak"],
    ["TAX_INVOICE_NOTA_CHANGED", "/backoffice/finance/faktur-pajak"],
    ["VENDOR_BILL_PRICE_DIFFERENCE", "/backoffice/vendor-bills/selisih-harga?status=MENUNGGU"],
    ["SUPPLIER_INVOICE_OVERDUE", "/backoffice/vendor-bills/belum-ditagih?tab=permintaan&status=terlambat"],
    ["GRN_NO_PO_PENDING", "/backoffice/inventory?tab=grn&konfirmasi=menunggu"],
    ["GRN_OVER_RECEIVE_PENDING", "/backoffice/inventory?tab=grn&persetujuan=menunggu"],
    ["RETUR_SELISIH", "/backoffice/retur-toko?langkah=keputusan"],
    ["JUBELIO_PRICE_DIFFERS", "/backoffice/jubelio/harga?jenis=BEDA"],
  ])("%s tanpa id → daftarnya", (jenis, href) => {
    expect(getNotificationHref(jenis, {})).toBe(href);
    expect(getNotificationHref(jenis, null)).toBe(href);
  });

  it("id di-encode; id kosong dianggap tidak ada", () => {
    expect(getNotificationHref("DELIVERY_NOTA_VOIDED", { docNo: "a/b&c" })).toBe("/backoffice/finance/faktur-pajak?q=a%2Fb%26c");
    // Nomor pesanan saja tidak lagi membawa ke mana-mana: penerimanya tidak bisa membuka rincian pesanan.
    expect(getNotificationHref("DELIVERY_NOTA_CORRECTED", { orderId: "fso-9" })).toBe("/backoffice/finance/faktur-pajak");
    expect(getNotificationHref("TAX_INVOICE_NOTA_CHANGED", { docNo: "  " })).toBe("/backoffice/finance/faktur-pajak");
    expect(getNotificationHref("VENDOR_BILL_PRICE_DIFFERENCE", { billId: "  " })).toBe(
      "/backoffice/vendor-bills/selisih-harga?status=MENUNGGU",
    );
    expect(getNotificationHref("SUPPLIER_INVOICE_OVERDUE", { supplierId: "x&y" })).toBe(
      "/backoffice/vendor-bills/belum-ditagih?tab=permintaan&status=terlambat&pemasok=x%26y",
    );
    expect(getNotificationHref("RETUR_SELISIH", { storeReturnId: 12 })).toBe("/backoffice/retur-toko?langkah=keputusan");
  });

  it("beda harga Jubelio mencari ke SKU hanya bila SKU teks wajar (≤ 100 huruf)", () => {
    expect(getNotificationHref("JUBELIO_PRICE_DIFFERS", { sku: "A B&C" })).toBe("/backoffice/jubelio/harga?jenis=BEDA&cari=A%20B%26C");
    expect(getNotificationHref("JUBELIO_PRICE_DIFFERS", { sku: "x".repeat(100) })).toBe(
      `/backoffice/jubelio/harga?jenis=BEDA&cari=${"x".repeat(100)}`,
    );
    expect(getNotificationHref("JUBELIO_PRICE_DIFFERS", { sku: "x".repeat(101) })).toBe("/backoffice/jubelio/harga?jenis=BEDA");
    expect(getNotificationHref("JUBELIO_PRICE_DIFFERS", { sku: 123 })).toBe("/backoffice/jubelio/harga?jenis=BEDA");
  });

  it.each([
    "DELIVERY_NOTA_VOIDED",
    "DELIVERY_NOTA_CORRECTED",
    "TAX_INVOICE_NOTA_CHANGED",
    "VENDOR_BILL_PRICE_DIFFERENCE",
    "SUPPLIER_INVOICE_OVERDUE",
    "GRN_NO_PO_PENDING",
    "GRN_OVER_RECEIVE_PENDING",
    "RETUR_SELISIH",
    "SPG_SCHEDULE_SUBMITTED",
    "SPG_ATTENDANCE_NEEDED",
    "SPG_ATTENDANCE_SUBMITTED",
    "SPG_ATTENDANCE_RETURNED",
    "SPG_DEBT_PAYMENT_SUBMITTED",
    "SPG_DEBT_PAYMENT_RETURNED",
    "JUBELIO_PRICE_DIFFERS",
  ])("%s tidak punya tujuan di HP (pekerjaan kantor)", (jenis) => {
    expect(NOTIFICATION_TYPES).toContain(jenis);
    expect(getNotificationHref(jenis, { orderId: "o1", storeId: "s1", billId: "b1" }, "pwa")).toBeNull();
  });

  // Dua sumber jurnal operasional baru (pembayaran utang SPG yang berhenti, bayaran plus sesudah gaji
  // terakhirnya): posting ulangnya di rekonsiliasi persediaan, seperti sumber operasional lain.
  it.each(["spg_utang_bayar", "spg_bayar_tambahan"])("jurnal operasional %s → rekonsiliasi persediaan", (kind) => {
    expect(getNotificationHref("JOURNAL_PENDING", { docId: `${kind}-1`, kind, reason: "UNMAPPED_ROLE" })).toBe(
      "/backoffice/finance/rekonsiliasi-persediaan#tertunda",
    );
  });
});

/*
 * Setiap kategori yang dikirim `fanOutAdminNotification` ke lonceng wajib
 * punya tautan — CLAUDE.md mewajibkannya, dan tiga kategori sempat lolos.
 * `CATEGORY_PERMISSION` tidak diekspor, jadi kuncinya dibaca dari sumbernya.
 */
describe("sapuan: setiap kategori lonceng kantor punya tautan", () => {
  const sumber = readFileSync(path.join(__dirname, "admin-fanout.ts"), "utf8");
  const awal = sumber.indexOf("const CATEGORY_PERMISSION");
  const akhir = sumber.indexOf("\n};", awal);
  const blok = sumber.slice(awal, akhir);
  const kategori = [...blok.matchAll(/^\s*([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]);

  it("kategorinya terbaca", () => {
    expect(kategori.length).toBeGreaterThan(20);
    expect(kategori).toContain("JOURNAL_PENDING");
    expect(kategori).toContain("PENDING_ORDER_APPROVAL");
    expect(kategori).toContain("STORE_CHANGE_REQUEST");
  });

  // Kategori yang memang tidak punya layar tujuan (lihat "types without a destination").
  const TANPA_LAYAR = ["CREDIT_LIMIT_HOLD", "COLLECTION_PENDING_VERIFICATION", "DELIVERY_COMPLETION_STUCK"];
  const bertautan = kategori.filter((k) => !TANPA_LAYAR.includes(k));

  it("tidak satu pun kategori menaut null", () => {
    const tanpaTautan = bertautan.filter(
      (k) => getNotificationHref(k, { adminNotificationId: "n1" }) == null,
    );
    expect(tanpaTautan).toEqual([]);
  });

  it("setiap tautan kategori menuju backoffice", () => {
    for (const k of bertautan) {
      expect(getNotificationHref(k, { adminNotificationId: "n1" }), k).toMatch(/^\/backoffice\//);
    }
  });

  // Pemegang izin kantor bisa juga memakai HP: salinan lonceng yang sama tidak pernah membuka backoffice di sana.
  it("di HP, setiap kategori lonceng kantor menuju layar HP atau tidak ke mana-mana", () => {
    for (const k of kategori) {
      const href = getNotificationHref(k, { adminNotificationId: "n1", storeId: "s1", orderId: "o1" }, "pwa");
      if (href !== null) expect(href, k).toMatch(/^\/pwa\//);
    }
  });
});

/*
 * Keputusan pemilik 2026-11-01 (7b): kotak kabar HP hanya satu, Kabar. Kabar membaca kotak kabar
 * yang sama dengan lonceng kantor, jadi SETIAP jenis — kabar Max maupun notifikasi tim — harus
 * punya tujuan di HP (layar `/pwa/…`) atau tidak ke mana-mana. Halaman kantor menolak akun
 * lapangan, dan Kabar/Notifikasi sendiri bukan tujuan (Notifikasi hanya mengalihkan ke Kabar).
 */
describe("getNotificationHref di HP — tidak pernah halaman kantor", () => {
  const DATA_LENGKAP: Record<string, unknown> = {
    adminNotificationId: "n1",
    orderId: "o1",
    orderNo: "PUT/1",
    storeId: "s1",
    receivableId: "r1",
    returnId: "rt1",
    claimId: "c1",
    paymentClaimId: "pc1",
    storeReturnId: "nrt1",
    settlementId: "st1",
    sellThroughId: "slt1",
    stocktakeId: "sk1",
    poId: "p1",
    woId: "w1",
    woIds: ["w1"],
    supplierId: "sp1",
    itemId: "i1",
    adjustmentId: "a1",
    vendorReturnId: "vr1",
    salesReturnId: "sr1",
    salesOrderId: "so1",
    transferId: "t1",
    exchangeId: "e1",
    leaveRequestId: "l1",
    lossId: "ls1",
    journalId: "j1",
    templatId: "tp1",
    storeProposalId: "pr1",
    docId: "d1",
    kind: "van_sale",
    grnId: "g1",
    shipmentId: "sh1",
    tanggal: "2026-10-06",
    announcementId: "an1",
    requestId: "rq1",
    recommendationId: "rc1",
    sourceType: "KONSI_TRANSFER",
    sourceId: "kt1",
    href: "/backoffice/dashboard",
  };
  const VARIAN: unknown[] = [
    DATA_LENGKAP,
    { ...DATA_LENGKAP, href: "/pwa/hari-ini" },
    {},
    null,
    JSON.stringify(DATA_LENGKAP),
    "bukan-json{",
    { orderId: "../../backoffice", storeId: "//evil.example" },
  ];
  const SEMUA_JENIS = [...new Set<string>([...NOTIFICATION_TYPES, ...Object.values(JENIS_KABAR)])];

  function periksa(jenis: string, data: unknown) {
    const href = getNotificationHref(jenis, data, "pwa");
    if (href === null) return;
    expect(href, `${jenis} ${JSON.stringify(data)}`).toMatch(/^\/pwa(?:[/?#]|$)/);
    expect(href, jenis).not.toMatch(/^\/pwa\/(?:kabar|notifications)(?:[/?#]|$)/);
    expect(href, jenis).not.toContain("/backoffice");
  }

  it("daftar jenisnya terbaca", () => {
    expect(NOTIFICATION_TYPES.length).toBeGreaterThan(60);
    expect(Object.values(JENIS_KABAR).length).toBeGreaterThan(40);
  });

  it.each(SEMUA_JENIS)("%s → layar HP atau null", (jenis) => {
    for (const data of VARIAN) periksa(jenis, data);
  });

  it.each(Object.values(JENIS_KABAR))("kabar %s selalu membuka layarnya di HP", (jenis) => {
    expect(getNotificationHref(jenis, {}, "pwa"), jenis).toMatch(/^\/pwa\//);
    expect(getNotificationHref(jenis, DATA_LENGKAP, "pwa"), jenis).toMatch(/^\/pwa\//);
  });

  it.each([
    ["AR_OVERDUE", { receivableId: "r1", thresholdDays: "7" }, "/pwa/collections/r1"],
    ["AR_OVERDUE", { receivableId: "r1", storeId: "s1" }, "/pwa/piutang/s1"],
    ["AR_OVERDUE", {}, "/pwa/piutang"],
    ["COLLECTOR_ASSIGNED", { receivableId: "r1", count: "1" }, "/pwa/collections/r1"],
    ["COLLECTOR_ASSIGNED", { count: "3" }, "/pwa/collections"],
    ["SETTLEMENT_REJECTED", { settlementId: "x", storeId: "s1" }, "/pwa/pelunasan/s1"],
    ["SETTLEMENT_APPROVED", {}, "/pwa/pelunasan"],
    ["FIELD_SALES_ORDER_REJECTED", { orderId: "o1", storeId: "s1" }, "/pwa/orders/o1"],
    ["KONSI_ORDER_PUSHED", { orderId: "o1", storeId: "s1" }, "/pwa/orders/o1"],
    ["FIELD_RETURN_MISMATCH", { returnId: "r1", storeId: "s1" }, "/pwa/stores/s1"],
    ["KONSI_COUNT_DUE", { storeId: "s1" }, "/pwa/spg/stocktake"],
    ["KONSI_COUNT_OVERDUE", {}, "/pwa/spg/stocktake"],
  ])("jenis tim %s → %j di HP", (jenis, data, href) => {
    expect(getNotificationHref(jenis, data, "pwa")).toBe(href);
  });

  it("kabar tim dari kolom JSON MariaDB (teks) tetap terbaca", () => {
    expect(getNotificationHref("AR_OVERDUE", JSON.stringify({ receivableId: "r1" }), "pwa")).toBe("/pwa/collections/r1");
    expect(getNotificationHref("PESANAN_DISETUJUI", JSON.stringify({ orderId: "o1" }), "pwa")).toBe("/pwa/orders/o1");
  });

  it("kabar Max yang juga punya tujuan kantor membuka layar HP-nya di HP", () => {
    expect(getNotificationHref("PESANAN_DISETUJUI", { orderId: "o1" }, "pwa")).toBe("/pwa/orders/o1");
    expect(getNotificationHref("PESANAN_DISETUJUI", { orderId: "o1" })).toBe("/backoffice/field-sales-orders/o1");
    expect(getNotificationHref("PELUNASAN_DITOLAK", { claimId: "c1" }, "pwa")).toBe("/pwa/bkm");
    expect(getNotificationHref("RETUR_DIHITUNG", { returnId: "r1" }, "pwa")).toBe("/pwa/retur");
    expect(getNotificationHref("GIRO_CAIR", { claimId: "c1" }, "pwa")).toBe("/pwa/bkm");
  });

  it.each(["PENDING_ORDER_APPROVAL", "JOURNAL_PENDING", "PO_OVERDUE", "CREDIT_LIMIT_HOLD", "STORE_TRANSFER_TO_RECEIVE", "GIRO_JATUH_TEMPO"])(
    "pekerjaan kantor %s tidak punya tujuan di HP",
    (jenis) => {
      expect(getNotificationHref(jenis, DATA_LENGKAP, "pwa")).toBeNull();
    },
  );

  it("kirim uji hanya membuka alamat HP", () => {
    expect(getNotificationHref("TEST", { href: "/pwa/hari-ini" }, "pwa")).toBe("/pwa/hari-ini");
    expect(getNotificationHref("TEST", { href: "/backoffice/dashboard" }, "pwa")).toBeNull();
    expect(getNotificationHref("TEST", { href: "/pwa/kabar" }, "pwa")).toBeNull();
    expect(getNotificationHref("TEST", {}, "pwa")).toBeNull();
  });

  it("id di-encode, jadi tidak bisa keluar dari layar HP", () => {
    expect(getNotificationHref("FIELD_SALES_ORDER_REJECTED", { orderId: "../../backoffice" }, "pwa")).toBe(
      "/pwa/orders/..%2F..%2Fbackoffice",
    );
  });

  it("jenis yang tidak dikenal (dan nama milik Object) → null", () => {
    expect(getNotificationHref("JENIS_ANEH", DATA_LENGKAP, "pwa")).toBeNull();
    expect(getNotificationHref("toString", {}, "pwa")).toBeNull();
    expect(getNotificationHref("__proto__", {}, "pwa")).toBeNull();
  });
});
