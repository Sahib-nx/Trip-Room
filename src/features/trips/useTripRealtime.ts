import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useQueryClient } from '@tanstack/react-query';

import { settlementQueryKeys } from '@/features/balances/settlementsApi';
import { expenseQueryKeys } from '@/features/expenses/expensesApi';
import { supabase } from '@/lib/supabase';
import { tripQueryKeys } from './tripsApi';

const COALESCE_MS = 80;

/**
 * Single trip-level Supabase Realtime subscription mounted once in `trip/[tripId]/index.tsx`.
 * Keeping it at the trip screen level avoids unmount/remount channel races when switching
 * between Checklist, Expenses, and Balances tabs, and keeps live updates running on Balances.
 *
 * Also refetches on:
 * - Realtime channel reconnect (`SUBSCRIBED` after first connect)
 * - App returning to foreground (`AppState` -> `active`)
 * - Network reconnect (`NetInfo` offline -> online)
 */
export function useTripRealtime(tripId: string | null): void {
  const queryClient = useQueryClient();
  const wasOfflineRef = useRef<boolean | null>(null);
  const subscribedOnceRef = useRef(false);

  useEffect(() => {
    if (!supabase || !tripId) return;

    let financeTimer: ReturnType<typeof setTimeout> | null = null;
    let tripTimer: ReturnType<typeof setTimeout> | null = null;

    const invalidateFinanceNow = () => {
      void queryClient.invalidateQueries({ queryKey: expenseQueryKeys.expenses(tripId) });
      void queryClient.invalidateQueries({ queryKey: expenseQueryKeys.kitty(tripId) });
      void queryClient.invalidateQueries({ queryKey: settlementQueryKeys.list(tripId) });
    };

    const invalidateTripNow = () => {
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripDetail(tripId) });
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripMembers(tripId) });
    };

    const invalidateAllNow = () => {
      invalidateFinanceNow();
      invalidateTripNow();
    };

    // Coalesce bursts (e.g. expense row + N split rows emitted in one transaction).
    const scheduleFinance = () => {
      if (financeTimer) clearTimeout(financeTimer);
      financeTimer = setTimeout(() => {
        financeTimer = null;
        invalidateFinanceNow();
      }, COALESCE_MS);
    };

    const scheduleTripAndFinance = () => {
      if (tripTimer) clearTimeout(tripTimer);
      tripTimer = setTimeout(() => {
        tripTimer = null;
        invalidateTripNow();
      }, COALESCE_MS);
      scheduleFinance();
    };

    const channel = supabase
      .channel(`trip-live-${tripId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'expenses', filter: `trip_id=eq.${tripId}` },
        scheduleFinance
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'expense_splits', filter: `trip_id=eq.${tripId}` },
        scheduleFinance
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'kitty_contributions', filter: `trip_id=eq.${tripId}` },
        scheduleFinance
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'settlements', filter: `trip_id=eq.${tripId}` },
        scheduleFinance
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'trips', filter: `id=eq.${tripId}` },
        scheduleTripAndFinance
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trip_members', filter: `trip_id=eq.${tripId}` },
        scheduleTripAndFinance
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (subscribedOnceRef.current) {
            invalidateAllNow();
          }
          subscribedOnceRef.current = true;
        }
      });

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        invalidateAllNow();
      }
    });

    const netUnsub = NetInfo.addEventListener((state) => {
      const offline = state.isConnected === false || state.isInternetReachable === false;
      if (wasOfflineRef.current === true && !offline) {
        invalidateAllNow();
      }
      wasOfflineRef.current = offline;
    });

    return () => {
      if (financeTimer) clearTimeout(financeTimer);
      if (tripTimer) clearTimeout(tripTimer);
      appStateSub.remove();
      netUnsub();
      void supabase?.removeChannel(channel);
      subscribedOnceRef.current = false;
      wasOfflineRef.current = null;
    };
  }, [tripId, queryClient]);
}
