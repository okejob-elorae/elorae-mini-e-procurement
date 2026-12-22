/**
 * Fabric shortfalls that block Terbitkan and any issue from a DRAFT (#576): a fabric's TOTAL need
 * against its on-hand. A WO holds no roll detail — rolls are picked at issue — so rolls are not
 * looked at here. Quantities compare at 2dp (column scale). Accessories are out of scope.
 *
 * Callers: issueWorkOrder / issueMaterials in app/actions/production.ts; DialogTerbitWo
 * and WO detail preview; fabric-gate.test.ts.
 */

export type FabricNeed = { itemId: string; itemName: string; qty: number };

export type FabricShortfall = { itemId: string; itemName: string; need: number; shortfall: number };

/** Match Decimal(10,2) / money-style fabric columns — a 1e-10 tail must not block publish. */
export function roundFabricQty(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

/** Needs of one item are summed first: two lines of 60 do not pass on 100 in stock. */
export function fabricShortfalls(args: {
  needs: FabricNeed[];
  onHandByItem: Map<string, number>;
}): FabricShortfall[] {
  const byItem = new Map<string, { itemName: string; need: number }>();
  for (const need of args.needs) {
    const qty = roundFabricQty(need.qty);
    if (!(qty > 0)) continue;
    const prev = byItem.get(need.itemId);
    if (prev) prev.need = roundFabricQty(prev.need + qty);
    else byItem.set(need.itemId, { itemName: need.itemName, need: qty });
  }
  const out: FabricShortfall[] = [];
  for (const [itemId, { itemName, need }] of byItem) {
    const stock = roundFabricQty(args.onHandByItem.get(itemId) ?? 0);
    if (stock < need) out.push({ itemId, itemName, need, shortfall: roundFabricQty(need - stock) });
  }
  return out;
}
