import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Identical logic as src/features/balances/aiSummaryLogic.ts (parity tested in scripts/phase8.test.mjs).
import {
  buildAnonymizedOverviewSpec,
  buildCodeSummaryLines,
  computeBalanceVersion,
  orchestrateAiSummary,
  type AiProviderId,
  type ProviderCallResult,
} from './shared.ts';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function simplifyBalancesServer(balancesByUserId: Record<string, number>) {
  const debtors: { userId: string; remaining: number }[] = [];
  const creditors: { userId: string; remaining: number }[] = [];
  for (const [userId, raw] of Object.entries(balancesByUserId)) {
    const v = Math.trunc(raw);
    if (v < 0) debtors.push({ userId, remaining: -v });
    else if (v > 0) creditors.push({ userId, remaining: v });
  }
  const sortFn = (a: { userId: string; remaining: number }, b: { userId: string; remaining: number }) =>
    b.remaining !== a.remaining ? b.remaining - a.remaining : cmp(a.userId, b.userId);
  const transfers: { fromUserId: string; toUserId: string; amountPaise: number }[] = [];
  while (debtors.length > 0 && creditors.length > 0) {
    debtors.sort(sortFn);
    creditors.sort(sortFn);
    const d = debtors[0];
    const c = creditors[0];
    const amt = Math.min(d.remaining, c.remaining);
    if (amt > 0) transfers.push({ fromUserId: d.userId, toUserId: c.userId, amountPaise: amt });
    d.remaining -= amt;
    c.remaining -= amt;
    if (d.remaining === 0) debtors.shift();
    if (c.remaining === 0) creditors.shift();
  }
  return transfers;
}

async function callGemini(
  apiKey: string,
  model: string,
  prompt: string,
  timeoutMs: number
): Promise<ProviderCallResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Official Gemini REST API: x-goog-api-key header, responseJsonSchema, NO temperature/top_p/top_k.
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: {
            type: 'object',
            properties: {
              overview: { type: 'string' },
            },
            required: ['overview'],
            additionalProperties: false,
          },
        },
      }),
    });

    const durationMs = Date.now() - started;
    if (res.status === 429) return { ok: false, reason: '429', durationMs };
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'auth_error', durationMs };
    if (!res.ok) return { ok: false, reason: 'http_error', durationMs };

    const json = await res.json();
    const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    return { ok: true, rawText, durationMs };
  } catch (err) {
    const durationMs = Date.now() - started;
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return { ok: false, reason: isAbort ? 'timeout' : 'http_error', durationMs };
  } finally {
    clearTimeout(timer);
  }
}

async function callNvidia(
  apiKey: string,
  model: string,
  prompt: string,
  timeoutMs: number
): Promise<ProviderCallResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Official NVIDIA NIM OpenAI-compatible API with thinking disabled.
    const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 180,
        chat_template_kwargs: { enable_thinking: false },
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'trip_overview',
            strict: true,
            schema: {
              type: 'object',
              properties: { overview: { type: 'string' } },
              required: ['overview'],
              additionalProperties: false,
            },
          },
        },
      }),
    });

    const durationMs = Date.now() - started;
    if (res.status === 429) return { ok: false, reason: '429', durationMs };
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'auth_error', durationMs };
    if (!res.ok) return { ok: false, reason: 'http_error', durationMs };

    const json = await res.json();
    const rawText = json?.choices?.[0]?.message?.content ?? '';
    return { ok: true, rawText, durationMs };
  } catch (err) {
    const durationMs = Date.now() - started;
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return { ok: false, reason: isAbort ? 'timeout' : 'http_error', durationMs };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const authHeader = req.headers.get('Authorization') ?? '';

  if (!authHeader) {
    return jsonResponse({ error: 'Missing Authorization header' }, 401);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return jsonResponse({ error: 'Not authenticated' }, 401);
  }
  const callerId = userData.user.id;

  let body: { tripId?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  const tripId = typeof body?.tripId === 'string' ? body.tripId.trim() : '';
  if (!tripId) {
    return jsonResponse({ error: 'tripId is required' }, 400);
  }

  const admin = createClient(supabaseUrl, serviceKey);

  // Strictly verify trip membership on the server.
  const { data: memberRow } = await admin
    .from('trip_members')
    .select('user_id')
    .eq('trip_id', tripId)
    .eq('user_id', callerId)
    .maybeSingle();

  if (!memberRow) {
    return jsonResponse({ error: 'Forbidden: not a trip member' }, 403);
  }

  // Load canonical trip data (parallel fetches)
  const [tripRes, membersRes, expensesRes, splitsRes, kittyRes, settlementsRes, configRes] =
    await Promise.all([
      admin.from('trips').select('id, split_style, ended_at').eq('id', tripId).single(),
      admin.from('trip_members').select('user_id').eq('trip_id', tripId),
      admin
        .from('expenses')
        .select('id, version, amount_paise, payment_source, paid_by, kitty_holder_id, is_personal, split_mode, deleted_at')
        .eq('trip_id', tripId)
        .is('deleted_at', null),
      admin.from('expense_splits').select('expense_id, user_id, amount_paise').eq('trip_id', tripId),
      admin
        .from('kitty_contributions')
        .select('id, version, contributor_id, holder_id, amount_paise, deleted_at')
        .eq('trip_id', tripId)
        .is('deleted_at', null),
      admin
        .from('settlements')
        .select('id, status, from_user_id, to_user_id, amount_paise')
        .eq('trip_id', tripId),
      admin.from('ai_config').select('*').eq('id', 1).maybeSingle(),
    ]);

  if (tripRes.error || !tripRes.data) {
    return jsonResponse({ error: 'Trip not found' }, 404);
  }

  const memberIds = (membersRes.data ?? []).map((m) => m.user_id);
  const allParticipantIds = new Set<string>(memberIds);
  for (const e of expensesRes.data ?? []) {
    if (e.paid_by) allParticipantIds.add(e.paid_by);
    if (e.kitty_holder_id) allParticipantIds.add(e.kitty_holder_id);
  }
  for (const s of splitsRes.data ?? []) allParticipantIds.add(s.user_id);
  for (const k of kittyRes.data ?? []) {
    allParticipantIds.add(k.contributor_id);
    allParticipantIds.add(k.holder_id);
  }
  for (const st of settlementsRes.data ?? []) {
    allParticipantIds.add(st.from_user_id);
    allParticipantIds.add(st.to_user_id);
  }

  const { data: profileRows } = await admin
    .from('profiles')
    .select('id, display_name')
    .in('id', [...allParticipantIds]);

  const nameMap = new Map<string, string>();
  for (const p of profileRows ?? []) nameMap.set(p.id, p.display_name);
  const getName = (id: string) => nameMap.get(id) ?? 'Member';

  const splitsByExp = new Map<string, { user_id: string; amount_paise: number }[]>();
  for (const s of splitsRes.data ?? []) {
    const arr = splitsByExp.get(s.expense_id) ?? [];
    arr.push({ user_id: s.user_id, amount_paise: Number(s.amount_paise) });
    splitsByExp.set(s.expense_id, arr);
  }

  const expensesWithSplits = (expensesRes.data ?? []).map((e) => ({
    ...e,
    amount_paise: Number(e.amount_paise),
    splits: splitsByExp.get(e.id) ?? [],
  }));

  const kittyRows = (kittyRes.data ?? []).map((k) => ({
    ...k,
    amount_paise: Number(k.amount_paise),
  }));

  const settlementRows = (settlementsRes.data ?? []).map((s) => ({
    ...s,
    amount_paise: Number(s.amount_paise),
  }));

  // Compute exact integer-paise net balances on server
  const balances: Record<string, number> = {};
  const add = (id: string | null | undefined, delta: number) => {
    if (!id) return;
    balances[id] = (balances[id] ?? 0) + Math.trunc(delta);
  };
  for (const id of memberIds) add(id, 0);

  let tripTotalPaise = 0;
  for (const e of expensesWithSplits) {
    tripTotalPaise += e.amount_paise;
    if (e.payment_source === 'member') add(e.paid_by, e.amount_paise);
    else if (e.payment_source === 'kitty') add(e.kitty_holder_id, e.amount_paise);
    for (const sp of e.splits) add(sp.user_id, -sp.amount_paise);
  }
  for (const k of kittyRows) {
    add(k.contributor_id, k.amount_paise);
    add(k.holder_id, -k.amount_paise);
  }
  for (const s of settlementRows) {
    if (s.status === 'confirmed') {
      add(s.from_user_id, s.amount_paise);
      add(s.to_user_id, -s.amount_paise);
    }
  }

  const transfers = simplifyBalancesServer(balances);
  const pendingSettlements = settlementRows.filter((s) => s.status === 'pending');

  const membersForVersion = memberIds.map((user_id) => ({
    user_id,
    display_name: getName(user_id),
  }));

  const balanceVersion = computeBalanceVersion({
    tripId,
    splitStyle: tripRes.data.split_style ?? 'per_expense',
    endedAt: tripRes.data.ended_at ?? null,
    members: membersForVersion,
    expenses: expensesWithSplits,
    kittyContributions: kittyRows,
    settlements: settlementRows,
  });

  const codeLines = buildCodeSummaryLines({
    tripTotalPaise,
    transfers,
    pendingSettlements,
    getName,
    isEnded: Boolean(tripRes.data.ended_at),
  });

  const spec = buildAnonymizedOverviewSpec({
    members: membersForVersion,
    hasTransfers: transfers.length > 0,
    hasPending: pendingSettlements.length > 0,
    isEnded: Boolean(tripRes.data.ended_at),
  });

  const cfgRow = configRes.data;
  const providerOrder = ((cfgRow?.provider_order as AiProviderId[] | undefined) ?? [
    'gemini',
    'nvidia',
  ]).filter((p): p is AiProviderId => p === 'gemini' || p === 'nvidia');

  const geminiKey = Deno.env.get('GEMINI_API_KEY') ?? '';
  const nvidiaKey = Deno.env.get('NVIDIA_API_KEY') ?? '';

  const result = await orchestrateAiSummary({
    balanceVersion,
    codeLines,
    isAllSettled: transfers.length === 0 && pendingSettlements.length === 0,
    spec,
    config: {
      providerOrder: providerOrder.length > 0 ? providerOrder : ['gemini', 'nvidia'],
      models: {
        gemini: cfgRow?.gemini_model ?? 'gemini-3.5-flash-lite',
        nvidia: cfgRow?.nvidia_model ?? 'nvidia/nemotron-3.5-lightning-30b-a3b',
      },
      timeoutsMs: {
        gemini: Number(cfgRow?.gemini_timeout_ms ?? 8000),
        nvidia: Number(cfgRow?.nvidia_timeout_ms ?? 12000),
      },
      geminiCooldownSeconds: Number(cfgRow?.gemini_cooldown_seconds ?? 300),
    },
    deps: {
      nowMs: () => Date.now(),
      async getCachedOverview() {
        const { data } = await admin
          .from('ai_summary_cache')
          .select('overview_text, provider, model')
          .eq('trip_id', tripId)
          .eq('balance_version', balanceVersion)
          .maybeSingle();
        if (!data) return null;
        return {
          overviewText: data.overview_text,
          provider: data.provider,
          model: data.model,
        };
      },
      async saveCachedOverview(row) {
        await admin.from('ai_summary_cache').upsert({
          trip_id: tripId,
          balance_version: balanceVersion,
          overview_text: row.overviewText,
          provider: row.provider,
          model: row.model,
        });
      },
      async checkAndConsumeRateLimit() {
        const { data, error } = await admin.rpc('consume_ai_rate_limit', {
          p_user_id: callerId,
          p_per_minute_limit: Number(cfgRow?.user_per_minute_limit ?? 5),
          p_user_daily_limit: Number(cfgRow?.user_daily_limit ?? 20),
          p_global_daily_limit: Number(cfgRow?.global_daily_limit ?? 200),
        });
        if (error || !data) return { allowed: false, reason: 'RATE_LIMIT_CHECK_FAILED' };
        return {
          allowed: Boolean(data.allowed),
          reason: typeof data.reason === 'string' ? data.reason : undefined,
        };
      },
      async isProviderInCooldown(provider, nowMs) {
        const { data } = await admin
          .from('ai_provider_state')
          .select('cooldown_until')
          .eq('provider', provider)
          .maybeSingle();
        if (!data?.cooldown_until) return false;
        return new Date(data.cooldown_until).getTime() > nowMs;
      },
      async setProviderCooldown(provider, untilIso, reason) {
        await admin.from('ai_provider_state').upsert({
          provider,
          cooldown_until: untilIso,
          last_error_reason: reason,
          updated_at: new Date().toISOString(),
        });
      },
      async callProvider(provider, model, prompt, timeoutMs) {
        if (provider === 'gemini') {
          if (!geminiKey) return { ok: false, reason: 'auth_error', durationMs: 0 };
          return await callGemini(geminiKey, model, prompt, timeoutMs);
        }
        if (!nvidiaKey) return { ok: false, reason: 'auth_error', durationMs: 0 };
        return await callNvidia(nvidiaKey, model, prompt, timeoutMs);
      },
      async logAttempt(entry) {
        // Strictly NO personal data, NO names, NO amounts, NO prompt!
        await admin.from('ai_summary_logs').insert({
          trip_id: tripId,
          provider: entry.provider,
          model: entry.model,
          reason: entry.reason,
          duration_ms: Math.max(0, Math.round(entry.durationMs)),
        });
      },
    },
  });

  return jsonResponse(result, 200);
});
