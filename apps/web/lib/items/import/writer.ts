import { prisma, Prisma } from "@elorae/db";
import { dataPengajuanJubelio } from "@/lib/jubelio/harga/pengajuan";
import { dijualDiMarketplace, type SaluranJual } from "@/lib/items/saluran-jual";
import { SalesChannelRequiredError } from "@/lib/items/save-refusals";
import type { ItemImportPlannedItem } from "./types";

export class ItemImportSkuTakenError extends Error {
  constructor() {
    super("This artikel SKU was created by someone else after validation");
    this.name = "ItemImportSkuTakenError";
  }
}

/**
 * Creates ONE item and its zero-quantity variantless `InventoryValue` row in one transaction, the
 * row the single-item form provisions (`variantSku: null`, matching `lib/items/mutations.ts`). That
 * create is row PROVISIONING, not a stock movement — no ledger entry — which is why this file sits
 * on the balance-write guard's ALLOWED list; it must never gain a quantity move. A unique violation
 * means a concurrent create took the SKU after validation; the caller re-validates to say which.
 *
 * `salesChannel` (the import's two ticks, owner answer P3 2026-11-02) belongs to finished goods
 * only, like in the form; a material keeps the column default. Marketplace or both REQUESTS the
 * finished good for Jubelio inside the same transaction; nothing is pushed — it waits on Jubelio →
 * Konfirmasi harga until its price is confirmed. "Toko offline saja" requests nothing (P3a).
 */
export async function createItemFromImport(
  planned: ItemImportPlannedItem,
  opsi: { salesChannel: SaluranJual | null; olehUserId?: string | null },
): Promise<{ id: string; sku: string; nameId: string }> {
  const { priceRule, ...columns } = planned;
  const finishedGood = planned.type === "FINISHED_GOOD";
  if (finishedGood && !opsi.salesChannel) throw new SalesChannelRequiredError();
  try {
    return await prisma.$transaction(async (tx) => {
      const item = await tx.item.create({
        data: {
          ...columns,
          source: "ERP",
          ...(priceRule ? { targetMarginPercent: priceRule.percent, priceRuleBasis: priceRule.basis } : {}),
          ...(finishedGood && opsi.salesChannel ? { salesChannel: opsi.salesChannel } : {}),
          ...(finishedGood && dijualDiMarketplace(opsi.salesChannel) ? dataPengajuanJubelio(opsi.olehUserId ?? null) : {}),
        },
        select: { id: true, sku: true, nameId: true },
      });
      await tx.inventoryValue.create({
        data: { itemId: item.id, variantSku: null, qtyOnHand: 0, avgCost: 0, totalValue: 0 },
      });
      return item;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new ItemImportSkuTakenError();
    }
    throw e;
  }
}
