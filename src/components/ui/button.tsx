import {
  ActivityIndicator,
  Platform,
  Pressable,
  type PressableProps,
} from 'react-native';
import { cva, type VariantProps } from 'class-variance-authority';

import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { Text } from './text';

const buttonVariants = cva(
  'min-h-12 flex-row items-center justify-center gap-2 rounded-lg px-4 py-3',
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
 * Trail button primitive (Field Ledger).
 * - Guarantees >=48dp minimum touch target (`min-h-12`).
 * - Instant feedback via Android ripple + pressed opacity (<100ms).
 * - Blocks double taps automatically while `loading` or `disabled`.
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
  const { colors } = useAppTheme();
  const isBlocked = disabled || loading;

  const spinnerColor =
    variant === 'secondary' || variant === 'outline'
      ? colors.foreground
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
        isBlocked && { opacity: 0.65 },
        pressed && !isBlocked && { opacity: 0.85 },
      ]}
      className={cn(
        buttonVariants({ variant, size }),
        isBlocked && 'bg-disabled border-border',
        className
      )}
      {...props}
    >
      {loading ? <ActivityIndicator size="small" color={spinnerColor} /> : null}
      <Text
        className={cn(
          buttonTextVariants({ variant }),
          isBlocked && 'text-disabled-foreground'
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}
