'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import {
  ArrowLeft,
  Loader2,
  Package,
  Calendar,
  ClipboardList,
  Truck,
  BarChart3,
  Pencil
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { createItemRequestFromWo } from '@/app/actions/item-requests';
import { Progress } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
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
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Printer } from 'lucide-react';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { formatDisplayDate, formatDisplayDateTime } from '@/lib/date-only';
import {
  getWorkOrderById,
  getWorkOrderRollAllocationStatus,
  completeWorkOrder,
  getWorkOrderShortages,
  getMaterialIssueForPrint,
  getMaterialIssuesForPrint,
  updateWOHppAdjustments,
  getAdditionalMaterialsPreview,
  issueAdditionalMaterials,
  postFgReceiptJournalAction,
} from '@/app/actions/production';
import { buildMaterialIssuePrintHtml } from '@/lib/print/material-issue-html';
import { mergeMaterialIssuesForPrint } from '@/lib/print/merge-material-issues-for-print';
import { buildNotaKainHtml } from "./nota-kain-html";
import { logPrint } from '@/app/actions/audit';
import { printHtmlInIframe } from '@/lib/print/print-html-in-iframe';
import { logPrintQuietly } from '@/lib/audit/log-print-quietly';
import { WOStatus } from '@/lib/constants/enums';
import { ChainPositionStrip } from '@/components/lead-time/chain-position-strip';
import { LinkedBillLines } from '@/components/vendor-billing/LinkedBillLines';
import { WorkOrderExportButton } from "./WorkOrderExportButton";
import type { SnapshotStep } from '@/lib/leadtime/calculations';
import { PERMISSIONS, hasPermission } from '@/lib/rbac';
import { TombolBantuan } from '@/components/bantuan/TombolBantuan';
import { newLocalId } from '@/lib/pwa/id-lokal';
import { formatRupiah } from '@/lib/format/rupiah';
import { hariTerlambatWo } from '@/lib/production/terlambat';
import { DialogBatalWo } from '../DialogBatalWo';
import { DialogTerbitWo } from '../DialogTerbitWo';
import { KartuBahanWo } from './KartuBahanWo';
import { KartuTahapWo } from './KartuTahapWo';
import { KartuCustodyWo } from './KartuCustodyWo';
import { DialogRequestItemWo } from './DialogRequestItemWo';
import { LABEL_NOTA_CMT } from '../label-nota-cmt';
import { angkaSetoranWo } from '@/lib/production/setoran-wo';
import { CatatanTanpaDokumen, RingkasSetoran } from '../RingkasSetoran';
import { WoTidakDitemukan } from '../WoTidakDitemukan';

/** Tab yang boleh ada di `?tab=`. */
const TAB_WO = ['issues', 'receipts', 'rolls', 'bills', 'hpp'] as const;


const statusColors: Record<WOStatus, string> = {
  DRAFT: 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200',
  ISSUED: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
  IN_PRODUCTION:
    'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200',
  PARTIAL: 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200',
  COMPLETED: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
  CANCELLED: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200'
};

export default function WorkOrderDetailPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const t = useTranslations('production');
  const tToasts = useTranslations('toasts');
  const tWO = useTranslations('workOrders');
  const tTolak = useTranslations('productionErrors');
  const tD = useTranslations('workOrders.detail');
  const tNota = useTranslations('notaRegister');
  const tTable = useTranslations('tableHeaders');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const issueTypeLabel = (type: string) =>
    type === 'FABRIC' ? tNota('typeFabric') : type === 'ACCESSORIES' ? tNota('typeAccessories') : type;
  const statusLabels: Record<WOStatus, string> = {
    DRAFT: tWO('draft'),
    ISSUED: tWO('issued'),
    IN_PRODUCTION: tWO('inProduction'),
    PARTIAL: tWO('partial'),
    COMPLETED: tWO('completed'),
    CANCELLED: tWO('cancelled'),
  };
  const id = typeof params.id === 'string' ? params.id : '';
  const [wo, setWO] = useState<Awaited<ReturnType<typeof getWorkOrderById>>>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [printIssueId, setPrintIssueId] = useState<string | null>(null);
  const [printData, setPrintData] = useState<Awaited<ReturnType<typeof getMaterialIssueForPrint>>>(null);
  const [selectedIssueIds, setSelectedIssueIds] = useState<string[]>([]);
  const [combinedPrintBusy, setCombinedPrintBusy] = useState(false);
  const [hppAdditionalCost, setHppAdditionalCost] = useState('');
  const [rollAllocationStatus, setRollAllocationStatus] = useState<Awaited<ReturnType<typeof getWorkOrderRollAllocationStatus>> | null>(null);
  const [additionalMaterialsOpen, setAdditionalMaterialsOpen] = useState(false);
  const [additionalQtyInput, setAdditionalQtyInput] = useState('');
  const [additionalPreview, setAdditionalPreview] = useState<Awaited<ReturnType<typeof getAdditionalMaterialsPreview>> | null>(null);
  const [additionalPreviewLoading, setAdditionalPreviewLoading] = useState(false);
  const [additionalSubmitLoading, setAdditionalSubmitLoading] = useState(false);
  // Kunci idempotensi per isian qty tambahan: simpan ulang dengan qty sama tidak mengeluarkan bahan dua kali.
  const [kunciTambahan, setKunciTambahan] = useState(() => newLocalId());
  const canPostJournal = hasPermission(session?.user?.permissions ?? [], "journals:manage");
  const canCreateRequest = hasPermission(session?.user?.permissions ?? [], PERMISSIONS.ITEM_REQUESTS_MANAGE);
  const tIR = useTranslations('itemRequests');
  // undefined while loading, null when the check failed (the server still refuses a short Issue).
  const [shortageInfo, setShortageInfo] = useState<Awaited<ReturnType<typeof getWorkOrderShortages>> | null | undefined>(undefined);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestDialogOpen, setRequestDialogOpen] = useState(false);
  const woStatus = wo?.status;

  const refreshShortages = useCallback(() => {
    getWorkOrderShortages(id)
      .then(setShortageInfo)
      .catch(() => setShortageInfo(null));
  }, [id]);

  // Re-checked when the tab regains focus: a GRN posted elsewhere unlocks Issue without a reload.
  useEffect(() => {
    if (woStatus !== 'DRAFT') return;
    refreshShortages();
    window.addEventListener('focus', refreshShortages);
    return () => window.removeEventListener('focus', refreshShortages);
  }, [woStatus, refreshShortages]);

  const handleConfirmRequest = async (lines: Array<{ itemId: string; qty: number }>) => {
    if (!session?.user?.id) return;
    setRequestBusy(true);
    try {
      const res = await createItemRequestFromWo(id, session.user.id, lines);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(tIR(res.created ? 'woRequestCreated' : 'woRequestUpdated', { docNumber: res.docNumber }));
      setRequestDialogOpen(false);
      setShortageInfo(await getWorkOrderShortages(id));
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : tIR('actionFailed'));
    } finally {
      setRequestBusy(false);
    }
  };
  const [completeOpen, setCompleteOpen] = useState(false);
  const [completeReason, setCompleteReason] = useState('');
  const [completeLoading, setCompleteLoading] = useState(false);
  const bolehKelola = hasPermission(session?.user?.permissions ?? [], PERMISSIONS.WORK_ORDERS_MANAGE);
  const bolehNotaDebet = hasPermission(
    session?.user?.permissions ?? [],
    PERMISSIONS.CMT_MATERIAL_CLAIMS_DECIDE
  );
  const bolehTagihan = hasPermission(session?.user?.permissions ?? [], PERMISSIONS.VENDOR_BILLS_MANAGE);
  const [pemasokTagihan, setPemasokTagihan] = useState<
    Array<{
      supplierId: string;
      name: string;
      code: string;
      stepIds: string[];
      remainingQty: number;
      remainingValue: number;
    }>
  >([]);
  const [dialogTagihan, setDialogTagihan] = useState(false);
  const [postingReceiptId, setPostingReceiptId] = useState<string | null>(null);
  const [dialogBatal, setDialogBatal] = useState(false);
  const [dialogTerbit, setDialogTerbit] = useState(false);
  const [versiBahan, setVersiBahan] = useState(0);
  const tabMentah = searchParams.get('tab') ?? 'issues';
  const tab = (TAB_WO as readonly string[]).includes(tabMentah) ? tabMentah : 'issues';
  const gantiTab = (v: string) => {
    const q = new URLSearchParams(searchParams.toString());
    if (v === 'issues') q.delete('tab');
    else q.set('tab', v);
    const qs = q.toString();
    router.replace(qs ? `?${qs}` : '?', { scroll: false });
  };
  const muatUlang = async () => {
    const updated = await getWorkOrderById(id);
    setWO(updated);
    setVersiBahan((v) => v + 1);
  };

  async function handlePostReceiptJournal(receiptId: string) {
    setPostingReceiptId(receiptId);
    try {
      const res = await postFgReceiptJournalAction(receiptId);
      if (res.ok) {
        toast.success(res.created ? tWO("receiptJournal.postedToast") : tWO("receiptJournal.alreadyPostedToast"));
      } else {
        switch (res.code) {
          case "UNMAPPED_ROLE": toast.error(tWO("receiptJournal.errUNMAPPED_ROLE", { role: res.role ?? "" })); break;
          case "UNBALANCED": toast.error(tWO("receiptJournal.errUNBALANCED")); break;
          case "NON_POSTABLE_ACCOUNT": toast.error(tWO("receiptJournal.errNON_POSTABLE_ACCOUNT")); break;
          case "ERROR": toast.error(tWO("receiptJournal.errUnexpected")); break;
          case "FORBIDDEN": toast.error(tWO("receiptJournal.errFORBIDDEN")); break;
          default: toast.error(tWO("receiptJournal.errBAD_STATE"));
        }
      }
      const updated = await getWorkOrderById(id);
      setWO(updated);
    } catch {
      toast.error(tWO("receiptJournal.errUnexpected"));
    } finally {
      setPostingReceiptId(null);
    }
  }

  useEffect(() => {
    if (!id) return;
    getWorkOrderById(id)
      .then((data) => {
        setWO(data);
        setSelectedIssueIds([]);
        setHppAdditionalCost(
          data?.hppAdditionalCost != null ? String(data.hppAdditionalCost) : ''
        );
      })
      .catch(() => {
        toast.error(tToasts('failedToLoadWorkOrder'));
        router.push('/backoffice/work-orders');
      })
      .finally(() => setIsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- id, router drive fetch
  }, [id, router]);

  useEffect(() => {
    if (!id || !wo) return;
    const rb = (wo as { rollBreakdown?: unknown }).rollBreakdown;
    const hasBreakdown = Array.isArray(rb) && rb.length > 0;
    if (!hasBreakdown) {
      setRollAllocationStatus(null);
      return;
    }
    getWorkOrderRollAllocationStatus(id)
      .then(setRollAllocationStatus)
      .catch(() => setRollAllocationStatus(null));
  }, [id, wo]);

  useEffect(() => {
    if (!id || !bolehTagihan || !wo || wo.status === "CANCELLED") {
      setPemasokTagihan([]);
      return;
    }
    import("@/app/actions/vendor-billing")
      .then(({ getWoBillableSuppliers }) => getWoBillableSuppliers(id))
      .then(setPemasokTagihan)
      .catch(() => setPemasokTagihan([]));
  }, [id, bolehTagihan, wo]);

  const handleComplete = async () => {
    if (!session?.user?.id || !wo || !completeReason.trim()) return;
    setCompleteLoading(true);
    try {
      await completeWorkOrder(String(wo.id), session.user.id, completeReason);
      toast.success(tToasts('workOrderCompleted'));
      setCompleteOpen(false);
      setCompleteReason('');
      const updated = await getWorkOrderById(id);
      setWO(updated);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : tToasts('failedToCompleteWO'));
    } finally {
      setCompleteLoading(false);
    }
  };

  const openPrintNota = (issueId: string) => {
    setPrintIssueId(issueId);
    setPrintData(null);
  };
  const closePrintNota = () => {
    setPrintIssueId(null);
    setPrintData(null);
  };
  useEffect(() => {
    if (!printIssueId) return;
    getMaterialIssueForPrint(printIssueId)
      .then(setPrintData)
      .catch(() => toast.error(tToasts('failedToLoadIssueForPrint')));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- printIssueId drives fetch
  }, [printIssueId]);
  const handlePrintNota = async () => {
    if (!printData || !printIssueId) return;
    await logPrint('MaterialIssue', printIssueId);
    const html = buildMaterialIssuePrintHtml({
      docNumber: printData.docNumber,
      woDocNumber: printData.woDocNumber,
      vendorName: printData.vendorName,
      issuedAt: printData.issuedAt,
      issueType: issueTypeLabel(printData.issueType),
      lines: printData.lines,
      labels: { ...LABEL_NOTA_CMT, title: 'Surat Jalan CMT' },
    });
    printHtmlInIframe(html, 'Print Surat Jalan CMT', { errorMessage: tToasts('failedToLoadIssueForPrint') });
  };

  const toggleIssueSelected = (issueId: string, checked: boolean) => {
    setSelectedIssueIds((prev) =>
      checked ? (prev.includes(issueId) ? prev : [...prev, issueId]) : prev.filter((id) => id !== issueId)
    );
  };

  const handlePrintSelectedSuratJalan = async () => {
    if (selectedIssueIds.length === 0) return;
    setCombinedPrintBusy(true);
    try {
      const rows = await getMaterialIssuesForPrint(selectedIssueIds);
      if (!rows || rows.length === 0) {
        toast.error(tToasts('failedToLoadIssueForPrint'));
        return;
      }
      const merged = mergeMaterialIssuesForPrint(rows, {
        fabric: tNota('typeFabric'),
        accessories: tNota('typeAccessories'),
        mixed: tD('typeFabricAndAccessories'),
      });
      if (!merged) {
        toast.error(tToasts('failedToLoadIssueForPrint'));
        return;
      }
      for (const issueId of selectedIssueIds) {
        await logPrint('MaterialIssue', issueId);
      }
      const html = buildMaterialIssuePrintHtml({
        docNumber: merged.docNumber,
        woDocNumber: merged.woDocNumber,
        vendorName: merged.vendorName,
        issuedAt: merged.issuedAt,
        issueType: merged.issueType,
        lines: merged.lines,
        labels: { ...LABEL_NOTA_CMT, title: 'Surat Jalan CMT' },
      });
      printHtmlInIframe(html, 'Print Surat Jalan CMT', { errorMessage: tToasts('failedToLoadIssueForPrint') });
      setSelectedIssueIds([]);
    } catch {
      toast.error(tToasts('failedToLoadIssueForPrint'));
    } finally {
      setCombinedPrintBusy(false);
    }
  };

  const handleSaveHpp = async () => {
    if (!wo) return;
    try {
      const updated = await updateWOHppAdjustments(String(wo.id), {
        hppAdditionalCost: hppAdditionalCost.trim() ? Number(hppAdditionalCost) : undefined,
      });
      setWO(updated as any);
      toast.success(tD('hppUpdated'));
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : tD('hppUpdateFailed'));
    }
  };

  const loadAdditionalPreview = async () => {
    const qty = parseInt(additionalQtyInput, 10);
    if (!id || !Number.isInteger(qty) || qty <= 0) {
      toast.error(tD('additionalQtyInvalid'));
      return;
    }
    setAdditionalPreviewLoading(true);
    setAdditionalPreview(null);
    try {
      const preview = await getAdditionalMaterialsPreview(id, qty);
      setAdditionalPreview(preview);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : tD('previewFailed'));
    } finally {
      setAdditionalPreviewLoading(false);
    }
  };

  const handleIssueAdditionalMaterials = async () => {
    const qty = parseInt(additionalQtyInput, 10);
    if (!session?.user?.id || !id || !Number.isInteger(qty) || qty <= 0) return;
    const anyStock = additionalPreview?.lines.some((l) => l.qtyOnHand > 0) ?? false;
    if (!anyStock) {
      toast.error(tD('insufficientStock'));
      return;
    }
    setAdditionalSubmitLoading(true);
    try {
      // Penolakan datang sebagai kode (pesan lemparan disamarkan di produksi).
      const hasil = await issueAdditionalMaterials(id, qty, session.user.id, kunciTambahan);
      if (!hasil.ok) {
        toast.error(
          hasil.code === 'STOK_BAHAN_KURANG'
            ? tTolak('STOK_BAHAN_KURANG', { barang: hasil.barang ?? '' })
            : tTolak.has(hasil.code)
              ? tTolak(hasil.code)
              : tWO('issueFailed')
        );
        return;
      }
      setKunciTambahan(newLocalId());
      toast.success(tD('additionalIssued'));
      setAdditionalMaterialsOpen(false);
      setAdditionalQtyInput('');
      setAdditionalPreview(null);
      await muatUlang();
    } catch {
      toast.error(tWO('issueFailed'));
    } finally {
      setAdditionalSubmitLoading(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  // Aksi mengembalikan null untuk id yang tidak ada: tampilkan keadaan "tidak ditemukan", bukan pemutar tanpa akhir.
  if (!wo) return <WoTidakDitemukan />;

  // Satu definisi angka setoran untuk rincian, layar terima, rekonsiliasi dan daftar.
  const setoran = angkaSetoranWo({
    plannedQty: wo.plannedQty,
    actualQty: wo.actualQty,
    receipts: ((wo as { receipts?: unknown }).receipts as Parameters<typeof angkaSetoranWo>[0]['receipts']) ?? [],
  });
  const consumptionPlan = (wo.consumptionPlan as any[]) || [];
  const status = wo.status as WOStatus;
  const adaPenerimaan = ((wo as any).receipts?.length ?? 0) > 0;
  const bolehBatal = (status === 'DRAFT' || status === 'ISSUED' || status === 'IN_PRODUCTION') && !adaPenerimaan;
  const berjalan = status === 'ISSUED' || status === 'IN_PRODUCTION' || status === 'PARTIAL';
  const terlambat = hariTerlambatWo((wo as any).targetDate, status);
  const isAdmin = session?.user?.role === 'ADMIN';
  const rollBreakdown: Array<{ rollRef: string; qty: number; notes?: string }> | null = Array.isArray((wo as any).rollBreakdown)
    ? (wo as any).rollBreakdown
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Button asChild variant="ghost" size="icon">
            <Link href="/backoffice/work-orders" aria-label={tD('backToList')} title={tD('backToList')}>
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div>
            <div className="flex items-center gap-1">
              <h1 className="text-2xl font-bold tracking-tight">
                {String(wo.docNumber ?? '')}
              </h1>
              <TombolBantuan judul={String(wo.docNumber ?? '')} />
            </div>
            <p className="text-muted-foreground">
              {(((wo as { vendors?: Array<{ name: string }> }).vendors?.length
                ? (wo as { vendors: Array<{ name: string }> }).vendors
                : [(wo as { vendor?: { name?: string } | null }).vendor].filter(Boolean)) as Array<{ name?: string }>)
                .map((v) => v?.name)
                .filter(Boolean)
                .join(" · ") || "—"}{" "}
              · {String((wo as { finishedGood?: { nameId?: string | null } | null }).finishedGood?.nameId ?? "—")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className={statusColors[wo.status as WOStatus]}>
            {statusLabels[wo.status as WOStatus]}
          </Badge>
          {wo.status === 'COMPLETED' && (wo as { completedAt?: string | Date | null }).completedAt && (
            <span className="text-sm text-muted-foreground">
              {tWO('completedAt')}:{' '}
              {formatDisplayDateTime((wo as { completedAt: string | Date }).completedAt, locale)}
            </span>
          )}
          {status === 'DRAFT' && bolehKelola && (
            <>
              <Button asChild variant="outline">
                <Link href={`/backoffice/work-orders/${id}/edit`}>
                  <Pencil className="mr-2 h-4 w-4" />
                  {tD('ubah')}
                </Link>
              </Button>
              <Button
                onClick={() => setDialogTerbit(true)}
                disabled={shortageInfo === undefined}
                title={
                  shortageInfo && shortageInfo.shortages.length > 0
                    ? tIR('woIssueDespiteShortage')
                    : undefined
                }
              >
                {tWO('issue')}
              </Button>
            </>
          )}
          {bolehBatal && bolehKelola && (
            <Button variant="destructive" onClick={() => setDialogBatal(true)}>
              {tWO('cancelWO')}
            </Button>
          )}
          {berjalan && (
            <>
              {status !== 'PARTIAL' && (
                <Button asChild variant="outline">
                  <Link href={`/backoffice/work-orders/${id}/issue`}>{tWO('issueMaterials')}</Link>
                </Button>
              )}
              {status === 'IN_PRODUCTION' && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setAdditionalMaterialsOpen(true);
                    setAdditionalQtyInput('');
                    setAdditionalPreview(null);
                  }}
                >
                  {tD('issueAdditional')}
                </Button>
              )}
              <Button asChild variant="outline">
                <Link href={`/backoffice/work-orders/${id}/receive`}>{tWO('terimaBarangJadi')}</Link>
              </Button>
              {status === 'PARTIAL' && bolehKelola && (
                <Button onClick={() => setCompleteOpen(true)}>{tWO('completeWO')}</Button>
              )}
            </>
          )}
          {status !== 'DRAFT' && (
            <Button asChild variant="outline">
              <Link href={`/backoffice/work-orders/${id}/reconciliation`}>
                <BarChart3 className="mr-2 h-4 w-4" />
                {tWO('reconciliation')}
              </Link>
            </Button>
          )}
          {status !== 'CANCELLED' && (
            <WorkOrderExportButton workOrderId={id} />
          )}
        </div>
      </div>
      {status === 'COMPLETED' ? (
        <p className="text-sm text-muted-foreground">{tD('selesaiTanpaAksi')}</p>
      ) : null}

      {shortageInfo &&
        (shortageInfo.shortages.length > 0 || shortageInfo.requestAction === 'update') && (
        <Alert variant={shortageInfo.shortages.length > 0 ? 'destructive' : 'default'}>
          <AlertTitle>
            {tIR(shortageInfo.shortages.length > 0 ? 'woShortageTitle' : 'woStaleRequestTitle')}
          </AlertTitle>
          <AlertDescription>
            {shortageInfo.shortages.length > 0 ? (
              <>
                <p>{tIR(wo.status === 'DRAFT' ? 'woShortageBody' : 'woShortageBodyRunning')}</p>
                <ul className="mt-2 list-disc pl-5">
                  {shortageInfo.shortages.map((s) => (
                    <li key={s.itemId}>
                      {s.itemName}: -{s.shortage.toLocaleString()} {s.uomCode}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{tIR('woStaleRequestBody')}</p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {shortageInfo.request && (
                <Link href={`/backoffice/item-requests/${shortageInfo.request.id}`}>
                  <Button variant="outline" size="sm">
                    {tIR('woViewRequest', { docNumber: shortageInfo.request.docNumber })}
                  </Button>
                </Link>
              )}
              {canCreateRequest && shortageInfo.requestAction && (
                <Button
                  size="sm"
                  onClick={() => setRequestDialogOpen(true)}
                  disabled={
                    requestBusy ||
                    (shortageInfo.requestAction === 'create' &&
                      (shortageInfo.uncovered?.length ?? 0) === 0)
                  }
                >
                  {tIR(shortageInfo.requestAction === 'update' ? 'woUpdateRequest' : 'woCreateRequest')}
                </Button>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}

      {canCreateRequest && shortageInfo?.requestAction ? (
        <DialogRequestItemWo
          open={requestDialogOpen}
          onOpenChange={setRequestDialogOpen}
          mode={shortageInfo.requestAction}
          lines={shortageInfo.uncovered ?? shortageInfo.shortages}
          busy={requestBusy}
          onConfirm={handleConfirmRequest}
        />
      ) : null}

      {Array.isArray((wo as { chainSnapshot?: unknown }).chainSnapshot) &&
        ((wo as { chainSnapshot: unknown[] }).chainSnapshot?.length ?? 0) > 0 &&
        (wo as { issuedAt?: string | Date | null }).issuedAt && (
          <ChainPositionStrip
            docType="WO"
            docId={String(wo.id)}
            snapshot={(wo as { chainSnapshot: SnapshotStep[] }).chainSnapshot}
            clockStart={new Date((wo as { issuedAt: string | Date }).issuedAt)}
            chainTotalDays={(wo as { chainTotalDays?: number | null }).chainTotalDays ?? 0}
            confirmedIndex={
              (wo as { chainConfirmedStepIndex?: number | null }).chainConfirmedStepIndex ?? null
            }
            confirmedAt={
              (wo as { chainConfirmedAt?: string | Date | null }).chainConfirmedAt
                ? new Date((wo as { chainConfirmedAt: string | Date }).chainConfirmedAt)
                : null
            }
            confirmedSource={
              (wo as { chainConfirmedSource?: string | null }).chainConfirmedSource ?? null
            }
            actualLeadDays={(wo as { actualLeadDays?: number | null }).actualLeadDays ?? null}
            status={String(wo.status)}
            canConfirm={hasPermission(
              session?.user?.permissions ?? [],
              PERMISSIONS.WORK_ORDERS_MANAGE
            )}
            onUpdated={() => {
              void getWorkOrderById(String(wo.id)).then(setWO);
            }}
          />
        )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ClipboardList className="h-5 w-5" />
            {tD('progressTitle')}
          </CardTitle>
          <CardDescription>
            <RingkasSetoran angkaWo={setoran} />
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="tabular-nums">{setoran.persen}%</span>
              <span className="tabular-nums">
                {tWO('setoran.masukDariTarget', {
                  masuk: setoran.masukStok.toLocaleString('id-ID'),
                  target: setoran.target.toLocaleString('id-ID'),
                })}
              </span>
            </div>
            <Progress value={setoran.persen} className="h-2" />
          </div>
          <div className="mt-2">
            <CatatanTanpaDokumen angkaWo={setoran} />
          </div>
          {(wo as any).targetDate && (
            <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              <Calendar className="h-4 w-4" />
              {t('progressTarget')}: {formatDisplayDate((wo as any).targetDate, locale)}
              {terlambat != null ? (
                <Badge variant="destructive">{tWO('terlambatHari', { hari: terlambat })}</Badge>
              ) : null}
            </div>
          )}
          {(wo as any).expectedConsumption != null && Number((wo as any).expectedConsumption) > 0 && (
            <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              {tD('expectedConsumption', {
                value: (wo as any).expectedConsumption.toLocaleString('id-ID'),
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Line Items → Summary (always visible above tabs) */}
      <KartuBahanWo
        woId={id}
        bolehKelola={bolehKelola}
        bolehKembali={status !== 'CANCELLED' && status !== 'DRAFT'}
        alasanTidakBoleh={status === 'CANCELLED' ? tD('bahanWoBatal') : tD('bahanWoDraf')}
        versi={versiBahan}
        pemasok={[(wo as any).vendor, ...((wo as any).steps ?? []).map((s: any) => s.supplier)]
          .filter((s, i, arr): s is { id: string; name: string } => !!s && arr.findIndex((x) => x?.id === s.id) === i)
          .map((s) => ({ id: s.id, name: s.name }))}
        onBerubah={() => {
          void getWorkOrderById(id).then(setWO);
        }}
      />

      {Array.isArray((wo as any).steps) && (wo as any).steps.length > 0 && (() => {
        const stepsList = (wo as any).steps as any[];
        const totalBiayaJasa = stepsList.reduce((sum, s) => sum + Number(s.totalCost ?? 0), 0);
        return (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle>{tD("productionSteps")}</CardTitle>
              {bolehTagihan ? (
                pemasokTagihan.length === 1 ? (
                  <Button asChild size="sm" variant="outline">
                    <Link
                      href={`/backoffice/vendor-bills/new?pemasok=${pemasokTagihan[0].supplierId}&wo=${id}`}
                      title={tD("buatTagihanSisa", {
                        qty: pemasokTagihan[0].remainingQty.toLocaleString("id-ID"),
                        nilai: formatRupiah(pemasokTagihan[0].remainingValue),
                      })}
                    >
                      {tD("buatTagihan")}
                      <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                        {tD("buatTagihanSisa", {
                          qty: pemasokTagihan[0].remainingQty.toLocaleString("id-ID"),
                          nilai: formatRupiah(pemasokTagihan[0].remainingValue),
                        })}
                      </span>
                    </Link>
                  </Button>
                ) : pemasokTagihan.length > 1 ? (
                  <Button size="sm" variant="outline" onClick={() => setDialogTagihan(true)}>
                    {tD("buatTagihan")}
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" disabled title={tD("buatTagihanKosong")}>
                    {tD("buatTagihan")}
                  </Button>
                )
              ) : null}
            </CardHeader>
            <CardContent className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tD("colStep")}</TableHead>
                    <TableHead>{tTable("supplier")}</TableHead>
                    <TableHead className="text-right">{tD("colServicePrice")}</TableHead>
                    <TableHead className="text-right">{tWO("qty")}</TableHead>
                    <TableHead className="text-right">{tD("colTotal")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stepsList.map((step: any) => (
                    <TableRow key={step.id}>
                      <TableCell>
                        {step.serviceType?.name || step.stepName || tD("stepN", { n: step.sequence })}
                      </TableCell>
                      <TableCell>{step.supplier?.name || step.supplier?.code || "-"}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatRupiah(Number(step.servicePrice || 0))}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {step.qty != null ? Number(step.qty).toLocaleString("id-ID") : "-"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {step.totalCost != null ? formatRupiah(Number(step.totalCost)) : "-"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <div className="flex justify-end border-t pt-3">
                <div className="flex w-full max-w-sm items-center justify-between gap-6 text-sm font-semibold">
                  <span>{tD("totalBiayaJasa")}</span>
                  <span className="tabular-nums">{stepsList.some((s) => s.totalCost != null) ? formatRupiah(totalBiayaJasa) : "-"}</span>
                </div>
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {Array.isArray((wo as any).steps) && (wo as any).steps.length > 0 && (
        <KartuTahapWo
          woId={id}
          steps={(wo as any).steps}
          canManage={bolehKelola}
          custodyMode={String(wo.custodyMode ?? "LEGACY")}
        />
      )}
      <KartuCustodyWo woId={id} canManage={bolehKelola} canPostClaims={bolehNotaDebet} />

      <Dialog open={dialogTagihan} onOpenChange={setDialogTagihan}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tD("buatTagihanPilih")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            {pemasokTagihan.map((p) => (
              <Button key={p.supplierId} asChild variant="outline" className="w-full justify-start">
                <Link
                  href={`/backoffice/vendor-bills/new?pemasok=${p.supplierId}&wo=${id}`}
                  onClick={() => setDialogTagihan(false)}
                >
                  <span className="flex w-full flex-col items-start gap-0.5 text-left">
                    <span>
                      {p.name} ({p.code})
                    </span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {tD("buatTagihanSisa", {
                        qty: p.remainingQty.toLocaleString("id-ID"),
                        nilai: formatRupiah(p.remainingValue),
                      })}
                    </span>
                  </span>
                </Link>
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Additional sections (tabbed to save space; primary summary stays above) */}
      <Tabs
        value={
          (tab === 'hpp' && !isAdmin) || (tab === 'rolls' && !(rollBreakdown && rollBreakdown.length > 0))
            ? 'issues'
            : tab
        }
        onValueChange={gantiTab}
      >
        <TabsList className="flex flex-wrap h-auto w-full justify-start">
          <TabsTrigger value="issues">{tWO('materialIssues')}</TabsTrigger>
          <TabsTrigger value="receipts">{tWO('penerimaanBarangJadi')}</TabsTrigger>
          {rollBreakdown && rollBreakdown.length > 0 && (
            <TabsTrigger value="rolls">{tWO('allocationPerRoll')}</TabsTrigger>
          )}
          <TabsTrigger value="bills">{tD('tabTagihan')}</TabsTrigger>
          {isAdmin && <TabsTrigger value="hpp">{tD('hppTitle')}</TabsTrigger>}
        </TabsList>
        {rollBreakdown && rollBreakdown.length > 0 && (
          <TabsContent value="rolls">
            <Card>
              <CardHeader>
                <CardTitle>{tWO('allocationPerRoll')}</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tWO('material')}</TableHead>
                      <TableHead>{tD('colRollRef')}</TableHead>
                      <TableHead className="text-right">{tD('colAllocated')}</TableHead>
                      {rollAllocationStatus != null && (
                        <>
                          <TableHead className="text-right">{tTable('initial')}</TableHead>
                          <TableHead className="text-right">{tTable('remaining')}</TableHead>
                          <TableHead className="text-right">{tD('colUsed')}</TableHead>
                        </>
                      )}
                      <TableHead>{tWO('notes')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rollBreakdown.map((r, i) => {
                      const status = rollAllocationStatus?.[i];
                      return (
                        <TableRow key={i}>
                          <TableCell>
                            {status?.colorName ? `${status.colorName} · ` : ''}
                            {status?.itemName ?? '-'}
                          </TableCell>
                          <TableCell>{r.rollRef ?? '-'}</TableCell>
                          <TableCell className="text-right">{Number(r.qty ?? 0).toLocaleString('id-ID')}</TableCell>
                          {rollAllocationStatus != null && (
                            <>
                              <TableCell className="text-right">
                                {status?.initialLength != null ? status.initialLength.toLocaleString('id-ID') : '–'}
                              </TableCell>
                              <TableCell className="text-right">
                                {status?.remainingLength != null ? status.remainingLength.toLocaleString('id-ID') : '–'}
                              </TableCell>
                              <TableCell className="text-right">
                                {status?.used != null ? status.used.toLocaleString('id-ID') : '–'}
                              </TableCell>
                            </>
                          )}
                          <TableCell>{r.notes ?? '-'}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => {
                    const win = window.open('', '_blank', 'width=800,height=600');
                    if (!win) return;
                    logPrintQuietly('WorkOrderRollNota', String(wo.id));
                    // Semua nilai di-escape di pembangunnya — catatan rol diketik bebas.
                    win.document.write(
                      buildNotaKainHtml({
                        docNumber: String(wo.docNumber ?? ""),
                        vendorName: (((wo as { vendors?: Array<{ name: string }> }).vendors?.length
                          ? (wo as { vendors: Array<{ name: string }> }).vendors.map((v) => v.name).join(" · ")
                          : (wo.vendor as { name?: string | null } | null)?.name) ?? undefined),
                        fgName: (wo.finishedGood as { nameId?: string | null } | null)?.nameId,
                        labelKonsumsi: tWO("kebutuhanTotalRencana"),
                        // Rol per bahan (#437): nama bahan ikut di depan ref rolnya.
                        rolls: rollBreakdown.map((r, i) => {
                          const s = rollAllocationStatus?.[i];
                          const bahan = s ? `${s.colorName ? `${s.colorName} · ` : ''}${s.itemName ?? ''}` : '';
                          return bahan ? { ...r, rollRef: `${bahan} — ${r.rollRef ?? ''}` } : r;
                        }),
                        materials: consumptionPlan,
                      }),
                    );
                    win.document.close();
                    win.focus();
                    setTimeout(() => { win.print(); win.close(); }, 250);
                  }}
                >
                  <Printer className="mr-2 h-4 w-4" />
                  {tD('printNotaKain')}
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        )}
        <TabsContent value="bills">
          <LinkedBillLines woId={id} tampilkanKosong />
        </TabsContent>
        <TabsContent value="issues" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
              <div className="space-y-1.5">
                <CardTitle className="flex items-center gap-2">
                  <Truck className="h-5 w-5" />
                  {tWO('materialIssues')}
                </CardTitle>
                <CardDescription>
                  {tD('issuesCount', { count: (wo as any).issues?.length ?? 0 })}
                </CardDescription>
              </div>
              {((wo as any).issues?.length ?? 0) > 0 ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={selectedIssueIds.length === 0 || combinedPrintBusy}
                  onClick={handlePrintSelectedSuratJalan}
                >
                  {combinedPrintBusy ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Printer className="mr-2 h-4 w-4" />
                  )}
                  {tD('printSelectedSuratJalan', { count: selectedIssueIds.length })}
                </Button>
              ) : null}
            </CardHeader>
            <CardContent>
              {!(wo as any).issues?.length ? (
                <p className="text-muted-foreground">{tWO('noIssuesYet')}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          checked={
                            ((wo as any).issues as any[]).length > 0 &&
                            selectedIssueIds.length === ((wo as any).issues as any[]).length
                          }
                          onCheckedChange={(c) => {
                            const all = ((wo as any).issues as any[]).map((iss: any) => String(iss.id));
                            setSelectedIssueIds(c ? all : []);
                          }}
                          aria-label={tD('selectAllIssues')}
                        />
                      </TableHead>
                      <TableHead>{tD('colDoc')}</TableHead>
                      <TableHead>{tWO('type')}</TableHead>
                      <TableHead>{tWO('date')}</TableHead>
                      <TableHead className="text-right">{tWO('totalCost')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {((wo as any).issues as any[]).map((iss: any) => (
                      <TableRow key={iss.id} data-state={selectedIssueIds.includes(iss.id) ? 'selected' : undefined}>
                        <TableCell>
                          <Checkbox
                            checked={selectedIssueIds.includes(iss.id)}
                            onCheckedChange={(c) => toggleIssueSelected(iss.id, !!c)}
                            aria-label={tD('selectIssue', { docNumber: iss.docNumber })}
                          />
                        </TableCell>
                        <TableCell className="font-medium">
                          <button
                            type="button"
                            className="inline-flex items-center gap-1.5 text-left font-medium hover:underline"
                            onClick={() => openPrintNota(iss.id)}
                            aria-label={tD('openIssueDetail', { docNumber: iss.docNumber })}
                            title={tD('openIssueDetail', { docNumber: iss.docNumber })}
                          >
                            <span>{iss.docNumber}</span>
                            <Printer className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                          </button>
                        </TableCell>
                        <TableCell>{issueTypeLabel(iss.issueType)}</TableCell>
                        <TableCell>
                          {formatDisplayDate(iss.issuedAt, locale)}
                        </TableCell>
                        <TableCell className="text-right">
                          {formatRupiah(Number(iss.totalCost))}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="receipts" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Package className="h-5 w-5" />
                {tWO('penerimaanBarangJadi')}
              </CardTitle>
              <CardDescription>
                {tD('receiptsCount', { count: (wo as any).receipts?.length ?? 0 })}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!(wo as any).receipts?.length ? (
                <p className="text-muted-foreground">{tWO('noReceiptsYet')}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tD('colDoc')}</TableHead>
                      <TableHead>{tWO('date')}</TableHead>
                      <TableHead className="text-right">{tWO('received')}</TableHead>
                      <TableHead className="text-right">{tWO('rejected')}</TableHead>
                      <TableHead className="text-right">{tD('colAccepted')}</TableHead>
                      <TableHead className="text-right">{tD('colNilaiHpp')}</TableHead>
                      <TableHead>{tWO("receiptJournal.column")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {((wo as any).receipts as any[]).map((r: any) => (
                      <TableRow key={r.id}>
                        <TableCell className="font-medium">
                          {r.docNumber}
                        </TableCell>
                        <TableCell>
                          {formatDisplayDate(r.receivedAt, locale)}
                        </TableCell>
                        <TableCell className="text-right">
                          {Number(r.qtyReceived).toLocaleString('id-ID')}
                        </TableCell>
                        <TableCell className="text-right">
                          {Number(r.qtyRejected ?? 0).toLocaleString('id-ID')}
                        </TableCell>
                        <TableCell className="text-right">
                          {Number(r.qtyAccepted).toLocaleString('id-ID')}
                        </TableCell>
                        <TableCell className="text-right whitespace-normal">
                          <div className="tabular-nums">
                            {r.totalCostValue != null ? formatRupiah(Number(r.totalCostValue)) : '-'}
                          </div>
                          {r.serviceCost != null || r.additionalCost != null ? (
                            <div className="text-xs text-muted-foreground tabular-nums">
                              {tD('rincianNilaiHpp', {
                                bahan: formatRupiah(Number(r.materialCost ?? 0)),
                                jasa: formatRupiah(Number(r.serviceCost ?? 0)),
                              })}
                              {Number(r.additionalCost ?? 0) > 0
                                ? ` · ${tD('rincianNilaiTambahan', { value: formatRupiah(Number(r.additionalCost)) })}`
                                : ''}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          {r.journalId ? (
                            <div className="flex items-center gap-2">
                              <Badge variant="default">{tWO("receiptJournal.posted")}</Badge>
                              <Button asChild variant="outline" size="sm">
                                <Link href={`/backoffice/finance/journals/${r.journalId}`}>{tWO("receiptJournal.viewJournal")}</Link>
                              </Button>
                            </div>
                          ) : r.hasPostableJournal && canPostJournal ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={postingReceiptId === r.id}
                              onClick={() => handlePostReceiptJournal(r.id)}
                            >
                              {tWO("receiptJournal.postJournal")}
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        {isAdmin && (
          <TabsContent value="hpp" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>{tD('hppTitle')}</CardTitle>
                <CardDescription>
                  {/* Markup WO dihapus (P4a): harga rekomendasi hanya dari pengaturan barang. */}
                  {tD('hppSekarang', {
                    biaya:
                      (wo as any).hppAdditionalCost != null ? formatRupiah(Number((wo as any).hppAdditionalCost)) : '—',
                  })}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="hpp-biaya">{tD('additionalCostLabel')}</Label>
                  <Input
                    id="hpp-biaya"
                    type="number"
                    min={0}
                    step="0.01"
                    value={hppAdditionalCost}
                    onChange={(e) => setHppAdditionalCost(e.target.value)}
                  />
                </div>
                <div className="flex items-end">
                  <Button onClick={handleSaveHpp}>{tD('saveHpp')}</Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>

      <Dialog open={!!printIssueId} onOpenChange={(open) => !open && closePrintNota()}>
        <DialogContent className="max-w-lg no-print">
          <style
            dangerouslySetInnerHTML={{
              __html: `@media print { .no-print { display: none !important; } }`,
            }}
          />
          <DialogHeader>
            <DialogTitle>Surat Jalan CMT</DialogTitle>
          </DialogHeader>
          {printData ? (
            <div className="space-y-4">
              <div className="text-sm space-y-1">
                <p><span className="text-muted-foreground">{tWO('docLabel')}</span> {printData.docNumber}</p>
                <p><span className="text-muted-foreground">{tWO('woLabel')}</span> {printData.woDocNumber}</p>
                <p><span className="text-muted-foreground">{tWO('vendorLabel')}</span> {printData.vendorName}</p>
                <p><span className="text-muted-foreground">{tWO('dateLabel')}</span> {formatDisplayDate(printData.issuedAt, locale)}</p>
                <p><span className="text-muted-foreground">{tWO('typeLabel')}</span> {issueTypeLabel(printData.issueType)}</p>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tWO('item')}</TableHead>
                    <TableHead className="text-right">{tWO('qty')}</TableHead>
                    <TableHead>{tNota('colUom')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {printData.lines.map((line, i) => (
                    <TableRow key={i}>
                      <TableCell>{line.itemName}</TableCell>
                      <TableCell className="text-right">{Number(line.qty ?? 0).toLocaleString('id-ID')}</TableCell>
                      <TableCell>{line.uomCode}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <div className="flex gap-2 no-print">
                <Button variant="outline" onClick={closePrintNota}>{tWO('close')}</Button>
                <Button onClick={handlePrintNota}><Printer className="mr-2 h-4 w-4" />{tWO('print')}</Button>
              </div>
            </div>
          ) : (
            <p className="text-muted-foreground">{tCommon('loading')}</p>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={completeOpen} onOpenChange={(open) => !open && !completeLoading && setCompleteOpen(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{tWO('completeWOTitle')}</DialogTitle>
            <CardDescription>
              {tWO('completeWODescription', {
                actual: Number(wo.actualQty ?? 0).toLocaleString(),
                planned: Number(wo.plannedQty ?? 0).toLocaleString(),
              })}
            </CardDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="complete-reason">{tWO('completeWOReason')}</Label>
            <Textarea
              id="complete-reason"
              value={completeReason}
              onChange={(e) => setCompleteReason(e.target.value)}
              maxLength={500}
              rows={3}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCompleteOpen(false)} disabled={completeLoading}>
              {tWO('completeWOBack')}
            </Button>
            <Button onClick={handleComplete} disabled={completeLoading || !completeReason.trim()}>
              {completeLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {tWO('completeWO')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <DialogBatalWo
        open={dialogBatal}
        onOpenChange={setDialogBatal}
        woId={id}
        docNumber={String(wo.docNumber ?? '')}
        diRincian
        onSelesai={() => void muatUlang()}
      />
      <DialogTerbitWo
        open={dialogTerbit}
        onOpenChange={setDialogTerbit}
        woId={id}
        docNumber={String(wo.docNumber ?? '')}
        onSelesai={() => void muatUlang()}
      />

      <Dialog open={additionalMaterialsOpen} onOpenChange={(open) => !open && setAdditionalMaterialsOpen(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{tD('issueAdditional')}</DialogTitle>
            <CardDescription>{tD('additionalDesc')}</CardDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>{tD('additionalQtyLabel')}</Label>
              <div className="flex gap-2">
                <Input
                  type="number"
                  min={1}
                  value={additionalQtyInput}
                  onChange={(e) => {
                    setAdditionalQtyInput(e.target.value);
                    // Qty lain = permintaan lain: kunci baru.
                    setKunciTambahan(newLocalId());
                  }}
                  placeholder={tD('additionalQtyPlaceholder')}
                />
                <Button
                  variant="outline"
                  onClick={loadAdditionalPreview}
                  disabled={additionalPreviewLoading || !additionalQtyInput.trim()}
                >
                  {additionalPreviewLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : tD('preview')}
                </Button>
              </div>
            </div>
            {additionalPreview && (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tWO('item')}</TableHead>
                      <TableHead className="text-right">{tD('colQtyNeeded')}</TableHead>
                      <TableHead className="text-right">{tD('colOnHand')}</TableHead>
                      <TableHead>{tWO('status')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {additionalPreview.lines.map((line, i) => (
                      <TableRow key={i}>
                        <TableCell>{line.itemName}</TableCell>
                        <TableCell className="text-right">{line.qtyNeeded.toLocaleString('id-ID')}</TableCell>
                        <TableCell className="text-right">{line.qtyOnHand.toLocaleString('id-ID')}</TableCell>
                        <TableCell>
                          <span className={line.sufficient ? 'text-green-600' : 'text-red-600'}>
                            {line.sufficient ? tD('ok') : tD('short')}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setAdditionalMaterialsOpen(false)}>
                    {tD('cancel')}
                  </Button>
                  <Button
                    onClick={handleIssueAdditionalMaterials}
                    disabled={
                      additionalSubmitLoading || !additionalPreview.lines.some((l) => l.qtyOnHand > 0)
                    }
                  >
                    {additionalSubmitLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    {tD('issueAccessories')}
                  </Button>
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
