import { Image } from 'expo-image';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { getAvatarPublicUrl } from '@/features/auth/avatarImage';
import { useMyProfile } from '@/features/auth/useMyProfile';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { supabaseEnv } from '@/lib/env';
import { normalizeError } from '@/lib/errors';

/**
 * Trips home screen (Phase 2 implements trips list & invitations).
 * Strictly enforces Phase 1 auth gating:
 * - Signed out -> /(auth)/sign-in
 * - Server CONFIRMS no profile -> /(auth)/onboarding
 * - Offline or error checking profile -> cached profile or Retry (NEVER onboarding!)
 */
export default function TripsHomeScreen() {
  const { userId, isInitializing, isSupabaseConfigured, signOut } = useAuth();
  const { colors } = useAppTheme();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const profileQuery = useMyProfile(userId);

  if (isInitializing) {
    return (
      <SafeAreaView
        style={{ flex: 1, backgroundColor: colors.background }}
        edges={['top', 'bottom', 'left', 'right']}
      >
        <View className="flex-1 justify-center px-6 gap-3">
          <View className="h-8 w-40 rounded-md bg-muted" />
          <View className="h-24 w-full rounded-xl bg-muted" />
        </View>
      </SafeAreaView>
    );
  }

  if (!isSupabaseConfigured) {
    return (
      <SafeAreaView
        style={{ flex: 1, backgroundColor: colors.background }}
        edges={['top', 'bottom', 'left', 'right']}
      >
        <ScrollView
          className="flex-1 bg-background"
          contentContainerClassName="mx-auto w-full max-w-md px-4 py-8 gap-5"
        >
          <View className="gap-1">
            <Text variant="title">Trip Room</Text>
            <Text variant="muted">Finish configuring Supabase and Google sign-in to start.</Text>
          </View>
          <StatusBanner
            tone={supabaseEnv.status === 'invalid' ? 'destructive' : 'info'}
            title={
              supabaseEnv.status === 'invalid'
                ? 'Supabase key warning'
                : 'Supabase not configured yet'
            }
            message={
              supabaseEnv.status === 'configured'
                ? 'Restart the app to finish connecting.'
                : supabaseEnv.message
            }
          />
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (!userId) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  // Only route to onboarding when the SERVER confirmed there is no profile row.
  if (profileQuery.isConfirmedMissing) {
    return <Redirect href="/(auth)/onboarding" />;
  }

  const profile = profileQuery.profile;
  const avatarUrl = getAvatarPublicUrl(profile?.avatar_path);

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'bottom', 'left', 'right']}
    >
      <ScrollView
        className="flex-1 bg-background"
        contentContainerClassName="mx-auto w-full max-w-xl px-4 py-5 gap-5"
      >
        {/* Top bar */}
        <View className="flex-row items-center justify-between gap-3">
          <View className="flex-1 gap-0.5">
            <Text variant="title">Trips</Text>
            {profile ? (
              <Text variant="muted">
                {profile.display_name} · @{profile.username}
              </Text>
            ) : (
              <Text variant="muted">Loading account...</Text>
            )}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open profile settings"
            onPress={() => router.push('/profile')}
            android_ripple={
              Platform.OS === 'android' ? { color: colors.secondary, borderless: false } : undefined
            }
            style={({ pressed }) => [pressed && { opacity: 0.8 }]}
            className="h-12 w-12 items-center justify-center overflow-hidden rounded-full border border-border bg-secondary"
          >
            {avatarUrl ? (
              <Image
                source={{ uri: avatarUrl }}
                style={{ width: 48, height: 48 }}
                contentFit="cover"
              />
            ) : (
              <Text variant="label" className="text-secondary-foreground">
                {profile ? profile.display_name.slice(0, 2).toUpperCase() : 'ME'}
              </Text>
            )}
          </Pressable>
        </View>

        {network.isOffline ? (
          <StatusBanner
            tone="owed"
            title="You are offline"
            message={
              profile
                ? 'Showing your cached profile. Some updates need an internet connection.'
                : 'Reconnect to load your profile.'
            }
          />
        ) : null}

        {/* Failed profile check with NO cached profile -> Retry (never onboarding!) */}
        {!profile && profileQuery.isError ? (
          <View className="gap-3">
            <StatusBanner
              tone="destructive"
              title="Could not check your profile"
              message={
                normalizeError(profileQuery.error, { isOffline: network.isOffline }).userMessage
              }
              actionLabel="Retry"
              onAction={() => void profileQuery.refetch()}
              actionLoading={profileQuery.isFetching}
            />
            <Button
              label="Sign out"
              variant="secondary"
              onPress={() => {
                void signOut(queryClient).then(() => router.replace('/(auth)/sign-in'));
              }}
            />
          </View>
        ) : null}

        {/* Lightweight skeleton when no cached profile exists yet and check is running */}
        {!profile && !profileQuery.isError ? (
          <Card>
            <CardContent className="gap-3 py-2">
              <View className="h-5 w-36 rounded bg-muted" />
              <View className="h-4 w-full rounded bg-muted" />
              <View className="h-4 w-2/3 rounded bg-muted" />
            </CardContent>
          </Card>
        ) : null}

        {/* Clean empty state once profile is loaded (cached or fresh) */}
        {profile ? (
          <Card>
            <CardHeader>
              <Text variant="heading">No trips yet</Text>
              <Text variant="muted">
                You are signed in and your profile is ready. Trip creation and invitations arrive in Phase 2.
              </Text>
            </CardHeader>
            <CardContent>
              <Button
                label="Edit profile"
                variant="outline"
                onPress={() => router.push('/profile')}
              />
            </CardContent>
          </Card>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
