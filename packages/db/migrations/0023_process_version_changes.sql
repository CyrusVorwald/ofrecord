-- A version saved before its changes were stored has none; its page says "No changes".
ALTER TABLE "process_versions" ADD COLUMN "changes" jsonb NOT NULL DEFAULT '[]';--> statement-breakpoint
ALTER TABLE "process_versions" ALTER COLUMN "changes" DROP DEFAULT;
