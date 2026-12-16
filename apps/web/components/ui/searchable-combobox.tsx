"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export type SearchableComboboxOption = {
  value: string;
  label: string;
  /** Optional extra searchable text matched alongside `label` (e.g. secondary locale name). */
  keywords?: string;
  disabled?: boolean;
};

export interface SearchableComboboxProps {
  options: SearchableComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-invalid"?: boolean;
  /** Nama untuk pembaca layar bila tidak ada `<Label htmlFor>`. */
  "aria-label"?: string;
  /** Trigger width class (e.g. w-full, min-w-[200px]) */
  triggerClassName?: string;
  /** Popover width class; defaults to matching the trigger. */
  contentClassName?: string;
  /** When false, option labels wrap instead of truncating. Default true. */
  truncateOptions?: boolean;
  /** When set, typing a name with no exact match shows an add row. */
  onCreate?: (query: string) => void | Promise<void>;
  createLabel?: (query: string) => string;
}

const MAX_VISIBLE = 100;

/** Every word of the query must appear in the label or the extra keywords. */
export function cocokOpsi(query: string, label: string, keywords?: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = keywords ? `${label} ${keywords}`.toLowerCase() : label.toLowerCase();
  return q.split(/\s+/).every((token) => haystack.includes(token));
}

export function SearchableCombobox({
  options,
  value,
  onValueChange,
  placeholder: placeholderProp,
  searchPlaceholder: searchPlaceholderProp,
  emptyMessage: emptyMessageProp,
  disabled = false,
  className,
  id,
  "aria-invalid": ariaInvalid,
  "aria-label": ariaLabel,
  triggerClassName,
  contentClassName,
  truncateOptions = true,
  onCreate,
  createLabel,
}: SearchableComboboxProps) {
  // Bawaan lewat i18n: formulir yang tidak mengisinya dulu tampil berbahasa Inggris (Search…).
  const t = useTranslations("common");
  const placeholder = placeholderProp ?? t("pilihElipsis");
  const searchPlaceholder = searchPlaceholderProp ?? t("cariElipsis");
  const emptyMessage = emptyMessageProp ?? t("tidakAdaHasil");
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [creating, setCreating] = React.useState(false);

  const selectedOption = options.find((opt) => opt.value === value);
  const displayLabel = selectedOption ? selectedOption.label : placeholder;

  const filtered = React.useMemo(
    () => options.filter((opt) => cocokOpsi(query, opt.label, opt.keywords)),
    [options, query],
  );

  const visible = filtered.slice(0, MAX_VISIBLE);
  const truncated = filtered.length > MAX_VISIBLE;
  const createQuery = query.trim();
  const canCreate =
    !!onCreate &&
    createQuery.length > 0 &&
    !creating &&
    !options.some((opt) => opt.label.toLowerCase() === createQuery.toLowerCase());

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabel}
          title={selectedOption ? selectedOption.label : undefined}
          disabled={disabled}
          className={cn(
            "border-input data-[placeholder]:text-muted-foreground flex h-9 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm font-normal shadow-xs transition-[color,box-shadow] outline-none hover:bg-transparent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20",
            !selectedOption && "text-muted-foreground",
            triggerClassName,
            className
          )}
        >
          <span className="truncate">{displayLabel}</span>
          <ChevronDownIcon className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className={cn(
          "min-w-[8rem] p-0",
          contentClassName ?? "w-[var(--radix-popover-trigger-width)]",
        )}
        align="start"
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={searchPlaceholder}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            {visible.length === 0 && !canCreate ? (
              <CommandEmpty>{emptyMessage}</CommandEmpty>
            ) : null}
            <CommandGroup>
              {visible.map((opt) => (
                <CommandItem
                  key={opt.value}
                  value={opt.label}
                  disabled={opt.disabled}
                  onSelect={() => {
                    if (opt.disabled) return;
                    onValueChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <CheckIcon
                    className={cn(
                      "mr-2 h-4 w-4 shrink-0",
                      value === opt.value ? "opacity-100" : "opacity-0"
                    )}
                  />
                  <span
                    className={cn(
                      truncateOptions ? "truncate" : "whitespace-normal break-words",
                      opt.disabled && "text-muted-foreground",
                    )}
                  >
                    {opt.label}
                  </span>
                </CommandItem>
              ))}
              {canCreate && (
                <CommandItem
                  value={`__create__${createQuery}`}
                  onSelect={() => {
                    if (!onCreate || creating) return;
                    setCreating(true);
                    void Promise.resolve(onCreate(createQuery))
                      .then(() => {
                        setOpen(false);
                        setQuery("");
                      })
                      .finally(() => setCreating(false));
                  }}
                >
                  <PlusIcon className="mr-2 h-4 w-4 shrink-0" />
                  <span className="truncate">
                    {createLabel?.(createQuery) ?? t("tambahKutipan", { name: createQuery })}
                  </span>
                </CommandItem>
              )}
            </CommandGroup>
            {truncated && (
              <div className="border-t px-3 py-2 text-xs text-muted-foreground">
                Showing {MAX_VISIBLE} of {filtered.length} — refine search
              </div>
            )}
            {onCreate && !canCreate && !creating && (
              <div className="border-t px-3 py-2 text-xs text-muted-foreground">
                {t("ketikUntukTambah")}
              </div>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Alias for SearchableCombobox (with search). Kept for backwards compatibility. */
export const SearchableComboboxWithSearch = SearchableCombobox;
