-- An assistant turn changes only while it runs and a case brief only while it is drafted: each leaves the append-only guard for an update grant of its run's columns, keeping its guard against removal, an update policy as its owner, the frozen-columns guard, and a lifecycle guard that refuses any change once it ended (packages/db/sql/guards.sql; grants.ts; quality F-1, F-7).
DROP TRIGGER "case_briefs_append_only" ON "case_briefs";--> statement-breakpoint
DROP TRIGGER "conversation_turns_append_only" ON "conversation_turns";--> statement-breakpoint
CREATE POLICY "case_briefs_update" ON "case_briefs" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "case_briefs" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, draft_id, follow_up_draft_ids, basis, basis_hash, coverage, read_outside_text, dropped_lines, adapter, model_name, model_version, made_at) ON "case_briefs" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_briefs_frozen_columns BEFORE UPDATE ON "case_briefs" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'draft_id', 'follow_up_draft_ids', 'basis', 'basis_hash', 'coverage', 'read_outside_text', 'dropped_lines', 'adapter', 'model_name', 'model_version', 'made_at');--> statement-breakpoint
CREATE POLICY "conversation_turns_update" ON "conversation_turns" FOR UPDATE USING (created_by_actor_id = (SELECT app_actor_id()) AND conversation_id IN (SELECT id FROM conversations) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND conversation_id IN (SELECT id FROM conversations) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "conversation_turns" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, text, citations, coverage, work_log, drafts, read_outside_text, adapter, model_name, model_version, usage) ON "conversation_turns" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER conversation_turns_frozen_columns BEFORE UPDATE ON "conversation_turns" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'text', 'citations', 'coverage', 'work_log', 'drafts', 'read_outside_text', 'adapter', 'model_name', 'model_version', 'usage');--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.case_briefs_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.status <> 'drafting' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'A % brief does not change.', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;--> statement-breakpoint
CREATE TRIGGER case_briefs_lifecycle BEFORE UPDATE ON "case_briefs" FOR EACH ROW EXECUTE FUNCTION case_briefs_lifecycle();--> statement-breakpoint
CREATE TRIGGER case_briefs_no_delete BEFORE DELETE ON "case_briefs" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.conversation_turns_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.status <> 'running' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'A % turn does not change.', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;--> statement-breakpoint
CREATE TRIGGER conversation_turns_lifecycle BEFORE UPDATE ON "conversation_turns" FOR EACH ROW EXECUTE FUNCTION conversation_turns_lifecycle();--> statement-breakpoint
CREATE TRIGGER conversation_turns_no_delete BEFORE DELETE ON "conversation_turns" FOR EACH ROW EXECUTE FUNCTION guard_append_only();
