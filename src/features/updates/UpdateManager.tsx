import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';

import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import {
  checkForApkUpdate,
  type ApkCheckResult,
} from './apkUpdater';
import { ApkUpdateSheet } from './ApkUpdateSheet';
import { OtaUpdateSheet } from './OtaUpdateSheet';
import type { ApkAssetInfo, ReleaseUpdateManifest } from './versionCompare';

interface ActiveApkUpdate {
  forced: boolean;
  manifest: ReleaseUpdateManifest;
  asset: ApkAssetInfo;
}

interface UpdateManagerContextValue {
  checkNow: () => Promise<ApkCheckResult>;
  isChecking: boolean;
}

const UpdateManagerContext = createContext<UpdateManagerContextValue | null>(null);

export function UpdateManagerProvider({ children }: { children: ReactNode }) {
  const network = useNetworkStatus();
  const [isChecking, setIsChecking] = useState(false);
  const [activeUpdate, setActiveUpdate] = useState<ActiveApkUpdate | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);

  const runCheck = useCallback(
    async (force: boolean): Promise<ApkCheckResult> => {
      if (isChecking) {
        return { status: 'throttled' };
      }
      setIsChecking(true);
      try {
        const result = await checkForApkUpdate({
          force,
          isOffline: network.isOffline,
        });
        if (result.status === 'update_available') {
          setActiveUpdate({
            forced: result.forced,
            manifest: result.manifest,
            asset: result.asset,
          });
          setSheetVisible(true);
        }
        return result;
      } finally {
        setIsChecking(false);
      }
    },
    [isChecking, network.isOffline]
  );

  // Automatic check once on app open (respects 6-hour throttle, silent when offline).
  // Calls checkForApkUpdate directly without toggling manual spinner state in effect.
  useEffect(() => {
    if (__DEV__ || Platform.OS !== 'android') return;
    if (network.isChecking || network.isOffline) return;

    let cancelled = false;
    void checkForApkUpdate({ force: false, isOffline: false }).then((result) => {
      if (cancelled) return;
      if (result.status === 'update_available') {
        setActiveUpdate({
          forced: result.forced,
          manifest: result.manifest,
          asset: result.asset,
        });
        setSheetVisible(true);
      }
    });

    return () => {
      cancelled = true;
    };
    // Run only once when network status first resolves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network.isChecking]);

  const checkNow = useCallback(() => runCheck(true), [runCheck]);

  const value = useMemo<UpdateManagerContextValue>(
    () => ({ checkNow, isChecking }),
    [checkNow, isChecking]
  );

  return (
    <UpdateManagerContext.Provider value={value}>
      {children}
      <OtaUpdateSheet />
      {activeUpdate ? (
        <ApkUpdateSheet
          visible={sheetVisible}
          forced={activeUpdate.forced}
          manifest={activeUpdate.manifest}
          asset={activeUpdate.asset}
          onDismiss={() => {
            if (!activeUpdate.forced) setSheetVisible(false);
          }}
        />
      ) : null}
    </UpdateManagerContext.Provider>
  );
}

export function useManualUpdateCheck(): UpdateManagerContextValue {
  const ctx = useContext(UpdateManagerContext);
  if (!ctx) {
    return {
      checkNow: async () => ({ status: 'skipped_platform' }),
      isChecking: false,
    };
  }
  return ctx;
}
