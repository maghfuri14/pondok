import React, { useEffect, useMemo, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { Badge } from './shadcn/badge';
import { Button } from './shadcn/button';
import { Input } from './shadcn/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from './shadcn/sheet';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './shadcn/select';

const NILAI_KOSONG = '__semua__';

export interface FilterOption {
  key: string;
  title: string;
  options: string[];
}

export interface DataTableToolbarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  activeFilters: Record<string, string>;
  onClearFilter: (key: string) => void;
  filterOptions: FilterOption[];
  onApplyFilters: (filters: Record<string, string>) => void;
  /** Konten tambahan di dalam Sheet, misalnya date range. */
  additionalFilters?: React.ReactNode;
  /** Dipanggil saat tombol Reset ditekan, untuk mengosongkan additionalFilters. */
  onResetAdditional?: () => void;
}

/**
 * Toolbar tabel reusable: live search + filter drawer yang bisa dipakai
 * di halaman mana pun dengan filterOptions berbeda.
 */
export const DataTableToolbar: React.FC<DataTableToolbarProps> = ({
  searchQuery,
  onSearchChange,
  activeFilters,
  onClearFilter,
  filterOptions,
  onApplyFilters,
  additionalFilters,
  onResetAdditional,
}) => {
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>(activeFilters);

  useEffect(() => {
    if (isFilterOpen) setDraft(activeFilters);
  }, [isFilterOpen, activeFilters]);

  const activeEntries = useMemo(
    () => Object.entries(activeFilters).filter(([, value]) => Boolean(value)),
    [activeFilters]
  );

  const judulFilter = (key: string) =>
    filterOptions.find((option) => option.key === key)?.title || key;

  const terapkan = () => {
    onApplyFilters(draft);
    setIsFilterOpen(false);
  };

  const reset = () => {
    const kosong = Object.fromEntries(filterOptions.map((option) => [option.key, '']));
    setDraft(kosong);
    onApplyFilters(kosong);
    onResetAdditional?.();
    setIsFilterOpen(false);
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Cari data..."
            aria-label="Cari data"
            className="pl-9"
          />
        </div>

        <Sheet open={isFilterOpen} onOpenChange={setIsFilterOpen}>
          <SheetTrigger asChild>
            <Button variant="default" className="sm:w-auto">
              <SlidersHorizontal className="h-4 w-4" /> Filter
              {activeEntries.length > 0 && (
                <span className="ml-1 rounded-full bg-white/20 px-1.5 text-[10px] font-bold">
                  {activeEntries.length}
                </span>
              )}
            </Button>
          </SheetTrigger>

          <SheetContent>
            <SheetHeader>
              <SheetTitle>Filter Data</SheetTitle>
              <SheetDescription>
                Pilih filter lalu klik Terapkan. Filter aktif juga bisa dihapus satu per satu.
              </SheetDescription>
            </SheetHeader>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              {filterOptions.map((option) => (
                <div key={option.key}>
                  <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                    {option.title}
                  </p>
                  <Select
                    value={draft[option.key] || NILAI_KOSONG}
                    onValueChange={(value) =>
                      setDraft((prev) => ({
                        ...prev,
                        [option.key]: value === NILAI_KOSONG ? '' : value,
                      }))
                    }
                  >
                    <SelectTrigger aria-label={`Pilih ${option.title}`}>
                      <SelectValue placeholder={`Semua ${option.title}`} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NILAI_KOSONG}>Semua {option.title}</SelectItem>
                      {option.options.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
              {additionalFilters && <div>{additionalFilters}</div>}
            </div>

            <SheetFooter>
              <Button type="button" variant="outline" onClick={reset}>
                Reset
              </Button>
              <Button type="button" onClick={terapkan}>
                Terapkan
              </Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </div>

      {activeEntries.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          {activeEntries.map(([key, value]) => (
            <Badge key={key} variant="default">
              {judulFilter(key)}: {value}
              <button
                type="button"
                onClick={() => onClearFilter(key)}
                aria-label={`Hapus filter ${judulFilter(key)}`}
                className="ml-0.5 rounded-full p-0.5 hover:bg-emerald-200/60"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
};

export default DataTableToolbar;
