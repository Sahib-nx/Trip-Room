import React, { memo, useRef } from 'react';
import { BlurTargetView } from 'expo-blur';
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
import { alpineColors } from '@/theme/alpineTheme';
import {
  BlurTargetContext,
  GLASS,
  GLASS_RIPPLE,
  InsideGlassContext,
  type BlurTargetRef,
} from './GlassCard';
import { Text } from './ui/text';

export { BlurTargetContext, InsideGlassContext };

/**
 * Memoized static SVG gradient backdrop (dark mode only).
 * - Base vertical gradient: #102A30 (top) -> #081217 (bottom)
 * - Soft radial glow near top right: #2DD4BF at 22%
 * - Soft radial glow lower left: #665E97 at 18%
 * - Still, zero animation, zero image decode, stays inside `<BlurTargetView>`.
 */
const AlpineBackdropLayer = memo(function AlpineBackdropLayer() {
  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={StyleSheet.absoluteFill}
      >
        <Defs>
          <LinearGradient id="alpBase" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#102A30" stopOpacity="1" />
            <Stop offset="100%" stopColor="#081217" stopOpacity="1" />
          </LinearGradient>
          <RadialGradient id="alpGlowTopRight" cx="84%" cy="14%" rx="68%" ry="46%">
            <Stop offset="0%" stopColor="#2DD4BF" stopOpacity="0.22" />
            <Stop offset="55%" stopColor="#2DD4BF" stopOpacity="0.08" />
            <Stop offset="100%" stopColor="#2DD4BF" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="alpGlowLowerLeft" cx="18%" cy="80%" rx="68%" ry="48%">
            <Stop offset="0%" stopColor="#665E97" stopOpacity="0.18" />
            <Stop offset="55%" stopColor="#665E97" stopOpacity="0.06" />
            <Stop offset="100%" stopColor="#665E97" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#alpBase)" />
        <Rect x="0" y="0" width="100" height="100" fill="url(#alpGlowTopRight)" />
        <Rect x="0" y="0" width="100" height="100" fill="url(#alpGlowLowerLeft)" />
      </Svg>
    </View>
  );
});

export interface AlpineBackgroundProps extends ViewProps {
  children: React.ReactNode;
  className?: string;
  /** Optional external ref override for `<BlurTargetView>`. */
  blurTargetRef?: BlurTargetRef;
}

/**
 * Root screen wrapper:
 * - Light mode: crisp Trail off-white (`#F7F5F0`), zero overhead.
 * - Dark mode: sharp night alpine wallpaper + emerald aurora glow wrapped in
 *   `<BlurTargetView>`, passed via `BlurTargetContext` so every `<GlassCard>`
 *   gets `blurTarget` automatically. All children stay OUTSIDE the target.
 */
export function AlpineBackground({
  children,
  className,
  style,
  blurTargetRef,
  ...props
}: AlpineBackgroundProps) {
  const { isDark, colors } = useAppTheme();
  const internalRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const targetRef = blurTargetRef ?? internalRef;

  return (
    <View
      style={[{ flex: 1, backgroundColor: colors.background }, style]}
      className={cn('flex-1', className)}
      {...props}
    >
      {isDark ? (
        <BlurTargetView
          ref={targetRef}
          pointerEvents="none"
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={StyleSheet.absoluteFill}
        >
          <AlpineBackdropLayer />
        </BlurTargetView>
      ) : null}
      <BlurTargetContext.Provider value={isDark ? targetRef : undefined}>
        {children}
      </BlurTargetContext.Provider>
    </View>
  );
}

/**
 * Lightweight flat fill style for elements inside a `<GlassCard>` (no nested BlurView).
 * Derived directly from `GLASS` so `src/components/GlassCard.tsx` stays the single style source.
 */
export const innerGlassStyle: ViewStyle = {
  backgroundColor: GLASS.fill,
  borderWidth: 1,
  borderColor: GLASS.border,
};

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
          Platform.OS === 'android' ? { color: 'rgba(255,255,255,0.22)', borderless: false } : undefined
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
 * Secondary / danger pill button (flat GLASS fill/border in dark mode, no BlurView).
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
      android_ripple={Platform.OS === 'android' ? GLASS_RIPPLE : undefined}
      style={({ pressed }) => [
        isDark && (isDanger ? styles.darkGlassBtnDanger : styles.darkGlassBtn),
        disabled && { opacity: 0.55 },
        pressed && !disabled && { opacity: 0.82 },
        style,
      ]}
      className={cn(
        'min-h-12 flex-row items-center justify-center gap-2 overflow-hidden rounded-full border px-4 py-3',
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
  darkGlassBtn: {
    backgroundColor: GLASS.fill,
    borderColor: GLASS.border,
  },
  darkGlassBtnDanger: {
    backgroundColor: alpineColors.dangerBg,
    borderColor: alpineColors.glassBorderDanger,
  },
});
