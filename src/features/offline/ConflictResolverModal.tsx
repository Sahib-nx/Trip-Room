import { Modal, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { formatPaise } from '@/features/expenses/money';
import type { TripMemberView } from '@/features/trips/tripsApi';
import type { ChecklistItemRow } from '@/types/database';
import type { ExpenseSnapshot, KittySnapshot } from '../expenses/expensesApi';
import {
  isChecklistCreatePayload,
  isChecklistUpdatePayload,
  isExpenseWritePayload,
  isKittyWritePayload,
} from './offlineSyncEngine';
import type { OfflineQueueEntry } from './types';

function describeLocal(
  entry: OfflineQueueEntry,
  memberName: (id: string | null | undefined) => string
): string {
  if (entry.action === 'delete') return 'Delete this entry';
  if (entry.action === 'restore') return 'Restore this deleted entry';
  if (entry.action === 'claim') return 'Claim this item ("I\'ll bring it")';

  if (entry.entityType === 'checklist_item') {
    if (isChecklistCreatePayload(entry.payload)) {
      return `Add "${entry.payload.name}" ×${entry.payload.quantity}`;
    }
    if (isChecklistUpdatePayload(entry.payload)) {
      const p = entry.payload.patch;
      const parts: string[] = [];
      if (p.name !== undefined) parts.push(`Name: ${p.name}`);
      if (p.quantity !== undefined) parts.push(`Qty: ${p.quantity}`);
      if ('assigned_to' in p) {
        parts.push(`Assigned: ${p.assigned_to ? memberName(p.assigned_to) : 'Unassigned'}`);
      }
      if (p.status !== undefined) parts.push(`Status: ${p.status}`);
      return parts.join('\n') || 'Edit item';
    }
  }

  if (entry.entityType === 'expense' && isExpenseWritePayload(entry.payload)) {
    const p = entry.payload;
    const payer =
      p.paymentSource === 'kitty'
        ? `Kitty (${memberName(p.kittyHolderId)})`
        : memberName(p.paidBy);
    return [
      `${p.title} — ${formatPaise(p.amountPaise)}`,
      `Paid by ${payer} · ${p.expenseDate}`,
      p.isPersonal ? 'Personal (not split)' : `${p.splitMode} split (${p.splits.length} people)`,
    ].join('\n');
  }

  if (entry.entityType === 'kitty_contribution' && isKittyWritePayload(entry.payload)) {
    const p = entry.payload;
    return [
      `${formatPaise(p.amountPaise)}`,
      `${memberName(p.contributorId)} → held by ${memberName(p.holderId)} · ${p.contributionDate}`,
      p.note ? `Note: ${p.note}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  return 'Pending change';
}

function describeServer(
  entry: OfflineQueueEntry,
  memberName: (id: string | null | undefined) => string
): string | null {
  const s = entry.latestServer;
  if (!s) return null;

  if (entry.entityType === 'checklist_item') {
    const item = s as ChecklistItemRow;
    if (item.deleted_at) return `"${item.name}" was deleted on the server.`;
    return [
      `${item.name} ×${item.quantity}`,
      `Assigned: ${item.assigned_to ? memberName(item.assigned_to) : 'Unassigned'}`,
      `Status: ${item.status} (v${item.version})`,
    ].join('\n');
  }

  if (entry.entityType === 'expense') {
    const exp = s as ExpenseSnapshot;
    if (exp.deleted_at) return `"${exp.title}" was deleted on the server.`;
    const payer =
      exp.payment_source === 'kitty'
        ? `Kitty (${exp.kitty_holder_name ?? 'holder'})`
        : exp.paid_by_name ?? 'Member';
    return [
      `${exp.title} — ${formatPaise(exp.amount_paise)}`,
      `Paid by ${payer} · ${exp.expense_date}`,
      exp.is_personal
        ? 'Personal (not split)'
        : `${exp.split_mode} split (${exp.splits.length} people) · v${exp.version}`,
    ].join('\n');
  }

  if (entry.entityType === 'kitty_contribution') {
    const k = s as KittySnapshot;
    if (k.deleted_at) return 'This kitty deposit was deleted on the server.';
    return [
      `${formatPaise(k.amount_paise)}`,
      `${k.contributor_name} → held by ${k.holder_name} · ${k.contribution_date} (v${k.version})`,
      k.note ? `Note: ${k.note}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  return null;
}

export interface ConflictResolverModalProps {
  visible: boolean;
  entries: OfflineQueueEntry[];
  members: TripMemberView[];
  isOffline: boolean;
  onClose: () => void;
  onKeepMine: (entryId: string) => void;
  onUseTheirs: (entryId: string) => void;
  onDiscard: (entryId: string) => void;
  onRetry: (entryId: string) => void;
}

export function ConflictResolverModal({
  visible,
  entries,
  members,
  isOffline,
  onClose,
  onKeepMine,
  onUseTheirs,
  onDiscard,
  onRetry,
}: ConflictResolverModalProps) {
  const insets = useSafeAreaInsets();
  const memberName = (id: string | null | undefined) =>
    id ? members.find((m) => m.user_id === id)?.display_name ?? 'Member' : 'Member';

  const issues = entries.filter((e) => e.status === 'conflict' || e.status === 'failed');

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View className="flex-1 justify-end bg-black/50">
        <View
          accessibilityViewIsModal
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
          className="max-h-[88%] gap-4 rounded-t-2xl border-t border-border bg-card px-5 pt-5"
        >
          <View className="gap-1">
            <Text variant="heading">Entries needing review ({issues.length})</Text>
            <Text variant="muted">
              Nothing was overwritten. Choose which version to keep for each entry below.
            </Text>
          </View>

          <ScrollView contentContainerClassName="gap-3 pb-2">
            {issues.length === 0 ? (
              <Text variant="muted">All conflicts and errors are resolved.</Text>
            ) : (
              issues.map((entry) => {
                const isConflict = entry.status === 'conflict';
                const serverDesc = describeServer(entry, memberName);
                const canKeepMine =
                  isConflict &&
                  entry.action !== 'claim' &&
                  Boolean(entry.latestServer) &&
                  !(entry.latestServer && 'deleted_at' in entry.latestServer && entry.latestServer.deleted_at);

                return (
                  <View
                    key={entry.id}
                    className="gap-3 rounded-xl border border-border bg-background p-4"
                  >
                    <StatusBanner
                      tone={isConflict ? 'owed' : 'destructive'}
                      title={isConflict ? 'Edit conflict' : 'Could not sync'}
                      message={entry.errorMessage ?? 'This offline change needs review.'}
                    />

                    <View className="gap-1 rounded-lg border border-border bg-card p-3">
                      <Text variant="mono" className="text-muted-foreground">
                        YOUR OFFLINE CHANGE
                      </Text>
                      <Text variant="label" className="text-foreground">
                        {describeLocal(entry, memberName)}
                      </Text>
                    </View>

                    {serverDesc ? (
                      <View className="gap-1 rounded-lg border border-border bg-card p-3">
                        <Text variant="mono" className="text-muted-foreground">
                          LATEST ON SERVER
                        </Text>
                        <Text variant="label" className="text-foreground">
                          {serverDesc}
                        </Text>
                      </View>
                    ) : null}

                    <View className="flex-row flex-wrap gap-2">
                      {canKeepMine ? (
                        <Button
                          label="Keep mine"
                          variant="owed"
                          disabled={isOffline}
                          onPress={() => onKeepMine(entry.id)}
                          className="flex-1"
                        />
                      ) : !isConflict && entry.errorCode !== 'TRIP_ENDED' ? (
                        <Button
                          label="Retry"
                          variant="outline"
                          disabled={isOffline}
                          onPress={() => onRetry(entry.id)}
                          className="flex-1"
                        />
                      ) : null}

                      <Button
                        label={isConflict ? 'Use theirs' : 'Discard change'}
                        variant={isConflict ? 'secondary' : 'destructive'}
                        onPress={() => (isConflict ? onUseTheirs(entry.id) : onDiscard(entry.id))}
                        className="flex-1"
                      />
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>

          <Button label="Done" variant="outline" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}
