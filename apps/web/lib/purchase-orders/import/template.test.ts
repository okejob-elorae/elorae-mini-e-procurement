import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildPoImportTemplate } from "./template";
import { parsePoImportWorkbook } from "./workbook";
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

function readZipXml(buf: Buffer, path: string): string {
  const entries = readZipEntries(buf);
  const entry = entries.find((e) => e.name === path);
  if (!entry) throw new Error(`${path} missing`);
  return entry.data.toString("utf8");
}

describe("buildPoImportTemplate", () => {
  it("puts Petunjuk first, PO second with asterisks on required headers, then 4 master data sheets", () => {
    const buf = buildPoImportTemplate(SAMPLE_MASTER);
    const wb = XLSX.read(buf, { type: "buffer" });

    expect(wb.SheetNames).toEqual([
      PO_IMPORT_GUIDE_SHEET,
      PO_IMPORT_SHEET,
      PO_IMPORT_SUPPLIERS_SHEET,
      PO_IMPORT_ITEMS_SHEET,
      PO_IMPORT_VARIANTS_SHEET,
      PO_IMPORT_UOMS_SHEET,
    ]);

    const poRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[PO_IMPORT_SHEET], { header: 1 });
    expect(poRows[0]).toEqual([
      "No. PO *",
      "Grup PO *",
      "Kode Pemasok *",
      "SKU Barang *",
      "SKU Varian",
      "Qty *",
      "Harga Satuan *",
      "Satuan",
      "Termasuk PPN",
      "Tanggal ETA",
      "Termin (Hari)",
      "Jatuh Tempo",
      "Catatan PO",
      "Syarat & Ketentuan",
      "Catatan Baris",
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

  it("styles Petunjuk (sheet1) and PO (sheet2) with frozen headers, grid styles, and native Excel dropdowns", () => {
    const buf = buildPoImportTemplate(SAMPLE_MASTER);
    const guideXml = readZipXml(buf, "xl/worksheets/sheet1.xml");
    const poXml = readZipXml(buf, "xl/worksheets/sheet2.xml");
    const stylesXml = readZipXml(buf, "xl/styles.xml");
    const last = PO_IMPORT_DROPDOWN_LAST_ROW;

    expect(stylesXml).toContain(`fgColor rgb="FF1E3A5F"`);
    expect(stylesXml).toContain(`fgColor rgb="FFF0F9FF"`);

    expect(guideXml).toContain(`tabSelected="1"`);
    expect(guideXml).toContain(`state="frozen"`);

    expect(poXml).toContain(`state="frozen"`);
    expect(poXml).toContain(`<c r="C2" s="8"/>`);
    expect(poXml).toContain(`<c r="A2" s="7"/>`);
    expect(poXml).toContain(`<dataValidations count="5">`);
    expect(poXml).toContain(`sqref="C2:C${last}"`);
    expect(poXml).toContain(`<formula1>'Master Pemasok'!$A$2:$A$3</formula1>`);
    expect(poXml).toContain(`sqref="D2:D${last}"`);
    expect(poXml).toContain(`<formula1>'Master Barang'!$A$2:$A$3</formula1>`);
    expect(poXml).toContain(`sqref="E2:E${last}"`);
    expect(poXml).toContain(`<formula1>'Master Varian'!$A$2:$A$3</formula1>`);
    expect(poXml).toContain(`sqref="H2:H${last}"`);
    expect(poXml).toContain(`<formula1>'Master Satuan'!$A$2:$A$3</formula1>`);
    expect(poXml).toContain(`sqref="I2:I${last}"`);
    expect(poXml).toContain(`<formula1>"Ya,Tidak"</formula1>`);
  });

  it("omits dropdown validation for empty master lists so Excel never sees an invalid range", () => {
    const buf = buildPoImportTemplate({
      suppliers: SAMPLE_MASTER.suppliers,
      items: SAMPLE_MASTER.items,
      variants: [],
      uoms: SAMPLE_MASTER.uoms,
    });
    const poXml = readZipXml(buf, "xl/worksheets/sheet2.xml");

    expect(poXml).toContain(`<dataValidations count="4">`);
    expect(poXml).not.toContain("Master Varian");
    expect(poXml).toContain(`sqref="C2:C${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
    expect(poXml).toContain(`sqref="D2:D${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
    expect(poXml).toContain(`sqref="H2:H${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
    expect(poXml).toContain(`sqref="I2:I${PO_IMPORT_DROPDOWN_LAST_ROW}"`);
  });

  it("pre-styled empty rows in the blank template are ignored by parsePoImportWorkbook", () => {
    const buf = buildPoImportTemplate(SAMPLE_MASTER);
    const ab = Uint8Array.from(buf).buffer;
    const { rows, errors } = parsePoImportWorkbook(ab);
    expect(rows).toEqual([]);
    expect(errors).toEqual([expect.objectContaining({ code: "EMPTY_FILE" })]);
  });
});
