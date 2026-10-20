import { uuidv7 } from "@ofrecord/db/ids";
import { canonical } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/insights";
import { NO_SLICE } from "@ofrecord/schemas/insights";
import type { QueryFilter } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { actorNames } from "../members.ts";
import { asActor, effectivePermissions } from "../permissions.ts";
import { queryCatalog } from "../query/index.ts";
import { filterSentence } from "../query/words.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { cached, remember } from "./cache.ts";
import { type Computed, computeInsight, type InsightInput, readsOwnOnly } from "./compute.ts";
import { listDecisions } from "./decisions.ts";
import { readable, replaySentence, rowNoun } from "./replay.ts";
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

/** The newest event the reader sees: a reading at now is read afresh after any change. */
async function freshness(ctx: OperationContext) {
  const newest = await one<{ sequence: string }>(
    ctx.tx,
    sql`SELECT sequence::text FROM events WHERE organization_id = ${ctx.session.organizationId} ORDER BY sequence DESC LIMIT 1`,
  );
  return `${newest?.sequence ?? 0}@${ctx.now.toISOString().slice(0, 16)}`;
}

/**
 * The cache key: the query, its instant, the reader's access (a Project's every Case, or one
 * person's own, and the person when the filter names "me"), the build, and a reading at now's
 * freshness; Linear's `generateInsightHash` with the audience said as access.
 */
async function queryHash(ctx: OperationContext, input: InsightInput) {
  const text = canonical(input);
  const basis = basisOf(ctx, input.project_id);
  const reader =
    basis.read === "own" || text.includes('"me"') ? ctx.actor.id : `all:${input.project_id}`;
  return sha256Hex(
    canonical({
      query: JSON.parse(text) as unknown,
      as_of: input.as_of?.toISOString() ?? (await freshness(ctx)),
      reader,
      release: ctx.release,
    }),
  );
}

/** A reading, from the cache when the same query was read with the same access and nothing changed. */
async function reading(ctx: OperationContext, input: InsightInput) {
  const hash = await queryHash(ctx, input);
  const found = cached(hash);
  if (found) return { computed: found, hash };
  const computed = await computeInsight(ctx, input, input.as_of ?? null);
  remember(hash, computed);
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
    const { computed, hash } = await reading(ctx, input);
    const id = leavesTheScreen(ctx)
      ? await keep(ctx, { computed, hash, why: "agent", basis: basisOf(ctx, input.project_id) })
      : null;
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
  const filter = row.spec.filter as QueryFilter;
  const catalog = await queryCatalog(ctx, { projectId });
  const { actor_id: actorId, ...rest } = row;
  return {
    ...rest,
    actor: { id: actorId, name: names[actorId] ?? "Someone" },
    filter_words: await filterSentence(ctx, filter, catalog),
  };
}

const keepQueryRun = implement(contracts.keepQueryRun, {
  scope: "project",
  async handler(ctx, input) {
    const { why, ...query } = input;
    const hash = await queryHash(ctx, query);
    const computed = await computeInsight(ctx, query, query.as_of);
    const id = await keep(ctx, { computed, hash, why, basis: basisOf(ctx, input.project_id) });
    return runOf(ctx, input.project_id, id);
  },
});

const getQueryRun = implement(contracts.getQueryRun, {
  scope: "project",
  handler: (ctx, input) => runOf(ctx, input.project_id, input.query_run_id),
});

/** The stored query as a reading's input again: every part named, so no default fills it differently. */
function queryOfSpec(spec: Record<string, unknown>, asOf: Date): InsightInput {
  const named = <T>(key: string) => (spec[key] === null ? undefined : (spec[key] as T));
  const burnUp = spec.measure === "opened_and_decided";
  return {
    project_id: spec.project_id as string,
    filter: named<QueryFilter>("filter"),
    q: named<string>("q"),
    measure: spec.measure as InsightInput["measure"],
    slice: burnUp ? undefined : (named<string>("slice") ?? NO_SLICE),
    segment: named<string>("segment"),
    bucket: named<InsightInput["bucket"]>("bucket"),
    percentiles: (spec.percentiles as number[]).length ? (spec.percentiles as number[]) : undefined,
    since: named<string>("since") === undefined ? undefined : new Date(spec.since as string),
    drill: named<QueryFilter>("drill"),
    as_of: asOf,
  } as InsightInput;
}

const replayQueryRun = implement(contracts.replayQueryRun, {
  scope: "project",
  async handler(ctx, input) {
    const original = await runOf(ctx, input.project_id, input.query_run_id);
    const asOf = new Date(original.as_of);
    const query = queryOfSpec(original.spec, asOf);
    // Read again as the original runner, with the access they hold now (design 6.3).
    const runner = original.basis.actor_id;
    const removed = (computed: Computed) =>
      original.row_ids.filter((r) => !computed.rowIds.includes(r));
    const { computed, basis, stillRead } = await asActor(ctx.tx, runner, async (tx) => {
      const permissions = await effectivePermissions(tx, runner);
      const as = { ...ctx, tx, permissions, actor: { ...ctx.actor, id: runner } };
      const again = await computeInsight(as, query, asOf);
      return {
        computed: again,
        basis: basisOf(as, input.project_id),
        // Of the rows counted then and not now, those the runner still reads no longer match.
        stillRead: await readable(tx, query.measure, removed(again)),
      };
    });
    const hash = await queryHash(ctx, query);
    const id = await keep(ctx, { computed, hash, why: original.why, basis, replays: original.id });
    const before = new Set(original.row_ids);
    const gone = removed(computed);
    const comparison = {
      added: computed.rowIds.filter((r) => !before.has(r)),
      unreadable: gone.filter((r) => !stillRead.has(r)),
      no_longer_match: gone.filter((r) => stillRead.has(r)),
      same_numbers: computed.insight.result_hash === original.result_hash,
    };
    return {
      run: await runOf(ctx, input.project_id, id),
      same_rows: gone.length === 0 && comparison.added.length === 0,
      ...comparison,
      removed: gone,
      sentence: replaySentence(comparison, computed.rowIds.length, rowNoun(query.measure)),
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
