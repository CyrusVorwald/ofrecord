ALTER TABLE "case_requirements" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "home_view" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "home_view_target_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "work_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "default_home_view" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "default_home_view_target_id" uuid;--> statement-breakpoint
CREATE INDEX "notifications_actor_id_case_id_created_at_idx" ON "notifications" USING btree ("actor_id","case_id","created_at");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_home_view_check" CHECK ("members"."home_view" in ('inbox', 'work', 'project', 'view'));--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_home_view_target_check" CHECK (("members"."home_view" IN ('project', 'view')) = ("members"."home_view_target_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_default_home_view_check" CHECK ("organization_settings"."default_home_view" in ('inbox', 'work', 'project', 'view'));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_default_home_view_target_check" CHECK (("organization_settings"."default_home_view" IN ('project', 'view')) = ("organization_settings"."default_home_view_target_id" IS NOT NULL));--> statement-breakpoint
GRANT UPDATE (paused_at) ON "case_requirements" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (home_view, home_view_target_id, work_seen_at) ON "members" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (default_home_view, default_home_view_target_id) ON "organization_settings" TO ofrecord_app;
