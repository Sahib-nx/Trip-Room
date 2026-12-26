-- Trip Room — Simplified Expense Flow (Always-Equal on equal_all + Linked Cash Part Payment)
-- New migration only (old migrations untouched). Backwards-compatible with older APKs.
--
-- Key guarantees:
--   1. Does NOT convert any existing 'per_expense' trip. Only 'equal_all' trips enforce
--      server-side equal splits (ignoring any solo/custom p_splits from older APKs).
--   2. Preserves departed-member expenses frozen and preserves is_personal when omitted.
--   3. Adds nullable settlements.related_expense_id so cash "gave me part" payments stay
--      linked to their expense (even if the expense is edited or deleted).
--   4. Validates 0 < part_amount <= expense.amount_paise on the server and stays idempotent
--      on client_request_id so retries never duplicate.
--   5. Adds cancel_recorded_cash_settlement() so ONLY the receiver who recorded a confirmed
--      cash payment can cancel it (with immutable finance_history entry).

-- ============================================================================
-- 1. Extend settlements (expand-then-contract)
-- ============================================================================

ALTER TABLE public.settlements
  ADD COLUMN IF NOT EXISTS related_expense_id uuid NULL REFERENCES public.expenses(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS settlements_related_expense_idx
  ON public.settlements (related_expense_id)
  WHERE related_expense_id IS NOT NULL;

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
    'related_expense_id', s.related_expense_id,
    'created_by', s.created_by,
    'responded_by', s.responded_by,
    'responded_at', s.responded_at,
    'created_at', s.created_at
  )
  FROM public.settlements s
  WHERE s.id = p_settlement_id;
$$;

REVOKE ALL ON FUNCTION public.settlement_snapshot(uuid) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 2. Expand record_settlement_received with optional p_related_expense_id
-- ============================================================================

DROP FUNCTION IF EXISTS public.record_settlement_received(uuid, uuid, bigint, text, text);

CREATE OR REPLACE FUNCTION public.record_settlement_received(
  p_trip_id uuid,
  p_from_user_id uuid,
  p_amount_paise bigint,
  p_note text DEFAULT NULL,
  p_client_request_id text DEFAULT NULL,
  p_related_expense_id uuid DEFAULT NULL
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
  v_exp public.expenses;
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

  IF p_related_expense_id IS NOT NULL THEN
    SELECT * INTO v_exp
    FROM public.expenses
    WHERE id = p_related_expense_id AND trip_id = p_trip_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'EXPENSE_NOT_FOUND');
    END IF;
    IF v_exp.payment_source <> 'member' OR v_exp.paid_by <> caller_id THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_EXPENSE_PAYER');
    END IF;
    IF p_amount_paise > v_exp.amount_paise THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'PART_EXCEEDS_EXPENSE');
    END IF;
  END IF;

  INSERT INTO public.settlements (
    trip_id, from_user_id, to_user_id, amount_paise, status, note,
    related_expense_id, client_request_id, created_by, responded_by, responded_at
  )
  VALUES (
    p_trip_id, p_from_user_id, caller_id, p_amount_paise, 'confirmed', v_note,
    p_related_expense_id, v_req_id, caller_id, caller_id, now()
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

GRANT EXECUTE ON FUNCTION public.record_settlement_received(uuid, uuid, bigint, text, text, uuid) TO authenticated;

-- ============================================================================
-- 3. Allow receiver who recorded a confirmed cash payment to cancel it
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cancel_recorded_cash_settlement(p_settlement_id uuid)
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

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  -- Strictly only the receiver who originally recorded the confirmed cash payment.
  IF caller_id <> v_row.to_user_id OR caller_id <> v_row.created_by THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_RECORDED_BY_RECEIVER');
  END IF;

  IF v_row.status <> 'confirmed' THEN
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

GRANT EXECUTE ON FUNCTION public.cancel_recorded_cash_settlement(uuid) TO authenticated;

-- ============================================================================
-- 4. Enforce always-equal strictly on 'equal_all' trips (older APK safe!)
--    Existing 'per_expense' trips are NOT altered.
-- ============================================================================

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
  p_client_request_id text DEFAULT NULL,
  p_is_personal boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip public.trips;
  v_existing_id uuid;
  v_new_id uuid;
  v_req_id text := nullif(btrim(coalesce(p_client_request_id, '')), '');
  v_is_personal boolean := coalesce(p_is_personal, false);
  v_effective_mode text := p_split_mode;
  v_effective_splits jsonb := p_splits;
  v_member_ids uuid[];
  v_snapshot jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT * INTO v_trip FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;
  IF v_trip.ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_req_id IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.expenses
    WHERE trip_id = p_trip_id AND client_request_id = v_req_id;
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
    IF v_is_personal THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'KITTY_CANNOT_BE_PERSONAL');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_PAYMENT_SOURCE');
  END IF;

  IF v_is_personal THEN
    v_effective_mode := 'equal';
    v_effective_splits := jsonb_build_array(
      jsonb_build_object('user_id', p_paid_by, 'amount_paise', p_amount_paise)
    );
  ELSIF v_trip.split_style = 'equal_all' THEN
    -- On equal_all trips, ALWAYS split equally across all current members even if an
    -- older app version sent 'custom' or solo splits.
    v_effective_mode := 'equal';
    SELECT array_agg(tm.user_id ORDER BY tm.user_id ASC)
    INTO v_member_ids
    FROM public.trip_members tm
    WHERE tm.trip_id = p_trip_id;

    v_effective_splits := public.build_equal_splits_json(p_amount_paise, v_member_ids);
  END IF;

  INSERT INTO public.expenses (
    trip_id, title, amount_paise, payment_source, paid_by, kitty_holder_id,
    expense_date, split_mode, is_personal, client_request_id, version, created_by, updated_by
  )
  VALUES (
    p_trip_id, btrim(p_title), p_amount_paise, p_payment_source,
    CASE WHEN p_payment_source = 'member' THEN p_paid_by ELSE NULL END,
    CASE WHEN p_payment_source = 'kitty' THEN p_kitty_holder_id ELSE NULL END,
    p_expense_date, v_effective_mode, v_is_personal, v_req_id, 1, caller_id, caller_id
  )
  RETURNING id INTO v_new_id;

  PERFORM public.validate_and_replace_splits(v_new_id, p_trip_id, p_amount_paise, v_effective_splits);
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
      RETURN jsonb_build_object('ok', true, 'idempotent_replay', true, 'expense', public.expense_snapshot(v_existing_id));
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
  p_splits jsonb,
  p_is_personal boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip_id uuid;
  v_trip public.trips;
  v_row public.expenses;
  v_is_personal boolean;
  v_effective_mode text := p_split_mode;
  v_effective_splits jsonb := p_splits;
  v_member_ids uuid[];
  v_has_departed boolean;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT trip_id INTO v_trip_id FROM public.expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  END IF;

  SELECT * INTO v_trip FROM public.trips WHERE id = v_trip_id FOR UPDATE;
  SELECT * INTO v_row FROM public.expenses WHERE id = p_expense_id FOR UPDATE;

  IF NOT public.is_trip_member(v_row.trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;
  IF v_trip.ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'VERSION_CONFLICT', 'latest', public.expense_snapshot(p_expense_id));
  END IF;
  IF v_row.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'DELETED', 'latest', public.expense_snapshot(p_expense_id));
  END IF;

  v_is_personal := coalesce(p_is_personal, v_row.is_personal);

  IF p_payment_source = 'member' THEN
    IF p_paid_by IS NULL OR NOT public.is_trip_member(v_row.trip_id, p_paid_by) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'PAYER_NOT_IN_TRIP');
    END IF;
  ELSIF p_payment_source = 'kitty' THEN
    IF p_kitty_holder_id IS NULL OR NOT public.is_trip_member(v_row.trip_id, p_kitty_holder_id) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'KITTY_HOLDER_NOT_IN_TRIP');
    END IF;
    IF v_is_personal THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'KITTY_CANNOT_BE_PERSONAL');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_PAYMENT_SOURCE');
  END IF;

  v_has_departed := public.expense_has_departed_member(p_expense_id, v_row.trip_id);

  IF v_is_personal THEN
    v_effective_mode := 'equal';
    v_effective_splits := jsonb_build_array(
      jsonb_build_object('user_id', p_paid_by, 'amount_paise', p_amount_paise)
    );
  ELSIF v_trip.split_style = 'equal_all' AND NOT v_has_departed THEN
    -- On equal_all trips ONLY, always split equally across all current members.
    -- Existing 'per_expense' trips are untouched until explicitly converted.
    v_effective_mode := 'equal';
    SELECT array_agg(tm.user_id ORDER BY tm.user_id ASC)
    INTO v_member_ids
    FROM public.trip_members tm
    WHERE tm.trip_id = v_row.trip_id;

    v_effective_splits := public.build_equal_splits_json(p_amount_paise, v_member_ids);
  END IF;

  v_old := public.expense_snapshot(p_expense_id);

  UPDATE public.expenses
  SET title = btrim(p_title),
      amount_paise = p_amount_paise,
      payment_source = p_payment_source,
      paid_by = CASE WHEN p_payment_source = 'member' THEN p_paid_by ELSE NULL END,
      kitty_holder_id = CASE WHEN p_payment_source = 'kitty' THEN p_kitty_holder_id ELSE NULL END,
      expense_date = p_expense_date,
      split_mode = v_effective_mode,
      is_personal = v_is_personal,
      version = version + 1,
      updated_by = caller_id,
      updated_at = now()
  WHERE id = p_expense_id;

  PERFORM public.validate_and_replace_splits(p_expense_id, v_row.trip_id, p_amount_paise, v_effective_splits);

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
