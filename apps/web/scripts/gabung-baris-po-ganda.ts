/**
 * One-off (#593): merges same-SKU, same-price lines on existing POs into one line, after checking
 * them against the PO's receipts. Rules and tests: `lib/purchase-orders/gabung-baris-ganda.ts`.
 *
 * Dry run (default, writes nothing), from apps/web:
 *   corepack pnpm exec tsx scripts/gabung-baris-po-ganda.ts
 * Apply on the local bed:
 *   … --apply
 * Apply on any other database:
 *   … --apply --confirm-prod-writes
 * Limit to one PO:
 *   … --po=PO/2026/0001
 *
 * Show the dry-run list to the owner before applying on production, and run it only once the web
 * image that allocates receipts FIFO is live. Safe to run again: merged POs have nothing left.
 */
import "dotenv/config";

const terapkan = process.argv.includes("--apply");
const konfirmasi = process.argv.includes("--confirm-prod-writes");
const nomorPo = process.argv.find((a) => a.startsWith("--po="))?.slice("--po=".length);

const KETERANGAN = {
  PPN_ATAU_SATUAN_BEDA: "PPN atau satuan barisnya berbeda",
  PENERIMAAN_TIDAK_COCOK: "jumlah diterima di PO tidak cocok dengan GRN",
  PO_AKAN_TERBUKA_LAGI: "PO tertutup karena terima terhitung ganda; barangnya sebenarnya belum lengkap",
} as const;

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  console.log(`DATABASE_URL: ${url.replace(/:[^:@/]+@/, ":****@").slice(0, 80)}…`);
  console.log(`mode: ${terapkan ? "TERAPKAN" : "KERING (tidak menulis)"}`);
  if (terapkan && !/@(localhost|127\.0\.0\.1|\[::1\]):3308(\/|$)/.test(url) && !konfirmasi) {
    throw new Error("Menolak menulis: bukan basis data lokal. Tambahkan --confirm-prod-writes (dan --apply).");
  }
  const { prisma } = await import("@elorae/db");
  const { gabungBarisPoGanda } = await import("../lib/purchase-orders/gabung-baris-ganda");
  const { adminSistemTertua } = await import("../lib/users/admin-sistem");
  try {
    let poIds: string[] | undefined;
    if (nomorPo !== undefined) {
      const po = await prisma.purchaseOrder.findUnique({ where: { docNumber: nomorPo }, select: { id: true } });
      if (!po) throw new Error(`PO ${nomorPo} tidak ditemukan`);
      poIds = [po.id];
    }
    const admin = await adminSistemTertua();
    const hasil = await gabungBarisPoGanda({ terapkan, userId: admin?.id ?? null, poIds });
    const itemIds = [...new Set(hasil.flatMap((h) => [...h.gabungan, ...h.dilewati].map((b) => b.itemId)))];
    const items = await prisma.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, sku: true, nameId: true } });
    const nama = new Map(items.map((i) => [i.id, `${i.sku} ${i.nameId}`]));
    const label = (b: { itemId: string; variantSku: string | null }) =>
      `${nama.get(b.itemId) ?? b.itemId}${b.variantSku ? ` [${b.variantSku}]` : ""}`;

    for (const h of hasil) {
      console.log(`\n${h.docNumber} (${h.status}${h.statusBaru ? ` → ${h.statusBaru}` : ""})`);
      for (const g of h.gabungan) {
        console.log(
          `  GABUNG ${label(g)}: ${g.hapusIds.length + 1} baris → 1, qty ${g.qty}, diterima ${g.receivedQty}` +
            (g.terimaDibetulkan ? " (tadinya terhitung ganda, dibetulkan dari GRN)" : ""),
        );
      }
      for (const d of h.dilewati) {
        console.log(`  LEWATI ${label(d)}: ${KETERANGAN[d.alasan]} (PO ${d.diterimaDiPo}, GRN ${d.diterimaDiGrn})`);
      }
      if (h.barisTagihan > 0) console.log(`  baris tagihan yang ikut diarahkan ulang: ${h.barisTagihan}`);
    }
    console.log(
      `\nPO dengan baris ganda: ${hasil.length} | ${terapkan ? "digabung" : "akan digabung"}: ` +
        `${hasil.filter((h) => h.gabungan.length > 0).length} | perlu dicek: ${hasil.filter((h) => h.dilewati.length > 0).length}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
