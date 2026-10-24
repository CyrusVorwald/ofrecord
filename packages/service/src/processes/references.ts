import type { References } from "@ofrecord/engine";
import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { watchedFacts } from "../records/watched-facts.ts";
import { rows, type Tx } from "../session/index.ts";

/**
 * What a definition may name (docs/process-definition.md, `unknown-reference`), resolved against
 * the Organization's rows: Roles by name, Forms and Policies by slug, Attributes of the Process's
 * Object plus the Process's own, whether each holds several values and has a default, Members by
 * email, document types by slug, and each Form's fields with the Attribute each saves to, which say
 * what a case starts with (wave 7).
 */
export async function resolveReferences(
  tx: Tx,
  scope: { projectId: string; objectId: string; processId?: string },
  /** Archived Forms and Policies too, as an earlier version names them (wave 7, AU-4); else only those a definition may still name. */
  withArchived = false,
): Promise<References> {
  const live = withArchived ? sql`true` : sql`archived_at IS NULL`;
  const roles = await rows<{ name: string }>(tx, sql`SELECT name FROM roles`);
  // The project's policy last, so it names a slug the organization's shares, as load-state resolves it.
  const policies = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT slug, name FROM policies WHERE (project_id IS NULL OR project_id = ${scope.projectId}) AND ${live}
         ORDER BY project_id NULLS FIRST`,
  );
  const attributes = await rows<References["attributes"][number]>(
    tx,
    sql`SELECT slug, name, type, is_multi_value AS "multiValue", default_value IS NOT NULL AS "hasDefault", process_id IS NOT NULL AS own,
               slug = ANY(string_to_array(${watchedFacts.join(",")}, ',')) AND EXISTS (
                 SELECT 1 FROM project_audit_watches w WHERE w.process_id = ${scope.processId ?? null}::uuid) AS watched,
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
  // Each Form's slug and current fields, which a Check reads; the Project's own wins its slug, as
  // start-case finds it.
  const formFields = await rows<{ slug: string; name: string; schema: FormSchema | null }>(
    tx,
    sql`SELECT DISTINCT ON (f.slug) f.slug, f.name, v.schema FROM forms f LEFT JOIN form_versions v ON v.id = f.current_version_id
         WHERE (f.project_id IS NULL OR f.project_id = ${scope.projectId}) AND ${withArchived ? sql`true` : sql`f.archived_at IS NULL`}
         ORDER BY f.slug, f.project_id NULLS LAST`,
  );
  // The archived ones a definition may not name, said as archived rather than missing (review B1).
  const archived = await rows<{ slug: string }>(
    tx,
    sql`SELECT slug FROM forms WHERE (project_id IS NULL OR project_id = ${scope.projectId}) AND archived_at IS NOT NULL
        UNION SELECT slug FROM policies WHERE (project_id IS NULL OR project_id = ${scope.projectId}) AND archived_at IS NOT NULL`,
  );
  return {
    archived: archived.map((a) => a.slug),
    roles: roles.map((r) => r.name),
    forms: formFields.map((f) => f.slug),
    policies,
    attributes,
    members: members.map((m) => m.email),
    documentTypes,
    // A form with no current version is left out, so what it fills is not said (review N3).
    formFields: formFields.flatMap(({ slug, name, schema }) =>
      schema
        ? [
            {
              slug,
              name,
              fields: schema.fields.map(({ slug, label, type, attribute }) => ({
                slug,
                label,
                type,
                ...(attribute ? { attribute } : {}),
              })),
            },
          ]
        : [],
    ),
  };
}

/**
 * The parts earlier versions of the Process gave each id of a requirement, stage, or milestone
 * that the version edited from does not have, oldest first (docs/process-definition.md,
 * Versioning): `from` names that version, null none, and undefined the current one.
 */
export async function retiredParts(
  tx: Tx,
  processId: string,
  from: string | null | undefined,
): Promise<NonNullable<References["retiredParts"]>> {
  const versions = await rows<{ id: string; definition: ProcessDefinition; current: boolean }>(
    tx,
    sql`SELECT v.id, v.definition, v.id = p.current_version_id AS current
          FROM process_versions v JOIN processes p ON p.id = v.process_id
         WHERE v.process_id = ${processId} ORDER BY v.version_number`,
  );
  const edited = versions.find((v) => (from === undefined ? v.current : v.id === from));
  const kinds = ["requirements", "stages", "milestones"] as const;
  return Object.fromEntries(
    kinds.map((kind) => {
      const parts = (d?: ProcessDefinition): { id: string; name: string }[] => d?.[kind] ?? [];
      const kept = new Set(parts(edited?.definition).map((p) => p.id));
      const held = versions.flatMap((v) => parts(v.definition)).filter((p) => !kept.has(p.id));
      return [kind, Object.fromEntries(Map.groupBy(held, (p) => p.id))];
    }),
  );
}

/**
 * Holds the Attributes a Process's version may name, its Object's and its own, until the save
 * commits (wave 7, review S1): `archive-attribute` takes each Attribute's row first, so it waits for
 * a save in flight and then counts what it saved, and a save that comes after an archive took the
 * row waits for it and then finds the Attribute archived.
 */
export async function lockAttributes(
  tx: Tx,
  scope: { objectId: string; processId?: string },
): Promise<void> {
  await tx.execute(
    sql`SELECT id FROM attributes
         WHERE archived_at IS NULL AND (object_id = ${scope.objectId} OR process_id = ${scope.processId ?? null}::uuid)
         ORDER BY id FOR SHARE`,
  );
}
