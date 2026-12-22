import { Decimal } from "decimal.js";
import { prisma, type Prisma } from "@elorae/db";
import { runSerializable } from "@/lib/db/tx-retry";
import { parseBarisHeld } from "@/lib/grn/held-qty";
import { statusPoDariBaris } from "@/lib/grn/status-po";
import { hargaPo2dp, kunciSkuPo } from "@/lib/purchase-orders/baris-ganda";

/**
 * One-off merge of same-SKU, same-price lines on POs saved before such lines were refused (#593).
 *
 * Receipts are checked first: receiving used to raise EVERY line of a SKU by the full receipt, so
 * adding up the duplicates' `receivedQty` would keep a doubled figure. The GRNs are the truth.
 * Anything that does not reconcile is reported and left alone.
 */

export const AKSI_GABUNG_BARIS_PO = "PO_DUPLICATE_LINES_MERGED";
const MAKS_CATATAN = 191;

type Angka = { toString(): string } | number | string;

export type BarisPoGabung = {
  id: string;
  itemId: string;
  variantSku: string | null;
  qty: Angka;
  receivedQty: Angka;
  price: Angka;
  ppnIncluded: boolean;
  uomId: string;
  notes: string | null;
};

export type GabunganBaris = {
  simpanId: string;
  hapusIds: string[];
  itemId: string;
  variantSku: string | null;
  qty: number;
  receivedQty: number;
  notes: string | null;
  /** The lines' own received figures were each the full receipt; replaced by the GRN total. */
  terimaDibetulkan: boolean;
};

export type AlasanLewat =
  | "PPN_ATAU_SATUAN_BEDA"
  | "PENERIMAAN_TIDAK_COCOK"
  | "PO_AKAN_TERBUKA_LAGI";

export type BarisDilewati = {
  itemId: string;
  variantSku: string | null;
  alasan: AlasanLewat;
  diterimaDiPo: number;
  diterimaDiGrn: number;
};

export type RencanaGabung = {
  gabungan: GabunganBaris[];
  dilewati: BarisDilewati[];
  /** Null = the status stays as it is. */
  statusBaru: "CLOSED" | "OVER" | null;
};

const jumlah = (xs: readonly Angka[]) => xs.reduce<Decimal>((s, x) => s.plus(x.toString()), new Decimal(0));

function gabungCatatan(baris: readonly BarisPoGabung[]): string | null {
  const unik = [...new Set(baris.map((b) => b.notes?.trim()).filter((n): n is string => !!n))];
  if (unik.length === 0) return null;
  const teks = unik.join(" / ");
  // The column is VARCHAR(191); the audit row keeps every original note in full.
  return teks.length > MAKS_CATATAN ? `${teks.slice(0, MAKS_CATATAN - 1)}…` : teks;
}

/** `baris` in PO order (lineNo, createdAt, id): the first line of a duplicate is the one kept. */
export function rencanaGabungBaris(a: {
  status: string;
  ditutupManual: boolean;
  baris: readonly BarisPoGabung[];
  /** Quantity received per SKU key over the PO's posted GRNs. */
  diterimaGrn: ReadonlyMap<string, Decimal>;
}): RencanaGabung {
  const perKunci = new Map<string, BarisPoGabung[]>();
  for (const b of a.baris) {
    const k = kunciSkuPo(b.itemId, b.variantSku);
    perKunci.set(k, [...(perKunci.get(k) ?? []), b]);
  }

  const gabungan: GabunganBaris[] = [];
  const dilewati: BarisDilewati[] = [];
  for (const [kunci, semua] of perKunci) {
    const perHarga = new Map<number, BarisPoGabung[]>();
    for (const b of semua) {
      const h = hargaPo2dp(Number(b.price.toString()));
      perHarga.set(h, [...(perHarga.get(h) ?? []), b]);
    }
    const ganda = [...perHarga.values()].filter((g) => g.length > 1);
    if (ganda.length === 0) continue;

    const diPo = jumlah(semua.map((b) => b.receivedQty));
    const diGrn = a.diterimaGrn.get(kunci) ?? new Decimal(0);
    const lewati = (alasan: AlasanLewat) =>
      dilewati.push({
        itemId: semua[0]!.itemId,
        variantSku: semua[0]!.variantSku,
        alasan,
        diterimaDiPo: diPo.toNumber(),
        diterimaDiGrn: diGrn.toNumber(),
      });

    if (ganda.some((g) => g.some((b) => b.ppnIncluded !== g[0]!.ppnIncluded || b.uomId !== g[0]!.uomId))) {
      lewati("PPN_ATAU_SATUAN_BEDA");
      continue;
    }
    const cocok = diPo.eq(diGrn);
    const terhitungGanda =
      !cocok && perHarga.size === 1 && semua.every((b) => new Decimal(b.receivedQty.toString()).eq(diGrn));
    if (!cocok && !terhitungGanda) {
      lewati("PENERIMAAN_TIDAK_COCOK");
      continue;
    }
    const qtyKunci = jumlah(semua.map((b) => b.qty));
    // A PO closed on doubled figures but really short: reopening it is a person's decision.
    if (terhitungGanda && !a.ditutupManual && ["CLOSED", "OVER"].includes(a.status) && diGrn.lt(qtyKunci)) {
      lewati("PO_AKAN_TERBUKA_LAGI");
      continue;
    }
    for (const g of ganda) {
      gabungan.push({
        simpanId: g[0]!.id,
        hapusIds: g.slice(1).map((b) => b.id),
        itemId: g[0]!.itemId,
        variantSku: g[0]!.variantSku,
        qty: jumlah(g.map((b) => b.qty)).toNumber(),
        receivedQty: (terhitungGanda ? diGrn : jumlah(g.map((b) => b.receivedQty))).toNumber(),
        notes: gabungCatatan(g),
        terimaDibetulkan: terhitungGanda,
      });
    }
  }

  let statusBaru: RencanaGabung["statusBaru"] = null;
  if (gabungan.length > 0 && !a.ditutupManual && (a.status === "CLOSED" || a.status === "OVER")) {
    const hapus = new Set(gabungan.flatMap((g) => g.hapusIds));
    const ganti = new Map(gabungan.map((g) => [g.simpanId, g]));
    const s = statusPoDariBaris(a.baris.filter((b) => !hapus.has(b.id)).map((b) => ganti.get(b.id) ?? b));
    if ((s === "CLOSED" || s === "OVER") && s !== a.status) statusBaru = s;
  }
  return { gabungan, dilewati, statusBaru };
}

/** Posted receipts only: a declined GRN was reversed and a held one never raised `receivedQty`. */
export function diterimaPerKunci(grns: ReadonlyArray<{ items: unknown }>): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  for (const g of grns) {
    for (const b of parseBarisHeld(g.items)) {
      if (typeof b.itemId !== "string" || !b.itemId) continue;
      const qty = new Decimal(b.qty == null ? 0 : String(b.qty));
      if (!qty.isFinite()) continue;
      const k = kunciSkuPo(b.itemId, b.variantSku);
      out.set(k, (out.get(k) ?? new Decimal(0)).plus(qty));
    }
  }
  return out;
}

/** Points stored GRN lines at the kept PO line; null when nothing changes. Keeps string/array form. */
export function arahkanUlangBarisGrn(items: unknown, peta: ReadonlyMap<string, string>): Prisma.InputJsonValue | null {
  const baris = parseBarisHeld(items) as Array<Record<string, unknown>>;
  let berubah = false;
  const baru = baris.map((b) => {
    const ke = typeof b.poItemId === "string" ? peta.get(b.poItemId) : undefined;
    if (!ke) return b;
    berubah = true;
    return { ...b, poItemId: ke };
  });
  if (!berubah) return null;
  return typeof items === "string" ? JSON.stringify(baru) : (baru as Prisma.InputJsonValue);
}

export type HasilGabungPo = RencanaGabung & {
  poId: string;
  docNumber: string;
  status: string;
  barisTagihan: number;
};

async function gabungSatuPo(
  tx: Prisma.TransactionClient,
  poId: string,
  opsi: { terapkan: boolean; userId: string | null },
): Promise<HasilGabungPo | null> {
  // Same lock receipts and PO edits take, so the plan cannot go stale before it is written.
  if (opsi.terapkan) await tx.$queryRaw`SELECT \`id\` FROM \`PurchaseOrder\` WHERE \`id\` = ${poId} FOR UPDATE`;
  const po = await tx.purchaseOrder.findUnique({
    where: { id: poId },
    select: {
      docNumber: true,
      status: true,
      closedAt: true,
      items: { orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }, { id: "asc" }] },
      grns: { select: { id: true, items: true, ownerDeclinedAt: true, heldForApproval: true } },
    },
  });
  if (!po || po.status === "CANCELLED") return null;

  const rencana = rencanaGabungBaris({
    status: po.status,
    ditutupManual: po.closedAt != null,
    baris: po.items,
    diterimaGrn: diterimaPerKunci(po.grns.filter((g) => g.ownerDeclinedAt == null && !g.heldForApproval)),
  });
  if (rencana.gabungan.length === 0 && rencana.dilewati.length === 0) return null;

  const hapusIds = rencana.gabungan.flatMap((g) => g.hapusIds);
  const barisTagihan =
    hapusIds.length === 0 ? 0 : await tx.vendorBillLine.count({ where: { poItemId: { in: hapusIds } } });
  const hasil: HasilGabungPo = { ...rencana, poId, docNumber: po.docNumber, status: po.status, barisTagihan };
  if (!opsi.terapkan || rencana.gabungan.length === 0) return hasil;
  if (!opsi.userId) throw new Error("Tidak ada admin sistem untuk mencatat riwayat penggabungan");

  const peta = new Map<string, string>();
  for (const g of rencana.gabungan) for (const id of g.hapusIds) peta.set(id, g.simpanId);

  for (const grn of po.grns) {
    const items = arahkanUlangBarisGrn(grn.items, peta);
    if (items !== null) await tx.gRN.update({ where: { id: grn.id }, data: { items } });
  }
  for (const g of rencana.gabungan) {
    await tx.vendorBillLine.updateMany({
      where: { poItemId: { in: g.hapusIds } },
      data: { poItemId: g.simpanId },
    });
    // The request link is one-to-one: the kept line holds one, the rest stay on the PO unlinked,
    // as `relinkPoItems` leaves them when an edit merges lines.
    const permintaan = await tx.itemRequestLine.findMany({
      where: { poItemId: { in: [g.simpanId, ...g.hapusIds] } },
      select: { id: true, poItemId: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    await tx.itemRequestLine.updateMany({ where: { poItemId: { in: g.hapusIds } }, data: { poItemId: null } });
    if (permintaan.length > 0 && !permintaan.some((p) => p.poItemId === g.simpanId)) {
      await tx.itemRequestLine.update({ where: { id: permintaan[0]!.id }, data: { poItemId: g.simpanId } });
    }
    await tx.pOItem.deleteMany({ where: { id: { in: g.hapusIds } } });
    await tx.pOItem.update({
      where: { id: g.simpanId },
      data: { qty: g.qty, receivedQty: g.receivedQty, notes: g.notes },
    });
  }
  if (rencana.statusBaru) {
    await tx.purchaseOrder.update({ where: { id: poId }, data: { status: rencana.statusBaru } });
    await tx.pOStatusHistory.create({
      data: {
        poId,
        status: rencana.statusBaru,
        changedById: opsi.userId,
        notes: "Baris SKU ganda digabung; jumlah diterima disesuaikan dengan GRN",
      },
    });
  }
  const tersentuh = new Set([...peta.keys(), ...peta.values()]);
  await tx.auditLog.create({
    data: {
      userId: opsi.userId,
      action: AKSI_GABUNG_BARIS_PO,
      entityType: "PurchaseOrder",
      entityId: poId,
      metadata: {
        docNumber: po.docNumber,
        statusSebelum: po.status,
        statusSesudah: rencana.statusBaru ?? po.status,
        gabungan: rencana.gabungan,
        barisSebelum: po.items
          .filter((b) => tersentuh.has(b.id))
          .map((b) => ({
            id: b.id,
            lineNo: b.lineNo,
            itemId: b.itemId,
            variantSku: b.variantSku,
            qty: Number(b.qty),
            receivedQty: Number(b.receivedQty),
            price: Number(b.price),
            notes: b.notes,
          })),
      } as unknown as Prisma.InputJsonValue,
    },
  });
  return hasil;
}

/**
 * Dry run unless `terapkan`. Each PO is its own transaction. `poIds` limits the run — a spec must
 * pass it, since without it every PO in the database is read (and written, when applying).
 */
export async function gabungBarisPoGanda(opsi: {
  terapkan: boolean;
  userId: string | null;
  poIds?: string[];
}): Promise<HasilGabungPo[]> {
  const pos = await prisma.purchaseOrder.findMany({
    where: { status: { not: "CANCELLED" }, ...(opsi.poIds ? { id: { in: opsi.poIds } } : {}) },
    select: { id: true, items: { select: { itemId: true, variantSku: true } } },
    orderBy: { docNumber: "asc" },
  });
  const hasil: HasilGabungPo[] = [];
  for (const po of pos) {
    if (new Set(po.items.map((i) => kunciSkuPo(i.itemId, i.variantSku))).size === po.items.length) continue;
    const h = opsi.terapkan
      ? await runSerializable((tx) => gabungSatuPo(tx, po.id, opsi))
      : await gabungSatuPo(prisma as unknown as Prisma.TransactionClient, po.id, opsi);
    if (h) hasil.push(h);
  }
  return hasil;
}
