/**
 * Client checks for Item Request → Create PO dialog. Kept pure so the button can stay
 * clickable and the dialog toast a specific reason instead of silent-disable (#587).
 * Cap at request qty is still the product rule until #588 decides otherwise.
 */

export type ConvertLineInput = {
  id: string;
  itemName: string;
  requestQty: number;
  poQtyRaw: string;
  priceRaw: string;
};

export type ConvertGateOk = { ok: true };
export type ConvertGateFail =
  | { ok: false; code: "SUPPLIER" }
  | { ok: false; code: "PRICE"; lineId: string; itemName: string }
  | { ok: false; code: "QTY"; lineId: string; itemName: string }
  | { ok: false; code: "QTY_OVER"; lineId: string; itemName: string; requestQty: number; poQty: number };

export type ConvertGate = ConvertGateOk | ConvertGateFail;

export function gateConvertPoDialog(input: {
  supplierId: string;
  lines: ConvertLineInput[];
}): ConvertGate {
  if (!input.supplierId.trim()) return { ok: false, code: "SUPPLIER" };

  // One pass per line in table visual order (qty left of price) so toast/focus hits the
  // leftmost bad field first — not every price before any qty (#587 / bugbit round 2).
  for (const line of input.lines) {
    const qty = Number(line.poQtyRaw);
    if (line.poQtyRaw.trim() === "" || !Number.isFinite(qty) || !(qty > 0)) {
      return { ok: false, code: "QTY", lineId: line.id, itemName: line.itemName };
    }
    if (qty > line.requestQty) {
      return {
        ok: false,
        code: "QTY_OVER",
        lineId: line.id,
        itemName: line.itemName,
        requestQty: line.requestQty,
        poQty: qty,
      };
    }

    const price = Number(line.priceRaw);
    if (line.priceRaw.trim() === "" || !Number.isFinite(price) || price < 0) {
      return { ok: false, code: "PRICE", lineId: line.id, itemName: line.itemName };
    }
  }

  return { ok: true };
}
