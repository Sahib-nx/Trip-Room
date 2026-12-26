import { AppState, Platform } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import { focusManager, onlineManager, QueryClient } from '@tanstack/react-query';
import type { Persister } from '@tanstack/react-query-persist-client';

import { shouldRetryRequest } from './errors';
import { sqliteQueryCacheStorage } from './queryCacheStorage';

export const CACHE_VERSION = 'v1';
export const CACHE_BUSTER = `triproom-cache-${CACHE_VERSION}`;
export const QUERY_GC_TIME_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const QUERY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const QUERY_STALE_TIME_MS = 60 * 1000; // 1 minute

/**
 * Generates an account-isolated persisted cache key.
 * Refuses blank IDs so private data can never be stored under a shared key.
 */
export function getUserCacheKey(userId: string): string {
  const trimmed = userId.trim();
  if (!trimmed) {
    throw new Error('Cannot create a persisted query cache key without a user ID.');
  }
  return `triproom:rq:${CACHE_VERSION}:${trimmed}`;
}

export function createUserQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: QUERY_GC_TIME_MS,
        staleTime: QUERY_STALE_TIME_MS,
        networkMode: 'online',
        refetchOnReconnect: true,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) =>
          shouldRetryRequest(failureCount, error, { isIdempotent: true, maxRetries: 1 }),
      },
      mutations: {
        networkMode: 'online',
        // Never auto-retry non-idempotent creates (e.g. adding an expense).
        // Individual idempotent mutations may opt in explicitly with retry rules.
        retry: false,
      },
    },
  });
}

export function createUserPersister(userId: string): Persister {
  return createAsyncStoragePersister({
    storage: sqliteQueryCacheStorage,
    key: getUserCacheKey(userId),
    throttleTime: 1000,
  });
}

/**
 * Clears all in-memory data immediately and deletes the user's persisted cache row.
 * Safe to invoke during offline logout and account switching.
 */
export async function clearUserCache(queryClient: QueryClient, userId: string | null): Promise<void> {
  await queryClient.cancelQueries();
  queryClient.clear();

  if (userId && userId.trim()) {
    await sqliteQueryCacheStorage.removeItem(getUserCacheKey(userId));
  }
}

/**
 * Connects TanStack Query's onlineManager (NetInfo) and focusManager (AppState).
 * Returns a cleanup function suitable for useEffect.
 */
export function setupQueryManagers(): () => void {
  onlineManager.setEventListener((setOnline) => {
    return NetInfo.addEventListener((state) => {
      const online = Boolean(state.isConnected) && state.isInternetReachable !== false;
      setOnline(online);
    });
  });

  if (Platform.OS === 'web') {
    return () => {};
  }

  const subscription = AppState.addEventListener('change', (status) => {
    focusManager.setFocused(status === 'active');
  });

  focusManager.setFocused(AppState.currentState === 'active');

  return () => {
    subscription.remove();
  };
}
