import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface UpdateGuardContextValue {
  isUnsafeToRestart: boolean;
  setTyping: (sourceId: string, active: boolean) => void;
  setUnsavedChanges: (sourceId: string, dirty: boolean) => void;
}

const UpdateGuardContext = createContext<UpdateGuardContextValue | null>(null);

/**
 * Tracks active text inputs and unsaved forms so OTA updates NEVER force a restart
 * while the user is typing or has unsaved work.
 */
export function UpdateGuardProvider({ children }: { children: ReactNode }) {
  const typingSources = useRef<Set<string>>(new Set());
  const unsavedSources = useRef<Set<string>>(new Set());
  const [isUnsafeToRestart, setIsUnsafeToRestart] = useState(false);

  const sync = useCallback(() => {
    setIsUnsafeToRestart(typingSources.current.size > 0 || unsavedSources.current.size > 0);
  }, []);

  const setTyping = useCallback(
    (sourceId: string, active: boolean) => {
      if (active) typingSources.current.add(sourceId);
      else typingSources.current.delete(sourceId);
      sync();
    },
    [sync]
  );

  const setUnsavedChanges = useCallback(
    (sourceId: string, dirty: boolean) => {
      if (dirty) unsavedSources.current.add(sourceId);
      else unsavedSources.current.delete(sourceId);
      sync();
    },
    [sync]
  );

  const value = useMemo<UpdateGuardContextValue>(
    () => ({ isUnsafeToRestart, setTyping, setUnsavedChanges }),
    [isUnsafeToRestart, setTyping, setUnsavedChanges]
  );

  return <UpdateGuardContext.Provider value={value}>{children}</UpdateGuardContext.Provider>;
}

export function useUpdateGuard(): UpdateGuardContextValue {
  const ctx = useContext(UpdateGuardContext);
  if (!ctx) {
    return {
      isUnsafeToRestart: false,
      setTyping: () => {},
      setUnsavedChanges: () => {},
    };
  }
  return ctx;
}

export function useTrackUnsavedChanges(sourceId: string, isDirty: boolean): void {
  const { setUnsavedChanges } = useUpdateGuard();
  useEffect(() => {
    setUnsavedChanges(sourceId, isDirty);
    return () => setUnsavedChanges(sourceId, false);
  }, [sourceId, isDirty, setUnsavedChanges]);
}
