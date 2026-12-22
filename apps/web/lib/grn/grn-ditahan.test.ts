/**
 * Held over-receipt decisions (#597). Pure gates + helpers — DB writer specs
 * live beside other gated GRN specs when the test bed is available.
 */
import { describe, expect, it } from "vitest";
import { overReceiveAllowance, overReceiveBy } from "@/lib/grn/over-receive";
import { alokasiFifoTerima, alokasiQtyFifo, jumlahQtyPerKunci } from "@/lib/grn/alokasi-fifo";
import { bangunBarisTerimaDariPo, hitungKelebihanTerhadapPosted } from "@/lib/grn/bangun-baris-terima";

describe("held over-receipt pure gates (#597)", () => {
  it("flags just over tolerance and not exactly at it", () => {
    const ordered = 100;
    const allowance = overReceiveAllowance(ordered, 5, null);
    expect(overReceiveBy(0, 105, ordered).gt(allowance)).toBe(false);
    expect(overReceiveBy(0, 105.01, ordered).gt(allowance)).toBe(true);
  });

  it("sums two form lines before the check", () => {
    const map = jumlahQtyPerKunci(
      [
        { itemId: "i", variantSku: null, qty: 60 },
        { itemId: "i", variantSku: null, qty: 60 },
      ],
      (id, v) => `${id}\t${(v ?? "").trim()}`,
    );
    expect(map.get("i\t")!.qty).toBe(120);
    expect(overReceiveBy(0, 120, 100).gt(overReceiveAllowance(100, 5, null))).toBe(true);
  });

  it("holds fabric by its own percent, the same as an accessory", async () => {
    const terima = async (qty: number, persen: number | null) =>
      (
        await bangunBarisTerimaDariPo({} as never, {
          // No PO id = no capitalised-PPN lookup, so the gate runs without a database.
          poId: "",
          formLines: [
            {
              itemId: "kain",
              variantKey: null,
              variantSku: null,
              qty,
              formUnitCost: 10,
              itemType: "FABRIC",
              uomId: "u",
              overReceiveThreshold: 0,
              overReceiveTolerancePercent: persen,
              rolls: [],
            },
          ],
          poItems: [
            {
              id: "p1",
              itemId: "kain",
              variantSku: null,
              qty: 2000,
              receivedQty: 0,
              price: 10,
              ppnIncluded: false,
              lineNo: 1,
              createdAt: new Date("2026-01-01T00:00:00Z"),
            } as never,
          ],
          tanggal: new Date("2026-01-02T00:00:00Z"),
          cekTerimaLebih: true,
        })
      ).requiresOwnerApproval;
    expect(await terima(2100, 5)).toBe(false);
    expect(await terima(2150, 5)).toBe(true);
    expect(await terima(2001, null)).toBe(true);
  });

  it("FIFO fills then parks excess on the last line", () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    const out = alokasiFifoTerima({
      receiveQty: 150,
      poLines: [
        { id: "a", qty: 100, receivedQty: 0, price: 10, lineNo: 1, createdAt: t0 },
        { id: "b", qty: 40, receivedQty: 0, price: 12, lineNo: 2, createdAt: t0 },
      ],
    });
    expect(out[0]!.qty.toNumber()).toBe(100);
    expect(out[1]!.qty.toNumber()).toBe(50);
  });

  it("plain FIFO qty closes both lines when rolls straddle", () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    const qty = alokasiQtyFifo({
      receiveQty: 100,
      poLines: [
        { id: "a", qty: 60, receivedQty: 0, price: 10, lineNo: 1, createdAt: t0 },
        { id: "b", qty: 40, receivedQty: 0, price: 12, lineNo: 2, createdAt: t0 },
      ],
    });
    expect(qty.map((r) => r.qty.toNumber())).toEqual([60, 40]);
  });

  it("excess for approve+return uses posted remaining only", () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    const lebih = hitungKelebihanTerhadapPosted(
      [
        {
          itemId: "i1",
          variantKey: null,
          variantSku: null,
          qty: 110,
          formUnitCost: 10,
          itemType: "ACCESSORIES",
          uomId: "u",
          overReceiveThreshold: 5,
          overReceiveTolerancePercent: null,
          rolls: [],
        },
      ],
      [
        {
          id: "p1",
          itemId: "i1",
          variantSku: null,
          qty: 100,
          receivedQty: 0,
          price: 10,
          lineNo: 1,
          createdAt: t0,
        },
      ],
    );
    expect(lebih[0]!.qty).toBe(10);
  });
});
