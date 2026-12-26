import React, { createContext, memo, useContext, type ComponentRef, type RefObject } from 'react';
import { BlurTargetView, BlurView } from 'expo-blur';
import { Image } from 'expo-image';
import { LinearGradient as ExpoLinearGradient } from 'expo-linear-gradient';
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';

import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { alpineColors, alpineRadius } from '@/theme/alpineTheme';
import { Text } from './ui/text';

const ALPINE_BG_IMAGE = require('../../assets/images/alpine-bg.jpg');

/**
 * Memoized photorealistic Alpine night wallpaper backdrop (dark mode only).
 * - 100% local compressed asset (61 KB) — instant 0 ms load, works offline, zero network wait
 * - Razor-sharp peaks & pines (NO blurRadius) with twilight scrim + upper emerald aurora glow
 */
const AlpineBackdropLayer = memo(function AlpineBackdropLayer() {
  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      <Image
        source={ALPINE_BG_IMAGE}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        transition={0}
      />
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={StyleSheet.absoluteFill}
      >
        <Defs>
          <LinearGradient id="alpScrim" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#06181E" stopOpacity="0.18" />
            <Stop offset="45%" stopColor="#06181E" stopOpacity="0.04" />
            <Stop offset="100%" stopColor="#040C10" stopOpacity="0.42" />
          </LinearGradient>
          <RadialGradient id="alpAuroraGlow" cx="56%" cy="22%" rx="68%" ry="42%">
            <Stop offset="0%" stopColor="#2DD4BF" stopOpacity="0.28" />
            <Stop offset="55%" stopColor="#14B8A6" stopOpacity="0.12" />
            <Stop offset="100%" stopColor="#06181E" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#alpScrim)" />
        <Rect x="0" y="0" width="100" height="100" fill="url(#alpAuroraGlow)" />
      </Svg>
    </View>
  );
});

export interface AlpineBackgroundProps extends ViewProps {
  children: React.ReactNode;
  className?: string;
  /** Optional ref for `<BlurTargetView>` wrapping ONLY the background layer (Android blur). */
  blurTargetRef?: RefObject<ComponentRef<typeof View> | null>;
}

/**
 * Root screen wrapper:
 * - Light mode: crisp Trail off-white (`#F7F5F0`), zero overhead.
 * - Dark mode: sharp night alpine wallpaper + emerald aurora glow.
 *   When `blurTargetRef` is supplied, ONLY the background is wrapped in `BlurTargetView`;
 *   all children (cards, headers, tabs) stay outside it.
 */
export function AlpineBackground({
  children,
  className,
  style,
  blurTargetRef,
  ...props
}: AlpineBackgroundProps) {
  const { isDark, colors } = useAppTheme();

  return (
    <View
      style={[{ flex: 1, backgroundColor: colors.background }, style]}
      className={cn('flex-1', className)}
      {...props}
    >
      {isDark ? (
        blurTargetRef ? (
          <BlurTargetView
            ref={blurTargetRef}
            pointerEvents="none"
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            style={StyleSheet.absoluteFill}
          >
            <AlpineBackdropLayer />
          </BlurTargetView>
        ) : (
          <AlpineBackdropLayer />
        )
      ) : null}
      {children}
    </View>
  );
}

export type GlassCardVariant = 'default' | 'emerald' | 'aurora';

/**
 * Reusable milky frosted glass background layers (real `expo-blur` BlurView +
 * cool-slate milky tint gradient). Placed inside an `overflow: 'hidden'` container.
 * Do NOT nest inside another `<GlassSurface>` (use `innerGlassStyle` for inner pills/buttons).
 */
/**
 * Tracks whether we are already inside a `<GlassSurface>` so nested elements
 * (e.g. `Button variant="outline"` inside a `<Card>`) automatically downgrade to
 * a lightweight frosted fill instead of nesting a second `BlurView`.
 */
export const InsideGlassContext = createContext(false);

export const GlassBlurFill = memo(function GlassBlurFill({
  variant = 'default',
}: {
  variant?: GlassCardVariant;
}) {
  const isNested = useContext(InsideGlassContext);

  const colors =
    variant === 'emerald'
      ? (['rgba(52, 211, 153, 0.14)', 'rgba(16, 185, 129, 0.08)'] as const)
      : ([
          'rgba(210, 232, 240, 0.16)',
          'rgba(110, 148, 160, 0.14)',
          'rgba(38, 64, 74, 0.28)',
        ] as const);

  if (isNested) {
    return (
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor:
              variant === 'emerald'
                ? 'rgba(52, 211, 153, 0.14)'
                : 'rgba(255, 255, 255, 0.12)',
          },
        ]}
      />
    );
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <BlurView
        intensity={28}
        tint="dark"
        experimentalBlurMethod="dimezisBlurView"
        style={StyleSheet.absoluteFill}
      />
      <ExpoLinearGradient
        colors={colors}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});

/**
 * Legacy alias kept cleanly wired to the new unified milky frosted gradient.
 */
export const GlassSheenFill = GlassBlurFill;

/**
 * Crisp 1px top-edge specular highlight kept minimal since borders handle the rim.
 */
export const GlassSpecularEdge = memo(function GlassSpecularEdge({
  variant = 'default',
}: {
  variant?: GlassCardVariant;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        styles.specularTop,
        {
          backgroundColor:
            variant === 'emerald'
              ? 'rgba(167, 243, 208, 0.42)'
              : 'rgba(255, 255, 255, 0.28)',
        },
      ]}
    />
  );
});

/**
 * Lightweight frosted fill style for elements INSIDE a `<GlassSurface>` (no nested BlurView!).
 */
export const innerGlassStyle: ViewStyle = {
  backgroundColor: 'rgba(255, 255, 255, 0.12)',
  borderWidth: 1,
  borderColor: 'rgba(255, 255, 255, 0.22)',
  borderTopColor: 'rgba(255, 255, 255, 0.34)',
};

export interface GlassSurfaceProps extends ViewProps {
  children: React.ReactNode;
  variant?: GlassCardVariant;
  borderRadius?: number;
  className?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * ONE unified frosted glass container across the entire app (dark mode only;
 * renders a plain View in light mode so Trail Light stays crisp & fast):
 * - Real `expo-blur` BlurView (intensity 28, tint "dark", dimezisBlurView)
 * - Web `backdropFilter: 'blur(20px) saturate(140%)'`
 * - Milky frosted ice tint overlay (NO flat black, NO clear transparent box)
 * - Specular glass border (0.18 sides/bottom, 0.32 top; emerald glow variant supported)
 */
export function GlassSurface({
  children,
  variant = 'default',
  borderRadius = alpineRadius.card,
  className,
  style,
  ...props
}: GlassSurfaceProps) {
  const { isDark } = useAppTheme();

  if (!isDark) {
    return (
      <View className={className} style={style} {...props}>
        {children}
      </View>
    );
  }

  const borderColor =
    variant === 'emerald'
      ? 'rgba(52, 211, 153, 0.48)'
      : variant === 'aurora'
        ? 'rgba(255, 255, 255, 0.22)'
        : 'rgba(255, 255, 255, 0.18)';

  const borderTopColor =
    variant === 'emerald'
      ? 'rgba(167, 243, 208, 0.65)'
      : 'rgba(255, 255, 255, 0.32)';

  return (
    <View
      style={[
        {
          borderRadius,
          borderWidth: 1,
          borderColor,
          borderTopColor,
          overflow: 'hidden',
        },
        Platform.OS === 'web' && (styles.webFrostedGlass as ViewStyle),
        style,
      ]}
      className={className}
      {...props}
    >
      <GlassBlurFill variant={variant} />
      <InsideGlassContext.Provider value={true}>
        {children}
      </InsideGlassContext.Provider>
    </View>
  );
}

/**
 * Glassmorphic mint-to-emerald button background powered by `expo-linear-gradient`.
 * Colors: ['#4C9A82', '#5BB898', '#6BD3B0'], start (0,0) -> end (1,1).
 */
export const AuroraEmeraldPillFill = memo(function AuroraEmeraldPillFill() {
  return (
    <ExpoLinearGradient
      pointerEvents="none"
      colors={[alpineColors.emeraldLight, alpineColors.emerald, alpineColors.emeraldDark]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={StyleSheet.absoluteFill}
    />
  );
});

export interface GlassCardProps extends ViewProps {
  children: React.ReactNode;
  variant?: GlassCardVariant;
  className?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Unified milky frosted glass surface card:
 * - Light mode: crisp flat Field Ledger card (`bg-card border-border`).
 * - Dark mode: real `expo-blur` BlurView + milky ice tint + specular top border.
 */
export function GlassCard({
  children,
  variant = 'default',
  className,
  style,
  ...props
}: GlassCardProps) {
  const { isDark } = useAppTheme();

  if (!isDark) {
    return (
      <View
        className={cn(
          'rounded-xl border bg-card p-4',
          variant === 'emerald' ? 'border-primary' : 'border-border',
          className
        )}
        style={style}
        {...props}
      >
        {children}
      </View>
    );
  }

  return (
    <GlassSurface
      variant={variant}
      borderRadius={alpineRadius.card}
      className={cn('p-4', className)}
      style={style}
      {...props}
    >
      {children}
    </GlassSurface>
  );
}

export interface EmeraldButtonProps extends Omit<PressableProps, 'children'> {
  title: string;
  icon?: React.ReactNode;
  className?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Glassmorphic mint-to-emerald pill primary CTA using `expo-linear-gradient`.
 */
export function EmeraldButton({
  title,
  onPress,
  icon,
  disabled,
  className,
  style,
  ...props
}: EmeraldButtonProps) {
  return (
    <View style={[styles.emeraldShadowWrap, disabled && { opacity: 0.55 }, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: Boolean(disabled) }}
        disabled={disabled}
        onPress={onPress}
        android_ripple={
          Platform.OS === 'android' ? { color: 'rgba(255,255,255,0.22)' } : undefined
        }
        style={({ pressed }) => [
          styles.emeraldPill,
          pressed && !disabled && { opacity: 0.88 },
        ]}
        className={cn('min-h-12 flex-row items-center justify-center gap-2 px-5 py-3', className)}
        {...props}
      >
        <AuroraEmeraldPillFill />
        <View style={{ position: 'relative', zIndex: 1 }} className="flex-row items-center gap-2">
          {icon}
          <Text
            style={{ color: alpineColors.textOnEmerald, fontWeight: '600' }}
            className="text-base leading-5"
          >
            {title}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

export interface GlassButtonProps extends Omit<PressableProps, 'children'> {
  title: string;
  icon?: React.ReactNode;
  variant?: 'default' | 'danger';
  className?: string;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}

/**
 * Secondary / danger frosted glass pill button.
 */
export function GlassButton({
  title,
  onPress,
  icon,
  variant = 'default',
  disabled,
  className,
  style,
  textStyle,
  ...props
}: GlassButtonProps) {
  const { isDark } = useAppTheme();
  const isDanger = variant === 'danger';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={
        Platform.OS === 'android' ? { color: 'rgba(255,255,255,0.16)' } : undefined
      }
      style={({ pressed }) => [
        isDark && (isDanger ? styles.darkGlassBtnDanger : styles.darkGlassBtn),
        disabled && { opacity: 0.55 },
        pressed && !disabled && { opacity: 0.82 },
        style,
      ]}
      className={cn(
        'min-h-12 flex-row items-center justify-center gap-2 rounded-full border px-4 py-3',
        !isDark && (isDanger ? 'border-destructive bg-destructive' : 'border-input bg-card'),
        className
      )}
      {...props}
    >
      {icon}
      <Text
        style={textStyle}
        className={cn(
          'text-sm font-semibold leading-5',
          isDark
            ? isDanger
              ? 'text-destructive'
              : 'text-foreground'
            : isDanger
              ? 'text-destructive-foreground'
              : 'text-foreground'
        )}
      >
        {title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  darkGlassOuter: {
    borderRadius: alpineRadius.card,
    borderWidth: 1,
    overflow: 'hidden',
  },
  webFrostedGlass: {
    backdropFilter: 'blur(20px) saturate(140%)',
    WebkitBackdropFilter: 'blur(20px) saturate(140%)',
  } as unknown as ViewStyle,
  specularTop: {
    position: 'absolute',
    top: 0,
    left: 14,
    right: 14,
    height: 1,
  },
  emeraldShadowWrap: {
    borderRadius: 999,
    shadowColor: '#6BD3B0',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 14,
    elevation: 8,
  },
  emeraldPill: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(214, 255, 240, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  emeraldGlossLine: {
    position: 'absolute',
    top: 1,
    left: 18,
    right: 18,
    height: 1,
    borderRadius: 1,
    backgroundColor: alpineColors.emeraldGloss,
  },
  darkGlassBtn: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderColor: 'rgba(255, 255, 255, 0.22)',
    borderTopColor: 'rgba(255, 255, 255, 0.34)',
  },
  darkGlassBtnDanger: {
    backgroundColor: alpineColors.dangerBg,
    borderColor: alpineColors.glassBorderDanger,
  },
});
