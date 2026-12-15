"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  RotateCw,
  Upload,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { commitOnePoImport, preparePoImport, previewPoImport } from "@/app/actions/purchase-order-import";
import {
  PO_IMPORT_MAX_BYTES,
  PO_IMPORT_MAX_ROWS,
  poImportError,
  type PoImportCreatedSummary,
  type PoImportError,
  type PoImportErrorCode,
  type PoImportPlannedOrder,
  type PoImportPreviewResult,
  type PoImportRow,
  type PoImportValidatedResult,
} from "@/lib/purchase-orders/import/types";
import { PoImportErrorTable, PoImportPreviewList, usePoImportErrorMessage } from "./PoImportPreview";

type PoProgressStatus = "pending" | "running" | "ok" | "error";

type PoProgressRow = {
  order: PoImportPlannedOrder;
  status: PoProgressStatus;
  created?: PoImportCreatedSummary;
  errorCode?: PoImportErrorCode;
  errorDetail?: string | null;
};

type DoneResult = {
  orders: PoImportCreatedSummary[];
  failed: Array<{ docNumber: string; poGroup: string; code: PoImportErrorCode; detail: string | null }>;
  lineCount: number;
};

type Phase =
  | { kind: "idle" }
  | { kind: "reading"; fileName: string }
  | { kind: "fileError"; fileName: string; errors: PoImportError[] }
  | { kind: "checkFailed"; fileName: string; rows: PoImportRow[]; parseErrors: PoImportError[] }
  | { kind: "preview"; fileName: string; rows: PoImportRow[]; result: PoImportValidatedResult }
  | {
      kind: "importing";
      fileName: string;
      rows: PoImportRow[];
      result: PoImportValidatedResult;
      progress: PoProgressRow[];
      currentIndex: number;
    }
  | { kind: "done"; result: DoneResult };

const MAX_MB = PO_IMPORT_MAX_BYTES / (1024 * 1024);

function withParseErrors(
  result: PoImportValidatedResult,
  parseErrors: PoImportError[],
): PoImportValidatedResult {
  if (parseErrors.length === 0) return result;
  const errorRows = new Set(parseErrors.map((e) => e.row));
  return {
    ...result,
    errors: [...parseErrors, ...result.errors],
    preview: result.preview.map((group) => {
      if (!group.rows.some((row) => errorRows.has(row))) return group;
      return { ...group, hasErrors: true };
    }),
  };
}

export function PoImportPageClient() {
  const t = useTranslations("poImport");
  const errorMessage = usePoImportErrorMessage();
  const fileInput = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [commitError, setCommitError] = useState(false);

  const busy = phase.kind === "reading" || phase.kind === "importing";

  async function downloadTemplate() {
    setDownloading(true);
    try {
      const response = await fetch("/api/purchase-orders/import-template", { cache: "no-store" });
      if (!response.ok) {
        toast.error(response.status === 403 ? t("forbidden") : t("templateFailed"));
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "template-import-po.xlsx";
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(t("templateFailed"));
    } finally {
      setDownloading(false);
    }
  }

  async function handleFile(file: File) {
    setCommitError(false);
    const fileName = file.name;
    if (!fileName.toLowerCase().endsWith(".xlsx")) {
      setPhase({ kind: "fileError", fileName, errors: [poImportError("NOT_XLSX")] });
      return;
    }
    if (file.size > PO_IMPORT_MAX_BYTES) {
      setPhase({ kind: "fileError", fileName, errors: [poImportError("FILE_TOO_LARGE", { detail: String(MAX_MB) })] });
      return;
    }
    setPhase({ kind: "reading", fileName });
    let parsed: { rows: PoImportRow[]; errors: PoImportError[] };
    try {
      const { parsePoImportWorkbook } = await import("@/lib/purchase-orders/import/workbook");
      parsed = parsePoImportWorkbook(await file.arrayBuffer());
    } catch {
      setPhase({ kind: "fileError", fileName, errors: [poImportError("UNREADABLE_FILE")] });
      return;
    }
    if (parsed.rows.length === 0) {
      setPhase({ kind: "fileError", fileName, errors: parsed.errors });
      return;
    }
    await checkRows(fileName, parsed.rows, parsed.errors);
  }

  async function checkRows(fileName: string, rows: PoImportRow[], parseErrors: PoImportError[]) {
    setPhase({ kind: "reading", fileName });
    let result: PoImportPreviewResult;
    try {
      result = await previewPoImport(rows);
    } catch {
      setPhase({ kind: "checkFailed", fileName, rows, parseErrors });
      return;
    }
    if (result.status === "forbidden") {
      toast.error(t("forbidden"));
      setPhase({ kind: "idle" });
      return;
    }
    setPhase({ kind: "preview", fileName, rows, result: withParseErrors(result, parseErrors) });
  }

  async function commit() {
    if (phase.kind !== "preview") return;
    const { fileName, rows, result } = phase;
    setCommitError(false);

    let prepared;
    try {
      prepared = await preparePoImport(rows);
    } catch {
      toast.error(t("commitFailed"));
      setCommitError(true);
      return;
    }

    if (prepared.status === "forbidden") {
      toast.error(t("forbidden"));
      return;
    }
    if (prepared.status === "invalid") {
      toast.error(t("errorsTitle", { count: prepared.errors.length }));
      setPhase({ kind: "preview", fileName, rows, result: prepared });
      return;
    }

    const progress: PoProgressRow[] = prepared.plan.orders.map((order) => ({
      order,
      status: "pending",
    }));
    setPhase({
      kind: "importing",
      fileName,
      rows,
      result: prepared.result,
      progress,
      currentIndex: 0,
    });

    const created: PoImportCreatedSummary[] = [];
    const failed: DoneResult["failed"] = [];
    let lineCountOk = 0;

    for (let i = 0; i < prepared.plan.orders.length; i++) {
      const order = prepared.plan.orders[i];
      setPhase((prev) => {
        if (prev.kind !== "importing") return prev;
        const next = prev.progress.map((row, idx) =>
          idx === i ? { ...row, status: "running" as const } : row,
        );
        return { ...prev, progress: next, currentIndex: i };
      });

      let one;
      try {
        one = await commitOnePoImport(order);
      } catch {
        one = { status: "failed" as const, code: "COMMIT_FAILED" as const, detail: order.docNumber };
      }

      if (one.status === "created") {
        created.push(one.order);
        lineCountOk += one.order.lineCount;
        setPhase((prev) => {
          if (prev.kind !== "importing") return prev;
          const next = prev.progress.map((row, idx) =>
            idx === i ? { ...row, status: "ok" as const, created: one.order } : row,
          );
          return { ...prev, progress: next, currentIndex: i };
        });
      } else if (one.status === "forbidden") {
        toast.error(t("forbidden"));
        setPhase({ kind: "preview", fileName, rows, result });
        return;
      } else {
        failed.push({
          docNumber: order.docNumber,
          poGroup: order.poGroup,
          code: one.code,
          detail: one.detail,
        });
        setPhase((prev) => {
          if (prev.kind !== "importing") return prev;
          const next = prev.progress.map((row, idx) =>
            idx === i
              ? {
                  ...row,
                  status: "error" as const,
                  errorCode: one.code,
                  errorDetail: one.detail,
                }
              : row,
          );
          return { ...prev, progress: next, currentIndex: i };
        });
      }
    }

    setPhase({
      kind: "done",
      result: { orders: created, failed, lineCount: lineCountOk },
    });
  }

  function reset() {
    setPhase({ kind: "idle" });
    setCommitError(false);
    if (fileInput.current) fileInput.current.value = "";
  }

  if (phase.kind === "done") {
    const { result } = phase;
    const okCount = result.orders.length;
    const failCount = result.failed.length;
    return (
      <div className="space-y-6">
        <Header />
        <Card>
          <CardContent className="space-y-4 pt-6">
            <div className="flex items-center gap-2 text-lg font-semibold">
              {okCount > 0 ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              ) : (
                <XCircle className="h-5 w-5 text-destructive" />
              )}
              {failCount === 0
                ? t("doneTitle", { count: okCount, lines: result.lineCount })
                : t("donePartialTitle", { ok: okCount, fail: failCount, lines: result.lineCount })}
            </div>
            <p className="text-sm text-muted-foreground">
              {failCount === 0 ? t("doneSubtitle") : t("donePartialSubtitle")}
            </p>
            {okCount > 0 ? (
              <ul className="divide-y rounded-md border">
                {result.orders.map((po) => (
                  <li key={po.id}>
                    <Link
                      href={`/backoffice/purchase-orders/${po.id}`}
                      className="flex min-h-10 flex-wrap items-center justify-between gap-3 px-3 py-2 hover:bg-muted/50"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="shrink-0 font-mono text-sm font-medium">{po.docNumber}</span>
                        <span className="truncate text-sm text-muted-foreground">
                          {po.poGroup} · {po.supplierName}
                        </span>
                      </div>
                      <span className="text-sm font-medium tabular-nums">
                        Rp {po.grandTotal.toLocaleString("id-ID")}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {failCount > 0 ? (
              <div className="space-y-2">
                <p className="text-sm font-medium text-destructive">{t("failedListTitle")}</p>
                <ul className="divide-y rounded-md border border-destructive/40">
                  {result.failed.map((f) => (
                    <li
                      key={`${f.docNumber}-${f.poGroup}`}
                      className="flex min-h-10 flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm"
                    >
                      <span className="font-mono font-medium">{f.docNumber}</span>
                      <span className="text-destructive">
                        {errorMessage(poImportError(f.code, { detail: f.detail }))}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button size="lg" onClick={reset}>
                {t("importAnother")}
              </Button>
              <Link href="/backoffice/purchase-orders">
                <Button size="lg" variant="outline">
                  {t("back")}
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (phase.kind === "importing") {
    const doneCount = phase.progress.filter((p) => p.status === "ok" || p.status === "error").length;
    const pct = phase.progress.length === 0 ? 0 : Math.round((doneCount / phase.progress.length) * 100);
    return (
      <div className="space-y-6">
        <Header />
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("progressTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span>{t("progressOverall", { done: doneCount, total: phase.progress.length })}</span>
                <span className="tabular-nums text-muted-foreground">{pct}%</span>
              </div>
              <Progress value={pct} />
            </div>
            <ul className="divide-y rounded-md border">
              {phase.progress.map((row) => (
                <li key={`${row.order.docNumber}-${row.order.poGroup}`} className="space-y-2 px-3 py-3">
                  <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="shrink-0 font-mono text-sm font-medium">{row.order.docNumber}</span>
                      <span className="truncate text-sm text-muted-foreground">
                        {row.order.poGroup} · {row.order.supplierName}
                      </span>
                    </div>
                    <PoStatusLabel status={row.status} />
                  </div>
                  <Progress
                    value={row.status === "pending" ? 0 : row.status === "running" ? 55 : 100}
                    className={cn(
                      "h-2",
                      row.status === "error" && "[&_[data-slot=progress-indicator]]:bg-destructive",
                      row.status === "ok" && "[&_[data-slot=progress-indicator]]:bg-emerald-600",
                    )}
                  />
                  {row.status === "error" && row.errorCode ? (
                    <p className="text-xs text-destructive">
                      {errorMessage(poImportError(row.errorCode, { detail: row.errorDetail ?? null }))}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    );
  }

  const validated = phase.kind === "preview" ? phase.result : null;
  const errorCount = validated?.errors.length ?? 0;

  return (
    <div className={cn("space-y-6", validated && "pb-32 lg:pb-6")}>
      <Header />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("step1Title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("step1Body")}</p>
          <Button size="lg" variant="outline" onClick={() => void downloadTemplate()} disabled={downloading}>
            {downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
            {t("downloadTemplate")}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("step2Title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files[0];
              if (file && !busy) void handleFile(file);
            }}
            className={cn(
              "flex flex-col items-center gap-3 rounded-lg border-2 border-dashed px-4 py-8 text-center transition-colors",
              dragging ? "border-primary bg-primary/5" : "border-muted-foreground/25",
            )}
          >
            {phase.kind === "reading" ? (
              <>
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                <p className="text-sm">{t("reading", { file: phase.fileName })}</p>
              </>
            ) : (
              <>
                <FileSpreadsheet className="h-8 w-8 text-muted-foreground" />
                <p className="text-sm">{phase.kind === "idle" ? t("dropHint") : phase.fileName}</p>
                <p className="text-xs text-muted-foreground">
                  {t("limits", { rows: PO_IMPORT_MAX_ROWS, mb: MAX_MB })}
                </p>
                <Button size="lg" variant="secondary" onClick={() => fileInput.current?.click()} disabled={busy}>
                  <Upload className="mr-2 h-4 w-4" />
                  {phase.kind === "idle" ? t("chooseFile") : t("chooseAnother")}
                </Button>
              </>
            )}
            <input
              ref={fileInput}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.currentTarget.value = "";
                if (file) void handleFile(file);
              }}
            />
          </div>

          {phase.kind === "fileError" ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm">
              <p className="mb-2 font-medium text-destructive">{t("fileErrorTitle")}</p>
              <ul className="list-disc space-y-1 pl-5">
                {phase.errors.map((e, i) => (
                  <li key={`${e.code}-${i}`}>{errorMessage(e)}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {phase.kind === "checkFailed" ? (
            <div className="flex flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
              <p className="text-destructive">{t("checkFailed")}</p>
              <Button
                size="lg"
                variant="outline"
                className="shrink-0"
                onClick={() => void checkRows(phase.fileName, phase.rows, phase.parseErrors)}
              >
                <RotateCw className="mr-2 h-4 w-4" />
                {t("retry")}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {validated ? (
        <>
          <p className="text-sm font-medium">
            {t("summary", { pos: validated.poCount, lines: validated.lineCount })}
          </p>
          {commitError ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
              {t("commitFailed")}
            </div>
          ) : null}
          {errorCount > 0 ? (
            <Card className="border-destructive/40">
              <CardHeader>
                <CardTitle className="text-base text-destructive">{t("errorsTitle", { count: errorCount })}</CardTitle>
              </CardHeader>
              <CardContent>
                <PoImportErrorTable errors={validated.errors} />
              </CardContent>
            </Card>
          ) : null}
          {validated.preview.length > 0 ? (
            <PoImportPreviewList groups={validated.preview} ppnRatePercent={validated.ppnRatePercent} />
          ) : null}

          <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 py-3 pl-3 pr-28 backdrop-blur lg:static lg:z-auto lg:border-0 lg:bg-transparent lg:p-0 lg:pr-0 lg:backdrop-blur-none">
            <div className="mx-auto flex max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {errorCount > 0 ? (
                <p className="text-sm text-destructive">{t("fixAndReupload", { count: errorCount })}</p>
              ) : (
                <p className="text-sm text-muted-foreground">{t("readyToCommit")}</p>
              )}
              <Button
                className="h-10 shrink-0"
                onClick={() => void commit()}
                disabled={busy || errorCount > 0 || validated.poCount === 0}
              >
                {t("commit", { count: validated.poCount })}
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function PoStatusLabel({ status }: { status: PoProgressStatus }) {
  const t = useTranslations("poImport");
  if (status === "pending") {
    return <span className="text-xs text-muted-foreground">{t("progressPending")}</span>;
  }
  if (status === "running") {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" />
        {t("progressRunning")}
      </span>
    );
  }
  if (status === "ok") {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
        <CheckCircle2 className="h-3 w-3" />
        {t("progressOk")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs text-destructive">
      <XCircle className="h-3 w-3" />
      {t("progressError")}
    </span>
  );
}

function Header() {
  const t = useTranslations("poImport");
  return (
    <div className="flex items-center gap-4">
      <Link href="/backoffice/purchase-orders">
        <Button variant="ghost" size="icon" aria-label={t("back")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
      </Link>
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t("title")}</h1>
        <p className="text-muted-foreground">{t("subtitle")}</p>
      </div>
    </div>
  );
}
