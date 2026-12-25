-- Trip Room — Phase 1: Profiles, Private UPI Details, and Avatars Storage
-- Apply via Supabase SQL Editor or `supabase db push`.
-- Safe to re-run (uses IF NOT EXISTS / DROP POLICY IF EXISTS / ON CONFLICT).

-- 1. Shared updated_at trigger helper (immutable search_path for safety)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 2. Public-to-authenticated profiles (NO UPI ID stored here!)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text NOT NULL,
  display_name text NOT NULL,
  avatar_path text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_username_unique UNIQUE (username),
  CONSTRAINT profiles_username_format CHECK (
    username = lower(username)
    AND char_length(username) BETWEEN 3 AND 20
    AND username ~ '^[a-z0-9_]+$'
  ),
  CONSTRAINT profiles_display_name_length CHECK (
    char_length(btrim(display_name)) BETWEEN 1 AND 50
  )
);

CREATE INDEX IF NOT EXISTS profiles_username_idx ON public.profiles (username);

DROP TRIGGER IF EXISTS profiles_set_updated_at ON public.profiles;
CREATE TRIGGER profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_select_authenticated" ON public.profiles;
CREATE POLICY "profiles_select_authenticated"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own"
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- 3. Private user details (UPI ID kept strictly out of public profiles!)
CREATE TABLE IF NOT EXISTS public.user_private_details (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  upi_id text NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_private_details_upi_format CHECK (
    upi_id IS NULL
    OR (
      char_length(upi_id) BETWEEN 5 AND 100
      AND upi_id ~ '^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$'
    )
  )
);

DROP TRIGGER IF EXISTS user_private_details_set_updated_at ON public.user_private_details;
CREATE TRIGGER user_private_details_set_updated_at
  BEFORE UPDATE ON public.user_private_details
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_private_details ENABLE ROW LEVEL SECURITY;

-- Phase 1: owner-only read access.
-- Phase 2 will replace/extend this policy once public.trip_members exists:
--   USING (
--     auth.uid() = user_id
--     OR EXISTS (
--       SELECT 1
--       FROM public.trip_members me
--       JOIN public.trip_members peer ON me.trip_id = peer.trip_id
--       WHERE me.user_id = auth.uid()
--         AND peer.user_id = user_private_details.user_id
--     )
--   )
DROP POLICY IF EXISTS "user_private_details_select_owner" ON public.user_private_details;
CREATE POLICY "user_private_details_select_owner"
  ON public.user_private_details
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_private_details_insert_owner" ON public.user_private_details;
CREATE POLICY "user_private_details_insert_owner"
  ON public.user_private_details
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_private_details_update_owner" ON public.user_private_details;
CREATE POLICY "user_private_details_update_owner"
  ON public.user_private_details
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 4. Avatars Storage bucket (server-enforced 50 KB max = 51,200 bytes)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  true,
  51200,
  ARRAY['image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "avatars_select_public" ON storage.objects;
CREATE POLICY "avatars_select_public"
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'avatars');

DROP POLICY IF EXISTS "avatars_insert_own_folder" ON storage.objects;
CREATE POLICY "avatars_insert_own_folder"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

DROP POLICY IF EXISTS "avatars_update_own_folder" ON storage.objects;
CREATE POLICY "avatars_update_own_folder"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND auth.uid()::text = (storage.foldername(name))[1]
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

DROP POLICY IF EXISTS "avatars_delete_own_folder" ON storage.objects;
CREATE POLICY "avatars_delete_own_folder"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );
