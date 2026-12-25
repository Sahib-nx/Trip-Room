-- Trip Room — Phase 2: Trips, Members, Invitations, Short Invite Codes, QR/Links & RLS
-- Backwards-compatible (expand-then-contract) with v1.0.0 APKs.
-- Safe to re-run (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS).

-- ============================================================================
-- 1. Core tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  trip_type text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trips_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT trips_type_valid CHECK (trip_type IN ('trip', 'trek', 'camp')),
  CONSTRAINT trips_dates_valid CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS trips_created_by_idx ON public.trips (created_by);

DROP TRIGGER IF EXISTS trips_set_updated_at ON public.trips;
CREATE TRIGGER trips_set_updated_at
  BEFORE UPDATE ON public.trips
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.trip_members (
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member',
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (trip_id, user_id),
  CONSTRAINT trip_members_role_valid CHECK (role IN ('admin', 'member'))
);

CREATE INDEX IF NOT EXISTS trip_members_user_id_idx ON public.trip_members (user_id);

CREATE TABLE IF NOT EXISTS public.trip_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  inviter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  invitee_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz NULL,
  CONSTRAINT trip_invitations_status_valid CHECK (
    status IN ('pending', 'accepted', 'declined', 'cancelled')
  ),
  CONSTRAINT trip_invitations_not_self CHECK (inviter_id <> invitee_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS trip_invitations_pending_unique
  ON public.trip_invitations (trip_id, invitee_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS trip_invitations_invitee_pending_idx
  ON public.trip_invitations (invitee_id)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.trip_invite_links (
  trip_id uuid PRIMARY KEY REFERENCES public.trips(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  short_code text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trip_invite_links_code_format CHECK (short_code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$')
);

DROP TRIGGER IF EXISTS trip_invite_links_set_updated_at ON public.trip_invite_links;
CREATE TRIGGER trip_invite_links_set_updated_at
  BEFORE UPDATE ON public.trip_invite_links
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Tracks failed short-code attempts per user (rolling 15-min window rate limit).
-- RLS enabled with NO client policies: accessed strictly via SECURITY DEFINER RPCs.
CREATE TABLE IF NOT EXISTS public.invite_code_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS invite_code_attempts_user_time_idx
  ON public.invite_code_attempts (user_id, attempted_at DESC);

-- ============================================================================
-- 2. Recursion-free SECURITY DEFINER helpers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_trip_member(p_trip_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.trip_members tm
    WHERE tm.trip_id = p_trip_id
      AND tm.user_id = p_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_trip_admin(p_trip_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.trip_members tm
    WHERE tm.trip_id = p_trip_id
      AND tm.user_id = p_user_id
      AND tm.role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.shares_trip_with(p_user_a uuid, p_user_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.trip_members a
    JOIN public.trip_members b ON a.trip_id = b.trip_id
    WHERE a.user_id = p_user_a
      AND b.user_id = p_user_b
  );
$$;

CREATE OR REPLACE FUNCTION public.generate_invite_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  raw_bytes bytea := extensions.gen_random_bytes(8);
  code text := '';
  i int;
BEGIN
  FOR i IN 0..7 LOOP
    code := code || substr(alphabet, (get_byte(raw_bytes, i) % 32) + 1, 1);
  END LOOP;
  RETURN code;
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_invite_token()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT encode(extensions.gen_random_bytes(24), 'hex');
$$;

REVOKE ALL ON FUNCTION public.generate_invite_code() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.generate_invite_token() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 3. Row Level Security policies
-- ============================================================================

ALTER TABLE public.trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_invite_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invite_code_attempts ENABLE ROW LEVEL SECURITY;

-- trips: only members can read; admins can update; direct insert/delete go via RPCs
DROP POLICY IF EXISTS "trips_select_member" ON public.trips;
CREATE POLICY "trips_select_member"
  ON public.trips
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(id, auth.uid()));

DROP POLICY IF EXISTS "trips_update_admin" ON public.trips;
CREATE POLICY "trips_update_admin"
  ON public.trips
  FOR UPDATE
  TO authenticated
  USING (public.is_trip_admin(id, auth.uid()))
  WITH CHECK (public.is_trip_admin(id, auth.uid()));

-- trip_members: only members of that trip can read membership list
DROP POLICY IF EXISTS "trip_members_select_member" ON public.trip_members;
CREATE POLICY "trip_members_select_member"
  ON public.trip_members
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

-- trip_invitations: invitee sees their own; trip members see trip invitations
DROP POLICY IF EXISTS "trip_invitations_select_visible" ON public.trip_invitations;
CREATE POLICY "trip_invitations_select_visible"
  ON public.trip_invitations
  FOR SELECT
  TO authenticated
  USING (
    invitee_id = auth.uid()
    OR public.is_trip_member(trip_id, auth.uid())
  );

DROP POLICY IF EXISTS "trip_invitations_insert_admin" ON public.trip_invitations;
CREATE POLICY "trip_invitations_insert_admin"
  ON public.trip_invitations
  FOR INSERT
  TO authenticated
  WITH CHECK (
    inviter_id = auth.uid()
    AND public.is_trip_admin(trip_id, auth.uid())
    AND status = 'pending'
    AND NOT public.is_trip_member(trip_id, invitee_id)
  );

DROP POLICY IF EXISTS "trip_invitations_cancel_admin" ON public.trip_invitations;
CREATE POLICY "trip_invitations_cancel_admin"
  ON public.trip_invitations
  FOR UPDATE
  TO authenticated
  USING (
    public.is_trip_admin(trip_id, auth.uid())
    AND status = 'pending'
  )
  WITH CHECK (status = 'cancelled');

-- trip_invite_links: trip members can view active link/code/QR; admins rotate via RPC
DROP POLICY IF EXISTS "trip_invite_links_select_member" ON public.trip_invite_links;
CREATE POLICY "trip_invite_links_select_member"
  ON public.trip_invite_links
  FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

-- Phase 2 extension for Phase 1's user_private_details:
-- UPI ID is now visible to the owner OR anyone sharing a trip with them.
DROP POLICY IF EXISTS "user_private_details_select_owner" ON public.user_private_details;
DROP POLICY IF EXISTS "user_private_details_select_owner_or_trip_member" ON public.user_private_details;
CREATE POLICY "user_private_details_select_owner_or_trip_member"
  ON public.user_private_details
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    OR public.shares_trip_with(auth.uid(), user_id)
  );

-- ============================================================================
-- 4. Atomic RPC functions
-- ============================================================================

-- Create trip + add creator as admin + create initial 7-day invite link & code
CREATE OR REPLACE FUNCTION public.create_trip(
  p_name text,
  p_trip_type text,
  p_start_date date,
  p_end_date date
)
RETURNS public.trips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  new_trip public.trips;
  new_code text;
  attempt int := 0;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  INSERT INTO public.trips (name, trip_type, start_date, end_date, created_by)
  VALUES (btrim(p_name), p_trip_type, p_start_date, p_end_date, caller_id)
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

-- Prefix-only username search (min 3 chars, max 10 rows, public fields only)
CREATE OR REPLACE FUNCTION public.search_users_by_username(p_prefix text)
RETURNS TABLE (
  id uuid,
  username text,
  display_name text,
  avatar_path text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  cleaned text := lower(btrim(coalesce(p_prefix, '')));
  escaped text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF char_length(cleaned) < 3 THEN
    RETURN;
  END IF;

  -- Escape LIKE wildcards so users cannot dump all profiles with "___" or "%%%"
  escaped := replace(replace(replace(cleaned, '\', '\\'), '%', '\%'), '_', '\_');

  RETURN QUERY
  SELECT p.id, p.username, p.display_name, p.avatar_path
  FROM public.profiles p
  WHERE p.username LIKE escaped || '%' ESCAPE '\'
    AND p.id <> auth.uid()
  ORDER BY p.username ASC
  LIMIT 10;
END;
$$;

-- Accept or decline a pending direct invitation atomically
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
    UPDATE public.trip_invitations
    SET status = 'accepted', responded_at = now()
    WHERE id = inv.id;

    INSERT INTO public.trip_members (trip_id, user_id, role)
    VALUES (inv.trip_id, caller_id, 'member')
    ON CONFLICT (trip_id, user_id) DO NOTHING;
  ELSE
    UPDATE public.trip_invitations
    SET status = 'declined', responded_at = now()
    WHERE id = inv.id;
  END IF;

  RETURN inv.trip_id;
END;
$$;

-- Admin-only: rotate invite link & short code with mandatory 24h or 7d expiry (NO Never!)
CREATE OR REPLACE FUNCTION public.reset_trip_invite_link(
  p_trip_id uuid,
  p_expires_in_hours int DEFAULT 168
)
RETURNS public.trip_invite_links
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  new_link public.trip_invite_links;
  new_code text;
  attempt int := 0;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF NOT public.is_trip_admin(p_trip_id, caller_id) THEN
    RAISE EXCEPTION 'NOT_TRIP_ADMIN';
  END IF;

  IF p_expires_in_hours NOT IN (24, 168) THEN
    RAISE EXCEPTION 'INVALID_EXPIRY';
  END IF;

  LOOP
    attempt := attempt + 1;
    new_code := public.generate_invite_code();
    BEGIN
      INSERT INTO public.trip_invite_links (trip_id, token, short_code, expires_at, created_by)
      VALUES (
        p_trip_id,
        public.generate_invite_token(),
        new_code,
        now() + make_interval(hours => p_expires_in_hours),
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

  RETURN new_link;
END;
$$;

-- Safe preview by deep-link token (returns only minimal trip metadata, never member lists)
CREATE OR REPLACE FUNCTION public.get_invite_preview_by_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  link_row public.trip_invite_links;
  trip_row public.trips;
  caller_id uuid := auth.uid();
  is_member boolean := false;
  member_count int := 0;
BEGIN
  SELECT * INTO link_row
  FROM public.trip_invite_links
  WHERE token = btrim(coalesce(p_token, ''));

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'INVALID_INVITE');
  END IF;

  IF link_row.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'EXPIRED');
  END IF;

  SELECT * INTO trip_row FROM public.trips WHERE id = link_row.trip_id;
  SELECT count(*)::int INTO member_count FROM public.trip_members WHERE trip_id = link_row.trip_id;

  IF caller_id IS NOT NULL THEN
    is_member := public.is_trip_member(link_row.trip_id, caller_id);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'trip_id', trip_row.id,
    'name', trip_row.name,
    'trip_type', trip_row.trip_type,
    'start_date', trip_row.start_date,
    'end_date', trip_row.end_date,
    'expires_at', link_row.expires_at,
    'member_count', member_count,
    'already_member', is_member
  );
END;
$$;

-- Join trip via deep-link token
CREATE OR REPLACE FUNCTION public.join_trip_by_invite_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  link_row public.trip_invite_links;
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

  INSERT INTO public.trip_members (trip_id, user_id, role)
  VALUES (link_row.trip_id, caller_id, 'member')
  ON CONFLICT (trip_id, user_id) DO NOTHING;

  UPDATE public.trip_invitations
  SET status = 'accepted', responded_at = now()
  WHERE trip_id = link_row.trip_id
    AND invitee_id = caller_id
    AND status = 'pending';

  RETURN jsonb_build_object('ok', true, 'trip_id', link_row.trip_id);
END;
$$;

-- Join trip via short invite code with rolling 15-minute rate limit (5 failed attempts max).
-- Returns JSON (does NOT raise on wrong code) so the failed-attempt INSERT commits cleanly.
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
  max_attempts constant int := 5;
BEGIN
  IF caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error_code', 'NOT_AUTHENTICATED');
  END IF;

  -- Prune old entries opportunistically for this caller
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

  -- Valid code: clear caller's failed attempts and join atomically
  DELETE FROM public.invite_code_attempts WHERE user_id = caller_id;

  INSERT INTO public.trip_members (trip_id, user_id, role)
  VALUES (link_row.trip_id, caller_id, 'member')
  ON CONFLICT (trip_id, user_id) DO NOTHING;

  UPDATE public.trip_invitations
  SET status = 'accepted', responded_at = now()
  WHERE trip_id = link_row.trip_id
    AND invitee_id = caller_id
    AND status = 'pending';

  RETURN jsonb_build_object('ok', true, 'trip_id', link_row.trip_id);
END;
$$;

-- Admin-only: promote another trip member to admin (so a sole admin is never stuck)
CREATE OR REPLACE FUNCTION public.promote_trip_member_to_admin(
  p_trip_id uuid,
  p_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF NOT public.is_trip_admin(p_trip_id, caller_id) THEN
    RAISE EXCEPTION 'NOT_TRIP_ADMIN';
  END IF;

  UPDATE public.trip_members
  SET role = 'admin'
  WHERE trip_id = p_trip_id
    AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MEMBER_NOT_FOUND';
  END IF;
END;
$$;

-- Leave trip:
-- - Phase 5 will enforce net_balance_paise = 0 here once expenses & settlements exist.
-- - If caller is the sole remaining member, deletes the empty trip (confirmed in UI).
-- - If other members remain and caller is the sole admin, blocks until another admin is promoted.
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

  DELETE FROM public.trip_members
  WHERE trip_id = p_trip_id AND user_id = caller_id;

  RETURN jsonb_build_object('ok', true, 'trip_deleted', false);
END;
$$;

-- Safe preview endpoint callable before signing in as well
GRANT EXECUTE ON FUNCTION public.get_invite_preview_by_token(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_trip(text, text, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_users_by_username(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.respond_to_trip_invitation(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reset_trip_invite_link(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_trip_by_invite_token(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_trip_by_invite_code(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.promote_trip_member_to_admin(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.leave_trip(uuid) TO authenticated;
