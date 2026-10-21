ALTER TABLE "view_favourites" ADD COLUMN "folder" text;--> statement-breakpoint
ALTER TABLE "view_favourites" ADD CONSTRAINT "view_favourites_folder_check" CHECK ("view_favourites"."folder" is null or length("view_favourites"."folder") between 1 and 60);--> statement-breakpoint
-- A reader files a favourite in a folder, by name (grants.ts, view_favourites).
REVOKE UPDATE ON "view_favourites" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (position, folder) ON "view_favourites" TO ofrecord_app;
