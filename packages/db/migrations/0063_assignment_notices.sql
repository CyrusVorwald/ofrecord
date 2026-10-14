-- Wave 4, slice D (docs/audit-package.md, Certificate; docs/security.md, Identification at decision):
-- assignment_notices, the one narrow read of the notices. A notice is its recipient's alone (ADR
-- 0016), so the certificate cannot read notifications; these triggers copy only when an
-- Assignment's notice went out and by which channel, never the recipient or the content, as the
-- System Actor that sends it. Security invoker: the row is written under the sending session.
CREATE TABLE "assignment_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "assignment_notices_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "assignment_notices_channel_check" CHECK ("assignment_notices"."channel" in ('email', 'teams'))
);
--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assignment_notices_case_id_sent_at_idx" ON "assignment_notices" USING btree ("case_id","sent_at");--> statement-breakpoint
CREATE INDEX "assignment_notices_assignment_id_idx" ON "assignment_notices" USING btree ("assignment_id");
--> statement-breakpoint
CREATE FUNCTION assignment_notices_from_email() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  INSERT INTO assignment_notices (id, organization_id, project_id, case_id, assignment_id, channel, sent_at, created_by_actor_id)
  SELECT NEW.id, NEW.organization_id, a.project_id, a.case_id, a.id, 'email', NEW.sent_at, NEW.created_by_actor_id
    FROM assignments a WHERE a.id = NEW.assignment_id;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER notifications_assignment_notice AFTER UPDATE OF sent_at ON "notifications" FOR EACH ROW
  WHEN (OLD.sent_at IS NULL AND NEW.sent_at IS NOT NULL AND NEW.assignment_id IS NOT NULL AND NEW.kind IN ('assigned', 'reassigned', 'returned', 'resent'))
  EXECUTE FUNCTION assignment_notices_from_email();--> statement-breakpoint
CREATE FUNCTION assignment_notices_from_chat() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  INSERT INTO assignment_notices (id, organization_id, project_id, case_id, assignment_id, channel, sent_at, created_by_actor_id)
  VALUES (NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, NEW.assignment_id, NEW.platform, NEW.updated_at, NEW.created_by_actor_id);
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER chat_cards_assignment_notice AFTER UPDATE OF message_id ON "chat_cards" FOR EACH ROW
  WHEN (OLD.message_id IS NULL AND NEW.message_id IS NOT NULL)
  EXECUTE FUNCTION assignment_notices_from_chat();--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render assignment_notices`.
ALTER TABLE "assignment_notices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignment_notices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "assignment_notices_select" ON "assignment_notices" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "assignment_notices_insert" ON "assignment_notices" FOR INSERT WITH CHECK (((id, assignment_id, channel, sent_at) IN (SELECT n.id, n.assignment_id, 'email', n.sent_at FROM notifications n WHERE n.sent_at IS NOT NULL) OR (id, assignment_id, channel, sent_at) IN (SELECT k.id, k.assignment_id, k.platform, k.updated_at FROM chat_cards k WHERE k.message_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "assignment_notices" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "assignment_notices" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER assignment_notices_owner_scope BEFORE INSERT OR UPDATE ON "assignment_notices" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');
