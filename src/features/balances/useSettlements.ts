import { useQuery } from '@tanstack/react-query';

import { fetchTripSettlements, settlementQueryKeys } from './settlementsApi';

export function useTripSettlements(tripId: string | null) {
  return useQuery({
    queryKey: tripId ? settlementQueryKeys.list(tripId) : ['settlements', 'none'],
    queryFn: ({ signal }) => fetchTripSettlements(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 30 * 1000,
    refetchOnWindowFocus: 'always',
  });
}
