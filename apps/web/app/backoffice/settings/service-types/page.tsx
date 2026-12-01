import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { ServiceTypesClient } from "./ServiceTypesClient";

export const dynamic = "force-dynamic";

export default async function SettingsServiceTypesPage() {
  const session = await auth();
  if (!session) redirect("/login");
  if (!hasPermission(session.user.permissions, PERMISSIONS.WORK_ORDERS_VIEW)) {
    redirect("/backoffice/settings");
  }

  return <ServiceTypesClient />;
}
