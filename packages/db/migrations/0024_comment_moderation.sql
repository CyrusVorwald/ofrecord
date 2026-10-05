-- Whoever manages a Project may delete another person's comment, and a deleted comment names who deleted it (docs/data-model.md, comments).
ALTER TABLE "comments" ADD COLUMN "deleted_by_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_deleted_by_actor_id_fk" FOREIGN KEY ("organization_id","deleted_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Every comment deleted before now was deleted by its author, the only one who could.
ALTER TABLE "comments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comments" DISABLE TRIGGER comments_guard_update;--> statement-breakpoint
ALTER TABLE "comments" DISABLE TRIGGER comments_owner_scope;--> statement-breakpoint
UPDATE "comments" SET deleted_by_actor_id = author_actor_id WHERE deleted_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ENABLE TRIGGER comments_guard_update;--> statement-breakpoint
ALTER TABLE "comments" ENABLE TRIGGER comments_owner_scope;--> statement-breakpoint
ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_deleted_check" CHECK (("comments"."deleted_at" is null) = ("comments"."deleted_by_actor_id" is null));--> statement-breakpoint
CREATE OR REPLACE FUNCTION comments_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.deleted_at IS NOT NULL OR NEW.deleted_at IS NULL OR NEW.deleted_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'A comment cannot be edited. It can be deleted once.' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, NEW.record_id, NEW.parent_comment_id, NEW.body,
      NEW.author_actor_id, NEW.channel, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.case_id, OLD.record_id, OLD.parent_comment_id, OLD.body,
      OLD.author_actor_id, OLD.channel, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A comment cannot be edited. It can be deleted once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render comments`.
DROP POLICY "comments_update" ON "comments";--> statement-breakpoint
CREATE POLICY "comments_update" ON "comments" FOR UPDATE USING ((author_actor_id = app_actor_id() OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((author_actor_id = app_actor_id() OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND deleted_by_actor_id = app_actor_id() AND ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "comments" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (deleted_at, deleted_by_actor_id) ON "comments" TO ofrecord_app;
