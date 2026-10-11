-- The inbox (ADR 0016; docs/data-model.md, Collaboration): a Member's own state of each group of
-- their notices, and their explicit Follow or Unfollow of a Case. A notice is read by its recipient
-- and the System Actor alone, an inbox event by the Member it names, and the System Actor reads
-- every participant row to tell a Case's followers.
CREATE TABLE "case_follows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"following" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_follows_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_follows_case_id_actor_id_unique" UNIQUE("case_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "inbox_states" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"actor_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"read_through" timestamp with time zone,
	"done_through" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"snoozed_at" timestamp with time zone,
	"unsnoozed_at" timestamp with time zone,
	"marked_unread_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "inbox_states_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "inbox_states_organization_id_actor_id_group_key_unique" UNIQUE("organization_id","actor_id","group_key"),
	CONSTRAINT "inbox_states_group_key_check" CHECK ("inbox_states"."group_key" ~ '^(case|notice):[0-9a-f-]{36}$'),
	CONSTRAINT "inbox_states_case_check" CHECK (("inbox_states"."group_key" like 'case:%') = ("inbox_states"."case_id" is not null)),
	CONSTRAINT "inbox_states_snooze_check" CHECK (("inbox_states"."snoozed_until" is null) = ("inbox_states"."snoozed_at" is null))
);
--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render inbox_states case_follows`.
ALTER TABLE "inbox_states" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inbox_states" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "inbox_states_select" ON "inbox_states" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "inbox_states_insert" ON "inbox_states" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "inbox_states_update" ON "inbox_states" FOR UPDATE USING ((actor_id = (SELECT app_actor_id()) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) WITH CHECK ((actor_id = (SELECT app_actor_id()) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
REVOKE UPDATE ON "inbox_states" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "inbox_states" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (read_through, done_through, snoozed_until, snoozed_at, unsnoozed_at, marked_unread_at) ON "inbox_states" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER inbox_states_owner_scope BEFORE INSERT OR UPDATE ON "inbox_states" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER inbox_states_set_updated_at BEFORE UPDATE ON "inbox_states" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_follows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_follows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_follows_select" ON "case_follows" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "case_follows_insert" ON "case_follows" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_follows_update" ON "case_follows" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "case_follows" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_follows" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (following) ON "case_follows" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_follows_owner_scope BEFORE INSERT OR UPDATE ON "case_follows" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER case_follows_set_updated_at BEFORE UPDATE ON "case_follows" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
DROP POLICY "notifications_select" ON "notifications";--> statement-breakpoint
CREATE POLICY "notifications_select" ON "notifications" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id()))) AND (project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR (actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id()))) AND (case_id IS NULL OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
DROP POLICY "events_select" ON "events";--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING (((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR (type NOT LIKE 'document.%' AND type NOT LIKE 'record.%' AND type NOT LIKE 'comment.%' AND type NOT LIKE 'view.%' AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (type LIKE 'document.%' AND subject_id IN (SELECT id FROM documents)) OR (type LIKE 'record.%' AND subject_id IN (SELECT id FROM records)) OR (type LIKE 'comment.%' AND subject_id IN (SELECT id FROM comments)) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type IN ('notification.created', 'inbox_state.changed') AND (payload->>'actor_id')::uuid = (SELECT app_actor_id()))) AND (project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR ((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR (type NOT LIKE 'document.%' AND type NOT LIKE 'record.%' AND type NOT LIKE 'comment.%' AND type NOT LIKE 'view.%' AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (type LIKE 'document.%' AND subject_id IN (SELECT id FROM documents)) OR (type LIKE 'record.%' AND subject_id IN (SELECT id FROM records)) OR (type LIKE 'comment.%' AND subject_id IN (SELECT id FROM comments)) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type IN ('notification.created', 'inbox_state.changed') AND (payload->>'actor_id')::uuid = (SELECT app_actor_id()))) AND (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR ((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR (type NOT LIKE 'document.%' AND type NOT LIKE 'record.%' AND type NOT LIKE 'comment.%' AND type NOT LIKE 'view.%' AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (type LIKE 'document.%' AND subject_id IN (SELECT id FROM documents)) OR (type LIKE 'record.%' AND subject_id IN (SELECT id FROM records)) OR (type LIKE 'comment.%' AND subject_id IN (SELECT id FROM comments)) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type IN ('notification.created', 'inbox_state.changed') AND (payload->>'actor_id')::uuid = (SELECT app_actor_id()))) AND ((case_id IS NULL AND (type NOT LIKE 'audit\_package.%' OR subject_id IN (SELECT id FROM audit_packages))) OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_is_worker()));--> statement-breakpoint
DROP POLICY "case_participants_select" ON "case_participants";--> statement-breakpoint
CREATE POLICY "case_participants_select" ON "case_participants" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));
