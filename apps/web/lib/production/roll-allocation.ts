/**
 * Rolls per material (#437). They are picked when material is ISSUED (#576): a work order plans
 * totals only, and the issue document records the rolls it drew. `WorkOrder.rollBreakdown` still
 * holds the picks of WOs made before that; an entry there without `itemId` belongs to the WO's
 * consumption material (`consumptionMaterialId`), the only material rolls were picked for then.
 */
export type RollEntry = {
  itemId?: string;
  /** Only on old WO picks (#410): the finished-good colour the roll was meant for. */
  colorId?: string | null;
  rollRef: string;
  qty: number;
  notes?: string;
};

/** A roll as recorded on an issue line: `qty` is what that issue took from it. */
export type RollKeluar = { rollCode: string; rollRef: string; qty: number; notes?: string };

const EPSILON = 1e-6;

/** Fills each entry's itemId, giving legacy entries to `legacyItemId`; drops them when it is null. */
export function withRollItemIds<T extends RollEntry>(
  entries: T[],
  legacyItemId: string | null,
): Array<T & { itemId: string }> {
  const out: Array<T & { itemId: string }> = [];
  for (const e of entries) {
    const itemId = e.itemId || legacyItemId;
    if (itemId) out.push({ ...e, itemId });
  }
  return out;
}

export function rollsForItem<T extends RollEntry>(entries: T[], itemId: string, legacyItemId: string | null): T[] {
  return entries.filter((e) => (e.itemId || legacyItemId) === itemId);
}

/** Materials whose picked rolls fall short of the quantity; one with no rolls picked is not listed. */
export function rollShortfalls(
  required: Array<{ itemId: string; qty: number }>,
  entries: Array<RollEntry & { itemId: string }>,
): Array<{ itemId: string; required: number; allocated: number }> {
  const out: Array<{ itemId: string; required: number; allocated: number }> = [];
  for (const r of required) {
    const mine = entries.filter((e) => e.itemId === r.itemId);
    if (mine.length === 0) continue;
    const allocated = mine.reduce((s, e) => s + e.qty, 0);
    if (allocated + EPSILON < r.qty) out.push({ itemId: r.itemId, required: r.qty, allocated });
  }
  return out;
}

export type IsiRollOtomatis = { qty: number; refs: string[] };

/**
 * May the issue form fill a material's rolls by itself? Only when nothing is picked or the picks
 * are still exactly its own last fill, and only once per quantity — so rolls a person added or
 * removed are never overwritten.
 */
export function bolehIsiRollOtomatis(refs: string[], terakhir: IsiRollOtomatis | undefined, qty: number): boolean {
  if (!(qty > 0) || terakhir?.qty === qty) return false;
  if (refs.length === 0) return true;
  return terakhir !== undefined && refs.length === terakhir.refs.length && refs.every((r, i) => r === terakhir.refs[i]);
}
