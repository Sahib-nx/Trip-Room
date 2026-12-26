import { View } from 'react-native';

import { GLASS } from '@/components/GlassCard';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { alpineColors } from '@/theme/alpineTheme';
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
 * Dark mode: flat GLASS.fill + GLASS.border for info (no BlurView), preserving colour
 * meaning for warning (`owed`), error (`destructive`), and success (`primary`).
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
  const { isDark } = useAppTheme();

  const darkBg =
    tone === 'destructive'
      ? alpineColors.dangerBg
      : tone === 'owed'
        ? 'rgba(251, 191, 36, 0.10)'
        : tone === 'primary'
          ? 'rgba(52, 211, 153, 0.12)'
          : GLASS.fill;

  return (
    <View
      accessibilityRole={tone === 'destructive' || tone === 'owed' ? 'alert' : 'summary'}
      accessibilityLiveRegion="polite"
      style={
        isDark
          ? {
              backgroundColor: darkBg,
              borderRadius: GLASS.radius,
              ...(tone === 'info' ? { borderColor: GLASS.border } : null),
            }
          : undefined
      }
      className={cn(
        'gap-2 border p-4',
        !isDark && 'rounded-xl bg-card',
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
