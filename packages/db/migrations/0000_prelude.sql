-- The roles, created when absent (a managed instance, or the test suites' setup, may create them
-- first), never with LOGIN, SUPERUSER or BYPASSRLS. A role belongs to the cluster, not the database,
-- so this runs before anything else and changes nothing where they exist. docs/tenancy-and-
-- authorization.md, Row-level security, is the specification.
--
-- ofrecord_app is the application's role and ofrecord_sql the reporting role. The migrating role
-- is granted both where it can, so tests can SET ROLE; elsewhere the grant is made out of band.
-- Each check asks for SET, not membership: a role's creator holds ADMIN on it from PostgreSQL 16,
-- a membership with neither SET nor INHERIT (PR 1 diff review N1).
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofrecord_app') THEN
    CREATE ROLE ofrecord_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofrecord_sql') THEN
    CREATE ROLE ofrecord_sql NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  BEGIN
    IF NOT pg_has_role(current_user, 'ofrecord_app', 'SET') THEN
      EXECUTE format('GRANT ofrecord_app TO %I', current_user);
    END IF;
    IF NOT pg_has_role(current_user, 'ofrecord_sql', 'SET') THEN
      EXECUTE format('GRANT ofrecord_sql TO %I', current_user);
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ofrecord: the migrating role cannot grant itself ofrecord_app or ofrecord_sql; grant them out of band if SET ROLE is needed.';
  END;
END
$do$;

-- ofrecord_records owns the records functions and holds their policies (records.sql): no login, no
-- inheritance, no bypass of row security. The migrating role may become it, to give it the
-- functions, but never holds its policies itself: without inheritance.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofrecord_records') THEN
    CREATE ROLE ofrecord_records NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  BEGIN
    IF NOT pg_has_role(current_user, 'ofrecord_records', 'SET') THEN
      EXECUTE format('GRANT ofrecord_records TO %I WITH INHERIT FALSE, SET TRUE', current_user);
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ofrecord: the migrating role cannot grant itself ofrecord_records; grant it out of band before migrating.';
  END;
END
$do$;

GRANT USAGE ON SCHEMA public TO ofrecord_app;
GRANT USAGE ON SCHEMA public TO ofrecord_records;

-- No application role may make a temporary table (docs/tenancy-and-authorization.md, Search paths):
-- Postgres searches the session's temporary schema first unless a path names it, so a temporary table
-- named as one of ours would answer for the real one inside a definer. Every function's path also
-- ends with pg_temp, which grants.test.ts holds.
DO $do$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM ofrecord_app, ofrecord_sql', current_database());
END
$do$;

-- btree_gin lets one GIN index lead with the Project and then search the words, so a search reads
-- the Project's rows from one index (docs/deployment-profiles.md, Search indexes). pg_trgm serves the
-- trigram indexes on names and titles. Both are trusted extensions, so the database's owner installs
-- them.
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
