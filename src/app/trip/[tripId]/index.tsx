import { type ComponentRef, useRef, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { ArrowLeftIcon, UsersIcon } from '@/components/AlpineIcons';
import { AlpineBackground, AuroraEmeraldPillFill, GlassBlurFill } from '@/components/GlassComponents';
import { StackedMemberAvatars } from '@/components/MemberAvatar';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { BalancesTab } from '@/features/balances/BalancesTab';
import { ChecklistTab } from '@/features/checklist/ChecklistTab';
import { ExpensesTab } from '@/features/expenses/ExpensesTab';
import { ConflictResolverModal } from '@/features/offline/ConflictResolverModal';
import { useOfflineQueue } from '@/features/offline/OfflineQueueProvider';
import { useTripDetail, useTripMembers } from '@/features/trips/useTrips';
import { useTripRealtime } from '@/features/trips/useTripRealtime';
import { formatDateRange, formatTripType } from '@/features/trips/validation';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';

type TripTab = 'checklist' | 'expenses' | 'balances';

const TABS: readonly { key: TripTab; label: string }[] = [
  { key: 'checklist', label: 'Checklist' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'balances', label: 'Balances' },
];

export default function TripDetailScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const { userId, isInitializing } = useAuth();
  const { colors, isDark } = useAppTheme();
  const network = useNetworkStatus();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);

  const [activeTab, setActiveTab] = useState<TripTab>('checklist');
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [addChecklistOpen, setAddChecklistOpen] = useState(false);
  const [addExpenseOpen, setAddExpenseOpen] = useState(false);
  const [addKittyOpen, setAddKittyOpen] = useState(false);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);

  const {
    isSyncing,
    getTripCounts,
    getTripEntries,
    syncNow,
    resolveConflictKeepMine,
    resolveConflictUseTheirs,
    discardEntry,
    retryFailedEntry,
  } = useOfflineQueue();

  const tripQuery = useTripDetail(tripId ?? null);
  const membersQuery = useTripMembers(tripId ?? null);

  // Single trip-level Realtime subscription shared by Expenses, Balances, and trip state.
  useTripRealtime(tripId ?? null);

  if (!isInitializing && !userId) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  const trip = tripQuery.data ?? null;
  const members = membersQuery.data ?? [];
  const memberCount = members.length;
  const isEnded = Boolean(trip?.ended_at);
  const isAdmin = Boolean(
    userId && members.some((m) => m.user_id === userId && m.role === 'admin')
  );
  const tripQueueCounts = tripId ? getTripCounts(tripId) : null;
  const tripQueueEntries = tripId ? getTripEntries(tripId) : [];
  const reviewCount = (tripQueueCounts?.conflict ?? 0) + (tripQueueCounts?.failed ?? 0);

  function openMembers() {
    if (!tripId) return;
    setAddSheetOpen(false);
    router.push({ pathname: '/trip/[tripId]/members', params: { tripId } });
  }

  function handleAddPress() {
    if (activeTab === 'checklist') {
      setAddChecklistOpen(true);
    } else {
      setAddSheetOpen(true);
    }
  }

  return (
    <AlpineBackground blurTargetRef={blurTargetRef}>
    <SafeAreaView
      style={{ flex: 1, backgroundColor: 'transparent' }}
      edges={['top', 'left', 'right']}
    >
      {/* Trip header: name + dates wrap on the left; Members stays pinned top-right on phones & tablets */}
      <View
        className={cn(
          'flex-row items-start gap-2 px-4 py-3',
          !isDark && 'border-b border-border bg-background'
        )}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to Trips"
          onPress={() => router.back()}
          android_ripple={Platform.OS === 'android' ? { color: colors.secondary } : undefined}
          style={({ pressed }) => [
            isDark && {
              borderColor: 'rgba(255, 255, 255, 0.18)',
              borderTopColor: 'rgba(255, 255, 255, 0.32)',
              overflow: 'hidden',
              ...(Platform.OS === 'web'
                ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                : null),
            },
            pressed && { opacity: 0.7 },
          ]}
          className={cn(
            'min-h-12 min-w-12 shrink-0 items-center justify-center',
            isDark
              ? 'h-12 w-12 rounded-full border'
              : 'rounded-lg'
          )}
        >
          {isDark ? <GlassBlurFill /> : null}
          <View style={{ position: 'relative', zIndex: 1 }}>
            <ArrowLeftIcon size={20} color={colors.foreground} />
          </View>
        </Pressable>

        <View className="min-w-0 flex-1 gap-0.5 pt-1.5">
          <Text variant="heading">
            {trip ? trip.name : tripQuery.isError ? 'Trip' : 'Loading trip...'}
          </Text>
          {trip ? (
            <Text variant="muted">
              {formatTripType(trip.trip_type)} · {formatDateRange(trip.start_date, trip.end_date)}
              {isEnded ? ' · Ended' : ''}
            </Text>
          ) : null}
        </View>

        <View className="shrink-0 pt-0.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={memberCount > 0 ? `Members (${memberCount})` : 'Members'}
            onPress={openMembers}
            android_ripple={Platform.OS === 'android' ? { color: colors.secondary } : undefined}
            style={({ pressed }) => [
              isDark && {
                borderColor: 'rgba(255, 255, 255, 0.18)',
                borderTopColor: 'rgba(255, 255, 255, 0.32)',
                overflow: 'hidden',
                ...(Platform.OS === 'web'
                  ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                  : null),
              },
              pressed && { opacity: 0.8 },
            ]}
            className={cn(
              'min-h-12 flex-row items-center gap-2 border px-3',
              isDark
                ? 'rounded-full'
                : 'rounded-lg border-input bg-card'
            )}
          >
            {isDark ? <GlassBlurFill /> : null}
            <View style={{ position: 'relative', zIndex: 1 }} className="flex-row items-center gap-2">
              {memberCount > 0 ? (
                <StackedMemberAvatars
                  members={members.map((m) => ({
                    userId: m.user_id,
                    displayName: m.display_name,
                    avatarPath: m.avatar_path,
                  }))}
                  totalCount={memberCount}
                  max={2}
                  size={22}
                />
              ) : (
                <UsersIcon size={16} color={colors.foreground} />
              )}
              <Text variant="label" className="text-foreground">
                {memberCount > 0 ? `Members (${memberCount})` : 'Members'}
              </Text>
            </View>
          </Pressable>
        </View>
      </View>

      {/* Strictly 3 tabs: Checklist, Expenses, Balances */}
      <View
        accessibilityRole="tablist"
        style={
          isDark
            ? {
                borderColor: 'rgba(255, 255, 255, 0.18)',
                borderTopColor: 'rgba(255, 255, 255, 0.32)',
                overflow: 'hidden',
                ...(Platform.OS === 'web'
                  ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                  : null),
              }
            : undefined
        }
        className={cn(
          'flex-row',
          isDark
            ? 'mx-4 mb-2 rounded-full border p-1'
            : 'border-b border-border bg-card'
        )}
      >
        {isDark ? <GlassBlurFill /> : null}
        {TABS.map((tab) => {
          const selected = activeTab === tab.key;
          return (
            <Pressable
              key={tab.key}
              accessibilityRole="tab"
              accessibilityLabel={tab.label}
              accessibilityState={{ selected }}
              onPress={() => setActiveTab(tab.key)}
              android_ripple={Platform.OS === 'android' ? { color: colors.secondary } : undefined}
              style={({ pressed }) => [
                { position: 'relative', zIndex: 1 },
                pressed && { opacity: 0.8 },
              ]}
              className={cn(
                'min-h-12 flex-1 items-center justify-center overflow-hidden px-2',
                isDark
                  ? 'rounded-full'
                  : cn('border-b-2', selected ? 'border-primary' : 'border-transparent')
              )}
            >
              {isDark && selected ? <AuroraEmeraldPillFill /> : null}
              <Text
                variant="label"
                style={
                  isDark && selected
                    ? { color: '#FFFFFF', fontWeight: '600', position: 'relative', zIndex: 1 }
                    : isDark
                      ? { position: 'relative', zIndex: 1 }
                      : undefined
                }
                className={
                  selected
                    ? isDark
                      ? ''
                      : 'text-primary'
                    : isDark
                      ? 'text-foreground/85'
                      : 'text-muted-foreground'
                }
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Compact offline queue status strip (stays visible across all 3 tabs) */}
      {trip && tripQueueCounts && tripQueueCounts.total > 0 ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary px-4 py-2">
          <View className="flex-1 gap-0.5">
            <Text variant="label" className="text-foreground">
              {reviewCount > 0
                ? `${reviewCount} entr${reviewCount === 1 ? 'y needs' : 'ies need'} review`
                : `${tripQueueCounts.pending} waiting to sync`}
            </Text>
            {reviewCount > 0 && tripQueueCounts.pending > 0 ? (
              <Text variant="muted">
                {tripQueueCounts.pending} waiting to sync
              </Text>
            ) : null}
          </View>
          <View className="flex-row gap-2">
            {reviewCount > 0 ? (
              <Button
                label="Review"
                variant="owed"
                onPress={() => setConflictModalOpen(true)}
              />
            ) : null}
            {tripQueueCounts.pending > 0 ? (
              <Button
                label={isSyncing ? 'Syncing...' : 'Sync now'}
                variant="outline"
                loading={isSyncing}
                disabled={network.isOffline}
                onPress={() => void syncNow()}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Tab body */}
      {!trip && tripQuery.isError ? (
        <View className="p-4">
          <StatusBanner
            tone="destructive"
            title="Could not open trip"
            message={normalizeError(tripQuery.error, { isOffline: network.isOffline }).userMessage}
            actionLabel="Retry"
            onAction={() => void tripQuery.refetch()}
            actionLoading={tripQuery.isFetching}
          />
        </View>
      ) : trip && activeTab === 'checklist' ? (
        <ChecklistTab
          tripId={trip.id}
          userId={userId}
          members={members}
          isOffline={network.isOffline}
          isEnded={isEnded}
          addModalOpen={addChecklistOpen}
          onOpenAddModal={() => setAddChecklistOpen(true)}
          onCloseAddModal={() => setAddChecklistOpen(false)}
        />
      ) : trip && activeTab === 'expenses' ? (
        <ExpensesTab
          tripId={trip.id}
          tripSplitStyle={trip.split_style ?? 'per_expense'}
          userId={userId}
          members={members}
          isOffline={network.isOffline}
          isEnded={isEnded}
          addExpenseOpen={addExpenseOpen}
          addKittyOpen={addKittyOpen}
          onOpenAddExpense={() => setAddExpenseOpen(true)}
          onCloseAddExpense={() => setAddExpenseOpen(false)}
          onCloseAddKitty={() => setAddKittyOpen(false)}
        />
      ) : trip && activeTab === 'balances' ? (
        <BalancesTab
          trip={trip}
          userId={userId}
          members={members}
          isAdmin={isAdmin}
          isOffline={network.isOffline}
          blurTarget={blurTargetRef}
        />
      ) : (
        <ScrollView
          className="flex-1 bg-transparent"
          contentContainerClassName="mx-auto w-full max-w-xl px-4 py-5 gap-4 pb-28"
        >
          {network.isOffline ? (
            <StatusBanner
              tone="owed"
              title="You are offline"
              message="Showing cached trip details. Reconnect to sync updates."
            />
          ) : null}
          {tripQuery.isLoading ? (
            <Card>
              <CardHeader>
                <Text variant="heading">Loading trip...</Text>
              </CardHeader>
            </Card>
          ) : null}
        </ScrollView>
      )}

      {/* Floating + Add button over subtle bottom fade gradient (hidden when trip has ended) */}
      {trip && !isEnded ? (
        <View
          pointerEvents="box-none"
          style={{ paddingBottom: Math.max(insets.bottom, 14) }}
          className={cn(
            'absolute right-0 bottom-0 left-0 px-4 pt-6',
            !isDark && 'border-t border-border bg-card pt-3'
          )}
        >
          {isDark ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
                <Defs>
                  <LinearGradient id="tripFooterFade" x1="0%" y1="0%" x2="0%" y2="100%">
                    <Stop offset="0%" stopColor="#040B0D" stopOpacity="0" />
                    <Stop offset="48%" stopColor="#040B0D" stopOpacity="0.72" />
                    <Stop offset="100%" stopColor="#040B0D" stopOpacity="0.96" />
                  </LinearGradient>
                </Defs>
                <Rect x="0" y="0" width="100" height="100" fill="url(#tripFooterFade)" />
              </Svg>
            </View>
          ) : null}
          <Button
            label={activeTab === 'checklist' ? '+ Add item' : '+ Add'}
            size="lg"
            accessibilityLabel={
              activeTab === 'checklist' ? 'Add checklist item' : 'Add to trip'
            }
            onPress={handleAddPress}
          />
        </View>
      ) : null}

      <Modal
        visible={addSheetOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setAddSheetOpen(false)}
      >
        <View className="flex-1 justify-end bg-black/50">
          <View
            accessibilityViewIsModal
            style={{ paddingBottom: Math.max(insets.bottom, 16) }}
            className="gap-3 rounded-t-3xl border-t border-border bg-card px-5 pt-5"
          >
            <Text variant="heading">Add to {trip?.name ?? 'trip'}</Text>
            <Button
              label="Add expense"
              size="lg"
              onPress={() => {
                setAddSheetOpen(false);
                setActiveTab('expenses');
                setAddExpenseOpen(true);
              }}
            />
            <Button
              label="Add kitty contribution"
              variant="outline"
              onPress={() => {
                setAddSheetOpen(false);
                setActiveTab('expenses');
                setAddKittyOpen(true);
              }}
            />
            <Button
              label="Add checklist item"
              variant="outline"
              onPress={() => {
                setAddSheetOpen(false);
                setActiveTab('checklist');
                setAddChecklistOpen(true);
              }}
            />
            <Button label="Invite member" variant="outline" onPress={openMembers} />
            <Button
              label="Cancel"
              variant="secondary"
              onPress={() => setAddSheetOpen(false)}
            />
          </View>
        </View>
      </Modal>
      <ConflictResolverModal
        visible={conflictModalOpen}
        entries={tripQueueEntries}
        members={members}
        isOffline={network.isOffline}
        onClose={() => setConflictModalOpen(false)}
        onKeepMine={(entryId) => void resolveConflictKeepMine(entryId)}
        onUseTheirs={(entryId) => void resolveConflictUseTheirs(entryId)}
        onDiscard={(entryId) => void discardEntry(entryId)}
        onRetry={(entryId) => void retryFailedEntry(entryId)}
      />
    </SafeAreaView>
    </AlpineBackground>
  );
}
