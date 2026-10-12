import {
  byCodeUnit,
  type CheckEnvironment,
  provingSentence,
  raisedFrom,
  risesToDecide,
  trackRecordSentence,
} from "@ofrecord/engine";
import type { ModelDescription } from "@ofrecord/ports";
import type { Check, ProcessDefinition } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/checks";
import { sql } from "drizzle-orm";
import { notFound } from "../errors.ts";
import { asSystem } from "../permissions.ts";
import { type Scan, scanProcess } from "../processes/history-scan.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { checkEnvironment, describedModel } from "./ceiling.ts";
import { PROVEN_AT } from "./sample.ts";
import {
  type Figures,
  figuresOf,
  type Pair,
  type ScoredRun,
  scoreRuns,
  tally,
  trackOf,
} from "./score.ts";
import { definitionChecks, type Planned } from "./sources.ts";
import { hidden, type Row, recordedBy } from "./views.ts";

/**
 * A Process's Check scores (docs/assisted-submission.md, Scoring): its runs on Cases by `as_of`, a
 * Return's asks aside, scored against the history of the Cases they ran on. Derived on every read,
 * never stored, under the row security of the transaction they are read in.
 */
type Model = Pick<ModelDescription, "adapter" | "model">;

interface RunFilter {
  projectId: string;
  processId: string;
  asOf: Date;
  checkId?: string | undefined;
  /** Only runs this model answered. */
  model?: Model;
  /** Only runs of a Check whose question, answer, and reads are these. */
  track?: string;
}

async function loadRuns(tx: Tx, at: RunFilter): Promise<ScoredRun[]> {
  const { model, track } = at;
  const found = await rows<ScoredRun>(
    tx,
    sql`SELECT r.id, r.check_id, r.check_snapshot, r.process_version_id, pv.version_number, r.attached_to, r.result,
               r.setting_in_force, r.sampled, r.adapter, r.model_name, r.model_version, r.case_id, cr.requirement_id,
               r.created_at, ${hidden(at.asOf)} AS hidden
          FROM check_runs r JOIN process_versions pv ON pv.id = r.process_version_id
          LEFT JOIN case_requirements cr ON cr.id = r.case_requirement_id
         WHERE r.process_id = ${at.processId} AND r.case_id IS NOT NULL AND r.attached_to <> 'return_ask'
           AND (${at.checkId ?? null}::text IS NULL OR r.check_id = ${at.checkId ?? null}) AND ${recordedBy(at.asOf)}
           ${model ? sql`AND r.adapter = ${model.adapter} AND r.model_name = ${model.model.name} AND r.model_version = ${model.model.version}` : sql``}
         ORDER BY r.id`,
  );
  return track ? found.filter((r) => trackOf(r.check_snapshot) === track) : found;
}

/** How many Cases one read of their history scores at a time. */
const CASES_PER_SCAN = 60;

/**
 * The figures of `check` under `model`, on its own track, as of `asOf`, over the Cases `tx` reads,
 * newest Cases first, a batch at a time, until `enough` are scored, and over the newest `enough`.
 */
async function figuresAt(
  tx: Tx,
  at: Omit<RunFilter, "checkId" | "track" | "model">,
  check: Check,
  model: Model,
  enough = Number.POSITIVE_INFINITY,
): Promise<Figures> {
  const runs = await loadRuns(tx, { ...at, checkId: check.id, model, track: trackOf(check) });
  const cases = [...new Set(runs.map((r) => r.case_id))].reverse();
  const pairs: Pair[] = [];
  for (let i = 0; i < cases.length && figuresOf(pairs).scored < enough; i += CASES_PER_SCAN) {
    const scan = await scanProcess(tx, { ...at, caseIds: cases.slice(i, i + CASES_PER_SCAN) });
    pairs.push(...scoreRuns(scan, runs));
  }
  const scored = pairs.filter((p) => p.score !== "not_scored");
  return figuresOf(scored.sort((a, b) => byCodeUnit(b.run.id, a.run.id)).slice(0, enough));
}

/**
 * Whether a `decide` Check is proving (Sampling): fewer than 60 of its submissions scored under
 * `model` on its track by `asOf`. It counts as the System, over every Case of the Process, since a
 * requester's own Cases would undercount and sample more than the rule asks.
 */
async function isProving(
  ctx: { tx: Tx; session: { organizationId: string } },
  at: Omit<RunFilter, "checkId" | "track" | "model">,
  check: Check,
  model: Model,
): Promise<boolean> {
  const { scored } = await asSystem(ctx.tx, ctx.session, (tx) =>
    figuresAt(tx, at, check, model, PROVEN_AT),
  );
  return scored < PROVEN_AT;
}

/** Of the planned Checks that may decide on a Case Requirement, those still proving now, by id. */
export async function provingChecks(
  ctx: { tx: Tx; session: { organizationId: string }; now: Date },
  planned: Pick<Planned, "check" | "attachedTo" | "caseId" | "projectId" | "processId">[],
  model: Model,
): Promise<Set<string>> {
  const deciding = new Map(
    planned
      .filter((p) => p.check.setting === "decide" && p.attachedTo === "requirement" && p.caseId)
      .map((p) => [p.check.id, p]),
  );
  const proving = new Set<string>();
  for (const [id, p] of deciding) {
    const at = { projectId: p.projectId, processId: p.processId, asOf: ctx.now };
    if (await isProving(ctx, at, p.check, model)) proving.add(id);
  }
  return proving;
}

/**
 * The track record line of each of `runs`, by its id (What people see): its Check's figures under
 * the run's own adapter, model, and track, as of `asOf`, over the newest scored runs proving reads,
 * counted as the System once per distinct combination, so every reader of the run reads one line.
 */
export async function trackRecords(
  ctx: { tx: Tx; session: { organizationId: string } },
  runs: Row[],
  asOf: Date,
): Promise<Map<string, string>> {
  const key = (r: Row) =>
    [r.process_id, r.check_id, trackOf(r.check_snapshot), modelKey(r)].join("\n");
  const lines = new Map<string, string>();
  if (runs.length)
    await asSystem(ctx.tx, ctx.session, async (tx) => {
      for (const r of runs) {
        if (lines.has(key(r))) continue;
        const at = { projectId: r.project_id, processId: r.process_id, asOf };
        const model = {
          adapter: r.adapter,
          model: { name: r.model_name ?? "", version: r.model_version ?? "" },
        };
        const figures = await figuresAt(tx, at, r.check_snapshot, model, PROVEN_AT);
        lines.set(key(r), trackRecordSentence(figures));
      }
    });
  return new Map(runs.map((r) => [r.id, lines.get(key(r)) as string]));
}

type Settings = { setting: Check["setting"]; threshold: number | null; sample: number | null };
export const settingsOf = (c: Check): Settings => ({
  setting: c.setting,
  threshold: c.threshold ?? null,
  sample: c.sample ?? null,
});

/** A Check whose setting, threshold, or sample a saved version changes, and what it was. */
export interface SettingChange {
  check: Check;
  from: Settings;
}

/**
 * What verification reads about this deployment's Checks (Verification): the ceiling and the
 * adapter, each Check's setting in the Process's current version, and the figures of each Check
 * that rises above it, is set to `decide`, or changes from `before`, under the model in force and
 * the draft's track, as of now, over the Cases the author can see; with the Checks that change.
 */
export async function verifiedChecks(
  ctx: OperationContext,
  scope: { projectId: string; processId?: string },
  definition: ProcessDefinition,
  before: ProcessDefinition | null,
): Promise<{
  environment: CheckEnvironment;
  changes: SettingChange[];
  figures: Record<string, Figures>;
}> {
  const environment = await checkEnvironment(ctx.tx, ctx, ctx.session.organizationId);
  const current = scope.processId ? await currentSettings(ctx.tx, scope.processId) : {};
  const prior = new Map(before ? definitionChecks(before).map((c) => [c.id, c]) : []);
  const changes = definitionChecks(definition).flatMap((check) => {
    const was = prior.get(check.id);
    const from = was && settingsOf(was);
    return from && JSON.stringify(from) !== JSON.stringify(settingsOf(check))
      ? [{ check, from }]
      : [];
  });
  const described = describedModel(ctx.ports.model);
  const wanted = definitionChecks(definition).filter(
    (c) =>
      risesToDecide(c.setting, current[c.id]) ||
      raisedFrom(c.setting, current[c.id]) ||
      changes.some((x) => x.check.id === c.id),
  );
  const figures: Record<string, Figures> = {};
  if (scope.processId && described)
    for (const check of wanted)
      figures[check.id] = await figuresAt(
        ctx.tx,
        { projectId: scope.projectId, processId: scope.processId, asOf: ctx.now },
        check,
        described,
      );
  return { environment: { ...environment, current, figures }, changes, figures };
}

/** Each Check's setting in the Process's current version, by id. */
async function currentSettings(
  tx: Tx,
  processId: string,
): Promise<Record<string, Check["setting"]>> {
  const found = await one<{ definition: ProcessDefinition }>(
    tx,
    sql`SELECT v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id WHERE p.id = ${processId}`,
  );
  return Object.fromEntries(
    (found ? definitionChecks(found.definition) : []).map((c) => [c.id, c.setting]),
  );
}

/** The newest version's Check by `id`, and the current version's. */
function authoredOf(scan: Scan, currentVersionId: string | null, id: string) {
  const find = (v: { definition: ProcessDefinition } | undefined) =>
    v && definitionChecks(v.definition).find((c) => c.id === id);
  return {
    newest: [...scan.versions.values()].reverse().map(find).find(Boolean),
    current: find(scan.versions.get(currentVersionId ?? "")),
  };
}

/** The tally of the runs `keep` keeps, and of their pairs. */
const tallyOf = (runs: ScoredRun[], pairs: Pair[]) => (keep: (r: ScoredRun) => boolean) =>
  tally(
    runs.filter(keep),
    pairs.filter((p) => keep(p.run)),
  );

/** A run's adapter, model name, and model version, which order as their parts do. */
const modelKey = (r: Pick<ScoredRun, "adapter" | "model_name" | "model_version">) =>
  [r.adapter, r.model_name ?? "", r.model_version ?? ""].join("\n");

/** One Check's figures overall, per version in version order, and per model by code unit. */
function checkFigures(runs: ScoredRun[], pairs: Pair[]) {
  const of = tallyOf(runs, pairs);
  const byVersion = [...Map.groupBy(runs, (r) => r.process_version_id).values()]
    .map((list) => list[0] as ScoredRun)
    .sort((a, b) => a.version_number - b.version_number);
  const models = [...Map.groupBy(runs, modelKey).values()]
    .map((list) => list[0] as ScoredRun)
    .sort((a, b) => byCodeUnit(modelKey(a), modelKey(b)));
  return {
    figures: of(() => true),
    by_version: byVersion.map((v) => ({
      process_version_id: v.process_version_id,
      version_number: v.version_number,
      figures: of((r) => r.process_version_id === v.process_version_id),
    })),
    by_model: models.map((m) => ({
      adapter: m.adapter,
      model_name: m.model_name,
      model_version: m.model_version,
      figures: of((r) => modelKey(r) === modelKey(m)),
    })),
  };
}

export const getCheckAccuracy = implement(contracts.getCheckAccuracy, {
  scope: "project",
  async handler(ctx, input) {
    const process = await one<{ name: string; current_version_id: string | null }>(
      ctx.tx,
      sql`SELECT name, current_version_id FROM processes WHERE id = ${input.process_id} AND project_id = ${input.project_id}`,
    );
    if (!process) throw notFound("That process was not found.");
    const asOf = input.as_of ?? ctx.now;
    const at = { projectId: input.project_id, processId: input.process_id, asOf };
    const runs = await loadRuns(ctx.tx, { ...at, checkId: input.check_id });
    const scan = await scanProcess(ctx.tx, {
      ...at,
      caseIds: [...new Set(runs.map((r) => r.case_id))],
    });
    const pairs = scoreRuns(scan, runs);
    const model = describedModel(ctx.ports.model) ?? undefined;
    const checks = [];
    for (const [id, list] of [...Map.groupBy(runs, (r) => r.check_id)].sort(([a], [b]) =>
      byCodeUnit(a, b),
    )) {
      const newestRun = list.at(-1) as ScoredRun;
      const { newest, current } = authoredOf(scan, process.current_version_id, id);
      checks.push({
        check_id: id,
        check_name: (newest ?? newestRun.check_snapshot).name,
        attached_to: newestRun.attached_to,
        setting: current?.setting ?? null,
        proving:
          current?.setting === "decide" && model && (await isProving(ctx, at, current, model))
            ? provingSentence(PROVEN_AT)
            : null,
        ...checkFigures(
          list,
          pairs.filter((p) => p.run.check_id === id),
        ),
      });
    }
    return {
      process_id: input.process_id,
      process_name: process.name,
      as_of: asOf.toISOString(),
      totals: tally(runs, pairs),
      checks,
    };
  },
});
