import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';

import { AuroraEmeraldPillFill, GlassBlurFill } from '@/components/GlassComponents';
import { MemberAvatar } from '@/components/MemberAvatar';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDivider, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import {
  recordSettlementReceived,
  settlementQueryKeys,
} from '@/features/balances/settlementsApi';
import { useTripSettlements } from '@/features/balances/useSettlements';
import { useOfflineQueue } from '@/features/offline/OfflineQueueProvider';
import {
  applyExpensesQueueOverlay,
  applyKittyQueueOverlay,
  isLocalEntityId,
} from '@/features/offline/offlineQueueLogic';
import type { OverlaidExpenseItem, OverlaidKittyItem } from '@/features/offline/types';
import type { TripMemberView } from '@/features/trips/tripsApi';
import { formatIsoDate } from '@/features/trips/validation';
import { useAppTheme } from '@/hooks/useAppTheme';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { KittyContributionRow, TripSplitStyle } from '@/types/database';
import {
  expenseQueryKeys,
  restoreExpense,
  restoreKittyContribution,
  type ExpenseWithSplits,
} from './expensesApi';
import { ExpenseFormModal, KittyFormModal } from './ExpenseModals';
import { computeTripFinanceSummary, formatPaise } from './money';
import type { PendingPartPayment } from './pendingPartPaymentStorage';
import { useTripExpenses, useTripKittyContributions } from './useExpenses';
import { usePendingPartPayments } from './usePendingPartPayments';

export interface ExpensesTabProps {
  tripId: string;
  tripSplitStyle: TripSplitStyle;
  userId: string | null;
  members: TripMemberView[];
  isOffline: boolean;
  isEnded?: boolean;
  addExpenseOpen: boolean;
  addKittyOpen: boolean;
  onCloseAddExpense: () => void;
  onCloseAddKitty: () => void;
  onOpenAddExpense: () => void;
}

type FilterKey = 'all' | 'paid_by_me' | 'from_kitty' | 'kitty';

type LedgerEntry =
  | { kind: 'expense'; date: string; createdAt: string; item: OverlaidExpenseItem }
  | { kind: 'kitty'; date: string; createdAt: string; item: OverlaidKittyItem };

type UndoTarget =
  | { kind: 'expense'; id: string; version: number; label: string }
  | { kind: 'kitty'; id: string; version: number; label: string };

const FILTERS: readonly { value: FilterKey; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'paid_by_me', label: 'Paid by me' },
  { value: 'from_kitty', label: 'From kitty' },
  { value: 'kitty', label: 'Kitty deposits' },
];

export function ExpensesTab({
  tripId,
  tripSplitStyle,
  userId,
  members,
  isOffline,
  isEnded = false,
  addExpenseOpen,
  addKittyOpen,
  onCloseAddExpense,
  onCloseAddKitty,
  onOpenAddExpense,
}: ExpensesTabProps) {
  const { colors, isDark } = useAppTheme();
  const { width, fontScale } = useWindowDimensions();
  const useStackedSummary = fontScale >= 1.25 || width < 340;
  const queryClient = useQueryClient();
  const { entries: queueEntries, idMap, enqueue } = useOfflineQueue();

  const expensesQuery = useTripExpenses(tripId);
  const kittyQuery = useTripKittyContributions(tripId);
  const settlementsQuery = useTripSettlements(tripId);
  const pendingPartPayments = usePendingPartPayments(userId, tripId);

  const [filter, setFilter] = useState<FilterKey>('all');
  const [editingExpense, setEditingExpense] = useState<ExpenseWithSplits | null>(null);
  const [editingKitty, setEditingKitty] = useState<KittyContributionRow | null>(null);
  const [undoTarget, setUndoTarget] = useState<UndoTarget | null>(null);
  const [isUndoing, setIsUndoing] = useState(false);
  const [retryingPartId, setRetryingPartId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerInfo, setBannerInfo] = useState<string | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const memberMap = useMemo(() => {
    const map = new Map<string, TripMemberView>();
    for (const m of members) {
      map.set(m.user_id, m);
    }
    return map;
  }, [members]);

  const memberName = useMemo(
    () => (id: string | null) => {
      if (!id) return 'Member';
      const m = memberMap.get(id);
      return m ? (m.user_id === userId ? 'You' : m.display_name) : 'Member';
    },
    [memberMap, userId]
  );

  const memberAvatarInfo = useMemo(
    () => (id: string | null) => {
      const m = id ? memberMap.get(id) : undefined;
      return {
        name: m?.display_name ?? 'Member',
        avatarPath: m?.avatar_path ?? null,
      };
    },
    [memberMap]
  );

  const serverExpenses = useMemo(() => expensesQuery.data ?? [], [expensesQuery.data]);
  const serverKittyRows = useMemo(() => kittyQuery.data ?? [], [kittyQuery.data]);
  const settlements = useMemo(() => settlementsQuery.data ?? [], [settlementsQuery.data]);
  const expenses = useMemo(
    () => applyExpensesQueueOverlay(serverExpenses, queueEntries, idMap, tripId, userId),
    [serverExpenses, queueEntries, idMap, tripId, userId]
  );
  const kittyRows = useMemo(
    () => applyKittyQueueOverlay(serverKittyRows, queueEntries, idMap, tripId, userId),
    [serverKittyRows, queueEntries, idMap, tripId, userId]
  );

  const summary = useMemo(
    () => computeTripFinanceSummary(expenses, kittyRows, userId, settlements),
    [expenses, kittyRows, userId, settlements]
  );

  const negativeHolders = useMemo(
    () =>
      Object.entries(summary.holderRemainingPaise).filter(([, bal]) => bal < 0),
    [summary.holderRemainingPaise]
  );

  const ledgerEntries = useMemo<LedgerEntry[]>(() => {
    const list: LedgerEntry[] = [];
    if (filter !== 'kitty') {
      for (const exp of expenses) {
        if (filter === 'paid_by_me' && exp.paid_by !== userId) continue;
        if (filter === 'from_kitty' && exp.payment_source !== 'kitty') continue;
        list.push({
          kind: 'expense',
          date: exp.expense_date,
          createdAt: exp.created_at,
          item: exp,
        });
      }
    }
    if (filter === 'all' || filter === 'kitty') {
      for (const k of kittyRows) {
        list.push({
          kind: 'kitty',
          date: k.contribution_date,
          createdAt: k.created_at,
          item: k,
        });
      }
    }
    return list.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return a.createdAt < b.createdAt ? 1 : -1;
    });
  }, [expenses, kittyRows, filter, userId]);

  function refreshAll() {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: expenseQueryKeys.expenses(tripId) }),
      queryClient.invalidateQueries({ queryKey: expenseQueryKeys.kitty(tripId) }),
      queryClient.invalidateQueries({ queryKey: settlementQueryKeys.list(tripId) }),
      pendingPartPayments.reload(),
    ]);
  }

  async function handleRetryPartPayment(item: PendingPartPayment) {
    if (retryingPartId || isOffline) return;
    setBannerError(null);
    setBannerInfo(null);
    setRetryingPartId(item.id);
    try {
      const outcome = await recordSettlementReceived({
        tripId: item.tripId,
        fromUserId: item.fromUserId,
        amountPaise: item.amountPaise,
        note: `Part payment for ${item.expenseTitle}`.slice(0, 120),
        clientRequestId: item.clientRequestId,
        relatedExpenseId: item.expenseId,
        isOffline,
      });
      if (!outcome.ok) {
        setBannerError(outcome.message);
        return;
      }
      await pendingPartPayments.remove(item.id);
      setBannerInfo(
        `Recorded ${formatPaise(item.amountPaise)} received from ${item.fromUserName} for ${item.expenseTitle}.`
      );
      refreshAll();
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setRetryingPartId(null);
    }
  }

  function scheduleUndo(target: UndoTarget) {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoTarget(target);
    undoTimerRef.current = setTimeout(() => setUndoTarget(null), 5000);
  }

  async function handleUndo() {
    if (!undoTarget || isUndoing) return;
    const target = undoTarget;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoTarget(null);
    setBannerError(null);

    if (isOffline || isLocalEntityId(target.id)) {
      await enqueue({
        tripId,
        entityType: target.kind === 'expense' ? 'expense' : 'kitty_contribution',
        entityId: target.id,
        action: 'restore',
        expectedVersion: target.version,
        payload: {},
      });
      return;
    }

    setIsUndoing(true);
    try {
      const outcome =
        target.kind === 'expense'
          ? await restoreExpense({
              expenseId: target.id,
              expectedVersion: target.version,
              isOffline,
            })
          : await restoreKittyContribution({
              contributionId: target.id,
              expectedVersion: target.version,
              isOffline,
            });
      if (!outcome.ok) {
        setBannerError(outcome.message);
      }
      refreshAll();
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsUndoing(false);
    }
  }

  function renderEntry({ item: entry }: { item: LedgerEntry }) {
    if (entry.kind === 'expense') {
      const exp = entry.item;
      const mySplit = exp.splits.find((s) => s.user_id === userId)?.amount_paise ?? 0;
      const payerId = exp.payment_source === 'kitty' ? exp.kitty_holder_id : exp.paid_by;
      const payerAvatar = memberAvatarInfo(payerId);
      const payerText =
        exp.payment_source === 'kitty'
          ? `Kitty (${memberName(exp.kitty_holder_id)})`
          : memberName(exp.paid_by);

      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${exp.title}, ${formatPaise(exp.amount_paise)}, paid by ${payerText}`}
          disabled={isEnded}
          onPress={isEnded ? undefined : () => setEditingExpense(exp)}
          android_ripple={
            !isEnded && Platform.OS === 'android' ? { color: colors.secondary } : undefined
          }
          style={({ pressed }) => [
            isDark && {
              borderColor: 'rgba(255, 255, 255, 0.18)',
              borderTopColor: 'rgba(255, 255, 255, 0.32)',
              borderWidth: 1,
              borderRadius: 16,
              marginBottom: 8,
              overflow: 'hidden',
              ...(Platform.OS === 'web'
                ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                : null),
            },
            pressed && !isEnded && { opacity: 0.85 },
          ]}
          className={cn(
            'px-4 py-3.5',
            !isDark && 'border-b border-border bg-card'
          )}
        >
          {isDark ? <GlassBlurFill /> : null}
          <View style={isDark ? { position: 'relative', zIndex: 1 } : undefined} className="flex-row items-center gap-3">
            <MemberAvatar
              name={payerAvatar.name}
              avatarPath={payerAvatar.avatarPath}
              size={42}
              className={exp.payment_source === 'kitty' ? 'border-2 border-owed' : undefined}
            />
            <View className="min-w-0 flex-1 flex-row flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <View className="flex-1 min-w-36 gap-0.5">
                <Text variant="heading">
                  {exp.title}
                </Text>
                <Text className="text-[13px] leading-[18px] text-muted-foreground">
                  Paid by {payerText} · {formatIsoDate(exp.expense_date)}
                </Text>
                {mySplit > 0 ? (
                  <Text variant="muted" className={isDark ? 'text-primary' : undefined}>
                    Your share: {formatPaise(mySplit)}
                  </Text>
                ) : null}
              </View>
              <View className="items-end gap-0.5">
                <Text
                  variant="heading"
                  style={{ fontVariant: ['tabular-nums'] }}
                  className={exp.payment_source === 'kitty' ? 'text-owed' : 'text-foreground'}
                >
                  {formatPaise(exp.amount_paise)}
                </Text>
                {exp.is_personal ? (
                  <Text variant="mono" className="text-muted-foreground">
                    PERSONAL
                  </Text>
                ) : exp.split_mode === 'custom' && tripSplitStyle === 'per_expense' ? (
                  <Text variant="mono" className="text-muted-foreground">
                    CUSTOM
                  </Text>
                ) : null}
                {exp._syncState ? (
                  <View
                    className={cn(
                      'rounded-md px-2 py-0.5',
                      exp._syncState === 'pending' ? 'bg-owed' : 'bg-destructive'
                    )}
                  >
                    <Text
                      variant="mono"
                      className={
                        exp._syncState === 'pending'
                          ? 'text-owed-foreground'
                          : 'text-destructive-foreground'
                      }
                    >
                      {exp._syncState === 'pending'
                        ? 'WAITING TO SYNC'
                        : exp._syncState === 'conflict'
                          ? 'CONFLICT'
                          : 'SYNC FAILED'}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        </Pressable>
      );
    }

    const k = entry.item;
    const contributorAvatar = memberAvatarInfo(k.contributor_id);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Kitty deposit ${formatPaise(k.amount_paise)} from ${memberName(k.contributor_id)} held by ${memberName(k.holder_id)}`}
        disabled={isEnded}
        onPress={isEnded ? undefined : () => setEditingKitty(k)}
        android_ripple={
          !isEnded && Platform.OS === 'android' ? { color: colors.secondary } : undefined
        }
        style={({ pressed }) => [
          isDark && {
            borderColor: 'rgba(255, 255, 255, 0.18)',
            borderTopColor: 'rgba(255, 255, 255, 0.32)',
            borderWidth: 1,
            borderRadius: 16,
            marginBottom: 8,
            overflow: 'hidden',
            ...(Platform.OS === 'web'
              ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
              : null),
          },
          pressed && !isEnded && { opacity: 0.85 },
        ]}
        className={cn(
          'px-4 py-3.5',
          !isDark && 'border-b border-border bg-card'
        )}
      >
        {isDark ? <GlassBlurFill /> : null}
        <View style={isDark ? { position: 'relative', zIndex: 1 } : undefined} className="flex-row items-center gap-3">
          <MemberAvatar
            name={contributorAvatar.name}
            avatarPath={contributorAvatar.avatarPath}
            size={42}
            highlightRing
          />
          <View className="min-w-0 flex-1 flex-row items-start justify-between gap-3">
            <View className="flex-1 gap-0.5">
              <Text variant="label" className="text-primary">
                Kitty deposit
              </Text>
              <Text variant="muted">
                {memberName(k.contributor_id)} → held by {memberName(k.holder_id)} · {formatIsoDate(k.contribution_date)}
              </Text>
              {k.note ? <Text variant="muted">{k.note}</Text> : null}
            </View>
            <View className="items-end gap-1">
              <Text
                variant="heading"
                style={{ fontVariant: ['tabular-nums'] }}
                className="text-primary"
              >
                +{formatPaise(k.amount_paise)}
              </Text>
              {k._syncState ? (
                <View
                  className={cn(
                    'rounded-md px-2 py-0.5',
                    k._syncState === 'pending' ? 'bg-owed' : 'bg-destructive'
                  )}
                >
                  <Text
                    variant="mono"
                    className={
                      k._syncState === 'pending'
                        ? 'text-owed-foreground'
                        : 'text-destructive-foreground'
                    }
                  >
                    {k._syncState === 'pending'
                      ? 'WAITING TO SYNC'
                      : k._syncState === 'conflict'
                        ? 'CONFLICT'
                        : 'SYNC FAILED'}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
        </View>
      </Pressable>
    );
  }

  return (
    <View className="flex-1">
      <FlatList
        data={ledgerEntries}
        keyExtractor={(entry) => `${entry.kind}:${entry.item.id}`}
        renderItem={renderEntry}
        className="flex-1 bg-transparent"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: 112,
          flexGrow: 1,
        }}
        refreshControl={
          <RefreshControl
            refreshing={expensesQuery.isRefetching || kittyQuery.isRefetching}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={isDark ? '#0F1D20' : undefined}
            onRefresh={() => {
              void Promise.all([expensesQuery.refetch(), kittyQuery.refetch()]);
            }}
          />
        }
        ListHeaderComponent={
          <View className="mb-3 gap-3">
            {/* Compact 3-column summary card; falls back to stacked rows on very large system fonts */}
            <Card className="p-3">
              <CardContent className="gap-2">
                {useStackedSummary ? (
                  <>
                    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <Text variant="muted">Trip total</Text>
                      <Text
                        style={{ fontVariant: ['tabular-nums'] }}
                        className="text-base leading-6 font-bold text-foreground"
                      >
                        {formatPaise(summary.tripTotalPaise, { trimZeroPaise: true })}
                      </Text>
                    </View>
                    <CardDivider className="my-0" />
                    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <Text variant="muted">I spent</Text>
                      <Text
                        style={{ fontVariant: ['tabular-nums'] }}
                        className="text-base leading-6 font-bold text-primary"
                      >
                        {formatPaise(summary.mySpentPaise, { trimZeroPaise: true })}
                      </Text>
                    </View>
                    <CardDivider className="my-0" />
                    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <Text variant="muted">My share</Text>
                      <Text
                        style={{ fontVariant: ['tabular-nums'] }}
                        className="text-base leading-6 font-bold text-owed"
                      >
                        {formatPaise(summary.mySharePaise, { trimZeroPaise: true })}
                      </Text>
                    </View>
                  </>
                ) : (
                  <View className="flex-row items-stretch">
                    <View className="flex-1 items-center justify-center gap-0.5 px-1">
                      <Text className="text-center text-xs leading-4 font-medium text-muted-foreground">
                        Trip total
                      </Text>
                      <Text
                        style={{ fontVariant: ['tabular-nums'] }}
                        className="text-center text-[15px] leading-5 font-bold text-foreground"
                      >
                        {formatPaise(summary.tripTotalPaise, { trimZeroPaise: true })}
                      </Text>
                    </View>
                    <View className="w-px bg-border" />
                    <View className="flex-1 items-center justify-center gap-0.5 px-1">
                      <Text className="text-center text-xs leading-4 font-medium text-muted-foreground">
                        I spent
                      </Text>
                      <Text
                        style={{ fontVariant: ['tabular-nums'] }}
                        className="text-center text-[15px] leading-5 font-bold text-primary"
                      >
                        {formatPaise(summary.mySpentPaise, { trimZeroPaise: true })}
                      </Text>
                    </View>
                    <View className="w-px bg-border" />
                    <View className="flex-1 items-center justify-center gap-0.5 px-1">
                      <Text className="text-center text-xs leading-4 font-medium text-muted-foreground">
                        My share
                      </Text>
                      <Text
                        style={{ fontVariant: ['tabular-nums'] }}
                        className="text-center text-[15px] leading-5 font-bold text-owed"
                      >
                        {formatPaise(summary.mySharePaise, { trimZeroPaise: true })}
                      </Text>
                    </View>
                  </View>
                )}

                {summary.tripTotalPaise > 0 ? (
                  <View className="mt-1 h-2 flex-row overflow-hidden rounded-full bg-secondary/80">
                    <View
                      style={{
                        width: `${Math.max(0, Math.min(100, Math.round((Math.max(0, summary.mySpentPaise) / summary.tripTotalPaise) * 100)))}%`,
                      }}
                      className="h-full bg-primary"
                    />
                    <View
                      style={{
                        width: `${Math.max(0, Math.min(100 - Math.round((Math.max(0, summary.mySpentPaise) / summary.tripTotalPaise) * 100), Math.round((Math.max(0, summary.mySharePaise) / summary.tripTotalPaise) * 100)))}%`,
                      }}
                      className="h-full bg-owed"
                    />
                  </View>
                ) : null}

                {summary.kittyContributedPaise > 0 || summary.kittySpentPaise > 0 ? (
                  <>
                    <CardDivider className="my-0" />
                    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <Text variant="muted">Shared kitty remaining</Text>
                      <Text
                        variant="heading"
                        style={{ fontVariant: ['tabular-nums'] }}
                        className={
                          summary.kittyRemainingPaise < 0 ? 'text-destructive' : 'text-primary'
                        }
                      >
                        {formatPaise(summary.kittyRemainingPaise, { trimZeroPaise: true })}
                      </Text>
                    </View>
                  </>
                ) : null}
              </CardContent>
            </Card>

            {negativeHolders.length > 0 ? (
              <StatusBanner
                tone="owed"
                title="Kitty overspent"
                message={negativeHolders
                  .map(([id, bal]) => `${memberName(id)} is short by ${formatPaise(-bal)} (${formatPaise(bal)})`)
                  .join('. ')}
              />
            ) : null}

            {/* Single-line horizontal scrollable filter pills — generous padding, zero clipping */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              accessibilityRole="radiogroup"
              accessibilityLabel="Expense filter"
              contentContainerStyle={{ gap: 8, paddingRight: 4 }}
            >
              {FILTERS.map((f) => {
                const selected = filter === f.value;
                return (
                  <Pressable
                    key={f.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => setFilter(f.value)}
                    android_ripple={
                      Platform.OS === 'android' ? { color: colors.secondary } : undefined
                    }
                    style={[
                      { paddingHorizontal: 16, flexShrink: 0 },
                      isDark && !selected && {
                        borderColor: 'rgba(255, 255, 255, 0.18)',
                        borderTopColor: 'rgba(255, 255, 255, 0.32)',
                        ...(Platform.OS === 'web'
                          ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                          : null),
                      },
                      isDark && selected && {
                        borderColor: 'rgba(214, 255, 240, 0.45)',
                      },
                    ]}
                    className={cn(
                      'min-h-12 flex-row items-center justify-center gap-1.5 overflow-hidden border py-2',
                      isDark ? 'rounded-full' : 'rounded-lg',
                      selected
                        ? isDark
                          ? 'bg-transparent'
                          : 'border-primary bg-primary'
                        : isDark
                          ? 'bg-transparent'
                          : 'border-input bg-card'
                    )}
                  >
                    {isDark && selected ? <AuroraEmeraldPillFill /> : null}
                    {isDark && !selected ? <GlassBlurFill /> : null}
                    <View
                      style={isDark ? { position: 'relative', zIndex: 1 } : undefined}
                      className="flex-row items-center gap-1.5"
                    >
                      {isDark && !selected ? (
                        <View
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            f.value === 'paid_by_me' ? 'bg-primary' : 'bg-muted-foreground'
                          )}
                        />
                      ) : null}
                      <Text
                        style={isDark && selected ? { color: '#FFFFFF', fontWeight: '600' } : undefined}
                        className={cn(
                          'text-center text-sm leading-5 font-semibold',
                          selected
                            ? isDark
                              ? ''
                              : 'text-primary-foreground'
                            : 'text-foreground'
                        )}
                      >
                        {f.label}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>

            {isEnded ? (
              <StatusBanner
                tone="info"
                title="Trip has ended"
                message="Expenses and kitty entries are read-only. You can still settle balances in the Balances tab."
              />
            ) : null}

            {isOffline ? (
              <StatusBanner
                tone="owed"
                title="You are offline"
                message="New and edited entries are saved on this phone and will sync automatically when you reconnect."
              />
            ) : null}

            {bannerInfo ? (
              <StatusBanner tone="primary" title="Payment saved" message={bannerInfo} />
            ) : null}

            {pendingPartPayments.items.map((item) => (
              <Card key={item.id} className="border-owed">
                <CardContent className="gap-2.5">
                  <Text variant="label" className="text-owed">
                    Cash payment not saved yet
                  </Text>
                  <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
                    Expense &ldquo;{item.expenseTitle}&rdquo; is already saved. Retry to record {formatPaise(item.amountPaise)} received from {item.fromUserName} without creating the expense again.
                  </Text>
                  <Text variant="muted">{item.lastError}</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label="Retry payment"
                      variant="owed"
                      loading={retryingPartId === item.id}
                      disabled={Boolean(retryingPartId) || isOffline}
                      onPress={() => void handleRetryPartPayment(item)}
                      className="flex-1"
                    />
                    <Button
                      label="Dismiss"
                      variant="outline"
                      disabled={Boolean(retryingPartId)}
                      onPress={() => void pendingPartPayments.remove(item.id)}
                    />
                  </View>
                </CardContent>
              </Card>
            ))}

            {bannerError ? (
              <StatusBanner tone="destructive" title="Expenses error" message={bannerError} />
            ) : null}

            {(expensesQuery.isError || kittyQuery.isError) && ledgerEntries.length === 0 ? (
              <StatusBanner
                tone="destructive"
                title="Could not load expenses"
                message={
                  normalizeError(expensesQuery.error ?? kittyQuery.error, { isOffline }).userMessage
                }
                actionLabel="Retry"
                onAction={() => {
                  void Promise.all([expensesQuery.refetch(), kittyQuery.refetch()]);
                }}
                actionLoading={expensesQuery.isFetching || kittyQuery.isFetching}
              />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          expensesQuery.isLoading || kittyQuery.isLoading ? (
            <Card>
              <CardContent className="gap-3 py-2">
                <View className="h-5 w-44 rounded bg-muted" />
                <View className="h-4 w-2/3 rounded bg-muted" />
              </CardContent>
            </Card>
          ) : expensesQuery.isError || kittyQuery.isError ? undefined : (
            <Card>
              <CardHeader>
                <Text variant="heading">No entries yet</Text>
                <Text variant="muted">
                  Add your first expense or record advance cash into the shared kitty.
                </Text>
              </CardHeader>
              {!isEnded ? (
                <CardContent>
                  <Button label="+ Add first expense" onPress={onOpenAddExpense} />
                </CardContent>
              ) : null}
            </Card>
          )
        }
      />

      {undoTarget ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="mx-4 mb-3 flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5"
        >
          <Text variant="label" className="flex-1">
            Deleted {undoTarget.label}
          </Text>
          <Button
            label="Undo"
            variant="outline"
            loading={isUndoing}
            onPress={() => void handleUndo()}
          />
        </View>
      ) : null}

      {addExpenseOpen ? (
        <ExpenseFormModal
          key="new-expense"
          visible
          tripId={tripId}
          tripSplitStyle={tripSplitStyle}
          userId={userId}
          members={members}
          allExpenses={expenses}
          allKittyContributions={kittyRows}
          settlements={settlements}
          holderRemainingPaise={summary.holderRemainingPaise}
          existingExpense={null}
          isOffline={isOffline}
          onClose={onCloseAddExpense}
          onSaved={(result) => {
            onCloseAddExpense();
            if (result?.partPaymentWarning) {
              setBannerError(result.partPaymentWarning);
            }
            refreshAll();
          }}
          onDeleted={() => {}}
          onLinkedPaymentCancelled={refreshAll}
        />
      ) : null}

      {editingExpense ? (
        <ExpenseFormModal
          key={editingExpense.id}
          visible
          tripId={tripId}
          tripSplitStyle={tripSplitStyle}
          userId={userId}
          members={members}
          allExpenses={expenses}
          allKittyContributions={kittyRows}
          settlements={settlements}
          holderRemainingPaise={summary.holderRemainingPaise}
          existingExpense={editingExpense}
          isOffline={isOffline}
          onClose={() => setEditingExpense(null)}
          onSaved={() => {
            setEditingExpense(null);
            refreshAll();
          }}
          onDeleted={(deleted) => {
            setEditingExpense(null);
            refreshAll();
            scheduleUndo({
              kind: 'expense',
              id: deleted.id,
              version: deleted.version,
              label: deleted.title,
            });
          }}
          onLinkedPaymentCancelled={refreshAll}
        />
      ) : null}

      {addKittyOpen ? (
        <KittyFormModal
          key="new-kitty"
          visible
          tripId={tripId}
          userId={userId}
          members={members}
          existingContribution={null}
          isOffline={isOffline}
          onClose={onCloseAddKitty}
          onSaved={() => {
            onCloseAddKitty();
            refreshAll();
          }}
          onDeleted={() => {}}
        />
      ) : null}

      {editingKitty ? (
        <KittyFormModal
          key={editingKitty.id}
          visible
          tripId={tripId}
          userId={userId}
          members={members}
          existingContribution={editingKitty}
          isOffline={isOffline}
          onClose={() => setEditingKitty(null)}
          onSaved={() => {
            setEditingKitty(null);
            refreshAll();
          }}
          onDeleted={(deleted) => {
            setEditingKitty(null);
            refreshAll();
            scheduleUndo({
              kind: 'kitty',
              id: deleted.id,
              version: deleted.version,
              label: `kitty deposit ${formatPaise(deleted.amount_paise)}`,
            });
          }}
        />
      ) : null}
    </View>
  );
}
