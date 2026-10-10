-- C3 adds `project.override` to the built-in Admin Role (docs/tenancy-and-authorization.md,
-- Permissions and Roles). A built-in Role's permissions are written once, when its Organization is
-- created, so each existing Organization's Admin row gains it here, once.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "roles"
   SET permissions = array_append(permissions, 'project.override')
 WHERE is_builtin AND name = 'Admin' AND NOT 'project.override' = ANY(permissions);--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
