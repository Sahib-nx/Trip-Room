import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppLogo } from '@/components/AppLogo';
import { AlpineBackground } from '@/components/GlassComponents';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { useMyProfile } from '@/features/auth/useMyProfile';
import {
  clearPendingInviteToken,
  savePendingInviteToken,
} from '@/features/trips/pendingInvite';
import {
  getInvitePreviewByToken,
  joinTripByToken,
  tripQueryKeys,
  type InvitePreviewResult,
} from '@/features/trips/tripsApi';
import { formatDateRange, formatTripType } from '@/features/trips/validation';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';

export default function InviteByTokenScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { userId, isInitializing } = useAuth();
  const profileQuery = useMyProfile(userId);
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const [preview, setPreview] = useState<InvitePreviewResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isJoining, setIsJoining] = useState(false);

  const isFullySignedIn = Boolean(userId && profileQuery.profile);

  // Save token if opened before sign-in or onboarding finishes.
  useEffect(() => {
    if (!token || isInitializing) return;
    if (!userId || profileQuery.isConfirmedMissing) {
      savePendingInviteToken(token);
    } else if (profileQuery.profile) {
      clearPendingInviteToken();
    }
  }, [token, isInitializing, userId, profileQuery.isConfirmedMissing, profileQuery.profile]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void getInvitePreviewByToken(token, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setPreview(res);
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setLoadError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => controller.abort();
  }, [token, network.isOffline]);

  async function handleJoin() {
    if (!token || isJoining) return;
    if (!userId) {
      savePendingInviteToken(token);
      router.replace('/(auth)/sign-in');
      return;
    }
    if (!profileQuery.profile) {
      savePendingInviteToken(token);
      router.replace('/');
      return;
    }

    setLoadError(null);
    setIsJoining(true);
    try {
      const result = await joinTripByToken(token, network.isOffline);
      if (result.ok) {
        clearPendingInviteToken();
        await queryClient.invalidateQueries({ queryKey: tripQueryKeys.myTrips(userId) });
        router.replace({ pathname: '/trip/[tripId]', params: { tripId: result.tripId } });
      } else {
        setLoadError(result.message);
      }
    } catch (err) {
      setLoadError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setIsJoining(false);
    }
  }

  return (
    <AlpineBackground>
    <SafeAreaView
      style={{ flex: 1, backgroundColor: 'transparent' }}
      edges={['bottom', 'left', 'right']}
    >
      <ScrollView
        className="flex-1 bg-transparent"
        contentContainerClassName="mx-auto w-full max-w-md px-4 py-6 gap-5"
      >
        <View className="flex-row items-center gap-3">
          <AppLogo variant="badge" size={40} />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text variant="heading">Trip Room</Text>
            <Text variant="muted">Trip invitation</Text>
          </View>
        </View>

        {network.isOffline ? (
          <StatusBanner
            tone="owed"
            title="You are offline"
            message="Reconnect to load or accept this invitation."
          />
        ) : null}

        {loadError ? (
          <StatusBanner tone="destructive" title="Could not open invite" message={loadError} />
        ) : null}

        {isLoading ? (
          <Card>
            <CardContent className="gap-3 py-2">
              <View className="h-6 w-44 rounded bg-muted" />
              <View className="h-4 w-2/3 rounded bg-muted" />
            </CardContent>
          </Card>
        ) : preview && !preview.ok ? (
          <Card>
            <CardHeader>
              <Text variant="heading">Invite unavailable</Text>
              <Text variant="muted">{preview.message}</Text>
            </CardHeader>
            <CardContent>
              <Button label="Go to Trips" onPress={() => router.replace('/')} />
            </CardContent>
          </Card>
        ) : preview && preview.ok ? (
          <Card>
            <CardHeader>
              <Text variant="title">{preview.name}</Text>
              <Text variant="muted">
                {formatTripType(preview.tripType)} ·{' '}
                {formatDateRange(preview.startDate, preview.endDate)} · {preview.memberCount}{' '}
                member{preview.memberCount === 1 ? '' : 's'}
              </Text>
            </CardHeader>
            <CardContent className="gap-3">
              <Text variant="muted">
                Link expires {new Date(preview.expiresAt).toLocaleString()}.
              </Text>
              {preview.alreadyMember && isFullySignedIn ? (
                <Button
                  label="Open trip"
                  size="lg"
                  onPress={() =>
                    router.replace({
                      pathname: '/trip/[tripId]',
                      params: { tripId: preview.tripId },
                    })
                  }
                />
              ) : isFullySignedIn ? (
                <Button
                  label={isJoining ? 'Joining...' : 'Join trip'}
                  size="lg"
                  loading={isJoining}
                  disabled={network.isOffline}
                  onPress={handleJoin}
                />
              ) : (
                <Button
                  label={userId ? 'Finish profile to join' : 'Sign in to join'}
                  size="lg"
                  onPress={handleJoin}
                />
              )}
              <Button
                label="Back to Trips"
                variant="secondary"
                disabled={isJoining}
                onPress={() => router.replace('/')}
              />
            </CardContent>
          </Card>
        ) : null}
      </ScrollView>
    </SafeAreaView>
    </AlpineBackground>
  );
}
