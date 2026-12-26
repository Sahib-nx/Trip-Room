import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type {
  ExpensePaymentSource,
  ExpenseRow,
  ExpenseSplitMode,
  ExpenseSplitRow,
  FinanceEntityType,
  FinanceHistoryRow,
  KittyContributionRow,
} from '@/types/database';
import type { SplitEntry } from './money';

const EXPENSE_COLUMNS =
  'id, trip_id, title, amount_paise, payment_source, paid_by, kitty_holder_id, expense_date, split_mode, is_personal, client_request_id, version, deleted_at, deleted_by, created_by, updated_by, created_at, updated_at';

const SPLIT_COLUMNS = 'expense_id, trip_id, user_id, amount_paise';

const KITTY_COLUMNS =
  'id, trip_id, contributor_id, holder_id, amount_paise, contribution_date, note, client_request_id, version, deleted_at, deleted_by, created_by, updated_by, created_at, updated_at';

const HISTORY_COLUMNS =
  'id, trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value, created_at';

export interface ExpenseWithSplits extends ExpenseRow {
  splits: ExpenseSplitRow[];
}

export interface ExpenseSnapshot {
  id: string;
  trip_id: string;
  title: string;
  amount_paise: number;
  payment_source: ExpensePaymentSource;
  paid_by: string | null;
  paid_by_name: string | null;
  kitty_holder_id: string | null;
  kitty_holder_name: string | null;
  expense_date: string;
  split_mode: ExpenseSplitMode;
  is_personal?: boolean;
  version: number;
  deleted_at: string | null;
  splits: { user_id: string; user_name: string; amount_paise: number }[];
}

export interface KittySnapshot {
  id: string;
  trip_id: string;
  contributor_id: string;
  contributor_name: string;
  holder_id: string;
  holder_name: string;
  amount_paise: number;
  contribution_date: string;
  note: string | null;
  version: number;
  deleted_at: string | null;
}

export type ExpenseMutationOutcome =
  | { ok: true; expense: ExpenseSnapshot; idempotentReplay?: boolean }
  | { ok: false; errorCode: 'VERSION_CONFLICT'; latest: ExpenseSnapshot; message: string }
  | { ok: false; errorCode: string; message: string };

export type KittyMutationOutcome =
  | { ok: true; contribution: KittySnapshot; idempotentReplay?: boolean }
  | { ok: false; errorCode: 'VERSION_CONFLICT'; latest: KittySnapshot; message: string }
  | { ok: false; errorCode: string; message: string };

export const expenseQueryKeys = {
  expenses: (tripId: string) => ['expenses', tripId] as const,
  kitty: (tripId: string) => ['kitty_contributions', tripId] as const,
  history: (entityType: FinanceEntityType, entityId: string) =>
    ['finance_history', entityType, entityId] as const,
};

/**
 * Generates a unique client_request_id for idempotent creates.
 * Callers store this in a ref and REUSE the same ID when retrying a failed save.
 */
export function generateClientRequestId(prefix = 'req'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const rand2 = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}${rand2}`;
}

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

export async function fetchTripExpenses(
  tripId: string,
  signal?: AbortSignal
): Promise<ExpenseWithSplits[]> {
  const client = requireClient();

  let expQuery = client
    .from('expenses')
    .select(EXPENSE_COLUMNS)
    .eq('trip_id', tripId)
    .is('deleted_at', null)
    .order('expense_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (signal) expQuery = expQuery.abortSignal(signal);

  let splitsQuery = client
    .from('expense_splits')
    .select(SPLIT_COLUMNS)
    .eq('trip_id', tripId);
  if (signal) splitsQuery = splitsQuery.abortSignal(signal);

  // Parallel fetch — no waterfall!
  const [expRes, splitsRes] = await Promise.all([expQuery, splitsQuery]);
  if (expRes.error) throw normalizeError(expRes.error);
  if (splitsRes.error) throw normalizeError(splitsRes.error);

  const splitsByExpense = new Map<string, ExpenseSplitRow[]>();
  for (const s of splitsRes.data ?? []) {
    const existing = splitsByExpense.get(s.expense_id);
    if (existing) existing.push(s);
    else splitsByExpense.set(s.expense_id, [s]);
  }

  return (expRes.data ?? []).map((exp) => ({
    ...exp,
    splits: (splitsByExpense.get(exp.id) ?? []).sort((a, b) =>
      a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0
    ),
  }));
}

export async function fetchTripKittyContributions(
  tripId: string,
  signal?: AbortSignal
): Promise<KittyContributionRow[]> {
  const client = requireClient();
  let query = client
    .from('kitty_contributions')
    .select(KITTY_COLUMNS)
    .eq('trip_id', tripId)
    .is('deleted_at', null)
    .order('contribution_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw normalizeError(error);
  return data ?? [];
}

export async function fetchFinanceHistory(
  entityType: FinanceEntityType,
  entityId: string,
  signal?: AbortSignal
): Promise<FinanceHistoryRow[]> {
  const client = requireClient();
  let query = client
    .from('finance_history')
    .select(HISTORY_COLUMNS)
    .eq('entity_type', entityType)
    .eq('entity_id', entityId)
    .order('created_at', { ascending: false })
    .limit(30);
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw normalizeError(error);
  return data ?? [];
}

function mapRpcErrorMessage(code: string): string {
  switch (code) {
    case 'KITTY_CANNOT_BE_PERSONAL':
      return 'Expenses paid from the shared kitty cannot be marked personal.';
    case 'TRIP_ENDED':
      return 'This trip has ended. Ask an admin to reopen it before changing expenses or kitty entries.';
    case 'NOT_TRIP_MEMBER':
      return 'You are no longer a member of this trip.';
    case 'PAYER_NOT_IN_TRIP':
      return 'Selected payer is not a current trip member.';
    case 'KITTY_HOLDER_NOT_IN_TRIP':
    case 'HOLDER_NOT_IN_TRIP':
      return 'Selected kitty holder is not a current trip member.';
    case 'CONTRIBUTOR_NOT_IN_TRIP':
      return 'Selected contributor is not a current trip member.';
    case 'DELETED':
      return 'This record was deleted by someone else.';
    case 'NOT_FOUND':
      return 'This record could not be found.';
    case 'VERSION_CONFLICT':
      return 'Someone else changed this record while you were editing. Review the latest values below before saving again.';
    default:
      return 'Could not save this record. Please try again.';
  }
}

function parseExpenseOutcome(data: unknown): ExpenseMutationOutcome {
  const obj = data as Record<string, unknown> | null;
  if (obj && obj.ok === true && obj.expense) {
    return {
      ok: true,
      expense: obj.expense as ExpenseSnapshot,
      idempotentReplay: Boolean(obj.idempotent_replay),
    };
  }
  const code = String(obj?.error_code ?? 'UNKNOWN');
  if (code === 'VERSION_CONFLICT' && obj?.latest) {
    return {
      ok: false,
      errorCode: 'VERSION_CONFLICT',
      latest: obj.latest as ExpenseSnapshot,
      message: mapRpcErrorMessage(code),
    };
  }
  return {
    ok: false,
    errorCode: code,
    message: mapRpcErrorMessage(code),
  };
}

function parseKittyOutcome(data: unknown): KittyMutationOutcome {
  const obj = data as Record<string, unknown> | null;
  if (obj && obj.ok === true && obj.contribution) {
    return {
      ok: true,
      contribution: obj.contribution as KittySnapshot,
      idempotentReplay: Boolean(obj.idempotent_replay),
    };
  }
  const code = String(obj?.error_code ?? 'UNKNOWN');
  if (code === 'VERSION_CONFLICT' && obj?.latest) {
    return {
      ok: false,
      errorCode: 'VERSION_CONFLICT',
      latest: obj.latest as KittySnapshot,
      message: mapRpcErrorMessage(code),
    };
  }
  return {
    ok: false,
    errorCode: code,
    message: mapRpcErrorMessage(code),
  };
}

export async function createExpense(input: {
  tripId: string;
  title: string;
  amountPaise: number;
  paymentSource: ExpensePaymentSource;
  paidBy: string | null;
  kittyHolderId: string | null;
  expenseDate: string;
  splitMode: ExpenseSplitMode;
  isPersonal?: boolean;
  splits: SplitEntry[];
  clientRequestId: string;
  isOffline: boolean;
}): Promise<ExpenseMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to save this expense.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('create_expense', {
    p_trip_id: input.tripId,
    p_title: input.title.trim(),
    p_amount_paise: input.amountPaise,
    p_payment_source: input.paymentSource,
    p_paid_by: input.paymentSource === 'member' ? input.paidBy : null,
    p_kitty_holder_id: input.paymentSource === 'kitty' ? input.kittyHolderId : null,
    p_expense_date: input.expenseDate.trim(),
    p_split_mode: input.splitMode,
    p_splits: input.splits.map((s) => ({ user_id: s.user_id, amount_paise: s.amount_paise })),
    p_client_request_id: input.clientRequestId,
    p_is_personal: input.paymentSource === 'kitty' ? false : Boolean(input.isPersonal),
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseExpenseOutcome(data);
}

export async function updateExpense(input: {
  expenseId: string;
  expectedVersion: number;
  title: string;
  amountPaise: number;
  paymentSource: ExpensePaymentSource;
  paidBy: string | null;
  kittyHolderId: string | null;
  expenseDate: string;
  splitMode: ExpenseSplitMode;
  isPersonal?: boolean | null;
  splits: SplitEntry[];
  isOffline: boolean;
}): Promise<ExpenseMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to update this expense.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('update_expense', {
    p_expense_id: input.expenseId,
    p_expected_version: input.expectedVersion,
    p_title: input.title.trim(),
    p_amount_paise: input.amountPaise,
    p_payment_source: input.paymentSource,
    p_paid_by: input.paymentSource === 'member' ? input.paidBy : null,
    p_kitty_holder_id: input.paymentSource === 'kitty' ? input.kittyHolderId : null,
    p_expense_date: input.expenseDate.trim(),
    p_split_mode: input.splitMode,
    p_splits: input.splits.map((s) => ({ user_id: s.user_id, amount_paise: s.amount_paise })),
    p_is_personal: input.paymentSource === 'kitty' ? false : (input.isPersonal ?? null),
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseExpenseOutcome(data);
}

export async function deleteExpense(input: {
  expenseId: string;
  expectedVersion: number;
  isOffline: boolean;
}): Promise<ExpenseMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to delete this expense.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('delete_expense', {
    p_expense_id: input.expenseId,
    p_expected_version: input.expectedVersion,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseExpenseOutcome(data);
}

export async function restoreExpense(input: {
  expenseId: string;
  expectedVersion: number;
  isOffline: boolean;
}): Promise<ExpenseMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to restore this expense.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('restore_expense', {
    p_expense_id: input.expenseId,
    p_expected_version: input.expectedVersion,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseExpenseOutcome(data);
}

export async function createKittyContribution(input: {
  tripId: string;
  contributorId: string;
  holderId: string;
  amountPaise: number;
  contributionDate: string;
  note: string;
  clientRequestId: string;
  isOffline: boolean;
}): Promise<KittyMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to record this kitty contribution.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('create_kitty_contribution', {
    p_trip_id: input.tripId,
    p_contributor_id: input.contributorId,
    p_holder_id: input.holderId,
    p_amount_paise: input.amountPaise,
    p_contribution_date: input.contributionDate.trim(),
    p_note: input.note.trim() || null,
    p_client_request_id: input.clientRequestId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseKittyOutcome(data);
}

export async function updateKittyContribution(input: {
  contributionId: string;
  expectedVersion: number;
  contributorId: string;
  holderId: string;
  amountPaise: number;
  contributionDate: string;
  note: string;
  isOffline: boolean;
}): Promise<KittyMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to update this contribution.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('update_kitty_contribution', {
    p_contribution_id: input.contributionId,
    p_expected_version: input.expectedVersion,
    p_contributor_id: input.contributorId,
    p_holder_id: input.holderId,
    p_amount_paise: input.amountPaise,
    p_contribution_date: input.contributionDate.trim(),
    p_note: input.note.trim() || null,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseKittyOutcome(data);
}

export async function deleteKittyContribution(input: {
  contributionId: string;
  expectedVersion: number;
  isOffline: boolean;
}): Promise<KittyMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to delete this contribution.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('delete_kitty_contribution', {
    p_contribution_id: input.contributionId,
    p_expected_version: input.expectedVersion,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseKittyOutcome(data);
}

export async function restoreKittyContribution(input: {
  contributionId: string;
  expectedVersion: number;
  isOffline: boolean;
}): Promise<KittyMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to restore this contribution.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('restore_kitty_contribution', {
    p_contribution_id: input.contributionId,
    p_expected_version: input.expectedVersion,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseKittyOutcome(data);
}
