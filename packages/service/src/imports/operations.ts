import { uuidv7 } from "@ofrecord/db/ids";
import type { Fact } from "@ofrecord/engine";
import type { Issue } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/imports";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, invalidFields, notFound, refused } from "../errors.ts";
import { refuseArchived } from "../projects.ts";
import { loadObject } from "../records/index.ts";
import { type AttributeDef, attributesOfObject, readValues, setValues } from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { notImportable } from "./cells.ts";
import { readSheet, SheetProblem } from "./csv.ts";
import { type PlannedRow, planRows } from "./plan.ts";
import { settleImport } from "./settle.ts";

/** How many rows a plan shows before the skipped ones, as Airtable's and Attio's previews do. */
const PREVIEW_ROWS = 20;

/** What became of each row once applied, and what an Undo and the settling need to know. */
interface Outcome {
  match: string | null;
  rows: Omit<PlannedRow, "cells" | "values">[];
  /** Each updated Record's values before, as stored, by Attribute key, for an Undo to put back. */
  before: Record<string, Record<string, unknown>>;
  /** Each updated Record's changed Attributes and their literals before, for its cases. */
  changed: Record<string, Record<string, Fact>>;
  kept?: { records: number; values: number };
}

interface JobRow {
  id: string;
  project_id: string | null;
  object_id: string;
  file_name: string;
  status: "draft" | "applied" | "undone";
  row_count: number;
  columns: string[];
  rows: string[][];
  mapping: (string | null)[];
  outcome: Outcome | Record<string, never>;
  created_at: Date;
  created_by_actor_id: string;
  applied_at: Date | null;
  applied_by_actor_id: string | null;
  undo_until: Date | null;
  undone_at: Date | null;
  undone_by_actor_id: string | null;
}

async function loadJob(ctx: OperationContext, id: string, lock = sql``) {
  const job = await one<JobRow>(
    ctx.tx,
    sql`SELECT id, project_id, object_id, file_name, status, row_count, columns, rows, mapping, outcome,
               created_at, created_by_actor_id, applied_at, applied_by_actor_id, undo_until, undone_at, undone_by_actor_id
          FROM import_jobs WHERE id = ${id} ${lock}`,
  );
  if (!job) throw notFound("That import was not found.");
  return job;
}

const live = (attributes: readonly AttributeDef[]) => attributes.filter((a) => !a.archived_at);

/** A name as a column's header and an Attribute are compared: its letters and digits, lowercase. */
const folded = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Each column matched to the Attribute of its name or key, each Attribute to one column at most. */
function autoMap(header: readonly string[], attributes: readonly AttributeDef[]) {
  const taken = new Set<string>();
  return header.map((name) => {
    const a = live(attributes).find(
      (x) =>
        !taken.has(x.slug) &&
        notImportable(x.type) === null &&
        (folded(x.name) === folded(name) || folded(x.slug) === folded(name)),
    );
    if (!a) return null;
    taken.add(a.slug);
    return a.slug;
  });
}

/** What is wrong with a column filling `slug`, given the column that already fills it, if any. */
function mappingProblem(
  slug: string,
  attributes: readonly AttributeDef[],
  other: number | undefined,
): string | null {
  const a = attributes.find((x) => x.slug === slug);
  if (!a) return `There is no attribute ${slug} on this object.`;
  if (a.archived_at) return `${a.name} is archived.`;
  const why = notImportable(a.type);
  if (why) return why;
  return other === undefined ? null : `Column ${other + 1} already fills ${a.name}.`;
}

/** Every problem with a mapping, each at its column, as one reply. */
function mappingIssues(
  mapping: readonly (string | null)[],
  columns: number,
  attributes: readonly AttributeDef[],
): Issue[] {
  const issues: Issue[] = [];
  if (mapping.length !== columns)
    return [
      { path: ["mapping"], message: `The file has ${columns} columns; name one choice for each.` },
    ];
  const filled = new Map<string, number>();
  for (const [n, slug] of mapping.entries()) {
    if (slug === null) continue;
    const message = mappingProblem(slug, attributes, filled.get(slug));
    if (message) issues.push({ path: ["mapping", n], message });
    else filled.set(slug, n);
  }
  return issues;
}

const counts = (planned: readonly { outcome: PlannedRow["outcome"] }[]) => ({
  create: planned.filter((r) => r.outcome === "create").length,
  update: planned.filter((r) => r.outcome === "update").length,
  skip: planned.filter((r) => r.outcome === "skip").length,
});

/** The first rows, then every skipped row after them, in the file's order. */
const shown = <T extends { row: number; outcome: string }>(planned: readonly T[]) =>
  planned.filter((r) => r.row <= PREVIEW_ROWS + 1 || r.outcome === "skip");

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The job as the contracts answer it: its plan while a draft, else what it did. */
async function jobOut(
  ctx: OperationContext,
  job: JobRow,
  attributes: readonly AttributeDef[],
): Promise<z.input<typeof contracts.ImportJob>> {
  let match: string | null;
  let planned: Omit<PlannedRow, "values">[];
  if (job.status === "draft") {
    const plan = await planRows(ctx.tx, job.object_id, attributes, job.mapping, job.rows);
    match = plan.match?.slug ?? null;
    planned = plan.rows;
  } else {
    const outcome = job.outcome as Outcome;
    match = outcome.match;
    planned = outcome.rows.map((r) => ({ ...r, cells: job.rows[r.row - 2] ?? [] }));
  }
  const kept = job.status === "undone" ? ((job.outcome as Outcome).kept ?? null) : null;
  return {
    id: job.id,
    project_id: job.project_id,
    object_id: job.object_id,
    file_name: job.file_name,
    status: job.status,
    row_count: job.row_count,
    columns: job.columns.map((name, n) => ({
      name,
      samples: job.rows
        .map((r) => r[n] ?? "")
        .filter((c) => c !== "")
        .slice(0, 3),
      attribute: job.mapping[n] ?? null,
    })),
    attributes: live(attributes).map((a) => ({
      slug: a.slug,
      name: a.name,
      type: a.type as never,
      is_required: a.is_required,
      is_unique: a.is_unique,
      not_importable: notImportable(a.type),
    })),
    match_attribute: match,
    counts: counts(planned),
    rows: shown(planned).map(({ row, outcome, record_id, cells, problems }) => ({
      row,
      outcome,
      record_id,
      cells,
      problems,
    })),
    created_at: job.created_at.toISOString(),
    created_by_actor_id: job.created_by_actor_id,
    applied_at: iso(job.applied_at),
    applied_by_actor_id: job.applied_by_actor_id,
    undo_until: iso(job.undo_until),
    undone_at: iso(job.undone_at),
    undone_by_actor_id: job.undone_by_actor_id,
    kept,
  };
}

/** The Object's Attributes, once the caller may write its records in an open Project. */
async function writable(ctx: OperationContext, objectId: string, projectId: string | null) {
  ctx.require("project.write", projectId);
  await refuseArchived(ctx.tx, projectId);
  return attributesOfObject(ctx.tx, objectId);
}

const createImport = implement(contracts.createImport, {
  scope: "handler",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    const attributes = await writable(ctx, object.id, object.project_id);
    let sheet: ReturnType<typeof readSheet>;
    try {
      sheet = readSheet(input.text);
    } catch (error) {
      if (!(error instanceof SheetProblem)) throw error;
      throw invalid(error.message, [{ path: ["text"], message: error.message }]);
    }
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO import_jobs (id, organization_id, project_id, target, object_id, file_name, columns, rows, row_count, mapping, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${object.project_id}, 'records', ${object.id}, ${input.file_name},
                  ${jsonb(sheet.header)}, ${jsonb(sheet.rows)}, ${sheet.rows.length}, ${jsonb(autoMap(sheet.header, attributes))}, ${ctx.now}, ${ctx.actor.id})`,
    );
    return jobOut(ctx, await loadJob(ctx, id), attributes);
  },
});

/** Refuses a change to an import already applied or undone: its rows are what they did. */
function requireDraft(job: JobRow) {
  if (job.status !== "draft")
    throw refused({
      code: "import-done",
      message:
        job.status === "applied"
          ? "This import was applied. Start a new import to change its rows."
          : "This import was undone. Start a new import to import the file again.",
    });
}

/** A draft import, locked, and its Object's Attributes, once the caller may write its records. */
async function draftOf(ctx: OperationContext, importId: string) {
  const job = await loadJob(ctx, importId, sql`FOR UPDATE`);
  const attributes = await writable(ctx, job.object_id, job.project_id);
  requireDraft(job);
  return { job, attributes };
}

const mapImport = implement(contracts.mapImport, {
  scope: "handler",
  async handler(ctx, input) {
    const { job, attributes } = await draftOf(ctx, input.import_id);
    const issues = mappingIssues(input.mapping, job.columns.length, attributes);
    if (issues.length) throw invalidFields(issues);
    await ctx.tx.execute(
      sql`UPDATE import_jobs SET mapping = ${jsonb(input.mapping)} WHERE id = ${job.id}`,
    );
    return jobOut(ctx, { ...job, mapping: input.mapping }, attributes);
  },
});

const getImport = implement(contracts.getImport, {
  scope: "handler",
  async handler(ctx, input) {
    const job = await loadJob(ctx, input.import_id);
    ctx.require("project.read", job.project_id);
    return jobOut(ctx, job, await attributesOfObject(ctx.tx, job.object_id));
  },
});

/** Writes one planned row: a new Record with its values, or the matched Record's changed values. */
async function applyRow(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  row: PlannedRow,
  outcome: Outcome,
) {
  const scope = { ...scopeOf(ctx), channel: "import", projectId: job.project_id };
  if (row.outcome === "create") {
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO records (id, organization_id, project_id, object_id, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${job.project_id}, ${job.object_id}, ${ctx.now}, ${ctx.actor.id})`,
    );
    await setValues(ctx.tx, scope, { record_id: id }, attributes, row.values);
    return id;
  }
  const recordId = row.record_id as string;
  const before = await readValues(ctx.tx, { record_id: recordId }, attributes, null);
  const { changed, previous } = await setValues(
    ctx.tx,
    scope,
    { record_id: recordId },
    attributes,
    row.values,
  );
  if (changed.length) {
    outcome.before[recordId] = Object.fromEntries(changed.map((s) => [s, before[s] ?? null]));
    outcome.changed[recordId] = previous;
  }
  return recordId;
}

const applyImport = implement(contracts.applyImport, {
  scope: "handler",
  async handler(ctx, input) {
    const { job, attributes } = await draftOf(ctx, input.import_id);
    const plan = await planRows(ctx.tx, job.object_id, attributes, job.mapping, job.rows);
    if (!plan.rows.some((r) => r.outcome !== "skip"))
      throw refused({
        code: "import-empty",
        message:
          "No row would create or update a record. Fix the rows the preview names, or choose other attributes for the columns.",
      });
    // The records it updates, locked in one order, as every writer of a Record locks it first.
    const updated = plan.rows.flatMap((r) =>
      r.outcome === "update" ? [r.record_id as string] : [],
    );
    if (updated.length)
      await ctx.tx.execute(
        sql`SELECT id FROM records WHERE id = ANY(${uuidArray(updated)}) ORDER BY id FOR UPDATE`,
      );
    const outcome: Outcome = { match: plan.match?.slug ?? null, rows: [], before: {}, changed: {} };
    for (const row of plan.rows) {
      const record_id =
        row.outcome === "skip" ? null : await applyRow(ctx, job, attributes, row, outcome);
      outcome.rows.push({ row: row.row, outcome: row.outcome, record_id, problems: row.problems });
    }
    const until = new Date(ctx.now.getTime() + contracts.IMPORT_UNDO_MS);
    await ctx.tx.execute(
      sql`UPDATE import_jobs SET status = 'applied', outcome = ${jsonb(outcome)}, applied_at = ${ctx.now},
                 applied_by_actor_id = ${ctx.actor.id}, undo_until = ${until}
           WHERE id = ${job.id}`,
    );
    // Its records reach the change feed, webhooks, and their cases only once no Undo can come.
    await settleImport.enqueue(ctx.tx, scopeOf(ctx), { import_id: job.id }, { runAt: until });
    return jobOut(ctx, await loadJob(ctx, job.id), attributes);
  },
});

/**
 * Whether an Attribute's current values on a Record are still the ones the import wrote: each
 * row set at the instant it was applied, on channel import, by whoever applied it.
 */
async function stillImported(
  ctx: OperationContext,
  job: JobRow,
  recordId: string,
  attributeIds: readonly string[],
) {
  const found = await rows<{ attribute_id: string; ours: boolean }>(
    ctx.tx,
    sql`SELECT attribute_id, bool_and(active_from = ${job.applied_at} AND channel = 'import'
                                       AND created_by_actor_id = ${job.applied_by_actor_id}) AS ours
          FROM attribute_values WHERE record_id = ${recordId} AND attribute_id = ANY(${uuidArray([...attributeIds])})
           AND active_until IS NULL GROUP BY attribute_id`,
  );
  return (attributeId: string) => found.find((f) => f.attribute_id === attributeId)?.ours ?? true;
}

/**
 * Archives each Record the import created that nothing touched since: none of its values changed
 * after the import, and no case is about it or names it. Answers how many it kept.
 */
async function undoCreated(ctx: OperationContext, job: JobRow, created: readonly string[]) {
  if (created.length === 0) return 0;
  const untouched = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT r.id FROM records r WHERE r.id = ANY(${uuidArray([...created])}) AND r.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM attribute_values v WHERE v.record_id = r.id
                            AND (v.active_from <> ${job.applied_at} OR v.active_until IS NOT NULL))
           AND NOT EXISTS (SELECT 1 FROM cases c WHERE c.record_id = r.id)
           AND NOT EXISTS (SELECT 1 FROM attribute_values v WHERE v.reference_record_id = r.id AND v.active_until IS NULL)
         ORDER BY r.id FOR UPDATE OF r`,
  );
  const ids = untouched.map((r) => r.id);
  if (ids.length) {
    await ctx.tx.execute(
      sql`UPDATE attribute_values SET active_until = ${ctx.now} WHERE record_id = ANY(${uuidArray(ids)}) AND active_until IS NULL`,
    );
    await ctx.tx.execute(
      sql`UPDATE records SET archived_at = ${ctx.now} WHERE id = ANY(${uuidArray(ids)})`,
    );
  }
  return created.length - ids.length;
}

/** Puts back each value the import changed that no one changed since; answers how many it kept. */
async function undoUpdated(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  before: Outcome["before"],
) {
  let kept = 0;
  const ids = Object.keys(before).sort();
  if (ids.length)
    await ctx.tx.execute(
      sql`SELECT id FROM records WHERE id = ANY(${uuidArray(ids)}) ORDER BY id FOR UPDATE`,
    );
  const scope = { ...scopeOf(ctx), channel: "import", projectId: job.project_id };
  for (const recordId of ids) {
    const values = before[recordId] ?? {};
    const named = attributes.filter((a) => a.slug in values);
    const ours = await stillImported(
      ctx,
      job,
      recordId,
      named.map((a) => a.id),
    );
    const back = Object.fromEntries(
      named.filter((a) => ours(a.id)).map((a) => [a.slug, values[a.slug] ?? null]),
    );
    kept += named.length - Object.keys(back).length;
    if (Object.keys(back).length)
      await setValues(ctx.tx, scope, { record_id: recordId }, attributes, back);
  }
  return kept;
}

const undoImport = implement(contracts.undoImport, {
  scope: "handler",
  async handler(ctx, input) {
    const job = await loadJob(ctx, input.import_id, sql`FOR UPDATE`);
    const attributes = await writable(ctx, job.object_id, job.project_id);
    if (job.status !== "applied")
      throw refused({
        code: "import-done",
        message:
          job.status === "undone"
            ? "This import was already undone."
            : "This import was not applied, so there is nothing to undo.",
      });
    if ((job.undo_until as Date).getTime() <= ctx.now.getTime())
      throw refused({
        code: "undo-closed",
        message:
          "The 10 minutes to undo this import have passed, and its records were shared with the rest of the organization's systems. Change or archive them one by one.",
      });
    const outcome = job.outcome as Outcome;
    const created = outcome.rows.flatMap((r) =>
      r.outcome === "create" && r.record_id ? [r.record_id] : [],
    );
    const kept = {
      records: await undoCreated(ctx, job, created),
      values: await undoUpdated(ctx, job, attributes, outcome.before),
    };
    await ctx.tx.execute(
      sql`UPDATE import_jobs SET status = 'undone', undone_at = ${ctx.now}, undone_by_actor_id = ${ctx.actor.id},
                 outcome = ${jsonb({ ...outcome, kept })}
           WHERE id = ${job.id}`,
    );
    return jobOut(ctx, await loadJob(ctx, job.id), attributes);
  },
});

export const importOperations = [createImport, mapImport, getImport, applyImport, undoImport];
