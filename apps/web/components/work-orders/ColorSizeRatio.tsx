"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { matchKey } from "@/lib/items/match-key";
import { getFinishedGoodVariantAxes } from "@/app/actions/work-order-variant-stock";
import {
  evenRatios,
  formatRatioPercent,
  groupVariantsByColor,
  fabricsForColor,
  piecesFromColorFabrics,
  piecesFromPlannedRatios,
  piecesToRatioRows,
  roundRatioPercent,
  splitPiecesByRatio,
  storeRatioPercent,
  weightsFromPieces,
  type FabricRuleRow,
  type RatioRow,
  type VariantAxisRow,
} from "@/lib/work-orders/color-ratio";

export type VariantRatioRow = RatioRow;

export type VariantStockEntry = { onHand: number; available: number };

type SizeMode = "ratio" | "percent";

type ColorSizeRatioProps = {
  finishedGoodId: string;
  rows: VariantRatioRow[];
  onRowsChange: (rows: VariantRatioRow[]) => void;
  stock: Record<string, VariantStockEntry> | null;
  stockState: "loading" | "ready" | "error";
  /** BOM rules of the finished good; the fabrics of each colour are derived once axes load (#576). */
  fabricRules?: FabricRuleRow[];
  /** Saved pieces of the WO being edited; left out on a new WO. Read once, never fed back. */
  initialPlannedQty?: number;
  /** The WO's total pieces: the sum of the colours in ratio mode, the typed total in percent mode. */
  onTotalPiecesChange: (pcs: number) => void;
};

const isFallbackKey = (variantSku: string) => /^variant-\d+$/.test(variantSku);

/**
 * Colour-first variant ratio (#410 / #576): pick colours, set size split as ratio (default)
 * or percent, optionally derive colour pcs from fabric qty. Emitted rows stay ratioPercent
 * of the whole WO so planning keeps working. Give it `key={finishedGoodId}`: its pieces and
 * weights belong to one finished good.
 *
 * Callers: work-orders/new/page.tsx, work-orders/[id]/edit/page.tsx.
 */
export function ColorSizeRatio({
  finishedGoodId,
  rows,
  onRowsChange,
  stock,
  stockState,
  fabricRules = [],
  initialPlannedQty = 0,
  onTotalPiecesChange,
}: ColorSizeRatioProps) {
  const t = useTranslations("workOrders");
  const [loaded, setLoaded] = useState<{ finishedGoodId: string; rows: VariantAxisRow[] } | null>(null);
  const [mode, setMode] = useState<SizeMode>("ratio");
  const [weights, setWeights] = useState<Record<string, number>>({});
  const [colorPieces, setColorPieces] = useState<Record<string, number>>({});
  /** Fabric qty keyed by `${colorKey}::${fabricKey}`. */
  const [fabricQty, setFabricQty] = useState<Record<string, number>>({});
  /** Total pcs typed in percent mode. */
  const [percentTotal, setPercentTotal] = useState(0);
  const didRebuild = useRef(false);
  const axes = loaded?.finishedGoodId === finishedGoodId ? loaded.rows : null;

  // The saved total counts until something is edited; a new WO starts at 0.
  useEffect(() => {
    onTotalPiecesChange(initialPlannedQty);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on mount only
  }, []);

  useEffect(() => {
    let cancelled = false;
    getFinishedGoodVariantAxes(finishedGoodId)
      .then((next) => {
        if (!cancelled) setLoaded({ finishedGoodId, rows: next });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ finishedGoodId, rows: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [finishedGoodId]);

  const groups = axes ? groupVariantsByColor(axes) : [];
  const known = new Set((axes ?? []).map((a) => a.variantSku));
  const selected = new Set(
    groups.filter((g) => g.variants.some((v) => rows.some((r) => r.variantSku === v.variantSku))).map((g) => g.colorKey),
  );
  const others = axes ? rows.filter((r) => !known.has(r.variantSku)) : [];

  const onlyColor = groups.length === 1 ? groups[0] : null;
  useEffect(() => {
    if (onlyColor && rows.length === 0) {
      const skus = onlyColor.variants.map((v) => v.variantSku);
      onRowsChange(evenRatios(skus));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the colour list loads
  }, [onlyColor?.colorKey]);

  const statesFromPieces = (pieceRows: Array<{ variantSku: string; qty: number }>, colorKeys: Set<string>) => {
    const pieces: Record<string, number> = {};
    const nextWeights: Record<string, number> = {};
    for (const g of groups.filter((x) => colorKeys.has(x.colorKey))) {
      const sizes = g.variants.map((v) => ({
        key: v.variantSku,
        qty: pieceRows.find((p) => p.variantSku === v.variantSku)?.qty ?? 0,
      }));
      pieces[g.colorKey] = sizes.reduce((s, p) => s + p.qty, 0);
      for (const w of weightsFromPieces(sizes)) nextWeights[w.key] = w.weight;
    }
    return { pieces, weights: nextWeights };
  };

  // Opening a saved WO: pieces per colour and size weights come from its quantity and saved %,
  // once. Saved variants the colour list does not know cannot be shown as a ratio, so such a WO
  // stays in percent mode.
  useEffect(() => {
    if (didRebuild.current || !axes || rows.length === 0 || !(initialPlannedQty > 0)) return;
    didRebuild.current = true;
    setPercentTotal(initialPlannedQty);
    if (others.length > 0 || !Number.isInteger(initialPlannedQty)) {
      setMode("percent");
      return;
    }
    const next = statesFromPieces(piecesFromPlannedRatios(initialPlannedQty, rows), selected);
    setColorPieces(next.pieces);
    setWeights(next.weights);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot when the axes and saved rows are ready
  }, [axes, rows]);

  const emitFromPiecesAndWeights = (
    nextSelected: Set<string>,
    nextPieces: Record<string, number>,
    nextWeights: Record<string, number>,
  ) => {
    const pieceRows: Array<{ variantSku: string; qty: number }> = [];
    let total = 0;
    for (const g of groups.filter((x) => nextSelected.has(x.colorKey))) {
      const pcs = Math.max(0, Math.floor(nextPieces[g.colorKey] ?? 0));
      total += pcs;
      const split = splitPiecesByRatio(
        pcs,
        g.variants.map((v) => ({
          key: v.variantSku,
          size: v.size,
          weight: nextWeights[v.variantSku] ?? 1,
        })),
      );
      for (const s of split) pieceRows.push({ variantSku: s.key, qty: s.qty });
    }
    onTotalPiecesChange(total);
    onRowsChange(pieceRows.length > 0 ? piecesToRatioRows(pieceRows) : []);
  };

  const toggle = (colorKey: string) => {
    const next = new Set(selected);
    if (next.has(colorKey)) next.delete(colorKey);
    else next.add(colorKey);
    const skus = groups.filter((g) => next.has(g.colorKey)).flatMap((g) => g.variants.map((v) => v.variantSku));
    const nextWeights = { ...weights };
    for (const sku of skus) if (nextWeights[sku] == null) nextWeights[sku] = 1;
    setWeights(nextWeights);
    if (mode === "ratio") {
      const nextPieces = { ...colorPieces };
      for (const g of groups) {
        if (!next.has(g.colorKey)) delete nextPieces[g.colorKey];
        else if (nextPieces[g.colorKey] == null) nextPieces[g.colorKey] = 0;
      }
      setColorPieces(nextPieces);
      emitFromPiecesAndWeights(next, nextPieces, nextWeights);
    } else {
      onRowsChange(evenRatios(skus));
    }
  };

  const sum = rows.reduce((s, x) => s + x.ratioPercent, 0);
  const ratioOf = (sku: string) => rows.find((r) => r.variantSku === sku)?.ratioPercent ?? 0;
  const setRatio = (sku: string, ratioPercent: number) =>
    onRowsChange(rows.map((r) => (r.variantSku === sku ? { ...r, ratioPercent } : r)));

  const setWeight = (sku: string, weight: number) => {
    const nextWeights = { ...weights, [sku]: Number.isFinite(weight) && weight >= 0 ? weight : 0 };
    setWeights(nextWeights);
    emitFromPiecesAndWeights(selected, colorPieces, nextWeights);
  };

  const setPieces = (colorKey: string, pcs: number) => {
    const nextPieces = { ...colorPieces, [colorKey]: Number.isFinite(pcs) && pcs > 0 ? Math.floor(pcs) : 0 };
    setColorPieces(nextPieces);
    emitFromPiecesAndWeights(selected, nextPieces, weights);
  };

  const setTotal = (pcs: number) => {
    const next = Number.isFinite(pcs) && pcs > 0 ? Math.floor(pcs) : 0;
    setPercentTotal(next);
    onTotalPiecesChange(next);
  };

  const fabricKey = (colorKey: string, rateKey: string) => `${colorKey}::${rateKey}`;

  const sizeWeights = (variants: VariantAxisRow[]) =>
    variants.map((v) => ({ key: v.variantSku, size: v.size, weight: weights[v.variantSku] ?? 1 }));

  const hitungDariKain = (colorKey: string, variants: VariantAxisRow[]) => {
    const fabrics = fabricsForColor(fabricRules, colorKey, variants);
    const qtyByFabric = Object.fromEntries(fabrics.map((f) => [f.key, fabricQty[fabricKey(colorKey, f.key)] ?? 0]));
    if (!Object.values(qtyByFabric).some((q) => q > 0)) return;
    setPieces(colorKey, piecesFromColorFabrics(fabricRules, colorKey, sizeWeights(variants), qtyByFabric));
  };

  const switchMode = (next: SizeMode) => {
    if (next === mode) return;
    setMode(next);
    if (next === "percent") {
      // The percentages and the total stay as the ratio left them.
      const total = groups.reduce((s, g) => s + (selected.has(g.colorKey) ? (colorPieces[g.colorKey] ?? 0) : 0), 0);
      setPercentTotal(total);
      onTotalPiecesChange(total);
      if (total === 0) onRowsChange(evenRatios(rows.map((r) => r.variantSku)));
      return;
    }
    const total = Math.floor(percentTotal);
    const nextState = statesFromPieces(piecesFromPlannedRatios(total, rows), selected);
    setColorPieces(nextState.pieces);
    setWeights(nextState.weights);
    emitFromPiecesAndWeights(selected, nextState.pieces, nextState.weights);
  };

  const stockLabel = (variantSku: string) => {
    const entry = stock?.[matchKey(variantSku)] ?? { onHand: 0, available: 0 };
    const showStock = stockState === "ready" && stock !== null;
    if (stockState === "loading") return <Skeleton className="h-4 w-28" />;
    if (!showStock) return null;
    if (isFallbackKey(variantSku)) return <span className="truncate text-xs text-muted-foreground">—</span>;
    return (
      <span className="min-w-0 text-xs text-muted-foreground">
        {t.rich("ratio.stock", {
          available: entry.available,
          onHand: entry.onHand,
          a: (chunks) => <span className={cn(entry.available <= 0 && "text-destructive")}>{chunks}</span>,
        })}
      </span>
    );
  };

  const renderPercentRow = (variantSku: string, sizeLabel: string) => {
    const ratio = ratioOf(variantSku);
    return (
      <TableRow key={variantSku}>
        <TableCell className="py-1 text-sm">{sizeLabel}</TableCell>
        <TableCell className="max-w-48 truncate py-1 font-mono text-xs text-muted-foreground">{variantSku}</TableCell>
        <TableCell className="w-24 py-1">
          <Input
            type="number"
            min={0}
            max={100}
            step={0.01}
            value={ratio === 0 ? "" : roundRatioPercent(ratio)}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw === "" || raw === ".") {
                setRatio(variantSku, 0);
                return;
              }
              const n = Number(raw);
              setRatio(variantSku, Number.isFinite(n) ? n : 0);
            }}
            onBlur={() => setRatio(variantSku, storeRatioPercent(ratioOf(variantSku)))}
            className="h-8 w-16"
            aria-label={`${sizeLabel} %`}
          />
        </TableCell>
        <TableCell className="py-1">{stockLabel(variantSku)}</TableCell>
      </TableRow>
    );
  };

  const renderRatioRow = (variantSku: string, sizeLabel: string, sizePcs: number) => {
    const w = weights[variantSku] ?? 1;
    return (
      <TableRow key={variantSku}>
        <TableCell className="py-1 text-sm">{sizeLabel}</TableCell>
        <TableCell className="max-w-48 truncate py-1 font-mono text-xs text-muted-foreground">{variantSku}</TableCell>
        <TableCell className="w-20 py-1">
          <Input
            type="number"
            min={0}
            step={1}
            value={w === 0 ? "" : w}
            onChange={(e) => {
              const n = Number(e.target.value);
              setWeight(variantSku, e.target.value === "" ? 0 : Number.isFinite(n) ? n : 0);
            }}
            className="h-8 w-16"
            aria-label={`${sizeLabel} ratio`}
          />
        </TableCell>
        <TableCell className="w-16 py-1 text-right text-sm tabular-nums">{sizePcs}</TableCell>
        <TableCell className="py-1">{stockLabel(variantSku)}</TableCell>
      </TableRow>
    );
  };

  return (
    <div className="space-y-3 sm:col-span-2">
      <div className="space-y-2">
        <Label>{t("ratio.colors")}</Label>
        {axes == null ? (
          <Skeleton className="h-8 w-64" />
        ) : (
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => (
              <Button
                key={g.colorKey}
                type="button"
                size="sm"
                variant={selected.has(g.colorKey) ? "default" : "outline"}
                aria-pressed={selected.has(g.colorKey)}
                onClick={() => toggle(g.colorKey)}
              >
                {g.colorName ?? t("ratio.noColor")}
                <span className="ml-1 opacity-70">({g.variants.length})</span>
              </Button>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t("ratio.colorsHint")}</p>
      </div>

      {rows.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={others.length > 0} variant={mode === "ratio" ? "default" : "outline"} onClick={() => switchMode("ratio")}>
            {t("ratio.modeRatio")}
          </Button>
          <Button type="button" size="sm" variant={mode === "percent" ? "default" : "outline"} onClick={() => switchMode("percent")}>
            {t("ratio.modePercent")}
          </Button>
        </div>
      )}

      {stockState === "error" && <p className="text-xs text-muted-foreground">{t("ratio.stockUnavailable")}</p>}

      {axes != null && rows.length === 0 && <p className="text-sm text-destructive">{t("ratio.pickColor")}</p>}

      {rows.length > 0 && (
        <div className="space-y-3">
          {mode === "percent" && (
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="wo-total-pcs">{t("ratio.totalPcs")}</Label>
              <div className="flex items-center gap-1.5">
                <Input
                  id="wo-total-pcs"
                  type="number"
                  min={0}
                  step={1}
                  value={percentTotal === 0 ? "" : percentTotal}
                  onChange={(e) => setTotal(Number(e.target.value))}
                  className="h-8 w-24"
                />
                <span className="text-xs text-muted-foreground">{t("ratio.unitPcs")}</span>
              </div>
            </div>
          )}
          <Label>{mode === "ratio" ? t("ratio.labelRatio") : t("ratio.label")}</Label>
          {groups
            .filter((g) => selected.has(g.colorKey))
            .map((g) => {
              const subtotal = g.variants.reduce((s, v) => s + ratioOf(v.variantSku), 0);
              const pcs = colorPieces[g.colorKey] ?? 0;
              const fabrics = fabricsForColor(fabricRules, g.colorKey, g.variants);
              const sizeSplit = mode === "ratio" ? splitPiecesByRatio(pcs, sizeWeights(g.variants)) : [];
              const sizePcsOf = (sku: string) => sizeSplit.find((s) => s.key === sku)?.qty ?? 0;
              return (
                <div key={g.colorKey} className="overflow-hidden rounded-md border">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted/30 px-3 py-2">
                    <p className="text-sm font-medium">
                      {g.colorName ?? t("ratio.noColor")}
                      <span className="ml-2 font-normal text-muted-foreground">
                        {mode === "percent"
                          ? t("ratio.subtotal", { percent: formatRatioPercent(subtotal) })
                          : t("ratio.subtotalPcs", { pcs })}
                      </span>
                    </p>
                    {mode === "ratio" && (
                      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                        <Label className="text-xs" htmlFor={`pcs-${g.colorKey}`}>{t("ratio.colorPcs")}</Label>
                        <Input
                          id={`pcs-${g.colorKey}`}
                          type="number"
                          min={0}
                          step={1}
                          value={pcs === 0 ? "" : pcs}
                          onChange={(e) => setPieces(g.colorKey, Number(e.target.value) || 0)}
                          className="h-8 w-20"
                        />
                        <span className="text-xs text-muted-foreground">{t("ratio.unitPcs")}</span>
                        {fabrics.map((r) => {
                          const fk = fabricKey(g.colorKey, r.key);
                          return (
                            <div key={r.key} className="flex items-center gap-1.5">
                              <Label className="text-xs" htmlFor={fk}>{t("ratio.fabricQtyNamed", { name: r.label })}</Label>
                              <Input
                                id={fk}
                                type="number"
                                min={0}
                                step="any"
                                value={fabricQty[fk] ? fabricQty[fk] : ""}
                                onChange={(e) =>
                                  setFabricQty((prev) => ({
                                    ...prev,
                                    [fk]: Number(e.target.value) || 0,
                                  }))
                                }
                                className="h-8 w-24"
                              />
                              {r.uomCode ? <span className="text-xs text-muted-foreground">{r.uomCode}</span> : null}
                            </div>
                          );
                        })}
                        {fabrics.length > 0 && (
                          <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => hitungDariKain(g.colorKey, g.variants)}>
                            {t("ratio.hitungPcsDariKain")}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-8 text-xs">{t("ratio.colSize")}</TableHead>
                        <TableHead className="h-8 text-xs">{t("ratio.colSku")}</TableHead>
                        <TableHead className="h-8 text-xs">{mode === "ratio" ? t("ratio.colWeight") : t("ratio.colPercent")}</TableHead>
                        {mode === "ratio" && (
                          <TableHead className="h-8 text-right text-xs">{t("ratio.colPcs")}</TableHead>
                        )}
                        <TableHead className="h-8 text-xs">{t("ratio.colStock")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {g.variants.map((v) =>
                        mode === "ratio"
                          ? renderRatioRow(v.variantSku, v.size ?? "—", sizePcsOf(v.variantSku))
                          : renderPercentRow(v.variantSku, v.size ?? "—"),
                      )}
                    </TableBody>
                  </Table>
                </div>
              );
            })}
          {others.length > 0 && (
            <div className="overflow-hidden rounded-md border">
              <p className="border-b bg-muted/30 px-3 py-2 text-sm font-medium">{t("ratio.otherVariants")}</p>
              <Table>
                <TableBody>
                  {others.map((r) =>
                    mode === "percent" ? (
                      renderPercentRow(r.variantSku, "—")
                    ) : (
                      <TableRow key={r.variantSku}>
                        <TableCell className="py-1 text-sm text-muted-foreground">—</TableCell>
                        <TableCell className="max-w-48 truncate py-1 font-mono text-xs text-muted-foreground">{r.variantSku}</TableCell>
                        <TableCell className="py-1 text-sm tabular-nums">{formatRatioPercent(r.ratioPercent)}%</TableCell>
                        <TableCell className="py-1" />
                        <TableCell className="py-1">{stockLabel(r.variantSku)}</TableCell>
                      </TableRow>
                    ),
                  )}
                </TableBody>
              </Table>
            </div>
          )}
          {mode === "percent" && (
            <p className={cn("text-xs", Math.abs(sum - 100) < 0.01 ? "text-muted-foreground" : "text-destructive")}>
              {t("ratio.sum")} {formatRatioPercent(sum)}%
            </p>
          )}
        </div>
      )}
    </div>
  );
}
