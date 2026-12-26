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
  getDefaultSplitMemberIds,
  getSplitNoticeState,
  paiseToInputString,
  parseRupeesToPaise,
  validateCustomSplits,
  validateExpenseTitle,
  type SplitEntry,
} from './money';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface ExpenseFormModalProps {
  visible: boolean;
  tripId: string;
  tripSplitStyle: TripSplitStyle;
  userId: string | null;
  members: TripMemberView[];
  holderRemainingPaise: Record<string, number>;
  existingExpense: ExpenseWithSplits | null;
  isOffline: boolean;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: (expense: ExpenseSnapshot) => void;
}

export function ExpenseFormModal({
  visible,
  tripId,
  tripSplitStyle,
  userId,
  members,
  holderRemainingPaise,
  existingExpense,
  isOffline,
  onClose,
  onSaved,
  onDeleted,
}: ExpenseFormModalProps) {
  const insets = useSafeAreaInsets();
  const { enqueue } = useOfflineQueue();

  // Stable idempotency key reused across retries of a failed create!
  const clientRequestIdRef = useRef<string>(generateClientRequestId('exp'));

  const knownHolderIds = useMemo(
    () => Object.keys(holderRemainingPaise),
    [holderRemainingPaise]
  );

  const defaultPayerId =
    existingExpense?.paid_by ??
    userId ??
    members[0]?.user_id ??
    null;

  const defaultKittyHolderId =
    existingExpense?.kitty_holder_id ??
    (knownHolderIds.length === 1 ? knownHolderIds[0] : knownHolderIds[0] ?? userId ?? members[0]?.user_id ?? null);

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
  const [splitMode, setSplitMode] = useState<ExpenseSplitMode>(
    existingExpense?.split_mode ?? 'equal'
  );
  const isEqualAllTrip = tripSplitStyle === 'equal_all';
  const [isPersonal, setIsPersonal] = useState<boolean>(
    existingExpense?.is_personal ?? false
  );
  const memberIds = useMemo(() => members.map((m) => m.user_id), [members]);
  const splitTouchedRef = useRef(Boolean(existingExpense));

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (existingExpense) {
      return existingExpense.splits.map((s) => s.user_id);
    }
    if (isEqualAllTrip) {
      return members.map((m) => m.user_id);
    }
    return getDefaultSplitMemberIds({
      paymentSource: 'member',
      adderUserId: userId,
      memberIds: members.map((m) => m.user_id),
    });
  });
  const [customInputs, setCustomInputs] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    if (existingExpense) {
      for (const s of existingExpense.splits) {
        map[s.user_id] = paiseToInputString(s.amount_paise);
      }
    }
    return map;
  });

  const [formError, setFormError] = useState<string | null>(null);
  const [conflictSnapshot, setConflictSnapshot] = useState<ExpenseSnapshot | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const isDirty = Boolean(title.trim() || amountInput.trim());
  useTrackUnsavedChanges('expense-form', visible && isDirty);

  const parsedAmount = parseRupeesToPaise(amountInput);

  const effectiveSplitIds = useMemo(() => {
    if (isPersonal && paymentSource === 'member') {
      return paidBy ? [paidBy] : [];
    }
    if (isEqualAllTrip && splitMode === 'equal') {
      return memberIds;
    }
    return selectedIds;
  }, [isPersonal, paymentSource, paidBy, isEqualAllTrip, splitMode, memberIds, selectedIds]);

  const equalSplits = useMemo(
    () => (parsedAmount ? computeEqualSplits(parsedAmount, effectiveSplitIds) : []),
    [parsedAmount, effectiveSplitIds]
  );

  const customSplitsData = useMemo(() => {
    const entries: SplitEntry[] = [];
    let hasInvalidField = false;
    for (const id of selectedIds) {
      const val = parseRupeesToPaise(customInputs[id] ?? '0', { allowZero: true });
      if (val === null) {
        hasInvalidField = true;
      } else {
        entries.push({ user_id: id, amount_paise: val });
      }
    }
    return { entries, hasInvalidField };
  }, [selectedIds, customInputs]);

  const customValidation = useMemo(() => {
    if (splitMode !== 'custom' || !parsedAmount) return null;
    if (customSplitsData.hasInvalidField) {
      return {
        valid: false,
        sumPaise: 0,
        differencePaise: parsedAmount,
        error: 'Enter valid rupee amounts (max 2 decimal places) for every selected member.',
      };
    }
    return validateCustomSplits(parsedAmount, customSplitsData.entries);
  }, [splitMode, parsedAmount, customSplitsData]);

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

  const splitNotice = useMemo(
    () =>
      getSplitNoticeState({
        selectedIds: effectiveSplitIds,
        adderUserId: userId,
        paymentSource,
        paidBy,
      }),
    [effectiveSplitIds, userId, paymentSource, paidBy]
  );

  const memberName = (id: string) =>
    members.find((m) => m.user_id === id)?.display_name ?? 'Member';

  function handlePaymentSourceChange(nextSource: ExpensePaymentSource) {
    setPaymentSource(nextSource);
    if (nextSource === 'kitty') {
      // Fix #3: Kitty expenses can never be marked personal.
      setIsPersonal(false);
    }
    if (!existingExpense && !splitTouchedRef.current) {
      setSelectedIds(
        getDefaultSplitMemberIds({
          paymentSource: isEqualAllTrip ? 'kitty' : nextSource,
          adderUserId: userId,
          memberIds,
        })
      );
    }
  }

  function toggleMember(id: string) {
    splitTouchedRef.current = true;
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function applyLatestSnapshot(latest: ExpenseSnapshot) {
    setExpectedVersion(latest.version);
    setTitle(latest.title);
    setAmountInput(paiseToInputString(latest.amount_paise));
    setPaymentSource(latest.payment_source);
    setPaidBy(latest.paid_by);
    setKittyHolderId(latest.kitty_holder_id);
    setExpenseDate(latest.expense_date);
    setSplitMode(latest.split_mode);
    setIsPersonal(Boolean(latest.is_personal));
    setSelectedIds(latest.splits.map((s) => s.user_id));
    splitTouchedRef.current = true;
    const map: Record<string, string> = {};
    for (const s of latest.splits) {
      map[s.user_id] = paiseToInputString(s.amount_paise);
    }
    setCustomInputs(map);
    setConflictSnapshot(null);
    setFormError(null);
  }

  async function handleSave() {
    if (isSaving) return;
    setFormError(null);
    setConflictSnapshot(null);

    const tErr = validateExpenseTitle(title);
    if (tErr) {
      setFormError(tErr);
      return;
    }
    if (!parsedAmount) {
      setFormError('Enter a valid amount greater than ₹0.00 (max 2 decimal places).');
      return;
    }
    const dErr = validateTripDate(expenseDate, 'Expense date');
    if (dErr) {
      setFormError(dErr);
      return;
    }
    if (effectiveSplitIds.length === 0) {
      setFormError('Select at least one member to split this expense.');
      return;
    }
    if (paymentSource === 'member' && !paidBy) {
      setFormError('Select who paid for this expense.');
      return;
    }
    if (paymentSource === 'kitty' && !kittyHolderId) {
      setFormError('Select which kitty holder paid for this expense.');
      return;
    }

    const effectivePersonal = paymentSource === 'member' && isPersonal;
    const effectiveMode: ExpenseSplitMode = effectivePersonal ? 'equal' : splitMode;

    let finalSplits: SplitEntry[];
    if (effectivePersonal) {
      finalSplits = [{ user_id: paidBy!, amount_paise: parsedAmount }];
    } else if (effectiveMode === 'equal') {
      finalSplits = equalSplits;
    } else {
      if (!customValidation?.valid) {
        setFormError(customValidation?.error ?? 'Fix custom split amounts.');
        return;
      }
      finalSplits = customSplitsData.entries;
    }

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
            clientRequestId: clientRequestIdRef.current,
            isOffline,
          });

      if (outcome.ok) {
        clientRequestIdRef.current = generateClientRequestId('exp');
        onSaved();
      } else if (outcome.errorCode === 'VERSION_CONFLICT' && 'latest' in outcome) {
        setConflictSnapshot(outcome.latest);
        setFormError(outcome.message);
      } else {
        setFormError(outcome.message);
      }
    } catch (err) {
      // NOTE: clientRequestIdRef is intentionally NOT rotated here so retries reuse it!
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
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
                        onPress={() => setPaidBy(m.user_id)}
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

                {splitNotice.differentPayer && paidBy ? (
                  <StatusBanner
                    tone="owed"
                    title={
                      splitNotice.createsDebt
                        ? 'This will create a debt'
                        : 'Different payer selected'
                    }
                    message={
                      splitNotice.createsDebt
                        ? `You are adding an expense paid by ${memberName(paidBy)}. Other selected members will owe ${memberName(paidBy)}.`
                        : `${memberName(paidBy)} is set as payer instead of you. Splitting with others (including you) will create a debt to ${memberName(paidBy)}.`
                    }
                  />
                ) : null}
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

            {/* Personal switch on equal_all trips (disabled/hidden for kitty) */}
            {paymentSource === 'member' && (isEqualAllTrip || isPersonal) ? (
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel="Personal, don't split"
                accessibilityState={{ checked: isPersonal }}
                onPress={() => {
                  const next = !isPersonal;
                  setIsPersonal(next);
                  if (next) setSplitMode('equal');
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
                      : 'Off — split equally across all trip members.'}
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
            ) : paymentSource === 'kitty' && isEqualAllTrip ? (
              <Text variant="muted">
                Kitty expenses are shared across all members and can&apos;t be marked personal.
              </Text>
            ) : null}

            {/* Split mode (hidden for personal expenses; hidden on equal_all unless editing custom) */}
            {!isPersonal && (!isEqualAllTrip || splitMode === 'custom') ? (
              <View className="gap-2">
                <Text variant="label">Split mode</Text>
                <View className="flex-row gap-2 rounded-lg bg-muted p-1">
                  {(
                    [
                      { value: 'equal', label: 'Equal' },
                      { value: 'custom', label: 'Custom amounts' },
                    ] as const
                  ).map((opt) => {
                    const selected = splitMode === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        onPress={() => setSplitMode(opt.value)}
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
            ) : null}

            {/* Selected members & split preview */}
            <View className="gap-2">
              <Text variant="label">
                {isPersonal
                  ? 'Personal expense (not split)'
                  : isEqualAllTrip && splitMode === 'equal'
                    ? `Shared equally among all ${members.length} members`
                    : `Split among (${selectedIds.length})`}
              </Text>

              {!isPersonal && (!isEqualAllTrip || splitMode === 'custom') ? (
                <View className="flex-row flex-wrap gap-2">
                  {members.map((m) => {
                    const selected = selectedIds.includes(m.user_id);
                    return (
                      <Pressable
                        key={m.user_id}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: selected }}
                        onPress={() => toggleMember(m.user_id)}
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
              ) : null}

              {!isPersonal && splitNotice.soloKind === 'only_you' ? (
                <Text variant="muted" className="text-owed">
                  Only you, not shared. Tap other members above to split.
                </Text>
              ) : !isPersonal && splitNotice.soloKind === 'only_other' && splitNotice.soloMemberId ? (
                <Text variant="muted" className="text-owed">
                  Only {memberName(splitNotice.soloMemberId)}, not shared. Tap other members above to split.
                </Text>
              ) : null}

              {(isPersonal || splitMode === 'equal') && equalSplits.length > 0 ? (
                <View className="gap-1 rounded-lg bg-muted p-3">
                  {equalSplits.length > 1 ? (
                    <Text variant="muted">
                      Leftover paise are assigned +₹0.01 in fixed member order.
                    </Text>
                  ) : null}
                  {equalSplits.map((s) => (
                    <View key={s.user_id} className="flex-row justify-between">
                      <Text variant="label">{memberName(s.user_id)}</Text>
                      <Text
                        variant="label"
                        style={{ fontVariant: ['tabular-nums'] }}
                      >
                        {formatPaise(s.amount_paise)}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {splitMode === 'custom' && selectedIds.length > 0 ? (
                <View className="gap-2 rounded-lg bg-muted p-3">
                  {selectedIds.map((id) => (
                    <Input
                      key={id}
                      label={`${memberName(id)} (₹)`}
                      value={customInputs[id] ?? ''}
                      onChangeText={(val) =>
                        setCustomInputs((prev) => ({
                          ...prev,
                          [id]: val.replace(/[^\d.]/g, ''),
                        }))
                      }
                      keyboardType="decimal-pad"
                      placeholder="0.00"
                      editable={!isSaving}
                    />
                  ))}
                  {customValidation ? (
                    <Text
                      className={cn(
                        'text-sm font-semibold',
                        customValidation.valid ? 'text-primary' : 'text-owed'
                      )}
                      style={{ fontVariant: ['tabular-nums'] }}
                    >
                      {customValidation.valid
                        ? 'Balanced: ₹0.00 left'
                        : customValidation.error}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>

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
              onPress={handleSave}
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
