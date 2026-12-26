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

  // Unified milky frosted alpine glass overlay (over expo-blur BlurView, NO BLACK!)
  glassSurface: 'rgba(110, 148, 160, 0.14)',
  glassSurfaceTop: 'rgba(210, 232, 240, 0.16)',
  glassSurfaceMid: 'rgba(110, 148, 160, 0.14)',
  glassSurfaceBottom: 'rgba(38, 64, 74, 0.28)',
  glassSurfaceEmerald: 'rgba(52, 211, 153, 0.14)',
  glassSurfaceEmeraldTop: 'rgba(52, 211, 153, 0.14)',
  glassSurfaceEmeraldBottom: 'rgba(16, 185, 129, 0.08)',
  glassSurfaceAurora: 'rgba(110, 148, 160, 0.14)',
  glassSurfaceAuroraTop: 'rgba(210, 232, 240, 0.16)',
  glassSurfaceAuroraBottom: 'rgba(38, 64, 74, 0.28)',
  glassSurfaceInner: 'rgba(255, 255, 255, 0.12)',
  glassSurfaceButton: 'rgba(255, 255, 255, 0.12)',
  glassBorder: 'rgba(255, 255, 255, 0.18)',
  glassBorderTop: 'rgba(255, 255, 255, 0.32)',
  glassBorderInner: 'rgba(255, 255, 255, 0.22)',
  glassBorderButton: 'rgba(255, 255, 255, 0.22)',
  glassBorderEmerald: 'rgba(52, 211, 153, 0.48)',
  glassBorderAurora: 'rgba(255, 255, 255, 0.22)',
  glassBorderDanger: 'rgba(248, 113, 113, 0.54)',
  dangerBg: 'rgba(239, 68, 68, 0.18)',

  // Glassmorphic mint-to-emerald CTA gradient (expo-linear-gradient)
  emeraldLight: '#4C9A82',
  emerald: '#5BB898',
  emeraldDark: '#6BD3B0',
  emeraldBorder: 'rgba(214, 255, 240, 0.45)',
  emeraldGloss: 'rgba(255, 255, 255, 0.45)',
  emeraldShadow: '#6BD3B0',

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
