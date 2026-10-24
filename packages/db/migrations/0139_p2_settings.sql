ALTER TABLE "views" DROP CONSTRAINT "views_target_check";--> statement-breakpoint
ALTER TABLE "views" DROP CONSTRAINT "views_subject_check";--> statement-breakpoint
ALTER TABLE "organization_settings" DROP CONSTRAINT "organization_settings_calendar_together";--> statement-breakpoint
-- Every organization has a working calendar, set when it is made (owner, 22 October); one made
-- before keeps its own, and one with none gets its first member's time zone, else UTC, Monday to
-- Friday, and US federal holidays for a US zone.
INSERT INTO "organization_settings" (id, organization_id, created_by_actor_id)
SELECT gen_random_uuid(), o.id, o.system_actor_id FROM "organizations" o
 WHERE NOT EXISTS (SELECT 1 FROM "organization_settings" s WHERE s.organization_id = o.id);--> statement-breakpoint
UPDATE "organization_settings" s SET
  calendar_time_zone = z.zone,
  calendar_working_days = '{1,2,3,4,5}'::smallint[],
  calendar_holidays = CASE WHEN z.zone IN ('America/New_York', 'America/Detroit', 'America/Chicago', 'America/Menominee', 'America/Denver', 'America/Boise', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'America/Juneau', 'America/Sitka', 'America/Metlakatla', 'America/Yakutat', 'America/Nome', 'America/Adak', 'America/Fort_Wayne', 'America/Indianapolis', 'America/Louisville', 'America/Puerto_Rico', 'America/St_Thomas', 'Pacific/Guam', 'Pacific/Saipan', 'Pacific/Pago_Pago', 'Pacific/Honolulu', 'America/Shiprock', 'Navajo')
      OR z.zone LIKE 'America/Indiana/%' OR z.zone LIKE 'America/Kentucky/%' OR z.zone LIKE 'America/North_Dakota/%' OR z.zone LIKE 'US/%'
    THEN 'us_federal' ELSE 'none' END
  FROM (SELECT s2.id, COALESCE((SELECT m.time_zone FROM "members" m WHERE m.organization_id = s2.organization_id AND m.time_zone IS NOT NULL ORDER BY m.created_at, m.id LIMIT 1), 'UTC') AS zone
          FROM "organization_settings" s2 WHERE s2.calendar_time_zone IS NULL) z
 WHERE s.id = z.id;--> statement-breakpoint
ALTER TABLE "views" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ALTER COLUMN "calendar_time_zone" SET DEFAULT 'UTC';--> statement-breakpoint
ALTER TABLE "organization_settings" ALTER COLUMN "calendar_time_zone" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ALTER COLUMN "calendar_working_days" SET DEFAULT '{1,2,3,4,5}'::smallint[];--> statement-breakpoint
ALTER TABLE "organization_settings" ALTER COLUMN "calendar_working_days" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ALTER COLUMN "calendar_holidays" SET DEFAULT 'none';--> statement-breakpoint
ALTER TABLE "organization_settings" ALTER COLUMN "calendar_holidays" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "join_role_id" uuid;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_join_role_id_fk" FOREIGN KEY ("organization_id","join_role_id") REFERENCES "public"."roles"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_project_check" CHECK (("views"."target" = 'audit_events') = ("views"."project_id" is null));--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_target_check" CHECK ("views"."target" in ('cases', 'records', 'audit_events'));--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_subject_check" CHECK (("views"."target" = 'cases' and "views"."object_id" is null) or ("views"."target" = 'records' and "views"."process_id" is null) or ("views"."target" = 'audit_events' and "views"."process_id" is null and "views"."object_id" is null));--> statement-breakpoint
-- Joining by email domain (owner, 22 October; review B1, B2, S2): a domain verified by its TXT record or
-- by the administrator's own address, one organization's alone, and one active or invited member per address.
CREATE TABLE "join_domains" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"dns_token" text NOT NULL,
	"verified_by" text,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "join_domains_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "join_domains_organization_id_domain_unique" UNIQUE("organization_id","domain"),
	CONSTRAINT "join_domains_verified_by_check" CHECK ("join_domains"."verified_by" in ('address', 'dns')),
	CONSTRAINT "join_domains_domain_check" CHECK ("join_domains"."domain" = lower("join_domains"."domain") AND "join_domains"."domain" LIKE '%.%'),
	CONSTRAINT "join_domains_verified_check" CHECK (("join_domains"."verified_by" IS NULL) = ("join_domains"."verified_at" IS NULL)));--> statement-breakpoint
ALTER TABLE "join_domains" ADD CONSTRAINT "join_domains_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "join_domains" ADD CONSTRAINT "join_domains_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "join_domains_domain_verified_unique" ON "join_domains" USING btree ("domain") WHERE "join_domains"."verified_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "members_organization_id_email_unique" ON "members" USING btree ("organization_id",lower("email")) WHERE "members"."status" IN ('active', 'invited');--> statement-breakpoint
ALTER TABLE "join_domains" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "join_domains" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "join_domains_select" ON "join_domains" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "join_domains_insert" ON "join_domains" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "join_domains_update" ON "join_domains" FOR UPDATE USING ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "join_domains_delete" ON "join_domains" FOR DELETE USING ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "join_domains" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "join_domains" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (verified_by, verified_at) ON "join_domains" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "join_domains" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER join_domains_set_updated_at BEFORE UPDATE ON "join_domains" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- A Member renames their own Actor (wave 7, SA-13).
DROP POLICY "actors_update" ON "actors";--> statement-breakpoint
CREATE POLICY "actors_update" ON "actors" FOR UPDATE USING ((kind = 'external_participant' OR (kind = 'app' AND (SELECT holds_organization_permission('org.manage'))) OR (kind = 'member' AND id = (SELECT app_actor_id()))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((kind = 'external_participant' OR (kind = 'app' AND (SELECT holds_organization_permission('org.manage'))) OR (kind = 'member' AND id = (SELECT app_actor_id()))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT UPDATE (display_name) ON "actors" TO ofrecord_app;--> statement-breakpoint
-- The person each earlier event was done to, for the kinds the service now records it on (owner,
-- 22 October; review S5): the recipient of an access code, an emailed link, a notice, or a card; an outside
-- participant whose address was corrected; whoever started a case submitted past a held check;
-- and the owner of a Draft opened for audit.
UPDATE "audit_events" e SET affected_actor_id = a.id FROM "actors" a
 WHERE e.kind IN ('access_code.set', 'access_code.entered', 'access_code.failed', 'access_code.locked', 'notice.undelivered', 'notice.sent_again', 'magic_link.issued', 'magic_link.rejected', 'chat.card_undelivered')
   AND e.affected_actor_id IS NULL AND a.id::text = e.detail->>'recipient_actor_id' AND a.organization_id = e.organization_id;--> statement-breakpoint
UPDATE "audit_events" e SET affected_actor_id = e.subject_id
 WHERE e.kind = 'external_participant.address_corrected' AND e.affected_actor_id IS NULL AND e.subject_id IS NOT NULL;--> statement-breakpoint
UPDATE "audit_events" e SET affected_actor_id = c.created_by_actor_id FROM "cases" c
 WHERE e.kind = 'check.overridden' AND e.affected_actor_id IS NULL AND c.id = e.subject_id AND c.organization_id = e.organization_id;--> statement-breakpoint
UPDATE "audit_events" e SET affected_actor_id = d.owner_actor_id FROM "drafts" d
 WHERE e.kind = 'draft.audit_opened' AND e.affected_actor_id IS NULL AND d.id = e.subject_id AND d.organization_id = e.organization_id;--> statement-breakpoint
-- A delegation made or revoked for someone else names its delegator (review S5).
UPDATE "audit_events" e SET affected_actor_id = d.from_actor_id FROM "delegations" d
 WHERE e.kind IN ('delegation.created', 'delegation.revoked') AND e.affected_actor_id IS NULL
   AND d.id = e.subject_id AND d.organization_id = e.organization_id AND d.from_actor_id IS DISTINCT FROM e.actor_id;
--> statement-breakpoint
-- What each kind of Actor may have changed by the app: a member renames themselves and is never
-- disabled here; an outside participant or an App is disabled and brought back, never renamed.
CREATE FUNCTION guard_actor_update() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF current_user <> 'ofrecord_app' THEN
    RETURN NEW;
  END IF;
  IF NEW.kind = 'member' AND NEW.disabled_at IS DISTINCT FROM OLD.disabled_at THEN
    RAISE EXCEPTION 'a member''s actor is not disabled' USING ERRCODE = '42501';
  END IF;
  IF NEW.kind <> 'member' AND NEW.display_name IS DISTINCT FROM OLD.display_name THEN
    RAISE EXCEPTION 'only a member renames their own actor' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER actors_guard_update BEFORE UPDATE ON "actors" FOR EACH ROW EXECUTE FUNCTION guard_actor_update();--> statement-breakpoint
-- Joining by email domain (owner, 22 October).
GRANT UPDATE (join_role_id) ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
-- Views of the audit log (owner, 22 October): of no Project, to a reader of the audit log.
DROP POLICY "views_select" ON "views";--> statement-breakpoint
DROP POLICY "views_insert" ON "views";--> statement-breakpoint
DROP POLICY "views_update" ON "views";--> statement-breakpoint
DROP POLICY "views_delete" ON "views";--> statement-breakpoint
CREATE POLICY "views_select" ON "views" FOR SELECT USING ((project_id = ANY((SELECT visible_project_ids())::uuid[]) AND (is_shared OR owner_actor_id = (SELECT app_actor_id()))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (is_shared OR owner_actor_id = (SELECT app_actor_id()))));--> statement-breakpoint
CREATE POLICY "views_insert" ON "views" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR (project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read')))));--> statement-breakpoint
CREATE POLICY "views_update" ON "views" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')))));--> statement-breakpoint
CREATE POLICY "views_delete" ON "views" FOR DELETE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')))));
