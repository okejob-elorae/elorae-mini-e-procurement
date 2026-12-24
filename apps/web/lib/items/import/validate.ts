import { unknownVariantColors, validateAndNormalizeVariants } from "@/lib/items/normalize-variants";
import { skuMatchKey } from "@/lib/items/sku-match-key";
import { BATAS_INFO_PRODUK } from "@/lib/items/info-produk";
import { MAKS_KG_PER_ROLL } from "@/lib/items/kg-per-roll";
import { MARGIN_MAKS, MARKUP_MAKS } from "@/lib/items/rekomendasi-harga";
import { satuanKg } from "@/lib/purchase-orders/rincian-warna";
import { hasThousandsDots, roundTo2Decimals } from "@/lib/import/numbers";
import type { ColorIndex } from "@elorae/db/variant-axes";
import {
  ITEM_IMPORT_AMOUNT_KEYS,
  ITEM_IMPORT_COLUMNS,
  ITEM_IMPORT_MAX_LENGTH,
  ITEM_IMPORT_MAX_ROWS,
  ITEM_IMPORT_TEXT_KEYS,
  ITEM_IMPORT_TYPE_LABEL,
  importError,
  type ItemImportAmountKey,
  type ItemImportColumnKey,
  type ItemImportError,
  type ItemImportPlan,
  type ItemImportPlannedItem,
  type ItemImportPreviewItem,
  type ItemImportPreviewVariant,
  type ItemImportRow,
  type ItemImportTextKey,
  type ItemImportType,
  type ItemImportValidatedResult,
} from "./types";

export type ItemImportLookups = {
  uoms: Array<{ id: string; code: string }>;
  categories: Array<{ id: string; code: string | null; name: string }>;
  sizeCharts: Array<{ id: string; name: string }>;
  /** Colour master by name and alias; a finished good's Warna must resolve here, as in the item form. */
  colors: ColorIndex;
  /** `skuMatchKey` of each Pantone code this file names and the master holds, to its stored spelling. */
  pantoneByKey: Map<string, string>;
  /* All three hold `skuMatchKey` values: `Item.sku`'s unique index folds case and accents, and variant SKUs and barcodes are compared by the same rule. */
  existingItemSkus: Set<string>;
  existingVariantSkus: Set<string>;
  existingBarcodes: Set<string>;
  /** `itemNameKey` of every item to one SKU carrying that name, for the same-name warning. */
  existingSkuByName: Map<string, string>;
};

const norm = (s: string): string => skuMatchKey(s);

/** Same name whatever the case, accents or spacing. */
export function itemNameKey(name: string): string {
  return skuMatchKey(name).replace(/\s+/g, " ");
}

/** The master stores `17-4017`; swatches print `17-4017 TCX`. */
export function pantoneKey(text: string): string {
  return norm(text.replace(/\s*TCX\s*$/i, ""));
}

const TYPE_BY_SPELLING = new Map<string, ItemImportType>([
  ...(["kain", "fabric", "kain / fabric"] as const).map((s) => [s, "FABRIC"] as const),
  ...(["aksesoris", "aksesori", "accessories", "accessory"] as const).map((s) => [s, "ACCESSORIES"] as const),
  ...(["barang jadi", "finished good", "finished goods", "finished_good"] as const).map((s) => [s, "FINISHED_GOOD"] as const),
]);

/** Largest value each column's DECIMAL, or the item form's own rule, accepts. */
const AMOUNT_MAX: Record<ItemImportAmountKey, number> = {
  hargaJual: 999_999_999_999,
  titikPesanUlang: 99_999_999.99,
  batasLebihTerima: 99_999_999.99,
  toleransiPersen: 100,
  kgPerRoll: MAKS_KG_PER_ROLL,
  markup: MARKUP_MAKS,
  margin: MARGIN_MAKS,
  biayaTambahan: 9_999_999_999_999.99,
};

type ParsedAmount =
  | { ok: true; value: number | null }
  | { ok: false; code: "INVALID_NUMBER" | "NEGATIVE_NUMBER" | "OUT_OF_RANGE"; detail: string | null };

/** Blank is null; more than 2 decimals is rounded to 2, like Harga Satuan on the PO import. */
function parseAmount(raw: string | number | null, key: ItemImportAmountKey): ParsedAmount {
  if (raw === null) return { ok: true, value: null };
  let num: number;
  if (typeof raw === "number") {
    num = raw;
  } else {
    const text = raw.trim();
    if (text === "") return { ok: true, value: null };
    if (!/^-?\d+(?:\.\d+)?$/.test(text) || hasThousandsDots(text)) return { ok: false, code: "INVALID_NUMBER", detail: null };
    num = Number(text);
  }
  if (!Number.isFinite(num)) return { ok: false, code: "INVALID_NUMBER", detail: null };
  if (num < 0) return { ok: false, code: "NEGATIVE_NUMBER", detail: null };
  const value = roundTo2Decimals(num);
  const max = AMOUNT_MAX[key];
  if (value > max || (key === "kgPerRoll" && value === 0)) {
    return { ok: false, code: "OUT_OF_RANGE", detail: `${key === "kgPerRoll" ? "0,01" : "0"} – ${max.toLocaleString("id-ID")}` };
  }
  return { ok: true, value };
}

/** Name or code against a master list: one match, none, or a name two rows share. */
function findByName<T extends { name: string }>(rows: T[], text: string): T | "UNKNOWN" | "AMBIGUOUS" {
  const found = rows.filter((r) => norm(r.name) === norm(text));
  if (found.length === 0) return "UNKNOWN";
  return found.length === 1 ? found[0] : "AMBIGUOUS";
}

const VARIANT_COLUMNS = new Set<ItemImportColumnKey>(["artikel", "warna", "ukuran", "skuVarian", "barcode"]);
/** Columns compared by lookup, where a difference in case or accents is not a difference. */
const REFERENCE_COLUMNS = new Set<ItemImportColumnKey>(["jenis", "kategori", "satuan", "pantone", "tabelUkuran"]);

function isAmountKey(key: ItemImportColumnKey): key is ItemImportAmountKey {
  return (ITEM_IMPORT_AMOUNT_KEYS as ItemImportColumnKey[]).includes(key);
}

function isFilled(r: ItemImportRow, key: ItemImportColumnKey): boolean {
  const v = r[key];
  return v !== null && String(v).trim() !== "";
}

/** One comparable text per item-level cell, for the "same on every row of an artikel" rule. */
function comparable(r: ItemImportRow, key: ItemImportColumnKey): string {
  if (isAmountKey(key)) {
    const p = parseAmount(r[key], key);
    return p.ok ? String(p.value) : "invalid";
  }
  return REFERENCE_COLUMNS.has(key) ? norm(r[key]) : r[key];
}

/** Text caps the shared `ITEM_IMPORT_MAX_LENGTH` does not cover. */
export function textLimit(key: ItemImportTextKey): number {
  if (key === "bahan") return Math.min(BATAS_INFO_PRODUK.material, ITEM_IMPORT_MAX_LENGTH);
  return key === "caraRawat" ? BATAS_INFO_PRODUK.careInstructions : ITEM_IMPORT_MAX_LENGTH;
}

/** Text columns whose value is stored; the rest only name a master row, and fail as unknown. */
const LENGTH_CHECKED: ItemImportTextKey[] = ["artikel", "nama", "namaEn", "deskripsi", "skuVarian", "barcode", "warna", "ukuran", "bahan", "caraRawat"];

const isVariantRow = (r: ItemImportRow): boolean => r.warna !== "" || r.ukuran !== "" || r.skuVarian !== "";

/**
 * Pure: used by the preview AND the commit, so the two can never disagree. Groups rows by the
 * normalised artikel (the unique index is case-insensitive, so `KMJ-01` and `kmj-01 ` are one
 * item), validates every row and group, and returns a plan only when the file has no errors.
 */
export function validateItemImport(
  rows: ItemImportRow[],
  lookups: ItemImportLookups,
): ItemImportValidatedResult & { plan: ItemImportPlan | null } {
  const empty = { preview: [], artikelCount: 0, variantCount: 0, plan: null };
  if (rows.length === 0) return { errors: [importError("EMPTY_FILE")], ...empty };
  if (rows.length > ITEM_IMPORT_MAX_ROWS) {
    return { errors: [importError("TOO_MANY_ROWS", { detail: String(ITEM_IMPORT_MAX_ROWS) })], ...empty };
  }

  const errors: ItemImportError[] = [];
  const groups = new Map<string, ItemImportRow[]>();
  for (const r of rows) {
    if (r.artikel === "") {
      errors.push(importError("REQUIRED", { row: r.row, column: "artikel" }));
      continue;
    }
    const key = norm(r.artikel);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const artikelKeys = new Set(groups.keys());
  const fileVariantSkus = new Map<string, number>();
  const fileBarcodes = new Map<string, number>();
  const fileSkuByName = new Map<string, string>();
  const preview: ItemImportPreviewItem[] = [];
  const planned: ItemImportPlannedItem[] = [];
  let variantCount = 0;

  for (const groupRows of groups.values()) {
    const first = groupRows[0];
    const artikel = first.artikel.trim();
    const groupErrors: ItemImportError[] = [];
    const push = (
      code: ItemImportError["code"],
      r: ItemImportRow | null,
      column: ItemImportColumnKey | null = null,
      detail: string | null = null,
    ) => groupErrors.push(importError(code, { row: r?.row ?? null, column, artikel, detail }));

    for (const r of groupRows) {
      if (r.nama === "") push("REQUIRED", r, "nama");
      if (r.jenis === "") push("REQUIRED", r, "jenis");
      if (r.satuan === "") push("REQUIRED", r, "satuan");
      for (const column of LENGTH_CHECKED) {
        const limit = textLimit(column);
        if (r[column].length > limit) push("TOO_LONG", r, column, String(limit));
      }
      for (const column of ITEM_IMPORT_AMOUNT_KEYS) {
        const amount = parseAmount(r[column], column);
        if (!amount.ok) push(amount.code, r, column, amount.detail);
      }
    }

    for (const { key } of ITEM_IMPORT_COLUMNS) {
      if (VARIANT_COLUMNS.has(key)) continue;
      for (const r of groupRows.slice(1)) {
        if (comparable(r, key) !== comparable(first, key)) push("INCONSISTENT_ARTIKEL", r, key, String(first.row));
      }
    }

    const type = TYPE_BY_SPELLING.get(norm(first.jenis)) ?? null;
    if (first.jenis !== "" && type === null) push("UNKNOWN_TYPE", first, "jenis", first.jenis);
    if (type !== null) {
      const wrongScope = type === "FINISHED_GOOD" ? "MATERIAL" : "FINISHED";
      for (const { key, scope } of ITEM_IMPORT_COLUMNS) {
        if (scope === wrongScope && isFilled(first, key)) {
          push("COLUMN_NOT_FOR_TYPE", first, key, ITEM_IMPORT_TYPE_LABEL[type]);
        }
      }
    }
    const amount = (key: ItemImportAmountKey): number | null => {
      const p = parseAmount(first[key], key);
      return p.ok ? p.value : null;
    };

    const uom = first.satuan === "" ? undefined : lookups.uoms.find((u) => norm(u.code) === norm(first.satuan));
    if (first.satuan !== "" && !uom) push("UNKNOWN_UOM", first, "satuan", first.satuan);
    if (uom && type !== null && type !== "FINISHED_GOOD" && isFilled(first, "kgPerRoll") && !satuanKg(uom.code)) {
      push("KG_PER_ROLL_NEEDS_KG", first, "kgPerRoll", uom.code);
    }
    if (isFilled(first, "markup") && isFilled(first, "margin")) push("MARKUP_AND_MARGIN", first, "margin");

    let categoryId: string | null = null;
    let categoryCode: string | null = null;
    let categoryName: string | null = null;
    if (first.kategori !== "") {
      const byCode = lookups.categories.find((c) => c.code !== null && norm(c.code) === norm(first.kategori));
      const category = byCode ?? findByName(lookups.categories, first.kategori);
      if (category === "AMBIGUOUS") push("AMBIGUOUS_CATEGORY", first, "kategori");
      else if (category === "UNKNOWN") push("UNKNOWN_CATEGORY", first, "kategori", first.kategori);
      else {
        categoryId = category.id;
        categoryCode = category.code;
        categoryName = category.name;
      }
    }

    let sizeChartId: string | null = null;
    if (first.tabelUkuran !== "") {
      const chart = findByName(lookups.sizeCharts, first.tabelUkuran);
      if (chart === "AMBIGUOUS") push("AMBIGUOUS_SIZE_CHART", first, "tabelUkuran");
      else if (chart === "UNKNOWN") push("UNKNOWN_SIZE_CHART", first, "tabelUkuran", first.tabelUkuran);
      else sizeChartId = chart.id;
    }

    const pantoneTcx = first.pantone === "" ? null : lookups.pantoneByKey.get(pantoneKey(first.pantone)) ?? null;
    if (first.pantone !== "" && pantoneTcx === null) push("UNKNOWN_PANTONE", first, "pantone", first.pantone);

    if (lookups.existingItemSkus.has(norm(artikel))) push("ARTIKEL_EXISTS", first, "artikel");
    if (lookups.existingVariantSkus.has(norm(artikel))) push("SKU_NAMESPACE_TAKEN", first, "artikel", artikel);

    const variantRows = groupRows.filter(isVariantRow);
    const variantlessRows = groupRows.filter((r) => !isVariantRow(r));
    if (variantRows.length > 0) {
      for (const r of variantlessRows) push("MIXED_VARIANTLESS", r);
    } else {
      for (const r of variantlessRows.slice(1)) push("MIXED_VARIANTLESS", r);
      for (const r of variantlessRows) if (r.barcode !== "") push("VARIANTLESS_BARCODE", r, "barcode");
    }

    /**
     * The item form rebuilds an item's variants as the full Warna x Ukuran product of its value
     * sets and drops any variant outside it, so the import only creates shapes that form can load
     * and save back unchanged: every variant row names an attribute, each attribute is filled on
     * all rows or none, and no pair repeats. A sparse grid (not every Warna x Ukuran combination
     * present) is valid — the form keeps gaps via its own per-combination Include checkbox.
     */
    for (const r of variantRows) {
      if (r.warna === "" && r.ukuran === "") push("VARIANT_NEEDS_ATTRIBUTE", r, "warna");
    }
    const attributed = variantRows.filter((r) => r.warna !== "" || r.ukuran !== "");
    const pattern = attributed[0];
    for (const r of attributed.slice(1)) {
      if ((r.warna !== "") !== (pattern.warna !== "")) {
        push("INCONSISTENT_ATTRIBUTES", r, "warna", String(pattern.row));
      }
      if ((r.ukuran !== "") !== (pattern.ukuran !== "")) {
        push("INCONSISTENT_ATTRIBUTES", r, "ukuran", String(pattern.row));
      }
    }

    const seenPairs = new Set<string>();
    const duplicatePairRows = new Set<number>();
    for (const r of attributed) {
      const pair = `${norm(r.warna)}|${norm(r.ukuran)}`;
      if (seenPairs.has(pair)) {
        push("DUPLICATE_VARIANT", r);
        duplicatePairRows.add(r.row);
      }
      seenPairs.add(pair);
    }

    /**
     * Normalised one record at a time so every refusal lands on its own row with a SKU as its
     * detail. A row repeating an earlier pair is skipped: it is already refused, and its SKU would
     * only report the same problem twice. The file-wide map below also holds this artikel's own
     * earlier SKUs, so two rows of one artikel typing the same SKU are caught on the later row.
     */
    const normalized: Array<Record<string, string>> = [];
    const previewVariants: ItemImportPreviewVariant[] = variantRows.map((r) => {
      let finalSku: string | null = null;
      if (!duplicatePairRows.has(r.row)) {
        const record = {
          ...(r.warna !== "" ? { Warna: r.warna } : {}),
          ...(r.ukuran !== "" ? { Ukuran: r.ukuran } : {}),
          sku: r.skuVarian,
          ...(r.barcode !== "" ? { barcode: r.barcode } : {}),
        };
        const variant = validateAndNormalizeVariants(artikel, [record], { categoryCode, generateFrom: "parent" })[0];
        normalized.push(variant);
        if (type === "FINISHED_GOOD" && unknownVariantColors([variant], lookups.colors).length > 0) {
          push("UNKNOWN_COLOR", r, "warna", r.warna);
        }
        finalSku = variant.sku;
        const key = norm(finalSku);
        if (finalSku.length > ITEM_IMPORT_MAX_LENGTH) push("TOO_LONG", r, "skuVarian", String(ITEM_IMPORT_MAX_LENGTH));
        if (lookups.existingVariantSkus.has(key)) push("VARIANT_SKU_TAKEN", r, "skuVarian", finalSku);
        if (lookups.existingItemSkus.has(key)) push("SKU_NAMESPACE_TAKEN", r, "skuVarian", finalSku);
        if (fileVariantSkus.has(key) || (artikelKeys.has(key) && key !== norm(artikel))) {
          push("DUPLICATE_IN_FILE", r, "skuVarian", finalSku);
        }
        fileVariantSkus.set(key, r.row);
      }
      if (r.barcode !== "") {
        const key = norm(r.barcode);
        if (lookups.existingBarcodes.has(key)) push("BARCODE_TAKEN", r, "barcode", r.barcode);
        if (fileBarcodes.has(key)) push("DUPLICATE_IN_FILE", r, "barcode", r.barcode);
        fileBarcodes.set(key, r.row);
      }
      return {
        row: r.row,
        warna: r.warna,
        ukuran: r.ukuran,
        barcode: r.barcode === "" ? null : r.barcode,
        typedSku: r.skuVarian === "" ? null : r.skuVarian,
        finalSku,
      };
    });

    const nameKey = itemNameKey(first.nama);
    const similarSku = nameKey === "" ? null : lookups.existingSkuByName.get(nameKey) ?? fileSkuByName.get(nameKey) ?? null;
    if (nameKey !== "" && !fileSkuByName.has(nameKey)) fileSkuByName.set(nameKey, artikel);
    const sellingPrice = amount("hargaJual");

    variantCount += variantRows.length;
    errors.push(...groupErrors);
    preview.push({
      artikel,
      nameId: first.nama,
      type,
      uomCode: uom?.code ?? first.satuan,
      categoryName,
      sellingPrice,
      similarSku,
      rows: groupRows.map((r) => r.row),
      variantless: variantRows.length === 0,
      variants: previewVariants,
      hasErrors: groupErrors.length > 0,
    });

    if (groupErrors.length === 0 && uom && type !== null) {
      const markup = amount("markup");
      const margin = amount("margin");
      planned.push({
        sku: artikel,
        nameId: first.nama,
        nameEn: first.namaEn === "" ? first.nama : first.namaEn,
        type,
        uomId: uom.id,
        categoryId,
        sellingPrice,
        description: first.deskripsi || null,
        reorderPoint: amount("titikPesanUlang") ?? 0,
        overReceiveThreshold: amount("batasLebihTerima") ?? 0,
        overReceiveTolerancePercent: amount("toleransiPersen"),
        pantoneTcx,
        kgPerRoll: amount("kgPerRoll"),
        priceRule:
          markup !== null ? { basis: "MARKUP", percent: markup } : margin !== null ? { basis: "MARGIN", percent: margin } : null,
        additionalCost: amount("biayaTambahan"),
        material: first.bahan || null,
        careInstructions: first.caraRawat || null,
        sizeChartId,
        variants: normalized,
      });
    }
  }

  errors.sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
  return {
    errors,
    preview,
    artikelCount: groups.size,
    variantCount,
    plan: errors.length === 0 ? { items: planned } : null,
  };
}

/* Every `"use server"` export is independently callable, so the rows a client sends are re-shaped here, never trusted. */
export function parseItemImportPayload(raw: unknown): ItemImportRow[] | null {
  if (!Array.isArray(raw) || raw.length > ITEM_IMPORT_MAX_ROWS) return null;
  const out: ItemImportRow[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    if (typeof e.row !== "number" || !Number.isInteger(e.row) || e.row < 1) return null;
    const row: Record<string, string | number | null> = { row: e.row };
    for (const key of ITEM_IMPORT_TEXT_KEYS) {
      const v = e[key];
      if (v === undefined || v === null) row[key] = "";
      else if (typeof v === "string") row[key] = v.trim();
      else if (typeof v === "number" && Number.isFinite(v)) row[key] = String(v);
      else return null;
    }
    for (const key of ITEM_IMPORT_AMOUNT_KEYS) {
      const v = e[key];
      if (v === undefined || v === null) row[key] = null;
      else if (typeof v === "string" || typeof v === "number") row[key] = v;
      else return null;
    }
    out.push(row as ItemImportRow);
  }
  return out;
}
