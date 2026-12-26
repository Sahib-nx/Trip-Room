import { useEffect, useRef, useState } from 'react';
import * as Updates from 'expo-updates';
import { View } from 'react-native';

import { AppLogo } from '@/components/AppLogo';
import { GlassSheet } from '@/components/GlassSheet';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useUpdateGuard } from './UpdateGuardContext';

/**
 * Background OTA updater (expo-updates + EAS Update).
 * Downloads silently in the background, then shows a Field Ledger bottom sheet.
 * Never restarts while the user is typing or has unsaved work.
 */
export function OtaUpdateSheet() {
  const { isUnsafeToRestart } = useUpdateGuard();
  const { isUpdateAvailable, isUpdatePending } = Updates.useUpdates();

  const [dismissed, setDismissed] = useState(false);
  const [isRestarting, setIsRestarting] = useState(false);
  const startedFetchRef = useRef(false);

  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    if (isUpdateAvailable && !isUpdatePending && !startedFetchRef.current) {
      startedFetchRef.current = true;
      void Updates.fetchUpdateAsync().catch(() => {
        startedFetchRef.current = false;
      });
    }
  }, [isUpdateAvailable, isUpdatePending]);

  const visible = !__DEV__ && Updates.isEnabled && isUpdatePending && !dismissed;
  if (!visible) return null;

  async function handleRestart() {
    if (isUnsafeToRestart || isRestarting) return;
    setIsRestarting(true);
    try {
      await Updates.reloadAsync();
    } catch {
      setIsRestarting(false);
    }
  }

  return (
    <GlassSheet
      visible={visible}
      isBusy={isRestarting}
      onClose={() => setDismissed(true)}
      panelClassName="gap-4"
    >
      <View className="flex-row items-center gap-3">
        <AppLogo variant="badge" size={40} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text variant="heading">Update ready</Text>
          <Text variant="muted">
            A quick update to Trip Room finished downloading in the background.
          </Text>
        </View>
      </View>

      {isUnsafeToRestart ? (
        <Text className="text-sm leading-5 text-owed">
          Finish typing or save your changes before restarting.
        </Text>
      ) : null}

      <View className="gap-2">
        <Button
          label={isRestarting ? 'Restarting...' : 'Restart to update'}
          size="lg"
          loading={isRestarting}
          disabled={isUnsafeToRestart}
          onPress={handleRestart}
        />
        <Button
          label="Later"
          variant="secondary"
          disabled={isRestarting}
          onPress={() => setDismissed(true)}
        />
      </View>
    </GlassSheet>
  );
}
