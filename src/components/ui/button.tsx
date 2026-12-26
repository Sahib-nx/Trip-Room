import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  type PressableProps,
} from 'react-native';
import { cva, type VariantProps } from 'class-variance-authority';

import { AuroraEmeraldPillFill } from '@/components/GlassComponents';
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
 * - Dark mode: glowing luminous mint-emerald gradient pill (#5EEAD4 -> #34D399 -> #10B981)
 *   with razor-sharp obsidian-emerald bold text (#032018, WCAG AAA >= 7.8:1),
 *   frosted secondary pills, coral glass danger pills.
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
  const isBlocked = disabled || loading;

  const useDarkEmeraldGradient = isDark && variant === 'default' && !isBlocked;
  const useDarkGlassOutline =
    isDark && (variant === 'outline' || variant === 'secondary') && !isBlocked;
  const useDarkGlassDanger = isDark && variant === 'destructive' && !isBlocked;

  const spinnerColor = useDarkEmeraldGradient
    ? alpineColors.textOnEmerald
    : variant === 'secondary' || variant === 'outline' || useDarkGlassDanger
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
          ? {
              color: useDarkEmeraldGradient
                ? 'rgba(3,32,24,0.16)'
                : variant === 'outline'
                  ? colors.secondary
                  : 'rgba(255,255,255,0.22)',
            }
          : undefined
      }
      style={({ pressed }) => [
        isDark && styles.pill,
        useDarkEmeraldGradient && styles.emeraldGlow,
        useDarkGlassOutline && styles.darkOutline,
        useDarkGlassDanger && styles.darkDanger,
        isBlocked && { opacity: 0.65 },
        pressed && !isBlocked && { opacity: 0.86 },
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
      {useDarkEmeraldGradient ? <AuroraEmeraldPillFill /> : null}
      {loading ? <ActivityIndicator size="small" color={spinnerColor} /> : null}
      <Text
        style={useDarkEmeraldGradient ? { color: alpineColors.textOnEmerald } : undefined}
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
  emeraldGlow: {
    shadowColor: alpineColors.emeraldShadow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.38,
    shadowRadius: 14,
    elevation: 7,
  },
  darkOutline: {
    backgroundColor: alpineColors.glassSurfaceButton,
    borderColor: alpineColors.glassBorder,
    borderTopColor: alpineColors.glassBorderTop,
  },
  darkDanger: {
    backgroundColor: alpineColors.dangerBg,
    borderColor: alpineColors.glassBorderDanger,
  },
});
