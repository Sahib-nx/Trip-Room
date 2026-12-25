import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import type { QueryClient } from '@tanstack/react-query';

import { clearUserCache } from '@/lib/queryClient';
import { supabase } from '@/lib/supabase';
import { signOutGoogle } from './googleAuth';

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  userId: string | null;
  isInitializing: boolean;
  isSupabaseConfigured: boolean;
  signOut: (queryClient: QueryClient) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(supabase !== null);

  useEffect(() => {
    if (!supabase) {
      return;
    }

    let isMounted = true;

    void supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!isMounted) return;
        setSession(data.session ?? null);
        setIsInitializing(false);
      })
      .catch(() => {
        if (!isMounted) return;
        setSession(null);
        setIsInitializing(false);
      });

    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!isMounted) return;
      setSession(nextSession ?? null);
      setIsInitializing(false);
    });

    return () => {
      isMounted = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const signOut = useCallback(
    async (queryClient: QueryClient) => {
      const previousUserId = session?.user.id ?? null;

      // Clear in-memory and persisted user cache immediately (offline-safe).
      await clearUserCache(queryClient, previousUserId);

      // Local-scope sign-out works even when offline; remote revocation happens if online.
      if (supabase) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch {
          // Ensure React state still signs out cleanly.
        }
      }

      await signOutGoogle();
      setSession(null);
    },
    [session?.user.id]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      userId: session?.user.id ?? null,
      isInitializing,
      isSupabaseConfigured: supabase !== null,
      signOut,
    }),
    [session, isInitializing, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider.');
  }
  return ctx;
}
