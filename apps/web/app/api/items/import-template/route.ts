import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { loadItemTemplateMasterData } from "@/lib/items/import/lookups";
import { buildItemImportTemplate } from "@/lib/items/import/template";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!hasPermission(session.user.permissions ?? [], PERMISSIONS.ITEMS_CREATE)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const master = await loadItemTemplateMasterData();
  const buffer = buildItemImportTemplate(master);

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": "attachment; filename=\"template-import-barang.xlsx\"",
      "Cache-Control": "no-store",
    },
  });
}
