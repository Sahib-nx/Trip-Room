import { useEffect, useState } from 'react';
import { Image } from 'expo-image';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Share,
  View,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { SafeAreaView } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDivider, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { getAvatarPublicUrl } from '@/features/auth/avatarImage';
import {
  cancelTripInvitation,
  leaveTrip,
  promoteMemberToAdmin,
  removeTripMember,
  resetTripInviteLink,
  searchUsersByUsername,
  sendTripInvitation,
  tripQueryKeys,
  type TripMemberView,
} from '@/features/trips/tripsApi';
import { checklistQueryKeys } from '@/features/checklist/checklistApi';
import {
  useTripDetail,
  useTripInviteLink,
  useTripMembers,
  useTripPendingInvites,
} from '@/features/trips/useTrips';
import {
  buildInviteDeepLink,
  buildInviteShareMessage,
  formatInviteCode,
  INVITE_EXPIRY_OPTIONS,
  USERNAME_SEARCH_MIN_LENGTH,
  type InviteExpiryHours,
} from '@/features/trips/validation';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { UserSearchResult } from '@/types/database';

export default function TripMembersScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const { userId, isInitializing } = useAuth();
  const { colors } = useAppTheme();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const tripQuery = useTripDetail(tripId ?? null);
  const membersQuery = useTripMembers(tripId ?? null);
  const linkQuery = useTripInviteLink(tripId ?? null);
  const pendingInvitesQuery = useTripPendingInvites(tripId ?? null);

  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState<UserSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [expiryHours, setExpiryHours] = useState<InviteExpiryHours>(168);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const trimmedSearch = searchText.trim().toLowerCase();

  // Debounced prefix username search (min 3 chars, AbortController cancels stale requests).
  useEffect(() => {
    if (trimmedSearch.length < USERNAME_SEARCH_MIN_LENGTH) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      setIsSearching(true);
      setSearchError(null);
      void searchUsersByUsername(trimmedSearch, controller.signal)
        .then((rows) => {
          if (!controller.signal.aborted) {
            setSearchResults(rows);
          }
        })
        .catch((err) => {
          if (!controller.signal.aborted) {
            setSearchError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setIsSearching(false);
          }
        });
    }, 300);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedSearch, network.isOffline]);

  if (!isInitializing && !userId) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  const members = membersQuery.data ?? [];
  const myMember = members.find((m) => m.user_id === userId) ?? null;
  const isAdmin = myMember?.role === 'admin';
  const inviteLink = linkQuery.data ?? null;
  const pendingInvites = pendingInvitesQuery.data ?? [];
  const memberIds = new Set(members.map((m) => m.user_id));
  const pendingInviteeIds = new Set(pendingInvites.map((i) => i.invitee_id));

  const visibleSearchResults =
    trimmedSearch.length >= USERNAME_SEARCH_MIN_LENGTH ? searchResults : [];

  async function handleInviteUser(target: UserSearchResult) {
    if (!tripId || !userId || busyKey) return;
    setActionError(null);
    setActionNotice(null);
    setBusyKey(`invite:${target.id}`);
    try {
      await sendTripInvitation({
        tripId,
        inviterId: userId,
        inviteeId: target.id,
        isOffline: network.isOffline,
      });
      setActionNotice(`Invitation sent to @${target.username}.`);
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripPendingInvites(tripId) });
    } catch (err) {
      setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCancelInvite(invId: string) {
    if (!tripId || busyKey) return;
    setActionError(null);
    setBusyKey(`cancel:${invId}`);
    try {
      await cancelTripInvitation(invId);
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripPendingInvites(tripId) });
    } catch (err) {
      setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleShareInvite() {
    if (!inviteLink || !tripQuery.data) return;
    const message = buildInviteShareMessage({
      tripName: tripQuery.data.name,
      token: inviteLink.token,
      shortCode: inviteLink.short_code,
      expiresAt: inviteLink.expires_at,
    });
    try {
      await Share.share({ message });
    } catch {
      // User dismissed share sheet.
    }
  }

  async function handleResetLink() {
    if (!tripId || !isAdmin || busyKey) return;
    setActionError(null);
    setActionNotice(null);
    setBusyKey('reset-link');
    try {
      const updated = await resetTripInviteLink({
        tripId,
        expiresInHours: expiryHours,
        isOffline: network.isOffline,
      });
      queryClient.setQueryData(tripQueryKeys.tripInviteLink(tripId), updated);
      setNowMs(Date.now());
      setActionNotice(
        `Invite link & code reset (expires in ${expiryHours === 24 ? '24 hours' : '7 days'}). Old links no longer work.`
      );
    } catch (err) {
      setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMakeAdmin(member: TripMemberView) {
    if (!tripId || !isAdmin || busyKey) return;
    setActionError(null);
    setActionNotice(null);
    setBusyKey(`admin:${member.user_id}`);
    try {
      await promoteMemberToAdmin({
        tripId,
        userId: member.user_id,
        isOffline: network.isOffline,
      });
      setActionNotice(`${member.display_name} is now an admin.`);
      void queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripMembers(tripId) });
      if (userId) {
        void queryClient.invalidateQueries({ queryKey: tripQueryKeys.myTrips(userId) });
      }
    } catch (err) {
      setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setBusyKey(null);
    }
  }

  function confirmRemoveMember(member: TripMemberView) {
    if (!tripId || !isAdmin || busyKey) return;
    Alert.alert(
      `Remove ${member.display_name}?`,
      'Their assigned checklist items will become unassigned ("needed"), and the trip invite link and code will be reset so they cannot rejoin with the old link.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setActionError(null);
              setActionNotice(null);
              setBusyKey(`remove:${member.user_id}`);
              try {
                const { inviteLink: updatedLink } = await removeTripMember({
                  tripId,
                  userId: member.user_id,
                  isOffline: network.isOffline,
                });
                queryClient.setQueryData(tripQueryKeys.tripInviteLink(tripId), updatedLink);
                setNowMs(Date.now());
                setActionNotice(
                  `${member.display_name} was removed. Their checklist items were unassigned and the invite link & code were reset.`
                );
                void queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripMembers(tripId) });
                void queryClient.invalidateQueries({ queryKey: checklistQueryKeys.items(tripId) });
              } catch (err) {
                setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
              } finally {
                setBusyKey(null);
              }
            })();
          },
        },
      ]
    );
  }

  function confirmLeaveTrip() {
    if (!tripId || !userId || busyKey) return;
    const isOnlyMember = members.length === 1;
    const otherAdmins = members.filter((m) => m.user_id !== userId && m.role === 'admin');

    if (!isOnlyMember && isAdmin && otherAdmins.length === 0) {
      setActionError(
        'You are the only admin. Tap "Make admin" on another member before leaving.'
      );
      return;
    }

    Alert.alert(
      isOnlyMember ? 'Delete empty trip?' : 'Leave this trip?',
      isOnlyMember
        ? 'You are the only member left. Leaving will permanently delete this trip.'
        : 'You will lose access to this trip unless invited again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: isOnlyMember ? 'Delete trip' : 'Leave trip',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setActionError(null);
              setBusyKey('leave');
              try {
                await leaveTrip({ tripId, isOffline: network.isOffline });
                await queryClient.invalidateQueries({ queryKey: tripQueryKeys.myTrips(userId) });
                router.replace('/');
              } catch (err) {
                setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
              } finally {
                setBusyKey(null);
              }
            })();
          },
        },
      ]
    );
  }

  const deepLink = inviteLink ? buildInviteDeepLink(inviteLink.token) : null;
  const isLinkExpired = inviteLink ? new Date(inviteLink.expires_at).getTime() <= nowMs : false;

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['bottom', 'left', 'right']}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          className="flex-1 bg-background"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="mx-auto w-full max-w-xl px-4 py-5 gap-5"
        >
          {network.isOffline ? (
            <StatusBanner
              tone="owed"
              title="You are offline"
              message="Showing saved members. Reconnect to invite friends or change roles."
            />
          ) : null}

          {actionError ? (
            <StatusBanner tone="destructive" title="Action failed" message={actionError} />
          ) : null}

          {actionNotice ? (
            <StatusBanner tone="primary" title="Done" message={actionNotice} />
          ) : null}

          {/* Members list */}
          <Card>
            <CardHeader>
              <Text variant="heading">Members ({members.length})</Text>
              <Text variant="muted">UPI IDs are visible only to people sharing this trip.</Text>
            </CardHeader>
            <CardContent className="gap-0">
              {members.map((member, index) => {
                const avatarUrl = getAvatarPublicUrl(member.avatar_path);
                return (
                  <View key={member.user_id}>
                    {index > 0 ? <CardDivider /> : null}
                    <View className="flex-row items-center gap-3 py-1">
                      <View className="h-10 w-10 items-center justify-center overflow-hidden rounded-full border border-border bg-secondary">
                        {avatarUrl ? (
                          <Image
                            source={{ uri: avatarUrl }}
                            style={{ width: 40, height: 40 }}
                            contentFit="cover"
                          />
                        ) : (
                          <Text variant="label" className="text-secondary-foreground">
                            {member.display_name.slice(0, 2).toUpperCase()}
                          </Text>
                        )}
                      </View>
                      <View className="flex-1 gap-0.5">
                        <Text variant="label">
                          {member.display_name}
                          {member.user_id === userId ? ' (you)' : ''}
                        </Text>
                        <Text variant="muted">@{member.username}</Text>
                        {member.upi_id ? (
                          <Text className="text-xs font-medium text-owed">
                            UPI: {member.upi_id}
                          </Text>
                        ) : null}
                      </View>
                      {member.role === 'admin' ? (
                        <View className="rounded-md bg-secondary px-2.5 py-1">
                          <Text variant="mono" className="text-secondary-foreground">
                            ADMIN
                          </Text>
                        </View>
                      ) : isAdmin ? (
                        <View className="flex-row items-center gap-2">
                          <Button
                            label="Make admin"
                            variant="outline"
                            loading={busyKey === `admin:${member.user_id}`}
                            disabled={Boolean(busyKey) || network.isOffline}
                            onPress={() => void handleMakeAdmin(member)}
                          />
                          <Button
                            label="Remove"
                            variant="destructive"
                            loading={busyKey === `remove:${member.user_id}`}
                            disabled={Boolean(busyKey) || network.isOffline}
                            onPress={() => confirmRemoveMember(member)}
                          />
                        </View>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </CardContent>
          </Card>

          {/* Invite by username (admin only) */}
          {isAdmin ? (
            <Card>
              <CardHeader>
                <Text variant="heading">Invite by username</Text>
                <Text variant="muted">Prefix search (type at least 3 characters).</Text>
              </CardHeader>
              <CardContent className="gap-3">
                <Input
                  label="Username"
                  value={searchText}
                  onChangeText={setSearchText}
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={20}
                  placeholder="e.g. rah"
                  helperText={
                    trimmedSearch.length > 0 && trimmedSearch.length < USERNAME_SEARCH_MIN_LENGTH
                      ? 'Type at least 3 characters to search.'
                      : undefined
                  }
                  error={searchError}
                />

                {isSearching ? <Text variant="muted">Searching...</Text> : null}

                {visibleSearchResults.map((user) => {
                  const alreadyIn = memberIds.has(user.id);
                  const alreadyPending = pendingInviteeIds.has(user.id);
                  return (
                    <View
                      key={user.id}
                      className="flex-row items-center justify-between gap-3 border-t border-border pt-3"
                    >
                      <View className="flex-1">
                        <Text variant="label">{user.display_name}</Text>
                        <Text variant="muted">@{user.username}</Text>
                      </View>
                      <Button
                        label={alreadyIn ? 'Joined' : alreadyPending ? 'Invited' : 'Invite'}
                        variant={alreadyIn || alreadyPending ? 'secondary' : 'default'}
                        disabled={alreadyIn || alreadyPending || Boolean(busyKey) || network.isOffline}
                        loading={busyKey === `invite:${user.id}`}
                        onPress={() => void handleInviteUser(user)}
                      />
                    </View>
                  );
                })}

                {trimmedSearch.length >= USERNAME_SEARCH_MIN_LENGTH &&
                !isSearching &&
                !searchError &&
                visibleSearchResults.length === 0 ? (
                  <Text variant="muted">No matching usernames found.</Text>
                ) : null}

                {pendingInvites.length > 0 ? (
                  <View className="mt-1 gap-2 border-t border-border pt-3">
                    <Text variant="label" className="text-muted-foreground">
                      Pending invites
                    </Text>
                    {pendingInvites.map((inv) => (
                      <View key={inv.id} className="flex-row items-center justify-between gap-2">
                        <Text variant="muted" className="flex-1">
                          {inv.display_name} (@{inv.username})
                        </Text>
                        <Button
                          label="Cancel"
                          variant="secondary"
                          loading={busyKey === `cancel:${inv.id}`}
                          disabled={Boolean(busyKey) || network.isOffline}
                          onPress={() => void handleCancelInvite(inv.id)}
                        />
                      </View>
                    ))}
                  </View>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {/* Invite link, short code & QR */}
          <Card>
            <CardHeader>
              <Text variant="heading">Invite link & QR code</Text>
              {inviteLink ? (
                <Text variant="muted">
                  {isLinkExpired
                    ? 'Expired — ask an admin to reset it.'
                    : `Expires ${new Date(inviteLink.expires_at).toLocaleString()}`}
                </Text>
              ) : null}
            </CardHeader>
            <CardContent className="gap-4">
              {inviteLink && deepLink ? (
                <>
                  <View className="items-center rounded-xl border border-border bg-white p-4">
                    <QRCode value={deepLink} size={180} color="#1A1E1B" backgroundColor="#FFFFFF" />
                  </View>

                  <View className="items-center gap-1 rounded-lg bg-muted p-3">
                    <Text variant="muted">Short invite code</Text>
                    <Text variant="money" className="text-foreground">
                      {formatInviteCode(inviteLink.short_code)}
                    </Text>
                  </View>

                  <Button
                    label="Share invite (link, code & APK)"
                    size="lg"
                    disabled={isLinkExpired}
                    onPress={handleShareInvite}
                  />
                </>
              ) : (
                <Text variant="muted">Loading invite link...</Text>
              )}

              {isAdmin ? (
                <View className="gap-2 border-t border-border pt-3">
                  <Text variant="label">Reset expiry</Text>
                  <View className="flex-row gap-2 rounded-lg bg-muted p-1">
                    {INVITE_EXPIRY_OPTIONS.map((opt) => {
                      const selected = expiryHours === opt.hours;
                      return (
                        <Pressable
                          key={opt.hours}
                          accessibilityRole="radio"
                          accessibilityState={{ selected }}
                          onPress={() => setExpiryHours(opt.hours)}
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
                            className={selected ? 'text-primary-foreground' : 'text-foreground'}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <Button
                    label="Reset link & code"
                    variant="outline"
                    loading={busyKey === 'reset-link'}
                    disabled={Boolean(busyKey) || network.isOffline}
                    onPress={handleResetLink}
                  />
                </View>
              ) : null}
            </CardContent>
          </Card>

          <Button
            label={members.length === 1 ? 'Leave & delete trip' : 'Leave trip'}
            variant="destructive"
            loading={busyKey === 'leave'}
            disabled={Boolean(busyKey) || network.isOffline}
            onPress={confirmLeaveTrip}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
