import { uuidv7 } from "@ofrecord/db/ids";
import { type Fact, jobFailure } from "@ofrecord/engine";
import type { ActorKind } from "@ofrecord/schemas";
import type { ApiVersion } from "@ofrecord/schemas/api-versions";
import * as contracts from "@ofrecord/schemas/contracts/imports";
import { type ImportSize, importTooLarge } from "@ofrecord/schemas/limits";
import { defaultsLeftOut } from "@ofrecord/schemas/value-checks";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { isServiceError, notPermitted, refused, ServiceError } from "../errors.ts";
import type { OutboundEvent } from "../events.ts";
import { defineJobKind } from "../jobs/define.ts";
import { createNotice } from "../notifications/index.ts";
import { asSystem } from "../permissions.ts";
import { afterRecordChange, afterRecordsChange } from "../records/index.ts";
import { type RecordWrite, setManyValues } from "../records/many-values.ts";
import {
  type AttributeDef,
  checkNamed,
  foreignRecordIssues,
  readRecordValues,
  setValues,
  withDefaults,
} from "../records/values.ts";
import { inSavepoint } from "../registry/context.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { valueCheckOptions, withChecksAt, withLenientContacts } from "../value-era.ts";
import {
  countsOf,
  draftOf,
  type JobRow,
  jobOut,
  limitPlans,
  loadJob,
  type Outcome,
  planInput,
  writable,
} from "./job.ts";
import { type PlannedRow, planRows } from "./plan.ts";

/**
 * Applying an import and undoing it (wave 7, OR-7; review S1): soft record data, written as
 * `create-record` and `update-record` write it, so each record's event goes at once and the open
 * cases of a changed record are evaluated again; an Undo is a compensating change of its own,
 * which archives what the import made and puts back what it changed, with events and evaluation
 * of its own. Each stamps its values with the instant read once its locks are held (review B5),
 * as `update-record` does, so an audit package read as of an instant reads them the same twice.
 */

type Counts = ReturnType<typeof countsOf>;
const sameCounts = (a: Counts, b: Counts) =>
  a.create === b.create && a.update === b.update && a.skip === b.skip;

/** "2 rows now create a record (1 before), and 0 update one (1 before)": what moved, in words. */
function countsMoved(before: Counts, now: Counts): string {
  const said = [
    ["create a record", now.create, before.create],
    ["update one", now.update, before.update],
    ["are skipped", now.skip, before.skip],
  ] as const;
  return said
    .filter(([, n, was]) => n !== was)
    .map(([what, n, was]) => `${n} ${n === 1 ? "row" : "rows"} now ${what} (${was} before)`)
    .join(", and ");
}

/**
 * Locks the records `ids` names in one order, as every writer of a Record locks it first:
 * `FOR NO KEY UPDATE`, as an `UPDATE` itself takes, so a comment, a case or a draft that only
 * names one of them waits for no import (records-lists R3-S3).
 */
async function lockRecords(ctx: OperationContext, ids: readonly string[]) {
  if (ids.length)
    await ctx.tx.execute(
      sql`SELECT id FROM records WHERE id = ANY(${uuidArray([...new Set(ids)])}) ORDER BY id FOR NO KEY UPDATE`,
    );
}

/** The values a row of the import writes, on channel import, at `now`. */
const importScope = (ctx: OperationContext, job: JobRow, now: Date) => ({
  ...scopeOf(ctx),
  now,
  channel: "import" as const,
  projectId: job.project_id,
});

/**
 * A row's values with each address it fills a part of laid over the address the record holds
 * (records-lists 6.6), so a column of City alone keeps the street.
 */
function overAddresses(
  attributes: readonly AttributeDef[],
  values: Readonly<Record<string, unknown>>,
  before: Readonly<Record<string, unknown>>,
) {
  const addresses = new Set(attributes.filter((a) => a.type === "location").map((a) => a.slug));
  return Object.fromEntries(
    Object.entries(values).map(([slug, value]) => [
      slug,
      addresses.has(slug) && before[slug] && typeof before[slug] === "object"
        ? { ...(before[slug] as object), ...(value as object) }
        : value,
    ]),
  );
}

/** The most new Records one statement inserts. */
const RECORDS_A_STATEMENT = 5_000;

/** Inserts the new Records, a few thousand a statement. */
async function insertRecords(
  ctx: OperationContext,
  job: JobRow,
  ids: readonly string[],
  now: Date,
) {
  for (let i = 0; i < ids.length; i += RECORDS_A_STATEMENT)
    await ctx.tx.execute(
      sql`INSERT INTO records (id, organization_id, project_id, object_id, created_at, updated_at, created_by_actor_id)
          SELECT id, ${ctx.session.organizationId}, ${job.project_id}, ${job.object_id}, ${now}, ${now}, ${ctx.actor.id}
            FROM unnest(${uuidArray(ids.slice(i, i + RECORDS_A_STATEMENT))}) AS id`,
    );
}

/**
 * The defaults the new Records leave out because the check refuses them (R3-N5), each once for the
 * import with how many Records it left it out of, so the result says it as `create-record` does.
 */
function defaultsLeftOutOf(attributes: readonly AttributeDef[], created: readonly PlannedRow[]) {
  const said = new Map<string, { attribute: string; why: string; records: number }>();
  for (const row of created)
    for (const left of defaultsLeftOut(attributes, row.values, valueCheckOptions())) {
      const was = said.get(left.attribute);
      said.set(left.attribute, { ...left, records: (was?.records ?? 0) + 1 });
    }
  return [...said.values()];
}

/**
 * Writes every planned row in a few statements whatever the count (records-lists R3-S1): the new
 * Records, one read of the matched Records' values, then every value through `setManyValues`, one
 * read of their Cases, and their events. Each new Record takes its attributes' defaults, as
 * create-record makes one (review R2-S3); a matched Record keeps its address's other parts.
 */
async function writeRows(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  plan: Awaited<ReturnType<typeof planRows>>,
  at: { now: Date; outcome: Outcome },
) {
  const idOf = new Map<PlannedRow, string>();
  for (const row of plan.rows)
    if (row.outcome === "create") idOf.set(row, uuidv7());
    else if (row.outcome === "update") idOf.set(row, row.record_id as string);
  const created = plan.rows.filter((r) => r.outcome === "create");
  await insertRecords(
    ctx,
    job,
    created.map((r) => idOf.get(r) as string),
    at.now,
  );
  // The plan lets one row alone update a Record (review B1); a second would lay its values over.
  const updated = new Map<string, Record<string, unknown>>();
  for (const row of plan.rows)
    if (row.outcome === "update") {
      const id = row.record_id as string;
      updated.set(id, { ...updated.get(id), ...row.values });
    }
  const ids = [...updated.keys()];
  const current = await readRecordValues(
    ctx.tx,
    ids.map((id) => ({ id, attributes })),
    null,
  );
  const writes: RecordWrite[] = [
    ...created.map((row) => ({
      record_id: idOf.get(row) as string,
      values: withDefaults(attributes, row.values, valueCheckOptions()),
      current: null,
    })),
    ...ids.map((id, i) => ({
      record_id: id,
      values: overAddresses(attributes, updated.get(id) ?? {}, current[i] ?? {}),
      current: current[i] ?? {},
    })),
  ];
  const written = await setManyValues(ctx.tx, importScope(ctx, job, at.now), attributes, writes);
  const changes: { recordId: string; previous: Record<string, Fact> }[] = [];
  const changedOf = new Map<string, string[]>();
  ids.forEach((id, i) => {
    const { changed, previous } = written[created.length + i] ?? { changed: [], previous: {} };
    if (!changed.length) return;
    const before = current[i] ?? {};
    at.outcome.before[id] = Object.fromEntries(changed.map((s) => [s, before[s] ?? null]));
    at.outcome.changed[id] = previous;
    changes.push({ recordId: id, previous });
    changedOf.set(id, changed);
  });
  await afterRecordsChange(ctx, changes);
  // Each row's event in the file's order, as the rows were once written one by one.
  const event = { projectId: job.project_id, at: at.now };
  ctx.emit(
    plan.rows.flatMap((row): OutboundEvent[] => {
      const id = idOf.get(row);
      if (!id) return [];
      if (row.outcome === "create")
        return [
          {
            ...event,
            type: "record.created" as const,
            subjectId: id,
            payload: { record_id: id, object_id: job.object_id },
          },
        ];
      const changed = changedOf.get(id);
      // A Record two rows reach has one event, at its first row.
      if (!changed) return [];
      changedOf.delete(id);
      return [
        {
          ...event,
          type: "record.updated" as const,
          subjectId: id,
          payload: { record_id: id, object_id: job.object_id, attributes: changed },
        },
      ];
    }),
  );
  at.outcome.defaults_left_out = defaultsLeftOutOf(attributes, created);
  return idOf;
}

/**
 * Why the plan cannot be applied as the person saw it, or null: a version moved since (B2), no row
 * that writes, or counts moved since the preview (S2), with the plan as it is now where it moved.
 */
async function checkedPlan(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  seen: { plan_version: number; expected: Counts },
) {
  // The plan the person saw, by its version: a mapping or review changed since is shown (B2).
  if (seen.plan_version !== job.plan_version)
    throw new ServiceError(
      "conflict",
      "The columns or the choices changed since this preview. Look over the plan and import again.",
      { current: await jobOut(ctx, job, attributes) },
    );
  const plan = await planRows(ctx, job.object_id, attributes, planInput(job));
  const counts = countsOf(plan.rows);
  if (counts.create + counts.update === 0)
    throw refused({
      code: "import-empty",
      message:
        "No row would create or update a record. Fix the rows the preview names, or choose other attributes for the columns.",
    });
  // What the person saw is what happens (review S2): a plan that moved since is shown, not applied.
  if (!sameCounts(counts, seen.expected))
    throw new ServiceError(
      "conflict",
      `The records changed since the preview: ${countsMoved(seen.expected, counts)}. Look over the plan and import again.`,
      { current: await jobOut(ctx, job, attributes) },
    );
  return { plan, counts };
}

/** The rows a plan creates and updates, and the columns mapped to an attribute. */
const sizeOf = (plan: Awaited<ReturnType<typeof planRows>>, job: JobRow): ImportSize => {
  const counts = countsOf(plan.rows);
  return {
    created: counts.create,
    updated: counts.update,
    columns: job.mapping.filter((m) => m).length,
  };
};

/** The cells a plan writes: each writing row by the columns mapped to an attribute. */
const cellsOf = (plan: Awaited<ReturnType<typeof planRows>>, job: JobRow) => {
  const { created, updated, columns } = sizeOf(plan, job);
  return (created + updated) * Math.max(1, columns);
};

/** The plan as Import was pressed, kept while it applies in the background (R3-S4). */
const pendingOutcome = (plan: Awaited<ReturnType<typeof planRows>>): Outcome => ({
  match: plan.match?.slug ?? null,
  match_by: plan.match_by,
  rows: plan.rows.map(({ row, outcome, record_id, problems, skip_reason, matched_by }) => ({
    row,
    outcome,
    record_id,
    problems,
    skip_reason,
    matched_by,
  })),
  before: {},
  changed: {},
});

/** Writes the plan's rows in the caller's transaction and marks the import applied, Undo open a day. */
async function applyPlan(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  plan: Awaited<ReturnType<typeof planRows>>,
) {
  await lockRecords(
    ctx,
    plan.rows.flatMap((r) => (r.outcome === "update" ? [r.record_id as string] : [])),
  );
  const now = ctx.clock.now();
  const outcome: Outcome = {
    match: plan.match?.slug ?? null,
    match_by: plan.match_by,
    rows: [],
    before: {},
    changed: {},
  };
  const idOf = await writeRows(ctx, job, attributes, plan, { now, outcome });
  outcome.rows = plan.rows.map((r) => ({
    row: r.row,
    outcome: r.outcome,
    record_id: idOf.get(r) ?? null,
    problems: r.problems,
    skip_reason: r.skip_reason,
    matched_by: r.matched_by,
  }));
  const until = new Date(now.getTime() + contracts.IMPORT_UNDO_MS);
  await ctx.tx.execute(
    sql`UPDATE import_jobs SET status = 'applied', outcome = ${jsonb(outcome)}, applied_at = ${now},
               applied_by_actor_id = ${ctx.actor.id}, undo_until = ${until}, applying_at = NULL,
               apply_error = NULL
         WHERE id = ${job.id}`,
  );
}

export const applyImport = implement(contracts.applyImport, {
  scope: "handler",
  async handler(ctx, input) {
    const { job, attributes } = await draftOf(ctx, input.import_id);
    // A draft is imported by the person who started it, as only they discard it (R3-N4), so the
    // job runs as the one its notice tells.
    if (job.created_by_actor_id !== ctx.actor.id)
      throw notPermitted("Only the person who started this import imports it.");
    limitPlans(ctx, job.id);
    const { plan } = await checkedPlan(ctx, job, attributes, input);
    // No import holds its transaction past about a minute (R3-S1): a larger one is split.
    const tooLarge = importTooLarge(sizeOf(plan, job));
    if (tooLarge) throw refused({ code: "import-too-large", message: tooLarge });
    // A large import is applied in the background, as one transaction as its importer, so no
    // request waits on it past a proxy's limit and no part of it is ever committed alone (R2-S4).
    // What is large is counted in cells written, rows by mapped columns (R3-S1).
    if (cellsOf(plan, job) > contracts.IMPORT_APPLY_AT_ONCE_CELLS) {
      // The plan as Import was pressed is kept, so the import answers it while it applies, and
      // no read of it plans the file again beside the apply (R3-S4).
      await ctx.tx.execute(
        sql`UPDATE import_jobs SET applying_at = ${ctx.now}, apply_error = NULL,
                   outcome = ${jsonb(pendingOutcome(plan))}
             WHERE id = ${job.id}`,
      );
      await applyInBackground.enqueue(ctx.tx, scopeOf(ctx), {
        import_id: job.id,
        actor_id: ctx.actor.id,
        plan_version: input.plan_version,
        expected: input.expected,
        // Planned in the job at the version Import was pressed at (R3-N7).
        ...(ctx.apiVersion ? { api_version: ctx.apiVersion } : {}),
      });
      return jobOut(ctx, await loadJob(ctx, job.id), attributes);
    }
    await applyPlan(ctx, job, attributes, plan);
    return jobOut(ctx, await loadJob(ctx, job.id), attributes);
  },
});

/** What the import's importer is told once a background apply ends, applied or not. */
async function toldImporter(
  ctx: OperationContext,
  job: { id: string; file_name: string; created_by_actor_id: string },
  said: { applied: boolean; sentence: string },
  attempt: string,
) {
  await createNotice(ctx.tx, scopeOf(ctx), {
    kind: "import_done",
    key: `import_done:${job.id}:${attempt}`,
    actorId: job.created_by_actor_id,
    projectId: null,
    caseId: null,
    assignmentId: null,
    detail: {
      import_id: job.id,
      file_name: job.file_name,
      applied: said.applied,
      said: `${job.file_name} ${said.sentence}`,
    },
  });
}

/** Sets a background apply aside with why, so its importer may look over the plan again. */
async function notApplied(ctx: OperationContext, importId: string, why: string) {
  await ctx.tx.execute(
    sql`UPDATE import_jobs SET applying_at = NULL, apply_error = ${why}, outcome = '{}'::jsonb
         WHERE id = ${importId} AND status = 'draft'`,
  );
}

/**
 * An import too large to apply while the person waits, applied in the background (records-lists
 * R2-S4), as part 1's list export builds a long list: as its importer, under their own permissions,
 * in one transaction, so it is applied whole or not at all, then its importer is told in their
 * Inbox. A plan that moved since Import was pressed, or a refusal (the importer may no longer
 * write), is not retried: the import goes back to its preview with why. A failure past its
 * attempts does the same.
 */
export const applyInBackground = defineJobKind({
  name: "apply-import",
  payload: z.object({
    import_id: z.string(),
    actor_id: z.string(),
    plan_version: z.int(),
    expected: z.object({ create: z.int(), update: z.int(), skip: z.int() }),
    /** The version Import was pressed at, which the job plans and checks values at (R3-N7). */
    api_version: z.string().optional(),
  }),
  key: (p) => `apply-import:${p.import_id}`,
  maxAttempts: 3,
  leaseSeconds: 600,
  timeoutSeconds: 1800,
  async perform(job, worker) {
    const { import_id, actor_id } = job.payload;
    const importer = await worker.transaction((ctx) =>
      one<{ id: string; display_name: string; kind: ActorKind }>(
        ctx.tx,
        sql`SELECT id, display_name, kind FROM actors WHERE id = ${actor_id}`,
      ),
    );
    if (!importer) return;
    let said: { applied: boolean; sentence: string } | null = null;
    try {
      said = await withChecksAt(job.payload.api_version as ApiVersion | undefined, () =>
        worker.actingAs(
          { id: importer.id, kind: importer.kind, displayName: importer.display_name },
          async (ctx) => {
            const { job: draft, attributes, done } = await draftForBackground(ctx, import_id);
            // Applied by an earlier attempt that ended before telling its importer: told now.
            if (done) return { applied: true, sentence: `is done: ${doneWords(done)}` };
            if (!draft) return null;
            const { plan, counts } = await checkedPlan(ctx, draft, attributes, job.payload);
            await applyPlan(ctx, draft, attributes, plan);
            return { applied: true, sentence: `is done: ${doneWords(counts)}` };
          },
        ),
      );
    } catch (error) {
      if (!isServiceError(error)) throw error;
      // Refused as the person would be: not retried, the import set back with the server's words.
      const why = error.message;
      await worker.transaction((ctx) => notApplied(ctx, import_id, why));
      said = { applied: false, sentence: `could not be applied: ${why}` };
    }
    if (!said) return;
    // Thousands of new rows are read with fresh statistics, so the search a person makes next
    // plans for them (R3-N1); a failure here leaves autovacuum to it and the import as it is.
    if (said.applied)
      await worker
        .transaction((ctx) => ctx.tx.execute(sql`SELECT analyze_record_values()`))
        .catch((error: unknown) => console.error("analyze after an import failed", error));
    const told = said;
    await worker.transaction(async (ctx) => {
      const row = await one<{ id: string; file_name: string; created_by_actor_id: string }>(
        ctx.tx,
        sql`SELECT id, file_name, created_by_actor_id FROM import_jobs WHERE id = ${import_id}`,
      );
      if (row) await toldImporter(ctx, row, told, String(job.id));
    });
  },
  /** Past its attempts, the import goes back to its preview, with why. */
  async onFailed(ctx, job) {
    await notApplied(
      ctx,
      job.payload.import_id,
      "OfRecord could not apply it. Look over the plan and import again.",
    );
  },
  /** Raised to its importer, who is told it could not be applied. */
  async failure(ctx, job) {
    const row = await one<{ file_name: string; created_by_actor_id: string }>(
      ctx.tx,
      sql`SELECT file_name, created_by_actor_id FROM import_jobs WHERE id = ${job.payload.import_id}`,
    );
    if (!row) return null;
    return {
      title: jobFailure.name("Import", row.file_name),
      what: `apply your import of ${row.file_name}`,
      ownerActorIds: [row.created_by_actor_id],
      projectId: null,
    };
  },
});

/** "300 created · 2 updated · 1 skipped", nothing said as 0. */
const doneWords = ({ create, update, skip }: Counts) =>
  [
    [create, "created"],
    [update, "updated"],
    [skip, "skipped"],
  ]
    .filter(([n]) => n)
    .map(([n, what]) => `${(n as number).toLocaleString("en-US")} ${what}`)
    .join(" · ");

/**
 * The draft a background apply applies, locked, with its Object's Attributes; `done`, its counts,
 * when an earlier attempt applied it (a retry after the commit); none when set back from applying.
 */
async function draftForBackground(ctx: OperationContext, importId: string) {
  const job = await loadJob(ctx, importId, sql`FOR UPDATE`);
  // Applied is read before the importer's permission (R3-N3): a retry after the commit tells them
  // it is done, though they may have lost write access since.
  if (job.status === "applied")
    return { job: null, attributes: [], done: countsOf((job.outcome as Outcome).rows) };
  const attributes = await writable(ctx, job.object_id, job.project_id);
  if (job.status !== "draft" || !job.applying_at) return { job: null, attributes, done: null };
  return { job, attributes, done: null };
}

/**
 * Which of the records an import created are still only the import's, read as the System (review
 * B1): no value of theirs changed or cleared since it was applied, no case is about them, and no
 * current value of any record or case names them, whoever can read those.
 */
async function untouchedCreated(ctx: OperationContext, job: JobRow, created: readonly string[]) {
  if (created.length === 0) return [];
  const found = await asSystem(ctx.tx, ctx.session, (tx) =>
    rows<{ id: string }>(
      tx,
      sql`SELECT r.id FROM records r WHERE r.id = ANY(${uuidArray([...created])}) AND r.archived_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM attribute_values v WHERE v.record_id = r.id
                              AND (v.active_from <> ${job.applied_at} OR v.active_until IS NOT NULL))
             AND NOT EXISTS (SELECT 1 FROM cases c WHERE c.record_id = r.id)
             AND NOT EXISTS (SELECT 1 FROM attribute_values v WHERE v.reference_record_id = r.id AND v.active_until IS NULL)`,
    ),
  );
  return found.map((r) => r.id);
}

/** Archives the records the import created that are still only its own; answers those archived. */
async function undoCreated(ctx: OperationContext, job: JobRow, created: string[], now: Date) {
  const ids = await untouchedCreated(ctx, job, created);
  if (ids.length) {
    await ctx.tx.execute(
      sql`UPDATE attribute_values SET active_until = ${now} WHERE record_id = ANY(${uuidArray(ids)}) AND active_until IS NULL`,
    );
    // The trigger on `archived_at` lets only this path archive, and only what an import created.
    await ctx.tx.execute(
      sql`UPDATE records SET archived_at = ${now} WHERE id = ANY(${uuidArray(ids)})`,
    );
    ctx.emit(
      ids.map((id) => ({
        type: "record.archived" as const,
        subjectId: id,
        projectId: job.project_id,
        payload: { record_id: id, object_id: job.object_id },
        at: now,
      })),
    );
  }
  return ids;
}

/**
 * The Attributes of a Record whose values are still the import's (review B3): nothing written
 * after it was applied, and none of its own rows closed since, so a value someone changed or
 * cleared is theirs and stays.
 */
async function stillImported(
  ctx: OperationContext,
  job: JobRow,
  recordId: string,
  attributeIds: readonly string[],
) {
  const touched = await asSystem(ctx.tx, ctx.session, (tx) =>
    rows<{ attribute_id: string }>(
      tx,
      sql`SELECT DISTINCT attribute_id FROM attribute_values
           WHERE record_id = ${recordId} AND attribute_id = ANY(${uuidArray([...attributeIds])})
             AND (active_from > ${job.applied_at}
                  OR (active_from = ${job.applied_at} AND channel = 'import' AND active_until IS NOT NULL))`,
    ),
  );
  const changed = new Set(touched.map((t) => t.attribute_id));
  return (attributeId: string) => !changed.has(attributeId);
}

type Kept = NonNullable<Outcome["kept"]>;

/**
 * Puts back one Record's values the import changed, each in a savepoint of its own (review S8): a
 * value someone changed since is kept, and so is one that can no longer be put back, such as an
 * old value another record now holds or one a requirement now refuses, named with why.
 */
async function undoRecord(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  at: { recordId: string; before: Record<string, unknown>; now: Date; kept: Kept },
) {
  const named = attributes.filter((a) => a.slug in at.before);
  const ours = await stillImported(
    ctx,
    job,
    at.recordId,
    named.map((a) => a.id),
  );
  const previous: Record<string, Fact> = {};
  const scope = importScope(ctx, job, at.now);
  for (const a of named) {
    if (!ours(a.id)) {
      at.kept.values += 1;
      continue;
    }
    try {
      // A value stored before email and phone were checked goes back as it was (review S1).
      const done = await withLenientContacts(() =>
        inSavepoint(ctx, (inner) =>
          setValues(inner.tx, scope, { record_id: at.recordId }, attributes, {
            [a.slug]: at.before[a.slug] ?? null,
          }),
        ),
      );
      Object.assign(previous, done.previous);
    } catch (error) {
      if (!isServiceError(error)) throw error;
      at.kept.values += 1;
      at.kept.problems.push({ record_id: at.recordId, attribute: a.name, message: error.message });
    }
  }
  const changed = Object.keys(previous);
  if (changed.length === 0) return;
  await afterRecordChange(ctx, at.recordId, previous);
  ctx.emit([
    {
      type: "record.updated",
      subjectId: at.recordId,
      projectId: job.project_id,
      payload: { record_id: at.recordId, object_id: job.object_id, attributes: changed },
      at: at.now,
    },
  ]);
}

/** The Attributes of each Record whose values are still the import's, as `stillImported`, in one read. */
async function stillImportedMany(
  ctx: OperationContext,
  job: JobRow,
  recordIds: readonly string[],
  attributeIds: readonly string[],
) {
  const touched = await asSystem(ctx.tx, ctx.session, (tx) =>
    rows<{ record_id: string; attribute_id: string }>(
      tx,
      sql`SELECT DISTINCT record_id, attribute_id FROM attribute_values
           WHERE record_id = ANY(${uuidArray([...recordIds])}) AND attribute_id = ANY(${uuidArray([...attributeIds])})
             AND (active_from > ${job.applied_at}
                  OR (active_from = ${job.applied_at} AND channel = 'import' AND active_until IS NOT NULL))`,
    ),
  );
  const changed = new Set(touched.map((t) => `${t.record_id}:${t.attribute_id}`));
  return (recordId: string, attributeId: string) => !changed.has(`${recordId}:${attributeId}`);
}

/**
 * Why one old value can no longer go back, judged before anything is written (review R2-S1): a
 * value its Attribute now refuses, one another Record now holds for a unique Attribute, or a
 * reference to a Record gone from sight; nothing when it can.
 */
async function cannotGoBack(
  ctx: OperationContext,
  attributes: AttributeDef[],
  recordId: string,
  a: AttributeDef,
  value: unknown,
): Promise<string | undefined> {
  const bySlug = new Map(attributes.map((x) => [x.slug, x]));
  try {
    withLenientContacts(() => checkNamed(bySlug, a.slug, value ?? null));
  } catch (error) {
    if (!isServiceError(error)) throw error;
    return error.message;
  }
  if (a.is_unique && value !== null && value !== undefined) {
    const held = await asSystem(ctx.tx, ctx.session, (tx) =>
      one<{ id: string }>(
        tx,
        sql`SELECT id FROM attribute_values WHERE attribute_id = ${a.id} AND active_until IS NULL
             AND record_id <> ${recordId} AND value = ${jsonb(value)} LIMIT 1`,
      ),
    );
    if (held) return `Another record has this ${a.name}.`;
  }
  if (a.type === "record_reference") {
    const [issue] = await foreignRecordIssues(ctx.tx, [a], { [a.slug]: value ?? null });
    if (issue) return issue.message;
  }
  return undefined;
}

/**
 * The values an Undo writes back (review R2-S1): each Record's values the import changed and that
 * are still its own, each judged first; one someone changed since is kept, and one that can no
 * longer go back is kept and named with why.
 */
async function undoWrites(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  at: { before: Record<string, Record<string, unknown>>; kept: Kept },
): Promise<RecordWrite[]> {
  const recordIds = Object.keys(at.before).sort();
  const ours = await stillImportedMany(
    ctx,
    job,
    recordIds,
    attributes.map((a) => a.id),
  );
  const current = await readRecordValues(
    ctx.tx,
    recordIds.map((id) => ({ id, attributes })),
    null,
  );
  const writes: RecordWrite[] = [];
  for (const [i, recordId] of recordIds.entries()) {
    const before = at.before[recordId] ?? {};
    const values: Record<string, unknown> = {};
    for (const a of attributes.filter((x) => x.slug in before)) {
      const why = ours(recordId, a.id)
        ? await cannotGoBack(ctx, attributes, recordId, a, before[a.slug])
        : null;
      if (why === undefined) values[a.slug] = before[a.slug] ?? null;
      else keep(at.kept, recordId, a, why);
    }
    if (Object.keys(values).length)
      writes.push({ record_id: recordId, values, current: current[i] ?? {} });
  }
  return writes;
}

/** A value an Undo leaves as it is, counted, and named with why where it could not go back. */
function keep(kept: Kept, recordId: string, a: AttributeDef, why: string | null) {
  kept.values += 1;
  if (why) kept.problems.push({ record_id: recordId, attribute: a.name, message: why });
}

/**
 * Puts back every Record's values the import changed in a few statements whatever the count
 * (review R2-S1, as the apply writes, R3-S1), so the values' trigger stamps each Record once. Should
 * a write still be refused (another writer between the judging and the write), each Record goes
 * back value by value instead.
 */
async function undoRecords(
  ctx: OperationContext,
  job: JobRow,
  attributes: AttributeDef[],
  at: { before: Record<string, Record<string, unknown>>; now: Date; kept: Kept },
) {
  const writes = await undoWrites(ctx, job, attributes, at);
  if (!writes.length) return;
  const scope = importScope(ctx, job, at.now);
  let written: Awaited<ReturnType<typeof setManyValues>>;
  try {
    // A value stored before email and phone were checked goes back as it was (review S1).
    written = await withLenientContacts(() =>
      inSavepoint(ctx, (inner) => setManyValues(inner.tx, scope, attributes, writes)),
    );
  } catch (error) {
    if (!isServiceError(error)) throw error;
    for (const w of writes)
      await undoRecord(ctx, job, attributes, {
        recordId: w.record_id,
        before: w.values as Record<string, unknown>,
        now: at.now,
        kept: at.kept,
      });
    return;
  }
  const changes = writes.flatMap((w, i) => {
    const { changed, previous } = written[i] ?? { changed: [], previous: {} };
    return changed.length ? [{ recordId: w.record_id, previous, changed }] : [];
  });
  await afterRecordsChange(ctx, changes);
  ctx.emit(
    changes.map((c) => ({
      type: "record.updated" as const,
      subjectId: c.recordId,
      projectId: job.project_id,
      payload: { record_id: c.recordId, object_id: job.object_id, attributes: c.changed },
      at: at.now,
    })),
  );
}

/** An Undo of more than this many records is confirmed first (interaction standard FB-4). */
const UNDO_CONFIRMS_OVER = 15;

/**
 * Refuses an Undo of more than 15 records the person did not confirm, saying what it would do, so a
 * caller that never showed the confirmation is told it (review S6).
 */
function refuseUnconfirmed(confirm: boolean | undefined, created: number, updated: number) {
  if (confirm || created + updated <= UNDO_CONFIRMS_OVER) return;
  const parts = [
    created && `archives the ${created === 1 ? "record" : `${created} records`} it created`,
    updated &&
      `puts back the values it changed on ${updated === 1 ? "1 record" : `${updated} records`}`,
  ].filter(Boolean);
  throw refused({
    code: "undo-unconfirmed",
    message: `Undoing this import ${parts.join(" and ")}. Confirm it to undo.`,
  });
}

export const undoImport = implement(contracts.undoImport, {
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
    const outcome = job.outcome as Outcome;
    const created = outcome.rows.flatMap((r) =>
      r.outcome === "create" && r.record_id ? [r.record_id] : [],
    );
    await lockRecords(ctx, [...created, ...Object.keys(outcome.before)]);
    const now = ctx.clock.now();
    if ((job.undo_until as Date).getTime() <= now.getTime())
      throw refused({
        code: "undo-closed",
        message:
          "The day to undo this import has passed. Change or archive its records one by one.",
      });
    refuseUnconfirmed(input.confirm, created.length, Object.keys(outcome.before).length);
    const archived = await undoCreated(ctx, job, created, now);
    const kept: Kept = { records: created.length - archived.length, values: 0, problems: [] };
    await undoRecords(ctx, job, attributes, { before: outcome.before, now, kept });
    await ctx.tx.execute(
      sql`UPDATE import_jobs SET status = 'undone', undone_at = ${now}, undone_by_actor_id = ${ctx.actor.id},
                 outcome = ${jsonb({ ...outcome, kept })}
           WHERE id = ${job.id}`,
    );
    return jobOut(ctx, await loadJob(ctx, job.id), attributes);
  },
});
