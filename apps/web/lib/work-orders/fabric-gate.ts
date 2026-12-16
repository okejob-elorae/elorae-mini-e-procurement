/**
 * Fabric shortfalls that block Terbitkan / fabric issue (#576).
 * Roll gaps stay per colour. Stock gaps compare the SUM of an item's colour needs
 * with on-hand once (colour null) — never pass two colours of 60 with 100 in stock.
 * Quantities compare at 2dp (column scale). A fabric with no rolls in the system is
 * judged on on-hand only. Accessories are out of scope here.
 *
 * Callers: issueWorkOrder / issueMaterials in app/actions/production.ts; DialogTerbitWo
 * and WO detail preview; fabric-gate.test.ts.
 */

import { entryMatchesNeed, type RollEntry } from "@/lib/production/roll-allocation";

export type FabricNeed = {
  itemId: string;
  itemName: string;
  colorId?: string | null;
  colorName?: string | null;
  qty: number;
};

export type FabricShortfall = {
  itemId: string;
  itemName: string;
  colorId: string | null;
  colorName: string | null;
  need: number;
  shortfall: number;
  /** What drove the shortfall (larger gap wins when both apply). */
  reason: "rolls" | "stock";
};

/** Match Decimal(10,2) / money-style fabric columns — a 1e-10 tail must not block publish. */
export function roundFabricQty(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export function fabricShortfalls(args: {
  needs: FabricNeed[];
  rolls: Array<RollEntry & { itemId: string }>;
  onHandByItem: Map<string, number> | Record<string, number>;
  /** Item ids that have at least one FabricRoll row in the system. */
  itemsWithRollsInSystem: Set<string> | string[];
}): FabricShortfall[] {
  const onHand =
    args.onHandByItem instanceof Map
      ? args.onHandByItem
      : new Map(Object.entries(args.onHandByItem).map(([k, v]) => [k, Number(v)]));
  const withRolls =
    args.itemsWithRollsInSystem instanceof Set
      ? args.itemsWithRollsInSystem
      : new Set(args.itemsWithRollsInSystem);

  const out: FabricShortfall[] = [];

  // Roll gaps stay per colour need.
  for (const need of args.needs) {
    const qty = roundFabricQty(need.qty);
    if (!(qty > 0)) continue;
    if (!withRolls.has(need.itemId)) continue;
    const colorId = need.colorId === undefined ? null : need.colorId;
    const allocated = roundFabricQty(
      args.rolls
        .filter((e) => entryMatchesNeed(e, { itemId: need.itemId, colorId: need.colorId }))
        .reduce((s, e) => s + e.qty, 0),
    );
    if (allocated >= qty) continue;
    out.push({
      itemId: need.itemId,
      itemName: need.itemName,
      colorId,
      colorName: need.colorName ?? null,
      need: qty,
      shortfall: roundFabricQty(qty - allocated),
      reason: "rolls",
    });
  }

  // Stock: sum every colour need per item, report once (colour null).
  const byItem = new Map<string, { itemName: string; need: number }>();
  for (const need of args.needs) {
    const qty = roundFabricQty(need.qty);
    if (!(qty > 0)) continue;
    const prev = byItem.get(need.itemId);
    if (prev) prev.need = roundFabricQty(prev.need + qty);
    else byItem.set(need.itemId, { itemName: need.itemName, need: qty });
  }
  for (const [itemId, agg] of byItem) {
    const stock = roundFabricQty(onHand.get(itemId) ?? 0);
    if (stock >= agg.need) continue;
    out.push({
      itemId,
      itemName: agg.itemName,
      colorId: null,
      colorName: null,
      need: agg.need,
      shortfall: roundFabricQty(agg.need - stock),
      reason: "stock",
    });
  }

  return out;
}
