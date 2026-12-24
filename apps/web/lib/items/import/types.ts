export const ITEM_IMPORT_MAX_ROWS = 1000;
export const ITEM_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const ITEM_IMPORT_SHEET = "Produk";
export const ITEM_IMPORT_GUIDE_SHEET = "Petunjuk";
export const ITEM_IMPORT_EXAMPLE_SHEET = "Contoh";
export const ITEM_IMPORT_TYPES_SHEET = "Master Jenis";
export const ITEM_IMPORT_CATEGORIES_SHEET = "Master Kategori";
export const ITEM_IMPORT_UOMS_SHEET = "Master Satuan";
export const ITEM_IMPORT_COLORS_SHEET = "Master Warna";
export const ITEM_IMPORT_SIZE_CHARTS_SHEET = "Master Tabel Ukuran";
export const ITEM_IMPORT_ITEMS_SHEET = "Master Barang";
export const ITEM_IMPORT_LAST_ROW = ITEM_IMPORT_MAX_ROWS + 1;
/** The widest `VARCHAR(191)` text column; Bahan and Cara Rawat carry their own cap. */
export const ITEM_IMPORT_MAX_LENGTH = 191;
export const ITEM_IMPORT_CARE_MAX_LENGTH = 2000;

export type ItemImportType = "FABRIC" | "ACCESSORIES" | "FINISHED_GOOD";

/** The spelling the template's dropdown offers, and the one error messages use. */
export const ITEM_IMPORT_TYPE_LABEL: Record<ItemImportType, string> = {
  FABRIC: "Kain",
  ACCESSORIES: "Aksesoris",
  FINISHED_GOOD: "Barang Jadi",
};

/**
 * One entry per field of the item form, in template order. `scope` mirrors the form, which shows
 * some fields only for materials (kain, aksesoris) or only for finished goods; a cell filled for
 * the wrong Jenis is refused, never dropped. `kind: "amount"` cells stay numeric.
 */
export const ITEM_IMPORT_COLUMNS = [
  { key: "artikel", header: "Artikel (SKU)", required: true, kind: "text", scope: "ALL" },
  { key: "nama", header: "Nama", required: true, kind: "text", scope: "ALL" },
  { key: "namaEn", header: "Nama (EN)", required: false, kind: "text", scope: "ALL" },
  { key: "jenis", header: "Jenis", required: true, kind: "text", scope: "ALL" },
  { key: "kategori", header: "Kategori", required: false, kind: "text", scope: "ALL" },
  { key: "satuan", header: "Satuan", required: true, kind: "text", scope: "ALL" },
  { key: "hargaJual", header: "Harga Jual", required: false, kind: "amount", scope: "FINISHED" },
  { key: "warna", header: "Warna", required: false, kind: "text", scope: "ALL" },
  { key: "ukuran", header: "Ukuran", required: false, kind: "text", scope: "ALL" },
  { key: "skuVarian", header: "SKU Varian", required: false, kind: "text", scope: "ALL" },
  { key: "barcode", header: "Barcode", required: false, kind: "text", scope: "ALL" },
  { key: "deskripsi", header: "Deskripsi", required: false, kind: "text", scope: "ALL" },
  { key: "titikPesanUlang", header: "Titik Pesan Ulang", required: false, kind: "amount", scope: "ALL" },
  { key: "batasLebihTerima", header: "Batas Lebih Terima", required: false, kind: "amount", scope: "ALL" },
  { key: "toleransiPersen", header: "Toleransi Lebih Terima (%)", required: false, kind: "amount", scope: "MATERIAL" },
  { key: "pantone", header: "Kode Pantone", required: false, kind: "text", scope: "MATERIAL" },
  { key: "kgPerRoll", header: "Kg per Roll", required: false, kind: "amount", scope: "MATERIAL" },
  { key: "markup", header: "Markup (%)", required: false, kind: "amount", scope: "FINISHED" },
  { key: "margin", header: "Margin (%)", required: false, kind: "amount", scope: "FINISHED" },
  { key: "biayaTambahan", header: "Biaya Tambahan", required: false, kind: "amount", scope: "FINISHED" },
  { key: "bahan", header: "Bahan", required: false, kind: "text", scope: "FINISHED" },
  { key: "caraRawat", header: "Cara Rawat", required: false, kind: "text", scope: "FINISHED" },
  { key: "tabelUkuran", header: "Tabel Ukuran", required: false, kind: "text", scope: "FINISHED" },
] as const;

type ItemImportColumn = (typeof ITEM_IMPORT_COLUMNS)[number];
export type ItemImportColumnKey = ItemImportColumn["key"];
export type ItemImportAmountKey = Extract<ItemImportColumn, { kind: "amount" }>["key"];
export type ItemImportTextKey = Extract<ItemImportColumn, { kind: "text" }>["key"];

/* One sheet row after parsing; `row` is the sheet's own row number (header = 1). */
export type ItemImportRow = { row: number } & Record<ItemImportTextKey, string> &
  Record<ItemImportAmountKey, string | number | null>;

export const ITEM_IMPORT_TEXT_KEYS = ITEM_IMPORT_COLUMNS.filter((c) => c.kind === "text").map(
  (c) => c.key,
) as ItemImportTextKey[];
export const ITEM_IMPORT_AMOUNT_KEYS = ITEM_IMPORT_COLUMNS.filter((c) => c.kind === "amount").map(
  (c) => c.key,
) as ItemImportAmountKey[];

export const ITEM_IMPORT_ERROR_CODES = [
  "NOT_XLSX",
  "FILE_TOO_LARGE",
  "UNREADABLE_FILE",
  "MISSING_SHEET",
  "MISSING_HEADER",
  "EMPTY_FILE",
  "TOO_MANY_ROWS",
  "INVALID_PAYLOAD",
  "REQUIRED",
  "INVALID_NUMBER",
  "NEGATIVE_NUMBER",
  "OUT_OF_RANGE",
  "UNKNOWN_TYPE",
  "COLUMN_NOT_FOR_TYPE",
  "KG_PER_ROLL_NEEDS_KG",
  "MARKUP_AND_MARGIN",
  "UNKNOWN_UOM",
  "UNKNOWN_CATEGORY",
  "AMBIGUOUS_CATEGORY",
  "UNKNOWN_COLOR",
  "UNKNOWN_PANTONE",
  "UNKNOWN_SIZE_CHART",
  "AMBIGUOUS_SIZE_CHART",
  "TOO_LONG",
  "DATE_CELL",
  "VARIANTLESS_BARCODE",
  "INCONSISTENT_ARTIKEL",
  "MIXED_VARIANTLESS",
  "DUPLICATE_VARIANT",
  "VARIANT_NEEDS_ATTRIBUTE",
  "INCONSISTENT_ATTRIBUTES",
  "ARTIKEL_EXISTS",
  "SKU_NAMESPACE_TAKEN",
  "VARIANT_SKU_TAKEN",
  "BARCODE_TAKEN",
  "DUPLICATE_IN_FILE",
  "SKU_TAKEN",
  "SALES_CHANNEL_REQUIRED",
  "COMMIT_FAILED",
  "COMMIT_UNKNOWN",
] as const;

export type ItemImportErrorCode = (typeof ITEM_IMPORT_ERROR_CODES)[number];

export type ItemImportError = {
  code: ItemImportErrorCode;
  row: number | null;
  column: ItemImportColumnKey | null;
  artikel: string | null;
  detail: string | null;
};

export function importError(
  code: ItemImportErrorCode,
  fields: Partial<Omit<ItemImportError, "code">> = {},
): ItemImportError {
  return {
    code,
    row: fields.row ?? null,
    column: fields.column ?? null,
    artikel: fields.artikel ?? null,
    detail: fields.detail ?? null,
  };
}

export type ItemImportPreviewVariant = {
  row: number;
  warna: string;
  ukuran: string;
  barcode: string | null;
  /* What the sheet typed in SKU Varian, or null when blank. */
  typedSku: string | null;
  /* The SKU that will be stored; null for a row repeating an earlier Warna + Ukuran, which is not normalised. */
  finalSku: string | null;
};

export type ItemImportPreviewItem = {
  artikel: string;
  nameId: string;
  /** Null while Jenis is blank or unknown. */
  type: ItemImportType | null;
  uomCode: string;
  categoryName: string | null;
  sellingPrice: number | null;
  /** SKU of another item with the same name, in the system or earlier in the file. A warning only. */
  similarSku: string | null;
  rows: number[];
  variantless: boolean;
  variants: ItemImportPreviewVariant[];
  hasErrors: boolean;
};

export type ItemImportPlannedItem = {
  sku: string;
  nameId: string;
  nameEn: string;
  type: ItemImportType;
  uomId: string;
  categoryId: string | null;
  sellingPrice: number | null;
  description: string | null;
  reorderPoint: number;
  overReceiveThreshold: number;
  overReceiveTolerancePercent: number | null;
  pantoneTcx: string | null;
  kgPerRoll: number | null;
  priceRule: { basis: "MARKUP" | "MARGIN"; percent: number } | null;
  additionalCost: number | null;
  material: string | null;
  careInstructions: string | null;
  sizeChartId: string | null;
  variants: Array<Record<string, string>>;
};

export type ItemImportPlan = { items: ItemImportPlannedItem[] };

export type ItemImportValidatedResult = {
  errors: ItemImportError[];
  preview: ItemImportPreviewItem[];
  artikelCount: number;
  variantCount: number;
};

export type ItemImportPreviewResult =
  | { status: "forbidden" }
  | ({ status: "validated" } & ItemImportValidatedResult);

export type ItemImportCreatedSummary = {
  id: string;
  sku: string;
  nameId: string;
  variantCount: number;
  /** True = requested for Jubelio; it waits on Jubelio → Konfirmasi harga. */
  jubelioRequested: boolean;
};

/** One item at a time, so each item can succeed or fail alone. */
export type ItemImportCommitOneResult =
  | { status: "forbidden" }
  | { status: "created"; item: ItemImportCreatedSummary }
  | { status: "failed"; error: ItemImportError };

export type ItemTemplateMasterData = {
  categories: Array<{ code: string | null; name: string }>;
  uoms: Array<{ code: string; nameId: string }>;
  colors: Array<{ name: string; aliases: string[] }>;
  sizeCharts: Array<{ name: string }>;
  items: Array<{ sku: string; nameId: string; type: ItemImportType; uomCode: string }>;
};
