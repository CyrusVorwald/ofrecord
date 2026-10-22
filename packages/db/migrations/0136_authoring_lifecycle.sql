-- Restore and lifecycle of definitions (wave 7, AU-3, AU-4): a version names the earlier version of the
-- same process, form, or policy it was restored from, and whoever saves a definition's versions may
-- rename and archive it, the archive naming who did.
ALTER TABLE "form_versions" ADD COLUMN "restored_from_version_id" uuid;--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "archived_by_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "policies" ADD COLUMN "archived_by_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD COLUMN "restored_from_version_id" uuid;--> statement-breakpoint
ALTER TABLE "process_versions" ADD COLUMN "restored_from_version_id" uuid;--> statement-breakpoint
ALTER TABLE "processes" ADD COLUMN "archived_by_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_form_id_id_unique" UNIQUE("form_id","id");--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_policy_id_id_unique" UNIQUE("policy_id","id");--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_process_id_id_unique" UNIQUE("process_id","id");--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_restored_from_fk" FOREIGN KEY ("form_id","restored_from_version_id") REFERENCES "public"."form_versions"("form_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_archived_by_fk" FOREIGN KEY ("organization_id","archived_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_archived_by_fk" FOREIGN KEY ("organization_id","archived_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_restored_from_fk" FOREIGN KEY ("policy_id","restored_from_version_id") REFERENCES "public"."policy_versions"("policy_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_restored_from_fk" FOREIGN KEY ("process_id","restored_from_version_id") REFERENCES "public"."process_versions"("process_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_archived_by_fk" FOREIGN KEY ("organization_id","archived_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
GRANT UPDATE (name, archived_at, archived_by_actor_id) ON "processes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, archived_at, archived_by_actor_id) ON "forms" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, archived_at, archived_by_actor_id) ON "policies" TO ofrecord_app;
