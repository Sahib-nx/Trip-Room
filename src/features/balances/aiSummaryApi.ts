import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type { AiSummaryResult } from './aiSummaryLogic';

export const AI_SUMMARY_CLIENT_TIMEOUT_MS = 25_000;

/**
 * Calls the `summarize-trip-balances` Supabase Edge Function with a 25-second timeout.
 * Never sends API keys from the app — keys live only in Supabase secrets.
 */
export async function requestAiBalanceSummary(input: {
  tripId: string;
  isOffline: boolean;
}): Promise<AiSummaryResult> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to generate an AI summary.',
      retryable: false,
    });
  }
  if (!supabase) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Supabase is not configured yet.',
      retryable: false,
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_SUMMARY_CLIENT_TIMEOUT_MS);

  try {
    const { data, error } = await supabase.functions.invoke<AiSummaryResult>(
      'summarize-trip-balances',
      {
        body: { tripId: input.tripId },
        signal: controller.signal,
      }
    );

    if (error) {
      throw normalizeError(error, { isOffline: input.isOffline });
    }
    if (!data || !Array.isArray(data.codeLines)) {
      throw new AppError({
        kind: 'unknown',
        userMessage: 'Could not read the balance summary right now.',
        retryable: false,
      });
    }
    return data;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError({
        kind: 'timeout',
        userMessage: 'Summary took too long. Showing the standard summary instead.',
        retryable: false,
        cause: err,
      });
    }
    throw normalizeError(err, { isOffline: input.isOffline });
  } finally {
    clearTimeout(timer);
  }
}
