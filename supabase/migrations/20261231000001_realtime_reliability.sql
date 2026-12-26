-- Trip Room — Realtime Reliability Fix
-- Ensures all trip, member, checklist, expense, split, kitty, and settlement tables
-- are published to supabase_realtime and that filtered DELETE events on expense_splits
-- and trip_members include trip_id.
-- Safe and idempotent to run on an existing database. Backwards-compatible with older APKs.

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'trips',
    'trip_members',
    'checklist_items',
    'expenses',
    'expense_splits',
    'kitty_contributions',
    'settlements'
  ] LOOP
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

-- Without REPLICA IDENTITY FULL, Postgres only emits primary key columns on DELETE,
-- so Realtime filters like `trip_id=eq.<id>` silently drop DELETE events.
ALTER TABLE public.expense_splits REPLICA IDENTITY FULL;
ALTER TABLE public.trip_members REPLICA IDENTITY FULL;
