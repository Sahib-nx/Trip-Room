import { formatPaise, type SplitEntry } from '../expenses/money';

export interface BalanceExpenseInput {
  amount_paise: number;
  payment_source: 'member' | 'kitty';
  paid_by: string | null;
  kitty_holder_id: string | null;
  deleted_at: string | null;
  splits: readonly SplitEntry[];
}

export interface BalanceKittyInput {
  contributor_id: string;
  holder_id: string;
  amount_paise: number;
  deleted_at: string | null;
}

export interface BalanceSettlementInput {
  from_user_id: string;
  to_user_id: string;
  amount_paise: number;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
}

export interface MemberBalance {
  userId: string;
  netBalancePaise: number; // + = gets back, - = owes
}

export interface SuggestedTransfer {
  fromUserId: string;
  toUserId: string;
  amountPaise: number;
}

export interface CoveredTransfer extends SuggestedTransfer {
  pendingAmountPaise: number;
  remainingToPayPaise: number;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pure integer-paise net balance calculation.
 * Strictly matches `public.get_member_net_balance_paise` in Postgres:
 *   + member-paid expenses credited to paid_by
 *   + kitty-paid expenses credited to kitty_holder_id (the holder who fronted the cash)
 *   - each member's expense splits
 *   + kitty contributions credited to contributor_id
 *   - kitty contributions debited from holder_id (cash they hold for the group)
 *   + confirmed settlements credited to from_user_id (payer)
 *   - confirmed settlements debited from to_user_id (receiver)
 *
 * Soft-deleted expenses/kitty entries and non-confirmed settlements are excluded.
 * Sum of all returned balances is always strictly 0.
 */
export function computeNetBalances(input: {
  memberIds?: readonly string[];
  expenses: readonly BalanceExpenseInput[];
  kittyContributions: readonly BalanceKittyInput[];
  settlements: readonly BalanceSettlementInput[];
}): Record<string, number> {
  const balances: Record<string, number> = {};

  const add = (userId: string | null | undefined, deltaPaise: number) => {
    if (!userId) return;
    const prev = balances[userId] ?? 0;
    const next = prev + Math.trunc(deltaPaise);
    balances[userId] = next === 0 ? 0 : next;
  };

  if (input.memberIds) {
    for (const id of input.memberIds) {
      add(id, 0);
    }
  }

  for (const e of input.expenses) {
    if (e.deleted_at !== null) continue;
    if (e.payment_source === 'member') {
      add(e.paid_by, e.amount_paise);
    } else if (e.payment_source === 'kitty') {
      add(e.kitty_holder_id, e.amount_paise);
    }
    for (const sp of e.splits) {
      add(sp.user_id, -sp.amount_paise);
    }
  }

  for (const k of input.kittyContributions) {
    if (k.deleted_at !== null) continue;
    add(k.contributor_id, k.amount_paise);
    add(k.holder_id, -k.amount_paise);
  }

  for (const s of input.settlements) {
    if (s.status !== 'confirmed') continue;
    add(s.from_user_id, s.amount_paise);
    add(s.to_user_id, -s.amount_paise);
  }

  return balances;
}

/**
 * Produces a deterministic short list of payments (at most N - 1) that clears all balances.
 * Greedy largest-debtor to largest-creditor matching with ascending user_id tie-breaker.
 */
export function simplifyBalances(balancesByUserId: Record<string, number>): SuggestedTransfer[] {
  const debtors: { userId: string; remaining: number }[] = [];
  const creditors: { userId: string; remaining: number }[] = [];

  for (const [userId, rawBalance] of Object.entries(balancesByUserId)) {
    const balance = Math.trunc(rawBalance);
    if (balance < 0) {
      debtors.push({ userId, remaining: -balance });
    } else if (balance > 0) {
      creditors.push({ userId, remaining: balance });
    }
  }

  const byAmountDescThenId = (
    a: { userId: string; remaining: number },
    b: { userId: string; remaining: number }
  ) => {
    if (b.remaining !== a.remaining) return b.remaining - a.remaining;
    return compareIds(a.userId, b.userId);
  };

  const transfers: SuggestedTransfer[] = [];

  while (debtors.length > 0 && creditors.length > 0) {
    debtors.sort(byAmountDescThenId);
    creditors.sort(byAmountDescThenId);

    const debtor = debtors[0];
    const creditor = creditors[0];
    const amountPaise = Math.min(debtor.remaining, creditor.remaining);

    if (amountPaise > 0) {
      transfers.push({
        fromUserId: debtor.userId,
        toUserId: creditor.userId,
        amountPaise,
      });
    }

    debtor.remaining -= amountPaise;
    creditor.remaining -= amountPaise;

    if (debtor.remaining === 0) debtors.shift();
    if (creditor.remaining === 0) creditors.shift();
  }

  return transfers;
}

/**
 * Orders transfers so the current user's action items always appear first:
 *   0. "You pay X"
 *   1. "X pays you"
 *   2. Other members' transfers
 */
export function orderTransfersForUser<T extends SuggestedTransfer>(
  transfers: readonly T[],
  userId: string | null
): T[] {
  if (!userId) return [...transfers];
  const rank = (t: SuggestedTransfer) => {
    if (t.fromUserId === userId) return 0;
    if (t.toUserId === userId) return 1;
    return 2;
  };
  return [...transfers].sort((a, b) => rank(a) - rank(b));
}

/**
 * Deducts pending (unconfirmed) payments between each (from -> to) pair so the UI
 * never prompts the payer to pay the same amount twice while confirmation is pending.
 */
export function applyPendingSettlementCoverage(
  transfers: readonly SuggestedTransfer[],
  settlements: readonly BalanceSettlementInput[]
): CoveredTransfer[] {
  const pendingPool = new Map<string, number>();

  for (const s of settlements) {
    if (s.status !== 'pending') continue;
    const key = `${s.from_user_id}->${s.to_user_id}`;
    pendingPool.set(key, (pendingPool.get(key) ?? 0) + s.amount_paise);
  }

  return transfers.map((t) => {
    const key = `${t.fromUserId}->${t.toUserId}`;
    const available = pendingPool.get(key) ?? 0;
    const pendingAmountPaise = Math.min(t.amountPaise, available);
    pendingPool.set(key, available - pendingAmountPaise);
    return {
      ...t,
      pendingAmountPaise,
      remainingToPayPaise: t.amountPaise - pendingAmountPaise,
    };
  });
}

/**
 * Generates a sorted list of MemberBalance items (current user first, then highest owed-to-them,
 * then alphabetical by userId for deterministic rendering).
 */
export function toOrderedMemberBalances(
  balancesByUserId: Record<string, number>,
  userId: string | null
): MemberBalance[] {
  return Object.entries(balancesByUserId)
    .map(([id, netBalancePaise]) => ({ userId: id, netBalancePaise }))
    .sort((a, b) => {
      if (userId) {
        if (a.userId === userId && b.userId !== userId) return -1;
        if (b.userId === userId && a.userId !== userId) return 1;
      }
      if (b.netBalancePaise !== a.netBalancePaise) return b.netBalancePaise - a.netBalancePaise;
      return compareIds(a.userId, b.userId);
    });
}

export interface TripSummaryTextInput {
  tripName: string;
  tripTypeLabel: string;
  dateRangeLabel: string;
  isEnded: boolean;
  tripTotalPaise: number;
  kittyRemainingPaise: number;
  hasKittyActivity: boolean;
  balances: readonly MemberBalance[];
  transfers: readonly CoveredTransfer[];
  pendingSettlements: readonly {
    from_user_id: string;
    to_user_id: string;
    amount_paise: number;
  }[];
  getName: (userId: string) => string;
}

/**
 * Builds a clean plain-text summary suitable for sharing on WhatsApp.
 */
export function buildTripSummaryText(input: TripSummaryTextInput): string {
  const lines: string[] = [];
  lines.push(`${input.tripName} (${input.tripTypeLabel})`);
  lines.push(`${input.dateRangeLabel}${input.isEnded ? ' · Ended' : ''}`);
  lines.push('');
  lines.push(`Total spent: ${formatPaise(input.tripTotalPaise)}`);
  if (input.hasKittyActivity) {
    lines.push(`Kitty remaining: ${formatPaise(input.kittyRemainingPaise)}`);
  }

  lines.push('');
  lines.push('Balances:');
  if (input.balances.length === 0) {
    lines.push('• No members');
  } else {
    for (const b of input.balances) {
      const name = input.getName(b.userId);
      if (b.netBalancePaise > 0) {
        lines.push(`• ${name}: gets ${formatPaise(b.netBalancePaise)}`);
      } else if (b.netBalancePaise < 0) {
        lines.push(`• ${name}: owes ${formatPaise(-b.netBalancePaise)}`);
      } else {
        lines.push(`• ${name}: settled`);
      }
    }
  }

  lines.push('');
  lines.push('Payments to settle:');
  if (input.transfers.length === 0) {
    lines.push('• All settled!');
  } else {
    for (const t of input.transfers) {
      const pendingNote =
        t.pendingAmountPaise > 0
          ? ` (${formatPaise(t.pendingAmountPaise)} pending confirmation)`
          : '';
      lines.push(
        `• ${input.getName(t.fromUserId)} → ${input.getName(t.toUserId)}: ${formatPaise(t.amountPaise)}${pendingNote}`
      );
    }
  }

  if (input.pendingSettlements.length > 0) {
    lines.push('');
    lines.push('Awaiting receiver confirmation:');
    for (const p of input.pendingSettlements) {
      lines.push(
        `• ${input.getName(p.from_user_id)} paid ${input.getName(p.to_user_id)}: ${formatPaise(p.amount_paise)}`
      );
    }
  }

  lines.push('');
  lines.push('Shared via Trip Room');
  return lines.join('\n');
}
