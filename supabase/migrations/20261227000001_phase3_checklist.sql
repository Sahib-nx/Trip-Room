-- Trip Room — Phase 3: Shared Checklist, Atomic Claiming, Audit Log & Realtime
-- Backwards-compatible (expand-then-contract) with v1.0.0 / v1.1.0 APKs.
-- Safe to re-run (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS).

-- ============================================================================
-- 1. Core tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.checklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  name text NOT NULL,
  quantity int NOT NULL DEFAULT 1,
  assigned_to uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'needed',
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  updated_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  deleted_at timestamptz NULL,
  deleted_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checklist_items_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT checklist_items_quantity_positive CHECK (quantity >= 1 AND quantity <= 9999),
  CONSTRAINT checklist_items_status_valid CHECK (status IN ('needed', 'claimed', 'packed')),
  -- Consistency invariant: an unassigned item must ALWAYS have status = 'needed'.
  CONSTRAINT checklist_items_unassigned_needed CHECK (assigned_to IS NOT NULL OR status = 'needed')
);

CREATE INDEX IF NOT EXISTS checklist_items_trip_active_idx
  ON public.checklist_items (trip_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS checklist_items_trip_assigned_idx
  ON public.checklist_items (trip_id, assigned_to)
  WHERE deleted_at IS NULL;

-- Immutable audit trail ("who changed what"). Populated strictly by DB trigger.
CREATE TABLE IF NOT EXISTS public.checklist_item_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES public.checklist_items(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action text NOT NULL,
  summary text NOT NULL,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checklist_item_events_action_valid CHECK (
    action IN ('created', 'updated', 'claimed', 'assigned', 'status_changed', 'deleted', 'restored')
  )
);

CREATE INDEX IF NOT EXISTS checklist_item_events_item_time_idx
  ON public.checklist_item_events (item_id, created_at DESC);

-- ============================================================================
-- 2. Validation, audit & updated_at triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.enforce_checklist_item_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.name := btrim(NEW.name);
  NEW.updated_at := now();

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
    IF TG_OP = 'INSERT' THEN
      NEW.created_by := auth.uid();
    END IF;
  END IF;

  -- Enforce that any assignee must be a current member of that trip.
  IF NEW.assigned_to IS NOT NULL AND NOT public.is_trip_member(NEW.trip_id, NEW.assigned_to) THEN
    RAISE EXCEPTION 'ASSIGNEE_NOT_TRIP_MEMBER';
  END IF;

  -- Keep status consistent when unassigned.
  IF NEW.assigned_to IS NULL THEN
    NEW.status := 'needed';
  END IF;

  -- Track deleter cleanly when soft-deleting or restoring.
  IF TG_OP = 'UPDATE' THEN
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
      NEW.deleted_by := coalesce(auth.uid(), NEW.updated_by);
    ELSIF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
      NEW.deleted_by := NULL;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS checklist_items_enforce_invariants ON public.checklist_items;
CREATE TRIGGER checklist_items_enforce_invariants
  BEFORE INSERT OR UPDATE ON public.checklist_items
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_checklist_item_invariants();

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
      v_summary := 'Restored ' || NEW.name;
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

      -- Skip noisy no-op updates.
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

DROP TRIGGER IF EXISTS checklist_items_log_event ON public.checklist_items;
CREATE TRIGGER checklist_items_log_event
  AFTER INSERT OR UPDATE ON public.checklist_items
  FOR EACH ROW
  EXECUTE FUNCTION public.log_checklist_item_event();

-- ============================================================================
-- 3. Row Level Security & Grants
-- ============================================================================

ALTER TABLE public.checklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checklist_item_events ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON public.checklist_items TO authenticated;
GRANT SELECT ON public.checklist_item_events TO authenticated;

DROP POLICY IF EXISTS "checklist_items_select_member" ON public.checklist_items;
CREATE POLICY "checklist_items_select_member"
  ON public.checklist_items
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

DROP POLICY IF EXISTS "checklist_items_insert_member" ON public.checklist_items;
CREATE POLICY "checklist_items_insert_member"
  ON public.checklist_items
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_trip_member(trip_id, auth.uid())
    AND deleted_at IS NULL
  );

DROP POLICY IF EXISTS "checklist_items_update_member" ON public.checklist_items;
CREATE POLICY "checklist_items_update_member"
  ON public.checklist_items
  FOR UPDATE
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()))
  WITH CHECK (public.is_trip_member(trip_id, auth.uid()));

DROP POLICY IF EXISTS "checklist_item_events_select_member" ON public.checklist_item_events;
CREATE POLICY "checklist_item_events_select_member"
  ON public.checklist_item_events
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

-- ============================================================================
-- 4. Atomic claim RPC (prevents two members from claiming the same item)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.claim_checklist_item(p_item_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_item public.checklist_items;
  v_claimer_name text;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT * INTO v_item
  FROM public.checklist_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  -- Explicitly verify caller is a member of this trip.
  IF NOT public.is_trip_member(v_item.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF v_item.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'DELETED');
  END IF;

  IF v_item.assigned_to IS NOT NULL THEN
    SELECT p.display_name INTO v_claimer_name
    FROM public.profiles p
    WHERE p.id = v_item.assigned_to;

    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'ALREADY_CLAIMED',
      'claimed_by', v_item.assigned_to,
      'claimed_by_name', coalesce(v_claimer_name, 'another member')
    );
  END IF;

  UPDATE public.checklist_items
  SET assigned_to = caller_id,
      status = CASE WHEN status = 'needed' THEN 'claimed' ELSE status END,
      updated_by = caller_id
  WHERE id = p_item_id
  RETURNING * INTO v_item;

  RETURN jsonb_build_object('ok', true, 'item', to_jsonb(v_item));
END;
$$;

GRANT EXECUTE ON FUNCTION public.claim_checklist_item(uuid) TO authenticated;

-- ============================================================================
-- 5. Extend leave_trip to unassign the leaving member's checklist items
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
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT role INTO caller_role
  FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = caller_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_MEMBER');
  END IF;

  -- TODO (Phase 5): check caller's net balance in paise across expenses & settlements.
  -- If net_balance_paise <> 0, return jsonb_build_object('ok', false, 'error_code', 'NON_ZERO_BALANCE').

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

  -- Unassign any active checklist items assigned to the leaving member and reset to 'needed'.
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

-- ============================================================================
-- 6. Enable Supabase Realtime publication for checklist_items
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'checklist_items'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.checklist_items;
  END IF;
END;
$$;
