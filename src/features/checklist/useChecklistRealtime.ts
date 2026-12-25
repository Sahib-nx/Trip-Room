import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/lib/supabase';
import { checklistQueryKeys } from './checklistApi';

/**
 * Live sync for a trip's checklist items using Supabase Realtime Postgres Changes.
 * Also refetches whenever:
 * - the app returns to the foreground (AppState -> active)
 * - the device reconnects to the internet (NetInfo offline -> online)
 * - the Realtime channel reconnects after a drop (SUBSCRIBED after first connect)
 */
export function useChecklistRealtime(tripId: string | null): void {
  const queryClient = useQueryClient();
  const wasOfflineRef = useRef(false);
  const subscribedOnceRef = useRef(false);

  useEffect(() => {
    if (!supabase || !tripId) return;

    const queryKey = checklistQueryKeys.items(tripId);
    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey });
    };

    const channel = supabase
      .channel(`checklist-trip-${tripId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'checklist_items',
          filter: `trip_id=eq.${tripId}`,
        },
        () => {
          invalidate();
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (subscribedOnceRef.current) {
            // Reconnected after a drop — catch up on any missed live events.
            invalidate();
          }
          subscribedOnceRef.current = true;
        }
      });

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        invalidate();
      }
    });

    const netUnsub = NetInfo.addEventListener((state) => {
      const offline = state.isConnected === false || state.isInternetReachable === false;
      if (wasOfflineRef.current && !offline) {
        invalidate();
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
