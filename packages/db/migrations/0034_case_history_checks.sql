-- The run record on history entries (A; docs/assisted-submission.md, The run record): the runs a
-- submit rested on, each override, and the Actor whose session the command ran under, which every
-- earlier entry shares with the Actor that issued it.
ALTER TABLE "case_history" ADD COLUMN "check_run_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "case_history" ADD COLUMN "check_overrides" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "case_history" ADD COLUMN "subject_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "case_history" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_history" DISABLE TRIGGER case_history_owner_scope;--> statement-breakpoint
UPDATE "case_history" SET subject_actor_id = actor_id;--> statement-breakpoint
ALTER TABLE "case_history" ENABLE TRIGGER case_history_owner_scope;--> statement-breakpoint
ALTER TABLE "case_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_history" ALTER COLUMN "subject_actor_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_subject_actor_id_fk" FOREIGN KEY ("organization_id","subject_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_check_overrides_check" CHECK (jsonb_typeof("case_history"."check_overrides") = 'array');
