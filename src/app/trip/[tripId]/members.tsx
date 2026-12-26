import { useEffect, useState } from 'react';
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

import * as Clipboard from 'expo-clipboard';
import {
  ArrowLeftIcon,
  ClockIcon,
  CopyIcon,
  LeaveIcon,
  ShareIcon,
} from '@/components/AlpineIcons';
import { GLASS, GLASS_RIPPLE } from '@/components/GlassCard';
import { AlpineBackground, AuroraEmeraldPillFill, innerGlassStyle } from '@/components/GlassComponents';
import { GlassDialog } from '@/components/GlassDialog';
import { MemberAvatar } from '@/components/MemberAvatar';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDivider, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { computeNetBalances } from '@/features/balances/balances';
import { settlementQueryKeys } from '@/features/balances/settlementsApi';
import { useTripSettlements } from '@/features/balances/useSettlements';
import { expenseQueryKeys } from '@/features/expenses/expensesApi';
import { useTripExpenses, useTripKittyContributions } from '@/features/expenses/useExpenses';
import {
  cancelTripInvitation,
  deleteTrip,
  leaveTrip,
  promoteMemberToAdmin,
  removeTripMember,
  resetTripInviteLink,
  searchUsersByUsername,
  sendTripInvitation,
  transferAdminAndLeaveTrip,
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
  const { colors, isDark } = useAppTheme();
  const network = useNetworkStatus();
  const queryClient = useQueryClient();
  const router = useRouter();

  const tripQuery = useTripDetail(tripId ?? null);
  const membersQuery = useTripMembers(tripId ?? null);
  const linkQuery = useTripInviteLink(tripId ?? null);
  const pendingInvitesQuery = useTripPendingInvites(tripId ?? null);
  const expensesQuery = useTripExpenses(tripId ?? null);
  const kittyQuery = useTripKittyContributions(tripId ?? null);
  const settlementsQuery = useTripSettlements(tripId ?? null);

  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState<UserSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [expiryHours, setExpiryHours] = useState<InviteExpiryHours>(168);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [selectedNewAdminId, setSelectedNewAdminId] = useState<string | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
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

  const otherMembers = members.filter((m) => m.user_id !== userId);
  const isOnlyMember = members.length <= 1;
  const hasPendingSettlements = (settlementsQuery.data ?? []).some(
    (s) => s.status === 'pending'
  );
  const tripBalancesMap = computeNetBalances({
    memberIds: members.map((m) => m.user_id),
    expenses: expensesQuery.data ?? [],
    kittyContributions: kittyQuery.data ?? [],
    settlements: settlementsQuery.data ?? [],
  });
  const hasUnsettledBalances = Object.values(tripBalancesMap).some((v) => v !== 0);
  const deleteBlockedReason =
    !isOnlyMember && hasPendingSettlements
      ? 'Confirm, reject, or cancel all pending payments before deleting this trip.'
      : !isOnlyMember && hasUnsettledBalances
        ? 'Settle all member balances to ₹0.00 before deleting this trip.'
        : null;
  const needsDeleteTyping = !isOnlyMember && !deleteBlockedReason;
  const canConfirmDelete =
    !deleteBlockedReason &&
    (!needsDeleteTyping || deleteConfirmText.trim().toUpperCase() === 'DELETE');

  async function cleanupAndExitTrip() {
    if (!tripId || !userId) return;
    queryClient.removeQueries({ queryKey: tripQueryKeys.tripDetail(tripId) });
    queryClient.removeQueries({ queryKey: tripQueryKeys.tripMembers(tripId) });
    queryClient.removeQueries({ queryKey: checklistQueryKeys.items(tripId) });
    queryClient.removeQueries({ queryKey: expenseQueryKeys.expenses(tripId) });
    queryClient.removeQueries({ queryKey: expenseQueryKeys.kitty(tripId) });
    queryClient.removeQueries({ queryKey: settlementQueryKeys.list(tripId) });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: tripQueryKeys.myTrips(userId) }),
      queryClient.invalidateQueries({ queryKey: tripQueryKeys.myInvitations(userId) }),
    ]);
    router.replace('/');
  }

  function confirmLeaveTrip() {
    if (!tripId || !userId || busyKey) return;
    const otherAdmins = members.filter((m) => m.user_id !== userId && m.role === 'admin');

    if (!isOnlyMember && isAdmin && otherAdmins.length === 0) {
      setSelectedNewAdminId(otherMembers[0]?.user_id ?? null);
      setTransferModalOpen(true);
      return;
    }

    Alert.alert(
      isOnlyMember ? 'Leave empty trip?' : 'Leave this trip?',
      isOnlyMember
        ? 'You are the only member left. Leaving will delete this empty trip.'
        : 'You will lose access to this trip unless invited again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Leave trip',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setActionError(null);
              setBusyKey('leave');
              try {
                await leaveTrip({ tripId, isOffline: network.isOffline });
                await cleanupAndExitTrip();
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

  async function handleConfirmTransferAndLeave() {
    if (!tripId || !selectedNewAdminId || busyKey) return;
    setTransferModalOpen(false);
    setActionError(null);
    setBusyKey('transfer-leave');
    try {
      await transferAdminAndLeaveTrip({
        tripId,
        newAdminId: selectedNewAdminId,
        isOffline: network.isOffline,
      });
      await cleanupAndExitTrip();
    } catch (err) {
      setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmDeleteTrip() {
    if (!tripId || !canConfirmDelete || busyKey) return;
    setDeleteModalOpen(false);
    setDeleteConfirmText('');
    setActionError(null);
    setBusyKey('delete-trip');
    try {
      await deleteTrip({ tripId, isOffline: network.isOffline });
      await cleanupAndExitTrip();
    } catch (err) {
      setActionError(normalizeError(err, { isOffline: network.isOffline }).userMessage);
    } finally {
      setBusyKey(null);
    }
  }

  const deepLink = inviteLink ? buildInviteDeepLink(inviteLink.token) : null;
  const isLinkExpired = inviteLink ? new Date(inviteLink.expires_at).getTime() <= nowMs : false;

  return (
    <AlpineBackground>
    <SafeAreaView
      style={{ flex: 1, backgroundColor: 'transparent' }}
      edges={['top', 'bottom', 'left', 'right']}
    >
      {/* Floating transparent header matching Lidwas trip screen */}
      <View className="flex-row items-center gap-3 px-4 py-2.5">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => router.back()}
          android_ripple={
            Platform.OS === 'android'
              ? isDark
                ? GLASS_RIPPLE
                : { color: colors.secondary, borderless: false }
              : undefined
          }
          style={({ pressed }) => [
            isDark && {
              backgroundColor: GLASS.fill,
              borderColor: GLASS.border,
              overflow: 'hidden',
            },
            pressed && { opacity: 0.7 },
          ]}
          className={cn(
            'min-h-12 min-w-12 shrink-0 items-center justify-center overflow-hidden',
            isDark
              ? 'h-12 w-12 rounded-full border'
              : 'rounded-lg'
          )}
        >
          <ArrowLeftIcon size={20} color={colors.foreground} />
        </Pressable>
        <Text variant="heading" className="min-w-0 flex-1">
          Members &amp; invite
        </Text>
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          className="flex-1 bg-transparent"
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
              <View className="flex-row items-center gap-2">
                <Text variant="heading">Members ({members.length})</Text>
                {isDark ? <View className="h-2.5 w-2.5 rounded-full bg-primary" /> : null}
              </View>
              <Text variant="muted">UPI IDs are visible only to people sharing this trip.</Text>
            </CardHeader>
            <CardContent className="gap-0">
              {members.map((member, index) => {
                const isMemberAdmin = member.role === 'admin';
                const isSelf = member.user_id === userId;
                return (
                  <View key={member.user_id}>
                    {index > 0 ? <CardDivider /> : null}
                    <View className="flex-row items-center gap-3 py-1">
                      <MemberAvatar
                        name={member.display_name}
                        avatarPath={member.avatar_path}
                        size={44}
                        highlightRing={isDark && isMemberAdmin}
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text variant="label">
                          {member.display_name}
                          {isSelf ? ' (you)' : ''}
                        </Text>
                        <Text variant="muted">@{member.username}</Text>
                        {member.upi_id ? (
                          <Text className="text-xs font-medium text-owed">
                            UPI: {member.upi_id}
                          </Text>
                        ) : null}
                      </View>
                      {isMemberAdmin ? (
                        <View
                          className={cn(
                            'rounded-full border px-3 py-1',
                            isDark ? 'border-primary/60 bg-primary/15' : 'border-transparent bg-secondary'
                          )}
                        >
                          <Text
                            variant="mono"
                            className={isDark ? 'font-bold text-primary' : 'text-secondary-foreground'}
                          >
                            ADMIN
                          </Text>
                        </View>
                      ) : isSelf && !isAdmin ? (
                        <View className="rounded-full border border-border bg-secondary/80 px-3 py-1">
                          <Text variant="mono" className="text-muted-foreground">
                            YOU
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
                <View className="flex-row items-center gap-1.5">
                  <ClockIcon size={14} color={colors.mutedForeground} />
                  <Text variant="muted">
                    {isLinkExpired
                      ? 'Expired — ask an admin to reset it.'
                      : `Expires ${new Date(inviteLink.expires_at).toLocaleString()}`}
                  </Text>
                </View>
              ) : null}
            </CardHeader>
            <CardContent className="gap-4">
              {inviteLink && deepLink ? (
                <>
                  <View
                    style={{
                      alignSelf: 'center',
                      width: 202,
                      height: 202,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    className={cn(
                      'rounded-2xl border bg-white',
                      isDark ? 'border-white/25' : 'border-border'
                    )}
                  >
                    <QRCode value={deepLink} size={172} color="#1A1E1B" backgroundColor="#FFFFFF" />
                  </View>

                  <View
                    style={isDark ? innerGlassStyle : undefined}
                    className={cn(
                      'flex-row items-center justify-between px-4 py-3',
                      isDark
                        ? 'rounded-full'
                        : 'rounded-lg border border-transparent bg-muted'
                    )}
                  >
                    <View className="flex-1 items-center gap-0.5 pl-6">
                      <Text variant="mono" className="text-muted-foreground">
                        SHORT INVITE CODE
                      </Text>
                      <Text
                        variant="heading"
                        style={{ fontVariant: ['tabular-nums'], letterSpacing: 1 }}
                        className="text-foreground"
                      >
                        {formatInviteCode(inviteLink.short_code)}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Copy invite code"
                      onPress={() => {
                        void Clipboard.setStringAsync(formatInviteCode(inviteLink.short_code)).then(
                          () => setActionNotice('Invite code copied.')
                        );
                      }}
                      android_ripple={
                        Platform.OS === 'android'
                          ? isDark
                            ? GLASS_RIPPLE
                            : { color: colors.secondary, borderless: false }
                          : undefined
                      }
                      style={({ pressed }) => [pressed && { opacity: 0.7 }]}
                      className="min-h-10 min-w-10 items-center justify-center overflow-hidden rounded-full"
                    >
                      <CopyIcon size={18} color={colors.mutedForeground} />
                    </Pressable>
                  </View>

                  {isDark ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Share invite (link, code & APK)"
                      disabled={isLinkExpired}
                      onPress={handleShareInvite}
                      android_ripple={
                        Platform.OS === 'android' ? { color: 'rgba(255,255,255,0.25)' } : undefined
                      }
                      style={({ pressed }) => [
                        {
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: 'rgba(214, 255, 240, 0.45)',
                          justifyContent: 'center',
                          alignItems: 'center',
                          shadowColor: '#6BD3B0',
                          shadowOffset: { width: 0, height: 4 },
                          shadowOpacity: 0.35,
                          shadowRadius: 14,
                          elevation: 8,
                        },
                        isLinkExpired && { opacity: 0.5 },
                        pressed && !isLinkExpired && { opacity: 0.85 },
                      ]}
                      className="min-h-14 flex-row items-center justify-center gap-2 overflow-hidden rounded-full px-5 py-3"
                    >
                      <AuroraEmeraldPillFill />
                      <View style={{ position: 'relative', zIndex: 1 }} className="flex-row items-center gap-2">
                        <ShareIcon size={18} color="#FFFFFF" />
                        <Text style={{ color: '#FFFFFF', fontWeight: '600' }} className="text-base">
                          Share invite (link, code &amp; APK)
                        </Text>
                      </View>
                    </Pressable>
                  ) : (
                    <Button
                      label="Share invite (link, code & APK)"
                      size="lg"
                      disabled={isLinkExpired}
                      onPress={handleShareInvite}
                    />
                  )}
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
                            Platform.OS === 'android'
                              ? isDark
                                ? GLASS_RIPPLE
                                : { color: colors.secondary, borderless: false }
                              : undefined
                          }
                          style={({ pressed }) => [pressed && { opacity: 0.8 }]}
                          className={cn(
                            'min-h-12 flex-1 items-center justify-center overflow-hidden rounded-md px-2',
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

          <View className="gap-2.5">
            {isDark && !isAdmin ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Leave trip"
                disabled={Boolean(busyKey) || network.isOffline}
                onPress={confirmLeaveTrip}
                android_ripple={
                  Platform.OS === 'android' ? { color: 'rgba(248,113,113,0.2)' } : undefined
                }
                style={({ pressed }) => [
                  { backgroundColor: 'rgba(239, 68, 68, 0.16)', borderColor: 'rgba(248, 113, 113, 0.5)' },
                  (Boolean(busyKey) || network.isOffline) && { opacity: 0.55 },
                  pressed && { opacity: 0.85 },
                ]}
                className="min-h-14 flex-row items-center justify-center gap-2 rounded-full border px-5 py-3"
              >
                <LeaveIcon size={18} color={colors.destructive} />
                <Text className="text-base font-semibold text-destructive">Leave trip</Text>
              </Pressable>
            ) : (
              <Button
                label="Leave trip"
                variant={isAdmin ? 'outline' : 'destructive'}
                loading={busyKey === 'leave' || busyKey === 'transfer-leave'}
                disabled={Boolean(busyKey) || network.isOffline}
                onPress={confirmLeaveTrip}
              />
            )}
            {isAdmin ? (
              <Button
                label="Delete trip"
                variant="destructive"
                loading={busyKey === 'delete-trip'}
                disabled={Boolean(busyKey) || network.isOffline}
                onPress={() => {
                  setDeleteConfirmText('');
                  setDeleteModalOpen(true);
                }}
              />
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Pick next admin & leave atomically when caller is sole admin */}
      <GlassDialog
        visible={transferModalOpen}
        isBusy={busyKey === 'transfer-leave'}
        onClose={() => setTransferModalOpen(false)}
      >
        <Text variant="heading">Choose next admin before leaving</Text>
        <Text variant="muted">
          You are the only admin. Pick who should manage this trip after you leave. You can leave only if your balance is ₹0.00.
        </Text>

        <ScrollView contentContainerClassName="gap-2">
          {otherMembers.map((m) => {
            const selected = selectedNewAdminId === m.user_id;
            return (
              <Pressable
                key={m.user_id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => setSelectedNewAdminId(m.user_id)}
                android_ripple={
                  Platform.OS === 'android'
                    ? isDark
                      ? GLASS_RIPPLE
                      : { color: colors.secondary, borderless: false }
                    : undefined
                }
                style={
                  isDark
                    ? {
                        backgroundColor: selected ? 'rgba(82, 168, 132, 0.22)' : GLASS.fill,
                        borderColor: selected ? colors.primary : GLASS.border,
                      }
                    : undefined
                }
                className={cn(
                  'min-h-12 flex-row items-center justify-between overflow-hidden rounded-lg border px-3.5 py-2.5',
                  !isDark && (selected ? 'border-primary bg-secondary' : 'border-input bg-card')
                )}
              >
                <View className="flex-1">
                  <Text
                    variant="label"
                    className={selected ? 'text-primary' : 'text-foreground'}
                  >
                    {m.display_name}
                  </Text>
                  <Text variant="muted">@{m.username}</Text>
                </View>
                {selected ? (
                  <Text variant="mono" className="text-primary">
                    SELECTED
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>

        <View className="flex-row gap-2.5">
          <Button
            label="Cancel"
            variant="secondary"
            disabled={busyKey === 'transfer-leave'}
            onPress={() => setTransferModalOpen(false)}
            className="flex-1"
          />
          <Button
            label="Transfer & leave"
            variant="destructive"
            loading={busyKey === 'transfer-leave'}
            disabled={!selectedNewAdminId || network.isOffline || busyKey === 'transfer-leave'}
            onPress={() => void handleConfirmTransferAndLeave()}
            className="flex-1"
          />
        </View>
      </GlassDialog>

      {/* Delete trip for everyone (admin only; blocked if unsettled or pending payments exist) */}
      <GlassDialog
        visible={deleteModalOpen}
        isDirty={Boolean(deleteConfirmText)}
        isBusy={busyKey === 'delete-trip'}
        onClose={() => {
          setDeleteModalOpen(false);
          setDeleteConfirmText('');
        }}
      >
        <Text variant="heading">Delete trip for everyone?</Text>

        {deleteBlockedReason ? (
          <StatusBanner
            tone="owed"
            title="Cannot delete yet"
            message={deleteBlockedReason}
          />
        ) : (
          <>
            <Text variant="muted">
              {isOnlyMember
                ? 'This permanently deletes the trip, checklist, and expenses. This cannot be undone.'
                : `This permanently deletes this trip, checklist, expenses, and history for all ${members.length} members. This cannot be undone.`}
            </Text>
            {needsDeleteTyping ? (
              <Input
                label="Type DELETE to confirm"
                value={deleteConfirmText}
                onChangeText={setDeleteConfirmText}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder="DELETE"
              />
            ) : null}
          </>
        )}

        <View className="flex-row gap-2.5">
          <Button
            label="Cancel"
            variant="secondary"
            disabled={busyKey === 'delete-trip'}
            onPress={() => {
              setDeleteModalOpen(false);
              setDeleteConfirmText('');
            }}
            className="flex-1"
          />
          <Button
            label="Delete trip"
            variant="destructive"
            loading={busyKey === 'delete-trip'}
            disabled={!canConfirmDelete || network.isOffline || busyKey === 'delete-trip'}
            onPress={() => void handleConfirmDeleteTrip()}
            className="flex-1"
          />
        </View>
      </GlassDialog>

    </SafeAreaView>
    </AlpineBackground>
  );
}
