import type { References } from "@ofrecord/engine";
import type { FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";

/**
 * What a definition may name (docs/process-definition.md, `unknown-reference`), resolved against
 * the Organization's rows: Roles by name, Forms and Policies by slug, Attributes of the Process's
 * Object plus the Process's own, whether each holds several values, Members by email, document
 * types by slug, and each Form's fields.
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
  const attributes = await rows<References["attributes"][number]>(
    tx,
    sql`SELECT slug, name, type, is_multi_value AS "multiValue",
               type = 'record_reference' AND config->>'object_id' IN (
                 SELECT id::text FROM objects WHERE slug = 'party' AND is_builtin AND project_id IS NULL) AS party
          FROM attributes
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
  // Each Form's current fields, which a Check reads; the Project's own wins its slug, as start-case finds it.
  const formFields = await rows<{ slug: string; name: string; schema: FormSchema | null }>(
    tx,
    sql`SELECT DISTINCT ON (f.slug) f.slug, f.name, v.schema FROM forms f LEFT JOIN form_versions v ON v.id = f.current_version_id
         WHERE f.archived_at IS NULL AND (f.project_id IS NULL OR f.project_id = ${scope.projectId})
         ORDER BY f.slug, f.project_id NULLS LAST`,
  );
  return {
    roles: roles.map((r) => r.name),
    forms: forms.map((f) => f.slug),
    policies,
    attributes,
    members: members.map((m) => m.email),
    documentTypes,
    formFields: formFields.map(({ slug, name, schema }) => ({
      slug,
      name,
      fields: (schema?.fields ?? []).map(({ slug, label, type }) => ({ slug, label, type })),
    })),
  };
}
