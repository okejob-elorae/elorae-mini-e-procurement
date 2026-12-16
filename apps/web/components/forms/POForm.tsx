'use client';

import { useState, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useForm, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { createPoSchema, poItemSchema } from '@/lib/validations';
import {
  hitungTotalPo,
  modeDariBarisSeragam,
  ppnIncludedDariMode,
  type PoPpnModeValue,
} from "@/lib/purchase-orders/ppn";
import { temukanBarisGanda } from "@/lib/purchase-orders/baris-ganda";
import { getItems } from '@/app/actions/items';
import { getCachedItems } from '@/lib/offline/db';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { SearchableCombobox } from '@/components/ui/searchable-combobox';
import { labelPemasok, urutPemasok } from '@/lib/suppliers/label-pemasok';
import { DatePicker } from '@/components/ui/date-picker';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Plus, Trash2, Loader2, AlertTriangle, WifiOff, Factory, X, Undo2, Search } from 'lucide-react';
import { toast } from 'sonner';
import type { z } from 'zod';
import { isOnline } from '@/lib/offline/sync';
import { useLocale, useTranslations } from 'next-intl';
import { parseItemVariants, variantSelectOptions } from '@/lib/items/variants';
import { previewChainDays } from '@/app/actions/lead-time';
import { EtaSuggestionHint } from '@/components/lead-time/eta-suggestion-hint';
import { sumPcsQty } from '@/lib/leadtime/calculations';
import { labelTahap, type TahapPo } from '@/lib/purchase-orders/tahap';
import {
  kekurangan,
  qtyDariHasil,
  tulisQtyBahan,
  type KebutuhanTahapPo,
} from '@/lib/purchase-orders/kebutuhan-tahap';
import { jumlahRoll } from '@/lib/purchase-orders/rincian-warna';
import { opsiVarianWarna, tcxDariLabel } from '@/lib/purchase-orders/varian-warna';
import { filterPoLineItems } from '@/lib/purchase-orders/filter-line-items';
import { hexPantoneAction } from '@/app/actions/po-varian-warna';
import { PanelKebutuhanTahap } from '@/components/forms/po/PanelKebutuhanTahap';
import { AlatMassalPo } from '@/components/forms/po/AlatMassalPo';
import { HitungWarnaPopover } from '@/components/forms/po/HitungWarnaPopover';
import { DialogWarnaBaru } from '@/components/forms/po/DialogWarnaBaru';

type POFormData = z.infer<ReturnType<typeof createPoSchema>>;
type POItemData = z.infer<typeof poItemSchema>;

interface Supplier {
  id: string;
  code: string;
  name: string;
  paymentTermsDays?: number | null;
}

interface Item {
  id: string;
  sku: string;
  nameId: string;
  nameEn: string;
  uom: {
    id: string;
    code: string;
  };
  variants?: Array<Record<string, string>>;
  /** `ItemType`; varian warna baru hanya untuk bahan (bukan `FINISHED_GOOD`). */
  type?: string;
  /** Kg per roll bahan berbahan kg — kolom Roll. */
  kgPerRoll?: number | null;
}

/** Bahan, bukan barang jadi — boleh dirinci per warna dan diberi warna baru. */
const bahanNonJadi = (item: Item | undefined): item is Item => !!item?.type && item.type !== 'FINISHED_GOOD';

interface POFormProps {
  initialData?: {
    supplierId?: string;
    etaDate?: Date | null;
    paymentDueDate?: Date | null;
    paymentTermsDays?: number | null;
    notes?: string;
    terms?: string;
    /** Header PPN (#594); null/omit = legacy — derive from uniform lines or require pick. */
    ppnMode?: PoPpnModeValue | null;
    items?: Array<{
      itemId: string;
      variantSku?: string | null;
      item: {
        sku: string;
        nameId: string;
        uom: { id: string; code: string };
        variants?: unknown;
      };
      qty: number;
      price: number;
      ppnIncluded?: boolean;
      uomId: string;
      notes?: string;
    }>;
  };
  suppliers: Supplier[];
  /**
   * Tarif PPN untuk pratinjau total: PO baru = tarif Pengaturan → Pajak; PO yang
   * diedit = tarif yang tersimpan di PO (`null` = PO lama, tanpa PPN). Server
   * menghitung ulang dengan aturan yang sama (`hitungTotalPo`). `undefined` =
   * tarif belum diketahui (belum termuat / luring): PPN tetap dihitung server
   * saat PO disimpan, jadi pratinjau tidak boleh menyebutnya "tidak dihitung".
   */
  ppnRatePercent?: number | null;
  /**
   * Tahap produksi yang dilayani PO ini (PO baru dari ruang kerja tahap, atau
   * tautan PO yang diedit). Tampil sebagai chip yang bisa dilepas; tanpa prop
   * ini `planStageId` tidak dikirim, jadi edit tidak menyentuh tautan lama.
   */
  tahap?: TahapPo | null;
  /**
   * Kebutuhan bahan tahap (PO baru dari ruang kerja tahap): panel "Kebutuhan
   * vs tahap" dengan kalkulator 3 arah, dan alat "Bagi rata kebutuhan".
   */
  kebutuhanTahap?: KebutuhanTahapPo | null;
  /** Isian awal PO baru (kekurangan bahan tahap + catatan); diabaikan bila `initialData` ada. */
  isiAwal?: { notes: string; items: Array<{ itemId: string; uomId: string; qty: number }> } | null;
  onSubmit: (data: POFormData) => Promise<void>;
  onSaveLocally?: (
    data: POFormData,
    context: {
      enrichedItems: Array<
        POItemData & { sku?: string; itemName?: string; uomCode?: string }
      >;
      totalAmount: number;
      supplier?: Supplier;
    }
  ) => Promise<void>;
  isLoading?: boolean;
}

function awalPpnMode(initial?: POFormProps["initialData"]): PoPpnModeValue | null {
  if (!initial) return null;
  if (initial.ppnMode === "INCLUSIVE" || initial.ppnMode === "EXCLUSIVE" || initial.ppnMode === "NONE") {
    return initial.ppnMode;
  }
  const lines = initial.items ?? [];
  if (lines.length === 0) return null;
  return modeDariBarisSeragam(lines.map((l) => ({ ppnIncluded: l.ppnIncluded ?? true })));
}

/** Langganan sinyal (online/offline) untuk `useSyncExternalStore`. */
function langgananSinyal(berubah: () => void): () => void {
  window.addEventListener('online', berubah);
  window.addEventListener('offline', berubah);
  return () => {
    window.removeEventListener('online', berubah);
    window.removeEventListener('offline', berubah);
  };
}

/**
 * Tombol simpan PO baru. PO yang dibuat berstatus DRAF — belum sampai ke
 * pemasok sampai diajukan dari rinciannya — jadi tombolnya "Simpan draf" (dulu
 * labelnya menjanjikan PO terkirim). Tanpa sinyal: "Simpan di perangkat".
 */
function TombolSimpanPo({
  onSimpan,
  onSimpanDiPerangkat,
  isLoading,
}: {
  onSimpan: () => Promise<void>;
  onSimpanDiPerangkat: () => Promise<void>;
  isLoading: boolean;
}) {
  const t = useTranslations('purchaseOrders.form');
  const daring = useSyncExternalStore(langgananSinyal, () => isOnline(), () => true);
  return (
    <Button
      type="button"
      variant={daring ? 'default' : 'secondary'}
      disabled={isLoading}
      onClick={() => void (daring ? onSimpan() : onSimpanDiPerangkat())}
    >
      {isLoading ? (
        <>
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          {t('menyimpan')}
        </>
      ) : daring ? (
        t('simpanDraf')
      ) : (
        <>
          <WifiOff className="mr-2 h-4 w-4" />
          {t('simpanDiPerangkat')}
        </>
      )}
    </Button>
  );
}

export function POForm({
  initialData,
  suppliers,
  ppnRatePercent,
  tahap = null,
  kebutuhanTahap = null,
  isiAwal = null,
  onSubmit,
  onSaveLocally,
  isLoading = false,
}: POFormProps) {
  const locale = useLocale();
  const tRingkasan = useTranslations('purchaseOrders.ringkasan');
  const tToasts = useTranslations('toasts');
  const tSecurity = useTranslations('security');
  const tPlaceholders = useTranslations('placeholders');
  const tValidation = useTranslations('validation');
  const tf = useTranslations('purchaseOrders.form');
  const tTahap = useTranslations('purchaseOrders.tahap');
  const tRincian = useTranslations('purchaseOrders.rincian');
  const poSchemaT = useMemo(() => createPoSchema((k) => tValidation(k)), [tValidation]);
  const [ppnMode, setPpnMode] = useState<PoPpnModeValue | null>(() => awalPpnMode(initialData));
  const [items, setItems] = useState<Item[]>([]);
  const [lineItems, setLineItems] = useState<Array<POItemData & { id: string }>>(() => {
    const mode = awalPpnMode(initialData);
    const stamped = mode != null ? ppnIncludedDariMode(mode) : null;
    if (initialData?.items?.length) {
      return initialData.items.map((item, idx) => ({
        id: `line-${idx}`,
        itemId: item.itemId,
        variantSku: item.variantSku?.trim() || undefined,
        qty: Number(item.qty),
        price: Number(item.price),
        ppnIncluded: stamped ?? item.ppnIncluded ?? true,
        uomId: item.uomId,
        notes: item.notes,
      }));
    }
    if (isiAwal && isiAwal.items.length > 0) {
      return isiAwal.items.map((b, idx) => ({
        id: `line-${idx}`,
        itemId: b.itemId,
        variantSku: undefined,
        qty: b.qty,
        price: 0,
        ppnIncluded: stamped ?? true,
        uomId: b.uomId,
      }));
    }
    return [{ id: "line-0", itemId: "", variantSku: undefined, qty: 0, price: 0, ppnIncluded: stamped ?? true, uomId: "" }];
  });
  // Konsumsi/pcs di panel "Kebutuhan vs tahap" — hanya untuk menghitung, tidak disimpan.
  const [konsumsiPanel, setKonsumsiPanel] = useState<Record<string, number>>({});
  // Hex swatch per kode TCX ("19-4005") dari varian bahan yang dipakai baris.
  const [hexPantone, setHexPantone] = useState<Record<string, string>>({});
  // Baris yang sedang menambah "+ Warna baru" (tetap diingat selama dialog menutup, supaya isinya tidak kosong).
  const [warnaBaruUntuk, setWarnaBaruUntuk] = useState<{ lineId: string; itemId: string } | null>(null);
  const [warnaBaruBuka, setWarnaBaruBuka] = useState(false);
  const bukaWarnaBaru = (lineId: string, itemId: string) => {
    setWarnaBaruUntuk({ lineId, itemId });
    setWarnaBaruBuka(true);
  };
  const [searchQuery, setSearchQuery] = useState('');
  const [etaPreview, setEtaPreview] = useState<{
    totalDays: number;
    suggestedEta: Date | null;
    supplierCode: string;
  } | null>(null);
  const [etaTouched, setEtaTouched] = useState(Boolean(initialData?.etaDate));
  // Chip "Untuk tahap": dilepas = PO disimpan tanpa tahap (null), bisa dipasang lagi.
  const [tahapDilepas, setTahapDilepas] = useState(false);
  const planStageIdKirim: string | null | undefined = tahap ? (tahapDilepas ? null : tahap.id) : undefined;

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<POFormData>({
    resolver: zodResolver(poSchemaT) as any,
    defaultValues: {
      supplierId: initialData?.supplierId || '',
      etaDate: initialData?.etaDate ?? null,
      paymentDueDate: initialData?.paymentDueDate ?? null,
      paymentTermsDays: initialData?.paymentTermsDays ?? null,
      notes: initialData?.notes || (!initialData ? isiAwal?.notes : '') || '',
      terms: initialData?.terms || '',
      ppnMode: awalPpnMode(initialData),
      items: initialData?.items?.map(item => ({
        itemId: item.itemId,
        variantSku: item.variantSku?.trim() || undefined,
        qty: Number(item.qty),
        price: Number(item.price),
        ppnIncluded: item.ppnIncluded ?? true,
        uomId: item.uomId,
        notes: item.notes,
      })) || [],
    },
  });

  const pilihPpnMode = (mode: PoPpnModeValue) => {
    setPpnMode(mode);
    setValue("ppnMode", mode, { shouldValidate: true });
    const included = ppnIncludedDariMode(mode);
    setLineItems((lama) => lama.map((l) => ({ ...l, ppnIncluded: included })));
  };

  useEffect(() => {
    const loadItems = async () => {
      try {
        if (!isOnline()) {
          const cached = await getCachedItems();
          if (cached.length > 0) {
            setItems(
              cached.map((item) => ({
                id: item.id,
                sku: item.sku,
                nameId: item.nameId,
                nameEn: item.nameEn,
                uom: {
                  id: item.uomId,
                  code: item.uomCode || '',
                },
                variants: item.variants,
                type: item.type,
              }))
            );
            return;
          }
        }

        const data = await getItems({ isActive: true });
        const list = Array.isArray(data) ? data : (data as { items: unknown[] }).items;
        const mapped: Item[] = list.map((row: unknown) => {
          const r = row as {
            id: string;
            sku: string;
            nameId: string;
            nameEn: string;
            uomId?: string;
            uom?: { id?: string; code: string };
            variants?: unknown;
            type?: string;
            kgPerRoll?: number | null;
          };
          return {
            id: r.id,
            sku: r.sku,
            nameId: r.nameId,
            nameEn: r.nameEn,
            uom: { id: r.uomId ?? r.uom?.id ?? '', code: r.uom?.code ?? '' },
            variants: parseItemVariants(r.variants),
            type: r.type,
            kgPerRoll: typeof r.kgPerRoll === 'number' ? r.kgPerRoll : null,
          };
        });
        setItems(mapped);
      } catch {
        toast.error(tToasts('failedToLoadItems'));
      }
    };

    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load items on mount
  }, []);

  // Keep form state in sync with line items so validation and submit see current data
  useEffect(() => {
    setValue(
      'items',
      lineItems.map((lineItem) => {
        const { id: _omitId, ...item } = lineItem;
        void _omitId;
        return {
        itemId: item.itemId ?? '',
        variantSku: item.variantSku,
        qty: item.qty ?? 0,
        price: item.price ?? 0,
        ppnIncluded: item.ppnIncluded ?? true,
        uomId: item.uomId ?? '',
        notes: item.notes ?? '',
      };
      }),
      { shouldValidate: false }
    );
  }, [lineItems, setValue]);

  const addLineItem = () => {
    if (searchQuery.trim()) {
      setSearchQuery('');
    }
    setLineItems([
      ...lineItems,
      {
        id: `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        itemId: '',
        variantSku: undefined,
        qty: 0,
        price: 0,
        ppnIncluded: true,
        uomId: '',
      },
    ]);
  };

  const removeLineItem = (idParam: string) => {
    if (lineItems.length === 1) {
      toast.error(tToasts('atLeastOneLineItemRequired'));
      return;
    }
    setLineItems(lineItems.filter((item) => item.id !== idParam));
  };

  const updateLineItem = (idParam: string, field: keyof POItemData, value: unknown) => {
    const updated = lineItems.map((item) => {
      if (item.id === idParam) {
        const updatedItem = { ...item, [field]: value } as POItemData & { id: string };
        // Auto-set UOM and variant when item is selected
        if (field === 'itemId' && value) {
          const selectedItem = items.find((i) => i.id === value);
          if (selectedItem) {
            updatedItem.uomId = selectedItem.uom.id;
            const opts = variantSelectOptions(parseItemVariants(selectedItem.variants));
            updatedItem.variantSku = opts.length === 1 ? opts[0].sku : undefined;
          }
        }
        return updatedItem;
      }
      return item;
    });
    setLineItems(updated);
  };

  const calculateLineTotal = (qty: number, price: number) => {
    return qty * price;
  };

  // ─── Kebutuhan tahap, rincian per warna, isi massal ───────────────────────

  /** Panel kebutuhan hanya untuk PO yang (masih) ditautkan ke tahap. */
  const kebutuhanAktif = tahap && !tahapDilepas ? kebutuhanTahap : null;

  /** Qty satu bahan ditulis ke barisnya (dibagi rata bila dirinci per warna); bahan tanpa baris mendapat baris. */
  const tulisQtyBahanKeBaris = (itemId: string, qty: number) => {
    const ditulis = tulisQtyBahan(lineItems, itemId, qty);
    if (ditulis) {
      setLineItems(ditulis);
      return;
    }
    if (!(qty > 0)) return;
    const uomId = items.find((i) => i.id === itemId)?.uom.id ?? '';
    const baru = { id: `line-${Date.now()}`, itemId, variantSku: undefined, qty, price: 0, ppnIncluded: true, uomId };
    const kosong = lineItems.findIndex((l) => !l.itemId);
    setLineItems(
      kosong >= 0 ? lineItems.map((l, i) => (i === kosong ? { ...baru, id: l.id } : l)) : [...lineItems, baru]
    );
  };

  /** "Bagi rata kebutuhan": kekurangan tiap bahan tahap dibagi rata ke baris bahan itu yang sudah ada. */
  const bagiRataKebutuhan = () => {
    if (!kebutuhanAktif) return;
    let hasil = lineItems;
    let jumlah = 0;
    for (const b of kebutuhanAktif.bahan) {
      const konsumsi = konsumsiPanel[b.itemId] ?? b.perPcs;
      const sisa = kekurangan(qtyDariHasil(kebutuhanAktif.targetQty, konsumsi, b.wastePercent), b.diPo);
      const ditulis = tulisQtyBahan(hasil, b.itemId, sisa);
      if (!ditulis) continue;
      hasil = ditulis;
      jumlah += hasil.filter((l) => l.itemId === b.itemId).length;
    }
    if (jumlah === 0) {
      toast.info(tRincian('bagiRataKosong'));
      return;
    }
    setLineItems(hasil);
    toast.success(tRincian('toastBagiRata', { n: jumlah }));
  };

  /** Isi qty atau harga semua baris yang sudah berisi barang. */
  const isiSemuaBaris = (kolom: 'qty' | 'price', nilai: number) => {
    const jumlah = lineItems.filter((l) => l.itemId).length;
    if (jumlah === 0) {
      toast.error(tToasts('addAtLeastOneValidLineItem'));
      return;
    }
    setLineItems(lineItems.map((l) => (l.itemId ? { ...l, [kolom]: nilai } : l)));
    toast.success(tRincian(kolom === 'qty' ? 'toastQtySemua' : 'toastHargaSemua', { n: jumlah }));
  };

  /** "Hitung warna": satu baris bahan menjadi N baris bahan yang sama; warnanya dipilih sesudahnya. */
  const pecahPerWarna = (lineId: string, bagian: number[]) => {
    const i = lineItems.findIndex((l) => l.id === lineId);
    if (i < 0 || bagian.length === 0) return;
    const asal = lineItems[i];
    const cap = Date.now();
    const baru = bagian.map((qty, k) => ({
      ...asal,
      id: k === 0 ? asal.id : `line-${cap}-${k}`,
      qty,
      variantSku: k === 0 ? asal.variantSku : undefined,
    }));
    setLineItems([...lineItems.slice(0, i), ...baru, ...lineItems.slice(i + 1)]);
    // Baris baru belum berwarna, jadi pencarian yang sedang aktif bisa menyembunyikannya.
    setSearchQuery('');
    toast.success(tRincian('toastHitungWarna', { n: bagian.length }));
  };

  // Swatch Pantone varian bahan yang dipakai baris (kode TCX → hex), dibaca sekali per kode.
  const kodePantoneBaris = useMemo(() => {
    const kode = new Set<string>();
    for (const l of lineItems) {
      const item = items.find((i) => i.id === l.itemId);
      if (!bahanNonJadi(item)) continue;
      for (const o of opsiVarianWarna(item.variants)) {
        const tcx = tcxDariLabel(o.pantone);
        if (tcx) kode.add(tcx);
      }
    }
    return [...kode].sort().join(',');
  }, [lineItems, items]);

  useEffect(() => {
    if (!kodePantoneBaris || !isOnline()) return;
    const belum = kodePantoneBaris.split(',').filter((k) => !hexPantone[k]);
    if (belum.length === 0) return;
    let batal = false;
    hexPantoneAction(belum)
      .then((peta) => {
        if (!batal) setHexPantone((lama) => ({ ...lama, ...peta }));
      })
      .catch(() => {});
    return () => {
      batal = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hex yang sudah ada hanya dibaca untuk melewatinya
  }, [kodePantoneBaris]);

  const swatchPantone = (pantone: string | null): string | undefined => {
    const tcx = tcxDariLabel(pantone);
    return tcx ? hexPantone[tcx] : undefined;
  };

  const bahanWarnaBaru = warnaBaruUntuk ? items.find((i) => i.id === warnaBaruUntuk.itemId) : undefined;
  const pakaiVarianWarna = (lineId: string, sku: string) =>
    setLineItems((lama) => lama.map((l) => (l.id === lineId ? { ...l, variantSku: sku } : l)));

  // Pratinjau total dengan rumus yang sama dengan server (satu mode PPN per PO).
  const ringkasanTotal = useMemo(() => {
    try {
      return hitungTotalPo(
        lineItems.map((l) => ({ qty: l.qty || 0, price: l.price || 0, ppnIncluded: l.ppnIncluded ?? true })),
        ppnRatePercent ?? null,
        { ppnMode },
      );
    } catch {
      return null;
    }
  }, [lineItems, ppnRatePercent, ppnMode]);

  const barisGanda = useMemo(() => {
    const baris = lineItems
      .map((l, idx) => {
        if (!l.itemId || !(l.qty > 0)) return null;
        const src = items.find((i) => i.id === l.itemId);
        return {
          itemId: l.itemId,
          variantSku: l.variantSku,
          price: l.price || 0,
          baris: idx + 1,
          label: l.variantSku?.trim() || src?.sku || l.itemId,
        };
      })
      .filter((b): b is NonNullable<typeof b> => b != null);
    return temukanBarisGanda(baris);
  }, [lineItems, items]);

  const getItemDisplayName = (item: Item) => (locale === 'en' ? item.nameEn : item.nameId);

  const itemsById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items]
  );

  const itemPickerOptions = useMemo(
    () =>
      items.map((item) => ({
        value: item.id,
        label: `${item.sku} - ${locale === 'en' ? item.nameEn : item.nameId}`,
        keywords: `${item.sku} ${item.nameId} ${item.nameEn}`,
      })),
    [items, locale]
  );

  const visibleLineItems = useMemo(
    () => filterPoLineItems(lineItems, itemsById, searchQuery),
    [lineItems, itemsById, searchQuery]
  );

  const tolakHargaSama = () => {
    const p = barisGanda.hargaSama[0];
    if (!p) return false;
    toast.error(tf("errSkuGandaHargaSama", { a: p.barisA, b: p.barisB, sku: p.label }));
    return true;
  };

  const onFormSubmit = async (data: POFormData) => {
    if (ppnMode == null) {
      toast.error(tf("errPpnModeWajib"));
      return;
    }

    // Validate line items
    const validItems = lineItems.filter(
      (item) => item.itemId && item.qty > 0 && item.price >= 0
    );

    if (validItems.length === 0) {
      toast.error(tToasts('addAtLeastOneValidLineItem'));
      return;
    }

    for (const line of validItems) {
      const cat = items.find((i) => i.id === line.itemId);
      const opts = variantSelectOptions(parseItemVariants(cat?.variants));
      if (opts.length > 0 && !line.variantSku?.trim()) {
        toast.error(tf('errVarian'));
        return;
      }
    }

    if (tolakHargaSama()) return;
    if (barisGanda.hargaBeda.length > 0) {
      toast.warning(tf("warnSkuGandaHargaBeda"));
    }

    // Check ETA date
    if (data.etaDate && new Date(data.etaDate) < new Date()) {
      toast.warning(tToasts('etaDateInPast'));
    }

    const included = ppnIncludedDariMode(ppnMode);
    await onSubmit({
      ...data,
      ppnMode,
      planStageId: planStageIdKirim,
      items: validItems.map((lineItem) => {
        const { id: _omitId, ...item } = lineItem;
        void _omitId;
        return { ...item, ppnIncluded: included };
      }),
    });
  };

  const handleSaveLocally = handleSubmit(async (data) => {
    if (!onSaveLocally) return;
    if (ppnMode == null) {
      toast.error(tf("errPpnModeWajib"));
      return;
    }
    if (tolakHargaSama()) return;

    const included = ppnIncludedDariMode(ppnMode);
    const stamped = data.items.map((line: POItemData) => ({ ...line, ppnIncluded: included }));
    const enrichedItems = stamped.map((line: POItemData) => {
      const source = items.find((i) => i.id === line.itemId);
      return {
        ...line,
        sku: source?.sku,
        itemName: source?.nameId,
        uomCode: source?.uom.code,
      };
    });

    const totalAmount = stamped.reduce(
      (sum: number, line: POItemData) => sum + line.qty * line.price,
      0
    );
    const supplier = suppliers.find((s) => s.id === data.supplierId);

    await onSaveLocally(
      { ...data, ppnMode, items: stamped, planStageId: planStageIdKirim },
      { enrichedItems, totalAmount, supplier },
    );
  });

  const onValidationError = (err: FieldErrors<POFormData>) => {
    const first = Object.values(err)[0];
    const msg = first?.message ?? '';
    const securityKeys = ['userNotFound','pinNotSet','tooManyAttempts','pinIncorrect','enterCurrentPin','currentPinIncorrect','pinFormatError','adminOnlyReset'];
    const display = msg && securityKeys.includes(msg) ? tSecurity(msg) : (msg || tToasts('fixFormData'));
    toast.error(display);
  };

  const handleSubmitForm = handleSubmit(onFormSubmit, onValidationError);

  const etaDate = watch('etaDate');
  const isETAPast = etaDate && new Date(etaDate) < new Date();
  const supplierId = watch('supplierId');
  const termsDays = watch("paymentTermsDays");
  const termsChanged = termsDays !== (initialData?.paymentTermsDays ?? null);
  const termsHelper = termsChanged
    ? `Set on first goods receipt + ${termsDays} days.`
    : `Calculated from the first goods receipt + ${termsDays} days.`;

  useEffect(() => {
    if (!supplierId || !isOnline()) {
      setEtaPreview(null);
      return;
    }
    const handle = setTimeout(() => {
      void (async () => {
        const pcsQty = sumPcsQty(
          lineItems
            .filter((l) => l.itemId && l.qty > 0)
            .map((l) => {
              const item = items.find((i) => i.id === l.itemId);
              return {
                qty: l.qty,
                uomCode: item?.uom.code ?? null,
                itemType: null,
              };
            })
        );
        try {
          const preview = await previewChainDays(
            supplierId,
            pcsQty > 0 ? pcsQty : null
          );
          if (preview.totalDays <= 0 || !preview.suggestedEta) {
            setEtaPreview(null);
            return;
          }
          const supplier = suppliers.find((s) => s.id === supplierId);
          setEtaPreview({
            totalDays: preview.totalDays,
            suggestedEta: new Date(preview.suggestedEta),
            supplierCode: supplier?.code ?? "",
          });
          if (!etaTouched && !watch("etaDate")) {
            setValue("etaDate", new Date(preview.suggestedEta), {
              shouldValidate: true,
            });
          }
        } catch {
          setEtaPreview(null);
        }
      })();
    }, 400);
    return () => clearTimeout(handle);
  }, [supplierId, lineItems, items, suppliers, etaTouched, setValue, watch]);

  return (
    <form onSubmit={handleSubmitForm} className="space-y-6">
      {/* Pemasok dan perkiraan tiba */}
      <Card>
        <CardHeader>
          <CardTitle>{tf('kartuPemasok')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {tahap &&
            (tahapDilepas ? (
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <span>{tTahap('dilepas', { tahap: labelTahap(tahap) })}</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => setTahapDilepas(false)}>
                  <Undo2 className="mr-1 h-4 w-4" />
                  {tTahap('tautkanLagi')}
                </Button>
              </div>
            ) : (
              <div className="inline-flex max-w-full items-center gap-2 rounded-full border bg-secondary py-0.5 pl-3 pr-1 text-sm text-secondary-foreground">
                <Factory className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate">{tTahap('untukTahap', { tahap: labelTahap(tahap) })}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 shrink-0 rounded-full"
                  onClick={() => setTahapDilepas(true)}
                  aria-label={tTahap('lepas')}
                  title={tTahap('lepas')}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="supplierId">{tf('pemasok')} *</Label>
              <SearchableCombobox
                id="supplierId"
                options={urutPemasok(suppliers).map((s) => ({ value: s.id, label: labelPemasok(s) }))}
                value={watch('supplierId')}
                onValueChange={(value) => {
                  /* Re-picking the current supplier must not overwrite terms negotiated on this PO. */
                  const supplierChanged = value !== watch("supplierId");
                  setValue("supplierId", value, { shouldValidate: true });
                  if (supplierChanged) {
                    const picked = suppliers.find((s) => s.id === value);
                    setValue("paymentTermsDays", picked?.paymentTermsDays ?? null, {
                      shouldValidate: true,
                    });
                  }
                }}
                placeholder={tPlaceholders('selectSupplier')}
                searchPlaceholder={tPlaceholders('cariPemasok')}
                aria-invalid={!!errors.supplierId}
                className={errors.supplierId ? 'border-destructive focus-visible:ring-destructive/20' : ''}
              />
              {errors.supplierId && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.supplierId.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="etaDate">{tf('tanggalEta')}</Label>
              <DatePicker
                id="etaDate"
                value={watch('etaDate') ?? null}
                aria-invalid={!!errors.etaDate}
                className={errors.etaDate ? 'border-destructive focus-visible:ring-destructive/20' : ''}
                onChange={(date) => {
                  setEtaTouched(true);
                  setValue('etaDate', date ?? null, { shouldValidate: true });
                }}
              />
              {errors.etaDate && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.etaDate.message}
                </p>
              )}
              {etaPreview?.suggestedEta && (
                <EtaSuggestionHint
                  supplierCode={etaPreview.supplierCode}
                  totalDays={etaPreview.totalDays}
                  suggestedEta={etaPreview.suggestedEta}
                  onUseDate={() => {
                    setEtaTouched(true);
                    setValue("etaDate", etaPreview.suggestedEta, {
                      shouldValidate: true,
                    });
                  }}
                />
              )}
              {isETAPast && (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>
                    {tf('etaLewat')}
                  </AlertDescription>
                </Alert>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="ppnMode">{tf("modePpn")} *</Label>
              <Select
                value={ppnMode ?? undefined}
                onValueChange={(v) => {
                  if (v === "INCLUSIVE" || v === "EXCLUSIVE" || v === "NONE") pilihPpnMode(v);
                }}
              >
                <SelectTrigger id="ppnMode" className="w-full">
                  <SelectValue placeholder={tf("pilihModePpn")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="INCLUSIVE">{tf("modeInclusive")}</SelectItem>
                  <SelectItem value="EXCLUSIVE">{tf("modeExclusive")}</SelectItem>
                  <SelectItem value="NONE">{tf("modeNone")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="paymentTermsDays">Payment terms (days)</Label>
              <Input
                id="paymentTermsDays"
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                step={1}
                placeholder="Blank = enter the due date by hand"
                value={watch("paymentTermsDays") ?? ""}
                aria-invalid={!!errors.paymentTermsDays}
                className={errors.paymentTermsDays ? "border-destructive focus-visible:ring-destructive/20" : ""}
                onChange={(e) =>
                  setValue(
                    "paymentTermsDays",
                    e.target.value === "" ? null : Number(e.target.value),
                    { shouldValidate: true }
                  )
                }
              />
              {errors.paymentTermsDays && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.paymentTermsDays.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="paymentDueDate">{tf('jatuhTempo')}</Label>
              <DatePicker
                id="paymentDueDate"
                disabled={termsDays != null}
                value={
                  termsDays != null
                    ? (termsChanged ? null : (initialData?.paymentDueDate ?? null))
                    : (watch("paymentDueDate") ?? null)
                }
                aria-invalid={!!errors.paymentDueDate}
                className={errors.paymentDueDate ? 'border-destructive focus-visible:ring-destructive/20' : ''}
                onChange={(date) => {
                  setValue('paymentDueDate', date ?? null, { shouldValidate: true });
                }}
              />
              {errors.paymentDueDate && (
                <p className="text-sm text-destructive" role="alert">
                  {errors.paymentDueDate.message}
                </p>
              )}
              {termsDays != null && (
                <p className="text-sm text-muted-foreground">
                  {termsHelper}
                </p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {kebutuhanAktif && (
        <PanelKebutuhanTahap
          kebutuhan={kebutuhanAktif}
          baris={lineItems}
          konsumsi={konsumsiPanel}
          onKonsumsi={(itemId, nilai) => setKonsumsiPanel((lama) => ({ ...lama, [itemId]: nilai }))}
          onTulisQty={tulisQtyBahanKeBaris}
        />
      )}

      {/* Daftar barang */}
      <Card>
        <CardHeader>
          <CardTitle>{tf('kartuBarang')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {errors.items?.message && (
            <p className="text-sm text-destructive" role="alert">
              {errors.items.message}
            </p>
          )}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder={tf('cariBarisPo')}
                aria-label={tf('cariBarisPo')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={searchQuery ? 'pl-9 pr-9' : 'pl-9'}
              />
              {searchQuery ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2"
                  onClick={() => setSearchQuery('')}
                  aria-label={tf('hapusPencarian')}
                  title={tf('hapusPencarian')}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={addLineItem} className="self-start sm:self-auto">
              <Plus className="h-4 w-4 mr-2" />
              {tf('tambahBarang')}
            </Button>
          </div>

          {searchQuery.trim() ? (
            <p className="text-xs text-muted-foreground">
              {tf('menampilkanBaris', { shown: visibleLineItems.length, total: lineItems.length })}
            </p>
          ) : null}

          <AlatMassalPo
            onQtySemua={(n) => isiSemuaBaris('qty', n)}
            onHargaSemua={(n) => isiSemuaBaris('price', n)}
            onBagiRata={kebutuhanAktif ? bagiRataKebutuhan : undefined}
          />

          {visibleLineItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-8 text-center">
              <p className="text-sm text-muted-foreground">{tf('barisTidakDitemukan')}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => setSearchQuery('')}>
                {tf('resetPencarian')}
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleLineItems.map(({ line: lineItem, index }) => {
                const selectedItem = itemsById.get(lineItem.itemId);
                const lineTotal = calculateLineTotal(lineItem.qty, lineItem.price);
                const variantOpts = variantSelectOptions(parseItemVariants(selectedItem?.variants));
                const bahan = bahanNonJadi(selectedItem) ? selectedItem : null;
                const warnaOpts = bahan ? opsiVarianWarna(bahan.variants) : [];
                const roll = jumlahRoll(lineItem.qty, selectedItem?.kgPerRoll, selectedItem?.uom.code);
                const swatchTerpilih = warnaOpts.find((o) => o.sku === lineItem.variantSku)?.pantone ?? null;
                const qtyId = `po-qty-${lineItem.id}`;
                const priceId = `po-price-${lineItem.id}`;
                const notesId = `po-notes-${lineItem.id}`;

                return (
                  <div
                    key={lineItem.id}
                    className="rounded-lg border bg-card p-3 sm:p-4 space-y-3"
                  >
                    {/* Baris atas: nomor, barang, varian, aksi */}
                    <div className="flex flex-col gap-3 md:flex-row md:items-start">
                      <div className="flex items-center justify-between md:hidden">
                        <span className="text-xs font-medium text-muted-foreground">
                          {tf('nomorBaris', { n: index + 1 })}
                        </span>
                        <div className="flex items-center gap-1">
                          {bahan ? (
                            <HitungWarnaPopover
                              namaBahan={getItemDisplayName(bahan)}
                              satuan={bahan.uom.code}
                              qtyAwal={lineItem.qty}
                              onBuat={(bagian) => pecahPerWarna(lineItem.id, bagian)}
                            />
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => removeLineItem(lineItem.id)}
                            aria-label={tf('hapusBaris')}
                            title={tf('hapusBaris')}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>

                      <div className="hidden md:flex md:h-9 md:w-8 md:shrink-0 md:items-center md:justify-center md:mt-5">
                        <span className="text-xs font-medium tabular-nums text-muted-foreground">
                          #{index + 1}
                        </span>
                      </div>

                      <div className="flex-1 min-w-0 space-y-1">
                        <Label className="text-xs text-muted-foreground">{tf('colBarang')}</Label>
                        <SearchableCombobox
                          options={itemPickerOptions}
                          value={lineItem.itemId}
                          onValueChange={(value) => updateLineItem(lineItem.id, 'itemId', value)}
                          placeholder={tPlaceholders('pilihBarang')}
                          searchPlaceholder={tPlaceholders('cariBarang')}
                          aria-label={[`${tf('colBarang')} #${index + 1}`, selectedItem && `${selectedItem.sku} - ${selectedItem.nameId}`].filter(Boolean).join(', ')}
                          triggerClassName="w-full min-w-0"
                          contentClassName="w-[min(32rem,calc(100vw-2rem))]"
                          truncateOptions={false}
                        />
                      </div>

                      <div className="w-full md:w-64 lg:w-72 shrink-0 space-y-1">
                        <Label className="text-xs text-muted-foreground">{tf('colVarian')}</Label>
                        {bahan ? (
                          warnaOpts.length === 0 ? (
                            <div>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-9 w-full"
                                onClick={() => bukaWarnaBaru(lineItem.id, bahan.id)}
                              >
                                <Plus className="mr-1 h-4 w-4" />
                                {tRincian('tambahWarna')}
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              {swatchPantone(swatchTerpilih) ? (
                                <span
                                  className="h-4 w-4 shrink-0 rounded-sm border"
                                  style={{ backgroundColor: swatchPantone(swatchTerpilih) }}
                                  aria-hidden
                                />
                              ) : null}
                              <Select
                                value={lineItem.variantSku?.trim() ? lineItem.variantSku : '__none__'}
                                onValueChange={(v) => {
                                  if (v === '__baru__') {
                                    bukaWarnaBaru(lineItem.id, bahan.id);
                                    return;
                                  }
                                  updateLineItem(lineItem.id, 'variantSku', v === '__none__' ? undefined : v);
                                }}
                              >
                                <SelectTrigger className="w-full">
                                  <SelectValue placeholder={tf('colVarian')} />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="__none__">{tf('pilihVarian')}</SelectItem>
                                  {warnaOpts.map((o) => (
                                    <SelectItem key={o.sku} value={o.sku}>
                                      <span className="flex items-center gap-2">
                                        {swatchPantone(o.pantone) ? (
                                          <span
                                            className="h-3 w-3 shrink-0 rounded-sm border"
                                            style={{ backgroundColor: swatchPantone(o.pantone) }}
                                            aria-hidden
                                          />
                                        ) : null}
                                        {o.label}
                                      </span>
                                    </SelectItem>
                                  ))}
                                  <SelectItem value="__baru__">{tRincian('warnaBaru')}</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          )
                        ) : variantOpts.length === 0 ? (
                          <div className="flex h-9 items-center text-sm text-muted-foreground">—</div>
                        ) : (
                          <Select
                            value={lineItem.variantSku?.trim() ? lineItem.variantSku : '__none__'}
                            onValueChange={(v) =>
                              updateLineItem(
                                lineItem.id,
                                'variantSku',
                                v === '__none__' ? undefined : v
                              )
                            }
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder={tf('colVarian')} />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none__">{tf('pilihVarian')}</SelectItem>
                              {variantOpts.map((o) => (
                                <SelectItem key={o.sku} value={o.sku}>
                                  {o.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </div>

                      <div className="hidden md:flex md:items-center md:justify-end md:gap-1 md:shrink-0 md:mt-5">
                        {bahan ? (
                          <HitungWarnaPopover
                            namaBahan={getItemDisplayName(bahan)}
                            satuan={bahan.uom.code}
                            qtyAwal={lineItem.qty}
                            onBuat={(bagian) => pecahPerWarna(lineItem.id, bagian)}
                          />
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeLineItem(lineItem.id)}
                          aria-label={tf('hapusBaris')}
                          title={tf('hapusBaris')}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>

                    {/* Baris bawah: qty, satuan/roll, harga, total, catatan */}
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-12 items-end md:pl-11">
                      <div className="space-y-1 lg:col-span-2">
                        <Label htmlFor={qtyId} className="text-xs text-muted-foreground">
                          {tf('colQty')}
                        </Label>
                        <Input
                          id={qtyId}
                          type="number"
                          step="0.01"
                          min="0"
                          value={lineItem.qty || ''}
                          onChange={(e) =>
                            updateLineItem(
                              lineItem.id,
                              'qty',
                              parseFloat(e.target.value) || 0
                            )
                          }
                          placeholder="0.00"
                          className="min-w-[5.5rem] tabular-nums"
                        />
                      </div>

                      <div className="space-y-1 lg:col-span-2">
                        <Label className="text-xs text-muted-foreground">
                          {roll == null ? tf('colSatuan') : `${tf('colSatuan')} · ${tRincian('colRoll')}`}
                        </Label>
                        <div className="flex h-9 items-center gap-1.5 rounded-md border border-transparent bg-muted/40 px-2.5 text-sm text-muted-foreground tabular-nums">
                          <span>{selectedItem?.uom.code || '-'}</span>
                          {roll != null ? (
                            <span className="text-xs">
                              · {roll.toLocaleString('id-ID')} {tRincian('colRoll').toLowerCase()}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="space-y-1 lg:col-span-2">
                        <Label htmlFor={priceId} className="text-xs text-muted-foreground">
                          {tf('colHarga')}
                        </Label>
                        <Input
                          id={priceId}
                          type="number"
                          step="0.01"
                          min="0"
                          value={lineItem.price || ''}
                          onChange={(e) =>
                            updateLineItem(
                              lineItem.id,
                              'price',
                              parseFloat(e.target.value) || 0
                            )
                          }
                          placeholder="0.00"
                          className="min-w-[6.5rem] tabular-nums"
                        />
                      </div>

                      <div className="space-y-1 lg:col-span-2">
                        <Label className="text-xs text-muted-foreground block lg:text-right">
                          {tf('colTotal')}
                        </Label>
                        <div className="flex h-9 items-center lg:justify-end font-medium tabular-nums whitespace-nowrap text-sm">
                          Rp {lineTotal.toLocaleString('id-ID')}
                        </div>
                      </div>

                      <div className="col-span-2 space-y-1 sm:col-span-4 lg:col-span-4">
                        <Label htmlFor={notesId} className="text-xs text-muted-foreground">
                          {tf('colCatatan')}
                        </Label>
                        <Input
                          id={notesId}
                          value={lineItem.notes || ''}
                          onChange={(e) =>
                            updateLineItem(lineItem.id, 'notes', e.target.value)
                          }
                          placeholder={tPlaceholders('optional')}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {lineItems.length >= 5 ? (
            <div className="flex justify-start">
              <Button type="button" variant="outline" size="sm" onClick={addLineItem}>
                <Plus className="h-4 w-4 mr-2" />
                {tf('tambahBarang')}
              </Button>
            </div>
          ) : null}

          {barisGanda.hargaSama.length > 0 && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                {tf("errSkuGandaHargaSama", {
                  a: barisGanda.hargaSama[0]!.barisA,
                  b: barisGanda.hargaSama[0]!.barisB,
                  sku: barisGanda.hargaSama[0]!.label,
                })}
              </AlertDescription>
            </Alert>
          )}
          {barisGanda.hargaSama.length === 0 && barisGanda.hargaBeda.length > 0 && (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{tf("warnSkuGandaHargaBeda")}</AlertDescription>
            </Alert>
          )}

          {/* Subtotal, PPN, total */}
          {ringkasanTotal && (
            <div className="flex justify-end">
              <div className="w-full max-w-xs space-y-1 text-sm">
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">{tRingkasan('subtotal')}</span>
                  <span className="tabular-nums">Rp {ringkasanTotal.subtotal.toLocaleString('id-ID')}</span>
                </div>
                {ppnMode === "EXCLUSIVE" && (
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">{tf("dpp")}</span>
                    <span className="tabular-nums">Rp {ringkasanTotal.dasarPpn.toLocaleString("id-ID")}</span>
                  </div>
                )}
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">
                    {ppnMode === "NONE"
                      ? tf("modeNone")
                      : ppnRatePercent === undefined
                        ? tRingkasan('ppnSaatSimpan')
                        : ppnRatePercent === null
                          ? tRingkasan('ppnTidakDihitung')
                          : tRingkasan('ppn', { tarif: ppnRatePercent.toLocaleString('id-ID') })}
                  </span>
                  <span className="tabular-nums">
                    {ppnMode === "NONE" || ppnRatePercent === undefined
                      ? "—"
                      : `Rp ${ringkasanTotal.taxAmount.toLocaleString("id-ID")}`}
                  </span>
                </div>
                <div className="flex justify-between gap-4 pt-1 border-t">
                  <span className="font-medium">
                    {ppnRatePercent === undefined && ppnMode !== "NONE" ? tRingkasan('totalSebelumPpn') : tRingkasan('totalPo')}
                  </span>
                  <span className="text-2xl font-bold tabular-nums">
                    Rp {ringkasanTotal.grandTotal.toLocaleString('id-ID')}
                  </span>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Catatan dan syarat */}
      <Card>
        <CardHeader>
          <CardTitle>{tf('kartuLain')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="notes">{tf('catatan')}</Label>
            <Textarea
              id="notes"
              {...register('notes')}
              placeholder={tPlaceholders('additionalNotes')}
              rows={3}
              aria-invalid={!!errors.notes}
              className={errors.notes ? 'border-destructive focus-visible:ring-destructive/20' : ''}
            />
            {errors.notes && (
              <p className="text-sm text-destructive" role="alert">
                {errors.notes.message}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="terms">{tf('syaratBayar')}</Label>
            <Textarea
              id="terms"
              {...register('terms')}
              placeholder={tPlaceholders("termsAndConditions")}
              rows={3}
              aria-invalid={!!errors.terms}
              className={errors.terms ? 'border-destructive focus-visible:ring-destructive/20' : ''}
            />
            {errors.terms && (
              <p className="text-sm text-destructive" role="alert">
                {errors.terms.message}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <DialogWarnaBaru
        bahan={
          bahanWarnaBaru
            ? { id: bahanWarnaBaru.id, sku: bahanWarnaBaru.sku, nama: getItemDisplayName(bahanWarnaBaru) }
            : null
        }
        open={warnaBaruBuka}
        onOpenChange={setWarnaBaruBuka}
        onDibuat={(varian, variants) => {
          const sasaran = warnaBaruUntuk;
          if (!sasaran) return;
          setItems((lama) => lama.map((i) => (i.id === sasaran.itemId ? { ...i, variants } : i)));
          const tcx = tcxDariLabel(varian.pantone);
          const hex = varian.hex;
          if (tcx && hex) setHexPantone((lama) => ({ ...lama, [tcx]: hex }));
          pakaiVarianWarna(sasaran.lineId, varian.sku);
        }}
        onSudahAda={(sku, variants) => {
          const sasaran = warnaBaruUntuk;
          if (!sasaran) return;
          if (variants) setItems((lama) => lama.map((i) => (i.id === sasaran.itemId ? { ...i, variants } : i)));
          pakaiVarianWarna(sasaran.lineId, sku);
        }}
      />

      {/* Tombol simpan */}
      <div className="flex justify-end gap-2">
        {onSaveLocally ? (
          <TombolSimpanPo
            onSimpan={handleSubmitForm}
            onSimpanDiPerangkat={handleSaveLocally}
            isLoading={isLoading}
          />
        ) : (
          <Button type="submit" disabled={isLoading}>
            {isLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {initialData ? tf('simpanPerubahan') : tf('simpanDraf')}
          </Button>
        )}
      </div>
    </form>
  );
}
