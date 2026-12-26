import { useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { useAuth } from '@/features/auth/AuthProvider';
import { BalancesTab } from '@/features/balances/BalancesTab';
import { ChecklistTab } from '@/features/checklist/ChecklistTab';
import { ExpensesTab } from '@/features/expenses/ExpensesTab';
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
  const { colors } = useAppTheme();
  const network = useNetworkStatus();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<TripTab>('checklist');
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [addChecklistOpen, setAddChecklistOpen] = useState(false);
  const [addExpenseOpen, setAddExpenseOpen] = useState(false);
  const [addKittyOpen, setAddKittyOpen] = useState(false);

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
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'left', 'right']}
    >
      {/* Trip header */}
      <View className="flex-row items-center gap-3 border-b border-border bg-background px-4 py-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to Trips"
          onPress={() => router.back()}
          android_ripple={Platform.OS === 'android' ? { color: colors.secondary } : undefined}
          style={({ pressed }) => [pressed && { opacity: 0.7 }]}
          className="min-h-12 min-w-12 items-center justify-center rounded-lg"
        >
          <Text variant="heading">←</Text>
        </Pressable>

        <View className="flex-1 gap-0.5">
          <Text variant="heading" numberOfLines={1}>
            {trip ? trip.name : tripQuery.isError ? 'Trip' : 'Loading trip...'}
          </Text>
          {trip ? (
            <Text variant="muted" numberOfLines={1}>
              {formatTripType(trip.trip_type)} · {formatDateRange(trip.start_date, trip.end_date)}
              {isEnded ? ' · Ended' : ''}
            </Text>
          ) : null}
        </View>

        <Button
          label={memberCount > 0 ? `Members (${memberCount})` : 'Members'}
          variant="outline"
          onPress={openMembers}
        />
      </View>

      {/* Strictly 3 tabs: Checklist, Expenses, Balances */}
      <View accessibilityRole="tablist" className="flex-row border-b border-border bg-card">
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
              style={({ pressed }) => [pressed && { opacity: 0.8 }]}
              className={cn(
                'min-h-12 flex-1 items-center justify-center border-b-2 px-2',
                selected ? 'border-primary' : 'border-transparent'
              )}
            >
              <Text
                variant="label"
                className={selected ? 'text-primary' : 'text-muted-foreground'}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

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
        />
      ) : (
        <ScrollView
          className="flex-1 bg-background"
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

      {/* One clearly labelled + Add button (hidden when trip has ended) */}
      {trip && !isEnded ? (
        <View
          style={{ paddingBottom: Math.max(insets.bottom, 12) }}
          className="border-t border-border bg-card px-4 pt-3"
        >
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
            className="gap-3 rounded-t-2xl border-t border-border bg-card px-5 pt-5"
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
    </SafeAreaView>
  );
}
