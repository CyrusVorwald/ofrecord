import { uuidv7 } from "@ofrecord/db/ids";
import {
  difference,
  emptyEvaluation,
  startCase as engineStart,
  evaluate,
  historyCommand,
} from "@ofrecord/engine";
import { ProcessDefinition, StartCase } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { z as zod } from "zod";
import { invalid, notFound } from "../errors.ts";
import { checkFormValues, loadFormVersion } from "../forms/index.ts";
import {
  type AttributeDef,
  attributesOfObject,
  attributesOfProcess,
  readValues,
  requireValues,
  setValues,
  toLiteral,
} from "../records/values.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { actorFor } from "./actor.ts";
import { confirmationText } from "./confirmation.ts";
import { engineContext } from "./load-state.ts";
import { currentXid, persistResult } from "./persist.ts";
import { type CaseRow, CommandOutput, caseColumns, type PreviewResult } from "./rows.ts";

/**
 * `start-case` (docs/api-surface.md): a Record id or inline values, and an intake response id or
 * inline intake values. Inline values create the Record of the Process's Object and the response
 * to the intake Form in the same transaction; the response is the Case's first Evidence. A preview
 * runs the engine and then rolls the transaction back, so nothing is written.
 */
const confirmation = "Start a case under {process}. {difference}";

/** Carries a preview out of the transaction so it rolls back. */
class PreviewOnly extends Error {
  readonly preview: z.input<typeof PreviewResult>;
  constructor(preview: z.input<typeof PreviewResult>) {
    super("preview");
    this.preview = preview;
  }
}

const startInput = zod.object({ project_id: zod.string() }).extend(StartCase.shape);

export const startCase = defineOperation({
  name: "start-case",
  group: "cases",
  kind: "command",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/cases",
  input: startInput,
  output: CommandOutput,
  status: 201,
  permissions: ["project.write"],
  confirmation,
  phase: 1,
  description:
    "Starts a case from a record and an intake form response, or from inline values that create both.",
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

type Process = { id: string; object_id: string; current_version_id: string | null; name: string };

/**
 * The intake response: the one given, checked to answer the intake Form, or one created from
 * inline values against the intake Form's current version.
 */
async function resolveIntake(
  ctx: OperationContext,
  input: z.output<typeof startInput>,
  definition: ProcessDefinition,
) {
  const form = await one<{ id: string; current_version_id: string | null }>(
    ctx.tx,
    sql`SELECT id, current_version_id FROM forms WHERE slug = ${definition.intake} AND archived_at IS NULL AND (project_id IS NULL OR project_id = ${input.project_id})
         ORDER BY project_id NULLS LAST LIMIT 1`,
  );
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
    return {
      formId: form.id,
      formVersion,
      responseId: input.intake_form_response_id,
      values: response.values,
    };
  }
  if (!input.intake_values) throw invalid("Give an intake form response or intake values.");
  const values = checkFormValues(formVersion.schema, input.intake_values);
  const responseId = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO form_responses (id, organization_id, project_id, form_version_id, values, submitted_by_actor_id, channel, submitted_at, created_by_actor_id)
        VALUES (${responseId}, ${ctx.session.organizationId}, ${input.project_id}, ${formVersion.id}, ${jsonb(values)}, ${ctx.actor.id}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
  );
  return { formId: form.id, formVersion, responseId, values };
}

/**
 * The Record: the one given, locked, of the Process's Object and in the Project or the
 * Organization; or one created from inline values plus the intake fields that name an Attribute.
 */
async function resolveRecord(
  ctx: OperationContext,
  input: z.output<typeof startInput>,
  process: Process,
  objectAttributes: AttributeDef[],
  intake: Awaited<ReturnType<typeof resolveIntake>>,
): Promise<string> {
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
    return input.record_id;
  }
  const seeded: Record<string, unknown> = {};
  for (const field of intake.formVersion.schema.fields) {
    if (field.attribute && intake.values[field.slug] !== undefined)
      seeded[field.attribute] = intake.values[field.slug];
  }
  const values = { ...seeded, ...(input.values ?? {}) };
  requireValues(objectAttributes, values);
  const recordId = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id) VALUES (${recordId}, ${ctx.session.organizationId}, ${input.project_id}, ${process.object_id}, ${ctx.actor.id})`,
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

/** The Case row, numbered next in its Project, under the Process's current version. */
async function insertCase(
  ctx: OperationContext,
  input: { projectId: string; process: Process; recordId: string; responseId: string },
): Promise<string> {
  const numbered = await one<{ number: number }>(
    ctx.tx,
    sql`UPDATE projects SET next_case_number = next_case_number + 1 WHERE id = ${input.projectId} RETURNING next_case_number - 1 AS number`,
  );
  if (!numbered) throw notFound("That project was not found.");
  const caseId = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO cases (id, organization_id, project_id, process_id, process_version_id, record_id, intake_form_response_id, number, version, started_at, created_by_actor_id)
        VALUES (${caseId}, ${ctx.session.organizationId}, ${input.projectId}, ${input.process.id}, ${input.process.current_version_id}, ${input.recordId}, ${input.responseId}, ${numbered.number}, 0, ${ctx.now}, ${ctx.actor.id})`,
  );
  return caseId;
}

async function start(
  ctx: OperationContext,
  input: z.output<typeof startInput>,
): Promise<z.input<typeof CommandOutput>> {
  ctx.require("project.write", input.project_id);
  const process = await one<Process>(
    ctx.tx,
    sql`SELECT id, object_id, current_version_id, name FROM processes WHERE id = ${input.process_id} AND project_id = ${input.project_id} AND archived_at IS NULL`,
  );
  if (!process) throw notFound("That process was not found.");
  if (!process.current_version_id)
    throw invalid("The process has no version to start a case under.");
  const version = await one<{ id: string; definition: unknown }>(
    ctx.tx,
    sql`SELECT id, definition FROM process_versions WHERE id = ${process.current_version_id}`,
  );
  const definition = ProcessDefinition.parse(version?.definition);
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
    const diff = difference(emptyEvaluation, started.evaluation);
    throw new PreviewOnly({
      dry_run: true,
      before: emptyEvaluation,
      after: started.evaluation,
      difference: diff,
      confirmation: confirmationText(confirmation, { process: process.name }, diff),
    });
  }

  const caseId = await insertCase(ctx, {
    projectId: input.project_id,
    process,
    recordId,
    responseId: intake.responseId,
  });
  const loadRow = () =>
    exactlyOne<CaseRow>(ctx.tx, sql`SELECT ${caseColumns} FROM cases WHERE id = ${caseId}`, "case");
  const row = await loadRow();
  const historyId = uuidv7();
  await persistResult({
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
  const evaluation = evaluate(started.state, ctx.now, actor);
  return {
    case: await loadRow(),
    evaluation,
    history_id: historyId,
    xid: await currentXid(ctx.tx, historyId),
    difference: difference(emptyEvaluation, evaluation),
  };
}
