-- Trip Room — Phase 4: Expenses, Shared Kitty, Optimistic Locking & Immutable History
-- Backwards-compatible (expand-then-contract) with v1.0.0 / v1.1.0 APKs.
-- Safe to re-run (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS).

-- ============================================================================
-- 1. Core tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  title text NOT NULL,
  amount_paise bigint NOT NULL,
  payment_source text NOT NULL,
  paid_by uuid NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  kitty_holder_id uuid NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  expense_date date NOT NULL,
  split_mode text NOT NULL,
  client_request_id text NULL,
  version int NOT NULL DEFAULT 1,
  deleted_at timestamptz NULL,
  deleted_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  updated_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT expenses_title_length CHECK (char_length(btrim(title)) BETWEEN 1 AND 80),
  CONSTRAINT expenses_amount_positive CHECK (amount_paise > 0),
  CONSTRAINT expenses_payment_source_valid CHECK (payment_source IN ('member', 'kitty')),
  CONSTRAINT expenses_payer_consistent CHECK (
    (payment_source = 'member' AND paid_by IS NOT NULL AND kitty_holder_id IS NULL)
    OR (payment_source = 'kitty' AND paid_by IS NULL AND kitty_holder_id IS NOT NULL)
  ),
  CONSTRAINT expenses_split_mode_valid CHECK (split_mode IN ('equal', 'custom')),
  CONSTRAINT expenses_version_positive CHECK (version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS expenses_trip_client_req_unique
  ON public.expenses (trip_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS expenses_trip_date_idx
  ON public.expenses (trip_id, expense_date DESC, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.expense_splits (
  expense_id uuid NOT NULL REFERENCES public.expenses(id) ON DELETE CASCADE,
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  amount_paise bigint NOT NULL,
  PRIMARY KEY (expense_id, user_id),
  CONSTRAINT expense_splits_amount_non_negative CHECK (amount_paise >= 0)
);

CREATE INDEX IF NOT EXISTS expense_splits_trip_user_idx
  ON public.expense_splits (trip_id, user_id);

CREATE TABLE IF NOT EXISTS public.kitty_contributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  contributor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  holder_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  amount_paise bigint NOT NULL,
  contribution_date date NOT NULL,
  note text NULL,
  client_request_id text NULL,
  version int NOT NULL DEFAULT 1,
  deleted_at timestamptz NULL,
  deleted_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  updated_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kitty_contributions_amount_positive CHECK (amount_paise > 0),
  CONSTRAINT kitty_contributions_note_length CHECK (note IS NULL OR char_length(btrim(note)) <= 120),
  CONSTRAINT kitty_contributions_version_positive CHECK (version >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS kitty_trip_client_req_unique
  ON public.kitty_contributions (trip_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS kitty_trip_date_idx
  ON public.kitty_contributions (trip_id, contribution_date DESC, created_at DESC)
  WHERE deleted_at IS NULL;

-- Immutable finance history (old_value, new_value, who, when).
-- Members can ONLY SELECT; NO client INSERT/UPDATE/DELETE grants or policies!
CREATE TABLE IF NOT EXISTS public.finance_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  action text NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_name text NOT NULL,
  old_value jsonb NULL,
  new_value jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT finance_history_entity_valid CHECK (entity_type IN ('expense', 'kitty_contribution')),
  CONSTRAINT finance_history_action_valid CHECK (action IN ('created', 'updated', 'deleted', 'restored'))
);

CREATE INDEX IF NOT EXISTS finance_history_entity_time_idx
  ON public.finance_history (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS finance_history_trip_time_idx
  ON public.finance_history (trip_id, created_at DESC);

-- ============================================================================
-- 2. Row Level Security (SELECT for trip members only; writes strictly via RPCs)
-- ============================================================================

ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kitty_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_history ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.expenses FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.expense_splits FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.kitty_contributions FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.finance_history FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.expenses TO authenticated;
GRANT SELECT ON public.expense_splits TO authenticated;
GRANT SELECT ON public.kitty_contributions TO authenticated;
GRANT SELECT ON public.finance_history TO authenticated;

DROP POLICY IF EXISTS "expenses_select_member" ON public.expenses;
CREATE POLICY "expenses_select_member"
  ON public.expenses
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

DROP POLICY IF EXISTS "expense_splits_select_member" ON public.expense_splits;
CREATE POLICY "expense_splits_select_member"
  ON public.expense_splits
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

DROP POLICY IF EXISTS "kitty_contributions_select_member" ON public.kitty_contributions;
CREATE POLICY "kitty_contributions_select_member"
  ON public.kitty_contributions
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

DROP POLICY IF EXISTS "finance_history_select_member" ON public.finance_history;
CREATE POLICY "finance_history_select_member"
  ON public.finance_history
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

-- ============================================================================
-- 3. Snapshot helpers (preserve member display names in immutable history)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.profile_display_name(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT p.display_name FROM public.profiles p WHERE p.id = p_user_id),
    'Former member'
  );
$$;

CREATE OR REPLACE FUNCTION public.expense_snapshot(p_expense_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', e.id,
    'trip_id', e.trip_id,
    'title', e.title,
    'amount_paise', e.amount_paise,
    'payment_source', e.payment_source,
    'paid_by', e.paid_by,
    'paid_by_name', CASE WHEN e.paid_by IS NOT NULL THEN public.profile_display_name(e.paid_by) ELSE NULL END,
    'kitty_holder_id', e.kitty_holder_id,
    'kitty_holder_name', CASE WHEN e.kitty_holder_id IS NOT NULL THEN public.profile_display_name(e.kitty_holder_id) ELSE NULL END,
    'expense_date', e.expense_date,
    'split_mode', e.split_mode,
    'version', e.version,
    'deleted_at', e.deleted_at,
    'splits', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'user_id', s.user_id,
          'user_name', public.profile_display_name(s.user_id),
          'amount_paise', s.amount_paise
        )
        ORDER BY s.user_id ASC
      )
      FROM public.expense_splits s
      WHERE s.expense_id = e.id
    ), '[]'::jsonb)
  )
  FROM public.expenses e
  WHERE e.id = p_expense_id;
$$;

CREATE OR REPLACE FUNCTION public.kitty_snapshot(p_contribution_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', k.id,
    'trip_id', k.trip_id,
    'contributor_id', k.contributor_id,
    'contributor_name', public.profile_display_name(k.contributor_id),
    'holder_id', k.holder_id,
    'holder_name', public.profile_display_name(k.holder_id),
    'amount_paise', k.amount_paise,
    'contribution_date', k.contribution_date,
    'note', k.note,
    'version', k.version,
    'deleted_at', k.deleted_at
  )
  FROM public.kitty_contributions k
  WHERE k.id = p_contribution_id;
$$;

REVOKE ALL ON FUNCTION public.profile_display_name(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expense_snapshot(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitty_snapshot(uuid) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. Internal split validator
-- ============================================================================

CREATE OR REPLACE FUNCTION public.validate_and_replace_splits(
  p_expense_id uuid,
  p_trip_id uuid,
  p_amount_paise bigint,
  p_splits jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_elem jsonb;
  v_user_id uuid;
  v_share bigint;
  v_sum bigint := 0;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF p_splits IS NULL OR jsonb_typeof(p_splits) <> 'array' OR jsonb_array_length(p_splits) = 0 THEN
    RAISE EXCEPTION 'SPLITS_REQUIRED';
  END IF;

  DELETE FROM public.expense_splits WHERE expense_id = p_expense_id;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_splits) LOOP
    v_user_id := (v_elem->>'user_id')::uuid;
    v_share := (v_elem->>'amount_paise')::bigint;

    IF v_user_id IS NULL OR v_share IS NULL OR v_share < 0 THEN
      RAISE EXCEPTION 'INVALID_SPLIT_ENTRY';
    END IF;

    IF v_user_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'DUPLICATE_SPLIT_MEMBER';
    END IF;
    v_seen := array_append(v_seen, v_user_id);

    IF NOT public.is_trip_member(p_trip_id, v_user_id) THEN
      RAISE EXCEPTION 'SPLIT_MEMBER_NOT_IN_TRIP';
    END IF;

    v_sum := v_sum + v_share;
    INSERT INTO public.expense_splits (expense_id, trip_id, user_id, amount_paise)
    VALUES (p_expense_id, p_trip_id, v_user_id, v_share);
  END LOOP;

  IF v_sum <> p_amount_paise THEN
    RAISE EXCEPTION 'SPLITS_SUM_MISMATCH';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_and_replace_splits(uuid, uuid, bigint, jsonb) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. Expense RPCs (idempotent create, optimistic version lock, immutable history)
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

  IF NOT public.is_trip_member(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_MEMBER');
  END IF;

  -- Idempotency check: retrying with the same client_request_id returns the original expense.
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
  v_row public.expenses;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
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

CREATE OR REPLACE FUNCTION public.delete_expense(
  p_expense_id uuid,
  p_expected_version int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_row public.expenses;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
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

  v_old := public.expense_snapshot(p_expense_id);

  UPDATE public.expenses
  SET deleted_at = now(),
      deleted_by = caller_id,
      version = version + 1,
      updated_by = caller_id,
      updated_at = now()
  WHERE id = p_expense_id;

  v_new := public.expense_snapshot(p_expense_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'expense', p_expense_id, 'deleted',
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'expense', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_expense(
  p_expense_id uuid,
  p_expected_version int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_row public.expenses;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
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

  v_old := public.expense_snapshot(p_expense_id);

  UPDATE public.expenses
  SET deleted_at = NULL,
      deleted_by = NULL,
      version = version + 1,
      updated_by = caller_id,
      updated_at = now()
  WHERE id = p_expense_id;

  v_new := public.expense_snapshot(p_expense_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'expense', p_expense_id, 'restored',
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'expense', v_new);
END;
$$;

-- ============================================================================
-- 6. Shared kitty contribution RPCs
-- ============================================================================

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
  v_row public.kitty_contributions;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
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

CREATE OR REPLACE FUNCTION public.delete_kitty_contribution(
  p_contribution_id uuid,
  p_expected_version int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_row public.kitty_contributions;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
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

  v_old := public.kitty_snapshot(p_contribution_id);

  UPDATE public.kitty_contributions
  SET deleted_at = now(),
      deleted_by = caller_id,
      version = version + 1,
      updated_by = caller_id,
      updated_at = now()
  WHERE id = p_contribution_id;

  v_new := public.kitty_snapshot(p_contribution_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'kitty_contribution', p_contribution_id, 'deleted',
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'contribution', v_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_kitty_contribution(
  p_contribution_id uuid,
  p_expected_version int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_row public.kitty_contributions;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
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

  v_old := public.kitty_snapshot(p_contribution_id);

  UPDATE public.kitty_contributions
  SET deleted_at = NULL,
      deleted_by = NULL,
      version = version + 1,
      updated_by = caller_id,
      updated_at = now()
  WHERE id = p_contribution_id;

  v_new := public.kitty_snapshot(p_contribution_id);

  INSERT INTO public.finance_history (
    trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
  )
  VALUES (
    v_row.trip_id, 'kitty_contribution', p_contribution_id, 'restored',
    caller_id, public.profile_display_name(caller_id), v_old, v_new
  );

  RETURN jsonb_build_object('ok', true, 'contribution', v_new);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_expense(uuid, text, bigint, text, uuid, uuid, date, text, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_expense(uuid, int, text, bigint, text, uuid, uuid, date, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_expense(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_expense(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_kitty_contribution(uuid, uuid, uuid, bigint, date, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_kitty_contribution(uuid, int, uuid, uuid, bigint, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_kitty_contribution(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_kitty_contribution(uuid, int) TO authenticated;

-- ============================================================================
-- 7. Extend leave_trip: block leaving if member appears in ANY expense, split,
--    or kitty entry (including soft-deleted ones, because they can be restored).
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

  -- Until Phase 5 (settlements & net balance = 0), block leaving if the member appears
  -- in ANY expense, split, or kitty entry — INCLUDING soft-deleted records that can be restored.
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

  -- Unassign any active checklist items assigned to the leaving member.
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
-- 8. Enable Supabase Realtime publication for live expense & kitty updates
-- ============================================================================

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['expenses', 'expense_splits', 'kitty_contributions'] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = v_table
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    END IF;
  END LOOP;
END;
$$;
