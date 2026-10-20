-- OfRecord's own search, one index per kind with the Project first (wave 6 fix, static review DB-5;
-- docs/deployment-profiles.md, Database). Postgres ships the text match `ts_match_vq` as not
-- leakproof, so under row security it filters the rows the Project policy leaves, correct whatever
-- the deployment. Where an administrator marks the match leakproof (self-managed Postgres only), the
-- planner reads the Project and the words from this one index. btree_gin is a trusted extension, so
-- the database's owner installs it.
CREATE EXTENSION IF NOT EXISTS btree_gin;--> statement-breakpoint
DROP INDEX "decisions_search_vector_idx";--> statement-breakpoint
DROP INDEX "cases_search_vector_idx";--> statement-breakpoint
DROP INDEX "renditions_search_vector_idx";--> statement-breakpoint
DROP INDEX "policy_versions_search_vector_idx";--> statement-breakpoint
CREATE INDEX "decisions_project_search_idx" ON "decisions" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE INDEX "cases_project_search_idx" ON "cases" USING gin ("project_id","search_vector") WHERE "cases"."final_state" is not null;--> statement-breakpoint
CREATE INDEX "renditions_project_search_idx" ON "renditions" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE INDEX "policy_versions_project_search_idx" ON "policy_versions" USING gin ("project_id","search_vector");
