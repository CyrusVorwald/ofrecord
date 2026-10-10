-- An open pool Assignment is matched by its Role (docs/data-model.md, `assignments`), so one written
-- without it takes the Role its Requirement's policy names, from the spec of a Requirement added by
-- command, else from the Case's Process version, as 0012 did; the reconcile then keys on the stored
-- Role alone and never fills one in.
ALTER TABLE "assignments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "assignments" a
   SET assignee_role = COALESCE(
         cr.spec -> 'assignment' ->> 'role',
         (SELECT r -> 'assignment' ->> 'role'
            FROM jsonb_array_elements(pv.definition -> 'requirements') AS r
           WHERE r ->> 'id' = cr.requirement_id
           LIMIT 1))
  FROM "case_requirements" cr, "cases" c, "process_versions" pv
 WHERE cr.organization_id = a.organization_id AND cr.id = a.case_requirement_id
   AND c.organization_id = cr.organization_id AND c.id = cr.case_id
   AND pv.organization_id = c.organization_id AND pv.id = c.process_version_id
   AND a.assignee_actor_id IS NULL AND a.assignee_role IS NULL
   AND a.status = 'open';--> statement-breakpoint
ALTER TABLE "assignments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" FORCE ROW LEVEL SECURITY;
