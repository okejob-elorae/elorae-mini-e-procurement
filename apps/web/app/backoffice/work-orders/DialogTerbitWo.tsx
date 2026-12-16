"use client";

import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { getFabricShortfallsAction, terbitkanWorkOrder } from "@/app/actions/production";
import type { FabricShortfall } from "@/lib/work-orders/fabric-gate";

/**
 * Konfirmasi terbitkan perintah kerja. Menampilkan daftar kain kurang sebelum klik (#576).
 * Callers: WorkOrdersPageClient, work-orders detail.
 */
export function DialogTerbitWo({
  open,
  onOpenChange,
  woId,
  docNumber,
  onSelesai,
}: {
  open: boolean;
  onOpenChange: (buka: boolean) => void;
  woId: string;
  docNumber: string;
  onSelesai: () => void;
}) {
  const t = useTranslations("workOrders.terbit");
  const tTolak = useTranslations("productionErrors");
  const [sibuk, mulai] = useTransition();
  const [kain, setKain] = useState<FabricShortfall[]>([]);
  const [muatKain, setMuatKain] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setMuatKain(true);
    getFabricShortfallsAction(woId)
      .then((rows) => {
        if (!cancelled) setKain(rows);
      })
      .catch(() => {
        if (!cancelled) setKain([]);
      })
      .finally(() => {
        if (!cancelled) setMuatKain(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, woId]);

  const kirim = () =>
    mulai(async () => {
      try {
        const hasil = await terbitkanWorkOrder(woId);
        if (!hasil.ok) {
          if (hasil.code === "KAIN_BELUM_CUKUP" && hasil.kain?.length) {
            setKain(hasil.kain);
            toast.error(tTolak.has(hasil.code) ? tTolak(hasil.code) : t("gagal"));
          } else {
            toast.error(tTolak.has(hasil.code) ? tTolak(hasil.code) : t("gagal"));
            onOpenChange(false);
          }
        } else {
          toast.success(t("berhasil", { docNumber }));
          onOpenChange(false);
        }
      } catch {
        toast.error(t("gagal"));
        onOpenChange(false);
      }
      onSelesai();
    });

  const blocked = kain.length > 0;

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("judul", { docNumber })}</AlertDialogTitle>
          <AlertDialogDescription>{t("deskripsi")}</AlertDialogDescription>
        </AlertDialogHeader>
        {muatKain && <p className="text-sm text-muted-foreground">{t("memuatKain")}</p>}
        {!muatKain && blocked && (
          <div className="space-y-2 text-sm">
            <p className="font-medium text-destructive">{t("kainKurangJudul")}</p>
            <ul className="list-disc space-y-1 pl-5">
              {kain.map((k) => (
                <li key={`${k.reason}-${k.itemId}-${k.colorId ?? ""}`}>
                  {t(k.reason === "rolls" ? "kainKurangRoll" : "kainKurangStok", {
                    kain: k.colorName ? `${k.itemName} (${k.colorName})` : k.itemName,
                    need: k.need,
                    shortfall: k.shortfall,
                  })}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">{t("aksesorisHint")}</p>
          </div>
        )}
        {!muatKain && !blocked && <p className="text-sm text-muted-foreground">{t("aksesorisHint")}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={sibuk}>{t("jangan")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={sibuk || muatKain || blocked}
            onClick={(e) => {
              e.preventDefault();
              kirim();
            }}
          >
            {sibuk ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {t("ya")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
