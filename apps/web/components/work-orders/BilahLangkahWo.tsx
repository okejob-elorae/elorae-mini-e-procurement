"use client";

import { cn } from "@/lib/utils";

export type LangkahWo = 1 | 2 | 3;

const URUTAN: LangkahWo[] = [1, 2, 3];

export function BilahLangkahWo({
  langkah,
  judul,
  onPilih,
  boleh,
}: {
  langkah: LangkahWo;
  judul: readonly [string, string, string];
  onPilih: (n: LangkahWo) => void;
  boleh: (n: LangkahWo) => boolean;
}) {
  return (
    <ol className="grid grid-cols-3 gap-2">
      {URUTAN.map((n) => {
        const aktif = n === langkah;
        const bolehKlik = aktif || boleh(n);
        return (
          <li key={n}>
            <button
              type="button"
              disabled={!bolehKlik}
              aria-current={aktif ? "step" : undefined}
              onClick={() => onPilih(n)}
              className={cn(
                "flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm",
                aktif ? "border-primary bg-primary/10" : "bg-card",
                !bolehKlik && "opacity-50",
              )}
            >
              <span
                className={cn(
                  "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium",
                  aktif ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                )}
              >
                {n}
              </span>
              <span className="truncate font-medium">{judul[n - 1]}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
