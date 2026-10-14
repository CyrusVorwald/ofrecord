-- How the sign-in behind a Decision was made: the provider's amr, acr, and auth_time, and multi or single factor (docs/security.md, Identification at decision).
ALTER TABLE "decisions" ADD COLUMN "sign_in_methods" text[];--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "sign_in_context_class" text;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "signed_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "sign_in_factors" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "sign_in_methods" text[];--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "sign_in_context_class" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "signed_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_sign_in_factors_check" CHECK ("decisions"."sign_in_factors" in ('multi', 'single'));