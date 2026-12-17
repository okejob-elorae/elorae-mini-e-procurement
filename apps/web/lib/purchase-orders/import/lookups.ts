import { prisma } from "@elorae/db";
import { parseItemVariants } from "@/lib/items/variants";
import { skuMatchKey } from "@/lib/items/sku-match-key";
import type { PoImportPlannedOrder, PoTemplateMasterData } from "./types";
import type { PoImportLookups } from "./validate";

function formatVariantAttributes(variant: Record<string, string | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(variant)) {
    if (k === "sku" || k === "barcode") continue;
    const trimmed = (v ?? "").trim();
    if (trimmed) parts.push(`${k}: ${trimmed}`);
  }
  return parts.join(", ");
}

/**
 * Loads live, active master data for generating the PO Excel template with dropdowns.
 * Only active & approved suppliers, active items (and their defined variants), and active UOMs
 * are included — matching the exact dataset enforced by `validatePoImport`.
 */
export async function loadPoTemplateMasterData(): Promise<PoTemplateMasterData> {
  const [suppliers, items, uoms] = await Promise.all([
    prisma.supplier.findMany({
      where: { isActive: true, status: "ACTIVE" },
      select: { code: true, name: true, paymentTermsDays: true },
      orderBy: { code: "asc" },
    }),
    prisma.item.findMany({
      where: { isActive: true },
      select: {
        sku: true,
        nameId: true,
        variants: true,
        uom: { select: { code: true } },
      },
      orderBy: { sku: "asc" },
    }),
    prisma.uOM.findMany({
      where: { isActive: true },
      select: { code: true, nameId: true },
      orderBy: { code: "asc" },
    }),
  ]);

  const templateItems: PoTemplateMasterData["items"] = [];
  const templateVariants: PoTemplateMasterData["variants"] = [];

  for (const item of items) {
    const parsedVariants = parseItemVariants(item.variants);
    const validVariants = parsedVariants.filter((v) => (v.sku ?? "").trim() !== "");
    templateItems.push({
      sku: item.sku,
      nameId: item.nameId,
      uomCode: item.uom.code,
      hasVariants: validVariants.length > 0,
    });
    for (const v of validVariants) {
      templateVariants.push({
        variantSku: (v.sku ?? "").trim(),
        itemSku: item.sku,
        itemName: item.nameId,
        attributes: formatVariantAttributes(v),
      });
    }
  }

  return {
    suppliers,
    items: templateItems,
    variants: templateVariants,
    uoms,
  };
}

/**
 * Loads the authoritative database dataset for strict PO import validation.
 * Every referencing column (supplier, item, variant, UOM) must exist here; nothing is ever
 * created on-the-fly during import.
 *
 * `docNumberCandidates` are the No. PO values from the uploaded file; only those are
 * checked against existing `PurchaseOrder.docNumber` rows.
 */
export async function loadPoImportLookups(docNumberCandidates: string[] = []): Promise<PoImportLookups> {
  const uniqueDocNumbers = [...new Set(docNumberCandidates.map((d) => d.trim()).filter((d) => d !== ""))];
  const [suppliers, items, uoms, existingDocRows] = await Promise.all([
    prisma.supplier.findMany({
      select: {
        id: true,
        code: true,
        name: true,
        isActive: true,
        status: true,
        paymentTermsDays: true,
      },
    }),
    prisma.item.findMany({
      select: {
        id: true,
        sku: true,
        nameId: true,
        isActive: true,
        uomId: true,
        variants: true,
        uom: { select: { code: true, isActive: true } },
      },
    }),
    prisma.uOM.findMany({
      where: { isActive: true },
      select: { id: true, code: true },
    }),
    uniqueDocNumbers.length === 0
      ? Promise.resolve([] as Array<{ docNumber: string }>)
      : prisma.purchaseOrder.findMany({
          where: { docNumber: { in: uniqueDocNumbers } },
          select: { docNumber: true },
        }),
  ]);

  const activeSuppliersByCode = new Map<string, { id: string; code: string; name: string; paymentTermsDays: number | null }>();
  const inactiveSupplierCodes = new Set<string>();
  for (const s of suppliers) {
    const key = skuMatchKey(s.code);
    if (s.isActive && s.status === "ACTIVE") {
      activeSuppliersByCode.set(key, {
        id: s.id,
        code: s.code,
        name: s.name,
        paymentTermsDays: s.paymentTermsDays,
      });
    } else {
      inactiveSupplierCodes.add(key);
    }
  }

  const activeItemsBySku = new Map<
    string,
    {
      id: string;
      sku: string;
      nameId: string;
      uomId: string;
      uomCode: string;
      uomActive: boolean;
      variantSkuByKey: Map<string, string>;
    }
  >();
  const inactiveItemSkus = new Set<string>();
  for (const item of items) {
    const key = skuMatchKey(item.sku);
    if (!item.isActive) {
      inactiveItemSkus.add(key);
      continue;
    }
    const variantSkuByKey = new Map<string, string>();
    for (const v of parseItemVariants(item.variants)) {
      const sku = (v.sku ?? "").trim();
      if (sku !== "") {
        variantSkuByKey.set(skuMatchKey(sku), sku);
      }
    }
    activeItemsBySku.set(key, {
      id: item.id,
      sku: item.sku,
      nameId: item.nameId,
      uomId: item.uomId,
      uomCode: item.uom.code,
      uomActive: item.uom.isActive,
      variantSkuByKey,
    });
  }

  const activeUomsByCode = new Map<string, { id: string; code: string }>();
  for (const u of uoms) {
    activeUomsByCode.set(skuMatchKey(u.code), u);
  }

  return {
    activeSuppliersByCode,
    inactiveSupplierCodes,
    activeItemsBySku,
    inactiveItemSkus,
    activeUomsByCode,
    existingDocNumbers: new Set(existingDocRows.map((r) => skuMatchKey(r.docNumber))),
  };
}

const SIMILAR_PO_DAYS = 30;

function orderSignature(
  supplierId: string,
  lines: ReadonlyArray<{ itemId: string; variantSku?: string | null; qty: unknown; price: unknown }>,
): string {
  const parts = lines.map((l) => [l.itemId, l.variantSku ?? "", Number(l.qty), Number(l.price)].join("|"));
  return [supplierId, ...parts.sort()].join("\n");
}

/**
 * Without a No. PO nothing is unique, so uploading the same file twice would silently create every
 * PO twice. Maps each unnumbered group to a recent PO with the same supplier and identical lines.
 * A warning only: a genuine repeat order looks the same.
 */
export async function findSimilarPos(orders: readonly PoImportPlannedOrder[]): Promise<Map<string, string>> {
  const unnumbered = orders.filter((o) => o.docNumber === "");
  if (unnumbered.length === 0) return new Map();
  const recent = await prisma.purchaseOrder.findMany({
    where: {
      supplierId: { in: [...new Set(unnumbered.map((o) => o.supplierId))] },
      status: { not: "CANCELLED" },
      createdAt: { gte: new Date(Date.now() - SIMILAR_PO_DAYS * 86_400_000) },
    },
    select: {
      docNumber: true,
      supplierId: true,
      items: { select: { itemId: true, variantSku: true, qty: true, price: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  const docNumberBySignature = new Map(recent.map((po) => [orderSignature(po.supplierId, po.items), po.docNumber]));
  const similar = new Map<string, string>();
  for (const o of unnumbered) {
    const docNumber = docNumberBySignature.get(orderSignature(o.supplierId, o.items));
    if (docNumber) similar.set(o.poGroup, docNumber);
  }
  return similar;
}
