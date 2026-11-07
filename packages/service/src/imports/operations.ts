import { uuidv7 } from "@ofrecord/db/ids";
import type { Issue } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/imports";
import { addressPartNames } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, invalidFields, isServiceError, notPermitted, refused } from "../errors.ts";
import { importChanged } from "../events.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { loadObject } from "../records/index.ts";
import { type AttributeDef, attributesOfObject, checkNamed } from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { jsonb } from "../sql.ts";
import { applyImport, undoImport } from "./apply.ts";
import { notImportable, type Override } from "./cells.ts";
import { autoMap, keyOf } from "./columns.ts";
import { readSheet, SheetProblem } from "./csv.ts";
import {
  countsOf,
  draftOf,
  type JobRow,
  jobOut,
  limitPlans,
  loadJob,
  lockedImport,
  writable,
} from "./job.ts";
import { namingOf } from "./plan.ts";

/**
 * What is wrong with a column filling `key`, an Attribute or a part of an address, given the
 * column that already fills it, if any.
 */
function mappingProblem(
  key: string,
  attributes: readonly AttributeDef[],
  other: number | undefined,
): string | null {
  if (key === contracts.RECORD_ID_KEY)
    return other === undefined ? null : `Column ${other + 1} already holds the Record ID.`;
  const { slug, part } = keyOf(key);
  const a = attributes.find((x) => x.slug === slug);
  if (!a) return `There is no attribute ${slug} on this object.`;
  if (a.archived_at) return `${a.name} is archived.`;
  if (a.type !== "location" && key !== slug) return `${a.name} has no parts to fill.`;
  const why = part ? null : notImportable(a);
  if (why) return why;
  const what = part ? `${addressPartNames[part]} of ${a.name}` : a.name;
  return other === undefined ? null : `Column ${other + 1} already fills ${what}.`;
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

const createImport = implement(contracts.createImport, {
  scope: "handler",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    const attributes = await writable(ctx, object.id, object.project_id);
    limitPlans(ctx);
    let sheet: ReturnType<typeof readSheet>;
    try {
      sheet = readSheet(input.text);
    } catch (error) {
      if (!(error instanceof SheetProblem)) throw error;
      throw invalid(error.message, [{ path: ["text"], message: error.message }]);
    }
    const id = uuidv7();
    const naming = (await namingOf(ctx.tx, object.id, attributes))?.slug ?? null;
    const mapped = autoMap(sheet.header, attributes, naming, {
      one: object.name,
      many: object.plural_name,
    });
    await ctx.tx.execute(
      sql`INSERT INTO import_jobs (id, organization_id, project_id, target, object_id, file_name, columns, rows, line_numbers, row_count, mapping, auto_mapping, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${object.project_id}, 'records', ${object.id}, ${input.file_name},
                  ${jsonb(sheet.header)}, ${jsonb(sheet.rows)}, ${jsonb(sheet.lines)}, ${sheet.rows.length}, ${jsonb(mapped)}, ${jsonb(mapped)}, ${ctx.now}, ${ctx.actor.id})`,
    );
    // The Object's list of imports reads again on this (review of web-5b2).
    ctx.emit([importChanged({ id, project_id: object.project_id }, "draft")]);
    return jobOut(ctx, await loadJob(ctx, id), attributes);
  },
});

/**
 * A draft is mapped and reviewed by the person who started it, as only they apply, discard or
 * restore it (owner, 31 October; final review C13): a colleague's choice would change what the
 * importer then imports under their own name.
 */
function requireImporter(ctx: OperationContext, job: { created_by_actor_id: string }) {
  if (job.created_by_actor_id !== ctx.actor.id)
    throw notPermitted("Only the person who started this import changes it.");
}

const mapImport = implement(contracts.mapImport, {
  scope: "handler",
  async handler(ctx, input) {
    const { job, attributes } = await draftOf(ctx, input.import_id);
    requireImporter(ctx, job);
    limitPlans(ctx, job.id);
    const issues = mappingIssues(input.mapping, job.columns.length, attributes);
    if (issues.length) throw invalidFields(issues);
    const onMatch = input.on_match ?? job.on_match;
    // Each change counts, so an apply proves which plan its importer saw (review B2).
    const version = job.plan_version + 1;
    await ctx.tx.execute(
      sql`UPDATE import_jobs SET mapping = ${jsonb(input.mapping)}, on_match = ${onMatch}, plan_version = ${version}
           WHERE id = ${job.id}`,
    );
    return jobOut(
      ctx,
      { ...job, mapping: input.mapping, on_match: onMatch, plan_version: version },
      attributes,
    );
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

/**
 * The choice a review makes for one value (Attio's Review values): `skip`, a value checked as
 * `create-record` checks one, or none, which clears it.
 */
function choiceOf(a: AttributeDef, value: unknown, skip: boolean | undefined): Override | null {
  if (skip) return { skip: true };
  if (value === undefined || value === null) return null;
  try {
    checkNamed(new Map([[a.slug, a]]), a.slug, value);
  } catch (error) {
    if (!isServiceError(error, "invalid")) throw error;
    throw invalid(error.message, [{ path: ["value"], message: error.message }]);
  }
  return { value };
}

const reviewImport = implement(contracts.reviewImport, {
  scope: "handler",
  async handler(ctx, input) {
    const { job, attributes } = await draftOf(ctx, input.import_id);
    requireImporter(ctx, job);
    limitPlans(ctx, job.id);
    const slug = job.mapping[input.column];
    const a = slug ? attributes.find((x) => x.slug === slug) : undefined;
    if (!a) {
      const message = "This column is not imported. Choose its attribute first.";
      throw invalid(message, [{ path: ["column"], message }]);
    }
    const choice = choiceOf(a, input.value, input.skip);
    const column = String(input.column);
    const raw = input.raw.trim();
    const kept = { ...(job.overrides[column] ?? {}) };
    if (choice) kept[raw] = choice;
    else delete kept[raw];
    const overrides = { ...job.overrides, [column]: kept };
    const version = job.plan_version + 1;
    await ctx.tx.execute(
      sql`UPDATE import_jobs SET overrides = ${jsonb(overrides)}, plan_version = ${version} WHERE id = ${job.id}`,
    );
    return jobOut(ctx, { ...job, overrides, plan_version: version }, attributes);
  },
});

/**
 * An object's imports, newest first (records-lists RL-6), as Attio's and Pipedrive's import history
 * list them; row security lists each to whoever may read it, as `get-import` reads it.
 */
const listImports = implement(contracts.listImports, {
  scope: "handler",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    const page = await pagedRowsBy<ImportListed>(
      ctx.tx,
      input,
      { name: contracts.listImports.name, direction: "desc", keys: [idKey(sql`j.id`)] },
      (
        p,
      ) => sql`SELECT j.id, j.project_id, j.file_name, j.status, j.row_count, j.outcome, j.created_at, j.created_by_actor_id,
                        j.applied_at, j.applied_by_actor_id, j.undo_until, j.undone_at, j.undone_by_actor_id,
                        j.applying_at, j.undoing_at
                   FROM import_jobs j WHERE j.object_id = ${object.id} AND j.discarded_at IS NULL
                    AND ${p.after} ${p.tail}`,
    );
    return {
      ...page,
      items: page.items.map(({ outcome, ...j }) => ({
        ...j,
        counts: j.status === "draft" || !outcome.rows ? null : countsOf(outcome.rows),
      })),
    };
  },
});

/** An import's row as listed; its instants are serialized as the contract answers them. */
type ImportListed = Omit<
  z.input<typeof contracts.listImports.output>["items"][number],
  "counts"
> & { outcome: { rows?: { outcome: "create" | "update" | "skip" }[] } };

/**
 * A draft set aside, or brought back (owner, 28 October): soft, as a comment's delete is, so the
 * list removes it at once with Undo, which is `restore-import`. A discarded draft may not be mapped,
 * reviewed or applied, and the worker deletes it a day after.
 */
async function setDiscarded(ctx: OperationContext, importId: string, discarded: boolean) {
  const { seen, attributes, lock } = await lockedImport(ctx, importId);
  refuseDiscard(ctx, seen);
  const job = await lock();
  refuseDiscard(ctx, job);
  if (!!job.discarded_at !== discarded) {
    await ctx.tx.execute(
      discarded
        ? sql`UPDATE import_jobs SET discarded_at = ${ctx.now}, discarded_by_actor_id = ${ctx.actor.id} WHERE id = ${job.id}`
        : sql`UPDATE import_jobs SET discarded_at = NULL, discarded_by_actor_id = NULL WHERE id = ${job.id}`,
    );
    // It leaves or joins the Object's list of imports, which reads again on this.
    ctx.emit([importChanged(job, "draft")]);
  }
  return jobOut(ctx, await loadJob(ctx, job.id), attributes);
}

/** Refuses a discard or restore by anyone but the importer, or of an import that is no draft. */
function refuseDiscard(ctx: OperationContext, job: JobRow) {
  // A draft is its importer's own, as Linear's drafts are (review R2-S2): no one else sets it
  // aside, so no importer finds theirs gone.
  if (job.created_by_actor_id !== ctx.actor.id)
    throw notPermitted("Only the person who started this import discards or restores it.");
  if (job.status !== "draft" || job.applying_at)
    throw refused({
      code: "import-done",
      message: job.applying_at
        ? "This import is being applied, so it is not discarded."
        : "Only a draft import is discarded or restored; this one was applied.",
    });
}

const discardImport = implement(contracts.discardImport, {
  scope: "handler",
  handler: (ctx, input) => setDiscarded(ctx, input.import_id, true),
});

const restoreImport = implement(contracts.restoreImport, {
  scope: "handler",
  handler: (ctx, input) => setDiscarded(ctx, input.import_id, false),
});

export const importOperations = [
  listImports,
  discardImport,
  restoreImport,
  createImport,
  mapImport,
  getImport,
  applyImport,
  undoImport,
  reviewImport,
];
