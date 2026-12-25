import { useEffect, useState } from 'react';
import NetInfo, { NetInfoStateType } from '@react-native-community/netinfo';

export interface NetworkStatus {
  isConnected: boolean | null;
  isInternetReachable: boolean | null;
  connectionType: NetInfoStateType;
  isOffline: boolean;
  isChecking: boolean;
}

const INITIAL_STATUS: NetworkStatus = {
  isConnected: null,
  isInternetReachable: null,
  connectionType: NetInfoStateType.unknown,
  isOffline: false,
  isChecking: true,
};

export function useNetworkStatus(): NetworkStatus {
  const [status, setStatus] = useState<NetworkStatus>(INITIAL_STATUS);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const isOffline =
        state.isConnected === false || state.isInternetReachable === false;
      setStatus({
        isConnected: state.isConnected,
        isInternetReachable: state.isInternetReachable,
        connectionType: state.type,
        isOffline,
        isChecking: false,
      });
    });

    return () => {
      unsubscribe();
    };
  }, []);

  return status;
}
