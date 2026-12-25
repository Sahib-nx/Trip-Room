import { AppError, normalizeError } from './errors';

/** Default timeout for standard data requests (~10 seconds). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

/** Longer timeout for file uploads (receipts, avatars, attachments). */
export const UPLOAD_TIMEOUT_MS = 60_000;

/** Longer timeout for update or asset downloads. */
export const DOWNLOAD_TIMEOUT_MS = 120_000;

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface FetchWithTimeoutOptions {
  timeoutMs?: number;
  isOffline?: () => boolean;
  fetchImpl?: FetchLike;
}

/**
 * Runs fetch with a configurable timeout while preserving caller AbortSignal cancellation.
 * Timers and event listeners are always cleaned up in `finally`.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: FetchWithTimeoutOptions = {}
): Promise<Response> {
  const {
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    isOffline,
    fetchImpl = fetch,
  } = options;

  if (isOffline?.()) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Check your connection and try again.',
      retryable: false,
    });
  }

  const callerSignal = init.signal ?? undefined;
  if (callerSignal?.aborted) {
    throw new AppError({
      kind: 'aborted',
      userMessage: 'The request was cancelled.',
      retryable: false,
      cause: callerSignal.reason,
    });
  }

  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);

  try {
    return await fetchImpl(input, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) {
      throw new AppError({
        kind: 'timeout',
        userMessage: 'The request took too long. Check your connection and try again.',
        retryable: true,
        cause: error,
      });
    }
    if (callerSignal?.aborted) {
      throw new AppError({
        kind: 'aborted',
        userMessage: 'The request was cancelled.',
        retryable: false,
        cause: error,
      });
    }
    throw normalizeError(error, { isOffline: isOffline?.() });
  } finally {
    clearTimeout(timer);
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}

/**
 * Factory compatible with Supabase's `global.fetch` option.
 */
export function createFetchWithTimeout(
  defaultOptions: FetchWithTimeoutOptions = {}
): FetchLike {
  return (input, init) => fetchWithTimeout(input, init, defaultOptions);
}
