import { describe, expect, it } from "vitest";
import { parseItemImportPayload, validateItemImport, type ItemImportLookups } from "./validate";
import { buildColorIndex } from "@elorae/db/variant-axes";
import { skuMatchKey } from "@/lib/items/sku-match-key";
import { ITEM_IMPORT_MAX_ROWS, type ItemImportRow } from "./types";

const lookups = (over: Partial<ItemImportLookups> = {}): ItemImportLookups => ({
  uoms: [{ id: "uom-pcs", code: "PCS" }, { id: "uom-kg", code: "KG" }],
  sizeCharts: [{ id: "chart-1", name: "Kemeja Dewasa" }],
  colors: buildColorIndex([
    { id: "c-1", name: "Merah", aliases: ["Merah Marun"] },
    { id: "c-2", name: "Biru", aliases: [] },
  ]),
  pantoneByKey: new Map([["17-4017", "17-4017"]]),
  categories: [
    { id: "cat-kmj", code: "KMJ", name: "Kemeja" },
    { id: "cat-aks", code: null, name: "Aksesoris" },
  ],
  existingItemSkus: new Set(),
  existingVariantSkus: new Set(),
  existingBarcodes: new Set(),
  existingSkuByName: new Map(),
  ...over,
});

let nextRow = 2;
function row(over: Partial<ItemImportRow>): ItemImportRow {
  return {
    row: nextRow++,
    artikel: "KMJ-01",
    nama: "Kemeja",
    namaEn: "",
    jenis: "Barang Jadi",
    kategori: "",
    satuan: "PCS",
    hargaJual: null,
    warna: "",
    ukuran: "",
    skuVarian: "",
    barcode: "",
    deskripsi: "",
    titikPesanUlang: null,
    batasLebihTerima: null,
    toleransiPersen: null,
    pantone: "",
    kgPerRoll: null,
    markup: null,
    margin: null,
    biayaTambahan: null,
    bahan: "",
    caraRawat: "",
    tabelUkuran: "",
    ...over,
  };
}
const codes = (r: ReturnType<typeof validateItemImport>) => r.errors.map((e) => e.code);

describe("validateItemImport — happy paths", () => {
  it("groups variant rows into one planned item with parent-based generated SKUs", () => {
    const r = validateItemImport(
      [
        row({ kategori: "kmj", hargaJual: 250000, warna: "Merah", ukuran: "M" }),
        row({ kategori: "kmj", hargaJual: 250000, warna: "Merah", ukuran: "L", barcode: "899001" }),
      ],
      lookups(),
    );
    expect(r.errors).toEqual([]);
    expect(r.artikelCount).toBe(1);
    expect(r.variantCount).toBe(2);
    expect(r.plan?.items).toEqual([
      {
        sku: "KMJ-01",
        nameId: "Kemeja",
        nameEn: "Kemeja",
        type: "FINISHED_GOOD",
        uomId: "uom-pcs",
        categoryId: "cat-kmj",
        sellingPrice: 250000,
        description: null,
        reorderPoint: 0,
        overReceiveThreshold: 0,
        overReceiveTolerancePercent: null,
        pantoneTcx: null,
        kgPerRoll: null,
        priceRule: null,
        additionalCost: null,
        material: null,
        careInstructions: null,
        sizeChartId: null,
        variants: [
          { Warna: "Merah", Ukuran: "M", sku: "KMJ-01-MERAH-M" },
          { Warna: "Merah", Ukuran: "L", sku: "KMJ-01-MERAH-L", barcode: "899001" },
        ],
      },
    ]);
  });

  it("plans a single-row artikel with no variant cells as a variantless item", () => {
    const r = validateItemImport([row({ artikel: "SYL-01", nama: "Syal", hargaJual: "90000" })], lookups());
    expect(r.errors).toEqual([]);
    expect(r.plan?.items[0]).toMatchObject({ sku: "SYL-01", variants: [], sellingPrice: 90000 });
    expect(r.preview[0]).toMatchObject({ artikel: "SYL-01", variantless: true, variants: [] });
  });

  it("matches Kategori by name when no code matches", () => {
    const r = validateItemImport([row({ artikel: "GLG-01", kategori: "aksesoris" })], lookups());
    expect(r.plan?.items[0].categoryId).toBe("cat-aks");
  });

  it("groups one artikel typed with different casing and spacing", () => {
    const r = validateItemImport(
      [row({ artikel: "KMJ-01", warna: "Merah" }), row({ artikel: " kmj-01 ", warna: "Biru" })],
      lookups(),
    );
    expect(r.errors).toEqual([]);
    expect(r.plan?.items).toHaveLength(1);
    expect(r.plan?.items[0].variants).toHaveLength(2);
  });

  it("shows both the typed and the final SKU when the prefix rule rewrites a typed SKU", () => {
    const r = validateItemImport([row({ warna: "Merah", skuVarian: "merah-m" })], lookups());
    expect(r.preview[0].variants[0]).toMatchObject({ typedSku: "merah-m", finalSku: "KMJ-01-MERAHM" });
  });
});

describe("validateItemImport — refusals", () => {
  it("requires Artikel, Nama, Jenis and Satuan", () => {
    const r = validateItemImport([row({ artikel: "" }), row({ artikel: "B-1", nama: "", jenis: "", satuan: "" })], lookups());
    expect(r.errors.map((e) => [e.code, e.column])).toEqual([
      ["REQUIRED", "artikel"],
      ["REQUIRED", "nama"],
      ["REQUIRED", "jenis"],
      ["REQUIRED", "satuan"],
    ]);
    expect(r.plan).toBeNull();
  });

  it("rejects formatted or negative prices", () => {
    expect(codes(validateItemImport([row({ hargaJual: "150.000" })], lookups()))).toEqual(["INVALID_NUMBER"]);
    expect(codes(validateItemImport([row({ hargaJual: -5 })], lookups()))).toEqual(["NEGATIVE_NUMBER"]);
    expect(codes(validateItemImport([row({ hargaJual: "-5" })], lookups()))).toEqual(["NEGATIVE_NUMBER"]);
  });

  it("rounds an amount with more than 2 decimals, like the PO import", () => {
    const r = validateItemImport([row({ hargaJual: 1234.567 }), row({ artikel: "B-1", hargaJual: "99.1651389" })], lookups());
    expect(r.errors).toEqual([]);
    expect(r.plan?.items.map((i) => i.sellingPrice)).toEqual([1234.57, 99.17]);
  });

  it("rejects an unknown Satuan or Kategori", () => {
    expect(codes(validateItemImport([row({ satuan: "BOX" })], lookups()))).toEqual(["UNKNOWN_UOM"]);
    expect(codes(validateItemImport([row({ kategori: "Celana" })], lookups()))).toEqual(["UNKNOWN_CATEGORY"]);
  });

  it("refuses a Kategori name shared by two categories instead of calling it unknown", () => {
    const twoAksesoris = lookups({
      categories: [
        { id: "cat-a", code: null, name: "Aksesoris" },
        { id: "cat-b", code: "AKB", name: "aksesoris" },
      ],
    });
    const r = validateItemImport([row({ kategori: "Aksesoris" })], twoAksesoris);
    expect(r.errors.map((e) => [e.code, e.column])).toEqual([["AMBIGUOUS_CATEGORY", "kategori"]]);
  });

  it("rejects item-level cells that differ between rows of one artikel", () => {
    const r = validateItemImport(
      [row({ warna: "Merah", hargaJual: 100 }), row({ warna: "Biru", hargaJual: 120 })],
      lookups(),
    );
    expect(r.errors.map((e) => [e.code, e.column])).toEqual([["INCONSISTENT_ARTIKEL", "hargaJual"]]);
  });

  it("rejects mixing a variantless row into a variant artikel, and two variantless rows", () => {
    expect(codes(validateItemImport([row({ warna: "Merah" }), row({})], lookups()))).toEqual(["MIXED_VARIANTLESS"]);
    expect(codes(validateItemImport([row({}), row({})], lookups()))).toEqual(["MIXED_VARIANTLESS"]);
  });

  it("rejects a barcode on a variantless row, which has nowhere to be stored", () => {
    expect(codes(validateItemImport([row({ barcode: "899001" })], lookups()))).toEqual(["VARIANTLESS_BARCODE"]);
  });

  it("rejects the same Warna + Ukuran twice in one artikel", () => {
    const r = validateItemImport(
      [row({ warna: "Merah", ukuran: "M" }), row({ warna: "merah", ukuran: "m" })],
      lookups(),
    );
    expect(codes(r)).toEqual(["DUPLICATE_VARIANT"]);
  });

  it("rejects a repeated Warna + Ukuran even when both rows type a SKU Varian, on the later row only", () => {
    const a = row({ warna: "Merah", ukuran: "M", skuVarian: "KMJ-01-A" });
    const b = row({ warna: "Merah", ukuran: "M", skuVarian: "KMJ-01-B" });
    const r = validateItemImport([a, b], lookups());
    expect(r.errors.map((e) => [e.code, e.row])).toEqual([["DUPLICATE_VARIANT", b.row]]);
  });

  it("rejects a variant row that names neither Warna nor Ukuran", () => {
    const r = validateItemImport([row({ skuVarian: "KMJ-01-X" })], lookups());
    expect(r.errors.map((e) => [e.code, e.column])).toEqual([["VARIANT_NEEDS_ATTRIBUTE", "warna"]]);
  });

  it("rejects an attribute filled on some variant rows of an artikel but not others", () => {
    const a = row({ warna: "Merah", ukuran: "M" });
    const b = row({ warna: "Biru", ukuran: "" });
    const r = validateItemImport([a, b], lookups());
    expect(r.errors.map((e) => [e.code, e.row, e.column, e.detail])).toEqual([
      ["INCONSISTENT_ATTRIBUTES", b.row, "ukuran", String(a.row)],
    ]);
  });

  it("accepts a two-attribute artikel that leaves out a Warna x Ukuran combination", () => {
    const r = validateItemImport(
      [row({ warna: "Merah", ukuran: "M" }), row({ warna: "Merah", ukuran: "L" }), row({ warna: "Biru", ukuran: "M" })],
      lookups(),
    );
    expect(r.errors).toEqual([]);
    expect(r.plan?.items[0].variants).toEqual([
      { Warna: "Merah", Ukuran: "M", sku: "KMJ-01-MERAH-M" },
      { Warna: "Merah", Ukuran: "L", sku: "KMJ-01-MERAH-L" },
      { Warna: "Biru", Ukuran: "M", sku: "KMJ-01-BIRU-M" },
    ]);
  });

  it("accepts a full grid typed with mixed casing", () => {
    const r = validateItemImport(
      [
        row({ warna: "Merah", ukuran: "M" }),
        row({ warna: "merah", ukuran: "L" }),
        row({ warna: "Biru", ukuran: "m" }),
        row({ warna: "BIRU", ukuran: "l" }),
      ],
      lookups(),
    );
    expect(r.errors).toEqual([]);
    expect(r.plan?.items[0].variants).toHaveLength(4);
  });

  it("rejects two rows of one artikel typing the same SKU Varian, on the later row with the SKU as detail", () => {
    const b = row({ warna: "Biru", skuVarian: "KMJ-01-X" });
    const r = validateItemImport([row({ warna: "Merah", skuVarian: "KMJ-01-X" }), b], lookups());
    expect(r.errors.map((e) => [e.code, e.row, e.detail])).toEqual([["DUPLICATE_IN_FILE", b.row, "KMJ-01-X"]]);
  });

  it("rejects an artikel that already exists, case-insensitively", () => {
    const r = validateItemImport([row({})], lookups({ existingItemSkus: new Set(["kmj-01"]) }));
    expect(codes(r)).toEqual(["ARTIKEL_EXISTS"]);
  });

  it("rejects an artikel equal to an existing variant SKU, and a variant SKU equal to an existing artikel", () => {
    const artikelClash = validateItemImport(
      [row({ artikel: "KMJ-01-MERAH" })],
      lookups({ existingVariantSkus: new Set(["kmj-01-merah"]) }),
    );
    expect(artikelClash.errors.map((e) => [e.code, e.column, e.detail])).toEqual([
      ["SKU_NAMESPACE_TAKEN", "artikel", "KMJ-01-MERAH"],
    ]);
    const variantClash = validateItemImport(
      [row({ warna: "Merah" })],
      lookups({ existingItemSkus: new Set(["kmj-01-merah"]) }),
    );
    expect(variantClash.errors.map((e) => [e.code, e.column, e.detail])).toEqual([
      ["SKU_NAMESPACE_TAKEN", "skuVarian", "KMJ-01-MERAH"],
    ]);
  });

  it("rejects a final variant SKU or barcode already used by another item", () => {
    expect(
      codes(validateItemImport([row({ warna: "Merah", ukuran: "M" })], lookups({ existingVariantSkus: new Set(["kmj-01-merah-m"]) }))),
    ).toEqual(["VARIANT_SKU_TAKEN"]);
    expect(
      codes(validateItemImport([row({ warna: "Merah", barcode: "X1" })], lookups({ existingBarcodes: new Set(["x1"]) }))),
    ).toEqual(["BARCODE_TAKEN"]);
  });

  it("rejects an artikel that matches an existing one via accent folding", () => {
    const r = validateItemImport([row({ artikel: "CAFÉ01" })], lookups({ existingItemSkus: new Set([skuMatchKey("cafe01")]) }));
    expect(codes(r)).toEqual(["ARTIKEL_EXISTS"]);
  });

  it("rejects a variant SKU differing from an existing one only by an accent", () => {
    const r = validateItemImport(
      [row({ warna: "Merah", skuVarian: "KMJ-01-MÉRAH" })],
      lookups({ existingVariantSkus: new Set([skuMatchKey("kmj-01-merah")]) }),
    );
    expect(codes(r)).toEqual(["VARIANT_SKU_TAKEN"]);
  });

  it("rejects a variant SKU or barcode used twice across artikels in the file", () => {
    /* Both typed SKUs carry a valid prefix (artikel `KMJ` and artikel `KMJ-01`), so neither is rewritten and they collide. */
    const skuClash = validateItemImport(
      [row({ artikel: "KMJ", warna: "Merah", skuVarian: "KMJ-01-M" }), row({ artikel: "KMJ-01", warna: "Merah", skuVarian: "KMJ-01-M" })],
      lookups(),
    );
    expect(skuClash.errors.map((e) => [e.code, e.detail])).toEqual([["DUPLICATE_IN_FILE", "KMJ-01-M"]]);
    const barcodeClash = validateItemImport(
      [row({ artikel: "A-1", warna: "Merah", barcode: "B1" }), row({ artikel: "B-1", warna: "Merah", barcode: "b1" })],
      lookups(),
    );
    expect(codes(barcodeClash)).toEqual(["DUPLICATE_IN_FILE"]);
  });

  it("rejects a generated variant SKU longer than the column allows, even when every cell is short enough", () => {
    const longArtikel = "A".repeat(180);
    const r = validateItemImport([row({ artikel: longArtikel, warna: "Merah Marun", ukuran: "XXL" })], lookups());
    expect(r.errors.map((e) => [e.code, e.column])).toEqual([["TOO_LONG", "skuVarian"]]);
  });

  it("rejects an over-long cell", () => {
    expect(codes(validateItemImport([row({ nama: "N".repeat(192) })], lookups()))).toEqual(["TOO_LONG"]);
  });

  it("refuses an empty list and more than the row cap", () => {
    expect(codes(validateItemImport([], lookups()))).toEqual(["EMPTY_FILE"]);
    const many = Array.from({ length: ITEM_IMPORT_MAX_ROWS + 1 }, (_, i) => row({ artikel: `A-${i}` }));
    expect(codes(validateItemImport(many, lookups()))).toEqual(["TOO_MANY_ROWS"]);
  });

  it("flags only the failing artikel in the preview", () => {
    const r = validateItemImport([row({ artikel: "OK-1" }), row({ artikel: "BAD-1", satuan: "BOX" })], lookups());
    expect(r.preview.map((p) => [p.artikel, p.hasErrors])).toEqual([["OK-1", false], ["BAD-1", true]]);
  });

  it("sorts errors by sheet row", () => {
    const r = validateItemImport([row({ artikel: "B-1", satuan: "BOX" }), row({ artikel: "" })], lookups());
    expect(r.errors.map((e) => e.row)).toEqual([...r.errors.map((e) => e.row)].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });
});

describe("validateItemImport — item form fields by Jenis", () => {
  it.each([
    ["Kain", "FABRIC"],
    ["fabric", "FABRIC"],
    ["AKSESORIS", "ACCESSORIES"],
    ["Barang jadi", "FINISHED_GOOD"],
  ])("reads Jenis %s as %s", (jenis, type) => {
    const r = validateItemImport([row({ jenis })], lookups());
    expect(r.errors).toEqual([]);
    expect(r.plan?.items[0].type).toBe(type);
    expect(r.preview[0].type).toBe(type);
  });

  it("refuses an unknown Jenis", () => {
    const r = validateItemImport([row({ jenis: "Mesin" })], lookups());
    expect(r.errors.map((e) => [e.code, e.column, e.detail])).toEqual([["UNKNOWN_TYPE", "jenis", "Mesin"]]);
  });

  it("plans every material field", () => {
    const r = validateItemImport(
      [row({ jenis: "Kain", satuan: "KG", titikPesanUlang: 5, batasLebihTerima: "2.5", toleransiPersen: 3, pantone: "17-4017 TCX", kgPerRoll: 25 })],
      lookups(),
    );
    expect(r.errors).toEqual([]);
    expect(r.plan?.items[0]).toMatchObject({
      type: "FABRIC",
      uomId: "uom-kg",
      reorderPoint: 5,
      overReceiveThreshold: 2.5,
      overReceiveTolerancePercent: 3,
      pantoneTcx: "17-4017",
      kgPerRoll: 25,
    });
  });

  it("plans every finished-good field", () => {
    const r = validateItemImport(
      [row({ hargaJual: 250000, margin: 40, biayaTambahan: 1500, bahan: "Katun", caraRawat: "Cuci dingin", tabelUkuran: "kemeja dewasa" })],
      lookups(),
    );
    expect(r.errors).toEqual([]);
    expect(r.plan?.items[0]).toMatchObject({
      sellingPrice: 250000,
      priceRule: { basis: "MARGIN", percent: 40 },
      additionalCost: 1500,
      material: "Katun",
      careInstructions: "Cuci dingin",
      sizeChartId: "chart-1",
    });
  });

  it("refuses a column the item form hides for that Jenis instead of dropping it", () => {
    const material = validateItemImport([row({ jenis: "Aksesoris", hargaJual: 100, bahan: "Katun" })], lookups());
    expect(material.errors.map((e) => [e.code, e.column, e.detail])).toEqual([
      ["COLUMN_NOT_FOR_TYPE", "hargaJual", "Aksesoris"],
      ["COLUMN_NOT_FOR_TYPE", "bahan", "Aksesoris"],
    ]);
    const fg = validateItemImport([row({ pantone: "17-4017", toleransiPersen: 5 })], lookups());
    expect(fg.errors.map((e) => [e.code, e.column])).toEqual([
      ["COLUMN_NOT_FOR_TYPE", "toleransiPersen"],
      ["COLUMN_NOT_FOR_TYPE", "pantone"],
    ]);
  });

  it("refuses Kg per Roll on a unit other than KG, both Markup and Margin, and values out of range", () => {
    expect(codes(validateItemImport([row({ jenis: "Kain", kgPerRoll: 25 })], lookups()))).toEqual(["KG_PER_ROLL_NEEDS_KG"]);
    expect(codes(validateItemImport([row({ markup: 100, margin: 40 })], lookups()))).toEqual(["MARKUP_AND_MARGIN"]);
    expect(codes(validateItemImport([row({ margin: 100 })], lookups()))).toEqual(["OUT_OF_RANGE"]);
    expect(codes(validateItemImport([row({ jenis: "Kain", satuan: "KG", kgPerRoll: 0 })], lookups()))).toEqual(["OUT_OF_RANGE"]);
  });

  it("refuses an unknown Pantone code or size chart, and a size chart name used twice", () => {
    expect(codes(validateItemImport([row({ jenis: "Kain", pantone: "99-9999" })], lookups()))).toEqual(["UNKNOWN_PANTONE"]);
    expect(codes(validateItemImport([row({ tabelUkuran: "Celana" })], lookups()))).toEqual(["UNKNOWN_SIZE_CHART"]);
    const twice = lookups({ sizeCharts: [{ id: "a", name: "Kemeja" }, { id: "b", name: "kemeja" }] });
    expect(codes(validateItemImport([row({ tabelUkuran: "Kemeja" })], twice))).toEqual(["AMBIGUOUS_SIZE_CHART"]);
  });

  it("wants a finished good's Warna in the colour master, by name or alias, and lets a material use any", () => {
    const fg = validateItemImport([row({ warna: "Merah Marun" }), row({ warna: "Hijau Tosca" })], lookups());
    expect(fg.errors.map((e) => [e.code, e.column, e.detail])).toEqual([["UNKNOWN_COLOR", "warna", "Hijau Tosca"]]);
    expect(validateItemImport([row({ jenis: "Kain", warna: "Hijau Tosca" })], lookups()).errors).toEqual([]);
  });

  it("warns, without refusing, about a name another item already has in the system or earlier in the file", () => {
    const r = validateItemImport(
      [
        row({ artikel: "ZIP-1", nama: "Zipper  Metal 580" }),
        row({ artikel: "NEW-1", nama: "Regina Midi" }),
        row({ artikel: "NEW-2", nama: "regina midi" }),
      ],
      lookups({ existingSkuByName: new Map([["zipper metal 580", "ZIP-OLD"]]) }),
    );
    expect(r.errors).toEqual([]);
    expect(r.preview.map((p) => p.similarSku)).toEqual(["ZIP-OLD", null, "NEW-1"]);
  });
});

describe("parseItemImportPayload", () => {
  it("accepts rows shaped like the parser's output", () => {
    const rows = [row({})];
    expect(parseItemImportPayload(JSON.parse(JSON.stringify(rows)))).toEqual(rows);
  });

  it("refuses anything that is not an array of row objects", () => {
    expect(parseItemImportPayload(null)).toBeNull();
    expect(parseItemImportPayload({})).toBeNull();
    expect(parseItemImportPayload([{ row: "2" }])).toBeNull();
    expect(parseItemImportPayload([{ ...row({}), artikel: { x: 1 } }])).toBeNull();
  });
});
