import { type CaseState, startCase as engineStart, tryOut } from "@ofrecord/engine";
import type { ProcessDefinition } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/processes";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { actorFor } from "../cases/actor.ts";
import { engineContext, loadCase } from "../cases/load-state.ts";
import { invalidFields, notFound } from "../errors.ts";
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
import { one } from "../session/index.ts";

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
 * `try-process` (wave 7, AU-1): the draft run on a case or on sample facts, as the engine would
 * run it, without a write, a check run, or a notice; what the editor's Try it reads.
 */
export const tryProcess = implement(contracts.tryProcess, {
  scope: "project",
  async handler(ctx, input) {
    const object = await one(
      ctx.tx,
      sql`SELECT id FROM objects WHERE id = ${input.object_id} AND (project_id IS NULL OR project_id = ${input.project_id})`,
    );
    if (!object) throw notFound("That object was not found.");
    if (
      input.process_id &&
      !(await one(
        ctx.tx,
        sql`SELECT id FROM processes WHERE id = ${input.process_id} AND project_id = ${input.project_id} AND object_id = ${input.object_id}`,
      ))
    )
      throw notFound("That process was not found.");
    const definition = input.definition as ProcessDefinition;
    const state = input.case_id
      ? await caseState(ctx, { ...input, case_id: input.case_id }, definition)
      : await sampleState(ctx, input, definition);
    return tryOut(state, ctx.now);
  },
});
