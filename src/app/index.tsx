import { useEffect, useState } from 'react';
import { Image } from 'expo-image';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { FlatList, Platform, Pressable, RefreshControl, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  ArrowRightIcon,
  CalendarIcon,
  MountainIcon,
  PinIcon,
} from '@/components/AlpineIcons';
import { AppLogo } from '@/components/AppLogo';
import { GLASS_RIPPLE, GlassCard } from '@/components/GlassCard';
import { AlpineBackground } from '@/components/GlassComponents';
import { StackedMemberAvatars } from '@/components/MemberAvatar';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { getAvatarPublicUrl } from '@/features/auth/avatarImage';
import { useMyProfile } from '@/features/auth/useMyProfile';
import { JoinWithCodeModal } from '@/features/trips/JoinWithCodeModal';
import {
  clearPendingInviteToken,
  getPendingInviteToken,
} from '@/features/trips/pendingInvite';
import {
  tripQueryKeys,
  type MyTripListItem,
  type PendingInvitationItem,
} from '@/features/trips/tripsApi';
import {
  useMyPendingInvitations,
  useMyTrips,
  useRespondToInvitation,
} from '@/features/trips/useTrips';
import { formatDateRange, formatTripType } from '@/features/trips/validation';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { supabaseEnv } from '@/lib/env';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';

const TRIP_COVER_ALPINE = require('../../assets/images/trip-cover-alpine.jpg');

/**
 * Trips home screen (Phase 2).
 * - Preserves Phase 1 auth/onboarding safety (onboarding ONLY on server-confirmed null).
 * - Opens any pending invite token saved before sign-in/onboarding.
 * - Lists trips with cached data first, pull-to-refresh, virtualized FlatList.
 */
export default function TripsHomeScreen() {
  const { userId, isInitializing, isSupabaseConfigured, signOut } = useAuth();
  const { colors, isDark } = useAppTheme();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const profileQuery = useMyProfile(userId);
  // Start trips & invitations in parallel with profile (off userId) to remove the extra waterfall wave.
  // Auth/onboarding guards below still hold: missing profile redirects cleanly to onboarding.
  const tripsQuery = useMyTrips(userId);
  const invitesQuery = useMyPendingInvitations(userId);
  const respondMutation = useRespondToInvitation(userId);

  const [joinCodeOpen, setJoinCodeOpen] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [actingInviteId, setActingInviteId] = useState<string | null>(null);

  // Resume any invite link opened before signing in or completing onboarding.
  const hasProfile = Boolean(profileQuery.profile);
  useEffect(() => {
    if (!userId || !hasProfile) return;
    const pendingToken = getPendingInviteToken();
    if (pendingToken) {
      clearPendingInviteToken();
      router.push({ pathname: '/invite/[token]', params: { token: pendingToken } });
    }
  }, [userId, hasProfile, router]);

  if (isInitializing) {
    return (
      <SafeAreaView
        style={{ flex: 1, backgroundColor: colors.background }}
        edges={['top', 'bottom', 'left', 'right']}
      >
        <View className="flex-1 justify-center gap-3 px-6">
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
        <View className="mx-auto w-full max-w-md flex-1 justify-center gap-5 px-4 py-8">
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
        </View>
      </SafeAreaView>
    );
  }

  if (!userId) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  if (profileQuery.isConfirmedMissing) {
    return <Redirect href="/(auth)/onboarding" />;
  }

  const profile = profileQuery.profile;
  const avatarUrl = getAvatarPublicUrl(profile?.avatar_path);
  const trips = tripsQuery.data ?? [];
  const pendingInvites = invitesQuery.data ?? [];
  const isRefreshing = tripsQuery.isRefetching || invitesQuery.isRefetching;

  async function handleRespond(inv: PendingInvitationItem, accept: boolean) {
    if (actingInviteId) return;
    setInviteError(null);
    setActingInviteId(inv.id);
    try {
      const tripId = await respondMutation.mutateAsync({
        invitationId: inv.id,
        accept,
        isOffline: network.isOffline,
      });
      if (accept && tripId) {
        router.push({ pathname: '/trip/[tripId]', params: { tripId } });
      }
    } catch (error) {
      setInviteError(normalizeError(error, { isOffline: network.isOffline }).userMessage);
    } finally {
      setActingInviteId(null);
    }
  }

  function renderTripRow({ item }: { item: MyTripListItem }) {
    const content = (
      <View className="flex-row items-center gap-3.5">
        {isDark ? (
          <Image
            source={TRIP_COVER_ALPINE}
            style={{ width: 88, height: 88, borderRadius: 16 }}
            contentFit="cover"
            accessible={false}
          />
        ) : null}
        <View className="min-w-0 flex-1 gap-2">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 gap-1">
              <Text variant="heading" className="text-[20px] leading-6">
                {item.name}
              </Text>
              <View className="flex-row flex-wrap items-center gap-1.5">
                <CalendarIcon size={14} color={colors.mutedForeground} />
                <Text variant="muted" className="flex-shrink">
                  {formatTripType(item.trip_type)} · {formatDateRange(item.start_date, item.end_date)}
                </Text>
              </View>
            </View>
            {isDark ? (
              <View
                style={{
                  borderColor: 'rgba(255, 255, 255, 0.28)',
                  backgroundColor: 'rgba(255, 255, 255, 0.14)',
                }}
                className="h-9 w-9 shrink-0 items-center justify-center rounded-full border"
              >
                <ArrowRightIcon size={15} color={colors.foreground} />
              </View>
            ) : null}
          </View>
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            {item.memberCount !== undefined && item.memberCount > 0 ? (
              <View className="flex-row items-center gap-2">
                {item.memberPreviews && item.memberPreviews.length > 0 ? (
                  <StackedMemberAvatars
                    members={item.memberPreviews}
                    totalCount={item.memberCount}
                    max={2}
                    size={24}
                  />
                ) : null}
                <Text variant="muted">
                  {item.memberCount} {item.memberCount === 1 ? 'Member' : 'Members'}
                </Text>
              </View>
            ) : (
              <View className="flex-row flex-wrap items-center gap-1.5">
                {item.myRole === 'admin' ? (
                  <View
                    className={cn(
                      'rounded-full border px-2.5 py-0.5',
                      isDark ? 'border-primary/50 bg-primary/15' : 'border-transparent bg-secondary'
                    )}
                  >
                    <Text
                      variant="mono"
                      className={isDark ? 'text-primary' : 'text-secondary-foreground'}
                    >
                      ADMIN
                    </Text>
                  </View>
                ) : null}
              </View>
            )}
            <View className="flex-row items-center gap-1.5">
              {item.memberCount !== undefined && item.memberCount > 0 && item.myRole === 'admin' ? (
                <View
                  className={cn(
                    'rounded-full border px-2.5 py-0.5',
                    isDark ? 'border-primary/50 bg-primary/15' : 'border-transparent bg-secondary'
                  )}
                >
                  <Text
                    variant="mono"
                    className={isDark ? 'text-primary' : 'text-secondary-foreground'}
                  >
                    ADMIN
                  </Text>
                </View>
              ) : null}
              <View
                style={
                  isDark && !item.ended_at
                    ? {
                        borderColor: 'rgba(255, 255, 255, 0.28)',
                        backgroundColor: 'rgba(255, 255, 255, 0.14)',
                      }
                    : undefined
                }
                className={cn(
                  'rounded-full border px-3 py-0.5',
                  item.ended_at
                    ? 'border-border bg-background/60'
                    : isDark
                      ? ''
                      : 'border-border bg-background'
                )}
              >
                <Text variant="mono" className={item.ended_at ? 'text-muted-foreground' : 'text-foreground'}>
                  {item.ended_at ? 'ENDED' : 'Active'}
                </Text>
              </View>
            </View>
          </View>
        </View>
      </View>
    );

    if (isDark) {
      return (
        <View className="mb-2.5 overflow-hidden rounded-[14px]">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}, ${formatTripType(item.trip_type)}, ${formatDateRange(item.start_date, item.end_date)}`}
            onPress={() => router.push({ pathname: '/trip/[tripId]', params: { tripId: item.id } })}
            android_ripple={Platform.OS === 'android' ? GLASS_RIPPLE : undefined}
            style={({ pressed }) => [pressed && { opacity: 0.85 }]}
          >
            <GlassCard blur={false}>{content}</GlassCard>
          </Pressable>
        </View>
      );
    }

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${item.name}, ${formatTripType(item.trip_type)}, ${formatDateRange(item.start_date, item.end_date)}`}
        onPress={() => router.push({ pathname: '/trip/[tripId]', params: { tripId: item.id } })}
        android_ripple={Platform.OS === 'android' ? { color: colors.secondary } : undefined}
        style={({ pressed }) => [pressed && { opacity: 0.85 }]}
        className="border-b border-border bg-card px-4 py-4"
      >
        {content}
      </Pressable>
    );
  }

  return (
    <AlpineBackground>
      <SafeAreaView
        style={{ flex: 1, backgroundColor: 'transparent' }}
        edges={['top', 'bottom', 'left', 'right']}
      >
        <FlatList
          data={profile ? trips : []}
          keyExtractor={(item) => item.id}
          renderItem={renderTripRow}
          className="flex-1 bg-transparent"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: 32,
          flexGrow: 1,
        }}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={isDark ? '#0F1D20' : undefined}
            onRefresh={() => {
              void Promise.all([
                profileQuery.refetch(),
                tripsQuery.refetch(),
                invitesQuery.refetch(),
              ]);
            }}
          />
        }
        ListHeaderComponent={
          <View className="mb-4 gap-4">
            {/* Top header */}
            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1 flex-row items-center gap-3">
                {isDark ? (
                  <View className="shrink-0 items-center justify-center">
                    <MountainIcon size={32} color="#5EEAD4" strokeWidth={2} />
                  </View>
                ) : (
                  <AppLogo variant="badge" size={38} />
                )}
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text variant="title">Trips</Text>
                  <View className="flex-row items-center gap-1">
                    <PinIcon size={13} color={colors.mutedForeground} />
                    {profile ? (
                      <Text variant="muted" className="flex-shrink">
                        {profile.display_name} · @{profile.username}
                      </Text>
                    ) : (
                      <Text variant="muted">Loading account...</Text>
                    )}
                  </View>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open profile settings"
                onPress={() => router.push('/profile')}
                android_ripple={
                  Platform.OS === 'android'
                    ? isDark
                      ? GLASS_RIPPLE
                      : { color: colors.secondary, borderless: false }
                    : undefined
                }
                style={({ pressed }) => [
                  isDark && {
                    borderColor: 'rgba(94, 234, 212, 0.58)',
                    borderWidth: 1.5,
                    shadowColor: '#34D399',
                    shadowOffset: { width: 0, height: 0 },
                    shadowOpacity: 0.42,
                    shadowRadius: 10,
                    elevation: 5,
                  },
                  pressed && { opacity: 0.8 },
                ]}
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
                    ? 'Showing saved trips. Reconnect to create or join trips.'
                    : 'Reconnect to load your account.'
                }
              />
            ) : null}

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

            {profile ? (
              <View className="gap-3">
                <View className="flex-row gap-2.5">
                  <Button
                    label="+ New trip"
                    className="min-w-0 flex-1 px-3"
                    onPress={() => router.push('/trips/new')}
                  />
                  <Button
                    label="Join with code"
                    variant="outline"
                    className="min-w-0 flex-1 px-3"
                    onPress={() => setJoinCodeOpen(true)}
                  />
                </View>
                <View className="flex-row items-center gap-1.5 pt-1">
                  <Text variant="heading" className="text-foreground">
                    Your trips
                  </Text>
                  <MountainIcon size={16} color={colors.mutedForeground} strokeWidth={1.7} />
                </View>
              </View>
            ) : null}

            {inviteError ? (
              <StatusBanner tone="destructive" title="Invitation update failed" message={inviteError} />
            ) : null}

            {/* Pending invitations */}
            {pendingInvites.length > 0 ? (
              <View className="gap-2">
                <Text variant="label" className="text-muted-foreground">
                  Pending invitations
                </Text>
                {pendingInvites.map((inv) => {
                  const busy = actingInviteId === inv.id;
                  return (
                    <Card key={inv.id}>
                      <CardHeader className="mb-2">
                        <Text variant="heading">{inv.tripName}</Text>
                        <Text variant="muted">
                          Invited by {inv.inviterName}
                          {inv.inviterUsername ? ` (@${inv.inviterUsername})` : ''}
                        </Text>
                      </CardHeader>
                      <CardContent className="flex-row gap-2">
                        <Button
                          label="Accept"
                          loading={busy}
                          disabled={Boolean(actingInviteId) || network.isOffline}
                          onPress={() => void handleRespond(inv, true)}
                          className="flex-1"
                        />
                        <Button
                          label="Decline"
                          variant="secondary"
                          disabled={Boolean(actingInviteId) || network.isOffline}
                          onPress={() => void handleRespond(inv, false)}
                          className="flex-1"
                        />
                      </CardContent>
                    </Card>
                  );
                })}
              </View>
            ) : null}

            {profile && tripsQuery.isError && trips.length === 0 ? (
              <StatusBanner
                tone="destructive"
                title="Could not load trips"
                message={
                  normalizeError(tripsQuery.error, { isOffline: network.isOffline }).userMessage
                }
                actionLabel="Retry"
                onAction={() => void tripsQuery.refetch()}
                actionLoading={tripsQuery.isFetching}
              />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          !profile ? (
            !profileQuery.isError ? (
              <Card>
                <CardContent className="gap-3 py-2">
                  <View className="h-5 w-36 rounded bg-muted" />
                  <View className="h-4 w-full rounded bg-muted" />
                </CardContent>
              </Card>
            ) : undefined
          ) : tripsQuery.isLoading ? (
            <Card>
              <CardContent className="gap-3 py-2">
                <View className="h-5 w-44 rounded bg-muted" />
                <View className="h-4 w-2/3 rounded bg-muted" />
              </CardContent>
            </Card>
          ) : tripsQuery.isError ? undefined : (
            <Card>
              <CardHeader>
                <Text variant="heading">No trips yet</Text>
                <Text variant="muted">
                  Create a trip, trek, or camp — or join one using an invite link or code.
                </Text>
              </CardHeader>
              <CardContent>
                <Button label="+ Create your first trip" onPress={() => router.push('/trips/new')} />
              </CardContent>
            </Card>
          )
        }
      />

      <JoinWithCodeModal
        visible={joinCodeOpen}
        onClose={() => setJoinCodeOpen(false)}
        onJoined={(tripId) => {
          setJoinCodeOpen(false);
          if (userId) {
            void queryClient.invalidateQueries({ queryKey: tripQueryKeys.myTrips(userId) });
            void queryClient.invalidateQueries({ queryKey: tripQueryKeys.myInvitations(userId) });
          }
          router.push({ pathname: '/trip/[tripId]', params: { tripId } });
        }}
      />
      </SafeAreaView>
    </AlpineBackground>
  );
}
