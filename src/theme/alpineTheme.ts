/**
 * Alpine Glassmorphism Dark Mode design tokens.
 * Zero side effects; paired with crisp Trail Light Mode in src/constants/theme.ts.
 * Verified against WCAG 2.1 thresholds via scripts/verify-contrast.mjs.
 */
export const alpineColors = {
  // Atmospheric sky / mountain layers
  bgDeep: '#040B0D',
  bgMid: '#071618',
  bgTop: '#0B2226',
  mountainFar: '#0A1E22',
  mountainMid: '#07171A',
  mountainNear: '#040D10',
  ridgeGlow: 'rgba(52, 211, 153, 0.16)',

  // Fast translucent glass surfaces (zero GPU BlurView lag on cheap Android)
  glassSurface: 'rgba(13, 27, 30, 0.72)',
  glassSurfaceEmerald: 'rgba(12, 46, 38, 0.68)',
  glassSurfaceAurora: 'rgba(20, 28, 48, 0.72)',
  glassSurfaceButton: 'rgba(255, 255, 255, 0.08)',
  glassBorder: 'rgba(255, 255, 255, 0.15)',
  glassBorderTop: 'rgba(255, 255, 255, 0.30)',
  glassBorderEmerald: 'rgba(52, 211, 153, 0.50)',
  glassBorderAurora: 'rgba(129, 140, 248, 0.50)',
  glassBorderDanger: 'rgba(248, 113, 113, 0.50)',
  dangerBg: 'rgba(239, 68, 68, 0.16)',

  // Accents
  emerald: '#34D399',
  emeraldLight: '#5EEAD4',
  emeraldDark: '#10B981',
  amber: '#FBBF24',
  danger: '#F87171',

  // Text
  textPrimary: '#F4F7F6',
  textSecondary: '#A8BAC4',
  textOnEmerald: '#04221B',
} as const;

export const alpineRadius = {
  card: 20,
  inner: 14,
  pill: 999,
} as const;
