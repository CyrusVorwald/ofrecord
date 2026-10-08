-- Scores and proving read one Check's runs of one Process (A; docs/assisted-submission.md, Scoring
-- against what people decided, Sampling): the index on the Process alone grows to the Process and the Check.
DROP INDEX "check_runs_process_id_idx";--> statement-breakpoint
CREATE INDEX "check_runs_process_id_check_id_idx" ON "check_runs" USING btree ("process_id","check_id");