import { hasThousandsDots, roundTo2Decimals } from "@/lib/import/numbers";
import { skuMatchKey } from "@/lib/items/sku-match-key";
import { PAYMENT_TERMS_DAYS_MAX } from "@/lib/purchase-orders/payment-terms";
import { temukanBarisGanda } from "@/lib/purchase-orders/baris-ganda";
import { bulatkanTarifPpn, hitungTotalPo, modeDariBarisSeragam } from "@/lib/purchase-orders/ppn";
import {
  PO_IMPORT_MAX_DOC_NUMBER_LENGTH,
  PO_IMPORT_MAX_GROUP_LENGTH,
  PO_IMPORT_MAX_LINE_NOTES_LENGTH,
  PO_IMPORT_MAX_ROWS,
  PO_IMPORT_MAX_TEXT_LENGTH,
  poImportError,
  type PoImportColumnKey,
  type PoImportError,
  type PoImportPlan,
  type PoImportPlannedLine,
  type PoImportPlannedOrder,
  type PoImportPreviewGroup,
  type PoImportPreviewLine,
  type PoImportRow,
  type PoImportValidatedResult,
} from "./types";

export type PoImportSupplierLookup = {
  id: string;
  code: string;
  name: string;
  paymentTermsDays: number | null;
};

export type PoImportItemLookup = {
  id: string;
  sku: string;
  nameId: string;
  uomId: string;
  uomCode: string;
  uomActive: boolean;
  variantSkuByKey: Map<string, string>;
};

export type PoImportLookups = {
  activeSuppliersByCode: Map<string, PoImportSupplierLookup>;
  inactiveSupplierCodes: Set<string>;
  activeItemsBySku: Map<string, PoImportItemLookup>;
  inactiveItemSkus: Set<string>;
  activeUomsByCode: Map<string, { id: string; code: string }>;
  /** `skuMatchKey` of the No. PO values in this file that already exist (the unique index ignores case and accents). */
  existingDocNumbers: Set<string>;
};

const MAX_QTY = 99_999_999.99;
const MAX_PRICE = 9_999_999_999_999.99;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isNullableNumOrStr(v: unknown): v is string | number | null {
  return v === null || typeof v === "string" || typeof v === "number";
}

function isNullableBoolNumOrStr(v: unknown): v is string | boolean | number | null {
  return v === null || typeof v === "string" || typeof v === "boolean" || typeof v === "number";
}

/** Validates the untrusted payload arriving from the browser at a server action. */
export function parsePoImportPayload(raw: unknown): PoImportRow[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > PO_IMPORT_MAX_ROWS) return null;
  const rows: PoImportRow[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return null;
    const r = entry as Record<string, unknown>;
    if (
      typeof r.row !== "number" ||
      !Number.isInteger(r.row) ||
      r.row < 2 ||
      typeof r.docNumber !== "string" ||
      typeof r.poGroup !== "string" ||
      typeof r.supplierCode !== "string" ||
      typeof r.itemSku !== "string" ||
      typeof r.variantSku !== "string" ||
      !isNullableNumOrStr(r.qty) ||
      !isNullableNumOrStr(r.price) ||
      typeof r.uomCode !== "string" ||
      !isNullableBoolNumOrStr(r.ppnIncluded) ||
      typeof r.etaDate !== "string" ||
      !isNullableNumOrStr(r.paymentTermsDays) ||
      typeof r.paymentDueDate !== "string" ||
      typeof r.notes !== "string" ||
      typeof r.terms !== "string" ||
      typeof r.lineNotes !== "string"
    ) {
      return null;
    }
    rows.push({
      row: r.row,
      docNumber: r.docNumber.trim(),
      poGroup: r.poGroup.trim(),
      supplierCode: r.supplierCode.trim(),
      itemSku: r.itemSku.trim(),
      variantSku: r.variantSku.trim(),
      qty: r.qty,
      price: r.price,
      uomCode: r.uomCode.trim(),
      ppnIncluded: r.ppnIncluded,
      etaDate: r.etaDate.trim(),
      paymentTermsDays: r.paymentTermsDays,
      paymentDueDate: r.paymentDueDate.trim(),
      notes: r.notes.trim(),
      terms: r.terms.trim(),
      lineNotes: r.lineNotes.trim(),
    });
  }
  return rows;
}

type ParsedNumber =
  | { ok: true; value: number; typed: number }
  | { ok: false; code: "REQUIRED" | "INVALID_NUMBER" | "NON_POSITIVE_NUMBER" | "NEGATIVE_NUMBER" };

/**
 * `round` is for money: a unit price worked back from a nota total carries more decimals than
 * `POItem.price` (Decimal(15,2)) holds, so it is rounded. A quantity is never rounded, only refused.
 */
function parseDecimal(
  raw: string | number | null,
  opts: { allowZero: boolean; max: number; round: boolean },
): ParsedNumber {
  if (raw === null) return { ok: false, code: "REQUIRED" };
  let num: number;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, code: "INVALID_NUMBER" };
    num = raw;
  } else {
    const text = raw.trim();
    if (text === "") return { ok: false, code: "REQUIRED" };
    if (!/^-?\d+(?:\.\d+)?$/.test(text)) return { ok: false, code: "INVALID_NUMBER" };
    if (opts.round && hasThousandsDots(text)) return { ok: false, code: "INVALID_NUMBER" };
    num = Number(text);
    if (!Number.isFinite(num)) return { ok: false, code: "INVALID_NUMBER" };
  }
  if (num < 0) return { ok: false, code: opts.allowZero ? "NEGATIVE_NUMBER" : "NON_POSITIVE_NUMBER" };
  if (!opts.allowZero && num === 0) return { ok: false, code: "NON_POSITIVE_NUMBER" };
  if (num > opts.max) return { ok: false, code: "INVALID_NUMBER" };
  // Both columns hold 2 decimal places (Decimal(10,2) and Decimal(15,2)).
  const rounded = roundTo2Decimals(num);
  if (!opts.round && Math.abs(num - rounded) > 1e-9) return { ok: false, code: "INVALID_NUMBER" };
  return { ok: true, value: rounded, typed: num };
}

type ParsedTerms = { ok: true; value: number | undefined } | { ok: false };

function parseOptionalTerms(raw: string | number | null): ParsedTerms {
  if (raw === null) return { ok: true, value: undefined };
  let num: number;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false };
    num = raw;
  } else {
    const text = raw.trim();
    if (text === "") return { ok: true, value: undefined };
    if (!/^-?\d+$/.test(text)) return { ok: false };
    num = Number(text);
  }
  if (!Number.isInteger(num) || num < 0 || num > PAYMENT_TERMS_DAYS_MAX) return { ok: false };
  return { ok: true, value: num };
}

type ParsedDate = { ok: true; value: string | null } | { ok: false };

function parseOptionalYmd(raw: string): ParsedDate {
  const text = raw.trim();
  if (text === "") return { ok: true, value: null };
  const m = DATE_RE.exec(text);
  if (!m) return { ok: false };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return { ok: false };
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { ok: false };
  }
  return { ok: true, value: text };
}

type ParsedBool = { ok: true; value: boolean } | { ok: false };

function parseOptionalPpnIncluded(raw: string | boolean | number | null): ParsedBool {
  if (raw === null) return { ok: true, value: true };
  if (typeof raw === "boolean") return { ok: true, value: raw };
  if (typeof raw === "number") {
    if (raw === 1) return { ok: true, value: true };
    if (raw === 0) return { ok: true, value: false };
    return { ok: false };
  }
  const text = raw.trim().toLowerCase();
  if (text === "") return { ok: true, value: true };
  if (text === "ya" || text === "yes" || text === "true" || text === "1") return { ok: true, value: true };
  if (text === "tidak" || text === "no" || text === "false" || text === "0") return { ok: true, value: false };
  return { ok: false };
}

/**
 * Pure validator shared by preview and commit so both always agree.
 * Enforces strict dataset-only matching for suppliers, items, variants, and UOMs.
 */
export function validatePoImport(
  rows: PoImportRow[],
  lookups: PoImportLookups,
  ppnRatePercent: number,
): PoImportValidatedResult & { plan: PoImportPlan | null } {
  const roundedPpn = bulatkanTarifPpn(ppnRatePercent);
  const empty = { preview: [], poCount: 0, lineCount: 0, ppnRatePercent: roundedPpn, plan: null };
  if (rows.length === 0) return { errors: [poImportError("EMPTY_FILE")], ...empty };
  if (rows.length > PO_IMPORT_MAX_ROWS) {
    return { errors: [poImportError("TOO_MANY_ROWS", { detail: String(PO_IMPORT_MAX_ROWS) })], ...empty };
  }

  const errors: PoImportError[] = [];
  const groups = new Map<string, PoImportRow[]>();
  /** First row that claimed each No. PO — used to reject cross-group duplicates. */
  const docNumberOwners = new Map<string, { row: number; poGroup: string }>();

  for (const r of rows) {
    if (r.poGroup === "") {
      errors.push(poImportError("REQUIRED", { row: r.row, column: "poGroup" }));
      continue;
    }
    if (r.poGroup.length > PO_IMPORT_MAX_GROUP_LENGTH) {
      errors.push(
        poImportError("TOO_LONG", {
          row: r.row,
          column: "poGroup",
          poGroup: r.poGroup.slice(0, PO_IMPORT_MAX_GROUP_LENGTH),
          detail: String(PO_IMPORT_MAX_GROUP_LENGTH),
        }),
      );
      continue;
    }
    const key = r.poGroup.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const preview: PoImportPreviewGroup[] = [];
  const plannedOrders: PoImportPlannedOrder[] = [];
  let totalLineCount = 0;

  for (const groupRows of groups.values()) {
    const first = groupRows[0];
    const poGroup = first.poGroup;
    const groupErrors: PoImportError[] = [];
    const push = (
      code: PoImportError["code"],
      r: PoImportRow | null,
      column: PoImportColumnKey | null = null,
      detail: string | null = null,
    ) => groupErrors.push(poImportError(code, { row: r?.row ?? null, column, poGroup, detail }));

    // 1. Validate PO-level header fields on each row & enforce consistency within the PO group
    const parsedEtaFirst = parseOptionalYmd(first.etaDate);
    const parsedTermsFirst = parseOptionalTerms(first.paymentTermsDays);
    const parsedDueFirst = parseOptionalYmd(first.paymentDueDate);

    for (const r of groupRows) {
      if (r.docNumber.length > PO_IMPORT_MAX_DOC_NUMBER_LENGTH) {
        push("TOO_LONG", r, "docNumber", String(PO_IMPORT_MAX_DOC_NUMBER_LENGTH));
      }
      if (r.supplierCode === "") push("REQUIRED", r, "supplierCode");
      if (r.notes.length > PO_IMPORT_MAX_TEXT_LENGTH) {
        push("TOO_LONG", r, "notes", String(PO_IMPORT_MAX_TEXT_LENGTH));
      }
      if (r.terms.length > PO_IMPORT_MAX_TEXT_LENGTH) {
        push("TOO_LONG", r, "terms", String(PO_IMPORT_MAX_TEXT_LENGTH));
      }
      if (r.lineNotes.length > PO_IMPORT_MAX_LINE_NOTES_LENGTH) {
        push("TOO_LONG", r, "lineNotes", String(PO_IMPORT_MAX_LINE_NOTES_LENGTH));
      }
      if (!parseOptionalYmd(r.etaDate).ok) push("INVALID_DATE", r, "etaDate", r.etaDate);
      if (!parseOptionalTerms(r.paymentTermsDays).ok) {
        push("INVALID_PAYMENT_TERMS", r, "paymentTermsDays", String(r.paymentTermsDays ?? ""));
      }
      if (!parseOptionalYmd(r.paymentDueDate).ok) push("INVALID_DATE", r, "paymentDueDate", r.paymentDueDate);
    }

    // Check PO-level header consistency across rows of the same group
    const headerFields: Array<{ column: PoImportColumnKey; value: (r: PoImportRow) => string }> = [
      { column: "docNumber", value: (r) => r.docNumber },
      { column: "supplierCode", value: (r) => skuMatchKey(r.supplierCode) },
      { column: "etaDate", value: (r) => r.etaDate },
      {
        column: "paymentTermsDays",
        value: (r) => {
          const t = parseOptionalTerms(r.paymentTermsDays);
          return t.ok && t.value !== undefined ? String(t.value) : "";
        },
      },
      { column: "paymentDueDate", value: (r) => r.paymentDueDate },
      { column: "notes", value: (r) => r.notes },
      { column: "terms", value: (r) => r.terms },
    ];
    for (const { column, value } of headerFields) {
      const expected = value(first);
      for (const r of groupRows.slice(1)) {
        if (value(r) !== expected) {
          push("INCONSISTENT_PO_HEADER", r, column, String(first.row));
        }
      }
    }

    const docNumber = first.docNumber;
    if (docNumber !== "" && docNumber.length <= PO_IMPORT_MAX_DOC_NUMBER_LENGTH) {
      const docKey = skuMatchKey(docNumber);
      const owner = docNumberOwners.get(docKey);
      if (owner && owner.poGroup.toLowerCase() !== poGroup.toLowerCase()) {
        push("DUPLICATE_DOC_NUMBER", first, "docNumber", String(owner.row));
      } else if (!owner) {
        docNumberOwners.set(docKey, { row: first.row, poGroup });
      }
      if (lookups.existingDocNumbers.has(docKey)) {
        push("DOC_NUMBER_EXISTS", first, "docNumber", docNumber);
      }
    }

    // 2. Resolve supplier strictly from active+approved dataset
    let supplier: PoImportSupplierLookup | null = null;
    if (first.supplierCode !== "") {
      const supKey = skuMatchKey(first.supplierCode);
      const found = lookups.activeSuppliersByCode.get(supKey);
      if (found) {
        supplier = found;
      } else if (lookups.inactiveSupplierCodes.has(supKey)) {
        push("SUPPLIER_NOT_ACTIVE", first, "supplierCode", first.supplierCode);
      } else {
        push("UNKNOWN_SUPPLIER", first, "supplierCode", first.supplierCode);
      }
    }

    // 3. Validate each line item strictly against items, variants, and UOM datasets
    const previewLines: PoImportPreviewLine[] = [];
    const plannedLines: PoImportPlannedLine[] = [];

    for (const r of groupRows) {
      let item: PoImportItemLookup | null = null;
      if (r.itemSku === "") {
        push("REQUIRED", r, "itemSku");
      } else {
        const itemKey = skuMatchKey(r.itemSku);
        const foundItem = lookups.activeItemsBySku.get(itemKey);
        if (foundItem) {
          item = foundItem;
        } else if (lookups.inactiveItemSkus.has(itemKey)) {
          push("ITEM_INACTIVE", r, "itemSku", r.itemSku);
        } else {
          push("UNKNOWN_ITEM", r, "itemSku", r.itemSku);
        }
      }

      let resolvedVariantSku: string | undefined = undefined;
      if (item) {
        const hasVariants = item.variantSkuByKey.size > 0;
        if (hasVariants) {
          if (r.variantSku === "") {
            push("VARIANT_REQUIRED", r, "variantSku", item.sku);
          } else {
            const matched = item.variantSkuByKey.get(skuMatchKey(r.variantSku));
            if (!matched) {
              push("UNKNOWN_VARIANT", r, "variantSku", r.variantSku);
            } else {
              resolvedVariantSku = matched;
            }
          }
        } else if (r.variantSku !== "") {
          push("VARIANT_NOT_ALLOWED", r, "variantSku", item.sku);
        }
      }

      let resolvedUom: { id: string; code: string } | null = null;
      if (r.uomCode !== "") {
        const matchedUom = lookups.activeUomsByCode.get(skuMatchKey(r.uomCode));
        if (!matchedUom) {
          push("UNKNOWN_UOM", r, "uomCode", r.uomCode);
        } else {
          resolvedUom = matchedUom;
        }
      } else if (item) {
        if (item.uomActive) {
          resolvedUom = { id: item.uomId, code: item.uomCode };
        } else {
          push("UNKNOWN_UOM", r, "uomCode", item.uomCode);
        }
      }

      const parsedQty = parseDecimal(r.qty, { allowZero: false, max: MAX_QTY, round: false });
      if (!parsedQty.ok) push(parsedQty.code, r, "qty");

      const parsedPrice = parseDecimal(r.price, { allowZero: true, max: MAX_PRICE, round: true });
      if (!parsedPrice.ok) push(parsedPrice.code, r, "price");

      const parsedPpn = parseOptionalPpnIncluded(r.ppnIncluded);
      if (!parsedPpn.ok) push("INVALID_BOOLEAN", r, "ppnIncluded", String(r.ppnIncluded ?? ""));

      if (item && parsedQty.ok && parsedPrice.ok && parsedPpn.ok) {
        previewLines.push({
          row: r.row,
          itemSku: item.sku,
          itemName: item.nameId,
          variantSku: resolvedVariantSku ?? null,
          qty: parsedQty.value,
          price: parsedPrice.value,
          typedPrice: Math.abs(parsedPrice.typed - parsedPrice.value) > 1e-9 ? parsedPrice.typed : null,
          uomCode: resolvedUom?.code ?? r.uomCode,
          ppnIncluded: parsedPpn.value,
          lineTotal: Math.round(parsedQty.value * parsedPrice.value * 100) / 100,
        });
      }

      if (
        item &&
        resolvedUom &&
        parsedQty.ok &&
        parsedPrice.ok &&
        parsedPpn.ok &&
        r.lineNotes.length <= PO_IMPORT_MAX_LINE_NOTES_LENGTH
      ) {
        plannedLines.push({
          itemId: item.id,
          variantSku: resolvedVariantSku,
          qty: parsedQty.value,
          price: parsedPrice.value,
          ppnIncluded: parsedPpn.value,
          uomId: resolvedUom.id,
          notes: r.lineNotes || undefined,
        });
      }
    }

    const ppnModeGroup =
      plannedLines.length > 0 ? modeDariBarisSeragam(plannedLines) : modeDariBarisSeragam(previewLines);
    if (plannedLines.length > 0 && ppnModeGroup == null) {
      push("PPN_CAMPUR", first, "ppnIncluded");
    }
    const ganda = temukanBarisGanda(
      plannedLines.map((l, idx) => ({
        itemId: l.itemId,
        variantSku: l.variantSku,
        price: l.price,
        baris: idx + 1,
      })),
    );
    if (ganda.hargaSama.length > 0) {
      push(
        "SKU_GANDA_HARGA_SAMA",
        first,
        "itemSku",
        ganda.hargaSama.map((p) => `baris ${p.barisA}+${p.barisB}`).join(", "),
      );
    }

    const totals = hitungTotalPo(
      previewLines.map((l) => ({ qty: l.qty, price: l.price, ppnIncluded: l.ppnIncluded })),
      roundedPpn,
      { ppnMode: ppnModeGroup },
    );

    const effectiveTerms =
      parsedTermsFirst.ok && parsedTermsFirst.value !== undefined
        ? parsedTermsFirst.value
        : supplier?.paymentTermsDays ?? null;

    preview.push({
      docNumber,
      poGroup,
      supplierCode: supplier?.code ?? first.supplierCode,
      supplierName: supplier?.name ?? null,
      etaDate: parsedEtaFirst.ok ? parsedEtaFirst.value : null,
      paymentTermsDays: effectiveTerms,
      paymentDueDate: effectiveTerms == null && parsedDueFirst.ok ? parsedDueFirst.value : null,
      rows: groupRows.map((r) => r.row),
      lines: previewLines,
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      grandTotal: totals.grandTotal,
      hasErrors: groupErrors.length > 0,
    });
    totalLineCount += groupRows.length;

    if (groupErrors.length > 0) {
      errors.push(...groupErrors);
      continue;
    }

    if (supplier && parsedEtaFirst.ok && parsedTermsFirst.ok && parsedDueFirst.ok && ppnModeGroup) {
      plannedOrders.push({
        docNumber,
        poGroup,
        supplierId: supplier.id,
        supplierName: supplier.name,
        etaDate: parsedEtaFirst.value,
        paymentTermsDays: parsedTermsFirst.value,
        paymentDueDate: parsedDueFirst.value,
        notes: first.notes || undefined,
        terms: first.terms || undefined,
        ppnMode: ppnModeGroup,
        items: plannedLines,
      });
    }
  }

  return {
    errors,
    preview,
    poCount: preview.length,
    lineCount: totalLineCount,
    ppnRatePercent: roundedPpn,
    plan: errors.length === 0 ? { orders: plannedOrders } : null,
  };
}
