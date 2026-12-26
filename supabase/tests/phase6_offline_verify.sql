-- Trip Room — Phase 6 Offline Verification Tests (Checklist Idempotency & Conflicts)
-- Run in Supabase SQL Editor. Wrapped in BEGIN; ... ROLLBACK; so no test data stays behind.

BEGIN;

DO $$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_bob uuid := gen_random_uuid();
  v_trip public.trips;
  v_trip_id uuid;
  v_link public.trip_invite_links;
  v_res1 jsonb;
  v_res2 jsonb;
  v_item_id uuid;
  v_cnt int;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'p6_admin@example.test'),
    (v_bob, 'p6_bob@example.test');

  INSERT INTO public.profiles (id, username, display_name) VALUES
    (v_admin, 'p6_admin', 'Admin User'),
    (v_bob, 'p6_bob', 'Bob User');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_trip := public.create_trip('P6 Offline Test', 'trek', current_date, current_date + 2);
  v_trip_id := v_trip.id;

  SELECT * INTO v_link FROM public.trip_invite_links WHERE trip_id = v_trip_id;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  PERFORM public.join_trip_by_invite_token(v_link.token);

  -- 1. Idempotent create: repeating with same client_request_id returns same row, no duplicate
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res1 := public.create_checklist_item_idempotent(v_trip_id, 'Stove', 1, NULL, 'needed', 'chk-req-1');
  v_res2 := public.create_checklist_item_idempotent(v_trip_id, 'Stove', 1, NULL, 'needed', 'chk-req-1');

  IF coalesce((v_res1->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: first create failed: %', v_res1;
  END IF;
  IF coalesce((v_res2->>'idempotent_replay')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: second create should replay idempotently: %', v_res2;
  END IF;
  IF (v_res1->'item'->>'id') <> (v_res2->'item'->>'id') THEN
    RAISE EXCEPTION 'FAIL: replay returned different item ID!';
  END IF;

  SELECT count(*)::int INTO v_cnt FROM public.checklist_items WHERE trip_id = v_trip_id;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL: expected 1 checklist item, got %', v_cnt;
  END IF;

  v_item_id := (v_res1->'item'->>'id')::uuid;

  -- 2. Bob edits version 1 -> bumps to version 2
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_bob, 'role', 'authenticated')::text, true);
  v_res1 := public.update_checklist_item_checked(v_item_id, 1, '{"quantity": 3}'::jsonb);
  IF (v_res1->'item'->>'version')::int <> 2 THEN
    RAISE EXCEPTION 'FAIL: expected version 2 after update, got %', v_res1;
  END IF;

  -- 3. Admin submits stale version 1 edit -> must return VERSION_CONFLICT + latest row (qty 3)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res2 := public.update_checklist_item_checked(v_item_id, 1, '{"quantity": 5}'::jsonb);
  IF v_res2->>'error_code' <> 'VERSION_CONFLICT' THEN
    RAISE EXCEPTION 'FAIL: stale edit should return VERSION_CONFLICT, got %', v_res2;
  END IF;
  IF (v_res2->'latest'->>'quantity')::int <> 3 THEN
    RAISE EXCEPTION 'FAIL: conflict latest should show qty 3, got %', v_res2;
  END IF;

  -- 4. Delete with stale version fails; delete with version 2 succeeds -> version 3
  v_res2 := public.delete_checklist_item_checked(v_item_id, 1);
  IF v_res2->>'error_code' <> 'VERSION_CONFLICT' THEN
    RAISE EXCEPTION 'FAIL: stale delete should return VERSION_CONFLICT, got %', v_res2;
  END IF;
  v_res2 := public.delete_checklist_item_checked(v_item_id, 2);
  IF coalesce((v_res2->>'ok')::boolean, false) IS NOT TRUE OR (v_res2->'item'->>'version')::int <> 3 THEN
    RAISE EXCEPTION 'FAIL: delete with version 2 failed: %', v_res2;
  END IF;

  -- 5. Restore with version 3 succeeds -> version 4
  v_res2 := public.restore_checklist_item_checked(v_item_id, 3);
  IF coalesce((v_res2->>'ok')::boolean, false) IS NOT TRUE OR (v_res2->'item'->>'version')::int <> 4 THEN
    RAISE EXCEPTION 'FAIL: restore with version 3 failed: %', v_res2;
  END IF;

  -- 6. Ended trip blocks queued offline checklist writes
  PERFORM public.end_trip(v_trip_id);
  v_res2 := public.create_checklist_item_idempotent(v_trip_id, 'Late Item', 1, NULL, 'needed', 'chk-req-2');
  IF v_res2->>'error_code' <> 'TRIP_ENDED' THEN
    RAISE EXCEPTION 'FAIL: ended trip must block offline create, got %', v_res2;
  END IF;

  RAISE NOTICE 'ALL PHASE 6 OFFLINE DB TESTS PASSED!';
END;
$$;

ROLLBACK;
