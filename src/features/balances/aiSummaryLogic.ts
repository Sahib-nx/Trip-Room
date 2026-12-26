// Shared pure logic for Phase 8 AI balance summary.
// IDENTICAL logic runs in the React Native app and the Supabase Edge Function
// (parity verified in scripts/phase8.test.mjs). Zero Node/Deno/RN-specific APIs.

export interface BalanceVersionMember {
  user_id: string;
  display_name: string;
}

export interface BalanceVersionExpense {
  id: string;
  version: number;
  amount_paise: number;
  payment_source: 'member' | 'kitty';
  paid_by: string | null;
  kitty_holder_id: string | null;
  is_personal?: boolean;
  split_mode?: 'equal' | 'custom';
  deleted_at: string | null;
  splits: readonly { user_id: string; amount_paise: number }[];
}

export interface BalanceVersionKitty {
  id: string;
  version: number;
  contributor_id: string;
  holder_id: string;
  amount_paise: number;
  deleted_at: string | null;
}

export interface BalanceVersionSettlement {
  id: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  from_user_id: string;
  to_user_id: string;
  amount_paise: number;
}

export interface BalanceVersionInput {
  tripId: string;
  splitStyle: string;
  endedAt: string | null;
  members: readonly BalanceVersionMember[];
  expenses: readonly BalanceVersionExpense[];
  kittyContributions: readonly BalanceVersionKitty[];
  settlements: readonly BalanceVersionSettlement[];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministic dual 32-bit FNV-1a hex digest (16 hex chars).
 * Works identically in Hermes (Android), V8 (Node), and Deno without WebCrypto async calls.
 */
function hashStringDeterministic(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
}

/**
 * Computes the canonical balance version used by BOTH app ("Outdated" detection)
 * and server (cache key). Includes member display names so renaming a member
 * immediately invalidates the cached AI summary.
 */
export function computeBalanceVersion(input: BalanceVersionInput): string {
  const membersPart = [...input.members]
    .sort((a, b) => cmp(a.user_id, b.user_id))
    .map((m) => `${m.user_id}:${m.display_name.trim()}`)
    .join(',');

  const expensesPart = input.expenses
    .filter((e) => e.deleted_at === null)
    .sort((a, b) => cmp(a.id, b.id))
    .map((e) => {
      const splits = [...e.splits]
        .sort((a, b) => cmp(a.user_id, b.user_id))
        .map((s) => `${s.user_id}=${Math.trunc(s.amount_paise)}`)
        .join('+');
      return `${e.id}:${e.version}:${Math.trunc(e.amount_paise)}:${e.payment_source}:${e.paid_by ?? ''}:${e.kitty_holder_id ?? ''}:${e.is_personal ? 1 : 0}:${e.split_mode ?? 'equal'}:[${splits}]`;
    })
    .join(';');

  const kittyPart = input.kittyContributions
    .filter((k) => k.deleted_at === null)
    .sort((a, b) => cmp(a.id, b.id))
    .map(
      (k) =>
        `${k.id}:${k.version}:${k.contributor_id}:${k.holder_id}:${Math.trunc(k.amount_paise)}`
    )
    .join(';');

  const settlementsPart = [...input.settlements]
    .sort((a, b) => cmp(a.id, b.id))
    .map(
      (s) =>
        `${s.id}:${s.status}:${s.from_user_id}:${s.to_user_id}:${Math.trunc(s.amount_paise)}`
    )
    .join(';');

  const canonical = [
    'v2',
    input.tripId,
    input.splitStyle,
    input.endedAt ?? '',
    `M{${membersPart}}`,
    `E{${expensesPart}}`,
    `K{${kittyPart}}`,
    `S{${settlementsPart}}`,
  ].join('|');

  return hashStringDeterministic(canonical);
}

export function formatPaiseShared(
  paise: number,
  options: { trimZeroPaise?: boolean } = {}
): string {
  const intPaise = Math.trunc(paise);
  const isNegative = intPaise < 0;
  const abs = Math.abs(intPaise);
  const whole = String(Math.floor(abs / 100));
  const rem = abs % 100;
  const frac = String(rem).padStart(2, '0');
  let grouped = whole;
  if (whole.length > 3) {
    grouped = `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}`;
  }
  const decimals = options.trimZeroPaise && rem === 0 ? '' : `.${frac}`;
  return `${isNegative ? '-' : ''}₹${grouped}${decimals}`;
}

export interface CodeSummaryInput {
  tripTotalPaise: number;
  transfers: readonly { fromUserId: string; toUserId: string; amountPaise: number }[];
  pendingSettlements: readonly { from_user_id: string; to_user_id: string; amount_paise: number }[];
  getName: (userId: string) => string;
  isEnded?: boolean;
  unsyncedCount?: number;
}

/**
 * Compact fallback plain-English lines written strictly by code (used by server payload
 * and tests). The app renders full rich cards from `summaryModel.ts`.
 */
export function buildCodeSummaryLines(input: CodeSummaryInput): string[] {
  const lines: string[] = [];

  if (input.transfers.length === 0 && input.pendingSettlements.length === 0) {
    lines.push('Nothing to pay or receive.');
  } else {
    for (const t of input.transfers) {
      lines.push(
        `${input.getName(t.fromUserId)} gives ${formatPaiseShared(t.amountPaise, { trimZeroPaise: true })} to ${input.getName(t.toUserId)}.`
      );
    }
  }

  for (const p of input.pendingSettlements) {
    const receiver = input.getName(p.to_user_id);
    lines.push(
      `${input.getName(p.from_user_id)} already sent ${formatPaiseShared(p.amount_paise, { trimZeroPaise: true })} to ${receiver}. Waiting for ${receiver} to confirm.`
    );
  }

  lines.push(`Total spent: ${formatPaiseShared(input.tripTotalPaise, { trimZeroPaise: true })}.`);

  if (input.isEnded) {
    lines.push('This trip has ended.');
  }
  if (input.unsyncedCount && input.unsyncedCount > 0) {
    lines.push(
      `Includes ${input.unsyncedCount} unsynced entr${input.unsyncedCount === 1 ? 'y' : 'ies'} saved on this phone.`
    );
  }

  return lines;
}

export const AI_FALLBACK_LINES: readonly string[] = [
  'Good journeys feel lighter when friends trust each other along the way.',
  'Open roads turn small moments into stories worth keeping for years.',
  'True friends make every trip warmer, calmer, and easier to remember.',
  'Trust and laughter always outlast the miles we travel together.',
  'The best memories grow where kindness leads every step of the way.',
  'Going far feels simple when good company walks beside you.',
];

/**
 * Picks a deterministic built-in warm closing line when AI is unavailable or skipped.
 */
export function pickFallbackLine(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AI_FALLBACK_LINES[hash % AI_FALLBACK_LINES.length];
}

export interface AnonymizedOverviewSpec {
  prompt: string;
  placeholders: Record<string, string>;
  requiredPlaceholders: string[];
  allowedPlaceholders: string[];
}

/**
 * Builds a strictly zero-PII prompt for ONE warm, original closing sentence under 18 words.
 * NEVER sends names, placeholders, amounts, dates, or expense titles.
 */
export function buildAnonymizedOverviewSpec(_input?: {
  members?: readonly BalanceVersionMember[];
  hasTransfers?: boolean;
  hasPending?: boolean;
  isEnded?: boolean;
}): AnonymizedOverviewSpec {
  const prompt = [
    'Write ONE original, warm, thoughtful sentence in simple English, strictly under 18 words, about friendship, trust, or journeys.',
    'Do NOT include any names, places, quotation marks, or famous quotes.',
    'Do NOT include any numbers, digits, currency symbols, or spelled-out numbers.',
    'Do NOT include any money, cost, payment, or trip-accounting words.',
    'Return ONLY valid JSON: {"overview": "..."}',
  ].join('\n');

  return {
    prompt,
    placeholders: {},
    requiredPlaceholders: [],
    allowedPlaceholders: [],
  };
}

const DIRECTION_OR_PAYMENT_WORDS_RE =
  /\b(pay|pays|paying|paid|owe|owes|owing|owed|debt|debts|gets?|give|gives|given|giving|receive|receives|received|send|sends|sent|transfer|transfers|transferred|refund|reimburse|settle|settled|settlement|split|share|shares|shared|net|holder|contributed|confirmed|balance|balances)\b/i;

const MONEY_OR_ACCOUNTING_WORDS_RE =
  /[₹$€£]|\b(rs|inr|rupee|rupees|paise|paisa|money|cash|spend|spent|spending|cost|costs|bill|bills|price|prices|budget|expense|expenses|amount|amounts|total|totals|kitty|pot|coin|coins|dollar|dollars|wallet|bank|fee|fees)\b/i;

const NUMBER_WORDS_RE =
  /\b(zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakh|crore)\b/i;

const PLACEHOLDER_TOKEN_RE = /\b[A-Z]+\d+\b/g;

export type OverviewValidationResult =
  | { ok: true; template: string; rendered: string }
  | {
      ok: false;
      reason:
        | 'bad_json'
        | 'placeholder_mismatch'
        | 'own_number'
        | 'direction_word'
        | 'too_long'
        | 'multi_sentence';
    };

/**
 * Validates the model's JSON strictly:
 * - Valid JSON object with string `overview`
 * - Single sentence, no quotes, strictly under 18 words (1..17)
 * - No placeholders, no digits/number words, no money/payment/banned words
 */
export function validateAndRenderOverview(
  rawText: string,
  _spec?: AnonymizedOverviewSpec
): OverviewValidationResult {
  let parsed: unknown;
  try {
    const cleaned = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');
    parsed = JSON.parse(cleaned);
  } catch {
    return { ok: false, reason: 'bad_json' };
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('overview' in parsed) ||
    typeof (parsed as { overview: unknown }).overview !== 'string'
  ) {
    return { ok: false, reason: 'bad_json' };
  }

  const template = (parsed as { overview: string }).overview.trim();
  if (!template || template.length > 140) {
    return { ok: false, reason: 'bad_json' };
  }

  // Reject quotes / attribution marks that suggest famous quotes
  if (/["“”]/.test(template)) {
    return { ok: false, reason: 'bad_json' };
  }

  // Enforce a single sentence
  if (/[.!?]\s+\S/.test(template)) {
    return { ok: false, reason: 'multi_sentence' };
  }

  // Enforce strictly under 18 words (1..17)
  const words = template.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length >= 18) {
    return { ok: false, reason: 'too_long' };
  }

  // Reject any placeholder tokens
  if (PLACEHOLDER_TOKEN_RE.test(template)) {
    return { ok: false, reason: 'placeholder_mismatch' };
  }

  // Reject digits, currency symbols, spelled-out numbers, and money/accounting words
  if (
    /\d/.test(template) ||
    MONEY_OR_ACCOUNTING_WORDS_RE.test(template) ||
    NUMBER_WORDS_RE.test(template)
  ) {
    return { ok: false, reason: 'own_number' };
  }

  // Reject payment/direction/banned words
  if (DIRECTION_OR_PAYMENT_WORDS_RE.test(template)) {
    return { ok: false, reason: 'direction_word' };
  }

  return { ok: true, template, rendered: template };
}

export type AiProviderId = 'gemini' | 'nvidia';

export type ProviderCallResult =
  | { ok: true; rawText: string; durationMs: number }
  | {
      ok: false;
      reason: '429' | 'timeout' | 'auth_error' | 'http_error';
      durationMs: number;
    };

export interface OrchestratorConfig {
  providerOrder: AiProviderId[];
  models: Record<AiProviderId, string>;
  timeoutsMs: Record<AiProviderId, number>;
  geminiCooldownSeconds: number;
}

export interface OrchestratorDeps {
  nowMs: () => number;
  getCachedOverview: () => Promise<{ overviewText: string; provider: string; model: string } | null>;
  saveCachedOverview: (row: { overviewText: string; provider: string; model: string }) => Promise<void>;
  checkAndConsumeRateLimit: () => Promise<{ allowed: boolean; reason?: string }>;
  isProviderInCooldown: (provider: AiProviderId, nowMs: number) => Promise<boolean>;
  setProviderCooldown: (provider: AiProviderId, untilIso: string, reason: string) => Promise<void>;
  callProvider: (
    provider: AiProviderId,
    model: string,
    prompt: string,
    timeoutMs: number
  ) => Promise<ProviderCallResult>;
  logAttempt: (entry: {
    provider: string;
    model: string;
    reason: string;
    durationMs: number;
  }) => Promise<void>;
}

export interface AiSummaryResult {
  balanceVersion: string;
  codeLines: string[];
  overviewText: string | null;
  source: 'ai' | 'cache' | 'code';
  provider: string | null;
  model: string | null;
  fallbackReason: string | null;
  rateLimitReason: string | null;
}

/**
 * Pure orchestrator enforcing all Phase 8 rules:
 * - All settled -> never calls any model, never consumes rate limit.
 * - Cache hit -> returns cached AI overview, never consumes rate limit.
 * - Rate limit checked ONLY when about to call an AI model.
 * - Gemini 429 triggers short cooldown.
 * - Never caches a code fallback.
 * - Code lines are always included first.
 */
export async function orchestrateAiSummary(input: {
  balanceVersion: string;
  codeLines: string[];
  isAllSettled: boolean;
  spec: AnonymizedOverviewSpec;
  config: OrchestratorConfig;
  deps: OrchestratorDeps;
}): Promise<AiSummaryResult> {
  // Everyone settled -> do not call any model or consume quota.
  if (input.isAllSettled) {
    return {
      balanceVersion: input.balanceVersion,
      codeLines: input.codeLines,
      overviewText: null,
      source: 'code',
      provider: null,
      model: null,
      fallbackReason: 'all_settled',
      rateLimitReason: null,
    };
  }

  // Check cache FIRST; cache hits don't count toward rate limits.
  const cached = await input.deps.getCachedOverview();
  if (cached) {
    return {
      balanceVersion: input.balanceVersion,
      codeLines: input.codeLines,
      overviewText: cached.overviewText,
      source: 'cache',
      provider: cached.provider,
      model: cached.model,
      fallbackReason: null,
      rateLimitReason: null,
    };
  }

  // Rate limit only real AI calls.
  const limit = await input.deps.checkAndConsumeRateLimit();
  if (!limit.allowed) {
    return {
      balanceVersion: input.balanceVersion,
      codeLines: input.codeLines,
      overviewText: null,
      source: 'code',
      provider: null,
      model: null,
      fallbackReason: 'rate_limited',
      rateLimitReason: limit.reason ?? 'RATE_LIMITED',
    };
  }

  let lastReason = 'all_providers_failed';
  const now = input.deps.nowMs();

  for (const provider of input.config.providerOrder) {
    const model = input.config.models[provider];
    const timeoutMs = input.config.timeoutsMs[provider];

    if (await input.deps.isProviderInCooldown(provider, now)) {
      await input.deps.logAttempt({ provider, model, reason: 'cooldown', durationMs: 0 });
      lastReason = 'cooldown';
      continue;
    }

    const call = await input.deps.callProvider(provider, model, input.spec.prompt, timeoutMs);
    if (!call.ok) {
      await input.deps.logAttempt({
        provider,
        model,
        reason: call.reason,
        durationMs: call.durationMs,
      });
      lastReason = call.reason;
      if (provider === 'gemini' && call.reason === '429') {
        const until = new Date(now + input.config.geminiCooldownSeconds * 1000).toISOString();
        await input.deps.setProviderCooldown('gemini', until, '429');
      }
      continue;
    }

    const validation = validateAndRenderOverview(call.rawText, input.spec);
    if (!validation.ok) {
      await input.deps.logAttempt({
        provider,
        model,
        reason: validation.reason,
        durationMs: call.durationMs,
      });
      lastReason = validation.reason;
      continue;
    }

    // Verified AI output! Cache it and return.
    await input.deps.logAttempt({ provider, model, reason: 'ok', durationMs: call.durationMs });
    await input.deps.saveCachedOverview({
      overviewText: validation.rendered,
      provider,
      model,
    });

    return {
      balanceVersion: input.balanceVersion,
      codeLines: input.codeLines,
      overviewText: validation.rendered,
      source: 'ai',
      provider,
      model,
      fallbackReason: null,
      rateLimitReason: null,
    };
  }

  // NEVER cache a code fallback so AI is tried again later.
  return {
    balanceVersion: input.balanceVersion,
    codeLines: input.codeLines,
    overviewText: null,
    source: 'code',
    provider: null,
    model: null,
    fallbackReason: lastReason,
    rateLimitReason: null,
  };
}
