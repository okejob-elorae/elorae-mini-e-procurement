import { describe, expect, it } from "vitest";
import { PPN_BAWAAN, type PengaturanPpn } from "@/lib/finance/pajak/ppn";
import { hitungPpnBaris, potonganKlaimCmt, ppnIncludedBarisPo, ringkasPpnTagihan } from "./ppn-baris";

const PENGATURAN_PKP: PengaturanPpn = {
  ...PPN_BAWAAN,
  statusPkp: "PKP",
  tarifPersen: 12,
  pakaiDppNilaiLain: true,
  hargaJualTermasukPpn: true,
  berlakuSejak: "2026-01-01",
};

const PENGATURAN_NON_PKP: PengaturanPpn = {
  ...PPN_BAWAAN,
  statusPkp: "NON_PKP",
};

describe("hitungPpnBaris", () => {
  it("memisah DPP dan PPN untuk GRN inclusive tanpa menambah PPN dua kali", () => {
    const r = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 10,
      price: 11_100,
      ppnMode: "TANPA",
      ppnIncluded: true,
      tarifPo: 11,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(r.basis).toBe("INCLUDE");
    expect(r.nilaiMasukan).toBe(111_000);
    expect(r.dpp).toBe(100_000);
    expect(r.ppn).toBe(11_000);
    expect(r.total).toBe(111_000);
    expect(r.tarifPersen).toBe(11);
  });

  it("menambahkan PPN di atas DPP untuk GRN exclusive PPN_MASUKAN", () => {
    const r = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 10,
      price: 10_000,
      ppnMode: "PPN_MASUKAN",
      ppnIncluded: false,
      tarifPo: 11,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(r.basis).toBe("EXCLUDE");
    expect(r.nilaiMasukan).toBe(100_000);
    expect(r.dpp).toBe(100_000);
    expect(r.ppn).toBe(11_000);
    expect(r.total).toBe(111_000);
    expect(r.tarifPersen).toBe(11);
  });

  it("menghitung PPN_MODAL dengan pembulatan ke bawah sesuai PO saat Elorae non-PKP", () => {
    const r = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 3,
      price: 3_333,
      ppnMode: "PPN_MODAL",
      ppnIncluded: false,
      tarifPo: 11,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_NON_PKP,
    });
    expect(r.basis).toBe("EXCLUDE");
    expect(r.dpp).toBe(9_999);
    // 9999 * 11% = 1099.89 → floor = 1099
    expect(r.ppn).toBe(1_099);
    expect(r.total).toBe(11_098);
  });

  it("memberi PPN 0 dan basis TANPA_PPN untuk GRN tanpa PO", () => {
    const r = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 5,
      price: 20_000,
      ppnMode: "TANPA",
      ppnIncluded: null,
      tarifPo: null,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(r).toEqual({
      basis: "TANPA_PPN",
      nilaiMasukan: 100_000,
      dpp: 100_000,
      ppn: 0,
      total: 100_000,
      tarifPersen: 0,
    });
  });

  it("memberi PPN 0 untuk pemasok non-PKP meski PO tercatat include", () => {
    const r = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 2,
      price: 50_000,
      ppnMode: "TANPA",
      ppnIncluded: true,
      tarifPo: 11,
      pemasokPkp: false,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(r.basis).toBe("TANPA_PPN");
    expect(r.dpp).toBe(100_000);
    expect(r.ppn).toBe(0);
    expect(r.total).toBe(100_000);
  });

  it("menghitung WO_STEP inclusive, exclusive, dan non-PKP konsisten dengan biaya-jasa", () => {
    const inc = hitungPpnBaris({
      type: "WO_STEP",
      qty: 10,
      price: 11_100,
      ppnIncluded: true,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(inc).toEqual({
      basis: "INCLUDE",
      nilaiMasukan: 111_000,
      dpp: 100_000,
      ppn: 11_000,
      total: 111_000,
      tarifPersen: 11,
    });

    const exc = hitungPpnBaris({
      type: "WO_STEP",
      qty: 10,
      price: 10_000,
      ppnIncluded: false,
      pemasokPkp: null,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(exc).toEqual({
      basis: "EXCLUDE",
      nilaiMasukan: 100_000,
      dpp: 100_000,
      ppn: 11_000,
      total: 111_000,
      tarifPersen: 11,
    });

    const nonPkp = hitungPpnBaris({
      type: "WO_STEP",
      qty: 10,
      price: 10_000,
      ppnIncluded: false,
      pemasokPkp: false,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(nonPkp).toEqual({
      basis: "TANPA_PPN",
      nilaiMasukan: 100_000,
      dpp: 100_000,
      ppn: 0,
      total: 100_000,
      tarifPersen: 0,
    });
  });

  it("menghormati perbedaan tarif PO (mis. PO lama 10%) dan pembulatan pecahan rupiah", () => {
    const tarifLama = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 1,
      price: 110_000,
      ppnMode: "TANPA",
      ppnIncluded: true,
      tarifPo: 10,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(tarifLama.basis).toBe("INCLUDE");
    expect(tarifLama.tarifPersen).toBe(10);
    expect(tarifLama.dpp).toBe(100_000);
    expect(tarifLama.ppn).toBe(10_000);
    expect(tarifLama.total).toBe(110_000);

    // Pembulatan tidak rata: 50.000 include 11% harus tetap dpp + ppn === 50.000 persis
    const tidakRata = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 1,
      price: 50_000,
      ppnMode: "TANPA",
      ppnIncluded: true,
      tarifPo: 11,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(tidakRata.dpp + tidakRata.ppn).toBe(50_000);
    expect(tidakRata.total).toBe(50_000);
    expect(tidakRata.dpp).toBeLessThan(50_000);
    expect(tidakRata.ppn).toBeGreaterThan(0);

    // Total bersen: sisa sen jatuh ke DPP sehingga total tetap persis nilai masukan
    const bersen = hitungPpnBaris({
      type: "GRN_ITEM",
      qty: 1,
      price: 100_000.5,
      ppnMode: "TANPA",
      ppnIncluded: true,
      tarifPo: 11,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    expect(Math.round((bersen.dpp + bersen.ppn) * 100) / 100).toBe(100_000.5);
    expect(bersen.total).toBe(100_000.5);
  });

  it("menangani dokumen lama PO_ITEM (dengan dan tanpa tarif PO)", () => {
    const tanpaTarif = hitungPpnBaris({
      type: "PO_ITEM",
      qty: 4,
      price: 25_000,
      ppnIncluded: true,
      tarifPo: null,
      pemasokPkp: true,
      tanggal: "2025-11-01",
      pengaturan: PENGATURAN_PKP,
    });
    expect(tanpaTarif.basis).toBe("TANPA_PPN");
    expect(tanpaTarif.ppn).toBe(0);
    expect(tanpaTarif.total).toBe(100_000);

    const denganTarifExclude = hitungPpnBaris({
      type: "PO_ITEM",
      qty: 4,
      price: 25_000,
      ppnIncluded: false,
      tarifPo: 11,
      pemasokPkp: true,
      tanggal: "2025-11-01",
      pengaturan: PENGATURAN_PKP,
    });
    expect(denganTarifExclude.basis).toBe("EXCLUDE");
    expect(denganTarifExclude.dpp).toBe(100_000);
    expect(denganTarifExclude.ppn).toBe(11_000);
    expect(denganTarifExclude.total).toBe(111_000);
  });

  it("merekonsiliasi ringkasan bawah untuk tagihan campuran multi-GRN + WO", () => {
    const baris = [
      hitungPpnBaris({
        type: "GRN_ITEM",
        qty: 10,
        price: 11_100,
        ppnMode: "TANPA",
        ppnIncluded: true,
        tarifPo: 11,
        pemasokPkp: true,
        tanggal: "2026-06-10",
        pengaturan: PENGATURAN_PKP,
      }),
      hitungPpnBaris({
        type: "GRN_ITEM",
        qty: 5,
        price: 20_000,
        ppnMode: "PPN_MASUKAN",
        ppnIncluded: false,
        tarifPo: 11,
        pemasokPkp: true,
        tanggal: "2026-06-12",
        pengaturan: PENGATURAN_PKP,
      }),
      hitungPpnBaris({
        type: "GRN_ITEM",
        qty: 2,
        price: 15_000,
        ppnMode: "TANPA",
        ppnIncluded: null,
        tarifPo: null,
        pemasokPkp: true,
        tanggal: "2026-06-14",
        pengaturan: PENGATURAN_PKP,
      }),
      hitungPpnBaris({
        type: "WO_STEP",
        qty: 10,
        price: 5_000,
        ppnIncluded: false,
        pemasokPkp: true,
        tanggal: "2026-06-15",
        pengaturan: PENGATURAN_PKP,
      }),
    ];

    const ringkasan = ringkasPpnTagihan(baris);
    // DPP: 100.000 + 100.000 + 30.000 + 50.000 = 280.000
    // PPN: 11.000 + 11.000 + 0 + 5.500 = 27.500
    // Grand Total: 307.500
    // Total dicatat (nilai masukan): 111.000 + 100.000 + 30.000 + 50.000 = 291.000
    expect(ringkasan).toEqual({
      dpp: 280_000,
      ppn: 27_500,
      potonganKlaim: 0,
      grandTotal: 307_500,
      totalDicatat: 291_000,
    });
    expect(ringkasan.dpp + ringkasan.ppn).toBe(ringkasan.grandTotal);
  });

  it("potongan klaim CMT mengurangi yang dibayar tanpa mengubah DPP dan PPN jasa", () => {
    const jasa = hitungPpnBaris({
      type: "WO_STEP",
      qty: 10,
      price: 11_100,
      ppnIncluded: true,
      pemasokPkp: true,
      tanggal: "2026-06-15",
      pengaturan: PENGATURAN_PKP,
    });
    const harapan = { dpp: 100_000, ppn: 11_000, potonganKlaim: -25_000.5, grandTotal: 85_999.5, totalDicatat: 85_999.5 };
    expect(ringkasPpnTagihan([jasa, potonganKlaimCmt(25_000.5)])).toEqual(harapan);
    expect(ringkasPpnTagihan([jasa, potonganKlaimCmt(-25_000.5)])).toEqual(harapan);
    expect(potonganKlaimCmt(Number("abc")).total).toBe(0);
  });

  it("PO bermode Tanpa PPN tidak terbaca include meski tarif PO tersimpan", () => {
    const baris = (mode: string | null) =>
      hitungPpnBaris({
        type: "GRN_ITEM",
        qty: 1,
        price: 111_000,
        ppnMode: "TANPA",
        ppnIncluded: ppnIncludedBarisPo(mode, true),
        tarifPo: 11,
        pemasokPkp: true,
        tanggal: "2026-12-16",
        pengaturan: PENGATURAN_PKP,
      });
    expect(baris("NONE")).toMatchObject({ basis: "TANPA_PPN", dpp: 111_000, ppn: 0, total: 111_000 });
    expect(baris("INCLUSIVE")).toMatchObject({ basis: "INCLUDE", dpp: 100_000, ppn: 11_000 });
    expect(baris(null)).toMatchObject({ basis: "INCLUDE" });
  });
});
