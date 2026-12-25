export interface ApkAssetInfo {
  abi: 'arm64-v8a' | 'armeabi-v7a';
  fileName: string;
  url: string;
  versionCode: number;
  sizeBytes: number;
  sha256: string;
}

export interface ReleaseUpdateManifest {
  tag: string;
  version: string;
  minSupportedVersion: string | null;
  fingerprint: string | null;
  notes: string;
  releaseUrl: string;
  assets: {
    'arm64-v8a': ApkAssetInfo;
    'armeabi-v7a': ApkAssetInfo;
  };
}

export type UpdateEvaluation =
  | { kind: 'none' }
  | {
      kind: 'optional' | 'forced';
      manifest: ReleaseUpdateManifest;
      asset: ApkAssetInfo;
    };

export function parseSemverCore(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/i, '').split('-')[0];
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseSemverCore(a);
  const pb = parseSemverCore(b);
  if (!pa || !pb) return null;

  for (let i = 0; i < 3; i += 1) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

export function isVersionLower(current: string, minimum: string): boolean {
  const cmp = compareVersions(current, minimum);
  return cmp !== null && cmp < 0;
}

export function shouldAutoCheckUpdate(
  lastCheckedAtMs: number | null,
  nowMs: number,
  intervalMs: number
): boolean {
  if (lastCheckedAtMs === null || !Number.isFinite(lastCheckedAtMs)) {
    return true;
  }
  if (nowMs < lastCheckedAtMs) {
    return true;
  }
  return nowMs - lastCheckedAtMs >= intervalMs;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Unknown size';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isValidApkAsset(value: unknown): value is ApkAssetInfo {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.abi === 'arm64-v8a' || v.abi === 'armeabi-v7a') &&
    typeof v.fileName === 'string' &&
    typeof v.url === 'string' &&
    v.url.startsWith('https://') &&
    typeof v.versionCode === 'number' &&
    Number.isInteger(v.versionCode) &&
    v.versionCode > 0 &&
    typeof v.sizeBytes === 'number' &&
    v.sizeBytes > 0 &&
    typeof v.sha256 === 'string' &&
    /^[a-fA-F0-9]{64}$/.test(v.sha256)
  );
}

export function isValidReleaseManifest(value: unknown): value is ReleaseUpdateManifest {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (
    typeof v.tag !== 'string' ||
    typeof v.version !== 'string' ||
    typeof v.notes !== 'string' ||
    typeof v.releaseUrl !== 'string' ||
    typeof v.assets !== 'object' ||
    v.assets === null
  ) {
    return false;
  }
  const assets = v.assets as Record<string, unknown>;
  return isValidApkAsset(assets['arm64-v8a']) && isValidApkAsset(assets['armeabi-v7a']);
}

export function evaluateReleaseUpdate(input: {
  manifest: ReleaseUpdateManifest;
  installedVersion: string;
  installedVersionCode: number;
  abi: 'arm64-v8a' | 'armeabi-v7a';
}): UpdateEvaluation {
  const asset = input.manifest.assets[input.abi];
  const isNewerCode = asset.versionCode > input.installedVersionCode;
  const isForced =
    Boolean(input.manifest.minSupportedVersion) &&
    isVersionLower(input.installedVersion, input.manifest.minSupportedVersion!);

  if (!isNewerCode && !isForced) {
    return { kind: 'none' };
  }

  return {
    kind: isForced ? 'forced' : 'optional',
    manifest: input.manifest,
    asset,
  };
}
