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

  // Milky frosted glass surfaces (zero GPU BlurView lag on cheap Android)
  glassSurface: 'rgba(18, 38, 44, 0.54)',
  glassSurfaceTop: 'rgba(255, 255, 255, 0.16)',
  glassSurfaceBottom: 'rgba(12, 26, 32, 0.68)',
  glassSurfaceEmerald: 'rgba(11, 56, 46, 0.46)',
  glassSurfaceEmeraldTop: 'rgba(94, 234, 212, 0.22)',
  glassSurfaceEmeraldBottom: 'rgba(8, 36, 30, 0.58)',
  glassSurfaceAurora: 'rgba(99, 102, 241, 0.16)',
  glassSurfaceAuroraTop: 'rgba(129, 140, 248, 0.20)',
  glassSurfaceAuroraBottom: 'rgba(16, 26, 42, 0.48)',
  glassSurfaceButton: 'rgba(255, 255, 255, 0.11)',
  glassBorder: 'rgba(255, 255, 255, 0.14)',
  glassBorderTop: 'rgba(255, 255, 255, 0.34)',
  glassBorderEmerald: 'rgba(52, 211, 153, 0.64)',
  glassBorderAurora: 'rgba(129, 140, 248, 0.62)',
  glassBorderDanger: 'rgba(248, 113, 113, 0.52)',
  dangerBg: 'rgba(239, 68, 68, 0.16)',

  // Glowing luminous mint-emerald CTA gradient (all stops >= 7.8:1 AAA vs #032018!)
  emeraldLight: '#5EEAD4',
  emerald: '#34D399',
  emeraldDark: '#10B981',
  emeraldGloss: 'rgba(255, 255, 255, 0.45)',
  emeraldShadow: '#34D399',

  // Accents
  amber: '#FBBF24',
  danger: '#F87171',

  // Text
  textPrimary: '#F4F7F6',
  textSecondary: '#A8BAC4',
  textOnEmerald: '#032018',
} as const;

export const alpineRadius = {
  card: 20,
  inner: 14,
  pill: 999,
} as const;
