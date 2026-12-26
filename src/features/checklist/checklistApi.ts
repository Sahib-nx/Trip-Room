import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type {
  ChecklistItemEventRow,
  ChecklistItemRow,
  ChecklistItemStatus,
} from '@/types/database';

const ITEM_COLUMNS =
  'id, trip_id, name, quantity, assigned_to, status, created_by, updated_by, client_request_id, version, deleted_at, deleted_by, created_at, updated_at';

const EVENT_COLUMNS = 'id, trip_id, item_id, actor_id, action, summary, changes, created_at';

export interface ChecklistItemEventView extends ChecklistItemEventRow {
  actorName: string;
}

export type ClaimChecklistResult =
  | { ok: true; item: ChecklistItemRow }
  | {
      ok: false;
      errorCode:
        | 'ALREADY_CLAIMED'
        | 'NOT_TRIP_MEMBER'
        | 'TRIP_ENDED'
        | 'DELETED'
        | 'NOT_FOUND'
        | 'NOT_AUTHENTICATED';
      claimedByName?: string;
      message: string;
    };

export const checklistQueryKeys = {
  items: (tripId: string) => ['checklist_items', tripId] as const,
  events: (itemId: string) => ['checklist_item_events', itemId] as const,
};

function requireClient() {
  if (!supabase) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Supabase is not configured yet.',
      retryable: false,
    });
  }
  return supabase;
}

export async function fetchChecklistItems(
  tripId: string,
  signal?: AbortSignal
): Promise<ChecklistItemRow[]> {
  const client = requireClient();
  let query = client
    .from('checklist_items')
    .select(ITEM_COLUMNS)
    .eq('trip_id', tripId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw normalizeError(error);
  return data ?? [];
}

export async function createChecklistItem(input: {
  tripId: string;
  name: string;
  quantity: number;
  assignedTo: string | null;
  status: ChecklistItemStatus;
  isOffline: boolean;
}): Promise<ChecklistItemRow> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to add a checklist item.',
      retryable: false,
    });
  }
  const client = requireClient();
  const effectiveStatus: ChecklistItemStatus =
    input.assignedTo === null ? 'needed' : input.status;

  const { data, error } = await client
    .from('checklist_items')
    .insert({
      trip_id: input.tripId,
      name: input.name.trim(),
      quantity: input.quantity,
      assigned_to: input.assignedTo,
      status: effectiveStatus,
    })
    .select(ITEM_COLUMNS)
    .single();

  if (error) {
    if (error.message?.includes('TRIP_ENDED')) {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'This trip has ended. Ask an admin to reopen it before adding items.',
        retryable: false,
        cause: error,
      });
    }
    if (error.message?.includes('ASSIGNEE_NOT_TRIP_MEMBER')) {
      throw new AppError({
        kind: 'http',
        status: 400,
        userMessage: 'You can only assign items to current members of this trip.',
        retryable: false,
        cause: error,
      });
    }
    throw normalizeError(error, { isOffline: input.isOffline });
  }
  return data;
}

/**
 * Updates ONLY the fields present in `patch` so two members editing different fields
 * concurrently never overwrite each other.
 */
export async function updateChecklistItem(input: {
  itemId: string;
  patch: Partial<Pick<ChecklistItemRow, 'name' | 'quantity' | 'assigned_to' | 'status'>>;
  isOffline: boolean;
}): Promise<ChecklistItemRow | null> {
  if (Object.keys(input.patch).length === 0) {
    return null;
  }
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to save changes.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client
    .from('checklist_items')
    .update(input.patch)
    .eq('id', input.itemId)
    .select(ITEM_COLUMNS)
    .single();

  if (error) {
    if (error.message?.includes('TRIP_ENDED')) {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'This trip has ended. Ask an admin to reopen it before editing items.',
        retryable: false,
        cause: error,
      });
    }
    if (error.message?.includes('ASSIGNEE_NOT_TRIP_MEMBER')) {
      throw new AppError({
        kind: 'http',
        status: 400,
        userMessage: 'That person is no longer a member of this trip.',
        retryable: false,
        cause: error,
      });
    }
    throw normalizeError(error, { isOffline: input.isOffline });
  }
  return data;
}

export async function claimChecklistItem(input: {
  itemId: string;
  isOffline: boolean;
}): Promise<ClaimChecklistResult> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to claim this item.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('claim_checklist_item', {
    p_item_id: input.itemId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });

  const obj = data as Record<string, unknown> | null;
  if (obj && obj.ok === true && obj.item) {
    return { ok: true, item: obj.item as ChecklistItemRow };
  }

  const code = String(obj?.error_code ?? 'NOT_FOUND');
  if (code === 'ALREADY_CLAIMED') {
    const claimer =
      typeof obj?.claimed_by_name === 'string' ? obj.claimed_by_name : 'another member';
    return {
      ok: false,
      errorCode: 'ALREADY_CLAIMED',
      claimedByName: claimer,
      message: `Already claimed by ${claimer}.`,
    };
  }
  if (code === 'TRIP_ENDED') {
    return {
      ok: false,
      errorCode: 'TRIP_ENDED',
      message: 'This trip has ended. Ask an admin to reopen it to claim items.',
    };
  }
  if (code === 'NOT_TRIP_MEMBER') {
    return {
      ok: false,
      errorCode: 'NOT_TRIP_MEMBER',
      message: 'You are no longer a member of this trip.',
    };
  }
  if (code === 'DELETED') {
    return {
      ok: false,
      errorCode: 'DELETED',
      message: 'This item was just deleted.',
    };
  }
  return {
    ok: false,
    errorCode: 'NOT_FOUND',
    message: 'This item could not be found.',
  };
}

export async function softDeleteChecklistItem(input: {
  itemId: string;
  isOffline: boolean;
}): Promise<void> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to delete this item.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { error } = await client
    .from('checklist_items')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', input.itemId);
  if (error) {
    if (error.message?.includes('TRIP_ENDED')) {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'This trip has ended. Ask an admin to reopen it before deleting items.',
        retryable: false,
        cause: error,
      });
    }
    throw normalizeError(error, { isOffline: input.isOffline });
  }
}

export async function restoreChecklistItem(input: {
  itemId: string;
  isOffline: boolean;
}): Promise<ChecklistItemRow> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to undo delete.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client
    .from('checklist_items')
    .update({ deleted_at: null })
    .eq('id', input.itemId)
    .select(ITEM_COLUMNS)
    .single();
  if (error) {
    if (error.message?.includes('TRIP_ENDED')) {
      throw new AppError({
        kind: 'http',
        status: 409,
        userMessage: 'This trip has ended. Ask an admin to reopen it before restoring items.',
        retryable: false,
        cause: error,
      });
    }
    throw normalizeError(error, { isOffline: input.isOffline });
  }
  return data;
}

export async function fetchChecklistItemEvents(
  itemId: string,
  signal?: AbortSignal
): Promise<ChecklistItemEventView[]> {
  const client = requireClient();
  let query = client
    .from('checklist_item_events')
    .select(EVENT_COLUMNS)
    .eq('item_id', itemId)
    .order('created_at', { ascending: false })
    .limit(20);
  if (signal) query = query.abortSignal(signal);

  const { data: events, error } = await query;
  if (error) throw normalizeError(error);
  if (!events || events.length === 0) return [];

  const actorIds = [...new Set(events.map((e) => e.actor_id))];
  let pQuery = client.from('profiles').select('id, display_name').in('id', actorIds);
  if (signal) pQuery = pQuery.abortSignal(signal);
  const { data: profiles } = await pQuery;
  const names = new Map((profiles ?? []).map((p) => [p.id, p.display_name]));

  return events.map((ev) => ({
    ...ev,
    actorName: names.get(ev.actor_id) ?? 'Member',
  }));
}
