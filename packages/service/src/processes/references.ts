import type { References } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";

/**
 * What a definition may name (docs/process-definition.md, `unknown-reference`), resolved against
 * the Organization's rows: Roles by name, Forms and Policies by slug, Attributes of the Process's
 * Object plus the Process's own, Members by email, document types by slug.
 */
export async function resolveReferences(
  tx: Tx,
  scope: { projectId: string; objectId: string; processId?: string },
): Promise<References> {
  const roles = await rows<{ name: string }>(tx, sql`SELECT name FROM roles`);
  const forms = await rows<{ slug: string }>(
    tx,
    sql`SELECT slug FROM forms WHERE archived_at IS NULL AND (project_id IS NULL OR project_id = ${scope.projectId})`,
  );
  // The project's policy last, so it names a slug the organization's shares, as load-state resolves it.
  const policies = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT slug, name FROM policies WHERE archived_at IS NULL AND (project_id IS NULL OR project_id = ${scope.projectId})
         ORDER BY project_id NULLS FIRST`,
  );
  const attributes = await rows<{ slug: string; name: string; type: string }>(
    tx,
    sql`SELECT slug, name, type FROM attributes
         WHERE archived_at IS NULL AND (object_id = ${scope.objectId} OR process_id = ${scope.processId ?? null}::uuid)`,
  );
  const members = await rows<{ email: string }>(
    tx,
    sql`SELECT email FROM members WHERE status = 'active'`,
  );
  const documentTypes = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT slug, name FROM document_types WHERE archived_at IS NULL`,
  );
  return {
    roles: roles.map((r) => r.name),
    forms: forms.map((f) => f.slug),
    policies,
    attributes,
    members: members.map((m) => m.email),
    documentTypes,
  };
}
