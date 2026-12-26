import { useId } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type PressableProps,
} from 'react-native';
import { cva, type VariantProps } from 'class-variance-authority';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { alpineColors, alpineRadius } from '@/theme/alpineTheme';
import { Text } from './text';

const buttonVariants = cva(
  'min-h-12 flex-row items-center justify-center gap-2 px-4 py-3',
  {
    variants: {
      variant: {
        default: 'bg-primary',
        secondary: 'bg-secondary',
        owed: 'bg-owed',
        destructive: 'bg-destructive',
        outline: 'border border-input bg-card',
      },
      size: {
        default: 'min-h-12 px-4',
        lg: 'min-h-14 px-5',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

const buttonTextVariants = cva('text-base font-semibold leading-5', {
  variants: {
    variant: {
      default: 'text-primary-foreground',
      secondary: 'text-secondary-foreground',
      owed: 'text-owed-foreground',
      destructive: 'text-destructive-foreground',
      outline: 'text-foreground',
    },
  },
  defaultVariants: {
    variant: 'default',
  },
});

export interface ButtonProps
  extends Omit<PressableProps, 'children'>,
    VariantProps<typeof buttonVariants> {
  label: string;
  loading?: boolean;
  className?: string;
}

/**
 * Shared Button primitive:
 * - Light mode: crisp Trail Field Ledger rounded buttons.
 * - Dark mode: Alpine Glassmorphism pill buttons — vibrant emerald gradient for primary CTAs,
 *   frosted translucent pills for outline/secondary, coral glass border for destructive.
 * - Guarantees >=48dp touch target, <100ms feedback, and double-tap blocking when loading/disabled.
 */
export function Button({
  label,
  variant = 'default',
  size = 'default',
  loading = false,
  disabled = false,
  className,
  onPress,
  accessibilityLabel,
  ...props
}: ButtonProps) {
  const { colors, isDark } = useAppTheme();
  const uid = useId().replace(/:/g, '');
  const gradId = `btn-em-${uid}`;
  const isBlocked = disabled || loading;

  const useDarkEmeraldGradient = isDark && variant === 'default' && !isBlocked;
  const useDarkGlassOutline =
    isDark && (variant === 'outline' || variant === 'secondary') && !isBlocked;
  const useDarkGlassDanger = isDark && variant === 'destructive' && !isBlocked;

  const spinnerColor =
    variant === 'secondary' || variant === 'outline' || useDarkGlassDanger
      ? useDarkGlassDanger
        ? colors.destructive
        : colors.foreground
      : variant === 'owed'
        ? colors.owedForeground
        : variant === 'destructive'
          ? colors.destructiveForeground
          : colors.primaryForeground;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: isBlocked, busy: loading }}
      disabled={isBlocked}
      onPress={isBlocked ? undefined : onPress}
      android_ripple={
        Platform.OS === 'android'
          ? { color: variant === 'outline' ? colors.secondary : 'rgba(255,255,255,0.2)' }
          : undefined
      }
      style={({ pressed }) => [
        isDark && styles.pill,
        useDarkGlassOutline && styles.darkOutline,
        useDarkGlassDanger && styles.darkDanger,
        isBlocked && { opacity: 0.65 },
        pressed && !isBlocked && { opacity: 0.85 },
      ]}
      className={cn(
        buttonVariants({ variant, size }),
        !isDark && 'rounded-lg',
        useDarkEmeraldGradient && 'overflow-hidden bg-transparent',
        useDarkGlassOutline && 'border bg-transparent',
        useDarkGlassDanger && 'border bg-transparent',
        isBlocked && 'bg-disabled border-border',
        className
      )}
      {...props}
    >
      {useDarkEmeraldGradient ? (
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
      ) : null}
      {loading ? <ActivityIndicator size="small" color={spinnerColor} /> : null}
      <Text
        className={cn(
          buttonTextVariants({ variant }),
          useDarkGlassDanger && 'text-destructive',
          useDarkEmeraldGradient && 'font-bold',
          isBlocked && 'text-disabled-foreground'
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    borderRadius: alpineRadius.pill,
    overflow: 'hidden',
  },
  darkOutline: {
    backgroundColor: alpineColors.glassSurfaceButton,
    borderColor: alpineColors.glassBorder,
  },
  darkDanger: {
    backgroundColor: alpineColors.dangerBg,
    borderColor: alpineColors.glassBorderDanger,
  },
});
