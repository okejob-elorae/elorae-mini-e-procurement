"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { confirmWorkOrderStageEvent, listStageEvents } from "@/app/actions/wo-stage-custody";
import { newLocalId } from "@/lib/pwa/id-lokal";

type Step = {
  id: string;
  sequence: number;
  supplierId: string;
  stepName?: string | null;
  serviceType?: { name: string } | null;
};

export function KartuTahapWo(props: {
  woId: string;
  steps: Step[];
  canManage: boolean;
  custodyMode: string;
}) {
  const { woId, steps, canManage, custodyMode } = props;
  const [events, setEvents] = useState<
    Array<{
      id: string;
      stepId: string;
      kind: string;
      disposition: string;
      qtyConfirmed: unknown;
      countedByParty: string;
      confirmedAt: Date | string;
    }>
  >([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const rows = await listStageEvents(woId);
    setEvents(rows as typeof events);
  }, [woId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (custodyMode !== "CUSTODY") {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Hasil tahap (WIP)</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          WO mode legacy — tidak memakai pencatatan tahap / custody.
        </CardContent>
      </Card>
    );
  }

  async function simpan(step: Step, kind: "HANDOFF" | "UNLOCK_REPORT") {
    const n = Number(qty[step.id] ?? "");
    if (!(n > 0)) {
      toast.error("Qty harus lebih dari 0");
      return;
    }
    setBusy(true);
    try {
      const hasil = await confirmWorkOrderStageEvent({
        woId,
        stepId: step.id,
        supplierId: step.supplierId,
        kind,
        disposition: "OK",
        qtyConfirmed: n,
        countedByParty: kind === "HANDOFF" ? "NEXT_VENDOR" : "ADMIN_FROM_CMT_REPORT",
        idempotencyKey: newLocalId(),
      });
      if (!hasil.ok) {
        toast.error(`Gagal: ${hasil.code}`);
        return;
      }
      toast.success(hasil.ulangan ? "Sudah tercatat (ulangan)" : "Hasil tahap disimpan");
      setQty((s) => ({ ...s, [step.id]: "" }));
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Hasil tahap (WIP inden)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {steps.map((step) => {
          const ok = events
            .filter((e) => e.stepId === step.id && e.disposition === "OK")
            .reduce((s, e) => s + Number(e.qtyConfirmed), 0);
          const label = step.serviceType?.name || step.stepName || `Langkah ${step.sequence}`;
          return (
            <div key={step.id} className="rounded-md border p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="font-medium text-sm">
                  {step.sequence}. {label}
                </div>
                <Badge variant="secondary">OK Σ {ok}</Badge>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">Qty</label>
                    <Input
                      className="w-28"
                      inputMode="decimal"
                      value={qty[step.id] ?? ""}
                      onChange={(e) => setQty((s) => ({ ...s, [step.id]: e.target.value }))}
                    />
                  </div>
                  <Button type="button" size="sm" disabled={busy} onClick={() => void simpan(step, "HANDOFF")}>
                    Handoff (penerima)
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void simpan(step, "UNLOCK_REPORT")}
                  >
                    Laporan unlock CMT
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        {events.length === 0 && (
          <p className="text-sm text-muted-foreground">Belum ada konfirmasi tahap.</p>
        )}
      </CardContent>
    </Card>
  );
}
