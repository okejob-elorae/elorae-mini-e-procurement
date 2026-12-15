import { prisma } from "@elorae/db";
import { parseDateOnly } from "@/lib/date-only";
import {
  createPurchaseOrder,
  PurchaseOrderDocNumberExistsError,
} from "@/lib/purchase-orders/mutations";
import type { PoImportCreatedSummary, PoImportPlan, PoImportPlannedOrder } from "./types";

/**
 * Creates one planned Purchase Order, using the Excel No. PO as `docNumber`.
 * Delegates to `createPurchaseOrder` so PPN, lead time, payment terms, due date, and
 * status history stay consistent with manual PO creation.
 */
export async function createOnePurchaseOrderFromImport(
  order: PoImportPlannedOrder,
  userId: string,
): Promise<PoImportCreatedSummary> {
  const po = await createPurchaseOrder(
    {
      supplierId: order.supplierId,
      etaDate: order.etaDate ? parseDateOnly(order.etaDate) ?? null : null,
      paymentTermsDays: order.paymentTermsDays,
      paymentDueDate: order.paymentDueDate ? parseDateOnly(order.paymentDueDate) ?? null : null,
      notes: order.notes,
      terms: order.terms,
      items: order.items,
    },
    userId,
    { docNumber: order.docNumber },
  );

  return {
    id: po.id,
    docNumber: po.docNumber,
    poGroup: order.poGroup,
    supplierName: order.supplierName,
    lineCount: order.items.length,
    grandTotal: Number(po.grandTotal),
  };
}

/**
 * Creates all planned Purchase Orders atomically inside a single transaction.
 * Prefer `createOnePurchaseOrderFromImport` for the UI progress path (partial success).
 */
export async function createPurchaseOrdersFromImport(
  plan: PoImportPlan,
  userId: string,
): Promise<PoImportCreatedSummary[]> {
  return prisma.$transaction(
    async (tx) => {
      const created: PoImportCreatedSummary[] = [];

      for (const order of plan.orders) {
        const po = await createPurchaseOrder(
          {
            supplierId: order.supplierId,
            etaDate: order.etaDate ? parseDateOnly(order.etaDate) ?? null : null,
            paymentTermsDays: order.paymentTermsDays,
            paymentDueDate: order.paymentDueDate ? parseDateOnly(order.paymentDueDate) ?? null : null,
            notes: order.notes,
            terms: order.terms,
            items: order.items,
          },
          userId,
          { tx, docNumber: order.docNumber },
        );

        created.push({
          id: po.id,
          docNumber: po.docNumber,
          poGroup: order.poGroup,
          supplierName: order.supplierName,
          lineCount: order.items.length,
          grandTotal: Number(po.grandTotal),
        });
      }

      return created;
    },
    { timeout: 60_000 },
  );
}

export { PurchaseOrderDocNumberExistsError };
