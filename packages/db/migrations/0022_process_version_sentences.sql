-- A version saved before its sentences were stored has none; its parts show by name.
ALTER TABLE "process_versions" ADD COLUMN "sentences" jsonb NOT NULL DEFAULT '{"requirements": {}, "stages": {}, "milestones": {}}';--> statement-breakpoint
ALTER TABLE "process_versions" ALTER COLUMN "sentences" DROP DEFAULT;
