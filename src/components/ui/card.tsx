import { View, type ViewProps } from 'react-native';

import { GlassCard } from '@/components/GlassCard';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';

export interface CardProps extends ViewProps {
  className?: string;
}

/**
 * Shared Card surface:
 * - Light mode: Field Ledger flat warm-white surface with hairline border.
 * - Dark mode: unified `<GlassCard>` (real blur on top-level cards; automatically flat when nested).
 */
export function Card({ className, style, children, ...props }: CardProps) {
  const { isDark } = useAppTheme();

  if (!isDark) {
    return (
      <View
        className={cn('rounded-xl border border-border bg-card p-4', className)}
        style={style}
        {...props}
      >
        {children}
      </View>
    );
  }

  return (
    <GlassCard className={className} style={style}>
      {children}
    </GlassCard>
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
