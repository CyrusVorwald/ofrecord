import type { Fact } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/imports";
import { importTooLarge } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound, refused, ServiceError } from "../errors.ts";
import { windowLimiter } from "../limiter.ts";
import { refuseArchived } from "../projects.ts";
import { type AttributeDef, attributesOfObject } from "../records/values.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { notImportable, type Override } from "./cells.ts";
import { partsOf } from "./columns.ts";
import {
  currencyPartners,
  distinctValues,
  namingOf,
  type OnMatch,
  type Plan,
  type PlannedRow,
  planRows,
} from "./plan.ts";
import { planWeight } from "./writes.ts";

/** How many rows a plan shows before the skipped ones, as Airtable's and Attio's previews do. */
const PREVIEW_ROWS = 20;
/**
 * The most skipped rows an answer lists, and the most left with a value empty; `counts.skip` and
 * `counts.left_empty` say how many there are (review N6, clarity review).
 */
const SHOWN_EACH = 200;

/** What became of each row once applied, and what an Undo needs to put it back. */
export interface Outcome {
  match: string | null;
  match_by?: Plan["match_by"];
  /** Each row as planned; one applied before rows said what they left empty has no `left_empty`. */
  rows: (Omit<PlannedRow, "cells" | "values" | "left_empty"> &
    Partial<Pick<PlannedRow, "left_empty">>)[];
  /** Each updated Record's values before, as stored, by Attribute key, for an Undo to put back. */
  before: Record<string, Record<string, unknown>>;
  /** Each updated Record's changed Attributes and their literals before, for its cases. */
  changed: Record<string, Record<string, Fact>>;
  kept?: z.infer<typeof contracts.ImportJob>["kept"];
  /** The defaults its new Records left out, each with why and of how many (R3-N5). */
  defaults_left_out?: { attribute: string; why: string; records: number }[];
}

export interface JobRow {
  id: string;
  project_id: string | null;
  object_id: string;
  file_name: string;
  status: "draft" | "applied" | "undone";
  row_count: number;
  columns: string[];
  rows: string[][];
  line_numbers: number[];
  mapping: (string | null)[];
  overrides: Record<string, Record<string, Override>>;
  on_match: OnMatch;
  plan_version: number;
  auto_mapping: (string | null)[];
  outcome: Outcome | Record<string, never>;
  created_at: Date;
  created_by_actor_id: string;
  applied_at: Date | null;
  applied_by_actor_id: string | null;
  undo_until: Date | null;
  undone_at: Date | null;
  undone_by_actor_id: string | null;
  discarded_at: Date | null;
  discarded_by_actor_id: string | null;
  applying_at: Date | null;
  apply_error: string | null;
  undoing_at: Date | null;
  undo_error: string | null;
}

/** An import the caller may read (its importer, or who may import and reads every record), locked if asked. */
export async function loadJob(ctx: OperationContext, id: string, lock = sql``) {
  const job = await one<JobRow>(
    ctx.tx,
    sql`SELECT id, project_id, object_id, file_name, status, row_count, columns, rows, line_numbers, mapping,
               overrides, on_match, plan_version, auto_mapping, outcome, created_at, created_by_actor_id,
               applied_at, applied_by_actor_id, undo_until, undone_at, undone_by_actor_id, discarded_at,
               discarded_by_actor_id, applying_at, apply_error, undoing_at, undo_error
          FROM import_jobs WHERE id = ${id} ${lock}`,
  );
  if (!job) throw notFound("That import was not found.");
  return job;
}

const live = (attributes: readonly AttributeDef[]) => attributes.filter((a) => !a.archived_at);

/** The plan's input as the job holds it. */
export const planInput = (job: JobRow) => ({
  header: job.columns,
  mapping: job.mapping,
  rows: job.rows,
  lines: job.line_numbers,
  overrides: job.overrides,
  onMatch: job.on_match,
});

/**
 * Each person's plans in a minute, of each import (review S3, part 4 review S4): a plan reads every
 * unique value of a file against the Organization's records, so no one plans without limit; 60 a
 * minute of one import is a person working, and remapping one file never spends another's.
 */
const planning = windowLimiter(60, 60_000);
/** And each person's plans of every import together, so many imports are no way round (R2-N6). */
const personPlanning = windowLimiter(300, 60_000);
export function limitPlans(ctx: OperationContext, importId = "new") {
  const key = `${ctx.actor.id}:${importId}`;
  if (planning.slowed(key, ctx.now) || personPlanning.slowed(ctx.actor.id, ctx.now))
    throw new ServiceError(
      "unavailable",
      "Imports are being planned faster than OfRecord reads them. Try again in a minute.",
    );
  planning.count(key, ctx.now);
  personPlanning.count(ctx.actor.id, ctx.now);
}

/** The Object's Attributes, once the caller may write its records in an open Project. */
export async function writable(ctx: OperationContext, objectId: string, projectId: string | null) {
  ctx.require("project.write", projectId);
  await refuseArchived(ctx.tx, projectId);
  return attributesOfObject(ctx.tx, objectId);
}

/** Refuses a change to an import already applied or undone, or set aside until restored. */
function requireDraft(job: JobRow) {
  if (job.applying_at)
    throw refused({
      code: "import-done",
      message: "This import is being applied. Its result is in your Inbox when it is done.",
    });
  if (job.discarded_at)
    throw refused({
      code: "import-done",
      message: "This import was discarded. Restore it to change it or import it.",
    });
  if (job.status !== "draft")
    throw refused({
      code: "import-done",
      message:
        job.status === "applied"
          ? "This import was applied. Start a new import to change its rows."
          : "This import was undone. Start a new import to import the file again.",
    });
}

/**
 * An import read first without its lock (R3-S2): an apply in the background holds that lock for
 * its whole length, so a change asked of the import meanwhile is answered at once with why, not
 * "OfRecord is busy" after the lock's wait. Then locked, for the change.
 */
export async function lockedImport(ctx: OperationContext, importId: string) {
  const seen = await loadJob(ctx, importId);
  const attributes = await writable(ctx, seen.object_id, seen.project_id);
  return { seen, attributes, lock: () => loadJob(ctx, importId, sql`FOR UPDATE`) };
}

/** A draft import, locked, and its Object's Attributes, once the caller may write its records. */
export async function draftOf(ctx: OperationContext, importId: string) {
  const { seen, attributes, lock } = await lockedImport(ctx, importId);
  requireDraft(seen);
  const job = await lock();
  requireDraft(job);
  return { job, attributes };
}

export const countsOf = (planned: readonly { outcome: PlannedRow["outcome"] }[]) => ({
  create: planned.filter((r) => r.outcome === "create").length,
  update: planned.filter((r) => r.outcome === "update").length,
  skip: planned.filter((r) => r.outcome === "skip").length,
});

/** Whether a row is imported with a value left empty; one applied before rows said so is not. */
const leavesEmpty = (r: { outcome: string; left_empty?: readonly unknown[] }) =>
  r.outcome !== "skip" && (r.left_empty?.length ?? 0) > 0;

/**
 * The first rows, then the skipped rows after them and those imported with a value left empty, at
 * most `SHOWN_EACH` of each, in the file's order.
 */
function shown<T extends { outcome: string; left_empty?: readonly unknown[] }>(
  planned: readonly T[],
) {
  let skipped = 0;
  let empty = 0;
  return planned.filter((r, i) => {
    if (i < PREVIEW_ROWS) return true;
    if (r.outcome === "skip" && skipped < SHOWN_EACH) {
      skipped += 1;
      return true;
    }
    if (leavesEmpty(r) && empty < SHOWN_EACH) {
      empty += 1;
      return true;
    }
    return false;
  });
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The records among `ids` the caller reads, so an answer names none they cannot (review B4). */
async function readableRecords(ctx: OperationContext, ids: readonly (string | null)[]) {
  const named = ids.filter((id): id is string => !!id);
  if (!named.length) return new Set<string>();
  const found = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM records WHERE id = ANY(${uuidArray(named)})`,
  );
  return new Set(found.map((r) => r.id));
}

/** Whether the import is applying in the background, with the plan it kept. */
const applyingWithPlan = (job: JobRow) => !!job.applying_at && "rows" in job.outcome;

/** The job's rows, its plan while a draft, else what it did, with its cells while it keeps them. */
async function plannedOf(
  ctx: OperationContext,
  job: JobRow,
  attributes: readonly AttributeDef[],
  naming: AttributeDef | null,
) {
  // An import applying in the background answers the plan kept as Import was pressed (R3-S4).
  if (job.status === "draft" && !applyingWithPlan(job)) {
    const plan = await planRows(ctx, job.object_id, attributes, planInput(job), naming);
    return {
      match: plan.match?.slug ?? null,
      match_by: plan.match_by,
      planned: plan.rows,
      duplicates: plan.duplicates,
      fresh: plan.rows,
    };
  }
  const outcome = job.outcome as Outcome;
  const at = new Map(job.line_numbers.map((line, i) => [line, i]));
  return {
    match: outcome.match,
    match_by: outcome.match_by ?? null,
    planned: outcome.rows.map((r) => ({
      ...r,
      skip_reason: r.skip_reason ?? (r.outcome === "skip" ? "problem" : null),
      matched_by: r.matched_by ?? null,
      cells: job.rows[at.get(r.row) ?? -1] ?? [],
    })),
    duplicates: null as Plan["duplicates"],
    /** Planned now, as a draft not applying is, with each row's values; else null. */
    fresh: null,
  };
}

/** The job as the contracts answer it: its plan and its review while a draft, else what it did. */
export async function jobOut(
  ctx: OperationContext,
  job: JobRow,
  attributes: readonly AttributeDef[],
): Promise<z.input<typeof contracts.ImportJob>> {
  // The naming Attribute read once for the plan and the answer (review S4).
  const naming = await namingOf(ctx.tx, job.object_id, attributes);
  const { match, match_by, planned, duplicates, fresh } = await plannedOf(
    ctx,
    job,
    attributes,
    naming,
  );
  const listed = shown(planned);
  const counts = { ...countsOf(planned), left_empty: planned.filter(leavesEmpty).length };
  const readable = await readableRecords(
    ctx,
    listed.map((r) => r.record_id),
  );
  const review =
    job.status === "draft" && !applyingWithPlan(job)
      ? await distinctValues(ctx.tx, attributes, planInput(job), contracts.IMPORT_REVIEW_VALUES)
      : { values: [], totals: [] };
  const partners = currencyPartners(attributes, job.mapping, job.columns);
  // What the header alone chose when the file was read, so a column still on it reads "Matched
  // by name", kept on the job so a later rule never changes an old draft's marks (review N4).
  const auto = job.auto_mapping;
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
      currency_of: partners.get(n) ?? null,
      auto_mapped: job.mapping[n] != null && job.mapping[n] === auto[n],
    })),
    attributes: live(attributes).map((a) => ({
      slug: a.slug,
      name: a.name,
      type: a.type as never,
      is_required: a.is_required,
      is_unique: a.is_unique,
      not_importable: notImportable(a),
      parts: partsOf(a),
    })),
    match_attribute: match,
    match_by,
    on_match: job.on_match,
    plan_version: job.plan_version,
    possible_duplicates: duplicates,
    counts,
    rows: listed.map((r) => ({
      row: r.row,
      outcome: r.outcome,
      record_id: r.record_id && readable.has(r.record_id) ? r.record_id : null,
      cells: r.cells,
      problems: r.problems,
      // An import applied before rows said what they left empty says nothing of it.
      left_empty: r.outcome === "skip" ? [] : (r.left_empty ?? []),
      skip_reason: r.skip_reason,
      matched_by: r.matched_by,
    })),
    values: review.values,
    value_totals: review.totals,
    created_at: job.created_at.toISOString(),
    created_by_actor_id: job.created_by_actor_id,
    applied_at: iso(job.applied_at),
    applied_by_actor_id: job.applied_by_actor_id,
    undo_until: iso(job.undo_until),
    undone_at: iso(job.undone_at),
    undone_by_actor_id: job.undone_by_actor_id,
    applying_at: iso(job.applying_at),
    apply_error: job.apply_error,
    undoing_at: iso(job.undoing_at),
    undo_error: job.undo_error,
    discarded_at: iso(job.discarded_at),
    discarded_by_actor_id: job.discarded_by_actor_id,
    kept: job.status === "undone" ? ((job.outcome as Outcome).kept ?? null) : null,
    // Said on every answer, so a caller knows before Import, as apply-import refuses it (R4-N2),
    // weighed by what applying would write; an import applying already passed it.
    too_large: fresh
      ? importTooLarge({
          ...(await planWeight(ctx.tx, [...attributes], fresh)),
          rows: counts.create + counts.update,
        })
      : null,
    defaults_left_out:
      job.status === "draft" ? [] : ((job.outcome as Outcome).defaults_left_out ?? []),
  };
}
