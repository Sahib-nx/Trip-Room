export interface SplitEntry {
  user_id: string;
  amount_paise: number;
}

export interface SummaryExpenseInput {
  amount_paise: number;
  payment_source: 'member' | 'kitty';
  paid_by?: string | null;
  kitty_holder_id: string | null;
  deleted_at: string | null;
  splits: readonly SplitEntry[];
}

export interface SummaryKittyInput {
  contributor_id?: string;
  holder_id: string;
  amount_paise: number;
  deleted_at: string | null;
}

export interface SummarySettlementInput {
  from_user_id: string;
  to_user_id: string;
  amount_paise: number;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
}

export interface TripFinanceSummary {
  tripTotalPaise: number;
  mySpentPaise: number;
  mySharePaise: number;
  kittyContributedPaise: number;
  kittySpentPaise: number;
  kittyRemainingPaise: number;
  holderRemainingPaise: Record<string, number>;
}

const RUPEE_INPUT_REGEX = /^\d+(?:\.\d{0,2})?$/;

/**
 * Parses a rupee string into exact integer paise WITHOUT floating-point multiplication.
 * Rejects negatives, >2 decimals, non-numeric input, and values exceeding safe range.
 */
export function parseRupeesToPaise(
  raw: string,
  options: { allowZero?: boolean } = {}
): number | null {
  const cleaned = raw.trim().replace(/[₹,\s]/g, '');
  if (!cleaned || !RUPEE_INPUT_REGEX.test(cleaned)) {
    return null;
  }

  const [wholePart, fracPart = ''] = cleaned.split('.');
  const paddedFrac = fracPart.padEnd(2, '0');
  const paise = Number(wholePart) * 100 + Number(paddedFrac);

  if (!Number.isSafeInteger(paise)) {
    return null;
  }
  if (!options.allowZero && paise <= 0) {
    return null;
  }
  if (paise < 0) {
    return null;
  }
  return paise;
}

/**
 * Converts integer paise back to plain input string (e.g. 12505 -> "125.05").
 */
export function paiseToInputString(paise: number): string {
  const abs = Math.abs(Math.trunc(paise));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return paise < 0 ? `-${whole}.${frac}` : `${whole}.${frac}`;
}

/**
 * Formats integer paise for display using Indian digit grouping (e.g. ₹1,23,456.78).
 * Works deterministically across all Hermes/Android locales without float rounding.
 * Pass `trimZeroPaise: true` to hide ".00" for whole rupee amounts (e.g. ₹1,00,000).
 */
export function formatPaise(
  paise: number,
  options: { signed?: boolean; trimZeroPaise?: boolean } = {}
): string {
  const intPaise = Math.trunc(paise);
  const isNegative = intPaise < 0;
  const abs = Math.abs(intPaise);
  const whole = String(Math.floor(abs / 100));
  const remPaise = abs % 100;
  const frac = String(remPaise).padStart(2, '0');

  let grouped = whole;
  if (whole.length > 3) {
    const lastThree = whole.slice(-3);
    const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    grouped = `${rest},${lastThree}`;
  }

  const sign = isNegative ? '-' : options.signed && intPaise > 0 ? '+' : '';
  const decimalPart = options.trimZeroPaise && remPaise === 0 ? '' : `.${frac}`;
  return `${sign}₹${grouped}${decimalPart}`;
}

/**
 * Equal split in integer paise.
 * Leftover paise (amount_paise % count) are distributed 1 paisa each in a fixed
 * deterministic order: ascending by `user_id` string.
 */
export function computeEqualSplits(
  amountPaise: number,
  selectedUserIds: readonly string[]
): SplitEntry[] {
  const uniqueSorted = [...new Set(selectedUserIds)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  if (uniqueSorted.length === 0) {
    return [];
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    return uniqueSorted.map((user_id) => ({ user_id, amount_paise: 0 }));
  }

  const count = uniqueSorted.length;
  const baseShare = Math.floor(amountPaise / count);
  const remainder = amountPaise % count;

  return uniqueSorted.map((user_id, index) => ({
    user_id,
    amount_paise: baseShare + (index < remainder ? 1 : 0),
  }));
}

export interface CustomSplitValidationResult {
  valid: boolean;
  sumPaise: number;
  differencePaise: number; // positive = under-allocated (left to assign), negative = over-allocated
  error: string | null;
}

/**
 * Validates that custom shares add up EXACTLY to amountPaise (0 paise tolerance).
 */
export function validateCustomSplits(
  amountPaise: number,
  splits: readonly SplitEntry[]
): CustomSplitValidationResult {
  if (splits.length === 0) {
    return {
      valid: false,
      sumPaise: 0,
      differencePaise: amountPaise,
      error: 'Select at least one member to split with.',
    };
  }

  let sum = 0;
  for (const s of splits) {
    if (!Number.isSafeInteger(s.amount_paise) || s.amount_paise < 0) {
      return {
        valid: false,
        sumPaise: 0,
        differencePaise: amountPaise,
        error: 'Each member share must be ₹0.00 or more.',
      };
    }
    sum += s.amount_paise;
  }

  const difference = amountPaise - sum;
  if (difference !== 0) {
    return {
      valid: false,
      sumPaise: sum,
      differencePaise: difference,
      error:
        difference > 0
          ? `Custom shares are short by ${formatPaise(difference)}.`
          : `Custom shares exceed total by ${formatPaise(-difference)}.`,
    };
  }

  return {
    valid: true,
    sumPaise: sum,
    differencePaise: 0,
    error: null,
  };
}

/**
 * Computes live trip total, caller's own-pocket spending ("I spent"), caller's share,
 * overall kitty balance, and per-holder kitty balances.
 * "I spent" = member-paid expenses I paid (including personal) + my kitty contributions
 * + confirmed cash I gave others - confirmed cash others gave me (never kitty money I only hold).
 * Excludes soft-deleted records and unconfirmed settlements.
 */
export function computeTripFinanceSummary(
  expenses: readonly SummaryExpenseInput[],
  kittyContributions: readonly SummaryKittyInput[],
  userId: string | null,
  settlements: readonly SummarySettlementInput[] = []
): TripFinanceSummary {
  let tripTotalPaise = 0;
  let mySpentPaise = 0;
  let mySharePaise = 0;
  let kittyContributedPaise = 0;
  let kittySpentPaise = 0;
  const holderRemainingPaise: Record<string, number> = {};

  for (const k of kittyContributions) {
    if (k.deleted_at !== null) continue;
    kittyContributedPaise += k.amount_paise;
    holderRemainingPaise[k.holder_id] =
      (holderRemainingPaise[k.holder_id] ?? 0) + k.amount_paise;
    if (userId && k.contributor_id === userId) {
      mySpentPaise += k.amount_paise;
    }
  }

  for (const e of expenses) {
    if (e.deleted_at !== null) continue;
    tripTotalPaise += e.amount_paise;

    if (e.payment_source === 'kitty') {
      kittySpentPaise += e.amount_paise;
      if (e.kitty_holder_id) {
        holderRemainingPaise[e.kitty_holder_id] =
          (holderRemainingPaise[e.kitty_holder_id] ?? 0) - e.amount_paise;
      }
    } else if (userId && e.paid_by === userId) {
      // Member-paid expenses I paid from my own pocket (personal included).
      mySpentPaise += e.amount_paise;
    }

    if (userId) {
      for (const s of e.splits) {
        if (s.user_id === userId) {
          mySharePaise += s.amount_paise;
        }
      }
    }
  }

  if (userId) {
    for (const s of settlements) {
      if (s.status !== 'confirmed') continue;
      if (s.from_user_id === userId) {
        mySpentPaise += s.amount_paise;
      }
      if (s.to_user_id === userId) {
        mySpentPaise -= s.amount_paise;
      }
    }
  }

  return {
    tripTotalPaise,
    mySpentPaise,
    mySharePaise,
    kittyContributedPaise,
    kittySpentPaise,
    kittyRemainingPaise: kittyContributedPaise - kittySpentPaise,
    holderRemainingPaise,
  };
}

export function validateExpenseTitle(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'Enter an expense title.';
  if (value.length > 80) return 'Title must be 80 characters or fewer.';
  return null;
}

/**
 * Returns default member IDs selected under "Split among" for a NEW expense.
 * - Member-paid: only the person adding it (falls back to first member if userId is null).
 * - Kitty-paid: all trip members, because kitty money is shared.
 */
export function getDefaultSplitMemberIds(input: {
  paymentSource: 'member' | 'kitty';
  adderUserId: string | null;
  memberIds: readonly string[];
}): string[] {
  if (input.paymentSource === 'kitty') {
    return [...input.memberIds];
  }
  if (input.adderUserId) {
    return [input.adderUserId];
  }
  return input.memberIds.length > 0 ? [input.memberIds[0]] : [];
}

export interface SplitNoticeState {
  soloKind: 'only_you' | 'only_other' | null;
  soloMemberId: string | null;
  differentPayer: boolean;
  createsDebt: boolean;
}

/**
 * Pure UI notice rules for "Split among" and payer mismatch warnings.
 */
export function getSplitNoticeState(input: {
  selectedIds: readonly string[];
  adderUserId: string | null;
  paymentSource: 'member' | 'kitty';
  paidBy: string | null;
}): SplitNoticeState {
  const isSolo = input.selectedIds.length === 1;
  const soloMemberId = isSolo ? input.selectedIds[0] : null;
  const soloKind: SplitNoticeState['soloKind'] = !isSolo
    ? null
    : input.adderUserId && soloMemberId === input.adderUserId
      ? 'only_you'
      : 'only_other';

  const differentPayer =
    input.paymentSource === 'member' &&
    Boolean(input.paidBy && input.adderUserId && input.paidBy !== input.adderUserId);

  const createsDebt =
    differentPayer && input.selectedIds.some((id) => id !== input.paidBy);

  return {
    soloKind,
    soloMemberId,
    differentPayer,
    createsDebt,
  };
}

export interface PartPaymentValidationResult {
  valid: boolean;
  error: string | null;
}

/**
 * Validates optional "Someone already gave me part" cash payment fields.
 * - Only allowed on expenses I paid (member-paid, paidBy === userId, not personal), online only.
 * - Must be > ₹0.00 and <= expenseAmountPaise.
 */
export function validatePartPayment(input: {
  enabled: boolean;
  memberId: string | null;
  partAmountPaise: number | null;
  expenseAmountPaise: number | null;
  payerUserId: string | null;
  currentUserId: string | null;
  isPersonal: boolean;
  paymentSource: 'member' | 'kitty';
  isOffline: boolean;
}): PartPaymentValidationResult {
  if (!input.enabled) return { valid: true, error: null };
  if (input.isOffline) {
    return { valid: false, error: 'Recording a received cash payment requires internet.' };
  }
  if (input.paymentSource !== 'member' || input.isPersonal) {
    return { valid: false, error: 'Only available on shared expenses paid by you.' };
  }
  if (!input.currentUserId || input.payerUserId !== input.currentUserId) {
    return { valid: false, error: 'Only available when you are the payer.' };
  }
  if (!input.memberId || input.memberId === input.currentUserId) {
    return { valid: false, error: 'Pick which member gave you cash.' };
  }
  if (input.partAmountPaise === null || input.partAmountPaise <= 0) {
    return { valid: false, error: 'Enter a cash amount greater than ₹0.00.' };
  }
  if (input.expenseAmountPaise !== null && input.partAmountPaise > input.expenseAmountPaise) {
    return {
      valid: false,
      error: `Amount cannot be more than the expense (${formatPaise(input.expenseAmountPaise)}).`,
    };
  }
  return { valid: true, error: null };
}
