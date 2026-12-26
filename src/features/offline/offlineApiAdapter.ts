import { normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type { ChecklistItemRow } from '@/types/database';
import {
  createExpense,
  createKittyContribution,
  deleteExpense,
  deleteKittyContribution,
  generateClientRequestId,
  restoreExpense,
  restoreKittyContribution,
  updateExpense,
  updateKittyContribution,
} from '../expenses/expensesApi';
import {
  isChecklistCreatePayload,
  isChecklistUpdatePayload,
  isExpenseWritePayload,
  isKittyWritePayload,
  type SyncAdapter,
  type SyncStepResult,
} from './offlineSyncEngine';
import type { OfflineQueueEntry } from './types';

function mapChecklistError(code: string): string {
  switch (code) {
    case 'TRIP_ENDED':
      return 'This trip has ended. Ask an admin to reopen it, or discard this offline change.';
    case 'NOT_TRIP_MEMBER':
      return 'You are no longer a member of this trip.';
    case 'ASSIGNEE_NOT_TRIP_MEMBER':
      return 'Selected member is no longer in this trip.';
    case 'DELETED':
      return 'This item was deleted by someone else.';
    case 'ALREADY_CLAIMED':
      return 'Another member already claimed this item while you were offline.';
    case 'VERSION_CONFLICT':
      return 'Someone else edited this item while you were offline. Review both versions to choose.';
    default:
      return 'Could not sync this checklist change.';
  }
}

export const supabaseOfflineSyncAdapter: SyncAdapter = {
  async execute(entry: OfflineQueueEntry, resolvedEntityId: string): Promise<SyncStepResult> {
    if (!supabase) {
      return { kind: 'retry_later', errorMessage: 'Supabase is not configured.' };
    }

    try {
      if (entry.entityType === 'checklist_item') {
        if (entry.action === 'create') {
          if (!isChecklistCreatePayload(entry.payload)) {
            return {
              kind: 'failed',
              errorCode: 'INVALID_PAYLOAD',
              errorMessage: 'Invalid offline checklist item data.',
            };
          }
          const { data, error } = await supabase.rpc('create_checklist_item_idempotent', {
            p_trip_id: entry.tripId,
            p_name: entry.payload.name,
            p_quantity: entry.payload.quantity,
            p_assigned_to: entry.payload.assignedTo,
            p_status: entry.payload.assignedTo ? entry.payload.status : 'needed',
            p_client_request_id: entry.clientRequestId ?? generateClientRequestId('chk'),
          });
          if (error) throw normalizeError(error);
          const obj = data as Record<string, unknown> | null;
          if (obj?.ok === true && obj.item) {
            const item = obj.item as ChecklistItemRow;
            return { kind: 'synced', serverId: item.id };
          }
          const code = String(obj?.error_code ?? 'UNKNOWN');
          return { kind: 'failed', errorCode: code, errorMessage: mapChecklistError(code) };
        }

        if (entry.action === 'update') {
          if (!isChecklistUpdatePayload(entry.payload)) {
            return {
              kind: 'failed',
              errorCode: 'INVALID_PAYLOAD',
              errorMessage: 'Invalid offline checklist update data.',
            };
          }
          const { data, error } = await supabase.rpc('update_checklist_item_checked', {
            p_item_id: resolvedEntityId,
            p_expected_version: entry.expectedVersion ?? 1,
            p_patch: entry.payload.patch,
          });
          if (error) throw normalizeError(error);
          const obj = data as Record<string, unknown> | null;
          if (obj?.ok === true) return { kind: 'synced' };
          const code = String(obj?.error_code ?? 'UNKNOWN');
          if ((code === 'VERSION_CONFLICT' || code === 'DELETED') && obj?.latest) {
            return {
              kind: 'conflict',
              errorCode: code,
              errorMessage: mapChecklistError(code),
              latestServer: obj.latest as ChecklistItemRow,
            };
          }
          return { kind: 'failed', errorCode: code, errorMessage: mapChecklistError(code) };
        }

        if (entry.action === 'claim') {
          const { data, error } = await supabase.rpc('claim_checklist_item', {
            p_item_id: resolvedEntityId,
          });
          if (error) throw normalizeError(error);
          const obj = data as Record<string, unknown> | null;
          if (obj?.ok === true) return { kind: 'synced' };
          const code = String(obj?.error_code ?? 'UNKNOWN');
          if (code === 'ALREADY_CLAIMED') {
            const { data: latestRow } = await supabase
              .from('checklist_items')
              .select('*')
              .eq('id', resolvedEntityId)
              .maybeSingle();
            const claimer =
              typeof obj?.claimed_by_name === 'string' ? obj.claimed_by_name : 'another member';
            return {
              kind: 'conflict',
              errorCode: code,
              errorMessage: `Already claimed by ${claimer} while you were offline.`,
              latestServer: (latestRow as ChecklistItemRow | null) ?? null,
            };
          }
          return { kind: 'failed', errorCode: code, errorMessage: mapChecklistError(code) };
        }

        if (entry.action === 'delete') {
          const { data, error } = await supabase.rpc('delete_checklist_item_checked', {
            p_item_id: resolvedEntityId,
            p_expected_version: entry.expectedVersion ?? 1,
          });
          if (error) throw normalizeError(error);
          const obj = data as Record<string, unknown> | null;
          if (obj?.ok === true) return { kind: 'synced' };
          const code = String(obj?.error_code ?? 'UNKNOWN');
          if (code === 'VERSION_CONFLICT' && obj?.latest) {
            return {
              kind: 'conflict',
              errorCode: code,
              errorMessage: mapChecklistError(code),
              latestServer: obj.latest as ChecklistItemRow,
            };
          }
          return { kind: 'failed', errorCode: code, errorMessage: mapChecklistError(code) };
        }

        if (entry.action === 'restore') {
          const { data, error } = await supabase.rpc('restore_checklist_item_checked', {
            p_item_id: resolvedEntityId,
            p_expected_version: entry.expectedVersion ?? 1,
          });
          if (error) throw normalizeError(error);
          const obj = data as Record<string, unknown> | null;
          if (obj?.ok === true) return { kind: 'synced' };
          const code = String(obj?.error_code ?? 'UNKNOWN');
          if (code === 'VERSION_CONFLICT' && obj?.latest) {
            return {
              kind: 'conflict',
              errorCode: code,
              errorMessage: mapChecklistError(code),
              latestServer: obj.latest as ChecklistItemRow,
            };
          }
          return { kind: 'failed', errorCode: code, errorMessage: mapChecklistError(code) };
        }
      }

      if (entry.entityType === 'expense') {
        if (entry.action === 'create') {
          if (!isExpenseWritePayload(entry.payload)) {
            return {
              kind: 'failed',
              errorCode: 'INVALID_PAYLOAD',
              errorMessage: 'Invalid offline expense data.',
            };
          }
          const outcome = await createExpense({
            tripId: entry.tripId,
            title: entry.payload.title,
            amountPaise: entry.payload.amountPaise,
            paymentSource: entry.payload.paymentSource,
            paidBy: entry.payload.paidBy,
            kittyHolderId: entry.payload.kittyHolderId,
            expenseDate: entry.payload.expenseDate,
            splitMode: entry.payload.splitMode,
            isPersonal: entry.payload.isPersonal,
            splits: entry.payload.splits,
            clientRequestId: entry.clientRequestId ?? generateClientRequestId('exp'),
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced', serverId: outcome.expense.id };
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }

        if (entry.action === 'update') {
          if (!isExpenseWritePayload(entry.payload)) {
            return {
              kind: 'failed',
              errorCode: 'INVALID_PAYLOAD',
              errorMessage: 'Invalid offline expense update data.',
            };
          }
          const outcome = await updateExpense({
            expenseId: resolvedEntityId,
            expectedVersion: entry.expectedVersion ?? 1,
            title: entry.payload.title,
            amountPaise: entry.payload.amountPaise,
            paymentSource: entry.payload.paymentSource,
            paidBy: entry.payload.paidBy,
            kittyHolderId: entry.payload.kittyHolderId,
            expenseDate: entry.payload.expenseDate,
            splitMode: entry.payload.splitMode,
            isPersonal: entry.payload.isPersonal,
            splits: entry.payload.splits,
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced' };
          if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
            return {
              kind: 'conflict',
              errorCode: outcome.errorCode,
              errorMessage: outcome.message,
              latestServer: outcome.latest,
            };
          }
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }

        if (entry.action === 'delete') {
          const outcome = await deleteExpense({
            expenseId: resolvedEntityId,
            expectedVersion: entry.expectedVersion ?? 1,
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced' };
          if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
            return {
              kind: 'conflict',
              errorCode: outcome.errorCode,
              errorMessage: outcome.message,
              latestServer: outcome.latest,
            };
          }
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }

        if (entry.action === 'restore') {
          const outcome = await restoreExpense({
            expenseId: resolvedEntityId,
            expectedVersion: entry.expectedVersion ?? 1,
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced' };
          if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
            return {
              kind: 'conflict',
              errorCode: outcome.errorCode,
              errorMessage: outcome.message,
              latestServer: outcome.latest,
            };
          }
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }
      }

      if (entry.entityType === 'kitty_contribution') {
        if (entry.action === 'create') {
          if (!isKittyWritePayload(entry.payload)) {
            return {
              kind: 'failed',
              errorCode: 'INVALID_PAYLOAD',
              errorMessage: 'Invalid offline kitty contribution data.',
            };
          }
          const outcome = await createKittyContribution({
            tripId: entry.tripId,
            contributorId: entry.payload.contributorId,
            holderId: entry.payload.holderId,
            amountPaise: entry.payload.amountPaise,
            contributionDate: entry.payload.contributionDate,
            note: entry.payload.note,
            clientRequestId: entry.clientRequestId ?? generateClientRequestId('kitty'),
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced', serverId: outcome.contribution.id };
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }

        if (entry.action === 'update') {
          if (!isKittyWritePayload(entry.payload)) {
            return {
              kind: 'failed',
              errorCode: 'INVALID_PAYLOAD',
              errorMessage: 'Invalid offline kitty update data.',
            };
          }
          const outcome = await updateKittyContribution({
            contributionId: resolvedEntityId,
            expectedVersion: entry.expectedVersion ?? 1,
            contributorId: entry.payload.contributorId,
            holderId: entry.payload.holderId,
            amountPaise: entry.payload.amountPaise,
            contributionDate: entry.payload.contributionDate,
            note: entry.payload.note,
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced' };
          if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
            return {
              kind: 'conflict',
              errorCode: outcome.errorCode,
              errorMessage: outcome.message,
              latestServer: outcome.latest,
            };
          }
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }

        if (entry.action === 'delete') {
          const outcome = await deleteKittyContribution({
            contributionId: resolvedEntityId,
            expectedVersion: entry.expectedVersion ?? 1,
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced' };
          if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
            return {
              kind: 'conflict',
              errorCode: outcome.errorCode,
              errorMessage: outcome.message,
              latestServer: outcome.latest,
            };
          }
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }

        if (entry.action === 'restore') {
          const outcome = await restoreKittyContribution({
            contributionId: resolvedEntityId,
            expectedVersion: entry.expectedVersion ?? 1,
            isOffline: false,
          });
          if (outcome.ok) return { kind: 'synced' };
          if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
            return {
              kind: 'conflict',
              errorCode: outcome.errorCode,
              errorMessage: outcome.message,
              latestServer: outcome.latest,
            };
          }
          return { kind: 'failed', errorCode: outcome.errorCode, errorMessage: outcome.message };
        }
      }

      return {
        kind: 'failed',
        errorCode: 'UNSUPPORTED_ACTION',
        errorMessage: 'Unsupported offline action.',
      };
    } catch (err) {
      const normalized = normalizeError(err);
      if (
        normalized.kind === 'offline' ||
        normalized.kind === 'network' ||
        normalized.kind === 'timeout' ||
        (normalized.kind === 'http' && (normalized.status ?? 0) >= 500)
      ) {
        return { kind: 'retry_later', errorMessage: normalized.userMessage };
      }
      return {
        kind: 'failed',
        errorCode: normalized.kind.toUpperCase(),
        errorMessage: normalized.userMessage,
      };
    }
  },
};
