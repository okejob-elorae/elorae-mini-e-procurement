import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { PoImportPageClient } from "./PoImportPageClient";

export const dynamic = "force-dynamic";

export default async function PoImportPage() {
  const session = await auth();
  if (!session) redirect("/login");
  const perms = (session.user as { permissions?: string[] }).permissions ?? [];
  if (!hasPermission(perms, PERMISSIONS.PURCHASE_ORDERS_CREATE)) redirect("/backoffice/purchase-orders");
  return <PoImportPageClient />;
}
