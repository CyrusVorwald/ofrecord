-- Process health counts what became of the Drafts on the Cases its caller reads, through one
-- function that answers counts and never rows (wave 6; ADR 0013, section 4).
-- `ofrecord_counter` owns it: no login, no bypass, a member of `ofrecord_app` so the Cases it reads
-- are the caller's, by the session's own settings. The drafts policy shows it the resolved Drafts on
-- those Cases, and nothing runs as it outside this function. Rendered by `pnpm --filter @ofrecord/db render drafts`.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofrecord_counter') THEN
    CREATE ROLE ofrecord_counter NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
  BEGIN
    IF NOT pg_has_role('ofrecord_counter', 'ofrecord_app', 'MEMBER') THEN
      GRANT ofrecord_app TO ofrecord_counter;
    END IF;
    IF NOT pg_has_role(current_user, 'ofrecord_counter', 'MEMBER') THEN
      EXECUTE format('GRANT ofrecord_counter TO %I', current_user);
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ofrecord: the migrating role cannot grant ofrecord_app to ofrecord_counter or itself ofrecord_counter; grant them out of band so it can own draft_counts.';
  END;
END
$do$;--> statement-breakpoint
DROP POLICY "drafts_select" ON "drafts";--> statement-breakpoint
CREATE POLICY "drafts_select" ON "drafts" FOR SELECT USING ((owner_actor_id = (SELECT app_actor_id()) OR (id::text = NULLIF(current_setting('app.draft_audit_id', true), '') AND EXISTS (SELECT 1 FROM role_grants rg JOIN members m ON m.id = rg.member_id JOIN roles r ON r.id = rg.role_id WHERE m.actor_id = (SELECT app_actor_id()) AND m.status = 'active' AND rg.revoked_at IS NULL AND rg.project_id IS NULL AND rg.organization_id = (SELECT app_organization_id()) AND 'org.audit.read' = ANY(r.permissions))) OR (current_user = 'ofrecord_counter' AND status <> 'open' AND case_id IN (SELECT id FROM cases))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE FUNCTION draft_counts(case_ids uuid[], from_at timestamptz, to_at timestamptz)
  RETURNS TABLE (sent_as_is integer, edited integer, discarded integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
BEGIN
  RETURN QUERY
  SELECT count(*) FILTER (WHERE d.status = 'sent' AND d.amended_input IS NULL)::integer,
         count(*) FILTER (WHERE d.status = 'sent' AND d.amended_input IS NOT NULL)::integer,
         count(*) FILTER (WHERE d.status = 'discarded')::integer
    FROM drafts d
   WHERE d.case_id = ANY(case_ids) AND d.status IN ('sent', 'discarded')
     AND d.resolved_at > from_at AND d.resolved_at <= to_at;
END
$fn$;--> statement-breakpoint
-- A new owner needs CREATE on the schema only while it takes the function.
GRANT CREATE ON SCHEMA public TO ofrecord_counter;--> statement-breakpoint
ALTER FUNCTION draft_counts(uuid[], timestamptz, timestamptz) OWNER TO ofrecord_counter;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM ofrecord_counter;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION draft_counts(uuid[], timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION draft_counts(uuid[], timestamptz, timestamptz) TO ofrecord_app;
