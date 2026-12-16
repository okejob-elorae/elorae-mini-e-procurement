"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { getRequestDetail } from "@/lib/item-requests/queries";
import {
  convertItemRequestLinesToPo,
  getLastPricesForSupplier,
} from "@/app/actions/item-requests";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableCombobox } from "@/components/ui/searchable-combobox";
import { TanggalInput } from "@/components/ui/tanggal-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Request = NonNullable<Awaited<ReturnType<typeof getRequestDetail>>>;
type Line = Request["lines"][number];

const day = (d: Date | string) => new Date(d).toLocaleDateString("id-ID");

export function ItemRequestDetailClient({
  request,
  userId,
  canCreatePo,
}: {
  request: Request;
  userId: string;
  canCreatePo: boolean;
}) {
  const t = useTranslations("itemRequests");
  const router = useRouter();
  const openLines = useMemo(() => request.lines.filter((l) => l.status === "OPEN"), [request.lines]);

  const [convertOpen, setConvertOpen] = useState(false);
  const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string; code: string }>>([]);
  const [supplierId, setSupplierId] = useState("");
  const [etaDate, setEtaDate] = useState("");
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Line[]>(openLines);

  const openConvert = () => {
    const lines = openLines;
    setSelected(lines);
    setSupplierId("");
    setEtaDate("");
    setPrices(Object.fromEntries(lines.map((l) => [l.id, ""])));
    setQtys(Object.fromEntries(lines.map((l) => [l.id, String(l.qty)])));
    setConvertOpen(true);
    if (suppliers.length === 0) {
      import("@/app/actions/suppliers")
        .then(({ getSuppliersForSelect }) => getSuppliersForSelect({ sync: true, approvedOnly: true }))
        .then((data: unknown) => setSuppliers(Array.isArray(data) ? data : []))
        .catch(() => toast.error(t("loadFailed")));
    }
  };

  const pickSupplier = async (id: string) => {
    setSupplierId(id);
    if (!id) return;
    const last = await getLastPricesForSupplier(
      [...new Set(selected.map((r) => r.itemId))],
      id,
    ).catch(() => ({}) as Record<string, number>);
    setPrices((prev) =>
      Object.fromEntries(
        selected.map((r) => [r.id, prev[r.id] || (last[r.itemId] != null ? String(last[r.itemId]) : "")]),
      ),
    );
  };

  const pricesValid = selected.every((r) => prices[r.id] !== "" && Number(prices[r.id]) >= 0);
  const qtysValid = selected.every((r) => {
    const q = Number(qtys[r.id]);
    return Number.isFinite(q) && q > 0;
  });

  const submitConvert = async () => {
    setBusy(true);
    try {
      const res = await convertItemRequestLinesToPo(
        {
          lineIds: selected.map((r) => r.id),
          supplierId,
          prices: Object.fromEntries(selected.map((r) => [r.id, Number(prices[r.id])])),
          qtys: Object.fromEntries(selected.map((r) => [r.id, Number(qtys[r.id])])),
          etaDate: etaDate || undefined,
        },
        userId,
      );
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(t("poCreated", { docNumber: res.docNumber }));
      setConvertOpen(false);
      router.push(`/backoffice/purchase-orders/${res.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("actionFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/backoffice/item-requests">
          <Button variant="ghost" size="icon" aria-label={t("back")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold">{request.docNumber}</h1>
          <p className="text-muted-foreground">{request.notes}</p>
        </div>
        <Badge>{t(`statusLabel.${request.status}`)}</Badge>
        {canCreatePo && openLines.length > 0 ? (
          <Button onClick={openConvert}>{t("createPoDetail")}</Button>
        ) : null}
      </div>

      <Card>
        <CardContent className="grid gap-4 pt-6 text-sm sm:grid-cols-4">
          <div>
            <p className="text-muted-foreground">{t("colSource")}</p>
            {request.sourceWo ? (
              <Link className="font-medium hover:underline" href={`/backoffice/work-orders/${request.sourceWo.id}`}>
                {request.sourceWo.docNumber}
              </Link>
            ) : (
              <p>-</p>
            )}
          </div>
          <div>
            <p className="text-muted-foreground">{t("colDate")}</p>
            <p>{day(request.createdAt)}</p>
          </div>
          <div>
            <p className="text-muted-foreground">{t("neededBy")}</p>
            <p>{request.neededBy ? day(request.neededBy) : "-"}</p>
          </div>
          <div>
            <p className="text-muted-foreground">{t("createdBy")}</p>
            <p>{request.createdBy.name ?? "-"}</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("linesTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("colItem")}</TableHead>
                <TableHead className="text-right">{t("colQty")}</TableHead>
                <TableHead>{t("colUnit")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead>PO</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {request.lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    <div>{l.itemName}</div>
                    <div className="text-xs text-muted-foreground">
                      {l.itemSku}
                      {l.variantSku ? ` · ${l.variantSku}` : ""}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">{Number(l.qty).toLocaleString()}</TableCell>
                  <TableCell>{l.uomCode}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{t(`statusLabel.${l.status}`)}</Badge>
                  </TableCell>
                  <TableCell>
                    {l.po ? (
                      <Link className="hover:underline" href={`/backoffice/purchase-orders/${l.po.id}`}>
                        {l.po.docNumber}
                      </Link>
                    ) : (
                      "-"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={convertOpen} onOpenChange={(open) => !open && !busy && setConvertOpen(false)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("convertTitle")}</DialogTitle>
            <CardDescription>{t("convertSubtitle")}</CardDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3">
              <div className="space-y-2">
                <Label>{t("supplier")}</Label>
                <SearchableCombobox
                  options={suppliers.map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }))}
                  value={supplierId}
                  onValueChange={(v) => void pickSupplier(v)}
                  placeholder={t("pickSupplier")}
                  triggerClassName="w-[280px]"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="ir-detail-eta">{t("eta")}</Label>
                <TanggalInput
                  id="ir-detail-eta"
                  className="w-[180px]"
                  value={etaDate}
                  onChange={(e) => setEtaDate(e.target.value)}
                />
              </div>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("colItem")}</TableHead>
                  <TableHead className="w-[140px] text-right">{t("colQtyPo")}</TableHead>
                  <TableHead className="w-[180px]">{t("price")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {selected.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      {r.itemName}
                      <div className="text-xs text-muted-foreground">
                        {t("requestQtyHint", {
                          qty: Number(r.qty).toLocaleString(),
                          uom: r.uomCode,
                        })}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min={0.01}
                        step="any"
                        className="text-right"
                        aria-label={`${t("colQtyPo")} ${r.itemName}`}
                        value={qtys[r.id] ?? ""}
                        onChange={(e) => setQtys((q) => ({ ...q, [r.id]: e.target.value }))}
                      />
                      {Number(qtys[r.id]) > Number(r.qty) ? (
                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                          {t("diAtasPermintaan", {
                            lebih: (Number(qtys[r.id]) - Number(r.qty)).toLocaleString(),
                          })}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min={0}
                        aria-label={`${t("price")} ${r.itemName}`}
                        value={prices[r.id] ?? ""}
                        onChange={(e) => setPrices((p) => ({ ...p, [r.id]: e.target.value }))}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConvertOpen(false)} disabled={busy}>
                {t("back")}
              </Button>
              <Button onClick={submitConvert} disabled={busy || !supplierId || !pricesValid || !qtysValid}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {t("createPoConfirm")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
