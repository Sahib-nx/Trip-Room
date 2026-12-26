-- Trip Room — Phase 8: AI Balance Summary (Config, Cache, Cooldown, Rate Limits, Non-PII Logs)
-- New migration only (old migrations untouched). Backwards-compatible with older APKs.
--
-- Privacy & security:
--   - Secrets (GEMINI_API_KEY, NVIDIA_API_KEY) live ONLY in Supabase Edge Function secrets.
--   - ai_summary_logs stores NO names, emails, UPI IDs, expense titles, or prompts.
--   - ai_summary_cache caches ONLY verified AI overviews (never code fallbacks).
--   - Cache hits and all-settled responses never consume rate-limit quota.

-- ============================================================================
-- 1. Server-side AI configuration (change models/order/limits without app update)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_config (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider_order text[] NOT NULL DEFAULT ARRAY['gemini', 'nvidia'],
  gemini_model text NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  nvidia_model text NOT NULL DEFAULT 'nvidia/nemotron-3.5-lightning-30b-a3b',
  gemini_timeout_ms int NOT NULL DEFAULT 8000,
  nvidia_timeout_ms int NOT NULL DEFAULT 12000,
  gemini_cooldown_seconds int NOT NULL DEFAULT 300,
  user_per_minute_limit int NOT NULL DEFAULT 5,
  user_daily_limit int NOT NULL DEFAULT 20,
  global_daily_limit int NOT NULL DEFAULT 200,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.ai_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.ai_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_config FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 2. Provider cooldown state (e.g. skip Gemini briefly after 429)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_provider_state (
  provider text PRIMARY KEY,
  cooldown_until timestamptz NULL,
  last_error_reason text NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_provider_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_provider_state FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 3. AI overview cache (strictly verified AI outputs; NEVER caches fallbacks)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_summary_cache (
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  balance_version text NOT NULL,
  overview_text text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (trip_id, balance_version)
);

CREATE INDEX IF NOT EXISTS ai_summary_cache_trip_time_idx
  ON public.ai_summary_cache (trip_id, created_at DESC);

ALTER TABLE public.ai_summary_cache ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.ai_summary_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_summary_cache TO authenticated;

DROP POLICY IF EXISTS "ai_summary_cache_select_member" ON public.ai_summary_cache;
CREATE POLICY "ai_summary_cache_select_member"
  ON public.ai_summary_cache
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

-- ============================================================================
-- 4. Rate limits (per-user minute, per-user daily, global daily)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_rate_limit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  usage_date date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_rate_limit_user_time_idx
  ON public.ai_rate_limit_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ai_rate_limit_date_idx
  ON public.ai_rate_limit_events (usage_date);

ALTER TABLE public.ai_rate_limit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_rate_limit_events FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. Non-PII diagnostic logs (NO names, UPI IDs, emails, titles, or prompts)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_summary_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id uuid NULL REFERENCES public.trips(id) ON DELETE SET NULL,
  provider text NOT NULL,
  model text NOT NULL,
  reason text NOT NULL,
  duration_ms int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_summary_logs_time_idx
  ON public.ai_summary_logs (created_at DESC);

ALTER TABLE public.ai_summary_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_summary_logs FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 6. Atomic rate-limit helper (service_role only — invoked by Edge Function)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.consume_ai_rate_limit(
  p_user_id uuid,
  p_per_minute_limit int,
  p_user_daily_limit int,
  p_global_daily_limit int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_min_count int;
  v_user_day_count int;
  v_global_day_count int;
BEGIN
  -- Prune old entries beyond 2 days opportunistically
  DELETE FROM public.ai_rate_limit_events WHERE usage_date < v_today - 2;

  SELECT count(*)::int INTO v_min_count
  FROM public.ai_rate_limit_events
  WHERE user_id = p_user_id
    AND created_at >= now() - interval '1 minute';

  IF v_min_count >= p_per_minute_limit THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'USER_MINUTE_LIMIT');
  END IF;

  SELECT count(*)::int INTO v_user_day_count
  FROM public.ai_rate_limit_events
  WHERE user_id = p_user_id
    AND usage_date = v_today;

  IF v_user_day_count >= p_user_daily_limit THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'USER_DAILY_LIMIT');
  END IF;

  SELECT count(*)::int INTO v_global_day_count
  FROM public.ai_rate_limit_events
  WHERE usage_date = v_today;

  IF v_global_day_count >= p_global_daily_limit THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'GLOBAL_DAILY_LIMIT');
  END IF;

  INSERT INTO public.ai_rate_limit_events (user_id, usage_date)
  VALUES (p_user_id, v_today);

  RETURN jsonb_build_object('allowed', true);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_rate_limit(uuid, int, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ai_rate_limit(uuid, int, int, int) TO service_role;
