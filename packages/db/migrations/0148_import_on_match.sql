-- What an import's row does whose name matches a Record already there, while no unique Attribute is
-- mapped (records-lists RL-5c): skipped by default, or, as the importer chooses, made to update that
-- Record or created anyway. The preview counts by it, so it is the import's own, set with its mapping.
ALTER TABLE "import_jobs" ADD COLUMN "on_match" text DEFAULT 'skip' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_on_match_check" CHECK ("import_jobs"."on_match" in ('skip', 'update', 'create'));--> statement-breakpoint
GRANT UPDATE (on_match) ON "import_jobs" TO ofrecord_app;
