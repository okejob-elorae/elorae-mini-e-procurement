"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeft, CheckCircle2, Download, FileSpreadsheet, Loader2, RotateCw, Upload, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { commitOneItemImport, notifyItemImportFinished, previewItemImport } from "@/app/actions/item-import";
import { saluranDariCentang, type SaluranJual } from "@/lib/items/saluran-jual";
import {
  ITEM_IMPORT_MAX_BYTES,
  ITEM_IMPORT_MAX_ROWS,
  importError,
  type ItemImportCommitOneResult,
  type ItemImportCreatedSummary,
  type ItemImportError,
  type ItemImportPreviewItem,
  type ItemImportPreviewResult,
  type ItemImportRow,
  type ItemImportValidatedResult,
} from "@/lib/items/import/types";
import { ImportErrorTable, ImportPreviewList, useImportErrorMessage } from "./ItemImportPreview";

type ItemProgressStatus = "pending" | "running" | "ok" | "error";

type ItemProgressRow = {
  item: ItemImportPreviewItem;
  status: ItemProgressStatus;
  error?: ItemImportError;
};

type DoneResult = {
  fileName: string;
  created: ItemImportCreatedSummary[];
  failed: Array<{ item: ItemImportPreviewItem; error: ItemImportError }>;
  /** Rows of the failed items, so they can be checked again without uploading. */
  failedRows: ItemImportRow[];
  /** Null unless a finished good was created: materials have no channel. */
  salesChannel: SaluranJual | null;
};

type Phase =
  | { kind: "idle" }
  | { kind: "reading"; fileName: string }
  | { kind: "fileError"; fileName: string; errors: ItemImportError[] }
  | { kind: "checkFailed"; fileName: string; rows: ItemImportRow[]; parseErrors: ItemImportError[] }
  | { kind: "preview"; fileName: string; rows: ItemImportRow[]; result: ItemImportValidatedResult }
  | { kind: "importing"; progress: ItemProgressRow[] }
  | { kind: "done"; result: DoneResult };

const MAX_MB = ITEM_IMPORT_MAX_BYTES / (1024 * 1024);

const isFinishedGood = (item: ItemImportPreviewItem): boolean => item.type === "FINISHED_GOOD";

/**
 * Row-level parse errors (a date-formatted cell) are not a file failure: the rows still go through
 * the server check, and these errors are put in front of its result so commit stays blocked.
 */
function withParseErrors(
  result: ItemImportValidatedResult,
  parseErrors: ItemImportError[],
): ItemImportValidatedResult {
  if (parseErrors.length === 0) return result;
  const errorRows = new Set(parseErrors.map((e) => e.row));
  return {
    ...result,
    errors: [...parseErrors, ...result.errors],
    preview: result.preview.map((item) => {
      if (!item.rows.some((row) => errorRows.has(row))) return item;
      return { ...item, hasErrors: true };
    }),
  };
}

export function ItemImportPageClient() {
  const t = useTranslations("itemImport");
  const tItems = useTranslations("items");
  const errorMessage = useImportErrorMessage();
  const fileInput = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  // Saluran jual semua produk di berkas ini (jawaban pemilik P3): minimal satu centang.
  const [saluranMarketplace, setSaluranMarketplace] = useState(false);
  const [saluranOffline, setSaluranOffline] = useState(false);
  const salesChannel = saluranDariCentang({ marketplace: saluranMarketplace, offline: saluranOffline });
  const [dragging, setDragging] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [commitError, setCommitError] = useState(false);

  const [preparing, setPreparing] = useState(false);
  const committing = useRef(false);

  const busy = preparing || phase.kind === "reading" || phase.kind === "importing";

  async function downloadTemplate() {
    setDownloading(true);
    try {
      const response = await fetch("/api/items/import-template", { cache: "no-store" });
      if (!response.ok) {
        toast.error(response.status === 403 ? t("forbidden") : t("templateFailed"));
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "template-import-barang.xlsx";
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
    setSaluranMarketplace(false);
    setSaluranOffline(false);
    const fileName = file.name;
    if (!fileName.toLowerCase().endsWith(".xlsx")) {
      setPhase({ kind: "fileError", fileName, errors: [importError("NOT_XLSX")] });
      return;
    }
    if (file.size > ITEM_IMPORT_MAX_BYTES) {
      setPhase({ kind: "fileError", fileName, errors: [importError("FILE_TOO_LARGE", { detail: String(MAX_MB) })] });
      return;
    }
    setPhase({ kind: "reading", fileName });
    let parsed: { rows: ItemImportRow[]; errors: ItemImportError[] };
    try {
      const { parseItemImportWorkbook } = await import("@/lib/items/import/workbook");
      parsed = parseItemImportWorkbook(await file.arrayBuffer());
    } catch {
      setPhase({ kind: "fileError", fileName, errors: [importError("UNREADABLE_FILE")] });
      return;
    }
    /* A file-level failure returns no rows; row-level errors come back beside the rows. */
    if (parsed.rows.length === 0) {
      setPhase({ kind: "fileError", fileName, errors: parsed.errors });
      return;
    }
    await checkRows(fileName, parsed.rows, parsed.errors);
  }

  /* A failure here is the server's, not the file's, so the parsed rows are kept for a retry. */
  async function checkRows(fileName: string, rows: ItemImportRow[], parseErrors: ItemImportError[]) {
    setPhase({ kind: "reading", fileName });
    let result: ItemImportPreviewResult;
    try {
      result = await previewItemImport(rows);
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
    // The ref, not the disabled button, is what stops a fast second click.
    if (phase.kind !== "preview" || committing.current) return;
    if (phase.result.preview.some(isFinishedGood) && !salesChannel) {
      toast.error(t("saluranWajib"));
      return;
    }
    committing.current = true;
    setPreparing(true);
    try {
      await runImport(phase.fileName, phase.rows);
    } finally {
      committing.current = false;
      setPreparing(false);
    }
  }

  async function runImport(fileName: string, rows: ItemImportRow[]) {
    setCommitError(false);

    let checked: ItemImportPreviewResult;
    try {
      checked = await previewItemImport(rows);
    } catch {
      toast.error(t("commitFailed"));
      setCommitError(true);
      return;
    }
    if (checked.status === "forbidden") {
      toast.error(t("forbidden"));
      return;
    }
    if (checked.errors.length > 0) {
      toast.error(t("errorsTitle", { count: checked.errors.length }));
      setPhase({ kind: "preview", fileName, rows, result: checked });
      return;
    }

    const items = checked.preview;
    const channel = items.some(isFinishedGood) ? salesChannel : null;
    const rowByNumber = new Map(rows.map((r) => [r.row, r]));
    const rowsOf = (item: ItemImportPreviewItem) => item.rows.flatMap((n) => rowByNumber.get(n) ?? []);
    setPhase({ kind: "importing", progress: items.map((item) => ({ item, status: "pending" })) });
    const update = (index: number, change: Partial<ItemProgressRow>) =>
      setPhase((prev) =>
        prev.kind === "importing"
          ? { ...prev, progress: prev.progress.map((row, i) => (i === index ? { ...row, ...change } : row)) }
          : prev,
      );

    const created: ItemImportCreatedSummary[] = [];
    const failed: DoneResult["failed"] = [];
    let finishedGoodCreated = false;
    for (let i = 0; i < items.length; i++) {
      update(i, { status: "running" });
      let one: ItemImportCommitOneResult;
      try {
        one = await commitOneItemImport(rowsOf(items[i]), { salesChannel: channel });
      } catch {
        // The response was lost; the server may still have saved the item.
        one = { status: "failed", error: importError("COMMIT_UNKNOWN") };
      }
      if (one.status === "created") {
        created.push(one.item);
        finishedGoodCreated ||= isFinishedGood(items[i]);
        update(i, { status: "ok" });
        continue;
      }
      if (one.status === "forbidden") toast.error(t("forbidden"), { id: "item-import-forbidden" });
      const error = one.status === "failed" ? one.error : importError("COMMIT_FAILED");
      failed.push({ item: items[i], error });
      update(i, { status: "error", error });
    }

    if (created.length > 0) void notifyItemImportFinished(created.map((item) => item.id)).catch(() => {});
    setPhase({
      kind: "done",
      result: { fileName, created, failed, failedRows: failed.flatMap((f) => rowsOf(f.item)), salesChannel: finishedGoodCreated ? channel : null },
    });
  }

  function reset() {
    setPhase({ kind: "idle" });
    setSaluranMarketplace(false);
    setSaluranOffline(false);
    setCommitError(false);
    if (fileInput.current) fileInput.current.value = "";
  }

  if (phase.kind === "done") {
    const { result } = phase;
    const okCount = result.created.length;
    const failCount = result.failed.length;
    const variantCount = result.created.reduce((sum, item) => sum + item.variantCount, 0);
    const jubelioLine = result.created.some((item) => item.jubelioRequested) ? t("doneJubelioQueued") : t("doneJubelioSkipped");
    return (
      <div className="space-y-6">
        <PageHeader />
        <Card>
          <CardContent className="space-y-4 pt-6">
            <div className="flex items-center gap-2 text-lg font-semibold">
              {okCount > 0 ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              ) : (
                <XCircle className="h-5 w-5 text-destructive" />
              )}
              {failCount === 0
                ? t("doneTitle", { count: okCount, variants: variantCount })
                : t("donePartialTitle", { ok: okCount, fail: failCount })}
            </div>
            {okCount > 0 && result.salesChannel ? (
              <p className="text-sm text-muted-foreground">
                {tItems(`saluran.${result.salesChannel}`)} · {jubelioLine}
              </p>
            ) : null}
            {failCount > 0 ? (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">{t("donePartialSubtitle")}</p>
                <p className="text-sm font-medium text-destructive">{t("failedListTitle")}</p>
                <ul className="divide-y rounded-md border border-destructive/40">
                  {result.failed.map(({ item, error }) => (
                    <li
                      key={item.artikel}
                      className="flex min-h-10 flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm"
                    >
                      <span className="font-mono font-medium">{item.artikel}</span>
                      <span className="text-destructive">{errorMessage(error)}</span>
                    </li>
                  ))}
                </ul>
                <Button
                  size="lg"
                  variant="outline"
                  onClick={() => void checkRows(result.fileName, result.failedRows, [])}
                >
                  <RotateCw className="mr-2 h-4 w-4" />
                  {t("recheckFailed", { count: failCount })}
                </Button>
              </div>
            ) : null}
            {okCount > 0 ? (
              <ul className="max-h-[32rem] divide-y overflow-y-auto rounded-md border">
                {result.created.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={`/backoffice/items/${item.id}`}
                      className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-muted/50"
                    >
                      <span className="max-w-[45%] shrink-0 truncate font-mono text-sm" title={item.sku}>
                        {item.sku}
                      </span>
                      <span className="min-w-0 truncate text-sm">{item.nameId}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button size="lg" onClick={reset}>{t("importAnother")}</Button>
              <Link href="/backoffice/items">
                <Button size="lg" variant="outline">{t("back")}</Button>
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
        <PageHeader />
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
              <p className="text-xs text-muted-foreground">{t("progressKeepOpen")}</p>
            </div>
            <ul className="max-h-[32rem] divide-y overflow-y-auto rounded-md border">
              {phase.progress.map((row) => (
                <li key={row.item.artikel} className="px-3 py-2">
                  <div className="flex min-h-6 items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="shrink-0 font-mono text-sm font-medium">{row.item.artikel}</span>
                      <span className="truncate text-sm text-muted-foreground">{row.item.nameId}</span>
                    </div>
                    <ItemStatusLabel status={row.status} />
                  </div>
                  {row.error ? <p className="text-xs text-destructive">{errorMessage(row.error)}</p> : null}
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
  const finishedGoods = validated?.preview.filter(isFinishedGood) ?? [];
  const similarCount = validated?.preview.filter((item) => item.similarSku !== null).length ?? 0;
  /* Jubelio cannot take an item with no Kategori (or one not mapped to a Jubelio category). */
  const jubelioNoCategoryCount = finishedGoods.filter((item) => item.categoryName === null).length;
  const channelMissing = finishedGoods.length > 0 && !salesChannel;

  return (
    <div className={cn("space-y-6", validated && "pb-56 lg:pb-6")}>
      <PageHeader />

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
                <p className="text-sm">
                  {phase.kind === "idle" ? t("dropHint") : phase.fileName}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("limits", { rows: ITEM_IMPORT_MAX_ROWS, mb: MAX_MB })}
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
            {t("summary", { artikel: validated.artikelCount, variants: validated.variantCount })}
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
                <ImportErrorTable errors={validated.errors} />
              </CardContent>
            </Card>
          ) : null}
          {similarCount > 0 ? (
            <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
              {t("similarSummary", { count: similarCount })}
            </div>
          ) : null}
          {validated.preview.length > 0 ? <ImportPreviewList items={validated.preview} /> : null}

          <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 py-3 pl-3 pr-28 backdrop-blur lg:static lg:z-auto lg:border-0 lg:bg-transparent lg:p-0 lg:pr-0 lg:backdrop-blur-none">
            <div className="mx-auto flex max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {errorCount > 0 ? (
                <p className="text-sm text-destructive">{t("fixAndReupload", { count: errorCount })}</p>
              ) : finishedGoods.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("readyToCommit")}</p>
              ) : (
                <fieldset className="space-y-1 text-sm">
                  <legend className="font-medium">{t("saluranJudul")}</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <label className="flex min-h-10 cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={saluranMarketplace}
                        onCheckedChange={(v) => setSaluranMarketplace(v === true)}
                        disabled={busy}
                      />
                      <span>{t("saluranMarketplace")}</span>
                    </label>
                    <label className="flex min-h-10 cursor-pointer items-center gap-2">
                      <Checkbox checked={saluranOffline} onCheckedChange={(v) => setSaluranOffline(v === true)} disabled={busy} />
                      <span>{t("saluranOffline")}</span>
                    </label>
                  </div>
                  <span className="block text-xs text-muted-foreground">{t("saluranHint")}</span>
                  {!salesChannel ? <span className="block text-xs text-destructive">{t("saluranWajib")}</span> : null}
                  {saluranMarketplace && jubelioNoCategoryCount > 0 ? (
                    <span className="block text-xs text-muted-foreground">
                      {t("jubelioNoCategory", { count: jubelioNoCategoryCount })}
                    </span>
                  ) : null}
                </fieldset>
              )}
              <Button
                className="h-10 shrink-0"
                onClick={() => void commit()}
                disabled={busy || errorCount > 0 || channelMissing}
              >
                {preparing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {preparing ? t("committing") : t("commit", { count: validated.artikelCount })}
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function ItemStatusLabel({ status }: { status: ItemProgressStatus }) {
  const t = useTranslations("itemImport");
  if (status === "pending") {
    return <span className="shrink-0 text-xs text-muted-foreground">{t("progressPending")}</span>;
  }
  if (status === "running") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" />
        {t("progressRunning")}
      </span>
    );
  }
  if (status === "ok") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-emerald-600">
        <CheckCircle2 className="h-3 w-3" />
        {t("progressOk")}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-destructive">
      <XCircle className="h-3 w-3" />
      {t("progressError")}
    </span>
  );
}

function PageHeader() {
  const t = useTranslations("itemImport");
  return (
    <div className="flex items-center gap-4">
      <Link href="/backoffice/items">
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
