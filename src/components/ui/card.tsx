import { View, type ViewProps } from 'react-native';

import { cn } from '@/lib/utils';

export interface CardProps extends ViewProps {
  className?: string;
}

/**
 * Field Ledger surface card: flat, crisp hairline border, zero shadow noise.
 * Reserve cards for grouped summaries; individual list rows use 1px dividers.
 */
export function Card({ className, ...props }: CardProps) {
  return (
    <View
      className={cn('rounded-xl border border-border bg-card p-4', className)}
      {...props}
    />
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
