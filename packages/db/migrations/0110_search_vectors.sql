ALTER TABLE "decisions" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, requirement_name_snapshot || ' ' || outcome || ' ' || coalesce(rationale, ''))) STORED;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, title)) STORED;--> statement-breakpoint
ALTER TABLE "renditions" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, left(coalesce(content, ''), 200000))) STORED;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, text)) STORED;--> statement-breakpoint
CREATE INDEX "decisions_search_vector_idx" ON "decisions" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "cases_search_vector_idx" ON "cases" USING gin ("search_vector") WHERE "cases"."final_state" is not null;--> statement-breakpoint
CREATE INDEX "renditions_search_vector_idx" ON "renditions" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "policy_versions_search_vector_idx" ON "policy_versions" USING gin ("search_vector");
