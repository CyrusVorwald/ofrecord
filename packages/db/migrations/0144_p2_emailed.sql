-- Wave 7 p2-emailed: an organization's short name for who an outside participant's email is from (O1); whether an outside participant may send a document type, by default yes, the types templates hold internal no (ET-10, review B2), with its update policy and grant; and a participant's receipt and acceptance notices (O21).
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "document_types" ADD COLUMN "outside" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "short_name" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched', 'no_one_able', 'export_ready', 'self_reminder', 'received', 'accepted'));--> statement-breakpoint
UPDATE "document_types" SET "outside" = false WHERE "slug" IN ('subaward-agreement', 'risk-assessment-memo', 'sam-exclusion-record', 'desk-review-checklist', 'site-visit-report', 'notice-of-specific-conditions', 'notice-to-federal-agency', 'management-decision-letter');--> statement-breakpoint
CREATE POLICY "document_types_update" ON "document_types" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT UPDATE (outside) ON "document_types" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (short_name) ON "organizations" TO ofrecord_app;
