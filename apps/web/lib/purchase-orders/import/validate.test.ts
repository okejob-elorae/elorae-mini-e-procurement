import { describe, expect, it } from "vitest";
import { parsePoImportPayload, validatePoImport, type PoImportLookups } from "./validate";
import type { PoImportRow } from "./types";
import { skuMatchKey } from "@/lib/items/sku-match-key";

function makeLookups(): PoImportLookups {
  return {
    activeSuppliersByCode: new Map([
      ["sup-001", { id: "sup_1", code: "SUP-001", name: "PT Tekstil Jaya", paymentTermsDays: 30 }],
      ["sup-002", { id: "sup_2", code: "SUP-002", name: "CV Benang Makmur", paymentTermsDays: null }],
    ]),
    inactiveSupplierCodes: new Set(["sup-old"]),
    activeItemsBySku: new Map([
      [
        "fab-001",
        {
          id: "item_fab",
          sku: "FAB-001",
          nameId: "Kain Katun",
          uomId: "uom_mtr",
          uomCode: "MTR",
          uomActive: true,
          variantSkuByKey: new Map([
            ["fab-001-mrh", "FAB-001-MRH"],
            ["fab-001-bru", "FAB-001-BRU"],
          ]),
        },
      ],
      [
        "acc-001",
        {
          id: "item_acc",
          sku: "ACC-001",
          nameId: "Kancing Mutiara",
          uomId: "uom_pcs",
          uomCode: "PCS",
          uomActive: true,
          variantSkuByKey: new Map(),
        },
      ],
    ]),
    inactiveItemSkus: new Set(["item-off"]),
    activeUomsByCode: new Map([
      ["mtr", { id: "uom_mtr", code: "MTR" }],
      ["pcs", { id: "uom_pcs", code: "PCS" }],
      ["roll", { id: "uom_roll", code: "ROLL" }],
    ]),
    existingDocNumbers: new Set(),
  };
}

function makeRow(overrides: Partial<PoImportRow> = {}): PoImportRow {
  return {
    row: 2,
    docNumber: "PO/2026/0001",
    poGroup: "PO-1",
    supplierCode: "SUP-001",
    itemSku: "ACC-001",
    variantSku: "",
    qty: 10,
    price: 5000,
    uomCode: "",
    ppnIncluded: "Ya",
    etaDate: "",
    paymentTermsDays: null,
    paymentDueDate: "",
    notes: "",
    terms: "",
    lineNotes: "",
    ...overrides,
  };
}

function makeLookupsWithDocs(...docs: string[]): PoImportLookups {
  return { ...makeLookups(), existingDocNumbers: new Set(docs.map(skuMatchKey)) };
}

describe("validatePoImport", () => {
  it("rejects mixed PPN in one group (PPN_CAMPUR)", () => {
    const rows = [
      makeRow({
        row: 2,
        poGroup: "PO-1",
        supplierCode: "sup-001",
        itemSku: "fab-001",
        variantSku: "fab-001-mrh",
        qty: 12,
        price: 85_000,
        uomCode: "",
        ppnIncluded: "Tidak",
        etaDate: "2026-12-20",
        notes: "Kain batch A",
      }),
      makeRow({
        row: 3,
        poGroup: "po-1",
        supplierCode: "SUP-001",
        itemSku: "ACC-001",
        variantSku: "",
        qty: 10,
        price: 50_000,
        uomCode: "PCS",
        ppnIncluded: "",
        etaDate: "2026-12-20",
        notes: "Kain batch A",
      }),
    ];
    const res = validatePoImport(rows, makeLookups(), 11);
    expect(res.plan).toBeNull();
    expect(res.errors.some((e) => e.code === "PPN_CAMPUR")).toBe(true);
  });

  it("groups rows with one PPN mode and calculates totals", () => {
    const rows = [
      makeRow({
        row: 2,
        poGroup: "PO-1",
        supplierCode: "sup-001",
        itemSku: "fab-001",
        variantSku: "fab-001-mrh",
        qty: 12,
        price: 85_000,
        uomCode: "",
        ppnIncluded: "Tidak",
        etaDate: "2026-12-20",
        notes: "Kain batch A",
      }),
      makeRow({
        row: 3,
        poGroup: "po-1",
        supplierCode: "SUP-001",
        itemSku: "ACC-001",
        variantSku: "",
        qty: 10,
        price: 50_000,
        uomCode: "PCS",
        ppnIncluded: "Tidak",
        etaDate: "2026-12-20",
        notes: "Kain batch A",
      }),
    ];

    const res = validatePoImport(rows, makeLookups(), 11);
    expect(res.errors).toEqual([]);
    expect(res.poCount).toBe(1);
    expect(res.lineCount).toBe(2);
    expect(res.plan?.orders).toHaveLength(1);

    const order = res.plan!.orders[0];
    expect(order.docNumber).toBe("PO/2026/0001");
    expect(res.preview[0].docNumber).toBe("PO/2026/0001");
    expect(order.supplierId).toBe("sup_1");
    expect(order.ppnMode).toBe("EXCLUSIVE");
    expect(order.items[0]).toEqual({
      itemId: "item_fab",
      variantSku: "FAB-001-MRH",
      qty: 12,
      price: 85_000,
      ppnIncluded: false,
      uomId: "uom_mtr",
      notes: undefined,
    });
    expect(order.items[1]).toEqual({
      itemId: "item_acc",
      variantSku: undefined,
      qty: 10,
      price: 50_000,
      ppnIncluded: false,
      uomId: "uom_pcs",
      notes: undefined,
    });

    // Both exclusive: subtotal 1,520,000; tax floor(1,520,000 * 11%) = 167,200; grand 1,687,200
    expect(res.preview[0].subtotal).toBe(1_520_000);
    expect(res.preview[0].taxAmount).toBe(167_200);
    expect(res.preview[0].grandTotal).toBe(1_687_200);
    expect(res.preview[0].paymentTermsDays).toBe(30);
  });

  it("strictly rejects unknown or inactive suppliers, items, variants, and UOMs (never creates on-the-fly)", () => {
    const rows = [
      makeRow({ row: 2, docNumber: "PO/A", poGroup: "PO-A", supplierCode: "SUP-NEW", itemSku: "ITEM-NEW", uomCode: "BOX" }),
      makeRow({ row: 3, docNumber: "PO/B", poGroup: "PO-B", supplierCode: "SUP-OLD", itemSku: "ITEM-OFF" }),
      makeRow({ row: 4, docNumber: "PO/C", poGroup: "PO-C", supplierCode: "SUP-001", itemSku: "FAB-001", variantSku: "" }),
      makeRow({ row: 5, docNumber: "PO/D", poGroup: "PO-D", supplierCode: "SUP-001", itemSku: "FAB-001", variantSku: "FAB-001-UNK" }),
      makeRow({ row: 6, docNumber: "PO/E", poGroup: "PO-E", supplierCode: "SUP-001", itemSku: "ACC-001", variantSku: "EXTRA-VAR" }),
    ];

    const res = validatePoImport(rows, makeLookups(), 11);
    expect(res.plan).toBeNull();
    const codes = res.errors.map((e) => `${e.row}:${e.code}`);
    expect(codes).toContain("2:UNKNOWN_SUPPLIER");
    expect(codes).toContain("2:UNKNOWN_ITEM");
    expect(codes).toContain("2:UNKNOWN_UOM");
    expect(codes).toContain("3:SUPPLIER_NOT_ACTIVE");
    expect(codes).toContain("3:ITEM_INACTIVE");
    expect(codes).toContain("4:VARIANT_REQUIRED");
    expect(codes).toContain("5:UNKNOWN_VARIANT");
    expect(codes).toContain("6:VARIANT_NOT_ALLOWED");
  });

  it("rejects inconsistent PO-level header fields within the same Grup PO", () => {
    const rows = [
      makeRow({ row: 2, poGroup: "PO-1", supplierCode: "SUP-001", etaDate: "2026-12-20", paymentTermsDays: 14 }),
      makeRow({ row: 3, poGroup: "PO-1", supplierCode: "SUP-002", etaDate: "2026-12-25", paymentTermsDays: 30 }),
    ];

    const res = validatePoImport(rows, makeLookups(), 11);
    expect(res.plan).toBeNull();
    expect(res.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 3, column: "supplierCode", code: "INCONSISTENT_PO_HEADER", detail: "2" }),
        expect.objectContaining({ row: 3, column: "etaDate", code: "INCONSISTENT_PO_HEADER", detail: "2" }),
        expect.objectContaining({ row: 3, column: "paymentTermsDays", code: "INCONSISTENT_PO_HEADER", detail: "2" }),
      ]),
    );
  });

  it("validates numeric bounds, dates, booleans, and VARCHAR(191) lineNotes cap", () => {
    const rows = [
      makeRow({
        row: 2,
        qty: 0,
        price: -100,
        ppnIncluded: "maybe",
        etaDate: "2026-02-30",
        paymentTermsDays: 400,
        paymentDueDate: "20/12/2026",
        lineNotes: "x".repeat(192),
      }),
    ];

    const res = validatePoImport(rows, makeLookups(), 11);
    expect(res.plan).toBeNull();
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain("NON_POSITIVE_NUMBER");
    expect(codes).toContain("NEGATIVE_NUMBER");
    expect(codes).toContain("INVALID_BOOLEAN");
    expect(codes).toContain("INVALID_DATE");
    expect(codes).toContain("INVALID_PAYMENT_TERMS");
    expect(codes).toContain("TOO_LONG");
  });

  it("rounds Harga Satuan to 2 decimals instead of refusing it, and reports the typed price", () => {
    const res = validatePoImport(
      [
        makeRow({ row: 2, qty: 100, price: 165.1651389 }),
        makeRow({ row: 3, poGroup: "PO-2", docNumber: "PO/2026/0002", price: "113.425926" }),
        makeRow({ row: 4, poGroup: "PO-3", docNumber: "PO/2026/0003", price: 386.81 }),
      ],
      makeLookups(),
      11,
    );
    expect(res.errors).toEqual([]);
    expect(res.plan?.orders.map((o) => o.items[0].price)).toEqual([165.17, 113.43, 386.81]);
    expect(res.preview.map((g) => g.lines[0].typedPrice)).toEqual([165.1651389, 113.425926, null]);
    expect(res.preview[0].lines[0].lineTotal).toBe(16_517);
  });

  it("refuses a text Qty with thousands dots instead of importing it 1000 times too small", () => {
    const res = validatePoImport([makeRow({ qty: "33.500" })], makeLookups(), 11);
    expect(res.errors.map((e) => [e.column, e.code])).toEqual([["qty", "INVALID_NUMBER"]]);
    expect(validatePoImport([makeRow({ qty: "33.5" })], makeLookups(), 11).plan?.orders[0].items[0].qty).toBe(33.5);
  });

  it("refuses a text price with thousands dots, and still caps Qty at 2 decimals", () => {
    const res = validatePoImport([makeRow({ price: "165.125", qty: 1.234 })], makeLookups(), 11);
    expect(res.errors.map((e) => [e.column, e.code])).toEqual([
      ["qty", "INVALID_NUMBER"],
      ["price", "INVALID_NUMBER"],
    ]);
  });

  it("parsePoImportPayload rejects malformed payloads", () => {
    expect(parsePoImportPayload("not-an-array")).toBeNull();
    expect(parsePoImportPayload([{ row: 1 }])).toBeNull();
    expect(parsePoImportPayload([makeRow()])).toHaveLength(1);
  });

  it("allows a blank No. PO, rejects duplicates in-file and against existing Daftar PO", () => {
    const blank = validatePoImport(
      [makeRow({ docNumber: "", poGroup: "G1" }), makeRow({ row: 3, docNumber: "", poGroup: "G2" })],
      makeLookups(),
      11,
    );
    expect(blank.errors).toEqual([]);
    expect(blank.plan?.orders.map((o) => o.docNumber)).toEqual(["", ""]);

    const halfFilled = validatePoImport(
      [makeRow({ docNumber: "PO/X" }), makeRow({ row: 3, docNumber: "", price: 6000 })],
      makeLookups(),
      11,
    );
    expect(halfFilled.errors.map((e) => `${e.row}:${e.column}:${e.code}`)).toEqual([
      "3:docNumber:INCONSISTENT_PO_HEADER",
    ]);

    const clash = validatePoImport(
      [
        makeRow({ row: 2, docNumber: "PO/2026/0007", poGroup: "G1" }),
        makeRow({ row: 3, docNumber: "po/2026/0007", poGroup: "G2", itemSku: "ACC-001" }),
      ],
      makeLookups(),
      11,
    );
    expect(clash.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "DUPLICATE_DOC_NUMBER", column: "docNumber", detail: "2" }),
      ]),
    );

    const exists = validatePoImport(
      [makeRow({ docNumber: "PO/2026/0007" })],
      makeLookupsWithDocs("PO/2026/0007"),
      11,
    );
    expect(exists.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "DOC_NUMBER_EXISTS", detail: "PO/2026/0007" }),
      ]),
    );
  });
});
