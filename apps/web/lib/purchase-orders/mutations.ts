import { prisma, type Prisma } from "@elorae/db";
import { generateDocNumber } from "@/lib/docNumber";
import { poSchema } from "@/lib/validations";
import { assertLinesVariantSkusMatchItemDefinitions } from "@/lib/items/validate-variant-lines";
import { resolvePoLeadTimeFields } from "@/lib/leadtime/po-snapshot";
import { resolveCreatePaymentTerms } from "@/lib/purchase-orders/payment-terms";
import { recomputePaymentDueDate } from "@/lib/purchase-orders/payment-due";
import { getPpnRatePercent } from "@/app/actions/settings/ppn";
import {
  bulatkanTarifPpn,
  hitungTotalPo,
  modeDariBarisSeragam,
  ppnIncludedDariMode,
  type PoPpnModeValue,
} from "@/lib/purchase-orders/ppn";
import { temukanBarisGanda, type PasanganGanda } from "@/lib/purchase-orders/baris-ganda";
import { pastikanTahapAda } from "@/lib/purchase-orders/tahap";
import type { z } from "zod";

export type POFormData = z.infer<typeof poSchema>;

export type OfflinePOCreatePayload = {
  supplierId: string;
  etaDate?: Date | string | null;
  paymentDueDate?: Date | string | null;
  paymentTermsDays?: number | null;
  notes?: string;
  terms?: string;
  /** Tahap produksi PO ini, bila dibuat dari ruang kerja tahap. */
  planStageId?: string | null;
  ppnMode?: PoPpnModeValue | null;
  items: Array<{
    itemId: string;
    variantSku?: string | null;
    qty: number;
    price: number;
    ppnIncluded?: boolean;
    uomId?: string;
    notes?: string | null;
  }>;
};

export class PurchaseOrderDocNumberExistsError extends Error {
  readonly code = "DOC_NUMBER_EXISTS" as const;
  constructor(readonly docNumber: string) {
    super(`Purchase order docNumber already exists: ${docNumber}`);
    this.name = "PurchaseOrderDocNumberExistsError";
  }
}

export type KodeTolakTulisPo =
  | "PPN_CAMPUR"
  | "SKU_GANDA_HARGA_SAMA"
  | "SKU_GANDA_BUTUH_KONFIRMASI";

export class PoWriterError extends Error {
  constructor(
    readonly code: KodeTolakTulisPo,
    readonly pasangan?: PasanganGanda[],
  ) {
    super(code);
    this.name = "PoWriterError";
  }
}

export function resolvePpnModeForWrite(
  ppnMode: PoPpnModeValue | null | undefined,
  items: readonly { ppnIncluded: boolean }[],
  opts?: { allowMixedAsNull?: boolean },
): PoPpnModeValue | null {
  if (ppnMode === "INCLUSIVE" || ppnMode === "EXCLUSIVE" || ppnMode === "NONE") return ppnMode;
  const derived = modeDariBarisSeragam(items);
  if (derived) return derived;
  if (opts?.allowMixedAsNull) return null;
  throw new PoWriterError("PPN_CAMPUR");
}

export function assertTidakAdaSkuGandaHargaSama(
  items: readonly {
    itemId: string;
    variantSku?: string | null;
    price: number;
    label?: string;
  }[],
) {
  const baris = items.map((i, idx) => ({
    itemId: i.itemId,
    variantSku: i.variantSku,
    price: i.price,
    baris: idx + 1,
    label: i.label,
  }));
  const { hargaSama } = temukanBarisGanda(baris);
  if (hargaSama.length > 0) throw new PoWriterError("SKU_GANDA_HARGA_SAMA", hargaSama);
}

/** Full PO create (backoffice) — matches createPO action transaction */
export async function createPurchaseOrder(
  data: POFormData,
  userId: string,
  options?: {
    applyLeadTime?: boolean;
    tx?: Prisma.TransactionClient;
    allowMixedPpnAsNull?: boolean;
    /** Use this number instead of the next generated one. */
    docNumber?: string;
  },
) {
  const validated = poSchema.parse(data);
  const applyLeadTime = options?.applyLeadTime !== false;
  const forcedDocNumber = options?.docNumber?.trim() || null;
  const ppnMode = resolvePpnModeForWrite(validated.ppnMode, validated.items, {
    allowMixedAsNull: options?.allowMixedPpnAsNull,
  });
  assertTidakAdaSkuGandaHargaSama(validated.items);

  // Tarif dibekukan di PO: ganti tarif di Pengaturan tidak mengubah PO yang sudah ada.
  // Dibulatkan ke presisi kolom supaya PPN yang disimpan = PPN yang dihitung ulang saat PO disunting.
  const ppnRatePercent = bulatkanTarifPpn(await getPpnRatePercent());
  const itemsStamped = validated.items.map((i) => ({
    ...i,
    ppnIncluded: ppnMode == null ? i.ppnIncluded : ppnIncludedDariMode(ppnMode),
  }));

  // `tx` lets a caller (Request Item → PO) create the PO inside its own transaction.
  const run = async (tx: Prisma.TransactionClient) => {
    await assertLinesVariantSkusMatchItemDefinitions(tx.item, itemsStamped);
    if (validated.planStageId) await pastikanTahapAda(tx, validated.planStageId);

    let docNumber: string;
    if (forcedDocNumber) {
      const clash = await tx.purchaseOrder.findUnique({
        where: { docNumber: forcedDocNumber },
        select: { id: true },
      });
      if (clash) throw new PurchaseOrderDocNumberExistsError(forcedDocNumber);
      docNumber = forcedDocNumber;
    } else {
      docNumber = await generateDocNumber("PO", tx);
    }
    const total = hitungTotalPo(itemsStamped, ppnRatePercent, { ppnMode });

    let etaDate = validated.etaDate ?? null;
    let chainSnapshot: object | null = null;
    let chainTotalDays: number | null = null;

    if (applyLeadTime) {
      const lt = await resolvePoLeadTimeFields(
        tx,
        validated.supplierId,
        itemsStamped,
        etaDate,
      );
      chainSnapshot = lt.chainSnapshot;
      chainTotalDays = lt.chainTotalDays;
      etaDate = lt.etaDate ?? null;
    }

    const supplier = await tx.supplier.findUnique({
      where: { id: validated.supplierId },
      select: { paymentTermsDays: true },
    });
    const paymentTermsDays = resolveCreatePaymentTerms(
      validated.paymentTermsDays,
      supplier?.paymentTermsDays ?? null,
    );

    const created = await tx.purchaseOrder.create({
      data: {
        docNumber,
        supplierId: validated.supplierId,
        etaDate,
        paymentTermsDays,
        paymentDueDate: paymentTermsDays == null ? validated.paymentDueDate ?? undefined : null,
        notes: validated.notes,
        terms: validated.terms,
        planStageId: validated.planStageId ?? null,
        totalAmount: total.subtotal,
        taxAmount: total.taxAmount,
        grandTotal: total.grandTotal,
        ppnRatePercent,
        ppnMode,
        createdById: userId,
        chainSnapshot: chainSnapshot ?? undefined,
        chainTotalDays: chainTotalDays ?? undefined,
        items: {
          create: itemsStamped.map((i, idx) => ({
            itemId: i.itemId,
            variantSku: i.variantSku?.trim() || null,
            qty: i.qty,
            price: i.price,
            ppnIncluded: i.ppnIncluded,
            uomId: i.uomId,
            notes: i.notes ?? null,
            lineNo: idx + 1,
          })),
        },
      },
      include: { items: true },
    });

    await tx.pOStatusHistory.create({
      data: {
        poId: created.id,
        status: "DRAFT",
        changedById: userId,
        notes: "PO Created",
      },
    });

    await recomputePaymentDueDate(tx, created.id);

    return created;
  };
  return options?.tx ? run(options.tx) : prisma.$transaction(run);
}
