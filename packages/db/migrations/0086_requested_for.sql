ALTER TABLE "cases" ADD COLUMN "requested_for_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_requested_for_actor_id_fk" FOREIGN KEY ("organization_id","requested_for_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- The Member an App filed a Case for reads it as its starter does (wave 5 exploratory X-S8).
-- Its participant row needs an id of its own, since the starter's takes the Case's.
CREATE FUNCTION case_requested_for_add() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NEW.requested_for_actor_id IS NOT NULL THEN
    INSERT INTO case_participants (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
    VALUES (
      encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid,
      NEW.organization_id, NEW.project_id, NEW.id, NEW.requested_for_actor_id, NEW.created_by_actor_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER cases_requested_for_participants AFTER INSERT ON "cases" FOR EACH ROW EXECUTE FUNCTION case_requested_for_add();
