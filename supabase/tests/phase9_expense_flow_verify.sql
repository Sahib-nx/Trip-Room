-- Trip Room — Simplified Expense Flow Verification Tests
-- Run in Supabase SQL Editor. Wrapped in BEGIN; ... ROLLBACK; so no test data stays behind.

BEGIN;

DO $$
DECLARE
  v_me uuid := gen_random_uuid();
  v_friend uuid := gen_random_uuid();
  v_trip public.trips;
  v_trip_id uuid;
  v_link public.trip_invite_links;
  v_res jsonb;
  v_exp_id uuid;
  v_stl_id uuid;
  v_split_cnt int;
  v_friend_share bigint;
  v_total bigint;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_me, 'p9_me@example.test'),
    (v_friend, 'p9_friend@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (v_me, 'p9_me', 'Me User'),
    (v_friend, 'p9_friend', 'Friend User');

  -- 1. New trip defaults to equal_all
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_me, 'role', 'authenticated')::text, true);
  v_trip := public.create_trip('P9 Flow Test', 'trip', current_date, current_date + 1);
  v_trip_id := v_trip.id;

  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip_id;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_friend, 'role', 'authenticated')::text, true);
  PERFORM public.join_trip_by_invite_token(v_link.token);

  -- 2. Older APK sends a CUSTOM solo split for ₹3,000 on an equal_all trip -> server MUST enforce equal!
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_me, 'role', 'authenticated')::text, true);
  v_res := public.create_expense(
    v_trip_id, 'Hotel', 300000, 'member', v_me, NULL, current_date, 'custom',
    jsonb_build_array(jsonb_build_object('user_id', v_me, 'amount_paise', 300000)),
    'p9-exp-3000', false
  );
  v_exp_id := (v_res->'expense'->>'id')::uuid;

  SELECT count(*)::int INTO v_split_cnt FROM public.expense_splits WHERE expense_id = v_exp_id;
  SELECT amount_paise INTO v_friend_share FROM public.expense_splits WHERE expense_id = v_exp_id AND user_id = v_friend;
  IF v_split_cnt <> 2 OR v_friend_share <> 150000 THEN
    RAISE EXCEPTION 'FAIL: equal_all must override older APK custom/solo split! cnt=%, share=%', v_split_cnt, v_friend_share;
  END IF;

  IF public.get_member_net_balance_paise(v_trip_id, v_friend) <> -150000 THEN
    RAISE EXCEPTION 'FAIL: friend should owe ₹1,500 (-150000), got %', public.get_member_net_balance_paise(v_trip_id, v_friend);
  END IF;

  -- 3. Part payment > expense amount MUST fail
  v_res := public.record_settlement_received(v_trip_id, v_friend, 300001, 'Cash', 'p9-stl-over', v_exp_id);
  IF v_res->>'error_code' <> 'PART_EXCEEDS_EXPENSE' THEN
    RAISE EXCEPTION 'FAIL: part > expense should return PART_EXCEEDS_EXPENSE, got %', v_res;
  END IF;

  -- 4. Friend gives ₹1,500 cash (idempotent replay check) -> balances 0, total STILL ₹3,000!
  v_res := public.record_settlement_received(v_trip_id, v_friend, 150000, 'Cash (part)', 'p9-stl-1500', v_exp_id);
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: cash payment failed: %', v_res;
  END IF;
  v_stl_id := (v_res->'settlement'->>'id')::uuid;

  v_res := public.record_settlement_received(v_trip_id, v_friend, 150000, 'Cash (part)', 'p9-stl-1500', v_exp_id);
  IF coalesce((v_res->>'idempotent_replay')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: duplicate retry must replay idempotently: %', v_res;
  END IF;

  IF public.get_member_net_balance_paise(v_trip_id, v_me) <> 0
     OR public.get_member_net_balance_paise(v_trip_id, v_friend) <> 0 THEN
    RAISE EXCEPTION 'FAIL: both balances should be 0 after ₹1,500 cash!';
  END IF;

  SELECT sum(amount_paise) INTO v_total FROM public.expenses WHERE trip_id = v_trip_id AND deleted_at IS NULL;
  IF v_total <> 300000 THEN
    RAISE EXCEPTION 'FAIL: total spent must remain 300000, got %', v_total;
  END IF;

  -- 5. Friend cannot cancel a cash payment recorded by me; I can cancel it
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_friend, 'role', 'authenticated')::text, true);
  v_res := public.cancel_recorded_cash_settlement(v_stl_id);
  IF v_res->>'error_code' <> 'NOT_RECORDED_BY_RECEIVER' THEN
    RAISE EXCEPTION 'FAIL: friend must not cancel payment recorded by me, got %', v_res;
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_me, 'role', 'authenticated')::text, true);
  v_res := public.cancel_recorded_cash_settlement(v_stl_id);
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: receiver who recorded cash should cancel cleanly, got %', v_res;
  END IF;
  IF public.get_member_net_balance_paise(v_trip_id, v_friend) <> -150000 THEN
    RAISE EXCEPTION 'FAIL: balance should revert to -150000 after cancelling cash payment!';
  END IF;

  -- 6. Existing per_expense trip must stay untouched even when editing an expense!
  v_trip := public.create_trip('P9 Legacy Trip', 'trip', current_date, current_date + 1, 'per_expense');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_friend, 'role', 'authenticated')::text, true);
  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip.id;
  PERFORM public.join_trip_by_invite_token(v_link.token);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_me, 'role', 'authenticated')::text, true);
  v_res := public.create_expense(
    v_trip.id, 'Legacy Solo', 50000, 'member', v_me, NULL, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_me, 'amount_paise', 50000)),
    'p9-legacy-1', false
  );
  v_exp_id := (v_res->'expense'->>'id')::uuid;
  SELECT count(*)::int INTO v_split_cnt FROM public.expense_splits WHERE expense_id = v_exp_id;
  IF v_split_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: per_expense trip must NOT auto-convert! got % splits', v_split_cnt;
  END IF;

  RAISE NOTICE 'ALL PHASE 9 SIMPLIFIED EXPENSE FLOW DB TESTS PASSED!';
END;
$$;

ROLLBACK;
