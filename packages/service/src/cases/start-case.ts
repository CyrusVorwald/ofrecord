import { uuidv7 } from "@ofrecord/db/ids";
import {
  canonical,
  consequence,
  difference,
  emptyEvaluation,
  startCase as engineStart,
  evaluate,
  historyCommand,
} from "@ofrecord/engine";
import {
  type CaseRow,
  type CommandOutput,
  type Issue,
  type PreviewResult,
  ProcessDefinition,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/commands";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, invalidFields, notFound } from "../errors.ts";
import {
  checkFormValues,
  findIntakeForm,
  insertFormResponse,
  loadFormVersion,
} from "../forms/index.ts";
import { startable } from "../processes/index.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import {
  type AttributeDef,
  attributesOfObject,
  attributesOfProcess,
  readValues,
  recordIssues,
  setValues,
  toLiteral,
  withDefaults,
} from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one } from "../session/index.ts";
import { actorFor } from "./actor.ts";
import { confirmationText } from "./confirmation.ts";
import { caseDetail } from "./detail.ts";
import { engineContext, loadCase, refuseArchived } from "./load-state.ts";
import { persistResult } from "./persist.ts";
import { caseColumns } from "./rows.ts";

/** Carries a preview out of the transaction so it rolls back. */
class PreviewOnly extends Error {
  readonly preview: z.input<typeof PreviewResult>;
  constructor(preview: z.input<typeof PreviewResult>) {
    super("preview");
    this.preview = preview;
  }
}

type StartInput = z.output<typeof contracts.startCase.input>;

/**
 * `start-case` (docs/api-surface.md): a Record id or inline values, and an intake response id or
 * inline intake values. Inline values create the Record of the Process's Object and the response
 * to the intake Form in the same transaction; the response is the Case's first Evidence. A preview
 * runs the engine and then rolls the transaction back, so nothing is written.
 */
export const startCase = implement(contracts.startCase, {
  async handler(ctx, body): Promise<z.input<typeof CommandOutput>> {
    try {
      // A savepoint: a preview throws out of it and its writes roll back while the outer transaction stands.
      return await ctx.tx.transaction((inner) => start({ ...ctx, tx: inner }, body));
    } catch (error) {
      if (error instanceof PreviewOnly) return error.preview;
      throw error;
    }
  },
});

type Process = { id: string; object_id: string; current_version_id: string; name: string };

/**
 * The intake response: the one given, checked to answer the intake Form, or one created from
 * inline values against the intake Form's current version, with each field's problem.
 */
async function resolveIntake(
  ctx: OperationContext,
  input: StartInput,
  definition: ProcessDefinition,
) {
  const form = await findIntakeForm(ctx.tx, input.project_id, definition.intake);
  if (!form?.current_version_id)
    throw invalid(`The intake form ${definition.intake} is not available in this project.`);
  const formVersion = await loadFormVersion(ctx.tx, form.current_version_id);
  if (input.intake_form_response_id) {
    const response = await one<{ id: string; values: Record<string, unknown>; form_id: string }>(
      ctx.tx,
      sql`SELECT fr.id, fr.values, fv.form_id FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id
           WHERE fr.id = ${input.intake_form_response_id} AND fr.project_id = ${input.project_id}`,
    );
    if (!response || response.form_id !== form.id)
      throw notFound("That intake form response was not found.");
    const responseId = input.intake_form_response_id;
    return { formId: form.id, formVersion, responseId, values: response.values, issues: [] };
  }
  // The contract takes exactly one of the response and the inline values.
  const { values, issues } = checkFormValues(
    formVersion.schema,
    input.intake_values ?? {},
    "intake_values",
  );
  const responseId = await insertFormResponse(ctx, input.project_id, formVersion.id, values);
  return { formId: form.id, formVersion, responseId, values, issues };
}

/**
 * The Record: the one given, locked, of the Process's Object and in the Project or the
 * Organization; or one created from inline values over the intake fields that name an Attribute.
 * Every problem, the intake's and the new Record's, is answered at once; a Record's value that an
 * intake field gave, missing or of the wrong type, is named at that field, and so is an intake
 * answer that differs from the Record's value or the inline value of its Attribute, which the Case
 * would read in its place.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
async function resolveRecord(
  ctx: OperationContext,
  input: StartInput,
  process: Process,
  objectAttributes: AttributeDef[],
  intake: Awaited<ReturnType<typeof resolveIntake>>,
): Promise<string> {
  const fields = intake.formVersion.schema.fields;
  if (input.record_id) {
    const record = await one<{ id: string; object_id: string; project_id: string | null }>(
      ctx.tx,
      sql`SELECT id, object_id, project_id FROM records WHERE id = ${input.record_id} FOR UPDATE`,
    );
    if (
      !record ||
      record.object_id !== process.object_id ||
      (record.project_id !== null && record.project_id !== input.project_id)
    ) {
      throw notFound("That record was not found.");
    }
  }
  const held = input.record_id
    ? await readValues(ctx.tx, { record_id: input.record_id }, objectAttributes, null)
    : (input.values ?? {});
  const given: Record<string, unknown> = { ...input.values };
  for (const field of fields) {
    if (field.attribute) given[field.attribute] ??= intake.values[field.slug];
  }
  const values = withDefaults(objectAttributes, given);
  const issues: Issue[] = [...intake.issues];
  for (const issue of input.record_id ? [] : recordIssues(objectAttributes, values)) {
    const slug = issue.path[1] as string;
    // A value the reader gave and can fix; a problem with the setup stays at the value.
    const fixable =
      (input.values?.[slug] ?? null) === null &&
      objectAttributes.some((a) => a.slug === slug && !a.archived_at);
    const feeder = fixable && fields.find((f) => f.attribute === slug);
    const path = feeder ? ["intake_values", feeder.slug] : issue.path;
    if (!issues.some((i) => i.path.join() === path.join())) issues.push({ ...issue, path });
  }
  for (const field of fields) {
    const a = objectAttributes.find((x) => x.slug === field.attribute);
    const answer = intake.values[field.slug];
    // An inline value given beside the answer, or the given Record's, whether set or not.
    const named = input.record_id || (held[a?.slug ?? ""] ?? null) !== null;
    if (!a || answer == null || !named || issues.some((i) => i.path.join() === `values,${a.slug}`))
      continue;
    if (canonical(toLiteral(a, answer)) !== canonical(toLiteral(a, held[a.slug] ?? null)))
      issues.push({
        path: ["intake_values", field.slug],
        message: `This differs from the record's ${a.name}.`,
      });
  }
  if (issues.length) throw invalidFields(issues);
  if (input.record_id) return input.record_id;
  const recordId = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO records (id, organization_id, project_id, object_id, created_at, created_by_actor_id) VALUES (${recordId}, ${ctx.session.organizationId}, ${input.project_id}, ${process.object_id}, ${ctx.now}, ${ctx.actor.id})`,
  );
  await setValues(
    ctx.tx,
    { ...scopeOf(ctx), channel: ctx.channel, projectId: input.project_id },
    { record_id: recordId },
    objectAttributes,
    values,
  );
  return recordId;
}

/**
 * The Case row, numbered next in its Project, under the Process's current version, titled by its
 * Record's display name now.
 */
async function insertCase(
  ctx: OperationContext,
  input: { projectId: string; process: Process; recordId: string; responseId: string },
): Promise<CaseRow> {
  const numbered = await one<{ number: number }>(
    ctx.tx,
    sql`UPDATE projects SET next_case_number = next_case_number + 1 WHERE id = ${input.projectId} RETURNING next_case_number - 1 AS number`,
  );
  if (!numbered) throw notFound("That project was not found.");
  const caseId = uuidv7();
  const row = { record_id: input.recordId, number: numbered.number };
  const title = (await recordDisplayNames(ctx.tx, [row], null))(row);
  return exactlyOne<CaseRow>(
    ctx.tx,
    sql`INSERT INTO cases (id, organization_id, project_id, process_id, process_version_id, record_id, intake_form_response_id, number, title, version, started_at, created_by_actor_id)
        VALUES (${caseId}, ${ctx.session.organizationId}, ${input.projectId}, ${input.process.id}, ${input.process.current_version_id}, ${input.recordId}, ${input.responseId}, ${numbered.number}, ${title}, 0, ${ctx.now}, ${ctx.actor.id})
        RETURNING ${caseColumns}`,
    "case",
  );
}

async function start(
  ctx: OperationContext,
  input: StartInput,
): Promise<z.input<typeof CommandOutput>> {
  ctx.require("project.write", input.project_id);
  await refuseArchived(ctx.tx, input.project_id, "FOR KEY SHARE");
  const process = await one<Process & { definition: unknown }>(
    ctx.tx,
    sql`SELECT p.id, p.object_id, p.current_version_id, p.name, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.id = ${input.process_id} AND p.project_id = ${input.project_id} AND ${startable}`,
  );
  if (!process) throw notFound("That process was not found, or cannot start cases yet.");
  const definition = ProcessDefinition.parse(process.definition);
  const objectAttributes = await attributesOfObject(ctx.tx, process.object_id);
  const processAttributes = await attributesOfProcess(ctx.tx, process.id);

  const intake = await resolveIntake(ctx, input, definition);
  const recordId = await resolveRecord(ctx, input, process, objectAttributes, intake);

  const attributes: AttributeDef[] = [...objectAttributes, ...processAttributes];
  const recordValues = await readValues(ctx.tx, { record_id: recordId }, objectAttributes, null);
  const facts = Object.fromEntries(
    attributes.map((a) => [a.slug, toLiteral(a, recordValues[a.slug] ?? null)]),
  );
  const { policies, eligibility, names } = await engineContext(
    ctx.tx,
    input.project_id,
    ctx.actor.id,
    definition,
    attributes,
    [],
  );
  const actor = actorFor(ctx, input.project_id);
  const started = engineStart(
    {
      definition,
      facts,
      intake: { formId: intake.formId, formResponseId: intake.responseId, evidenceId: uuidv7() },
      policies,
      eligibility,
      names,
    },
    actor,
    ctx.now,
  );
  if (ctx.dryRun) {
    // Read for the actor who previews, whom it calls "you", as a command's preview is.
    const after = evaluate(started.state, ctx.now, undefined, actor.id);
    throw new PreviewOnly({
      dry_run: true,
      before: emptyEvaluation,
      after,
      difference: difference(emptyEvaluation, after),
      confirmation: confirmationText(contracts.startCase.confirmation, {
        process: process.name,
        difference: consequence(emptyEvaluation, after, { caseName: "the case" }),
      }),
    });
  }

  const row = await insertCase(ctx, {
    projectId: input.project_id,
    process,
    recordId,
    responseId: intake.responseId,
  });
  const historyId = uuidv7();
  const persisted = await persistResult({
    ctx,
    loaded: { row, projectId: input.project_id, requirementRowIds: new Map() },
    result: started,
    historyId,
    processVersionId: row.process_version_id,
    command: historyCommand("start-case"),
    ...(ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
    // A new Case has no earlier entry and no reader until this commits: the request's instant.
    now: ctx.now,
  });
  // The new Case as `get-case` reads it, from this transaction.
  const detail = await caseDetail(ctx, {
    loaded: await loadCase(ctx.tx, { caseId: row.id }),
    asOf: null,
    at: ctx.now,
  });
  // The events last, as a command writes them (persist.ts, `Persisted.emit`).
  await persisted.emit();
  return {
    ...detail,
    history_id: historyId,
    xid: persisted.xid,
    difference: difference(emptyEvaluation, detail.evaluation),
  };
}
