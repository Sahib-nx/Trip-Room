import { useQuery } from '@tanstack/react-query';

import type { FinanceEntityType } from '@/types/database';
import {
  expenseQueryKeys,
  fetchFinanceHistory,
  fetchTripExpenses,
  fetchTripKittyContributions,
} from './expensesApi';

export function useTripExpenses(tripId: string | null) {
  return useQuery({
    queryKey: tripId ? expenseQueryKeys.expenses(tripId) : ['expenses', 'none'],
    queryFn: ({ signal }) => fetchTripExpenses(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 30 * 1000,
    refetchOnWindowFocus: 'always',
  });
}

export function useTripKittyContributions(tripId: string | null) {
  return useQuery({
    queryKey: tripId ? expenseQueryKeys.kitty(tripId) : ['kitty_contributions', 'none'],
    queryFn: ({ signal }) => fetchTripKittyContributions(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 30 * 1000,
    refetchOnWindowFocus: 'always',
  });
}

export function useFinanceHistory(entityType: FinanceEntityType | null, entityId: string | null) {
  return useQuery({
    queryKey:
      entityType && entityId
        ? expenseQueryKeys.history(entityType, entityId)
        : ['finance_history', 'none'],
    queryFn: ({ signal }) => fetchFinanceHistory(entityType!, entityId!, signal),
    enabled: Boolean(entityType && entityId),
    staleTime: 5 * 1000,
  });
}
