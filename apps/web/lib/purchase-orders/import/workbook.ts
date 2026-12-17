import * as XLSX from "xlsx";
import {
  PO_IMPORT_COLUMNS,
  PO_IMPORT_MAX_ROWS,
  PO_IMPORT_MAX_TEXT_LENGTH,
  PO_IMPORT_SHEET,
  poImportError,
  type PoImportColumnKey,
  type PoImportError,
  type PoImportRow,
} from "./types";

/**
 * Runs in the BROWSER: loaded with a dynamic `import()` so `xlsx` stays out of the main bundle
 * and the server never parses an uploaded workbook directly. The server re-validates every row
 * against the live database dataset.
 */

const HEADER_TO_KEY = new Map<string, PoImportColumnKey>(
  PO_IMPORT_COLUMNS.map((c) => [c.header.trim().toLowerCase(), c.key]),
);

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isInteger(value) ? value.toFixed(0) : String(value);
  if (typeof value === "boolean") return value ? "Ya" : "Tidak";
  return String(value).trim();
}

function textCell(value: unknown, cap = PO_IMPORT_MAX_TEXT_LENGTH): string {
  return cellText(value).slice(0, cap + 1);
}

function numberCell(value: unknown): string | number | null {
  if (typeof value === "number") return value;
  const text = textCell(value, 64);
  return text === "" ? null : text;
}

function boolCell(value: unknown): string | boolean | number | null {
  if (typeof value === "boolean" || typeof value === "number") return value;
  const text = textCell(value, 32);
  return text === "" ? null : text;
}

function isDateCell(cell: XLSX.CellObject | undefined): boolean {
  if (!cell) return false;
  if (cell.t === "d") return true;
  return cell.t === "n" && typeof cell.z === "string" && Boolean(XLSX.SSF.is_date(cell.z));
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function dateCell(value: unknown, cell: XLSX.CellObject | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatYmd(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value === "number" && Number.isFinite(value) && isDateCell(cell)) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return formatYmd(parsed.y, parsed.m, parsed.d);
    }
  }
  return textCell(value, 32);
}

const STRICT_TEXT_COLUMNS: PoImportColumnKey[] = [
  "docNumber",
  "poGroup",
  "supplierCode",
  "itemSku",
  "variantSku",
  "uomCode",
];

export function parsePoImportWorkbook(data: ArrayBuffer): { rows: PoImportRow[]; errors: PoImportError[] } {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(data, { type: "array", cellNF: true });
  } catch {
    return { rows: [], errors: [poImportError("UNREADABLE_FILE")] };
  }

  const sheet = workbook.Sheets[PO_IMPORT_SHEET];
  if (!sheet) {
    return { rows: [], errors: [poImportError("MISSING_SHEET", { detail: PO_IMPORT_SHEET })] };
  }

  const range = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : { s: { r: 0, c: 0 } };
  const firstRow = range.s.r + 1;
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "", blankrows: true });
  if (grid.length === 0) return { rows: [], errors: [poImportError("EMPTY_FILE")] };

  const headerCells = grid[0].map((h) => cellText(h).replace(/\*+$/, "").trim().toLowerCase());
  const indexByKey = new Map<PoImportColumnKey, number>();
  headerCells.forEach((h, i) => {
    const key = HEADER_TO_KEY.get(h);
    if (key && !indexByKey.has(key)) indexByKey.set(key, i);
  });

  const missing = PO_IMPORT_COLUMNS.filter((c) => c.required && !indexByKey.has(c.key));
  if (missing.length > 0) {
    return { rows: [], errors: missing.map((c) => poImportError("MISSING_HEADER", { detail: c.header })) };
  }

  const read = (cells: unknown[], key: PoImportColumnKey): unknown => {
    const i = indexByKey.get(key);
    return i === undefined ? "" : cells[i];
  };

  const getCell = (rowIndex: number, key: PoImportColumnKey): XLSX.CellObject | undefined => {
    const col = indexByKey.get(key);
    if (col === undefined) return undefined;
    return sheet[XLSX.utils.encode_cell({ r: range.s.r + rowIndex, c: range.s.c + col })] as
      | XLSX.CellObject
      | undefined;
  };

  const rows: PoImportRow[] = [];
  const rowErrors: PoImportError[] = [];

  for (let i = 1; i < grid.length; i++) {
    const cells = grid[i];
    if (cells.every((c) => cellText(c) === "")) continue;
    const rowNumber = firstRow + i;
    const poGroup = textCell(read(cells, "poGroup"), 128);

    for (const key of STRICT_TEXT_COLUMNS) {
      if (isDateCell(getCell(i, key))) {
        rowErrors.push(poImportError("DATE_CELL", { row: rowNumber, column: key, poGroup: poGroup || null }));
      }
    }

    rows.push({
      row: rowNumber,
      docNumber: textCell(read(cells, "docNumber"), 128),
      poGroup,
      supplierCode: textCell(read(cells, "supplierCode"), 191),
      itemSku: textCell(read(cells, "itemSku"), 191),
      variantSku: textCell(read(cells, "variantSku"), 191),
      qty: numberCell(read(cells, "qty")),
      price: numberCell(read(cells, "price")),
      uomCode: textCell(read(cells, "uomCode"), 64),
      ppnIncluded: boolCell(read(cells, "ppnIncluded")),
      etaDate: dateCell(read(cells, "etaDate"), getCell(i, "etaDate")),
      paymentTermsDays: numberCell(read(cells, "paymentTermsDays")),
      paymentDueDate: dateCell(read(cells, "paymentDueDate"), getCell(i, "paymentDueDate")),
      notes: textCell(read(cells, "notes"), PO_IMPORT_MAX_TEXT_LENGTH),
      terms: textCell(read(cells, "terms"), PO_IMPORT_MAX_TEXT_LENGTH),
      lineNotes: textCell(read(cells, "lineNotes"), 256),
    });
  }

  if (rows.length === 0) return { rows: [], errors: [poImportError("EMPTY_FILE")] };
  if (rows.length > PO_IMPORT_MAX_ROWS) {
    return { rows: [], errors: [poImportError("TOO_MANY_ROWS", { detail: String(PO_IMPORT_MAX_ROWS) })] };
  }

  return { rows, errors: rowErrors };
}
