import {
  type CaseState,
  startCase as engineStart,
  type Replayed,
  replay,
  tryOut,
} from "@ofrecord/engine";
import type { ProcessDefinition } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/processes";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { actorFor } from "../cases/actor.ts";
import { engineContext, type LoadedCase, loadCase, loadCases } from "../cases/load-state.ts";
import { invalidFields, notFound } from "../errors.ts";
import { limitEngineReads } from "../limiter.ts";
import { calendarOf } from "../organization/calendar.ts";
import {
  type AttributeDef,
  attributesOfObject,
  attributesOfProcess,
  checkNamed,
  recordIssues,
  toLiteral,
} from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";

type Input = z.output<typeof contracts.tryProcess.input>;

/**
 * Sample facts as a new case would hold them: each value checked as `create-record` checks it,
 * every problem at its field in one reply, then each Attribute's literal, unset ones null.
 */
function sampleFacts(attributes: AttributeDef[], values: Record<string, unknown>) {
  const issues = recordIssues(attributes, values, { partial: true });
  if (issues.length) throw invalidFields(issues);
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  return Object.fromEntries(
    attributes.map((a) => {
      if (!(a.slug in values)) return [a.slug, toLiteral(a, null)];
      const [, elements] = checkNamed(bySlug, a.slug, values[a.slug]);
      return [a.slug, toLiteral(a, a.is_multi_value ? elements : (elements[0] ?? null))];
    }),
  );
}

/**
 * The state a new case would start in under the draft, from sample facts, as `start-case` builds
 * it with the caller as its starter: engine only, so nothing is inserted and no check runs.
 */
async function sampleState(
  ctx: OperationContext,
  input: Input,
  definition: ProcessDefinition,
): Promise<CaseState> {
  const attributes = [
    ...(await attributesOfObject(ctx.tx, input.object_id)),
    ...(input.process_id ? await attributesOfProcess(ctx.tx, input.process_id) : []),
  ].filter((a) => !a.archived_at);
  const facts = sampleFacts(attributes, input.values ?? {});
  const context = await engineContext(
    ctx.tx,
    input.project_id,
    ctx.actor.id,
    definition,
    attributes,
    [],
    { facts, links: ctx.defaults.external_participant_links },
  );
  const calendar = await calendarOf(ctx.tx, { organizationId: ctx.session.organizationId });
  // Ids the engine needs for the intake evidence; nothing is stored under them.
  const started = engineStart(
    {
      definition,
      facts,
      intake: { formId: "try", formResponseId: "try", evidenceId: "try" },
      ...context,
      ...(calendar ? { calendar } : {}),
    },
    actorFor(ctx, input.project_id),
    ctx.now,
  );
  return started.state;
}

/**
 * A case of the process as it stands, read under the caller's own row security, with the draft in
 * place of its version: its facts, evidence, decisions, and changes kept, and who is eligible for
 * each requirement resolved again for the draft.
 */
async function caseState(
  ctx: OperationContext,
  input: Input & { case_id: string },
  definition: ProcessDefinition,
): Promise<CaseState> {
  if (!input.process_id)
    throw invalidFields([{ path: ["process_id"], message: "Name the process the case is of." }]);
  const loaded = await loadCase(ctx, { caseId: input.case_id, projectId: input.project_id });
  if (loaded.row.process_id !== input.process_id) throw notFound("That case was not found.");
  const { state } = loaded;
  const context = await engineContext(
    ctx.tx,
    input.project_id,
    state.submitterId ?? ctx.actor.id,
    definition,
    loaded.attributes,
    state.changes,
    { facts: state.facts, links: ctx.defaults.external_participant_links },
    state.names.documents,
  );
  return { ...state, definition, ...context };
}

/**
 * Runs `read` so that it cannot write (review S5): in a savepoint whose transaction is read only,
 * rolled back after, with a context whose events throw. A write the engine's reads ever make
 * fails loudly, and nothing it read leaves the savepoint.
 */
async function readOnly<T>(ctx: OperationContext, read: (quiet: OperationContext) => Promise<T>) {
  await ctx.tx.execute(sql`SAVEPOINT engine_read`);
  await ctx.tx.execute(sql`SET LOCAL transaction_read_only = on`);
  const quiet: OperationContext = {
    ...ctx,
    emit: () => {
      throw new Error("A try or a replay emitted an event.");
    },
  };
  try {
    return await read(quiet);
  } finally {
    await ctx.tx.execute(sql`ROLLBACK TO SAVEPOINT engine_read`);
    await ctx.tx.execute(sql`RELEASE SAVEPOINT engine_read`);
  }
}

/** The process in the project, of the object named, or not found. */
async function processOf(ctx: OperationContext, projectId: string, processId: string) {
  const process = await one<{ id: string; name: string; object_id: string }>(
    ctx.tx,
    sql`SELECT id, name, object_id FROM processes WHERE id = ${processId} AND project_id = ${projectId}`,
  );
  if (!process) throw notFound("That process was not found.");
  return process;
}

/**
 * `try-process` (wave 7, AU-1): the draft run on a case or on sample facts, as the engine would
 * run it, without a write, a check run, or a notice; what the editor's Try it reads.
 */
export const tryProcess = implement(contracts.tryProcess, {
  scope: "project",
  async handler(ctx, input) {
    limitEngineReads(ctx, "try");
    const object = await one(
      ctx.tx,
      sql`SELECT id FROM objects WHERE id = ${input.object_id} AND (project_id IS NULL OR project_id = ${input.project_id})`,
    );
    if (!object) throw notFound("That object was not found.");
    const process = input.process_id
      ? await processOf(ctx, input.project_id, input.process_id)
      : undefined;
    if (process && process.object_id !== input.object_id)
      throw notFound("That process was not found.");
    // Named as the process's row names it (review S7).
    const definition = {
      ...(input.definition as ProcessDefinition),
      ...(process ? { name: process.name } : {}),
    };
    return readOnly(ctx, async (quiet) => {
      const state = input.case_id
        ? await caseState(quiet, { ...input, case_id: input.case_id }, definition)
        : await sampleState(quiet, input, definition);
      return tryOut(state, quiet.now);
    });
  },
});

/** The case's state with `definition`, who is eligible resolved for it as of `at`. */
async function withDefinition(
  ctx: OperationContext,
  loaded: LoadedCase,
  definition: ProcessDefinition,
  at: Date,
): Promise<CaseState> {
  const { state } = loaded;
  const context = await engineContext(
    ctx.tx,
    loaded.projectId,
    state.submitterId ?? ctx.actor.id,
    definition,
    loaded.attributes,
    state.changes,
    { facts: state.facts, links: ctx.defaults.external_participant_links },
    state.names.documents,
    undefined,
    at,
  );
  return { ...state, definition, ...context };
}

/** How many closed cases a replay reads, newest first (backlog row 53). */
const REPLAYED = 50;

/**
 * `replay-process` (wave 7, AU-1; backlog row 53), as GitHub's rulesets Evaluate mode reports over
 * history: the draft run over the process's newest 50 closed cases the caller reads, each as it
 * closed under its own version and again under the draft, both as of when it closed, with who is
 * eligible resolved as of then; read only, as a try is.
 */
export const replayProcess = implement(contracts.replayProcess, {
  scope: "project",
  async handler(ctx, input) {
    limitEngineReads(ctx, "try");
    const process = await processOf(ctx, input.project_id, input.process_id);
    const draft = { ...(input.definition as ProcessDefinition), name: process.name };
    return readOnly(ctx, async (quiet) => {
      const closed = await rows<{ id: string; number: number; ended_at: Date }>(
        quiet.tx,
        sql`SELECT id, number, ended_at FROM cases WHERE process_id = ${process.id} AND final_state IS NOT NULL
             ORDER BY ended_at DESC, id DESC LIMIT ${REPLAYED}`,
      );
      const loaded = await loadCases(
        quiet,
        closed.map((c) => c.id),
      );
      const cases: Replayed[] = [];
      for (const c of closed) {
        const one = loaded.get(c.id);
        if (!one) continue;
        cases.push({
          id: c.id,
          number: c.number,
          before: await withDefinition(quiet, one, one.definition, c.ended_at),
          after: await withDefinition(quiet, one, draft, c.ended_at),
          at: c.ended_at,
        });
      }
      const ids = new Map(cases.map((c) => [c.number, c.id]));
      const out = replay(cases);
      return {
        cases: out.cases,
        summary: out.summary,
        changes: out.changes.map((c) => ({
          requirement_id: c.requirementId,
          kind: c.kind,
          cases: c.caseNumbers.map((number) => ({ id: ids.get(number) as string, number })),
          sentence: c.sentence,
        })),
      };
    });
  },
});
