import * as XLSX from "xlsx";
import {
  ITEM_IMPORT_AMOUNT_KEYS,
  ITEM_IMPORT_CARE_MAX_LENGTH,
  ITEM_IMPORT_COLUMNS,
  ITEM_IMPORT_MAX_LENGTH,
  ITEM_IMPORT_MAX_ROWS,
  ITEM_IMPORT_SHEET,
  ITEM_IMPORT_TEXT_KEYS,
  importError,
  type ItemImportColumnKey,
  type ItemImportError,
  type ItemImportRow,
} from "./types";

/**
 * Runs in the BROWSER: the import page loads this module with a dynamic `import()`, so `xlsx`
 * never reaches another bundle and the server never parses an uploaded workbook. The server
 * validates the resulting rows from scratch, so nothing here is trusted.
 */

const HEADER_TO_KEY = new Map<string, ItemImportColumnKey>(
  ITEM_IMPORT_COLUMNS.map((c) => [c.header.trim().toLowerCase(), c.key]),
);

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isInteger(value) ? value.toFixed(0) : String(value);
  return String(value).trim();
}

/* One character past the cap is enough for the validator's TOO_LONG to fire, and keeps the payload bounded. */
function textCell(value: unknown, cap = ITEM_IMPORT_MAX_LENGTH): string {
  return cellText(value).slice(0, cap + 1);
}

function amountCell(value: unknown): string | number | null {
  if (typeof value === "number") return value;
  const text = textCell(value);
  return text === "" ? null : text;
}

/**
 * Excel turns text like a kids' size `3-4` typed into a General cell into a date, which the raw
 * value then carries as a serial such as `46085`. Such a cell is refused rather than imported as
 * that number. Amount columns are never checked.
 */
function isDateCell(cell: XLSX.CellObject | undefined): boolean {
  if (!cell) return false;
  if (cell.t === "d") return true;
  return cell.t === "n" && typeof cell.z === "string" && Boolean(XLSX.SSF.is_date(cell.z));
}

export function parseItemImportWorkbook(data: ArrayBuffer): { rows: ItemImportRow[]; errors: ItemImportError[] } {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(data, { type: "array", cellNF: true });
  } catch {
    return { rows: [], errors: [importError("UNREADABLE_FILE")] };
  }
  const sheet = workbook.Sheets[ITEM_IMPORT_SHEET];
  if (!sheet) return { rows: [], errors: [importError("MISSING_SHEET", { detail: ITEM_IMPORT_SHEET })] };

  const range = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : { s: { r: 0, c: 0 } };
  const firstRow = range.s.r + 1;
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "", blankrows: true });
  if (grid.length === 0) return { rows: [], errors: [importError("EMPTY_FILE")] };

  const headerCells = grid[0].map((h) => cellText(h).replace(/\*+$/, "").trim().toLowerCase());
  const indexByKey = new Map<ItemImportColumnKey, number>();
  headerCells.forEach((h, i) => {
    const key = HEADER_TO_KEY.get(h);
    if (key && !indexByKey.has(key)) indexByKey.set(key, i);
  });
  const missing = ITEM_IMPORT_COLUMNS.filter((c) => c.required && !indexByKey.has(c.key));
  if (missing.length > 0) {
    return { rows: [], errors: missing.map((c) => importError("MISSING_HEADER", { detail: c.header })) };
  }

  const read = (cells: unknown[], key: ItemImportColumnKey): unknown => {
    const i = indexByKey.get(key);
    return i === undefined ? "" : cells[i];
  };

  const rows: ItemImportRow[] = [];
  const rowErrors: ItemImportError[] = [];
  for (let i = 1; i < grid.length; i++) {
    const cells = grid[i];
    if (cells.every((c) => cellText(c) === "")) continue;
    for (const key of ITEM_IMPORT_TEXT_KEYS) {
      const col = indexByKey.get(key);
      if (col === undefined) continue;
      const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r + i, c: range.s.c + col })] as XLSX.CellObject | undefined;
      if (isDateCell(cell)) rowErrors.push(importError("DATE_CELL", { row: firstRow + i, column: key }));
    }
    const row: Record<string, string | number | null> = { row: firstRow + i };
    for (const key of ITEM_IMPORT_TEXT_KEYS) {
      row[key] = textCell(read(cells, key), key === "caraRawat" ? ITEM_IMPORT_CARE_MAX_LENGTH : ITEM_IMPORT_MAX_LENGTH);
    }
    for (const key of ITEM_IMPORT_AMOUNT_KEYS) row[key] = amountCell(read(cells, key));
    rows.push(row as ItemImportRow);
  }

  if (rows.length === 0) return { rows: [], errors: [importError("EMPTY_FILE")] };
  if (rows.length > ITEM_IMPORT_MAX_ROWS) {
    return { rows: [], errors: [importError("TOO_MANY_ROWS", { detail: String(ITEM_IMPORT_MAX_ROWS) })] };
  }
  /* Row-level errors travel WITH the rows: the page merges them into the preview's errors, so commit stays blocked. */
  return { rows, errors: rowErrors };
}
