import { Image } from 'expo-image';
import { View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { formatKilobytes, type PreparedAvatar } from './avatarImage';

export interface AvatarPickerFieldProps {
  displayName: string;
  currentImageUrl: string | null;
  pendingAvatar: PreparedAvatar | null;
  isPicking: boolean;
  disabled?: boolean;
  onPick: () => void;
  onRemove?: () => void;
  error?: string | null;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function AvatarPickerField({
  displayName,
  currentImageUrl,
  pendingAvatar,
  isPicking,
  disabled = false,
  onPick,
  onRemove,
  error,
}: AvatarPickerFieldProps) {
  const previewUri = pendingAvatar?.uri ?? currentImageUrl;
  const hasPhoto = Boolean(previewUri);

  return (
    <View className="gap-2">
      <Text variant="label">Photo (optional)</Text>
      <View className="flex-row items-center gap-4">
        <View
          accessibilityLabel={hasPhoto ? 'Selected profile photo' : 'No profile photo selected'}
          className="h-20 w-20 items-center justify-center overflow-hidden rounded-full border border-border bg-secondary"
        >
          {previewUri ? (
            <Image
              source={{ uri: previewUri }}
              style={{ width: 80, height: 80 }}
              contentFit="cover"
            />
          ) : (
            <Text variant="heading" className="text-secondary-foreground">
              {getInitials(displayName)}
            </Text>
          )}
        </View>

        <View className="flex-1 gap-2">
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={hasPhoto ? 'Change photo' : 'Choose photo'}
              variant="outline"
              loading={isPicking}
              disabled={disabled}
              onPress={onPick}
            />
            {hasPhoto && onRemove ? (
              <Button
                label="Remove"
                variant="secondary"
                disabled={disabled || isPicking}
                onPress={onRemove}
              />
            ) : null}
          </View>
          <Text variant="muted">
            {pendingAvatar
              ? `Ready: ${pendingAvatar.width}×${pendingAvatar.height} px · ${formatKilobytes(pendingAvatar.sizeBytes)}`
              : 'Auto-resized to 256×256 and compressed below 50 KB.'}
          </Text>
        </View>
      </View>
      {error ? (
        <Text accessibilityRole="alert" className="text-sm leading-5 text-destructive">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
