import type {
  PokergosuDetail,
  PokergosuPage,
  PokergosuSummary,
} from '@app/shared/monitoring/contracts/pokergosu';
import { queryOptions } from '@tanstack/react-query';
import { api } from './queries';

export function pokergosuFilters(search: string) {
  const p = new URLSearchParams(search);
  return {
    q: p.get('q') || '',
    ...(p.get('mention') ? { mention: p.get('mention') ?? '' } : {}),
    ...(p.get('target') ? { target: p.get('target') ?? '' } : {}),
    keyword: p.get('keyword') || '',
    day: p.get('day') || '',
    match: p.get('match') || 'all',
    ...(p.get('label') ? { label: p.get('label') ?? '' } : {}),
    ...(p.get('from') ? { from: p.get('from') ?? '' } : {}),
    ...(p.get('through') ? { through: p.get('through') ?? '' } : {}),
  };
}
export const pokergosuQuery = (search: string) => {
  const filters = pokergosuFilters(search);
  return {
    queryKey: ['pokergosu', filters],
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      api<PokergosuPage>(
        `/api/pokergosu?${new URLSearchParams({ ...filters, ...(pageParam ? { cursor: pageParam } : {}) })}`,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: PokergosuPage) => last.nextCursor || undefined,
  };
};
export const pokergosuDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ['pokergosu-post', id],
    queryFn: () => api<PokergosuDetail>(`/api/pokergosu/${encodeURIComponent(id)}`),
  });

export const pokergosuSummaryQuery = () =>
  queryOptions({
    queryKey: ['pokergosu-summary'],
    queryFn: () => api<PokergosuSummary>('/api/pokergosu/summary'),
  });
