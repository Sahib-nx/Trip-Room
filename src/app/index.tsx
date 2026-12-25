import { Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Card, CardContent, CardDivider, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { type ThemePreference } from '@/constants/theme';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { supabaseEnv } from '@/lib/env';
import { cn } from '@/lib/utils';

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/**
 * Phase 0 setup & Trail theme screen (temporary debug UI).
 * Will be replaced by Trips home screen and Auth flow in Phases 1–2.
 */
export default function PhaseZeroScreen() {
  const { preference, resolvedTheme, colors, setPreference } = useAppTheme();
  const network = useNetworkStatus();

  const swatches = [
    { name: 'Background', hex: colors.background, role: 'Canvas surface' },
    { name: 'Card', hex: colors.card, role: 'Summary & sheet surface' },
    { name: 'Primary', hex: colors.primary, role: 'Actions & settled state' },
    { name: 'Owed', hex: colors.owed, role: 'Pending money owed' },
    { name: 'Secondary', hex: colors.secondary, role: 'Neutral surfaces' },
    { name: 'Destructive', hex: colors.destructive, role: 'Errors & removal' },
    { name: 'Input Border', hex: colors.inputBorder, role: 'Form boundary (>=3:1)' },
  ] as const;

  const networkTitle = network.isChecking
    ? 'Checking network...'
    : network.isOffline
      ? 'Offline'
      : 'Online';

  const networkDetail = network.isChecking
    ? 'Reading device connectivity from NetInfo.'
    : network.isOffline
      ? 'No active internet connection. Cached screens will stay available in later phases.'
      : `Connected via ${network.connectionType}.`;

  const supabaseConfigured = supabaseEnv.status === 'configured';
  const supabaseTitle =
    supabaseEnv.status === 'configured'
      ? 'Supabase configured'
      : supabaseEnv.status === 'invalid'
        ? 'Supabase key warning'
        : 'Supabase not configured yet';
  const supabaseMessage =
    supabaseEnv.status === 'configured'
      ? 'Public URL and publishable key validated. Auth screens arrive in Phase 1.'
      : supabaseEnv.message;

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'bottom', 'left', 'right']}
    >
      <ScrollView
        className="flex-1 bg-background"
        contentContainerClassName="mx-auto w-full max-w-xl px-4 py-6 gap-5"
      >
        {/* Brand header */}
        <View className="gap-1">
          <View className="flex-row items-center gap-2.5">
            <View
              accessible={false}
              className="h-8 w-8 items-center justify-center rounded-lg bg-primary"
            >
              <Text className="text-sm font-bold text-primary-foreground">TR</Text>
            </View>
            <Text variant="title">Trip Room</Text>
          </View>
          <Text variant="muted">
            Shared checklists, expenses, and settlements for trips, treks, and camps.
          </Text>
        </View>

        {/* Live offline alert when disconnected */}
        {network.isOffline ? (
          <StatusBanner
            tone="owed"
            title="You are offline"
            message="Device connectivity is lost. Reconnect to reach Supabase services."
          />
        ) : null}

        {/* Working theme selector */}
        <Card>
          <CardHeader>
            <Text variant="heading">Appearance</Text>
            <Text variant="muted">
              Saved on this device to prevent cold-start flash. Active: {resolvedTheme}.
            </Text>
          </CardHeader>
          <CardContent>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel="Theme preference"
              className="flex-row gap-2 rounded-lg bg-muted p-1"
            >
              {THEME_OPTIONS.map((option) => {
                const selected = preference === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityLabel={`${option.label} theme`}
                    accessibilityState={{ selected }}
                    onPress={() => setPreference(option.value)}
                    android_ripple={
                      Platform.OS === 'android' ? { color: colors.secondary } : undefined
                    }
                    style={({ pressed }) => [pressed && { opacity: 0.8 }]}
                    className={cn(
                      'min-h-12 flex-1 items-center justify-center rounded-md px-2',
                      selected ? 'bg-primary' : 'bg-transparent'
                    )}
                  >
                    <Text
                      variant="label"
                      className={
                        selected ? 'text-primary-foreground' : 'text-foreground'
                      }
                    >
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </CardContent>
        </Card>

        {/* Temporary Phase 0 setup status cards */}
        <Card>
          <CardHeader>
            <Text variant="heading">Setup Status</Text>
            <Text variant="muted">Temporary Phase 0 debug view (Field Ledger).</Text>
          </CardHeader>
          <CardContent className="gap-0">
            <View className="flex-row items-start justify-between gap-3 py-1">
              <View className="flex-1 gap-0.5">
                <Text variant="label">{networkTitle}</Text>
                <Text variant="muted">{networkDetail}</Text>
              </View>
              <View
                className={cn(
                  'rounded-md px-2.5 py-1',
                  network.isOffline ? 'bg-owed' : 'bg-primary'
                )}
              >
                <Text
                  variant="mono"
                  className={
                    network.isOffline
                      ? 'text-owed-foreground'
                      : 'text-primary-foreground'
                  }
                >
                  {network.isChecking ? 'INIT' : network.isOffline ? 'OFFLINE' : 'OK'}
                </Text>
              </View>
            </View>

            <CardDivider />

            <View className="flex-row items-start justify-between gap-3 py-1">
              <View className="flex-1 gap-0.5">
                <Text variant="label">{supabaseTitle}</Text>
                <Text variant="muted">{supabaseMessage}</Text>
              </View>
              <View
                className={cn(
                  'rounded-md px-2.5 py-1',
                  supabaseConfigured
                    ? 'bg-primary'
                    : supabaseEnv.status === 'invalid'
                      ? 'bg-destructive'
                      : 'bg-secondary'
                )}
              >
                <Text
                  variant="mono"
                  className={
                    supabaseConfigured
                      ? 'text-primary-foreground'
                      : supabaseEnv.status === 'invalid'
                        ? 'text-destructive-foreground'
                        : 'text-secondary-foreground'
                  }
                >
                  {supabaseConfigured
                    ? 'READY'
                    : supabaseEnv.status === 'invalid'
                      ? 'WARN'
                      : 'ENV'}
                </Text>
              </View>
            </View>

            <CardDivider />

            <View className="gap-0.5 py-1">
              <Text variant="label">Sample Ledger Formatting</Text>
              <View className="flex-row items-baseline justify-between">
                <Text variant="muted">You owe for camp fuel</Text>
                <Text variant="money" className="text-owed">
                  ₹450.00
                </Text>
              </View>
              <View className="flex-row items-baseline justify-between">
                <Text variant="muted">Settled share</Text>
                <Text variant="money" className="text-primary">
                  ₹1,200.00
                </Text>
              </View>
            </View>
          </CardContent>
        </Card>

        {/* Trail color palette preview */}
        <Card>
          <CardHeader>
            <Text variant="heading">Trail Palette</Text>
            <Text variant="muted">
              Direction A — Field Ledger ({resolvedTheme} mode). All contrast pairs verified.
            </Text>
          </CardHeader>
          <CardContent className="gap-0">
            {swatches.map((swatch, index) => (
              <View key={swatch.name}>
                {index > 0 ? <CardDivider /> : null}
                <View className="flex-row items-center gap-3 py-1">
                  <View
                    accessible={false}
                    className="h-10 w-10 rounded-lg border border-border"
                    style={{ backgroundColor: swatch.hex }}
                  />
                  <View className="flex-1">
                    <Text variant="label">{swatch.name}</Text>
                    <Text variant="muted">{swatch.role}</Text>
                  </View>
                  <Text variant="mono" className="text-muted-foreground">
                    {swatch.hex}
                  </Text>
                </View>
              </View>
            ))}
          </CardContent>
        </Card>

        <Text variant="muted" className="text-center">
          Phase 0 foundation · io.github.sahibnx.triproom
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}
