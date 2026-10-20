ALTER TABLE "case_briefs" ADD COLUMN "source_meeting_id" uuid;--> statement-breakpoint
ALTER TABLE "context_items" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, title || ' ' || coalesce(body, ''))) STORED;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, text)) STORED;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, jsonb_path_query_array(content, 'strict $.**.text'))) STORED;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_source_meeting_id_fk" FOREIGN KEY ("organization_id","source_meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_briefs_source_meeting_id_idx" ON "case_briefs" USING btree ("source_meeting_id");--> statement-breakpoint
CREATE INDEX "context_items_search_vector_idx" ON "context_items" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "transcript_segments_search_vector_idx" ON "transcript_segments" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "page_revisions_search_vector_idx" ON "page_revisions" USING gin ("search_vector");--> statement-breakpoint
GRANT UPDATE ("outside") ON "context_items" TO ofrecord_app;--> statement-breakpoint
DROP TRIGGER context_items_frozen_columns ON "context_items";--> statement-breakpoint
CREATE TRIGGER context_items_frozen_columns BEFORE UPDATE ON "context_items" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('outside', 'url', 'title', 'excerpt', 'body', 'content_hash', 'occurred_at', 'visibility', 'source_account', 'fetched_at', 'gone_at');