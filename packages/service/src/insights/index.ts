import { uuidv7 } from "@ofrecord/db/ids";
import { canonical, replaySentence, rowNoun, SOMEONE } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/insights";
import { measures, NO_SLICE, segmentOf, sliceOf } from "@ofrecord/schemas/insights";
import { allOf, legacyCaseFilter } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { actorNames } from "../members.ts";
import { isClockField, queryCatalog, readsTheClock } from "../query/index.ts";
import { filterSentence } from "../query/words.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { cached, remember, TTL_AS_OF_MS, TTL_NOW_MS } from "./cache.ts";
import { type Computed, computeInsight, type InsightInput, readsOwnOnly } from "./compute.ts";
import { listDecisions } from "./decisions.ts";
import { readable } from "./replay.ts";
import { requirementListOperations } from "./requirements.ts";

/**
 * Insights and Query runs (docs/api-surface.md, Insights; wave 6, slice V2). A reading is computed
 * by the server and cached by the hash of the query and of who may see it. It is kept as a Query
 * run only when a number leaves the screen (owner, 2026-10-15): copied, exported, cited, read by
 * anyone but a person on OfRecord's pages, or kept by hand. A run is never changed: a replay is a
 * new run that names the one it replays.
 */

type QueryRunOutput = z.output<typeof contracts.QueryRun>;
type Why = (typeof contracts.queryRunReasons)[number];

/** What allowed the read: the permissions in force in the Project, and whether every Case or one's own. */
const basisOf = (ctx: OperationContext, projectId: string) => ({
  permissions: [
    ...new Set([...ctx.permissions.organization, ...ctx.permissions.project(projectId)]),
  ].sort(),
  read: readsOwnOnly(ctx, projectId) ? ("own" as const) : ("all" as const),
  actor_id: ctx.actor.id,
});

/** How many of the Organization's newest events the key looks among for the Project's newest. */
const EVENT_WINDOW = 5_000;

/**
 * The newest event the reader sees of the Project, or of the Organization with no Project (its
 * catalog: Attributes, Processes): a reading at now is read afresh after any change to either.
 * Read among the Organization's newest events, since a change that matters is the newest of all and
 * so always among them; when none of them is the Project's, the Organization's newest stands in, so
 * the key moves more often but never misses one. A walk of the whole Organization's events could
 * read a million rows for a quiet Project until the baseline adds an index over
 * `(organization_id, project_id, sequence)`.
 */
async function newestEvent(ctx: OperationContext, projectId: string) {
  const found = await one<{ sequence: string | null }>(
    ctx.tx,
    sql`SELECT COALESCE(
               (SELECT max(e.sequence) FROM (SELECT sequence, project_id FROM events
                                              WHERE organization_id = ${ctx.session.organizationId}
                                              ORDER BY sequence DESC LIMIT ${EVENT_WINDOW}) e
                 WHERE e.project_id = ${projectId} OR e.project_id IS NULL),
               (SELECT max(sequence) FROM events WHERE organization_id = ${ctx.session.organizationId}))::text AS sequence`,
  );
  return found?.sequence ?? "0";
}

/**
 * Whether a reading changes with the clock alone: its measure says so (a time to now, a burn-up's
 * newest bucket, a fate written with no event), or a filter, the drill, the slice or the segment
 * names a field whose SQL at now reads the instant, or a relative date.
 */
function readsClock(input: InsightInput) {
  const m = measures[input.measure];
  const listFilter = allOf(...legacyCaseFilter(input), input.filter);
  return (
    m.clock === true ||
    readsTheClock("cases", listFilter) ||
    [m.implied, input.drill].some((f) => f !== undefined && readsTheClock(m.subject, f)) ||
    [sliceOf(input), segmentOf(input)].some((k) => k !== null && isClockField(m.subject, k))
  );
}

/** A reading as of an instant this close to now, or later, still moves as writes commit. */
const SETTLED_MS = 60_000;

/**
 * The cache key and how long its answer is kept: the query, the reader's access (a Project's every
 * Case, or one person's own, and the person when the filter names "me"), the build, and for a
 * reading at now, or as of an instant not yet settled, the Project's newest event and, when the
 * clock alone changes it, the minute; Linear's `generateInsightHash` with the audience said as
 * access.
 */
async function queryHash(ctx: OperationContext, input: InsightInput) {
  const text = canonical(input);
  const basis = basisOf(ctx, input.project_id);
  const reader =
    basis.read === "own" || text.includes('"me"') ? ctx.actor.id : `all:${input.project_id}`;
  const settled =
    input.as_of !== undefined && input.as_of.getTime() < ctx.now.getTime() - SETTLED_MS;
  const moving = settled
    ? null
    : {
        event: await newestEvent(ctx, input.project_id),
        minute: readsClock(input) ? ctx.now.toISOString().slice(0, 16) : null,
      };
  const hash = sha256Hex(
    canonical({
      query: JSON.parse(text) as unknown,
      as_of: input.as_of?.toISOString() ?? null,
      moving,
      reader,
      release: ctx.release,
    }),
  );
  return { hash, ttl: settled ? TTL_AS_OF_MS : TTL_NOW_MS };
}

/**
 * A reading for a person on OfRecord's pages, from the cache when the same query was read with the
 * same access and nothing changed. A reading kept as a run is never served from it: it is computed
 * afresh with the ids it counted, which no cache holds.
 */
async function reading(ctx: OperationContext, input: InsightInput) {
  const { hash, ttl } = await queryHash(ctx, input);
  const found = cached(hash);
  if (found) return { answer: found, hash };
  const { rowIds: _ids, ...answer } = await computeInsight(ctx, input, input.as_of ?? null);
  remember(hash, answer, ttl);
  return { answer, hash };
}

/** A reading computed afresh with the ids it counted, for a run, its answer cached for the pages. */
async function freshReading(ctx: OperationContext, input: InsightInput, asOf: Date | null) {
  const { hash, ttl } = await queryHash(ctx, input);
  const computed = await computeInsight(ctx, input, asOf, { keep: true });
  const { rowIds: _ids, ...answer } = computed;
  remember(hash, answer, ttl);
  return { computed, hash };
}

/** Appends a run of a reading, as the caller, with the access it was read under. */
async function keep(
  ctx: OperationContext,
  run: {
    computed: Computed;
    hash: string;
    why: Why;
    basis: ReturnType<typeof basisOf>;
    replays?: string;
  },
): Promise<string> {
  const id = uuidv7();
  const { insight, rowIds, spec, specHash } = run.computed;
  if (!rowIds) throw new Error("A run is kept only from a reading computed with its rows.");
  const result = { ...insight, query_hash: run.hash, query_run_id: id };
  await ctx.tx.execute(
    sql`INSERT INTO query_runs (id, organization_id, project_id, actor_id, channel, why, spec, spec_hash, as_of, basis, permission,
                                row_ids, result, result_hash, code_version, replays_run_id, computed_at, created_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${spec.project_id as string}, ${ctx.actor.id}, ${ctx.channel}, ${run.why},
                ${jsonb(spec)}, ${specHash}, ${insight.as_of}, ${jsonb(run.basis)}, ${ctx.permission ? jsonb(ctx.permission) : null}::jsonb,
                ${uuidArray(rowIds)}, ${jsonb(result)}, ${insight.result_hash}, ${ctx.release}, ${run.replays ?? null},
                ${insight.computed_at}, ${ctx.now}, ${ctx.actor.id})`,
  );
  return id;
}

/** Whether a reading leaves the screen as it is read: anyone but a person on OfRecord's pages reads it. */
const leavesTheScreen = (ctx: OperationContext) => ctx.channel !== "web";

const getInsight = implement(contracts.getInsight, {
  scope: "project",
  async handler(ctx, input) {
    if (!leavesTheScreen(ctx)) {
      const { answer, hash } = await reading(ctx, input);
      return { ...answer.insight, query_hash: hash, query_run_id: null };
    }
    const { computed, hash } = await freshReading(ctx, input, input.as_of ?? null);
    const id = await keep(ctx, {
      computed,
      hash,
      why: "agent",
      basis: basisOf(ctx, input.project_id),
    });
    return { ...computed.insight, query_hash: hash, query_run_id: id };
  },
});

/** A run as `get-query-run` answers it. */
async function runOf(
  ctx: OperationContext,
  projectId: string,
  id: string,
): Promise<QueryRunOutput> {
  const row = await one<Omit<QueryRunOutput, "actor" | "filter_words"> & { actor_id: string }>(
    ctx.tx,
    sql`SELECT id, project_id, actor_id, channel, why, spec, spec_hash, as_of, basis, permission, row_ids::text[] AS row_ids,
               result, result_hash, code_version, replays_run_id, computed_at
          FROM query_runs WHERE id = ${id} AND project_id = ${projectId}`,
  );
  if (!row) throw notFound("That query run was not found.");
  const names = await actorNames(ctx.tx, [row.actor_id]);
  const filter = contracts.StoredQuerySpec.parse(row.spec).filter;
  const catalog = await queryCatalog(ctx, { projectId });
  const { actor_id: actorId, ...rest } = row;
  return {
    ...rest,
    actor: { id: actorId, name: names[actorId] ?? SOMEONE },
    filter_words: await filterSentence(ctx, filter, catalog),
  };
}

const keepQueryRun = implement(contracts.keepQueryRun, {
  scope: "project",
  async handler(ctx, input) {
    const { why, ...query } = input;
    // An insight's table leaving as CSV is a list's export (owner, 27 October).
    if (why === "exported") ctx.permissions.require("project.export", input.project_id);
    const { computed, hash } = await freshReading(ctx, query, query.as_of);
    const id = await keep(ctx, { computed, hash, why, basis: basisOf(ctx, input.project_id) });
    return runOf(ctx, input.project_id, id);
  },
});

const getQueryRun = implement(contracts.getQueryRun, {
  scope: "project",
  handler: (ctx, input) => runOf(ctx, input.project_id, input.query_run_id),
});

/**
 * The stored query as a reading's input again, parsed (`StoredQuerySpec`), never cast: every part
 * named, so no default fills it differently.
 */
function queryOfSpec(stored: Record<string, unknown>, asOf: Date): InsightInput {
  const spec = contracts.StoredQuerySpec.parse(stored);
  const given = <T>(value: T | null) => (value === null ? undefined : value);
  const query: InsightInput = {
    project_id: spec.project_id,
    filter: spec.filter,
    q: given(spec.q),
    measure: spec.measure,
    slice: spec.measure === "opened_and_decided" ? undefined : (given(spec.slice) ?? NO_SLICE),
    segment: given(spec.segment),
    bucket: given(spec.bucket),
    percentiles: spec.percentiles.length ? spec.percentiles : undefined,
    since: spec.since === null ? undefined : new Date(spec.since),
    drill: given(spec.drill),
    stages: spec.stages,
    as_of: asOf,
  };
  return query;
}

const replayQueryRun = implement(contracts.replayQueryRun, {
  scope: "project",
  async handler(ctx, input) {
    const original = await runOf(ctx, input.project_id, input.query_run_id);
    const asOf = new Date(original.as_of);
    const query = queryOfSpec(original.spec, asOf);
    // Read again as the person replaying, with the access they hold now (static review SA-3): a
    // replay never lends the runner's access to whoever may read the run, and the comparison says
    // which rows counted then they cannot read.
    const { computed, hash } = await freshReading(ctx, query, asOf);
    const now = new Set(computed.rowIds);
    const before = new Set(original.row_ids);
    const gone = original.row_ids.filter((r) => !now.has(r));
    const added = [...now].filter((r) => !before.has(r));
    // Of the rows counted then and not now, those the caller still reads no longer match.
    const stillRead = await readable(ctx.tx, query.measure, gone);
    const basis = basisOf(ctx, input.project_id);
    const id = await keep(ctx, { computed, hash, why: original.why, basis, replays: original.id });
    const comparison = {
      added,
      unreadable: gone.filter((r) => !stillRead.has(r)),
      no_longer_match: gone.filter((r) => stillRead.has(r)),
      same_numbers: computed.insight.result_hash === original.result_hash,
    };
    return {
      run: await runOf(ctx, input.project_id, id),
      same_rows: gone.length === 0 && added.length === 0,
      ...comparison,
      removed: gone,
      sentence: replaySentence(comparison, now.size, rowNoun(query.measure)),
    };
  },
});

export const insightOperations = [
  getInsight,
  listDecisions,
  ...requirementListOperations,
  keepQueryRun,
  getQueryRun,
  replayQueryRun,
];
