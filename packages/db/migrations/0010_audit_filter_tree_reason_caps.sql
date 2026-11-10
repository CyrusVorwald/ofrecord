ALTER TABLE "drafts" DROP CONSTRAINT "drafts_discard_reason_length_check";--> statement-breakpoint
ALTER TABLE "legal_holds" DROP CONSTRAINT "legal_holds_reason_length_check";--> statement-breakpoint
ALTER TABLE "audit_packages" ADD COLUMN "case_filter_tree" jsonb;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_case_filter_tree_check" CHECK ("audit_packages"."case_filter_tree" is null or ("audit_packages"."case_filter" is not null and jsonb_typeof("audit_packages"."case_filter_tree") = 'object'));--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_discard_reason_length_check" CHECK (length("drafts"."discard_reason") <= 10000);--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_reason_length_check" CHECK (length("legal_holds"."reason") between 1 and 10000);