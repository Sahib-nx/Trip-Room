import { formatPaise } from '../expenses/money';
import {
  applyPendingSettlementCoverage,
  computeNetBalances,
  orderTransfersForUser,
  simplifyBalances,
  type BalanceExpenseInput,
  type BalanceKittyInput,
  type BalanceSettlementInput,
} from './balances';

export interface SummarySettlementRow extends BalanceSettlementInput {
  related_expense_id?: string | null;
}

export interface SummaryActionLine {
  kind: 'pay' | 'waiting';
  text: string;
  fromUserId: string;
  toUserId: string;
  amountPaise: number;
}

export interface SummaryHowWeGotThisRow {
  label: string;
  value: string;
}

export interface SummaryMemberLineItem {
  label: string;
  signedAmountPaise: number;
  formattedAmount: string;
  note?: string;
}

export interface SummaryMemberCard {
  userId: string;
  displayName: string;
  isCurrentUser: boolean;
  defaultExpanded: boolean;
  lineItems: SummaryMemberLineItem[];
  resultPaise: number;
  resultKind: 'gets_back' | 'needs_to_pay' | 'settled';
  resultHeadline: string;
  /** Exact sum of transfers involving this member (incoming for gets_back, outgoing for needs_to_pay). */
  transferSumPaise: number;
}

export interface StructuredTripSummary {
  whatToDoNow: SummaryActionLine[];
  howWeGotThis: {
    tripTotalPaise: number;
    personalTotalPaise: number;
    sharedTotalPaise: number;
    memberCount: number;
    baseSharePaise: number;
    remainderPaise: number;
    rows: SummaryHowWeGotThisRow[];
  };
  memberCards: SummaryMemberCard[];
  combinedTransfersNote: string | null;
  statusNotes: string[];
  closingLine: string;
  closingSource: 'ai' | 'cache' | 'builtin';
}

function fmt(paise: number): string {
  return formatPaise(paise, { trimZeroPaise: true });
}

function fmtSigned(paise: number): string {
  if (paise > 0) return `+${fmt(paise)}`;
  if (paise < 0) return `-${fmt(-paise)}`;
  return fmt(0);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pure builder for BOTH the redesigned AI summary UI cards and the Share text.
 * Uses the exact same transfer math as the Balances tab (`computeNetBalances` ->
 * `simplifyBalances` -> `orderTransfersForUser` -> `applyPendingSettlementCoverage`).
 *
 * Uses easy English only — NEVER emits banned words:
 * "settlement", "contributed", "holder", "confirmed", "net".
 */
export function buildStructuredTripSummary(input: {
  memberIds: readonly string[];
  expenses: readonly BalanceExpenseInput[];
  kittyContributions: readonly BalanceKittyInput[];
  settlements: readonly SummarySettlementRow[];
  currentUserId: string | null;
  getPlainName: (userId: string) => string;
  forShare?: boolean;
  isEnded?: boolean;
  unsyncedCount?: number;
  closingLine: string;
  closingSource: 'ai' | 'cache' | 'builtin';
}): StructuredTripSummary {
  const forShare = Boolean(input.forShare);
  const viewerId = forShare ? null : input.currentUserId;

  const nameOf = (userId: string): string => {
    if (!forShare && viewerId && userId === viewerId) return 'You';
    return input.getPlainName(userId);
  };
  const objNameOf = (userId: string): string => {
    if (!forShare && viewerId && userId === viewerId) return 'you';
    return input.getPlainName(userId);
  };
  const realNameOf = (userId: string): string => input.getPlainName(userId);

  const balancesMap = computeNetBalances({
    memberIds: input.memberIds,
    expenses: input.expenses,
    kittyContributions: input.kittyContributions,
    settlements: input.settlements,
  });

  const rawTransfers = simplifyBalances(balancesMap);
  const orderedTransfers = orderTransfersForUser(rawTransfers, input.currentUserId);
  const coveredTransfers = applyPendingSettlementCoverage(orderedTransfers, input.settlements);

  const pendingRows = input.settlements.filter((s) => s.status === 'pending');

  // 1. "What to do now" — exact same transfers as Balances tab.
  // Never ask anyone to pay an amount that is already waiting for confirmation!
  const whatToDoNow: SummaryActionLine[] = [];
  const matchedPendingKeys = new Set<string>();

  for (const t of coveredTransfers) {
    const key = `${t.fromUserId}->${t.toUserId}`;
    if (t.remainingToPayPaise > 0) {
      const fromText = nameOf(t.fromUserId);
      const giveVerb = fromText === 'You' ? 'give' : 'gives';
      whatToDoNow.push({
        kind: 'pay',
        text: `${fromText} ${giveVerb} ${fmt(t.remainingToPayPaise)} to ${objNameOf(t.toUserId)}`,
        fromUserId: t.fromUserId,
        toUserId: t.toUserId,
        amountPaise: t.remainingToPayPaise,
      });
    }
    if (t.pendingAmountPaise > 0) {
      matchedPendingKeys.add(key);
      const fromText = nameOf(t.fromUserId);
      const receiverReal = realNameOf(t.toUserId);
      whatToDoNow.push({
        kind: 'waiting',
        text: `${fromText} already sent ${fmt(t.pendingAmountPaise)} to ${objNameOf(t.toUserId)}. Waiting for ${receiverReal} to confirm`,
        fromUserId: t.fromUserId,
        toUserId: t.toUserId,
        amountPaise: t.pendingAmountPaise,
      });
    }
  }

  // Standalone waiting payments (e.g., balances changed after payment was sent)
  const standalonePendingByPair = new Map<string, { from: string; to: string; amt: number }>();
  for (const p of pendingRows) {
    const key = `${p.from_user_id}->${p.to_user_id}`;
    if (matchedPendingKeys.has(key)) continue;
    const prev = standalonePendingByPair.get(key);
    standalonePendingByPair.set(key, {
      from: p.from_user_id,
      to: p.to_user_id,
      amt: (prev?.amt ?? 0) + p.amount_paise,
    });
  }
  for (const item of standalonePendingByPair.values()) {
    const receiverReal = realNameOf(item.to);
    whatToDoNow.push({
      kind: 'waiting',
      text: `${nameOf(item.from)} already sent ${fmt(item.amt)} to ${objNameOf(item.to)}. Waiting for ${receiverReal} to confirm`,
      fromUserId: item.from,
      toUserId: item.to,
      amountPaise: item.amt,
    });
  }

  // 2. "How we got this"
  let tripTotalPaise = 0;
  let personalTotalPaise = 0;
  const activeMemberIds = new Set<string>(input.memberIds);
  for (const id of Object.keys(balancesMap)) activeMemberIds.add(id);

  // Per-member exact integer-paise accumulators
  const paidMember: Record<string, number> = {};
  const kittyPutIn: Record<string, number> = {};
  const kittySpentAsKeeper: Record<string, number> = {};
  const kittyKeeping: Record<string, number> = {};
  const totalShare: Record<string, number> = {};
  const personalShare: Record<string, number> = {};
  const partCashGiven: Record<string, number> = {};
  const partCashReceived: Record<string, number> = {};
  const otherSent: Record<string, number> = {};
  const otherReceived: Record<string, number> = {};

  const bump = (map: Record<string, number>, id: string | null | undefined, amt: number) => {
    if (!id || amt === 0) return;
    map[id] = (map[id] ?? 0) + Math.trunc(amt);
  };

  for (const e of input.expenses) {
    if (e.deleted_at !== null) continue;
    tripTotalPaise += e.amount_paise;
    const isPersonalExp = Boolean(e.is_personal);
    if (isPersonalExp) {
      personalTotalPaise += e.amount_paise;
    }

    if (e.payment_source === 'member') {
      bump(paidMember, e.paid_by, e.amount_paise);
    } else if (e.payment_source === 'kitty') {
      bump(kittySpentAsKeeper, e.kitty_holder_id, e.amount_paise);
    }

    for (const sp of e.splits) {
      bump(totalShare, sp.user_id, sp.amount_paise);
      if (isPersonalExp) {
        bump(personalShare, sp.user_id, sp.amount_paise);
      }
    }
  }

  for (const k of input.kittyContributions) {
    if (k.deleted_at !== null) continue;
    bump(kittyPutIn, k.contributor_id, k.amount_paise);
    bump(kittyKeeping, k.holder_id, k.amount_paise);
  }

  for (const s of input.settlements) {
    if (s.status !== 'confirmed') continue;
    if (s.related_expense_id) {
      bump(partCashGiven, s.from_user_id, s.amount_paise);
      bump(partCashReceived, s.to_user_id, s.amount_paise);
    } else {
      bump(otherSent, s.from_user_id, s.amount_paise);
      bump(otherReceived, s.to_user_id, s.amount_paise);
    }
  }

  const sharedTotalPaise = tripTotalPaise - personalTotalPaise;
  const memberCount = input.memberIds.length > 0 ? input.memberIds.length : activeMemberIds.size;
  const baseSharePaise = memberCount > 0 ? Math.floor(sharedTotalPaise / memberCount) : 0;
  const remainderPaise = memberCount > 0 ? sharedTotalPaise % memberCount : 0;

  const shareEachValue =
    remainderPaise > 0
      ? `${fmt(baseSharePaise)} (${fmt(1)} extra for ${remainderPaise} ${remainderPaise === 1 ? 'person' : 'people'})`
      : fmt(baseSharePaise);

  const howWeGotThisRows: SummaryHowWeGotThisRow[] = [
    { label: 'Trip total', value: fmt(tripTotalPaise) },
    { label: 'Personal spending (left out)', value: fmt(personalTotalPaise) },
    { label: 'Amount shared', value: fmt(sharedTotalPaise) },
    { label: 'Number of members', value: String(memberCount) },
    { label: 'Share each', value: shareEachValue },
  ];

  // 3. Member cards: My card first ("You" on screen), others alphabetical;
  // collapse others when > 4 members while keeping name, result & who pays visible.
  const orderedIds = [...activeMemberIds].sort((a, b) => {
    if (input.currentUserId && a === input.currentUserId) return -1;
    if (input.currentUserId && b === input.currentUserId) return 1;
    return compareStrings(realNameOf(a).toLowerCase(), realNameOf(b).toLowerCase()) || compareStrings(a, b);
  });

  const collapseOthers = orderedIds.length > 4;

  const memberCards: SummaryMemberCard[] = orderedIds.map((userId) => {
    const isMeOnScreen = Boolean(!forShare && viewerId && userId === viewerId);
    const displayName = isMeOnScreen ? 'You' : realNameOf(userId);
    const isCurrentUser = Boolean(input.currentUserId && userId === input.currentUserId);
    const lineItems: SummaryMemberLineItem[] = [];

    const paidAmt = paidMember[userId] ?? 0;
    if (paidAmt > 0) {
      lineItems.push({
        label: 'Paid',
        signedAmountPaise: paidAmt,
        formattedAmount: fmtSigned(paidAmt),
      });
    }

    const putInAmt = kittyPutIn[userId] ?? 0;
    if (putInAmt > 0) {
      lineItems.push({
        label: isMeOnScreen
          ? 'You put into the shared pot'
          : `${displayName} put into the shared pot`,
        signedAmountPaise: putInAmt,
        formattedAmount: fmtSigned(putInAmt),
      });
    }

    const spentPotAmt = kittySpentAsKeeper[userId] ?? 0;
    if (spentPotAmt > 0) {
      lineItems.push({
        label: 'Spent from the shared pot',
        signedAmountPaise: spentPotAmt,
        formattedAmount: fmtSigned(spentPotAmt),
      });
    }

    const keepingAmt = kittyKeeping[userId] ?? 0;
    if (keepingAmt > 0) {
      lineItems.push({
        label: isMeOnScreen
          ? 'You are keeping for the group'
          : `${displayName} is keeping for the group`,
        signedAmountPaise: -keepingAmt,
        formattedAmount: fmtSigned(-keepingAmt),
      });
    }

    const shareAmt = totalShare[userId] ?? 0;
    const persAmt = personalShare[userId] ?? 0;
    if (shareAmt > 0) {
      const sharedOnly = shareAmt - persAmt;
      const roundingExtra =
        sharedOnly > baseSharePaise ? sharedOnly - baseSharePaise : 0;
      const noteParts: string[] = [];
      if (persAmt > 0) noteParts.push(`includes ${fmt(persAmt)} personal`);
      if (roundingExtra > 0) noteParts.push(`includes ${fmt(roundingExtra)} rounding`);
      lineItems.push({
        label: 'Share',
        signedAmountPaise: -shareAmt,
        formattedAmount: fmtSigned(-shareAmt),
        note: noteParts.length > 0 ? noteParts.join(', ') : undefined,
      });
    }

    const cashGaveAmt = partCashGiven[userId] ?? 0;
    if (cashGaveAmt > 0) {
      lineItems.push({
        label: 'Cash given',
        signedAmountPaise: cashGaveAmt,
        formattedAmount: fmtSigned(cashGaveAmt),
      });
    }

    const cashGotAmt = partCashReceived[userId] ?? 0;
    if (cashGotAmt > 0) {
      lineItems.push({
        label: 'Cash received',
        signedAmountPaise: -cashGotAmt,
        formattedAmount: fmtSigned(-cashGotAmt),
      });
    }

    const sentAmt = otherSent[userId] ?? 0;
    if (sentAmt > 0) {
      lineItems.push({
        label: 'Payments already sent',
        signedAmountPaise: sentAmt,
        formattedAmount: fmtSigned(sentAmt),
      });
    }

    const recAmt = otherReceived[userId] ?? 0;
    if (recAmt > 0) {
      lineItems.push({
        label: 'Payments already received',
        signedAmountPaise: -recAmt,
        formattedAmount: fmtSigned(-recAmt),
      });
    }

    const resultPaise = balancesMap[userId] ?? 0;
    const resultKind: SummaryMemberCard['resultKind'] =
      resultPaise > 0 ? 'gets_back' : resultPaise < 0 ? 'needs_to_pay' : 'settled';

    const incoming = coveredTransfers.filter((t) => t.toUserId === userId);
    const outgoing = coveredTransfers.filter((t) => t.fromUserId === userId);

    let transferSumPaise = 0;
    let resultHeadline: string;

    if (resultKind === 'gets_back') {
      const parts: string[] = [];
      for (const t of incoming) {
        transferSumPaise += t.amountPaise;
        const fromText = nameOf(t.fromUserId);
        const giveVerb = fromText === 'You' ? 'give' : 'gives';
        if (t.remainingToPayPaise > 0) {
          parts.push(`${fromText} ${giveVerb} ${objNameOf(userId)} ${fmt(t.remainingToPayPaise)}.`);
        }
        if (t.pendingAmountPaise > 0) {
          parts.push(
            `${fromText} already sent ${fmt(t.pendingAmountPaise)} (waiting for ${realNameOf(userId)} to confirm).`
          );
        }
      }
      const prefix = isMeOnScreen
        ? `You get back ${fmt(resultPaise)}.`
        : `${displayName} gets back ${fmt(resultPaise)}.`;
      resultHeadline = [prefix, ...parts].join(' ');
    } else if (resultKind === 'needs_to_pay') {
      const parts: string[] = [];
      for (const t of outgoing) {
        transferSumPaise += t.amountPaise;
        const giveVerb = isMeOnScreen ? 'give' : 'gives';
        if (t.remainingToPayPaise > 0) {
          parts.push(`${displayName} ${giveVerb} ${fmt(t.remainingToPayPaise)} to ${objNameOf(t.toUserId)}.`);
        }
        if (t.pendingAmountPaise > 0) {
          parts.push(
            `${displayName} already sent ${fmt(t.pendingAmountPaise)} to ${objNameOf(t.toUserId)} (waiting for ${realNameOf(t.toUserId)} to confirm).`
          );
        }
      }
      const prefix = isMeOnScreen
        ? `You need to pay ${fmt(-resultPaise)}.`
        : `${displayName} needs to pay ${fmt(-resultPaise)}.`;
      resultHeadline = [prefix, ...parts].join(' ');
    } else {
      resultHeadline = 'Nothing to pay or receive';
    }

    return {
      userId,
      displayName,
      isCurrentUser,
      defaultExpanded: !collapseOthers || isCurrentUser,
      lineItems,
      resultPaise,
      resultKind,
      resultHeadline,
      transferSumPaise,
    };
  });

  // 4. Combined transfers explanation (3+ members with open transfers)
  const combinedTransfersNote =
    orderedIds.length >= 3 && coveredTransfers.length > 0
      ? "With many members, payments are combined to keep transfers few, so you may pay someone whose expense you didn't join directly."
      : null;

  // 5. Status notes (ended / unsynced)
  const statusNotes: string[] = [];
  if (input.isEnded) {
    statusNotes.push('This trip has ended.');
  }
  if (input.unsyncedCount && input.unsyncedCount > 0) {
    statusNotes.push(
      `Includes ${input.unsyncedCount} unsynced offline entr${input.unsyncedCount === 1 ? 'y' : 'ies'} on this phone.`
    );
  }

  return {
    whatToDoNow,
    howWeGotThis: {
      tripTotalPaise,
      personalTotalPaise,
      sharedTotalPaise,
      memberCount,
      baseSharePaise,
      remainderPaise,
      rows: howWeGotThisRows,
    },
    memberCards,
    combinedTransfersNote,
    statusNotes,
    closingLine: input.closingLine,
    closingSource: input.closingSource,
  };
}

/**
 * Formats the exact same summary for Share (WhatsApp / system share sheet).
 * Pass a model built with `forShare: true` so real names replace "You".
 */
export function formatStructuredSummaryForShare(
  model: StructuredTripSummary,
  meta: {
    tripName: string;
    tripTypeLabel: string;
    dateRangeLabel: string;
    isEnded: boolean;
  }
): string {
  const lines: string[] = [];
  lines.push(`${meta.tripName} (${meta.tripTypeLabel})`);
  lines.push(`${meta.dateRangeLabel}${meta.isEnded ? ' · Ended' : ''}`);
  lines.push('');

  lines.push('What to do now');
  if (model.whatToDoNow.length === 0) {
    lines.push('Nothing to pay or receive.');
  } else {
    for (const action of model.whatToDoNow) {
      lines.push(`• ${action.text}`);
    }
  }
  lines.push('');

  lines.push('How we got this');
  for (const row of model.howWeGotThis.rows) {
    lines.push(`${row.label}: ${row.value}`);
  }
  lines.push('');

  lines.push('Each person');
  for (const card of model.memberCards) {
    lines.push(card.displayName);
    for (const item of card.lineItems) {
      const note = item.note ? ` (${item.note})` : '';
      lines.push(`  ${item.label}: ${item.formattedAmount}${note}`);
    }
    lines.push(`  ${card.resultHeadline}`);
  }

  if (model.combinedTransfersNote) {
    lines.push('');
    lines.push(model.combinedTransfersNote);
  }

  if (model.statusNotes.length > 0) {
    lines.push('');
    for (const n of model.statusNotes) {
      lines.push(n);
    }
  }

  if (model.closingLine) {
    lines.push('');
    lines.push(model.closingLine);
  }

  lines.push('');
  lines.push('Shared via Trip Room');
  return lines.join('\n');
}
