import { Decimal } from "decimal.js";
import { prisma, usePostgres } from "@elorae/db";
import { generateDocNumber } from "@/lib/docNumber";
import { runSerializable } from "@/lib/db/tx-retry";
import { capNotificationText } from "@/lib/notifications/text";
import { catatJejak, JEJAK } from "@/lib/receivables/jejak";
import { assertLinesVariantSkusMatchItemDefinitions } from "@/lib/items/validate-variant-lines";
import { toReceiptRefusal, type ReceiptRefusalCode } from "@/lib/inventory/receipt-refusal";
import { hitungPpnMasukanGrn } from "@/lib/finance/pajak/grn-ppn";
import { recomputePaymentDueDate } from "@/lib/purchase-orders/payment-due";
import { alasanTolakPenerimaanPo } from "@/lib/purchase-orders/penerimaan";
import { computeActualLeadDays } from "@/lib/leadtime/calculations";
import { cariBarisStok } from "@/lib/inventory/costing";
import { getEffectiveHPPForItem } from "@/app/actions/hpp";
import { bacaBarisDasarGrn, prosesBarisGrn } from "./grn-proses";
import {
  bangunBarisTerimaDariPo,
  bentukFormDariBarisTersimpan,
  hitungKelebihanTerhadapPosted,
} from "./bangun-baris-terima";
import { statusPoDariBaris } from "./status-po";

/**
 * Owner decisions on a held over-receipt GRN (#597). Nothing posted until
 * SETUJUI / SETUJUI_RETUR; TOLAK records decline with no stock movement.
 * Approval re-allocates against the PO as it is now (posted qty only).
 */

export const GRN_OVER_RECEIVE_PENDING = "GRN_OVER_RECEIVE_PENDING";

export function susunKabarGrnDitahan(a: {
  docNumber: string;
  namaPemasok: string;
}): { title: string; message: string } {
  return {
    title: capNotificationText(`GRN ${a.docNumber} menunggu persetujuan terima-lebih`),
    message: capNotificationText(
      `${a.namaPemasok}: penerimaan ${a.docNumber} melebihi toleransi. Belum masuk stok sampai pemilik memutuskan.`,
    ),
  };
}

export type KeputusanGrnDitahan = "SETUJUI" | "SETUJUI_RETUR" | "TOLAK";

export type KodeGalatGrnDitahan =
  | "TIDAK_DITEMUKAN"
  | "BUKAN_DITAHAN"
  | "SUDAH_DIPUTUSKAN"
  | "KEPUTUSAN_TIDAK_SAH"
  | "PO_DIBATALKAN"
  | "PO_DITUTUP"
  | "PO_TIDAK_DITEMUKAN"
  | "ALASAN_WAJIB"
  | "KELEBIHAN_NOL"
  | ReceiptRefusalCode;

export type HasilPutuskanGrnDitahan =
  | { ok: true; barang: string[]; docNumber: string; poId: string; vendorReturnId?: string }
  | { ok: false; kode: KodeGalatGrnDitahan; detail?: string };

class Tolak extends Error {
  constructor(public kode: KodeGalatGrnDitahan) {
    super(kode);
  }
}

async function nilaiBarisReturSepertiCreate(
  tx: Parameters<Parameters<typeof runSerializable>[0]>[0],
  line: { type: string; itemId: string; variantSku: string | null; qty: number },
): Promise<number> {
  if (line.type === "FG_REJECT") {
    const hpp = await getEffectiveHPPForItem(line.itemId);
    const avgCost = hpp?.materialCostPerUnit ?? hpp?.avgCostPerUnit ?? 0;
    return avgCost * line.qty;
  }
  const inventory = await cariBarisStok(tx, line.itemId, line.variantSku ?? null);
  const avgCost = inventory ? new Decimal(inventory.avgCost.toString()) : new Decimal(0);
  return avgCost.mul(line.qty).toNumber();
}

export async function putuskanGrnDitahan(i: {
  grnId: string;
  keputusan: unknown;
  alasan?: string | null;
  olehUserId: string;
}): Promise<HasilPutuskanGrnDitahan> {
  if (i.keputusan !== "SETUJUI" && i.keputusan !== "SETUJUI_RETUR" && i.keputusan !== "TOLAK") {
    return { ok: false, kode: "KEPUTUSAN_TIDAK_SAH" };
  }
  if (i.keputusan === "TOLAK" && !(i.alasan ?? "").trim()) {
    return { ok: false, kode: "ALASAN_WAJIB" };
  }
  try {
    return await runSerializable(
      async (tx): Promise<HasilPutuskanGrnDitahan> => {
        if (usePostgres()) await tx.$queryRaw`SELECT "id" FROM "GRN" WHERE "id" = ${i.grnId} FOR UPDATE`;
        else await tx.$queryRaw`SELECT \`id\` FROM \`GRN\` WHERE \`id\` = ${i.grnId} FOR UPDATE`;

        const g = await tx.gRN.findUnique({
          where: { id: i.grnId },
          select: {
            id: true,
            docNumber: true,
            poId: true,
            supplierId: true,
            items: true,
            heldForApproval: true,
            requiresOwnerApproval: true,
            ownerApprovedAt: true,
            ownerDeclinedAt: true,
            grnDate: true,
          },
        });
        if (!g) return { ok: false, kode: "TIDAK_DITEMUKAN" };
        if (!g.heldForApproval) return { ok: false, kode: "BUKAN_DITAHAN" };
        if (g.ownerApprovedAt != null || g.ownerDeclinedAt != null) {
          return { ok: false, kode: "SUDAH_DIPUTUSKAN" };
        }
        if (!g.poId) return { ok: false, kode: "PO_TIDAK_DITEMUKAN" };

        if (usePostgres()) {
          await tx.$queryRaw`SELECT "id" FROM "PurchaseOrder" WHERE "id" = ${g.poId} FOR UPDATE`;
        } else {
          await tx.$queryRaw`SELECT \`id\` FROM \`PurchaseOrder\` WHERE \`id\` = ${g.poId} FOR UPDATE`;
        }

        const po = await tx.purchaseOrder.findUnique({
          where: { id: g.poId },
          select: { status: true, createdAt: true, actualLeadDays: true },
        });
        if (!po) return { ok: false, kode: "PO_TIDAK_DITEMUKAN" };

        const kini = new Date();

        // Tolak is always possible even if the PO was cancelled/closed meanwhile.
        if (i.keputusan === "TOLAK") {
          const alasan = (i.alasan ?? "").trim();
          const cas = await tx.gRN.updateMany({
            where: {
              id: g.id,
              heldForApproval: true,
              ownerApprovedAt: null,
              ownerDeclinedAt: null,
            },
            data: {
              heldForApproval: false,
              requiresOwnerApproval: false,
              ownerDeclinedAt: kini,
              ownerDeclinedById: i.olehUserId,
              ownerDeclineReason: alasan,
            },
          });
          if (cas.count !== 1) throw new Tolak("SUDAH_DIPUTUSKAN");
          await recomputePaymentDueDate(tx, g.poId);
          await catatJejak(tx, {
            userId: i.olehUserId,
            action: JEJAK.GRN_TERIMA_LEBIH_DITOLAK,
            entityType: "GRN",
            entityId: g.id,
            changes: {
              before: { heldForApproval: true },
              after: { heldForApproval: false, ownerDeclinedAt: kini.toISOString(), alasan },
            },
            metadata: { docNumber: g.docNumber },
          });
          return { ok: true, barang: [], docNumber: g.docNumber, poId: g.poId };
        }

        const tolakPo = alasanTolakPenerimaanPo(po.status);
        if (tolakPo === "PO_DIBATALKAN") return { ok: false, kode: "PO_DIBATALKAN" };
        if (tolakPo === "PO_DITUTUP") return { ok: false, kode: "PO_DITUTUP" };

        const tersimpan = bacaBarisDasarGrn(g.items);
        const formLines = bentukFormDariBarisTersimpan(tersimpan);
        await assertLinesVariantSkusMatchItemDefinitions(
          tx.item,
          formLines.map((b) => ({ itemId: b.itemId, variantSku: b.variantSku })),
        );

        const poItems = await tx.pOItem.findMany({
          where: { poId: g.poId },
          select: {
            id: true,
            itemId: true,
            variantSku: true,
            qty: true,
            receivedQty: true,
            price: true,
            lineNo: true,
            createdAt: true,
          },
          orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        });

        const kelebihan = hitungKelebihanTerhadapPosted(formLines, poItems);
        if (i.keputusan === "SETUJUI_RETUR" && kelebihan.length === 0) {
          return { ok: false, kode: "KELEBIHAN_NOL" };
        }

        const bangun = await bangunBarisTerimaDariPo(tx, {
          poId: g.poId,
          formLines,
          poItems,
          tanggal: g.grnDate,
          cekTerimaLebih: false,
        });

        const ppnMasukan = await hitungPpnMasukanGrn(tx, {
          poId: g.poId,
          baris: bangun.baseItems.map((p) => ({
            itemId: p.itemId,
            variantSku: p.variantSku,
            nilai: p.totalCost,
          })),
          tanggal: g.grnDate,
        });

        const cas = await tx.gRN.updateMany({
          where: {
            id: g.id,
            heldForApproval: true,
            ownerApprovedAt: null,
            ownerDeclinedAt: null,
          },
          data: {
            heldForApproval: false,
            requiresOwnerApproval: false,
            ownerApprovedAt: kini,
            ownerApprovedById: i.olehUserId,
            items: JSON.stringify(bangun.baseItems),
            totalAmount: bangun.totalAmount.toNumber(),
            ppnAmount: ppnMasukan.ppn,
          },
        });
        if (cas.count !== 1) throw new Tolak("SUDAH_DIPUTUSKAN");

        await prosesBarisGrn(tx, {
          grn: { id: g.id, docNumber: g.docNumber },
          baseItems: bangun.baseItems,
          unitCostPerLine: bangun.unitCostPerLine,
          kenaPpn: ppnMasukan.kenaPpn,
          userId: i.olehUserId,
        });

        for (const [poItemId, qty] of bangun.qtyNaikPerPoItem) {
          if (qty.lte(0)) continue;
          await tx.pOItem.update({
            where: { id: poItemId },
            data: { receivedQty: { increment: qty.toNumber() } },
          });
        }

        const poItemsAfter = await tx.pOItem.findMany({ where: { poId: g.poId } });
        const newStatus = statusPoDariBaris(poItemsAfter);
        await tx.purchaseOrder.update({
          where: { id: g.poId },
          data: {
            status: newStatus,
            ...(po.actualLeadDays == null
              ? { actualLeadDays: computeActualLeadDays(po.createdAt, g.grnDate) }
              : {}),
          },
        });
        await tx.pOStatusHistory.create({
          data: {
            poId: g.poId,
            status: newStatus,
            changedById: i.olehUserId,
            notes: `GRN owner-approved: ${g.docNumber}`,
          },
        });
        await recomputePaymentDueDate(tx, g.poId);

        let vendorReturnId: string | undefined;
        if (i.keputusan === "SETUJUI_RETUR") {
          const lines = [];
          for (const k of kelebihan) {
            const type =
              k.itemType === "FABRIC"
                ? "FABRIC"
                : k.itemType === "FINISHED_GOOD"
                  ? "FG_REJECT"
                  : "ACCESSORIES";
            const costValue = await nilaiBarisReturSepertiCreate(tx, {
              type,
              itemId: k.itemId,
              variantSku: k.variantSku,
              qty: k.qty,
            });
            lines.push({
              type,
              itemId: k.itemId,
              variantSku: k.variantSku,
              qty: k.qty,
              costValue,
            });
          }
          const totalValue = lines.reduce((s, l) => s.plus(l.costValue), new Decimal(0));
          const docNumber = await generateDocNumber("RET", tx);
          const ret = await tx.vendorReturn.create({
            data: {
              docNumber,
              grnId: g.id,
              vendorId: g.supplierId,
              lines: JSON.stringify(lines),
              totalItems: lines.length,
              totalValue: totalValue.toNumber(),
              createdById: i.olehUserId,
            },
          });
          vendorReturnId = ret.id;
        }

        await catatJejak(tx, {
          userId: i.olehUserId,
          action:
            i.keputusan === "SETUJUI_RETUR"
              ? JEJAK.GRN_TERIMA_LEBIH_DISETUJUI_RETUR
              : JEJAK.GRN_TERIMA_LEBIH_DISETUJUI,
          entityType: "GRN",
          entityId: g.id,
          changes: {
            before: { heldForApproval: true },
            after: {
              heldForApproval: false,
              ownerApprovedAt: kini.toISOString(),
              keputusan: i.keputusan,
              vendorReturnId: vendorReturnId ?? null,
            },
          },
          metadata: { docNumber: g.docNumber },
        });

        return {
          ok: true,
          barang: [...new Set(bangun.baseItems.map((b) => b.itemId))],
          docNumber: g.docNumber,
          poId: g.poId,
          ...(vendorReturnId ? { vendorReturnId } : {}),
        };
      },
      { timeout: 30_000 },
    );
  } catch (e) {
    if (e instanceof Tolak) return { ok: false, kode: e.kode };
    const r = toReceiptRefusal(e);
    if (r) return { ok: false, kode: r.code, ...(r.detail ? { detail: r.detail } : {}) };
    throw e;
  }
}

export async function hitungGrnDitahanMenunggu(): Promise<number> {
  return prisma.gRN.count({
    where: { heldForApproval: true, ownerDeclinedAt: null, ownerApprovedAt: null },
  });
}

/** Excess labels for owner-decision UI (posted capacity only). */
export async function bacaKelebihanGrnDitahan(grnId: string): Promise<
  Array<{ itemId: string; variantSku: string | null; qty: number; label: string }>
> {
  const g = await prisma.gRN.findUnique({
    where: { id: grnId },
    select: { items: true, poId: true, heldForApproval: true },
  });
  if (!g?.poId || !g.heldForApproval) return [];
  const formLines = bentukFormDariBarisTersimpan(bacaBarisDasarGrn(g.items));
  const poItems = await prisma.pOItem.findMany({
    where: { poId: g.poId },
    select: {
      id: true,
      itemId: true,
      variantSku: true,
      qty: true,
      receivedQty: true,
      price: true,
      lineNo: true,
      createdAt: true,
    },
  });
  const itemIds = [...new Set(formLines.map((f) => f.itemId))];
  const items = await prisma.item.findMany({
    where: { id: { in: itemIds } },
    select: { id: true, sku: true, nameId: true },
  });
  const nama = new Map(items.map((it) => [it.id, `${it.sku} ${it.nameId}`]));
  return hitungKelebihanTerhadapPosted(formLines, poItems).map((k) => ({
    itemId: k.itemId,
    variantSku: k.variantSku,
    qty: k.qty,
    label: [nama.get(k.itemId) ?? k.itemId, k.variantSku].filter(Boolean).join(" · "),
  }));
}
