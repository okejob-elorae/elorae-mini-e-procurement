'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import { SearchableCombobox } from '@/components/ui/searchable-combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { formatDateOnly, parseDateOnly } from '@/lib/date-only';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  getWorkOrderById,
  updateWorkOrder,
  getMaterialPlan,
  computePlannedQtyFromConsumption,
} from '@/app/actions/production';
import { MaterialRollAllocation, type MaterialRollEntry } from '@/components/work-orders/MaterialRollAllocation';
import { entryMatchesNeed, rollNeedsFromPlan, withRollItemIds, type RollEntry, withRollColors } from '@/lib/production/roll-allocation';
import { previewChainDays } from '@/app/actions/lead-time';
import { EtaSuggestionHint } from '@/components/lead-time/eta-suggestion-hint';
import { getItemsByType, getConsumptionRules, getItemById } from '@/app/actions/items';
import { getPOs, getPOById } from '@/app/actions/purchase-orders';
import { getFinishedGoodVariantStock } from "@/app/actions/work-order-variant-stock";
import { ColorSizeRatio } from "@/components/work-orders/ColorSizeRatio";
import { ItemType } from '@/lib/constants/enums';
import { TombolBantuan } from '@/components/bantuan/TombolBantuan';
import { alasanSimpanWo, halanganLanjutWo, type KeadaanFormulirWo } from '@/lib/production/rencana-wo';
import { BilahLangkahWo, type LangkahWo } from '@/components/work-orders/BilahLangkahWo';
import { hariIniWib, labelTanggal } from '@/lib/tanggal-isian';
import type { FabricRuleRow } from '@/lib/work-orders/color-ratio';
import { opsiBarangJadi } from '@/lib/work-orders/finished-good-label';
import { KeteranganSimpanWo } from '../../KeteranganSimpanWo';
import { WoTidakDitemukan } from '../../WoTidakDitemukan';
import {
  WoJasaLines,
  emptyJasaLine,
  denganJahitDiDepan,
  idJenisJahit,
  jasaLinesValid,
  toWriterSteps,
  type WoJasaLineForm,
} from '@/components/work-orders/WoJasaLines';

interface TailorSupplier {
  id: string;
  code: string;
  name: string;
  type?: { id: string; code: string; name: string } | null;
  /** Vendor yang sudah tercatat di WO tetapi tidak (lagi) di daftar pemasok disetujui. */
  belumDisetujui?: boolean;
}

interface FinishedGood {
  id: string;
  sku: string;
  nameId: string;
  nameEn: string;
  uom: { id: string; code: string };
  variants?: Array<Record<string, string>>;
}

interface ConsumptionRuleOption {
  materialId: string;
  materialName: string;
  uomCode: string;
  materialType: string;
  colorId: string | null;
  size: string | null;
  qtyRequired: number;
  wastePercent: number;
}

interface ConsumptionResult {
  plannedQty: number;
  remainder: number;
  actualConsumption: number;
  uomCode: string;
}

interface MaterialPlanRow {
  itemId: string;
  itemName: string;
  itemType?: string;
  /** Split by finished-good colour when the WO has a variant ratio (#410). */
  byColor?: Array<{ colorId: string | null; colorName: string | null; plannedQty: number }>;
  uomCode: string;
  qtyRequired: number;
  wastePercent: number;
  plannedQty: number;
  availableStock: number;
  shortage: number;
}

type WO = Awaited<ReturnType<typeof getWorkOrderById>>;

export default function EditWorkOrderPage() {
  const params = useParams();
  const id = typeof params.id === 'string' ? params.id : '';
  const t = useTranslations('toasts');
  const tWO = useTranslations('workOrders');
  const tF = useTranslations('workOrders.form');
  const tR = useTranslations('workOrders.formulir');
  const locale = useLocale();
  const tTolak = useTranslations('productionErrors');
  const router = useRouter();
  const { data: session } = useSession();
  const [wo, setWO] = useState<WO>(null);
  const [isLoadingWO, setIsLoadingWO] = useState(true);
  const prefillDoneRef = useRef(false);
  const consumptionPrefillDoneRef = useRef(false);

  const [tailors, setTailors] = useState<TailorSupplier[]>([]);
  const [finishedGoods, setFinishedGoods] = useState<FinishedGood[]>([]);
  const [materialPlan, setMaterialPlan] = useState<MaterialPlanRow[]>([]);
  const [isLoadingSuppliers, setIsLoadingSuppliers] = useState(true);
  const [isLoadingFG, setIsLoadingFG] = useState(true);
  const [isLoadingPlan, setIsLoadingPlan] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [finishedGoodId, setFinishedGoodId] = useState('');
  const [outputMode, setOutputMode] = useState<'GENERIC' | 'SKU'>('GENERIC');
  const [consumptionRules, setConsumptionRules] = useState<ConsumptionRuleOption[]>([]);
  const [consumptionMaterialId, setConsumptionMaterialId] = useState('');
  const [consumptionInput, setConsumptionInput] = useState('');
  const [consumptionInputDebounced, setConsumptionInputDebounced] = useState('');
  const [consumptionResult, setConsumptionResult] = useState<ConsumptionResult | null>(null);
  const [isComputingConsumption, setIsComputingConsumption] = useState(false);
  const consumptionDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const DEBOUNCE_MS = 1500;
  const [targetDate, setTargetDate] = useState('');
  const [targetTouched, setTargetTouched] = useState(false);
  const [targetPreview, setTargetPreview] = useState<{
    totalDays: number;
    suggestedEta: Date;
    supplierCode: string;
  } | null>(null);
  const [notes, setNotes] = useState('');
  const [rollBreakdown, setRollBreakdown] = useState<MaterialRollEntry[]>([]);
  const [poId, setPoId] = useState('');
  const [purchaseOrders, setPurchaseOrders] = useState<Array<{ id: string; docNumber: string }>>([]);
  const [isLoadingPOs, setIsLoadingPOs] = useState(true);
  const [selectedVariantSku, setSelectedVariantSku] = useState('');
  const [selectedVariantAttributes, setSelectedVariantAttributes] = useState<Record<string, string> | null>(null);
  const [variantRatios, setVariantRatios] = useState<Array<{ variantSku: string; ratioPercent: number }>>([]);
  const [finishedGoodVariants, setFinishedGoodVariants] = useState<Array<{ sku?: string; attributes: Record<string, string> }>>([]);
  const [isLoadingVariants, setIsLoadingVariants] = useState(false);
  const [variantStock, setVariantStock] = useState<Record<string, { onHand: number; available: number }> | null>(null);
  const [variantStockState, setVariantStockState] = useState<"loading" | "ready" | "error">("loading");
  const [steps, setSteps] = useState<WoJasaLineForm[]>([emptyJasaLine()]);
  const [serviceTypes, setServiceTypes] = useState<Array<{ id: string; name: string; code: string }>>([]);
  const [isLoadingTypes, setIsLoadingTypes] = useState(true);

  const [colourPcsTotal, setColourPcsTotal] = useState(0);
  const [langkah, setLangkah] = useState<LangkahWo>(1);
  const pakaiWarna = outputMode === "SKU" && finishedGoodVariants.length > 1;
  const plannedNum = pakaiWarna ? colourPcsTotal : (consumptionResult?.plannedQty ?? 0);
  const jenisJahitId = idJenisJahit(serviceTypes);
  const jenisJahit = serviceTypes.find((t) => t.id === jenisJahitId) ?? null;
  const pemasokJahitId = steps[0]?.serviceTypeId === jenisJahitId && jenisJahitId ? steps[0].supplierId : "";
  const woTerkunci = wo as { langkahTerkunci?: boolean; vendorId?: string } | null;
  const langkahTerkunci = woTerkunci?.langkahTerkunci === true;
  const vendorTersimpan = woTerkunci?.vendorId ?? "";
  const fabricRules: FabricRuleRow[] = consumptionRules.map((r) => ({
    materialId: r.materialId,
    materialName: r.materialName,
    materialType: r.materialType,
    colorId: r.colorId,
    size: r.size,
    qtyRequired: r.qtyRequired,
    wastePercent: r.wastePercent,
    uomCode: r.uomCode,
  }));
  const driverOptions = consumptionRules.filter(
    (r, i, all) => all.findIndex((x) => x.materialId === r.materialId) === i,
  );

  useEffect(() => {
    if (!jenisJahit || langkahTerkunci) return;
    setSteps((prev) => denganJahitDiDepan(prev, jenisJahit));
  }, [jenisJahit, steps, langkahTerkunci]);

  // The material plan follows the variant ratio: colour/size-scoped BOM rules only count the
  // pieces of the variants they cover (#437). Passed as a JSON key so effects re-run on change.
  const planSkuKey = JSON.stringify(
    outputMode !== 'SKU'
      ? null
      : finishedGoodVariants.length > 1
        ? variantRatios.length > 0 && Math.abs(variantRatios.reduce((s, x) => s + x.ratioPercent, 0) - 100) < 0.01
          ? variantRatios
          : null
        : selectedVariantSku
          ? { variantSku: selectedVariantSku }
          : null
  );

  useEffect(() => {
    if (!id) return;
    getWorkOrderById(id)
      .then((data) => {
        setWO(data);
        if (data && data.status !== 'DRAFT') {
          router.replace('/backoffice/work-orders');
          return;
        }
      })
      .catch(() => {
        toast.error(t('failedToLoadData'));
        router.replace('/backoffice/work-orders');
      })
      .finally(() => setIsLoadingWO(false));
  }, [id, router, t]);

  useEffect(() => {
    const load = async () => {
      try {
        const { getSuppliersForSelect } = await import('@/app/actions/suppliers');
        const { listServiceTypesAction } = await import('@/app/actions/service-types');
        const [supplierData, fgList, openPos, closedPos, jenis] = await Promise.all([
          getSuppliersForSelect({ approvedOnly: true }),
          getItemsByType(ItemType.FINISHED_GOOD),
          getPOs({ statusIn: ["SUBMITTED", "PARTIAL"] }, { page: 1, pageSize: 200 }),
          getPOs({ statusIn: ["CLOSED", "OVER"] }, { page: 1, pageSize: 200 }),
          listServiceTypesAction({ activeOnly: true }),
        ]);
        const list = Array.isArray(supplierData) ? supplierData : [];
        setTailors(list as TailorSupplier[]);
        setFinishedGoods((fgList as FinishedGood[]) || []);
        const openItems = (openPos as { items?: Array<{ id: string; docNumber: string }> })?.items ?? [];
        const closedItems = (closedPos as { items?: Array<{ id: string; docNumber: string }> })?.items ?? [];
        const seen = new Set(openItems.map((p) => p.id));
        setPurchaseOrders([...openItems, ...closedItems.filter((p) => !seen.has(p.id))]);
        const jenisList = Array.isArray(jenis) ? jenis : [];
        setServiceTypes(jenisList.map((j) => ({ id: j.id, name: j.name, code: j.code })));
      } catch {
        toast.error(t('failedToLoadData'));
      } finally {
        setIsLoadingSuppliers(false);
        setIsLoadingFG(false);
        setIsLoadingPOs(false);
        setIsLoadingTypes(false);
      }
    };
    load();
  }, [t]);

  useEffect(() => {
    const linkedPoId = (wo as { poId?: string | null } | null)?.poId;
    if (!linkedPoId) return;
    if (purchaseOrders.some((p) => p.id === linkedPoId)) return;
    getPOById(linkedPoId)
      .then((po) => {
        if (!po) return;
        setPurchaseOrders((prev) =>
          prev.some((p) => p.id === po.id)
            ? prev
            : [{ id: po.id, docNumber: po.docNumber }, ...prev]
        );
      })
      .catch(() => undefined);
  }, [wo, purchaseOrders]);

  useEffect(() => {
    if (!wo || wo.status !== 'DRAFT' || isLoadingSuppliers || !finishedGoods.length) return;
    if (prefillDoneRef.current) return;
    prefillDoneRef.current = true;

    const w = wo as any;
    setFinishedGoodId(w.finishedGoodId ?? '');
    setOutputMode((w.outputMode ?? 'GENERIC') as 'GENERIC' | 'SKU');
    setTargetDate(w.targetDate ? formatDateOnly(new Date(w.targetDate)) : '');
    setNotes(w.notes ?? '');
    setPoId(w.poId ?? '');
    const rolls = Array.isArray(w.rollBreakdown) ? (w.rollBreakdown as Array<Partial<RollEntry>>) : [];
    // Rolls saved before they were per material belong to the WO's consumption material (#437).
    setRollBreakdown(withRollItemIds(rolls.map((r) => ({
      itemId: r.itemId,
      colorId: r.colorId,
      rollRef: r.rollRef ?? '',
      qty: typeof r.qty === 'number' ? r.qty : 0,
      notes: r.notes,
    })), w.consumptionMaterialId ?? null));

    const stepList = Array.isArray(w.steps) ? w.steps : [];
    const mapped: WoJasaLineForm[] = stepList
      .map((s: {
        sequence: number;
        supplierId: string;
        serviceTypeId?: string | null;
        serviceType?: { id: string; name: string; code: string } | null;
        stepName?: string;
        servicePrice?: number;
        servicePpnIncluded?: boolean;
        qty?: number;
        notes?: string;
      }) => ({
        sequence: s.sequence,
        supplierId: s.supplierId ?? "",
        serviceTypeId: s.serviceTypeId ?? s.serviceType?.id ?? "",
        stepName: s.stepName ?? s.serviceType?.name ?? "",
        servicePrice: Number(s.servicePrice) || 0,
        servicePpnIncluded: s.servicePpnIncluded ?? false,
        qty: Number(s.qty) || 0,
        notes: s.notes ?? "",
      }))
      .sort((a: WoJasaLineForm, b: WoJasaLineForm) => a.sequence - b.sequence);
    setSteps(mapped.length > 0 ? mapped : [emptyJasaLine()]);
    setServiceTypes((prev) => {
      const ada = new Set(prev.map((p) => p.id));
      const ekstra: Array<{ id: string; name: string; code: string }> = [];
      for (const s of stepList) {
        const t = s.serviceType as { id: string; name: string; code: string } | null | undefined;
        if (t?.id && !ada.has(t.id)) {
          ada.add(t.id);
          ekstra.push({ id: t.id, name: t.name, code: t.code });
        }
      }
      return ekstra.length ? [...prev, ...ekstra] : prev;
    });

    // Variant (SKU) selection is applied after variants load (see variants effect) so options exist first
  }, [wo, isLoadingSuppliers, finishedGoods.length]);

  // Pilihan vendor = pemasok disetujui + vendor yang SUDAH tercatat di WO (dan
  // di tahapnya) walau belum/tidak lagi disetujui. Dulu vendor itu hilang dari
  // pilihan, kotak jadi kosong, dan orang terpaksa memilih vendor lain.
  const pilihanVendor = useMemo<TailorSupplier[]>(() => {
    const w = wo as { vendor?: { id?: string; name?: string; code?: string } | null; steps?: Array<{ supplier?: { id?: string; name?: string; code?: string } | null }> } | null;
    const tambahan: TailorSupplier[] = [];
    const ada = new Set(tailors.map((x) => x.id));
    const calon = [w?.vendor, ...(Array.isArray(w?.steps) ? w.steps.map((st) => st.supplier) : [])];
    for (const v of calon) {
      if (!v?.id || ada.has(v.id)) continue;
      ada.add(v.id);
      tambahan.push({ id: v.id, name: v.name ?? v.id, code: v.code ?? '', belumDisetujui: true });
    }
    return [...tailors, ...tambahan];
  }, [tailors, wo]);
  useEffect(() => {
    if (!finishedGoodId) {
      setConsumptionRules([]);
      setConsumptionMaterialId('');
      setConsumptionInput('');
      setConsumptionResult(null);
      return;
    }
    getConsumptionRules(finishedGoodId)
      .then((rules) => {
        setConsumptionRules(
          (rules as Array<{
            materialId: string;
            colorId?: string | null;
            size?: string | null;
            qtyRequired: unknown;
            wastePercent: unknown;
            material: { nameId: string; type?: string; uom: { code: string } };
          }>).map((r) => ({
            materialId: r.materialId,
            materialName: r.material.nameId,
            uomCode: r.material.uom.code,
            materialType: r.material.type ?? "",
            colorId: r.colorId ?? null,
            size: r.size ?? null,
            qtyRequired: Number(r.qtyRequired) || 0,
            wastePercent: Number(r.wastePercent) || 0,
          })),
        );
        setConsumptionMaterialId('');
        setConsumptionInput('');
        setConsumptionInputDebounced('');
        setConsumptionResult(null);
      })
      .catch(() => {
        setConsumptionRules([]);
        toast.error(t('failedToLoadData'));
      });
  }, [finishedGoodId, t]);

  useEffect(() => {
    if (!wo || wo.status !== 'DRAFT' || !finishedGoodId || consumptionRules.length === 0) return;
    if (consumptionPrefillDoneRef.current) return;
    const w = wo as any;
    if (w.finishedGoodId !== finishedGoodId) return;
    const cMid = w.consumptionMaterialId ?? '';
    const expConsumption = w.expectedConsumption;
    if (!cMid || expConsumption == null) return;

    consumptionPrefillDoneRef.current = true;
    setConsumptionMaterialId(cMid);
    const val = String(expConsumption);
    setConsumptionInput(val);
    setConsumptionInputDebounced(val);
    setIsComputingConsumption(true);
    computePlannedQtyFromConsumption(w.finishedGoodId, cMid, Number(expConsumption), w.skuBreakdown ?? undefined)
      .then(setConsumptionResult)
      .catch(() => setConsumptionResult(null))
      .finally(() => setIsComputingConsumption(false));
  }, [wo, finishedGoodId, consumptionRules.length]);

  useEffect(() => {
    if (!finishedGoodId || outputMode !== 'SKU') {
      setFinishedGoodVariants([]);
      setSelectedVariantSku('');
      setSelectedVariantAttributes(null);
      return;
    }
    setIsLoadingVariants(true);
    getItemById(finishedGoodId)
      .then((item: { variants?: unknown } | null) => {
        const raw = item?.variants;
        const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? (() => { try { const p = JSON.parse(raw); return Array.isArray(p) ? p : []; } catch { return []; } })() : [];
        const variants = list.map((v: Record<string, string>) => {
          const { sku: vs, ...attrs } = v;
          return { sku: vs, attributes: attrs };
        });
        setFinishedGoodVariants(variants);
        if (wo && wo.status === 'DRAFT') {
          const sku = (wo as { skuBreakdown?: { variantSku?: string; attributes?: Record<string, string> } | Array<{ variantSku: string; ratioPercent: number }> }).skuBreakdown;
          if (Array.isArray(sku) && sku.length > 0) {
            setVariantRatios(sku.map((x) => ({ variantSku: x.variantSku, ratioPercent: Number(x.ratioPercent) || 0 })));
            setSelectedVariantSku('');
          } else if (sku && typeof sku === 'object' && 'variantSku' in sku && sku.variantSku) {
            setSelectedVariantSku(sku.variantSku);
            setSelectedVariantAttributes((sku as { attributes?: Record<string, string> }).attributes ?? null);
            // One variant of a multi-variant item is that variant at 100% in the colour-first ratio (#410).
            setVariantRatios(variants.length > 1 ? [{ variantSku: sku.variantSku, ratioPercent: 100 }] : []);
          } else {
            setVariantRatios([]);
          }
        } else {
          // Colours are picked first, then their sizes (#410): ColorSizeRatio fills the ratio rows.
          setVariantRatios([]);
        }
      })
      .catch(() => setFinishedGoodVariants([]))
      .finally(() => setIsLoadingVariants(false));
  }, [finishedGoodId, outputMode, wo]);

  useEffect(() => {
    if (!finishedGoodId || outputMode !== "SKU") {
      setVariantStock(null);
      setVariantStockState("loading");
      return;
    }
    let cancelled = false;
    setVariantStock(null);
    setVariantStockState("loading");
    getFinishedGoodVariantStock(finishedGoodId)
      .then((stock) => {
        if (cancelled) return;
        setVariantStock(stock);
        setVariantStockState("ready");
      })
      .catch(() => {
        if (!cancelled) setVariantStockState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [finishedGoodId, outputMode]);

  useEffect(() => {
    if (consumptionDebounceRef.current) clearTimeout(consumptionDebounceRef.current);
    consumptionDebounceRef.current = setTimeout(() => {
      setConsumptionInputDebounced(consumptionInput);
      consumptionDebounceRef.current = null;
    }, DEBOUNCE_MS);
    return () => {
      if (consumptionDebounceRef.current) clearTimeout(consumptionDebounceRef.current);
    };
  }, [consumptionInput]);

  useEffect(() => {
    if (!finishedGoodId || !consumptionMaterialId || consumptionInputDebounced === '') {
      if (!prefillDoneRef.current) return;
      setConsumptionResult(null);
      return;
    }
    const amount = Number(consumptionInputDebounced);
    if (!Number.isFinite(amount) || amount <= 0) {
      setConsumptionResult(null);
      return;
    }
    let cancelled = false;
    setIsComputingConsumption(true);
    computePlannedQtyFromConsumption(finishedGoodId, consumptionMaterialId, amount, JSON.parse(planSkuKey) ?? undefined)
      .then((res) => {
        if (!cancelled) setConsumptionResult(res);
      })
      .catch(() => {
        if (!cancelled) setConsumptionResult(null);
      })
      .finally(() => {
        if (!cancelled) setIsComputingConsumption(false);
      });
    return () => { cancelled = true; };
  }, [finishedGoodId, consumptionMaterialId, consumptionInputDebounced, planSkuKey, t]);

  useEffect(() => {
    if (!finishedGoodId || plannedNum <= 0) {
      setMaterialPlan([]);
      return;
    }
    let cancelled = false;
    setIsLoadingPlan(true);
    getMaterialPlan(finishedGoodId, plannedNum, JSON.parse(planSkuKey) ?? undefined)
      .then(({ lines, blocked }) => {
        if (cancelled) return;
        setMaterialPlan(lines);
        if (blocked) toast.error(blocked);
      })
      .catch(() => {
        if (!cancelled) setMaterialPlan([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPlan(false);
      });
    return () => { cancelled = true; };
  }, [finishedGoodId, plannedNum, planSkuKey, t]);

  useEffect(() => {
    if (!pemasokJahitId) {
      setTargetPreview(null);
      return;
    }
    const handle = setTimeout(() => {
      void (async () => {
        try {
          const preview = await previewChainDays(
            pemasokJahitId,
            plannedNum > 0 ? plannedNum : null
          );
          if (preview.totalDays <= 0 || !preview.suggestedEta) {
            setTargetPreview(null);
            return;
          }
          const vendor = pilihanVendor.find((x) => x.id === pemasokJahitId);
          const suggested = new Date(preview.suggestedEta);
          setTargetPreview({
            totalDays: preview.totalDays,
            suggestedEta: suggested,
            supplierCode: vendor?.code ?? "",
          });
          if (!targetTouched && !targetDate) {
            setTargetDate(formatDateOnly(suggested));
          }
        } catch {
          setTargetPreview(null);
        }
      })();
    }, 400);
    return () => clearTimeout(handle);
  }, [pemasokJahitId, plannedNum, pilihanVendor, targetTouched, targetDate]);

  const hasShortage = materialPlan.some((m) => m.shortage > 0);
  // Rolls per material and per finished-good colour of the plan (#437, #410); a section left
  // without rolls is not checked. Rolls saved before #410 join their material's first colour.
  const rollNeeds = rollNeedsFromPlan(materialPlan);
  const planRolls = withRollColors(rollBreakdown, rollNeeds).filter((r) => rollNeeds.some((n) => entryMatchesNeed(r, n)));
  const variantRatioSum = variantRatios.reduce((s, x) => s + x.ratioPercent, 0);
  const skuVariantValid =
    outputMode !== 'SKU' ||
    (outputMode === 'SKU' &&
      (finishedGoodVariants.length > 1
        ? variantRatios.length > 0 && Math.abs(variantRatioSum - 100) < 0.01
        : selectedVariantSku.length > 0));
  const noVariantsForSku = outputMode === 'SKU' && !!finishedGoodId && !isLoadingVariants && finishedGoodVariants.length === 0;
  // Satu aturan untuk tombol simpan dan kalimat di bawahnya (lib/production/rencana-wo.ts), sama dengan formulir baru.
  // Stok / roll kurang tidak menghalangi simpan DRAFT (#576 / #586); hard-block belongs at Issue.
  const keadaan: KeadaanFormulirWo = {
    barangJadi: !!finishedGoodId,
    modeSku: outputMode === 'SKU',
    tanpaVarian: noVariantsForSku,
    pakaiRasio: pakaiWarna,
    totalRasio: variantRatios.length > 0 ? variantRatioSum : 0,
    varianTerpilih: selectedVariantSku.length > 0,
    adaBom: consumptionRules.length > 0,
    bahanUtama: !!consumptionMaterialId,
    caraIsi: 'bahan',
    pcs: 0,
    jumlahBahan: Number(consumptionInput) || 0,
    menghitung: isComputingConsumption && !pakaiWarna,
    adaHasil: pakaiWarna ? colourPcsTotal > 0 : consumptionResult != null,
    jumlahRencana: plannedNum,
    jasa: langkahTerkunci || jasaLinesValid(steps, jenisJahitId),
  };
  const alasan = alasanSimpanWo(keadaan);
  const halangan1 = halanganLanjutWo(1, keadaan);
  const halangan2 = halanganLanjutWo(2, keadaan);
  const bolehLangkah = (n: LangkahWo) => n === 1 || (n === 2 ? halangan1 === null : halangan1 === null && halangan2 === null);
  const canSubmit =
    !!session?.user?.id &&
    !isSubmitting &&
    alasan === null &&
    skuVariantValid;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !session?.user?.id || !id) return;
    setIsSubmitting(true);
    try {
      // Penolakan datang sebagai kode (pesan lemparan disamarkan di produksi).
      const hasil = await updateWorkOrder(
        id,
        {
          vendorId: langkahTerkunci ? vendorTersimpan || pemasokJahitId : pemasokJahitId,
          finishedGoodId,
          outputMode,
          plannedQty: plannedNum,
          // In the colour form the pieces are typed, so the main fabric's need is the plan's.
          expectedConsumption: pakaiWarna
            ? materialPlan.find((m) => m.itemId === consumptionMaterialId)?.plannedQty
            : consumptionInput.trim()
              ? Number(consumptionInput)
              : undefined,
          consumptionMaterialId: consumptionMaterialId || undefined,
          targetDate: parseDateOnly(targetDate),
          poId: poId.trim() || undefined,
          notes: notes.trim() || undefined,
          rollBreakdown: planRolls.length > 0 ? planRolls : undefined,
          skuBreakdown:
            outputMode === 'SKU'
              ? finishedGoodVariants.length > 1
                ? variantRatios
                : selectedVariantSku
                  ? { variantSku: selectedVariantSku, attributes: selectedVariantAttributes ?? undefined }
                  : undefined
              : undefined,
          steps: toWriterSteps(steps),
        },
        session.user.id
      );
      if (!hasil.ok) {
        toast.error(tTolak.has(hasil.code) ? tTolak(hasil.code) : tF('updateFailed'));
        // WO sudah bukan draf / sudah tidak ada: layar ubah tidak berlaku lagi.
        if (hasil.code === 'WO_BUKAN_DRAF') router.push(`/backoffice/work-orders/${id}`);
        if (hasil.code === 'WO_TIDAK_DITEMUKAN') router.push('/backoffice/work-orders');
        return;
      }
      toast.success(tF('updated'));
      router.push(`/backoffice/work-orders/${id}`);
    } catch {
      toast.error(tF('updateFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoadingWO) {
    return (
      <div className="flex justify-center items-center min-h-[200px]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }
  if (!wo) return <WoTidakDitemukan />;

  if (wo.status !== 'DRAFT') {
    return null;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button asChild variant="ghost" size="icon">
          <Link href={`/backoffice/work-orders/${id}`} aria-label={tWO('recon.backToWO')} title={tWO('recon.backToWO')}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <div className="flex items-center gap-1">
            <h1 className="text-2xl font-bold tracking-tight">{tR('judulUbah')}</h1>
            <TombolBantuan judul={tR('judulUbah')} />
          </div>
          <p className="text-muted-foreground">
            {tF('editDescription', { docNumber: String((wo as any).docNumber ?? '') })}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <BilahLangkahWo
          langkah={langkah}
          judul={[tR('langkahKepala'), tR('langkahHasil'), tR('langkahBahan')]}
          onPilih={setLangkah}
          boleh={bolehLangkah}
        />
        <Card className={langkah === 1 ? undefined : 'hidden'}>
          <CardHeader>
            <CardTitle>{tF('cardTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{tR('labelBarangJadi')}</Label>
                <SearchableCombobox
                  options={finishedGoods.map((fg) => {
                    const opsi = opsiBarangJadi(fg, locale);
                    return { value: fg.id, label: opsi.label, keywords: opsi.keywords };
                  })}
                  value={finishedGoodId}
                  onValueChange={setFinishedGoodId}
                  placeholder={tF('selectFinishedGood')}
                  disabled={isLoadingFG}
                />
              </div>
              <div className="space-y-2">
                <Label>{tR('labelTanggal')}</Label>
                <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">
                  {labelTanggal(hariIniWib(new Date((wo as { createdAt?: string | Date }).createdAt ?? Date.now())), locale)}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="targetDate">{tR('labelTanggalTarget')}</Label>
                <DatePicker
                  id="targetDate"
                  value={parseDateOnly(targetDate)}
                  onChange={(date) => {
                    setTargetTouched(true);
                    setTargetDate(date ? formatDateOnly(date) : '');
                  }}
                />
                {targetPreview?.suggestedEta && (
                  <EtaSuggestionHint
                    supplierCode={targetPreview.supplierCode}
                    totalDays={targetPreview.totalDays}
                    suggestedEta={targetPreview.suggestedEta}
                    hintKey="targetHint"
                    onUseDate={() => {
                      setTargetTouched(true);
                      setTargetDate(formatDateOnly(targetPreview.suggestedEta));
                    }}
                  />
                )}
              </div>
              <div className="space-y-2">
                <Label>{tF('poRefLabel')}</Label>
                <SearchableCombobox
                  options={[
                    { value: '__none__', label: tF('none') },
                    ...purchaseOrders.map((po) => ({ value: po.id, label: po.docNumber })),
                  ]}
                  value={poId || '__none__'}
                  onValueChange={(v) => setPoId(v === '__none__' ? '' : v)}
                  placeholder={tF('none')}
                  disabled={isLoadingPOs}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>{tWO('notes')}</Label>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={tF('notesPlaceholder')}
                rows={2}
              />
            </div>
            <WoJasaLines
              steps={steps}
              onChange={setSteps}
              suppliers={pilihanVendor}
              serviceTypes={serviceTypes}
              sewingTypeId={jenisJahitId}
              onServiceTypesChange={setServiceTypes}
              loadingSuppliers={isLoadingSuppliers}
              loadingTypes={isLoadingTypes}
            />
          </CardContent>
        </Card>

        <Card className={langkah === 2 ? undefined : 'hidden'}>
          <CardHeader>
            <CardTitle>{tR('langkahHasil')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="max-w-sm space-y-2">
              <Label>{tR('labelModeHasil')}</Label>
              <Select
                value={outputMode}
                onValueChange={(v) => setOutputMode(v as 'GENERIC' | 'SKU')}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="GENERIC">{tWO('genericPieces')}</SelectItem>
                  <SelectItem value="SKU">{tWO('skuByVariant')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {outputMode === 'GENERIC' && (
              <p className="text-sm text-muted-foreground">{tR('hasilUmum')}</p>
            )}
            {pakaiWarna && (
              <ColorSizeRatio
                key={finishedGoodId}
                finishedGoodId={finishedGoodId}
                rows={variantRatios}
                onRowsChange={setVariantRatios}
                stock={variantStock}
                stockState={variantStockState}
                fabricRules={fabricRules}
                initialPlannedQty={
                  wo && (wo as { finishedGoodId?: string }).finishedGoodId === finishedGoodId
                    ? Number((wo as { plannedQty?: unknown }).plannedQty) || 0
                    : 0
                }
                onTotalPiecesChange={setColourPcsTotal}
              />
            )}
            {outputMode === 'SKU' && finishedGoodVariants.length <= 1 && (
              <div className="max-w-sm space-y-2">
                <Label>{tWO('variantSku')}</Label>
                <SearchableCombobox
                  options={finishedGoodVariants.map((v, idx) => {
                    const label = v.sku ? `${v.sku} (${Object.entries(v.attributes ?? {}).map(([k, val]) => `${k}: ${val}`).join(', ')})` : Object.entries(v.attributes ?? {}).map(([k, val]) => `${k}: ${val}`).join(', ');
                    const value = v.sku ?? `variant-${idx}`;
                    return { value, label };
                  })}
                  value={selectedVariantSku}
                  onValueChange={(val) => {
                    const v = finishedGoodVariants.find((x, i) => {
                      const valueForVariant = x.sku ?? `variant-${i}`;
                      return valueForVariant === val;
                    });
                    if (v) {
                      setSelectedVariantSku(v.sku ?? '');
                      setSelectedVariantAttributes(v.attributes ?? null);
                    }
                  }}
                  placeholder={noVariantsForSku ? tWO('noVariantsDefineFirst') : tWO('selectVariant')}
                  disabled={isLoadingVariants || finishedGoodVariants.length === 0}
                />
              </div>
            )}
          </CardContent>
        </Card>

        {finishedGoodId && (
          <Card className={langkah === 3 ? undefined : 'hidden'}>
            <CardHeader>
              <CardTitle>{tF('materialPlanTitle')}</CardTitle>
              <CardDescription>{tF('materialPlanDesc')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {consumptionRules.length === 0 ? (
                <p className="text-sm text-muted-foreground">{tWO('defineBomFirst')}</p>
              ) : (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label>{tWO('materialConsumptionDriver')}</Label>
                      <SearchableCombobox
                        options={driverOptions.map((r) => ({
                          value: r.materialId,
                          label: `${r.materialName} (${r.uomCode})`,
                        }))}
                        value={consumptionMaterialId}
                        onValueChange={(v) => {
                          setConsumptionMaterialId(v);
                          setConsumptionInput('');
                          setConsumptionInputDebounced('');
                          setConsumptionResult(null);
                        }}
                        placeholder={tWO('selectMaterial')}
                      />
                    </div>
                    {!pakaiWarna && (
                    <div className="space-y-2">
                      <Label>{tWO('consumption')}</Label>
                      <div className="relative">
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          value={consumptionInput}
                          onChange={(e) => setConsumptionInput(e.target.value)}
                          placeholder={consumptionMaterialId ? driverOptions.find((r) => r.materialId === consumptionMaterialId)?.uomCode : ''}
                          disabled={!consumptionMaterialId}
                          className={isComputingConsumption ? 'pr-9' : ''}
                        />
                        {isComputingConsumption && (
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" aria-hidden>
                            <Loader2 className="h-4 w-4 animate-spin" />
                          </span>
                        )}
                      </div>
                    </div>
                    )}
                    {pakaiWarna && (
                      <div className="sm:col-span-2 text-sm">
                        <p>
                          <span className="font-medium">{tWO('plannedQtyCalculated')}:</span>{" "}
                          <span>{plannedNum} pcs</span>
                        </p>
                      </div>
                    )}
                    {!pakaiWarna && (isComputingConsumption || consumptionResult) && (
                      <div className="sm:col-span-2 space-y-1 text-sm">
                        <p className="flex items-center gap-2">
                          <span className="font-medium">{tWO('plannedQtyCalculated')}:</span>
                          {isComputingConsumption ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
                              <span className="text-muted-foreground">{tF('calculating')}</span>
                            </>
                          ) : (
                            <span>{plannedNum} pcs</span>
                          )}
                        </p>
                        {consumptionResult && (
                          <>
                            <p className="text-muted-foreground">
                              {tWO('actualConsumption')}: {consumptionResult.actualConsumption.toLocaleString(undefined, { maximumFractionDigits: 4 })} {consumptionResult.uomCode}
                            </p>
                            <p className="text-muted-foreground">
                              {tWO('remainder')}: {consumptionResult.remainder.toLocaleString(undefined, { maximumFractionDigits: 4 })} {consumptionResult.uomCode}
                            </p>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {plannedNum > 0 && (
                    <>
                      {isLoadingPlan ? (
                        <div className="py-8 text-center text-muted-foreground">
                          {tF('loadingPlan')}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>{tWO('material')}</TableHead>
                                <TableHead className="text-right">
                                  {tWO('kebutuhanTotalRencana')} {tF('wasteSuffix')}
                                </TableHead>
                                <TableHead className="text-right">{tF('colAvailable')}</TableHead>
                                <TableHead className="text-right">{tF('colShortage')}</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {materialPlan.map((m) => (
                                <TableRow
                                  key={m.itemId}
                                  className={
                                    m.shortage > 0 ? 'bg-destructive/10' : undefined
                                  }
                                >
                                  <TableCell className="font-medium">
                                    {m.itemName}
                                  </TableCell>
                                  <TableCell className="text-right">
                                    {m.plannedQty.toLocaleString()} {m.uomCode} (
                                    {m.wastePercent}%)
                                  </TableCell>
                                  <TableCell className="text-right">
                                    {m.availableStock.toLocaleString()} {m.uomCode}
                                  </TableCell>
                                  <TableCell className="text-right">
                                    {m.shortage > 0 ? (
                                      <span className="text-destructive font-medium">
                                        -{m.shortage.toLocaleString()} {m.uomCode}
                                      </span>
                                    ) : (
                                      <span className="text-muted-foreground">-</span>
                                    )}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                      {hasShortage && (
                        <p className="text-sm text-destructive">
                          {tR('stokKurang')}
                        </p>
                      )}

                      <MaterialRollAllocation
                        lines={rollNeeds}
                        value={planRolls}
                        onChange={setRollBreakdown}
                      />
                    </>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        )}

        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {langkah > 1 && (
              <Button type="button" variant="outline" onClick={() => setLangkah(langkah === 3 ? 2 : 1)}>
                {tR('kembaliLangkah')}
              </Button>
            )}
            {langkah < 3 ? (
              <Button
                type="button"
                disabled={langkah === 1 ? halangan1 !== null : halangan1 !== null || halangan2 !== null}
                onClick={() => setLangkah(langkah === 1 ? 2 : 3)}
              >
                {tR('lanjut')}
              </Button>
            ) : (
              <Button type="submit" disabled={!canSubmit}>
                {isSubmitting ? tF('updating') : tR('tombolSimpan')}
              </Button>
            )}
            <Button asChild variant="outline">
              <Link href={`/backoffice/work-orders/${id}`}>{tF('cancel')}</Link>
            </Button>
          </div>
          {/* Tombol mati menyebut kekurangan pertamanya. */}
          <KeteranganSimpanWo alasan={isSubmitting ? null : langkah === 3 ? alasan : langkah === 1 ? halangan1 : (halangan1 ?? halangan2)} />
        </div>
      </form>
    </div>
  );
}
