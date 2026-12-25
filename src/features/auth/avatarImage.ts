import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import { AppError, normalizeError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';

export const AVATAR_BUCKET = 'avatars';
export const AVATAR_SIZE_PX = 256;
export const AVATAR_MAX_BYTES = 50 * 1024; // 51,200 bytes (matches Storage bucket limit)

const COMPRESSION_STEPS = [0.72, 0.58, 0.45, 0.34, 0.24, 0.16] as const;

export interface PreparedAvatar {
  uri: string;
  sizeBytes: number;
  width: number;
  height: number;
}

/**
 * Opens the device photo library with a 1:1 square crop.
 * Returns null if the user cancels.
 */
export async function pickAvatarFromLibrary(): Promise<string | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Allow photo library access in Android Settings to choose a profile photo.',
      retryable: false,
    });
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 1,
  });

  if (result.canceled || !result.assets[0]?.uri) {
    return null;
  }

  return result.assets[0].uri;
}

/**
 * Downsamples during decode, resizes to 256x256, and compresses JPEG iteratively
 * until the output is strictly under 50 KB (51,200 bytes).
 */
export async function prepareAvatarImage(sourceUri: string): Promise<PreparedAvatar> {
  try {
    const context = ImageManipulator.manipulate(sourceUri, {
      maxWidth: AVATAR_SIZE_PX * 2,
      maxHeight: AVATAR_SIZE_PX * 2,
    });
    const imageRef = await context
      .resize({ width: AVATAR_SIZE_PX, height: AVATAR_SIZE_PX })
      .renderAsync();

    try {
      for (const compress of COMPRESSION_STEPS) {
        const saved = await imageRef.saveAsync({
          format: SaveFormat.JPEG,
          compress,
        });
        const file = new File(saved.uri);
        const sizeBytes = file.size;

        if (sizeBytes > 0 && sizeBytes <= AVATAR_MAX_BYTES) {
          return {
            uri: saved.uri,
            sizeBytes,
            width: saved.width,
            height: saved.height,
          };
        }
      }
    } finally {
      imageRef.release();
      context.release();
    }
  } catch (error) {
    throw normalizeError(error);
  }

  throw new AppError({
    kind: 'unknown',
    userMessage: 'This photo could not be compressed under 50 KB. Please choose a simpler image.',
    retryable: false,
  });
}

/**
 * Uploads a pre-compressed avatar JPEG to `<userId>/avatar-<timestamp>.jpg`.
 * Removes the previous avatar file on a best-effort basis after upload succeeds.
 */
export async function uploadAvatar(options: {
  userId: string;
  avatar: PreparedAvatar;
  previousPath?: string | null;
  isOffline: boolean;
}): Promise<string> {
  if (options.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect to upload your profile photo.',
      retryable: false,
    });
  }

  if (!supabase) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Supabase is not configured yet.',
      retryable: false,
    });
  }

  if (options.avatar.sizeBytes > AVATAR_MAX_BYTES) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Photo must be smaller than 50 KB before upload.',
      retryable: false,
    });
  }

  const file = new File(options.avatar.uri);
  const buffer = await file.arrayBuffer();
  const path = `${options.userId}/avatar-${Date.now()}.jpg`;

  const { error } = await supabase.storage.from(AVATAR_BUCKET).upload(path, buffer, {
    contentType: 'image/jpeg',
    upsert: true,
    cacheControl: '31536000',
  });

  if (error) {
    throw normalizeError(error, { isOffline: options.isOffline });
  }

  if (options.previousPath && options.previousPath !== path) {
    // Best-effort cleanup of old avatar object.
    void supabase.storage
      .from(AVATAR_BUCKET)
      .remove([options.previousPath])
      .catch(() => {});
  }

  return path;
}

export async function deleteAvatar(path: string): Promise<void> {
  if (!supabase || !path) return;
  try {
    await supabase.storage.from(AVATAR_BUCKET).remove([path]);
  } catch {
    // Non-fatal cleanup.
  }
}

export function getAvatarPublicUrl(avatarPath: string | null | undefined): string | null {
  if (!supabase || !avatarPath) return null;
  const { data } = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(avatarPath);
  return data.publicUrl ?? null;
}

export function formatKilobytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}
