import { View } from 'react-native';

import { Text } from '@/components/ui/text';
import type { FinanceEntityType, FinanceHistoryRow, Json } from '@/types/database';
import { formatPaise } from './money';
import { useFinanceHistory } from './useExpenses';

function asObj(val: Json | null): Record<string, unknown> | null {
  if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return null;
}

function describeSnapshot(
  entityType: FinanceEntityType,
  raw: Json | null
): string | null {
  const obj = asObj(raw);
  if (!obj) return null;

  const amount =
    typeof obj.amount_paise === 'number' ? formatPaise(obj.amount_paise) : '—';

  if (entityType === 'expense') {
    const title = typeof obj.title === 'string' ? obj.title : 'Expense';
    const payer =
      obj.payment_source === 'kitty'
        ? `Kitty (${String(obj.kitty_holder_name ?? 'holder')})`
        : String(obj.paid_by_name ?? 'Member');
    const date = typeof obj.expense_date === 'string' ? obj.expense_date : '';
    const mode = obj.split_mode === 'custom' ? 'custom split' : 'equal split';
    const splits = Array.isArray(obj.splits) ? obj.splits : [];
    const splitSummary = splits
      .map((s) => {
        const entry = asObj(s as Json);
        if (!entry) return '';
        const name = String(entry.user_name ?? 'Member');
        const share =
          typeof entry.amount_paise === 'number'
            ? formatPaise(entry.amount_paise)
            : '';
        return `${name}: ${share}`;
      })
      .filter(Boolean)
      .join(', ');

    const personalTag = obj.is_personal === true ? ' · Personal (not split)' : '';
    const autoReasonRaw = typeof obj.auto_reason === 'string' ? obj.auto_reason : '';
    const autoTag =
      autoReasonRaw === 'member_joined'
        ? ' · Auto-updated: member joined'
        : autoReasonRaw === 'split_style_changed_to_equal_all'
          ? ' · Auto-updated: switched to Split total equally'
          : autoReasonRaw
            ? ` · Auto-updated (${autoReasonRaw})`
            : '';

    return `${title} · ${amount} · Paid by ${payer} · ${date} · ${mode}${personalTag}${autoTag}${splitSummary ? ` (${splitSummary})` : ''}`;
  }

  if (entityType === 'settlement') {
    const fromName = String(obj.from_user_name ?? 'Member');
    const toName = String(obj.to_user_name ?? 'Member');
    const status = typeof obj.status === 'string' ? obj.status : '';
    const note = typeof obj.note === 'string' && obj.note ? ` · "${obj.note}"` : '';
    return `${amount} from ${fromName} → ${toName}${status ? ` (${status})` : ''}${note}`;
  }

  const contributor = String(obj.contributor_name ?? 'Member');
  const holder = String(obj.holder_name ?? 'Member');
  const date = typeof obj.contribution_date === 'string' ? obj.contribution_date : '';
  const note = typeof obj.note === 'string' && obj.note ? ` · "${obj.note}"` : '';
  return `${amount} from ${contributor} → held by ${holder} · ${date}${note}`;
}

function actionLabel(action: FinanceHistoryRow['action']): string {
  if (action === 'created') return 'Added';
  if (action === 'updated') return 'Edited';
  if (action === 'deleted') return 'Deleted';
  if (action === 'confirmed') return 'Confirmed';
  if (action === 'rejected') return 'Marked not received';
  if (action === 'cancelled') return 'Cancelled';
  return 'Restored';
}

export function FinanceHistoryList({
  entityType,
  entityId,
}: {
  entityType: FinanceEntityType;
  entityId: string;
}) {
  const historyQuery = useFinanceHistory(entityType, entityId);
  const rows = historyQuery.data ?? [];

  return (
    <View className="gap-2 border-t border-border pt-3">
      <Text variant="label">History (cannot be edited)</Text>
      {historyQuery.isLoading ? (
        <Text variant="muted">Loading history...</Text>
      ) : historyQuery.isError ? (
        <Text variant="muted">Could not load history right now.</Text>
      ) : rows.length === 0 ? (
        <Text variant="muted">No history entries yet.</Text>
      ) : (
        rows.map((entry) => {
          const oldDesc = describeSnapshot(entityType, entry.old_value);
          const newDesc = describeSnapshot(entityType, entry.new_value);
          return (
            <View key={entry.id} className="gap-1 border-b border-border pb-2.5">
              <Text className="text-sm leading-5 text-foreground">
                <Text variant="label">{entry.actor_name}</Text> · {actionLabel(entry.action)}
              </Text>
              <Text variant="muted">
                {new Date(entry.created_at).toLocaleString()}
              </Text>
              {oldDesc && entry.action !== 'created' ? (
                <Text variant="muted">Old: {oldDesc}</Text>
              ) : null}
              {newDesc && entry.action !== 'deleted' ? (
                <Text className="text-xs leading-4 text-foreground">New: {newDesc}</Text>
              ) : null}
            </View>
          );
        })
      )}
    </View>
  );
}
