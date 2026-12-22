import { prisma } from "@elorae/db";
import type { UnitAkrual } from "./aturan";
import { selaraskanAkrual } from "./selaras";

/** What just changed. A receipt on a PO brings its siblings: PO-wide credits are spread over all of them. */
export type RujukanAkrual = {
  grnIds?: string[];
  woStepIds?: string[];
  fgReceiptId?: string;
  poId?: string;
  billId?: string;
  vendorReturnId?: string;
  waiverId?: string;
  correctionId?: string;
  paymentId?: string;
};

export async function unitDariRujukan(r: RujukanAkrual): Promise<UnitAkrual[]> {
  const grn = new Set(r.grnIds ?? []);
  const step = new Set(r.woStepIds ?? []);
  const po = new Set(r.poId ? [r.poId] : []);
  const catat = (jenis: string, id: string | null) => {
    if (id) (jenis === "GRN" ? grn : jenis === "WO_STEP" ? step : new Set<string>()).add(id);
  };
  if (r.fgReceiptId) {
    const f = await prisma.fGReceipt.findUnique({ where: { id: r.fgReceiptId }, select: { wo: { select: { steps: { select: { id: true } } } } } });
    for (const s of f?.wo.steps ?? []) step.add(s.id);
  }
  if (r.billId) {
    const lines = await prisma.vendorBillLine.findMany({ where: { billId: r.billId }, select: { grnId: true, woStepId: true, poItem: { select: { poId: true } } } });
    for (const l of lines) {
      catat("GRN", l.grnId);
      catat("WO_STEP", l.woStepId);
      if (l.poItem) po.add(l.poItem.poId);
    }
  }
  if (r.vendorReturnId) {
    const v = await prisma.vendorReturn.findUnique({ where: { id: r.vendorReturnId }, select: { grnId: true, poId: true } });
    catat("GRN", v?.grnId ?? null);
    if (v?.poId) po.add(v.poId);
  }
  if (r.waiverId) {
    const w = await prisma.supplierInvoiceWaiver.findUnique({ where: { id: r.waiverId }, select: { sourceType: true, sourceId: true } });
    if (w) catat(w.sourceType, w.sourceId);
  }
  if (r.correctionId) {
    const k = await prisma.supplierPayableCorrection.findUnique({ where: { id: r.correctionId }, select: { sourceType: true, sourceId: true } });
    if (k) catat(k.sourceType, k.sourceId);
  }
  if (r.paymentId) {
    const a = await prisma.supplierPaymentAllocation.findMany({ where: { paymentId: r.paymentId }, select: { targetType: true, targetId: true } });
    for (const x of a) catat(x.targetType, x.targetId);
  }
  if (grn.size > 0) {
    for (const g of await prisma.gRN.findMany({ where: { id: { in: [...grn] }, poId: { not: null } }, select: { poId: true } })) po.add(g.poId!);
  }
  if (po.size > 0) for (const g of await prisma.gRN.findMany({ where: { poId: { in: [...po] } }, select: { id: true } })) grn.add(g.id);
  return [...[...grn].map((id) => ({ jenis: "GRN" as const, id })), ...[...step].map((id) => ({ jenis: "WO_STEP" as const, id }))];
}

/**
 * Called after commit by everything that changes what is owed or billed on a receipt. Never throws: the
 * journal sweep finds whatever this leaves behind. Off under vitest, like the other operational hooks,
 * because specs share a database whose accounts may be mapped.
 */
export async function kaitAkrualUtang(rujukan: RujukanAkrual, olehUserId: string, opsi: { penerimaanBaru?: boolean } = {}): Promise<void> {
  if (process.env.VITEST && process.env.UJI_KAIT_AKRUAL_UTANG !== "1") return;
  try {
    await selaraskanAkrual(await unitDariRujukan(rujukan), olehUserId, { bolehPertama: opsi.penerimaanBaru });
  } catch (e) {
    console.error("[akrual-utang] penyelarasan gagal, menunggu sapuan jurnal", rujukan, e);
  }
}
