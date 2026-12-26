import { useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { computeNetBalances, simplifyBalances } from '@/features/balances/balances';
import {
  cancelRecordedCashSettlement,
  recordSettlementReceived,
} from '@/features/balances/settlementsApi';
import { useOfflineQueue } from '@/features/offline/OfflineQueueProvider';
import { isLocalEntityId, makeLocalEntityId } from '@/features/offline/offlineQueueLogic';
import type { TripMemberView } from '@/features/trips/tripsApi';
import { validateTripDate } from '@/features/trips/validation';
import { useTrackUnsavedChanges } from '@/features/updates/UpdateGuardContext';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type {
  ExpensePaymentSource,
  ExpenseSplitMode,
  KittyContributionRow,
  SettlementRow,
  TripSplitStyle,
} from '@/types/database';
import {
  createExpense,
  createKittyContribution,
  deleteExpense,
  deleteKittyContribution,
  generateClientRequestId,
  updateExpense,
  updateKittyContribution,
  type ExpenseSnapshot,
  type ExpenseWithSplits,
  type KittySnapshot,
} from './expensesApi';
import { FinanceHistoryList } from './FinanceHistoryList';
import {
  computeEqualSplits,
  formatPaise,
  paiseToInputString,
  parseRupeesToPaise,
  validateExpenseTitle,
  validatePartPayment,
  type SplitEntry,
} from './money';
import { savePendingPartPayment } from './pendingPartPaymentStorage';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface ExpenseSavedResult {
  partPaymentWarning?: string;
}

export interface ExpenseFormModalProps {
  visible: boolean;
  tripId: string;
  tripSplitStyle: TripSplitStyle;
  userId: string | null;
  members: TripMemberView[];
  allExpenses: ExpenseWithSplits[];
  allKittyContributions: KittyContributionRow[];
  settlements: SettlementRow[];
  holderRemainingPaise: Record<string, number>;
  existingExpense: ExpenseWithSplits | null;
  isOffline: boolean;
  onClose: () => void;
  onSaved: (result?: ExpenseSavedResult) => void;
  onDeleted: (expense: ExpenseSnapshot) => void;
  onLinkedPaymentCancelled: () => void;
}

export function ExpenseFormModal({
  visible,
  tripId,
  tripSplitStyle,
  userId,
  members,
  allExpenses,
  allKittyContributions,
  settlements,
  holderRemainingPaise,
  existingExpense,
  isOffline,
  onClose,
  onSaved,
  onDeleted,
  onLinkedPaymentCancelled,
}: ExpenseFormModalProps) {
  const insets = useSafeAreaInsets();
  const { enqueue } = useOfflineQueue();

  // Stable idempotency key reused across retries of a failed create so the expense
  // is NEVER created twice. The linked cash part payment derives `stl-part-${reqId}`.
  const clientRequestIdRef = useRef<string>(generateClientRequestId('exp'));

  const knownHolderIds = useMemo(
    () => Object.keys(holderRemainingPaise),
    [holderRemainingPaise]
  );

  const isEqualAllTrip = tripSplitStyle === 'equal_all';
  const memberIds = useMemo(() => members.map((m) => m.user_id), [members]);
  const otherMembers = useMemo(
    () => members.filter((m) => m.user_id !== userId),
    [members, userId]
  );

  const defaultPayerId =
    existingExpense?.paid_by ??
    userId ??
    members[0]?.user_id ??
    null;

  const defaultKittyHolderId =
    existingExpense?.kitty_holder_id ??
    (knownHolderIds.length === 1
      ? knownHolderIds[0]
      : knownHolderIds[0] ?? userId ?? members[0]?.user_id ?? null);

  const [expectedVersion, setExpectedVersion] = useState<number>(
    existingExpense?.version ?? 1
  );
  const [title, setTitle] = useState(existingExpense?.title ?? '');
  const [amountInput, setAmountInput] = useState(
    existingExpense ? paiseToInputString(existingExpense.amount_paise) : ''
  );
  const [paymentSource, setPaymentSource] = useState<ExpensePaymentSource>(
    existingExpense?.payment_source ?? 'member'
  );
  const [paidBy, setPaidBy] = useState<string | null>(defaultPayerId);
  const [kittyHolderId, setKittyHolderId] = useState<string | null>(defaultKittyHolderId);
  const [expenseDate, setExpenseDate] = useState(
    existingExpense?.expense_date ?? todayIso()
  );
  const [isPersonal, setIsPersonal] = useState<boolean>(
    existingExpense?.is_personal ?? false
  );

  // Optional "Someone already gave me part" (new expense I paid, online only, not personal)
  const [partEnabled, setPartEnabled] = useState(false);
  const [partMemberId, setPartMemberId] = useState<string | null>(
    otherMembers.length === 1 ? otherMembers[0].user_id : null
  );
  const [partAmountInput, setPartAmountInput] = useState('');
  const [overpaymentConfirmOpen, setOverpaymentConfirmOpen] = useState(false);

  // Linked confirmed cash payment cancel state (editing/deleting an existing expense)
  const [confirmCancelLinked, setConfirmCancelLinked] = useState<SettlementRow | null>(null);
  const [cancellingLinkedId, setCancellingLinkedId] = useState<string | null>(null);
  const [linkedInfo, setLinkedInfo] = useState<string | null>(null);

  const [formError, setFormError] = useState<string | null>(null);
  const [conflictSnapshot, setConflictSnapshot] = useState<ExpenseSnapshot | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const isDirty = Boolean(title.trim() || amountInput.trim() || partAmountInput.trim());
  useTrackUnsavedChanges('expense-form', visible && isDirty);

  const parsedAmount = parseRupeesToPaise(amountInput);
  const parsedPartAmount = parseRupeesToPaise(partAmountInput);

  const isLegacyCustomExpense = Boolean(
    existingExpense && !isEqualAllTrip && existingExpense.split_mode === 'custom'
  );
  const isLegacyEqualExpense = Boolean(
    existingExpense && !isEqualAllTrip && existingExpense.split_mode === 'equal'
  );

  const canOfferPartPayment = Boolean(
    !existingExpense &&
      paymentSource === 'member' &&
      userId &&
      paidBy === userId &&
      !isPersonal &&
      otherMembers.length > 0
  );

  const effectivePartEnabled = canOfferPartPayment && partEnabled && !isOffline;

  // Keep linked confirmed cash settlements visible on edit/delete.
  const linkedConfirmedPayments = useMemo(() => {
    if (!existingExpense) return [];
    return settlements.filter(
      (s) => s.related_expense_id === existingExpense.id && s.status === 'confirmed'
    );
  }, [existingExpense, settlements]);

  // Split calculation strictly preserves legacy 'per_expense' existing expenses.
  const finalSplitsInfo = useMemo<{
    splitMode: ExpenseSplitMode;
    splits: SplitEntry[];
    legacyAmountLockedError: string | null;
  }>(() => {
    if (!parsedAmount) {
      return { splitMode: 'equal', splits: [], legacyAmountLockedError: null };
    }
    if (paymentSource === 'member' && isPersonal) {
      return {
        splitMode: 'equal',
        splits: paidBy ? [{ user_id: paidBy, amount_paise: parsedAmount }] : [],
        legacyAmountLockedError: null,
      };
    }
    if (existingExpense && isLegacyCustomExpense) {
      if (parsedAmount !== existingExpense.amount_paise) {
        return {
          splitMode: 'custom',
          splits: existingExpense.splits.map((s) => ({
            user_id: s.user_id,
            amount_paise: s.amount_paise,
          })),
          legacyAmountLockedError: `This older expense uses a custom split totalling ${formatPaise(existingExpense.amount_paise)}. Keep that amount to preserve its saved shares.`,
        };
      }
      return {
        splitMode: 'custom',
        splits: existingExpense.splits.map((s) => ({
          user_id: s.user_id,
          amount_paise: s.amount_paise,
        })),
        legacyAmountLockedError: null,
      };
    }
    if (existingExpense && isLegacyEqualExpense) {
      // Preserve the exact saved participant list on legacy 'per_expense' trips.
      const savedIds = existingExpense.splits.map((s) => s.user_id);
      return {
        splitMode: 'equal',
        splits: computeEqualSplits(parsedAmount, savedIds.length > 0 ? savedIds : memberIds),
        legacyAmountLockedError: null,
      };
    }
    // All equal_all trips (and new expenses) split equally across all current trip members.
    return {
      splitMode: 'equal',
      splits: computeEqualSplits(parsedAmount, memberIds),
      legacyAmountLockedError: null,
    };
  }, [
    parsedAmount,
    paymentSource,
    isPersonal,
    paidBy,
    existingExpense,
    isLegacyCustomExpense,
    isLegacyEqualExpense,
    memberIds,
  ]);

  // Projected amount the selected member will owe me AFTER this expense (before part payment).
  const projectedMemberOwesMePaise = useMemo(() => {
    if (!effectivePartEnabled || !partMemberId || !userId || !parsedAmount) return 0;
    const projectedExpenses = [
      ...allExpenses,
      {
        amount_paise: parsedAmount,
        payment_source: 'member' as const,
        paid_by: userId,
        kitty_holder_id: null,
        deleted_at: null,
        splits: finalSplitsInfo.splits,
      },
    ];
    const netMap = computeNetBalances({
      memberIds,
      expenses: projectedExpenses,
      kittyContributions: allKittyContributions,
      settlements,
    });
    const transfers = simplifyBalances(netMap);
    const directTransfer = transfers.find(
      (t) => t.fromUserId === partMemberId && t.toUserId === userId
    );
    if (directTransfer) return directTransfer.amountPaise;
    const memberNet = netMap[partMemberId] ?? 0;
    const myNet = netMap[userId] ?? 0;
    if (memberNet < 0 && myNet > 0) {
      return Math.min(-memberNet, myNet);
    }
    return 0;
  }, [
    effectivePartEnabled,
    partMemberId,
    userId,
    parsedAmount,
    allExpenses,
    finalSplitsInfo.splits,
    memberIds,
    allKittyContributions,
    settlements,
  ]);

  const isPartOverpayment = Boolean(
    effectivePartEnabled &&
      partMemberId &&
      parsedPartAmount !== null &&
      parsedAmount !== null &&
      parsedPartAmount <= parsedAmount &&
      parsedPartAmount > projectedMemberOwesMePaise
  );

  // Kitty negative balance warning (adjusting back old amount if editing same holder)
  const projectedHolderBalancePaise = useMemo(() => {
    if (paymentSource !== 'kitty' || !kittyHolderId || !parsedAmount) return null;
    const current = holderRemainingPaise[kittyHolderId] ?? 0;
    const oldSameHolder =
      existingExpense &&
      existingExpense.payment_source === 'kitty' &&
      existingExpense.kitty_holder_id === kittyHolderId
        ? existingExpense.amount_paise
        : 0;
    return current + oldSameHolder - parsedAmount;
  }, [paymentSource, kittyHolderId, parsedAmount, holderRemainingPaise, existingExpense]);

  const memberName = (id: string) =>
    members.find((m) => m.user_id === id)?.display_name ?? 'Member';

  function handlePaymentSourceChange(nextSource: ExpensePaymentSource) {
    setPaymentSource(nextSource);
    if (nextSource === 'kitty') {
      setIsPersonal(false);
      setPartEnabled(false);
    }
  }

  function handlePaidByChange(nextPaidBy: string) {
    setPaidBy(nextPaidBy);
    if (nextPaidBy !== userId) {
      setPartEnabled(false);
    }
  }

  function applyLatestSnapshot(latest: ExpenseSnapshot) {
    setExpectedVersion(latest.version);
    setTitle(latest.title);
    setAmountInput(paiseToInputString(latest.amount_paise));
    setPaymentSource(latest.payment_source);
    setPaidBy(latest.paid_by);
    setKittyHolderId(latest.kitty_holder_id);
    setExpenseDate(latest.expense_date);
    setIsPersonal(Boolean(latest.is_personal));
    setConflictSnapshot(null);
    setFormError(null);
  }

  function validateForm(): string | null {
    const tErr = validateExpenseTitle(title);
    if (tErr) return tErr;
    if (!parsedAmount) {
      return 'Enter a valid amount greater than ₹0.00 (max 2 decimal places).';
    }
    const dErr = validateTripDate(expenseDate, 'Expense date');
    if (dErr) return dErr;
    if (finalSplitsInfo.legacyAmountLockedError) {
      return finalSplitsInfo.legacyAmountLockedError;
    }
    if (finalSplitsInfo.splits.length === 0) {
      return 'Add at least one trip member before saving an expense.';
    }
    if (paymentSource === 'member' && !paidBy) {
      return 'Select who paid for this expense.';
    }
    if (paymentSource === 'kitty' && !kittyHolderId) {
      return 'Select which kitty holder paid for this expense.';
    }
    if (canOfferPartPayment && partEnabled) {
      const partCheck = validatePartPayment({
        enabled: true,
        memberId: partMemberId,
        partAmountPaise: parsedPartAmount,
        expenseAmountPaise: parsedAmount,
        payerUserId: paidBy,
        currentUserId: userId,
        isPersonal,
        paymentSource,
        isOffline,
      });
      if (!partCheck.valid) {
        return partCheck.error;
      }
    }
    return null;
  }

  async function executeSave(skipOverpaymentCheck: boolean) {
    if (isSaving) return;
    setFormError(null);
    setConflictSnapshot(null);

    const validationError = validateForm();
    if (validationError) {
      setFormError(validationError);
      return;
    }
    if (!parsedAmount) return;

    if (!skipOverpaymentCheck && isPartOverpayment) {
      setOverpaymentConfirmOpen(true);
      return;
    }

    const effectivePersonal = paymentSource === 'member' && isPersonal;
    const effectiveMode = finalSplitsInfo.splitMode;
    const finalSplits = finalSplitsInfo.splits;

    setIsSaving(true);
    try {
      const shouldQueue =
        isOffline || Boolean(existingExpense && isLocalEntityId(existingExpense.id));

      if (shouldQueue) {
        const writePayload = {
          title: title.trim(),
          amountPaise: parsedAmount,
          paymentSource,
          paidBy: paymentSource === 'member' ? paidBy : null,
          kittyHolderId: paymentSource === 'kitty' ? kittyHolderId : null,
          expenseDate,
          splitMode: effectiveMode,
          isPersonal: effectivePersonal,
          splits: finalSplits,
        };
        if (existingExpense) {
          await enqueue({
            tripId,
            entityType: 'expense',
            entityId: existingExpense.id,
            action: 'update',
            expectedVersion,
            payload: writePayload,
          });
        } else {
          const reqId = clientRequestIdRef.current;
          await enqueue({
            tripId,
            entityType: 'expense',
            entityId: makeLocalEntityId(reqId),
            action: 'create',
            clientRequestId: reqId,
            payload: writePayload,
          });
          clientRequestIdRef.current = generateClientRequestId('exp');
        }
        onSaved();
        return;
      }

      const expenseReqId = clientRequestIdRef.current;
      const outcome = existingExpense
        ? await updateExpense({
            expenseId: existingExpense.id,
            expectedVersion,
            title,
            amountPaise: parsedAmount,
            paymentSource,
            paidBy,
            kittyHolderId,
            expenseDate,
            splitMode: effectiveMode,
            isPersonal: effectivePersonal,
            splits: finalSplits,
            isOffline,
          })
        : await createExpense({
            tripId,
            title,
            amountPaise: parsedAmount,
            paymentSource,
            paidBy,
            kittyHolderId,
            expenseDate,
            splitMode: effectiveMode,
            isPersonal: effectivePersonal,
            splits: finalSplits,
            clientRequestId: expenseReqId,
            isOffline,
          });

      if (!outcome.ok) {
        if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
          setConflictSnapshot(outcome.latest);
        }
        setFormError(outcome.message);
        return;
      }

      // Expense is saved on the server! Rotate key immediately so a future create never collides.
      if (!existingExpense) {
        clientRequestIdRef.current = generateClientRequestId('exp');
      }

      // Optionally record the linked confirmed cash part payment (new expense I paid, online only).
      if (
        !existingExpense &&
        effectivePartEnabled &&
        partMemberId &&
        parsedPartAmount &&
        userId
      ) {
        const partReqId = `stl-part-${expenseReqId}`;
        const fromName = memberName(partMemberId);
        const noteText = `Part payment for ${outcome.expense.title}`.slice(0, 120);
        try {
          const payOutcome = await recordSettlementReceived({
            tripId,
            fromUserId: partMemberId,
            amountPaise: parsedPartAmount,
            note: noteText,
            clientRequestId: partReqId,
            relatedExpenseId: outcome.expense.id,
            isOffline: false,
          });

          if (!payOutcome.ok) {
            await savePendingPartPayment({
              id: partReqId,
              userId,
              tripId,
              expenseId: outcome.expense.id,
              expenseTitle: outcome.expense.title,
              fromUserId: partMemberId,
              fromUserName: fromName,
              amountPaise: parsedPartAmount,
              clientRequestId: partReqId,
              lastError: payOutcome.message,
            });
            onSaved({
              partPaymentWarning: `Expense saved, but the ${formatPaise(parsedPartAmount)} cash payment from ${fromName} did not save (${payOutcome.message}). Tap Retry payment to save only the payment.`,
            });
            return;
          }
        } catch (payErr) {
          const errMsg = normalizeError(payErr, { isOffline }).userMessage;
          await savePendingPartPayment({
            id: partReqId,
            userId,
            tripId,
            expenseId: outcome.expense.id,
            expenseTitle: outcome.expense.title,
            fromUserId: partMemberId,
            fromUserName: fromName,
            amountPaise: parsedPartAmount,
            clientRequestId: partReqId,
            lastError: errMsg,
          });
          onSaved({
            partPaymentWarning: `Expense saved, but the ${formatPaise(parsedPartAmount)} cash payment from ${fromName} did not save (${errMsg}). Tap Retry payment to save only the payment.`,
          });
          return;
        }
      }

      onSaved();
    } catch (err) {
      // NOTE: clientRequestIdRef is intentionally NOT rotated here so retries reuse it!
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  async function handleCancelLinkedPayment() {
    if (!confirmCancelLinked || cancellingLinkedId || isOffline) return;
    const target = confirmCancelLinked;
    setConfirmCancelLinked(null);
    setFormError(null);
    setLinkedInfo(null);
    setCancellingLinkedId(target.id);
    try {
      const outcome = await cancelRecordedCashSettlement({
        settlementId: target.id,
        isOffline,
      });
      if (!outcome.ok) {
        setFormError(outcome.message);
      } else {
        setLinkedInfo(
          `Cancelled the ${formatPaise(target.amount_paise)} recorded cash payment from ${memberName(target.from_user_id)}.`
        );
        onLinkedPaymentCancelled();
      }
    } catch (err) {
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setCancellingLinkedId(null);
    }
  }

  async function handleDelete() {
    if (!existingExpense || isSaving) return;
    setFormError(null);
    setConflictSnapshot(null);
    setIsSaving(true);
    try {
      if (isOffline || isLocalEntityId(existingExpense.id)) {
        await enqueue({
          tripId,
          entityType: 'expense',
          entityId: existingExpense.id,
          action: 'delete',
          expectedVersion,
          payload: {},
        });
        onDeleted({
          id: existingExpense.id,
          trip_id: tripId,
          title: existingExpense.title,
          amount_paise: existingExpense.amount_paise,
          payment_source: existingExpense.payment_source,
          paid_by: existingExpense.paid_by,
          paid_by_name: null,
          kitty_holder_id: existingExpense.kitty_holder_id,
          kitty_holder_name: null,
          expense_date: existingExpense.expense_date,
          split_mode: existingExpense.split_mode,
          is_personal: existingExpense.is_personal,
          version: existingExpense.version,
          deleted_at: new Date().toISOString(),
          splits: [],
        });
        return;
      }

      const outcome = await deleteExpense({
        expenseId: existingExpense.id,
        expectedVersion,
        isOffline,
      });
      if (outcome.ok) {
        onDeleted(outcome.expense);
      } else if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
        setConflictSnapshot(outcome.latest);
        setFormError(outcome.message);
      } else {
        setFormError(outcome.message);
      }
    } catch (err) {
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={isSaving ? undefined : onClose}
    >
      <KeyboardAvoidingView
        className="flex-1 justify-end bg-black/50"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          accessibilityViewIsModal
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
          className="max-h-[92%] gap-3 rounded-t-2xl border-t border-border bg-card px-5 pt-5"
        >
          <Text variant="heading">
            {existingExpense ? `Edit expense (v${expectedVersion})` : 'Add expense'}
          </Text>

          {formError ? (
            <StatusBanner
              tone="destructive"
              title={conflictSnapshot ? 'Conflict detected' : 'Could not save'}
              message={formError}
              actionLabel={conflictSnapshot ? 'Load latest values' : undefined}
              onAction={conflictSnapshot ? () => applyLatestSnapshot(conflictSnapshot) : undefined}
            />
          ) : null}

          {linkedInfo ? (
            <StatusBanner tone="primary" title="Payment cancelled" message={linkedInfo} />
          ) : null}

          {conflictSnapshot ? (
            <View className="gap-0.5 rounded-lg border border-owed bg-background p-3">
              <Text variant="label" className="text-owed">
                Latest saved version (v{conflictSnapshot.version})
              </Text>
              <Text variant="muted">
                {conflictSnapshot.title} · {formatPaise(conflictSnapshot.amount_paise)} ·{' '}
                {conflictSnapshot.expense_date}
              </Text>
            </View>
          ) : null}

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 pb-3">
            {/* Notice for linked confirmed cash payments when editing/deleting */}
            {linkedConfirmedPayments.length > 0 ? (
              <View className="gap-2.5 rounded-xl border border-owed bg-background p-3.5">
                <Text variant="label" className="text-owed">
                  Recorded cash payment stays
                </Text>
                <Text variant="muted">
                  Editing or deleting this expense does not remove the payment recorded with it. Cancel it below if needed.
                </Text>
                {linkedConfirmedPayments.map((st) => {
                  const canCancel =
                    Boolean(userId) && st.created_by === userId && st.to_user_id === userId;
                  return (
                    <View
                      key={st.id}
                      className="flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-2"
                    >
                      <Text
                        variant="label"
                        className="flex-shrink"
                        style={{ fontVariant: ['tabular-nums'] }}
                      >
                        {memberName(st.from_user_id)} gave {memberName(st.to_user_id)}{' '}
                        {formatPaise(st.amount_paise)}
                      </Text>
                      {canCancel ? (
                        <Button
                          label="Cancel payment"
                          variant="destructive"
                          loading={cancellingLinkedId === st.id}
                          disabled={Boolean(cancellingLinkedId) || isOffline || isSaving}
                          onPress={() => setConfirmCancelLinked(st)}
                        />
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}

            <Input
              label="Title"
              value={title}
              onChangeText={setTitle}
              maxLength={80}
              placeholder="e.g. Camp dinner"
              editable={!isSaving}
            />

            <Input
              label="Amount (₹)"
              value={amountInput}
              onChangeText={(val) => setAmountInput(val.replace(/[^\d.]/g, ''))}
              keyboardType="decimal-pad"
              placeholder="0.00"
              editable={!isSaving}
            />

            <Input
              label="Date"
              value={expenseDate}
              onChangeText={setExpenseDate}
              placeholder="YYYY-MM-DD"
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={10}
              editable={!isSaving}
            />

            {/* Payment source */}
            <View className="gap-2">
              <Text variant="label">Paid from</Text>
              <View className="flex-row gap-2 rounded-lg bg-muted p-1">
                {(
                  [
                    { value: 'member', label: 'A member' },
                    { value: 'kitty', label: 'Shared kitty' },
                  ] as const
                ).map((opt) => {
                  const selected = paymentSource === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() => handlePaymentSourceChange(opt.value)}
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
            </View>

            {paymentSource === 'member' ? (
              <View className="gap-2">
                <Text variant="label">Paid by</Text>
                <View className="flex-row flex-wrap gap-2">
                  {members.map((m) => {
                    const selected = paidBy === m.user_id;
                    return (
                      <Pressable
                        key={m.user_id}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        onPress={() => handlePaidByChange(m.user_id)}
                        className={cn(
                          'min-h-12 items-center justify-center rounded-lg border px-3.5 py-2',
                          selected ? 'border-primary bg-primary' : 'border-input bg-card'
                        )}
                      >
                        <Text
                          variant="label"
                          className={selected ? 'text-primary-foreground' : 'text-foreground'}
                        >
                          {m.user_id === userId ? `${m.display_name} (You)` : m.display_name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : (
              <View className="gap-2">
                <Text variant="label">Kitty held by</Text>
                <View className="flex-row flex-wrap gap-2">
                  {members.map((m) => {
                    const selected = kittyHolderId === m.user_id;
                    const bal = holderRemainingPaise[m.user_id] ?? 0;
                    return (
                      <Pressable
                        key={m.user_id}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        onPress={() => setKittyHolderId(m.user_id)}
                        className={cn(
                          'min-h-12 items-center justify-center rounded-lg border px-3.5 py-2',
                          selected ? 'border-primary bg-primary' : 'border-input bg-card'
                        )}
                      >
                        <Text
                          variant="label"
                          className={selected ? 'text-primary-foreground' : 'text-foreground'}
                        >
                          {m.display_name} ({formatPaise(bal)})
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {projectedHolderBalancePaise !== null && projectedHolderBalancePaise < 0 ? (
                  <StatusBanner
                    tone="owed"
                    title="Exceeds kitty balance"
                    message={`After this expense, ${kittyHolderId ? memberName(kittyHolderId) : 'this holder'}'s kitty balance will be ${formatPaise(projectedHolderBalancePaise)}.`}
                  />
                ) : null}
              </View>
            )}

            {/* Personal, don't split switch (default off; hidden for kitty) */}
            {paymentSource === 'member' ? (
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel="Personal, don't split"
                accessibilityState={{ checked: isPersonal }}
                onPress={() => {
                  const next = !isPersonal;
                  setIsPersonal(next);
                  if (next) setPartEnabled(false);
                }}
                className={cn(
                  'min-h-12 flex-row items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5',
                  isPersonal ? 'border-owed bg-secondary' : 'border-input bg-card'
                )}
              >
                <View className="flex-1 gap-0.5">
                  <Text variant="label">Personal, don&apos;t split</Text>
                  <Text variant="muted">
                    {isPersonal
                      ? 'Assigned 100% to the payer. Excluded from shared balances.'
                      : 'Off — shared equally in Balances.'}
                  </Text>
                </View>
                <View
                  className={cn(
                    'rounded-md px-2.5 py-1',
                    isPersonal ? 'bg-owed' : 'bg-muted'
                  )}
                >
                  <Text
                    variant="mono"
                    className={isPersonal ? 'text-owed-foreground' : 'text-muted-foreground'}
                  >
                    {isPersonal ? 'ON' : 'OFF'}
                  </Text>
                </View>
              </Pressable>
            ) : (
              <Text variant="muted">
                Kitty expenses are shared equally across all members and can&apos;t be marked personal.
              </Text>
            )}

            {/* Concise read-only split summary (no "Split among" or custom inputs) */}
            {!isPersonal && finalSplitsInfo.splits.length > 0 ? (
              <View className="gap-1 rounded-lg bg-muted p-3">
                <Text variant="label" className="text-foreground">
                  {isLegacyCustomExpense
                    ? 'Saved custom split (older trip — kept unchanged)'
                    : isLegacyEqualExpense
                      ? `Split equally among ${finalSplitsInfo.splits.length} saved member${finalSplitsInfo.splits.length === 1 ? '' : 's'}`
                      : `Split equally across all ${finalSplitsInfo.splits.length} member${finalSplitsInfo.splits.length === 1 ? '' : 's'}`}
                </Text>
                {finalSplitsInfo.legacyAmountLockedError ? (
                  <Text variant="muted" className="text-owed">
                    {finalSplitsInfo.legacyAmountLockedError}
                  </Text>
                ) : (
                  <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
                    {isLegacyCustomExpense
                      ? finalSplitsInfo.splits
                          .map((s) => `${memberName(s.user_id)}: ${formatPaise(s.amount_paise)}`)
                          .join(' · ')
                      : `Share per person: ${formatPaise(finalSplitsInfo.splits[0].amount_paise)}${finalSplitsInfo.splits.length > 1 && parsedAmount && parsedAmount % finalSplitsInfo.splits.length !== 0 ? ' (leftover paise +₹0.01 in fixed order)' : ''}`}
                  </Text>
                )}
              </View>
            ) : null}

            {/* Optional "Someone already gave me part" — new expense I paid, online only, not personal */}
            {canOfferPartPayment ? (
              <View className="gap-3 rounded-xl border border-border bg-background p-3.5">
                <Pressable
                  accessibilityRole="switch"
                  accessibilityLabel="Someone already gave me part"
                  accessibilityState={{ checked: effectivePartEnabled, disabled: isOffline }}
                  disabled={isOffline}
                  onPress={() => setPartEnabled((prev) => !prev)}
                  className="min-h-12 flex-row items-center justify-between gap-3"
                >
                  <View className="flex-1 gap-0.5">
                    <Text variant="label" className={isOffline ? 'text-muted-foreground' : 'text-foreground'}>
                      Someone already gave me part
                    </Text>
                    <Text variant="muted">
                      {isOffline
                        ? 'Recording cash received is available when online.'
                        : 'Optional — records a confirmed cash payment received by you. Does not change total spent.'}
                    </Text>
                  </View>
                  <View
                    className={cn(
                      'rounded-md px-2.5 py-1',
                      effectivePartEnabled ? 'bg-primary' : 'bg-muted'
                    )}
                  >
                    <Text
                      variant="mono"
                      className={
                        effectivePartEnabled
                          ? 'text-primary-foreground'
                          : 'text-muted-foreground'
                      }
                    >
                      {effectivePartEnabled ? 'ON' : 'OFF'}
                    </Text>
                  </View>
                </Pressable>

                {effectivePartEnabled ? (
                  <View className="gap-3 border-t border-border pt-3">
                    <View className="gap-2">
                      <Text variant="label">Who gave you cash?</Text>
                      <View className="flex-row flex-wrap gap-2">
                        {otherMembers.map((m) => {
                          const selected = partMemberId === m.user_id;
                          return (
                            <Pressable
                              key={m.user_id}
                              accessibilityRole="radio"
                              accessibilityState={{ selected }}
                              onPress={() => setPartMemberId(m.user_id)}
                              className={cn(
                                'min-h-12 items-center justify-center rounded-lg border px-3.5 py-2',
                                selected ? 'border-primary bg-primary' : 'border-input bg-card'
                              )}
                            >
                              <Text
                                variant="label"
                                className={selected ? 'text-primary-foreground' : 'text-foreground'}
                              >
                                {m.display_name}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>

                    <Input
                      label="Amount they gave you (₹)"
                      value={partAmountInput}
                      onChangeText={(val) => setPartAmountInput(val.replace(/[^\d.]/g, ''))}
                      keyboardType="decimal-pad"
                      placeholder="0.00"
                      editable={!isSaving}
                    />

                    {isPartOverpayment && partMemberId && parsedPartAmount !== null ? (
                      <StatusBanner
                        tone="owed"
                        title="More than they currently owe you"
                        message={`${memberName(partMemberId)} will owe you ${formatPaise(projectedMemberOwesMePaise)} after this expense, so ${formatPaise(parsedPartAmount)} is more than their balance. We will ask you to confirm before saving.`}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : null}

            {existingExpense && !isLocalEntityId(existingExpense.id) ? (
              <FinanceHistoryList entityType="expense" entityId={existingExpense.id} />
            ) : null}
          </ScrollView>

          <View className="gap-2">
            <Button
              label={
                isSaving
                  ? 'Saving...'
                  : isOffline || (existingExpense && isLocalEntityId(existingExpense.id))
                    ? 'Save offline'
                    : existingExpense
                      ? 'Save changes'
                      : 'Save expense'
              }
              size="lg"
              loading={isSaving}
              onPress={() => void executeSave(false)}
            />
            {existingExpense ? (
              <View className="flex-row gap-2">
                <Button
                  label="Delete"
                  variant="destructive"
                  disabled={isSaving}
                  onPress={() => void handleDelete()}
                  className="flex-1"
                />
                <Button
                  label="Cancel"
                  variant="secondary"
                  disabled={isSaving}
                  onPress={onClose}
                  className="flex-1"
                />
              </View>
            ) : (
              <Button
                label="Cancel"
                variant="secondary"
                disabled={isSaving}
                onPress={onClose}
              />
            )}
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* Confirm overpayment modal */}
      <Modal
        visible={overpaymentConfirmOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setOverpaymentConfirmOpen(false)}
      >
        <View className="flex-1 justify-center bg-black/50 px-5">
          <View
            accessibilityViewIsModal
            className="gap-4 rounded-2xl border border-border bg-card p-5"
          >
            <Text variant="heading">Record more than owed?</Text>
            <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
              {partMemberId && parsedPartAmount !== null
                ? `After this expense, ${memberName(partMemberId)} owes you ${formatPaise(projectedMemberOwesMePaise)}. Recording ${formatPaise(parsedPartAmount)} received will mean you owe them ${formatPaise(parsedPartAmount - projectedMemberOwesMePaise)}.`
                : ''}
            </Text>
            <View className="flex-row gap-2.5">
              <Button
                label="Go back"
                variant="secondary"
                onPress={() => setOverpaymentConfirmOpen(false)}
                className="flex-1"
              />
              <Button
                label="Save anyway"
                variant="owed"
                onPress={() => {
                  setOverpaymentConfirmOpen(false);
                  void executeSave(true);
                }}
                className="flex-1"
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Confirm cancelling linked recorded cash payment */}
      <Modal
        visible={Boolean(confirmCancelLinked)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setConfirmCancelLinked(null)}
      >
        <View className="flex-1 justify-center bg-black/50 px-5">
          <View
            accessibilityViewIsModal
            className="gap-4 rounded-2xl border border-border bg-card p-5"
          >
            <Text variant="heading">Cancel recorded payment?</Text>
            <Text variant="muted" style={{ fontVariant: ['tabular-nums'] }}>
              {confirmCancelLinked
                ? `This cancels the ${formatPaise(confirmCancelLinked.amount_paise)} cash payment recorded from ${memberName(confirmCancelLinked.from_user_id)} and recalculates balances.`
                : ''}
            </Text>
            <View className="flex-row gap-2.5">
              <Button
                label="Keep payment"
                variant="secondary"
                onPress={() => setConfirmCancelLinked(null)}
                className="flex-1"
              />
              <Button
                label="Cancel payment"
                variant="destructive"
                onPress={() => void handleCancelLinkedPayment()}
                className="flex-1"
              />
            </View>
          </View>
        </View>
      </Modal>
    </Modal>
  );
}

export interface KittyFormModalProps {
  visible: boolean;
  tripId: string;
  userId: string | null;
  members: TripMemberView[];
  existingContribution: KittyContributionRow | null;
  isOffline: boolean;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: (contribution: KittySnapshot) => void;
}

export function KittyFormModal({
  visible,
  tripId,
  userId,
  members,
  existingContribution,
  isOffline,
  onClose,
  onSaved,
  onDeleted,
}: KittyFormModalProps) {
  const insets = useSafeAreaInsets();
  const { enqueue } = useOfflineQueue();
  const clientRequestIdRef = useRef<string>(generateClientRequestId('kitty'));

  const [expectedVersion, setExpectedVersion] = useState<number>(
    existingContribution?.version ?? 1
  );
  const [contributorId, setContributorId] = useState<string>(
    existingContribution?.contributor_id ?? userId ?? members[0]?.user_id ?? ''
  );
  const [holderId, setHolderId] = useState<string>(
    existingContribution?.holder_id ?? userId ?? members[0]?.user_id ?? ''
  );
  const [amountInput, setAmountInput] = useState(
    existingContribution ? paiseToInputString(existingContribution.amount_paise) : ''
  );
  const [contributionDate, setContributionDate] = useState(
    existingContribution?.contribution_date ?? todayIso()
  );
  const [note, setNote] = useState(existingContribution?.note ?? '');
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictSnapshot, setConflictSnapshot] = useState<KittySnapshot | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useTrackUnsavedChanges('kitty-form', visible && Boolean(amountInput.trim() || note.trim()));

  function applyLatest(latest: KittySnapshot) {
    setExpectedVersion(latest.version);
    setContributorId(latest.contributor_id);
    setHolderId(latest.holder_id);
    setAmountInput(paiseToInputString(latest.amount_paise));
    setContributionDate(latest.contribution_date);
    setNote(latest.note ?? '');
    setConflictSnapshot(null);
    setFormError(null);
  }

  async function handleSave() {
    if (isSaving) return;
    setFormError(null);
    setConflictSnapshot(null);

    const amountPaise = parseRupeesToPaise(amountInput);
    if (!amountPaise) {
      setFormError('Enter a valid amount greater than ₹0.00.');
      return;
    }
    const dErr = validateTripDate(contributionDate, 'Date');
    if (dErr) {
      setFormError(dErr);
      return;
    }
    if (!contributorId || !holderId) {
      setFormError('Select both contributor and who holds the cash.');
      return;
    }

    setIsSaving(true);
    try {
      const shouldQueue =
        isOffline || Boolean(existingContribution && isLocalEntityId(existingContribution.id));

      if (shouldQueue) {
        const writePayload = {
          contributorId,
          holderId,
          amountPaise,
          contributionDate,
          note: note.trim(),
        };
        if (existingContribution) {
          await enqueue({
            tripId,
            entityType: 'kitty_contribution',
            entityId: existingContribution.id,
            action: 'update',
            expectedVersion,
            payload: writePayload,
          });
        } else {
          const reqId = clientRequestIdRef.current;
          await enqueue({
            tripId,
            entityType: 'kitty_contribution',
            entityId: makeLocalEntityId(reqId),
            action: 'create',
            clientRequestId: reqId,
            payload: writePayload,
          });
          clientRequestIdRef.current = generateClientRequestId('kitty');
        }
        onSaved();
        return;
      }

      const outcome = existingContribution
        ? await updateKittyContribution({
            contributionId: existingContribution.id,
            expectedVersion,
            contributorId,
            holderId,
            amountPaise,
            contributionDate,
            note,
            isOffline,
          })
        : await createKittyContribution({
            tripId,
            contributorId,
            holderId,
            amountPaise,
            contributionDate,
            note,
            clientRequestId: clientRequestIdRef.current,
            isOffline,
          });

      if (outcome.ok) {
        clientRequestIdRef.current = generateClientRequestId('kitty');
        onSaved();
      } else if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
        setConflictSnapshot(outcome.latest);
        setFormError(outcome.message);
      } else {
        setFormError(outcome.message);
      }
    } catch (err) {
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDelete() {
    if (!existingContribution || isSaving) return;
    setFormError(null);
    setConflictSnapshot(null);
    setIsSaving(true);
    try {
      if (isOffline || isLocalEntityId(existingContribution.id)) {
        await enqueue({
          tripId,
          entityType: 'kitty_contribution',
          entityId: existingContribution.id,
          action: 'delete',
          expectedVersion,
          payload: {},
        });
        onDeleted({
          id: existingContribution.id,
          trip_id: tripId,
          contributor_id: existingContribution.contributor_id,
          contributor_name: '',
          holder_id: existingContribution.holder_id,
          holder_name: '',
          amount_paise: existingContribution.amount_paise,
          contribution_date: existingContribution.contribution_date,
          note: existingContribution.note,
          version: existingContribution.version,
          deleted_at: new Date().toISOString(),
        });
        return;
      }

      const outcome = await deleteKittyContribution({
        contributionId: existingContribution.id,
        expectedVersion,
        isOffline,
      });
      if (outcome.ok) {
        onDeleted(outcome.contribution);
      } else if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
        setConflictSnapshot(outcome.latest);
        setFormError(outcome.message);
      } else {
        setFormError(outcome.message);
      }
    } catch (err) {
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={isSaving ? undefined : onClose}
    >
      <KeyboardAvoidingView
        className="flex-1 justify-end bg-black/50"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          accessibilityViewIsModal
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
          className="max-h-[90%] gap-3 rounded-t-2xl border-t border-border bg-card px-5 pt-5"
        >
          <Text variant="heading">
            {existingContribution
              ? `Edit kitty deposit (v${expectedVersion})`
              : 'Add kitty contribution'}
          </Text>

          {formError ? (
            <StatusBanner
              tone="destructive"
              title={conflictSnapshot ? 'Conflict detected' : 'Could not save'}
              message={formError}
              actionLabel={conflictSnapshot ? 'Load latest values' : undefined}
              onAction={conflictSnapshot ? () => applyLatest(conflictSnapshot) : undefined}
            />
          ) : null}

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 pb-3">
            <Input
              label="Amount (₹)"
              value={amountInput}
              onChangeText={(val) => setAmountInput(val.replace(/[^\d.]/g, ''))}
              keyboardType="decimal-pad"
              placeholder="0.00"
              editable={!isSaving}
            />

            <View className="gap-2">
              <Text variant="label">Contributed by</Text>
              <View className="flex-row flex-wrap gap-2">
                {members.map((m) => {
                  const selected = contributorId === m.user_id;
                  return (
                    <Pressable
                      key={m.user_id}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() => setContributorId(m.user_id)}
                      className={cn(
                        'min-h-12 items-center justify-center rounded-lg border px-3.5',
                        selected ? 'border-primary bg-primary' : 'border-input bg-card'
                      )}
                    >
                      <Text
                        variant="label"
                        className={selected ? 'text-primary-foreground' : 'text-foreground'}
                      >
                        {m.display_name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View className="gap-2">
              <Text variant="label">Cash held by</Text>
              <View className="flex-row flex-wrap gap-2">
                {members.map((m) => {
                  const selected = holderId === m.user_id;
                  return (
                    <Pressable
                      key={m.user_id}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() => setHolderId(m.user_id)}
                      className={cn(
                        'min-h-12 items-center justify-center rounded-lg border px-3.5',
                        selected ? 'border-primary bg-primary' : 'border-input bg-card'
                      )}
                    >
                      <Text
                        variant="label"
                        className={selected ? 'text-primary-foreground' : 'text-foreground'}
                      >
                        {m.display_name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <Input
              label="Date"
              value={contributionDate}
              onChangeText={setContributionDate}
              placeholder="YYYY-MM-DD"
              maxLength={10}
              editable={!isSaving}
            />

            <Input
              label="Note (optional)"
              value={note}
              onChangeText={setNote}
              maxLength={120}
              placeholder="e.g. Advance pool cash"
              editable={!isSaving}
            />

            {existingContribution && !isLocalEntityId(existingContribution.id) ? (
              <FinanceHistoryList
                entityType="kitty_contribution"
                entityId={existingContribution.id}
              />
            ) : null}
          </ScrollView>

          <View className="gap-2">
            <Button
              label={
                isSaving
                  ? 'Saving...'
                  : isOffline || (existingContribution && isLocalEntityId(existingContribution.id))
                    ? 'Save offline'
                    : existingContribution
                      ? 'Save changes'
                      : 'Save contribution'
              }
              size="lg"
              loading={isSaving}
              onPress={handleSave}
            />
            {existingContribution ? (
              <View className="flex-row gap-2">
                <Button
                  label="Delete"
                  variant="destructive"
                  disabled={isSaving}
                  onPress={() => void handleDelete()}
                  className="flex-1"
                />
                <Button
                  label="Cancel"
                  variant="secondary"
                  disabled={isSaving}
                  onPress={onClose}
                  className="flex-1"
                />
              </View>
            ) : (
              <Button
                label="Cancel"
                variant="secondary"
                disabled={isSaving}
                onPress={onClose}
              />
            )}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
