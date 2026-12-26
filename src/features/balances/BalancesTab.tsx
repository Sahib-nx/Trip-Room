import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import * as Clipboard from 'expo-clipboard';
import { useQueryClient } from '@tanstack/react-query';
import {
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  View,
  type ViewStyle,
} from 'react-native';

import { ArrowRightIcon, ChevronRightIcon } from '@/components/AlpineIcons';
import { GLASS_RIPPLE, GlassCard } from '@/components/GlassCard';
import { innerGlassStyle, InsideGlassContext } from '@/components/GlassComponents';
import { GlassDialog } from '@/components/GlassDialog';
import { GlassSheet } from '@/components/GlassSheet';
import { MemberAvatar } from '@/components/MemberAvatar';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { expenseQueryKeys, generateClientRequestId } from '@/features/expenses/expensesApi';
import {
  computeTripFinanceSummary,
  formatPaise,
  paiseToInputString,
  parseRupeesToPaise,
} from '@/features/expenses/money';
import { useTripExpenses, useTripKittyContributions } from '@/features/expenses/useExpenses';
import { usePendingPartPayments } from '@/features/expenses/usePendingPartPayments';
import type { PendingPartPayment } from '@/features/expenses/pendingPartPaymentStorage';
import { useOfflineQueue } from '@/features/offline/OfflineQueueProvider';
import {
  applyExpensesQueueOverlay,
  applyKittyQueueOverlay,
} from '@/features/offline/offlineQueueLogic';
import { tripQueryKeys, type TripMemberView } from '@/features/trips/tripsApi';
import {
  formatDateRange,
  formatLocalDateFromTimestamp,
  formatTripType,
} from '@/features/trips/validation';
import { useTrackUnsavedChanges } from '@/features/updates/UpdateGuardContext';
import { useAppTheme } from '@/hooks/useAppTheme';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { SettlementRow, TripRow } from '@/types/database';
import { AiSummaryCard } from './AiSummaryCard';
import { requestAiBalanceSummary } from './aiSummaryApi';
import {
  buildCodeSummaryLines,
  computeBalanceVersion,
  pickFallbackLine,
  type AiSummaryResult,
} from './aiSummaryLogic';
import {
  applyPendingSettlementCoverage,
  computeBalancesBreakdown,
  computeNetBalances,
  orderTransfersForUser,
  simplifyBalances,
  type CoveredTransfer,
} from './balances';
import {
  buildStructuredTripSummary,
  formatStructuredSummaryForShare,
} from './summaryModel';
import {
  cancelRecordedCashSettlement,
  cancelSettlement,
  endTrip,
  recordSettlementPayment,
  recordSettlementReceived,
  reopenTrip,
  respondToSettlement,
  settlementQueryKeys,
} from './settlementsApi';
import { useTripSettlements } from './useSettlements';

export interface BalancesTabProps {
  trip: TripRow;
  userId: string | null;
  members: TripMemberView[];
  isAdmin: boolean;
  isOffline: boolean;
  /** Ref of the `<BlurTargetView>` wrapping the screen background (Android). */
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
}

type PaymentSheetTarget =
  | { mode: 'pay'; transfer: CoveredTransfer }
  | { mode: 'receive_cash'; transfer: CoveredTransfer };

const STATUS_BADGE_MAP: Record<
  SettlementRow['status'],
  { label: string; bg: string; fg: string }
> = {
  pending: { label: 'PENDING', bg: 'bg-owed', fg: 'text-owed-foreground' },
  confirmed: { label: 'CONFIRMED', bg: 'bg-primary', fg: 'text-primary-foreground' },
  rejected: { label: 'NOT RECEIVED', bg: 'bg-destructive', fg: 'text-destructive-foreground' },
  cancelled: { label: 'CANCELLED', bg: 'bg-secondary', fg: 'text-secondary-foreground' },
};

export function BalancesTab({
  trip,
  userId,
  members,
  isAdmin,
  isOffline,
  blurTarget,
}: BalancesTabProps) {
  const { colors, isDark } = useAppTheme();

  function renderBalanceCard({
    children,
    className,
    style,
  }: {
    children: ReactNode;
    className?: string;
    style?: ViewStyle;
  }) {
    if (!isDark) {
      return (
        <View
          className={cn('rounded-xl border border-border bg-card p-4', className)}
          style={style}
        >
          {children}
        </View>
      );
    }
    return (
      <GlassCard blurTarget={blurTarget} style={style}>
        <InsideGlassContext.Provider value={true}>{children}</InsideGlassContext.Provider>
      </GlassCard>
    );
  }
  const queryClient = useQueryClient();
  const { entries: queueEntries, idMap, getTripCounts } = useOfflineQueue();

  const expensesQuery = useTripExpenses(trip.id);
  const kittyQuery = useTripKittyContributions(trip.id);
  const settlementsQuery = useTripSettlements(trip.id);
  const pendingPartPayments = usePendingPartPayments(userId, trip.id);

  const [copiedUserId, setCopiedUserId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerInfo, setBannerInfo] = useState<string | null>(null);
  const [busySettlementId, setBusySettlementId] = useState<string | null>(null);
  const [retryingPartId, setRetryingPartId] = useState<string | null>(null);
  const [confirmCancelTarget, setConfirmCancelTarget] = useState<SettlementRow | null>(null);
  const [confirmCancelCashTarget, setConfirmCancelCashTarget] = useState<SettlementRow | null>(null);
  const [paymentSheet, setPaymentSheet] = useState<PaymentSheetTarget | null>(null);
  const [tripStateModal, setTripStateModal] = useState<'end' | 'reopen' | null>(null);
  const [isChangingTripState, setIsChangingTripState] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [expandedMemberIds, setExpandedMemberIds] = useState<Record<string, boolean>>({});
  const [calcExpanded, setCalcExpanded] = useState(false);
  const [isAiCardVisible, setIsAiCardVisible] = useState(true);
  const scrollMetricsRef = useRef({ offsetY: 0, viewportHeight: 0, cardY: 0, cardHeight: 0 });

  function updateAiCardVisibility() {
    const { offsetY, viewportHeight, cardY, cardHeight } = scrollMetricsRef.current;
    if (viewportHeight <= 0 || cardHeight <= 0) {
      setIsAiCardVisible(true);
      return;
    }
    const isInView = cardY + cardHeight > offsetY - 24 && cardY < offsetY + viewportHeight + 24;
    setIsAiCardVisible((prev) => (prev === isInView ? prev : isInView));
  }
  const [aiSummary, setAiSummary] = useState<AiSummaryResult | null>(null);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const memberMap = useMemo(() => {
    const map = new Map<string, TripMemberView>();
    for (const m of members) {
      map.set(m.user_id, m);
    }
    return map;
  }, [members]);

  const getDisplayName = useMemo(
    () => (id: string) => {
      if (id === userId) return 'You';
      return memberMap.get(id)?.display_name ?? 'Member';
    },
    [memberMap, userId]
  );

  const getPlainName = useMemo(
    () => (id: string) => memberMap.get(id)?.display_name ?? 'Member',
    [memberMap]
  );

  const serverExpenses = useMemo(() => expensesQuery.data ?? [], [expensesQuery.data]);
  const serverKittyRows = useMemo(() => kittyQuery.data ?? [], [kittyQuery.data]);
  const settlements = useMemo(() => settlementsQuery.data ?? [], [settlementsQuery.data]);

  const expenses = useMemo(
    () => applyExpensesQueueOverlay(serverExpenses, queueEntries, idMap, trip.id, userId),
    [serverExpenses, queueEntries, idMap, trip.id, userId]
  );
  const kittyRows = useMemo(
    () => applyKittyQueueOverlay(serverKittyRows, queueEntries, idMap, trip.id, userId),
    [serverKittyRows, queueEntries, idMap, trip.id, userId]
  );
  const tripQueueCounts = getTripCounts(trip.id);
  const hasUnsyncedFinance = tripQueueCounts.financeUnsynced > 0;

  const financeSummary = useMemo(
    () => computeTripFinanceSummary(expenses, kittyRows, userId),
    [expenses, kittyRows, userId]
  );

  const balancesMap = useMemo(
    () =>
      computeNetBalances({
        memberIds: members.map((m) => m.user_id),
        expenses,
        kittyContributions: kittyRows,
        settlements,
      }),
    [members, expenses, kittyRows, settlements]
  );

  const breakdown = useMemo(
    () =>
      computeBalancesBreakdown({
        memberIds: members.map((m) => m.user_id),
        expenses,
        kittyContributions: kittyRows,
        settlements,
        balancesByUserId: balancesMap,
        currentUserId: userId,
      }),
    [members, expenses, kittyRows, settlements, balancesMap, userId]
  );

  const isEqualAllTrip = trip.split_style === 'equal_all';

  const coveredTransfers = useMemo(() => {
    const raw = simplifyBalances(balancesMap);
    const ordered = orderTransfersForUser(raw, userId);
    return applyPendingSettlementCoverage(ordered, settlements);
  }, [balancesMap, settlements, userId]);

  const myTransfers = useMemo(
    () =>
      userId
        ? coveredTransfers.filter((t) => t.fromUserId === userId || t.toUserId === userId)
        : [],
    [coveredTransfers, userId]
  );

  const otherTransfers = useMemo(
    () =>
      userId
        ? coveredTransfers.filter((t) => t.fromUserId !== userId && t.toUserId !== userId)
        : coveredTransfers,
    [coveredTransfers, userId]
  );

  const pendingSettlements = useMemo(
    () => settlements.filter((s) => s.status === 'pending'),
    [settlements]
  );

  const pastSettlements = useMemo(
    () => settlements.filter((s) => s.status !== 'pending'),
    [settlements]
  );

  const isEnded = Boolean(trip.ended_at);

  const currentBalanceVersion = useMemo(
    () =>
      computeBalanceVersion({
        tripId: trip.id,
        splitStyle: trip.split_style ?? 'per_expense',
        endedAt: trip.ended_at ?? null,
        members: members.map((m) => ({
          user_id: m.user_id,
          display_name: m.display_name,
        })),
        expenses,
        kittyContributions: kittyRows,
        settlements,
      }),
    [trip.id, trip.split_style, trip.ended_at, members, expenses, kittyRows, settlements]
  );

  const isAiSummaryOutdated = Boolean(
    aiSummary && aiSummary.balanceVersion !== currentBalanceVersion
  );

  const activeClosingLine = useMemo(() => {
    if (aiSummary && !isAiSummaryOutdated && aiSummary.overviewText) {
      return {
        text: aiSummary.overviewText,
        source: (aiSummary.source === 'cache' ? 'cache' : 'ai') as 'ai' | 'cache',
      };
    }
    return {
      text: pickFallbackLine(currentBalanceVersion),
      source: 'builtin' as const,
    };
  }, [aiSummary, isAiSummaryOutdated, currentBalanceVersion]);

  const structuredSummary = useMemo(() => {
    if (!aiSummary) return null;
    return buildStructuredTripSummary({
      memberIds: members.map((m) => m.user_id),
      expenses,
      kittyContributions: kittyRows,
      settlements,
      currentUserId: userId,
      getPlainName,
      forShare: false,
      isEnded,
      unsyncedCount: tripQueueCounts.financeUnsynced,
      closingLine: activeClosingLine.text,
      closingSource: activeClosingLine.source,
    });
  }, [
    aiSummary,
    members,
    expenses,
    kittyRows,
    settlements,
    userId,
    getPlainName,
    isEnded,
    tripQueueCounts.financeUnsynced,
    activeClosingLine,
  ]);

  function toggleMemberExpanded(memberId: string) {
    setExpandedMemberIds((prev) => ({
      ...prev,
      [memberId]: !prev[memberId],
    }));
  }
  const isLoadingInitial =
    (expensesQuery.isLoading || kittyQuery.isLoading || settlementsQuery.isLoading) &&
    expenses.length === 0 &&
    kittyRows.length === 0 &&
    settlements.length === 0;
  const isRefetching =
    expensesQuery.isRefetching || kittyQuery.isRefetching || settlementsQuery.isRefetching;
  const loadError = expensesQuery.error ?? kittyQuery.error ?? settlementsQuery.error;
  const hasLoadError =
    (expensesQuery.isError || kittyQuery.isError || settlementsQuery.isError) &&
    expenses.length === 0 &&
    settlements.length === 0;

  function refreshAll() {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: expenseQueryKeys.expenses(trip.id) }),
      queryClient.invalidateQueries({ queryKey: expenseQueryKeys.kitty(trip.id) }),
      queryClient.invalidateQueries({ queryKey: settlementQueryKeys.list(trip.id) }),
      queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripDetail(trip.id) }),
      queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripMembers(trip.id) }),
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

  async function handleConfirmCancelRecordedCash() {
    if (!confirmCancelCashTarget || busySettlementId || isOffline) return;
    const target = confirmCancelCashTarget;
    setConfirmCancelCashTarget(null);
    setBannerError(null);
    setBannerInfo(null);
    setBusySettlementId(target.id);
    try {
      const outcome = await cancelRecordedCashSettlement({
        settlementId: target.id,
        isOffline,
      });
      if (!outcome.ok) {
        setBannerError(outcome.message);
      } else {
        setBannerInfo(
          `Cancelled the ${formatPaise(target.amount_paise)} recorded cash payment from ${getPlainName(target.from_user_id)}.`
        );
      }
      refreshAll();
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setBusySettlementId(null);
    }
  }

  async function handleCopyUpi(targetUserId: string, upiId: string) {
    setBannerError(null);
    try {
      await Clipboard.setStringAsync(upiId);
      setCopiedUserId(targetUserId);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedUserId((prev) => (prev === targetUserId ? null : prev));
      }, 2500);
    } catch {
      setBannerError('Could not copy UPI ID to clipboard. Please copy it manually.');
    }
  }

  async function handleRespond(settlement: SettlementRow, confirm: boolean) {
    if (busySettlementId || isOffline) return;
    setBannerError(null);
    setBannerInfo(null);
    setBusySettlementId(settlement.id);
    try {
      const outcome = await respondToSettlement({
        settlementId: settlement.id,
        confirm,
        isOffline,
      });
      if (!outcome.ok) {
        setBannerError(outcome.message);
      } else {
        setBannerInfo(
          confirm
            ? `Confirmed ${formatPaise(settlement.amount_paise)} from ${getDisplayName(settlement.from_user_id)}.`
            : `Marked ${formatPaise(settlement.amount_paise)} from ${getDisplayName(settlement.from_user_id)} as not received.`
        );
      }
      refreshAll();
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setBusySettlementId(null);
    }
  }

  async function handleConfirmCancel() {
    if (!confirmCancelTarget || busySettlementId || isOffline) return;
    const target = confirmCancelTarget;
    setConfirmCancelTarget(null);
    setBannerError(null);
    setBannerInfo(null);
    setBusySettlementId(target.id);
    try {
      const outcome = await cancelSettlement({
        settlementId: target.id,
        isOffline,
      });
      if (!outcome.ok) {
        setBannerError(outcome.message);
      } else {
        setBannerInfo(`Cancelled your pending payment of ${formatPaise(target.amount_paise)}.`);
      }
      refreshAll();
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setBusySettlementId(null);
    }
  }

  async function handleTripStateConfirm() {
    if (!tripStateModal || isChangingTripState || isOffline) return;
    const action = tripStateModal;
    setTripStateModal(null);
    setBannerError(null);
    setBannerInfo(null);
    setIsChangingTripState(true);
    try {
      const outcome =
        action === 'end'
          ? await endTrip({ tripId: trip.id, isOffline })
          : await reopenTrip({ tripId: trip.id, isOffline });
      if (!outcome.ok) {
        setBannerError(outcome.message);
      } else {
        queryClient.setQueryData(tripQueryKeys.tripDetail(trip.id), outcome.trip);
        setBannerInfo(
          action === 'end'
            ? 'Trip ended. Checklist and expenses are locked; settlements stay open.'
            : 'Trip reopened. Members can edit checklist and expenses again.'
        );
      }
      refreshAll();
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsChangingTripState(false);
    }
  }

  async function handleSummarizeWithAi() {
    if (isSummarizing || isOffline) return;
    setAiError(null);
    setIsSummarizing(true);
    try {
      const result = await requestAiBalanceSummary({
        tripId: trip.id,
        isOffline,
      });
      setAiSummary(result);
    } catch (err) {
      // Fallback cleanly to deterministic code-built lines without losing usability.
      const localLines = buildCodeSummaryLines({
        tripTotalPaise: financeSummary.tripTotalPaise,
        transfers: coveredTransfers,
        pendingSettlements,
        getName: getPlainName,
        isEnded,
        unsyncedCount: tripQueueCounts.financeUnsynced,
      });
      setAiSummary({
        balanceVersion: currentBalanceVersion,
        codeLines: localLines,
        overviewText: null,
        source: 'code',
        provider: null,
        model: null,
        fallbackReason: 'client_error',
        rateLimitReason: null,
      });
      setAiError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSummarizing(false);
    }
  }

  async function handleShareSummary() {
    if (isSharing) return;
    setBannerError(null);
    setIsSharing(true);
    try {
      const shareModel = buildStructuredTripSummary({
        memberIds: members.map((m) => m.user_id),
        expenses,
        kittyContributions: kittyRows,
        settlements,
        currentUserId: userId,
        getPlainName,
        forShare: true,
        isEnded,
        unsyncedCount: tripQueueCounts.financeUnsynced,
        closingLine: activeClosingLine.text,
        closingSource: activeClosingLine.source,
      });
      const message = formatStructuredSummaryForShare(shareModel, {
        tripName: trip.name,
        tripTypeLabel: formatTripType(trip.trip_type),
        dateRangeLabel: formatDateRange(trip.start_date, trip.end_date),
        isEnded,
      });
      await Share.share({ message });
    } catch {
      setBannerError('Could not open the share sheet.');
    } finally {
      setIsSharing(false);
    }
  }

  return (
    <View className="flex-1">
      <ScrollView
        className="flex-1 bg-transparent"
        scrollEventThrottle={120}
        onLayout={(e) => {
          scrollMetricsRef.current.viewportHeight = e.nativeEvent.layout.height;
          updateAiCardVisibility();
        }}
        onScroll={(e) => {
          scrollMetricsRef.current.offsetY = e.nativeEvent.contentOffset.y;
          updateAiCardVisibility();
        }}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: isEnded ? 32 : 112,
          gap: 12,
        }}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={isDark ? '#0F1D20' : undefined}
            onRefresh={() => {
              void Promise.all([
                expensesQuery.refetch(),
                kittyQuery.refetch(),
                settlementsQuery.refetch(),
                queryClient.invalidateQueries({ queryKey: tripQueryKeys.tripDetail(trip.id) }),
              ]);
            }}
          />
        }
      >
        {isEnded ? (
          <StatusBanner
            tone="info"
            title="Trip has ended"
            message="Checklist, expenses, and kitty entries are locked. Members can still confirm and settle payments here."
          />
        ) : null}

        {hasUnsyncedFinance ? (
          <StatusBanner
            tone="owed"
            title="Includes unsynced entries"
            message={`Balances include ${tripQueueCounts.financeUnsynced} offline expense or kitty change${tripQueueCounts.financeUnsynced === 1 ? '' : 's'} saved on this phone. Settle payments after syncing.`}
          />
        ) : null}

        {isOffline ? (
          <StatusBanner
            tone="owed"
            title="You are offline"
            message="Showing cached balances. Reconnect to record or confirm payments."
          />
        ) : null}

        {bannerError ? (
          <StatusBanner tone="destructive" title="Settlement error" message={bannerError} />
        ) : null}

        {bannerInfo ? (
          <StatusBanner tone="primary" title="Updated" message={bannerInfo} />
        ) : null}

        {pendingPartPayments.items.map((item) => (
          <View key={item.id}>
            {renderBalanceCard({
              className: 'border-owed',
              style: isDark ? { borderColor: colors.owed } : undefined,
              children: (
                <CardContent className="gap-2.5">
                  <Text variant="label" className="text-owed">
                    Cash payment not saved yet
                  </Text>
                  <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
                    Expense &ldquo;{item.expenseTitle}&rdquo; is already saved. Retry to record {formatPaise(item.amountPaise)} received from {item.fromUserName} without creating the expense again.
                  </Text>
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
              ),
            })}
          </View>
        ))}

        {hasLoadError ? (
          <StatusBanner
            tone="destructive"
            title="Could not load balances"
            message={normalizeError(loadError, { isOffline }).userMessage}
            actionLabel="Retry"
            onAction={() => {
              void Promise.all([
                expensesQuery.refetch(),
                kittyQuery.refetch(),
                settlementsQuery.refetch(),
              ]);
            }}
            actionLoading={isRefetching}
          />
        ) : null}

        {/* 1. Top: my own action in large text (words + colour, wraps cleanly, no truncation) */}
        {isLoadingInitial ? (
          renderBalanceCard({
            children: (
              <CardContent className="gap-3 py-2">
                <View className="h-6 w-48 rounded bg-muted" />
                <View className="h-9 w-36 rounded bg-muted" />
              </CardContent>
            ),
          })
        ) : myTransfers.length === 0 ? (
          renderBalanceCard({
            children: (
              <CardHeader className="mb-0">
                <Text variant="title" className="text-foreground">
                  You have nothing to pay or receive
                </Text>
                <Text variant="muted">
                  Your balance is ₹0.00.
                  {pendingSettlements.some(
                    (s) => s.from_user_id === userId || s.to_user_id === userId
                  )
                    ? ' You still have a pending payment awaiting confirmation below.'
                    : ''}
                </Text>
              </CardHeader>
            ),
          })
        ) : (
          <View className="gap-3">
            {myTransfers.map((transfer) => {
              const iPay = Boolean(userId) && transfer.fromUserId === userId;
              const receiver = memberMap.get(transfer.toUserId);
              const receiverUpi = receiver?.upi_id?.trim() || null;
              const copied = copiedUserId === transfer.toUserId;
              const fullyCoveredByPending = transfer.remainingToPayPaise === 0;
              const otherName = getPlainName(iPay ? transfer.toUserId : transfer.fromUserId);

              const actionHeadline = iPay
                ? `You pay ${otherName} ${formatPaise(transfer.amountPaise)}`
                : `${otherName} pays you ${formatPaise(transfer.amountPaise)}`;

              return (
                <View key={`${transfer.fromUserId}->${transfer.toUserId}`}>
                  {renderBalanceCard({
                    className: iPay ? 'border-owed' : 'border-primary',
                    children: (
                      <CardContent className="gap-3">
                        <View className={cn('gap-1', !iPay && isDark && 'items-center')}>
                          <Text
                            style={{
                              fontSize: 20,
                              lineHeight: 26,
                              fontVariant: ['tabular-nums'],
                            }}
                            className={cn(
                              'font-bold',
                              !iPay && isDark && 'text-center',
                              iPay ? 'text-owed' : 'text-primary'
                            )}
                          >
                            {actionHeadline}
                          </Text>
                          {transfer.pendingAmountPaise > 0 ? (
                            <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
                              {fullyCoveredByPending
                                ? `${formatPaise(transfer.pendingAmountPaise)} pending confirmation`
                                : `${formatPaise(transfer.pendingAmountPaise)} pending · ${formatPaise(transfer.remainingToPayPaise)} left to pay`}
                            </Text>
                          ) : null}
                        </View>

                        {iPay ? (
                          <View className="gap-2.5 border-t border-border pt-3">
                            {receiverUpi ? (
                              <View className="gap-1.5">
                                <Text variant="muted">UPI ID for {otherName}</Text>
                                <View className="flex-row flex-wrap items-center justify-between gap-2">
                                  <Text variant="label" selectable className="flex-shrink">
                                    {receiverUpi}
                                  </Text>
                                  <Button
                                    label={copied ? 'Copied' : 'Copy UPI ID'}
                                    variant="outline"
                                    accessibilityLabel={
                                      copied
                                        ? `Copied ${otherName}'s UPI ID`
                                        : `Copy ${otherName}'s UPI ID`
                                    }
                                    onPress={() => void handleCopyUpi(transfer.toUserId, receiverUpi)}
                                  />
                                </View>
                                <Text variant="muted">
                                  Pay in your own UPI app, then come back and tap I&apos;ve paid. Copying never marks a payment as paid.
                                </Text>
                              </View>
                            ) : (
                              <Text variant="muted">
                                {otherName} has not added a UPI ID yet. Ask them for their UPI ID or pay cash, then tap I&apos;ve paid.
                              </Text>
                            )}

                            {fullyCoveredByPending ? (
                              <View className="rounded-lg bg-secondary px-3 py-2">
                                <Text variant="label" className="text-secondary-foreground">
                                  Payment sent — awaiting confirmation
                                </Text>
                              </View>
                            ) : (
                              <Button
                                label={
                                  transfer.pendingAmountPaise > 0
                                    ? `I've paid ${formatPaise(transfer.remainingToPayPaise)}`
                                    : "I've paid"
                                }
                                variant="owed"
                                size="lg"
                                disabled={isOffline}
                                onPress={() => setPaymentSheet({ mode: 'pay', transfer })}
                              />
                            )}
                          </View>
                        ) : !fullyCoveredByPending ? (
                          <View
                            className={cn(
                              'border-t pt-3',
                              isDark ? 'items-center border-white/15' : 'border-border'
                            )}
                          >
                            {isDark ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Mark cash received"
                                disabled={isOffline}
                                onPress={() => setPaymentSheet({ mode: 'receive_cash', transfer })}
                                android_ripple={
                                  Platform.OS === 'android'
                                    ? isDark
                                      ? GLASS_RIPPLE
                                      : { color: colors.secondary, borderless: false }
                                    : undefined
                                }
                                style={({ pressed }) => [
                                  innerGlassStyle,
                                  isOffline && { opacity: 0.55 },
                                  pressed && !isOffline && { opacity: 0.85 },
                                ]}
                                className="min-h-12 flex-row items-center gap-2 overflow-hidden rounded-full px-5 py-2.5"
                              >
                                <Text variant="label" className="text-foreground">
                                  Mark cash received
                                </Text>
                                <ArrowRightIcon size={16} color={colors.foreground} />
                              </Pressable>
                            ) : (
                              <Button
                                label="Mark cash received"
                                variant="outline"
                                disabled={isOffline}
                                onPress={() => setPaymentSheet({ mode: 'receive_cash', transfer })}
                              />
                            )}
                          </View>
                        ) : null}
                      </CardContent>
                    ),
                  })}
                </View>
              );
            })}
          </View>
        )}

        {/* Pending confirmations (receiver confirms / payer cancels) */}
        {pendingSettlements.length > 0 ? (
          <View className="gap-2">
            <Text variant="label" className="text-muted-foreground">
              Awaiting confirmation ({pendingSettlements.length})
            </Text>
            {pendingSettlements.map((st) => {
              const iAmReceiver = Boolean(userId) && st.to_user_id === userId;
              const iAmPayer = Boolean(userId) && st.from_user_id === userId;
              const isBusy = busySettlementId === st.id;
              return (
                <View key={st.id}>
                  {renderBalanceCard({
                    className: 'border-owed',
                    children: (
                      <CardContent className="gap-3">
                        <View className="gap-1.5">
                          <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                            <Text variant="heading" className="flex-shrink">
                              {getDisplayName(st.from_user_id)} paid {getDisplayName(st.to_user_id)}
                            </Text>
                            <Text
                              variant="heading"
                              style={{ fontVariant: ['tabular-nums'] }}
                              className="text-owed"
                            >
                              {formatPaise(st.amount_paise)}
                            </Text>
                          </View>
                          <View className="self-start rounded-md bg-owed px-2 py-0.5">
                            <Text variant="mono" className="text-owed-foreground">
                              PENDING
                            </Text>
                          </View>
                          <Text variant="muted">
                            {iAmReceiver
                              ? 'Confirm only after you actually receive this money.'
                              : iAmPayer
                                ? `Waiting for ${getDisplayName(st.to_user_id)} to confirm.`
                                : 'Waiting for receiver confirmation.'}
                          </Text>
                          {st.note ? <Text variant="muted">Note: {st.note}</Text> : null}
                        </View>

                        {iAmReceiver ? (
                          <View className="flex-row flex-wrap gap-2">
                            <Button
                              label="Confirm received"
                              loading={isBusy}
                              disabled={Boolean(busySettlementId) || isOffline}
                              onPress={() => void handleRespond(st, true)}
                              className="flex-1"
                            />
                            <Button
                              label="Not received"
                              variant="destructive"
                              disabled={Boolean(busySettlementId) || isOffline}
                              onPress={() => void handleRespond(st, false)}
                              className="flex-1"
                            />
                          </View>
                        ) : iAmPayer ? (
                          <Button
                            label="Cancel pending payment"
                            variant="outline"
                            loading={isBusy}
                            disabled={Boolean(busySettlementId) || isOffline}
                            onPress={() => setConfirmCancelTarget(st)}
                          />
                        ) : null}
                      </CardContent>
                    ),
                  })}
                </View>
              );
            })}
          </View>
        ) : null}

        {/* 2. Other payments — one row each, full names wrap, amount wraps below if tight */}
        {!isLoadingInitial && otherTransfers.length > 0 ? (
          <View className="gap-2">
            <Text variant="label" className="text-muted-foreground">
              Other payments
            </Text>
            {renderBalanceCard({
              className: 'overflow-hidden p-0',
              style: isDark ? { padding: 0 } : undefined,
              children: otherTransfers.map((transfer, idx) => {
                const fromName = getPlainName(transfer.fromUserId);
                const toName = getPlainName(transfer.toUserId);
                return (
                  <View
                    key={`${transfer.fromUserId}->${transfer.toUserId}`}
                    accessibilityLabel={`${fromName} pays ${toName} ${formatPaise(transfer.amountPaise)}`}
                    className={cn(
                      'gap-1 px-4 py-3',
                      idx < otherTransfers.length - 1 && 'border-b border-border'
                    )}
                  >
                    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <Text variant="label" className="flex-shrink text-foreground">
                        {fromName} pays {toName}
                      </Text>
                      <Text
                        variant="label"
                        style={{ fontVariant: ['tabular-nums'] }}
                        className="text-foreground"
                      >
                        {formatPaise(transfer.amountPaise)}
                      </Text>
                    </View>
                    {transfer.pendingAmountPaise > 0 ? (
                      <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
                        {formatPaise(transfer.pendingAmountPaise)} pending confirmation
                      </Text>
                    ) : null}
                  </View>
                );
              }),
            })}
          </View>
        ) : null}

        {/* 3. Stacked Members list — tap a member to expand Paid & Share (with personal note) */}
        {!isLoadingInitial && breakdown.memberRows.length > 0 ? (
          <View className="gap-2">
            <Text variant="label" className="text-muted-foreground">
              Members
            </Text>
            {renderBalanceCard({
              className: 'overflow-hidden p-0',
              style: isDark ? { padding: 0 } : undefined,
              children: breakdown.memberRows.map((row, idx) => {
                const name = getDisplayName(row.userId);
                const isExpanded = Boolean(expandedMemberIds[row.userId]);
                const statusLabel =
                  row.netBalancePaise > 0
                    ? `Gets back ${formatPaise(row.netBalancePaise)}`
                    : row.netBalancePaise < 0
                      ? `Pays ${formatPaise(-row.netBalancePaise)}`
                      : 'Settled';
                const statusColorClass =
                  row.netBalancePaise > 0
                    ? 'text-primary'
                    : row.netBalancePaise < 0
                      ? 'text-owed'
                      : 'text-muted-foreground';

                return (
                  <View
                    key={row.userId}
                    className={cn(idx < breakdown.memberRows.length - 1 && 'border-b border-border')}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${name}, ${statusLabel}`}
                      accessibilityHint="Double tap to show paid and share details"
                      accessibilityState={{ expanded: isExpanded }}
                      onPress={() => toggleMemberExpanded(row.userId)}
                      android_ripple={
                        Platform.OS === 'android'
                          ? isDark
                            ? GLASS_RIPPLE
                            : { color: colors.secondary, borderless: false }
                          : undefined
                      }
                      style={({ pressed }) => [pressed && { opacity: 0.8 }]}
                      className="min-h-14 flex-row items-center gap-3 px-4 py-3"
                    >
                      {isDark ? (
                        <MemberAvatar
                          name={getPlainName(row.userId)}
                          avatarPath={memberMap.get(row.userId)?.avatar_path}
                          size={42}
                        />
                      ) : null}
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text variant="heading" className="flex-shrink text-foreground">
                          {name}
                        </Text>
                        <Text
                          variant="label"
                          style={{ fontVariant: ['tabular-nums'] }}
                          className={statusColorClass}
                        >
                          {statusLabel}
                        </Text>
                      </View>
                      {isDark ? (
                        <View
                          style={innerGlassStyle}
                          className="shrink-0 flex-row items-center gap-1.5 rounded-full px-3.5 py-2"
                        >
                          <Text variant="label" className="text-foreground">
                            {isExpanded ? 'Hide' : 'Details'}
                          </Text>
                          <ArrowRightIcon size={14} color={colors.foreground} />
                        </View>
                      ) : (
                        <Text variant="muted">{isExpanded ? 'Hide' : 'Details'}</Text>
                      )}
                    </Pressable>

                    {isExpanded ? (
                      <View className="gap-1.5 border-t border-border bg-muted px-4 py-3">
                        <Text
                          variant="muted"
                          style={{ fontVariant: ['tabular-nums'] }}
                          className="text-foreground"
                        >
                          Paid: {formatPaise(row.paidPaise)}
                        </Text>
                        <Text
                          variant="muted"
                          style={{ fontVariant: ['tabular-nums'] }}
                          className="text-foreground"
                        >
                          Share: {formatPaise(row.sharePaise)}
                          {row.personalSharePaise > 0
                            ? ` (includes ${formatPaise(row.personalSharePaise)} personal)`
                            : ''}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                );
              }),
            })}
          </View>
        ) : null}

        {/* 4. Collapsed "How is this calculated?" section with Total spent on its header */}
        {!isLoadingInitial ? (
          renderBalanceCard({
            className: 'overflow-hidden p-0',
            style: isDark ? { padding: 0 } : undefined,
            children: (
              <>
                <Pressable
              accessibilityRole="button"
              accessibilityLabel={`How is this calculated? Total spent ${formatPaise(breakdown.tripTotalPaise)}`}
              accessibilityState={{ expanded: calcExpanded }}
              onPress={() => setCalcExpanded((prev) => !prev)}
              android_ripple={
                Platform.OS === 'android'
                  ? isDark
                    ? GLASS_RIPPLE
                    : { color: colors.secondary, borderless: false }
                  : undefined
              }
              style={({ pressed }) => [pressed && { opacity: 0.8 }]}
              className="min-h-14 flex-row items-center justify-between gap-3 px-4 py-3.5"
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Text variant="heading" className="flex-shrink text-foreground">
                  How is this calculated?
                </Text>
                <Text
                  variant="muted"
                  style={{ fontVariant: ['tabular-nums'] }}
                >
                  Total spent: {formatPaise(breakdown.tripTotalPaise)}
                </Text>
              </View>
              {isDark ? (
                <View
                  style={[
                    innerGlassStyle,
                    {
                      backgroundColor: 'rgba(52, 211, 153, 0.14)',
                      borderColor: 'rgba(52, 211, 153, 0.42)',
                    },
                  ]}
                  className="shrink-0 flex-row items-center gap-1 rounded-full px-3.5 py-1.5"
                >
                  <Text variant="label" className="text-primary">
                    {calcExpanded ? 'Hide' : 'Show'}
                  </Text>
                  <ChevronRightIcon size={14} color={colors.primary} />
                </View>
              ) : (
                <Text variant="label" className="text-primary">
                  {calcExpanded ? 'Hide' : 'Show'}
                </Text>
              )}
            </Pressable>

            {calcExpanded ? (
              <View className="gap-2 border-t border-border bg-muted px-4 py-3">
                <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <Text variant="muted">Total spent</Text>
                  <Text variant="label" style={{ fontVariant: ['tabular-nums'] }}>
                    {formatPaise(breakdown.tripTotalPaise)}
                  </Text>
                </View>
                <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <Text variant="muted">Total shared</Text>
                  <Text variant="label" style={{ fontVariant: ['tabular-nums'] }}>
                    {formatPaise(breakdown.sharedTotalPaise)}
                  </Text>
                </View>
                {breakdown.personalTotalPaise > 0 ? (
                  <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <Text variant="muted">Personal (not split)</Text>
                    <Text variant="label" style={{ fontVariant: ['tabular-nums'] }}>
                      {formatPaise(breakdown.personalTotalPaise)}
                    </Text>
                  </View>
                ) : null}
                <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <Text variant="muted">Members</Text>
                  <Text variant="label" style={{ fontVariant: ['tabular-nums'] }}>
                    {breakdown.memberCount}
                  </Text>
                </View>
                {isEqualAllTrip ? (
                  <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <Text variant="muted">Equal share per person</Text>
                    <Text variant="label" style={{ fontVariant: ['tabular-nums'] }}>
                      {formatPaise(breakdown.equalSharePerMemberPaise)}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}
              </>
            ),
          })
        ) : null}

        {/* Redesigned AI trip summary card */}
        {!isLoadingInitial ? (
          <View
            onLayout={(e) => {
              scrollMetricsRef.current.cardY = e.nativeEvent.layout.y;
              scrollMetricsRef.current.cardHeight = e.nativeEvent.layout.height;
              updateAiCardVisibility();
            }}
          >
            <AiSummaryCard
              summary={structuredSummary}
              isLoading={isSummarizing}
              isOutdated={isAiSummaryOutdated}
              isOffline={isOffline}
              errorMessage={aiError}
              onSummarize={() => void handleSummarizeWithAi()}
              blurTarget={blurTarget}
              isVisible={isAiCardVisible}
            />
          </View>
        ) : null}

        {/* Share summary & admin End/Reopen trip controls */}
        {!isLoadingInitial ? (
          <View className="flex-row flex-wrap gap-2">
            <Button
              label="Share summary"
              variant="outline"
              loading={isSharing}
              onPress={() => void handleShareSummary()}
              className="flex-1"
            />
            {isAdmin ? (
              <Button
                label={isEnded ? 'Reopen trip' : 'End trip'}
                variant={isEnded ? 'outline' : 'secondary'}
                loading={isChangingTripState}
                disabled={isOffline}
                onPress={() => setTripStateModal(isEnded ? 'reopen' : 'end')}
                className="flex-1"
              />
            ) : null}
          </View>
        ) : null}

        {/* Past settlements log */}
        {pastSettlements.length > 0 ? (
          <View className="gap-2">
            <Text variant="label" className="text-muted-foreground">
              Settlement history
            </Text>
            {renderBalanceCard({
              className: 'p-0 overflow-hidden',
              style: isDark ? { padding: 0 } : undefined,
              children: pastSettlements.map((st, idx) => {
                const badge = STATUS_BADGE_MAP[st.status];
                const canCancelRecordedCash =
                  st.status === 'confirmed' &&
                  Boolean(userId) &&
                  st.created_by === userId &&
                  st.to_user_id === userId;
                return (
                  <View
                    key={st.id}
                    className={cn(
                      'gap-1.5 px-4 py-3',
                      idx < pastSettlements.length - 1 && 'border-b border-border'
                    )}
                  >
                    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <Text variant="label" className="flex-shrink">
                        {getDisplayName(st.from_user_id)} paid {getDisplayName(st.to_user_id)}
                      </Text>
                      <Text variant="label" style={{ fontVariant: ['tabular-nums'] }}>
                        {formatPaise(st.amount_paise)}
                      </Text>
                    </View>
                    <View className="flex-row flex-wrap items-center justify-between gap-2">
                      <Text variant="muted" className="flex-shrink">
                        {formatLocalDateFromTimestamp(st.created_at)}
                        {st.note ? ` · ${st.note}` : ''}
                      </Text>
                      <View className={cn('rounded-md px-2 py-0.5', badge.bg)}>
                        <Text variant="mono" className={badge.fg}>
                          {badge.label}
                        </Text>
                      </View>
                    </View>
                    {canCancelRecordedCash ? (
                      <Button
                        label="Cancel recorded payment"
                        variant="outline"
                        loading={busySettlementId === st.id}
                        disabled={Boolean(busySettlementId) || isOffline}
                        onPress={() => setConfirmCancelCashTarget(st)}
                        className="mt-1 self-start"
                      />
                    ) : null}
                  </View>
                );
              }),
            })}
          </View>
        ) : null}
      </ScrollView>

      {paymentSheet ? (
        <RecordSettlementModal
          key={`${paymentSheet.mode}:${paymentSheet.transfer.fromUserId}->${paymentSheet.transfer.toUserId}`}
          tripId={trip.id}
          mode={paymentSheet.mode}
          transfer={paymentSheet.transfer}
          counterpartyName={getPlainName(
            paymentSheet.mode === 'pay'
              ? paymentSheet.transfer.toUserId
              : paymentSheet.transfer.fromUserId
          )}
          receiverUpiId={
            paymentSheet.mode === 'pay'
              ? memberMap.get(paymentSheet.transfer.toUserId)?.upi_id?.trim() || null
              : null
          }
          isOffline={isOffline}
          onClose={() => setPaymentSheet(null)}
          onSaved={(message) => {
            setPaymentSheet(null);
            setBannerError(null);
            setBannerInfo(message);
            refreshAll();
          }}
        />
      ) : null}

      {/* Confirm cancel recorded cash payment modal */}
      <GlassDialog
        visible={Boolean(confirmCancelCashTarget)}
        isBusy={Boolean(busySettlementId)}
        onClose={() => setConfirmCancelCashTarget(null)}
      >
        <Text variant="heading">Cancel recorded payment?</Text>
        <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
          {confirmCancelCashTarget
            ? `This cancels the ${formatPaise(confirmCancelCashTarget.amount_paise)} cash payment recorded from ${getPlainName(confirmCancelCashTarget.from_user_id)} and recalculates balances.`
            : ''}
        </Text>
        <View className="flex-row gap-2.5">
          <Button
            label="Keep payment"
            variant="secondary"
            disabled={Boolean(busySettlementId)}
            onPress={() => setConfirmCancelCashTarget(null)}
            className="flex-1"
          />
          <Button
            label="Cancel payment"
            variant="destructive"
            loading={Boolean(busySettlementId)}
            onPress={() => void handleConfirmCancelRecordedCash()}
            className="flex-1"
          />
        </View>
      </GlassDialog>

      {/* Confirm cancel pending payment modal */}
      <GlassDialog
        visible={Boolean(confirmCancelTarget)}
        isBusy={Boolean(busySettlementId)}
        onClose={() => setConfirmCancelTarget(null)}
      >
        <Text variant="heading">Cancel pending payment?</Text>
        <Text variant="muted">
          {confirmCancelTarget
            ? `This cancels your ${formatPaise(confirmCancelTarget.amount_paise)} payment to ${getPlainName(confirmCancelTarget.to_user_id)}. Only cancel if you did not send the money.`
            : ''}
        </Text>
        <View className="flex-row gap-2.5">
          <Button
            label="Keep pending"
            variant="secondary"
            disabled={Boolean(busySettlementId)}
            onPress={() => setConfirmCancelTarget(null)}
            className="flex-1"
          />
          <Button
            label="Cancel payment"
            variant="destructive"
            loading={Boolean(busySettlementId)}
            onPress={() => void handleConfirmCancel()}
            className="flex-1"
          />
        </View>
      </GlassDialog>

      {/* Confirm End / Reopen trip modal */}
      <GlassDialog
        visible={Boolean(tripStateModal)}
        isBusy={isChangingTripState}
        onClose={() => setTripStateModal(null)}
      >
        <Text variant="heading">
          {tripStateModal === 'end' ? 'End this trip?' : 'Reopen this trip?'}
        </Text>
        <Text variant="muted">
          {tripStateModal === 'end'
            ? 'New or edited checklist items, expenses, and kitty deposits will be blocked. Members can still settle up and confirm payments. You can reopen the trip anytime.\n\nNote: Other members may have offline changes that have not synced yet. Once ended, those changes will be blocked until you reopen the trip.'
            : 'Members will be able to add and edit checklist items, expenses, and kitty deposits again.'}
        </Text>
        {tripStateModal === 'end' && tripQueueCounts.total > 0 ? (
          <StatusBanner
            tone="owed"
            title="Unsynced changes on this phone"
            message={`You have ${tripQueueCounts.total} change${tripQueueCounts.total === 1 ? '' : 's'} waiting to sync for this trip. Sync first before ending so they are saved.`}
          />
        ) : null}
        <View className="flex-row gap-2.5">
          <Button
            label="Cancel"
            variant="secondary"
            disabled={isChangingTripState}
            onPress={() => setTripStateModal(null)}
            className="flex-1"
          />
          <Button
            label={tripStateModal === 'end' ? 'End trip' : 'Reopen trip'}
            variant={tripStateModal === 'end' ? 'owed' : 'default'}
            loading={isChangingTripState}
            onPress={() => void handleTripStateConfirm()}
            className="flex-1"
          />
        </View>
      </GlassDialog>
    </View>
  );
}

interface RecordSettlementModalProps {
  tripId: string;
  mode: 'pay' | 'receive_cash';
  transfer: CoveredTransfer;
  counterpartyName: string;
  receiverUpiId: string | null;
  isOffline: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}

function RecordSettlementModal({
  tripId,
  mode,
  transfer,
  counterpartyName,
  receiverUpiId,
  isOffline,
  onClose,
  onSaved,
}: RecordSettlementModalProps) {
  const clientRequestIdRef = useRef<string>(generateClientRequestId('stl'));
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const initialAmount = paiseToInputString(transfer.remainingToPayPaise);
  const initialNote = mode === 'receive_cash' ? 'Cash' : '';
  const [amountInput, setAmountInput] = useState(initialAmount);
  const [note, setNote] = useState(initialNote);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const isDirty = amountInput !== initialAmount || note !== initialNote;
  useTrackUnsavedChanges('settlement-form', isDirty);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  async function handleCopy() {
    if (!receiverUpiId) return;
    try {
      await Clipboard.setStringAsync(receiverUpiId);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('Could not copy UPI ID to clipboard.');
    }
  }

  async function handleSubmit() {
    if (isSaving) return;
    setError(null);
    const amountPaise = parseRupeesToPaise(amountInput);
    if (amountPaise === null) {
      setError('Enter a valid amount greater than ₹0.00 (up to 2 decimal places).');
      return;
    }

    setIsSaving(true);
    try {
      const outcome =
        mode === 'pay'
          ? await recordSettlementPayment({
              tripId,
              toUserId: transfer.toUserId,
              amountPaise,
              note,
              clientRequestId: clientRequestIdRef.current,
              isOffline,
            })
          : await recordSettlementReceived({
              tripId,
              fromUserId: transfer.fromUserId,
              amountPaise,
              note,
              clientRequestId: clientRequestIdRef.current,
              isOffline,
            });

      if (!outcome.ok) {
        setError(outcome.message);
        return;
      }

      onSaved(
        mode === 'pay'
          ? `Recorded ${formatPaise(amountPaise)} to ${counterpartyName}. Waiting for their confirmation.`
          : `Recorded ${formatPaise(amountPaise)} received from ${counterpartyName}.`
      );
    } catch (err) {
      setError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <GlassSheet
      visible
      isDirty={isDirty}
      isBusy={isSaving}
      onClose={onClose}
      panelClassName="max-h-[90%] gap-4"
    >
      <Text variant="heading">
        {mode === 'pay'
          ? `Mark payment to ${counterpartyName}`
          : `Mark received from ${counterpartyName}`}
      </Text>

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 pb-2"
      >
        <Text variant="muted">
          {mode === 'pay'
            ? 'Pay in your UPI app or with cash first. This stays pending until the receiver confirms.'
            : 'This immediately confirms the payment and updates both balances.'}
        </Text>

        {mode === 'pay' ? (
          <View className="gap-1.5 rounded-xl border border-border bg-background p-3">
            <Text variant="muted">Receiver UPI ID</Text>
            {receiverUpiId ? (
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <Text variant="label" selectable className="flex-shrink">
                  {receiverUpiId}
                </Text>
                <Button
                  label={copied ? 'Copied' : 'Copy UPI ID'}
                  variant="outline"
                  onPress={() => void handleCopy()}
                />
              </View>
            ) : (
              <Text variant="muted">No UPI ID added yet.</Text>
            )}
          </View>
        ) : null}

        <Input
          label="Amount (₹)"
          value={amountInput}
          onChangeText={(v) => {
            setAmountInput(v);
            setError(null);
          }}
          keyboardType="decimal-pad"
          placeholder="0.00"
          accessibilityLabel="Settlement amount in rupees"
          editable={!isSaving}
        />

        <Input
          label="Note (optional)"
          value={note}
          onChangeText={setNote}
          maxLength={120}
          placeholder={mode === 'pay' ? 'e.g. GPay / Cash' : 'e.g. Cash'}
          accessibilityLabel="Optional settlement note"
          editable={!isSaving}
        />

        {error ? (
          <StatusBanner tone="destructive" title="Could not save" message={error} />
        ) : null}
      </ScrollView>

      <View className="flex-row gap-2.5">
        <Button
          label="Cancel"
          variant="secondary"
          disabled={isSaving}
          onPress={onClose}
          className="flex-1"
        />
        <Button
          label={mode === 'pay' ? "I've paid" : 'Confirm received'}
          variant={mode === 'pay' ? 'owed' : 'default'}
          loading={isSaving}
          disabled={isOffline}
          onPress={() => void handleSubmit()}
          className="flex-1"
        />
      </View>
    </GlassSheet>
  );
}
