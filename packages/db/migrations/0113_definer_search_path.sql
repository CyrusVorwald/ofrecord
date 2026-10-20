-- Every function's search path ends with pg_temp (wave 6 fix, static review DB-1; docs/security.md,
-- Row-level security). Postgres searches the session's temporary schema first unless the path names
-- it, so a temporary table named as one of ours (`legal_holds`, `actors`) answered for the real one
-- inside a definer, or inside a policy function a definer or a policy calls. Naming pg_temp last
-- searches it only after every real schema, as the Postgres manual's "Writing SECURITY DEFINER
-- Functions Safely" says; and no application role may make a temporary table at all.
-- `packages/db/src/grants.test.ts` fails any function, now or in a later migration, whose path does not end so.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, public, pg_temp', f);
  END LOOP;
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM ofrecord_app, ofrecord_sql', current_database());
END
$$;
