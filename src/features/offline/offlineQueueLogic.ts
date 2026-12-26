import type { ChecklistItemRow, KittyContributionRow } from '@/types/database';
import type { ExpenseWithSplits } from '../expenses/expensesApi';
import type {
  ChecklistCreatePayload,
  ChecklistUpdatePayload,
  ExpenseWritePayload,
  ItemSyncState,
  KittyWritePayload,
  OfflineEntityType,
  OfflineIdMap,
  OfflineQueueEntry,
  OverlaidChecklistItem,
  OverlaidExpenseItem,
  OverlaidKittyItem,
  TripQueueCounts,
} from './types';

const LOCAL_PREFIX = 'local:';

export function makeLocalEntityId(clientRequestId: string): string {
  return `${LOCAL_PREFIX}${clientRequestId}`;
}

export function isLocalEntityId(entityId: string): boolean {
  return entityId.startsWith(LOCAL_PREFIX);
}

export function resolveEntityId(entityId: string, idMap: OfflineIdMap): string {
  return idMap[entityId] ?? entityId;
}

export function queueEntityKey(entityType: OfflineEntityType, resolvedEntityId: string): string {
  return `${entityType}:${resolvedEntityId}`;
}

export function computeQueueCounts(
  entries: readonly OfflineQueueEntry[],
  tripId?: string
): TripQueueCounts {
  let pending = 0;
  let conflict = 0;
  let failed = 0;
  let financeUnsynced = 0;
  let checklistUnsynced = 0;

  for (const e of entries) {
    if (tripId && e.tripId !== tripId) continue;
    if (e.status === 'pending') pending += 1;
    else if (e.status === 'conflict') conflict += 1;
    else if (e.status === 'failed') failed += 1;

    if (e.entityType === 'checklist_item') checklistUnsynced += 1;
    else financeUnsynced += 1;
  }

  return {
    pending,
    conflict,
    failed,
    total: pending + conflict + failed,
    financeUnsynced,
    checklistUnsynced,
  };
}

function worstSyncState(
  prev: ItemSyncState | undefined,
  next: ItemSyncState
): ItemSyncState {
  if (prev === 'conflict' || next === 'conflict') return 'conflict';
  if (prev === 'failed' || next === 'failed') return 'failed';
  return 'pending';
}

/**
 * Overlays queued offline checklist actions onto cached server rows in FIFO order.
 * Pure function — never mutates inputs.
 * Handles add -> edit / claim / delete / restore on the same entry seamlessly.
 */
export function applyChecklistQueueOverlay(
  serverItems: readonly ChecklistItemRow[],
  entries: readonly OfflineQueueEntry[],
  idMap: OfflineIdMap,
  tripId: string,
  userId: string | null
): OverlaidChecklistItem[] {
  const byId = new Map<string, OverlaidChecklistItem>();
  for (const item of serverItems) {
    byId.set(item.id, { ...item });
  }

  const tripEntries = entries
    .filter((e) => e.tripId === tripId && e.entityType === 'checklist_item')
    .sort((a, b) => a.seq - b.seq);

  for (const e of tripEntries) {
    const rid = resolveEntityId(e.entityId, idMap);
    const iso = new Date(e.createdAt).toISOString();

    if (e.action === 'create') {
      const p = e.payload as ChecklistCreatePayload;
      if (!byId.has(rid)) {
        byId.set(rid, {
          id: rid,
          trip_id: tripId,
          name: p.name.trim(),
          quantity: p.quantity,
          assigned_to: p.assignedTo,
          status: p.assignedTo === null ? 'needed' : p.status,
          created_by: userId ?? '',
          updated_by: userId ?? '',
          client_request_id: e.clientRequestId,
          version: 1,
          deleted_at: null,
          deleted_by: null,
          created_at: iso,
          updated_at: iso,
          _syncState: e.status,
          _queueEntryId: e.id,
        });
      }
      continue;
    }

    const existing = byId.get(rid);
    if (!existing) {
      // e.g. restore of a soft-deleted server row while offline
      if (e.action === 'restore') {
        continue;
      }
      continue;
    }

    if (e.action === 'update') {
      const p = e.payload as ChecklistUpdatePayload;
      const nextAssigned =
        'assigned_to' in p.patch ? (p.patch.assigned_to ?? null) : existing.assigned_to;
      const nextStatus =
        nextAssigned === null ? 'needed' : (p.patch.status ?? existing.status);
      byId.set(rid, {
        ...existing,
        ...p.patch,
        assigned_to: nextAssigned,
        status: nextStatus,
        updated_at: iso,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    } else if (e.action === 'claim') {
      byId.set(rid, {
        ...existing,
        assigned_to: userId ?? existing.assigned_to,
        status: existing.status === 'needed' ? 'claimed' : existing.status,
        updated_at: iso,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    } else if (e.action === 'delete') {
      byId.set(rid, {
        ...existing,
        deleted_at: iso,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    } else if (e.action === 'restore') {
      byId.set(rid, {
        ...existing,
        deleted_at: null,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    }
  }

  return [...byId.values()]
    .filter((i) => i.deleted_at === null)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/**
 * Overlays queued offline expense actions onto cached server expenses.
 * Used by BOTH ExpensesTab and BalancesTab so offline expenses always reflect in balances.
 */
export function applyExpensesQueueOverlay(
  serverExpenses: readonly ExpenseWithSplits[],
  entries: readonly OfflineQueueEntry[],
  idMap: OfflineIdMap,
  tripId: string,
  userId: string | null
): OverlaidExpenseItem[] {
  const byId = new Map<string, OverlaidExpenseItem>();
  for (const exp of serverExpenses) {
    byId.set(exp.id, { ...exp, splits: [...exp.splits] });
  }

  const tripEntries = entries
    .filter((e) => e.tripId === tripId && e.entityType === 'expense')
    .sort((a, b) => a.seq - b.seq);

  for (const e of tripEntries) {
    const rid = resolveEntityId(e.entityId, idMap);
    const iso = new Date(e.createdAt).toISOString();

    if (e.action === 'create') {
      const p = e.payload as ExpenseWritePayload;
      if (!byId.has(rid)) {
        byId.set(rid, {
          id: rid,
          trip_id: tripId,
          title: p.title.trim(),
          amount_paise: p.amountPaise,
          payment_source: p.paymentSource,
          paid_by: p.paymentSource === 'member' ? p.paidBy : null,
          kitty_holder_id: p.paymentSource === 'kitty' ? p.kittyHolderId : null,
          expense_date: p.expenseDate,
          split_mode: p.splitMode,
          is_personal: p.paymentSource === 'kitty' ? false : p.isPersonal,
          client_request_id: e.clientRequestId,
          version: 1,
          deleted_at: null,
          deleted_by: null,
          created_by: userId ?? '',
          updated_by: userId ?? '',
          created_at: iso,
          updated_at: iso,
          splits: p.splits.map((s) => ({
            expense_id: rid,
            trip_id: tripId,
            user_id: s.user_id,
            amount_paise: s.amount_paise,
          })),
          _syncState: e.status,
          _queueEntryId: e.id,
        });
      }
      continue;
    }

    const existing = byId.get(rid);
    if (!existing) continue;

    if (e.action === 'update') {
      const p = e.payload as ExpenseWritePayload;
      byId.set(rid, {
        ...existing,
        title: p.title.trim(),
        amount_paise: p.amountPaise,
        payment_source: p.paymentSource,
        paid_by: p.paymentSource === 'member' ? p.paidBy : null,
        kitty_holder_id: p.paymentSource === 'kitty' ? p.kittyHolderId : null,
        expense_date: p.expenseDate,
        split_mode: p.splitMode,
        is_personal: p.paymentSource === 'kitty' ? false : p.isPersonal,
        updated_at: iso,
        splits: p.splits.map((s) => ({
          expense_id: rid,
          trip_id: tripId,
          user_id: s.user_id,
          amount_paise: s.amount_paise,
        })),
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    } else if (e.action === 'delete') {
      byId.set(rid, {
        ...existing,
        deleted_at: iso,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    } else if (e.action === 'restore') {
      byId.set(rid, {
        ...existing,
        deleted_at: null,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    }
  }

  return [...byId.values()]
    .filter((exp) => exp.deleted_at === null)
    .sort((a, b) => {
      if (a.expense_date !== b.expense_date) return a.expense_date < b.expense_date ? 1 : -1;
      return a.created_at < b.created_at ? 1 : -1;
    });
}

/**
 * Overlays queued offline kitty contribution actions onto cached server rows.
 */
export function applyKittyQueueOverlay(
  serverKitty: readonly KittyContributionRow[],
  entries: readonly OfflineQueueEntry[],
  idMap: OfflineIdMap,
  tripId: string,
  userId: string | null
): OverlaidKittyItem[] {
  const byId = new Map<string, OverlaidKittyItem>();
  for (const k of serverKitty) {
    byId.set(k.id, { ...k });
  }

  const tripEntries = entries
    .filter((e) => e.tripId === tripId && e.entityType === 'kitty_contribution')
    .sort((a, b) => a.seq - b.seq);

  for (const e of tripEntries) {
    const rid = resolveEntityId(e.entityId, idMap);
    const iso = new Date(e.createdAt).toISOString();

    if (e.action === 'create') {
      const p = e.payload as KittyWritePayload;
      if (!byId.has(rid)) {
        byId.set(rid, {
          id: rid,
          trip_id: tripId,
          contributor_id: p.contributorId,
          holder_id: p.holderId,
          amount_paise: p.amountPaise,
          contribution_date: p.contributionDate,
          note: p.note.trim() || null,
          client_request_id: e.clientRequestId,
          version: 1,
          deleted_at: null,
          deleted_by: null,
          created_by: userId ?? '',
          updated_by: userId ?? '',
          created_at: iso,
          updated_at: iso,
          _syncState: e.status,
          _queueEntryId: e.id,
        });
      }
      continue;
    }

    const existing = byId.get(rid);
    if (!existing) continue;

    if (e.action === 'update') {
      const p = e.payload as KittyWritePayload;
      byId.set(rid, {
        ...existing,
        contributor_id: p.contributorId,
        holder_id: p.holderId,
        amount_paise: p.amountPaise,
        contribution_date: p.contributionDate,
        note: p.note.trim() || null,
        updated_at: iso,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    } else if (e.action === 'delete') {
      byId.set(rid, {
        ...existing,
        deleted_at: iso,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    } else if (e.action === 'restore') {
      byId.set(rid, {
        ...existing,
        deleted_at: null,
        _syncState: worstSyncState(existing._syncState, e.status),
        _queueEntryId: e.id,
      });
    }
  }

  return [...byId.values()]
    .filter((k) => k.deleted_at === null)
    .sort((a, b) => {
      if (a.contribution_date !== b.contribution_date) {
        return a.contribution_date < b.contribution_date ? 1 : -1;
      }
      return a.created_at < b.created_at ? 1 : -1;
    });
}
