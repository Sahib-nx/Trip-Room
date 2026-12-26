import { Image } from 'expo-image';
import { View } from 'react-native';

import { getAvatarPublicUrl } from '@/features/auth/avatarImage';
import { cn } from '@/lib/utils';
import { Text } from './ui/text';

export interface MemberAvatarProps {
  name: string;
  avatarPath?: string | null;
  size?: number;
  highlightRing?: boolean;
  className?: string;
}

/**
 * Circular member avatar showing real uploaded avatar photo (or clean initials fallback).
 * Supports emerald highlight ring (e.g. Admin in Members & invite).
 */
export function MemberAvatar({
  name,
  avatarPath,
  size = 40,
  highlightRing = false,
  className,
}: MemberAvatarProps) {
  const url = avatarPath ? getAvatarPublicUrl(avatarPath) : null;
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] ?? '')
    .join('')
    .toUpperCase() || '?';

  return (
    <View
      className={cn(
        'shrink-0 items-center justify-center overflow-hidden rounded-full border bg-secondary',
        highlightRing ? 'border-2 border-primary' : 'border-border',
        className
      )}
      style={{ width: size, height: size }}
    >
      {url ? (
        <Image
          source={{ uri: url }}
          style={{ width: size, height: size }}
          contentFit="cover"
          accessibilityLabel={name}
        />
      ) : (
        <Text
          className="font-bold text-secondary-foreground"
          style={{ fontSize: Math.max(11, Math.round(size * 0.34)) }}
        >
          {initials}
        </Text>
      )}
    </View>
  );
}
