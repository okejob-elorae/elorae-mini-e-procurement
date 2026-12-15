import { prisma, type Prisma } from "@elorae/db";
import { generateDocNumber } from "@/lib/docNumber";
import { createPurchaseOrder } from "@/lib/purchase-orders/mutations";
import { hargaPo2dp, temukanBarisGanda } from "@/lib/purchase-orders/baris-ganda";
import { getWoShortages, woMasihButuhBahan, type WoShortage } from "./shortage";
import { deriveRequestStatus } from "./status";

/** A refusal the user can act on; its message is shown as-is. */
export class ItemRequestError extends Error {}

async function refreshHeaders(tx: Prisma.TransactionClient, requestIds: string[]) {
  for (const id of new Set(requestIds)) {
    const lines = await tx.itemRequestLine.findMany({ where: { requestId: id }, select: { status: true } });
    await tx.itemRequest.update({ where: { id }, data: { status: deriveRequestStatus(lines.map((l) => l.status)) } });
  }
}

type Db = Pick<Prisma.TransactionClient, "itemRequestLine" | "pOItem">;

/** PO statuses that still have goods on the way. */
const INBOUND_PO_STATUSES = ["DRAFT", "SUBMITTED", "PARTIAL"] as const;

/**
 * The WO's live shortage less what its converted request lines still have on order. A DRAFT PO
 * adds no stock, so without this netting every shortage already bought for would be requested again.
 */
export async function getUncoveredShortages(db: Db, woId: string, shortages: WoShortage[]): Promise<WoShortage[]> {
  if (shortages.length === 0) return [];
  const own = await db.itemRequestLine.findMany({
    where: { status: "CONVERTED", request: { sourceWoId: woId }, po: { status: { in: [...INBOUND_PO_STATUSES] } } },
    select: { poId: true },
  });
  const poIds = [...new Set(own.map((l) => l.poId).filter((id): id is string => !!id))];
  if (poIds.length === 0) return shortages;

  // Grouped per PO and SKU, not per linked item: a PO edit may merge, split or cut same-SKU lines.
  const key = (poId: string | null, itemId: string, variantSku: string | null) => `${poId}|${itemId}|${variantSku ?? ""}`;
  const stillComing = new Map<string, number>();
  const poItems = await db.pOItem.findMany({
    where: { poId: { in: poIds } },
    select: { poId: true, itemId: true, variantSku: true, qty: true, receivedQty: true },
  });
  // Received qty is already on hand, so it is in the live shortage; only the rest is still coming.
  for (const i of poItems) {
    const k = key(i.poId, i.itemId, i.variantSku);
    stillComing.set(k, (stillComing.get(k) ?? 0) + Math.max(0, Number(i.qty) - Number(i.receivedQty)));
  }

  // One PO can carry several WOs' lines. Hand out what is still coming oldest line first, so a cut
  // PO line is not counted in full by every WO on it.
  const onPos = await db.itemRequestLine.findMany({
    where: { status: "CONVERTED", poId: { in: poIds } },
    select: { itemId: true, variantSku: true, qty: true, poId: true, request: { select: { sourceWoId: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const inbound = new Map<string, number>();
  for (const l of onPos) {
    const k = key(l.poId, l.itemId, l.variantSku);
    const left = stillComing.get(k) ?? 0;
    const take = Math.min(Number(l.qty), left);
    stillComing.set(k, left - take);
    if (l.request.sourceWoId === woId) inbound.set(l.itemId, (inbound.get(l.itemId) ?? 0) + take);
  }
  return shortages
    .map((s) => ({ ...s, shortage: Math.round((s.shortage - (inbound.get(s.itemId) ?? 0)) * 100) / 100 }))
    .filter((s) => s.shortage > 0);
}

/**
 * Makes an OPEN request's OPEN lines match the gap: resize them, add lines for newly short
 * materials, and delete the ones no longer short (OPEN lines carry no PO link, and deleting keeps
 * CANCELLED meaning "purchasing cancelled it"). A material purchasing cancelled on this request is
 * not added back.
 */
async function syncOpenLines(tx: Prisma.TransactionClient, requestId: string, gap: WoShortage[]) {
  const lines = await tx.itemRequestLine.findMany({
    where: { requestId, status: { in: ["OPEN", "CANCELLED"] } },
    select: { id: true, itemId: true, qty: true, status: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const byItem = new Map(gap.map((g) => [g.itemId, g]));
  const cancelled = new Set(lines.filter((l) => l.status === "CANCELLED").map((l) => l.itemId));
  for (const line of lines.filter((l) => l.status === "OPEN")) {
    const g = byItem.get(line.itemId);
    if (!g) {
      await tx.itemRequestLine.delete({ where: { id: line.id } });
      continue;
    }
    byItem.delete(line.itemId);
    if (Number(line.qty) !== g.shortage) await tx.itemRequestLine.update({ where: { id: line.id }, data: { qty: g.shortage } });
  }
  for (const g of byItem.values()) {
    if (cancelled.has(g.itemId)) continue;
    await tx.itemRequestLine.create({ data: { requestId, itemId: g.itemId, qty: g.shortage, uomId: g.uomId } });
  }
  await refreshHeaders(tx, [requestId]);
}

const woSelect = {
  docNumber: true,
  status: true,
  finishedGoodId: true,
  plannedQty: true,
  outputMode: true,
  skuBreakdown: true,
  consumptionPlan: true,
  targetDate: true,
} as const;

async function lockWo(tx: Prisma.TransactionClient, woId: string) {
  await tx.$queryRaw`SELECT \`id\` FROM \`WorkOrder\` WHERE \`id\` = ${woId} FOR UPDATE`;
}

/**
 * Keeps one OPEN request per WO that still needs materials, sized to the uncovered gap: the
 * oldest OPEN request is synced, and OPEN lines on any later one are cancelled so purchasing
 * never sees the gap twice.
 */
async function normalizeWoRequests(tx: Prisma.TransactionClient, woId: string) {
  await lockWo(tx, woId);
  const wo = await tx.workOrder.findUnique({ where: { id: woId }, select: woSelect });
  if (!wo || !woMasihButuhBahan(wo.status)) return;
  const open = await tx.itemRequest.findMany({
    where: { sourceWoId: woId, status: "OPEN" },
    select: { id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (open.length === 0) return;
  const [keeper, ...extra] = open;
  if (extra.length > 0) {
    const extraIds = extra.map((r) => r.id);
    await tx.itemRequestLine.updateMany({ where: { requestId: { in: extraIds }, status: "OPEN" }, data: { status: "CANCELLED" } });
    await refreshHeaders(tx, extraIds);
  }
  await syncOpenLines(tx, keeper.id, await getUncoveredShortages(tx, woId, await getWoShortages(wo, tx)));
}

/**
 * Puts CONVERTED lines whose PO no longer carries them back in the purchasing queue: OPEN when
 * the WO still needs materials (or the request has no WO), CANCELLED when the WO moved on. Then
 * re-establishes one OPEN request per affected WO.
 */
async function releaseLines(tx: Prisma.TransactionClient, where: Prisma.ItemRequestLineWhereInput) {
  const lines = await tx.itemRequestLine.findMany({
    where: { ...where, status: "CONVERTED" },
    select: { id: true, requestId: true, request: { select: { sourceWoId: true, sourceWo: { select: { status: true } } } } },
  });
  if (lines.length === 0) return;
  for (const l of lines) {
    const reopen =
      !l.request.sourceWoId ||
      (!!l.request.sourceWo?.status && woMasihButuhBahan(l.request.sourceWo.status));
    await tx.itemRequestLine.update({
      where: { id: l.id },
      data: { status: reopen ? "OPEN" : "CANCELLED", poId: null, poItemId: null },
    });
  }
  await refreshHeaders(tx, lines.map((l) => l.requestId));
  const woIds = [...new Set(lines.map((l) => l.request.sourceWoId).filter((id): id is string => !!id))].sort();
  for (const woId of woIds) await normalizeWoRequests(tx, woId);
}

export type RequestLineOverride = { itemId: string; qty: number };

/**
 * Turns optional qty edits into the gap rows that will be written. Every override must name an
 * uncovered shortage item; qty must be > 0 and is capped at that item's uncovered shortage.
 * No overrides → the full uncovered gap.
 */
function resolveRequestGap(gap: WoShortage[], overrides: RequestLineOverride[] | undefined): WoShortage[] {
  if (overrides == null) return gap;
  // Empty selection syncs OPEN lines down to none (clear stale request after stock covers the gap).
  if (overrides.length === 0) return [];
  const byItem = new Map(gap.map((g) => [g.itemId, g]));
  const out: WoShortage[] = [];
  const seen = new Set<string>();
  for (const o of overrides) {
    if (seen.has(o.itemId)) continue;
    seen.add(o.itemId);
    const g = byItem.get(o.itemId);
    if (!g) throw new ItemRequestError("Bahan itu tidak termasuk kekurangan yang belum dipesan");
    if (!(o.qty > 0) || !Number.isFinite(o.qty)) {
      throw new ItemRequestError(`Qty ${g.itemName} harus lebih dari 0`);
    }
    const qty = Math.min(Math.round(o.qty * 100) / 100, g.shortage);
    if (!(qty > 0)) throw new ItemRequestError(`Qty ${g.itemName} harus lebih dari 0`);
    out.push({ ...g, shortage: qty });
  }
  if (out.length === 0) throw new ItemRequestError("Pilih minimal satu bahan untuk diminta");
  return out;
}

async function createOpenRequest(
  tx: Prisma.TransactionClient,
  wo: { id: string; docNumber: string; targetDate: Date | null },
  userId: string,
  wanted: WoShortage[],
) {
  const docNumber = await generateDocNumber("ITEMREQ", tx);
  return tx.itemRequest.create({
    data: {
      docNumber,
      sourceWoId: wo.id,
      neededBy: wo.targetDate,
      notes: `Kekurangan bahan ${wo.docNumber}`,
      createdById: userId,
      lines: { create: wanted.map((s) => ({ itemId: s.itemId, qty: s.shortage, uomId: s.uomId })) },
    },
    select: { id: true, docNumber: true },
  });
}

/**
 * Terbitkan (#576): short accessories do not hold the WO back, so its uncovered gap must be with
 * purchasing from that moment. Brings the OPEN request up to date, or creates one when the WO has
 * none. A material purchasing cancelled for this WO is not asked for again; the WO page still
 * offers it by hand. Returns the new request, null when none was needed. Runs in the caller's
 * transaction, with the WO row already locked.
 */
export async function ensureRequestForWo(tx: Prisma.TransactionClient, woId: string, userId: string) {
  await normalizeWoRequests(tx, woId);
  const wo = await tx.workOrder.findUnique({ where: { id: woId }, select: woSelect });
  if (!wo || !woMasihButuhBahan(wo.status)) return null;
  if ((await tx.itemRequest.count({ where: { sourceWoId: woId, status: "OPEN" } })) > 0) return null;
  const cancelled = await tx.itemRequestLine.findMany({
    where: { status: "CANCELLED", request: { sourceWoId: woId } },
    select: { itemId: true },
  });
  const skip = new Set(cancelled.map((l) => l.itemId));
  const gap = (await getUncoveredShortages(tx, woId, await getWoShortages(wo, tx))).filter((g) => !skip.has(g.itemId));
  if (gap.length === 0) return null;
  return createOpenRequest(tx, { id: woId, ...wo }, userId, gap);
}

/**
 * One request per WO that still needs materials, a line per short material not already on order.
 * Idempotent: an OPEN request for the WO is brought up to date and returned instead of a second one.
 * Optional `lines` let the WO dialog trim qtys (capped at the uncovered gap) before save.
 */
export async function createRequestFromWo(
  woId: string,
  userId: string,
  lines?: RequestLineOverride[],
) {
  return prisma.$transaction(async (tx) => {
    // Serializes a double click: the second caller sees the first one's request.
    await lockWo(tx, woId);
    const wo = await tx.workOrder.findUnique({ where: { id: woId }, select: woSelect });
    if (!wo) throw new ItemRequestError("Work Order tidak ditemukan");
    if (!woMasihButuhBahan(wo.status)) {
      throw new ItemRequestError("Request Item hanya bisa dibuat dari WO yang masih membutuhkan bahan");
    }

    const gap = await getUncoveredShortages(tx, woId, await getWoShortages(wo, tx));
    const wanted = resolveRequestGap(gap, lines);
    const existing = await tx.itemRequest.findFirst({
      where: { sourceWoId: woId, status: "OPEN" },
      select: { id: true, docNumber: true },
    });
    if (existing) {
      await syncOpenLines(tx, existing.id, wanted);
      return { ...existing, created: false };
    }
    if (wanted.length === 0) throw new ItemRequestError("Tidak ada kekurangan bahan yang belum dipesan untuk WO ini");

    const request = await createOpenRequest(tx, { id: woId, ...wo }, userId, wanted);
    return { ...request, created: true };
  });
}

/**
 * After a WO edit, in the edit's own transaction (WO row already locked): brings its OPEN request's
 * lines in line with the new plan before a conversion can claim the old qtys. No request, no-op.
 */
export async function syncRequestForWo(tx: Prisma.TransactionClient, woId: string) {
  await normalizeWoRequests(tx, woId);
}

/**
 * A cancelled WO needs nothing bought: its OPEN request lines are cancelled with it. Call after
 * locking the WO row, the lock convert takes, so a conversion in flight finishes first.
 */
export async function cancelOpenLinesForWo(tx: Prisma.TransactionClient, woId: string) {
  const open = await tx.itemRequestLine.findMany({
    where: { status: "OPEN", request: { sourceWoId: woId } },
    select: { id: true, requestId: true },
  });
  if (open.length === 0) return;
  await tx.itemRequestLine.updateMany({ where: { id: { in: open.map((l) => l.id) } }, data: { status: "CANCELLED" } });
  await refreshHeaders(tx, open.map((l) => l.requestId));
}

/** A voided PO returns its request lines to the purchasing queue. Callers only void POs with no receipts. */
export async function releaseLinesOfCancelledPo(tx: Prisma.TransactionClient, poId: string) {
  await releaseLines(tx, { poId });
}

/** `updatePO` replaces every PO item; call before it deletes them, so the unique link is free. */
export async function unlinkPoItems(tx: Prisma.TransactionClient, poId: string) {
  await tx.itemRequestLine.updateMany({ where: { poId }, data: { poItemId: null } });
}

/**
 * After `updatePO` recreated the items: each linked line takes the first unused item of the same
 * SKU. A line whose SKU the edit removed from the PO is released back to the purchasing queue; one
 * whose SKU is still there but merged into a sibling's item stays CONVERTED on the PO, unlinked.
 */
export async function relinkPoItems(tx: Prisma.TransactionClient, poId: string) {
  const lines = await tx.itemRequestLine.findMany({
    where: { poId },
    select: { id: true, itemId: true, variantSku: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (lines.length === 0) return;
  const items = await tx.pOItem.findMany({ where: { poId }, select: { id: true, itemId: true, variantSku: true } });
  const sameSku = (i: (typeof items)[number], line: (typeof lines)[number]) =>
    i.itemId === line.itemId && (i.variantSku ?? "") === line.variantSku;
  const unused = [...items];
  const dropped: string[] = [];
  for (const line of lines) {
    const at = unused.findIndex((i) => sameSku(i, line));
    if (at < 0) {
      if (!items.some((i) => sameSku(i, line))) dropped.push(line.id);
      continue;
    }
    await tx.itemRequestLine.update({ where: { id: line.id }, data: { poItemId: unused.splice(at, 1)[0].id } });
  }
  if (dropped.length > 0) await releaseLines(tx, { id: { in: dropped } });
}

export async function cancelRequestLines(lineIds: string[]) {
  if (lineIds.length === 0) throw new ItemRequestError("Pilih baris yang akan dibatalkan");
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.itemRequestLine.updateMany({
      where: { id: { in: lineIds }, status: "OPEN" },
      data: { status: "CANCELLED" },
    });
    if (claimed.count !== lineIds.length) throw new ItemRequestError("Sebagian baris sudah diproses, muat ulang halaman");
    const lines = await tx.itemRequestLine.findMany({ where: { id: { in: lineIds } }, select: { requestId: true } });
    await refreshHeaders(tx, lines.map((l) => l.requestId));
  });
}

export type ConvertInput = {
  lineIds: string[];
  supplierId: string;
  /** Price per line id. */
  prices: Record<string, number>;
  /** Optional PO qty per line id; capped at the request line qty, must be > 0. */
  qtys?: Record<string, number>;
  etaDate?: Date | null;
};

function resolveConvertQty(lineId: string, requestQty: number, qtys?: Record<string, number>): number {
  const raw = qtys?.[lineId];
  if (raw === undefined) return requestQty;
  if (!(raw > 0) || !Number.isFinite(raw)) {
    throw new ItemRequestError("Qty PO harus lebih dari 0");
  }
  // #588: PO qty may exceed the request; no ceiling. Partial buy still splits below.
  const qty = Math.round(raw * 100) / 100;
  if (!(qty > 0)) throw new ItemRequestError("Qty PO harus lebih dari 0");
  return qty;
}

/** Turns OPEN request lines into one DRAFT purchase order and links each line to its PO item. */
export async function convertLinesToPo(input: ConvertInput, userId: string) {
  const lineIds = [...new Set(input.lineIds)];
  if (lineIds.length === 0) throw new ItemRequestError("Pilih baris yang akan dibuat PO");

  return prisma.$transaction(
    async (tx) => {
      // Lock the source WOs first (the lock cancelWorkOrder takes), in id order so two
      // conversions cannot deadlock. A WO cancelled meanwhile has already cancelled its OPEN lines.
      const sources = await tx.itemRequestLine.findMany({
        where: { id: { in: lineIds } },
        select: { request: { select: { sourceWoId: true } } },
      });
      const woIds = [...new Set(sources.map((l) => l.request.sourceWoId).filter((id): id is string => !!id))].sort();
      for (const woId of woIds) await lockWo(tx, woId);

      // Claim first: a line another user converts or cancels meanwhile fails the count check.
      const claimed = await tx.itemRequestLine.updateMany({
        where: { id: { in: lineIds }, status: "OPEN" },
        data: { status: "CONVERTED" },
      });
      if (claimed.count !== lineIds.length) throw new ItemRequestError("Sebagian baris sudah diproses, muat ulang halaman");

      const lines = await tx.itemRequestLine.findMany({
        where: { id: { in: lineIds } },
        select: {
          id: true,
          requestId: true,
          itemId: true,
          variantSku: true,
          qty: true,
          uomId: true,
          item: { select: { sku: true } },
          request: { select: { docNumber: true, sourceWo: { select: { docNumber: true, status: true } } } },
        },
        orderBy: { createdAt: "asc" },
      });
      // Refuse only when the source WO no longer needs materials (completed / cancelled).
      const movedOn = lines.find(
        (l) => l.request.sourceWo && !woMasihButuhBahan(l.request.sourceWo.status),
      )?.request.sourceWo;
      if (movedOn) {
        throw new ItemRequestError(
          `${movedOn.docNumber} sudah tidak membutuhkan bahan, batalkan baris request-nya`,
        );
      }
      const poQtys = lines.map((l) => ({
        line: l,
        qty: resolveConvertQty(l.id, Number(l.qty), input.qtys),
      }));
      // #593: same SKU at the same price is refused, never merged silently; a different price is
      // allowed here and confirmed when the PO is submitted.
      const { hargaSama } = temukanBarisGanda(
        poQtys.map(({ line: l }, idx) => ({
          itemId: l.itemId,
          variantSku: l.variantSku,
          price: input.prices[l.id] ?? 0,
          baris: idx + 1,
          label: l.variantSku?.trim() || l.item.sku,
        })),
      );
      if (hargaSama.length > 0) {
        const p = hargaSama[0]!;
        const dok = [...new Set([p.barisA, p.barisB].map((b) => poQtys[b - 1]!.line.request.docNumber))].join(" dan ");
        throw new ItemRequestError(
          `SKU ${p.label} terpilih dua kali dengan harga sama (${dok}). Buat PO-nya terpisah, atau pilih satu baris dan naikkan qty-nya.`,
        );
      }
      const po = await createPurchaseOrder(
        {
          supplierId: input.supplierId,
          etaDate: input.etaDate ?? undefined,
          notes: `Dari ${[...new Set(lines.map((l) => l.request.docNumber))].join(", ")}`,
          ppnMode: "INCLUSIVE",
          items: poQtys.map(({ line: l, qty }) => ({
            itemId: l.itemId,
            variantSku: l.variantSku || undefined,
            qty,
            price: input.prices[l.id] ?? 0,
            ppnIncluded: true,
            uomId: l.uomId,
            notes: l.request.docNumber,
          })),
        },
        userId,
        { tx }
      );

      // Match on the PO qty we just wrote (override or request qty) — not the request line qty alone.
      // A partial buy shrinks the CONVERTED line to the PO qty and leaves an OPEN remainder so the
      // leftover stays purchasable without a hidden Update Request step.
      const unused = [...po.items];
      for (const { line, qty } of poQtys) {
        const requestQty = Number(line.qty);
        const remainder = Math.round((requestQty - qty) * 100) / 100;
        const at = unused.findIndex(
          (i) =>
            i.itemId === line.itemId &&
            (i.variantSku ?? "") === (line.variantSku ?? "") &&
            Number(i.qty) === qty &&
            hargaPo2dp(Number(i.price)) === hargaPo2dp(input.prices[line.id] ?? 0),
        );
        const poItem = at >= 0 ? unused.splice(at, 1)[0] : null;
        await tx.itemRequestLine.update({
          where: { id: line.id },
          data: {
            poId: po.id,
            poItemId: poItem?.id ?? null,
            ...(remainder > 0 ? { qty } : {}),
          },
        });
        if (remainder > 0) {
          await tx.itemRequestLine.create({
            data: {
              requestId: line.requestId,
              itemId: line.itemId,
              variantSku: line.variantSku ?? "",
              qty: remainder,
              uomId: line.uomId,
              status: "OPEN",
            },
          });
        }
      }
      await refreshHeaders(tx, lines.map((l) => l.requestId));
      return { id: po.id, docNumber: po.docNumber };
    },
    { timeout: 20_000 }
  );
}
