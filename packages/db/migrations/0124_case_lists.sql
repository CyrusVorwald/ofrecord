-- Wave 7, case lists: a person's reminder is a command recorded on its Case (`remind`); an open
-- requirement no one is able to act on is told to who manages assignments (`no_one_able`, a notice
-- about a case, not an assignment); and Mark as read has an Undo (`mark-case-unread`), which moves
-- the reader's own marker back. The marker still only moves forward otherwise: the guard lets it
-- back only inside that operation's transaction, which says so with `ofrecord.read_marker_back`,
-- set locally.
ALTER TABLE "case_history" DROP CONSTRAINT "case_history_command_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_command_check" CHECK ("case_history"."command" in ('start_case', 'decide', 'reconfirm', 'add_evidence', 'set_fact', 'reevaluate', 'add_requirement', 'remove_requirement', 'waive_requirement', 'override_veto', 'reassign', 'reopen_requirement', 'close_case', 'reopen_case', 'migrate_case', 'remind'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched', 'no_one_able'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched', 'meeting_invited', 'no_one_able')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
CREATE OR REPLACE FUNCTION case_reads_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF NEW.read_through < OLD.read_through
     AND COALESCE(current_setting('ofrecord.read_marker_back', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A read marker only moves forward.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;
