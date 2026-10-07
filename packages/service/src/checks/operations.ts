import { uuidv7 } from "@ofrecord/db/ids";
import {
  CHECK_ADVICE,
  requesterSentence,
  requesterSummary,
  reviewerSentences,
  type StoredRun,
} from "@ofrecord/engine";
import type { CheckRunView, ChecksCeiling } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/checks";
import { sql } from "drizzle-orm";
import { notFound, refused } from "../errors.ts";
import type { OutboundEvent } from "../events.ts";
import { pagedRows } from "../pagination.ts";
import { readProject, refuseIfArchived } from "../projects.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { checksCeilingInForce } from "./ceiling.ts";
import { type Planned, planRuns } from "./inputs.ts";
import { type Asking, ask, inForce, type NewRun } from "./run.ts";

/**
 * Check runs (docs/assisted-submission.md, Where Checks run, The run record; docs/api-surface.md,
 * Checks). Inputs are read and the model asked before any transaction opens, as
 * `confirm-document-version` reads its file; the runs are written after, and a run over unchanged
 * inputs is answered as stored.
 */
type Row = Omit<CheckRunView, "check_name" | "requester_sentence" | "reviewer_sentences">;

/** Runs an Actor may ask for in a minute, which bounds what one caller spends on a model (A). */
const CHECK_RUNS_PER_MINUTE = 120;
/** Calls one request has in flight at once. */
const CONCURRENT_ASKS = 8;

const runColumns = sql`r.id, r.project_id, r.process_id, r.process_version_id, r.check_id, r.check_snapshot, r.attached_to, r.moment,
  r.case_id, r.case_requirement_id, r.decision_id, r.ask_id, r.inputs, r.input_hash, r.questions, r.answers, r.result,
  r.unavailable_reason, r.confidence, r.compared, r.steering_suspected, r.setting_authored, r.setting_in_force, r.threshold,
  r.sampled, r.adapter, r.model_name, r.model_version, r.input_units, r.output_units, r.latency_ms, r.channel,
  r.created_by_actor_id AS asked_by_actor_id, r.created_at, pv.version_number AS check_version, cr.requirement_id,
  COALESCE((SELECT q->>'name' FROM jsonb_array_elements(pv.definition->'requirements') q WHERE q->>'id' = cr.requirement_id),
           cr.spec->>'name') AS requirement_name,
  CASE WHEN ov.id IS NULL THEN NULL ELSE jsonb_build_object('history_id', ov.id, 'actor_id', ov.actor_id,
    'actor_name', oa.display_name, 'reason_kind', ov.o->>'reason_kind', 'reason', ov.o->'reason') END AS override`;
/** The runs, each with the newest reason a submit recorded against it by `asOf`. */
const runsFrom = (
  asOf?: Date,
) => sql`check_runs r JOIN process_versions pv ON pv.id = r.process_version_id
  LEFT JOIN case_requirements cr ON cr.id = r.case_requirement_id
  LEFT JOIN LATERAL (SELECT h.id, h.actor_id, o FROM case_history h, jsonb_array_elements(h.check_overrides) o
                      WHERE h.case_id = r.case_id AND o->>'check_run_id' = r.id::text
                        AND (${asOf ?? null}::timestamptz IS NULL OR h.occurred_at <= ${asOf ?? null}::timestamptz)
                      ORDER BY h.sequence DESC LIMIT 1) ov ON true
  LEFT JOIN actors oa ON oa.id = ov.actor_id`;

/** A stored run as the engine's sentences read it. */
export const storedRun = (row: Row): StoredRun => ({
  name: row.check_snapshot.name,
  advice: row.check_snapshot.advice,
  settingInForce: row.setting_in_force,
  result: row.result,
  unavailableReason: row.unavailable_reason,
  confidence: row.confidence,
  steering: row.steering_suspected,
  cut: row.inputs.some((i) => i.cut),
  document: row.inputs.find((i) => i.source === "document_text")?.label,
  compared: row.compared,
  ...(row.override
    ? {
        override: {
          person: row.override.actor_name,
          reasonKind: row.override.reason_kind,
          reason: row.override.reason,
        },
      }
    : {}),
});

const viewOf = (row: Row): CheckRunView => {
  const run = storedRun(row);
  return {
    ...row,
    check_name: run.name,
    requester_sentence: requesterSentence(run),
    reviewer_sentences: reviewerSentences(run),
  };
};

/** The runs with `ids` the caller reads, in that order. */
export async function viewsOf(tx: Tx, ids: string[]): Promise<CheckRunView[]> {
  const found = await rows<Row>(
    tx,
    sql`SELECT ${runColumns} FROM ${runsFrom()} WHERE r.id = ANY(${uuidArray(ids)})`,
  );
  return ids.flatMap((id) => {
    const row = found.find((r) => r.id === id);
    return row ? [viewOf(row)] : [];
  });
}

/**
 * The newest run that counts for a planned Check: of the same Check version, inputs, and setting in
 * force, for the same Case, or by the same Actor on no Case. Given the adapter's `description`, the
 * newest the caller may answer instead of asking again: one that answered, by that adapter and
 * model version.
 */
export async function newestRun(
  tx: Tx,
  planned: Planned,
  actorId: string,
  { ceiling, description }: { ceiling: ChecksCeiling; description?: Asking["description"] },
): Promise<string | null> {
  const found = await one<{ id: string }>(
    tx,
    sql`SELECT id FROM check_runs
         WHERE project_id = ${planned.projectId} AND check_id = ${planned.check.id}
           AND process_version_id = ${planned.processVersionId} AND input_hash = ${planned.inputHash}
           AND setting_in_force = ${inForce(planned.check, ceiling)}
           AND ((case_id IS NULL AND created_by_actor_id = ${actorId}) OR case_id = ${planned.caseId}::uuid)
           ${description ? sql`AND adapter = ${description.adapter} AND model_version = ${description.model.version} AND result IN ('clear', 'concern', 'unsure')` : sql``}
         ORDER BY id DESC LIMIT 1`,
  );
  return found?.id ?? null;
}

/** Writes new runs as the caller, now, and announces each that belongs to a Case. Answers their ids. */
async function insertRuns(ctx: OperationContext, runs: NewRun[]): Promise<string[]> {
  const rows = runs.map((run) => ({ ...run, id: uuidv7() }));
  const json = (value: unknown) => (value === null ? null : jsonb(value));
  if (rows.length > 0)
    await ctx.tx.execute(
      sql`INSERT INTO check_runs (id, organization_id, project_id, process_id, process_version_id, check_id, check_snapshot, attached_to, moment,
            case_id, case_requirement_id, inputs, input_hash, questions, answers, result, unavailable_reason, confidence, compared, steering_suspected,
            setting_authored, setting_in_force, threshold, adapter, model_name, model_version, input_units, output_units, latency_ms, channel, created_at, created_by_actor_id)
          VALUES ${sql.join(
            rows.map(
              (r) => sql`(
                ${r.id}, ${ctx.session.organizationId}, ${r.project_id}, ${r.process_id}, ${r.process_version_id}, ${r.check_id}, ${jsonb(r.check_snapshot)}, ${r.attached_to}, ${r.moment},
                ${r.case_id}, ${r.case_requirement_id}, ${jsonb(r.inputs)}, ${r.input_hash}, ${jsonb(r.questions)}, ${json(r.answers)}, ${r.result}, ${r.unavailable_reason}, ${r.confidence}, ${json(r.compared)}, ${r.steering_suspected},
                ${r.setting_authored}, ${r.setting_in_force}, ${r.threshold}, ${r.adapter}, ${r.model_name}, ${r.model_version}, ${r.input_units}, ${r.output_units}, ${r.latency_ms}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
            ),
            sql`, `,
          )}`,
    );
  ctx.emit(
    rows.flatMap(
      ({ id, project_id, case_id, check_id, requirement_id, result }): OutboundEvent[] => {
        const payload = { check_run_id: id, check_id, case_id, requirement_id, result };
        const event = { subjectId: id, projectId: project_id, payload };
        return case_id ? [{ type: "check_run.completed", ...event, caseId: case_id }] : [];
      },
    ),
  );
  return rows.map((r) => r.id);
}

/** What a request asks the model with, and the stored run each planned Check answers instead. */
interface Lookup {
  asking: Asking;
  stored: (string | null)[];
}

/**
 * `checks-unavailable` without an adapter or at `off`; else the stored run each planned Check may
 * reuse, and, `limited`, `checks-limited` when the Actor's runs asked while filling a Form in the
 * last minute and those still to ask pass the limit, before any call.
 */
async function lookup(
  ctx: OperationContext,
  planned: Planned[],
  limited: boolean,
): Promise<Lookup> {
  const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
  if (ceiling === "off")
    throw refused({
      code: "checks-unavailable",
      message: "Checks are unavailable in this deployment.",
    });
  const model = ctx.ports.model as Asking["model"];
  const description = model.describe();
  const stored: (string | null)[] = [];
  for (const p of planned)
    stored.push(await newestRun(ctx.tx, p, ctx.actor.id, { description, ceiling }));
  const counted = limited
    ? await one<{ n: number }>(
        ctx.tx,
        sql`SELECT count(*)::int AS n FROM check_runs WHERE created_by_actor_id = ${ctx.actor.id} AND moment = 'filling'
             AND created_at > ${ctx.now}::timestamptz - interval '60 seconds'`,
      )
    : undefined;
  if (counted && counted.n + stored.filter((id) => id === null).length > CHECK_RUNS_PER_MINUTE)
    throw refused({
      code: "checks-limited",
      message: "Checks ran too often. Try again in a minute.",
    });
  const timeoutMs = ctx.defaults.checks_timeout_ms;
  return { asking: { model, description, ceiling, timeoutMs }, stored };
}

/** A planned run answered as stored, or asked anew. */
type Asked = { stored: string } | { run: NewRun };

/** Asks the model of each planned Check with no stored run, a few at a time, outside any transaction. */
async function askAll(planned: Planned[], { asking, stored }: Lookup): Promise<Asked[]> {
  const asked: Asked[] = [];
  let next = 0;
  const asker = async () => {
    for (let i = next++; i < planned.length; i = next++) {
      const id = stored[i];
      asked[i] = id ? { stored: id } : { run: await ask(planned[i] as Planned, asking) };
    }
  };
  await Promise.all(Array.from({ length: CONCURRENT_ASKS }, asker));
  return asked;
}

/** Writes what was asked and answers every run, stored or new, in planned order. */
async function written(ctx: OperationContext, asked: Asked[]): Promise<CheckRunView[]> {
  const fresh = await insertRuns(
    ctx,
    asked.flatMap((a) => ("run" in a ? [a.run] : [])),
  );
  let next = 0;
  return viewsOf(
    ctx.tx,
    asked.map((a) => ("stored" in a ? a.stored : (fresh[next++] as string))),
  );
}

/**
 * Runs planned Checks as `run-checks` does, the lookup and the write in transactions of their own
 * and the calls between them; unlimited for a submit's runs and a file's, which their scope bounds.
 */
export async function runPlanned(
  deps: ServiceDeps,
  caller: CallerContext,
  planned: Planned[],
): Promise<CheckRunView[]> {
  const found = await runAs(deps, caller, contracts.runChecks.name, (ctx) =>
    lookup(ctx, planned, false),
  );
  const asked = await askAll(planned, found);
  return runAs(deps, caller, contracts.runChecks.name, (ctx) => written(ctx, asked));
}

const runChecks = implement(contracts.runChecks, {
  scope: "project",
  async prepare(deps, caller, input) {
    const { planned, found } = await runAs(deps, caller, contracts.runChecks.name, async (ctx) => {
      ctx.require("project.write", input.project_id);
      refuseIfArchived(await readProject(ctx.tx, input.project_id, { lock: false, visible: true }));
      const planned = await planRuns(ctx.tx, input);
      return { planned, found: await lookup(ctx, planned, true) };
    });
    return askAll(planned, found);
  },
  async handler(ctx, _input, asked) {
    const items = await written(ctx, asked);
    return { items, summary: requesterSummary(items.map(storedRun)) };
  },
});

/** Runs recorded by `asOf`, and none on a Case that had not started by then. */
const recordedBy = (asOf: Date | undefined) =>
  asOf
    ? sql`r.created_at <= ${asOf} AND (r.case_id IS NULL OR (SELECT c.started_at FROM cases c WHERE c.id = r.case_id) <= ${asOf})`
    : sql`true`;

const listCheckRuns = implement(contracts.listCheckRuns, {
  scope: "project",
  async handler(ctx, input) {
    const page = await pagedRows<Row>(
      ctx.tx,
      input,
      contracts.listCheckRuns.name,
      sql`r.id`,
      (p) => sql`SELECT ${runColumns} FROM ${runsFrom(input.as_of)}
         WHERE r.project_id = ${input.project_id}
           AND (${input.case_id ?? null}::uuid IS NULL OR r.case_id = ${input.case_id ?? null}::uuid)
           AND (${input.requirement_id ?? null}::text IS NULL OR cr.requirement_id = ${input.requirement_id ?? null})
           AND (${input.check_id ?? null}::text IS NULL OR r.check_id = ${input.check_id ?? null})
           AND ${recordedBy(input.as_of)} AND ${p.after} ${p.tail}`,
    );
    return { ...page, items: page.items.map(viewOf), advice: CHECK_ADVICE };
  },
});

const getCheckRun = implement(contracts.getCheckRun, {
  scope: "project",
  async handler(ctx, input) {
    const row = await one<Row>(
      ctx.tx,
      sql`SELECT ${runColumns} FROM ${runsFrom(input.as_of)}
           WHERE r.id = ${input.check_run_id} AND r.project_id = ${input.project_id} AND ${recordedBy(input.as_of)}`,
    );
    if (!row) throw notFound("That check run was not found.");
    return viewOf(row);
  },
});

export const checkOperations = [runChecks, listCheckRuns, getCheckRun];
