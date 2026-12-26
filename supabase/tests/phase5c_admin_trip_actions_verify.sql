-- Trip Room — Admin Delete Trip & Transfer-Admin-and-Leave Verification
-- Run in Supabase SQL Editor. Wrapped in BEGIN; ... ROLLBACK; so no test data stays behind.

BEGIN;

DO $$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_bob uuid := gen_random_uuid();
  v_trip public.trips;
  v_trip_id uuid;
  v_link public.trip_invite_links;
  v_res jsonb;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'p5c_admin@example.test'),
    (v_bob, 'p5c_bob@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (v_admin, 'p5c_admin', 'Admin User'),
    (v_bob, 'p5c_bob', 'Bob User');

  -- 1. Create trip and have Bob join
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_trip := public.create_trip('P5C Delete Test', 'trip', current_date, current_date + 1);
  v_trip_id := v_trip.id;

  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip_id;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  PERFORM public.join_trip_by_invite_token(v_link.token);

  -- 2. Non-admin cannot delete trip
  v_res := public.delete_trip(v_trip_id);
  IF v_res->>'error_code' <> 'NOT_TRIP_ADMIN' THEN
    RAISE EXCEPTION 'FAIL: non-admin delete should return NOT_TRIP_ADMIN, got %', v_res;
  END IF;

  -- 3. Add a ₹500 equal expense -> unsettled balance blocks BOTH delete_trip AND transfer_admin_and_leave_trip
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM public.create_expense(
    v_trip_id, 'Snacks', 50000, 'member', v_admin, NULL, current_date, 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', v_admin, 'amount_paise', 25000),
      jsonb_build_object('user_id', v_bob, 'amount_paise', 25000)
    ),
    'p5c-exp-1', false
  );

  v_res := public.delete_trip(v_trip_id);
  IF v_res->>'error_code' <> 'UNSETTLED_BALANCES' THEN
    RAISE EXCEPTION 'FAIL: unsettled trip must block delete_trip, got %', v_res;
  END IF;

  v_res := public.transfer_admin_and_leave_trip(v_trip_id, v_bob);
  IF v_res->>'error_code' <> 'NON_ZERO_BALANCE' THEN
    RAISE EXCEPTION 'FAIL: unsettled admin must get NON_ZERO_BALANCE on transfer leave, got %', v_res;
  END IF;

  -- Bob must NOT have been promoted since transfer_admin_and_leave_trip failed
  IF public.is_trip_admin(v_trip_id, v_bob) THEN
    RAISE EXCEPTION 'FAIL: bob should not be admin after blocked transfer!';
  END IF;

  -- 4. Pending settlement blocks delete_trip even if confirmed balances would become 0
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  PERFORM public.record_settlement_payment(v_trip_id, v_admin, 25000, 'UPI', 'p5c-stl-1');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res := public.delete_trip(v_trip_id);
  IF v_res->>'error_code' <> 'PENDING_SETTLEMENTS' THEN
    RAISE EXCEPTION 'FAIL: pending settlement must block delete_trip, got %', v_res;
  END IF;

  -- 5. Confirm payment -> balances are now ₹0 -> transfer_admin_and_leave_trip succeeds!
  PERFORM public.respond_to_settlement(
    (SELECT id FROM public.settlements WHERE trip_id = v_trip_id LIMIT 1),
    true
  );

  v_res := public.transfer_admin_and_leave_trip(v_trip_id, v_bob);
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: transfer_admin_and_leave_trip should succeed at ₹0, got %', v_res;
  END IF;
  IF NOT public.is_trip_admin(v_trip_id, v_bob) THEN
    RAISE EXCEPTION 'FAIL: bob must be admin after transfer!';
  END IF;
  IF public.is_trip_member(v_trip_id, v_admin) THEN
    RAISE EXCEPTION 'FAIL: previous admin must have left!';
  END IF;

  -- 6. Test delete_trip succeeding when multiple members exist AND all balances are ₹0
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  v_trip := public.create_trip('P5C Settled Delete', 'camp', current_date, current_date + 1);
  v_trip_id := v_trip.id;
  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip_id;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM public.join_trip_by_invite_token(v_link.token);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  v_res := public.delete_trip(v_trip_id);
  IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: admin delete of settled multi-member trip should succeed, got %', v_res;
  END IF;

  IF EXISTS (SELECT 1 FROM public.trips WHERE id = v_trip_id) THEN
    RAISE EXCEPTION 'FAIL: trip row should be deleted!';
  END IF;

  RAISE NOTICE 'ALL PHASE 5C ADMIN DELETE & TRANSFER-LEAVE TESTS PASSED!';
END;
$$;

ROLLBACK;
