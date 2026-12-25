import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type { ProfileRow, UserPrivateDetailsRow } from '@/types/database';
import { normalizeUpiId, normalizeUsername } from './validation';

const PROFILE_COLUMNS = 'id, username, display_name, avatar_path, created_at, updated_at';
const PRIVATE_COLUMNS = 'user_id, upi_id, updated_at';

export const profileQueryKeys = {
  profile: (userId: string) => ['profile', userId] as const,
  privateDetails: (userId: string) => ['user_private_details', userId] as const,
};

function getPgCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

export function mapProfileWriteError(error: unknown, isOffline: boolean): AppError {
  const code = getPgCode(error);
  if (code === '23505') {
    return new AppError({
      kind: 'http',
      status: 409,
      userMessage: 'That username is already taken. Try another one.',
      retryable: false,
      cause: error,
    });
  }
  if (code === '23514') {
    return new AppError({
      kind: 'http',
      status: 400,
      userMessage: 'Please check your username, display name, and UPI ID format.',
      retryable: false,
      cause: error,
    });
  }
  return normalizeError(error, { isOffline });
}

/**
 * Fetches the authenticated user's profile row.
 * Returns `null` ONLY when the server responds cleanly with no matching row.
 * Throws normalized AppError on network/timeout/offline/HTTP failures so the UI
 * never mistakenly sends an existing user into onboarding.
 */
export async function fetchMyProfile(
  userId: string,
  signal?: AbortSignal
): Promise<ProfileRow | null> {
  if (!supabase) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Supabase is not configured yet.',
      retryable: false,
    });
  }

  let query = supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('id', userId);

  if (signal) {
    query = query.abortSignal(signal);
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    throw normalizeError(error);
  }
  return data;
}

export async function fetchMyPrivateDetails(
  userId: string,
  signal?: AbortSignal
): Promise<UserPrivateDetailsRow | null> {
  if (!supabase) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Supabase is not configured yet.',
      retryable: false,
    });
  }

  let query = supabase
    .from('user_private_details')
    .select(PRIVATE_COLUMNS)
    .eq('user_id', userId);

  if (signal) {
    query = query.abortSignal(signal);
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    throw normalizeError(error);
  }
  return data;
}

/**
 * Creates a user's initial profile row and optional private UPI details.
 * Non-idempotent create: never auto-retry on timeout/network failure.
 */
export async function createMyProfile(input: {
  userId: string;
  username: string;
  displayName: string;
  avatarPath: string | null;
  upiId: string;
  isOffline: boolean;
}): Promise<{ profile: ProfileRow; privateDetails: UserPrivateDetailsRow | null }> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to save your profile.',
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

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .insert({
      id: input.userId,
      username: normalizeUsername(input.username),
      display_name: input.displayName.trim(),
      avatar_path: input.avatarPath,
    })
    .select(PROFILE_COLUMNS)
    .single();

  if (profileError) {
    throw mapProfileWriteError(profileError, input.isOffline);
  }

  const normalizedUpi = normalizeUpiId(input.upiId);
  let privateDetails: UserPrivateDetailsRow | null = null;

  if (normalizedUpi !== null) {
    const { data, error: privateError } = await supabase
      .from('user_private_details')
      .upsert(
        {
          user_id: input.userId,
          upi_id: normalizedUpi,
        },
        { onConflict: 'user_id' }
      )
      .select(PRIVATE_COLUMNS)
      .single();

    if (privateError) {
      throw mapProfileWriteError(privateError, input.isOffline);
    }
    privateDetails = data;
  }

  return { profile, privateDetails };
}

export async function updateMyProfile(input: {
  userId: string;
  displayName: string;
  avatarPath: string | null;
  upiId: string;
  isOffline: boolean;
}): Promise<{ profile: ProfileRow; privateDetails: UserPrivateDetailsRow }> {
  if (input.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to update your profile.',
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

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .update({
      display_name: input.displayName.trim(),
      avatar_path: input.avatarPath,
    })
    .eq('id', input.userId)
    .select(PROFILE_COLUMNS)
    .single();

  if (profileError) {
    throw mapProfileWriteError(profileError, input.isOffline);
  }

  const { data: privateDetails, error: privateError } = await supabase
    .from('user_private_details')
    .upsert(
      {
        user_id: input.userId,
        upi_id: normalizeUpiId(input.upiId),
      },
      { onConflict: 'user_id' }
    )
    .select(PRIVATE_COLUMNS)
    .single();

  if (privateError) {
    throw mapProfileWriteError(privateError, input.isOffline);
  }

  return { profile, privateDetails };
}
