ALTER TABLE "view_subscriptions" ADD COLUMN "status_changes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- A reader turns status changes on or off on their own subscription (grants.ts and policies.ts,
-- view_subscriptions), rendered by `pnpm --filter @ofrecord/db render view_subscriptions`.
CREATE POLICY "view_subscriptions_update" ON "view_subscriptions" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "view_subscriptions" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status_changes) ON "view_subscriptions" TO ofrecord_app;
