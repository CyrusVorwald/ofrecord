-- Policies, grants, and triggers for the service layer's additions (work package 5): the system
-- Actor's visibility, stored idempotency responses, and the job lease. docs/tenancy-and-authorization.md,
-- docs/api-surface.md, and docs/data-model.md are the specification.

-- 1. The system Actor of an Organization sees every Project of that Organization: jobs run as it.
CREATE OR REPLACE FUNCTION visible_project_ids() RETURNS uuid[]
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$
    SELECT ARRAY(
      SELECT rg.project_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND rg.project_id IS NOT NULL AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id IN (
         SELECT rg.organization_id
           FROM role_grants rg
           JOIN members m ON m.id = rg.member_id
          WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
            AND rg.project_id IS NULL AND session_organization_id() IS NOT NULL)
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
    )
  $fn$;--> statement-breakpoint

-- 2. Stored idempotency responses: keyed on the bound session. An Organization may delete its own
-- rows still in flight (an interrupted request is taken over by its retry) and expired rows; the
-- worker's sweep deletes expired rows across Organizations.
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "idempotency_keys" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "idempotency_keys_select" ON "idempotency_keys" FOR SELECT USING (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "idempotency_keys_insert" ON "idempotency_keys" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "idempotency_keys_update" ON "idempotency_keys" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "idempotency_keys_delete" ON "idempotency_keys" FOR DELETE USING ((organization_id = session_organization_id() AND (state = 'in_flight' OR expires_at < now())) OR (expires_at < now() AND app_is_worker()));--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "idempotency_keys" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (state, status, response) ON "idempotency_keys" TO ofrecord_app;--> statement-breakpoint

-- A stored response is written once: in flight to completed, and nothing else changes.
CREATE FUNCTION idempotency_keys_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.actor_id, NEW.key, NEW.operation, NEW.request_hash, NEW.started_at,
      NEW.expires_at, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.actor_id, OLD.key, OLD.operation, OLD.request_hash, OLD.started_at,
      OLD.expires_at, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A stored response cannot be changed.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.state <> 'in_flight' OR NEW.state <> 'completed' THEN
    RAISE EXCEPTION 'A stored response is completed once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER idempotency_keys_guard_update BEFORE UPDATE ON "idempotency_keys" FOR EACH ROW EXECUTE FUNCTION idempotency_keys_guard_update();--> statement-breakpoint

-- 3. A job's key is as fixed as its kind and payload; the lease holder may change.
CREATE OR REPLACE FUNCTION jobs_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.kind, NEW.payload, NEW.key, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.kind, OLD.payload, OLD.key, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A job cannot be changed. Only its schedule, lock, attempts, and completion can.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
