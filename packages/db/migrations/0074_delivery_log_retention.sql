-- A webhook's delivery log is kept 30 days (owner, 2026-10-14; docs/data-model.md, Retention): the
-- worker alone reads and deletes a settled delivery last tried 30 days ago and the tries made by then, in its
-- maintenance run; nothing else deletes either, and a try is still never changed.
DROP POLICY "webhook_deliveries_select" ON "webhook_deliveries";--> statement-breakpoint
CREATE POLICY "webhook_deliveries_select" ON "webhook_deliveries" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status <> 'pending'));--> statement-breakpoint
CREATE POLICY "webhook_deliveries_delete" ON "webhook_deliveries" FOR DELETE USING ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status <> 'pending');--> statement-breakpoint
GRANT DELETE ON "webhook_deliveries" TO ofrecord_app;--> statement-breakpoint
DROP POLICY "webhook_delivery_attempts_select" ON "webhook_delivery_attempts";--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_select" ON "webhook_delivery_attempts" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_is_worker()) AND created_at < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_delete" ON "webhook_delivery_attempts" FOR DELETE USING ((SELECT app_is_worker()) AND created_at < now() - interval '30 days');--> statement-breakpoint
GRANT DELETE ON "webhook_delivery_attempts" TO ofrecord_app;
