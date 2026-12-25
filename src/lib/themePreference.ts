import { Platform } from 'react-native';

import type { ThemePreference } from '@/constants/theme';

const THEME_PREFERENCE_KEY = 'triproom:theme:v1';

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

function ensureNativeStorage(): void {
  if (Platform.OS !== 'web') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('expo-sqlite/localStorage/install');
  }
}

/**
 * Reads the saved theme preference synchronously so the root layout applies the
 * user's choice before hiding the splash screen (prevents cold-start theme flash).
 */
export function loadThemePreference(): ThemePreference {
  try {
    ensureNativeStorage();
    if (typeof localStorage === 'undefined') {
      return 'system';
    }
    const stored = localStorage.getItem(THEME_PREFERENCE_KEY);
    return isThemePreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function saveThemePreference(preference: ThemePreference): void {
  try {
    ensureNativeStorage();
    if (typeof localStorage === 'undefined') {
      return;
    }
    localStorage.setItem(THEME_PREFERENCE_KEY, preference);
  } catch {
    // Non-fatal: theme still applies for the active session.
  }
}
