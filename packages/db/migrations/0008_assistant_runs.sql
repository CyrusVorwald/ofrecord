ALTER TABLE "conversation_turns" DROP CONSTRAINT "conversation_turns_model_check";--> statement-breakpoint
DROP INDEX "case_briefs_owner_case_idx";--> statement-breakpoint
ALTER TABLE "case_briefs" ALTER COLUMN "basis" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_briefs" ALTER COLUMN "basis_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_briefs" ALTER COLUMN "adapter" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_briefs" ALTER COLUMN "model_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_briefs" ALTER COLUMN "model_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD COLUMN "status" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD COLUMN "run_key" text;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD COLUMN "made_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "status" text DEFAULT 'completed' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "request_key" text;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD COLUMN "request_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "case_briefs_run_key_unique" ON "case_briefs" USING btree ("organization_id","owner_actor_id","run_key") WHERE "case_briefs"."run_key" is not null and "case_briefs"."status" <> 'failed';--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_turns_request_key_unique" ON "conversation_turns" USING btree ("organization_id","created_by_actor_id","request_key") WHERE "conversation_turns"."request_key" is not null;--> statement-breakpoint
CREATE INDEX "case_briefs_owner_case_idx" ON "case_briefs" USING btree ("organization_id","owner_actor_id","case_id","made_at");--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_status_check" CHECK ("case_briefs"."status" in ('drafting', 'ready', 'failed'));--> statement-breakpoint
-- A brief stored before this migration was stored ready, so it was made when it was stored (quality F-7).
ALTER TABLE "case_briefs" DISABLE TRIGGER "case_briefs_append_only";--> statement-breakpoint
UPDATE "case_briefs" SET "made_at" = "created_at";--> statement-breakpoint
ALTER TABLE "case_briefs" ENABLE TRIGGER "case_briefs_append_only";--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_ready_check" CHECK (("case_briefs"."status" = 'ready') = ("case_briefs"."made_at" is not null) and ("case_briefs"."status" <> 'ready' or (
             "case_briefs"."basis" is not null and "case_briefs"."basis_hash" is not null and "case_briefs"."adapter" is not null
             and "case_briefs"."model_name" is not null and "case_briefs"."model_version" is not null)));--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_status_check" CHECK ("conversation_turns"."status" in ('running', 'completed', 'stopped', 'failed'));--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_request_check" CHECK (("conversation_turns"."request_key" is null) = ("conversation_turns"."request_hash" is null));--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_model_check" CHECK (case when "conversation_turns"."role" = 'assistant' then "conversation_turns"."status" = 'running' or "conversation_turns"."adapter" is not null
             else "conversation_turns"."adapter" is null and "conversation_turns"."status" = 'completed' end);