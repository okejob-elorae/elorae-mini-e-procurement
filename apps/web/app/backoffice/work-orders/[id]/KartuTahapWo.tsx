"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  confirmWorkOrderStageEvent,
  listStageEvents,
  voidWorkOrderStageEvent,
} from "@/app/actions/wo-stage-custody";
import {
  effectiveOkQtyForStep,
  sumOkQtyForStepKind,
  type StageEventDispositionValue,
} from "@/lib/production/stage-events";
import { newLocalId } from "@/lib/pwa/id-lokal";

type Step = {
  id: string;
  sequence: number;
  supplierId: string;
  stepName?: string | null;
  serviceType?: { name: string } | null;
};

type StageEventRow = Awaited<ReturnType<typeof listStageEvents>>[number];

const DISPOSISI: readonly StageEventDispositionValue[] = ["OK", "REJECT", "LOST", "REWORK"];

export function KartuTahapWo(props: {
  woId: string;
  steps: Step[];
  canManage: boolean;
  custodyMode: string;
}) {
  const { woId, steps, canManage, custodyMode } = props;
  const t = useTranslations("workOrders.stageCard");
  const locale = useLocale();
  const pesan = (code: string) => (t.has(`err.${code}`) ? t(`err.${code}`) : t("err.GAGAL"));
  const labelDisposisi = (d: string) => (t.has(`disposition.${d}`) ? t(`disposition.${d}`) : d);
  const labelJenis = (k: string) => (t.has(`kind.${k}`) ? t(`kind.${k}`) : k);
  const [events, setEvents] = useState<StageEventRow[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [disposisi, setDisposisi] = useState<Record<string, StageEventDispositionValue>>({});
  const [tujuanUlang, setTujuanUlang] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  /** Key of the entry not yet confirmed saved, per step: pressing save again after a lost reply must not add a second event. */
  const kunciTertunda = useRef<Record<string, { isian: string; kunci: string }>>({});

  const reload = useCallback(async () => {
    setEvents(await listStageEvents(woId));
  }, [woId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (custodyMode !== "CUSTODY") {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("titleShort")}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">{t("legacy")}</CardContent>
      </Card>
    );
  }

  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence);
  const labelTahap = (s: Step) => s.serviceType?.name || s.stepName || t("stepFallback", { n: s.sequence });
  const live = events.map((e) => ({
    stepId: e.stepId,
    disposition: e.disposition,
    qtyConfirmed: e.qtyConfirmed,
    kind: e.kind,
    voidedAt: e.voidedAt,
  }));

  async function simpan(step: Step, kind: "HANDOFF" | "UNLOCK_REPORT") {
    const n = Number(qty[step.id] ?? "");
    if (!(n > 0)) {
      toast.error(t("err.QTY_INVALID"));
      return;
    }
    const disposition = disposisi[step.id] ?? "OK";
    const reworkToStepId = disposition === "REWORK" ? tujuanUlang[step.id] || null : null;
    const isian = [kind, disposition, n, reworkToStepId ?? ""].join("|");
    const tertunda = kunciTertunda.current[step.id];
    const kunci = tertunda?.isian === isian ? tertunda.kunci : newLocalId();
    kunciTertunda.current[step.id] = { isian, kunci };
    setBusy(true);
    try {
      const hasil = await confirmWorkOrderStageEvent({
        woId,
        stepId: step.id,
        supplierId: step.supplierId,
        kind,
        disposition,
        qtyConfirmed: n,
        countedByParty: kind === "HANDOFF" ? "NEXT_VENDOR" : "ADMIN_FROM_CMT_REPORT",
        reworkToStepId,
        idempotencyKey: kunci,
      });
      if (!hasil.ok) {
        toast.error(pesan(hasil.code));
        return;
      }
      delete kunciTertunda.current[step.id];
      toast.success(hasil.ulangan ? t("toastAlready") : t("toastSaved"));
      setQty((s) => ({ ...s, [step.id]: "" }));
      // Saved already: a failed refresh must not read as a failed save.
      await reload().catch(() => {});
    } catch {
      toast.error(t("err.GAGAL"));
    } finally {
      setBusy(false);
    }
  }

  async function batalkan(eventId: string) {
    const reason = window.prompt(t("voidPrompt"))?.trim();
    if (!reason) return;
    setBusy(true);
    try {
      const hasil = await voidWorkOrderStageEvent({ eventId, reason });
      if (!hasil.ok) {
        toast.error(pesan(hasil.code));
        return;
      }
      toast.success(t("toastVoided"));
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {ordered.map((step, idx) => {
          const efektif = effectiveOkQtyForStep(live, step.id);
          const serah = sumOkQtyForStepKind(live, step.id, "HANDOFF");
          const lapor = sumOkQtyForStepKind(live, step.id, "UNLOCK_REPORT");
          const riwayat = events.filter((e) => e.stepId === step.id);
          const disp = disposisi[step.id] ?? "OK";
          return (
            <div key={step.id} className="space-y-2 rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-medium">
                  {step.sequence}. {labelTahap(step)}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Badge variant="secondary">{t("badgeEffective", { qty: efektif })}</Badge>
                  <Badge variant="outline">{t("badgeHandoff", { qty: serah })}</Badge>
                  <Badge variant="outline">{t("badgeReport", { qty: lapor })}</Badge>
                </div>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground" htmlFor={`qty-${step.id}`}>
                      {t("qty")}
                    </label>
                    <Input
                      id={`qty-${step.id}`}
                      className="w-28"
                      inputMode="decimal"
                      value={qty[step.id] ?? ""}
                      onChange={(e) => setQty((s) => ({ ...s, [step.id]: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-xs text-muted-foreground">{t("result")}</span>
                    <Select
                      value={disp}
                      onValueChange={(v) => setDisposisi((s) => ({ ...s, [step.id]: v as StageEventDispositionValue }))}
                    >
                      <SelectTrigger className="w-44" aria-label={t("result")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DISPOSISI.filter((d) => d !== "REWORK" || idx > 0).map((d) => (
                          <SelectItem key={d} value={d}>
                            {labelDisposisi(d)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {disp === "REWORK" && (
                    <div className="space-y-1">
                      <span className="text-xs text-muted-foreground">{t("reworkTo")}</span>
                      <Select
                        value={tujuanUlang[step.id] ?? ""}
                        onValueChange={(v) => setTujuanUlang((s) => ({ ...s, [step.id]: v }))}
                      >
                        <SelectTrigger className="w-44" aria-label={t("reworkTo")}>
                          <SelectValue placeholder={t("pickStage")} />
                        </SelectTrigger>
                        <SelectContent>
                          {ordered.slice(0, idx).map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.sequence}. {labelTahap(s)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <Button type="button" size="sm" disabled={busy} onClick={() => void simpan(step, "HANDOFF")}>
                    {t("btnHandoff")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void simpan(step, "UNLOCK_REPORT")}
                  >
                    {t("btnReport")}
                  </Button>
                </div>
              )}
              {riwayat.length > 0 && (
                <ul className="space-y-1 text-xs">
                  {riwayat.map((e) => (
                    <li
                      key={e.id}
                      className={`flex flex-wrap items-center gap-2 ${e.voidedAt ? "text-muted-foreground line-through" : ""}`}
                    >
                      <span>{new Date(e.confirmedAt).toLocaleString(locale === "en" ? "en-US" : "id-ID")}</span>
                      <span>{labelJenis(e.kind)}</span>
                      <span>
                        {labelDisposisi(e.disposition)} {e.qtyConfirmed}
                      </span>
                      {e.voidedAt ? (
                        <span>{t("voided", { reason: e.voidReason ?? "" })}</span>
                      ) : (
                        canManage && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2"
                            disabled={busy}
                            onClick={() => void batalkan(e.id)}
                          >
                            {t("void")}
                          </Button>
                        )
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        {events.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      </CardContent>
    </Card>
  );
}
