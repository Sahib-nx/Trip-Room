import '../global.css';

import { useEffect } from 'react';
import { PortalHost } from '@rn-primitives/portal';
import { Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { QueryProvider } from '@/components/QueryProvider';
import { NAV_THEME } from '@/constants/theme';
import { AuthProvider, useAuth } from '@/features/auth/AuthProvider';
import { OfflineQueueProvider } from '@/features/offline/OfflineQueueProvider';
import { UpdateGuardProvider } from '@/features/updates/UpdateGuardContext';
import { UpdateManagerProvider } from '@/features/updates/UpdateManager';
import { applySavedThemePreferenceSync, useAppTheme } from '@/hooks/useAppTheme';
import { registerSupabaseAppStateRefresh } from '@/lib/supabase';

// Apply saved theme before first render to prevent cold-start theme flashing.
applySavedThemePreferenceSync();
void SplashScreen.preventAutoHideAsync().catch(() => {});

function AppShell() {
  const { userId, isInitializing } = useAuth();
  const { resolvedTheme, isDark, colors } = useAppTheme();

  useEffect(() => {
    if (!isInitializing) {
      void SplashScreen.hideAsync().catch(() => {});
    }
  }, [isInitializing]);

  useEffect(() => {
    return registerSupabaseAppStateRefresh();
  }, []);

  const stackHeaderOptions = {
    headerShown: true,
    headerStyle: { backgroundColor: isDark ? '#051215' : colors.background },
    headerTintColor: colors.foreground,
    headerShadowVisible: false,
  };

  return (
    <QueryProvider userId={userId}>
      <OfflineQueueProvider>
        <UpdateGuardProvider>
          <UpdateManagerProvider>
            <ThemeProvider value={NAV_THEME[resolvedTheme]}>
              <StatusBar style={isDark ? 'light' : 'dark'} />
              <Stack
                screenOptions={{
                  headerShown: false,
                  contentStyle: { backgroundColor: colors.background },
                }}
              >
                <Stack.Screen name="index" />
                <Stack.Screen name="(auth)/sign-in" />
                <Stack.Screen name="(auth)/onboarding" />
                <Stack.Screen name="profile" options={{ ...stackHeaderOptions, title: 'Profile' }} />
                <Stack.Screen name="trips/new" options={{ ...stackHeaderOptions, title: 'New trip' }} />
                <Stack.Screen name="trip/[tripId]/index" options={{ headerShown: false }} />
                <Stack.Screen
                  name="trip/[tripId]/members"
                  options={{ ...stackHeaderOptions, title: 'Members & invite' }}
                />
                <Stack.Screen
                  name="invite/[token]"
                  options={{ ...stackHeaderOptions, title: 'Trip invitation' }}
                />
              </Stack>
              <PortalHost />
            </ThemeProvider>
          </UpdateManagerProvider>
        </UpdateGuardProvider>
      </OfflineQueueProvider>
    </QueryProvider>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </SafeAreaProvider>
  );
}
