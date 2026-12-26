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
    'v1',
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

export function formatPaiseShared(paise: number): string {
  const intPaise = Math.trunc(paise);
  const isNegative = intPaise < 0;
  const abs = Math.abs(intPaise);
  const whole = String(Math.floor(abs / 100));
  const frac = String(abs % 100).padStart(2, '0');
  let grouped = whole;
  if (whole.length > 3) {
    grouped = `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}`;
  }
  return `${isNegative ? '-' : ''}₹${grouped}.${frac}`;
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
 * Deterministic simple-English lines written strictly by code.
 * ALWAYS shown first before any AI overview, and used alone if AI is unavailable.
 */
export function buildCodeSummaryLines(input: CodeSummaryInput): string[] {
  const lines: string[] = [];

  if (input.transfers.length === 0 && input.pendingSettlements.length === 0) {
    lines.push('All settled! Nobody needs to pay anything.');
  } else {
    for (const t of input.transfers) {
      lines.push(
        `${input.getName(t.fromUserId)} pays ${input.getName(t.toUserId)} ${formatPaiseShared(t.amountPaise)}.`
      );
    }
    if (input.transfers.length === 0) {
      lines.push('No extra payments needed once pending ones are confirmed.');
    }
  }

  for (const p of input.pendingSettlements) {
    lines.push(
      `Pending: ${input.getName(p.from_user_id)} paid ${input.getName(p.to_user_id)} ${formatPaiseShared(p.amount_paise)} (waiting for confirmation).`
    );
  }

  lines.push(`Total spent: ${formatPaiseShared(input.tripTotalPaise)}.`);

  if (input.isEnded) {
    lines.push('This trip has ended.');
  }
  if (input.unsyncedCount && input.unsyncedCount > 0) {
    lines.push(
      `Note: Includes ${input.unsyncedCount} unsynced offline entr${input.unsyncedCount === 1 ? 'y' : 'ies'} on this phone.`
    );
  }

  return lines;
}

export interface AnonymizedOverviewSpec {
  prompt: string;
  placeholders: Record<string, string>;
  requiredPlaceholders: string[];
  allowedPlaceholders: string[];
}

/**
 * Builds a strictly anonymized prompt containing ONLY placeholders (M1, M2..., C1).
 * NEVER includes real names, usernames, UPI IDs, emails, trip name, or expense titles.
 */
export function buildAnonymizedOverviewSpec(input: {
  members: readonly BalanceVersionMember[];
  hasTransfers: boolean;
  hasPending: boolean;
  isEnded: boolean;
}): AnonymizedOverviewSpec {
  const sorted = [...input.members].sort((a, b) => cmp(a.user_id, b.user_id));
  const placeholders: Record<string, string> = {
    C1: String(sorted.length),
  };
  const requiredPlaceholders: string[] = ['C1'];
  const allowedPlaceholders: string[] = ['C1'];

  // Include member placeholders M1..Mn for small groups (<=4) so the overview feels personal
  // without becoming a long robotic list for big groups.
  const memberTokens: string[] = [];
  if (sorted.length > 0 && sorted.length <= 4) {
    sorted.forEach((m, idx) => {
      const token = `M${idx + 1}`;
      placeholders[token] = m.display_name;
      requiredPlaceholders.push(token);
      allowedPlaceholders.push(token);
      memberTokens.push(token);
    });
  }

  const stateParts = [
    `group_size_token: C1`,
    memberTokens.length > 0 ? `member_tokens: ${memberTokens.join(', ')}` : 'member_tokens: none',
    `has_open_balances: ${input.hasTransfers ? 'yes' : 'no'}`,
    `has_pending_confirmations: ${input.hasPending ? 'yes' : 'no'}`,
    `trip_ended: ${input.isEnded ? 'yes' : 'no'}`,
  ];

  const mustInclude =
    memberTokens.length > 0
      ? `Include every token exactly once: ${requiredPlaceholders.join(', ')}.`
      : `Include the token C1 exactly once.`;

  const prompt = [
    'Write ONE short, warm, friendly English sentence (max 22 words) wrapping up a group trip summary.',
    'Do NOT write any numbers, digits, currency symbols, or money words (no rs, inr, rupee, paise, amount, total).',
    'Do NOT write any direction or payment words (no pay, pays, paying, paid, owe, owes, owing, owed, debt, gets, receive, send, transfer).',
    mustInclude,
    'Do NOT invent any other placeholder tokens.',
    'Return ONLY valid JSON: {"overview": "..."}',
    '',
    'Context:',
    ...stateParts,
  ].join('\n');

  return {
    prompt,
    placeholders,
    requiredPlaceholders,
    allowedPlaceholders,
  };
}

const DIRECTION_WORDS_RE =
  /\b(pay|pays|paying|paid|owe|owes|owing|owed|debt|debts|gets?|receive|receives|received|send|sends|sent|transfer|transfers|transferred|refund|reimburse)\b/i;

const CURRENCY_OR_AMOUNT_WORDS_RE =
  /[₹$€£]|\b(rs|inr|rupee|rupees|paise|paisa|amount|amounts|total|totals)\b/i;

const PLACEHOLDER_TOKEN_RE = /\b[A-Z]+\d+\b/g;

export type OverviewValidationResult =
  | { ok: true; template: string; rendered: string }
  | { ok: false; reason: 'bad_json' | 'placeholder_mismatch' | 'own_number' | 'direction_word' };

/**
 * Validates the model's JSON strictly BEFORE substituting real values.
 */
export function validateAndRenderOverview(
  rawText: string,
  spec: AnonymizedOverviewSpec
): OverviewValidationResult {
  let parsed: unknown;
  try {
    // Strip optional markdown code fences only if cleanly wrapped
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
  if (!template || template.length > 220) {
    return { ok: false, reason: 'bad_json' };
  }

  // Extract all placeholder tokens found in the model output
  const foundTokens: string[] = template.match(PLACEHOLDER_TOKEN_RE) ?? [];
  const allowedSet = new Set(spec.allowedPlaceholders);

  // Reject any extra / unknown / hallucinated placeholder
  for (const tok of foundTokens) {
    if (!allowedSet.has(tok)) {
      return { ok: false, reason: 'placeholder_mismatch' };
    }
  }

  // Require every required placeholder to appear at least once (and no missing tokens)
  for (const req of spec.requiredPlaceholders) {
    if (!foundTokens.includes(req)) {
      return { ok: false, reason: 'placeholder_mismatch' };
    }
  }

  // Reject any model-invented digits/numbers OUTSIDE valid placeholder tokens
  const withoutPlaceholders = template.replace(PLACEHOLDER_TOKEN_RE, '');
  if (/\d/.test(withoutPlaceholders) || CURRENCY_OR_AMOUNT_WORDS_RE.test(withoutPlaceholders)) {
    return { ok: false, reason: 'own_number' };
  }

  // Reject any payment direction words (code writes all payment/pending/total lines)
  if (DIRECTION_WORDS_RE.test(withoutPlaceholders)) {
    return { ok: false, reason: 'direction_word' };
  }

  // Safe substitution after validation passes
  let rendered = template;
  for (const [token, value] of Object.entries(spec.placeholders)) {
    rendered = rendered.replaceAll(token, value);
  }

  return { ok: true, template, rendered };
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
  // Rule #5: Everyone settled -> do not call any model or consume quota.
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

  // Rule #3: Check cache FIRST; cache hits don't count toward rate limits.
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

  // Rule #2: NEVER cache a code fallback so AI is tried again later.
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
