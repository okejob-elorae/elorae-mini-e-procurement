import { Decimal } from "decimal.js";

/** PO status after a receipt / decline updates `receivedQty` (#593 / #597). */
export type StatusPoDariTerima = "SUBMITTED" | "PARTIAL" | "CLOSED" | "OVER";

export function statusPoDariBaris(
  poItems: Array<{ qty: unknown; receivedQty: unknown }>,
): StatusPoDariTerima {
  const allFullyReceived = poItems.every((poItem) =>
    new Decimal(String(poItem.receivedQty)).gte(String(poItem.qty)),
  );
  const anyOverReceived = poItems.some((poItem) =>
    new Decimal(String(poItem.receivedQty)).gt(String(poItem.qty)),
  );
  const anyReceived = poItems.some((poItem) => new Decimal(String(poItem.receivedQty)).gt(0));
  if (allFullyReceived) return anyOverReceived ? "OVER" : "CLOSED";
  if (anyReceived) return "PARTIAL";
  return "SUBMITTED";
}
