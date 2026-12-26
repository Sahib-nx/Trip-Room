import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Modal, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppLogo } from '@/components/AppLogo';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';
import {
  canInstallUnknownApps,
  downloadAndVerifyApk,
  launchApkInstaller,
  openUnknownAppSourcesSettings,
} from './apkUpdater';
import { formatBytes, type ApkAssetInfo, type ReleaseUpdateManifest } from './versionCompare';

export interface ApkUpdateSheetProps {
  visible: boolean;
  forced: boolean;
  manifest: ReleaseUpdateManifest;
  asset: ApkAssetInfo;
  onDismiss: () => void;
}

type Stage = 'prompt' | 'downloading' | 'verifying' | 'permission_needed' | 'error';

export function ApkUpdateSheet({
  visible,
  forced,
  manifest,
  asset,
  onDismiss,
}: ApkUpdateSheetProps) {
  const insets = useSafeAreaInsets();
  const network = useNetworkStatus();

  const [stage, setStage] = useState<Stage>('prompt');
  const [progress, setProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [verifiedApkUri, setVerifiedApkUri] = useState<string | null>(null);

  const installVerifiedApk = useCallback(async (fileUri: string) => {
    if (!canInstallUnknownApps()) {
      setStage('permission_needed');
      return;
    }
    try {
      await launchApkInstaller(fileUri);
      setStage('prompt');
    } catch (error) {
      setErrorMessage(normalizeError(error).userMessage);
      setStage('error');
    }
  }, []);

  // Re-check unknown-app-sources permission automatically when returning from Android Settings.
  useEffect(() => {
    if (stage !== 'permission_needed' || !verifiedApkUri) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && canInstallUnknownApps()) {
        void installVerifiedApk(verifiedApkUri);
      }
    });
    return () => sub.remove();
  }, [stage, verifiedApkUri, installVerifiedApk]);

  async function handleStartDownload() {
    if (stage === 'downloading' || stage === 'verifying') return;
    setErrorMessage(null);
    setProgress(0);
    setStage('downloading');

    try {
      const uri = await downloadAndVerifyApk({
        asset,
        isOffline: network.isOffline,
        onProgress: setProgress,
        onVerifying: () => setStage('verifying'),
      });
      setVerifiedApkUri(uri);
      await installVerifiedApk(uri);
    } catch (error) {
      setErrorMessage(normalizeError(error, { isOffline: network.isOffline }).userMessage);
      setStage('error');
    }
  }

  async function handleOpenSettings() {
    try {
      await openUnknownAppSourcesSettings();
    } catch (error) {
      setErrorMessage(normalizeError(error).userMessage);
      setStage('error');
    }
  }

  function handleOpenInBrowser() {
    void Linking.openURL(manifest.releaseUrl).catch(() => {});
  }

  if (!visible) return null;

  const isBusy = stage === 'downloading' || stage === 'verifying';
  const percent = Math.round(progress * 100);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={forced ? undefined : onDismiss}
    >
      <View className="flex-1 justify-end bg-black/50">
        <View
          accessibilityViewIsModal
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
          className="max-h-[85%] gap-4 rounded-t-2xl border-t border-border bg-card px-5 pt-5"
        >
          <View className="flex-row items-center gap-3">
            <AppLogo variant="badge" size={40} />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text variant="heading">
                {forced ? 'Update required' : 'New version available'}
              </Text>
              <Text variant="muted">
                Trip Room {manifest.tag} · {formatBytes(asset.sizeBytes)} · {asset.abi}
              </Text>
            </View>
          </View>

          {forced ? (
            <StatusBanner
              tone="owed"
              title="Critical update"
              message="This older version is no longer supported. Update to continue — your saved data will not be deleted."
            />
          ) : null}

          {stage === 'permission_needed' ? (
            <StatusBanner
              tone="owed"
              title="Allow installing updates"
              message='Android needs "Install unknown apps" permission enabled for Trip Room so the verified update can install. Tap Open Settings, turn it on, then return here.'
            />
          ) : null}

          {stage === 'error' && errorMessage ? (
            <StatusBanner tone="destructive" title="Update failed" message={errorMessage} />
          ) : null}

          {stage === 'prompt' || stage === 'error' ? (
            <ScrollView className="max-h-40 rounded-lg border border-border bg-background p-3">
              <Text variant="label" className="mb-1">
                What&apos;s new
              </Text>
              <Text variant="muted">{manifest.notes || 'Bug fixes and improvements.'}</Text>
            </ScrollView>
          ) : null}

          {isBusy ? (
            <View className="gap-2">
              <View className="h-3 w-full overflow-hidden rounded-full bg-muted">
                <View
                  className="h-3 rounded-full bg-primary"
                  style={{ width: `${stage === 'verifying' ? 100 : percent}%` }}
                />
              </View>
              <Text variant="muted">
                {stage === 'verifying'
                  ? 'Verifying SHA-256 checksum...'
                  : `Downloading update... ${percent}%`}
              </Text>
            </View>
          ) : null}

          <View className="gap-2">
            {stage === 'permission_needed' ? (
              <>
                <Button label="Open Settings" size="lg" onPress={handleOpenSettings} />
                {verifiedApkUri ? (
                  <Button
                    label="I enabled it — Install now"
                    variant="outline"
                    onPress={() => void installVerifiedApk(verifiedApkUri)}
                  />
                ) : null}
              </>
            ) : stage === 'error' ? (
              <>
                <Button label="Retry" size="lg" onPress={handleStartDownload} />
                <Button
                  label="Open release in browser"
                  variant="outline"
                  onPress={handleOpenInBrowser}
                />
              </>
            ) : (
              <Button
                label={isBusy ? (stage === 'verifying' ? 'Verifying...' : `Downloading ${percent}%`) : 'Update now'}
                size="lg"
                loading={isBusy}
                onPress={handleStartDownload}
              />
            )}

            {!forced ? (
              <Button
                label="Later"
                variant="secondary"
                disabled={isBusy}
                onPress={onDismiss}
              />
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}
