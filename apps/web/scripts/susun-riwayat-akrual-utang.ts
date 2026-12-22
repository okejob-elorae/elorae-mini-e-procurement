/**
 * One-off (#600): restates past receipts into "Hutang yang Belum Tertagih" on their original dates.
 * Rules and tests: `lib/finance/akrual-utang/`.
 *
 * Before applying: map "Hutang yang Belum Tertagih" in Keuangan → Pemetaan akun, back up, show Keuangan
 * the dry run, and have them reopen any closed month it lists.
 *
 * Dry run (default, writes nothing), from apps/web:
 *   corepack pnpm exec tsx scripts/susun-riwayat-akrual-utang.ts
 * With every receipt's moves:
 *   … --rinci
 * Apply on the local bed:
 *   … --apply
 * Apply on any other database:
 *   … --apply --confirm-prod-writes
 *
 * Safe to run again: a receipt that already has its history is only brought up to date.
 */
import "dotenv/config";

const terapkan = process.argv.includes("--apply");
const konfirmasi = process.argv.includes("--confirm-prod-writes");
const rinci = process.argv.includes("--rinci");
const rupiah = (sen: number) => `Rp ${(sen / 100).toLocaleString("id-ID", { minimumFractionDigits: 2 })}`;

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  console.log(`DATABASE_URL: ${url.replace(/:[^:@/]+@/, ":****@").slice(0, 80)}…`);
  console.log(`mode: ${terapkan ? "TERAPKAN" : "KERING (tidak menulis)"}`);
  if (terapkan && !/@(localhost|127\.0\.0\.1|\[::1\]):3308(\/|$)/.test(url) && !konfirmasi) {
    throw new Error("Menolak menulis: bukan basis data lokal. Tambahkan --confirm-prod-writes (dan --apply).");
  }
  const { prisma } = await import("@elorae/db");
  const { susunRiwayatAkrual } = await import("../lib/finance/akrual-utang/susun-riwayat");
  const { saldoHutangUsahaBukuBesarSen } = await import("../lib/purchasing/pembayaran-hutang-queries");
  const { adminSistemTertua } = await import("../lib/users/admin-sistem");
  try {
    const sebelum = await saldoHutangUsahaBukuBesarSen();
    const r = await susunRiwayatAkrual({ terapkan, olehUserId: (await adminSistemTertua())?.id ?? null });
    if (!r.aktif) {
      console.log("\nAkun \"Hutang yang Belum Tertagih\" belum dipetakan (atau sama dengan Hutang Usaha). Petakan dulu di Keuangan → Pemetaan akun.");
      return;
    }
    if (rinci) {
      for (const b of r.baris) {
        console.log(`\n${b.nomor} — sisa belum tertagih ${rupiah(b.saldoAkhirSen)}`);
        for (const g of b.gerak) console.log(`  ${g.tanggal}  ${g.deltaSen > 0 ? "+" : "−"} ${rupiah(Math.abs(g.deltaSen))}`);
      }
    }
    console.log(`\nPenerimaan diperiksa: ${r.penerimaan} | perlu jurnal: ${r.baris.length} | jurnal: ${r.baris.reduce((s, b) => s + b.gerak.length, 0)}`);
    console.log("Perubahan \"Hutang yang belum tertagih\" per bulan (saldo berjalan):");
    let saldo = 0;
    for (const [bulan, n] of [...r.perBulanSen].sort(([a], [b]) => a.localeCompare(b))) {
      saldo += n;
      console.log(`  ${bulan}  ${n >= 0 ? "+" : "−"} ${rupiah(Math.abs(n))}  →  ${rupiah(saldo)}${r.bulanTertutup.includes(bulan) ? "  (bulan DITUTUP)" : ""}`);
    }
    if (r.bulanTertutup.length > 0) console.log(`\nMinta Keuangan membuka dulu: ${r.bulanTertutup.join(", ")}`);
    if (terapkan) {
      const sesudah = await saldoHutangUsahaBukuBesarSen();
      console.log(`\nJurnal diposting: ${r.jurnalDiposting}`);
      console.log(`Hutang Usaha + Belum Tertagih: sebelum ${rupiah(sebelum ?? 0)}, sesudah ${rupiah(sesudah ?? 0)}${sebelum === sesudah ? " (sama)" : " — BERBEDA, periksa!"}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
