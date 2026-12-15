"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  getWoAccessoryCustody,
  tutupCustodyWo,
} from "@/app/actions/wo-stage-custody";
import { formatRupiah } from "@/lib/format/rupiah";

type CustodyPayload = NonNullable<Awaited<ReturnType<typeof getWoAccessoryCustody>>>;

export function KartuCustodyWo(props: {
  woId: string;
  canManage: boolean;
  canPostClaims?: boolean;
}) {
  const { woId, canManage, canPostClaims = false } = props;
  const [data, setData] = useState<CustodyPayload | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const row = await getWoAccessoryCustody(woId);
    setData(row);
  }, [woId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (!data || data.custodyMode !== "CUSTODY") return null;

  async function ack(issueId: string) {
    setBusy(true);
    try {
      const hasil = await acknowledgeMaterialIssue({ issueId });
      if (!hasil.ok) {
        toast.error(`Konfirmasi gagal: ${hasil.code}`);
        return;
      }
      toast.success("Pengeluaran aksesoris dikonfirmasi");
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function tutup(postClaims: boolean) {
    setBusy(true);
    try {
      const hasil = await tutupCustodyWo(woId, { postClaims });
      if (!hasil.ok) {
        toast.error(
          `Tutup custody gagal: ${hasil.code}${hasil.blockers?.length ? ` (${hasil.blockers.join(", ")})` : ""}`
        );
        return;
      }
      toast.success(
        postClaims
          ? `Custody ditutup${hasil.claimIds.length ? ` · ${hasil.claimIds.length} nota debet` : ""}`
          : "Custody ditutup (tanpa nota debet)"
      );
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">Custody aksesoris (provisional)</CardTitle>
        {data.custodyClosedAt ? (
          <Badge>Ditutup</Badge>
        ) : (
          <Badge variant="outline">Belum tutup</Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {data.unackIssues.length > 0 && (
          <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
            <p className="text-sm font-medium">Pengeluaran aksesoris belum dikonfirmasi (blokir Tutup)</p>
            <ul className="space-y-1">
              {data.unackIssues.map((u) => (
                <li key={u.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-mono text-xs">{u.docHint}</span>
                  {canManage && (
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void ack(u.id)}>
                      Konfirmasi diterima
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {data.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Belum ada aksesoris ber-custody pada WO ini.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Supplier</TableHead>
                <TableHead>Item</TableHead>
                <TableHead className="text-right">Ack</TableHead>
                <TableHead className="text-right">Unack</TableHead>
                <TableHead className="text-right">Kembali</TableHead>
                <TableHead className="text-right">Allowed</TableHead>
                <TableHead className="text-right">Chargeable</TableHead>
                <TableHead className="text-right">Rp</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => (
                <TableRow key={`${r.supplierId}-${r.itemId}`}>
                  <TableCell className="font-mono text-xs">{r.supplierId.slice(-6)}</TableCell>
                  <TableCell className="font-mono text-xs">{r.itemId.slice(-6)}</TableCell>
                  <TableCell className="text-right">{r.issuedAck}</TableCell>
                  <TableCell className="text-right">
                    {r.issuedUnack}
                    {r.unackBlocker ? " !" : ""}
                  </TableCell>
                  <TableCell className="text-right">{r.returned}</TableCell>
                  <TableCell className="text-right">{r.allowed.toFixed(2)}</TableCell>
                  <TableCell className="text-right">
                    {r.chargeableQty.toFixed(2)}
                    {r.overProduction ? " (anomali)" : ""}
                  </TableCell>
                  <TableCell className="text-right">{formatRupiah(r.chargeableRp)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {!data.custodyClosedAt && canManage && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void tutup(false)}>
              Tutup custody (cek saja)
            </Button>
            {canPostClaims && (
              <Button type="button" size="sm" disabled={busy} onClick={() => void tutup(true)}>
                Tutup + buat nota debet
              </Button>
            )}
            {!data.gate.canTutup && data.gate.blockers.length > 0 && (
              <p className="text-xs text-muted-foreground w-full">
                Gate: {data.gate.blockers.join(", ")}
                {data.gate.unexplained.length
                  ? ` · residual ${data.gate.unexplained.length} baris (pakai nota debet atau kembalikan/waive dulu untuk tutup tanpa claim)`
                  : ""}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
