"use server";

import { prisma } from "@elorae/db";
import { auth } from "@/lib/auth";
import { requirePermission, PERMISSIONS } from "@/lib/rbac";
import { bolehLihatHargaBeli } from "@/lib/grn/harga-beli";
import { heldUntukKunci, qtyHeldPadaPo } from "@/lib/grn/held-qty";

/*
 * Reads for the goods receipt form (#596). Each returns a fixed list of fields rather than a whole
 * PO or item, so a new money column can never reach a warehouse browser by accident. The PO price is
 * filled only for a session that may see purchase prices.
 */

async function sesiPenerima(): Promise<{ lihatHarga: boolean }> {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");
  requirePermission(session.user.permissions, PERMISSIONS.INVENTORY_MANAGE);
  return { lihatHarga: bolehLihatHargaBeli(session.user.permissions) };
}

/** POs that can still be received against. */
export async function daftarPoUntukTerima() {
  await sesiPenerima();
  const pos = await prisma.purchaseOrder.findMany({
    where: { status: { in: ["SUBMITTED", "PARTIAL"] } },
    select: { id: true, docNumber: true, supplierId: true, supplier: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  return pos.map((p) => ({ id: p.id, docNumber: p.docNumber, supplierId: p.supplierId, namaPemasok: p.supplier.name }));
}

export async function poUntukTerima(id: string) {
  const { lihatHarga } = await sesiPenerima();
  const [po, ditahan] = await Promise.all([
    prisma.purchaseOrder.findUnique({
      where: { id },
      select: {
        id: true,
        supplierId: true,
        _count: { select: { grns: true } },
        items: {
          orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          select: {
            itemId: true,
            variantSku: true,
            qty: true,
            receivedQty: true,
            price: true,
            uomId: true,
            item: { select: { sku: true, nameId: true, type: true, uom: { select: { id: true, code: true } } } },
          },
        },
      },
    }),
    qtyHeldPadaPo(prisma, id),
  ]);
  if (!po) return null;
  return {
    id: po.id,
    supplierId: po.supplierId,
    jumlahGrn: po._count.grns,
    items: po.items.map((l) => ({
      itemId: l.itemId,
      variantSku: l.variantSku,
      qty: Number(l.qty),
      receivedQty: Number(l.receivedQty),
      ditahan: heldUntukKunci(ditahan, l.itemId, l.variantSku).toNumber(),
      harga: lihatHarga ? Number(l.price) : null,
      uomId: l.uomId,
      item: l.item,
    })),
  };
}

/** Active items for the form's picker, without stock value or average cost. */
export async function barangUntukTerima() {
  await sesiPenerima();
  return prisma.item.findMany({
    where: { isActive: true },
    select: {
      id: true,
      sku: true,
      nameId: true,
      type: true,
      categoryId: true,
      uomId: true,
      uom: { select: { id: true, code: true } },
      variants: true,
    },
    orderBy: { createdAt: "desc" },
  });
}
