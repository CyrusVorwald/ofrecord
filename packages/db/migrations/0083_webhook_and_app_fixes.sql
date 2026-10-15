ALTER TABLE "webhooks" DROP CONSTRAINT "webhooks_disabled_reason_check";--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD COLUMN "url_sealed" text;--> statement-breakpoint
ALTER TABLE "installation_tokens" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_disabled_reason_check" CHECK ("webhooks"."disabled_reason" in ('by_owner', 'failing', 'receiver_gone', 'owner_removed'));
--> statement-breakpoint
-- Wave 5 fixes (static review B7, DB2): a webhook, its secrets, deliveries, and tries are its owner's,
-- an administrator's, and the System's; an Installation and its App Actor and grants change only by
-- an administrator or the System, or the App submitting its own version. Rendered by
-- `pnpm --filter @ofrecord/db render`.
DROP POLICY "webhooks_select" ON "webhooks";--> statement-breakpoint
CREATE POLICY "webhooks_select" ON "webhooks" FOR SELECT USING ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "webhooks_insert" ON "webhooks";--> statement-breakpoint
CREATE POLICY "webhooks_insert" ON "webhooks" FOR INSERT WITH CHECK ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "webhooks_update" ON "webhooks";--> statement-breakpoint
CREATE POLICY "webhooks_update" ON "webhooks" FOR UPDATE USING ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "signing_secrets_select" ON "signing_secrets";--> statement-breakpoint
CREATE POLICY "signing_secrets_select" ON "signing_secrets" FOR SELECT USING ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "signing_secrets_insert" ON "signing_secrets";--> statement-breakpoint
CREATE POLICY "signing_secrets_insert" ON "signing_secrets" FOR INSERT WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "signing_secrets_update" ON "signing_secrets";--> statement-breakpoint
CREATE POLICY "signing_secrets_update" ON "signing_secrets" FOR UPDATE USING ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "webhook_deliveries_select" ON "webhook_deliveries";--> statement-breakpoint
CREATE POLICY "webhook_deliveries_select" ON "webhook_deliveries" FOR SELECT USING ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status <> 'pending'));--> statement-breakpoint
DROP POLICY "webhook_deliveries_insert" ON "webhook_deliveries";--> statement-breakpoint
CREATE POLICY "webhook_deliveries_insert" ON "webhook_deliveries" FOR INSERT WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "webhook_deliveries_update" ON "webhook_deliveries";--> statement-breakpoint
CREATE POLICY "webhook_deliveries_update" ON "webhook_deliveries" FOR UPDATE USING ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "webhook_delivery_attempts_select" ON "webhook_delivery_attempts";--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_select" ON "webhook_delivery_attempts" FOR SELECT USING ((delivery_id IN (SELECT id FROM webhook_deliveries)) AND (organization_id = (SELECT session_organization_id())) OR ((SELECT app_is_worker()) AND created_at < now() - interval '30 days'));--> statement-breakpoint
DROP POLICY "webhook_delivery_attempts_insert" ON "webhook_delivery_attempts";--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_insert" ON "webhook_delivery_attempts" FOR INSERT WITH CHECK ((delivery_id IN (SELECT id FROM webhook_deliveries)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "installations_insert" ON "installations";--> statement-breakpoint
CREATE POLICY "installations_insert" ON "installations" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "installations_update" ON "installations";--> statement-breakpoint
CREATE POLICY "installations_update" ON "installations" FOR UPDATE USING (((SELECT holds_organization_permission('org.manage')) OR actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (((SELECT holds_organization_permission('org.manage')) OR actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "actors_update" ON "actors";--> statement-breakpoint
CREATE POLICY "actors_update" ON "actors" FOR UPDATE USING ((kind = 'external_participant' OR (kind = 'app' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((kind = 'external_participant' OR (kind = 'app' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "actor_grants_insert" ON "actor_grants";--> statement-breakpoint
CREATE POLICY "actor_grants_insert" ON "actor_grants" FOR INSERT WITH CHECK ((actor_id IN (SELECT id FROM actors WHERE kind = 'check') OR (actor_id IN (SELECT id FROM actors WHERE kind = 'app') AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT UPDATE (last_used_at) ON "installation_tokens" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (url_sealed) ON "case_callbacks" TO ofrecord_app;--> statement-breakpoint
-- An expired App token is purged by the worker a month on (B17); a client secret rotates (B5).
DROP POLICY "installation_tokens_select" ON "installation_tokens";--> statement-breakpoint
CREATE POLICY "installation_tokens_select" ON "installation_tokens" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.installation_token_hash', true), '')) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "installation_tokens_delete" ON "installation_tokens" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
GRANT DELETE ON "installation_tokens" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (secret_hash) ON "installations" TO ofrecord_app;
