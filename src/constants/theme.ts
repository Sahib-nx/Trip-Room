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
    background: '#040B0D',
    foreground: '#F4F7F6',
    card: '#0F1D20',
    cardForeground: '#F4F7F6',
    primary: '#34D399',
    primaryForeground: '#04221B',
    secondary: '#13282C',
    secondaryForeground: '#E8F0EE',
    muted: '#102226',
    mutedForeground: '#A8BAC4',
    owed: '#FBBF24',
    owedForeground: '#1F1402',
    destructive: '#F87171',
    destructiveForeground: '#220606',
    border: '#263B40',
    inputBorder: '#5F7D85',
    disabled: '#162629',
    disabledForeground: '#849BA3',
    ring: '#34D399',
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
