import { uuidv7 } from "@ofrecord/db/ids";
import {
  ASKS_LINE,
  ASKS_UNAVAILABLE,
  CHECK_ADVICE,
  CHECKS_UNAVAILABLE,
  decisionEvidenceIds,
  modelInUse,
  requesterSummary,
} from "@ofrecord/engine";
import { isFinal, type PortError } from "@ofrecord/ports";
import type { Check, CheckRunView, ChecksCeiling } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/checks";
import { sql } from "drizzle-orm";
import { loadCase } from "../cases/load-state.ts";
import { isServiceError, notFound, refused } from "../errors.ts";
import type { OutboundEvent } from "../events.ts";
import { pagedRows } from "../pagination.ts";
import { readProject, refuseIfArchived } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";
import { getCheckAccuracy, provingChecks } from "./accuracy.ts";
import { candidates, planSuggestions, refuseUnasked, reopenedBy } from "./asks.ts";
import { checksCeilingInForce } from "./ceiling.ts";
import { planIntakeFiles, planRuns } from "./inputs.ts";
import { DOCUMENT_TYPE_CHECK, fileAnswers } from "./intake-answers.ts";
import {
  ASK_AGAIN,
  type Asking,
  ask,
  askAgain,
  lacksAnswer,
  type NewRun,
  settingInForce,
} from "./run.ts";
import { sampleRate } from "./sample.ts";
import type { Planned } from "./sources.ts";
import {
  hidden,
  type Row,
  recordedBy,
  runColumns,
  runsFrom,
  storedRun,
  suggestionShown,
  viewOf,
  viewsOf,
} from "./views.ts";

/**
 * Check runs (docs/assisted-submission.md, Where Checks run, The run record; docs/api-surface.md,
 * Checks). Inputs are read and the model asked before any transaction opens, as
 * `confirm-document-version` reads its file; the runs are written after, and a run over unchanged
 * inputs is answered as stored.
 */

/**
 * Runs an Actor may ask for in a minute, which bounds what one caller spends on a model (A): the
 * capacity of their allowance, refilled continuously (`takeAllowance`).
 */
export const CHECK_RUNS_PER_MINUTE = 120;
/** Calls one request has in flight at once. */
const CONCURRENT_ASKS = 8;

/**
 * The newest run that counts for each planned Check, in order, in one query (quality C-6): of the
 * same Check version, inputs, and setting in force, for the same Case, or by the same Actor on no
 * Case (with `caseOnly`, that only for no Case). Given the adapter's `description`, the newest the
 * caller may answer instead of asking again (service C-1): one the test in code decided; one by that
 * adapter and model version that answered, or could not run for a reason asking again cannot change;
 * one that called no model over inputs with nothing to send; and, while the adapter still lacks the
 * Check's answer, one stored for that.
 */
export async function newestRuns(
  tx: Tx,
  planned: readonly Planned[],
  actorId: string,
  {
    ceiling,
    description,
    caseOnly = false,
  }: {
    ceiling: ChecksCeiling;
    description?: Asking["description"];
    /** For a Case, only a run the Case shows: never a form's that joined no Case (review B2). */
    caseOnly?: boolean;
  },
): Promise<(string | null)[]> {
  if (!planned.length) return [];
  const keys = planned.map((p, i) => ({
    i,
    project_id: p.projectId,
    check_id: p.check.id,
    process_version_id: p.processVersionId,
    input_hash: p.inputHash,
    setting: settingInForce(p, ceiling),
    case_id: p.caseId,
    decided: p.decided !== undefined,
    lacks: !!description && !p.unavailable && lacksAnswer(p, { description }),
  }));
  const answered = description
    ? sql`AND (k.decided OR (r.adapter = ${description.adapter} AND CASE WHEN k.lacks
            THEN r.unavailable_reason = 'unsupported' AND r.model_version IS NULL
            ELSE (r.model_version = ${description.model.version} OR r.unavailable_reason = ANY(${textArray(["input_missing", "no_text"])}))
             AND (r.unavailable_reason IS NULL OR r.unavailable_reason <> ALL(${textArray(ASK_AGAIN)})) END))`
    : sql``;
  const found = await rows<{ i: number; id: string | null }>(
    tx,
    sql`SELECT k.i, r.id
          FROM jsonb_to_recordset(${jsonb(keys)}) AS k(i int, project_id uuid, check_id text, process_version_id uuid, input_hash text, setting text, case_id uuid, decided boolean, lacks boolean)
          LEFT JOIN LATERAL (
            SELECT r.id FROM check_runs r
             WHERE r.project_id = k.project_id AND r.check_id = k.check_id
               AND r.process_version_id = k.process_version_id AND r.input_hash = k.input_hash
               AND r.setting_in_force = k.setting
               AND ${caseOnly ? sql`(CASE WHEN k.case_id IS NULL THEN r.case_id IS NULL AND r.created_by_actor_id = ${actorId} ELSE r.case_id = k.case_id END)` : sql`((r.case_id IS NULL AND r.created_by_actor_id = ${actorId}) OR r.case_id = k.case_id)`}
               ${answered}
             ORDER BY r.id DESC LIMIT 1) r ON true
         ORDER BY k.i`,
  );
  return found.map((f) => f.id);
}

/**
 * Writes new runs as the caller, now, and announces each that belongs to a Case, a sampled clear or
 * not sure result left out (docs/assisted-submission.md, Sampling), and a Return's suggestion not
 * at all, since it changes nothing a page shows. The instant is read once their Cases are locked,
 * since a package shares that lock and reads a Case's runs by it: a run whose answer lands after a
 * package was read is recorded after that package's `as_of`. Answers their ids.
 */
async function insertRuns(ctx: OperationContext, runs: NewRun[]): Promise<string[]> {
  const rows = runs.map((run) => ({ ...run, id: uuidv7() }));
  const json = (value: unknown) => (value === null ? null : jsonb(value));
  const caseIds = [...new Set(rows.flatMap((r) => (r.case_id ? [r.case_id] : [])))];
  if (caseIds.length > 0)
    await ctx.tx.execute(
      sql`SELECT FROM cases WHERE id = ANY(${uuidArray(caseIds)}) ORDER BY id FOR NO KEY UPDATE`,
    );
  const now = ctx.clock.now();
  if (rows.length > 0)
    await ctx.tx.execute(
      sql`INSERT INTO check_runs (id, organization_id, project_id, process_id, process_version_id, check_id, check_snapshot, attached_to, moment,
            case_id, case_requirement_id, decision_id, ask_id, inputs, input_hash, questions, answers, result, unavailable_reason, confidence, compared, steering_suspected,
            setting_authored, setting_in_force, threshold, sampled, adapter, model_name, model_version, input_units, output_units, latency_ms, channel, created_at, created_by_actor_id)
          VALUES ${sql.join(
            rows.map(
              (r) => sql`(
                ${r.id}, ${ctx.session.organizationId}, ${r.project_id}, ${r.process_id}, ${r.process_version_id}, ${r.check_id}, ${jsonb(r.check_snapshot)}, ${r.attached_to}, ${r.moment},
                ${r.case_id}, ${r.case_requirement_id}, ${r.decision_id}, ${r.ask_id}, ${jsonb(r.inputs)}, ${r.input_hash}, ${jsonb(r.questions)}, ${json(r.answers)}, ${r.result}, ${r.unavailable_reason}, ${r.confidence}, ${json(r.compared)}, ${r.steering_suspected},
                ${r.setting_authored}, ${r.setting_in_force}, ${r.threshold}, ${r.sampled}, ${r.adapter}, ${r.model?.name ?? null}, ${r.model?.version ?? null}, ${r.input_units}, ${r.output_units}, ${r.latency_ms}, ${ctx.channel}, ${now}, ${ctx.actor.id})`,
            ),
            sql`, `,
          )}`,
    );
  ctx.emit(
    rows.flatMap(
      ({
        id,
        project_id,
        case_id,
        check_id,
        requirement_id,
        result,
        sampled,
        moment,
      }): OutboundEvent[] => {
        const shown = sampled && (result === "clear" || result === "unsure") ? null : result;
        const payload = { check_run_id: id, check_id, case_id, requirement_id, result: shown };
        const event = { subjectId: id, projectId: project_id, payload };
        return case_id && moment !== "return"
          ? [{ type: "check_run.completed", ...event, caseId: case_id }]
          : [];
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
 * Takes `runs` from the Actor's allowance of `kind` (service C-2), or refuses `checks-limited`: a
 * token bucket of `CHECK_RUNS_PER_MINUTE`, refilled continuously at that rate, one row per Actor and
 * kind. The one statement takes the row's lock, so requests made at once take in turn, each seeing
 * what the one before took, and none passes the limit with another; it runs in the lookup's
 * transaction, which commits before any call. What it took is not given back when a call fails, as
 * a provider's meter keeps what a request was charged.
 */
async function takeAllowance(ctx: OperationContext, kind: "filling" | "return", runs: number) {
  const limit = CHECK_RUNS_PER_MINUTE;
  const refilled = sql`least(${limit}::float8, a.tokens + greatest(0, extract(epoch FROM excluded.refilled_at - a.refilled_at))::float8 * ${limit / 60}::float8)`;
  const taken =
    runs <= limit &&
    (await one(
      ctx.tx,
      sql`INSERT INTO check_run_allowances AS a (id, organization_id, actor_id, kind, tokens, refilled_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${ctx.actor.id}, ${kind}, ${limit - runs}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT (organization_id, actor_id, kind) DO UPDATE
            SET tokens = ${refilled} - ${runs}, refilled_at = greatest(a.refilled_at, excluded.refilled_at)
            WHERE ${refilled} >= ${runs}
          RETURNING a.tokens`,
    ));
  if (!taken)
    throw refused({
      code: "checks-limited",
      message: "Checks ran too often. Try again in a minute.",
    });
}

/**
 * `checks-unavailable` without an adapter or at `off`; else the stored run each planned Check may
 * reuse, and, `limited`, the runs still to ask taken from the Actor's allowance of that kind (a
 * Return's suggestions, or `run-checks`), or `checks-limited`, before any call.
 */
async function lookup(
  ctx: OperationContext,
  planned: Planned[],
  limited: "filling" | "return" | null,
  caseOnly = false,
): Promise<Lookup> {
  const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
  // A ceiling above off implies a model; a deployment with none is told Checks are unavailable.
  const model = modelInUse(ceiling, ctx.ports.model);
  if (!model)
    throw refused({
      code: "checks-unavailable",
      message: CHECKS_UNAVAILABLE,
    });
  const description = model.describe();
  const stored = await newestRuns(ctx.tx, planned, ctx.actor.id, {
    description,
    ceiling,
    caseOnly,
  });
  // Proving is read only for a run asked anew, since a reused run keeps the rate it was sampled at.
  const anew = planned.filter((_, i) => stored[i] === null);
  // Only runs asked anew spend the allowance; a request answered as stored takes nothing.
  if (limited && anew.length) await takeAllowance(ctx, limited, anew.length);
  const timeoutMs = ctx.defaults.checks_timeout_ms;
  const proving =
    ceiling === "decide" && anew.length
      ? await provingChecks(ctx, anew, description)
      : new Set<string>();
  const rate = (check: Check) => sampleRate(check, ctx.defaults, proving.has(check.id));
  return { asking: { model, description, ceiling, timeoutMs, sampleRate: rate }, stored };
}

/** A planned run answered as stored, or asked anew, with the refusal when the model did not answer. */
type Asked = { stored: string } | { run: NewRun; refusal?: PortError };

/** Asks the model of each planned Check with no stored run, a few at a time, outside any transaction. */
async function askAll(planned: Planned[], { asking, stored }: Lookup): Promise<Asked[]> {
  const asked: Asked[] = [];
  let next = 0;
  const asker = async () => {
    for (let i = next++; i < planned.length; i = next++) {
      const id = stored[i];
      asked[i] = id ? { stored: id } : await ask(planned[i] as Planned, asking);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENT_ASKS }, asker));
  return asked;
}

/** Writes what was asked and answers every run, stored or new, in planned order, a hidden result left out. */
async function written(ctx: OperationContext, asked: Asked[]): Promise<CheckRunView[]> {
  const fresh = await insertRuns(
    ctx,
    asked.flatMap((a) => ("run" in a ? [a.run] : [])),
  );
  let next = 0;
  return viewsOf(
    ctx.tx,
    asked.map((a) => ("stored" in a ? a.stored : (fresh[next++] as string))),
    true,
  );
}

/** Opens a transaction: the caller's, or the worker's. */
type Transact = <T>(fn: (ctx: OperationContext) => Promise<T>) => Promise<T>;

/**
 * A run the model did not answer, which a job asks again: never one whose refusal trying again
 * cannot change, which is written as it is (service C-1).
 */
const unanswered = (a: Asked) =>
  "run" in a && askAgain(a.run.unavailable_reason) && !isFinal(a.refusal);

/** The provider's refusal (one with a status) of an unanswered run, the longest wait named first. */
const longestWait = (asked: Asked[]) =>
  asked
    .flatMap((a) => ("refusal" in a && a.refusal?.status !== undefined ? [a.refusal] : []))
    .sort((a, b) => (b.retryAfterMs ?? 0) - (a.retryAfterMs ?? 0))[0];

/**
 * Runs planned Checks as `run-checks` does, the lookup and the write in transactions of their own
 * and the calls between them; unlimited for a submit's runs and a file's, which their scope bounds.
 * `retry`, when the model did not answer one, writes the rest and throws, so a job asks again for
 * only those, the runs written being reused.
 */
export async function runPlannedIn(
  transact: Transact,
  planned: Planned[],
  { retry = false } = {},
): Promise<CheckRunView[]> {
  // A job's runs are the Case's: it reuses only a run the Case shows (review B2).
  const found = await transact((ctx) => lookup(ctx, planned, null, true));
  const asked = await askAll(planned, found);
  const again = retry && asked.some(unanswered);
  const views = await transact((ctx) =>
    written(ctx, again ? asked.filter((a) => !unanswered(a)) : asked),
  );
  // The refusal naming the longest wait rides as the cause, so the job waits as long as asked.
  if (again)
    throw new Error("The model did not answer. The job tries again.", {
      cause: longestWait(asked),
    });
  return views;
}

/** Runs planned Checks as the caller. */
export const runPlanned = (deps: ServiceDeps, caller: CallerContext, planned: Planned[]) =>
  runPlannedIn((fn) => runAs(deps, caller, contracts.runChecks.name, fn), planned);

const runChecks = implement(contracts.runChecks, {
  scope: "project",
  async prepare(deps, caller, input) {
    const { planned, found, intake, own } = await runAs(
      deps,
      caller,
      contracts.runChecks.name,
      async (ctx) => {
        ctx.require("project.write", input.project_id);
        refuseIfArchived(
          await readProject(ctx.tx, input.project_id, { lock: false, visible: true }),
        );
        const own = await planRuns(ctx.tx, input);
        // A new case's form's files (wave 7): their types, by rule or name, need no model, so they
        // are answered with Checks off too.
        const intake = input.process_id ? await planIntakeFiles(ctx.tx, input) : null;
        const planned = [...own, ...(intake?.planned ?? [])];
        const found = await lookup(ctx, planned, "filling").catch((error: unknown) => {
          if (intake && isServiceError(error, "refused")) return null;
          throw error;
        });
        return { planned, found, intake, own: own.length };
      },
    );
    return { asked: found ? await askAll(planned, found) : null, intake, own };
  },
  async handler(ctx, _input, { asked, intake, own }) {
    const views = asked ? await written(ctx, asked) : [];
    const items = views.filter((v) => v.check_id !== DOCUMENT_TYPE_CHECK);
    const summary = requesterSummary(items.filter((i) => i.result).map(storedRun));
    if (!intake) return { items, summary };
    return { items, summary, ...fileAnswers(intake, views, own) };
  },
});

const listCheckRuns = implement(contracts.listCheckRuns, {
  scope: "project",
  async handler(ctx, input) {
    const page = await pagedRows<Row>(
      ctx.tx,
      input,
      contracts.listCheckRuns.name,
      sql`r.id`,
      (
        p,
      ) => sql`SELECT ${runColumns}, ${hidden(input.as_of)} AS hidden FROM ${runsFrom(input.as_of)}
         WHERE r.project_id = ${input.project_id}
           AND (${input.case_id ?? null}::uuid IS NULL OR r.case_id = ${input.case_id ?? null}::uuid)
           AND (${input.requirement_id ?? null}::text IS NULL OR cr.requirement_id = ${input.requirement_id ?? null})
           AND (${input.check_id ?? null}::text IS NULL OR r.check_id = ${input.check_id ?? null})
           AND ${recordedBy(input.as_of)} AND ${suggestionShown(ctx.actor.id, input.as_of)} AND ${p.after} ${p.tail}`,
    );
    return { ...page, items: page.items.map(viewOf), advice: CHECK_ADVICE };
  },
});

const getCheckRun = implement(contracts.getCheckRun, {
  scope: "project",
  async handler(ctx, input) {
    const row = await one<Row>(
      ctx.tx,
      sql`SELECT ${runColumns}, ${hidden(input.as_of)} AS hidden FROM ${runsFrom(input.as_of)}
           WHERE r.id = ${input.check_run_id} AND r.project_id = ${input.project_id} AND ${recordedBy(input.as_of)}
             AND ${suggestionShown(ctx.actor.id, input.as_of)}`,
    );
    if (!row) throw notFound("That check run was not found.");
    return viewOf(row);
  },
});

/**
 * What a Return may ask for, as the reviewer writes its reason (docs/assisted-submission.md, Return
 * asks): the caller refused as `decide` would refuse them, by the engine's trial of it, the candidates, and, while Checks run
 * and the reason is not blank, one yes or no run each, asked outside any transaction and limited
 * apart from a Form's. The line says when no run answered.
 */
const suggestReturnAsks = implement(contracts.suggestReturnAsks, {
  scope: "project",
  async prepare(deps, caller, input) {
    const name = contracts.suggestReturnAsks.name;
    const { list, planned, found, off } = await runAs(deps, caller, name, async (ctx) => {
      ctx.require("project.assignments.complete", input.project_id);
      refuseIfArchived(await readProject(ctx.tx, input.project_id, { lock: false, visible: true }));
      const loaded = await loadCase(ctx, { caseId: input.case_id, projectId: input.project_id });
      const decision = {
        command: "decide" as const,
        requirementId: input.requirement_id,
        decisionId: uuidv7(),
        outcome: input.outcome,
        // A reason the Outcome needs is the decision's to ask for, not the suggestion's.
        rationale: input.rationale || "-",
        evidenceIds: decisionEvidenceIds(loaded.state),
      };
      const reopened = reopenedBy(ctx, loaded, decision);
      if (!Array.isArray(reopened)) throw refused(reopened);
      refuseUnasked(loaded, decision, ["outcome"]);
      const list = await candidates(ctx.tx, loaded, reopened);
      const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
      const off = ceiling === "off";
      if (off || !input.rationale) return { list, planned: null, found: null, off };
      const planned = planSuggestions(loaded, list, input.rationale);
      return { list, planned, found: await lookup(ctx, planned, "return"), off };
    });
    return { list, off, asked: planned && found ? await askAll(planned, found) : [] };
  },
  async handler(ctx, _input, { list, off, asked }) {
    const runs = await written(ctx, asked);
    const answered = runs.some((r) => r.result !== "unavailable");
    return {
      candidates: list.map((c, i) => ({
        ...c,
        suggested: runs[i]?.result === "clear",
        check_run_id: runs[i]?.id ?? null,
      })),
      line: off || (runs.length > 0 && !answered) ? ASKS_UNAVAILABLE : ASKS_LINE,
    };
  },
});

export const checkOperations = [
  runChecks,
  listCheckRuns,
  getCheckRun,
  suggestReturnAsks,
  getCheckAccuracy,
];
