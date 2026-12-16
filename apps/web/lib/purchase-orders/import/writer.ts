import { prisma } from "@elorae/db";
import { parseDateOnly } from "@/lib/date-only";
import { createPurchaseOrder } from "@/lib/purchase-orders/mutations";
import type { PoImportCreatedSummary, PoImportPlan } from "./types";

/**
 * Creates all planned Purchase Orders atomically inside a single transaction, delegating each PO
 * to `createPurchaseOrder(..., { tx })` so doc numbers, PPN snapshots, lead time, payment terms,
 * due date derivation, and status history stay 100% consistent with manual PO creation.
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
            ppnMode: order.ppnMode,
            items: order.items,
          },
          userId,
          { tx },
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
