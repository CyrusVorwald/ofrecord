-- Wave 7, case lists review. A Case Requirement keeps its name as the evaluation reads it and since
-- when no one can act on it, both written with its status, so the case list's mark, filter, View
-- and count, the Requirements list, and the notice to who manages assignments read the engine's one
-- verdict (CL-1); each change of it is also a `case.requirement_unattended` event, which a read as of
-- an instant follows. The case search, one for the list, the palette and the search page, matches
-- the open requirements' names, the people open assignments name, and the Roles of their pools,
-- each Project first by trigrams, as the title is (0123).
ALTER TABLE "case_requirements" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD COLUMN "unattended_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD COLUMN "unattended_cause" jsonb;--> statement-breakpoint
CREATE INDEX "assignments_open_role_trgm_idx" ON "assignments" USING gin ("project_id","assignee_role" gin_trgm_ops) WHERE "assignments"."status" = 'open';--> statement-breakpoint
CREATE INDEX "case_requirements_open_name_trgm_idx" ON "case_requirements" USING gin ("project_id","name" gin_trgm_ops) WHERE "case_requirements"."status" = 'open';--> statement-breakpoint
CREATE INDEX "actors_display_name_trgm_idx" ON "actors" USING gin ("organization_id","display_name" gin_trgm_ops);--> statement-breakpoint
GRANT UPDATE (name, unattended_since, unattended_cause) ON "case_requirements" TO ofrecord_app;--> statement-breakpoint
UPDATE "case_requirements" cr SET name = COALESCE(cr.spec->>'name',
  (SELECT x->>'name' FROM cases c JOIN process_versions pv ON pv.id = c.process_version_id,
          jsonb_array_elements(pv.definition->'requirements') x
    WHERE c.id = cr.case_id AND x->>'id' = cr.requirement_id LIMIT 1));
