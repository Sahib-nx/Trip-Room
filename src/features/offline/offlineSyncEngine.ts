import { normalizeError } from '@/lib/errors';
import {
  isLocalEntityId,
  queueEntityKey,
  resolveEntityId,
} from './offlineQueueLogic';
import type {
  ChecklistCreatePayload,
  ChecklistUpdatePayload,
  ExpenseWritePayload,
  KittyWritePayload,
  OfflineIdMap,
  OfflineLatestSnapshot,
  OfflineQueueEntry,
} from './types';

export type SyncStepResult =
  | { kind: 'synced'; serverId?: string }
  | {
      kind: 'conflict';
      errorCode: string;
      errorMessage: string;
      latestServer: OfflineLatestSnapshot;
    }
  | { kind: 'failed'; errorCode: string; errorMessage: string }
  | { kind: 'retry_later'; errorMessage: string };

export interface SyncAdapter {
  execute(entry: OfflineQueueEntry, resolvedEntityId: string): Promise<SyncStepResult>;
}

export interface SyncRunSummary {
  syncedIds: string[];
  conflictUpdates: {
    id: string;
    errorCode: string;
    errorMessage: string;
    latestServer: OfflineLatestSnapshot;
  }[];
  failedUpdates: {
    id: string;
    errorCode: string;
    errorMessage: string;
  }[];
  newMappings: { localId: string; serverId: string }[];
  affectedTripIds: string[];
  stoppedForNetwork: boolean;
  networkErrorMessage: string | null;
}

/**
 * Pure FIFO offline queue processor.
 * - Replays pending entries sequentially in `seq` order.
 * - Resolves `local:<client_request_id>` -> `serverId` so add -> edit/claim/delete/restore
 *   apply to the exact right server row.
 * - A conflict or failed entry blocks ONLY subsequent actions on that same entity,
 *   never the rest of the queue!
 * - Transient network / offline errors pause the run cleanly without dropping queued data.
 */
export async function runOfflineSyncBatch(input: {
  entries: readonly OfflineQueueEntry[];
  idMap: OfflineIdMap;
  adapter: SyncAdapter;
}): Promise<SyncRunSummary> {
  const workingMap: OfflineIdMap = { ...input.idMap };
  const blockedEntities = new Set<string>();
  const affectedTrips = new Set<string>();

  const summary: SyncRunSummary = {
    syncedIds: [],
    conflictUpdates: [],
    failedUpdates: [],
    newMappings: [],
    affectedTripIds: [],
    stoppedForNetwork: false,
    networkErrorMessage: null,
  };

  const sorted = [...input.entries].sort((a, b) => a.seq - b.seq);

  for (const entry of sorted) {
    const resolvedId = resolveEntityId(entry.entityId, workingMap);
    const key = queueEntityKey(entry.entityType, resolvedId);

    // Existing conflict or failed item blocks ONLY later actions for the same entity.
    if (entry.status === 'conflict' || entry.status === 'failed') {
      blockedEntities.add(key);
      continue;
    }

    if (blockedEntities.has(key)) {
      continue;
    }

    // If a follow-up action references an unsynced local:<id> that still has no serverId,
    // block this entity until its create succeeds.
    if (entry.action !== 'create' && isLocalEntityId(resolvedId)) {
      blockedEntities.add(key);
      continue;
    }

    let step: SyncStepResult;
    try {
      step = await input.adapter.execute(entry, resolvedId);
    } catch (err) {
      const normalized = normalizeError(err);
      if (normalized.kind === 'offline' || normalized.kind === 'network' || normalized.kind === 'timeout') {
        summary.stoppedForNetwork = true;
        summary.networkErrorMessage = normalized.userMessage;
        break;
      }
      step = {
        kind: 'failed',
        errorCode: normalized.kind.toUpperCase(),
        errorMessage: normalized.userMessage,
      };
    }

    if (step.kind === 'synced') {
      summary.syncedIds.push(entry.id);
      affectedTrips.add(entry.tripId);
      if (entry.action === 'create' && step.serverId && isLocalEntityId(entry.entityId)) {
        workingMap[entry.entityId] = step.serverId;
        summary.newMappings.push({ localId: entry.entityId, serverId: step.serverId });
      }
    } else if (step.kind === 'conflict') {
      blockedEntities.add(key);
      summary.conflictUpdates.push({
        id: entry.id,
        errorCode: step.errorCode,
        errorMessage: step.errorMessage,
        latestServer: step.latestServer,
      });
    } else if (step.kind === 'failed') {
      blockedEntities.add(key);
      summary.failedUpdates.push({
        id: entry.id,
        errorCode: step.errorCode,
        errorMessage: step.errorMessage,
      });
    } else {
      summary.stoppedForNetwork = true;
      summary.networkErrorMessage = step.errorMessage;
      break;
    }
  }

  summary.affectedTripIds = [...affectedTrips];
  return summary;
}

export function isChecklistCreatePayload(p: unknown): p is ChecklistCreatePayload {
  return typeof p === 'object' && p !== null && 'name' in p && 'quantity' in p;
}

export function isChecklistUpdatePayload(p: unknown): p is ChecklistUpdatePayload {
  return typeof p === 'object' && p !== null && 'patch' in p;
}

export function isExpenseWritePayload(p: unknown): p is ExpenseWritePayload {
  return typeof p === 'object' && p !== null && 'amountPaise' in p && 'paymentSource' in p;
}

export function isKittyWritePayload(p: unknown): p is KittyWritePayload {
  return typeof p === 'object' && p !== null && 'contributorId' in p && 'holderId' in p;
}
