import type { Metadata } from '@app/shared/monitoring/contracts/api';
import { CalendarDays, RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, FilterBar, Select, TextField } from '../design-system';
export function Filters({
  metadata,
  children,
  leading,
  showTarget = true,
  maxDay,
}: {
  metadata?: Metadata;
  children?: ReactNode;
  /** Shown before the date, for the control a page's readers reach for first. */
  leading?: ReactNode;
  showTarget?: boolean;
  /** Latest day the picker offers, as YYYY-MM-DD. */
  maxDay?: string;
}) {
  const [search, setSearch] = useSearchParams();
  function update(key: string, value: string) {
    const next = new URLSearchParams(search);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearch(next, { replace: true });
  }
  return (
    <FilterBar>
      {leading}
      <TextField.Root
        className="filter-day"
        type="date"
        aria-label="조회 날짜"
        value={search.get('day') || ''}
        max={maxDay}
        onChange={(e) => update('day', e.target.value)}
      >
        <TextField.Slot>
          <CalendarDays size={14} />
          날짜
        </TextField.Slot>
      </TextField.Root>
      {showTarget && (
        <Select.Root
          value={search.get('target') || 'all'}
          onValueChange={(v) => update('target', v === 'all' ? '' : v)}
        >
          <Select.Trigger aria-label="분석 대상">
            {search.get('target') || '모든 대상'}
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="all">모든 대상</Select.Item>
            {metadata?.targets.map((t) => (
              <Select.Item value={t.name} key={t.name}>
                {t.name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      )}
      {children}
      {(search.get('day') ||
        search.get('target') ||
        (children &&
          (search.get('status') ||
            search.get('label') ||
            search.get('q') ||
            search.get('from') ||
            search.get('through')))) && (
        <Button variant="ghost" color="gray" onClick={() => setSearch({}, { replace: true })}>
          <RotateCcw size={13} />
          초기화
        </Button>
      )}
    </FilterBar>
  );
}
