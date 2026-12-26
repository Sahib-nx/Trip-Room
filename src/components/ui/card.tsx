import { View, type ViewProps } from 'react-native';

import {
  GlassSurface,
  type GlassCardVariant,
} from '@/components/GlassComponents';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { alpineRadius } from '@/theme/alpineTheme';

export interface CardProps extends ViewProps {
  className?: string;
  variant?: GlassCardVariant;
}

/**
 * Shared Card surface:
 * - Light mode: Field Ledger flat warm-white surface with hairline border.
 * - Dark mode: unified `<GlassSurface>` (real `expo-blur` BlurView + milky frosted
 *   ice overlay + specular glass border; Web `backdropFilter: blur(20px) saturate(140%)`).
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

export function CardHeader({ className, ...props }: CardProps) {
  return <View className={cn('mb-3 gap-1', className)} {...props} />;
}

export function CardContent({ className, ...props }: CardProps) {
  return <View className={cn('gap-2', className)} {...props} />;
}

export function CardDivider({ className, ...props }: CardProps) {
  return <View className={cn('my-3 h-px bg-border', className)} {...props} />;
}
