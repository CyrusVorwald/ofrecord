-- The assistant's conversations and their turns (ADR 0013, section 2; docs/data-model.md, wave 6),
-- each its owner's alone. Rendered policies below by
-- `pnpm --filter @ofrecord/db render conversations conversation_turns`.
CREATE TABLE "conversation_turns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"coverage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"work_log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"drafts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_outside_text" boolean DEFAULT false NOT NULL,
	"context_mode" text,
	"adapter" text,
	"model_name" text,
	"model_version" text,
	"usage" jsonb,
	"started_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "conversation_turns_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "conversation_turns_role_check" CHECK ("conversation_turns"."role" in ('person', 'assistant')),
	CONSTRAINT "conversation_turns_context_mode_check" CHECK ("conversation_turns"."context_mode" is null or "conversation_turns"."context_mode" in ('full', 'searched')),
	CONSTRAINT "conversation_turns_text_check" CHECK (length("conversation_turns"."text") <= 40000),
	CONSTRAINT "conversation_turns_model_check" CHECK (("conversation_turns"."role" = 'assistant') = ("conversation_turns"."adapter" is not null))
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"scope" jsonb NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "conversations_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "conversations_owner_check" CHECK ("conversations"."owner_actor_id" = "conversations"."created_by_actor_id"),
	CONSTRAINT "conversations_title_check" CHECK (length("conversations"."title") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_conversation_id_fk" FOREIGN KEY ("organization_id","conversation_id") REFERENCES "public"."conversations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_turns_conversation_id_idx" ON "conversation_turns" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "conversations_owner_updated_idx" ON "conversations" USING btree ("organization_id","owner_actor_id","updated_at");--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "conversations_select" ON "conversations" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "conversations_insert" ON "conversations" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "conversations_update" ON "conversations" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "conversations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "conversations" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, updated_at) ON "conversations" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER conversations_set_updated_at BEFORE UPDATE ON "conversations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "conversation_turns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversation_turns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "conversation_turns_select" ON "conversation_turns" FOR SELECT USING (conversation_id IN (SELECT id FROM conversations) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "conversation_turns_insert" ON "conversation_turns" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND conversation_id IN (SELECT id FROM conversations) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "conversation_turns" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "conversation_turns" FROM ofrecord_app;
