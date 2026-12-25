-- Trip Room — Pre-Phase 5 Fixes Verification Script
-- Tests:
-- 1. Restoring a deleted checklist item whose assignee left restores it unassigned & 'needed'.
-- 2. Immutable checklist item fields (id, trip_id, created_by, created_at) reject UPDATE.
-- 3. Admin remove_trip_member: enforces admin/self/finance rules, unassigns checklist items,
--    resets invite link & code, AND verifies the removed member can no longer read trip,
--    checklist, expenses, splits, kitty, history, or admin UPI IDs.
-- Wrapped in BEGIN ... ROLLBACK (zero test data persists).

BEGIN;

DO $$
DECLARE
  u_admin uuid := '61111111-1111-4111-8111-111111111111';
  u_bob uuid := '62222222-2222-4222-8222-222222222222';
  u_carol uuid := '63333333-3333-4333-8333-333333333333';
  u_other_trip uuid := '64444444-4444-4444-8444-444444444444';
  v_trip public.trips;
  v_trip2 public.trips;
  v_link public.trip_invite_links;
  v_old_token text;
  v_old_code text;
  v_inv uuid;
  v_item public.checklist_items;
  v_item_active public.checklist_items;
  v_res jsonb;
  v_status text;
  v_assigned uuid;
  v_count int;
  v_upi text;
BEGIN
  INSERT INTO auth.users (id, aud, role, email) VALUES
    (u_admin, 'authenticated', 'authenticated', 'fix_admin@example.test'),
    (u_bob, 'authenticated', 'authenticated', 'fix_bob@example.test'),
    (u_carol, 'authenticated', 'authenticated', 'fix_carol@example.test'),
    (u_other_trip, 'authenticated', 'authenticated', 'fix_other@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (u_admin, 'fix_admin_t', 'Fix Admin'),
    (u_bob, 'fix_bob_t', 'Fix Bob'),
    (u_carol, 'fix_carol_t', 'Fix Carol'),
    (u_other_trip, 'fix_other_t', 'Fix Other');

  INSERT INTO public.user_private_details (user_id, upi_id) VALUES
    (u_admin, 'fixadmin@okaxis'),
    (u_bob, 'fixbob@okhdfcbank'),
    (u_carol, 'fixcarol@ybl');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', u_admin::text, true);

  v_trip := public.create_trip('Hampta Pass', 'trek', DATE '2027-06-01', DATE '2027-06-06');
  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip.id;
  v_old_token := v_link.token;
  v_old_code := v_link.short_code;

  -- Invite Bob and Carol
  INSERT INTO public.trip_invitations (trip_id, inviter_id, invitee_id) VALUES (v_trip.id, u_admin, u_bob) RETURNING id INTO v_inv;
  PERFORM set_config('request.jwt.claim.sub', u_bob::text, true);
  PERFORM public.respond_to_trip_invitation(v_inv, true);

  PERFORM set_config('request.jwt.claim.sub', u_admin::text, true);
  INSERT INTO public.trip_invitations (trip_id, inviter_id, invitee_id) VALUES (v_trip.id, u_admin, u_carol) RETURNING id INTO v_inv;
  PERFORM set_config('request.jwt.claim.sub', u_carol::text, true);
  PERFORM public.respond_to_trip_invitation(v_inv, true);

  -- Create a second trip so we can test immutable trip_id
  PERFORM set_config('request.jwt.claim.sub', u_other_trip::text, true);
  v_trip2 := public.create_trip('Other Trip', 'trip', DATE '2027-07-01', DATE '2027-07-02');

  -- Add checklist items assigned to Bob: one active, one deleted
  PERFORM set_config('request.jwt.claim.sub', u_admin::text, true);
  INSERT INTO public.checklist_items (trip_id, name, quantity, assigned_to, status, created_by, updated_by)
  VALUES (v_trip.id, 'Deleted Rope', 1, u_bob, 'packed', u_admin, u_admin)
  RETURNING * INTO v_item;

  INSERT INTO public.checklist_items (trip_id, name, quantity, assigned_to, status, created_by, updated_by)
  VALUES (v_trip.id, 'Active Stove', 1, u_bob, 'claimed', u_admin, u_admin)
  RETURNING * INTO v_item_active;

  -- Test #3: Immutable checklist item fields MUST reject UPDATE
  BEGIN
    UPDATE public.checklist_items SET id = gen_random_uuid() WHERE id = v_item.id;
    RAISE EXCEPTION 'FAIL: changing checklist item id must fail';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%IMMUTABLE_FIELD_MODIFIED%' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE public.checklist_items SET trip_id = v_trip2.id WHERE id = v_item.id;
    RAISE EXCEPTION 'FAIL: changing checklist item trip_id must fail';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%IMMUTABLE_FIELD_MODIFIED%' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE public.checklist_items SET created_by = u_bob WHERE id = v_item.id;
    RAISE EXCEPTION 'FAIL: changing checklist item created_by must fail';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%IMMUTABLE_FIELD_MODIFIED%' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE public.checklist_items SET created_at = now() - interval '10 days' WHERE id = v_item.id;
    RAISE EXCEPTION 'FAIL: changing checklist item created_at must fail';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%IMMUTABLE_FIELD_MODIFIED%' THEN RAISE; END IF;
  END;

  -- Soft-delete Bob's rope item BEFORE he is removed
  UPDATE public.checklist_items SET deleted_at = now() WHERE id = v_item.id;

  -- Add an expense involving Carol (so removing Carol MUST be blocked)
  v_res := public.create_expense(
    v_trip.id, 'Permits', 20000, 'member', u_admin, NULL, DATE '2027-06-01', 'equal',
    jsonb_build_array(
      jsonb_build_object('user_id', u_admin, 'amount_paise', 10000),
      jsonb_build_object('user_id', u_carol, 'amount_paise', 10000)
    ),
    'fix-exp-1'
  );
  ASSERT (v_res->>'ok')::boolean = true, 'Expected Permits expense created';

  -- Non-admin Bob cannot remove Carol
  PERFORM set_config('request.jwt.claim.sub', u_bob::text, true);
  v_res := public.remove_trip_member(v_trip.id, u_carol);
  ASSERT v_res->>'error_code' = 'NOT_TRIP_ADMIN', 'FAIL: non-admin must not remove members';

  -- Admin cannot remove self
  PERFORM set_config('request.jwt.claim.sub', u_admin::text, true);
  v_res := public.remove_trip_member(v_trip.id, u_admin);
  ASSERT v_res->>'error_code' = 'CANNOT_REMOVE_SELF', 'FAIL: admin must not remove self';

  -- Admin cannot remove Carol because she has an expense split
  v_res := public.remove_trip_member(v_trip.id, u_carol);
  ASSERT v_res->>'error_code' = 'HAS_FINANCE_RECORDS', 'FAIL: must not remove member with finance records';

  -- Admin CAN remove Bob (no finance records)
  v_res := public.remove_trip_member(v_trip.id, u_bob);
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: admin should remove Bob';

  -- Active item assigned to Bob MUST be unassigned & 'needed'
  SELECT assigned_to, status INTO v_assigned, v_status FROM public.checklist_items WHERE id = v_item_active.id;
  ASSERT v_assigned IS NULL AND v_status = 'needed', 'FAIL: removed member active item must reset to unassigned/needed';

  -- Old invite link & short code MUST be invalidated
  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip.id;
  ASSERT v_link.token <> v_old_token AND v_link.short_code <> v_old_code, 'FAIL: invite token & code must reset on member removal';
  v_res := public.get_invite_preview_by_token(v_old_token);
  ASSERT (v_res->>'ok')::boolean = false, 'FAIL: old invite token must no longer work';

  -- Test #1: Restore deleted item whose assignee (Bob) was removed -> succeeds as unassigned & 'needed'!
  UPDATE public.checklist_items SET deleted_at = NULL WHERE id = v_item.id;
  SELECT assigned_to, status INTO v_assigned, v_status FROM public.checklist_items WHERE id = v_item.id;
  ASSERT v_assigned IS NULL AND v_status = 'needed', 'FAIL: restored item whose assignee left must be unassigned and needed';

  -- Test #2: Removed member (Bob) CANNOT read trip, checklist, expenses, splits, kitty, history, or admin UPI ID!
  PERFORM set_config('request.jwt.claim.sub', u_bob::text, true);

  SELECT count(*) INTO v_count FROM public.trips WHERE id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read trips';
  SELECT count(*) INTO v_count FROM public.trip_members WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read trip_members';
  SELECT count(*) INTO v_count FROM public.checklist_items WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read checklist_items';
  SELECT count(*) INTO v_count FROM public.checklist_item_events WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read checklist_item_events';
  SELECT count(*) INTO v_count FROM public.expenses WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read expenses';
  SELECT count(*) INTO v_count FROM public.expense_splits WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read expense_splits';
  SELECT count(*) INTO v_count FROM public.kitty_contributions WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read kitty_contributions';
  SELECT count(*) INTO v_count FROM public.finance_history WHERE trip_id = v_trip.id;
  ASSERT v_count = 0, 'FAIL: removed member must not read finance_history';
  SELECT upi_id INTO v_upi FROM public.user_private_details WHERE user_id = u_admin;
  ASSERT v_upi IS NULL, 'FAIL: removed member must not read admin UPI ID';

  -- Removed member cannot rejoin using the old invite code either
  v_res := public.join_trip_by_invite_code(v_old_code);
  ASSERT (v_res->>'ok')::boolean = false, 'FAIL: removed member must not rejoin with old short code';

  RAISE NOTICE 'ALL PRE-PHASE 5 FIX ASSERTIONS PASSED!';
END;
$$;

ROLLBACK;
