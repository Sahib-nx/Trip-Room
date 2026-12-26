-- Trip Room — Phase 5B: Trip Split Style ("Split total equally" / "Choose per expense")
-- New migration only (old migrations untouched). Backwards-compatible with older APKs.
--
-- Key guarantees:
--   1. Existing trips stay on 'per_expense'. New trips default to 'equal_all' in create_trip().
--   2. Older APKs omitting p_is_personal on update_expense keep the existing is_personal flag
--      (never silently turning a personal expense into a shared one).
--   3. Departed members' history stays frozen: recalculation SKIPS any expense where a payer,
--      kitty holder, or existing split member is no longer in trip_members.
--   4. Kitty expenses can NEVER be marked personal (DB CHECK constraint + RPC guard).
--   5. Every automatic split recalculation is logged in immutable public.finance_history.
--   6. public.expense_splits remains materialized on the server so older APKs compute
--      the exact same balances down to the last paisa.

-- ============================================================================
-- 1. Extend trips & expenses (expand-then-contract)
-- ============================================================================

ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS split_style text NOT NULL DEFAULT 'per_expense';

ALTER TABLE public.trips
  DROP CONSTRAINT IF EXISTS trips_split_style_valid;
ALTER TABLE public.trips
  ADD CONSTRAINT trips_split_style_valid
  CHECK (split_style IN ('equal_all', 'per_expense'));

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS is_personal boolean NOT NULL DEFAULT false;

ALTER TABLE public.expenses
  DROP CONSTRAINT IF EXISTS expenses_kitty_not_personal;
ALTER TABLE public.expenses
  ADD CONSTRAINT expenses_kitty_not_personal
  CHECK (NOT (payment_source = 'kitty' AND is_personal));

-- ============================================================================
-- 2. Include is_personal in immutable expense snapshots
-- ============================================================================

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
    'is_personal', e.is_personal,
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

REVOKE ALL ON FUNCTION public.expense_snapshot(uuid) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 3. Internal helpers for deterministic equal splits across active members
-- ============================================================================

-- Builds a deterministic equal-split JSON array across a sorted uuid[] list.
-- Leftover paise (amount % count) go +1 paisa each in ascending user_id order.
CREATE OR REPLACE FUNCTION public.build_equal_splits_json(
  p_amount_paise bigint,
  p_user_ids uuid[]
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  WITH sorted AS (
    SELECT u, row_number() OVER (ORDER BY u ASC) - 1 AS idx,
           count(*) OVER () AS cnt
    FROM (SELECT DISTINCT unnest(p_user_ids) AS u) d
  )
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'user_id', s.u,
        'amount_paise',
        (p_amount_paise / s.cnt) + CASE WHEN s.idx < (p_amount_paise % s.cnt) THEN 1 ELSE 0 END
      )
      ORDER BY s.u ASC
    ),
    '[]'::jsonb
  )
  FROM sorted s;
$$;

-- Returns true if an expense involves any user who is no longer in trip_members.
CREATE OR REPLACE FUNCTION public.expense_has_departed_member(
  p_expense_id uuid,
  p_trip_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (
    EXISTS (
      SELECT 1
      FROM public.expenses e
      WHERE e.id = p_expense_id
        AND (
          (e.paid_by IS NOT NULL AND NOT public.is_trip_member(p_trip_id, e.paid_by))
          OR (e.kitty_holder_id IS NOT NULL AND NOT public.is_trip_member(p_trip_id, e.kitty_holder_id))
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.expense_splits sp
      WHERE sp.expense_id = p_expense_id
        AND NOT public.is_trip_member(p_trip_id, sp.user_id)
    )
  );
$$;

-- Recomputes active, non-personal, equal-mode expenses across ALL current trip members.
-- Skips (freezes) any expense with custom splits, is_personal = true, or a departed member.
-- Logs every expense whose splits actually changed in immutable public.finance_history.
-- Caller MUST already hold `FOR UPDATE` on public.trips(p_trip_id).
CREATE OR REPLACE FUNCTION public.recompute_trip_equal_splits(
  p_trip_id uuid,
  p_actor_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_member_ids uuid[];
  v_exp public.expenses;
  v_old_splits jsonb;
  v_new_splits jsonb;
  v_old_snap jsonb;
  v_new_snap jsonb;
  v_recomputed_count int := 0;
  v_skipped_custom int := 0;
  v_skipped_personal int := 0;
  v_skipped_departed int := 0;
BEGIN
  SELECT array_agg(tm.user_id ORDER BY tm.user_id ASC)
  INTO v_member_ids
  FROM public.trip_members tm
  WHERE tm.trip_id = p_trip_id;

  IF v_member_ids IS NULL OR array_length(v_member_ids, 1) = 0 THEN
    RETURN jsonb_build_object(
      'recomputed_count', 0,
      'skipped_custom_count', 0,
      'skipped_personal_count', 0,
      'skipped_departed_count', 0
    );
  END IF;

  FOR v_exp IN
    SELECT *
    FROM public.expenses e
    WHERE e.trip_id = p_trip_id
      AND e.deleted_at IS NULL
    ORDER BY e.created_at ASC, e.id ASC
    FOR UPDATE
  LOOP
    IF v_exp.is_personal THEN
      v_skipped_personal := v_skipped_personal + 1;
      CONTINUE;
    END IF;

    IF v_exp.split_mode = 'custom' THEN
      v_skipped_custom := v_skipped_custom + 1;
      CONTINUE;
    END IF;

    IF public.expense_has_departed_member(v_exp.id, p_trip_id) THEN
      v_skipped_departed := v_skipped_departed + 1;
      CONTINUE;
    END IF;

    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object('user_id', sp.user_id, 'amount_paise', sp.amount_paise)
        ORDER BY sp.user_id ASC
      ),
      '[]'::jsonb
    )
    INTO v_old_splits
    FROM public.expense_splits sp
    WHERE sp.expense_id = v_exp.id;

    v_new_splits := public.build_equal_splits_json(v_exp.amount_paise, v_member_ids);

    IF v_old_splits IS DISTINCT FROM v_new_splits THEN
      v_old_snap := public.expense_snapshot(v_exp.id);

      PERFORM public.validate_and_replace_splits(v_exp.id, p_trip_id, v_exp.amount_paise, v_new_splits);

      UPDATE public.expenses
      SET version = version + 1,
          updated_by = coalesce(p_actor_id, updated_by),
          updated_at = now()
      WHERE id = v_exp.id;

      v_new_snap := public.expense_snapshot(v_exp.id)
        || jsonb_build_object('auto_reason', p_reason);

      INSERT INTO public.finance_history (
        trip_id, entity_type, entity_id, action, actor_id, actor_name, old_value, new_value
      )
      VALUES (
        p_trip_id,
        'expense',
        v_exp.id,
        'updated',
        coalesce(p_actor_id, v_exp.updated_by),
        public.profile_display_name(coalesce(p_actor_id, v_exp.updated_by)),
        v_old_snap,
        v_new_snap
      );

      v_recomputed_count := v_recomputed_count + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'recomputed_count', v_recomputed_count,
    'skipped_custom_count', v_skipped_custom,
    'skipped_personal_count', v_skipped_personal,
    'skipped_departed_count', v_skipped_departed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.build_equal_splits_json(bigint, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expense_has_departed_member(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recompute_trip_equal_splits(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. Update create_trip (new trips default to 'equal_all'; keep older APK compat)
-- ============================================================================

DROP FUNCTION IF EXISTS public.create_trip(text, text, date, date);

CREATE OR REPLACE FUNCTION public.create_trip(
  p_name text,
  p_trip_type text,
  p_start_date date,
  p_end_date date,
  p_split_style text DEFAULT 'equal_all'
)
RETURNS public.trips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_style text := coalesce(nullif(btrim(p_split_style), ''), 'equal_all');
  new_trip public.trips;
  new_code text;
  attempt int := 0;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF v_style NOT IN ('equal_all', 'per_expense') THEN
    RAISE EXCEPTION 'INVALID_SPLIT_STYLE';
  END IF;

  INSERT INTO public.trips (name, trip_type, start_date, end_date, created_by, split_style)
  VALUES (btrim(p_name), p_trip_type, p_start_date, p_end_date, caller_id, v_style)
  RETURNING * INTO new_trip;

  INSERT INTO public.trip_members (trip_id, user_id, role)
  VALUES (new_trip.id, caller_id, 'admin');

  LOOP
    attempt := attempt + 1;
    new_code := public.generate_invite_code();
    BEGIN
      INSERT INTO public.trip_invite_links (trip_id, token, short_code, expires_at, created_by)
      VALUES (new_trip.id, public.generate_invite_token(), new_code, now() + interval '7 days', caller_id);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF attempt >= 5 THEN
        RAISE EXCEPTION 'INVITE_CODE_COLLISION';
      END IF;
    END;
  END LOOP;

  RETURN new_trip;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_trip(text, text, date, date, text) TO authenticated;

-- ============================================================================
-- 5. Admin RPC: set_trip_split_style (blocked on ended trips, keeps settlements)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.set_trip_split_style(
  p_trip_id uuid,
  p_split_style text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_trip public.trips;
  v_stats jsonb := jsonb_build_object(
    'recomputed_count', 0,
    'skipped_custom_count', 0,
    'skipped_personal_count', 0,
    'skipped_departed_count', 0
  );
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  IF p_split_style IS NULL OR p_split_style NOT IN ('equal_all', 'per_expense') THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_SPLIT_STYLE');
  END IF;

  SELECT * INTO v_trip FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_NOT_FOUND');
  END IF;

  IF NOT public.is_trip_admin(p_trip_id, caller_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_ADMIN');
  END IF;

  IF v_trip.ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_ENDED');
  END IF;

  IF v_trip.split_style = p_split_style THEN
    RETURN jsonb_build_object('ok', true, 'trip', to_jsonb(v_trip), 'stats', v_stats);
  END IF;

  UPDATE public.trips
  SET split_style = p_split_style,
      updated_at = now()
  WHERE id = p_trip_id
  RETURNING * INTO v_trip;

  IF p_split_style = 'equal_all' THEN
    v_stats := public.recompute_trip_equal_splits(
      p_trip_id,
      caller_id,
      'split_style_changed_to_equal_all'
    );
  END IF;

  RETURN jsonb_build_object('ok', true, 'trip', to_jsonb(v_trip), 'stats', v_stats);
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_trip_split_style(uuid, text) TO authenticated;

-- ============================================================================
-- 6. Member join RPCs: recompute equal splits when someone joins an equal_all trip
-- ============================================================================

CREATE OR REPLACE FUNCTION public.respond_to_trip_invitation(
  p_invitation_id uuid,
  p_accept boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  inv public.trip_invitations;
  v_trip public.trips;
  v_inserted int := 0;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  SELECT * INTO inv
  FROM public.trip_invitations
  WHERE id = p_invitation_id
    AND invitee_id = caller_id
    AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND';
  END IF;

  IF p_accept THEN
    SELECT * INTO v_trip FROM public.trips WHERE id = inv.trip_id FOR UPDATE;

    UPDATE public.trip_invitations
    SET status = 'accepted', responded_at = now()
    WHERE id = inv.id;

    INSERT INTO public.trip_members (trip_id, user_id, role)
    VALUES (inv.trip_id, caller_id, 'member')
    ON CONFLICT (trip_id, user_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    IF v_inserted > 0 AND v_trip.split_style = 'equal_all' AND v_trip.ended_at IS NULL THEN
      PERFORM public.recompute_trip_equal_splits(inv.trip_id, caller_id, 'member_joined');
    END IF;
  ELSE
    UPDATE public.trip_invitations
    SET status = 'declined', responded_at = now()
    WHERE id = inv.id;
  END IF;

  RETURN inv.trip_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.join_trip_by_invite_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  link_row public.trip_invite_links;
  v_trip public.trips;
  v_inserted int := 0;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  SELECT * INTO link_row
  FROM public.trip_invite_links
  WHERE token = btrim(coalesce(p_token, ''));

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_INVITE');
  END IF;

  IF link_row.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'EXPIRED');
  END IF;

  SELECT * INTO v_trip FROM public.trips WHERE id = link_row.trip_id FOR UPDATE;

  INSERT INTO public.trip_members (trip_id, user_id, role)
  VALUES (link_row.trip_id, caller_id, 'member')
  ON CONFLICT (trip_id, user_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted > 0 AND v_trip.split_style = 'equal_all' AND v_trip.ended_at IS NULL THEN
    PERFORM public.recompute_trip_equal_splits(link_row.trip_id, caller_id, 'member_joined');
  END IF;

  UPDATE public.trip_invitations
  SET status = 'accepted', responded_at = now()
  WHERE trip_id = link_row.trip_id
    AND invitee_id = caller_id
    AND status = 'pending';

  RETURN jsonb_build_object('ok', true, 'trip_id', link_row.trip_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.join_trip_by_invite_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  normalized text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  recent_failures int;
  link_row public.trip_invite_links;
  v_trip public.trips;
  v_inserted int := 0;
  max_attempts constant int := 5;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  DELETE FROM public.invite_code_attempts
  WHERE user_id = caller_id
    AND attempted_at < now() - interval '15 minutes';

  SELECT count(*)::int INTO recent_failures
  FROM public.invite_code_attempts
  WHERE user_id = caller_id
    AND attempted_at >= now() - interval '15 minutes';

  IF recent_failures >= max_attempts THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'RATE_LIMITED',
      'remaining_attempts', 0
    );
  END IF;

  SELECT * INTO link_row
  FROM public.trip_invite_links
  WHERE short_code = normalized;

  IF NOT FOUND THEN
    INSERT INTO public.invite_code_attempts (user_id) VALUES (caller_id);
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'INVALID_CODE',
      'remaining_attempts', greatest(0, max_attempts - (recent_failures + 1))
    );
  END IF;

  IF link_row.expires_at <= now() THEN
    INSERT INTO public.invite_code_attempts (user_id) VALUES (caller_id);
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'EXPIRED',
      'remaining_attempts', greatest(0, max_attempts - (recent_failures + 1))
    );
  END IF;

  DELETE FROM public.invite_code_attempts WHERE user_id = caller_id;

  SELECT * INTO v_trip FROM public.trips WHERE id = link_row.trip_id FOR UPDATE;

  INSERT INTO public.trip_members (trip_id, user_id, role)
  VALUES (link_row.trip_id, caller_id, 'member')
  ON CONFLICT (trip_id, user_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted > 0 AND v_trip.split_style = 'equal_all' AND v_trip.ended_at IS NULL THEN
    PERFORM public.recompute_trip_equal_splits(link_row.trip_id, caller_id, 'member_joined');
  END IF;

  UPDATE public.trip_invitations
  SET status = 'accepted', responded_at = now()
  WHERE trip_id = link_row.trip_id
    AND invitee_id = caller_id
    AND status = 'pending';

  RETURN jsonb_build_object('ok', true, 'trip_id', link_row.trip_id);
END;
$$;

-- ============================================================================
-- 7. Update create_expense & update_expense (drop old signatures to avoid overload ambiguity)
-- ============================================================================

DROP FUNCTION IF EXISTS public.create_expense(uuid, text, bigint, text, uuid, uuid, date, text, jsonb, text);
DROP FUNCTION IF EXISTS public.update_expense(uuid, int, text, bigint, text, uuid, uuid, date, text, jsonb);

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
    -- Fix #3: Kitty expenses can NEVER be marked personal.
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
  ELSIF v_trip.split_style = 'equal_all' AND p_split_mode = 'equal' THEN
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

  -- Fix #1: When p_is_personal is omitted (NULL, e.g. older app versions), KEEP existing value.
  v_is_personal := coalesce(p_is_personal, v_row.is_personal);

  IF p_payment_source = 'member' THEN
    IF p_paid_by IS NULL OR NOT public.is_trip_member(v_row.trip_id, p_paid_by) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'PAYER_NOT_IN_TRIP');
    END IF;
  ELSIF p_payment_source = 'kitty' THEN
    IF p_kitty_holder_id IS NULL OR NOT public.is_trip_member(v_row.trip_id, p_kitty_holder_id) THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'KITTY_HOLDER_NOT_IN_TRIP');
    END IF;
    -- Fix #3: Kitty expenses can NEVER be marked personal (even via an older APK edit).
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
  ELSIF v_trip.split_style = 'equal_all' AND p_split_mode = 'equal' AND NOT v_has_departed THEN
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

  -- If this expense had a departed member and stays equal-split without being rewritten,
  -- only allow replace_splits when every submitted member is still in the trip.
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

GRANT EXECUTE ON FUNCTION public.create_expense(uuid, text, bigint, text, uuid, uuid, date, text, jsonb, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_expense(uuid, int, text, bigint, text, uuid, uuid, date, text, jsonb, boolean) TO authenticated;
