import { AppState, Platform } from 'react-native';
import 'react-native-url-polyfill/auto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import NetInfo from '@react-native-community/netinfo';

import type { Database } from '@/types/database';
import { supabaseEnv } from './env';
import { createFetchWithTimeout, DEFAULT_REQUEST_TIMEOUT_MS } from './fetchWithTimeout';

/**
 * Installs expo-sqlite's synchronous `localStorage` polyfill on native platforms.
 *
 * SECURITY NOTICE:
 * `expo-sqlite` `localStorage` is NOT encrypted at rest. Auth tokens and session
 * records stored here rely on OS app-sandbox isolation only. Do NOT assume encryption
 * at rest; evaluate `expo-secure-store` or encrypted DB options in Phase 1 if your
 * threat model requires hardware-backed encryption.
 *
 * SESSION LIFECYCLE (for Phase 1 wiring):
 * 1. Persistent login: `persistSession: true`, `autoRefreshToken: true`, `storage: localStorage`.
 * 2. Foreground/background refresh: call `registerSupabaseAppStateRefresh()` once in root layout
 *    so `startAutoRefresh()` runs when `AppState` is `active` and `stopAutoRefresh()` otherwise.
 * 3. Logout cleanup (including offline logout): call `supabase.auth.signOut()`, immediately run
 *    `clearUserCache(queryClient, userId)` to wipe in-memory + persisted user-scoped query caches,
 *    and reset the active query scope so the next account can never restore prior data.
 */
if (Platform.OS !== 'web') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('expo-sqlite/localStorage/install');
}

let lastKnownOffline = false;
let networkUnsubscribe: (() => void) | null = null;

function ensureNetworkTracker(): void {
  if (networkUnsubscribe) return;
  networkUnsubscribe = NetInfo.addEventListener((state) => {
    lastKnownOffline = state.isConnected === false || state.isInternetReachable === false;
  });
}

function getStorageAdapter() {
  if (typeof localStorage === 'undefined') {
    return undefined;
  }
  return localStorage;
}

export const supabase: SupabaseClient<Database> | null = (() => {
  if (supabaseEnv.status !== 'configured') {
    return null;
  }

  ensureNetworkTracker();

  return createClient<Database>(supabaseEnv.url, supabaseEnv.publishableKey, {
    auth: {
      storage: getStorageAdapter(),
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
    global: {
      fetch: createFetchWithTimeout({
        timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        isOffline: () => lastKnownOffline,
      }),
    },
  });
})();

/**
 * Starts Supabase token auto-refresh while the app is foregrounded and stops it
 * when backgrounded/inactive. Returns an idempotent cleanup function.
 */
export function registerSupabaseAppStateRefresh(): () => void {
  if (!supabase || Platform.OS === 'web') {
    return () => {};
  }

  if (AppState.currentState === 'active') {
    supabase.auth.startAutoRefresh();
  }

  const subscription = AppState.addEventListener('change', (nextState) => {
    if (!supabase) return;
    if (nextState === 'active') {
      supabase.auth.startAutoRefresh();
    } else {
      supabase.auth.stopAutoRefresh();
    }
  });

  return () => {
    subscription.remove();
    supabase?.auth.stopAutoRefresh();
  };
}
