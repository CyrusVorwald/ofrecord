-- A Decision an Agent OfRecord runs records is identified as `agent`, never as an API token (ADR 0017,
-- section 7; docs/security.md, Identification at decision).
ALTER TABLE "decisions" DROP CONSTRAINT "decisions_identification_method_check";--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_identification_method_check" CHECK ("decisions"."identification_method" in ('signed_in', 'email_link', 'email_link_signed_in', 'participant_link', 'chat_connected', 'chat_same_tenant', 'api_token', 'check', 'system', 'agent'));