-- Trip Room — Phase 4 Real Database RLS, Idempotency, Version Lock & History Verification
-- Run in Supabase SQL Editor. Wrapped in BEGIN ... ROLLBACK (zero test data persists).

BEGIN;

DO $$
DECLARE
  user_a uuid := '51111111-1111-4111-8111-111111111111';
  user_b uuid := '52222222-2222-4222-8222-222222222222';
  user_c uuid := '53333333-3333-4333-8333-333333333333';
  user_out uuid := '54444444-4444-4444-8444-444444444444';
  v_trip public.trips;
  v_inv uuid;
  v_res jsonb;
  v_res2 jsonb;
  v_exp_id uuid;
  v_kitty_id uuid;
  v_count int;
  v_hist jsonb;
BEGIN
  INSERT INTO auth.users (id, aud, role, email) VALUES
    (user_a, 'authenticated', 'authenticated', 'ex_a@example.test'),
    (user_b, 'authenticated', 'authenticated', 'ex_b@example.test'),
    (user_c, 'authenticated', 'authenticated', 'ex_c@example.test'),
    (user_out, 'authenticated', 'authenticated', 'ex_out@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (user_a, 'ex_alice_t', 'Alice'),
    (user_b, 'ex_bob_t', 'Bob'),
    (user_c, 'ex_carol_t', 'Carol'),
    (user_out, 'ex_out_t', 'Outsider');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  v_trip := public.create_trip('Spiti Road Trip', 'trip', DATE '2027-03-01', DATE '2027-03-08');

  INSERT INTO public.trip_invitations (trip_id, inviter_id, invitee_id) VALUES (v_trip.id, user_a, user_b) RETURNING id INTO v_inv;
  PERFORM set_config('request.jwt.claim.sub', user_b::text, true);
  PERFORM public.respond_to_trip_invitation(v_inv, true);

  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  INSERT INTO public.trip_invitations (trip_id, inviter_id, invitee_id) VALUES (v_trip.id, user_a, user_c) RETURNING id INTO v_inv;
  PERFORM set_config('request.jwt.claim.sub', user_c::text, true);
  PERFORM public.respond_to_trip_invitation(v_inv, true);

  -- 1. Bad split sum must fail atomically
  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  BEGIN
    PERFORM public.create_expense(
      v_trip.id, 'Bad split', 1000, 'member', user_a, NULL, DATE '2027-03-01', 'custom',
      jsonb_build_array(
        jsonb_build_object('user_id', user_a, 'amount_paise', 500),
        jsonb_build_object('user_id', user_b, 'amount_paise', 499)
      ),
      'req-bad'
    );
    RAISE EXCEPTION 'FAIL: split sum mismatch must raise';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%SPLITS_SUM_MISMATCH%' THEN RAISE; END IF;
  END;

  -- 2. Idempotent create_expense with client_request_id
  v_res := public.create_expense(
    v_trip.id, 'Fuel', 10000, 'member', user_a, NULL, DATE '2027-03-02', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', user_a, 'amount_paise', 3334),
      jsonb_build_object('user_id', user_b, 'amount_paise', 3333),
      jsonb_build_object('user_id', user_c, 'amount_paise', 3333)
    ),
    'req-fuel-1'
  );
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: create_expense should succeed';
  v_exp_id := (v_res->'expense'->>'id')::uuid;

  v_res2 := public.create_expense(
    v_trip.id, 'Fuel', 10000, 'member', user_a, NULL, DATE '2027-03-02', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', user_a, 'amount_paise', 3334),
      jsonb_build_object('user_id', user_b, 'amount_paise', 3333),
      jsonb_build_object('user_id', user_c, 'amount_paise', 3333)
    ),
    'req-fuel-1'
  );
  ASSERT (v_res2->>'idempotent_replay')::boolean = true, 'FAIL: retry with same client_request_id must replay';
  ASSERT (v_res2->'expense'->>'id')::uuid = v_exp_id, 'FAIL: idempotent replay must return original expense';

  -- 3. Optimistic version lock: Bob updates (v1 -> v2); Alice's stale v1 update fails with VERSION_CONFLICT
  PERFORM set_config('request.jwt.claim.sub', user_b::text, true);
  v_res := public.update_expense(
    v_exp_id, 1, 'Diesel Fuel', 12000, 'member', user_a, NULL, DATE '2027-03-02', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', user_a, 'amount_paise', 4000),
      jsonb_build_object('user_id', user_b, 'amount_paise', 4000),
      jsonb_build_object('user_id', user_c, 'amount_paise', 4000)
    )
  );
  ASSERT (v_res->>'ok')::boolean = true AND (v_res->'expense'->>'version')::int = 2, 'FAIL: Bob update should bump version to 2';

  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  v_res := public.update_expense(
    v_exp_id, 1, 'Stale edit', 9999, 'member', user_a, NULL, DATE '2027-03-02', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', user_a, 'amount_paise', 9999)
    )
  );
  ASSERT v_res->>'error_code' = 'VERSION_CONFLICT', 'FAIL: stale update must return VERSION_CONFLICT';
  ASSERT v_res->'latest'->>'title' = 'Diesel Fuel', 'FAIL: conflict must return latest record values';

  -- 4. Stale delete rejected; fresh delete succeeds
  v_res := public.delete_expense(v_exp_id, 1);
  ASSERT v_res->>'error_code' = 'VERSION_CONFLICT', 'FAIL: stale delete must fail';

  v_res := public.delete_expense(v_exp_id, 2);
  ASSERT (v_res->>'ok')::boolean = true AND (v_res->'expense'->>'version')::int = 3, 'FAIL: delete should bump version to 3';

  -- 5. Leave rule: Carol appears ONLY in a SOFT-DELETED expense split -> MUST still be blocked!
  PERFORM set_config('request.jwt.claim.sub', user_c::text, true);
  v_res := public.leave_trip(v_trip.id);
  ASSERT v_res->>'error_code' = 'HAS_FINANCE_RECORDS',
    'FAIL: member in soft-deleted expense split must NOT be allowed to leave (it can be restored)';

  -- 6. Restore expense (v3 -> v4)
  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  v_res := public.restore_expense(v_exp_id, 3);
  ASSERT (v_res->>'ok')::boolean = true AND (v_res->'expense'->>'version')::int = 4, 'FAIL: restore should bump version to 4';

  -- 7. Kitty contribution + kitty-paid expense exceeding kitty (negative balance allowed)
  v_res := public.create_kitty_contribution(v_trip.id, user_b, user_a, 5000, DATE '2027-03-01', 'Initial kitty', 'kitty-1');
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: kitty contribution should succeed';
  v_kitty_id := (v_res->'contribution'->>'id')::uuid;

  v_res := public.create_expense(
    v_trip.id, 'Homestay', 9000, 'kitty', NULL, user_a, DATE '2027-03-03', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', user_a, 'amount_paise', 4500),
      jsonb_build_object('user_id', user_b, 'amount_paise', 4500)
    ),
    'req-stay-1'
  );
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: kitty expense exceeding balance should succeed (UI warns negative)';

  -- 8. Tamper-proof history: authenticated members CANNOT insert/update/delete finance_history
  SELECT new_value INTO v_hist FROM public.finance_history WHERE entity_id = v_exp_id ORDER BY id ASC LIMIT 1;
  ASSERT v_hist->>'paid_by_name' = 'Alice', 'FAIL: history snapshot must preserve display name';

  BEGIN
    UPDATE public.finance_history SET actor_name = 'Tampered' WHERE entity_id = v_exp_id;
    RAISE EXCEPTION 'FAIL: member must NOT be able to alter finance_history';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    DELETE FROM public.finance_history WHERE entity_id = v_exp_id;
    RAISE EXCEPTION 'FAIL: member must NOT be able to delete finance_history';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 9. Outsider cannot read expenses, splits, kitty, or history
  PERFORM set_config('request.jwt.claim.sub', user_out::text, true);
  SELECT count(*) INTO v_count FROM public.expenses WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: outsider must not read expenses';
  SELECT count(*) INTO v_count FROM public.expense_splits WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: outsider must not read expense_splits';
  SELECT count(*) INTO v_count FROM public.kitty_contributions WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: outsider must not read kitty_contributions';
  SELECT count(*) INTO v_count FROM public.finance_history WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: outsider must not read finance_history';

  -- 10. Realtime publication check
  SELECT count(*) INTO v_count FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
      AND tablename IN ('expenses', 'expense_splits', 'kitty_contributions');
  ASSERT v_count = 3, 'FAIL: all 3 Phase 4 tables must be in supabase_realtime';

  ASSERT v_kitty_id IS NOT NULL, 'Expected kitty contribution created';
  RAISE NOTICE 'ALL PHASE 4 RLS, VERSION LOCK, IDEMPOTENCY, LEAVE RULE & HISTORY ASSERTIONS PASSED!';
END;
$$;

ROLLBACK;
