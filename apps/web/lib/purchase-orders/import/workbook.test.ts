import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parsePoImportWorkbook } from "./workbook";
import { PO_IMPORT_COLUMNS, PO_IMPORT_MAX_ROWS, PO_IMPORT_SHEET } from "./types";

function makeXlsx(rows: unknown[][], sheetName = PO_IMPORT_SHEET): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
}

const HEADERS = PO_IMPORT_COLUMNS.map((c) => c.header);

describe("parsePoImportWorkbook", () => {
  it("parses valid PO rows and skips blank rows", () => {
    const buf = makeXlsx([
      HEADERS,
      [
        "PO/2026/0001",
        "PO-1",
        "SUP-001",
        "FAB-001",
        "FAB-001-MRH",
        10,
        50000,
        "MTR",
        "Ya",
        "2026-12-20",
        30,
        "",
        "Catatan PO",
        "Syarat",
        "Catatan baris",
      ],
      ["", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
      [
        "PO/2026/0001",
        "PO-1",
        "SUP-001",
        "ACC-001",
        "",
        25,
        1500,
        "",
        "Tidak",
        "2026-12-20",
        30,
        "",
        "Catatan PO",
        "Syarat",
        "",
      ],
    ]);

    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      row: 2,
      docNumber: "PO/2026/0001",
      poGroup: "PO-1",
      supplierCode: "SUP-001",
      itemSku: "FAB-001",
      variantSku: "FAB-001-MRH",
      qty: 10,
      price: 50000,
      uomCode: "MTR",
      ppnIncluded: "Ya",
      etaDate: "2026-12-20",
      paymentTermsDays: 30,
      paymentDueDate: "",
      notes: "Catatan PO",
      terms: "Syarat",
      lineNotes: "Catatan baris",
    });
    expect(rows[1].row).toBe(4);
    expect(rows[1].ppnIncluded).toBe("Tidak");
  });

  it("accepts required headers with trailing asterisks from the downloaded template", () => {
    const headersWithAsterisk = PO_IMPORT_COLUMNS.map((c) => (c.required ? `${c.header} *` : c.header));
    const buf = makeXlsx([
      headersWithAsterisk,
      ["PO/2026/0007", "PO-1", "SUP-001", "ACC-001", "", 5, 1000, "PCS", "Ya", "", "", "", "", "", ""],
    ]);

    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0].docNumber).toBe("PO/2026/0007");
    expect(rows[0].poGroup).toBe("PO-1");
    expect(rows[0].supplierCode).toBe("SUP-001");
    expect(rows[0].itemSku).toBe("ACC-001");
    expect(rows[0].qty).toBe(5);
    expect(rows[0].price).toBe(1000);
  });

  it("converts Excel serial date cells in Tanggal ETA and Jatuh Tempo into YYYY-MM-DD", () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      HEADERS,
      ["PO/2026/0007", "PO-1", "SUP-001", "ACC-001", "", 5, 1000, "PCS", "Ya", "", "", "", "", "", ""],
    ]);
    // 2026-12-20 in Excel serial date (1900 date system) = 46376
    // Columns shifted +1 after No. PO: ETA=J, Due=L
    ws["J2"] = { t: "n", v: 46376, z: "yyyy-mm-dd" };
    ws["L2"] = { t: "n", v: 46386, z: "yyyy-mm-dd" };
    XLSX.utils.book_append_sheet(wb, ws, PO_IMPORT_SHEET);
    const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;

    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(errors).toEqual([]);
    expect(rows[0].etaDate).toBe("2026-12-20");
    expect(rows[0].paymentDueDate).toBe("2026-12-30");
  });

  it("flags Excel date-formatted cells in strict text columns (e.g. SKU Varian)", () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      HEADERS,
      ["PO/2026/0007", "PO-1", "SUP-001", "ACC-001", "", 5, 1000, "PCS", "Ya", "", "", "", "", "", ""],
    ]);
    // SKU Varian is now column E
    ws["E2"] = { t: "n", v: 46085, z: "d-mmm" };
    XLSX.utils.book_append_sheet(wb, ws, PO_IMPORT_SHEET);
    const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;

    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(rows).toHaveLength(1);
    expect(errors).toEqual([
      expect.objectContaining({ code: "DATE_CELL", row: 2, column: "variantSku" }),
    ]);
  });

  it("returns MISSING_SHEET when sheet PO is absent", () => {
    const buf = makeXlsx([HEADERS], "OtherSheet");
    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(rows).toEqual([]);
    expect(errors).toEqual([expect.objectContaining({ code: "MISSING_SHEET", detail: PO_IMPORT_SHEET })]);
  });

  it("returns MISSING_HEADER when required columns are absent", () => {
    const buf = makeXlsx([["Grup PO", "Kode Pemasok"], ["PO-1", "SUP-001"]]);
    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(rows).toEqual([]);
    expect(errors.map((e) => e.code)).toEqual([
      "MISSING_HEADER",
      "MISSING_HEADER",
      "MISSING_HEADER",
    ]);
  });

  it("still reads an older template without the No. PO column", () => {
    const { rows, errors } = parsePoImportWorkbook(
      makeXlsx([HEADERS.slice(1), ["PO-1", "SUP-001", "ACC-001", "", 5, 1000, "PCS", "Ya", "", "", "", "", "", ""]]),
    );
    expect(errors).toEqual([]);
    expect(rows[0]).toMatchObject({ docNumber: "", poGroup: "PO-1", supplierCode: "SUP-001" });
  });

  it("returns EMPTY_FILE when no data rows exist", () => {
    const buf = makeXlsx([HEADERS]);
    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(rows).toEqual([]);
    expect(errors).toEqual([expect.objectContaining({ code: "EMPTY_FILE" })]);
  });

  it("returns TOO_MANY_ROWS when data rows exceed PO_IMPORT_MAX_ROWS", () => {
    const dataRows = Array.from({ length: PO_IMPORT_MAX_ROWS + 1 }, (_, i) => [
      `PO/2026/${String(i).padStart(4, "0")}`,
      `PO-${i}`,
      "SUP-001",
      "ACC-001",
      "",
      1,
      1000,
    ]);
    const buf = makeXlsx([HEADERS, ...dataRows]);
    const { rows, errors } = parsePoImportWorkbook(buf);
    expect(rows).toEqual([]);
    expect(errors).toEqual([expect.objectContaining({ code: "TOO_MANY_ROWS" })]);
  });
});
