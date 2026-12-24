export const PO_IMPORT_MAX_ROWS = 1000;
export const PO_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const PO_IMPORT_SHEET = "PO";
export const PO_IMPORT_SUPPLIERS_SHEET = "Master Pemasok";
export const PO_IMPORT_ITEMS_SHEET = "Master Barang";
export const PO_IMPORT_VARIANTS_SHEET = "Master Varian";
export const PO_IMPORT_UOMS_SHEET = "Master Satuan";
export const PO_IMPORT_GUIDE_SHEET = "Petunjuk";

export const PO_IMPORT_MAX_GROUP_LENGTH = 64;
export const PO_IMPORT_MAX_DOC_NUMBER_LENGTH = 64;
export const PO_IMPORT_MAX_LINE_NOTES_LENGTH = 191;
export const PO_IMPORT_MAX_TEXT_LENGTH = 5000;
export const PO_IMPORT_DROPDOWN_LAST_ROW = PO_IMPORT_MAX_ROWS + 1;

export const PO_IMPORT_COLUMNS = [
  { key: "docNumber", header: "No. PO", required: false },
  { key: "poGroup", header: "Grup PO", required: true },
  { key: "supplierCode", header: "Kode Pemasok", required: true },
  { key: "itemSku", header: "SKU Barang", required: true },
  { key: "variantSku", header: "SKU Varian", required: false },
  { key: "qty", header: "Qty", required: true },
  { key: "price", header: "Harga Satuan", required: true },
  { key: "uomCode", header: "Satuan", required: false },
  { key: "ppnIncluded", header: "Termasuk PPN", required: false },
  { key: "etaDate", header: "Tanggal ETA", required: false },
  { key: "paymentTermsDays", header: "Termin (Hari)", required: false },
  { key: "paymentDueDate", header: "Jatuh Tempo", required: false },
  { key: "notes", header: "Catatan PO", required: false },
  { key: "terms", header: "Syarat & Ketentuan", required: false },
  { key: "lineNotes", header: "Catatan Baris", required: false },
] as const;

export type PoImportColumnKey = (typeof PO_IMPORT_COLUMNS)[number]["key"];

export type PoImportRow = {
  row: number;
  docNumber: string;
  poGroup: string;
  supplierCode: string;
  itemSku: string;
  variantSku: string;
  qty: string | number | null;
  price: string | number | null;
  uomCode: string;
  ppnIncluded: string | boolean | number | null;
  etaDate: string;
  paymentTermsDays: string | number | null;
  paymentDueDate: string;
  notes: string;
  terms: string;
  lineNotes: string;
};

export const PO_IMPORT_ERROR_CODES = [
  "NOT_XLSX",
  "FILE_TOO_LARGE",
  "UNREADABLE_FILE",
  "MISSING_SHEET",
  "MISSING_HEADER",
  "EMPTY_FILE",
  "TOO_MANY_ROWS",
  "INVALID_PAYLOAD",
  "REQUIRED",
  "TOO_LONG",
  "DATE_CELL",
  "INVALID_NUMBER",
  "NON_POSITIVE_NUMBER",
  "NEGATIVE_NUMBER",
  "INVALID_PAYMENT_TERMS",
  "INVALID_DATE",
  "INVALID_BOOLEAN",
  "UNKNOWN_SUPPLIER",
  "SUPPLIER_NOT_ACTIVE",
  "UNKNOWN_ITEM",
  "ITEM_INACTIVE",
  "VARIANT_REQUIRED",
  "UNKNOWN_VARIANT",
  "VARIANT_NOT_ALLOWED",
  "UNKNOWN_UOM",
  "INCONSISTENT_PO_HEADER",
  "DUPLICATE_DOC_NUMBER",
  "DOC_NUMBER_EXISTS",
  "COMMIT_FAILED",
  "COMMIT_UNKNOWN",
  "PPN_CAMPUR",
  "SKU_GANDA_HARGA_SAMA",
] as const;

export type PoImportErrorCode = (typeof PO_IMPORT_ERROR_CODES)[number];

export type PoImportError = {
  code: PoImportErrorCode;
  row: number | null;
  column: PoImportColumnKey | null;
  poGroup: string | null;
  detail: string | null;
};

export function poImportError(
  code: PoImportErrorCode,
  fields: Partial<Omit<PoImportError, "code">> = {},
): PoImportError {
  return {
    code,
    row: fields.row ?? null,
    column: fields.column ?? null,
    poGroup: fields.poGroup ?? null,
    detail: fields.detail ?? null,
  };
}

export type PoImportPreviewLine = {
  row: number;
  itemSku: string;
  itemName: string;
  variantSku: string | null;
  qty: number;
  price: number;
  /** What the sheet typed, only when `price` was rounded to 2 decimals. */
  typedPrice: number | null;
  uomCode: string;
  ppnIncluded: boolean;
  lineTotal: number;
};

export type PoImportPreviewGroup = {
  /** Empty = the system assigns the next number. */
  docNumber: string;
  /** No. PO of an existing, identical PO. Only set for groups without their own No. PO. */
  similarDocNumber?: string;
  poGroup: string;
  supplierCode: string;
  supplierName: string | null;
  etaDate: string | null;
  paymentTermsDays: number | null;
  paymentDueDate: string | null;
  rows: number[];
  lines: PoImportPreviewLine[];
  subtotal: number;
  taxAmount: number;
  grandTotal: number;
  hasErrors: boolean;
};

export type PoImportPlannedLine = {
  itemId: string;
  variantSku: string | undefined;
  qty: number;
  price: number;
  ppnIncluded: boolean;
  uomId: string;
  notes: string | undefined;
};

export type PoImportPlannedOrder = {
  /** Empty = the system assigns the next number. */
  docNumber: string;
  poGroup: string;
  supplierId: string;
  supplierName: string;
  etaDate: string | null;
  paymentTermsDays: number | undefined;
  paymentDueDate: string | null;
  notes: string | undefined;
  terms: string | undefined;
  ppnMode: "INCLUSIVE" | "EXCLUSIVE" | "NONE";
  items: PoImportPlannedLine[];
};

export type PoImportPlan = {
  orders: PoImportPlannedOrder[];
};

export type PoImportValidatedResult = {
  errors: PoImportError[];
  preview: PoImportPreviewGroup[];
  poCount: number;
  lineCount: number;
  ppnRatePercent: number;
};

export type PoImportPreviewResult =
  | { status: "forbidden" }
  | ({ status: "validated" } & PoImportValidatedResult);

export type PoImportCreatedSummary = {
  id: string;
  docNumber: string;
  poGroup: string;
  supplierName: string;
  lineCount: number;
  grandTotal: number;
};

/** One PO at a time, so each PO can succeed or fail alone. */
export type PoImportCommitOneResult =
  | { status: "forbidden" }
  | { status: "created"; order: PoImportCreatedSummary }
  | { status: "failed"; code: PoImportErrorCode; detail: string | null };

export type PoTemplateMasterData = {
  suppliers: Array<{ code: string; name: string; paymentTermsDays: number | null }>;
  items: Array<{
    sku: string;
    nameId: string;
    uomCode: string;
    hasVariants: boolean;
  }>;
  variants: Array<{
    variantSku: string;
    itemSku: string;
    itemName: string;
    attributes: string;
  }>;
  uoms: Array<{ code: string; nameId: string }>;
};
