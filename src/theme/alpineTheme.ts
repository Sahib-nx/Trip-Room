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

  // Milky frosted seafoam-teal glass surfaces (brighter than sky, zero BlurView lag on Android)
  glassSurface: 'rgba(130, 195, 185, 0.14)',
  glassSurfaceTop: 'rgba(255, 255, 255, 0.20)',
  glassSurfaceBottom: 'rgba(16, 44, 48, 0.38)',
  glassSurfaceEmerald: 'rgba(22, 92, 76, 0.38)',
  glassSurfaceEmeraldTop: 'rgba(94, 234, 212, 0.20)',
  glassSurfaceEmeraldBottom: 'rgba(10, 44, 38, 0.42)',
  glassSurfaceAurora: 'rgba(99, 102, 241, 0.16)',
  glassSurfaceAuroraTop: 'rgba(129, 140, 248, 0.20)',
  glassSurfaceAuroraBottom: 'rgba(16, 28, 44, 0.38)',
  glassSurfaceButton: 'rgba(255, 255, 255, 0.16)',
  glassBorder: 'rgba(255, 255, 255, 0.24)',
  glassBorderTop: 'rgba(255, 255, 255, 0.48)',
  glassBorderButton: 'rgba(255, 255, 255, 0.30)',
  glassBorderEmerald: 'rgba(110, 231, 183, 0.58)',
  glassBorderAurora: 'rgba(129, 140, 248, 0.60)',
  glassBorderDanger: 'rgba(248, 113, 113, 0.54)',
  dangerBg: 'rgba(239, 68, 68, 0.18)',

  // Calm frosted jade-emerald CTA gradient (all stops >= 4.84:1 AA vs #FFFFFF!)
  emeraldLight: '#297F6B',
  emerald: '#247D6A',
  emeraldDark: '#1E6E5D',
  emeraldBorder: 'rgba(167, 243, 208, 0.68)',
  emeraldGloss: 'rgba(255, 255, 255, 0.50)',
  emeraldShadow: '#34D399',

  // Accents
  amber: '#FBBF24',
  danger: '#F87171',

  // Text
  textPrimary: '#F4F7F6',
  textSecondary: '#B6C7D0',
  textOnEmerald: '#FFFFFF',
} as const;

export const alpineRadius = {
  card: 20,
  inner: 14,
  pill: 999,
} as const;
