import { Platform } from 'react-native';
import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';

import {
  canRequestPackageInstalls,
  computeApkSha256,
  getPreferredApkAbi,
  isAndroidUpdaterAvailable,
} from '../../../modules/android-updater';
import { AppError, normalizeError } from '@/lib/errors';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  fetchWithTimeout,
} from '@/lib/fetchWithTimeout';
import {
  evaluateReleaseUpdate,
  isValidReleaseManifest,
  shouldAutoCheckUpdate,
  type ApkAssetInfo,
  type ReleaseUpdateManifest,
} from './versionCompare';

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const LATEST_UPDATE_MANIFEST_URL =
  'https://github.com/Sahib-nx/Trip-Room/releases/latest/download/update.json';

const LAST_CHECK_STORAGE_KEY = 'triproom:apk_update_last_check:v1';
const UPDATE_APK_FILENAME = 'triproom-update.apk';
const FLAG_GRANT_READ_URI_PERMISSION = 1;

export type ApkCheckResult =
  | { status: 'skipped_platform' }
  | { status: 'skipped_offline' }
  | { status: 'throttled' }
  | { status: 'up_to_date'; installedVersion: string; installedVersionCode: number }
  | {
      status: 'update_available';
      forced: boolean;
      manifest: ReleaseUpdateManifest;
      asset: ApkAssetInfo;
    }
  | { status: 'error'; message: string };

function readLastCheckTimestamp(): number | null {
  try {
    if (Platform.OS !== 'web') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('expo-sqlite/localStorage/install');
    }
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_CHECK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function saveLastCheckTimestamp(ms: number): void {
  try {
    if (Platform.OS !== 'web') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('expo-sqlite/localStorage/install');
    }
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_CHECK_STORAGE_KEY, String(ms));
  } catch {
    // Non-fatal: throttle timestamp simply resets next launch.
  }
}

export function getInstalledVersionInfo(): {
  version: string;
  versionCode: number;
} {
  const version = Application.nativeApplicationVersion ?? '1.0.0';
  const rawBuild = Application.nativeBuildVersion ?? '1';
  const parsed = Number.parseInt(rawBuild, 10);
  return {
    version,
    versionCode: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
  };
}

/**
 * Checks GitHub Releases `update.json` (public repo — no token required).
 * - Automatic calls (`force: false`) respect the 6-hour throttle and fail silently offline.
 * - Manual calls (`force: true`) ignore the 6-hour limit and always return a user-facing status.
 */
export async function checkForApkUpdate(options: {
  force: boolean;
  isOffline: boolean;
}): Promise<ApkCheckResult> {
  if (Platform.OS !== 'android') {
    return { status: 'skipped_platform' };
  }

  if (options.isOffline) {
    return options.force
      ? { status: 'error', message: 'You are offline. Reconnect to check for updates.' }
      : { status: 'skipped_offline' };
  }

  const now = Date.now();
  if (!options.force) {
    const lastCheck = readLastCheckTimestamp();
    if (!shouldAutoCheckUpdate(lastCheck, now, UPDATE_CHECK_INTERVAL_MS)) {
      return { status: 'throttled' };
    }
  }

  try {
    const response = await fetchWithTimeout(
      LATEST_UPDATE_MANIFEST_URL,
      { headers: { Accept: 'application/json' } },
      { timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS, isOffline: () => options.isOffline }
    );

    if (response.status === 404) {
      saveLastCheckTimestamp(now);
      const { version, versionCode } = getInstalledVersionInfo();
      return { status: 'up_to_date', installedVersion: version, installedVersionCode: versionCode };
    }

    if (!response.ok) {
      throw new AppError({
        kind: 'http',
        status: response.status,
        userMessage: 'Could not check GitHub Releases right now. Please try again later.',
        retryable: response.status >= 500,
      });
    }

    const raw: unknown = await response.json();
    if (!isValidReleaseManifest(raw)) {
      throw new AppError({
        kind: 'unknown',
        userMessage: 'The update metadata looks incomplete. Try again later.',
        retryable: false,
      });
    }

    saveLastCheckTimestamp(now);

    const { version, versionCode } = getInstalledVersionInfo();
    const abi = getPreferredApkAbi();
    const evaluation = evaluateReleaseUpdate({
      manifest: raw,
      installedVersion: version,
      installedVersionCode: versionCode,
      abi,
    });

    if (evaluation.kind === 'none') {
      return {
        status: 'up_to_date',
        installedVersion: version,
        installedVersionCode: versionCode,
      };
    }

    return {
      status: 'update_available',
      forced: evaluation.kind === 'forced',
      manifest: evaluation.manifest,
      asset: evaluation.asset,
    };
  } catch (error) {
    if (!options.force) {
      return { status: 'skipped_offline' };
    }
    return {
      status: 'error',
      message: normalizeError(error, { isOffline: options.isOffline }).userMessage,
    };
  }
}

export function canInstallUnknownApps(): boolean {
  return canRequestPackageInstalls();
}

export async function openUnknownAppSourcesSettings(): Promise<void> {
  const packageId = Application.applicationId;
  if (!packageId) return;
  await IntentLauncher.startActivityAsync('android.settings.MANAGE_UNKNOWN_APP_SOURCES', {
    data: `package:${packageId}`,
  });
}

async function deleteTempApk(uri: string): Promise<void> {
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // Non-fatal temp cleanup; never touches user data or SQLite caches.
  }
}

/**
 * Downloads the APK to cache storage with live progress (0..1), enforces a 120s timeout,
 * and verifies SHA-256 on a Kotlin background thread before returning the file URI.
 * Never deletes user data or unsynced caches on failure.
 */
export async function downloadAndVerifyApk(options: {
  asset: ApkAssetInfo;
  isOffline: boolean;
  onProgress: (progress: number) => void;
  onVerifying: () => void;
}): Promise<string> {
  if (Platform.OS !== 'android') {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'APK installation is only supported on Android.',
      retryable: false,
    });
  }

  if (options.isOffline) {
    throw new AppError({
      kind: 'offline',
      userMessage: 'You are offline. Reconnect and tap Retry to download the update.',
      retryable: false,
    });
  }

  if (!FileSystem.cacheDirectory) {
    throw new AppError({
      kind: 'unknown',
      userMessage: 'Could not access temporary download storage on this device.',
      retryable: false,
    });
  }

  const destUri = `${FileSystem.cacheDirectory}${UPDATE_APK_FILENAME}`;
  await deleteTempApk(destUri);

  const resumable = FileSystem.createDownloadResumable(
    options.asset.url,
    destUri,
    {},
    (data) => {
      if (data.totalBytesExpectedToWrite > 0) {
        options.onProgress(
          Math.min(1, Math.max(0, data.totalBytesWritten / data.totalBytesExpectedToWrite))
        );
      }
    }
  );

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void resumable.cancelAsync().catch(() => {});
  }, DOWNLOAD_TIMEOUT_MS);

  try {
    const result = await resumable.downloadAsync();
    if (!result || result.status !== 200) {
      await deleteTempApk(destUri);
      throw new AppError({
        kind: timedOut ? 'timeout' : 'http',
        status: result?.status,
        userMessage: timedOut
          ? 'The download took too long. Check your connection and tap Retry.'
          : 'Could not download the update APK. Please tap Retry.',
        retryable: true,
      });
    }

    options.onProgress(1);
    options.onVerifying();

    if (!isAndroidUpdaterAvailable()) {
      throw new AppError({
        kind: 'unknown',
        userMessage:
          'This build does not include the native checksum verifier. Open the release page in your browser to install.',
        retryable: false,
      });
    }

    const actualSha256 = (await computeApkSha256(result.uri)).toLowerCase();
    const expectedSha256 = options.asset.sha256.toLowerCase();

    if (actualSha256 !== expectedSha256) {
      await deleteTempApk(result.uri);
      throw new AppError({
        kind: 'unknown',
        userMessage:
          'Checksum verification failed. The download may be corrupted — tap Retry to download it again.',
        retryable: true,
      });
    }

    return result.uri;
  } catch (error) {
    if (timedOut) {
      await deleteTempApk(destUri);
      throw new AppError({
        kind: 'timeout',
        userMessage: 'The download took too long. Check your connection and tap Retry.',
        retryable: true,
        cause: error,
      });
    }
    throw normalizeError(error, { isOffline: options.isOffline });
  } finally {
    clearTimeout(timer);
  }
}

export async function launchApkInstaller(fileUri: string): Promise<void> {
  const contentUri = await FileSystem.getContentUriAsync(fileUri);
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: contentUri,
    type: 'application/vnd.android.package-archive',
    flags: FLAG_GRANT_READ_URI_PERMISSION,
  });
}
