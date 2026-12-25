-- Trip Room — Phase 5 Real DB Verification Script
-- Tests:
-- 1. Net balance calculation including kitty deposits & kitty-paid expenses.
-- 2. Receiver-only confirmation (payer CANNOT self-confirm; payer CAN cancel pending).
-- 3. Receiver can record cash payment directly as 'confirmed'.
-- 4. End trip blocks checklist, expense, and kitty writes in the DB; settlements still work!
-- 5. Admin can reopen trip and writes resume.
-- 6. Leave trip blocked on non-zero balance or pending settlement; allowed once settled to 0.
-- 7. Outsider cannot read settlements.
-- Wrapped in BEGIN ... ROLLBACK (zero test data persists).

BEGIN;

DO $$
DECLARE
  u_a uuid := '71111111-1111-4111-8111-111111111111';
  u_b uuid := '72222222-2222-4222-8222-222222222222';
  u_out uuid := '73333333-3333-4333-8333-333333333333';
  v_trip public.trips;
  v_inv uuid;
  v_res jsonb;
  v_s_id uuid;
  v_bal_a bigint;
  v_bal_b bigint;
  v_count int;
  v_item_id uuid;
BEGIN
  INSERT INTO auth.users (id, aud, role, email) VALUES
    (u_a, 'authenticated', 'authenticated', 's_a@example.test'),
    (u_b, 'authenticated', 'authenticated', 's_b@example.test'),
    (u_out, 'authenticated', 'authenticated', 's_out@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (u_a, 's_alice_t', 'Alice'),
    (u_b, 's_bob_t', 'Bob'),
    (u_out, 's_out_t', 'Outsider');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', u_a::text, true);
  v_trip := public.create_trip('Kasol Weekend', 'trip', DATE '2027-04-01', DATE '2027-04-04');

  INSERT INTO public.trip_invitations (trip_id, inviter_id, invitee_id) VALUES (v_trip.id, u_a, u_b) RETURNING id INTO v_inv;
  PERFORM set_config('request.jwt.claim.sub', u_b::text, true);
  PERFORM public.respond_to_trip_invitation(v_inv, true);

  -- Alice pays ₹1000 (100000 paise) split equally -> A: +50000, B: -50000
  PERFORM set_config('request.jwt.claim.sub', u_a::text, true);
  PERFORM public.create_expense(
    v_trip.id, 'Cab', 100000, 'member', u_a, NULL, DATE '2027-04-01', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', u_a, 'amount_paise', 50000),
      jsonb_build_object('user_id', u_b, 'amount_paise', 50000)
    ),
    's-cab-1'
  );

  -- Bob puts ₹200 (20000 paise) into kitty held by Alice -> A: +30000, B: -30000
  PERFORM public.create_kitty_contribution(v_trip.id, u_b, u_a, 20000, DATE '2027-04-01', 'Pool', 's-k-1');

  -- Alice spends ₹100 (10000 paise) from kitty split equally -> A: +35000, B: -35000
  PERFORM public.create_expense(
    v_trip.id, 'Tea', 10000, 'kitty', NULL, u_a, DATE '2027-04-01', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', u_a, 'amount_paise', 5000),
      jsonb_build_object('user_id', u_b, 'amount_paise', 5000)
    ),
    's-tea-1'
  );

  v_bal_a := public.get_member_net_balance_paise(v_trip.id, u_a);
  v_bal_b := public.get_member_net_balance_paise(v_trip.id, u_b);
  ASSERT v_bal_a = 35000 AND v_bal_b = -35000, 'FAIL: expected A=+35000, B=-35000 (got ' || v_bal_a || ', ' || v_bal_b || ')';

  -- Add checklist item before ending trip
  INSERT INTO public.checklist_items (trip_id, name, quantity, created_by, updated_by)
  VALUES (v_trip.id, 'Torch', 1, u_a, u_a)
  RETURNING id INTO v_item_id;

  -- Non-admin Bob cannot end trip
  PERFORM set_config('request.jwt.claim.sub', u_b::text, true);
  v_res := public.end_trip(v_trip.id);
  ASSERT v_res->>'error_code' = 'NOT_TRIP_ADMIN', 'FAIL: non-admin must not end trip';

  -- Admin Alice ends trip -> blocks checklist, expense, and kitty writes in DB!
  PERFORM set_config('request.jwt.claim.sub', u_a::text, true);
  v_res := public.end_trip(v_trip.id);
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: admin should end trip';

  BEGIN
    INSERT INTO public.checklist_items (trip_id, name, quantity, created_by, updated_by)
    VALUES (v_trip.id, 'Blocked', 1, u_a, u_a);
    RAISE EXCEPTION 'FAIL: checklist insert must be blocked on ended trip';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%TRIP_ENDED%' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE public.checklist_items SET quantity = 2 WHERE id = v_item_id;
    RAISE EXCEPTION 'FAIL: checklist update must be blocked on ended trip';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%TRIP_ENDED%' THEN RAISE; END IF;
  END;

  v_res := public.create_expense(
    v_trip.id, 'Blocked', 100, 'member', u_a, NULL, DATE '2027-04-02', 'equal',
    jsonb_build_array(jsonb_build_object('user_id', u_a, 'amount_paise', 100)), 's-blk'
  );
  ASSERT v_res->>'error_code' = 'TRIP_ENDED', 'FAIL: expense create must be blocked on ended trip';

  v_res := public.create_kitty_contribution(v_trip.id, u_a, u_a, 100, DATE '2027-04-02', NULL, 's-kblk');
  ASSERT v_res->>'error_code' = 'TRIP_ENDED', 'FAIL: kitty create must be blocked on ended trip';

  -- Settlements MUST still work on ended trip!
  -- Bob pays ₹200 (20000 paise) -> pending
  PERFORM set_config('request.jwt.claim.sub', u_b::text, true);
  v_res := public.record_settlement_payment(v_trip.id, u_a, 20000, 'UPI part 1', 'set-1');
  ASSERT (v_res->>'ok')::boolean = true AND v_res->'settlement'->>'status' = 'pending', 'FAIL: payment should start pending';
  v_s_id := (v_res->'settlement'->>'id')::uuid;

  -- Pending payment must NOT change balance yet
  ASSERT public.get_member_net_balance_paise(v_trip.id, u_b) = -35000, 'FAIL: pending payment must not affect balance';

  -- Bob CANNOT self-confirm
  v_res := public.respond_to_settlement(v_s_id, true);
  ASSERT v_res->>'error_code' = 'NOT_RECEIVER', 'FAIL: payer must not self-confirm';

  -- Bob CAN cancel his own pending payment
  v_res := public.cancel_settlement(v_s_id);
  ASSERT (v_res->>'ok')::boolean = true AND v_res->'settlement'->>'status' = 'cancelled', 'FAIL: payer should cancel pending';

  -- Bob pays ₹200 again, then Alice confirms -> remaining balance becomes -15000 / +15000
  v_res := public.record_settlement_payment(v_trip.id, u_a, 20000, 'UPI part 1', 'set-2');
  v_s_id := (v_res->'settlement'->>'id')::uuid;

  -- Bob cannot leave while pending or non-zero balance
  v_res := public.leave_trip(v_trip.id);
  ASSERT v_res->>'error_code' = 'PENDING_SETTLEMENTS', 'FAIL: leave must block on pending settlements';

  PERFORM set_config('request.jwt.claim.sub', u_a::text, true);
  v_res := public.respond_to_settlement(v_s_id, true);
  ASSERT (v_res->>'ok')::boolean = true AND v_res->'settlement'->>'status' = 'confirmed', 'FAIL: Alice should confirm';
  ASSERT public.get_member_net_balance_paise(v_trip.id, u_b) = -15000, 'FAIL: balance after partial confirm should be -15000';

  -- Bob still cannot leave (non-zero balance)
  PERFORM set_config('request.jwt.claim.sub', u_b::text, true);
  v_res := public.leave_trip(v_trip.id);
  ASSERT v_res->>'error_code' = 'NON_ZERO_BALANCE', 'FAIL: leave must block on non-zero balance';

  -- Alice records ₹150 cash received -> directly confirmed -> balances hit 0!
  PERFORM set_config('request.jwt.claim.sub', u_a::text, true);
  v_res := public.record_settlement_received(v_trip.id, u_b, 15000, 'Cash', 'set-cash-1');
  ASSERT (v_res->>'ok')::boolean = true AND v_res->'settlement'->>'status' = 'confirmed', 'FAIL: cash received should confirm';
  ASSERT public.get_member_net_balance_paise(v_trip.id, u_a) = 0 AND public.get_member_net_balance_paise(v_trip.id, u_b) = 0,
    'FAIL: balances must be 0 after full settlement';

  -- Now Bob CAN leave!
  PERFORM set_config('request.jwt.claim.sub', u_b::text, true);
  v_res := public.leave_trip(v_trip.id);
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: settled member with 0 balance should leave cleanly';

  -- Alice reopens trip -> checklist updates work again!
  PERFORM set_config('request.jwt.claim.sub', u_a::text, true);
  v_res := public.reopen_trip(v_trip.id);
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: admin should reopen trip';
  UPDATE public.checklist_items SET quantity = 3 WHERE id = v_item_id;

  -- Outsider cannot read settlements
  PERFORM set_config('request.jwt.claim.sub', u_out::text, true);
  SELECT count(*) INTO v_count FROM public.settlements WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: outsider must not read settlements';

  -- Realtime check
  PERFORM 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'settlements';
  ASSERT FOUND, 'FAIL: settlements must be in supabase_realtime';

  RAISE NOTICE 'ALL PHASE 5 BALANCE, SETTLEMENT, END/REOPEN TRIP & RLS ASSERTIONS PASSED!';
END;
$$;

ROLLBACK;
