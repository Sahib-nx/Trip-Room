import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/lib/supabase';
import { expenseQueryKeys } from './expensesApi';

/**
 * Live sync for expenses, splits, and kitty contributions via Supabase Realtime.
 * Also refetches on channel reconnect, AppState -> active, and NetInfo reconnect.
 */
export function useExpensesRealtime(tripId: string | null): void {
  const queryClient = useQueryClient();
  const wasOfflineRef = useRef(false);
  const subscribedOnceRef = useRef(false);

  useEffect(() => {
    if (!supabase || !tripId) return;

    const invalidateAll = () => {
      void queryClient.invalidateQueries({ queryKey: expenseQueryKeys.expenses(tripId) });
      void queryClient.invalidateQueries({ queryKey: expenseQueryKeys.kitty(tripId) });
    };

    const channel = supabase
      .channel(`expenses-trip-${tripId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'expenses', filter: `trip_id=eq.${tripId}` },
        invalidateAll
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'expense_splits', filter: `trip_id=eq.${tripId}` },
        invalidateAll
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'kitty_contributions', filter: `trip_id=eq.${tripId}` },
        invalidateAll
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (subscribedOnceRef.current) {
            invalidateAll();
          }
          subscribedOnceRef.current = true;
        }
      });

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') invalidateAll();
    });

    const netUnsub = NetInfo.addEventListener((state) => {
      const offline = state.isConnected === false || state.isInternetReachable === false;
      if (wasOfflineRef.current && !offline) {
        invalidateAll();
      }
      wasOfflineRef.current = offline;
    });

    return () => {
      appStateSub.remove();
      netUnsub();
      void supabase?.removeChannel(channel);
      subscribedOnceRef.current = false;
    };
  }, [tripId, queryClient]);
}
