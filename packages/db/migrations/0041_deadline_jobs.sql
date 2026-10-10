-- C1 queues a Requirement's deadline job where a command moves its deadline, no longer where an
-- Assignment opens (docs/case-model.md, Execution core). A Requirement blocked at deploy, which
-- opened no Assignment and so has no job, would then never be told it is overdue: each Requirement
-- with a deadline on an open Case and no deadline job pending gets one, which reads the evaluation
-- when it runs and does nothing unless the Requirement is overdue under that deadline.
ALTER TABLE "jobs" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "jobs" (id, organization_id, kind, payload, key, run_at, created_by_actor_id)
SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid,
       cr.organization_id, 'deadline',
       jsonb_build_object('case_id', cr.case_id, 'case_requirement_id', cr.id, 'kind', 'due', 'due_at', d.at),
       'deadline:' || cr.id || ':due:' || d.at, cr.due_at, o.system_actor_id
  FROM "case_requirements" cr
  JOIN "cases" c ON c.organization_id = cr.organization_id AND c.id = cr.case_id
  JOIN "organizations" o ON o.id = cr.organization_id
 CROSS JOIN LATERAL (SELECT to_char(cr.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) d
 WHERE cr.due_at IS NOT NULL AND c.final_state IS NULL
   AND NOT EXISTS (SELECT 1 FROM "jobs" j WHERE j.organization_id = cr.organization_id AND j.kind = 'deadline'
                      AND j.completed_at IS NULL AND j.payload ->> 'case_requirement_id' = cr.id::text)
ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;
