import { Image } from 'expo-image';
import { View } from 'react-native';

import { getAvatarPublicUrl } from '@/features/auth/avatarImage';
import { useAppTheme } from '@/hooks/useAppTheme';
import { cn } from '@/lib/utils';
import { Text } from './ui/text';

export interface MemberAvatarProps {
  name: string;
  avatarPath?: string | null;
  size?: number;
  highlightRing?: boolean;
  singleLetter?: boolean;
  className?: string;
}

/**
 * Circular member avatar showing real uploaded avatar photo (or clean initials/letter fallback).
 * Supports emerald highlight ring (e.g. Admin in Members & invite).
 */
export function MemberAvatar({
  name,
  avatarPath,
  size = 40,
  highlightRing = false,
  singleLetter = false,
  className,
}: MemberAvatarProps) {
  const url = avatarPath ? getAvatarPublicUrl(avatarPath) : null;
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const label =
    parts.length === 0
      ? '?'
      : singleLetter
        ? (parts[0][0] ?? '?').toUpperCase()
        : parts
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
          style={{ fontSize: Math.max(10, Math.round(size * (singleLetter ? 0.44 : 0.34))) }}
        >
          {label}
        </Text>
      )}
    </View>
  );
}

export interface StackedMemberAvatarItem {
  userId: string;
  displayName: string;
  avatarPath?: string | null;
}

export interface StackedMemberAvatarsProps {
  members: readonly StackedMemberAvatarItem[];
  totalCount?: number;
  max?: number;
  size?: number;
  ringColor?: string;
}

/**
 * Overlapping circular member avatars (real photo when set, single letter fallback otherwise),
 * with a compact `+N` badge when totalCount exceeds `max`.
 */
export function StackedMemberAvatars({
  members,
  totalCount,
  max = 2,
  size = 24,
  ringColor,
}: StackedMemberAvatarsProps) {
  const { colors, isDark } = useAppTheme();
  const visible = members.slice(0, max);
  const count = totalCount ?? members.length;
  const extra = Math.max(0, count - visible.length);
  const overlap = Math.round(size * 0.32);
  const borderCol = ringColor ?? (isDark ? 'rgba(18, 40, 44, 0.92)' : colors.card);

  if (visible.length === 0) return null;

  return (
    <View className="shrink-0 flex-row items-center">
      {visible.map((m, idx) => (
        <View
          key={m.userId}
          style={{
            marginLeft: idx === 0 ? 0 : -overlap,
            borderWidth: 1.5,
            borderColor: borderCol,
            borderRadius: 999,
          }}
        >
          <MemberAvatar
            name={m.displayName}
            avatarPath={m.avatarPath}
            size={size}
            singleLetter
          />
        </View>
      ))}
      {extra > 0 ? (
        <View
          style={{
            marginLeft: -overlap,
            width: size + 2,
            height: size + 2,
            borderWidth: 1.5,
            borderColor: borderCol,
            backgroundColor: isDark ? 'rgba(255, 255, 255, 0.18)' : colors.secondary,
          }}
          className="items-center justify-center rounded-full"
        >
          <Text
            style={{ fontSize: Math.max(9, Math.round(size * 0.38)) }}
            className={cn(
              'font-bold',
              isDark ? 'text-foreground' : 'text-secondary-foreground'
            )}
          >
            +{extra}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
