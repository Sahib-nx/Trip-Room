-- Trip Room — Pre-Phase 5 Fixes (new migration; old migrations untouched)
-- Safe to run once on an existing Phase 1–4 database (idempotent CREATE OR REPLACE).
-- Backwards-compatible with v1.0.0 / v1.1.0 APKs.
--
-- Fixes:
-- 1. Restoring a soft-deleted checklist item whose assignee left restores it as
--    unassigned with status = 'needed' instead of failing.
-- 2. Immutable checklist item fields (id, trip_id, created_by, created_at) cannot
--    be changed on UPDATE.
-- 3. Admin-only remove_trip_member RPC: locks trip row, blocks self/admin/finance
--    records (including soft-deleted), unassigns active checklist items, deletes
--    membership, and resets invite link & short code (7-day expiry).
-- 4. Consistent trip-row locking (FOR UPDATE on public.trips FIRST) in leave_trip,
--    remove_trip_member, create_expense, update_expense, create_kitty_contribution,
--    and update_kitty_contribution to prevent races and deadlocks.

-- ============================================================================
-- 1. Checklist trigger: immutable fields + safe restore when assignee left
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
  IF TG_OP = 'UPDATE' THEN
    -- Stop updates from altering immutable identity / provenance fields.
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.trip_id IS DISTINCT FROM OLD.trip_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'IMMUTABLE_FIELD_MODIFIED';
    END IF;

    v_is_restoring := (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL);
  END IF;

  NEW.name := btrim(NEW.name);
  NEW.updated_at := now();

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
    IF TG_OP = 'INSERT' THEN
      NEW.created_by := auth.uid();
    END IF;
  END IF;

  -- If restoring a deleted item whose former assignee left the trip, restore it
  -- cleanly as unassigned and 'needed' rather than failing.
  IF NEW.assigned_to IS NOT NULL AND NOT public.is_trip_member(NEW.trip_id, NEW.assigned_to) THEN
    IF v_is_restoring THEN
      NEW.assigned_to := NULL;
      NEW.status := 'needed';
    ELSE
      RAISE EXCEPTION 'ASSIGNEE_NOT_TRIP_MEMBER';
    END IF;
  END IF;

  -- Keep status consistent when unassigned.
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

CREATE OR REPLACE FUNCTION public.log_checklist_item_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid := coalesce(auth.uid(), NEW.updated_by, NEW.created_by);
  v_action text := 'updated';
  v_summary text := '';
  v_changes jsonb := '{}'::jsonb;
  v_parts text[] := ARRAY[]::text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'created';
    v_summary := 'Added ' || NEW.name || ' (×' || NEW.quantity || ')';
    v_changes := jsonb_build_object(
      'name', NEW.name,
      'quantity', NEW.quantity,
      'assigned_to', NEW.assigned_to,
      'status', NEW.status
    );
  ELSE
    IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
      v_action := 'deleted';
      v_summary := 'Deleted ' || NEW.name;
    ELSIF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
      v_action := 'restored';
      IF OLD.assigned_to IS NOT NULL AND NEW.assigned_to IS NULL THEN
        v_summary := 'Restored ' || NEW.name || ' (unassigned — previous member left)';
        v_changes := jsonb_build_object(
          'assigned_to', jsonb_build_object('from', OLD.assigned_to, 'to', NULL),
          'status', jsonb_build_object('from', OLD.status, 'to', NEW.status)
        );
      ELSE
        v_summary := 'Restored ' || NEW.name;
      END IF;
    ELSE
      IF OLD.name IS DISTINCT FROM NEW.name THEN
        v_parts := array_append(v_parts, 'renamed to ' || NEW.name);
        v_changes := v_changes || jsonb_build_object('name', jsonb_build_object('from', OLD.name, 'to', NEW.name));
      END IF;
      IF OLD.quantity IS DISTINCT FROM NEW.quantity THEN
        v_parts := array_append(v_parts, 'quantity ' || OLD.quantity || ' → ' || NEW.quantity);
        v_changes := v_changes || jsonb_build_object('quantity', jsonb_build_object('from', OLD.quantity, 'to', NEW.quantity));
      END IF;
      IF OLD.assigned_to IS DISTINCT FROM NEW.assigned_to THEN
        IF OLD.assigned_to IS NULL AND NEW.assigned_to = v_actor THEN
          v_action := 'claimed';
          v_parts := array_append(v_parts, 'claimed item');
        ELSIF NEW.assigned_to IS NULL THEN
          v_action := 'assigned';
          v_parts := array_append(v_parts, 'unassigned item');
        ELSE
          v_action := 'assigned';
          v_parts := array_append(v_parts, 'changed assignee');
        END IF;
        v_changes := v_changes || jsonb_build_object('assigned_to', jsonb_build_object('from', OLD.assigned_to, 'to', NEW.assigned_to));
      END IF;
      IF OLD.status IS DISTINCT FROM NEW.status THEN
        IF v_action = 'updated' THEN
          v_action := 'status_changed';
        END IF;
        v_parts := array_append(v_parts, 'status ' || OLD.status || ' → ' || NEW.status);
        v_changes := v_changes || jsonb_build_object('status', jsonb_build_object('from', OLD.status, 'to', NEW.status));
      END IF;

      IF array_length(v_parts, 1) IS NULL THEN
        RETURN NEW;
      END IF;
      v_summary := array_to_string(v_parts, ', ');
    END IF;
  END IF;

  INSERT INTO public.checklist_item_events (trip_id, item_id, actor_id, action, summary, changes)
  VALUES (NEW.trip_id, NEW.id, v_actor, v_action, v_summary, v_changes);

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 2. Admin RPC: remove_trip_member (with trip lock + unassign + invite reset)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.remove_trip_member(
  p_trip_id uuid,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  target_role text;
  has_finance boolean;
  new_link public.trip_invite_links;
  new_code text;
  attempt int := 0;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  -- Lock the trip row FIRST so no expense/kitty write can race with removal.
  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_NOT_FOUND');
  END IF;

  IF NOT public.is_trip_admin(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_ADMIN');
  END IF;

  IF p_user_id = caller_id THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'CANNOT_REMOVE_SELF');
  END IF;

  SELECT role INTO target_role
  FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'MEMBER_NOT_FOUND');
  END IF;

  IF target_role = 'admin' THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'CANNOT_REMOVE_ADMIN');
  END IF;

  -- Same finance safety rule as leave_trip (includes soft-deleted records).
  SELECT (
    EXISTS (
      SELECT 1 FROM public.expenses e
      WHERE e.trip_id = p_trip_id
        AND (e.paid_by = p_user_id OR e.kitty_holder_id = p_user_id)
    )
    OR EXISTS (
      SELECT 1 FROM public.expense_splits s
      WHERE s.trip_id = p_trip_id
        AND s.user_id = p_user_id
    )
    OR EXISTS (
      SELECT 1 FROM public.kitty_contributions k
      WHERE k.trip_id = p_trip_id
        AND (k.contributor_id = p_user_id OR k.holder_id = p_user_id)
    )
  ) INTO has_finance;

  IF has_finance THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'HAS_FINANCE_RECORDS');
  END IF;

  -- Unassign any active checklist items assigned to the removed member.
  UPDATE public.checklist_items
  SET assigned_to = NULL,
      status = 'needed',
      updated_by = caller_id
  WHERE trip_id = p_trip_id
    AND assigned_to = p_user_id
    AND deleted_at IS NULL;

  DELETE FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = p_user_id;

  -- Rotate invite link and short code (7-day expiry) so removed member cannot rejoin.
  LOOP
    attempt := attempt + 1;
    new_code := public.generate_invite_code();
    BEGIN
      INSERT INTO public.trip_invite_links (trip_id, token, short_code, expires_at, created_by)
      VALUES (
        p_trip_id,
        public.generate_invite_token(),
        new_code,
        now() + interval '7 days',
        caller_id
      )
      ON CONFLICT (trip_id) DO UPDATE SET
        token = EXCLUDED.token,
        short_code = EXCLUDED.short_code,
        expires_at = EXCLUDED.expires_at,
        created_by = EXCLUDED.created_by,
        updated_at = now()
      RETURNING * INTO new_link;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF attempt >= 5 THEN
        RAISE EXCEPTION 'INVITE_CODE_COLLISION';
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'invite_link', to_jsonb(new_link));
END;
$$;

GRANT EXECUTE ON FUNCTION public.remove_trip_member(uuid, uuid) TO authenticated;

-- ============================================================================
-- 3. Add consistent trip-row lock (FOR UPDATE on trips FIRST) to leave_trip
--    and all expense / kitty create & update RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.leave_trip(p_trip_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  caller_role text;
  total_members int;
  other_admins int;
  has_finance boolean;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  -- Lock the trip row FIRST so finance writes cannot race with leaving.
  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_MEMBER');
  END IF;

  SELECT role INTO caller_role
  FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = caller_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_MEMBER');
  END IF;

  SELECT count(*)::int INTO total_members
  FROM public.trip_members
  WHERE trip_id = p_trip_id;

  IF total_members = 1 THEN
    DELETE FROM public.trips WHERE id = p_trip_id;
    RETURN jsonb_build_object('ok', true, 'trip_deleted', true);
  END IF;

  IF caller_role = 'admin' THEN
    SELECT count(*)::int INTO other_admins
    FROM public.trip_members
    WHERE trip_id = p_trip_id
      AND user_id <> caller_id
      AND role = 'admin';

    IF other_admins = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'SOLE_ADMIN');
    END IF;
  END IF;

  SELECT (
    EXISTS (
      SELECT 1 FROM public.expenses e
      WHERE e.trip_id = p_trip_id
        AND (e.paid_by = caller_id OR e.kitty_holder_id = caller_id)
    )
    OR EXISTS (
      SELECT 1 FROM public.expense_splits s
      WHERE s.trip_id = p_trip_id
        AND s.user_id = caller_id
    )
    OR EXISTS (
      SELECT 1 FROM public.kitty_contributions k
      WHERE k.trip_id = p_trip_id
        AND (k.contributor_id = caller_id OR k.holder_id = caller_id)
    )
  ) INTO has_finance;

  IF has_finance THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'HAS_FINANCE_RECORDS');
  END IF;

  UPDATE public.checklist_items
  SET assigned_to = NULL,
      status = 'needed',
      updated_by = caller_id
  WHERE trip_id = p_trip_id
    AND assigned_to = caller_id
    AND deleted_at IS NULL;

  DELETE FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = caller_id;

  RETURN jsonb_build_object('ok', true, 'trip_deleted', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_expense(
  p_trip_id uuid,
  p_title text,
  p_amount_paise bigint,
  p_payment_source text,
  p_paid_by uuid,
  p_kitty_holder_id uuid,
  p_expense_date date,
  p_split_mode text,
  p_splits jsonb,
  p_client_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_existing_id uuid;
  v_new_id uuid;
  v_req_id text := nullif(btrim(coalesce(p_client_request_id, '')), '');
  v_snapshot jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  -- Lock the trip row FIRST to serialize against leave_trip / remove_trip_member.
  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.expenses
    WHERE trip_id = p_trip_id AND client_request_id = v_req_id;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotent_replay', true,
        'expense', public.expense_snapshot(v_existing_id)
      );
    END IF;
  END IF;

  IF p_payment_source = 'member' THEN
    IF p_paid_by IS NULL OR NOT public.is_trip_member(p_trip_id, p_paid_by) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'PAYER_NOT_IN_TRIP');
    END IF;
  ELSIF p_payment_source = 'kitty' THEN
    IF p_kitty_holder_id IS NULL OR NOT public.is_trip_member(p_trip_id, p_kitty_holder_id) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'KITTY_HOLDER_NOT_IN_TRIP');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_PAYMENT_SOURCE');
  END IF;

  INSERT INTO public.expenses (
    trip_id, title, amount_paise, payment_source, paid_by, kitty_holder_id,
    expense_date, split_mode, client_request_id, version, created_by, updated_by
  )
  VALUES (
    p_trip_id, btrim(p_title), p_amount_paise, p_payment_source,
    CASE WHEN p_payment_source = 'member' THEN p_paid_by ELSE NULL END,
    CASE WHEN p_payment_source = 'kitty' THEN p_kitty_holder_id ELSE NULL END,
    p_expense_date, p_split_mode, v_req_id, 1, caller_id, caller_id
  )
  RETURNING id INTO v_new_id;

  PERFORM public.validate_and_replace_splits(v_new_id, p_trip_id, p_amount_paise, p_splits);

  v_snapshot := public.expense_snapshot(v_new_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    p_trip_id, 'expense', v_new_id, 'created',
    caller_id, public.profile_display_name(caller_id), NULL, v_snapshot
  );

  RETURN jsonb_build_object('ok', true, 'idempotent_replay', false, 'expense', v_snapshot);
EXCEPTION WHEN unique_violation THEN
  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.expenses
    WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotent_replay', true,
        'expense', public.expense_snapshot(v_existing_id)
      );
    END IF;
  END IF;
  RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_expense(
  p_expense_id uuid,
  p_expected_version int,
  p_title text,
  p_amount_paise bigint,
  p_payment_source text,
  p_paid_by uuid,
  p_kitty_holder_id uuid,
  p_expense_date date,
  p_split_mode text,
  p_splits jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_row public.expenses;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  -- Determine trip_id first, then lock trips BEFORE expenses (consistent lock order).
  SELECT trip_id INTO v_trip_id FROM public.expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  SELECT * INTO v_row FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'VERSION_CONFLICT',
      'latest', public.expense_snapshot(p_expense_id)
    );
  END IF;

  IF v_row.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'DELETED',
      'latest', public.expense_snapshot(p_expense_id)
    );
  END IF;

  IF p_payment_source = 'member' THEN
    IF p_paid_by IS NULL OR NOT public.is_trip_member(v_row.trip_id, p_paid_by) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'PAYER_NOT_IN_TRIP');
    END IF;
  ELSIF p_payment_source = 'kitty' THEN
    IF p_kitty_holder_id IS NULL OR NOT public.is_trip_member(v_row.trip_id, p_kitty_holder_id) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'KITTY_HOLDER_NOT_IN_TRIP');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_PAYMENT_SOURCE');
  END IF;

  v_old := public.expense_snapshot(p_expense_id);

  UPDATE public.expenses
  SET title = btrim(p_title),
      amount_paise = p_amount_paise,
      payment_source = p_payment_source,
      paid_by = CASE WHEN p_payment_source = 'member' THEN p_paid_by ELSE NULL END,
      kitty_holder_id = CASE WHEN p_payment_source = 'kitty' THEN p_kitty_holder_id ELSE NULL END,
      expense_date = p_expense_date,
      split_mode = p_split_mode,
      version = version + 1,
      updated_by = caller_id,
      updated_at = now()
  WHERE id = p_expense_id;

  PERFORM public.validate_and_replace_splits(p_expense_id, v_row.trip_id, p_amount_paise, p_splits);

  v_new := public.expense_snapshot(p_expense_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'expense', p_expense_id, 'updated',
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'expense', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_kitty_contribution(
  p_trip_id uuid,
  p_contributor_id uuid,
  p_holder_id uuid,
  p_amount_paise bigint,
  p_contribution_date date,
  p_note text DEFAULT NULL,
  p_client_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_existing_id uuid;
  v_new_id uuid;
  v_req_id text := nullif(btrim(coalesce(p_client_request_id, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_snapshot jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  -- Lock the trip row FIRST to serialize against leave_trip / remove_trip_member.
  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.kitty_contributions
    WHERE trip_id = p_trip_id AND client_request_id = v_req_id;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotent_replay', true,
        'contribution', public.kitty_snapshot(v_existing_id)
      );
    END IF;
  END IF;

  IF NOT public.is_trip_member(p_trip_id, p_contributor_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'CONTRIBUTOR_NOT_IN_TRIP');
  END IF;

  IF NOT public.is_trip_member(p_trip_id, p_holder_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'HOLDER_NOT_IN_TRIP');
  END IF;

  INSERT INTO public.kitty_contributions (
    trip_id, contributor_id, holder_id, amount_paise, contribution_date, note,
    client_request_id, version, created_by, updated_by
  )
  VALUES (
    p_trip_id, p_contributor_id, p_holder_id, p_amount_paise, p_contribution_date, v_note,
    v_req_id, 1, caller_id, caller_id
  )
  RETURNING id INTO v_new_id;

  v_snapshot := public.kitty_snapshot(v_new_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    p_trip_id, 'kitty_contribution', v_new_id, 'created',
    caller_id, public.profile_display_name(caller_id), NULL, v_snapshot
  );

  RETURN jsonb_build_object('ok', true, 'idempotent_replay', false, 'contribution', v_snapshot);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_kitty_contribution(
  p_contribution_id uuid,
  p_expected_version int,
  p_contributor_id uuid,
  p_holder_id uuid,
  p_amount_paise bigint,
  p_contribution_date date,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_row public.kitty_contributions;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT trip_id INTO v_trip_id FROM public.kitty_contributions WHERE id = p_contribution_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  SELECT * INTO v_row FROM public.kitty_contributions WHERE id = p_contribution_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'VERSION_CONFLICT',
      'latest', public.kitty_snapshot(p_contribution_id)
    );
  END IF;

  IF v_row.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'DELETED',
      'latest', public.kitty_snapshot(p_contribution_id)
    );
  END IF;

  IF NOT public.is_trip_member(v_row.trip_id, p_contributor_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'CONTRIBUTOR_NOT_IN_TRIP');
  END IF;

  IF NOT public.is_trip_member(v_row.trip_id, p_holder_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'HOLDER_NOT_IN_TRIP');
  END IF;

  v_old := public.kitty_snapshot(p_contribution_id);

  UPDATE public.kitty_contributions
  SET contributor_id = p_contributor_id,
      holder_id = p_holder_id,
      amount_paise = p_amount_paise,
      contribution_date = p_contribution_date,
      note = v_note,
      version = version + 1,
      updated_by = caller_id,
      updated_at = now()
  WHERE id = p_contribution_id;

  v_new := public.kitty_snapshot(p_contribution_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'kitty_contribution', p_contribution_id, 'updated',
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'contribution', v_new);
END;
$$;
