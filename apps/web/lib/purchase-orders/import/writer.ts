import { parseDateOnly } from "@/lib/date-only";
import { isUniqueViolationOn } from "@/lib/db/unique-violation";
import { createPurchaseOrder, PurchaseOrderDocNumberExistsError } from "@/lib/purchase-orders/mutations";
import type { PoImportCreatedSummary, PoImportPlannedOrder } from "./types";

/**
 * Creates one planned Purchase Order. The Excel No. PO becomes `docNumber`; when it is blank the
 * system assigns the next number. Delegates to `createPurchaseOrder` so PPN, lead time, payment
 * terms, due date, and status history stay consistent with manual PO creation.
 */
export async function createPurchaseOrderFromImport(
  order: PoImportPlannedOrder,
  userId: string,
): Promise<PoImportCreatedSummary> {
  let po;
  try {
    po = await createPurchaseOrder(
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
      { docNumber: order.docNumber || undefined },
    );
  } catch (e) {
    // Someone saved the same number between the check and the insert.
    if (order.docNumber && isUniqueViolationOn(e, "docNumber")) {
      throw new PurchaseOrderDocNumberExistsError(order.docNumber);
    }
    throw e;
  }

  return {
    id: po.id,
    docNumber: po.docNumber,
    poGroup: order.poGroup,
    supplierName: order.supplierName,
    lineCount: order.items.length,
    grandTotal: Number(po.grandTotal),
  };
}

export { PurchaseOrderDocNumberExistsError };
