import {
  GoogleSignin,
  isErrorWithCode,
  isSuccessResponse,
  statusCodes,
} from '@react-native-google-signin/google-signin';

import { googleAuthEnv } from '@/lib/env';
import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';

let configuredForClientId: string | null = null;

function ensureGoogleConfigured(): void {
  if (googleAuthEnv.status !== 'configured') {
    throw new AppError({
      kind: 'unknown',
      userMessage: googleAuthEnv.message,
      retryable: false,
    });
  }

  if (configuredForClientId === googleAuthEnv.webClientId) {
    return;
  }

  GoogleSignin.configure({
    webClientId: googleAuthEnv.webClientId,
    scopes: ['profile', 'email'],
  });
  configuredForClientId = googleAuthEnv.webClientId;
}

export interface GoogleSignInOutcome {
  cancelled: boolean;
}

/**
 * Signs in natively with Google and exchanges the ID token with Supabase Auth.
 * Requires a development build or release APK (not supported in Expo Go).
 */
export async function signInWithGoogle(options: { isOffline: boolean }): Promise<GoogleSignInOutcome> {
  if (options.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Connect to the internet to sign in with Google.',
      retryable: false,
    });
  }

  if (!supabase) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Supabase is not configured yet. Check your .env file.',
      retryable: false,
    });
  }

  ensureGoogleConfigured();

  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const response = await GoogleSignin.signIn();

    if (!isSuccessResponse(response)) {
      return { cancelled: true };
    }

    const idToken = response.data.idToken;
    if (!idToken) {
      throw new AppError({
        kind: 'unknown',
        userMessage: 'Google did not return a sign-in token. Please try again.',
        retryable: false,
      });
    }

    const { error } = await supabase.auth.signInWithIdToken({
      provider: 'google',
      token: idToken,
    });

    if (error) {
      throw normalizeError(error, { isOffline: options.isOffline });
    }

    return { cancelled: false };
  } catch (error) {
    if (isErrorWithCode(error)) {
      if (error.code === statusCodes.SIGN_IN_CANCELLED) {
        return { cancelled: true };
      }
      if (error.code === statusCodes.IN_PROGRESS) {
        return { cancelled: true };
      }
      if (error.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        throw new AppError({
          kind: 'unknown',
          userMessage: 'Google Play Services is not available on this device.',
          retryable: false,
          cause: error,
        });
      }
      if (error.code === '10' || error.message?.includes('DEVELOPER_ERROR')) {
        throw new AppError({
          kind: 'unknown',
          userMessage:
            'Google sign-in is misconfigured for this build. Check your Android SHA-1 fingerprint and Web Client ID.',
          retryable: false,
          cause: error,
        });
      }
    }

    throw normalizeError(error, { isOffline: options.isOffline });
  }
}

/**
 * Best-effort Google Sign-In session cleanup during logout.
 * Safe to invoke while offline.
 */
export async function signOutGoogle(): Promise<void> {
  try {
    if (googleAuthEnv.status !== 'configured') return;
    ensureGoogleConfigured();
    await GoogleSignin.signOut();
  } catch {
    // Non-fatal: Supabase session & local caches are cleared separately.
  }
}
