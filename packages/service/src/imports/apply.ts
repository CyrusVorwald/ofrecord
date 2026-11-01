import { uuidv7 } from "@ofrecord/db/ids";
import { canonical, count, type Fact, groupDigits, jobFailure, joinNames } from "@ofrecord/engine";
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
import { createNotice, noticeKey } from "../notifications/index.ts";
import { asSystem } from "../permissions.ts";
import { afterRecordChange, afterRecordsChange } from "../records/index.ts";
import { namedIds, type RecordWrite, setManyValues } from "../records/many-values.ts";
import {
  type AttributeDef,
  checkNamed,
  lockedUniqueness,
  notARecord,
  readRecordValues,
  referable,
  setValues,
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
import { plannedWrites, planWeight } from "./writes.ts";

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

/** "2 rows now create a record (1 before) and 0 rows now update one (1 before)": what moved, in words. */
export function countsMoved(before: Counts, now: Counts): string {
  const said = [
    ["create a record", now.create, before.create],
    ["update one", now.update, before.update],
    ["are skipped", now.skip, before.skip],
  ] as const;
  return joinNames(
    said
      .filter(([, n, was]) => n !== was)
      .map(
        ([what, n, was]) => `${count(n, "row")} now ${what} (${groupDigits(String(was))} before)`,
      ),
  );
}

/**
 * The import's locks, in the order every writer of values takes them. First the uniqueness of the
 * Attributes it may write (`lockedUniqueness`, `FOR KEY SHARE`), so an `update-attribute`
 * meanwhile waits for it and never deadlocks against it (eow-b review R2-S1); then the Records
 * `ids` names, in one order, `FOR NO KEY UPDATE`, as an `UPDATE` itself takes, so a comment, a
 * case or a draft that only names one of them waits for no import (records-lists R3-S3), each read
 * again under its lock, so one archived meanwhile refuses the apply.
 */
async function lockForWrite(
  ctx: OperationContext,
  attributes: readonly AttributeDef[],
  ids: readonly string[],
) {
  await lockedUniqueness(
    ctx.tx,
    attributes.map((a) => a.id),
  );
  if (!ids.length) return;
  const held = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM records WHERE id = ANY(${uuidArray([...new Set(ids)])}) AND archived_at IS NULL
         ORDER BY id FOR NO KEY UPDATE`,
  );
  // The plan read the Records it updates unlocked: one another import's Undo archived since is
  // gone, so the apply is refused as a plan that moved, never writing to it (eow-c review 4).
  if (held.length < new Set(ids).size)
    throw new ServiceError(
      "conflict",
      "A record this import updates was archived since the preview. Look over the plan and import again.",
    );
}

/**
 * An Undo's locks, in the order every writer of values takes them (eow-c C1; review M2): first the
 * uniqueness of the Attributes it may write, then every Record it touches in one statement, in id
 * order as a bulk edit and an import's apply lock theirs, so none of them deadlocks against it.
 * All `FOR UPDATE`: the one row lock that conflicts with the `FOR KEY SHARE` a reference, a case's
 * start or a comment takes on a Record it names, so none of them commits against a Record this
 * Undo archives, and one that committed first keeps it. A Record it only puts values back on is
 * held as firmly, for the moments the Undo runs.
 */
async function lockForUndo(
  ctx: OperationContext,
  attributes: readonly AttributeDef[],
  created: readonly string[],
  updated: readonly string[],
) {
  await lockedUniqueness(
    ctx.tx,
    attributes.map((a) => a.id),
  );
  const ids = [...new Set([...created, ...updated])];
  if (ids.length)
    await ctx.tx.execute(
      sql`SELECT id FROM records WHERE id = ANY(${uuidArray(ids)}) ORDER BY id FOR UPDATE`,
    );
}

/** The values a row of the import writes, on channel import, at `now`. */
const importScope = (ctx: OperationContext, job: JobRow, now: Date) => ({
  ...scopeOf(ctx),
  now,
  channel: "import" as const,
  projectId: job.project_id,
});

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
      // Each names the import that made it, the one its Undo may archive (eow-c C10).
      sql`INSERT INTO records (id, organization_id, project_id, object_id, import_id, created_at, updated_at, created_by_actor_id)
          SELECT id, ${ctx.session.organizationId}, ${job.project_id}, ${job.object_id}, ${job.id}, ${now}, ${now}, ${ctx.actor.id}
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
  const { created, ids, current, writes } = await plannedWrites(
    ctx.tx,
    attributes,
    plan.rows,
    (row) => idOf.get(row) as string,
  );
  await insertRecords(
    ctx,
    job,
    created.map((r) => idOf.get(r) as string),
    at.now,
  );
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

/** What a plan writes against the ceiling: the values it adds and replaces, and its rows. */
const sizeOf = async (
  ctx: OperationContext,
  attributes: AttributeDef[],
  plan: Awaited<ReturnType<typeof planRows>>,
): Promise<ImportSize> => {
  const counts = countsOf(plan.rows);
  return {
    ...(await planWeight(ctx.tx, attributes, plan.rows)),
    rows: counts.create + counts.update,
  };
};

/** The cells a plan writes: each writing row by the columns mapped to an attribute. */
const cellsOf = (plan: Awaited<ReturnType<typeof planRows>>, job: JobRow) => {
  const counts = countsOf(plan.rows);
  return (counts.create + counts.update) * Math.max(1, job.mapping.filter((m) => m).length);
};

/** The plan as Import was pressed, kept while it applies in the background (R3-S4). */
const pendingOutcome = (plan: Awaited<ReturnType<typeof planRows>>): Outcome => ({
  match: plan.match?.slug ?? null,
  match_by: plan.match_by,
  rows: plan.rows.map(
    ({ row, outcome, record_id, problems, left_empty, skip_reason, matched_by }) => ({
      row,
      outcome,
      record_id,
      problems,
      left_empty,
      skip_reason,
      matched_by,
    }),
  ),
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
  await lockForWrite(
    ctx,
    attributes,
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
    left_empty: r.left_empty,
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

/**
 * Who pressed Import or Undo for a job that runs it in the background, when, so each press is a
 * job of its own (eow-c review), and the API version it was pressed at, which the job plans and
 * checks values at (R3-N7).
 */
const pressedBy = (ctx: OperationContext) => ({
  actor_id: ctx.actor.id,
  at: ctx.now.toISOString(),
  ...(ctx.apiVersion ? { api_version: ctx.apiVersion } : {}),
});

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
    const tooLarge = importTooLarge(await sizeOf(ctx, attributes, plan));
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
        plan_version: input.plan_version,
        expected: input.expected,
        ...pressedBy(ctx),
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
    key: noticeKey.importDone(job.id, attempt),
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
    /** When Import was pressed: each press its own job, so one pressed again after a refusal runs. */
    at: z.string(),
  }),
  key: (p) => `apply-import:${p.import_id}:${p.at}`,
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
            // Its ceiling read again (eow-c C18): what the plan writes now, as Import was refused.
            const tooLarge = importTooLarge(await sizeOf(ctx, attributes, plan));
            if (tooLarge) throw refused({ code: "import-too-large", message: tooLarge });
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
    .map(([n, what]) => `${groupDigits(String(n))} ${what}`)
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
 * B1): no value of theirs changed or cleared since it was applied, no case is about them, no
 * current value of any record or case names them, and no one commented on them (eow-c C15),
 * whoever can read those. Read once they are locked `FOR UPDATE` (`lockForUndo`), so a reference,
 * a case or a comment that took its lock first has committed and is seen here.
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
             AND NOT EXISTS (SELECT 1 FROM attribute_values v WHERE v.reference_record_id = r.id AND v.active_until IS NULL)
             AND NOT EXISTS (SELECT 1 FROM comments m WHERE m.record_id = r.id AND m.deleted_at IS NULL)`,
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
    // The trigger on `archived_at` lets only this path archive, and only what this import created
    // (its `import_id`); `set_updated_at` stamps its last change with this instant, the values'
    // clock (eow-c C28).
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

/** One old value an Undo would write back: the Record, its Attribute, and the value. */
interface Back {
  recordId: string;
  a: AttributeDef;
  value: unknown;
}

/**
 * Why each old value can no longer go back, judged before anything is written (review R2-S1) and
 * all at once (eow-c C10; owner, 30 October: an Undo is set-based): a value its Attribute now
 * refuses, judged in memory; one another Record now holds for a unique Attribute, in one read of
 * every such value as the System, as the index sees them; a reference to a Record gone from sight
 * or archived, in one locked read of every Record named (`referable`). Answers why, by position.
 */
async function cannotGoBack(
  ctx: OperationContext,
  attributes: AttributeDef[],
  backs: readonly Back[],
): Promise<(string | undefined)[]> {
  const bySlug = new Map(attributes.map((x) => [x.slug, x]));
  const why: (string | undefined)[] = backs.map(({ a, value }) => {
    try {
      withLenientContacts(() => checkNamed(bySlug, a.slug, value ?? null));
      return undefined;
    } catch (error) {
      if (!isServiceError(error)) throw error;
      return error.message;
    }
  });
  const unique = backs.flatMap((b, i) =>
    why[i] === undefined && b.a.is_unique && b.value !== null && b.value !== undefined
      ? [{ attribute_id: b.a.id, value: b.value }]
      : [],
  );
  const held = unique.length
    ? await asSystem(ctx.tx, ctx.session, (tx) =>
        rows<{ attribute_id: string; value: unknown; record_id: string }>(
          tx,
          sql`SELECT v.attribute_id, v.value, v.record_id FROM attribute_values v
                JOIN jsonb_to_recordset(${jsonb(unique)}) AS u(attribute_id uuid, value jsonb)
                  ON v.attribute_id = u.attribute_id AND v.value = u.value
               WHERE v.active_until IS NULL`,
        ),
      )
    : [];
  const holders = new Map<string, Set<string>>();
  for (const h of held) {
    const key = `${h.attribute_id}:${canonical(h.value as never)}`;
    holders.set(key, (holders.get(key) ?? new Set()).add(h.record_id));
  }
  const ids = backs.flatMap((b, i) =>
    why[i] === undefined && b.a.type === "record_reference" ? namedIds(b.value) : [],
  );
  const seen = new Map(
    (ids.length ? await referable(ctx.tx, ids) : []).map((r) => [r.id, r.object_id]),
  );
  return backs.map((b, i) => {
    if (why[i] !== undefined) return why[i];
    const others = holders.get(`${b.a.id}:${canonical(b.value as never)}`);
    if (b.a.is_unique && others && [...others].some((id) => id !== b.recordId))
      return `Another record has this ${b.a.name}.`;
    if (
      b.a.type === "record_reference" &&
      namedIds(b.value).some((id) => seen.get(id) !== b.a.config.object_id)
    )
      return notARecord(b.a);
    return undefined;
  });
}

/**
 * The values an Undo writes back (review R2-S1): each Record's values the import changed and that
 * are still its own, all judged first in a few statements (eow-c C10); one someone changed since
 * is kept, and one that can no longer go back is kept and named with why.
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
  const backs: Back[] = [];
  for (const recordId of recordIds) {
    const before = at.before[recordId] ?? {};
    for (const a of attributes.filter((x) => x.slug in before)) {
      if (ours(recordId, a.id)) backs.push({ recordId, a, value: before[a.slug] ?? null });
      else keep(at.kept, recordId, a, null);
    }
  }
  const why = await cannotGoBack(ctx, attributes, backs);
  const values = new Map<string, Record<string, unknown>>();
  for (const [i, b] of backs.entries()) {
    const problem = why[i];
    if (problem !== undefined) keep(at.kept, b.recordId, b.a, problem);
    else values.set(b.recordId, { ...values.get(b.recordId), [b.a.slug]: b.value });
  }
  return recordIds.flatMap((recordId, i) => {
    const held = values.get(recordId);
    return held ? [{ record_id: recordId, values: held, current: current[i] ?? {} }] : [];
  });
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
    ...(created
      ? [`archives the ${created === 1 ? "record" : count(created, "record")} it created`]
      : []),
    ...(updated ? [`puts back the values it changed on ${count(updated, "record")}`] : []),
  ];
  throw refused({
    code: "undo-unconfirmed",
    message: `Undoing this import ${joinNames(parts)}. Confirm it to undo.`,
  });
}

/**
 * Who may undo an import (owner, 31 October): its importer, or whoever administers where it lives,
 * the Project (`project.manage`) or, for an Organization's Object, the Organization (`org.manage`),
 * since a teammate may need to repair a bad import while its importer is away, as GitHub and Linear
 * let an administrator revert another's bulk change.
 */
function requireUndoer(ctx: OperationContext, job: JobRow) {
  if (job.created_by_actor_id === ctx.actor.id) return;
  const admin = job.project_id
    ? ctx.permissions.project(job.project_id).has("project.manage")
    : ctx.permissions.organization.has("org.manage");
  if (!admin)
    throw notPermitted(
      "Only the person who imported this, or an administrator of where it lives, undoes it.",
    );
}

/** The Records an applied import made, in its rows' order. */
const createdBy = (outcome: Outcome) =>
  outcome.rows.flatMap((r) => (r.outcome === "create" && r.record_id ? [r.record_id] : []));

/**
 * What an Undo writes, counted as the apply counts it (rows by mapped columns, R3-S1): each Record
 * it made, by the columns the import mapped, and each value it changed, so an Undo too large to
 * make while the person waits goes to the background as the apply did (eow-c C10).
 */
function undoCells(job: JobRow): number {
  const outcome = job.outcome as Outcome;
  const columns = job.mapping.filter((m) => m !== null).length;
  const changed = Object.values(outcome.before).reduce((n, b) => n + Object.keys(b).length, 0);
  return createdBy(outcome).length * columns + changed;
}

/**
 * An applied import's Undo, once it may happen: its locks, then the Records it made archived and
 * the values it changed put back, in one transaction; answers what it kept and why.
 */
async function undoApplied(ctx: OperationContext, job: JobRow, attributes: AttributeDef[]) {
  const outcome = job.outcome as Outcome;
  const created = createdBy(outcome);
  await lockForUndo(ctx, attributes, created, Object.keys(outcome.before));
  const now = ctx.clock.now();
  const archived = await undoCreated(ctx, job, created, now);
  const kept: Kept = { records: created.length - archived.length, values: 0, problems: [] };
  await undoRecords(ctx, job, attributes, { before: outcome.before, now, kept });
  await ctx.tx.execute(
    sql`UPDATE import_jobs SET status = 'undone', undone_at = ${now}, undone_by_actor_id = ${ctx.actor.id},
               outcome = ${jsonb({ ...outcome, kept })}, undoing_at = NULL, undo_error = NULL
         WHERE id = ${job.id}`,
  );
  return { archived: archived.length, kept };
}

/** Refuses an Undo of an import not applied, already undone, being undone, or past its day. */
function requireUndoable(job: JobRow, now: Date) {
  if (job.status !== "applied")
    throw refused({
      code: "import-done",
      message:
        job.status === "undone"
          ? "This import was already undone."
          : "This import was not applied, so there is nothing to undo.",
    });
  if (job.undoing_at)
    throw refused({
      code: "import-done",
      message: "This import is being undone. Its result is in your Inbox when it is done.",
    });
  if ((job.undo_until as Date).getTime() <= now.getTime())
    throw refused({
      code: "undo-closed",
      message: "The day to undo this import has passed. Change or archive its records one by one.",
    });
}

export const undoImport = implement(contracts.undoImport, {
  scope: "handler",
  async handler(ctx, input) {
    const job = await loadJob(ctx, input.import_id, sql`FOR UPDATE`);
    const attributes = await writable(ctx, job.object_id, job.project_id);
    requireUndoer(ctx, job);
    requireUndoable(job, ctx.clock.now());
    const outcome = job.outcome as Outcome;
    refuseUnconfirmed(input.confirm, createdBy(outcome).length, Object.keys(outcome.before).length);
    // A large Undo is made in the background, as one transaction as the person who pressed it, so
    // no request waits on it past a proxy's limit and none of it commits alone (eow-c C10).
    if (undoCells(job) > contracts.IMPORT_APPLY_AT_ONCE_CELLS) {
      await ctx.tx.execute(
        sql`UPDATE import_jobs SET undoing_at = ${ctx.now}, undo_error = NULL WHERE id = ${job.id}`,
      );
      await undoInBackground.enqueue(ctx.tx, scopeOf(ctx), {
        import_id: job.id,
        ...pressedBy(ctx),
      });
      return jobOut(ctx, await loadJob(ctx, job.id), attributes);
    }
    await undoApplied(ctx, job, attributes);
    return jobOut(ctx, await loadJob(ctx, job.id), attributes);
  },
});

/** "300 archived · 2 put back · 1 kept", nothing said as 0. */
const undoneWords = (archived: number, putBack: number, kept: Kept) =>
  [
    [archived, "archived"],
    [putBack, "put back"],
    [kept.records + kept.values, "kept"],
  ]
    .filter(([n]) => n)
    .map(([n, what]) => `${groupDigits(String(n))} ${what}`)
    .join(" · ") || "nothing changed";

/** Sets a background Undo aside with why, the import still applied and undoable. */
async function notUndone(ctx: OperationContext, importId: string, why: string) {
  await ctx.tx.execute(
    sql`UPDATE import_jobs SET undoing_at = NULL, undo_error = ${why}
         WHERE id = ${importId} AND status = 'applied'`,
  );
}

/**
 * An Undo too large to make while the person waits, made in the background (eow-c C10), as the
 * apply's is: as whoever pressed Undo, under their own permissions, in one transaction, then they
 * are told in their Inbox. A refusal (they may no longer write or undo it) is not retried: the
 * import stays applied, with why.
 */
export const undoInBackground = defineJobKind({
  name: "undo-import",
  payload: z.object({
    import_id: z.string(),
    actor_id: z.string(),
    api_version: z.string().optional(),
    /** When Undo was pressed: each press its own job, so one pressed again after a refusal runs. */
    at: z.string(),
  }),
  key: (p) => `undo-import:${p.import_id}:${p.at}`,
  maxAttempts: 3,
  leaseSeconds: 600,
  timeoutSeconds: 1800,
  async perform(job, worker) {
    const { import_id, actor_id } = job.payload;
    const undoer = await worker.transaction((ctx) =>
      one<{ id: string; display_name: string; kind: ActorKind }>(
        ctx.tx,
        sql`SELECT id, display_name, kind FROM actors WHERE id = ${actor_id}`,
      ),
    );
    if (!undoer) return;
    let said: { applied: boolean; sentence: string } | null = null;
    try {
      said = await withChecksAt(job.payload.api_version as ApiVersion | undefined, () =>
        worker.actingAs(
          { id: undoer.id, kind: undoer.kind, displayName: undoer.display_name },
          async (ctx) => {
            const row = await loadJob(ctx, import_id, sql`FOR UPDATE`);
            // Undone by an earlier attempt that ended before telling them: told now.
            if (row.status === "undone") return { applied: true, sentence: "is undone" };
            if (!row.undoing_at) return null;
            const attributes = await writable(ctx, row.object_id, row.project_id);
            requireUndoer(ctx, row);
            // Its day is read again: one that passed while the job waited closes it (review nit).
            requireUndoable({ ...row, undoing_at: null }, ctx.clock.now());
            const { archived, kept } = await undoApplied(ctx, row, attributes);
            const putBack = Object.values((row.outcome as Outcome).before).reduce(
              (n, b) => n + Object.keys(b).length,
              0,
            );
            return {
              applied: true,
              sentence: `is undone: ${undoneWords(archived, putBack - kept.values, kept)}`,
            };
          },
        ),
      );
    } catch (error) {
      if (!isServiceError(error)) throw error;
      const why = error.message;
      await worker.transaction((ctx) => notUndone(ctx, import_id, why));
      said = { applied: false, sentence: `could not be undone: ${why}` };
    }
    if (!said) return;
    const told = said;
    await worker.transaction(async (ctx) => {
      const row = await one<{ id: string; file_name: string }>(
        ctx.tx,
        sql`SELECT id, file_name FROM import_jobs WHERE id = ${import_id}`,
      );
      if (row)
        await toldImporter(
          ctx,
          { ...row, created_by_actor_id: actor_id },
          told,
          `undo:${String(job.id)}`,
        );
    });
  },
  /** Past its attempts, the import stays applied and undoable, with why. */
  async onFailed(ctx, job) {
    await notUndone(
      ctx,
      job.payload.import_id,
      "OfRecord could not undo it. Try Undo import again.",
    );
  },
  /** Raised to whoever pressed Undo, who is told it could not be undone. */
  async failure(ctx, job) {
    const row = await one<{ file_name: string }>(
      ctx.tx,
      sql`SELECT file_name FROM import_jobs WHERE id = ${job.payload.import_id}`,
    );
    if (!row) return null;
    return {
      title: jobFailure.name("Undo of an import", row.file_name),
      what: `undo your import of ${row.file_name}`,
      ownerActorIds: [job.payload.actor_id],
      projectId: null,
    };
  },
});
