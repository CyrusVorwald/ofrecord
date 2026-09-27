ALTER TABLE "assignments" ADD COLUMN "assignee_role" text;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "barred_actor_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD COLUMN "awaiting_reconfirmation" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "sequence" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "events_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cases_project_id_updated_at_id_idx" ON "cases" USING btree ("project_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "events_organization_id_sequence_idx" ON "events" USING btree ("organization_id","sequence");--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_assignee_check" CHECK ("assignments"."assignee_actor_id" is null or "assignments"."assignee_role" is null);--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_case_check" CHECK (split_part("events"."type", '.', 1) not in ('case', 'assignment', 'evidence') or "events"."case_id" is not null);