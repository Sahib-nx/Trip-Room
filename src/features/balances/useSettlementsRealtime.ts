import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useQueryClient } from '@tanstack/react-query';

import { tripQueryKeys } from '@/features/trips/tripsApi';
import { supabase } from '@/lib/supabase';
import { settlementQueryKeys } from './settlementsApi';

/**
 * Live sync for settlements and trip ended/reopened status via Supabase Realtime.
 * Refetches on channel reconnect, AppState -> active, and NetInfo reconnect.
 */
export function useSettlementsRealtime(tripId: string | null): void {
  const queryClient = useQueryClient();
  const wasOfflineRef = useRef(false);
  const subscribedOnceRef = useRef(false);

  useEffect(() => {
    if (!supabase || !tripId) return;

    const invalidateAll = () => {
      void queryClient.invalidateQueries({ queryKey: settlementQueryKeys.list(tripId) });
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripDetail(tripId) });
    };

    const channel = supabase
      .channel(`settlements-trip-${tripId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'settlements', filter: `trip_id=eq.${tripId}` },
        invalidateAll
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'trips', filter: `id=eq.${tripId}` },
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
