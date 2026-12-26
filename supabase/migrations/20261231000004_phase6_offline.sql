-- Trip Room — Phase 6: Offline Support (Checklist Idempotency & Optimistic Locking)
-- New migration only (old migrations untouched). Backwards-compatible with older APKs.
--
-- Key guarantees:
--   1. Adds nullable client_request_id + partial unique index on checklist_items
--      so offline creates retried multiple times never produce duplicates.
--   2. Adds version int NOT NULL DEFAULT 1 (bumped on every UPDATE by trigger).
--   3. Adds RPCs create_checklist_item_idempotent, update_checklist_item_checked,
--      delete_checklist_item_checked, and restore_checklist_item_checked.
--   4. Existing direct table inserts/updates from older APKs keep working unchanged.
--   5. Enforces TRIP_ENDED, NOT_TRIP_MEMBER, ASSIGNEE_NOT_TRIP_MEMBER, and returns
--      VERSION_CONFLICT with the latest server row instead of silently overwriting.

-- ============================================================================
-- 1. Extend checklist_items (expand-then-contract)
-- ============================================================================

ALTER TABLE public.checklist_items
  ADD COLUMN IF NOT EXISTS client_request_id text NULL,
  ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS checklist_items_trip_client_req_unique
  ON public.checklist_items (trip_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

-- ============================================================================
-- 2. Update checklist trigger to bump version on every UPDATE
-- ============================================================================

CREATE OR REPLACE FUNCTION public.enforce_checklist_item_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_restoring boolean := false;
BEGIN
  IF public.is_trip_ended(NEW.trip_id) THEN
    RAISE EXCEPTION 'TRIP_ENDED';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.trip_id IS DISTINCT FROM OLD.trip_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'IMMUTABLE_FIELD_MODIFIED';
    END IF;

    v_is_restoring := (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL);
    NEW.version := OLD.version + 1;
  END IF;

  NEW.name := btrim(NEW.name);
  NEW.updated_at := now();

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
    IF TG_OP = 'INSERT' THEN
      NEW.created_by := auth.uid();
    END IF;
  END IF;

  IF NEW.assigned_to IS NOT NULL AND NOT public.is_trip_member(NEW.trip_id, NEW.assigned_to) THEN
    IF v_is_restoring THEN
      NEW.assigned_to := NULL;
      NEW.status := 'needed';
    ELSE
      RAISE EXCEPTION 'ASSIGNEE_NOT_TRIP_MEMBER';
    END IF;
  END IF;

  IF NEW.assigned_to IS NULL THEN
    NEW.status := 'needed';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
      NEW.deleted_by := coalesce(auth.uid(), NEW.updated_by);
    ELSIF v_is_restoring THEN
      NEW.deleted_by := NULL;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 3. Idempotent create & version-checked checklist RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_checklist_item_idempotent(
  p_trip_id uuid,
  p_name text,
  p_quantity int,
  p_assigned_to uuid,
  p_status text,
  p_client_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_existing public.checklist_items;
  v_item public.checklist_items;
  v_req_id text := nullif(btrim(coalesce(p_client_request_id, '')), '');
  v_effective_status text := CASE WHEN p_assigned_to IS NULL THEN 'needed' ELSE coalesce(nullif(btrim(p_status), ''), 'claimed') END;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF public.is_trip_ended(p_trip_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.checklist_items
    WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'idempotent_replay', true, 'item', to_jsonb(v_existing));
    END IF;
  END IF;

  IF p_assigned_to IS NOT NULL AND NOT public.is_trip_member(p_trip_id, p_assigned_to) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'ASSIGNEE_NOT_TRIP_MEMBER');
  END IF;

  INSERT INTO public.checklist_items (
    trip_id, name, quantity, assigned_to, status, client_request_id, created_by, updated_by
  )
  VALUES (
    p_trip_id, btrim(p_name), p_quantity, p_assigned_to, v_effective_status, v_req_id, caller_id, caller_id
  )
  RETURNING * INTO v_item;

  RETURN jsonb_build_object('ok', true, 'idempotent_replay', false, 'item', to_jsonb(v_item));
EXCEPTION
  WHEN unique_violation THEN
    IF v_req_id IS NOT NULL THEN
      SELECT * INTO v_existing
      FROM public.checklist_items
      WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
      IF FOUND THEN
        RETURN jsonb_build_object('ok', true, 'idempotent_replay', true, 'item', to_jsonb(v_existing));
      END IF;
    END IF;
    RAISE;
  WHEN others THEN
    IF SQLERRM LIKE '%TRIP_ENDED%' THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
    END IF;
    IF SQLERRM LIKE '%ASSIGNEE_NOT_TRIP_MEMBER%' THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'ASSIGNEE_NOT_TRIP_MEMBER');
    END IF;
    RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_checklist_item_checked(
  p_item_id uuid,
  p_expected_version int,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_row public.checklist_items;
  v_name text;
  v_quantity int;
  v_assigned_to uuid;
  v_status text;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT trip_id INTO v_trip_id FROM public.checklist_items WHERE id = p_item_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.checklist_items WHERE id = p_item_id FOR UPDATE;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF public.is_trip_ended(v_row.trip_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', to_jsonb(v_row));
  END IF;

  IF v_row.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'DELETED', 'latest', to_jsonb(v_row));
  END IF;

  v_name := CASE WHEN p_patch ? 'name' THEN btrim(p_patch->>'name') ELSE v_row.name END;
  v_quantity := CASE WHEN p_patch ? 'quantity' THEN (p_patch->>'quantity')::int ELSE v_row.quantity END;
  v_assigned_to := CASE
    WHEN p_patch ? 'assigned_to' THEN
      CASE WHEN jsonb_typeof(p_patch->'assigned_to') = 'null' THEN NULL ELSE (p_patch->>'assigned_to')::uuid END
    ELSE v_row.assigned_to
  END;
  v_status := CASE WHEN p_patch ? 'status' THEN p_patch->>'status' ELSE v_row.status END;

  IF v_assigned_to IS NOT NULL AND NOT public.is_trip_member(v_row.trip_id, v_assigned_to) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'ASSIGNEE_NOT_TRIP_MEMBER');
  END IF;

  IF v_assigned_to IS NULL THEN
    v_status := 'needed';
  END IF;

  UPDATE public.checklist_items
  SET name = v_name,
      quantity = v_quantity,
      assigned_to = v_assigned_to,
      status = v_status,
      updated_by = caller_id
  WHERE id = p_item_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', true, 'item', to_jsonb(v_row));
EXCEPTION
  WHEN others THEN
    IF SQLERRM LIKE '%TRIP_ENDED%' THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
    END IF;
    IF SQLERRM LIKE '%ASSIGNEE_NOT_TRIP_MEMBER%' THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'ASSIGNEE_NOT_TRIP_MEMBER');
    END IF;
    RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_checklist_item_checked(
  p_item_id uuid,
  p_expected_version int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_row public.checklist_items;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT trip_id INTO v_trip_id FROM public.checklist_items WHERE id = p_item_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.checklist_items WHERE id = p_item_id FOR UPDATE;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF public.is_trip_ended(v_row.trip_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', to_jsonb(v_row));
  END IF;

  UPDATE public.checklist_items
  SET deleted_at = now(),
      deleted_by = caller_id,
      updated_by = caller_id
  WHERE id = p_item_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', true, 'item', to_jsonb(v_row));
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_checklist_item_checked(
  p_item_id uuid,
  p_expected_version int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_row public.checklist_items;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT trip_id INTO v_trip_id FROM public.checklist_items WHERE id = p_item_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.checklist_items WHERE id = p_item_id FOR UPDATE;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF public.is_trip_ended(v_row.trip_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', to_jsonb(v_row));
  END IF;

  UPDATE public.checklist_items
  SET deleted_at = NULL,
      deleted_by = NULL,
      updated_by = caller_id
  WHERE id = p_item_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', true, 'item', to_jsonb(v_row));
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_checklist_item_idempotent(uuid, text, int, uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_checklist_item_checked(uuid, int, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_checklist_item_checked(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_checklist_item_checked(uuid, int) TO authenticated;
