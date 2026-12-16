import { getETAStatus } from '@/lib/eta-alerts';
import type { POStatus } from '@elorae/db';
import { hitungUtangPo } from './utang';
import type { ReturUntukPo } from './kredit-retur-queries';
import { tahapPo } from './tahap';

const toNum = (v: unknown): number | null => (v == null ? null : Number(v));

export function toIso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  return value.toISOString();
}

export function serializePOListLineItem(line: {
  id: string;
  poId: string;
  itemId: string;
  variantSku: string | null;
  qty: unknown;
  price: unknown;
  ppnIncluded: boolean;
  receivedQty: unknown;
  uomId: string;
  notes: string | null;
  createdAt: Date;
  item?: { sku: string; nameId: string } | null;
}) {
  return {
    id: line.id,
    poId: line.poId,
    itemId: line.itemId,
    variantSku: line.variantSku,
    qty: toNum(line.qty) ?? 0,
    price: toNum(line.price) ?? 0,
    ppnIncluded: line.ppnIncluded,
    receivedQty: toNum(line.receivedQty) ?? 0,
    uomId: line.uomId,
    notes: line.notes,
    createdAt: toIso(line.createdAt),
    item: line.item
      ? { sku: line.item.sku, nameId: line.item.nameId }
      : undefined,
  };
}

export function serializePOListRow(po: {
  id: string;
  docNumber: string;
  supplierId: string;
  status: POStatus;
  etaDate: Date | null;
  paymentDueDate: Date | null;
  paidAt: Date | null;
  currency: string;
  totalAmount: unknown;
  taxAmount: unknown;
  grandTotal: unknown;
  notes: string | null;
  terms: string | null;
  createdById: string;
  syncStatus: string;
  createdAt: Date;
  updatedAt: Date;
  supplier: { name: string; code: string };
  items: Array<Parameters<typeof serializePOListLineItem>[0]>;
  _count: { grns: number };
  ppnRatePercent?: unknown;
  closedAt?: Date | null;
  closeReason?: string | null;
}) {
  return {
    id: po.id,
    docNumber: po.docNumber,
    supplierId: po.supplierId,
    status: po.status,
    etaDate: toIso(po.etaDate),
    paymentDueDate: toIso(po.paymentDueDate),
    paidAt: toIso(po.paidAt),
    currency: po.currency,
    totalAmount: toNum(po.totalAmount) ?? 0,
    taxAmount: toNum(po.taxAmount) ?? 0,
    grandTotal: toNum(po.grandTotal) ?? 0,
    notes: po.notes,
    terms: po.terms,
    createdById: po.createdById,
    syncStatus: po.syncStatus,
    createdAt: toIso(po.createdAt),
    updatedAt: toIso(po.updatedAt),
    supplier: po.supplier,
    items: po.items.map(serializePOListLineItem),
    _count: po._count,
    etaAlert: getETAStatus(po.etaDate, po.status),
    ppnRatePercent: toNum(po.ppnRatePercent) ?? null,
    closedAt: toIso(po.closedAt),
    closeReason: po.closeReason ?? null,
  };
}

type PODetailRow = {
  id: string;
  docNumber: string;
  supplierId: string;
  status: POStatus;
  etaDate: Date | null;
  paymentDueDate: Date | null;
  paidAt: Date | null;
  paymentTermsDays: number | null;
  currency: string;
  totalAmount: unknown;
  taxAmount: unknown;
  grandTotal: unknown;
  notes: string | null;
  terms: string | null;
  createdById: string;
  syncStatus: string;
  createdAt: Date;
  updatedAt: Date;
  chainSnapshot: unknown;
  chainTotalDays: number | null;
  chainConfirmedStepIndex: number | null;
  chainConfirmedAt: Date | null;
  chainConfirmedSource?: string | null;
  actualLeadDays: number | null;
  /**
   * Set by `getPOById` from `hasStandingPaymentJournalWhileUnpaid`, not by a
   * column: the PO reads unpaid while a payment journal still stands for it.
   * Optional so the flag never has to be recomputed by a caller that has no use
   * for it — absent means "not flagged", never "unknown".
   */
  paymentJournalStandingWhileUnpaid?: boolean;
  /**
   * Set by `getPOById` from `paymentJournalPendingWhilePaid`, not by a column:
   * the PO reads paid, no payment journal stands at its current generation, and
   * a payment-journal failure is on record. `reason` is that failure's code, or
   * `null` when the record predates the current paid mark. Optional for the same
   * reason as the flag above — absent means "nothing pending", never "unknown".
   */
  paymentJournalPending?: { reason: string | null; role: string | null } | null;
  ppnRatePercent?: unknown;
  /** Header PPN mode (#594); null = legacy PO before one-mode-per-PO. */
  ppnMode?: "INCLUSIVE" | "EXCLUSIVE" | "NONE" | null;
  closedAt?: Date | null;
  closedById?: string | null;
  closeReason?: string | null;
  /** Nama penutup "Tutup PO", dibaca `getPOById`. */
  closedByName?: string | null;
  /** Retur pemasok selesai yang mengurangi utang PO ini (`returUntukPo`). */
  returPemasok?: ReturUntukPo[];
  planStageId?: string | null;
  /** Tahap produksi tertaut (null juga bila tautannya menggantung). */
  planStage?: { id: string; name: string; planCategory: { code: string; name: string } | null } | null;
  supplier: Record<string, unknown>;
  items: Array<{
    id: string;
    poId: string;
    itemId: string;
    variantSku: string | null;
    qty: unknown;
    price: unknown;
    ppnIncluded: boolean;
    receivedQty: unknown;
    uomId: string;
    notes: string | null;
    createdAt: Date;
    item?: {
      id: string;
      sku: string;
      nameId: string;
      nameEn: string | null;
      type: string;
      variants: unknown;
      kgPerRoll?: unknown;
      uom: { id: string; code: string; nameId: string; nameEn: string } | null;
    } | null;
  }>;
  grns: Array<{
    id: string;
    docNumber: string;
    totalAmount: unknown;
    grnDate: Date;
    ownerDeclinedAt: Date | null;
  }>;
  statusHistory: Array<{
    id: string;
    poId: string;
    status: POStatus;
    changedById: string;
    notes: string | null;
    createdAt: Date;
    changedBy: { id: string; name: string | null; email: string | null };
  }>;
};

export function serializePODetail(po: PODetailRow) {
  return {
    id: po.id,
    docNumber: po.docNumber,
    supplierId: po.supplierId,
    status: po.status,
    etaDate: toIso(po.etaDate),
    paymentDueDate: toIso(po.paymentDueDate),
    paidAt: toIso(po.paidAt),
    paymentTermsDays: po.paymentTermsDays,
    currency: po.currency,
    totalAmount: toNum(po.totalAmount) ?? 0,
    taxAmount: toNum(po.taxAmount) ?? 0,
    grandTotal: toNum(po.grandTotal) ?? 0,
    notes: po.notes,
    terms: po.terms,
    createdById: po.createdById,
    syncStatus: po.syncStatus,
    createdAt: toIso(po.createdAt),
    updatedAt: toIso(po.updatedAt),
    chainSnapshot: po.chainSnapshot ?? null,
    chainTotalDays: po.chainTotalDays,
    chainConfirmedStepIndex: po.chainConfirmedStepIndex,
    chainConfirmedAt: toIso(po.chainConfirmedAt),
    chainConfirmedSource: po.chainConfirmedSource ?? null,
    actualLeadDays: po.actualLeadDays,
    paymentJournalStandingWhileUnpaid: po.paymentJournalStandingWhileUnpaid ?? false,
    paymentJournalPending: po.paymentJournalPending ?? null,
    ppnRatePercent: toNum(po.ppnRatePercent) ?? null,
    ppnMode: po.ppnMode ?? null,
    closedAt: toIso(po.closedAt),
    closedById: po.closedById ?? null,
    closeReason: po.closeReason ?? null,
    closedByName: po.closedByName ?? null,
    returPemasok: po.returPemasok ?? [],
    planStageId: po.planStageId ?? null,
    tahap: tahapPo(po.planStage),
    utang: hitungUtangPo(
      {
        status: po.status,
        grandTotal: toNum(po.grandTotal) ?? 0,
        ppnRatePercent: toNum(po.ppnRatePercent) ?? null,
        closedAt: po.closedAt ?? null,
        items: po.items.map((l) => ({
          qty: toNum(l.qty) ?? 0,
          receivedQty: toNum(l.receivedQty) ?? 0,
          price: toNum(l.price) ?? 0,
          ppnIncluded: l.ppnIncluded,
        })),
      },
      (po.returPemasok ?? []).reduce((t, r) => t + r.poCreditAmount, 0),
    ),
    supplier: po.supplier,
    items: po.items.map((line) => ({
      id: line.id,
      poId: line.poId,
      itemId: line.itemId,
      variantSku: line.variantSku,
      qty: toNum(line.qty) ?? 0,
      price: toNum(line.price) ?? 0,
      ppnIncluded: line.ppnIncluded,
      receivedQty: toNum(line.receivedQty) ?? 0,
      uomId: line.uomId,
      notes: line.notes,
      createdAt: toIso(line.createdAt),
      item: line.item
        ? {
            id: line.item.id,
            sku: line.item.sku,
            nameId: line.item.nameId,
            nameEn: line.item.nameEn,
            type: line.item.type,
            variants: line.item.variants,
            kgPerRoll: toNum(line.item.kgPerRoll) ?? null,
            uom: line.item.uom
              ? {
                  id: line.item.uom.id,
                  code: line.item.uom.code,
                  nameId: line.item.uom.nameId,
                  nameEn: line.item.uom.nameEn,
                }
              : null,
          }
        : null,
    })),
    grns: po.grns.map((g) => ({
      id: g.id,
      docNumber: g.docNumber,
      totalAmount: toNum(g.totalAmount) ?? 0,
      grnDate: toIso(g.grnDate),
      ownerDeclinedAt: toIso(g.ownerDeclinedAt),
    })),
    statusHistory: po.statusHistory.map((h) => ({
      id: h.id,
      poId: h.poId,
      status: h.status,
      changedById: h.changedById,
      notes: h.notes,
      createdAt: toIso(h.createdAt),
      changedBy: h.changedBy,
    })),
  };
}
