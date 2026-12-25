import { useEffect, useMemo, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';

import {
  CACHE_BUSTER,
  createUserPersister,
  createUserQueryClient,
  QUERY_MAX_AGE_MS,
  setupQueryManagers,
} from '@/lib/queryClient';

export interface QueryProviderProps {
  /**
   * Active authenticated user ID from Phase 1 auth.
   * When null/undefined (Phase 0 or signed out), no persisted cache is created
   * so private data is never stored under a shared key.
   */
  userId?: string | null;
  children: ReactNode;
}

/**
 * Account-isolated TanStack Query provider.
 * Uses PersistQueryClientProvider directly (no duplicate PersistGate) so
 * dependent queries wait for async SQLite restoration before fetching.
 *
 * Keying inner provider by user scope guarantees switching accounts mounts a
 * fresh in-memory QueryClient immediately with zero cross-account data leaks.
 */
export function QueryProvider({ userId = null, children }: QueryProviderProps) {
  useEffect(() => {
    return setupQueryManagers();
  }, []);

  const scopeKey = userId && userId.trim() ? userId.trim() : null;

  const queryClient = useMemo(() => {
    void scopeKey;
    return createUserQueryClient();
  }, [scopeKey]);

  const persister = useMemo(() => {
    return scopeKey ? createUserPersister(scopeKey) : null;
  }, [scopeKey]);

  if (!persister) {
    return (
      <QueryClientProvider key="anon" client={queryClient}>
        {children}
      </QueryClientProvider>
    );
  }

  return (
    <PersistQueryClientProvider
      key={scopeKey}
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: QUERY_MAX_AGE_MS,
        buster: CACHE_BUSTER,
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
}
