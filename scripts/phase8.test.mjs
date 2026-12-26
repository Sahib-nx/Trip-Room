import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase8-tests-'));
const require = createRequire(import.meta.url);

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function transpile(relativePath, patchFn) {
  let source = readFileSync(resolve(process.cwd(), relativePath), 'utf8');
  if (patchFn) source = patchFn(source);
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true,
    },
    fileName: relativePath,
  });
  const outPath = join(tempDir, relativePath.replace(/[\\/]/g, '_').replace(/\.ts$/, '.cjs'));
  writeFileSync(outPath, transpiled.outputText, 'utf8');
  return outPath;
}

const ai = require(transpile('src/features/balances/aiSummaryLogic.ts'));
const moneyPath = transpile('src/features/expenses/money.ts');
const money = require(moneyPath);
const balancesPath = transpile('src/features/balances/balances.ts', (src) =>
  src.replace("'../expenses/money'", JSON.stringify(moneyPath))
);
const summaryModel = require(
  transpile('src/features/balances/summaryModel.ts', (src) =>
    src
      .replace("'../expenses/money'", JSON.stringify(moneyPath))
      .replace("'./balances'", JSON.stringify(balancesPath))
  )
);

const BANNED_WORDS_RE = /\b(settlement|settlements|contributed|holder|confirmed|net)\b/i;

function assertSummaryInvariants(model, label) {
  let sumResults = 0;
  for (const card of model.memberCards) {
    const itemSum = card.lineItems.reduce((acc, it) => acc + it.signedAmountPaise, 0);
    assert.equal(
      itemSum,
      card.resultPaise,
      `${label}: card "${card.displayName}" items sum (${itemSum}) != result (${card.resultPaise})`
    );
    if (card.resultKind !== 'settled') {
      assert.equal(
        card.transferSumPaise,
        Math.abs(card.resultPaise),
        `${label}: card "${card.displayName}" transfers (${card.transferSumPaise}) != |result| (${Math.abs(card.resultPaise)})`
      );
    }
    sumResults += card.resultPaise;

    // Banned words must NEVER appear on any member card
    assert.doesNotMatch(card.resultHeadline, BANNED_WORDS_RE, `${label}: banned word in headline`);
    for (const it of card.lineItems) {
      assert.doesNotMatch(it.label, BANNED_WORDS_RE, `${label}: banned word in label "${it.label}"`);
    }
  }
  assert.equal(sumResults, 0, `${label}: sum of all member results must be 0`);
  for (const action of model.whatToDoNow) {
    assert.doesNotMatch(action.text, BANNED_WORDS_RE, `${label}: banned word in action "${action.text}"`);
  }
}

const baseMembers = [
  { user_id: 'u-b', display_name: 'Dev Craft' },
  { user_id: 'u-a', display_name: 'Sahib' },
];

const baseVersionInput = {
  tripId: 'trip-1',
  splitStyle: 'equal_all',
  endedAt: null,
  members: baseMembers,
  expenses: [
    {
      id: 'e1',
      version: 1,
      amount_paise: 100000,
      payment_source: 'member',
      paid_by: 'u-a',
      kitty_holder_id: null,
      is_personal: false,
      split_mode: 'equal',
      deleted_at: null,
      splits: [
        { user_id: 'u-a', amount_paise: 50000 },
        { user_id: 'u-b', amount_paise: 50000 },
      ],
    },
  ],
  kittyContributions: [],
  settlements: [],
};

const defaultConfig = {
  providerOrder: ['gemini', 'nvidia'],
  models: {
    gemini: 'gemini-3.5-flash-lite',
    nvidia: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  },
  timeoutsMs: {
    gemini: 8000,
    nvidia: 12000,
  },
  geminiCooldownSeconds: 300,
};

function makeDeps(overrides = {}) {
  const logs = [];
  const cooldowns = new Map();
  let cached = null;
  let rateLimitCalls = 0;

  return {
    logs,
    cooldowns,
    getCached: () => cached,
    getRateLimitCalls: () => rateLimitCalls,
    deps: {
      nowMs: () => 1700000000000,
      async getCachedOverview() {
        return cached;
      },
      async saveCachedOverview(row) {
        cached = row;
      },
      async checkAndConsumeRateLimit() {
        rateLimitCalls += 1;
        return { allowed: true };
      },
      async isProviderInCooldown(provider, nowMs) {
        const until = cooldowns.get(provider);
        return Boolean(until && until > nowMs);
      },
      async setProviderCooldown(provider, untilIso) {
        cooldowns.set(provider, new Date(untilIso).getTime());
      },
      async callProvider() {
        return { ok: false, reason: 'http_error', durationMs: 10 };
      },
      async logAttempt(entry) {
        logs.push(entry);
      },
      ...overrides,
    },
  };
}

describe('Phase 8 shared logic parity & balanceVersion', () => {
  it('app aiSummaryLogic.ts and Edge Function shared.ts are byte-for-byte identical', () => {
    const appSrc = readFileSync(resolve(process.cwd(), 'src/features/balances/aiSummaryLogic.ts'), 'utf8');
    const fnSrc = readFileSync(
      resolve(process.cwd(), 'supabase/functions/summarize-trip-balances/shared.ts'),
      'utf8'
    );
    assert.equal(appSrc, fnSrc);
  });

  it('computes identical order-independent balanceVersion and refreshes on rename or amount edit', () => {
    const v1 = ai.computeBalanceVersion(baseVersionInput);
    const v1Reordered = ai.computeBalanceVersion({
      ...baseVersionInput,
      members: [...baseMembers].reverse(),
      expenses: [
        {
          ...baseVersionInput.expenses[0],
          splits: [...baseVersionInput.expenses[0].splits].reverse(),
        },
      ],
    });
    assert.equal(v1, v1Reordered);

    const vRenamed = ai.computeBalanceVersion({
      ...baseVersionInput,
      members: [
        { user_id: 'u-a', display_name: 'Sahib Singh' },
        { user_id: 'u-b', display_name: 'Dev Craft' },
      ],
    });
    assert.notEqual(v1, vRenamed);

    const vAmount = ai.computeBalanceVersion({
      ...baseVersionInput,
      expenses: [{ ...baseVersionInput.expenses[0], amount_paise: 120000 }],
    });
    assert.notEqual(v1, vAmount);
  });
});

describe('Redesigned AI closing line (zero PII, <18 words, no money/names/quotes)', () => {
  it('prompt sends zero personal data, names, placeholders, or numbers', () => {
    const spec = ai.buildAnonymizedOverviewSpec({
      members: baseMembers,
      hasTransfers: true,
      hasPending: false,
      isEnded: false,
    });
    assert.doesNotMatch(spec.prompt, /Sahib|Dev Craft|@|₹|M1|C1|500|1000/);
  });

  it('accepts a warm single sentence under 18 words', () => {
    const spec = ai.buildAnonymizedOverviewSpec();
    const res = ai.validateAndRenderOverview(
      JSON.stringify({ overview: 'Good roads always feel warmer when loyal friends walk beside you.' }),
      spec
    );
    assert.equal(res.ok, true);
    assert.equal(res.rendered, 'Good roads always feel warmer when loyal friends walk beside you.');
  });

  it('every built-in fallback line passes the strict validator', () => {
    const spec = ai.buildAnonymizedOverviewSpec();
    assert.ok(ai.AI_FALLBACK_LINES.length >= 4);
    for (const line of ai.AI_FALLBACK_LINES) {
      const check = ai.validateAndRenderOverview(JSON.stringify({ overview: line }), spec);
      assert.equal(check.ok, true, `Fallback failed validator: "${line}" -> ${JSON.stringify(check)}`);
    }
    assert.equal(ai.pickFallbackLine('abc'), ai.pickFallbackLine('abc'));
  });

  it('rejects bad JSON, quotes, >=18 words, multiple sentences, numbers, money/banned words, placeholders', () => {
    const spec = ai.buildAnonymizedOverviewSpec();
    assert.equal(ai.validateAndRenderOverview('not json', spec).ok, false);
    assert.equal(
      ai.validateAndRenderOverview(JSON.stringify({ overview: '"Not all who wander are lost."' }), spec).reason,
      'bad_json'
    );
    assert.equal(
      ai.validateAndRenderOverview(JSON.stringify({ overview: 'First thought here. Second thought here.' }), spec).reason,
      'multi_sentence'
    );
    assert.equal(
      ai.validateAndRenderOverview(
        JSON.stringify({
          overview: 'Good journeys bring together warm hearts and gentle smiles across every winding road we take every single day.',
        }),
        spec
      ).reason,
      'too_long'
    );
    assert.equal(
      ai.validateAndRenderOverview(JSON.stringify({ overview: 'Three friends laughed under open skies together.' }), spec).reason,
      'own_number'
    );
    assert.equal(
      ai.validateAndRenderOverview(JSON.stringify({ overview: 'Every trip grows richer with 5 good memories.' }), spec).reason,
      'own_number'
    );
    assert.equal(
      ai.validateAndRenderOverview(JSON.stringify({ overview: 'Friends who split snacks stay happy forever.' }), spec).reason,
      'direction_word'
    );
    assert.equal(
      ai.validateAndRenderOverview(JSON.stringify({ overview: 'Good money habits keep journeys peaceful.' }), spec).reason,
      'own_number'
    );
    assert.equal(
      ai.validateAndRenderOverview(JSON.stringify({ overview: 'Warm smiles with M1 make journeys bright.' }), spec).reason,
      'placeholder_mismatch'
    );
  });
});

describe('Phase 8 orchestrator with fake provider responses', () => {
  const spec = ai.buildAnonymizedOverviewSpec();
  const codeLines = ['Dev Craft gives ₹500 to Sahib.', 'Total spent: ₹1,000.'];

  it('all settled -> never calls any model or consumes rate limit', async () => {
    let called = false;
    const harness = makeDeps({
      async callProvider() {
        called = true;
        return { ok: true, rawText: '{}', durationMs: 5 };
      },
    });
    const result = await ai.orchestrateAiSummary({
      balanceVersion: 'v2',
      codeLines: ['Nothing to pay or receive.'],
      isAllSettled: true,
      spec,
      config: defaultConfig,
      deps: harness.deps,
    });
    assert.equal(called, false);
    assert.equal(harness.getRateLimitCalls(), 0);
    assert.equal(result.source, 'code');
    assert.equal(result.fallbackReason, 'all_settled');
  });

  it('cache hit -> does NOT consume rate limit', async () => {
    let called = false;
    const harness = makeDeps({
      async getCachedOverview() {
        return {
          overviewText: 'Trust turns every mile into a gift.',
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
        };
      },
      async callProvider() {
        called = true;
        return { ok: false, reason: 'http_error', durationMs: 5 };
      },
    });
    const result = await ai.orchestrateAiSummary({
      balanceVersion: 'v2',
      codeLines,
      isAllSettled: false,
      spec,
      config: defaultConfig,
      deps: harness.deps,
    });
    assert.equal(called, false);
    assert.equal(harness.getRateLimitCalls(), 0);
    assert.equal(result.source, 'cache');
  });

  it('Gemini 429 -> cooldown + NVIDIA fallback; both down -> never caches fallback', async () => {
    const called = [];
    const harness = makeDeps({
      async callProvider(provider) {
        called.push(provider);
        if (provider === 'gemini') return { ok: false, reason: '429', durationMs: 100 };
        return {
          ok: true,
          rawText: JSON.stringify({ overview: 'Warm company makes every distant road feel close to home.' }),
          durationMs: 320,
        };
      },
    });
    const first = await ai.orchestrateAiSummary({
      balanceVersion: 'v2',
      codeLines,
      isAllSettled: false,
      spec,
      config: defaultConfig,
      deps: harness.deps,
    });
    assert.deepEqual(called, ['gemini', 'nvidia']);
    assert.equal(first.source, 'ai');
    assert.equal(first.provider, 'nvidia');
    assert.ok(harness.cooldowns.has('gemini'));

    const bothDown = makeDeps({
      async callProvider() {
        return { ok: false, reason: 'http_error', durationMs: 100 };
      },
    });
    const failRes = await ai.orchestrateAiSummary({
      balanceVersion: 'v2',
      codeLines,
      isAllSettled: false,
      spec,
      config: defaultConfig,
      deps: bothDown.deps,
    });
    assert.equal(failRes.source, 'code');
    assert.equal(bothDown.getCached(), null);
  });
});

describe('Redesigned summaryModel: 2, 5, and 10 members, uneven paise, personal, kitty, part payments', () => {
  it('2 members: Sahib paid ₹2,000 -> "You get back ₹1,000. Dev Craft gives you ₹1,000." & Share uses real names', () => {
    const names = { sahib: 'Sahib', dev: 'Dev Craft' };
    const expenses = [
      {
        amount_paise: 200000,
        payment_source: 'member',
        paid_by: 'sahib',
        kitty_holder_id: null,
        is_personal: false,
        deleted_at: null,
        splits: [
          { user_id: 'sahib', amount_paise: 100000 },
          { user_id: 'dev', amount_paise: 100000 },
        ],
      },
    ];

    const screen = summaryModel.buildStructuredTripSummary({
      memberIds: ['sahib', 'dev'],
      expenses,
      kittyContributions: [],
      settlements: [],
      currentUserId: 'sahib',
      getPlainName: (id) => names[id],
      forShare: false,
      closingLine: ai.AI_FALLBACK_LINES[0],
      closingSource: 'builtin',
    });

    assertSummaryInvariants(screen, '2-member');
    assert.equal(screen.memberCards[0].displayName, 'You');
    assert.equal(screen.memberCards[0].defaultExpanded, true);
    assert.equal(screen.memberCards[1].defaultExpanded, true);
    assert.equal(screen.memberCards[0].resultHeadline, 'You get back ₹1,000. Dev Craft gives you ₹1,000.');
    assert.equal(screen.combinedTransfersNote, null);

    // Share text must use REAL names, NEVER "You"
    const shareModel = summaryModel.buildStructuredTripSummary({
      memberIds: ['sahib', 'dev'],
      expenses,
      kittyContributions: [],
      settlements: [],
      currentUserId: 'sahib',
      getPlainName: (id) => names[id],
      forShare: true,
      closingLine: ai.AI_FALLBACK_LINES[0],
      closingSource: 'builtin',
    });
    const shareText = summaryModel.formatStructuredSummaryForShare(shareModel, {
      tripName: 'Lidwas',
      tripTypeLabel: 'Trek',
      dateRangeLabel: '26 Dec 2026',
      isEnded: false,
    });
    assert.match(shareText, /What to do now/);
    assert.match(shareText, /Dev Craft gives ₹1,000 to Sahib/);
    assert.match(shareText, /Sahib gets back ₹1,000\. Dev Craft gives Sahib ₹1,000\./);
    assert.doesNotMatch(shareText, /\bYou\b/);
    assert.doesNotMatch(shareText, BANNED_WORDS_RE);
  });

  it('waiting payments say "Waiting for Sahib to confirm" and do NOT ask to pay that amount again', () => {
    const names = { sahib: 'Sahib', dev: 'Dev Craft' };
    const expenses = [
      {
        amount_paise: 200000,
        payment_source: 'member',
        paid_by: 'sahib',
        kitty_holder_id: null,
        is_personal: false,
        deleted_at: null,
        splits: [
          { user_id: 'sahib', amount_paise: 100000 },
          { user_id: 'dev', amount_paise: 100000 },
        ],
      },
    ];
    const settlements = [
      { from_user_id: 'dev', to_user_id: 'sahib', amount_paise: 100000, status: 'pending' },
    ];

    const model = summaryModel.buildStructuredTripSummary({
      memberIds: ['sahib', 'dev'],
      expenses,
      kittyContributions: [],
      settlements,
      currentUserId: 'dev',
      getPlainName: (id) => names[id],
      forShare: false,
      closingLine: ai.AI_FALLBACK_LINES[0],
      closingSource: 'builtin',
    });

    assertSummaryInvariants(model, 'waiting-full');
    assert.equal(model.whatToDoNow.length, 1);
    assert.equal(model.whatToDoNow[0].kind, 'waiting');
    assert.match(model.whatToDoNow[0].text, /Waiting for Sahib to confirm/);
    assert.equal(model.whatToDoNow.filter((x) => x.kind === 'pay').length, 0);
  });

  it('5 members with long names, uneven paise, personal expense, shared pot, and part payment', () => {
    const ids = ['m1', 'm2', 'm3', 'm4', 'm5'];
    const names = {
      m1: 'Chandrashekhar Venkatraman',
      m2: 'Prabhakaran Subramanian',
      m3: 'Aaravindra Chatterjee',
      m4: 'Devika Krishnamurthy',
      m5: 'Meenakshi Deshpande',
    };
    const sharedPaise = 100001; // ₹1,000.01 / 5 = ₹200.00 each + 1p rounding
    const expenses = [
      {
        amount_paise: sharedPaise,
        payment_source: 'member',
        paid_by: 'm1',
        kitty_holder_id: null,
        is_personal: false,
        deleted_at: null,
        splits: money.computeEqualSplits(sharedPaise, ids),
      },
      {
        amount_paise: 30000, // personal expense left out of shared total
        payment_source: 'member',
        paid_by: 'm2',
        kitty_holder_id: null,
        is_personal: true,
        deleted_at: null,
        splits: [{ user_id: 'm2', amount_paise: 30000 }],
      },
      {
        amount_paise: 50000, // shared pot expense spent by m3
        payment_source: 'kitty',
        paid_by: null,
        kitty_holder_id: 'm3',
        is_personal: false,
        deleted_at: null,
        splits: money.computeEqualSplits(50000, ids),
      },
    ];
    const kittyContributions = [
      { contributor_id: 'm4', holder_id: 'm3', amount_paise: 50000, deleted_at: null },
    ];
    const settlements = [
      {
        from_user_id: 'm5',
        to_user_id: 'm1',
        amount_paise: 10000,
        status: 'confirmed',
        related_expense_id: 'exp-1',
      },
    ];

    const model = summaryModel.buildStructuredTripSummary({
      memberIds: ids,
      expenses,
      kittyContributions,
      settlements,
      currentUserId: 'm1',
      getPlainName: (id) => names[id],
      forShare: false,
      unsyncedCount: 1,
      closingLine: ai.AI_FALLBACK_LINES[1],
      closingSource: 'ai',
    });

    assertSummaryInvariants(model, '5-member');
    assert.ok(model.combinedTransfersNote);
    assert.equal(model.memberCards[0].displayName, 'You');
    assert.equal(model.memberCards[0].defaultExpanded, true);
    // >4 members -> others collapsed by default
    for (let i = 1; i < model.memberCards.length; i++) {
      assert.equal(model.memberCards[i].defaultExpanded, false);
    }
    // Verify easy English shared-pot labels & no banned words
    const m4Card = model.memberCards.find((c) => c.userId === 'm4');
    assert.ok(m4Card.lineItems.some((it) => it.label.includes('put into the shared pot')));
    const m3Card = model.memberCards.find((c) => c.userId === 'm3');
    assert.ok(m3Card.lineItems.some((it) => it.label.includes('is keeping for the group')));
  });

  it('10 members with uneven paise (₹1,000.03) sums every card and transfer exactly', () => {
    const ids = Array.from({ length: 10 }, (_, i) => `u${String(i + 1).padStart(2, '0')}`);
    const names = Object.fromEntries(ids.map((id, i) => [id, `Member Long Name Number ${i + 1}`]));
    const expenses = [
      {
        amount_paise: 100003,
        payment_source: 'member',
        paid_by: 'u01',
        kitty_holder_id: null,
        is_personal: false,
        deleted_at: null,
        splits: money.computeEqualSplits(100003, ids),
      },
      {
        amount_paise: 50007,
        payment_source: 'member',
        paid_by: 'u04',
        kitty_holder_id: null,
        is_personal: false,
        deleted_at: null,
        splits: money.computeEqualSplits(50007, ids),
      },
      {
        amount_paise: 15000,
        payment_source: 'member',
        paid_by: 'u07',
        kitty_holder_id: null,
        is_personal: true,
        deleted_at: null,
        splits: [{ user_id: 'u07', amount_paise: 15000 }],
      },
    ];
    const settlements = [
      { from_user_id: 'u02', to_user_id: 'u01', amount_paise: 5000, status: 'confirmed' },
      { from_user_id: 'u03', to_user_id: 'u04', amount_paise: 2500, status: 'pending' },
    ];

    const model = summaryModel.buildStructuredTripSummary({
      memberIds: ids,
      expenses,
      kittyContributions: [],
      settlements,
      currentUserId: 'u01',
      getPlainName: (id) => names[id],
      forShare: false,
      closingLine: ai.AI_FALLBACK_LINES[2],
      closingSource: 'builtin',
    });

    assertSummaryInvariants(model, '10-member');
    assert.equal(model.howWeGotThis.tripTotalPaise, 165010);
    assert.equal(model.howWeGotThis.personalTotalPaise, 15000);
    assert.equal(model.howWeGotThis.sharedTotalPaise, 150010);
    assert.equal(model.howWeGotThis.memberCount, 10);
    assert.equal(model.memberCards.length, 10);
    assert.ok(model.combinedTransfersNote);
  });
});

describe('Phase 8 Edge Function contract checks', () => {
  it('enforces membership (403), omits Gemini sampling params, disables NVIDIA thinking', () => {
    const fnSrc = readFileSync(
      resolve(process.cwd(), 'supabase/functions/summarize-trip-balances/index.ts'),
      'utf8'
    );
    assert.match(fnSrc, /Forbidden: not a trip member.*403/);
    assert.match(fnSrc, /enable_thinking:\s*false/);
    assert.doesNotMatch(fnSrc, /temperature\s*:/);
    assert.doesNotMatch(fnSrc, /top_p\s*:/);
    assert.doesNotMatch(fnSrc, /top_k\s*:/);
    assert.match(fnSrc, /x-goog-api-key/);
  });
});
