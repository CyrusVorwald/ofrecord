-- search-cases (wave 7): a case found by text in its title, in every Project the reader can read.
-- Trigrams answer the substring match (`ILIKE '%text%'`), Project first as the search indexes are
-- (0115, static review DB-5): under row security Postgres filters what the Project policy leaves,
-- and where an administrator marks the match leakproof it reads this one index. pg_trgm is a
-- trusted extension, so the database's owner installs it; no grant or policy changes.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "cases_project_title_trgm_idx" ON "cases" USING gin ("project_id","title" gin_trgm_ops);
