import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/features/auth/AuthProvider';
import { settlementQueryKeys } from '@/features/balances/settlementsApi';
import { checklistQueryKeys } from '@/features/checklist/checklistApi';
import { expenseQueryKeys } from '@/features/expenses/expensesApi';
import { supabaseOfflineSyncAdapter } from './offlineApiAdapter';
import { computeQueueCounts } from './offlineQueueLogic';
import {
  clearUserOfflineQueue,
  enqueueOfflineEntry,
  loadUserOfflineQueue,
  removeOfflineEntry,
  saveOfflineIdMapping,
  updateOfflineEntry,
} from './offlineQueueStorage';
import { runOfflineSyncBatch } from './offlineSyncEngine';
import type {
  NewOfflineQueueEntryInput,
  OfflineIdMap,
  OfflineQueueEntry,
  TripQueueCounts,
} from './types';

interface OfflineQueueContextValue {
  isLoaded: boolean;
  isSyncing: boolean;
  entries: OfflineQueueEntry[];
  idMap: OfflineIdMap;
  lastSyncMessage: string | null;
  totalUnsyncedCount: number;
  getTripCounts: (tripId: string) => TripQueueCounts;
  getTripEntries: (tripId: string) => OfflineQueueEntry[];
  enqueue: (input: NewOfflineQueueEntryInput) => Promise<OfflineQueueEntry | null>;
  syncNow: () => Promise<number>;
  resolveConflictKeepMine: (entryId: string) => Promise<void>;
  resolveConflictUseTheirs: (entryId: string) => Promise<void>;
  discardEntry: (entryId: string) => Promise<void>;
  retryFailedEntry: (entryId: string) => Promise<void>;
  clearQueueForSignOut: () => Promise<void>;
}

const OfflineQueueContext = createContext<OfflineQueueContextValue | null>(null);

const EMPTY_COUNTS: TripQueueCounts = {
  pending: 0,
  conflict: 0,
  failed: 0,
  total: 0,
  financeUnsynced: 0,
  checklistUnsynced: 0,
};

export function OfflineQueueProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  // Keying by userId guarantees switching accounts immediately drops the previous user's
  // in-memory queue state (without deleting their persisted SQLite rows) and avoids
  // synchronous setState inside effects.
  return (
    <OfflineQueueScope key={userId ?? 'signed-out'} userId={userId}>
      {children}
    </OfflineQueueScope>
  );
}

function OfflineQueueScope({
  userId,
  children,
}: {
  userId: string | null;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();

  const [isLoaded, setIsLoaded] = useState(!userId);
  const [isSyncing, setIsSyncing] = useState(false);
  const [entries, setEntries] = useState<OfflineQueueEntry[]>([]);
  const [idMap, setIdMap] = useState<OfflineIdMap>({});
  const [lastSyncMessage, setLastSyncMessage] = useState<string | null>(null);

  const activeUserRef = useRef<string | null>(userId);
  const entriesRef = useRef<OfflineQueueEntry[]>([]);
  const idMapRef = useRef<OfflineIdMap>({});
  const syncingRef = useRef(false);
  const wasOfflineRef = useRef<boolean | null>(null);

  useEffect(() => {
    activeUserRef.current = userId;
  }, [userId]);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    idMapRef.current = idMap;
  }, [idMap]);

  const invalidateTrips = useCallback(
    (tripIds: string[]) => {
      for (const tid of tripIds) {
        void queryClient.invalidateQueries({ queryKey: checklistQueryKeys.items(tid) });
        void queryClient.invalidateQueries({ queryKey: expenseQueryKeys.expenses(tid) });
        void queryClient.invalidateQueries({ queryKey: expenseQueryKeys.kitty(tid) });
        void queryClient.invalidateQueries({ queryKey: settlementQueryKeys.list(tid) });
      }
    },
    [queryClient]
  );

  const reloadFromStorage = useCallback(async (uid: string) => {
    const loaded = await loadUserOfflineQueue(uid);
    if (activeUserRef.current !== uid) return;
    setEntries(loaded.entries);
    setIdMap(loaded.idMap);
    entriesRef.current = loaded.entries;
    idMapRef.current = loaded.idMap;
    setIsLoaded(true);
  }, []);

  const syncNow = useCallback(async (): Promise<number> => {
    const uid = activeUserRef.current;
    if (!uid || syncingRef.current) {
      return entriesRef.current.length;
    }

    const net = await NetInfo.fetch();
    const isOffline = net.isConnected === false || net.isInternetReachable === false;
    if (isOffline) {
      setLastSyncMessage('Still offline. Changes are saved safely on this phone.');
      return entriesRef.current.length;
    }

    const currentEntries = entriesRef.current;
    if (!currentEntries.some((e) => e.status === 'pending')) {
      return currentEntries.length;
    }

    syncingRef.current = true;
    setIsSyncing(true);
    setLastSyncMessage(null);

    try {
      const summary = await runOfflineSyncBatch({
        entries: currentEntries,
        idMap: idMapRef.current,
        adapter: supabaseOfflineSyncAdapter,
      });

      if (activeUserRef.current !== uid) {
        return 0;
      }

      for (const m of summary.newMappings) {
        await saveOfflineIdMapping(uid, m.localId, m.serverId);
      }
      for (const id of summary.syncedIds) {
        await removeOfflineEntry(uid, id);
      }
      for (const c of summary.conflictUpdates) {
        await updateOfflineEntry(uid, c.id, {
          status: 'conflict',
          errorCode: c.errorCode,
          errorMessage: c.errorMessage,
          latestServer: c.latestServer,
        });
      }
      for (const f of summary.failedUpdates) {
        await updateOfflineEntry(uid, f.id, {
          status: 'failed',
          errorCode: f.errorCode,
          errorMessage: f.errorMessage,
        });
      }

      await reloadFromStorage(uid);

      if (summary.affectedTripIds.length > 0) {
        invalidateTrips(summary.affectedTripIds);
      }

      if (summary.stoppedForNetwork && summary.networkErrorMessage) {
        setLastSyncMessage(summary.networkErrorMessage);
      } else if (summary.conflictUpdates.length > 0) {
        setLastSyncMessage('Some entries need your review before syncing.');
      } else if (summary.failedUpdates.length > 0) {
        setLastSyncMessage('Some entries could not sync. Tap to review.');
      } else if (summary.syncedIds.length > 0) {
        setLastSyncMessage(null);
      }

      return entriesRef.current.length;
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [reloadFromStorage, invalidateTrips]);

  // Load ONLY the currently authenticated user's queue (strict account isolation).
  useEffect(() => {
    if (!userId) return;

    let cancelled = false;
    void reloadFromStorage(userId).then(() => {
      if (!cancelled && activeUserRef.current === userId) {
        void syncNow();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [userId, reloadFromStorage, syncNow]);

  // Auto-sync on reconnect and foreground resume.
  useEffect(() => {
    if (!userId) return;

    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void syncNow();
      }
    });

    const netUnsub = NetInfo.addEventListener((state) => {
      const offline = state.isConnected === false || state.isInternetReachable === false;
      if (wasOfflineRef.current === true && !offline) {
        void syncNow();
      }
      wasOfflineRef.current = offline;
    });

    return () => {
      appSub.remove();
      netUnsub();
      wasOfflineRef.current = null;
    };
  }, [userId, syncNow]);

  const enqueue = useCallback(
    async (input: NewOfflineQueueEntryInput): Promise<OfflineQueueEntry | null> => {
      const uid = activeUserRef.current;
      if (!uid) return null;
      const entry = await enqueueOfflineEntry(uid, input);
      if (activeUserRef.current !== uid) return null;
      const next = [...entriesRef.current, entry].sort((a, b) => a.seq - b.seq);
      entriesRef.current = next;
      setEntries(next);
      return entry;
    },
    []
  );

  const resolveConflictKeepMine = useCallback(
    async (entryId: string) => {
      const uid = activeUserRef.current;
      if (!uid) return;
      const target = entriesRef.current.find((e) => e.id === entryId);
      if (!target) return;

      const latestVersion =
        target.latestServer && 'version' in target.latestServer
          ? Number(target.latestServer.version)
          : target.expectedVersion;

      await updateOfflineEntry(uid, entryId, {
        status: 'pending',
        errorCode: null,
        errorMessage: null,
        expectedVersion: latestVersion,
      });
      await reloadFromStorage(uid);
      void syncNow();
    },
    [reloadFromStorage, syncNow]
  );

  const resolveConflictUseTheirs = useCallback(
    async (entryId: string) => {
      const uid = activeUserRef.current;
      if (!uid) return;
      const target = entriesRef.current.find((e) => e.id === entryId);
      await removeOfflineEntry(uid, entryId);
      await reloadFromStorage(uid);
      if (target) invalidateTrips([target.tripId]);
      void syncNow();
    },
    [reloadFromStorage, invalidateTrips, syncNow]
  );

  const discardEntry = useCallback(
    async (entryId: string) => {
      const uid = activeUserRef.current;
      if (!uid) return;
      const target = entriesRef.current.find((e) => e.id === entryId);
      await removeOfflineEntry(uid, entryId);
      await reloadFromStorage(uid);
      if (target) invalidateTrips([target.tripId]);
      void syncNow();
    },
    [reloadFromStorage, invalidateTrips, syncNow]
  );

  const retryFailedEntry = useCallback(
    async (entryId: string) => {
      const uid = activeUserRef.current;
      if (!uid) return;
      await updateOfflineEntry(uid, entryId, {
        status: 'pending',
        errorCode: null,
        errorMessage: null,
      });
      await reloadFromStorage(uid);
      void syncNow();
    },
    [reloadFromStorage, syncNow]
  );

  const clearQueueForSignOut = useCallback(async () => {
    const uid = activeUserRef.current;
    if (!uid) return;
    await clearUserOfflineQueue(uid);
    entriesRef.current = [];
    idMapRef.current = {};
    setEntries([]);
    setIdMap({});
    setLastSyncMessage(null);
  }, []);

  const getTripCounts = useCallback(
    (tripId: string) => computeQueueCounts(entries, tripId),
    [entries]
  );

  const getTripEntries = useCallback(
    (tripId: string) => entries.filter((e) => e.tripId === tripId),
    [entries]
  );

  const value = useMemo<OfflineQueueContextValue>(
    () => ({
      isLoaded,
      isSyncing,
      entries,
      idMap,
      lastSyncMessage,
      totalUnsyncedCount: entries.length,
      getTripCounts,
      getTripEntries,
      enqueue,
      syncNow,
      resolveConflictKeepMine,
      resolveConflictUseTheirs,
      discardEntry,
      retryFailedEntry,
      clearQueueForSignOut,
    }),
    [
      isLoaded,
      isSyncing,
      entries,
      idMap,
      lastSyncMessage,
      getTripCounts,
      getTripEntries,
      enqueue,
      syncNow,
      resolveConflictKeepMine,
      resolveConflictUseTheirs,
      discardEntry,
      retryFailedEntry,
      clearQueueForSignOut,
    ]
  );

  return <OfflineQueueContext.Provider value={value}>{children}</OfflineQueueContext.Provider>;
}

export function useOfflineQueue(): OfflineQueueContextValue {
  const ctx = useContext(OfflineQueueContext);
  if (!ctx) {
    return {
      isLoaded: true,
      isSyncing: false,
      entries: [],
      idMap: {},
      lastSyncMessage: null,
      totalUnsyncedCount: 0,
      getTripCounts: () => EMPTY_COUNTS,
      getTripEntries: () => [],
      enqueue: async () => null,
      syncNow: async () => 0,
      resolveConflictKeepMine: async () => {},
      resolveConflictUseTheirs: async () => {},
      discardEntry: async () => {},
      retryFailedEntry: async () => {},
      clearQueueForSignOut: async () => {},
    };
  }
  return ctx;
}
