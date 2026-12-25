import { DarkTheme, DefaultTheme, type Theme } from 'expo-router';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const TOUCH_TARGET_MIN = 48;

export interface TrailPalette {
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  owed: string;
  owedForeground: string;
  destructive: string;
  destructiveForeground: string;
  border: string;
  inputBorder: string;
  disabled: string;
  disabledForeground: string;
  ring: string;
}

/**
 * Trail color system — Direction A (Field Ledger).
 * Contrast ratios are verified by `node scripts/verify-contrast.mjs`.
 */
export const TRAIL_COLORS: Record<ResolvedTheme, TrailPalette> = {
  light: {
    background: '#F7F5F0',
    foreground: '#1A1E1B',
    card: '#FFFFFF',
    cardForeground: '#1A1E1B',
    primary: '#1F5A3D',
    primaryForeground: '#FFFFFF',
    secondary: '#E7E3D9',
    secondaryForeground: '#1A1E1B',
    muted: '#EFECE4',
    mutedForeground: '#535B55',
    owed: '#B84A0D',
    owedForeground: '#FFFFFF',
    destructive: '#B42318',
    destructiveForeground: '#FFFFFF',
    border: '#D8D4C9',
    inputBorder: '#878E87',
    disabled: '#E7E3D9',
    disabledForeground: '#6B726D',
    ring: '#1F5A3D',
  },
  dark: {
    background: '#121614',
    foreground: '#F0EFEA',
    card: '#1B211E',
    cardForeground: '#F0EFEA',
    primary: '#4FA879',
    primaryForeground: '#0E1B14',
    secondary: '#252D29',
    secondaryForeground: '#F0EFEA',
    muted: '#1F2622',
    mutedForeground: '#A6B0AA',
    owed: '#F5934D',
    owedForeground: '#1F1208',
    destructive: '#F06A5E',
    destructiveForeground: '#1F0C0A',
    border: '#2F3934',
    inputBorder: '#66756D',
    disabled: '#252D29',
    disabledForeground: '#8A948E',
    ring: '#4FA879',
  },
};

export const NAV_THEME: Record<ResolvedTheme, Theme> = {
  light: {
    ...DefaultTheme,
    dark: false,
    colors: {
      ...DefaultTheme.colors,
      primary: TRAIL_COLORS.light.primary,
      background: TRAIL_COLORS.light.background,
      card: TRAIL_COLORS.light.card,
      text: TRAIL_COLORS.light.foreground,
      border: TRAIL_COLORS.light.border,
      notification: TRAIL_COLORS.light.owed,
    },
  },
  dark: {
    ...DarkTheme,
    dark: true,
    colors: {
      ...DarkTheme.colors,
      primary: TRAIL_COLORS.dark.primary,
      background: TRAIL_COLORS.dark.background,
      card: TRAIL_COLORS.dark.card,
      text: TRAIL_COLORS.dark.foreground,
      border: TRAIL_COLORS.dark.border,
      notification: TRAIL_COLORS.dark.owed,
    },
  },
};
