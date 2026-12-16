import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { prisma, seededId } from "@elorae/db";
import {
  createRequestFromWo,
  ensureRequestForWo,
  cancelRequestLines,
  convertLinesToPo,
  cancelOpenLinesForWo,
  getUncoveredShortages,
  releaseLinesOfCancelledPo,
  relinkPoItems,
  syncRequestForWo,
  unlinkPoItems,
} from "./mutations";
import { deriveRequestStatus } from "./status";
import { getWoShortages } from "./shortage";

const url = process.env.DATABASE_URL ?? "";
const isProd = url.includes(":3307") || url.includes("api.elorae.cloud");
const d = isProd ? describe.skip : describe;

describe("deriveRequestStatus", () => {
  it.each([
    [["OPEN", "CONVERTED"], "OPEN"],
    [["CONVERTED", "CANCELLED"], "CONVERTED"],
    [["CANCELLED", "CANCELLED"], "CANCELLED"],
    [["CONVERTED"], "CONVERTED"],
  ] as const)("%j -> %s", (lines, expected) => {
    expect(deriveRequestStatus([...lines])).toBe(expected);
  });
});

d("Request Item writers (test bed only)", () => {
  let tag = "";
  const ids = { user: "", supplierType: "", supplier: "", uom: "", fg: "", fabric: "", button: "", wo: "", wo2: "" };

  beforeEach(async () => {
    tag = `IRQ${Math.floor(Math.random() * 10_000_000)}`;
    ids.user = (await prisma.user.create({ data: { email: `${tag}@test.local`, name: "Test Admin" } })).id;
    ids.supplierType = (await prisma.supplierType.create({ data: { code: `ST-${tag}`, name: "Test Type" } })).id;
    ids.supplier = (await prisma.supplier.create({ data: { code: `SUP-${tag}`, name: "Test CMT", typeId: ids.supplierType } })).id;
    ids.uom = (await prisma.uOM.create({ data: { code: `U-${tag}`, nameId: "meter", nameEn: "meter" } })).id;
    const item = (sku: string, type: "FINISHED_GOOD" | "FABRIC" | "ACCESSORIES") =>
      prisma.item.create({ data: { sku: `${tag}-${sku}`, nameId: `${sku} ${tag}`, nameEn: sku, type, uomId: ids.uom, isActive: true } });
    ids.fg = (await item("FG", "FINISHED_GOOD")).id;
    ids.fabric = (await item("FAB", "FABRIC")).id;
    ids.button = (await item("BTN", "ACCESSORIES")).id;
    // No stock for either material, so a 10-piece WO is short 15 m fabric and 40 buttons.
    await prisma.consumptionRule.create({ data: { finishedGoodId: ids.fg, materialId: ids.fabric, qtyRequired: 1.5 } });
    await prisma.consumptionRule.create({ data: { finishedGoodId: ids.fg, materialId: ids.button, qtyRequired: 4 } });
    ids.wo = (
      await prisma.workOrder.create({
        data: {
          docNumber: `WO-${tag}`,
          vendorId: ids.supplier,
          finishedGoodId: ids.fg,
          plannedQty: 10,
          consumptionPlan: [],
          createdById: ids.user,
        },
      })
    ).id;
  });

  afterEach(async () => {
    // seededId refuses an unset id, so a failed fixture hook cannot turn these into whole-table deletes.
    if (ids.wo) {
      // By supplier, not by line: a voided PO's lines no longer point at it.
      const poIds = ids.supplier
        ? (await prisma.purchaseOrder.findMany({ where: { supplierId: seededId(ids.supplier) }, select: { id: true } })).map((p) => p.id)
        : [];
      const woIds = [ids.wo, ids.wo2].filter(Boolean);
      await prisma.itemRequestLine.deleteMany({ where: { request: { sourceWoId: { in: woIds.map(seededId) } } } });
      await prisma.itemRequest.deleteMany({ where: { sourceWoId: { in: woIds.map(seededId) } } });
      if (poIds.length > 0) {
        await prisma.pOStatusHistory.deleteMany({ where: { poId: { in: poIds.map(seededId) } } });
        await prisma.pOItem.deleteMany({ where: { poId: { in: poIds.map(seededId) } } });
        await prisma.purchaseOrder.deleteMany({ where: { id: { in: poIds.map(seededId) } } });
      }
      await prisma.workOrder.deleteMany({ where: { id: { in: woIds.map(seededId) } } });
    }
    if (ids.fg) await prisma.consumptionRule.deleteMany({ where: { finishedGoodId: seededId(ids.fg) } });
    const itemIds = [ids.fg, ids.fabric, ids.button].filter(Boolean);
    if (itemIds.length > 0) await prisma.item.deleteMany({ where: { id: { in: itemIds.map(seededId) } } });
    if (ids.uom) await prisma.uOM.deleteMany({ where: { id: seededId(ids.uom) } });
    if (ids.supplier) await prisma.supplier.deleteMany({ where: { id: seededId(ids.supplier) } });
    if (ids.supplierType) await prisma.supplierType.deleteMany({ where: { id: seededId(ids.supplierType) } });
    if (ids.user) await prisma.user.deleteMany({ where: { id: seededId(ids.user) } });
    Object.keys(ids).forEach((k) => (ids[k as keyof typeof ids] = ""));
  });

  async function linesOf(requestId: string) {
    return prisma.itemRequestLine.findMany({ where: { requestId }, orderBy: { qty: "asc" } });
  }

  it("raises one request with a line per short material, and returns it again on a second call", async () => {
    const first = await createRequestFromWo(ids.wo, ids.user);
    expect(first.created).toBe(true);
    expect(first.docNumber).toMatch(/^REQ\//);
    const lines = await linesOf(first.id);
    expect(lines.map((l) => [l.itemId, Number(l.qty), l.status])).toEqual([
      [ids.fabric, 15, "OPEN"],
      [ids.button, 40, "OPEN"],
    ]);

    const second = await createRequestFromWo(ids.wo, ids.user);
    expect(second).toEqual({ id: first.id, docNumber: first.docNumber, created: false });
  });

  it("allows a request from an ISSUED work order that still needs materials", async () => {
    await prisma.workOrder.update({ where: { id: ids.wo }, data: { status: "ISSUED" } });
    const req = await createRequestFromWo(ids.wo, ids.user);
    expect(req.created).toBe(true);
  });

  it("refuses a work order that no longer needs materials", async () => {
    await prisma.workOrder.update({ where: { id: ids.wo }, data: { status: "COMPLETED" } });
    await expect(createRequestFromWo(ids.wo, ids.user)).rejects.toThrow("masih membutuhkan bahan");
  });

  it("converts with a qty override capped at the request line qty", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const lines = await linesOf(req.id);
    const fabric = lines.find((l) => l.itemId === ids.fabric)!;
    const button = lines.find((l) => l.itemId === ids.button)!;
    const fabricQty = Number(fabric.qty);
    const po = await convertLinesToPo(
      {
        lineIds: [fabric.id, button.id],
        supplierId: ids.supplier,
        prices: { [fabric.id]: 45_000, [button.id]: 500 },
        qtys: { [fabric.id]: 10, [button.id]: Number(button.qty) },
      },
      ids.user,
    );
    const created = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id }, include: { items: true } });
    const byItem = new Map(created.items.map((i) => [i.itemId, Number(i.qty)]));
    expect(byItem.get(ids.fabric)).toBe(10);
    expect(byItem.get(ids.button)).toBe(Number(button.qty));
    const after = await linesOf(req.id);
    const convertedFabric = after.find((l) => l.id === fabric.id)!;
    expect(convertedFabric.status).toBe("CONVERTED");
    expect(Number(convertedFabric.qty)).toBe(10);
    const openFabric = after.find((l) => l.itemId === ids.fabric && l.status === "OPEN");
    expect(openFabric).toBeTruthy();
    expect(Number(openFabric!.qty)).toBe(Math.round((fabricQty - 10) * 100) / 100);
    await expect(
      convertLinesToPo(
        {
          lineIds: [fabric.id],
          supplierId: ids.supplier,
          prices: { [fabric.id]: 1 },
          qtys: { [fabric.id]: Number(fabric.qty) + 1 },
        },
        ids.user,
      ),
    ).rejects.toThrow("sudah diproses");
  });

  it("orders more than the request line when purchasing raises the qty; nothing stays open for it", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const fabric = (await linesOf(req.id)).find((l) => l.itemId === ids.fabric)!;
    const qty = Number(fabric.qty) + 5;
    const po = await convertLinesToPo(
      { lineIds: [fabric.id], supplierId: ids.supplier, prices: { [fabric.id]: 1 }, qtys: { [fabric.id]: qty } },
      ids.user,
    );
    const created = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id }, include: { items: true } });
    expect(created.items.map((i) => Number(i.qty))).toEqual([qty]);
    expect(created.status).toBe("DRAFT");
    expect((await linesOf(req.id)).filter((l) => l.itemId === ids.fabric).map((l) => l.status)).toEqual(["CONVERTED"]);
  });

  it("refuses two lines of one SKU at the same price on one PO", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const fabric = (await linesOf(req.id)).find((l) => l.itemId === ids.fabric)!;
    const extra = await prisma.itemRequestLine.create({ data: { requestId: req.id, itemId: ids.fabric, qty: 5, uomId: ids.uom } });
    await expect(
      convertLinesToPo({ lineIds: [fabric.id, extra.id], supplierId: ids.supplier, prices: {} }, ids.user),
    ).rejects.toThrow("terpilih dua kali dengan harga sama");
  });

  it("converts open lines into one DRAFT PO, links each line, and refuses a second conversion", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const lines = await linesOf(req.id);
    const prices = Object.fromEntries(lines.map((l) => [l.id, l.itemId === ids.fabric ? 45_000 : 500]));

    const po = await convertLinesToPo({ lineIds: lines.map((l) => l.id), supplierId: ids.supplier, prices }, ids.user);

    const created = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id }, include: { items: true } });
    expect(created.status).toBe("DRAFT");
    expect(created.items).toHaveLength(2);
    const after = await linesOf(req.id);
    expect(after.every((l) => l.status === "CONVERTED" && l.poId === po.id && l.poItemId)).toBe(true);
    const byItem = new Map(created.items.map((i) => [i.id, i]));
    for (const l of after) expect(byItem.get(l.poItemId!)?.itemId).toBe(l.itemId);
    expect((await prisma.itemRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("CONVERTED");

    await expect(
      convertLinesToPo({ lineIds: [after[0].id], supplierId: ids.supplier, prices }, ids.user)
    ).rejects.toThrow("sudah diproses");
  });

  it("cancels some lines, keeps the request open, and closes it once every line is done", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const [fabric, button] = await linesOf(req.id);

    await cancelRequestLines([fabric.id]);
    expect((await prisma.itemRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("OPEN");

    await convertLinesToPo({ lineIds: [button.id], supplierId: ids.supplier, prices: { [button.id]: 500 } }, ids.user);
    expect((await prisma.itemRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("CONVERTED");

    await expect(cancelRequestLines([button.id])).rejects.toThrow("sudah diproses");
  });

  it("does not request a gap already on a live PO, and requests it again once that PO is voided", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const lines = await linesOf(req.id);
    const po = await convertLinesToPo({ lineIds: lines.map((l) => l.id), supplierId: ids.supplier, prices: {} }, ids.user);

    await expect(createRequestFromWo(ids.wo, ids.user)).rejects.toThrow("belum dipesan");

    await prisma.$transaction(async (tx) => {
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: "CANCELLED" } });
      await releaseLinesOfCancelledPo(tx, po.id);
    });
    const released = await linesOf(req.id);
    expect(released.every((l) => l.status === "OPEN" && l.poId === null && l.poItemId === null)).toBe(true);
    expect((await prisma.itemRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("OPEN");
  });

  it("keeps one OPEN request per WO when a voided PO hands its lines back", async () => {
    const first = await createRequestFromWo(ids.wo, ids.user);
    const po = await convertLinesToPo(
      { lineIds: (await linesOf(first.id)).map((l) => l.id), supplierId: ids.supplier, prices: {} },
      ids.user
    );
    // The plan doubles: the PO covers half, so a second request takes the rest.
    await prisma.workOrder.update({ where: { id: ids.wo }, data: { plannedQty: 20 } });
    const second = await createRequestFromWo(ids.wo, ids.user);
    expect(second.created).toBe(true);

    await prisma.$transaction(async (tx) => {
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: "CANCELLED" } });
      await releaseLinesOfCancelledPo(tx, po.id);
    });

    const open = await prisma.itemRequest.findMany({ where: { sourceWoId: ids.wo, status: "OPEN" } });
    expect(open.map((r) => r.id)).toEqual([first.id]);
    expect((await linesOf(first.id)).filter((l) => l.status === "OPEN").map((l) => [l.itemId, Number(l.qty)])).toEqual([
      [ids.fabric, 30],
      [ids.button, 80],
    ]);
  });

  it("releases a converted line whose SKU a PO edit removed", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const po = await convertLinesToPo(
      { lineIds: (await linesOf(req.id)).map((l) => l.id), supplierId: ids.supplier, prices: {} },
      ids.user
    );
    await prisma.$transaction(async (tx) => {
      await unlinkPoItems(tx, po.id);
      await tx.pOItem.deleteMany({ where: { poId: po.id, itemId: ids.button } });
      await relinkPoItems(tx, po.id);
    });
    const lines = await linesOf(req.id);
    expect(lines.map((l) => [l.itemId, l.status, l.poId])).toEqual([
      [ids.fabric, "CONVERTED", po.id],
      [ids.button, "OPEN", null],
    ]);
  });

  it("keeps both lines on the PO when an edit merges two same-SKU items into one", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const fabric = (await linesOf(req.id)).find((l) => l.itemId === ids.fabric)!;
    const extra = await prisma.itemRequestLine.create({ data: { requestId: req.id, itemId: ids.fabric, qty: 5, uomId: ids.uom } });
    const po = await convertLinesToPo(
      { lineIds: [fabric.id, extra.id], supplierId: ids.supplier, prices: { [fabric.id]: 1, [extra.id]: 2 } },
      ids.user,
    );
    await prisma.$transaction(async (tx) => {
      await unlinkPoItems(tx, po.id);
      await tx.pOItem.deleteMany({ where: { poId: po.id } });
      await tx.pOItem.create({ data: { poId: po.id, itemId: ids.fabric, qty: 20, price: 0, uomId: ids.uom } });
      await relinkPoItems(tx, po.id);
    });
    const after = await prisma.itemRequestLine.findMany({ where: { id: { in: [fabric.id, extra.id] } } });
    expect(after.every((l) => l.status === "CONVERTED" && l.poId === po.id)).toBe(true);
    expect(after.filter((l) => l.poItemId).length).toBe(1);
  });

  it("raises a request at publish once, and not for a material purchasing cancelled", async () => {
    const ensure = () => prisma.$transaction((tx) => ensureRequestForWo(tx, ids.wo, ids.user));
    const first = await ensure();
    expect(first?.docNumber).toMatch(/^REQ\//);
    expect((await linesOf(first!.id)).map((l) => [l.itemId, Number(l.qty)])).toEqual([[ids.fabric, 15], [ids.button, 40]]);
    expect(await ensure()).toBeNull();
    expect(await prisma.itemRequest.count({ where: { sourceWoId: seededId(ids.wo) } })).toBe(1);

    await cancelRequestLines((await linesOf(first!.id)).map((l) => l.id));
    expect(await ensure()).toBeNull();
  });

  it("does not bring back a line purchasing cancelled when the request is synced", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const fabric = (await linesOf(req.id)).find((l) => l.itemId === ids.fabric)!;
    await cancelRequestLines([fabric.id]);
    await prisma.workOrder.update({ where: { id: ids.wo }, data: { plannedQty: 20 } });
    await prisma.$transaction((tx) => syncRequestForWo(tx, ids.wo));
    expect((await linesOf(req.id)).map((l) => [l.itemId, Number(l.qty), l.status])).toEqual([
      [ids.fabric, 15, "CANCELLED"],
      [ids.button, 80, "OPEN"],
    ]);
  });

  it("shares a cut PO line between the WOs on it instead of counting it once per WO", async () => {
    ids.wo2 = (
      await prisma.workOrder.create({
        data: { docNumber: `WO2-${tag}`, vendorId: ids.supplier, finishedGoodId: ids.fg, plannedQty: 10, consumptionPlan: [], createdById: ids.user },
      })
    ).id;
    const r1 = await createRequestFromWo(ids.wo, ids.user);
    const r2 = await createRequestFromWo(ids.wo2, ids.user);
    const fabricLines = await prisma.itemRequestLine.findMany({ where: { requestId: { in: [r1.id, r2.id] }, itemId: ids.fabric } });
    const po = await convertLinesToPo(
      {
        lineIds: fabricLines.map((l) => l.id),
        supplierId: ids.supplier,
        prices: Object.fromEntries(fabricLines.map((l, i) => [l.id, i + 1])),
      },
      ids.user,
    );
    // Two 15 m lines merged and cut to 20 m: the older request keeps 15, the newer gets the last 5.
    await prisma.$transaction(async (tx) => {
      await unlinkPoItems(tx, po.id);
      await tx.pOItem.deleteMany({ where: { poId: po.id } });
      await tx.pOItem.create({ data: { poId: po.id, itemId: ids.fabric, qty: 20, price: 0, uomId: ids.uom } });
      await relinkPoItems(tx, po.id);
    });
    const fabricGap = async (woId: string) => {
      const wo = await prisma.workOrder.findUniqueOrThrow({ where: { id: woId } });
      const gap = await getUncoveredShortages(prisma, woId, await getWoShortages(wo));
      return gap.find((g) => g.itemId === ids.fabric)?.shortage ?? 0;
    };
    expect(await fabricGap(ids.wo)).toBe(0);
    expect(await fabricGap(ids.wo2)).toBe(10);
  });

  it("resizes the OPEN request's lines when the WO plan changes", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    await prisma.workOrder.update({ where: { id: ids.wo }, data: { plannedQty: 20 } });
    await prisma.$transaction((tx) => syncRequestForWo(tx, ids.wo));
    expect((await linesOf(req.id)).map((l) => [l.itemId, Number(l.qty), l.status])).toEqual([
      [ids.fabric, 30, "OPEN"],
      [ids.button, 80, "OPEN"],
    ]);
  });

  it("cancels OPEN lines with their WO and refuses to buy for a cancelled WO", async () => {
    const req = await createRequestFromWo(ids.wo, ids.user);
    const lines = await linesOf(req.id);
    await prisma.workOrder.update({ where: { id: ids.wo }, data: { status: "CANCELLED" } });
    await expect(
      convertLinesToPo({ lineIds: [lines[0].id], supplierId: ids.supplier, prices: {} }, ids.user)
    ).rejects.toThrow("tidak membutuhkan bahan");

    await prisma.$transaction((tx) => cancelOpenLinesForWo(tx, ids.wo));
    expect((await linesOf(req.id)).every((l) => l.status === "CANCELLED")).toBe(true);
    expect((await prisma.itemRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("CANCELLED");
  });
});
