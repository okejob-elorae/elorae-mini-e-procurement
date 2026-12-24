import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { prisma, seededId } from "@elorae/db";
import { createItemFromImport, ItemImportSkuTakenError } from "./writer";
import type { ItemImportPlannedItem } from "./types";

const url = process.env.DATABASE_URL ?? "";
const isProd = url.includes(":3307") || url.includes("api.elorae.cloud");
const d = isProd ? describe.skip : describe;

d("createItemFromImport (test bed only)", () => {
  let token = "";
  let uomId = "";
  let skus: string[] = [];

  beforeEach(async () => {
    skus = [];
    token = Math.random().toString(36).slice(2, 10).toUpperCase();
    uomId = "";
    skus = [`TEST-IMP-${token}-A`, `TEST-IMP-${token}-B`];
    const uom = await prisma.uOM.create({ data: { code: `TIMP${token}`, nameId: "test", nameEn: "test" } });
    uomId = uom.id;
  });

  afterEach(async () => {
    const items = await prisma.item.findMany({ where: { sku: { in: skus } }, select: { id: true } });
    const ids = items.map((i) => i.id);
    await prisma.inventoryValue.deleteMany({ where: { itemId: { in: ids.map(seededId) } } });
    await prisma.item.deleteMany({ where: { sku: { in: skus.map(seededId) } } });
    if (uomId !== "") await prisma.uOM.delete({ where: { id: seededId(uomId) } });
  });

  const planned = (over: Partial<ItemImportPlannedItem> = {}): ItemImportPlannedItem => ({
    sku: skus[0],
    nameId: "Kemeja Test",
    nameEn: "Test Shirt",
    type: "FINISHED_GOOD",
    uomId,
    categoryId: null,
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
    variants: [{ Warna: "Merah", Ukuran: "M", sku: `${skus[0]}-MERAH-M` }],
    ...over,
  });

  it("creates an ERP finished good with one zero-quantity variantless inventory row and no ledger entry", async () => {
    const created = await createItemFromImport(
      planned({ priceRule: { basis: "MARGIN", percent: 40 }, additionalCost: 1500, material: "Katun" }),
      { salesChannel: "BOTH" },
    );
    expect(created.sku).toBe(skus[0]);

    const item = await prisma.item.findUniqueOrThrow({ where: { id: created.id } });
    expect([item.type, item.source, item.isActive, item.priceRuleBasis, item.material]).toEqual([
      "FINISHED_GOOD", "ERP", true, "MARGIN", "Katun",
    ]);
    expect([Number(item.targetMarginPercent), Number(item.additionalCost)]).toEqual([40, 1500]);
    expect(item.variants).toEqual([{ Warna: "Merah", Ukuran: "M", sku: `${skus[0]}-MERAH-M` }]);

    const inv = await prisma.inventoryValue.findMany({ where: { itemId: created.id } });
    expect(inv.map((r) => [r.variantSku, Number(r.qtyOnHand)])).toEqual([[null, 0]]);
    expect(await prisma.stockLedgerEntry.count({ where: { itemId: created.id } })).toBe(0);
  });

  it("creates a material with its own fields, no channel needed and never requested for Jubelio", async () => {
    const created = await createItemFromImport(
      planned({ type: "FABRIC", sellingPrice: null, variants: [], overReceiveTolerancePercent: 3, kgPerRoll: 25, reorderPoint: 10 }),
      { salesChannel: null },
    );
    const item = await prisma.item.findUniqueOrThrow({ where: { id: created.id } });
    expect([item.type, item.jubelioCreateRequestedAt, item.salesChannel]).toEqual(["FABRIC", null, "BOTH"]);
    expect([Number(item.overReceiveTolerancePercent), Number(item.kgPerRoll), Number(item.reorderPoint)]).toEqual([3, 25, 10]);
  });

  it("reports a SKU taken after validation, leaving no inventory row behind", async () => {
    await prisma.item.create({
      data: { sku: skus[0], nameId: "already", nameEn: "already", type: "FINISHED_GOOD", uomId },
    });
    await expect(createItemFromImport(planned(), { salesChannel: "BOTH" })).rejects.toBeInstanceOf(ItemImportSkuTakenError);
    expect(await prisma.inventoryValue.count({ where: { item: { sku: skus[0] } } })).toBe(0);
  });

  it("refuses a finished good without a sales channel", async () => {
    await expect(createItemFromImport(planned(), { salesChannel: null })).rejects.toThrow();
    expect(await prisma.item.count({ where: { sku: skus[0] } })).toBe(0);
  });

  it("Marketplace or both requests the finished good (no push) and stores the channel; Toko offline saja requests none", async () => {
    const diajukan = await createItemFromImport(planned(), { salesChannel: "BOTH", olehUserId: null });
    const offline = await createItemFromImport(planned({ sku: skus[1], variants: [] }), { salesChannel: "OFFLINE" });
    const read = (id: string) =>
      prisma.item.findUniqueOrThrow({
        where: { id },
        select: { salesChannel: true, jubelioCreateRequestedAt: true, jubelioConfirmedPrice: true },
      });
    const a = await read(diajukan.id);
    expect(a.salesChannel).toBe("BOTH");
    expect(a.jubelioCreateRequestedAt).toBeInstanceOf(Date);
    expect(a.jubelioConfirmedPrice).toBeNull();
    expect(await prisma.jubelioOutbox.count({ where: { entityId: diajukan.id } })).toBe(0);
    expect(await read(offline.id)).toMatchObject({ salesChannel: "OFFLINE", jubelioCreateRequestedAt: null });
  });
});
