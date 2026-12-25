-- Trip Room — Phase 3 Real Database RLS, Concurrency & Audit Verification Script
-- Run in Supabase SQL Editor. Wrapped in BEGIN ... ROLLBACK (zero data persists).

BEGIN;

DO $$
DECLARE
  user_a uuid := '41111111-1111-4111-8111-111111111111';
  user_b uuid := '42222222-2222-4222-8222-222222222222';
  user_outsider uuid := '43333333-3333-4333-8333-333333333333';
  v_trip public.trips;
  v_inv_id uuid;
  v_item public.checklist_items;
  v_res jsonb;
  v_count int;
  v_status text;
  v_assigned uuid;
BEGIN
  INSERT INTO auth.users (id, aud, role, email) VALUES
    (user_a, 'authenticated', 'authenticated', 'ck_a@example.test'),
    (user_b, 'authenticated', 'authenticated', 'ck_b@example.test'),
    (user_outsider, 'authenticated', 'authenticated', 'ck_out@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (user_a, 'ck_alice_t', 'Alice'),
    (user_b, 'ck_bob_t', 'Bob'),
    (user_outsider, 'ck_out_t', 'Outsider');

  -- Alice creates trip and invites Bob
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  v_trip := public.create_trip('Triund Camp', 'camp', DATE '2027-02-01', DATE '2027-02-03');

  INSERT INTO public.trip_invitations (trip_id, inviter_id, invitee_id)
  VALUES (v_trip.id, user_a, user_b)
  RETURNING id INTO v_inv_id;

  -- Bob accepts invite
  PERFORM set_config('request.jwt.claim.sub', user_b::text, true);
  PERFORM public.respond_to_trip_invitation(v_inv_id, true);

  -- Alice adds an unassigned item
  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  INSERT INTO public.checklist_items (trip_id, name, quantity, created_by, updated_by)
  VALUES (v_trip.id, 'Gas stove', 1, user_a, user_a)
  RETURNING * INTO v_item;

  ASSERT v_item.status = 'needed' AND v_item.assigned_to IS NULL, 'New unassigned item must be needed';

  -- Assigning an outsider must fail
  BEGIN
    UPDATE public.checklist_items SET assigned_to = user_outsider WHERE id = v_item.id;
    RAISE EXCEPTION 'FAIL: assigning outsider must fail';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%ASSIGNEE_NOT_TRIP_MEMBER%' THEN RAISE; END IF;
  END;

  -- Setting status='packed' while unassigned must auto-normalize to 'needed'
  UPDATE public.checklist_items SET status = 'packed' WHERE id = v_item.id RETURNING status INTO v_status;
  ASSERT v_status = 'needed', 'FAIL: unassigned item must stay status=needed';

  -- Outsider cannot read item OR claim it
  PERFORM set_config('request.jwt.claim.sub', user_outsider::text, true);
  SELECT count(*) INTO v_count FROM public.checklist_items WHERE id = v_item.id;
  ASSERT v_count = 0, 'FAIL: outsider must not read checklist items';
  v_res := public.claim_checklist_item(v_item.id);
  ASSERT v_res->>'error_code' = 'NOT_TRIP_MEMBER', 'FAIL: outsider must not claim checklist item';

  -- Bob claims item atomically -> status becomes 'claimed'
  PERFORM set_config('request.jwt.claim.sub', user_b::text, true);
  v_res := public.claim_checklist_item(v_item.id);
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: Bob should claim unassigned item';
  SELECT status, assigned_to INTO v_status, v_assigned FROM public.checklist_items WHERE id = v_item.id;
  ASSERT v_status = 'claimed' AND v_assigned = user_b, 'FAIL: claimed item must be assigned to Bob with status=claimed';

  -- Alice tries to claim same item -> ALREADY_CLAIMED by Bob
  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  v_res := public.claim_checklist_item(v_item.id);
  ASSERT v_res->>'error_code' = 'ALREADY_CLAIMED', 'FAIL: second claim must be rejected';
  ASSERT v_res->>'claimed_by_name' = 'Bob', 'FAIL: response must report Bob as claimer';

  -- Bob leaves trip -> his item must automatically unassign and revert to 'needed'
  PERFORM set_config('request.jwt.claim.sub', user_b::text, true);
  v_res := public.leave_trip(v_trip.id);
  ASSERT (v_res->>'ok')::boolean = true, 'FAIL: Bob should leave trip';

  PERFORM set_config('request.jwt.claim.sub', user_a::text, true);
  SELECT status, assigned_to INTO v_status, v_assigned FROM public.checklist_items WHERE id = v_item.id;
  ASSERT v_assigned IS NULL AND v_status = 'needed', 'FAIL: leaving member items must unassign and reset to needed';

  -- Soft delete & restore (undo) + audit trail check
  UPDATE public.checklist_items SET deleted_at = now() WHERE id = v_item.id;
  UPDATE public.checklist_items SET deleted_at = NULL WHERE id = v_item.id;
  SELECT count(*) INTO v_count FROM public.checklist_item_events WHERE item_id = v_item.id;
  ASSERT v_count >= 5, 'FAIL: expected audit events for created, claimed, unassigned-on-leave, deleted, restored (got ' || v_count || ')';

  -- Verify realtime publication contains checklist_items
  PERFORM 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'checklist_items';
  ASSERT FOUND, 'FAIL: checklist_items must be in supabase_realtime publication';

  RAISE NOTICE 'ALL PHASE 3 RLS, CONCURRENCY, AUDIT & REALTIME ASSERTIONS PASSED!';
END;
$$;

ROLLBACK;
