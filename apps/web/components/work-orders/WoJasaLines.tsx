"use client";

import { useTranslations } from "next-intl";
import { Trash2 } from "lucide-react";
import { KODE_JASA_JAHIT } from "@/lib/work-orders/vendor-resolve";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableCombobox } from "@/components/ui/searchable-combobox";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export type WoJasaLineForm = {
  sequence: number;
  supplierId: string;
  serviceTypeId: string;
  stepName: string;
  servicePrice: number;
  servicePpnIncluded: boolean;
  qty: number;
  notes?: string;
};

export type WoServiceTypeOption = { id: string; name: string; code: string };

export function emptyJasaLine(supplierId = ""): WoJasaLineForm {
  return {
    sequence: 1,
    supplierId,
    serviceTypeId: "",
    stepName: "",
    servicePrice: 0,
    servicePpnIncluded: false,
    qty: 0,
  };
}

export function idJenisJahit(types: Array<{ id: string; code: string }>): string {
  return types.find((t) => t.code.trim().toUpperCase() === KODE_JASA_JAHIT)?.id ?? "";
}

/**
 * Sewing stays on row 1. The first sewing row moves up with its supplier.
 * Later sewing rows stay; dropping them would erase a second Jahit step on the next save.
 * An already-leading sewing row is returned as the same array so the form effect settles.
 */
export function denganJahitDiDepan(
  steps: WoJasaLineForm[],
  jahit: { id: string; name: string },
): WoJasaLineForm[] {
  if (!jahit.id) return steps;
  const pertama = steps[0];
  if (pertama?.serviceTypeId === jahit.id && (pertama.stepName || "") === jahit.name) return steps;
  const idx = steps.findIndex((s) => s.serviceTypeId === jahit.id);
  const baris: WoJasaLineForm = idx >= 0
    ? { ...steps[idx], stepName: jahit.name }
    : { ...emptyJasaLine(), serviceTypeId: jahit.id, stepName: jahit.name };
  const rest = idx >= 0 ? steps.filter((_, i) => i !== idx) : steps;
  return [baris, ...rest].map((s, i) => ({ ...s, sequence: i + 1 }));
}

function kodeDariNama(nama: string): string {
  const base = nama.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 50);
  return base || "JASA";
}

type Props = {
  steps: WoJasaLineForm[];
  onChange: (steps: WoJasaLineForm[]) => void;
  suppliers: Array<{ id: string; name: string; code: string; belumDisetujui?: boolean }>;
  serviceTypes: WoServiceTypeOption[];
  /** Service type id whose code is JAHIT. Empty until that type exists. */
  sewingTypeId: string;
  onServiceTypesChange?: (types: WoServiceTypeOption[]) => void;
  loadingSuppliers?: boolean;
  loadingTypes?: boolean;
};

export function WoJasaLines({
  steps,
  onChange,
  suppliers,
  serviceTypes,
  sewingTypeId,
  onServiceTypesChange,
  loadingSuppliers,
  loadingTypes,
}: Props) {
  const tF = useTranslations("workOrders.form");
  const tR = useTranslations("workOrders.formulir");
  const tJenis = useTranslations("serviceTypes");

  const patch = (index: number, part: Partial<WoJasaLineForm>) => {
    onChange(
      steps.map((s, i) => {
        if (i !== index) return s;
        const next = { ...s, ...part };
        if (part.serviceTypeId !== undefined) {
          const tipe = serviceTypes.find((t) => t.id === part.serviceTypeId);
          next.stepName = tipe?.name ?? "";
        }
        return next;
      }),
    );
  };

  const buatJenis = async (nama: string, index: number) => {
    if (!onServiceTypesChange) return;
    try {
      const { createServiceTypeAction } = await import("@/app/actions/service-types");
      let kode = kodeDariNama(nama);
      let hasil = await createServiceTypeAction({ name: nama.trim(), code: kode, isActive: true });
      if (!hasil.ok && hasil.code === "DUPLICATE_CODE") {
        kode = `${kode.slice(0, 44)}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`.slice(0, 50);
        hasil = await createServiceTypeAction({ name: nama.trim(), code: kode, isActive: true });
      }
      if (!hasil.ok || !hasil.id) {
        toast.error(
          !hasil.ok && hasil.code === "DUPLICATE_CODE"
            ? tJenis("errDuplicate", { code: kode })
            : tJenis("saveFailed"),
        );
        return;
      }
      const baru: WoServiceTypeOption = { id: hasil.id, name: nama.trim(), code: kode };
      onServiceTypesChange([...serviceTypes.filter((t) => t.id !== baru.id), baru]);
      onChange(
        steps.map((s, i) =>
          i === index ? { ...s, serviceTypeId: baru.id, stepName: baru.name } : s,
        ),
      );
      toast.success(tJenis("createdToast"));
    } catch {
      toast.error(tJenis("saveFailed"));
    }
  };

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label>{tR("labelJasa")}</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onChange([
                ...steps,
                { ...emptyJasaLine(), sequence: steps.length + 1 },
              ])
            }
          >
            {tF("addStep")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{tR("jahitDulu")}</p>
        {!sewingTypeId && !loadingTypes && (
          <p className="text-xs text-destructive">{tR("jahitBelumAda")}</p>
        )}
      </div>
      {steps.map((step, index) => {
        const jahit = index === 0;
        const namaJahit = serviceTypes.find((t) => t.id === sewingTypeId)?.name ?? step.stepName;
        return (
        <div key={index} className="grid items-center gap-2 rounded border p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7.5rem_auto_auto]">
          {jahit ? (
            <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">
              {namaJahit || tR("jahitBelumAda")}
            </div>
          ) : (
          <SearchableCombobox
            options={[
              { value: "__none__", label: tF("selectServiceType") },
              ...serviceTypes
                .filter((t) => t.id !== sewingTypeId)
                .map((t) => ({ value: t.id, label: t.name })),
            ]}
            value={step.serviceTypeId || "__none__"}
            onValueChange={(v) => patch(index, { serviceTypeId: v === "__none__" ? "" : v })}
            placeholder={tF("selectServiceType")}
            disabled={loadingTypes}
            onCreate={onServiceTypesChange ? (q) => buatJenis(q, index) : undefined}
            createLabel={(q) => tF("addServiceTypeNamed", { name: q })}
          />
          )}
          <SearchableCombobox
            options={[
              { value: "__none__", label: tF("selectSupplier") },
              ...suppliers.map((s) => ({
                value: s.id,
                label: `${s.name}${s.code ? ` (${s.code})` : ""}${s.belumDisetujui ? ` · ${tF("vendorBelumDisetujui")}` : ""}`,
              })),
            ]}
            value={step.supplierId || "__none__"}
            onValueChange={(v) => patch(index, { supplierId: v === "__none__" ? "" : v })}
            placeholder={tF("selectSupplier")}
            disabled={loadingSuppliers}
          />
          <Input
            type="number"
            min={0}
            placeholder={tF("servicePricePlaceholder")}
            value={step.servicePrice || ""}
            onChange={(e) => patch(index, { servicePrice: Number(e.target.value) || 0 })}
          />
          <div className="flex h-9 items-center gap-2">
            <Switch
              id={`wo-jasa-ppn-${index}`}
              checked={step.servicePpnIncluded}
              onCheckedChange={(v) => patch(index, { servicePpnIncluded: v === true })}
              aria-label={step.servicePpnIncluded ? tF("ppnInclude") : tF("ppnExclude")}
            />
            <Label
              htmlFor={`wo-jasa-ppn-${index}`}
              title={step.servicePpnIncluded ? tF("ppnInclude") : tF("ppnExclude")}
              className={cn("text-xs font-normal", step.servicePpnIncluded ? "text-foreground" : "text-muted-foreground")}
            >
              {tF("ppnShort")}
            </Label>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={jahit}
            aria-label={tF("remove")}
            title={tF("remove")}
            onClick={() =>
              onChange(
                steps
                  .filter((_, i) => i !== index)
                  .map((s, i) => ({ ...s, sequence: i + 1 })),
              )
            }
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
        );
      })}
    </div>
  );
}

/** First line is sewing with its own supplier. Every other typed line has its own supplier too. */
export function jasaLinesValid(steps: WoJasaLineForm[], sewingTypeId = ""): boolean {
  if (!sewingTypeId) return false;
  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence);
  const first = ordered[0];
  if (!first || first.serviceTypeId !== sewingTypeId || !first.supplierId) return false;
  return ordered.every((s) => !s.serviceTypeId || !!s.supplierId);
}

/** Typed lines that already have a supplier. Empty suppliers are dropped, never copied from sewing. */
export function toWriterSteps(steps: WoJasaLineForm[]) {
  return steps
    .filter((s) => s.serviceTypeId && s.supplierId)
    .map((step, idx) => ({
      sequence: idx + 1,
      supplierId: step.supplierId,
      serviceTypeId: step.serviceTypeId,
      stepName: step.stepName || undefined,
      servicePrice: Number(step.servicePrice || 0),
      servicePpnIncluded: step.servicePpnIncluded ?? false,
      qty: Number(step.qty || 0) || undefined,
      notes: step.notes?.trim() || undefined,
    }));
}
