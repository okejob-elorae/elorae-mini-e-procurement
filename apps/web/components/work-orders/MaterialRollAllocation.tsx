'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchableCombobox } from '@/components/ui/searchable-combobox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getAvailableFabricRolls, suggestFabricRollAllocation } from '@/app/actions/production';
import { bolehIsiRollOtomatis, type IsiRollOtomatis, type RollEntry } from '@/lib/production/roll-allocation';

type AvailableRoll = { rollId: string; rollCode: string; rollRef: string; remainingLength: number };
export type RollLine = { itemId: string; itemName: string; uomCode?: string; qty: number };
export type MaterialRollEntry = RollEntry & { itemId: string };

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const JEDA_ISI_OTOMATIS_MS = 500;

/**
 * Roll picking on the issue form: one section per material that has rolls on hand (#437). Each is
 * filled with the best-fit rolls for its quantity as soon as the quantity settles, and refilled
 * when it changes, until a person changes the picks (#576). Materials without rolls are not shown.
 */
export function MaterialRollAllocation({
  lines,
  value,
  onChange,
  onRollsLoaded,
  description,
}: {
  lines: RollLine[];
  value: MaterialRollEntry[];
  onChange: (next: MaterialRollEntry[]) => void;
  /** Reports which of the materials have open rolls, each time they are read. */
  onRollsLoaded?: (itemIds: string[]) => void;
  description: string;
}) {
  const [rollsByItem, setRollsByItem] = useState<Record<string, AvailableRoll[]>>({});
  const [suggesting, setSuggesting] = useState<string | null>(null);
  const terakhirOtomatis = useRef(new Map<string, IsiRollOtomatis>());
  const terkini = useRef({ value, onChange, onRollsLoaded });
  const itemKey = [...new Set(lines.map((l) => l.itemId))].sort().join(',');
  const qtyKey = JSON.stringify(lines.map((l) => [l.itemId, l.qty]));

  useEffect(() => {
    terkini.current = { value, onChange, onRollsLoaded };
  });

  useEffect(() => {
    let cancelled = false;
    const ids = itemKey ? itemKey.split(',') : [];
    Promise.all(
      ids.map((id) =>
        getAvailableFabricRolls(id)
          .then((rows) => [id, rows] as const)
          .catch(() => [id, [] as AvailableRoll[]] as const)
      )
    ).then((pairs) => {
      if (cancelled) return;
      setRollsByItem(Object.fromEntries(pairs));
      terkini.current.onRollsLoaded?.(pairs.filter(([, rows]) => rows.length > 0).map(([id]) => id));
    });
    return () => {
      cancelled = true;
    };
  }, [itemKey]);

  useEffect(() => {
    let cancelled = false;
    const boleh = (itemId: string, qty: number) =>
      bolehIsiRollOtomatis(
        terkini.current.value.filter((e) => e.itemId === itemId).map((e) => e.rollRef),
        terakhirOtomatis.current.get(itemId),
        qty,
      );
    const handle = setTimeout(async () => {
      for (const [itemId, qty] of JSON.parse(qtyKey) as Array<[string, number]>) {
        if ((rollsByItem[itemId]?.length ?? 0) === 0 || !boleh(itemId, qty)) continue;
        const saran = await suggestFabricRollAllocation(itemId, qty).catch(() => null);
        if (cancelled) return;
        // Picks may have changed by hand while the suggestion was on its way.
        if (!saran || !boleh(itemId, qty)) continue;
        const rows = saran.selected.map((r) => ({ itemId, rollRef: r.rollCode ?? r.rollRef, qty: r.qty }));
        terakhirOtomatis.current.set(itemId, { qty, refs: rows.map((r) => r.rollRef) });
        const next = [...terkini.current.value.filter((e) => e.itemId !== itemId), ...rows];
        terkini.current.value = next;
        terkini.current.onChange(next);
      }
    }, JEDA_ISI_OTOMATIS_MS);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [qtyKey, rollsByItem]);

  const shown = lines.filter(
    (l) => (rollsByItem[l.itemId]?.length ?? 0) > 0 || value.some((e) => e.itemId === l.itemId)
  );
  if (shown.length === 0) return null;

  /** Best-fit rolls for one material on request, replacing its picks. */
  const runSuggest = async (line: RollLine) => {
    setSuggesting(line.itemId);
    try {
      const suggestion = await suggestFabricRollAllocation(line.itemId, line.qty);
      if (suggestion.selected.length === 0) {
        toast.error(`No available rolls for ${line.itemName}`);
        return;
      }
      if (suggestion.unallocated > 0) {
        toast.error(`${line.itemName}: insufficient roll stock, unallocated ${suggestion.unallocated.toFixed(2)}`);
      }
      const rows = suggestion.selected.map((r) => ({ itemId: line.itemId, rollRef: r.rollCode ?? r.rollRef, qty: r.qty }));
      onChange([...value.filter((e) => e.itemId !== line.itemId), ...rows]);
      toast.success('Best-fit roll suggestion applied');
    } catch {
      toast.error('Failed to suggest roll allocation');
    } finally {
      setSuggesting(null);
    }
  };

  const renderLine = (line: RollLine) => {
    const mine = value.filter((e) => e.itemId === line.itemId);
    const sum = mine.reduce((s, e) => s + e.qty, 0);
    const available = (rollsByItem[line.itemId] ?? []).filter(
      (r) => !mine.some((b) => b.rollRef === r.rollCode || b.rollRef === r.rollRef)
    );
    const uom = line.uomCode ? ` ${line.uomCode}` : '';
    return (
      <div key={line.itemId} className="space-y-2 rounded-md border p-3">
        <p className="text-sm font-medium">
          {line.itemName}
          <span className="font-normal text-muted-foreground"> — butuh {fmt(line.qty)}{uom}</span>
        </p>
        {mine.length > 0 && (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Roll / Ref</TableHead>
                  <TableHead className="text-right">Qty (whole roll)</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {mine.map((row) => (
                  <TableRow key={row.rollRef}>
                    <TableCell className="font-medium">{row.rollRef}</TableCell>
                    <TableCell className="text-right">{fmt(Number(row.qty))}</TableCell>
                    <TableCell>
                      <Input
                        value={row.notes ?? ''}
                        onChange={(e) =>
                          onChange(value.map((v) => (v === row ? { ...v, notes: e.target.value } : v)))
                        }
                        placeholder="Optional"
                        className="h-8"
                      />
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => onChange(value.filter((v) => v !== row))}
                      >
                        ×
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <SearchableCombobox
            options={available.map((r) => ({
              value: r.rollId,
              label: `${r.rollCode} — ${r.remainingLength.toLocaleString()} remaining`,
            }))}
            value=""
            onValueChange={(rollId) => {
              const roll = available.find((r) => r.rollId === rollId);
              if (roll) {
                onChange([
                  ...value,
                  {
                    itemId: line.itemId,
                    rollRef: roll.rollCode || roll.rollRef,
                    qty: roll.remainingLength,
                    notes: '',
                  },
                ]);
              }
            }}
            placeholder="Add roll..."
            emptyMessage="No more rolls"
            triggerClassName="w-[280px] max-w-full"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => runSuggest(line)}
            disabled={line.qty <= 0 || suggesting != null}
          >
            {suggesting === line.itemId ? 'Suggesting...' : 'Suggest best-fit'}
          </Button>
        </div>
        {mine.length > 0 && (
          <p className={sum + 1e-6 < line.qty ? 'text-sm text-destructive' : 'text-sm'}>
            Total allocated: {fmt(sum)}{uom}.
            {sum + 1e-6 >= line.qty ? ` +${fmt(sum - line.qty)} over` : ` ${fmt(sum - line.qty)} short`}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4 border-t pt-4">
      <div>
        <Label>Alokasi per roll</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="space-y-3">{shown.map(renderLine)}</div>
    </div>
  );
}
