import { requireOptionalNativeModule } from 'expo-modules-core';

interface AndroidUpdaterNativeModule {
  canRequestPackageInstalls(): boolean;
  getDeviceAbi(): 'arm64-v8a' | 'armeabi-v7a';
  sha256File(fileUri: string): Promise<string>;
}

const nativeModule =
  requireOptionalNativeModule<AndroidUpdaterNativeModule>('TripRoomAndroidUpdater');

export function isAndroidUpdaterAvailable(): boolean {
  return nativeModule !== null;
}

export function canRequestPackageInstalls(): boolean {
  if (!nativeModule) return true;
  return nativeModule.canRequestPackageInstalls();
}

export function getPreferredApkAbi(): 'arm64-v8a' | 'armeabi-v7a' {
  if (!nativeModule) return 'arm64-v8a';
  return nativeModule.getDeviceAbi();
}

export async function computeApkSha256(fileUri: string): Promise<string> {
  if (!nativeModule) {
    throw new Error('APK checksum verification is only available in Android app builds.');
  }
  return nativeModule.sha256File(fileUri);
}
