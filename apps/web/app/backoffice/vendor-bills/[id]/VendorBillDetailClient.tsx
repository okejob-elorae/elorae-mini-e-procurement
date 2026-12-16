"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { formatIDR } from "@/lib/sales-orders/format";
import type { getVendorBillDetail } from "@/lib/vendor-billing/queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BILL_STATUS_VARIANT } from "../status-variant";
import type { KonteksKoreksi } from "@/lib/vendor-billing/koreksi-utang-konteks";
import { VoidBillButton } from "./VoidBillButton";
import { KoreksiUtangCard } from "./KoreksiUtangCard";
import { namaLangkahWo } from "@/lib/vendor-billing/label-langkah-wo";
import type { BasisPpnBaris } from "@/lib/vendor-billing/ppn-baris";

type Bill = NonNullable<Awaited<ReturnType<typeof getVendorBillDetail>>>;

const BASIS_VARIANT: Record<BasisPpnBaris, "secondary" | "outline" | "default"> = {
  INCLUDE: "secondary",
  EXCLUDE: "default",
  TANPA_PPN: "outline",
};

const day = (d: Date | string) => new Date(d).toLocaleDateString("id-ID");

export function VendorBillDetailClient({
  bill,
  canVoid,
  canPay,
  canDecide,
  voidBlockedReceipts,
  konteks,
  peranBelumDipetakan,
  userId,
}: {
  bill: Bill;
  canVoid: boolean;
  canPay: boolean;
  /** `vendor_bills:decide_price` — the code `putuskanSelisihHargaAction` checks. */
  canDecide: boolean;
  /** Receipts that keep the void withheld (`penerimaanLebihBayarJikaDibatalkan`); empty when nothing does or the viewer cannot void. */
  voidBlockedReceipts: string[];
  konteks: Record<string, KonteksKoreksi>;
  peranBelumDipetakan: string[];
  userId: string;
}) {
  const t = useTranslations("vendorBills");
  const tGrn = useTranslations("vendorBills.grn");
  const tPpn = useTranslations("vendorBills.ppn");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/backoffice/vendor-bills">
          <Button variant="ghost" size="icon" aria-label={t("back")}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold">{bill.docNumber}</h1>
          <p className="text-muted-foreground">
            {bill.supplier.name} · {t("vendorInvoiceNo")} {bill.vendorInvoiceNo}
          </p>
        </div>
        <Badge className="ml-auto" variant={BILL_STATUS_VARIANT[bill.status]}>
          {t(`statusLabel.${bill.status}`)}
        </Badge>
        {canPay && (
          <Link href={`/backoffice/supplier-payments/baru?pemasok=${encodeURIComponent(bill.supplier.id)}&invoice=${encodeURIComponent(bill.id)}`}>
            <Button variant="outline">{t("payViaSupplierPayments")}</Button>
          </Link>
        )}
        {canVoid && <VoidBillButton billId={bill.id} userId={userId} />}
      </div>

      {voidBlockedReceipts.length > 0 && (
        <p className="text-sm text-muted-foreground">{t("voidBlockedBySupplierPayments", { steps: voidBlockedReceipts.join(", ") })}</p>
      )}

      {bill.lines.some((l) => l.tanpaPenerimaan) && bill.status !== "VOID" && (
        <p className="text-sm text-amber-700 dark:text-amber-400">{tGrn("barisLama")}</p>
      )}

      {bill.status === "VOID" && (
        <Card>
          <CardContent className="pt-6 text-sm">
            {t("voidedOn", { date: bill.voidedAt ? day(bill.voidedAt) : "-" })}: {bill.voidReason}
          </CardContent>
        </Card>
      )}

      {/* Header */}
      <Card>
        <CardContent className="grid gap-4 pt-6 text-sm sm:grid-cols-3">
          <div>
            <p className="text-muted-foreground">{t("billDate")}</p>
            <p className="font-medium">{day(bill.billDate)}</p>
          </div>
          <div>
            <p className="text-muted-foreground">{t("dueDate")}</p>
            <p className="font-medium">{bill.dueDate ? day(bill.dueDate) : "-"}</p>
          </div>
          <div>
            <p className="text-muted-foreground">{t("createdBy")}</p>
            <p className="font-medium">{bill.createdBy.name ?? "-"}</p>
          </div>
          {bill.notes && (
            <div className="sm:col-span-3">
              <p className="text-muted-foreground">{t("notes")}</p>
              <p className="whitespace-pre-wrap">{bill.notes}</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Line Items → Summary */}
      <Card>
        <CardHeader>
          <CardTitle>{t("linesTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("colSource")}</TableHead>
                <TableHead>{t("colItem")}</TableHead>
                <TableHead>{tPpn("colBasis")}</TableHead>
                <TableHead className="text-right">{t("colQty")}</TableHead>
                <TableHead className="text-right">{t("colPrice")}</TableHead>
                <TableHead className="text-right">{tPpn("colDpp")}</TableHead>
                <TableHead className="text-right">{tPpn("colPpn")}</TableHead>
                <TableHead className="text-right">{tPpn("colGrandTotal")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bill.lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="whitespace-normal">
                    {l.grn ? (
                      <>
                        <Link className="hover:underline" href={`/backoffice/inventory/grn/${l.grn.id}`}>
                          {l.grn.docNumber}
                        </Link>
                        <div className="text-xs text-muted-foreground">{l.grn.poDocNumber ?? tGrn("tanpaPo")}</div>
                      </>
                    ) : l.poItem ? (
                      <>
                        <Link className="hover:underline" href={`/backoffice/purchase-orders/${l.poItem.po.id}`}>
                          {l.poItem.po.docNumber}
                        </Link>
                        {l.tanpaPenerimaan && <div className="text-xs text-amber-700 dark:text-amber-400">{tGrn("barisLamaPendek")}</div>}
                      </>
                    ) : l.woStep ? (
                      <Link className="hover:underline" href={`/backoffice/work-orders/${l.woStep.wo.id}`}>
                        {l.woStep.wo.docNumber}
                      </Link>
                    ) : l.cmtMaterialClaim ? (
                      <>
                        {l.cmtMaterialClaim.docNumber}
                        <div className="text-xs text-muted-foreground">
                          <Link className="hover:underline" href={`/backoffice/work-orders/${l.cmtMaterialClaim.wo.id}`}>
                            {l.cmtMaterialClaim.wo.docNumber}
                          </Link>
                        </div>
                      </>
                    ) : (
                      "-"
                    )}
                  </TableCell>
                  <TableCell>
                    {l.itemName
                      ? `${l.itemName}${(l.variantSku ?? l.poItem?.variantSku) ? ` · ${l.variantSku ?? l.poItem?.variantSku}` : ""}`
                      : l.woStep
                        ? `${t("step")} ${l.woStep.sequence} · ${namaLangkahWo({
                            sequence: l.woStep.sequence,
                            serviceTypeName: l.woStep.serviceType?.name,
                            stepName: l.woStep.stepName,
                          })}`
                        : l.cmtMaterialClaim
                          ? t("cmtClaimLine")
                          : "-"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {l.cmtMaterialClaim ? (
                      "-"
                    ) : (
                      <Badge variant={BASIS_VARIANT[l.ppn.basis]}>
                        {tPpn(`basis.${l.ppn.basis}`)}
                        {l.ppn.tarifPersen > 0 ? ` ${l.ppn.tarifPersen}%` : ""}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{l.qty.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatIDR(l.price)}
                    {!l.cmtMaterialClaim && Math.abs(l.price - l.refPrice) > 0.005 && (
                      <Badge variant="secondary" className="ml-2">
                        {t("variance", { ref: formatIDR(l.refPrice) })}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{l.cmtMaterialClaim ? "-" : formatIDR(l.ppn.dpp)}</TableCell>
                  <TableCell className="text-right tabular-nums">{l.cmtMaterialClaim ? "-" : formatIDR(l.ppn.ppn)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatIDR(l.ppn.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <div className="mt-4 flex justify-end border-t pt-4">
            <div className="w-full max-w-sm space-y-1.5 text-sm">
              <div className="flex items-center justify-between gap-6">
                <span className="text-muted-foreground">{tPpn("subtotalDpp")}</span>
                <span className="tabular-nums">{formatIDR(bill.ringkasanPpn.dpp)}</span>
              </div>
              <div className="flex items-center justify-between gap-6">
                <span className="text-muted-foreground">{tPpn("totalPpn")}</span>
                <span className="tabular-nums">{formatIDR(bill.ringkasanPpn.ppn)}</span>
              </div>
              {bill.ringkasanPpn.potonganKlaim < 0 && (
                <div className="flex items-center justify-between gap-6">
                  <span className="text-muted-foreground">{tPpn("potonganKlaim")}</span>
                  <span className="tabular-nums">{formatIDR(bill.ringkasanPpn.potonganKlaim)}</span>
                </div>
              )}
              <div className="flex items-center justify-between gap-6 border-t pt-2 text-base font-semibold">
                <span>{tPpn("grandTotal")}</span>
                <span className="tabular-nums">{formatIDR(bill.ringkasanPpn.grandTotal)}</span>
              </div>
              <div className="flex items-center justify-between gap-6 pt-2">
                <span className="text-muted-foreground">
                  {Math.abs(bill.ringkasanPpn.grandTotal - bill.total) > 0.005 ? tPpn("totalDicatatCatatan") : t("totalDicatat")}
                </span>
                <span className="tabular-nums">{formatIDR(bill.total)}</span>
              </div>
              <div className="flex items-center justify-between gap-6">
                <span className="text-muted-foreground">{t("colPaid")}</span>
                <span className="tabular-nums">{formatIDR(bill.paidAmount)}</span>
              </div>
              {bill.supplierPaidAmount >= 0.005 && (
                <p className="text-right text-xs text-muted-foreground">
                  {t("paidSupplier")}: {formatIDR(bill.supplierPaidAmount)}
                  {bill.vendorPaidAmount >= 0.005 ? ` · ${t("paidVendor")}: ${formatIDR(bill.vendorPaidAmount)}` : ""}
                </p>
              )}
              <div className="flex items-center justify-between gap-6 border-t pt-2 font-semibold">
                <span>{t("outstanding")}</span>
                <span className="tabular-nums">{formatIDR(bill.status === "VOID" ? 0 : bill.total - bill.paidAmount)}</span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <KoreksiUtangCard
        koreksi={bill.koreksi}
        konteks={konteks}
        qtyBaris={Object.fromEntries(bill.lines.map((l) => [l.id, l.qty]))}
        canDecide={canDecide}
        peranBelumDipetakan={peranBelumDipetakan}
      />

      <Tabs defaultValue="supplier-payments" className="space-y-4">
        <TabsList className="flex flex-wrap h-auto">
          <TabsTrigger value="supplier-payments">
            {t("supplierPaymentsTitle")} ({bill.supplierPayments.length})
          </TabsTrigger>
          <TabsTrigger value="vendor-payments">
            {t("vendorPaymentsTitle")} ({bill.allocations.length})
          </TabsTrigger>
          <TabsTrigger value="journals">
            {t("journalsTitle")} ({bill.journals.length})
          </TabsTrigger>
        </TabsList>
        <TabsContent value="supplier-payments">
          <Card>
            <CardHeader>
              <CardTitle>{t("supplierPaymentsTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {bill.supplierPayments.length === 0 ? (
                <p className="text-muted-foreground">{t("noSupplierPayments")}</p>
              ) : (
                <ul className="space-y-1">
                  {bill.supplierPayments.map((p) => (
                    <li key={p.id}>
                      <Link className="hover:underline" href={`/backoffice/supplier-payments/${p.paymentId}`}>
                        {p.docNumber}
                      </Link>{" "}
                      · {day(p.date)} · {p.target} · {formatIDR(p.amount)}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="vendor-payments">
          <Card>
            <CardHeader>
              <CardTitle>{t("vendorPaymentsTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {bill.allocations.length === 0 ? (
                <p className="text-muted-foreground">{t("noPayments")}</p>
              ) : (
                <ul className="space-y-1">
                  {bill.allocations.map((a) => (
                    <li key={a.id} className={a.payment.voidedAt ? "text-muted-foreground line-through" : ""}>
                      <Link className="hover:underline" href={`/backoffice/vendor-payments/${a.payment.id}`}>
                        {a.payment.docNumber}
                      </Link>{" "}
                      · {day(a.payment.paidAt)} · {formatIDR(a.amount)}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="journals">
          <Card>
            <CardHeader>
              <CardTitle>{t("journalsTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {bill.journals.length === 0 ? (
                <p className="text-muted-foreground">{t("noJournal")}</p>
              ) : (
                <ul className="space-y-1">
                  {bill.journals.map((j) => (
                    <li key={j.id}>
                      <Link className="hover:underline" href={`/backoffice/finance/journals/${j.id}`}>
                        {j.sourceType} · {day(j.date)}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
