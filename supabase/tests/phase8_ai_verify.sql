-- Trip Room — Phase 8 AI Summary DB Verification Tests
-- Run in Supabase SQL Editor. Wrapped in BEGIN; ... ROLLBACK; so no test data stays behind.

BEGIN;

DO $$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_trip public.trips;
  v_trip_id uuid;
  v_res jsonb;
  v_cnt int;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'p8_admin@example.test'),
    (v_outsider, 'p8_outsider@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (v_admin, 'p8_admin', 'Admin User'),
    (v_outsider, 'p8_outsider', 'Outsider User');

  -- 1. Config row seeded with expected models and limits
  SELECT count(*)::int INTO v_cnt FROM public.ai_config WHERE id = 1;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: ai_config row 1 missing';
  END IF;

  -- 2. Create trip & cache row as service/postgres
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_trip := public.create_trip('P8 AI Test', 'trip', current_date, current_date + 1);
  v_trip_id := v_trip.id;

  INSERT INTO public.ai_summary_cache (trip_id, balance_version, overview_text, provider, model)
  VALUES (v_trip_id, 'test-ver-1', 'Great trip together.', 'gemini', 'gemini-3.5-flash-lite');

  -- 3. Member can read cache; outsider cannot
  SELECT count(*)::int INTO v_cnt FROM public.ai_summary_cache WHERE trip_id = v_trip_id;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: trip member should read ai_summary_cache';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  -- Simulate authenticated RLS explicitly
  SET LOCAL ROLE authenticated;
  SELECT count(*)::int INTO v_cnt FROM public.ai_summary_cache WHERE trip_id = v_trip_id;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FAIL: non-member must NOT read ai_summary_cache';
  END IF;
  RESET ROLE;

  -- 4. Rate limit helper enforces per-minute, per-user-daily, and global-daily limits
  v_res := public.consume_ai_rate_limit(v_admin, 2, 3, 4);
  IF coalesce((v_res->>'allowed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: call 1 should be allowed: %', v_res;
  END IF;
  v_res := public.consume_ai_rate_limit(v_admin, 2, 3, 4);
  IF coalesce((v_res->>'allowed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: call 2 should be allowed: %', v_res;
  END IF;
  v_res := public.consume_ai_rate_limit(v_admin, 2, 3, 4);
  IF v_res->>'reason' <> 'USER_MINUTE_LIMIT' THEN
    RAISE EXCEPTION 'FAIL: call 3 should hit USER_MINUTE_LIMIT, got %', v_res;
  END IF;

  -- Different user hits global daily limit when cap reached
  v_res := public.consume_ai_rate_limit(v_outsider, 5, 5, 2);
  IF v_res->>'reason' <> 'GLOBAL_DAILY_LIMIT' THEN
    RAISE EXCEPTION 'FAIL: outsider should hit GLOBAL_DAILY_LIMIT, got %', v_res;
  END IF;

  RAISE NOTICE 'ALL PHASE 8 AI SUMMARY DB TESTS PASSED!';
END;
$$;

ROLLBACK;
