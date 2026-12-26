import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type { SettlementRow, SettlementStatus, TripRow } from '@/types/database';

const SETTLEMENT_COLUMNS =
  'id, trip_id, from_user_id, to_user_id, amount_paise, status, note, related_expense_id, client_request_id, created_by, responded_by, responded_at, created_at, updated_at';

export interface SettlementSnapshot {
  id: string;
  trip_id: string;
  from_user_id: string;
  from_user_name: string;
  to_user_id: string;
  to_user_name: string;
  amount_paise: number;
  status: SettlementStatus;
  note: string | null;
  created_by: string;
  responded_by: string | null;
  responded_at: string | null;
  created_at: string;
}

export type SettlementMutationOutcome =
  | { ok: true; settlement: SettlementSnapshot; idempotentReplay?: boolean }
  | { ok: false; errorCode: string; message: string };

export type TripStateMutationOutcome =
  | { ok: true; trip: TripRow }
  | { ok: false; errorCode: string; message: string };

export const settlementQueryKeys = {
  list: (tripId: string) => ['settlements', tripId] as const,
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

function mapSettlementError(code: string): string {
  switch (code) {
    case 'NOT_TRIP_MEMBER':
      return 'You are no longer a member of this trip.';
    case 'NOT_TRIP_ADMIN':
      return 'Only trip admins can end or reopen this trip.';
    case 'NOT_RECEIVER':
      return 'Only the receiver can confirm or reject this payment.';
    case 'NOT_PAYER':
      return 'Only the payer can cancel this pending payment.';
    case 'NOT_RECORDED_BY_RECEIVER':
      return 'Only the receiver who recorded this cash payment can cancel it.';
    case 'PART_EXCEEDS_EXPENSE':
      return 'The amount received cannot be more than the expense amount.';
    case 'NOT_EXPENSE_PAYER':
      return 'You can only link a received cash payment to an expense you paid.';
    case 'EXPENSE_NOT_FOUND':
      return 'The linked expense could not be found.';
    case 'INVALID_STATUS':
      return 'This payment was already updated by someone else.';
    case 'INVALID_AMOUNT':
      return 'Enter an amount greater than ₹0.00.';
    case 'INVALID_RECEIVER':
    case 'RECEIVER_NOT_IN_TRIP':
      return 'Selected receiver is not a current trip member.';
    case 'INVALID_PAYER':
    case 'PAYER_NOT_IN_TRIP':
      return 'Selected payer is not a current trip member.';
    case 'NOT_FOUND':
      return 'This payment could not be found.';
    case 'TRIP_NOT_FOUND':
      return 'This trip could not be found.';
    default:
      return 'Could not complete this action. Please try again.';
  }
}

function parseSettlementOutcome(data: unknown): SettlementMutationOutcome {
  const obj = data as Record<string, unknown> | null;
  if (obj && obj.ok === true && obj.settlement) {
    return {
      ok: true,
      settlement: obj.settlement as SettlementSnapshot,
      idempotentReplay: Boolean(obj.idempotent_replay),
    };
  }
  const code = String(obj?.error_code ?? 'UNKNOWN');
  return {
    ok: false,
    errorCode: code,
    message: mapSettlementError(code),
  };
}

function parseTripStateOutcome(data: unknown): TripStateMutationOutcome {
  const obj = data as Record<string, unknown> | null;
  if (obj && obj.ok === true && obj.trip) {
    return {
      ok: true,
      trip: obj.trip as TripRow,
    };
  }
  const code = String(obj?.error_code ?? 'UNKNOWN');
  return {
    ok: false,
    errorCode: code,
    message: mapSettlementError(code),
  };
}

export async function fetchTripSettlements(
  tripId: string,
  signal?: AbortSignal
): Promise<SettlementRow[]> {
  const client = requireClient();
  let query = client
    .from('settlements')
    .select(SETTLEMENT_COLUMNS)
    .eq('trip_id', tripId)
    .order('created_at', { ascending: false });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw normalizeError(error);
  return data ?? [];
}

/**
 * Payer records a payment as `pending`. Counts as settled ONLY after receiver confirms.
 */
export async function recordSettlementPayment(input: {
  tripId: string;
  toUserId: string;
  amountPaise: number;
  note?: string;
  clientRequestId: string;
  isOffline: boolean;
}): Promise<SettlementMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to record this payment.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('record_settlement_payment', {
    p_trip_id: input.tripId,
    p_to_user_id: input.toUserId,
    p_amount_paise: input.amountPaise,
    p_note: input.note?.trim() || null,
    p_client_request_id: input.clientRequestId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseSettlementOutcome(data);
}

/**
 * Receiver records a cash payment directly as `confirmed`.
 */
export async function recordSettlementReceived(input: {
  tripId: string;
  fromUserId: string;
  amountPaise: number;
  note?: string;
  clientRequestId: string;
  relatedExpenseId?: string | null;
  isOffline: boolean;
}): Promise<SettlementMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to mark this payment received.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('record_settlement_received', {
    p_trip_id: input.tripId,
    p_from_user_id: input.fromUserId,
    p_amount_paise: input.amountPaise,
    p_note: input.note?.trim() || null,
    p_client_request_id: input.clientRequestId,
    p_related_expense_id: input.relatedExpenseId ?? null,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseSettlementOutcome(data);
}

/**
 * Strictly receiver-only: cancel a confirmed cash payment that the caller recorded.
 */
export async function cancelRecordedCashSettlement(input: {
  settlementId: string;
  isOffline: boolean;
}): Promise<SettlementMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to cancel this recorded payment.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('cancel_recorded_cash_settlement', {
    p_settlement_id: input.settlementId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseSettlementOutcome(data);
}

/**
 * Strictly receiver-only: confirm or reject a pending settlement.
 */
export async function respondToSettlement(input: {
  settlementId: string;
  confirm: boolean;
  isOffline: boolean;
}): Promise<SettlementMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to respond to this payment.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('respond_to_settlement', {
    p_settlement_id: input.settlementId,
    p_confirm: input.confirm,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseSettlementOutcome(data);
}

/**
 * Strictly payer-only: cancel their own pending settlement.
 */
export async function cancelSettlement(input: {
  settlementId: string;
  isOffline: boolean;
}): Promise<SettlementMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to cancel this payment.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('cancel_settlement', {
    p_settlement_id: input.settlementId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseSettlementOutcome(data);
}

export async function endTrip(input: {
  tripId: string;
  isOffline: boolean;
}): Promise<TripStateMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to end this trip.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('end_trip', {
    p_trip_id: input.tripId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseTripStateOutcome(data);
}

export async function reopenTrip(input: {
  tripId: string;
  isOffline: boolean;
}): Promise<TripStateMutationOutcome> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to reopen this trip.',
      retryable: false,
    });
  }
  const client = requireClient();
  const { data, error } = await client.rpc('reopen_trip', {
    p_trip_id: input.tripId,
  });
  if (error) throw normalizeError(error, { isOffline: input.isOffline });
  return parseTripStateOutcome(data);
}
