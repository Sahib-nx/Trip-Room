import '../global.css';

import { useEffect } from 'react';
import { PortalHost } from '@rn-primitives/portal';
import { Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { QueryProvider } from '@/components/QueryProvider';
import { NAV_THEME } from '@/constants/theme';
import { applySavedThemePreferenceSync, useAppTheme } from '@/hooks/useAppTheme';
import { registerSupabaseAppStateRefresh } from '@/lib/supabase';

// Apply saved theme before first render to prevent cold-start theme flashing.
applySavedThemePreferenceSync();
void SplashScreen.preventAutoHideAsync().catch(() => {});

function RootNavigator() {
  const { resolvedTheme, isDark, colors } = useAppTheme();

  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => {});
  }, []);

  useEffect(() => {
    return registerSupabaseAppStateRefresh();
  }, []);

  return (
    <ThemeProvider value={NAV_THEME[resolvedTheme]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      />
      <PortalHost />
    </ThemeProvider>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryProvider userId={null}>
        <RootNavigator />
      </QueryProvider>
    </SafeAreaProvider>
  );
}
