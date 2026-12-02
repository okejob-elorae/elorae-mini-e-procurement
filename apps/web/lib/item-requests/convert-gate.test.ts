import { describe, expect, it } from "vitest";
import { gateConvertPoDialog } from "./convert-gate";

const line = (over: Partial<{ poQtyRaw: string; priceRaw: string; requestQty: number }> = {}) => ({
  id: "l1",
  itemName: "Kain Utama",
  requestQty: 100,
  poQtyRaw: "100",
  priceRaw: "10",
  ...over,
});

describe("gateConvertPoDialog", () => {
  it("allows a filled dialog", () => {
    expect(gateConvertPoDialog({ supplierId: "s1", lines: [line()] })).toEqual({ ok: true });
  });

  it("refuses a missing supplier first", () => {
    expect(gateConvertPoDialog({ supplierId: "  ", lines: [line({ priceRaw: "" })] })).toEqual({
      ok: false,
      code: "SUPPLIER",
    });
  });

  it("refuses empty or non-positive PO qty before price (visual order)", () => {
    expect(gateConvertPoDialog({ supplierId: "s1", lines: [line({ poQtyRaw: "", priceRaw: "" })] })).toMatchObject({
      ok: false,
      code: "QTY",
      lineId: "l1",
    });
    expect(gateConvertPoDialog({ supplierId: "s1", lines: [line({ poQtyRaw: "0" })] })).toMatchObject({
      ok: false,
      code: "QTY",
    });
  });

  it("refuses a missing or negative price once qty is valid", () => {
    expect(gateConvertPoDialog({ supplierId: "s1", lines: [line({ priceRaw: "" })] })).toMatchObject({
      ok: false,
      code: "PRICE",
      lineId: "l1",
    });
    expect(gateConvertPoDialog({ supplierId: "s1", lines: [line({ priceRaw: "-1" })] })).toMatchObject({
      ok: false,
      code: "PRICE",
    });
  });

  it("refuses PO qty above the request (assessor screenshot case)", () => {
    expect(gateConvertPoDialog({ supplierId: "s1", lines: [line({ poQtyRaw: "25000", requestQty: 22251 })] })).toEqual({
      ok: false,
      code: "QTY_OVER",
      lineId: "l1",
      itemName: "Kain Utama",
      requestQty: 22251,
      poQty: 25000,
    });
  });
});
