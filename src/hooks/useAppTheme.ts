import { useCallback, useEffect, useState } from 'react';
import { Appearance, useColorScheme } from 'react-native';
import * as SystemUI from 'expo-system-ui';
import { Uniwind, useUniwind } from 'uniwind';

import {
  TRAIL_COLORS,
  type ResolvedTheme,
  type ThemePreference,
} from '@/constants/theme';
import { loadThemePreference, saveThemePreference } from '@/lib/themePreference';

/**
 * Applies the user's saved theme preference immediately on module load
 * (before the first frame paints) so cold restarts do not flash the wrong theme.
 */
export function applySavedThemePreferenceSync(): ThemePreference {
  const saved = loadThemePreference();
  Uniwind.setTheme(saved);
  return saved;
}

export function useAppTheme() {
  const systemScheme = useColorScheme();
  const { theme } = useUniwind();
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    loadThemePreference()
  );

  const resolvedTheme: ResolvedTheme =
    theme === 'dark' || (theme !== 'light' && systemScheme === 'dark')
      ? 'dark'
      : 'light';

  const colors = TRAIL_COLORS[resolvedTheme];

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background).catch(() => {});
  }, [colors.background]);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    saveThemePreference(next);
    Uniwind.setTheme(next);

    const nextResolved: ResolvedTheme =
      next === 'system'
        ? Appearance.getColorScheme() === 'dark'
          ? 'dark'
          : 'light'
        : next;
    void SystemUI.setBackgroundColorAsync(TRAIL_COLORS[nextResolved].background).catch(
      () => {}
    );
  }, []);

  return {
    preference,
    resolvedTheme,
    isDark: resolvedTheme === 'dark',
    colors,
    setPreference,
  };
}
