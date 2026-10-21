ALTER TABLE "delegations" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "delegations" ADD COLUMN "time_zone" text;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_failing_idx" ON "webhook_deliveries" USING btree ("webhook_id","created_at") WHERE "webhook_deliveries"."status" = 'pending' AND "webhook_deliveries"."attempts" > 0;--> statement-breakpoint
CREATE INDEX "delegations_group_id_idx" ON "delegations" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "delegations_from_actor_id_ends_at_idx" ON "delegations" USING btree ("from_actor_id","ends_at");--> statement-breakpoint
CREATE INDEX "audit_events_sign_ins_idx" ON "audit_events" USING btree ("actor_id","occurred_at") WHERE "audit_events"."kind" = 'sign_in.succeeded';--> statement-breakpoint
CREATE INDEX "audit_events_invitations_idx" ON "audit_events" USING btree ("subject_id","occurred_at") WHERE "audit_events"."kind" = 'member.invited';--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_time_zone_check" CHECK (length("delegations"."time_zone") between 1 and 64);--> statement-breakpoint
-- Whoever manages the Organization renames it (grants.ts and policies.ts, organizations).
CREATE POLICY "organizations_update" ON "organizations" FOR UPDATE USING (id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage'))) WITH CHECK (id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage')));--> statement-breakpoint
GRANT UPDATE (name) ON "organizations" TO ofrecord_app;
