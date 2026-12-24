import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { readZipEntries } from "@/lib/purchase-orders/import/xlsx-dropdowns";
import { buildItemImportTemplate } from "./template";
import { ITEM_IMPORT_COLUMNS, ITEM_IMPORT_LAST_ROW, ITEM_IMPORT_SHEET, type ItemTemplateMasterData } from "./types";
import { parseItemImportWorkbook } from "./workbook";

const MASTER: ItemTemplateMasterData = {
  categories: [{ code: "KMJ", name: "Kemeja" }, { code: null, name: "Celana" }],
  uoms: [{ code: "PCS", nameId: "Pieces" }, { code: "YD", nameId: "Yard" }],
  colors: [{ name: "Khaki", aliases: ["Khaky"] }],
  sizeCharts: [],
  items: [{ sku: "ACC-1", nameId: "Kancing", type: "ACCESSORIES", uomCode: "PCS" }],
};

const toArrayBuffer = (buf: Buffer): ArrayBuffer => Uint8Array.from(buf).buffer;
const xml = (buf: Buffer, path: string): string => readZipEntries(buf).find((e) => e.name === path)?.data.toString("utf8") ?? "";

describe("buildItemImportTemplate", () => {
  const buf = buildItemImportTemplate(MASTER);
  const wb = XLSX.read(buf, { type: "buffer" });
  const grid = (name: string) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1 });

  it("puts Petunjuk first, then Produk, Contoh and the live master sheets", () => {
    expect(wb.SheetNames).toEqual([
      "Petunjuk", "Produk", "Contoh", "Master Jenis", "Master Kategori", "Master Satuan", "Master Warna", "Master Tabel Ukuran", "Master Barang",
    ]);
    expect(grid("Produk")[0]).toEqual(ITEM_IMPORT_COLUMNS.map((c) => (c.required ? `${c.header} *` : c.header)));
    expect(grid("Master Jenis")).toEqual([["Jenis"], ["Kain"], ["Aksesoris"], ["Barang Jadi"]]);
    expect(grid("Master Warna")).toEqual([["Warna", "Ejaan Lain"], ["Khaki", "Khaky"]]);
    expect(grid("Master Barang")[1]).toEqual(["ACC-1", "Kancing", "Aksesoris", "PCS"]);
    expect(grid("Petunjuk")).toHaveLength(ITEM_IMPORT_COLUMNS.length + 8);
  });

  it("adds dropdowns over the master sheets, skipping an empty master", () => {
    const sheet = xml(buf, "xl/worksheets/sheet2.xml");
    expect(sheet).toContain(`<dataValidations count="4">`);
    expect(sheet).toContain(`sqref="D2:D${ITEM_IMPORT_LAST_ROW}"`);
    expect(sheet).toContain("<formula1>'Master Jenis'!$A$2:$A$4</formula1>");
    expect(sheet).toContain("<formula1>'Master Kategori'!$A$2:$A$3</formula1>");
    expect(sheet).toContain("<formula1>'Master Satuan'!$A$2:$A$3</formula1>");
    expect(sheet).not.toContain("Master Tabel Ukuran");
    /* A category code is accepted beside the listed names, so Kategori only warns too. */
    expect(sheet).toMatch(/errorStyle="warning" sqref="E2:E1001"/);
    expect(sheet).toMatch(/errorStyle="stop" sqref="F2:F1001"/);
    /* A material may use any colour text, so Warna only warns. */
    expect(sheet).toMatch(/errorStyle="warning" sqref="H2:H1001"/);
  });

  it("formats text cells as Text on every row, so Excel keeps 3-4 and long digits as typed", () => {
    const styles = xml(buf, "xl/styles.xml");
    const cellXfs = [...(styles.match(/<cellXfs[\s\S]*<\/cellXfs>/)?.[0] ?? "").matchAll(/<xf [^>]*>/g)].map((m) => m[0]);
    expect(cellXfs).toHaveLength(11);
    expect(cellXfs[9]).toContain(`numFmtId="49"`);
    expect(cellXfs[10]).toContain(`numFmtId="49"`);
    const sheet = xml(buf, "xl/worksheets/sheet2.xml");
    expect(sheet).toContain(`<c r="I${ITEM_IMPORT_LAST_ROW}" s="9"/>`);
    expect(sheet).toContain(`<c r="F2" s="10"/>`);
    expect(sheet).toContain(`<c r="G2" s="7"/>`);
  });

  it("is read as empty while blank, and its own examples parse without errors", () => {
    expect(parseItemImportWorkbook(toArrayBuffer(buf)).errors.map((e) => e.code)).toEqual(["EMPTY_FILE"]);
    const filled = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(filled, wb.Sheets.Contoh, ITEM_IMPORT_SHEET);
    const { rows, errors } = parseItemImportWorkbook(XLSX.write(filled, { bookType: "xlsx", type: "array" }) as ArrayBuffer);
    expect(errors).toEqual([]);
    expect(rows.map((r) => r.jenis)).toEqual(["Kain", "Aksesoris", ...Array(5).fill("Barang Jadi")]);
    expect(rows[2]).toMatchObject({ artikel: "KMJ-001", warna: "Merah", ukuran: "M", hargaJual: 250000, titikPesanUlang: null });
  });
});
