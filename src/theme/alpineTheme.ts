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
  glassSurface: 'rgba(18, 36, 40, 0.44)',
  glassSurfaceTop: 'rgba(255, 255, 255, 0.13)',
  glassSurfaceBottom: 'rgba(18, 36, 40, 0.52)',
  glassSurfaceEmerald: 'rgba(12, 54, 44, 0.52)',
  glassSurfaceEmeraldTop: 'rgba(52, 211, 153, 0.16)',
  glassSurfaceEmeraldBottom: 'rgba(10, 42, 35, 0.58)',
  glassSurfaceAurora: 'rgba(20, 30, 52, 0.52)',
  glassSurfaceAuroraTop: 'rgba(129, 140, 248, 0.18)',
  glassSurfaceAuroraBottom: 'rgba(16, 26, 42, 0.58)',
  glassSurfaceButton: 'rgba(255, 255, 255, 0.10)',
  glassBorder: 'rgba(255, 255, 255, 0.12)',
  glassBorderTop: 'rgba(255, 255, 255, 0.28)',
  glassBorderEmerald: 'rgba(52, 211, 153, 0.48)',
  glassBorderAurora: 'rgba(129, 140, 248, 0.52)',
  glassBorderDanger: 'rgba(248, 113, 113, 0.50)',
  dangerBg: 'rgba(239, 68, 68, 0.16)',

  // Deep luminous aurora emerald-teal CTA gradient (all stops >= 4.87:1 vs #FFFFFF!)
  emerald: '#0E6F5B',
  emeraldLight: '#128067',
  emeraldDark: '#0A5848',
  emeraldGloss: 'rgba(255, 255, 255, 0.35)',
  emeraldShadow: '#129476',

  // Accents
  amber: '#FBBF24',
  danger: '#F87171',

  // Text
  textPrimary: '#F4F7F6',
  textSecondary: '#A8BAC4',
  textOnEmerald: '#FFFFFF',
} as const;

export const alpineRadius = {
  card: 20,
  inner: 14,
  pill: 999,
} as const;
