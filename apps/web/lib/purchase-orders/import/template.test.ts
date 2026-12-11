import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildPoImportTemplate } from "./template";
import { readZipEntries } from "./xlsx-dropdowns";
import {
  PO_IMPORT_DROPDOWN_LAST_ROW,
  PO_IMPORT_GUIDE_SHEET,
  PO_IMPORT_ITEMS_SHEET,
  PO_IMPORT_SHEET,
  PO_IMPORT_SUPPLIERS_SHEET,
  PO_IMPORT_UOMS_SHEET,
  PO_IMPORT_VARIANTS_SHEET,
  type PoTemplateMasterData,
} from "./types";

const SAMPLE_MASTER: PoTemplateMasterData = {
  suppliers: [
    { code: "SUP-001", name: "PT Tekstil Jaya", paymentTermsDays: 30 },
    { code: "SUP-002", name: "CV Benang Makmur", paymentTermsDays: null },
  ],
  items: [
    { sku: "FAB-001", nameId: "Kain Katun", uomCode: "MTR", hasVariants: true },
    { sku: "ACC-001", nameId: "Kancing Mutiara", uomCode: "PCS", hasVariants: false },
  ],
  variants: [
    { variantSku: "FAB-001-MRH", itemSku: "FAB-001", itemName: "Kain Katun", attributes: "Warna: Merah" },
    { variantSku: "FAB-001-BRU", itemSku: "FAB-001", itemName: "Kain Katun", attributes: "Warna: Biru" },
  ],
  uoms: [
    { code: "MTR", nameId: "Meter" },
    { code: "PCS", nameId: "Pcs" },
  ],
};

function readSheet1Xml(buf: Buffer): string {
  const entries = readZipEntries(buf);
  const sheet1 = entries.find((e) => e.name === "xl/worksheets/sheet1.xml");
  if (!sheet1) throw new Error("sheet1.xml missing");
  return sheet1.data.toString("utf8");
}

describe("buildPoImportTemplate", () => {
  it("builds a valid .xlsx with PO sheet, 4 master data sheets, and Petunjuk sheet", () => {
    const buf = buildPoImportTemplate(SAMPLE_MASTER);
    const wb = XLSX.read(buf, { type: "buffer" });

    expect(wb.SheetNames).toEqual([
      PO_IMPORT_SHEET,
      PO_IMPORT_SUPPLIERS_SHEET,
      PO_IMPORT_ITEMS_SHEET,
      PO_IMPORT_VARIANTS_SHEET,
      PO_IMPORT_UOMS_SHEET,
      PO_IMPORT_GUIDE_SHEET,
    ]);

    const suppliers = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[PO_IMPORT_SUPPLIERS_SHEET], { header: 1 });
    expect(suppliers).toEqual([
      ["Kode Pemasok", "Nama Pemasok", "Termin Default (Hari)"],
      ["SUP-001", "PT Tekstil Jaya", 30],
      ["SUP-002", "CV Benang Makmur", ""],
    ]);

    const items = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[PO_IMPORT_ITEMS_SHEET], { header: 1 });
    expect(items).toEqual([
      ["SKU Barang", "Nama Barang", "Satuan Default", "Punya Varian"],
      ["FAB-001", "Kain Katun", "MTR", "Ya"],
      ["ACC-001", "Kancing Mutiara", "PCS", "Tidak"],
    ]);

    const variants = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[PO_IMPORT_VARIANTS_SHEET], { header: 1 });
    expect(variants).toEqual([
      ["SKU Varian", "SKU Barang", "Nama Barang", "Atribut"],
      ["FAB-001-MRH", "FAB-001", "Kain Katun", "Warna: Merah"],
      ["FAB-001-BRU", "FAB-001", "Kain Katun", "Warna: Biru"],
    ]);

    const uoms = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[PO_IMPORT_UOMS_SHEET], { header: 1 });
    expect(uoms).toEqual([
      ["Kode Satuan", "Nama Satuan"],
      ["MTR", "Meter"],
      ["PCS", "Pcs"],
    ]);
  });

  it("injects native Excel dataValidation dropdowns referencing the master data sheets", () => {
    const buf = buildPoImportTemplate(SAMPLE_MASTER);
    const xml = readSheet1Xml(buf);
    const last = PO_IMPORT_DROPDOWN_LAST_ROW;

    expect(xml).toContain(`<dataValidations count="5">`);
    expect(xml).toContain(`sqref="B2:B${last}"`);
    expect(xml).toContain(`<formula1>'Master Pemasok'!$A$2:$A$3</formula1>`);
    expect(xml).toContain(`sqref="C2:C${last}"`);
    expect(xml).toContain(`<formula1>'Master Barang'!$A$2:$A$3</formula1>`);
    expect(xml).toContain(`sqref="D2:D${last}"`);
    expect(xml).toContain(`<formula1>'Master Varian'!$A$2:$A$3</formula1>`);
    expect(xml).toContain(`sqref="G2:G${last}"`);
    expect(xml).toContain(`<formula1>'Master Satuan'!$A$2:$A$3</formula1>`);
    expect(xml).toContain(`sqref="H2:H${last}"`);
    expect(xml).toContain(`<formula1>"Ya,Tidak"</formula1>`);
  });

  it("omits dropdown validation for empty master lists so Excel never sees an invalid range", () => {
    const buf = buildPoImportTemplate({
      suppliers: SAMPLE_MASTER.suppliers,
      items: SAMPLE_MASTER.items,
      variants: [],
      uoms: SAMPLE_MASTER.uoms,
    });
    const xml = readSheet1Xml(buf);

    expect(xml).toContain(`<dataValidations count="4">`);
    expect(xml).not.toContain("Master Varian");
    expect(xml).toContain(`sqref="B2:B${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
    expect(xml).toContain(`sqref="C2:C${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
    expect(xml).toContain(`sqref="G2:G${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
    expect(xml).toContain(`sqref="H2:H${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
  });
});
