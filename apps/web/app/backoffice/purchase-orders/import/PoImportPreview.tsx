"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  PO_IMPORT_COLUMNS,
  type PoImportColumnKey,
  type PoImportError,
  type PoImportErrorCode,
  type PoImportPreviewGroup,
} from "@/lib/purchase-orders/import/types";

/**
 * Exhaustive on purpose: adding a new `PoImportErrorCode` without a key here is a compile error.
 * Keep matching keys in both `id.json` and `en.json` under `poImport.err`.
 */
const ERROR_KEY: Record<PoImportErrorCode, `err.${PoImportErrorCode}`> = {
  NOT_XLSX: "err.NOT_XLSX",
  FILE_TOO_LARGE: "err.FILE_TOO_LARGE",
  UNREADABLE_FILE: "err.UNREADABLE_FILE",
  MISSING_SHEET: "err.MISSING_SHEET",
  MISSING_HEADER: "err.MISSING_HEADER",
  EMPTY_FILE: "err.EMPTY_FILE",
  TOO_MANY_ROWS: "err.TOO_MANY_ROWS",
  INVALID_PAYLOAD: "err.INVALID_PAYLOAD",
  REQUIRED: "err.REQUIRED",
  TOO_LONG: "err.TOO_LONG",
  DATE_CELL: "err.DATE_CELL",
  INVALID_NUMBER: "err.INVALID_NUMBER",
  NON_POSITIVE_NUMBER: "err.NON_POSITIVE_NUMBER",
  NEGATIVE_NUMBER: "err.NEGATIVE_NUMBER",
  INVALID_PAYMENT_TERMS: "err.INVALID_PAYMENT_TERMS",
  INVALID_DATE: "err.INVALID_DATE",
  INVALID_BOOLEAN: "err.INVALID_BOOLEAN",
  UNKNOWN_SUPPLIER: "err.UNKNOWN_SUPPLIER",
  SUPPLIER_NOT_ACTIVE: "err.SUPPLIER_NOT_ACTIVE",
  UNKNOWN_ITEM: "err.UNKNOWN_ITEM",
  ITEM_INACTIVE: "err.ITEM_INACTIVE",
  VARIANT_REQUIRED: "err.VARIANT_REQUIRED",
  UNKNOWN_VARIANT: "err.UNKNOWN_VARIANT",
  VARIANT_NOT_ALLOWED: "err.VARIANT_NOT_ALLOWED",
  UNKNOWN_UOM: "err.UNKNOWN_UOM",
  INCONSISTENT_PO_HEADER: "err.INCONSISTENT_PO_HEADER",
  DUPLICATE_DOC_NUMBER: "err.DUPLICATE_DOC_NUMBER",
  DOC_NUMBER_EXISTS: "err.DOC_NUMBER_EXISTS",
  COMMIT_FAILED: "err.COMMIT_FAILED",
  COMMIT_UNKNOWN: "err.COMMIT_UNKNOWN",
  PPN_CAMPUR: "err.PPN_CAMPUR",
  SKU_GANDA_HARGA_SAMA: "err.SKU_GANDA_HARGA_SAMA",
};

const COLUMN_HEADER = new Map<PoImportColumnKey, string>(PO_IMPORT_COLUMNS.map((c) => [c.key, c.header]));

function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString("id-ID")}`;
}

export function usePoImportErrorMessage(): (e: PoImportError) => string {
  const t = useTranslations("poImport");
  return (e) => t(ERROR_KEY[e.code], { detail: e.detail ?? "" });
}

export function PoImportErrorTable({ errors }: { errors: PoImportError[] }) {
  const t = useTranslations("poImport");
  const message = usePoImportErrorMessage();
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-16">{t("colRow")}</TableHead>
            <TableHead className="w-36">{t("colColumn")}</TableHead>
            <TableHead>{t("colMessage")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {errors.map((e, i) => (
            <TableRow key={`${e.row ?? "file"}-${e.column ?? "none"}-${e.code}-${i}`}>
              <TableCell className="tabular-nums">{e.row ?? "—"}</TableCell>
              <TableCell>{e.column ? COLUMN_HEADER.get(e.column) : "—"}</TableCell>
              <TableCell>
                {e.poGroup ? <span className="mr-2 font-mono text-xs">{e.poGroup}</span> : null}
                {message(e)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function PoImportPreviewList({
  groups,
  ppnRatePercent,
}: {
  groups: PoImportPreviewGroup[];
  ppnRatePercent: number;
}) {
  const t = useTranslations("poImport");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("previewTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {groups.map((group) => (
          <details key={group.poGroup} className="rounded-md border" open={groups.length <= 5}>
            <summary className="flex min-h-10 cursor-pointer flex-wrap items-center gap-2 px-3 py-2">
              <span className="shrink-0 font-mono text-sm font-medium underline decoration-primary underline-offset-2">
                {group.docNumber || t("autoNumber")}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{group.poGroup}</span>
              <span className="min-w-0 flex-1 truncate text-sm">
                {group.supplierName ? `${group.supplierName} (${group.supplierCode})` : group.supplierCode}
              </span>
              <Badge variant="secondary">{t("lineCount", { count: group.rows.length })}</Badge>
              <span className="text-sm font-medium tabular-nums">{formatIdr(group.grandTotal)}</span>
              {group.hasErrors ? (
                <Badge variant="destructive" className="gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  {t("hasErrors")}
                </Badge>
              ) : null}
            </summary>
            <div className="space-y-3 border-t px-3 py-3 text-sm">
              {group.similarDocNumber ? (
                <p className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  {t("similar", { docNumber: group.similarDocNumber })}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
                {group.etaDate ? <span>{t("metaEta", { value: group.etaDate })}</span> : null}
                {group.paymentTermsDays !== null ? (
                  <span>{t("metaTerms", { days: group.paymentTermsDays })}</span>
                ) : group.paymentDueDate ? (
                  <span>{t("metaDue", { value: group.paymentDueDate })}</span>
                ) : null}
              </div>

              {group.lines.length > 0 ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-14">{t("colRow")}</TableHead>
                        <TableHead>{t("colItem")}</TableHead>
                        <TableHead>{t("colVariant")}</TableHead>
                        <TableHead className="text-right">{t("colQty")}</TableHead>
                        <TableHead className="text-right">{t("colPrice")}</TableHead>
                        <TableHead>{t("colPpn")}</TableHead>
                        <TableHead className="text-right">{t("colTotal")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {group.lines.map((line) => (
                        <TableRow key={line.row}>
                          <TableCell className="tabular-nums text-muted-foreground">{line.row}</TableCell>
                          <TableCell>
                            <div className="font-mono text-xs">{line.itemSku}</div>
                            <div className="text-xs text-muted-foreground">{line.itemName}</div>
                          </TableCell>
                          <TableCell className="font-mono text-xs">{line.variantSku ?? "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {line.qty.toLocaleString("id-ID")} {line.uomCode}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatIdr(line.price)}
                            {line.typedPrice !== null ? (
                              <div className="text-xs text-muted-foreground">
                                {t("priceRounded", {
                                  typed: line.typedPrice.toLocaleString("id-ID", { maximumFractionDigits: 10 }),
                                })}
                              </div>
                            ) : null}
                          </TableCell>
                          <TableCell>{line.ppnIncluded ? t("ppnIncluded") : t("ppnExcluded")}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatIdr(line.lineTotal)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : null}

              <div className="flex flex-wrap justify-end gap-x-6 gap-y-1 border-t pt-2 text-xs">
                <span>
                  {t("subtotal")}: <strong className="tabular-nums">{formatIdr(group.subtotal)}</strong>
                </span>
                <span>
                  {t("ppnLabel", { rate: ppnRatePercent })}:{" "}
                  <strong className="tabular-nums">{formatIdr(group.taxAmount)}</strong>
                </span>
                <span>
                  {t("grandTotal")}: <strong className="tabular-nums">{formatIdr(group.grandTotal)}</strong>
                </span>
              </div>
            </div>
          </details>
        ))}
      </CardContent>
    </Card>
  );
}
