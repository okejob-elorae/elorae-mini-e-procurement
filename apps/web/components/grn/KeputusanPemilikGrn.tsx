'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { bacaKelebihanGrnDitahanAction, putuskanGRNPemilik } from '@/app/actions/grn';

type Keputusan = 'setuju' | 'setuju_retur' | 'tolak';

/**
 * Setuju / setujui+retur kelebihan / tolak GRN terima-lebih (#597 held + legacy posted-pending).
 */
export function KeputusanPemilikGrn({
  grnId,
  docNumber,
  held,
  kelebihan: kelebihanAwal,
  onSelesai,
}: {
  grnId: string;
  docNumber: string;
  /** Held over-receipt: nothing in stock yet — show three decisions. */
  held?: boolean;
  /** Excess per item for the confirm copy (held path). */
  kelebihan?: Array<{ label: string; qty: number }>;
  onSelesai: () => void | Promise<void>;
}) {
  const t = useTranslations('inventory.grnPemilik');
  const tUmum = useTranslations('common');
  const [dialog, setDialog] = useState<Keputusan | null>(null);
  const [sibuk, setSibuk] = useState(false);
  const [alasan, setAlasan] = useState('');
  const [kelebihanFetch, setKelebihanFetch] = useState<Array<{ label: string; qty: number }> | null>(null);
  const kelebihan = kelebihanAwal && kelebihanAwal.length > 0 ? kelebihanAwal : (kelebihanFetch ?? []);

  useEffect(() => {
    if (!dialog || !held || (kelebihanAwal && kelebihanAwal.length > 0)) return;
    let usang = false;
    void bacaKelebihanGrnDitahanAction(grnId).then((rows) => {
      if (!usang) setKelebihanFetch(rows);
    });
    return () => {
      usang = true;
    };
  }, [dialog, held, grnId, kelebihanAwal]);

  const jalankan = async (keputusan: Keputusan) => {
    setSibuk(true);
    try {
      const hasil = await putuskanGRNPemilik(grnId, keputusan, {
        alasan: keputusan === 'tolak' ? alasan : undefined,
      });
      if (hasil.ok) {
        toast.success(
          keputusan === 'tolak'
            ? t('ditolakToast')
            : keputusan === 'setuju_retur'
              ? t('disetujuiReturToast')
              : t('disetujuiToast'),
        );
      } else {
        toast.error(t(`err.${hasil.code}` as never));
      }
      await onSelesai();
    } catch {
      toast.error(t('err.GAGAL'));
    } finally {
      setSibuk(false);
      setDialog(null);
      setAlasan('');
    }
  };

  const judul =
    dialog === 'tolak'
      ? t('tolakJudul', { doc: docNumber })
      : dialog === 'setuju_retur'
        ? t('setujuReturJudul', { doc: docNumber })
        : t('setujuJudul', { doc: docNumber });

  const isiLebih =
    kelebihan && kelebihan.length > 0
      ? kelebihan.map((k) => `${k.label}: ${k.qty}`).join(', ')
      : null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={sibuk} onClick={() => setDialog('setuju')}>
          {sibuk && dialog === 'setuju' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {held ? t('setujuiSemua') : t('setujui')}
        </Button>
        {held && (
          <Button type="button" size="sm" variant="secondary" disabled={sibuk} onClick={() => setDialog('setuju_retur')}>
            {sibuk && dialog === 'setuju_retur' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('setujuiRetur')}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="text-destructive hover:text-destructive"
          disabled={sibuk}
          onClick={() => setDialog('tolak')}
        >
          {sibuk && dialog === 'tolak' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t('tolak')}
        </Button>
      </div>
      <AlertDialog open={dialog !== null} onOpenChange={(buka) => !buka && !sibuk && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{judul}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  {dialog === 'tolak'
                    ? held
                      ? t('tolakIsiDitahan')
                      : t('tolakIsi')
                    : dialog === 'setuju_retur'
                      ? t('setujuReturIsi')
                      : held
                        ? t('setujuIsiDitahan')
                        : t('setujuIsi')}
                </p>
                {isiLebih && dialog !== 'tolak' && (
                  <p>{t('kelebihanRinci', { detail: isiLebih })}</p>
                )}
                {dialog === 'tolak' && held && (
                  <div className="space-y-1 pt-2 text-foreground">
                    <Label htmlFor="alasan-tolak-grn">{t('alasanLabel')}</Label>
                    <Input
                      id="alasan-tolak-grn"
                      value={alasan}
                      onChange={(e) => setAlasan(e.target.value)}
                      maxLength={191}
                      disabled={sibuk}
                    />
                  </div>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sibuk}>{tUmum('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant={dialog === 'tolak' ? 'destructive' : 'default'}
              disabled={sibuk || (dialog === 'tolak' && held && !alasan.trim())}
              onClick={(e) => {
                e.preventDefault();
                if (dialog) void jalankan(dialog);
              }}
            >
              {sibuk && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {dialog === 'tolak'
                ? t('tolak')
                : dialog === 'setuju_retur'
                  ? t('setujuiRetur')
                  : held
                    ? t('setujuiSemua')
                    : t('setujui')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
