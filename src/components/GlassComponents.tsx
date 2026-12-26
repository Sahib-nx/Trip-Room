import React, { memo, useId } from 'react';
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
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { alpineColors, alpineRadius } from '@/theme/alpineTheme';
import { Text } from './ui/text';

/**
 * Memoized zero-lag Alpine SVG twilight backdrop (dark mode only).
 * - Multi-stop emerald-teal radial aurora glow + subtle indigo atmospheric halo
 * - 3 layered dark alpine mountain silhouettes with delicate emerald ridge sheen
 * - 100% local & offline (0 network requests, 0 BlurView GPU lag, 0 ms render)
 */
const AlpineBackdropSvg = memo(function AlpineBackdropSvg() {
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
        viewBox="0 0 400 860"
        preserveAspectRatio="xMidYMid slice"
        style={StyleSheet.absoluteFill}
      >
        <Defs>
          <LinearGradient id="alpSky" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#0C262B" />
            <Stop offset="38%" stopColor="#07191D" />
            <Stop offset="75%" stopColor="#051013" />
            <Stop offset="100%" stopColor="#040B0D" />
          </LinearGradient>

          <RadialGradient id="alpAuroraPrimary" cx="24%" cy="16%" r="58%">
            <Stop offset="0%" stopColor="#34D399" stopOpacity="0.30" />
            <Stop offset="35%" stopColor="#14B8A6" stopOpacity="0.16" />
            <Stop offset="68%" stopColor="#0D9488" stopOpacity="0.06" />
            <Stop offset="100%" stopColor="#040B0D" stopOpacity="0" />
          </RadialGradient>

          <RadialGradient id="alpAuroraSecondary" cx="82%" cy="28%" r="52%">
            <Stop offset="0%" stopColor="#38BDF8" stopOpacity="0.16" />
            <Stop offset="42%" stopColor="#6366F1" stopOpacity="0.09" />
            <Stop offset="100%" stopColor="#040B0D" stopOpacity="0" />
          </RadialGradient>

          <RadialGradient id="alpAuroraLower" cx="52%" cy="56%" r="48%">
            <Stop offset="0%" stopColor="#10B981" stopOpacity="0.11" />
            <Stop offset="60%" stopColor="#064E3B" stopOpacity="0.05" />
            <Stop offset="100%" stopColor="#040B0D" stopOpacity="0" />
          </RadialGradient>

          <LinearGradient id="alpMtnFar" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#102C32" stopOpacity="0.92" />
            <Stop offset="100%" stopColor="#051013" stopOpacity="1" />
          </LinearGradient>

          <LinearGradient id="alpMtnMid" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#0A1F23" stopOpacity="0.96" />
            <Stop offset="100%" stopColor="#040C0E" stopOpacity="1" />
          </LinearGradient>

          <LinearGradient id="alpMtnNear" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#061215" stopOpacity="1" />
            <Stop offset="100%" stopColor="#040B0D" stopOpacity="1" />
          </LinearGradient>
        </Defs>

        {/* Deep twilight sky */}
        <Rect x="0" y="0" width="400" height="860" fill="url(#alpSky)" />

        {/* Multi-stop aurora glows */}
        <Rect x="0" y="0" width="400" height="620" fill="url(#alpAuroraPrimary)" />
        <Rect x="0" y="0" width="400" height="620" fill="url(#alpAuroraSecondary)" />
        <Rect x="0" y="200" width="400" height="560" fill="url(#alpAuroraLower)" />

        {/* Soft aurora ribbon arc */}
        <Path
          d="M -20 220 Q 110 95 235 170 T 430 120 L 430 230 Q 290 250 185 195 T -20 290 Z"
          fill="#34D399"
          opacity="0.06"
        />

        {/* Delicate night stars */}
        <Circle cx="46" cy="68" r="1.1" fill="#E2E8F0" opacity="0.45" />
        <Circle cx="118" cy="44" r="0.9" fill="#E2E8F0" opacity="0.35" />
        <Circle cx="192" cy="86" r="1.2" fill="#A7F3D0" opacity="0.5" />
        <Circle cx="264" cy="52" r="0.9" fill="#E2E8F0" opacity="0.4" />
        <Circle cx="332" cy="78" r="1.3" fill="#E2E8F0" opacity="0.45" />
        <Circle cx="372" cy="48" r="0.8" fill="#A7F3D0" opacity="0.35" />
        <Circle cx="82" cy="142" r="0.9" fill="#E2E8F0" opacity="0.3" />
        <Circle cx="298" cy="134" r="1.0" fill="#E2E8F0" opacity="0.32" />
        <Circle cx="356" cy="166" r="0.8" fill="#E2E8F0" opacity="0.28" />
        <Circle cx="152" cy="168" r="0.7" fill="#E2E8F0" opacity="0.25" />

        {/* Layer 1: Distant misty alpine peaks */}
        <Path
          d="M -10 560 L 48 452 L 106 508 L 166 392 L 228 476 L 284 416 L 348 492 L 410 434 L 410 860 L -10 860 Z"
          fill="url(#alpMtnFar)"
        />
        <Path
          d="M -10 560 L 48 452 L 106 508 L 166 392 L 228 476 L 284 416 L 348 492 L 410 434"
          fill="none"
          stroke="#34D399"
          strokeOpacity="0.16"
          strokeWidth="1.2"
        />

        {/* Layer 2: Mid alpine ridge */}
        <Path
          d="M -10 622 L 72 528 L 138 574 L 214 486 L 296 556 L 354 514 L 410 562 L 410 860 L -10 860 Z"
          fill="url(#alpMtnMid)"
        />
        <Path
          d="M -10 622 L 72 528 L 138 574 L 214 486 L 296 556 L 354 514 L 410 562"
          fill="none"
          stroke="#5EEAD4"
          strokeOpacity="0.11"
          strokeWidth="1"
        />

        {/* Layer 3: Near silhouette fading cleanly into deep base */}
        <Path
          d="M -10 692 L 88 618 L 178 668 L 274 606 L 410 684 L 410 860 L -10 860 Z"
          fill="url(#alpMtnNear)"
        />
      </Svg>
    </View>
  );
});

export interface AlpineBackgroundProps extends ViewProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * Root screen wrapper:
 * - Light mode: crisp Trail off-white (`#F7F5F0`), zero overhead.
 * - Dark mode: layered Alpine twilight mountain silhouettes + multi-stop emerald-teal aurora glow.
 */
export function AlpineBackground({ children, className, style, ...props }: AlpineBackgroundProps) {
  const { isDark, colors } = useAppTheme();

  return (
    <View
      style={[{ flex: 1, backgroundColor: colors.background }, style]}
      className={cn('flex-1', className)}
      {...props}
    >
      {isDark ? <AlpineBackdropSvg /> : null}
      {children}
    </View>
  );
}

export type GlassCardVariant = 'default' | 'emerald' | 'aurora';

/**
 * Crisp 1px top-edge specular sheen that gives dark-mode glass cards an authentic
 * frosted-edge highlight with zero GPU BlurView cost.
 */
export const GlassSpecularEdge = memo(function GlassSpecularEdge({
  variant = 'default',
}: {
  variant?: GlassCardVariant;
}) {
  const uid = useId().replace(/:/g, '');
  const gradId = `spec-${uid}`;
  const midColor =
    variant === 'emerald'
      ? '#5EEAD4'
      : variant === 'aurora'
        ? '#A5B4FC'
        : '#FFFFFF';
  const midOpacity = variant === 'default' ? 0.36 : 0.6;

  return (
    <View pointerEvents="none" style={styles.specularTop}>
      <Svg width="100%" height={1} viewBox="0 0 100 1" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor={midColor} stopOpacity="0" />
            <Stop offset="50%" stopColor={midColor} stopOpacity={String(midOpacity)} />
            <Stop offset="100%" stopColor={midColor} stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="1" fill={`url(#${gradId})`} />
      </Svg>
    </View>
  );
});

export interface GlassCardProps extends ViewProps {
  children: React.ReactNode;
  variant?: GlassCardVariant;
  className?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * High-performance frosted glass surface card (60fps, zero BlurView):
 * - Light mode: crisp flat Field Ledger card (`bg-card border-border`).
 * - Dark mode: translucent deep teal-slate glass + crisp 1px border + top specular edge highlight.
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
          variant === 'emerald'
            ? 'border-primary'
            : variant === 'aurora'
              ? 'border-border'
              : 'border-border',
          className
        )}
        style={style}
        {...props}
      >
        {children}
      </View>
    );
  }

  const backgroundColor =
    variant === 'emerald'
      ? alpineColors.glassSurfaceEmerald
      : variant === 'aurora'
        ? alpineColors.glassSurfaceAurora
        : alpineColors.glassSurface;

  const borderColor =
    variant === 'emerald'
      ? alpineColors.glassBorderEmerald
      : variant === 'aurora'
        ? alpineColors.glassBorderAurora
        : alpineColors.glassBorder;

  return (
    <View
      style={[styles.darkGlassOuter, { backgroundColor, borderColor }, style]}
      className={cn('p-4', className)}
      {...props}
    >
      <GlassSpecularEdge variant={variant} />
      {children}
    </View>
  );
}

export interface EmeraldButtonProps extends Omit<PressableProps, 'children'> {
  title: string;
  icon?: React.ReactNode;
  className?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Glowing mint-emerald pill primary CTA (zero native gradient dependency).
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
  const uid = useId().replace(/:/g, '');
  const gradId = `em-${uid}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={
        Platform.OS === 'android' ? { color: 'rgba(255,255,255,0.25)' } : undefined
      }
      style={({ pressed }) => [
        styles.emeraldPill,
        disabled && { opacity: 0.55 },
        pressed && !disabled && { opacity: 0.88 },
        style,
      ]}
      className={cn('min-h-12 flex-row items-center justify-center gap-2 px-5 py-3', className)}
      {...props}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <Stop offset="0%" stopColor={alpineColors.emeraldLight} />
              <Stop offset="50%" stopColor={alpineColors.emerald} />
              <Stop offset="100%" stopColor={alpineColors.emeraldDark} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100" height="100" fill={`url(#${gradId})`} />
        </Svg>
      </View>
      {icon}
      <Text className="text-base font-bold leading-5 text-primary-foreground">{title}</Text>
    </Pressable>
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
  specularTop: {
    position: 'absolute',
    top: 0,
    left: 10,
    right: 10,
    height: 1,
  },
  emeraldPill: {
    borderRadius: alpineRadius.pill,
    overflow: 'hidden',
  },
  darkGlassBtn: {
    backgroundColor: alpineColors.glassSurfaceButton,
    borderColor: alpineColors.glassBorder,
  },
  darkGlassBtnDanger: {
    backgroundColor: alpineColors.dangerBg,
    borderColor: alpineColors.glassBorderDanger,
  },
});
