import { Platform, StyleSheet, View, type ViewProps, type ViewStyle } from 'react-native';

import {
  GlassSheenFill,
  GlassSpecularEdge,
  type GlassCardVariant,
} from '@/components/GlassComponents';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { alpineColors, alpineRadius } from '@/theme/alpineTheme';

export interface CardProps extends ViewProps {
  className?: string;
  variant?: GlassCardVariant;
}

/**
 * Shared Card surface:
 * - Light mode: Field Ledger flat warm-white surface with hairline border.
 * - Dark mode: luminous smoked alpine glass (3-stop SVG sheen, crisp 1px top specular highlight,
 *   true blur(16px) on web preview, zero GPU BlurView lag on Android).
 */
export function Card({ className, variant = 'default', style, children, ...props }: CardProps) {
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

  const borderColor =
    variant === 'emerald'
      ? alpineColors.glassBorderEmerald
      : variant === 'aurora'
        ? alpineColors.glassBorderAurora
        : alpineColors.glassBorder;

  const borderTopColor =
    variant === 'emerald'
      ? '#5EEAD4'
      : variant === 'aurora'
        ? '#A5B4FC'
        : alpineColors.glassBorderTop;

  return (
    <View
      className={cn('p-4', className)}
      style={[
        styles.darkCard,
        Platform.OS === 'web' && (styles.webFrosted as ViewStyle),
        { borderColor, borderTopColor },
        style,
      ]}
      {...props}
    >
      <GlassSheenFill variant={variant} />
      <GlassSpecularEdge variant={variant} />
      {children}
    </View>
  );
}

export function CardHeader({ className, ...props }: CardProps) {
  return <View className={cn('mb-3 gap-1', className)} {...props} />;
}

export function CardContent({ className, ...props }: CardProps) {
  return <View className={cn('gap-2', className)} {...props} />;
}

export function CardDivider({ className, ...props }: CardProps) {
  return <View className={cn('my-3 h-px bg-border', className)} {...props} />;
}

const styles = StyleSheet.create({
  darkCard: {
    borderRadius: alpineRadius.card,
    borderWidth: 1,
    overflow: 'hidden',
  },
  webFrosted: {
    backdropFilter: 'blur(16px)',
    WebkitBackdropFilter: 'blur(16px)',
  } as unknown as ViewStyle,
});
