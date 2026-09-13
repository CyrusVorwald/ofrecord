import { uuidv7 } from "@ofrecord/db/ids";
import { difference, startCase as engineStart, evaluate } from "@ofrecord/engine";
import { type Evaluation, ProcessDefinition, StartCase } from "@ofrecord/schemas";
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
  setValues,
  toLiteral,
} from "../records/values.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { confirmationText } from "./confirmation.ts";
import { allRequirements, resolveEligibility } from "./eligibility.ts";
import { loadNames, loadPolicies } from "./load-state.ts";
import { currentXid, persistResult } from "./persist.ts";
import { type CaseRow, CommandOutput, caseColumns, type PreviewResult } from "./rows.ts";

/**
 * `start-case` (docs/api-surface.md): a Record id or inline values, and an intake response id or
 * inline intake values. Inline values create the Record of the Process's Object and the response
 * to the intake Form in the same transaction; the response is the Case's first Evidence. A preview
 * runs the engine and then rolls the transaction back, so nothing is written.
 */
const confirmation = "Start a case under {process}. {difference}";
const nothing: Evaluation = {
  requirements: [],
  stages: [],
  milestones: [],
  blockers: [],
  actions: [],
};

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

async function start(
  ctx: OperationContext,
  input: z.output<typeof startInput>,
): Promise<z.input<typeof CommandOutput>> {
  ctx.require("project.write", input.project_id);
  const process = await one<{
    id: string;
    object_id: string;
    current_version_id: string | null;
    name: string;
  }>(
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
  const org = ctx.session.organizationId;

  // The intake response: given, or created from inline values against the intake Form's current version.
  const form = await one<{ id: string; current_version_id: string | null }>(
    ctx.tx,
    sql`SELECT id, current_version_id FROM forms WHERE slug = ${definition.intake} AND archived_at IS NULL AND (project_id IS NULL OR project_id = ${input.project_id})
         ORDER BY project_id NULLS LAST LIMIT 1`,
  );
  if (!form?.current_version_id)
    throw invalid(`The intake form ${definition.intake} is not available in this project.`);
  let formResponseId = input.intake_form_response_id;
  let intakeValues: Record<string, unknown> = {};
  const formVersion = await loadFormVersion(ctx.tx, form.current_version_id);
  if (formResponseId) {
    const response = await one<{ id: string; values: Record<string, unknown>; form_id: string }>(
      ctx.tx,
      sql`SELECT fr.id, fr.values, fv.form_id FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id
           WHERE fr.id = ${formResponseId} AND fr.project_id = ${input.project_id}`,
    );
    if (!response || response.form_id !== form.id)
      throw notFound("That intake form response was not found.");
    intakeValues = response.values;
  } else if (input.intake_values) {
    intakeValues = checkFormValues(formVersion.schema, input.intake_values);
    formResponseId = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO form_responses (id, organization_id, project_id, form_version_id, values, submitted_by_actor_id, channel, submitted_at, created_by_actor_id)
          VALUES (${formResponseId}, ${org}, ${input.project_id}, ${formVersion.id}, ${jsonb(intakeValues)}, ${ctx.actor.id}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
    );
  } else {
    throw invalid("Give an intake form response or intake values.");
  }

  // The Record: given, or created from inline values plus the intake fields that name an Attribute.
  let recordId = input.record_id;
  if (recordId) {
    const record = await one<{ id: string; object_id: string; project_id: string | null }>(
      ctx.tx,
      sql`SELECT id, object_id, project_id FROM records WHERE id = ${recordId} FOR UPDATE`,
    );
    if (
      !record ||
      record.object_id !== process.object_id ||
      (record.project_id !== null && record.project_id !== input.project_id)
    ) {
      throw notFound("That record was not found.");
    }
  } else {
    const seeded: Record<string, unknown> = {};
    for (const field of formVersion.schema.fields) {
      if (field.attribute && intakeValues[field.slug] !== undefined)
        seeded[field.attribute] = intakeValues[field.slug];
    }
    const values = { ...seeded, ...(input.values ?? {}) };
    for (const a of objectAttributes) {
      if (
        a.is_required &&
        !a.archived_at &&
        (values[a.slug] === undefined || values[a.slug] === null)
      )
        throw invalid(`${a.name} is required.`);
    }
    recordId = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id) VALUES (${recordId}, ${org}, ${input.project_id}, ${process.object_id}, ${ctx.actor.id})`,
    );
    await setValues(ctx.tx, {
      organizationId: org,
      projectId: input.project_id,
      owner: { record_id: recordId },
      attributes: objectAttributes,
      values,
      actorId: ctx.actor.id,
      channel: ctx.channel,
      now: ctx.now,
    });
  }

  const attributes: AttributeDef[] = [...objectAttributes, ...processAttributes];
  const recordValues = await readValues(ctx.tx, { record_id: recordId }, objectAttributes, null);
  const facts = Object.fromEntries(
    attributes.map((a) => [a.slug, toLiteral(a, recordValues[a.slug] ?? null)]),
  );
  const requirements = allRequirements(definition, []);
  const policies = await loadPolicies(ctx.tx, input.project_id, requirements);
  const eligibility = await resolveEligibility(ctx.tx, input.project_id, requirements);
  const names = await loadNames(ctx.tx, { attributes, documentNames: {}, policies, requirements });
  const actor = {
    id: ctx.actor.id,
    kind: ctx.actor.kind,
    permissions: [...ctx.permissions.project(input.project_id)],
  };
  const started = engineStart(
    {
      definition,
      facts,
      intake: { formId: form.id, formResponseId, evidenceId: uuidv7() },
      policies,
      eligibility,
      names,
    },
    actor,
    ctx.now,
  );
  if (ctx.dryRun) {
    const diff = difference(nothing, started.evaluation);
    throw new PreviewOnly({
      dry_run: true,
      before: nothing,
      after: started.evaluation,
      difference: diff,
      confirmation: confirmationText(confirmation, { process: process.name }, diff),
    });
  }

  const numbered = await one<{ number: number }>(
    ctx.tx,
    sql`UPDATE projects SET next_case_number = next_case_number + 1 WHERE id = ${input.project_id} RETURNING next_case_number - 1 AS number`,
  );
  if (!numbered) throw notFound("That project was not found.");
  const caseId = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO cases (id, organization_id, project_id, process_id, process_version_id, record_id, intake_form_response_id, number, version, started_at, created_by_actor_id)
        VALUES (${caseId}, ${org}, ${input.project_id}, ${process.id}, ${version?.id}, ${recordId}, ${formResponseId}, ${numbered.number}, 0, ${ctx.now}, ${ctx.actor.id})`,
  );
  const row = (await one<CaseRow>(
    ctx.tx,
    sql`SELECT ${caseColumns} FROM cases WHERE id = ${caseId}`,
  )) as CaseRow;
  const historyId = uuidv7();
  await persistResult({
    ctx,
    loaded: {
      row,
      projectId: input.project_id,
      definition,
      versionNumber: 0,
      processObjectId: process.object_id,
      attributes,
      state: started.state,
      requirementRowIds: new Map(),
    },
    result: started,
    sequence: 1,
    historyId,
    processVersionId: row.process_version_id,
    command: "start_case",
    after: started.evaluation,
    before: nothing,
    ...(ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
  });
  const fresh = (await one<CaseRow>(
    ctx.tx,
    sql`SELECT ${caseColumns} FROM cases WHERE id = ${caseId}`,
  )) as CaseRow;
  const evaluation = evaluate(started.state, ctx.now, actor);
  return {
    case: fresh,
    evaluation,
    history_id: historyId,
    xid: await currentXid(ctx.tx, historyId),
    difference: difference(nothing, evaluation),
  };
}
