-- Trip Room — Admin Delete Trip & Transfer-Admin-and-Leave RPCs
-- New migration only (old migrations untouched). Backwards-compatible with older APKs.
--
-- Safety rules:
--   1. delete_trip(p_trip_id): admin-only; allowed when caller is alone OR when EVERY
--      member has net_balance_paise = 0 AND there are zero pending settlements.
--      Blocks deletion if any balance is non-zero or any payment is pending so debt
--      records can never be wiped accidentally.
--   2. transfer_admin_and_leave_trip(p_trip_id, p_new_admin_id): atomically promotes
--      a chosen member to admin and removes the caller ONLY if the caller has no
--      pending settlements and net_balance_paise = 0. Keeps `trips` lock FIRST.

CREATE OR REPLACE FUNCTION public.delete_trip(p_trip_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  v_member_count int;
  v_has_pending boolean;
  v_has_unsettled boolean;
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

  SELECT count(*)::int INTO v_member_count
  FROM public.trip_members
  WHERE trip_id = p_trip_id;

  IF v_member_count > 1 THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.settlements s
      WHERE s.trip_id = p_trip_id
        AND s.status = 'pending'
    ) INTO v_has_pending;

    IF v_has_pending THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'PENDING_SETTLEMENTS');
    END IF;

    -- Check every member's balance (including anyone who appears in splits/expenses/kitty/settlements)
    SELECT EXISTS (
      SELECT 1
      FROM (
        SELECT tm.user_id FROM public.trip_members tm WHERE tm.trip_id = p_trip_id
        UNION
        SELECT e.paid_by FROM public.expenses e WHERE e.trip_id = p_trip_id AND e.deleted_at IS NULL AND e.paid_by IS NOT NULL
        UNION
        SELECT e.kitty_holder_id FROM public.expenses e WHERE e.trip_id = p_trip_id AND e.deleted_at IS NULL AND e.kitty_holder_id IS NOT NULL
        UNION
        SELECT sp.user_id FROM public.expense_splits sp JOIN public.expenses e ON e.id = sp.expense_id WHERE sp.trip_id = p_trip_id AND e.deleted_at IS NULL
        UNION
        SELECT k.contributor_id FROM public.kitty_contributions k WHERE k.trip_id = p_trip_id AND k.deleted_at IS NULL
        UNION
        SELECT k.holder_id FROM public.kitty_contributions k WHERE k.trip_id = p_trip_id AND k.deleted_at IS NULL
        UNION
        SELECT s.from_user_id FROM public.settlements s WHERE s.trip_id = p_trip_id AND s.status = 'confirmed'
        UNION
        SELECT s.to_user_id FROM public.settlements s WHERE s.trip_id = p_trip_id AND s.status = 'confirmed'
      ) participants
      WHERE public.get_member_net_balance_paise(p_trip_id, participants.user_id) <> 0
    ) INTO v_has_unsettled;

    IF v_has_unsettled THEN
      RETURN jsonb_build_object('ok', false, 'error_code', 'UNSETTLED_BALANCES');
    END IF;
  END IF;

  DELETE FROM public.trips WHERE id = p_trip_id;
  RETURN jsonb_build_object('ok', true, 'trip_deleted', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.transfer_admin_and_leave_trip(
  p_trip_id uuid,
  p_new_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  caller_role text;
  v_pending boolean;
  v_balance bigint;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  PERFORM 1 FROM public.trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'TRIP_NOT_FOUND');
  END IF;

  SELECT role INTO caller_role
  FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = caller_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_MEMBER');
  END IF;

  IF caller_role <> 'admin' THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_TRIP_ADMIN');
  END IF;

  IF p_new_admin_id IS NULL OR p_new_admin_id = caller_id THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_NEW_ADMIN');
  END IF;

  IF NOT public.is_trip_member(p_trip_id, p_new_admin_id) THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NEW_ADMIN_NOT_MEMBER');
  END IF;

  -- Check caller's settlement & balance BEFORE promoting so nothing changes if blocked.
  SELECT EXISTS (
    SELECT 1
    FROM public.settlements st
    WHERE st.trip_id = p_trip_id
      AND st.status = 'pending'
      AND (st.from_user_id = caller_id OR st.to_user_id = caller_id)
  ) INTO v_pending;

  IF v_pending THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'PENDING_SETTLEMENTS');
  END IF;

  v_balance := public.get_member_net_balance_paise(p_trip_id, caller_id);
  IF v_balance <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NON_ZERO_BALANCE', 'balance_paise', v_balance);
  END IF;

  UPDATE public.trip_members
  SET role = 'admin'
  WHERE trip_id = p_trip_id AND user_id = p_new_admin_id;

  UPDATE public.checklist_items
  SET assigned_to = NULL, status = 'needed', updated_by = caller_id
  WHERE trip_id = p_trip_id AND assigned_to = caller_id AND deleted_at IS NULL;

  DELETE FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = caller_id;

  RETURN jsonb_build_object('ok', true, 'new_admin_id', p_new_admin_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_trip(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_admin_and_leave_trip(uuid, uuid) TO authenticated;
