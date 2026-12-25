import { View } from 'react-native';

import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Text } from './ui/text';

export type StatusBannerTone = 'info' | 'owed' | 'destructive' | 'primary';

export interface StatusBannerProps {
  title: string;
  message: string;
  tone?: StatusBannerTone;
  actionLabel?: string;
  onAction?: () => void;
  actionLoading?: boolean;
  className?: string;
}

const toneBorderClass: Record<StatusBannerTone, string> = {
  info: 'border-border',
  owed: 'border-owed',
  destructive: 'border-destructive',
  primary: 'border-primary',
};

const toneTitleClass: Record<StatusBannerTone, string> = {
  info: 'text-foreground',
  owed: 'text-owed',
  destructive: 'text-destructive',
  primary: 'text-primary',
};

/**
 * Reusable inline offline/error/status banner with optional Retry action.
 * Uses alert accessibility semantics so screen readers announce important failures.
 */
export function StatusBanner({
  title,
  message,
  tone = 'info',
  actionLabel,
  onAction,
  actionLoading = false,
  className,
}: StatusBannerProps) {
  return (
    <View
      accessibilityRole={tone === 'destructive' || tone === 'owed' ? 'alert' : 'summary'}
      accessibilityLiveRegion="polite"
      className={cn(
        'gap-2 rounded-xl border bg-card p-4',
        toneBorderClass[tone],
        className
      )}
    >
      <Text variant="label" className={toneTitleClass[tone]}>
        {title}
      </Text>
      <Text variant="muted">{message}</Text>
      {actionLabel && onAction ? (
        <Button
          label={actionLabel}
          variant="outline"
          loading={actionLoading}
          onPress={onAction}
          className="mt-1 self-start"
        />
      ) : null}
    </View>
  );
}
