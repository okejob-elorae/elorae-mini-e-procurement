'use client';

import { useState, useEffect, useMemo } from 'react';
import { useForm, Controller, type FieldErrors, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { createItemSchema, itemSchema, consumptionRuleSchema } from '@/lib/validations';
import { ItemType } from '@/lib/constants/enums';
import { generateSKU, getVariantBarcodeFormatConfig } from '@/app/actions/items';
import { getUOMs } from '@/app/actions/uom';
import { getItems } from '@/app/actions/items';
import { getItemTypeMasters } from '@/app/actions/item-type-master';
import { getItemCategories } from '@/app/actions/item-categories';
import { getVariantColorOptions } from '@/app/actions/variant-colors';
import { listServiceTypesAction } from '@/app/actions/service-types';
import type { VariantColorOption } from '@/lib/items/variant-colors';
import { VariantColorPicker } from '@/components/forms/VariantColorPicker';
import {
  COLOR_AXIS_KEY,
  SIZE_AXIS_KEY,
  buildColorIndex,
  canonicalAxisKey,
  colorMatchKey,
  sizeMatchKey,
} from '@elorae/db/variant-axes';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { SearchableCombobox } from '@/components/ui/searchable-combobox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TagsInput } from '@/components/ui/tags-input';
import { Checkbox } from '@/components/ui/checkbox';
import { Plus, Trash2, Loader2, Wand2, X } from 'lucide-react';
import { getPantoneOptionsForItems } from '@/app/actions/variant-colors';
import {
  PantoneThemePickerDialog,
  type PantoneThemeSelection,
} from '@/components/settings/PantoneThemePickerDialog';
import { toast } from 'sonner';
import {
  buildVariantSkuCode,
  slugVariantAttributeValue,
  unknownVariantColors,
} from "@/lib/items/normalize-variants";
import { useLocale, useTranslations } from 'next-intl';
import { z } from 'zod';
import {
  buildVariantBarcode,
  type VariantBarcodeFormatConfig,
} from '@/lib/items/variant-barcode';
import {
  type AttributeDef,
  type GridState,
  EMPTY_GRID_ROWS,
  attributesFromSavedVariants,
  cartesianCombinations,
  comboKey,
  contributingAttributes,
  findCollidingAttributeNames,
  findSavedVariant,
  initialExcludedKeys,
  mapRowValues,
  overlaySavedSpelling,
  resolveGridRows,
  setRowValueAt,
} from '@/lib/items/variant-grid';
import Link from "next/link";
import { pilihanTabelUkuranAction } from "@/app/actions/size-charts";
import { BATAS_INFO_PRODUK } from "@/lib/items/info-produk";
import type { PilihanTabelUkuran } from "@/lib/items/size-chart-queries";
import { rapikanNamaBarang } from "@/app/backoffice/items/nama-barang";
import { labelJenisBarang } from "@/app/backoffice/items/tampilan-barang";
import { bacaAngkaIsian, satuanKg } from "@/lib/purchase-orders/rincian-warna";
import type { HppBarang } from "@/lib/items/hpp-barang";
import type { HppTerbaru } from "@/lib/items/riwayat-hpp";
import {
  aturanHargaSah,
  bacaAngkaOpsional,
  formatPersenSatuDesimal,
  formatRupiahSen,
  rekomendasiHargaJual,
  type AturanHarga,
  type DasarAturanHarga,
} from "@/lib/items/rekomendasi-harga";
import { centangDariSaluran, saluranDariCentang, type SaluranJual } from "@/lib/items/saluran-jual";
import type { AlasanTidakBisaDiaktifkan, AlasanTidakBisaDinonaktifkan } from "@/lib/jubelio/harga/aturan";
import { IsianMarkupMargin, type NilaiMarkupMargin } from "./ItemFormIsianMarkupMargin";
import { formatRupiah } from "@/lib/format/rupiah";
import { formatDisplayDate } from "@/lib/date-only";

type ItemFormData = z.infer<typeof itemSchema>;
/**
 * Aturan rekomendasi (persen + dasar markup/margin) dan bantalan margin barang jadi — bahan
 * rekomendasi harga saja (keputusan pemilik 2026-11-01, jawaban P4 2026-11-02). null = dikosongkan
 * (ikut bawaan Pengaturan Jubelio). Plus saluran jual (P3).
 */
type IsianRekomendasi = {
  targetMarginPercent?: number | null;
  priceRuleBasis?: DasarAturanHarga;
  additionalCost?: number | null;
  salesChannel?: SaluranJual;
};
/** Info produk untuk pembeli (barang jadi): bahan, cara rawat, tabel ukuran (null = ikut bawaan kategori). */
type InfoProdukIsian = {
  material?: string | null;
  careInstructions?: string | null;
  sizeChartId?: string | null;
  kgPerRoll?: number | null;
};
/** Nilai pilihan "ikut bawaan kategori" di pemilih tabel ukuran. */
const IKUT_KATEGORI = "__kategori__";
type ConsumptionRuleData = z.infer<typeof consumptionRuleSchema>;

type ConsumptionRuleRow = ConsumptionRuleData & { qtyInput?: string };

interface UOM {
  id: string;
  code: string;
  nameId: string;
  nameEn: string;
}

interface Item {
  id: string;
  sku: string;
  nameId: string;
  nameEn: string;
  type?: string;
  uom: {
    id: string;
    code: string;
  };
}

interface ItemCategoryOption {
  id: string;
  name: string;
  code?: string | null;
  isActive: boolean;
}

/**
 * De-duplicates attribute values case-insensitively (trim + lowercase),
 * keeping the FIRST spelling typed — `TagsInput` itself only dedupes
 * case-sensitively, so "merah" typed next to "Merah" would otherwise sit in
 * the list as two values sharing one `comboKey`, unable to be toggled apart.
 */
function dedupeAttributeValues(values: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  values.forEach((value) => {
    const normalized = value.trim().toLowerCase();
    if (seen.has(normalized)) return;
    seen.add(normalized);
    deduped.push(value);
  });
  return deduped;
}

/** Parse number inputs; blank or invalid → 0 (avoids NaN from valueAsNumber). */
function parseNumberFieldDefaultZero(value: unknown): number {
  if (value === '' || value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isNaN(n) ? 0 : n;
}

interface ItemFormProps {
  initialData?: {
    id?: string;
    sku?: string;
    nameId?: string;
    nameEn?: string;
    type?: ItemType;
    uomId?: string;
    categoryId?: string | null;
    description?: string;
    variants?: Array<Record<string, string>>;
    reorderPoint?: number;
    overReceiveThreshold?: number;
    overReceiveTolerancePercent?: number | null;
    sellingPrice?: number;
    targetMarginPercent?: number;
    /** Dasar `targetMarginPercent` (P4); persen lama tanpa dasar = markup. */
    priceRuleBasis?: DasarAturanHarga;
    additionalCost?: number;
    /** Saluran jual tersimpan (P3); barang jadi baru tidak punya, kedua centangnya kosong. */
    salesChannel?: SaluranJual;
    /**
     * Keadaan Jubelio untuk centang saluran, dihitung server dengan aturan yang sama dengan
     * penulisnya: sudah di Jubelio, sedang beda harga, dan kenapa tidak bisa dinonaktifkan /
     * diaktifkan lagi (null = bisa).
     */
    saluranInfo?: {
      terpetakan: boolean;
      beda: boolean;
      alasanNonaktif: AlasanTidakBisaDinonaktifkan | null;
      alasanAktif: AlasanTidakBisaDiaktifkan | null;
    };
    pantone?: PantoneThemeSelection | null;
    material?: string | null;
    careInstructions?: string | null;
    sizeChartId?: string | null;
    /** Bahan bersatuan kg: kg per roll (kolom Roll di PO). */
    kgPerRoll?: number | null;
    /**
     * Komisi SPG per pcs lama (barang jadi) — hanya ditampilkan sebagai riwayat.
     * Sejak keputusan pemilik 2026-11-01 komisi SPG memakai tarif per kategori;
     * formulir tidak pernah mengirim kolom ini, jadi isinya tidak tersentuh.
     */
    commissionPerPcs?: number | null;
    consumptionRules?: Array<{
      materialId: string;
      material: {
        sku: string;
        nameId: string;
        nameEn: string;
        uom: { code: string };
      };
      qtyRequired: number;
      wastePercent: number;
      notes?: string;
      colorId?: string | null;
      size?: string | null;
      unlockAfterServiceTypeId?: string | null;
      consumedByServiceTypeId?: string | null;
    }>;
  };
  onSubmit: (
    data: Omit<ItemFormData, 'targetMarginPercent' | 'additionalCost'> & InfoProdukIsian & IsianRekomendasi,
    consumptionRules?: ConsumptionRuleData[]
  ) => Promise<void>;
  isLoading?: boolean;
  /** Rata-rata stok + rincian penerimaan terakhir barang jadi (hanya dibaca). Tidak ada di barang baru. */
  hpp?: HppBarang | null;
  /** HPP peristiwa biaya terbaru — dasar rekomendasi harga. null = belum ada HPP. */
  hppTerbaru?: HppTerbaru | null;
  /** Aturan (pasangan persen + dasar) dan bantalan margin bawaan (Pengaturan Jubelio). */
  bawaanRekomendasi?: { aturan: AturanHarga | null; biaya: number | null };
  /**
   * Apakah pengguna boleh menyimpan formulir ini (items:create untuk barang baru, items:edit untuk
   * yang sudah ada, P76) — centang saluran dikunci persis ketika simpan tidak boleh.
   */
  bolehSimpan?: boolean;
}

export function ItemForm({
  initialData,
  onSubmit,
  isLoading = false,
  hpp = null,
  hppTerbaru = null,
  bawaanRekomendasi = { aturan: null, biaya: null },
  bolehSimpan = true,
}: ItemFormProps) {
  const tValidation = useTranslations('validation');
  const tToasts = useTranslations('toasts');
  const tInfo = useTranslations("itemProductInfo");
  const tForm = useTranslations('itemForm');
  const locale = useLocale();
  // Nama Inggris tidak wajib: kosong diisi nama Indonesia saat disimpan (rapikanNamaBarang).
  // Pesan galat memakai istilah "barang" dan bahasa Indonesia, bukan teks bawaan zod.
  const itemSchemaT = useMemo(() => {
    const tidakNegatif = tForm('errTidakNegatif');
    return createItemSchema((k) => (k === 'itemNameIdRequired' ? tForm('errNamaWajib') : tValidation(k))).extend({
      nameEn: z.string().optional(),
      sellingPrice: z.number(tidakNegatif).min(0, tidakNegatif).optional(),
    });
  }, [tValidation, tForm]);
  const [uoms, setUOMs] = useState<UOM[]>([]);
  const [materials, setMaterials] = useState<Item[]>([]);
  const [itemCategories, setItemCategories] = useState<ItemCategoryOption[]>([]);
  const [sku, setSku] = useState(initialData?.sku || '');
  const [pantone, setPantone] = useState<PantoneThemeSelection | null>(initialData?.pantone ?? null);
  const [pantonePickerOpen, setPantonePickerOpen] = useState(false);
  const [isGeneratingSKU, setIsGeneratingSKU] = useState(false);
  const [consumptionRules, setConsumptionRules] = useState<ConsumptionRuleRow[]>(
    initialData?.consumptionRules?.map(r => ({
      materialId: r.materialId,
      qtyRequired: Number(r.qtyRequired),
      wastePercent: Number(r.wastePercent),
      notes: r.notes,
      colorId: r.colorId ?? null,
      size: r.size ?? null,
      unlockAfterServiceTypeId: r.unlockAfterServiceTypeId ?? null,
      consumedByServiceTypeId: r.consumedByServiceTypeId ?? null,
    })) || []
  );
  const [serviceTypes, setServiceTypes] = useState<Array<{ id: string; name: string }>>([]);
  // null until loaded, so colours are not reported as unknown before the master arrives.
  const [colorOptions, setColorOptions] = useState<VariantColorOption[] | null>(null);
  const [colorLoadFailed, setColorLoadFailed] = useState(false);

  const savedVariantsRaw = useMemo((): Array<Record<string, string>> => {
    const raw = initialData?.variants;
    if (Array.isArray(raw)) return raw as Array<Record<string, string>>;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? (parsed as Array<Record<string, string>>) : [];
      } catch {
        return [];
      }
    }
    return [];
  }, [initialData?.variants]);

  // `pantone` = kode Pantone warna bahan (ditambah dari formulir PO), bukan dimensi kombinasi;
  // dibuang dari varian tersimpan sebelum dipakai tabel varian, dan dibawa lagi saat menyimpan.
  const normalizedVariants = useMemo(
    () =>
      savedVariantsRaw.map((variant) => {
        if (!('pantone' in variant)) return variant;
        const rest = { ...variant };
        delete rest.pantone;
        return rest;
      }),
    [savedVariantsRaw]
  );

  const initialAttributes = useMemo(
    () => attributesFromSavedVariants(normalizedVariants),
    [normalizedVariants]
  );
  const [attributes, setAttributes] = useState<AttributeDef[]>(initialAttributes);

  /**
   * The variant table (`grid.rows`) and the last complete grid it carries
   * codes from (`grid.snapshot`), in ONE state value, so a code can never
   * sit next to a combination from a different layout. Only two paths write
   * it, both through pure helpers in `variant-grid.ts`: `commitAttributes`
   * (`resolveGridRows`, in the same event that changes the attributes) and
   * the SKU/barcode handlers (`setRowValueAt` / `mapRowValues`).
   */
  const [grid, setGrid] = useState<GridState>(() =>
    resolveGridRows({
      attributes: initialAttributes,
      savedVariants: normalizedVariants,
      rows: EMPTY_GRID_ROWS,
      snapshot: EMPTY_GRID_ROWS,
    })
  );
  const gridRows = grid.rows;

  // BOM rule scope options (#437): this item's own colours (resolved against the colour master)
  // and sizes, taken from its colour/size variant attributes.
  const ALL_SCOPE = '__all__';
  const bomScope = useMemo(() => {
    const valuesOf = (axis: string) =>
      attributes.filter((a) => canonicalAxisKey(a.key) === axis).flatMap((a) => a.values.map((v) => v.trim())).filter(Boolean);
    const sizes: string[] = [];
    for (const size of valuesOf(SIZE_AXIS_KEY)) {
      if (!sizes.some((s) => sizeMatchKey(s) === sizeMatchKey(size))) sizes.push(size);
    }
    if (colorOptions == null) return { colors: [], unknownColors: [], sizes };
    const index = buildColorIndex(colorOptions);
    const colorIds = new Set<string>();
    const unknownColors: string[] = [];
    for (const label of valuesOf(COLOR_AXIS_KEY)) {
      const id = index.get(colorMatchKey(label));
      if (id) colorIds.add(id);
      else if (!unknownColors.includes(label)) unknownColors.push(label);
    }
    return { colors: colorOptions.filter((c) => colorIds.has(c.id)), unknownColors, sizes };
  }, [attributes, colorOptions]);
  const [barcodeFormatConfig, setBarcodeFormatConfig] = useState<VariantBarcodeFormatConfig | null>(
    null
  );
  const [itemTypeMasters, setItemTypeMasters] = useState<Awaited<ReturnType<typeof getItemTypeMasters>>>([]);
  const [material, setMaterial] = useState(initialData?.material ?? "");
  const [careInstructions, setCareInstructions] = useState(initialData?.careInstructions ?? "");
  const [sizeChartId, setSizeChartId] = useState(initialData?.sizeChartId ?? "");
  const [kgPerRoll, setKgPerRoll] = useState(initialData?.kgPerRoll != null ? String(initialData.kgPerRoll) : "");
  // Komisi SPG per pcs lama: hanya dibaca. Bukan sumber angka komisi mana pun lagi.
  const komisiSpgLama =
    initialData?.commissionPerPcs != null && initialData.commissionPerPcs > 0 ? initialData.commissionPerPcs : null;
  const [pilihanTabel, setPilihanTabel] = useState<PilihanTabelUkuran[]>([]);
  // Bahan rekomendasi harga (barang jadi): SATU aturan, diisi sebagai markup ATAU margin (P4).
  // Kosong = ikut pasangan bawaan Pengaturan Jubelio.
  const [aturanIsi, setAturanIsi] = useState<NilaiMarkupMargin>({
    dasar: initialData?.priceRuleBasis ?? "MARKUP",
    teks: initialData?.targetMarginPercent != null ? String(initialData.targetMarginPercent) : "",
  });
  const [biayaTeks, setBiayaTeks] = useState(
    initialData?.additionalCost != null ? String(initialData.additionalCost) : "",
  );
  const aturanBarang = useMemo((): AturanHarga | null => {
    const persen = bacaAngkaOpsional(aturanIsi.teks);
    return persen == null ? null : { dasar: aturanIsi.dasar, persen };
  }, [aturanIsi]);
  const rekomendasi = useMemo(
    () =>
      rekomendasiHargaJual({
        hppTerbaru,
        aturanBarang,
        biayaBarang: bacaAngkaOpsional(biayaTeks),
        aturanBawaan: bawaanRekomendasi.aturan,
        biayaBawaan: bawaanRekomendasi.biaya,
      }),
    [hppTerbaru, aturanBarang, biayaTeks, bawaanRekomendasi.aturan, bawaanRekomendasi.biaya],
  );
  // Saluran jual (P3): dua centang; barang jadi baru mulai tanpa centang dan wajib memilih.
  const saluranTersimpan = initialData?.salesChannel ?? null;
  const [centangSaluran, setCentangSaluran] = useState(() => centangDariSaluran(saluranTersimpan));
  const saluranDipilih = saluranDariCentang(centangSaluran);

  const {
    register,
    handleSubmit,
    watch,
    control,
    setValue,
    setFocus,
    formState: { errors },
  } = useForm<ItemFormData>({
    resolver: zodResolver(itemSchemaT) as Resolver<ItemFormData>,
    defaultValues: {
      nameId: initialData?.nameId || '',
      nameEn: initialData?.nameEn || '',
      type: initialData?.type || ItemType.FABRIC,
      uomId: initialData?.uomId || '',
      categoryId: initialData?.categoryId || '',
      description: initialData?.description || '',
      variants: normalizedVariants,
      reorderPoint: initialData?.reorderPoint ?? 0,
      overReceiveThreshold: initialData?.overReceiveThreshold ?? 0,
      overReceiveTolerancePercent: initialData?.overReceiveTolerancePercent ?? null,
      sellingPrice: initialData?.sellingPrice,
    },
  });

  // Zod path used to fail silently (no toast, field errors high on a long form) — #585.
  // Controller + SearchableCombobox fields (uomId/type/…) have no RHF ref; DOM focus is load-bearing.
  const onInvalid = (fieldErrors: FieldErrors<ItemFormData>) => {
    toast.error(tForm('errValidasi'));
    const first = (Object.keys(fieldErrors)[0] ?? null) as keyof ItemFormData | null;
    if (!first) return;
    setFocus(first);
    requestAnimationFrame(() => {
      const el = document.getElementById(String(first));
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus();
    });
  };

  const itemType = watch('type');
  const watchedUomId = watch('uomId');
  // Kg per roll hanya untuk bahan (bukan barang jadi) yang satuannya kg.
  const tampilKgPerRoll =
    itemType !== ItemType.FINISHED_GOOD && satuanKg(uoms.find((u) => u.id === watchedUomId)?.code);
  const watchedCategoryId = watch('categoryId');

  const categoryCodePrefix = useMemo(() => {
    const id = (watchedCategoryId ?? '').trim();
    if (!id) return '';
    const row = itemCategories.find((c) => c.id === id);
    return (row?.code ?? '').trim();
  }, [watchedCategoryId, itemCategories]);

  useEffect(() => {
    // Load UOMs
    getUOMs().then(setUOMs).catch(() => toast.error(tForm('errMuatSatuan')));
    getItemTypeMasters().then(setItemTypeMasters).catch(() => {});
    getItemCategories(true).then((rows) => setItemCategories(rows as ItemCategoryOption[])).catch(() => {});
    getVariantBarcodeFormatConfig()
      .then(setBarcodeFormatConfig)
      .catch(() => {});
    pilihanTabelUkuranAction(initialData?.sizeChartId ?? null)
      .then((h) => {
        if (h.ok) setPilihanTabel(h.data);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, []);

  useEffect(() => {
    if (itemType === ItemType.FINISHED_GOOD) {
      getItems({ type: 'raw', isActive: true })
        .then((result) => setMaterials(Array.isArray(result) ? (result as unknown as Item[]) : []))
        .catch(() => toast.error(tForm('errMuatBahan')));
      setColorLoadFailed(false);
      // Stays null on failure: an empty list would flag every colour as missing from the master.
      getVariantColorOptions()
        .then(setColorOptions)
        .catch((err) => {
          console.error('getVariantColorOptions failed', err);
          setColorLoadFailed(true);
          toast.error('Failed to load the colour master');
        });
      // Needs work_orders:view; without it the step pickers stay hidden and saved pointers are kept as-is.
      listServiceTypesAction({ activeOnly: true })
        .then((rows) => setServiceTypes((Array.isArray(rows) ? rows : rows.data).map((s) => ({ id: s.id, name: s.name }))))
        .catch(() => setServiceTypes([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- itemType drives fetch
  }, [itemType]);

  const handleGenerateSKU = async () => {
    if (!itemType) {
      toast.error(tForm('pilihJenisDulu'));
      return;
    }
    setIsGeneratingSKU(true);
    try {
      const newSku = await generateSKU(itemType);
      setSku(newSku);
    } catch {
      toast.error(tForm('errBuatSku'));
    } finally {
      setIsGeneratingSKU(false);
    }
  };

  const addConsumptionRule = () => {
    setConsumptionRules([...consumptionRules, {
      materialId: '',
      qtyRequired: 0,
      wastePercent: 0,
    }]);
  };

  /** One material's rules share their step pointers across variant scopes, so a change applies to all of them. */
  const updateStepPointer = (
    index: number,
    field: 'unlockAfterServiceTypeId' | 'consumedByServiceTypeId',
    value: string | null
  ) => {
    const materialId = consumptionRules[index]?.materialId;
    setConsumptionRules(
      consumptionRules.map((r, i) => (i === index || (materialId && r.materialId === materialId) ? { ...r, [field]: value } : r))
    );
  };

  const removeConsumptionRule = (index: number) => {
    setConsumptionRules(consumptionRules.filter((_, i) => i !== index));
  };

  const updateConsumptionRule = (index: number, field: keyof ConsumptionRuleRow, value: unknown) => {
    const updated = [...consumptionRules];
    updated[index] = { ...updated[index], [field]: value };
    setConsumptionRules(updated);
  };

  const stripConsumptionRuleRows = (rows: ConsumptionRuleRow[]): ConsumptionRuleData[] =>
    rows.map((row) => {
      const next = { ...row };
      delete next.qtyInput;
      const materialType = materials.find((m) => m.id === row.materialId)?.type;
      const accessory = materialType === ItemType.ACCESSORIES || materialType === "ACCESSORIES";
      if (!accessory) {
        next.unlockAfterServiceTypeId = null;
        next.consumedByServiceTypeId = null;
      }
      return next as ConsumptionRuleData;
    });

  const bahanAksesoris = (materialId: string) => {
    const t = materials.find((m) => m.id === materialId)?.type;
    return t === ItemType.ACCESSORIES || t === "ACCESSORIES";
  };

  /**
   * Every attribute change goes through here, so the table rows are
   * re-resolved in the same event and commit as the attributes themselves —
   * no effect, and no render where the rows lag the attributes.
   */
  const commitAttributes = (next: AttributeDef[]) => {
    setAttributes(next);
    setGrid((prev) =>
      resolveGridRows({
        attributes: next,
        savedVariants: normalizedVariants,
        rows: prev.rows,
        snapshot: prev.snapshot,
      })
    );
  };

  const addAttribute = () => {
    commitAttributes([...attributes, { key: '', values: [] }]);
  };

  const removeAttribute = (index: number) => {
    commitAttributes(attributes.filter((_, i) => i !== index));
  };

  const updateAttributeKey = (index: number, key: string) => {
    const updated = [...attributes];
    updated[index] = { ...updated[index], key };
    commitAttributes(updated);
  };

  /** Finished goods (#437): set one fixed axis; Warna stays first, an emptied axis is dropped. */
  const setAxisValues = (axis: string, values: string[]) => {
    const deduped = dedupeAttributeValues(values);
    const at = attributes.findIndex((attr) => canonicalAxisKey(attr.key) === axis);
    const updated = [...attributes];
    if (at >= 0) {
      if (deduped.length === 0) updated.splice(at, 1);
      else updated[at] = { ...updated[at], values: deduped };
    } else if (deduped.length > 0) {
      const next = { key: axis, values: deduped };
      if (axis === COLOR_AXIS_KEY) updated.unshift(next);
      else updated.push(next);
    }
    commitAttributes(updated);
  };
  const axisValues = (axis: string) =>
    attributes.find((attr) => canonicalAxisKey(attr.key) === axis)?.values ?? [];

  const updateAttributeValues = (index: number, values: string[]) => {
    const deduped = dedupeAttributeValues(values);
    if (deduped.length < values.length) {
      toast.info(tToasts('duplicateAttributeValue'));
    }
    const updated = [...attributes];
    updated[index] = { ...updated[index], values: deduped };
    commitAttributes(updated);
  };

  /**
   * Exclusions are keyed by `comboKey` under `gridRows.keys`, not by row
   * index. Adding or removing a whole attribute changes that key list, so
   * every combination's key changes with it and `excludedKeys` stops
   * matching anything — every row comes back included. Acceptable: only a
   * value edit (not an attribute add/remove) is expected to preserve
   * exclusions.
   */
  const [excludedKeys, setExcludedKeys] = useState<Set<string>>(() =>
    initialExcludedKeys(
      cartesianCombinations(initialAttributes),
      normalizedVariants,
      contributingAttributes(initialAttributes).map((attr) => attr.key)
    )
  );

  const includedCount = useMemo(
    () =>
      gridRows.combos.filter((combo) => !excludedKeys.has(comboKey(combo, gridRows.keys))).length,
    [gridRows, excludedKeys]
  );

  const toggleCombinationIncluded = (rowKey: string) => {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) {
        next.delete(rowKey);
      } else {
        next.add(rowKey);
      }
      return next;
    });
  };

  const tabelBawaan = useMemo(() => {
    const kat = (watchedCategoryId ?? "").trim();
    return kat ? (pilihanTabel.find((p) => p.isActive && p.categoryId === kat) ?? null) : null;
  }, [watchedCategoryId, pilihanTabel]);

  const parentSku = (initialData?.sku ?? sku) || '';
  const variantSkuBasePrefix = parentSku.trim();

  const setVariantSkuAt = (idx: number, value: string) => {
    setGrid((prev) => setRowValueAt(prev, 'skus', idx, value));
  };

  const setVariantBarcodeAt = (idx: number, value: string) => {
    setGrid((prev) => setRowValueAt(prev, 'barcodes', idx, value));
  };

  const applyVariantSkuCodeAt = (idx: number) => {
    if (!variantSkuBasePrefix) {
      toast.error(tForm('variantSkuNoPrefix'));
      return;
    }
    setGrid((prev) =>
      mapRowValues(prev, 'skus', (combo, current, i) =>
        i === idx ? buildVariantSkuCode(variantSkuBasePrefix, combo, prev.rows.keys) : current
      )
    );
  };

  const applyVariantBarcodeAt = (idx: number) => {
    if (!barcodeFormatConfig) return;
    if (!categoryCodePrefix && !parentSku.trim()) {
      toast.error(tForm('barcodeTanpaAwalan'));
      return;
    }
    const formatConfig = barcodeFormatConfig;
    setGrid((prev) =>
      mapRowValues(prev, 'barcodes', (combo, current, i) =>
        i === idx
          ? buildVariantBarcode(formatConfig, {
              parentSku: parentSku.trim(),
              categoryCode: categoryCodePrefix,
              combo,
              orderedAttributeKeys: prev.rows.keys,
            })
          : current
      )
    );
  };

  const canGenerateVariantBarcodes =
    Boolean(barcodeFormatConfig) && Boolean(categoryCodePrefix || parentSku.trim());

  /**
   * Fills only BLANK cells: a SKU or barcode a row already holds may be a saved variant's key with
   * stock under it, so bulk generation never rewrites one (the per-row button is the explicit
   * overwrite). The SKU pass needs the parent SKU; the barcode pass runs on its own requirement.
   */
  const applyAllVariantCodes = () => {
    if (!variantSkuBasePrefix) {
      toast.error(tToasts('setParentSkuBeforeVariantCode'));
    }
    const formatConfig = canGenerateVariantBarcodes ? barcodeFormatConfig : null;
    if (!variantSkuBasePrefix && !formatConfig) return;
    setGrid((prev) => {
      const keys = prev.rows.keys;
      const withSkus = variantSkuBasePrefix
        ? mapRowValues(prev, 'skus', (combo, current) =>
            excludedKeys.has(comboKey(combo, keys)) || current.trim()
              ? current
              : buildVariantSkuCode(variantSkuBasePrefix, combo, keys)
          )
        : prev;
      if (!formatConfig) return withSkus;
      return mapRowValues(withSkus, 'barcodes', (combo, current) =>
        excludedKeys.has(comboKey(combo, keys)) || current.trim()
          ? current
          : buildVariantBarcode(formatConfig, {
              parentSku: parentSku.trim(),
              categoryCode: categoryCodePrefix,
              combo,
              orderedAttributeKeys: keys,
            })
      );
    });
  };

  const onFormSubmit = async (data: ItemFormData) => {
    const dataWithSku: ItemFormData = rapikanNamaBarang({
      ...data,
      sku: sku || undefined,
    });

    const hasAttributes =
      attributes.length > 0 &&
      attributes.some((attr) => attr.key.trim() || attr.values.length > 0);

    if (hasAttributes) {
      const incomplete = attributes.find((attr) => !attr.key.trim() || attr.values.length === 0);
      if (incomplete) {
        toast.error(tForm('lengkapiAtribut'));
        return;
      }
      const collidingNames = findCollidingAttributeNames(attributes);
      if (collidingNames.length > 0) {
        toast.error(tToasts("duplicateAttributeName", { names: collidingNames.join(", ") }));
        return;
      }
      // Finished goods have exactly two variant axes (#437); the server refuses any other.
      const otherAxis =
        itemType === ItemType.FINISHED_GOOD
          ? contributingAttributes(attributes).find((attr) => canonicalAxisKey(attr.key) == null)
          : undefined;
      if (otherAxis) {
        toast.error(tToasts('finishedGoodAxesOnly', { name: otherAxis.key.trim() }));
        return;
      }
      // A colour the item already had may stay unmatched (legacy); a new one must be in the master.
      const newUnknown =
        itemType === ItemType.FINISHED_GOOD && colorOptions != null
          ? unknownVariantColors(
              axisValues(COLOR_AXIS_KEY).map((label) => ({ [COLOR_AXIS_KEY]: label })),
              buildColorIndex(colorOptions),
              normalizedVariants
            )
          : [];
      if (newUnknown.length > 0) {
        toast.error(`Add ${newUnknown.join(', ')} to the colour master first (click "Add" on the colour).`);
        return;
      }
    }

    if (gridRows.combos.length > 0 && includedCount === 0) {
      toast.error(tToasts('includeAtLeastOneVariant'));
      return;
    }

    const variantSkuPrefixes = [
      categoryCodePrefix,
      parentSku.trim(),
    ].filter((p, i, arr) => p && arr.indexOf(p) === i);

    const variants =
      gridRows.combos.length > 0
        ? gridRows.combos.flatMap((rawCombo, i) => {
            if (excludedKeys.has(comboKey(rawCombo, gridRows.keys))) return [];
            const combo = overlaySavedSpelling(rawCombo, normalizedVariants);
            let variantSku = gridRows.skus[i]?.trim() || '';
            const variantBarcode = gridRows.barcodes[i]?.trim() || '';
            const autoBase = variantSkuBasePrefix;
            if (variantSku && autoBase) {
              const hasValidPrefix = variantSkuPrefixes.some((p) => variantSku.startsWith(p));
              if (!hasValidPrefix) {
                const bare =
                  slugVariantAttributeValue(variantSku) ||
                  variantSku.replace(/\s+/g, '-').toUpperCase();
                variantSku = `${autoBase}-${bare}`;
              }
            }
            // Kode Pantone warna bahan (kunci cadangan) ikut varian lama yang sama.
            const pantoneVarian = savedVariantsRaw
              .find((v) => Object.keys(combo).every((k) => v[k] === combo[k]))
              ?.pantone?.trim();
            return [
              {
                ...combo,
                ...(variantSku ? { sku: variantSku } : {}),
                ...(variantBarcode ? { barcode: variantBarcode } : {}),
                ...(pantoneVarian ? { pantone: pantoneVarian } : {}),
              },
            ];
          })
        : undefined;

    // Validate consumption rules if type is FINISHED_GOOD
    if (itemType === ItemType.FINISHED_GOOD && consumptionRules.length > 0) {
      const invalidRules = consumptionRules.filter(
        r => !r.materialId || r.qtyRequired <= 0
      );
      if (invalidRules.length > 0) {
        toast.error(tForm('lengkapiBahan'));
        return;
      }
    }

    // Kg per roll: bahan bersatuan kg saja; selain itu dikosongkan (bahan) atau tidak disentuh (barang jadi).
    let kgRoll: number | null = null;
    if (tampilKgPerRoll && kgPerRoll.trim()) {
      kgRoll = bacaAngkaIsian(kgPerRoll);
      if (kgRoll == null || kgRoll <= 0) {
        toast.error(tForm('kgPerRollTidakSah'));
        return;
      }
    }

    // Markup/margin & bantalan margin: bahan rekomendasi harga saja (barang jadi); tidak
    // pernah mengubah harga jual. Kosong = ikut bawaan Pengaturan Jubelio. Saluran jual wajib.
    let isianRekomendasi: IsianRekomendasi = {};
    if (itemType === ItemType.FINISHED_GOOD) {
      if (!saluranDipilih) {
        toast.error(tForm('saluranWajib'));
        return;
      }
      // Read before the check: `aturanHargaSah` is a type guard, so its false branch narrows to never.
      const dasarAturan = aturanBarang?.dasar;
      if (aturanBarang != null && !aturanHargaSah(aturanBarang)) {
        toast.error(tForm(dasarAturan === "MARGIN" ? 'marginTidakSah' : 'markupTidakSah'));
        return;
      }
      const biaya = bacaAngkaOpsional(biayaTeks);
      if (biaya != null && !(biaya >= 0)) {
        toast.error(tForm('biayaTambahanTidakSah'));
        return;
      }
      isianRekomendasi = {
        targetMarginPercent: aturanBarang?.persen ?? null,
        priceRuleBasis: aturanIsi.dasar,
        additionalCost: biaya,
        salesChannel: saluranDipilih,
      };
    }

    // Info produk hanya untuk barang jadi; jenis lain tidak menyentuh kolomnya.
    // Komisi SPG per pcs tidak dikirim: kolom lamanya dibiarkan apa adanya
    // (`lib/items/mutations.ts` tidak menyentuh kolom yang tidak dikirim).
    const infoProduk: InfoProdukIsian =
      itemType === ItemType.FINISHED_GOOD
        ? {
            material: material.trim() || null,
            careInstructions: careInstructions.trim() || null,
            sizeChartId: sizeChartId || null,
          }
        : { kgPerRoll: kgRoll };

    await onSubmit(
      // Finished goods carry colour per variant; only a material gets a Pantone (#410).
      {
        ...dataWithSku,
        variants,
        ...infoProduk,
        ...isianRekomendasi,
        pantoneTcx: itemType === ItemType.FINISHED_GOOD ? null : pantone?.tcx ?? null,
        overReceiveTolerancePercent:
          itemType === ItemType.FINISHED_GOOD
            ? null
            : (dataWithSku.overReceiveTolerancePercent ?? null),
      },
      itemType === ItemType.FINISHED_GOOD ? stripConsumptionRuleRows(consumptionRules) : undefined
    );
  };

  return (
    <form onSubmit={handleSubmit(onFormSubmit, onInvalid)} className="space-y-6">
      {/* Informasi dasar */}
      <Card>
        <CardHeader>
          <CardTitle>{tForm('basicInfo')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* SKU */}
          <div className="space-y-2">
            <Label htmlFor="sku">{tForm('sku')}</Label>
            <div className="flex gap-2">
              <Input
                id="sku"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder="FAB-00001"
                disabled={!!initialData?.sku}
              />
              {!initialData?.sku && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleGenerateSKU}
                  disabled={isGeneratingSKU || !itemType}
                >
                  {isGeneratingSKU ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    tForm('skuGenerate')
                  )}
                </Button>
              )}
            </div>
          </div>

          {/* Bilingual Names */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="nameId">{tForm('nameId')} *</Label>
              <Input
                id="nameId"
                {...register('nameId')}
                placeholder={tForm('nameIdPlaceholder')}
                aria-invalid={!!errors.nameId}
                className={errors.nameId ? 'border-destructive focus-visible:ring-destructive/20' : ''}
              />
              {errors.nameId && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.nameId.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="nameEn">
                {tForm('nameEn')} <span className="text-xs text-muted-foreground">({tForm('optional')})</span>
              </Label>
              <Input
                id="nameEn"
                {...register('nameEn')}
                placeholder={tForm('nameEnPlaceholder')}
                aria-invalid={!!errors.nameEn}
                className={errors.nameEn ? 'border-destructive focus-visible:ring-destructive/20' : ''}
              />
              {errors.nameEn && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.nameEn.message}
                </p>
              )}
            </div>
          </div>

          {/* Type and UOM */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="type">{tForm('type')} *</Label>
              <Controller
                name="type"
                control={control}
                render={({ field }) => (
                  <SearchableCombobox
                    id="type"
                    options={
                      itemTypeMasters.length > 0
                        ? itemTypeMasters.map((m) => ({
                            value: m.code,
                            label: labelJenisBarang(m, locale, (code) => tForm(`typeName.${code}`)),
                          }))
                        : [
                            { value: ItemType.FABRIC, label: tForm('typeName.FABRIC') },
                            { value: ItemType.ACCESSORIES, label: tForm('typeName.ACCESSORIES') },
                            { value: ItemType.FINISHED_GOOD, label: tForm('typeName.FINISHED_GOOD') },
                          ]
                    }
                    value={field.value}
                    onValueChange={field.onChange}
                    placeholder={tForm('typePlaceholder')}
                    aria-invalid={!!errors.type}
                    className={errors.type ? 'border-destructive focus-visible:ring-destructive/20' : ''}
                  />
                )}
              />
              {errors.type && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.type.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="uomId">{tForm('uom')} *</Label>
              <Controller
                name="uomId"
                control={control}
                render={({ field }) => (
                  <SearchableCombobox
                    id="uomId"
                    options={uoms.map((uom) => ({
                      value: uom.id,
                      label: `${uom.code} - ${locale === 'en' ? uom.nameEn : uom.nameId}`,
                    }))}
                    value={field.value}
                    onValueChange={field.onChange}
                    placeholder={tForm('uomPlaceholder')}
                    aria-invalid={!!errors.uomId}
                    className={errors.uomId ? 'border-destructive focus-visible:ring-destructive/20' : ''}
                  />
                )}
              />
              {errors.uomId && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.uomId.message}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="categoryId">{tForm('category')}</Label>
              <Controller
                name="categoryId"
                control={control}
                render={({ field }) => (
                  <SearchableCombobox
                    id="categoryId"
                    options={[
                      { value: '__none__', label: tForm('noCategory') },
                      ...itemCategories.map((category) => ({
                        value: category.id,
                        label: (category.code ? `${category.code} - ` : '') + category.name,
                      })),
                    ]}
                    value={field.value || '__none__'}
                    onValueChange={(value) => field.onChange(value === '__none__' ? '' : value)}
                    placeholder={tForm('categoryPlaceholder')}
                  />
                )}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="overReceiveThreshold">{tForm('overReceive')}</Label>
              <Input
                id="overReceiveThreshold"
                type="number"
                step="0.01"
                min="0"
                {...register('overReceiveThreshold', {
                  setValueAs: parseNumberFieldDefaultZero,
                })}
                placeholder="0"
                aria-invalid={!!errors.overReceiveThreshold}
                className={errors.overReceiveThreshold ? 'border-destructive focus-visible:ring-destructive/20' : ''}
              />
              {errors.overReceiveThreshold && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.overReceiveThreshold.message}
                </p>
              )}
            </div>
            {itemType !== ItemType.FINISHED_GOOD ? (
              <div className="space-y-2">
                <Label htmlFor="overReceiveTolerancePercent">{tForm("overReceiveTolerance")}</Label>
                <Input
                  id="overReceiveTolerancePercent"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  {...register("overReceiveTolerancePercent", {
                    setValueAs: (v) => {
                      if (v === "" || v == null) return null;
                      const n = typeof v === "number" ? v : Number(v);
                      return Number.isNaN(n) ? null : n;
                    },
                  })}
                  placeholder="0"
                  aria-invalid={!!errors.overReceiveTolerancePercent}
                  className={
                    errors.overReceiveTolerancePercent
                      ? "border-destructive focus-visible:ring-destructive/20"
                      : ""
                  }
                />
                {errors.overReceiveTolerancePercent && (
                  <p className="text-sm text-destructive" role="alert">
                    {errors.overReceiveTolerancePercent.message}
                  </p>
                )}
              </div>
            ) : null}
          </div>

          {itemType !== ItemType.FINISHED_GOOD && (
            <div className="space-y-2">
              <Label>Pantone (optional)</Label>
              <div className="flex flex-wrap items-center gap-2">
                {pantone && (
                  <span className="flex items-center gap-2 text-sm">
                    <span className="h-5 w-5 rounded border" style={{ backgroundColor: pantone.hex }} aria-hidden />
                    {pantone.tcx} · {pantone.name}
                  </span>
                )}
                <Button type="button" variant="outline" size="sm" onClick={() => setPantonePickerOpen(true)}>
                  {pantone ? 'Change' : 'Choose Pantone'}
                </Button>
                {pantone && (
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Clear Pantone" onClick={() => setPantone(null)}>
                    <X className="h-4 w-4" />
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Keep one material item per colour (e.g. PARACHUTE BLACK); the Pantone records which shade it is.
              </p>
              <PantoneThemePickerDialog
                open={pantonePickerOpen}
                onOpenChange={setPantonePickerOpen}
                onSelect={setPantone}
                load={getPantoneOptionsForItems}
                description="Search by name, TCX code, or hex."
              />
            </div>
          )}

          {/* Description */}
          <div className="space-y-2">
            <Label htmlFor="description">{tForm('description')}</Label>
            <Textarea
              id="description"
              {...register('description')}
              placeholder={tForm('descriptionPlaceholder')}
              rows={3}
              aria-invalid={!!errors.description}
              className={errors.description ? 'border-destructive focus-visible:ring-destructive/20' : ''}
            />
            {errors.description && (
              <p className="text-sm text-destructive" role="alert">
                {errors.description.message}
              </p>
            )}
          </div>

          {/* Reorder Point */}
          <div className="space-y-2">
            <Label htmlFor="reorderPoint">{tForm('reorderPoint')}</Label>
            <Input
              id="reorderPoint"
              type="number"
              step="0.01"
              min="0"
              {...register('reorderPoint', {
                setValueAs: parseNumberFieldDefaultZero,
              })}
              placeholder="0"
              aria-invalid={!!errors.reorderPoint}
              className={errors.reorderPoint ? 'border-destructive focus-visible:ring-destructive/20' : ''}
            />
            {errors.reorderPoint && (
              <p className="text-sm text-destructive" role="alert">
                {errors.reorderPoint.message}
              </p>
            )}
          </div>

          {tampilKgPerRoll && (
            <div className="space-y-2">
              <Label htmlFor="kgPerRoll">{tForm('kgPerRoll')}</Label>
              <Input
                id="kgPerRoll"
                inputMode="decimal"
                autoComplete="off"
                value={kgPerRoll}
                onChange={(e) => setKgPerRoll(e.target.value)}
                placeholder={tForm('kgPerRollContoh')}
                className="max-w-[12rem] tabular-nums"
              />
            </div>
          )}

          {/* Harga (barang jadi saja): harga jual SELALU diketik sendiri. HPP terbaru dan
              rekomendasinya hanya dibaca; "Pakai rekomendasi" hanya mengisi kolom (keputusan
              pemilik 2026-11-01) — harga baru tersimpan hanya saat Simpan ditekan. */}
          {itemType === ItemType.FINISHED_GOOD && (
            <div className="space-y-4 border-t pt-4">
              <SaluranJualIsian
                centang={centangSaluran}
                onUbah={setCentangSaluran}
                tersimpan={saluranTersimpan}
                info={initialData?.saluranInfo ?? null}
                disabled={!bolehSimpan || isLoading}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="sellingPrice">{tForm('sellingPrice')}</Label>
                  <Input
                    id="sellingPrice"
                    type="number"
                    step="0.01"
                    min="0"
                    {...register('sellingPrice', {
                      // Kosong = belum ada harga (bukan NaN, yang ditolak dengan pesan bahasa Inggris).
                      setValueAs: (v) => (v === '' || v == null ? undefined : Number(v)),
                    })}
                    placeholder="0"
                    aria-invalid={!!errors.sellingPrice}
                    className={errors.sellingPrice ? 'border-destructive focus-visible:ring-destructive/20' : ''}
                  />
                  {errors.sellingPrice && (
                    <p className="text-sm text-destructive" role="alert">
                      {errors.sellingPrice.message}
                    </p>
                  )}
                  <RekomendasiHarga
                    hasil={rekomendasi}
                    locale={locale}
                    hargaSekarang={watch('sellingPrice')}
                    onPakai={(harga) => setValue('sellingPrice', harga, { shouldDirty: true, shouldValidate: true })}
                  />
                </div>

                {initialData?.id && <HppPerPcs hpp={hpp} hppTerbaru={hppTerbaru} locale={locale} />}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <IsianMarkupMargin
                    idAwalan="aturanHarga"
                    nilai={aturanIsi}
                    onUbah={setAturanIsi}
                    bawaan={bawaanRekomendasi.aturan}
                  />
                  <p className="text-xs text-muted-foreground">{tForm('aturanHint')}</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="additionalCost">
                    {tForm('additionalCost')} <span className="text-xs text-muted-foreground">({tForm('optional')})</span>
                  </Label>
                  <Input
                    id="additionalCost"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    autoComplete="off"
                    value={biayaTeks}
                    onChange={(e) => setBiayaTeks(e.target.value)}
                    placeholder={
                      bawaanRekomendasi.biaya != null
                        ? tForm('placeholderBawaan', { nilai: formatRupiahSen(bawaanRekomendasi.biaya) })
                        : '0'
                    }
                    className="max-w-[12rem] tabular-nums"
                  />
                  <p className="text-xs text-muted-foreground">{tForm('additionalCostHint')}</p>
                </div>
              </div>

              {/* Komisi SPG per pcs lama: hanya riwayat, tampil bila pernah diisi. Komisi SPG
                  toko konsi maupun putus memakai tarif per kategori (keputusan pemilik 2026-11-01). */}
              {komisiSpgLama != null && (
                <div className="space-y-2">
                  <p className="text-sm leading-none font-medium">{tForm("komisiSpgLama")}</p>
                  <p className="flex h-9 items-center text-base tabular-nums text-muted-foreground">
                    {formatRupiahSen(komisiSpgLama)}
                  </p>
                  <p className="text-xs text-muted-foreground">{tForm("komisiSpgTidakDipakai")}</p>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Info produk untuk pembeli — dibaca SPG di HP (Info produk). */}
      {itemType === ItemType.FINISHED_GOOD && (
        <Card>
          <CardHeader>
            <CardTitle>{tInfo("title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="material">{tInfo("material")}</Label>
              <Input
                id="material"
                value={material}
                onChange={(e) => setMaterial(e.target.value)}
                placeholder={tInfo("materialPlaceholder")}
                maxLength={BATAS_INFO_PRODUK.material}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="careInstructions">{tInfo("care")}</Label>
              <Textarea
                id="careInstructions"
                value={careInstructions}
                onChange={(e) => setCareInstructions(e.target.value)}
                placeholder={tInfo("carePlaceholder")}
                maxLength={BATAS_INFO_PRODUK.careInstructions}
                rows={3}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="sizeChartId">{tInfo("sizeChart")}</Label>
              <SearchableCombobox
                id="sizeChartId"
                options={[
                  {
                    value: IKUT_KATEGORI,
                    label: tabelBawaan
                      ? tInfo("followCategoryNamed", { name: tabelBawaan.name })
                      : tInfo("followCategory"),
                  },
                  ...pilihanTabel.map((p) => ({
                    value: p.id,
                    label: p.isActive ? p.name : tInfo("inactiveChart", { name: p.name }),
                  })),
                ]}
                value={sizeChartId || IKUT_KATEGORI}
                onValueChange={(v) => setSizeChartId(v === IKUT_KATEGORI ? "" : v)}
                placeholder={tInfo("followCategory")}
              />
              <p className="text-xs text-muted-foreground">
                {sizeChartId
                  ? tInfo("ownChartHelp")
                  : tabelBawaan
                    ? tInfo("categoryChartHelp", { name: tabelBawaan.name })
                    : tInfo("noCategoryChartHelp")}{" "}
                <Link href="/backoffice/items/size-charts" className="font-medium text-primary underline-offset-4 hover:underline">
                  {tInfo("manageLink")}
                </Link>
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Variants */}
      <Card>
        <CardHeader>
          <CardTitle>{tForm('variantsTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {itemType === ItemType.FINISHED_GOOD ? (
            <>
              <p className="text-sm text-muted-foreground">
                Finished goods have two attributes: Warna (colour, from the colour master) and Ukuran (size).
              </p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
                <Label className="md:pt-2.5">{COLOR_AXIS_KEY}</Label>
                <div className="md:col-span-2">
                  <VariantColorPicker
                    values={axisValues(COLOR_AXIS_KEY)}
                    onChange={(values) => setAxisValues(COLOR_AXIS_KEY, values)}
                    options={colorOptions}
                    loadFailed={colorLoadFailed}
                    onColorAdded={(color) =>
                      setColorOptions((prev) =>
                        [...(prev ?? []).filter((c) => c.id !== color.id), color].sort((a, b) => a.name.localeCompare(b.name))
                      )
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
                <Label className="md:pt-2.5">{SIZE_AXIS_KEY}</Label>
                <div className="md:col-span-2">
                  <TagsInput
                    value={axisValues(SIZE_AXIS_KEY)}
                    onChange={(values) => setAxisValues(SIZE_AXIS_KEY, values)}
                    placeholder="S, M, L, XL"
                    separator={[',', '\n']}
                  />
                </div>
              </div>
              {attributes.map((attr, index) =>
                canonicalAxisKey(attr.key) == null ? (
                  <div key={index} className="flex items-center justify-between gap-2 rounded-md border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm">
                    <span>
                      &ldquo;{attr.key.trim() || 'Unnamed'}&rdquo; is not allowed on a finished good ({attr.values.join(', ')}). Remove it to save.
                    </span>
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${attr.key}`} onClick={() => removeAttribute(index)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ) : null
              )}
            </>
          ) : (
            <>
              <div className="flex items-start justify-between gap-4">
                {attributes.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{tForm('noAttributes')}</p>
                ) : (
                  <span />
                )}
                <Button type="button" variant="outline" onClick={addAttribute}>
                  <Plus className="h-4 w-4 mr-2" />
                  {tForm('addAttribute')}
                </Button>
              </div>

              {attributes.map((attr, index) => (
                <div key={index} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                  <div className="space-y-2">
                    <Label>{tForm('attributeName')}</Label>
                    <Input
                      value={attr.key}
                      onChange={(e) => updateAttributeKey(index, e.target.value)}
                      placeholder={tForm('attributeNamePlaceholder')}
                    />
                  </div>
                  <div className="space-y-2 md:col-span-2">
                    <Label>{tForm('attributeValues')}</Label>
                    <div className="flex gap-2">
                      <TagsInput
                        value={attr.values}
                        onChange={(values) => updateAttributeValues(index, values)}
                        placeholder={tForm('attributeValuesPlaceholder')}
                        separator={[',', '\n']}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => removeAttribute(index)}
                        aria-label={tForm('removeAttribute')}
                        title={tForm('removeAttribute')}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </>
          )}

          {gridRows.combos.length > 0 && (
            <div className="space-y-2 pt-2 border-t">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <p className="text-sm text-muted-foreground">
                  {variantSkuBasePrefix
                    ? tForm('variantSkuHint', { contoh: `${variantSkuBasePrefix}-MERAH-S` })
                    : tForm('variantSkuNoPrefix')}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={applyAllVariantCodes}
                  disabled={!variantSkuBasePrefix && !canGenerateVariantBarcodes}
                >
                  <Wand2 className="mr-1.5 h-3.5 w-3.5" />
                  {tForm('generateAll')}
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                {includedCount} of {gridRows.combos.length} combinations included
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-14">Include</TableHead>
                    {gridRows.keys.map((attrKey, keyIndex) => (
                      <TableHead key={`${keyIndex}-${attrKey}`}>{attrKey}</TableHead>
                    ))}
                    <TableHead className="min-w-56">{tForm('colVariantSku')}</TableHead>
                    <TableHead className="min-w-56">{tForm('colBarcode')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {gridRows.combos.map((combo, idx) => {
                    const rowKey = comboKey(combo, gridRows.keys);
                    const excluded = excludedKeys.has(rowKey);
                    const savedMatch = findSavedVariant(combo, normalizedVariants);
                    const showSavedVariantWarning = excluded && Boolean(savedMatch);
                    const comboLabel = attributes
                      .map((attr) => combo[attr.key] ?? '')
                      .filter((value) => value.length > 0)
                      .join(' / ');
                    const mutedCellClassName = excluded ? 'opacity-60' : undefined;
                    return (
                      <TableRow key={rowKey}>
                        <TableCell>
                          <label className="flex h-10 min-h-10 w-10 cursor-pointer items-center justify-center">
                            <Checkbox
                              checked={!excluded}
                              onCheckedChange={() => toggleCombinationIncluded(rowKey)}
                              aria-label={`Include ${comboLabel}`}
                            />
                          </label>
                          {showSavedVariantWarning && (
                            <p className="mt-1 max-w-40 text-xs text-amber-700 dark:text-amber-400">
                              Saved variant — excluding removes it from the catalog; its stock stays under this SKU.
                            </p>
                          )}
                        </TableCell>
                        {gridRows.keys.map((attrKey, keyIndex) => (
                          <TableCell key={`${keyIndex}-${attrKey}`} className={mutedCellClassName}>
                            {combo[attrKey] ?? "—"}
                          </TableCell>
                        ))}
                        <TableCell className={mutedCellClassName}>
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <Input
                              className="min-w-0 flex-1 font-mono text-sm"
                              value={gridRows.skus[idx] ?? ''}
                              disabled={excluded}
                              onChange={(e) => setVariantSkuAt(idx, e.target.value)}
                              placeholder={variantSkuBasePrefix ? `${variantSkuBasePrefix}-…` : tForm('variantSkuPlaceholder')}
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="shrink-0"
                              onClick={() => applyVariantSkuCodeAt(idx)}
                              disabled={excluded || !variantSkuBasePrefix}
                              title={
                                variantSkuBasePrefix
                                  ? tForm('skuButtonTitle', { awalan: variantSkuBasePrefix })
                                  : tForm('variantSkuNoPrefix')
                              }
                            >
                              <Wand2 className="mr-1.5 h-3.5 w-3.5" />
                              {tForm('generateCode')}
                            </Button>
                          </div>
                        </TableCell>
                        <TableCell className={mutedCellClassName}>
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <Input
                              className="min-w-0 flex-1 font-mono text-sm"
                              value={gridRows.barcodes[idx] ?? ''}
                              disabled={excluded}
                              onChange={(e) => setVariantBarcodeAt(idx, e.target.value)}
                              placeholder={tForm('barcodePlaceholder')}
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="shrink-0"
                              onClick={() => applyVariantBarcodeAt(idx)}
                              disabled={excluded || !barcodeFormatConfig}
                              title={tForm('barcodeButtonTitle')}
                            >
                              <Wand2 className="mr-1.5 h-3.5 w-3.5" />
                              {tForm('generateCode')}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

        </CardContent>
      </Card>

      {/* Consumption Rules - Only for Finished Goods */}
      {itemType === ItemType.FINISHED_GOOD && (
        <Card>
          <CardHeader>
            <CardTitle>{tForm('bomTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex justify-between items-center">
              <div>
                <p className="text-sm text-muted-foreground">
                  Define materials required to produce this finished good. A rule limited to a colour
                  and/or size applies only to those variants.
                </p>
                {consumptionRules.length === 0 && (
                  <p className="text-sm text-muted-foreground">{tForm('noBom')}</p>
                )}
                {bomScope.unknownColors.length > 0 && (
                  <p className="text-sm text-amber-600">
                    Colours not in the colour master (Production → Colors): {bomScope.unknownColors.join(', ')}
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addConsumptionRule}
              >
                <Plus className="h-4 w-4 mr-2" />
                {tForm('addMaterial')}
              </Button>
            </div>

            {consumptionRules.length === 0 ? null : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tForm('colMaterial')}</TableHead>
                    <TableHead>Colour</TableHead>
                    <TableHead>Size</TableHead>
                    {serviceTypes.length > 0 && (
                      <>
                        <TableHead>{tForm('colUnlockAfterStage')}</TableHead>
                        <TableHead>{tForm('colConsumedAtStage')}</TableHead>
                      </>
                    )}
                    <TableHead>{tForm('colQtyRequired')}</TableHead>
                    <TableHead>{tForm('colWaste')}</TableHead>
                    <TableHead>{tForm('colNotes')}</TableHead>
                    <TableHead className="w-12">
                      <span className="sr-only">{tForm('removeMaterial')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {consumptionRules.map((rule, index) => (
                    <TableRow key={index}>
                      <TableCell>
                        <SearchableCombobox
                          options={materials.map((material) => ({
                            value: material.id,
                            label: `${material.sku} - ${locale === 'en' ? material.nameEn : material.nameId}`,
                          }))}
                          value={rule.materialId}
                          onValueChange={(value) =>
                            updateConsumptionRule(index, 'materialId', value)
                          }
                          placeholder={tForm('selectMaterial')}
                          triggerClassName="max-w-[16rem] min-w-0"
                        />
                      </TableCell>
                      <TableCell>
                        <SearchableCombobox
                          options={[
                            { value: ALL_SCOPE, label: 'All colours' },
                            ...bomScope.colors.map((c) => ({ value: c.id, label: c.name })),
                            // A saved colour this item no longer has stays selectable, so it is visible.
                            ...(rule.colorId && !bomScope.colors.some((c) => c.id === rule.colorId)
                              ? [{ value: rule.colorId, label: colorOptions?.find((c) => c.id === rule.colorId)?.name ?? rule.colorId }]
                              : []),
                          ]}
                          value={rule.colorId ?? ALL_SCOPE}
                          onValueChange={(value) =>
                            updateConsumptionRule(index, 'colorId', value === ALL_SCOPE ? null : value)
                          }
                          triggerClassName="max-w-[10rem] min-w-0"
                        />
                      </TableCell>
                      <TableCell>
                        <SearchableCombobox
                          options={[
                            { value: ALL_SCOPE, label: 'All sizes' },
                            ...bomScope.sizes.map((size) => ({ value: size, label: size })),
                            ...(rule.size && !bomScope.sizes.some((size) => sizeMatchKey(size) === sizeMatchKey(rule.size!))
                              ? [{ value: rule.size, label: rule.size }]
                              : []),
                          ]}
                          value={rule.size ?? ALL_SCOPE}
                          onValueChange={(value) =>
                            updateConsumptionRule(index, 'size', value === ALL_SCOPE ? null : value)
                          }
                          triggerClassName="max-w-[8rem] min-w-0"
                        />
                      </TableCell>
                      {serviceTypes.length > 0 &&
                        (bahanAksesoris(rule.materialId)
                          ? (['unlockAfterServiceTypeId', 'consumedByServiceTypeId'] as const).map((field) => (
                          <TableCell key={field}>
                            <SearchableCombobox
                              options={[
                                {
                                  value: ALL_SCOPE,
                                  label:
                                    field === 'unlockAfterServiceTypeId'
                                      ? tForm('tanpaBatasTahap')
                                      : tForm('barangJadiDiterima'),
                                },
                                ...serviceTypes.map((s) => ({ value: s.id, label: s.name })),
                              ]}
                              value={rule[field] ?? ALL_SCOPE}
                              onValueChange={(value) => updateStepPointer(index, field, value === ALL_SCOPE ? null : value)}
                              triggerClassName="max-w-[10rem] min-w-0"
                            />
                          </TableCell>
                        ))
                          : (
                            <>
                              <TableCell className="text-muted-foreground">—</TableCell>
                              <TableCell className="text-muted-foreground">—</TableCell>
                            </>
                          ))}
                      <TableCell>
                        <Input
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          value={
                            rule.qtyInput !== undefined
                              ? rule.qtyInput
                              : rule.qtyRequired > 0
                                ? String(rule.qtyRequired)
                                : ''
                          }
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw !== '' && !/^\d*\.?\d*$/.test(raw)) return;
                            const n = parseFloat(raw);
                            const qtyRequired = raw === '' || Number.isNaN(n) ? 0 : n;
                            const updated = [...consumptionRules];
                            updated[index] = {
                              ...updated[index],
                              qtyRequired,
                              qtyInput: raw,
                            };
                            setConsumptionRules(updated);
                          }}
                          onBlur={() => {
                            const row = consumptionRules[index];
                            if (row?.qtyInput === undefined) return;
                            const n = parseFloat(row.qtyInput);
                            const updated = [...consumptionRules];
                            if (Number.isFinite(n) && n > 0) {
                              updated[index] = {
                                ...row,
                                qtyRequired: n,
                                qtyInput: undefined,
                              };
                            } else {
                              updated[index] = {
                                ...row,
                                qtyRequired: 0,
                                qtyInput: undefined,
                              };
                            }
                            setConsumptionRules(updated);
                          }}
                          placeholder="0"
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          max="100"
                          value={rule.wastePercent || ''}
                          onChange={(e) =>
                            updateConsumptionRule(
                              index,
                              'wastePercent',
                              parseFloat(e.target.value) || 0
                            )
                          }
                          placeholder="0"
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          value={rule.notes || ''}
                          onChange={(e) =>
                            updateConsumptionRule(index, 'notes', e.target.value)
                          }
                          placeholder={tForm('notesPlaceholder')}
                        />
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeConsumptionRule(index)}
                          aria-label={tForm('removeMaterial')}
                          title={tForm('removeMaterial')}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Tombol simpan */}
      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={isLoading}>
          {isLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
          {initialData ? tForm('submitUpdate') : tForm('submitCreate')}
        </Button>
      </div>
    </form>
  );
}

/**
 * HPP terbaru barang jadi — hanya dibaca, di samping harga jual. Angka utamanya
 * HPP SEBENARNYA peristiwa biaya terbaru (keputusan pemilik 2026-11-01: 50.000
 * tampak 50.000, 55.000 tampak 55.000), bukan rata-rata stok; rata-rata stok
 * sekarang ditampilkan di bawahnya sebagai pembanding. Seluruh riwayatnya ada di
 * tab "Riwayat HPP". Penjelasan HPP ada di Bantuan.
 */
function HppPerPcs({
  hpp,
  hppTerbaru,
  locale,
}: {
  hpp: HppBarang | null;
  hppTerbaru: HppTerbaru | null;
  locale: string;
}) {
  const tForm = useTranslations("itemForm");
  // Rincian bahan/jahit/tambahan hanya bila HPP terbaru adalah penerimaan yang sama.
  const r =
    hpp?.rincian && hppTerbaru?.jenis === "PRODUKSI" && hpp.rincian.penerimaan === hppTerbaru.dokumen
      ? hpp.rincian
      : null;
  const bagian = r
    ? [
        tForm("hppBahan", { nilai: formatRupiah(r.bahanPerPcs) }),
        ...(r.jahitPerPcs ? [tForm("hppJahit", { nilai: formatRupiah(r.jahitPerPcs) })] : []),
        ...(r.tambahanPerPcs ? [tForm("hppTambahan", { nilai: formatRupiah(r.tambahanPerPcs) })] : []),
      ].join(" · ")
    : null;
  return (
    <div className="space-y-2">
      <p className="text-sm leading-none font-medium">{tForm("hppTerbaru")}</p>
      <p className="flex h-9 items-center text-base font-semibold tabular-nums">
        {hppTerbaru ? (
          formatRupiahSen(hppTerbaru.perPcs)
        ) : (
          <span className="text-sm font-normal text-muted-foreground">{tForm("hppBelumAda")}</span>
        )}
      </p>
      {hppTerbaru && (
        <p className="text-xs text-muted-foreground">
          {tForm("hppTerbaruDari", { dokumen: hppTerbaru.dokumen, tanggal: formatDisplayDate(hppTerbaru.tanggal, locale) })}
          {bagian ? ` — ${bagian}` : ""}
        </p>
      )}
      {hpp?.sumber === "STOK" && hpp.perPcs != null && (
        <p className="text-xs text-muted-foreground">{tForm("rataRataStok", { nilai: formatRupiahSen(hpp.perPcs) })}</p>
      )}
    </div>
  );
}

/**
 * Rekomendasi harga jual dari HPP terbaru × (1 + margin) + biaya tambahan
 * (`lib/items/rekomendasi-harga.ts`). "Pakai rekomendasi" hanya MENGISI kolom
 * harga jual; tidak ada yang tersimpan sebelum Simpan ditekan. Bila belum bisa
 * dihitung, disebut persis apa yang kurang.
 */
function RekomendasiHarga({
  hasil,
  locale,
  hargaSekarang,
  onPakai,
}: {
  hasil: ReturnType<typeof rekomendasiHargaJual>;
  locale: string;
  hargaSekarang: number | undefined;
  onPakai: (harga: number) => void;
}) {
  const tForm = useTranslations("itemForm");
  if (!hasil.ada) {
    return (
      <div className="space-y-0.5 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">{tForm("rekomendasiBelum")}</p>
        {hasil.kurang.includes("HPP") && <p>{tForm("kurangHpp")}</p>}
        {hasil.kurang.includes("ATURAN") && <p>{tForm("kurangAturan")}</p>}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm">{tForm("rekomendasi", { harga: formatRupiahSen(hasil.harga) })}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onPakai(hasil.harga)}
          disabled={hargaSekarang === hasil.harga}
        >
          {tForm("pakaiRekomendasi")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {tForm("rekomendasiRumus", {
          hpp: formatRupiahSen(hasil.hpp),
          dokumen: hasil.dokumen,
          tanggal: formatDisplayDate(hasil.tanggal, locale),
          markup: hasil.markup != null ? formatPersenSatuDesimal(hasil.markup) : "—",
          margin: formatPersenSatuDesimal(hasil.margin),
          sumberAturan: hasil.aturanBawaan ? "BAWAAN" : "BARANG",
          biaya: formatRupiahSen(hasil.biaya),
          sumberBiaya: hasil.sumberBiaya,
        })}
      </p>
    </div>
  );
}

/**
 * "Dijual di" (jawaban pemilik P3/P3a/P72, 2026-11-02): dua centang — Marketplace (Jubelio) dan
 * Toko offline; keduanya = Keduanya. Untuk barang yang sudah di Jubelio, melepas Marketplace
 * menonaktifkan produknya di Jubelio (tidak dihapus) dan dikunci persis ketika penulisnya akan
 * menolak (`alasanNonaktif`, dihitung server); memasang lagi mengaktifkannya kembali.
 */
function SaluranJualIsian({
  centang,
  onUbah,
  tersimpan,
  info,
  disabled,
}: {
  centang: { marketplace: boolean; offline: boolean };
  onUbah: (c: { marketplace: boolean; offline: boolean }) => void;
  tersimpan: SaluranJual | null;
  info: { terpetakan: boolean; beda: boolean; alasanNonaktif: AlasanTidakBisaDinonaktifkan | null; alasanAktif: AlasanTidakBisaDiaktifkan | null } | null;
  disabled: boolean;
}) {
  const tForm = useTranslations("itemForm");
  const terpetakan = info?.terpetakan ?? false;
  const dariMarketplace = tersimpan != null && tersimpan !== "OFFLINE";
  // Melepas Marketplace pada produk yang sudah di Jubelio = penonaktifan; dikunci bila tidak bisa dikirim.
  const kunciLepas = terpetakan && dariMarketplace && centang.marketplace && info?.alasanNonaktif != null;
  // Memasang lagi Marketplace pada produk Jubelio yang offline = pengaktifan; dikunci bila tidak bisa dikirim.
  const kunciPasang = terpetakan && tersimpan === "OFFLINE" && !centang.marketplace && info?.alasanAktif != null;
  const akanNonaktif = terpetakan && dariMarketplace && !centang.marketplace && centang.offline;
  const akanAktif = terpetakan && tersimpan === "OFFLINE" && centang.marketplace;
  const kosong = !centang.marketplace && !centang.offline;
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm leading-none font-medium">{tForm("saluranJudul")}</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <Checkbox
            checked={centang.marketplace}
            onCheckedChange={(v) => onUbah({ ...centang, marketplace: v === true })}
            disabled={disabled || kunciLepas || kunciPasang}
          />
          {tForm("saluranMarketplace")}
        </label>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <Checkbox
            checked={centang.offline}
            onCheckedChange={(v) => onUbah({ ...centang, offline: v === true })}
            disabled={disabled}
          />
          {tForm("saluranOffline")}
        </label>
      </div>
      <p className="text-xs text-muted-foreground">{tForm("saluranHint")}</p>
      {kosong ? <p className="text-xs text-destructive">{tForm("saluranWajib")}</p> : null}
      {kunciLepas && info?.alasanNonaktif ? (
        <p className="text-xs text-muted-foreground">{tForm("saluranTidakBisaNonaktif", { alasan: info.alasanNonaktif })}</p>
      ) : null}
      {kunciPasang && info?.alasanAktif ? (
        <p className="text-xs text-muted-foreground">{tForm("saluranTidakBisaAktif", { alasan: info.alasanAktif })}</p>
      ) : null}
      {akanNonaktif ? <p className="text-xs text-muted-foreground">{tForm("saluranNonaktifkan")}</p> : null}
      {akanAktif ? <p className="text-xs text-muted-foreground">{tForm("saluranAktifkan")}</p> : null}
      {(akanNonaktif || akanAktif) && info?.beda ? (
        <p className="text-xs text-destructive">{tForm("saluranBedaTahan")}</p>
      ) : null}
    </fieldset>
  );
}
