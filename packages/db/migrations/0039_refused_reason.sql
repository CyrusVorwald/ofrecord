-- A run the provider refused to answer, stored as could not run with the reason `refused` (A;
-- docs/assisted-submission.md, The model port, Refusal).
ALTER TABLE "check_runs" DROP CONSTRAINT "check_runs_unavailable_reason_check";--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_unavailable_reason_check" CHECK ("check_runs"."unavailable_reason" in ('timeout', 'model_error', 'no_text', 'input_missing', 'unsupported', 'refused'));