"use server";

import { kaitAkrualUtang } from "@/lib/finance/akrual-utang/kait";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { assertActor } from "@/lib/auth/assert-actor";
import { requirePermission, PERMISSIONS } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { parseDateOnly, parseDateOnlyEnd } from "@/lib/date-only";
import { billableSuppliersForWo, listBillableSources } from "@/lib/vendor-billing/billable";
import { createVendorBill, voidVendorBill, VendorBillError } from "@/lib/vendor-billing/bill-writer";
import { listVendorBills, listBillLinesForPo, listBillLinesForWo } from "@/lib/vendor-billing/queries";
import { createVendorPayment, voidVendorPayment } from "@/lib/vendor-billing/payment-writer";
import { listVendorPayments } from "@/lib/vendor-billing/payment-queries";
import { fanOutAdminNotification } from "@/lib/notifications/admin-fanout";
import { tandaiPermintaanTerpenuhi } from "@/lib/vendor-billing/permintaan-invoice-writer";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string; code?: string };

/** A user-facing refusal comes back as `{ ok: false }` (with its `code` when it has one); anything else still throws. */
async function guard<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    if (e instanceof VendorBillError) return { ok: false, error: e.message, ...(e.code ? { code: e.code } : {}) };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues.map((i) => i.message).join("; ") };
    throw e;
  }
}

async function session(permission: string, userId?: string) {
  const s = await auth();
  if (!s) throw new Error("Unauthorized");
  requirePermission(s.user.permissions, permission);
  if (userId !== undefined) assertActor(s.user.id, userId);
  return s;
}

const idSchema = z.string().min(1);
const statusSchema = z.enum(["UNPAID", "PARTIAL", "PAID", "VOID"]).optional();

export async function getVendorBills(filters: { supplierId?: string; status?: string; from?: string; to?: string; search?: string }) {
  await session(PERMISSIONS.VENDOR_BILLS_VIEW);
  return listVendorBills({
    supplierId: filters.supplierId || undefined,
    status: statusSchema.parse(filters.status || undefined),
    from: filters.from ? parseDateOnly(filters.from) : undefined,
    to: filters.to ? parseDateOnlyEnd(filters.to) : undefined,
    search: filters.search?.slice(0, 100),
  });
}

export async function getBillableSources(supplierId: string) {
  await session(PERMISSIONS.VENDOR_BILLS_MANAGE);
  return listBillableSources(idSchema.parse(supplierId));
}

export async function getWoBillableSuppliers(woId: string) {
  await session(PERMISSIONS.VENDOR_BILLS_MANAGE);
  return billableSuppliersForWo(idSchema.parse(woId));
}

const createSchema = z.object({
  supplierId: idSchema,
  vendorInvoiceNo: z.string(),
  billDate: z.string().min(1),
  dueDate: z.string().optional(),
  notes: z.string().optional(),
  // An invoice line names the receipt it bills: a GRN and its item key, or a WO step (decision
  // 2026-10-29). PO_ITEM is never written again.
  lines: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("GRN_ITEM"), grnId: idSchema, itemId: idSchema, variantSku: z.string().nullish(), qty: z.number(), price: z.number() }),
      z.object({ type: z.literal("WO_STEP"), sourceId: idSchema, qty: z.number(), price: z.number().positive() }),
      z.object({ type: z.literal("CMT_MATERIAL_CLAIM"), claimId: idSchema, amount: z.number().positive() }),
    ])
  ),
});

function revalidateTagihan(id?: string) {
  revalidatePath("/backoffice/vendor-bills");
  revalidatePath("/backoffice/vendor-bills/belum-ditagih");
  revalidatePath("/backoffice/vendor-bills/selisih-harga");
  revalidatePath("/backoffice/supplier-payments/baru");
  if (id) revalidatePath(`/backoffice/vendor-bills/${id}`);
}

export async function createVendorBillAction(input: z.input<typeof createSchema>, userId: string) {
  const s = await session(PERMISSIONS.VENDOR_BILLS_MANAGE, userId);
  const data = createSchema.parse(input);
  const billDate = parseDateOnly(data.billDate);
  if (!billDate) return { ok: false as const, error: "Tanggal tagihan tidak valid" };
  const res = await guard(() =>
    createVendorBill(
      {
        supplierId: data.supplierId,
        vendorInvoiceNo: data.vendorInvoiceNo,
        billDate,
        dueDate: data.dueDate ? parseDateOnly(data.dueDate) : null,
        notes: data.notes,
        lines: data.lines,
      },
      s.user.id
    )
  );
  if (!res.ok) return res;
  await kaitAkrualUtang({ billId: res.id }, s.user.id);
  // The price-difference bell was written inside the bill's transaction; delivered after commit.
  if (res.notifikasi) void fanOutAdminNotification(res.notifikasi);
  await logAudit({
    userId: s.user.id,
    action: "CREATE",
    entityType: "VendorBill",
    entityId: res.id,
    changes: { after: { docNumber: res.docNumber, supplierId: data.supplierId, vendorInvoiceNo: data.vendorInvoiceNo } },
  });
  // Recording the invoice closes the requests it answers (best-effort: status is derived anyway).
  const sumber: Array<{ jenis: "GRN" | "WO_STEP"; id: string }> = [];
  for (const l of data.lines) {
    if (l.type === "GRN_ITEM") sumber.push({ jenis: "GRN", id: l.grnId });
    else if (l.type === "WO_STEP") sumber.push({ jenis: "WO_STEP", id: l.sourceId });
  }
  await tandaiPermintaanTerpenuhi({ sumber, billId: res.id }).catch((e) => console.error("[createVendorBillAction] tandaiPermintaanTerpenuhi", e));
  revalidateTagihan(res.id);
  return { ok: true as const, id: res.id, docNumber: res.docNumber, koreksi: res.koreksi };
}

export async function voidVendorBillAction(billId: string, reason: string, userId: string) {
  const s = await session(PERMISSIONS.VENDOR_BILLS_MANAGE, userId);
  const id = idSchema.parse(billId);
  const res = await guard(() => voidVendorBill(id, reason, s.user.id));
  if (res.ok) await kaitAkrualUtang({ billId: id }, s.user.id);
  if (res.ok) {
    await logAudit({ userId: s.user.id, action: "UPDATE", entityType: "VendorBill", entityId: id, changes: { after: { status: "VOID", reason } } });
    revalidateTagihan(id);
  }
  return res;
}

export async function getBillLinesForPo(poId: string) {
  await session(PERMISSIONS.PURCHASE_ORDERS_VIEW);
  return listBillLinesForPo(idSchema.parse(poId));
}

export async function getBillLinesForWo(woId: string) {
  await session(PERMISSIONS.WORK_ORDERS_VIEW);
  return listBillLinesForWo(idSchema.parse(woId));
}

// --- Vendor bill payments (reuse the supplier payment permissions) ---
// History only since 2026-11-01: new payments go through Supplier payments → Pay (`payment-writer.ts`).

export async function getVendorPayments(filters: { supplierId?: string; from?: string; to?: string; search?: string }) {
  await session(PERMISSIONS.SUPPLIER_PAYMENTS_VIEW);
  return listVendorPayments({
    supplierId: filters.supplierId || undefined,
    from: filters.from ? parseDateOnly(filters.from) : undefined,
    to: filters.to ? parseDateOnlyEnd(filters.to) : undefined,
    search: filters.search?.slice(0, 100),
  });
}

/**
 * Always refused (`VENDOR_PAYMENTS_CLOSED`): Vendor Billing takes no new payments, every bill is paid
 * through Supplier payments → Pay. The refusal lives in the writer, so any caller gets it with where
 * to pay instead; no screen offers this any more.
 */
export async function createVendorPaymentAction(userId: string) {
  await session(PERMISSIONS.SUPPLIER_PAYMENTS_CREATE, userId);
  return guard(() => createVendorPayment());
}

export async function voidVendorPaymentAction(paymentId: string, reason: string, userId: string) {
  const s = await session(PERMISSIONS.SUPPLIER_PAYMENTS_CREATE, userId);
  const id = idSchema.parse(paymentId);
  const res = await guard(() => voidVendorPayment(id, reason, s.user.id));
  if (res.ok) {
    await logAudit({ userId: s.user.id, action: "UPDATE", entityType: "VendorPayment", entityId: id, changes: { after: { voided: true, reason } } });
    revalidatePath("/backoffice/vendor-payments");
    revalidatePath(`/backoffice/vendor-payments/${id}`);
    revalidatePath("/backoffice/vendor-bills");
  }
  return res;
}
