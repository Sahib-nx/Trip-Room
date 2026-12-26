-- Trip Room — Phase 5B Database Verification Tests (Split Style + All 4 Fixes)
-- Run in Supabase SQL Editor. Wrapped in BEGIN; ... ROLLBACK; so no test data persists.

BEGIN;

DO $$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_bob uuid := gen_random_uuid();
  v_charlie uuid := gen_random_uuid();
  v_trip public.trips;
  v_trip_id uuid;
  v_link public.trip_invite_links;
  v_res jsonb;
  v_exp_shared_id uuid;
  v_exp_personal_id uuid;
  v_exp_custom_id uuid;
  v_exp_departed_id uuid;
  v_hist_count int;
  v_cnt int;
  v_sum bigint;
BEGIN
  -- Seed 3 auth users + profiles
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'phase5b_admin@example.test'),
    (v_bob, 'phase5b_bob@example.test'),
    (v_charlie, 'phase5b_charlie@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (v_admin, 'p5b_admin', 'Admin User'),
    (v_bob, 'p5b_bob', 'Bob User'),
    (v_charlie, 'p5b_charlie', 'Charlie User');

  -- 1. New trip defaults to equal_all
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_trip := public.create_trip('Phase5B Test Trip', 'trek', current_date, current_date + 2);
  v_trip_id := v_trip.id;
  IF v_trip.split_style <> 'equal_all' THEN
    RAISE EXCEPTION 'FAIL: new trip should default to equal_all, got %', v_trip.split_style;
  END IF;

  -- Switch to per_expense to verify custom/personal/switch behavior
  v_res := public.set_trip_split_style(v_trip_id, 'per_expense');
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: admin should switch to per_expense, got %', v_res;
  END IF;

  -- 2. Fix #3: Kitty expense cannot be marked personal
  v_res := public.create_expense(
    v_trip_id, 'Kitty Personal Fail', 10000, 'kitty', NULL, v_admin, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_admin, 'amount_paise', 10000)),
    'k-personal-1', true
  );
  IF v_res->>'error_code' <> 'KITTY_CANNOT_BE_PERSONAL' THEN
    RAISE EXCEPTION 'FAIL: kitty personal should return KITTY_CANNOT_BE_PERSONAL, got %', v_res;
  END IF;

  -- Create a member-paid personal expense (₹200)
  v_res := public.create_expense(
    v_trip_id, 'Personal Coffee', 20000, 'member', v_admin, NULL, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_admin, 'amount_paise', 20000)),
    'p-exp-1', true
  );
  v_exp_personal_id := (v_res->'expense'->>'id')::uuid;

  -- 3. Fix #1: Omitting p_is_personal (older APK) on update_expense MUST keep is_personal = true
  v_res := public.update_expense(
    v_exp_personal_id, 1, 'Personal Coffee Renamed', 20000, 'member', v_admin, NULL, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_admin, 'amount_paise', 20000))
  );
  IF coalesce((v_res->'expense'->>'is_personal')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: omitting p_is_personal must keep existing true value, got %', v_res;
  END IF;

  -- Switching a personal expense to kitty without p_is_personal must fail safely
  v_res := public.update_expense(
    v_exp_personal_id, 2, 'Personal Coffee Kitty', 20000, 'kitty', NULL, v_admin, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_admin, 'amount_paise', 20000))
  );
  IF v_res->>'error_code' <> 'KITTY_CANNOT_BE_PERSONAL' THEN
    RAISE EXCEPTION 'FAIL: switching personal->kitty without flag must reject, got %', v_res;
  END IF;

  -- Add ₹3,000 shared-eligible (currently solo) expense by admin
  v_res := public.create_expense(
    v_trip_id, 'Tent', 300000, 'member', v_admin, NULL, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_admin, 'amount_paise', 300000)),
    's-exp-1', false
  );
  v_exp_shared_id := (v_res->'expense'->>'id')::uuid;

  -- Add Bob to trip
  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip_id;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  v_res := public.join_trip_by_invite_token(v_link.token);
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: bob failed to join: %', v_res;
  END IF;

  -- Bob cannot change split style (non-admin)
  v_res := public.set_trip_split_style(v_trip_id, 'equal_all');
  IF v_res->>'error_code' <> 'NOT_TRIP_ADMIN' THEN
    RAISE EXCEPTION 'FAIL: non-admin must get NOT_TRIP_ADMIN, got %', v_res;
  END IF;

  -- Bob adds ₹300 solo expense
  v_res := public.create_expense(
    v_trip_id, 'Food', 30000, 'member', v_bob, NULL, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_bob, 'amount_paise', 30000)),
    'b-exp-1', false
  );

  -- Admin adds a custom-split expense (₹1,000: admin ₹700, bob ₹300)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res := public.create_expense(
    v_trip_id, 'Custom Gear', 100000, 'member', v_admin, NULL, current_date, 'custom',
    jsonb_build_array(
      jsonb_build_object('user_id', v_admin, 'amount_paise', 70000),
      jsonb_build_object('user_id', v_bob, 'amount_paise', 30000)
    ),
    'c-exp-1', false
  );
  v_exp_custom_id := (v_res->'expense'->>'id')::uuid;

  -- 4. Switch trip to equal_all: Tent & Food recompute; Personal & Custom untouched; Fix #4 logged!
  v_res := public.set_trip_split_style(v_trip_id, 'equal_all');
  IF (v_res->'stats'->>'recomputed_count')::int <> 2 THEN
    RAISE EXCEPTION 'FAIL: expected 2 recomputed expenses, got %', v_res;
  END IF;
  IF (v_res->'stats'->>'skipped_custom_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: expected 1 skipped custom expense, got %', v_res;
  END IF;
  IF (v_res->'stats'->>'skipped_personal_count')::int <> 1 THEN
    RAISE EXCEPTION 'FAIL: expected 1 skipped personal expense, got %', v_res;
  END IF;

  -- Verify custom split was NOT rewritten (bob still 30000)
  SELECT amount_paise INTO v_sum FROM public.expense_splits
  WHERE expense_id = v_exp_custom_id AND user_id = v_bob;
  IF v_sum <> 30000 THEN
    RAISE EXCEPTION 'FAIL: custom split was modified! expected 30000, got %', v_sum;
  END IF;

  -- Verify personal expense stayed solo (1 row)
  SELECT count(*)::int INTO v_cnt FROM public.expense_splits WHERE expense_id = v_exp_personal_id;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: personal expense should still have 1 split, got %', v_cnt;
  END IF;

  -- Verify net balances:
  -- Shared equal (Tent 3000 + Food 300 = 3300 -> 1650 each): admin +1350, bob -1350
  -- Custom (1000 paid by admin; admin 700, bob 300): admin +300, bob -300
  -- Total: admin +165000, bob -165000
  IF public.get_member_net_balance_paise(v_trip_id, v_admin) <> 165000 THEN
    RAISE EXCEPTION 'FAIL: unexpected admin net balance %', public.get_member_net_balance_paise(v_trip_id, v_admin);
  END IF;

  -- Verify Fix #4: auto_reason recorded in finance_history
  SELECT count(*)::int INTO v_hist_count
  FROM public.finance_history
  WHERE trip_id = v_trip_id
    AND entity_id = v_exp_shared_id
    AND new_value->>'auto_reason' = 'split_style_changed_to_equal_all';
  IF v_hist_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: expected 1 auto history row for Tent, got %', v_hist_count;
  END IF;

  -- 5. Fix #2: Departed member history stays frozen!
  -- Simulate Bob leaving with a zero-sum historical expense (already settled by Bob).
  v_res := public.create_expense(
    v_trip_id, 'Departed Frozen Test', 10000, 'member', v_admin, NULL, current_date, 'equal',
    jsonb_build_array(jsonb_build_object('user_id', v_admin, 'amount_paise', 10000)),
    'dep-exp-1', false
  );
  v_exp_departed_id := (v_res->'expense'->>'id')::uuid;

  -- Bob pays admin ₹1700 cash? Better: delete Bob directly ONLY in this test rollback
  -- after settling balance = 0 via confirmed payment.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM public.record_settlement_received(v_trip_id, v_bob, 170000, 'Cash', 'stl-bob-zero');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  v_res := public.leave_trip(v_trip_id);
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: bob should be able to leave at 0 balance, got %', v_res;
  END IF;

  -- Charlie joins the equal_all trip AFTER Bob left!
  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip_id;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_charlie, 'role', 'authenticated')::text, true);
  v_res := public.join_trip_by_invite_token(v_link.token);
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: charlie failed to join: %', v_res;
  END IF;

  -- Bob's share on Departed Frozen Test MUST STILL EXIST and remain unchanged (5000 paise)!
  SELECT amount_paise INTO v_sum FROM public.expense_splits
  WHERE expense_id = v_exp_departed_id AND user_id = v_bob;
  IF v_sum IS DISTINCT FROM 5000 THEN
    RAISE EXCEPTION 'FAIL: departed member Bob share was altered/removed! expected 5000, got %', v_sum;
  END IF;

  -- Charlie must NOT have been added to Bob's frozen expense!
  SELECT count(*)::int INTO v_cnt FROM public.expense_splits
  WHERE expense_id = v_exp_departed_id AND user_id = v_charlie;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FAIL: charlie should not be added to frozen expense with departed member!';
  END IF;

  -- 6. Ended trip blocks set_trip_split_style
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM public.end_trip(v_trip_id);
  v_res := public.set_trip_split_style(v_trip_id, 'per_expense');
  IF v_res->>'error_code' <> 'TRIP_ENDED' THEN
    RAISE EXCEPTION 'FAIL: ended trip must block split style switch, got %', v_res;
  END IF;

  RAISE NOTICE 'ALL PHASE 5B SPLIT STYLE TESTS PASSED!';
END;
$$;

ROLLBACK;
