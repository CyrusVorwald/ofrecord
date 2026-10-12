-- Roles that read every case hold project.cases.read_all.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "roles"
   SET permissions = array_append(permissions, 'project.cases.read_all')
 WHERE name <> 'Requester' AND NOT 'project.cases.read_all' = ANY(permissions);--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
