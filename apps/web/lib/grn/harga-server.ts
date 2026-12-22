import type { Prisma } from "@elorae/db";
import { kunciSkuPo } from "@/lib/purchase-orders/baris-ganda";

/**
 * Unit costs for a receipt recorded by someone who may not see prices (#596): whatever the browser
 * sent is ignored. A PO line costs its PO price. Goods outside the PO, or without one, take the main
 * warehouse's average cost, so their value does not move the average. `null` = neither is known.
 *
 * With several PO lines of one SKU the allocation uses each line's own price, so the first is enough.
 */
export async function hargaTerimaDariServer(
  tx: Pick<Prisma.TransactionClient, "pOItem" | "inventoryValue">,
  a: { poId: string | null; baris: ReadonlyArray<{ itemId: string; variantSku?: string | null }> },
): Promise<Array<number | null>> {
  const itemId = { in: [...new Set(a.baris.map((b) => b.itemId))] };
  const [barisPo, stok] = await Promise.all([
    a.poId
      ? tx.pOItem.findMany({
          where: { poId: a.poId, itemId },
          select: { itemId: true, variantSku: true, price: true },
          orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        })
      : [],
    tx.inventoryValue.findMany({
      where: { itemId },
      select: { itemId: true, variantSku: true, qtyOnHand: true, avgCost: true },
      orderBy: { id: "asc" },
    }),
  ]);
  return a.baris.map((b) => {
    const kunci = kunciSkuPo(b.itemId, b.variantSku);
    const po = barisPo.find((p) => kunciSkuPo(p.itemId, p.variantSku) === kunci);
    if (po) return Number(po.price);
    const berharga = stok.filter((s) => s.itemId === b.itemId && Number(s.avgCost) > 0);
    const milik =
      berharga.find((s) => kunciSkuPo(s.itemId, s.variantSku) === kunci) ??
      berharga.sort((x, y) => Number(y.qtyOnHand) - Number(x.qtyOnHand))[0];
    return milik ? Number(milik.avgCost) : null;
  });
}
