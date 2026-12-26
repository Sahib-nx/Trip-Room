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

function loadTs(relativePath) {
  const source = readFileSync(resolve(process.cwd(), relativePath), 'utf8');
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
  return require(outPath);
}

const ai = loadTs('src/features/balances/aiSummaryLogic.ts');

const baseMembers = [
  { user_id: 'u-b', display_name: 'Bhavna Sharma' },
  { user_id: 'u-a', display_name: 'Aarav Verma' },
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

  it('computes identical order-independent balanceVersion and refreshes when a member name changes', () => {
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

    // Changing a member's display name MUST change balanceVersion (refreshes cache)
    const vRenamed = ai.computeBalanceVersion({
      ...baseVersionInput,
      members: [
        { user_id: 'u-a', display_name: 'Aarav V.' },
        { user_id: 'u-b', display_name: 'Bhavna Sharma' },
      ],
    });
    assert.notEqual(v1, vRenamed);

    // Changing an amount MUST change balanceVersion (marks old summary Outdated)
    const vAmount = ai.computeBalanceVersion({
      ...baseVersionInput,
      expenses: [{ ...baseVersionInput.expenses[0], amount_paise: 120000 }],
    });
    assert.notEqual(v1, vAmount);
  });
});

describe('Phase 8 anonymization & strict overview validator', () => {
  it('sends ONLY placeholders (never real names, UPI IDs, emails, or expense titles)', () => {
    const spec = ai.buildAnonymizedOverviewSpec({
      members: baseMembers,
      hasTransfers: true,
      hasPending: false,
      isEnded: false,
    });
    assert.doesNotMatch(spec.prompt, /Aarav|Bhavna|Sharma|Verma|@|₹|500|1000/);
    assert.match(spec.prompt, /\bM1\b/);
    assert.match(spec.prompt, /\bM2\b/);
    assert.match(spec.prompt, /\bC1\b/);
  });

  it('writes all payment, pending, total, and unsynced lines strictly in code', () => {
    const lines = ai.buildCodeSummaryLines({
      tripTotalPaise: 100000,
      transfers: [{ fromUserId: 'u-b', toUserId: 'u-a', amountPaise: 50000 }],
      pendingSettlements: [{ from_user_id: 'u-b', to_user_id: 'u-a', amount_paise: 20000 }],
      getName: (id) => (id === 'u-a' ? 'Aarav' : 'Bhavna'),
      isEnded: true,
      unsyncedCount: 2,
    });
    assert.deepEqual(lines, [
      'Bhavna pays Aarav ₹500.00.',
      'Pending: Bhavna paid Aarav ₹200.00 (waiting for confirmation).',
      'Total spent: ₹1,000.00.',
      'This trip has ended.',
      'Note: Includes 2 unsynced offline entries on this phone.',
    ]);
  });

  it('accepts a clean friendly overview and substitutes real names and count', () => {
    const spec = ai.buildAnonymizedOverviewSpec({
      members: baseMembers,
      hasTransfers: true,
      hasPending: false,
      isEnded: false,
    });
    const res = ai.validateAndRenderOverview(
      JSON.stringify({ overview: 'Awesome adventure together, M1 and M2 — your C1-person trip is neatly wrapped up.' }),
      spec
    );
    assert.equal(res.ok, true);
    assert.equal(
      res.rendered,
      'Awesome adventure together, Aarav Verma and Bhavna Sharma — your 2-person trip is neatly wrapped up.'
    );
  });

  it('rejects bad JSON, missing/extra placeholders, own numbers, and direction words', () => {
    const spec = ai.buildAnonymizedOverviewSpec({
      members: baseMembers,
      hasTransfers: true,
      hasPending: false,
      isEnded: false,
    });

    assert.deepEqual(ai.validateAndRenderOverview('not json {', spec), {
      ok: false,
      reason: 'bad_json',
    });
    assert.deepEqual(
      ai.validateAndRenderOverview(JSON.stringify({ overview: 'Fun trip, M1!' }), spec),
      { ok: false, reason: 'placeholder_mismatch' }
    );
    assert.deepEqual(
      ai.validateAndRenderOverview(
        JSON.stringify({ overview: 'Fun trip, M1, M2, and M9 for C1.' }),
        spec
      ),
      { ok: false, reason: 'placeholder_mismatch' }
    );
    assert.deepEqual(
      ai.validateAndRenderOverview(
        JSON.stringify({ overview: 'Fun trip, M1 and M2 — C1 friends spent 500!' }),
        spec
      ),
      { ok: false, reason: 'own_number' }
    );
    assert.deepEqual(
      ai.validateAndRenderOverview(
        JSON.stringify({ overview: 'Fun trip, M1 and M2 — M1 owes M2 after C1 days!' }),
        spec
      ),
      { ok: false, reason: 'direction_word' }
    );
    assert.deepEqual(
      ai.validateAndRenderOverview(
        JSON.stringify({ overview: 'Fun trip, M1 and M2 — M1 pays M2 for C1!' }),
        spec
      ),
      { ok: false, reason: 'direction_word' }
    );
  });
});

describe('Phase 8 orchestrator with fake provider responses', () => {
  const spec = ai.buildAnonymizedOverviewSpec({
    members: baseMembers,
    hasTransfers: true,
    hasPending: false,
    isEnded: false,
  });
  const codeLines = ['Bhavna pays Aarav ₹500.00.', 'Total spent: ₹1,000.00.'];

  it('all settled -> never calls any model or consumes rate limit', async () => {
    let called = false;
    const harness = makeDeps({
      async callProvider() {
        called = true;
        return { ok: true, rawText: '{}', durationMs: 5 };
      },
    });

    const result = await ai.orchestrateAiSummary({
      balanceVersion: 'v1',
      codeLines: ['All settled!'],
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

  it('cache hit -> returns cached overview and does NOT consume rate limit', async () => {
    let called = false;
    const harness = makeDeps({
      async getCachedOverview() {
        return {
          overviewText: 'Cached friendly line.',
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
      balanceVersion: 'v1',
      codeLines,
      isAllSettled: false,
      spec,
      config: defaultConfig,
      deps: harness.deps,
    });

    assert.equal(called, false);
    assert.equal(harness.getRateLimitCalls(), 0);
    assert.equal(result.source, 'cache');
    assert.equal(result.overviewText, 'Cached friendly line.');
  });

  it('Gemini 429 -> sets cooldown and falls back immediately to NVIDIA; next call skips Gemini', async () => {
    const calledProviders = [];
    const harness = makeDeps({
      async callProvider(provider) {
        calledProviders.push(provider);
        if (provider === 'gemini') {
          return { ok: false, reason: '429', durationMs: 120 };
        }
        return {
          ok: true,
          rawText: JSON.stringify({ overview: 'Great memories, M1 and M2 — your C1-member trip looks good!' }),
          durationMs: 450,
        };
      },
    });

    const first = await ai.orchestrateAiSummary({
      balanceVersion: 'v1',
      codeLines,
      isAllSettled: false,
      spec,
      config: defaultConfig,
      deps: harness.deps,
    });

    assert.deepEqual(calledProviders, ['gemini', 'nvidia']);
    assert.equal(first.source, 'ai');
    assert.equal(first.provider, 'nvidia');
    assert.ok(harness.cooldowns.has('gemini'));
    assert.equal(harness.logs[0].reason, '429');
    assert.equal(harness.logs[1].reason, 'ok');

    // Second call with DIFFERENT balance version (cache miss) must skip Gemini due to cooldown
    const harness2 = makeDeps({
      isProviderInCooldown: harness.deps.isProviderInCooldown,
      async callProvider(provider) {
        calledProviders.push(`call2:${provider}`);
        return {
          ok: true,
          rawText: JSON.stringify({ overview: 'Nice trip, M1 and M2 — C1 friends all set!' }),
          durationMs: 300,
        };
      },
    });
    await ai.orchestrateAiSummary({
      balanceVersion: 'v2',
      codeLines,
      isAllSettled: false,
      spec,
      config: defaultConfig,
      deps: harness2.deps,
    });
    assert.deepEqual(calledProviders.slice(2), ['call2:nvidia']);
    assert.equal(harness2.logs[0].reason, 'cooldown');
  });

  it('Gemini timeout, bad JSON, and wrong placeholder all fall back cleanly to NVIDIA', async () => {
    for (const fakeGemini of [
      { ok: false, reason: 'timeout', durationMs: 8000 },
      { ok: true, rawText: 'not-json', durationMs: 200 },
      { ok: true, rawText: JSON.stringify({ overview: 'Wrong M9 for C1.' }), durationMs: 200 },
    ]) {
      const harness = makeDeps({
        async callProvider(provider) {
          if (provider === 'gemini') return fakeGemini;
          return {
            ok: true,
            rawText: JSON.stringify({ overview: 'Happy trip, M1 and M2 — C1 crew ready!' }),
            durationMs: 300,
          };
        },
      });
      const res = await ai.orchestrateAiSummary({
        balanceVersion: 'v1',
        codeLines,
        isAllSettled: false,
        spec,
        config: defaultConfig,
        deps: harness.deps,
      });
      assert.equal(res.source, 'ai');
      assert.equal(res.provider, 'nvidia');
    }
  });

  it('both providers down -> returns code summary and NEVER caches fallback', async () => {
    const harness = makeDeps({
      async callProvider() {
        return { ok: false, reason: 'http_error', durationMs: 100 };
      },
    });

    const res = await ai.orchestrateAiSummary({
      balanceVersion: 'v1',
      codeLines,
      isAllSettled: false,
      spec,
      config: defaultConfig,
      deps: harness.deps,
    });

    assert.equal(res.source, 'code');
    assert.equal(res.overviewText, null);
    assert.deepEqual(res.codeLines, codeLines);
    assert.equal(harness.getCached(), null);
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
