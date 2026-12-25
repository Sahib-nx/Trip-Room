-- Trip Room — Phase 2 Real Database RLS & RPC Verification Script
-- Run in Supabase SQL Editor. Wrapped in BEGIN ... ROLLBACK so ZERO test data persists!
-- Fails loudly with an exception if ANY security policy or RPC invariant breaks.

BEGIN;

DO $$
DECLARE
  user_admin uuid := '11111111-1111-4111-8111-111111111111';
  user_member uuid := '22222222-2222-4222-8222-222222222222';
  user_outsider uuid := '33333333-3333-4333-8333-333333333333';
  v_trip public.trips;
  v_link public.trip_invite_links;
  v_old_token text;
  v_res jsonb;
  v_count int;
  v_upi text;
  v_inv_id uuid;
  i int;
BEGIN
  -- 1. Seed 3 temporary auth users + profiles + private UPI IDs (rolled back at end)
  INSERT INTO auth.users (id, aud, role, email) VALUES
    (user_admin, 'authenticated', 'authenticated', 'rls_admin@example.test'),
    (user_member, 'authenticated', 'authenticated', 'rls_member@example.test'),
    (user_outsider, 'authenticated', 'authenticated', 'rls_outsider@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (user_admin, 'rls_admin_t', 'RLS Admin'),
    (user_member, 'rls_member_t', 'RLS Member'),
    (user_outsider, 'rls_outsider_t', 'RLS Outsider');

  INSERT INTO public.user_private_details (user_id, upi_id) VALUES
    (user_admin, 'admin@okaxis'),
    (user_member, 'member@okhdfcbank'),
    (user_outsider, 'outsider@ybl');

  -- 2. Act as user_admin and create a trip
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', user_admin::text, true);

  v_trip := public.create_trip('Kedarkantha Trek', 'trek', DATE '2027-01-10', DATE '2027-01-15');
  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip.id;
  ASSERT v_link.token IS NOT NULL, 'Expected invite link created with trip';
  ASSERT v_link.short_code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$', 'Expected 8-char invite code';
  ASSERT v_link.expires_at > now() + interval '6 days', 'Expected default 7-day expiry';

  -- Username prefix search enforces >=3 chars
  SELECT count(*) INTO v_count FROM public.search_users_by_username('rl');
  ASSERT v_count = 0, 'Expected <3 char username search to return 0 rows';
  SELECT count(*) INTO v_count FROM public.search_users_by_username('rls_');
  ASSERT v_count = 2, 'Expected prefix search to return member & outsider (not self)';
  SELECT count(*) INTO v_count FROM public.search_users_by_username('___');
  ASSERT v_count = 0, 'Expected LIKE wildcard escaping to prevent dumping all users';

  -- Admin invites user_member
  INSERT INTO public.trip_invitations (trip_id, inviter_id, invitee_id)
  VALUES (v_trip.id, user_admin, user_member)
  RETURNING id INTO v_inv_id;

  -- 3. Act as user_outsider (NOT a member!)
  PERFORM set_config('request.jwt.claim.sub', user_outsider::text, true);

  SELECT count(*) INTO v_count FROM public.trips WHERE id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: outsider must NOT read trips they are not a member of';

  SELECT count(*) INTO v_count FROM public.trip_members WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: outsider must NOT read trip_members';

  SELECT upi_id INTO v_upi FROM public.user_private_details WHERE user_id = user_admin;
  ASSERT v_upi IS NULL, 'FAIL: outsider must NOT read admin UPI ID';

  -- Test wrong short-code rate limiting (5 failures -> RATE_LIMITED)
  FOR i IN 1..5 LOOP
    v_res := public.join_trip_by_invite_code('ZZZZZZZZ');
    ASSERT (v_res->>'ok')::boolean = false, 'Expected invalid code failure';
    ASSERT v_res->>'error_code' = 'INVALID_CODE', 'Expected INVALID_CODE on attempt ' || i;
  END LOOP;
  v_res := public.join_trip_by_invite_code(v_link.short_code);
  ASSERT v_res->>'error_code' = 'RATE_LIMITED', 'FAIL: 6th attempt must be RATE_LIMITED even with valid code';

  -- 4. Act as user_member and accept invitation
  PERFORM set_config('request.jwt.claim.sub', user_member::text, true);
  PERFORM public.respond_to_trip_invitation(v_inv_id, true);

  -- Member CAN read trip, trip_members, and admin UPI ID
  SELECT count(*) INTO v_count FROM public.trips WHERE id = v_trip.id;
  ASSERT v_count = 1, 'FAIL: member must read their trip';
  SELECT count(*) INTO v_count FROM public.trip_members WHERE trip_id = v_trip.id;
  ASSERT v_count = 2, 'FAIL: member must see both members';
  SELECT upi_id INTO v_upi FROM public.user_private_details WHERE user_id = user_admin;
  ASSERT v_upi = 'admin@okaxis', 'FAIL: member sharing a trip must see admin UPI ID';

  -- Non-shared outsider UPI ID MUST stay hidden from member
  SELECT upi_id INTO v_upi FROM public.user_private_details WHERE user_id = user_outsider;
  ASSERT v_upi IS NULL, 'FAIL: member must NOT read outsider UPI ID';

  -- Non-admin CANNOT reset invite link
  BEGIN
    PERFORM public.reset_trip_invite_link(v_trip.id, 24);
    RAISE EXCEPTION 'FAIL: non-admin reset invite link should have raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%NOT_TRIP_ADMIN%' THEN RAISE; END IF;
  END;

  -- 5. Admin tests: reset link invalidates old token; invalid expiry rejected; sole admin leave blocked
  PERFORM set_config('request.jwt.claim.sub', user_admin::text, true);
  v_old_token := v_link.token;

  BEGIN
    PERFORM public.reset_trip_invite_link(v_trip.id, 999);
    RAISE EXCEPTION 'FAIL: invalid expiry must be rejected';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%INVALID_EXPIRY%' THEN RAISE; END IF;
  END;

  v_link := public.reset_trip_invite_link(v_trip.id, 24);
  ASSERT v_link.token <> v_old_token, 'Expected rotated invite token';
  v_res := public.get_invite_preview_by_token(v_old_token);
  ASSERT (v_res->>'ok')::boolean = false, 'FAIL: old token must stop working immediately after reset';

  -- Sole admin cannot leave while user_member is still in the trip
  v_res := public.leave_trip(v_trip.id);
  ASSERT v_res->>'error_code' = 'SOLE_ADMIN', 'FAIL: sole admin with other members must not leave';

  -- Promote user_member to admin, then original admin CAN leave
  PERFORM public.promote_trip_member_to_admin(v_trip.id, user_member);
  v_res := public.leave_trip(v_trip.id);
  ASSERT (v_res->>'ok')::boolean = true AND (v_res->>'trip_deleted')::boolean = false,
    'FAIL: former sole admin should leave cleanly after promoting another member';

  -- Now user_member is sole remaining member -> leaving deletes empty trip
  PERFORM set_config('request.jwt.claim.sub', user_member::text, true);
  v_res := public.leave_trip(v_trip.id);
  ASSERT (v_res->>'ok')::boolean = true AND (v_res->>'trip_deleted')::boolean = true,
    'FAIL: sole remaining member leaving should delete the empty trip';

  RAISE NOTICE 'ALL PHASE 2 RLS & RPC ASSERTIONS PASSED!';
END;
$$;

ROLLBACK;
