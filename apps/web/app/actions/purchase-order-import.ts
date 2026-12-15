"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { getPpnRatePercent } from "@/app/actions/settings/ppn";
import { loadPoImportLookups } from "@/lib/purchase-orders/import/lookups";
import { parsePoImportPayload, validatePoImport } from "@/lib/purchase-orders/import/validate";
import {
  createOnePurchaseOrderFromImport,
  createPurchaseOrdersFromImport,
  PurchaseOrderDocNumberExistsError,
} from "@/lib/purchase-orders/import/writer";
import {
  poImportError,
  type PoImportCommitOneResult,
  type PoImportCommitResult,
  type PoImportPlannedLine,
  type PoImportPlannedOrder,
  type PoImportPreviewResult,
  type PoImportValidatedResult,
} from "@/lib/purchase-orders/import/types";
import { getActorName } from "@/lib/notifications/actor-name";
import { getUsersWithPermission, sendNotificationToUsers } from "@/lib/notifications/recipients";
import { notifyPOCreated } from "@/lib/notifications/events";

async function sessionUserWithCreate(): Promise<{ id: string } | null> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.PURCHASE_ORDERS_CREATE)) {
    return null;
  }
  return { id: session.user.id };
}

function invalidPayload(ppnRatePercent: number): PoImportValidatedResult {
  return {
    errors: [poImportError("INVALID_PAYLOAD")],
    preview: [],
    poCount: 0,
    lineCount: 0,
    ppnRatePercent,
  };
}

function validatedPart(v: PoImportValidatedResult): PoImportValidatedResult {
  return {
    errors: v.errors,
    preview: v.preview,
    poCount: v.poCount,
    lineCount: v.lineCount,
    ppnRatePercent: v.ppnRatePercent,
  };
}

async function validateRows(rawRows: unknown, ppnRatePercent: number) {
  const rows = parsePoImportPayload(rawRows);
  if (rows === null) return { rows: null as null, v: invalidPayload(ppnRatePercent) };
  const lookups = await loadPoImportLookups(rows.map((r) => r.docNumber));
  const v = validatePoImport(rows, lookups, ppnRatePercent);
  return { rows, v };
}

function isPlannedLine(raw: unknown): raw is PoImportPlannedLine {
  if (typeof raw !== "object" || raw === null) return false;
  const l = raw as Record<string, unknown>;
  return (
    typeof l.itemId === "string" &&
    l.itemId !== "" &&
    (l.variantSku === undefined || typeof l.variantSku === "string") &&
    typeof l.qty === "number" &&
    Number.isFinite(l.qty) &&
    typeof l.price === "number" &&
    Number.isFinite(l.price) &&
    typeof l.ppnIncluded === "boolean" &&
    typeof l.uomId === "string" &&
    l.uomId !== "" &&
    (l.notes === undefined || typeof l.notes === "string")
  );
}

/** Validates a single planned order from the progress UI before create. */
function parsePlannedOrder(raw: unknown): PoImportPlannedOrder | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (
    typeof o.docNumber !== "string" ||
    o.docNumber.trim() === "" ||
    typeof o.poGroup !== "string" ||
    typeof o.supplierId !== "string" ||
    o.supplierId === "" ||
    typeof o.supplierName !== "string" ||
    !(o.etaDate === null || typeof o.etaDate === "string") ||
    !(o.paymentTermsDays === undefined || (typeof o.paymentTermsDays === "number" && Number.isInteger(o.paymentTermsDays))) ||
    !(o.paymentDueDate === null || typeof o.paymentDueDate === "string") ||
    !(o.notes === undefined || typeof o.notes === "string") ||
    !(o.terms === undefined || typeof o.terms === "string") ||
    !Array.isArray(o.items) ||
    o.items.length === 0 ||
    !o.items.every(isPlannedLine)
  ) {
    return null;
  }
  return {
    docNumber: o.docNumber.trim(),
    poGroup: o.poGroup.trim(),
    supplierId: o.supplierId,
    supplierName: o.supplierName,
    etaDate: o.etaDate,
    paymentTermsDays: o.paymentTermsDays,
    paymentDueDate: o.paymentDueDate,
    notes: o.notes,
    terms: o.terms,
    items: o.items.map((line) => ({
      itemId: line.itemId,
      variantSku: line.variantSku,
      qty: line.qty,
      price: line.price,
      ppnIncluded: line.ppnIncluded,
      uomId: line.uomId,
      notes: line.notes,
    })),
  };
}

export async function previewPoImport(rawRows: unknown): Promise<PoImportPreviewResult> {
  if (!(await sessionUserWithCreate())) return { status: "forbidden" };
  const ppnRatePercent = await getPpnRatePercent();
  const { v } = await validateRows(rawRows, ppnRatePercent);
  return { status: "validated", ...validatedPart(v) };
}

/**
 * Returns the validated plan so the client can commit one No. PO at a time with a progress bar.
 * Does not write anything.
 */
export async function preparePoImport(rawRows: unknown): Promise<
  | { status: "forbidden" }
  | ({ status: "invalid" } & PoImportValidatedResult)
  | { status: "ready"; plan: { orders: PoImportPlannedOrder[] }; lineCount: number; result: PoImportValidatedResult }
> {
  if (!(await sessionUserWithCreate())) return { status: "forbidden" };
  const ppnRatePercent = await getPpnRatePercent();
  const { v } = await validateRows(rawRows, ppnRatePercent);
  if (!v.plan) return { status: "invalid", ...validatedPart(v) };
  return {
    status: "ready",
    plan: v.plan,
    lineCount: v.lineCount,
    result: validatedPart(v),
  };
}

/** Creates a single planned PO (one No. PO). Used by the per-PO progress UI. */
export async function commitOnePoImport(rawOrder: unknown): Promise<PoImportCommitOneResult> {
  const user = await sessionUserWithCreate();
  if (!user) return { status: "forbidden" };

  const order = parsePlannedOrder(rawOrder);
  if (!order) return { status: "failed", code: "INVALID_PAYLOAD", detail: null };

  const existing = await loadPoImportLookups([order.docNumber]);
  if (existing.existingDocNumbers.has(order.docNumber)) {
    return { status: "failed", code: "DOC_NUMBER_EXISTS", detail: order.docNumber };
  }

  try {
    const created = await createOnePurchaseOrderFromImport(order, user.id);
    void notifyPoImported(user.id, [created]).catch(() => {});
    revalidatePath("/backoffice/purchase-orders");
    return { status: "created", order: created };
  } catch (e) {
    if (e instanceof PurchaseOrderDocNumberExistsError) {
      return { status: "failed", code: "DOC_NUMBER_EXISTS", detail: e.docNumber };
    }
    console.error("[po-import] commitOne failed", e);
    return { status: "failed", code: "COMMIT_FAILED", detail: order.docNumber };
  }
}

/** Atomic batch commit (all-or-nothing). Kept for tests / callers that do not need per-PO progress. */
export async function commitPoImport(rawRows: unknown): Promise<PoImportCommitResult> {
  const user = await sessionUserWithCreate();
  if (!user) return { status: "forbidden" };
  const ppnRatePercent = await getPpnRatePercent();
  const { v } = await validateRows(rawRows, ppnRatePercent);
  if (!v.plan) return { status: "invalid", ...validatedPart(v) };

  let created;
  try {
    created = await createPurchaseOrdersFromImport(v.plan, user.id);
  } catch (e) {
    console.error("[po-import] commit failed", e);
    return { status: "failed" };
  }

  void notifyPoImported(user.id, created).catch(() => {});
  revalidatePath("/backoffice/purchase-orders");
  return { status: "created", orders: created, lineCount: v.lineCount };
}

async function notifyPoImported(
  userId: string,
  orders: Array<{ id: string; docNumber: string }>,
): Promise<void> {
  if (process.env.VITEST || orders.length === 0) return;
  const actor = await getActorName(userId);
  if (orders.length === 1) {
    await notifyPOCreated(orders[0].id, orders[0].docNumber, actor);
    return;
  }
  const users = await getUsersWithPermission(PERMISSIONS.PURCHASE_ORDERS_VIEW);
  if (users.length === 0) return;
  await sendNotificationToUsers(users, {
    type: "PO_CREATED",
    title: "Purchase orders imported",
    body: `${orders.length} purchase orders imported by ${actor}`,
    data: {},
  });
}
