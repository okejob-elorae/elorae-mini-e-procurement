"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { getPpnRatePercent } from "@/app/actions/settings/ppn";
import { prisma } from "@elorae/db";
import { findSimilarPos, loadPoImportLookups } from "@/lib/purchase-orders/import/lookups";
import { parsePoImportPayload, validatePoImport } from "@/lib/purchase-orders/import/validate";
import {
  createPurchaseOrderFromImport,
  PurchaseOrderDocNumberExistsError,
} from "@/lib/purchase-orders/import/writer";
import {
  PO_IMPORT_MAX_ROWS,
  poImportError,
  type PoImportCommitOneResult,
  type PoImportPlan,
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

async function validateRows(
  rawRows: unknown,
  ppnRatePercent: number,
): Promise<PoImportValidatedResult & { plan: PoImportPlan | null }> {
  const rows = parsePoImportPayload(rawRows);
  if (rows === null) return { ...invalidPayload(ppnRatePercent), plan: null };
  const lookups = await loadPoImportLookups(rows.map((r) => r.docNumber));
  return validatePoImport(rows, lookups, ppnRatePercent);
}

/** Checks the whole file. Writes nothing. Also run again right before creating. */
export async function previewPoImport(rawRows: unknown): Promise<PoImportPreviewResult> {
  if (!(await sessionUserWithCreate())) return { status: "forbidden" };
  const v = await validateRows(rawRows, await getPpnRatePercent());
  const result = validatedPart(v);
  if (v.plan) {
    const similar = await findSimilarPos(v.plan.orders);
    result.preview = result.preview.map((g) =>
      similar.has(g.poGroup) ? { ...g, similarDocNumber: similar.get(g.poGroup) } : g,
    );
  }
  return { status: "validated", ...result };
}

/**
 * Creates one PO from the rows of a single Grup PO. Takes the raw rows, not a prepared plan, and
 * validates them again: the caller is a browser, and master data may have changed since the preview.
 */
export async function commitOnePoImport(rawRows: unknown): Promise<PoImportCommitOneResult> {
  const user = await sessionUserWithCreate();
  if (!user) return { status: "forbidden" };

  const v = await validateRows(rawRows, await getPpnRatePercent());
  if (v.errors.length > 0) return { status: "failed", code: v.errors[0].code, detail: v.errors[0].detail };
  if (v.plan?.orders.length !== 1) return { status: "failed", code: "INVALID_PAYLOAD", detail: null };

  try {
    const order = await createPurchaseOrderFromImport(v.plan.orders[0], user.id);
    revalidatePath("/backoffice/purchase-orders");
    return { status: "created", order };
  } catch (e) {
    if (e instanceof PurchaseOrderDocNumberExistsError) {
      return { status: "failed", code: "DOC_NUMBER_EXISTS", detail: e.docNumber };
    }
    console.error("[po-import] commitOne failed", e);
    return { status: "failed", code: "COMMIT_FAILED", detail: null };
  }
}

/** One notification for the whole import, sent after the last PO. */
export async function notifyPoImportFinished(rawIds: unknown): Promise<void> {
  const user = await sessionUserWithCreate();
  if (!user || !Array.isArray(rawIds) || rawIds.length > PO_IMPORT_MAX_ROWS) return;
  const ids = rawIds.filter((id): id is string => typeof id === "string" && id !== "");
  if (ids.length === 0) return;
  const orders = await prisma.purchaseOrder.findMany({
    where: { id: { in: ids }, createdById: user.id },
    select: { id: true, docNumber: true },
  });
  await notifyPoImported(user.id, orders).catch((e) => console.error("[po-import] notify failed", e));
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
