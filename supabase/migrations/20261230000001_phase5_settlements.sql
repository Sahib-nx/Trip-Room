-- Trip Room — Phase 5: Balances, Settlements, End/Reopen Trip & DB Guards
-- New migration only (old migrations untouched). Backwards-compatible with v1.0.0/v1.1.0 APKs.
-- Safe to run once on an existing Phase 1–4 + Pre-Phase 5 database.

-- ============================================================================
-- 1. Extend trips (expand-then-contract: nullable columns)
-- ============================================================================

ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS ended_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS ended_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL;

-- ============================================================================
-- 2. Settlements table (RLS: members SELECT only; writes strictly via RPCs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  from_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  to_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  amount_paise bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  note text NULL,
  client_request_id text NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  responded_by uuid NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  responded_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlements_amount_positive CHECK (amount_paise > 0),
  CONSTRAINT settlements_different_users CHECK (from_user_id <> to_user_id),
  CONSTRAINT settlements_status_valid CHECK (
    status IN ('pending', 'confirmed', 'rejected', 'cancelled')
  ),
  CONSTRAINT settlements_note_length CHECK (note IS NULL OR char_length(btrim(note)) <= 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS settlements_trip_client_req_unique
  ON public.settlements (trip_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS settlements_trip_time_idx
  ON public.settlements (trip_id, created_at DESC);

ALTER TABLE public.settlements ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.settlements FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.settlements TO authenticated;

DROP POLICY IF EXISTS "settlements_select_member" ON public.settlements;
CREATE POLICY "settlements_select_member"
  ON public.settlements
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

-- ============================================================================
-- 3. Expand immutable finance_history constraints to include settlements
-- ============================================================================

ALTER TABLE public.finance_history
  DROP CONSTRAINT IF EXISTS finance_history_entity_valid;
ALTER TABLE public.finance_history
  ADD CONSTRAINT finance_history_entity_valid
  CHECK (entity_type IN ('expense', 'kitty_contribution', 'settlement'));

ALTER TABLE public.finance_history
  DROP CONSTRAINT IF EXISTS finance_history_action_valid;
ALTER TABLE public.finance_history
  ADD CONSTRAINT finance_history_action_valid
  CHECK (action IN ('created', 'updated', 'deleted', 'restored', 'confirmed', 'rejected', 'cancelled'));

-- ============================================================================
-- 4. Helpers: is_trip_ended, settlement_snapshot, get_member_net_balance_paise
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_trip_ended(p_trip_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.trips t
    WHERE t.id = p_trip_id
      AND t.ended_at IS NOT NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.settlement_snapshot(p_settlement_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', s.id,
    'trip_id', s.trip_id,
    'from_user_id', s.from_user_id,
    'from_user_name', public.profile_display_name(s.from_user_id),
    'to_user_id', s.to_user_id,
    'to_user_name', public.profile_display_name(s.to_user_id),
    'amount_paise', s.amount_paise,
    'status', s.status,
    'note', s.note,
    'created_by', s.created_by,
    'responded_by', s.responded_by,
    'responded_at', s.responded_at,
    'created_at', s.created_at
  )
  FROM public.settlements s
  WHERE s.id = p_settlement_id;
$$;

-- Exact integer-paise net balance for a member (matches client computeNetBalances).
-- Positive = owed TO the member. Negative = member OWES others.
CREATE OR REPLACE FUNCTION public.get_member_net_balance_paise(
  p_trip_id uuid,
  p_user_id uuid
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (
    -- Member-paid expenses
    coalesce((
      SELECT sum(e.amount_paise)::bigint
      FROM public.expenses e
      WHERE e.trip_id = p_trip_id
        AND e.deleted_at IS NULL
        AND e.payment_source = 'member'
        AND e.paid_by = p_user_id
    ), 0)
    -- Kitty-paid expenses credited to the kitty holder who fronted the cash
    + coalesce((
      SELECT sum(e.amount_paise)::bigint
      FROM public.expenses e
      WHERE e.trip_id = p_trip_id
        AND e.deleted_at IS NULL
        AND e.payment_source = 'kitty'
        AND e.kitty_holder_id = p_user_id
    ), 0)
    -- Subtract member's own expense splits
    - coalesce((
      SELECT sum(sp.amount_paise)::bigint
      FROM public.expense_splits sp
      JOIN public.expenses e ON e.id = sp.expense_id
      WHERE sp.trip_id = p_trip_id
        AND e.deleted_at IS NULL
        AND sp.user_id = p_user_id
    ), 0)
    -- Kitty contributions made by member
    + coalesce((
      SELECT sum(k.amount_paise)::bigint
      FROM public.kitty_contributions k
      WHERE k.trip_id = p_trip_id
        AND k.deleted_at IS NULL
        AND k.contributor_id = p_user_id
    ), 0)
    -- Subtract kitty cash held by member
    - coalesce((
      SELECT sum(k.amount_paise)::bigint
      FROM public.kitty_contributions k
      WHERE k.trip_id = p_trip_id
        AND k.deleted_at IS NULL
        AND k.holder_id = p_user_id
    ), 0)
    -- Confirmed outgoing settlements (payer)
    + coalesce((
      SELECT sum(st.amount_paise)::bigint
      FROM public.settlements st
      WHERE st.trip_id = p_trip_id
        AND st.status = 'confirmed'
        AND st.from_user_id = p_user_id
    ), 0)
    -- Subtract confirmed incoming settlements (receiver)
    - coalesce((
      SELECT sum(st.amount_paise)::bigint
      FROM public.settlements st
      WHERE st.trip_id = p_trip_id
        AND st.status = 'confirmed'
        AND st.to_user_id = p_user_id
    ), 0)
  )::bigint;
$$;

REVOKE ALL ON FUNCTION public.settlement_snapshot(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_trip_ended(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_member_net_balance_paise(uuid, uuid) TO authenticated;

-- ============================================================================
-- 5. Admin RPCs: end_trip & reopen_trip
-- ============================================================================

CREATE OR REPLACE FUNCTION public.end_trip(p_trip_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip public.trips;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_NOT_FOUND');
  END IF;

  IF NOT public.is_trip_admin(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_ADMIN');
  END IF;

  UPDATE public.trips
  SET ended_at = coalesce(ended_at, now()),
      ended_by = coalesce(ended_by, caller_id),
      updated_at = now()
  WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  RETURN jsonb_build_object('ok', true, 'trip', to_jsonb(v_trip));
END;
$$;

CREATE OR REPLACE FUNCTION public.reopen_trip(p_trip_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip public.trips;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_NOT_FOUND');
  END IF;

  IF NOT public.is_trip_admin(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_ADMIN');
  END IF;

  UPDATE public.trips
  SET ended_at = NULL,
      ended_by = NULL,
      updated_at = now()
  WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  RETURN jsonb_build_object('ok', true, 'trip', to_jsonb(v_trip));
END;
$$;

-- ============================================================================
-- 6. Settlement RPCs (allowed even on ended trips so members can settle up!)
-- ============================================================================

-- Payer records payment as 'pending' (receiver MUST confirm).
CREATE OR REPLACE FUNCTION public.record_settlement_payment(
  p_trip_id uuid,
  p_to_user_id uuid,
  p_amount_paise bigint,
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
  v_snap jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.settlements
    WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotent_replay', true,
        'settlement', public.settlement_snapshot(v_existing_id)
      );
    END IF;
  END IF;

  IF p_to_user_id IS NULL OR p_to_user_id = caller_id THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_RECEIVER');
  END IF;

  IF NOT public.is_trip_member(p_trip_id, p_to_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'RECEIVER_NOT_IN_TRIP');
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_AMOUNT');
  END IF;

  INSERT INTO public.settlements (
    trip_id, from_user_id, to_user_id, amount_paise, status, note,
    client_request_id, created_by
  )
  VALUES (
    p_trip_id, caller_id, p_to_user_id, p_amount_paise, 'pending', v_note,
    v_req_id, caller_id
  )
  RETURNING id INTO v_new_id;

  v_snap := public.settlement_snapshot(v_new_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    p_trip_id, 'settlement', v_new_id, 'created',
    caller_id, public.profile_display_name(caller_id), NULL, v_snap
  );

  RETURN jsonb_build_object('ok', true, 'idempotent_replay', false, 'settlement', v_snap);
END;
$$;

-- Receiver records cash payment directly as 'confirmed'.
CREATE OR REPLACE FUNCTION public.record_settlement_received(
  p_trip_id uuid,
  p_from_user_id uuid,
  p_amount_paise bigint,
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
  v_snap jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.settlements
    WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotent_replay', true,
        'settlement', public.settlement_snapshot(v_existing_id)
      );
    END IF;
  END IF;

  IF p_from_user_id IS NULL OR p_from_user_id = caller_id THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_PAYER');
  END IF;

  IF NOT public.is_trip_member(p_trip_id, p_from_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'PAYER_NOT_IN_TRIP');
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_AMOUNT');
  END IF;

  INSERT INTO public.settlements (
    trip_id, from_user_id, to_user_id, amount_paise, status, note,
    client_request_id, created_by, responded_by, responded_at
  )
  VALUES (
    p_trip_id, p_from_user_id, caller_id, p_amount_paise, 'confirmed', v_note,
    v_req_id, caller_id, caller_id, now()
  )
  RETURNING id INTO v_new_id;

  v_snap := public.settlement_snapshot(v_new_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    p_trip_id, 'settlement', v_new_id, 'confirmed',
    caller_id, public.profile_display_name(caller_id), NULL, v_snap
  );

  RETURN jsonb_build_object('ok', true, 'idempotent_replay', false, 'settlement', v_snap);
END;
$$;

-- Strictly RECEIVER-only confirmation/rejection of a pending settlement.
CREATE OR REPLACE FUNCTION public.respond_to_settlement(
  p_settlement_id uuid,
  p_confirm boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_row public.settlements;
  v_old jsonb;
  v_new jsonb;
  v_status text := CASE WHEN p_confirm THEN 'confirmed' ELSE 'rejected' END;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT trip_id INTO v_trip_id FROM public.settlements WHERE id = p_settlement_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = v_trip_id FOR UPDATE;

  SELECT * INTO v_row FROM public.settlements WHERE id = p_settlement_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF caller_id <> v_row.to_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_RECEIVER');
  END IF;

  IF v_row.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_STATUS');
  END IF;

  v_old := public.settlement_snapshot(p_settlement_id);

  UPDATE public.settlements
  SET status = v_status,
      responded_by = caller_id,
      responded_at = now(),
      updated_at = now()
  WHERE id = p_settlement_id;

  v_new := public.settlement_snapshot(p_settlement_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'settlement', p_settlement_id, v_status,
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'settlement', v_new);
END;
$$;

-- Strictly PAYER-only cancellation of their own pending settlement.
CREATE OR REPLACE FUNCTION public.cancel_settlement(p_settlement_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_row public.settlements;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT trip_id INTO v_trip_id FROM public.settlements WHERE id = p_settlement_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = v_trip_id FOR UPDATE;

  SELECT * INTO v_row FROM public.settlements WHERE id = p_settlement_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF caller_id <> v_row.from_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_PAYER');
  END IF;

  IF v_row.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_STATUS');
  END IF;

  v_old := public.settlement_snapshot(p_settlement_id);

  UPDATE public.settlements
  SET status = 'cancelled',
      responded_by = caller_id,
      responded_at = now(),
      updated_at = now()
  WHERE id = p_settlement_id;

  v_new := public.settlement_snapshot(p_settlement_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'settlement', p_settlement_id, 'cancelled',
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'settlement', v_new);
END;
$$;

GRANT EXECUTE ON FUNCTION public.end_trip(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_trip(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_settlement_payment(uuid, uuid, bigint, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_settlement_received(uuid, uuid, bigint, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.respond_to_settlement(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_settlement(uuid) TO authenticated;

-- ============================================================================
-- 7. Block checklist, expense & kitty writes on ended trips IN THE DATABASE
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
  -- Block new or edited checklist items on ended trips in the database.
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

  SELECT * INTO v_item FROM public.checklist_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  IF NOT public.is_trip_member(v_item.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  IF public.is_trip_ended(v_item.trip_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_item.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'DELETED');
  END IF;

  IF v_item.assigned_to IS NOT NULL THEN
    SELECT p.display_name INTO v_claimer_name FROM public.profiles p WHERE p.id = v_item.assigned_to;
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

CREATE OR REPLACE FUNCTION public.create_expense(
  p_trip_id uuid, p_title text, p_amount_paise bigint, p_payment_source text,
  p_paid_by uuid, p_kitty_holder_id uuid, p_expense_date date, p_split_mode text,
  p_splits jsonb, p_client_request_id text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_ended_at timestamptz;
  v_existing_id uuid;
  v_new_id uuid;
  v_req_id text := nullif(btrim(coalesce(p_client_request_id, '')), '');
  v_snapshot jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;

  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;
  IF v_ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.expenses WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'idempotent_replay', true, 'expense', public.expense_snapshot(v_existing_id));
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
  ) RETURNING id INTO v_new_id;

  PERFORM public.validate_and_replace_splits(v_new_id, p_trip_id, p_amount_paise, p_splits);
  v_snapshot := public.expense_snapshot(v_new_id);

  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (p_trip_id, 'expense', v_new_id, 'created', caller_id, public.profile_display_name(caller_id), NULL, v_snapshot);

  RETURN jsonb_build_object('ok', true, 'idempotent_replay', false, 'expense', v_snapshot);
EXCEPTION WHEN unique_violation THEN
  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.expenses WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'idempotent_replay', true, 'expense', public.expense_snapshot(v_existing_id));
    END IF;
  END IF;
  RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_expense(
  p_expense_id uuid, p_expected_version int, p_title text, p_amount_paise bigint,
  p_payment_source text, p_paid_by uuid, p_kitty_holder_id uuid, p_expense_date date,
  p_split_mode text, p_splits jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_ended_at timestamptz;
  v_row public.expenses;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;
  SELECT trip_id INTO v_trip_id FROM public.expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND'); END IF;

  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER'); END IF;
  IF v_ended_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED'); END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', public.expense_snapshot(p_expense_id));
  END IF;
  IF v_row.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'DELETED', 'latest', public.expense_snapshot(p_expense_id));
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
  SET title = btrim(p_title), amount_paise = p_amount_paise, payment_source = p_payment_source,
      paid_by = CASE WHEN p_payment_source = 'member' THEN p_paid_by ELSE NULL END,
      kitty_holder_id = CASE WHEN p_payment_source = 'kitty' THEN p_kitty_holder_id ELSE NULL END,
      expense_date = p_expense_date, split_mode = p_split_mode,
      version = version + 1, updated_by = caller_id, updated_at = now()
  WHERE id = p_expense_id;

  PERFORM public.validate_and_replace_splits(p_expense_id, v_row.trip_id, p_amount_paise, p_splits);
  v_new := public.expense_snapshot(p_expense_id);

  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (v_row.trip_id, 'expense', p_expense_id, 'updated', caller_id, public.profile_display_name(caller_id), v_old, v_new);

  RETURN jsonb_build_object('ok', true, 'expense', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_expense(p_expense_id uuid, p_expected_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_ended_at timestamptz;
  v_row public.expenses;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;
  SELECT trip_id INTO v_trip_id FROM public.expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND'); END IF;

  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER'); END IF;
  IF v_ended_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED'); END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', public.expense_snapshot(p_expense_id));
  END IF;

  v_old := public.expense_snapshot(p_expense_id);
  UPDATE public.expenses SET deleted_at = now(), deleted_by = caller_id, version = version + 1, updated_by = caller_id, updated_at = now()
  WHERE id = p_expense_id;
  v_new := public.expense_snapshot(p_expense_id);

  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (v_row.trip_id, 'expense', p_expense_id, 'deleted', caller_id, public.profile_display_name(caller_id), v_old, v_new);

  RETURN jsonb_build_object('ok', true, 'expense', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_expense(p_expense_id uuid, p_expected_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_ended_at timestamptz;
  v_row public.expenses;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;
  SELECT trip_id INTO v_trip_id FROM public.expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND'); END IF;

  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER'); END IF;
  IF v_ended_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED'); END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', public.expense_snapshot(p_expense_id));
  END IF;

  v_old := public.expense_snapshot(p_expense_id);
  UPDATE public.expenses SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_by = caller_id, updated_at = now()
  WHERE id = p_expense_id;
  v_new := public.expense_snapshot(p_expense_id);

  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (v_row.trip_id, 'expense', p_expense_id, 'restored', caller_id, public.profile_display_name(caller_id), v_old, v_new);

  RETURN jsonb_build_object('ok', true, 'expense', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_kitty_contribution(
  p_trip_id uuid, p_contributor_id uuid, p_holder_id uuid, p_amount_paise bigint,
  p_contribution_date date, p_note text DEFAULT NULL, p_client_request_id text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_ended_at timestamptz;
  v_existing_id uuid;
  v_new_id uuid;
  v_req_id text := nullif(btrim(coalesce(p_client_request_id, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_snapshot jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;
  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;
  IF v_ended_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED'); END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id FROM public.kitty_contributions WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'idempotent_replay', true, 'contribution', public.kitty_snapshot(v_existing_id));
    END IF;
  END IF;

  IF NOT public.is_trip_member(p_trip_id, p_contributor_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'CONTRIBUTOR_NOT_IN_TRIP'); END IF;
  IF NOT public.is_trip_member(p_trip_id, p_holder_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'HOLDER_NOT_IN_TRIP'); END IF;

  INSERT INTO public.kitty_contributions (
    trip_id, contributor_id, holder_id, amount_paise, contribution_date, note,
    client_request_id, version, created_by, updated_by
  )
  VALUES (p_trip_id, p_contributor_id, p_holder_id, p_amount_paise, p_contribution_date, v_note, v_req_id, 1, caller_id, caller_id)
  RETURNING id INTO v_new_id;

  v_snapshot := public.kitty_snapshot(v_new_id);
  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (p_trip_id, 'kitty_contribution', v_new_id, 'created', caller_id, public.profile_display_name(caller_id), NULL, v_snapshot);

  RETURN jsonb_build_object('ok', true, 'idempotent_replay', false, 'contribution', v_snapshot);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_kitty_contribution(
  p_contribution_id uuid, p_expected_version int, p_contributor_id uuid, p_holder_id uuid,
  p_amount_paise bigint, p_contribution_date date, p_note text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_ended_at timestamptz;
  v_row public.kitty_contributions;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;
  SELECT trip_id INTO v_trip_id FROM public.kitty_contributions WHERE id = p_contribution_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND'); END IF;

  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.kitty_contributions WHERE id = p_contribution_id FOR UPDATE;
  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER'); END IF;
  IF v_ended_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED'); END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', public.kitty_snapshot(p_contribution_id));
  END IF;
  IF v_row.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'DELETED', 'latest', public.kitty_snapshot(p_contribution_id));
  END IF;
  IF NOT public.is_trip_member(v_row.trip_id, p_contributor_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'CONTRIBUTOR_NOT_IN_TRIP'); END IF;
  IF NOT public.is_trip_member(v_row.trip_id, p_holder_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'HOLDER_NOT_IN_TRIP'); END IF;

  v_old := public.kitty_snapshot(p_contribution_id);
  UPDATE public.kitty_contributions
  SET contributor_id = p_contributor_id, holder_id = p_holder_id, amount_paise = p_amount_paise,
      contribution_date = p_contribution_date, note = v_note,
      version = version + 1, updated_by = caller_id, updated_at = now()
  WHERE id = p_contribution_id;
  v_new := public.kitty_snapshot(p_contribution_id);

  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (v_row.trip_id, 'kitty_contribution', p_contribution_id, 'updated', caller_id, public.profile_display_name(caller_id), v_old, v_new);

  RETURN jsonb_build_object('ok', true, 'contribution', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_kitty_contribution(p_contribution_id uuid, p_expected_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_ended_at timestamptz;
  v_row public.kitty_contributions;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;
  SELECT trip_id INTO v_trip_id FROM public.kitty_contributions WHERE id = p_contribution_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND'); END IF;

  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.kitty_contributions WHERE id = p_contribution_id FOR UPDATE;
  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER'); END IF;
  IF v_ended_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED'); END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', public.kitty_snapshot(p_contribution_id));
  END IF;

  v_old := public.kitty_snapshot(p_contribution_id);
  UPDATE public.kitty_contributions SET deleted_at = now(), deleted_by = caller_id, version = version + 1, updated_by = caller_id, updated_at = now()
  WHERE id = p_contribution_id;
  v_new := public.kitty_snapshot(p_contribution_id);

  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (v_row.trip_id, 'kitty_contribution', p_contribution_id, 'deleted', caller_id, public.profile_display_name(caller_id), v_old, v_new);

  RETURN jsonb_build_object('ok', true, 'contribution', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_kitty_contribution(p_contribution_id uuid, p_expected_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_ended_at timestamptz;
  v_row public.kitty_contributions;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;
  SELECT trip_id INTO v_trip_id FROM public.kitty_contributions WHERE id = p_contribution_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND'); END IF;

  SELECT ended_at INTO v_ended_at FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.kitty_contributions WHERE id = p_contribution_id FOR UPDATE;
  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER'); END IF;
  IF v_ended_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED'); END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', public.kitty_snapshot(p_contribution_id));
  END IF;

  v_old := public.kitty_snapshot(p_contribution_id);
  UPDATE public.kitty_contributions SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_by = caller_id, updated_at = now()
  WHERE id = p_contribution_id;
  v_new := public.kitty_snapshot(p_contribution_id);

  INSERT INTO public.finance_history (trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value)
  VALUES (v_row.trip_id, 'kitty_contribution', p_contribution_id, 'restored', caller_id, public.profile_display_name(caller_id), v_old, v_new);

  RETURN jsonb_build_object('ok', true, 'contribution', v_new);
END;
$$;

-- ============================================================================
-- 8. Upgrade leave_trip & remove_trip_member to enforce balance = 0 AND
--    no pending settlements (keeping trips row lock FIRST).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.leave_trip(p_trip_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  caller_role text;
  total_members int;
  other_admins int;
  v_balance bigint;
  v_pending boolean;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_MEMBER'); END IF;

  SELECT role INTO caller_role FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = caller_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_MEMBER'); END IF;

  SELECT count(*)::int INTO total_members FROM public.trip_members WHERE trip_id = p_trip_id;
  IF total_members = 1 THEN
    DELETE FROM public.trips WHERE id = p_trip_id;
    RETURN jsonb_build_object('ok', true, 'trip_deleted', true);
  END IF;

  IF caller_role = 'admin' THEN
    SELECT count(*)::int INTO other_admins FROM public.trip_members
    WHERE trip_id = p_trip_id AND user_id <> caller_id AND role = 'admin';
    IF other_admins = 0 THEN RETURN jsonb_build_object('ok', false, 'error_code', 'SOLE_ADMIN'); END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.settlements st
    WHERE st.trip_id = p_trip_id AND st.status = 'pending'
      AND (st.from_user_id = caller_id OR st.to_user_id = caller_id)
  ) INTO v_pending;

  IF v_pending THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'PENDING_SETTLEMENTS');
  END IF;

  v_balance := public.get_member_net_balance_paise(p_trip_id, caller_id);
  IF v_balance <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NON_ZERO_BALANCE', 'balance_paise', v_balance);
  END IF;

  UPDATE public.checklist_items
  SET assigned_to = NULL, status = 'needed', updated_by = caller_id
  WHERE trip_id = p_trip_id AND assigned_to = caller_id AND deleted_at IS NULL;

  DELETE FROM public.trip_members WHERE trip_id = p_trip_id AND user_id = caller_id;
  RETURN jsonb_build_object('ok', true, 'trip_deleted', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_trip_member(p_trip_id uuid, p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  target_role text;
  v_balance bigint;
  v_pending boolean;
  new_link public.trip_invite_links;
  new_code text;
  attempt int := 0;
BEGIN
  IF caller_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED'); END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_NOT_FOUND'); END IF;
  IF NOT public.is_trip_admin(p_trip_id, caller_id) THEN RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_ADMIN'); END IF;
  IF p_user_id = caller_id THEN RETURN jsonb_build_object('ok', false, 'error_code', 'CANNOT_REMOVE_SELF'); END IF;

  SELECT role INTO target_role FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error_code', 'MEMBER_NOT_FOUND'); END IF;
  IF target_role = 'admin' THEN RETURN jsonb_build_object('ok', false, 'error_code', 'CANNOT_REMOVE_ADMIN'); END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.settlements st
    WHERE st.trip_id = p_trip_id AND st.status = 'pending'
      AND (st.from_user_id = p_user_id OR st.to_user_id = p_user_id)
  ) INTO v_pending;

  IF v_pending THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'PENDING_SETTLEMENTS');
  END IF;

  v_balance := public.get_member_net_balance_paise(p_trip_id, p_user_id);
  IF v_balance <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NON_ZERO_BALANCE', 'balance_paise', v_balance);
  END IF;

  UPDATE public.checklist_items
  SET assigned_to = NULL, status = 'needed', updated_by = caller_id
  WHERE trip_id = p_trip_id AND assigned_to = p_user_id AND deleted_at IS NULL;

  DELETE FROM public.trip_members WHERE trip_id = p_trip_id AND user_id = p_user_id;

  LOOP
    attempt := attempt + 1;
    new_code := public.generate_invite_code();
    BEGIN
      INSERT INTO public.trip_invite_links (trip_id, token, short_code, expires_at, created_by)
      VALUES (p_trip_id, public.generate_invite_token(), new_code, now() + interval '7 days', caller_id)
      ON CONFLICT (trip_id) DO UPDATE SET
        token = EXCLUDED.token, short_code = EXCLUDED.short_code,
        expires_at = EXCLUDED.expires_at, created_by = EXCLUDED.created_by, updated_at = now()
      RETURNING * INTO new_link;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF attempt >= 5 THEN RAISE EXCEPTION 'INVITE_CODE_COLLISION'; END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'invite_link', to_jsonb(new_link));
END;
$$;

-- ============================================================================
-- 9. Enable Supabase Realtime for settlements
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'settlements'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.settlements;
  END IF;
END;
$$;
