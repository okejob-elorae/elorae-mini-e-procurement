"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  acknowledgeMaterialIssue,
  bukaLagiCustodyWo,
  catatPembebasanAksesori,
  getWoAccessoryCustody,
  tutupCustodyWo,
} from "@/app/actions/wo-stage-custody";
import { formatRupiah } from "@/lib/format/rupiah";

type CustodyPayload = NonNullable<Awaited<ReturnType<typeof getWoAccessoryCustody>>>;

export function KartuCustodyWo(props: {
  woId: string;
  canManage: boolean;
  /** `cmt_material_claims:decide`: debit notes, waivers, reopen. */
  canPostClaims?: boolean;
}) {
  const { woId, canManage, canPostClaims = false } = props;
  const t = useTranslations("workOrders.custodyCard");
  const pesan = (code: string) => (t.has(`err.${code}`) ? t(`err.${code}`) : t("err.GAGAL"));
  const penghalang = (b: string) => (t.has(`blocker.${b}`) ? t(`blocker.${b}`) : b);
  const labelStatusNota = (s: string) => (t.has(`claimStatus.${s}`) ? t(`claimStatus.${s}`) : s);
  const [data, setData] = useState<CustodyPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [bebas, setBebas] = useState<Record<string, { qty: string; alasan: string }>>({});
  const [alasanBuka, setAlasanBuka] = useState("");

  const reload = useCallback(async () => {
    setData(await getWoAccessoryCustody(woId));
  }, [woId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (!data || data.custodyMode !== "CUSTODY") return null;
  const namaPemasok = (id: string) => data.supplierNames[id] ?? id.slice(-6);
  const namaBarang = (id: string) => data.itemNames[id] ?? id.slice(-6);

  async function jalankan(aksi: () => Promise<{ ok: boolean; code?: string }>, berhasil: string): Promise<boolean> {
    setBusy(true);
    try {
      const hasil = await aksi();
      if (!hasil.ok) {
        toast.error(pesan(hasil.code ?? "GAGAL"));
        return false;
      }
      toast.success(berhasil);
      await reload();
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function tutup(postClaims: boolean) {
    setBusy(true);
    try {
      const hasil = await tutupCustodyWo(woId, { postClaims });
      if (!hasil.ok) {
        const alasan = hasil.blockers?.map(penghalang).join("; ");
        toast.error(alasan ? t("blockedToast", { reasons: alasan }) : pesan(hasil.code));
        return;
      }
      toast.success(
        hasil.claimIds.length ? t("toastClosedClaims", { count: hasil.claimIds.length }) : t("toastClosed")
      );
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">{t("title")}</CardTitle>
        {data.custodyClosedAt ? <Badge>{t("closed")}</Badge> : <Badge variant="outline">{t("open")}</Badge>}
      </CardHeader>
      <CardContent className="space-y-3">
        {data.unackIssues.length > 0 && (
          <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
            <p className="text-sm font-medium">{t("unackTitle")}</p>
            <ul className="space-y-1">
              {data.unackIssues.map((u) => (
                <li key={u.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-mono text-xs">{u.docNumber}</span>
                  <span className="text-muted-foreground">{namaPemasok(u.supplierId)}</span>
                  {canManage && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void jalankan(() => acknowledgeMaterialIssue({ issueId: u.id }), t("toastAcked"))}
                    >
                      {t("ack")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {data.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("col.supplier")}</TableHead>
                <TableHead>{t("col.item")}</TableHead>
                <TableHead className="text-right">{t("col.received")}</TableHead>
                <TableHead className="text-right">{t("col.unack")}</TableHead>
                <TableHead className="text-right">{t("col.returned")}</TableHead>
                <TableHead className="text-right">{t("col.allowed")}</TableHead>
                <TableHead className="text-right">{t("col.waived")}</TableHead>
                <TableHead className="text-right">{t("col.chargeable")}</TableHead>
                <TableHead className="text-right">{t("col.value")}</TableHead>
                {canPostClaims && !data.custodyClosedAt && <TableHead>{t("col.waive")}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => {
                const key = `${r.supplierId}:${r.itemId}`;
                const isian = bebas[key] ?? { qty: "", alasan: "" };
                return (
                  <TableRow key={key}>
                    <TableCell>{namaPemasok(r.supplierId)}</TableCell>
                    <TableCell>{namaBarang(r.itemId)}</TableCell>
                    <TableCell className="text-right">{r.issuedAck}</TableCell>
                    <TableCell className="text-right">{r.issuedUnack}</TableCell>
                    <TableCell className="text-right">{r.returned}</TableCell>
                    <TableCell className="text-right">{r.allowed.toLocaleString("id-ID", { maximumFractionDigits: 2 })}</TableCell>
                    <TableCell className="text-right">{r.waived}</TableCell>
                    <TableCell className="text-right">
                      {r.chargeableQty.toLocaleString("id-ID", { maximumFractionDigits: 2 })}
                      {r.overProduction ? ` (${t("overProduction")})` : ""}
                    </TableCell>
                    <TableCell className="text-right">{formatRupiah(r.chargeableRp)}</TableCell>
                    {canPostClaims && !data.custodyClosedAt && (
                      <TableCell>
                        {r.chargeableQty > 0.005 && (
                          <div className="flex flex-wrap items-center gap-1">
                            <Input
                              className="h-8 w-20"
                              inputMode="decimal"
                              aria-label={t("waiveQtyAria", { item: namaBarang(r.itemId) })}
                              placeholder={t("qtyPlaceholder")}
                              value={isian.qty}
                              onChange={(e) => setBebas((s) => ({ ...s, [key]: { ...isian, qty: e.target.value } }))}
                            />
                            <Input
                              className="h-8 w-40"
                              aria-label={t("waiveReasonAria", { item: namaBarang(r.itemId) })}
                              placeholder={t("reasonPlaceholder")}
                              maxLength={191}
                              value={isian.alasan}
                              onChange={(e) => setBebas((s) => ({ ...s, [key]: { ...isian, alasan: e.target.value } }))}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={async () => {
                                const ok = await jalankan(
                                  () =>
                                    catatPembebasanAksesori({
                                      woId,
                                      supplierId: r.supplierId,
                                      itemId: r.itemId,
                                      qty: Number(isian.qty),
                                      reason: isian.alasan,
                                    }),
                                  t("toastWaived")
                                );
                                if (ok) setBebas((s) => ({ ...s, [key]: { qty: "", alasan: "" } }));
                              }}
                            >
                              {t("waive")}
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        {data.claims.length > 0 && (
          <div className="space-y-1 text-sm">
            <p className="font-medium">{t("claimsTitle")}</p>
            <ul className="space-y-1">
              {data.claims.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs">{c.docNumber}</span>
                  <span>{namaPemasok(c.supplierId)}</span>
                  <Badge variant="outline">{labelStatusNota(c.status)}</Badge>
                  <span className="text-muted-foreground">
                    {formatRupiah(c.totalAmount)} · {t("claimRemaining", { amount: formatRupiah(c.openAmount) })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!data.custodyClosedAt && canManage && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void tutup(false)}>
              {t("close")}
            </Button>
            {canPostClaims && (
              <Button type="button" size="sm" disabled={busy} onClick={() => void tutup(true)}>
                {t("closeWithClaims")}
              </Button>
            )}
            {!data.gate.canTutup && data.gate.blockers.length > 0 && (
              <p className="w-full text-xs text-muted-foreground">
                {t("blockedHint", { reasons: data.gate.blockers.map(penghalang).join("; ") })}
              </p>
            )}
          </div>
        )}

        {data.custodyClosedAt && canPostClaims && (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-8 w-64"
              aria-label={t("reopenAria")}
              placeholder={t("reopenPlaceholder")}
              maxLength={191}
              value={alasanBuka}
              onChange={(e) => setAlasanBuka(e.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={async () => {
                if (await jalankan(() => bukaLagiCustodyWo({ woId, reason: alasanBuka }), t("toastReopened"))) {
                  setAlasanBuka("");
                }
              }}
            >
              {t("reopen")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
