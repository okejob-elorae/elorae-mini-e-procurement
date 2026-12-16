import { parseItemVariants } from "@/lib/items/variants";

export interface PoLineSearchItem {
  id: string;
  sku: string;
  nameId: string;
  nameEn: string;
  /** Stored shape: an array, or JSON text on old and offline items. */
  variants?: unknown;
}

export interface PoLineSearchRow {
  id: string;
  itemId: string;
  variantSku?: string;
  notes?: string;
}

export interface FilteredPoLine<T extends PoLineSearchRow> {
  line: T;
  index: number;
}

/**
 * Filter PO line items for display on long orders without mutating the source
 * array or altering document totals. Matches multi-word queries across item
 * SKU, Indonesian/English item names, selected variant SKU & attributes, and
 * line notes.
 */
export function filterPoLineItems<T extends PoLineSearchRow>(
  lines: readonly T[],
  itemsById: ReadonlyMap<string, PoLineSearchItem>,
  query: string
): FilteredPoLine<T>[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return lines.map((line, index) => ({ line, index }));
  }

  const tokens = trimmed.split(/\s+/);
  const result: FilteredPoLine<T>[] = [];

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const item = line.itemId ? itemsById.get(line.itemId) : undefined;
    const parts: string[] = [];

    if (item) {
      parts.push(item.sku, item.nameId, item.nameEn);
      if (line.variantSku) {
        const needle = line.variantSku.trim().toLowerCase();
        const matchedVariant = parseItemVariants(item.variants).find(
          (v) => typeof v.sku === "string" && v.sku.trim().toLowerCase() === needle
        );
        if (matchedVariant) {
          for (const val of Object.values(matchedVariant)) {
            if (typeof val === "string" && val.trim()) parts.push(val);
          }
        }
      }
    }

    if (line.variantSku) parts.push(line.variantSku);
    if (line.notes) parts.push(line.notes);

    const haystack = parts.join(" ").toLowerCase();
    if (tokens.every((token) => haystack.includes(token))) {
      result.push({ line, index });
    }
  }

  return result;
}
