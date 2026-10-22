import {
  type ProcessDefinition,
  ProcessDefinition as ProcessDefinitionSchema,
} from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { definitionChanged } from "../events.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";

/**
 * Renaming, archiving, and restoring a Process, Form, or Policy (wave 7, AU-4), as Attio's
 * workflows and Notion's pages are archived and brought back, never deleted: soft writes with no
 * outside effect, each recorded in the audit log and announced as a definition change.
 */
export type DefinitionKind = "process" | "form" | "policy";

const tables: Record<DefinitionKind, SQL> = {
  process: sql`processes`,
  form: sql`forms`,
  policy: sql`policies`,
};

interface DefinitionRow {
  id: string;
  name: string;
  project_id: string | null;
}

/** Records a rename or an archive's change in the audit log, and tells the definition's readers. */
async function recordChange(
  ctx: OperationContext,
  kind: DefinitionKind,
  row: DefinitionRow,
  detail: Record<string, unknown>,
) {
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "definition.updated",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: kind,
    subjectId: row.id,
    detail: { definition: kind, project_id: row.project_id, ...detail },
  });
  definitionChanged(ctx, kind, row.id, row.project_id);
}

/** Renames a definition, its slug kept; the same name again changes nothing. */
export async function renameDefinition(
  ctx: OperationContext,
  kind: DefinitionKind,
  row: DefinitionRow,
  name: string,
): Promise<void> {
  const changed = await one(
    ctx.tx,
    sql`UPDATE ${tables[kind]} SET name = ${name} WHERE id = ${row.id} AND name IS DISTINCT FROM ${name} RETURNING id`,
  );
  if (changed) await recordChange(ctx, kind, row, { name, from: row.name });
}

/** Archives a definition, or brings it back; one already so changes nothing. */
export async function archiveDefinition(
  ctx: OperationContext,
  kind: DefinitionKind,
  row: DefinitionRow,
  archived: boolean,
): Promise<void> {
  const changed = await one(
    ctx.tx,
    sql`UPDATE ${tables[kind]} SET archived_at = ${archived ? ctx.now : null}
         WHERE id = ${row.id} AND (archived_at IS NULL) = ${archived} RETURNING id`,
  );
  if (changed) await recordChange(ctx, kind, row, { name: row.name, archived });
}

/**
 * The current definitions of the Processes a Form or Policy of `projectId` may serve, not archived,
 * by name: the Project's own, or for one of the Organization (null), those of every Project that
 * has none of its own by that slug. What an archive must not leave without its Form or Policy.
 */
export async function currentDefinitions(
  ctx: OperationContext,
  kind: "form" | "policy",
  definition: { slug: string; project_id: string | null },
): Promise<{ name: string; definition: ProcessDefinition }[]> {
  const own = definition.project_id
    ? sql`p.project_id = ${definition.project_id}`
    : sql`NOT EXISTS (SELECT 1 FROM ${tables[kind]} d WHERE d.slug = ${definition.slug} AND d.project_id = p.project_id)`;
  const found = await rows<{ name: string; definition: unknown }>(
    ctx.tx,
    sql`SELECT p.name, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.archived_at IS NULL AND ${own} ORDER BY p.name, p.id`,
  );
  return found.map((p) => ({
    name: p.name,
    definition: ProcessDefinitionSchema.parse(p.definition),
  }));
}
