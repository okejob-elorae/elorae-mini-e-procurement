import { describe, expect, it } from "vitest";
import { riwayatAkrual, targetBelumTertagih, unitDariSumber, type KejadianAkrual } from "./aturan";

const HARGA = new Map([["a", 100]]);
const susun = (kejadian: KejadianAkrual[], targetAkhirSen: number, tanggalSisa = "2026-12-31") =>
  riwayatAkrual({ perPotongSen: HARGA, kejadian, targetAkhirSen, tanggalSisa });
const terima = (tanggal: string, qty: number): KejadianAkrual => ({ tanggal, jenis: "TERIMA", key: "a", qty });
const tagih = (tanggal: string, qty: number): KejadianAkrual => ({ tanggal, jenis: "TAGIH", key: "a", qty });

describe("targetBelumTertagih", () => {
  it("is the unbilled value, capped at what is still owed and never negative", () => {
    expect(targetBelumTertagih(1600, 156_600)).toBe(1600);
    expect(targetBelumTertagih(1600, 900)).toBe(900);
    expect(targetBelumTertagih(1600, -5)).toBe(0);
  });
});

describe("riwayatAkrual", () => {
  it("accrues at receipt and moves each partial bill on its own date (1.566 received, 1.550 billed)", () => {
    expect(susun([terima("2026-10-01", 1566), tagih("2026-10-20", 1550)], 1600)).toEqual([
      { tanggal: "2026-10-01", deltaSen: 156_600 },
      { tanggal: "2026-10-20", deltaSen: -155_000 },
    ]);
  });

  it("nets everything on one day and posts nothing when a receipt was billed the same day", () => {
    expect(susun([terima("2026-10-01", 10), tagih("2026-10-01", 10)], 0)).toEqual([]);
  });

  it("counts a bill dated before the goods from the day they came in", () => {
    expect(susun([tagih("2026-09-01", 4), terima("2026-10-01", 10)], 600)).toEqual([{ tanggal: "2026-10-01", deltaSen: 600 }]);
  });

  it("a payment settles the billed part first, then the unbilled part", () => {
    const k: KejadianAkrual[] = [
      terima("2026-10-01", 10),
      tagih("2026-10-05", 6),
      { tanggal: "2026-10-10", jenis: "BAYAR", sen: 600 },
      { tanggal: "2026-10-12", jenis: "BAYAR", sen: 300 },
    ];
    expect(susun(k, 100)).toEqual([
      { tanggal: "2026-10-01", deltaSen: 1000 },
      { tanggal: "2026-10-05", deltaSen: -600 },
      { tanggal: "2026-10-12", deltaSen: -300 },
    ]);
  });

  it("a return lowers the unbilled pieces; a waiver covers them", () => {
    expect(
      susun(
        [
          terima("2026-10-01", 10),
          { tanggal: "2026-10-02", jenis: "RETUR", key: "a", qty: 3 },
          { tanggal: "2026-10-03", jenis: "BEBAS", key: "a", qty: 7 },
        ],
        0,
      ),
    ).toEqual([
      { tanggal: "2026-10-01", deltaSen: 1000 },
      { tanggal: "2026-10-02", deltaSen: -300 },
      { tanggal: "2026-10-03", deltaSen: -700 },
    ]);
  });

  it("puts what has no date of its own on the closing date, never before the last event", () => {
    expect(susun([terima("2026-10-01", 10)], 0, "2026-11-15")).toEqual([
      { tanggal: "2026-10-01", deltaSen: 1000 },
      { tanggal: "2026-11-15", deltaSen: -1000 },
    ]);
    expect(susun([terima("2026-10-01", 5), terima("2026-12-01", 5)], 0, "2026-11-15").at(-1)).toEqual({ tanggal: "2026-12-01", deltaSen: -500 });
  });
});

describe("unitDariSumber", () => {
  it("reads the receipt back from a journal's source id", () => {
    expect(unitDariSumber("GRN|g1#2")).toEqual({ jenis: "GRN", id: "g1" });
    expect(unitDariSumber("WO_STEP|s1#10")).toEqual({ jenis: "WO_STEP", id: "s1" });
    expect(unitDariSumber("g1#2")).toBeNull();
  });
});
