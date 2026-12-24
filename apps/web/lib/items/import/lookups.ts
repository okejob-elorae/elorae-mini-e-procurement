import { prisma } from "@elorae/db";
import { parseItemVariants } from "@/lib/items/variants";
import { skuMatchKey } from "@/lib/items/sku-match-key";
import { loadColorIndex } from "@/lib/items/variant-colors";
import { itemNameKey, pantoneKey, type ItemImportLookups } from "./validate";
import type { ItemImportRow, ItemTemplateMasterData } from "./types";

/**
 * One read of everything the validator compares against. Every item's variants JSON is flattened
 * in memory — variant SKUs and barcodes live inside that JSON and cannot be looked up in SQL. Only
 * the Pantone codes the rows name are read, because that master holds thousands.
 */
export async function loadItemImportLookups(rows: readonly ItemImportRow[]): Promise<ItemImportLookups> {
  const pantoneCodes = [...new Set(rows.map((r) => pantoneKey(r.pantone)).filter((c) => c !== ""))];
  const [uoms, categories, sizeCharts, colors, pantones, items] = await Promise.all([
    prisma.uOM.findMany({ where: { isActive: true }, select: { id: true, code: true } }),
    prisma.itemCategory.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true } }),
    prisma.sizeChart.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
    loadColorIndex(),
    pantoneCodes.length === 0
      ? Promise.resolve([] as Array<{ tcx: string }>)
      : prisma.pantoneColor.findMany({ where: { tcx: { in: pantoneCodes } }, select: { tcx: true } }),
    prisma.item.findMany({ select: { sku: true, nameId: true, variants: true }, orderBy: { sku: "asc" } }),
  ]);
  const existingItemSkus = new Set<string>();
  const existingVariantSkus = new Set<string>();
  const existingBarcodes = new Set<string>();
  const existingSkuByName = new Map<string, string>();
  for (const item of items) {
    existingItemSkus.add(skuMatchKey(item.sku));
    const nameKey = itemNameKey(item.nameId);
    if (nameKey !== "" && !existingSkuByName.has(nameKey)) existingSkuByName.set(nameKey, item.sku);
    for (const v of parseItemVariants(item.variants)) {
      const sku = v.sku ?? "";
      if (sku.trim() !== "") existingVariantSkus.add(skuMatchKey(sku));
      const barcode = v.barcode ?? "";
      if (barcode.trim() !== "") existingBarcodes.add(skuMatchKey(barcode));
    }
  }
  return {
    uoms,
    categories,
    sizeCharts,
    colors,
    pantoneByKey: new Map(pantones.map((p) => [pantoneKey(p.tcx), p.tcx])),
    existingItemSkus,
    existingVariantSkus,
    existingBarcodes,
    existingSkuByName,
  };
}

/** Live master data for the template's dropdowns and reference sheets: the rows the validator accepts. */
export async function loadItemTemplateMasterData(): Promise<ItemTemplateMasterData> {
  const [categories, uoms, colors, sizeCharts, items] = await Promise.all([
    prisma.itemCategory.findMany({ where: { isActive: true }, select: { code: true, name: true }, orderBy: { name: "asc" } }),
    prisma.uOM.findMany({ where: { isActive: true }, select: { code: true, nameId: true }, orderBy: { code: "asc" } }),
    prisma.variantColor.findMany({
      where: { isActive: true },
      select: { name: true, aliases: { select: { label: true }, orderBy: { label: "asc" } } },
      orderBy: { name: "asc" },
    }),
    prisma.sizeChart.findMany({ where: { isActive: true }, select: { name: true }, orderBy: { name: "asc" } }),
    prisma.item.findMany({
      select: { sku: true, nameId: true, type: true, uom: { select: { code: true } } },
      orderBy: { sku: "asc" },
    }),
  ]);
  return {
    categories,
    uoms,
    colors: colors.map((c) => ({ name: c.name, aliases: c.aliases.map((a) => a.label) })),
    sizeCharts,
    items: items.map((i) => ({ sku: i.sku, nameId: i.nameId, type: i.type, uomCode: i.uom.code })),
  };
}
