-- Unsent words in order (wave 4 parity fix; docs/data-model.md, Collaboration): each save carries
-- the time its writer's device made it, and a save older than the row's is ignored, so one that
-- lands after the comment was sent cannot bring the words back. A send or a clear keeps the row
-- with an empty body until the worker purges it, so a late save still finds the newer time.
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_body_check";--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD COLUMN "client_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_body_check" CHECK (length("unsent_texts"."body") between 0 and 20000);--> statement-breakpoint
GRANT UPDATE (client_at) ON "unsent_texts" TO ofrecord_app;
