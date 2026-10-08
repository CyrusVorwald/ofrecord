-- The asks of a Return (A; docs/assisted-submission.md, Return asks): written on the Decision in the
-- decide transaction and immutable with it, an array, empty for every other Decision.
ALTER TABLE "decisions" ADD COLUMN "asks" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_asks_check" CHECK (jsonb_typeof("decisions"."asks") = 'array');