ALTER TABLE "form_versions" ADD COLUMN "changes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "form_versions" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "process_versions" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_reason_check" CHECK ("form_versions"."reason" is null or length("form_versions"."reason") between 1 and 500);--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_reason_check" CHECK ("policy_versions"."reason" is null or length("policy_versions"."reason") between 1 and 500);--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_reason_check" CHECK ("process_versions"."reason" is null or length("process_versions"."reason") between 1 and 500);