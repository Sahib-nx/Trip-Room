export type AppErrorKind =
  | 'aborted'
  | 'offline'
  | 'timeout'
  | 'http'
  | 'network'
  | 'unknown';

export interface AppErrorOptions {
  kind: AppErrorKind;
  userMessage: string;
  status?: number;
  retryable: boolean;
  cause?: unknown;
}

export class AppError extends Error {
  readonly kind: AppErrorKind;
  readonly userMessage: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(options: AppErrorOptions) {
    super(options.userMessage, options.cause ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.kind = options.kind;
    this.userMessage = options.userMessage;
    this.status = options.status;
    this.retryable = options.retryable;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('status' in error && typeof error.status === 'number') {
    return error.status;
  }
  if ('statusCode' in error && typeof error.statusCode === 'number') {
    return error.statusCode;
  }
  return undefined;
}

function getErrorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string') {
    return error.name;
  }
  return '';
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return '';
}

/**
 * Normalizes any thrown error into a plain-language AppError suitable for UI display
 * and deterministic retry decisions.
 */
export function normalizeError(
  error: unknown,
  context: { isOffline?: boolean } = {}
): AppError {
  if (isAppError(error)) {
    return error;
  }

  if (context.isOffline) {
    return new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Check your connection and try again.',
      retryable: false,
      cause: error,
    });
  }

  const name = getErrorName(error);
  const message = getErrorMessage(error);
  const status = getHttpStatus(error);

  if (name === 'TimeoutError') {
    return new AppError({
      kind: 'timeout',
      userMessage: 'The request took too long. Check your connection and try again.',
      retryable: true,
      cause: error,
    });
  }

  if (name === 'AbortError') {
    return new AppError({
      kind: 'aborted',
      userMessage: 'The request was cancelled.',
      retryable: false,
      cause: error,
    });
  }

  if (typeof status === 'number' && status >= 400) {
    const isClientError = status >= 400 && status < 500;
    const isTransientServer = status === 502 || status === 503 || status === 504 || status === 500;
    return new AppError({
      kind: 'http',
      status,
      userMessage: isClientError
        ? status === 401 || status === 403
          ? 'You do not have permission to perform this action.'
          : status === 404
            ? 'We could not find what you were looking for.'
            : 'The request could not be completed. Please check your input and try again.'
        : 'The server is having trouble right now. Please try again shortly.',
      retryable: isTransientServer,
      cause: error,
    });
  }

  const lower = message.toLowerCase();
  if (
    lower.includes('network request failed') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('internet connection appears to be offline')
  ) {
    return new AppError({
      kind: 'network',
      userMessage: 'Could not reach the server. Check your internet connection and try again.',
      retryable: true,
      cause: error,
    });
  }

  return new AppError({
    kind: 'unknown',
    userMessage: 'Something went wrong. Please try again.',
    retryable: false,
    cause: error,
  });
}

export interface RetryPolicyOptions {
  /**
   * Set to false for non-idempotent creates (e.g. adding an expense without an idempotency key)
   * so a timeout or flaky network never causes a duplicate write.
   */
  isIdempotent?: boolean;
  /** Maximum retries for eligible transient errors. Defaults to 1. */
  maxRetries?: number;
}

/**
 * Shared retry rule:
 * - Never retry aborts, offline errors, or HTTP 4xx errors.
 * - Never auto-retry non-idempotent creates unless guaranteed duplicate-safe.
 * - At most 1 retry by default for transient 5xx, network, or timeout errors.
 */
export function shouldRetryRequest(
  failureCount: number,
  error: unknown,
  options: RetryPolicyOptions = {}
): boolean {
  const { isIdempotent = true, maxRetries = 1 } = options;

  if (!isIdempotent) return false;
  if (failureCount >= maxRetries) return false;

  const normalized = normalizeError(error);
  if (
    normalized.kind === 'aborted' ||
    normalized.kind === 'offline' ||
    normalized.kind === 'unknown'
  ) {
    return false;
  }

  if (normalized.kind === 'http' && normalized.status !== undefined && normalized.status < 500) {
    return false;
  }

  return normalized.retryable;
}
