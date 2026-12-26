import { Image } from 'expo-image';
import { View } from 'react-native';

import { GLASS } from '@/components/GlassCard';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';

const FULL_LOGO = require('../../assets/images/splash-icon.png');
const BADGE_LOGO = require('../../assets/images/trip-room-badge.png');

export interface AppLogoProps {
  /**
   * "full" renders the full transparent Trip Room wordmark logo (sign-in / hero).
   * "badge" renders the compact mountain mark on #FDF7E9 cream with crisp rounded edges.
   */
  variant?: 'full' | 'badge';
  size?: number;
  className?: string;
  accessibilityLabel?: string;
}

/**
 * Shared Trip Room brand mark. Always preserves exact aspect ratio (`contentFit="contain"`),
 * never stretches, redraws, or recolours the original artwork, and stays crisp in light & dark mode.
 */
export function AppLogo({
  variant = 'badge',
  size = 40,
  className,
  accessibilityLabel = 'Trip Room',
}: AppLogoProps) {
  const { isDark } = useAppTheme();

  if (variant === 'full') {
    const height = Math.round(size * (515 / 512));
    return (
      <Image
        source={FULL_LOGO}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="image"
        style={{ width: size, height }}
        contentFit="contain"
        className={className}
      />
    );
  }

  return (
    <View
      className={cn(
        'shrink-0 overflow-hidden rounded-xl border bg-[#FDF7E9]',
        !isDark && 'border-border',
        className
      )}
      style={{
        width: size,
        height: size,
        ...(isDark ? { borderColor: GLASS.border } : null),
      }}
    >
      <Image
        source={BADGE_LOGO}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="image"
        style={{ width: '100%', height: '100%' }}
        contentFit="contain"
      />
    </View>
  );
}
