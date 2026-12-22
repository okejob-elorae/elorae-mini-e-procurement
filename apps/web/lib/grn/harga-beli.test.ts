import { describe, expect, it } from "vitest";
import { barisGrnTanpaHarga, bolehLihatHargaBeli, nilaiGrnUntuk } from "./harga-beli";

describe("bolehLihatHargaBeli (#596)", () => {
  it("is refused to warehouse and sales codes, given to purchasing, finance and admin", () => {
    expect(bolehLihatHargaBeli(["inventory:view", "inventory:manage", "suppliers:view", "items:view"])).toBe(false);
    expect(bolehLihatHargaBeli(["sales_orders:view", "field_sales_orders:view", "inventory:view"])).toBe(false);
    expect(bolehLihatHargaBeli(undefined)).toBe(false);
    for (const kode of ["purchase_orders:view", "supplier_payments:view", "vendor_bills:view", "journals:view", "*"]) {
      expect(bolehLihatHargaBeli([kode])).toBe(true);
    }
  });
});

describe("GRN values without the right", () => {
  const baris = [
    { itemId: "a", qty: 5, unitCost: 77, totalCost: 385, hargaPo: 70, ppnDikapitalisasi: 35, prevAvgCost: 60, newAvgCost: 65, rolls: [{ length: 5 }] },
  ];
  it("strips every money field and keeps the rest, in the stored form", () => {
    const bersih = [{ itemId: "a", qty: 5, rolls: [{ length: 5 }] }];
    expect(barisGrnTanpaHarga(baris)).toEqual(bersih);
    expect(barisGrnTanpaHarga(JSON.stringify(baris))).toBe(JSON.stringify(bersih));
    expect(barisGrnTanpaHarga("{rusak")).toBe("[]");
  });
  it("nulls the totals, and leaves them for price holders", () => {
    const grn = { totalAmount: "385", ppnAmount: "35", items: baris };
    expect(nilaiGrnUntuk(false, grn)).toMatchObject({ totalAmount: null, ppnAmount: null });
    expect(nilaiGrnUntuk(true, grn)).toEqual({ totalAmount: 385, ppnAmount: 35, items: baris });
  });
});
