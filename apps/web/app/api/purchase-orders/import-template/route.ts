import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { loadPoTemplateMasterData } from "@/lib/purchase-orders/import/lookups";
import { buildPoImportTemplate } from "@/lib/purchase-orders/import/template";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!hasPermission(session.user.permissions ?? [], PERMISSIONS.PURCHASE_ORDERS_CREATE)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const master = await loadPoTemplateMasterData();
  const buffer = buildPoImportTemplate(master);

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": "attachment; filename=\"template-import-po.xlsx\"",
      "Cache-Control": "no-store",
    },
  });
}
