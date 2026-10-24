import { normalize } from "@ofrecord/engine";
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
import { textArray } from "../sql.ts";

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
    sql`UPDATE ${tables[kind]} SET archived_at = ${archived ? ctx.now : null},
           archived_by_actor_id = ${archived ? ctx.actor.id : null}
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
): Promise<CurrentDefinition[]> {
  const own = definition.project_id
    ? sql`p.project_id = ${definition.project_id}`
    : sql`NOT EXISTS (SELECT 1 FROM ${tables[kind]} d WHERE d.slug = ${definition.slug} AND d.project_id = p.project_id)`;
  const found = await rows<Omit<CurrentDefinition, "definition"> & { definition: unknown }>(
    ctx.tx,
    sql`SELECT p.id, p.project_id, p.name, p.slug, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.archived_at IS NULL AND ${own} ORDER BY p.name, p.id`,
  );
  return found.map((p) => ({ ...p, definition: ProcessDefinitionSchema.parse(p.definition) }));
}

/** An open process's current definition, with what names it (wave 7, AU-10: Used by links it). */
export interface CurrentDefinition {
  id: string;
  project_id: string;
  name: string;
  slug: string;
  definition: ProcessDefinition;
}

/**
 * Locks a Form's or Policy's row before its archive reads who uses it (review S1), so a process
 * save that names it either finishes first and is counted, or waits and then finds it archived.
 */
export const lockDefinitionRow = (ctx: OperationContext, kind: "form" | "policy", id: string) =>
  ctx.tx.execute(sql`SELECT 1 FROM ${tables[kind]} WHERE id = ${id} FOR UPDATE`);

/** The Forms and Policies a definition names, by slug: its intake, the forms it asks for or checks, and the policies it cites. */
function namedDefinitions(definition: ProcessDefinition) {
  const forms = new Set([definition.intake, ...(definition.forms ?? []).map((f) => f.form)]);
  const policies = new Set<string>();
  for (const r of normalize(definition).requirements.values()) {
    for (const f of r.requires?.forms ?? []) forms.add(f);
    for (const p of [...(r.cites ?? []), ...r.tables.flatMap((t) => t.cites ?? [])])
      policies.add(p);
  }
  return { forms: [...forms].filter(Boolean), policies: [...policies] };
}

/**
 * Takes a share lock on each Form and Policy row a process's definition names in the Project, its
 * own and the Organization's, before the definition is verified or brought back (review S1): an
 * archive of one of them waits until this transaction ends, or this one waits for the archive and
 * then reads it archived. Answers those the Project's slug finds that are archived, by kind and
 * name, its own before the Organization's of the same slug.
 */
export async function lockNamed(
  ctx: OperationContext,
  projectId: string,
  definition: ProcessDefinition,
): Promise<{ kind: "form" | "policy"; name: string }[]> {
  const named = namedDefinitions(definition);
  const archived: { kind: "form" | "policy"; name: string }[] = [];
  for (const kind of ["form", "policy"] as const) {
    const slugs = kind === "form" ? named.forms : named.policies;
    if (!slugs.length) continue;
    const found = await rows<{ slug: string; name: string; own: boolean; archived: boolean }>(
      ctx.tx,
      sql`SELECT slug, name, project_id IS NOT NULL AS own, archived_at IS NOT NULL AS archived FROM ${tables[kind]}
           WHERE slug = ANY(${textArray(slugs)}) AND (project_id IS NULL OR project_id = ${projectId})
           ORDER BY id FOR SHARE`,
    );
    // The Project's own takes its slug from the Organization's, as start-case finds it.
    for (const f of found)
      if (f.archived && (f.own || !found.some((o) => o.own && o.slug === f.slug)))
        archived.push({ kind, name: f.name });
  }
  return archived;
}
