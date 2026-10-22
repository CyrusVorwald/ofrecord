import { uuidv7 } from "@ofrecord/db/ids";
import {
  canonical,
  consequence,
  startCase as engineStart,
  historyCommand,
  intakeDiffers,
  refusals,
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
import {
  holdUnderLock,
  overridesConfirmed,
  prepareHold,
  type Refuse,
  type RunsInput,
} from "../checks/hold.ts";
import { invalid, invalidFields, notFound, refused } from "../errors.ts";
import {
  checkFormValues,
  findIntakeForm,
  insertFormResponse,
  loadFormVersion,
} from "../forms/index.ts";
import { calendarJson, calendarOf } from "../organization/calendar.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import {
  type AttributeDef,
  attributesOfObject,
  attributesOfProcess,
  foreignRecordIssues,
  readValues,
  recordIssues,
  setValues,
  toLiteral,
  withDefaults,
} from "../records/values.ts";
import { inSavepoint } from "../registry/context.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { clearIntake } from "../unsent/index.ts";
import { checkCallback, createCallback } from "../webhooks/callbacks.ts";
import { actorFor } from "./actor.ts";
import { refusedWithAudit } from "./command.ts";
import { confirmationText } from "./confirmation.ts";
import { caseDetail } from "./detail.ts";
import { engineContext, loadCase } from "./load-state.ts";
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
 * runs the engine and then rolls the transaction back, so nothing is written. The intake Form's
 * `require` Checks hold it (checks/hold.ts): their runs are asked for before the transaction, and
 * those it rested on join the new Case.
 */
export const startCase = implement(contracts.startCase, {
  // The intake Checks of a start that could be made now are asked for before the transaction.
  prepare: (deps, caller, input) =>
    prepareHold(deps, caller, "start-case", input, async (ctx) => {
      const { definition } = await startableProcess(ctx, input);
      const intake = await readIntake(ctx, input, definition);
      return intake.issues.length ? null : intakeScope(input, definition.intake, intake.values);
    }),
  async handler(ctx, body): Promise<z.input<typeof CommandOutput>> {
    try {
      // A savepoint: a preview throws out of it and its writes roll back while the outer transaction stands.
      return await inSavepoint(ctx, (inner) => start(inner, body));
    } catch (error) {
      if (error instanceof PreviewOnly) return error.preview;
      throw error;
    }
  },
});

type Process = { id: string; object_id: string; current_version_id: string; name: string };

/** What `start-case` puts in scope of its Checks: its intake Form's Checks over the intake values. */
const intakeScope = (
  input: StartInput,
  form: string,
  values: Record<string, unknown>,
): RunsInput => ({
  project_id: input.project_id,
  process_id: input.process_id,
  form,
  values,
});

/** The Process to start, current and startable, which the caller may start a case of. */
async function startableProcess(ctx: OperationContext, input: StartInput) {
  ctx.require("project.write", input.project_id);
  // Shared with `archive-process`'s lock, so no case starts under a process as it is archived.
  const process = await one<Process & { definition: unknown; archived_at: Date | null }>(
    ctx.tx,
    sql`SELECT p.id, p.object_id, p.current_version_id, p.name, p.archived_at, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.id = ${input.process_id} AND p.project_id = ${input.project_id} FOR SHARE OF p`,
  );
  if (!process) throw notFound("That process was not found, or cannot start cases yet.");
  if (process.archived_at) throw refused(refusals.processArchived(process.name));
  return { process, definition: ProcessDefinition.parse(process.definition) };
}

/**
 * The intake response as read: the one given, checked to answer the intake Form, or the inline
 * values checked against the intake Form's current version, with each field's problem.
 */
async function readIntake(ctx: OperationContext, input: StartInput, definition: ProcessDefinition) {
  const form = await findIntakeForm(ctx.tx, input.project_id, definition.intake);
  if (!form?.current_version_id) throw invalid("This process has no intake form in this project.");
  const formVersion = await loadFormVersion(ctx.tx, form.current_version_id);
  if (input.intake_form_response_id) {
    const response = await one<{ id: string; values: Record<string, unknown>; form_id: string }>(
      ctx.tx,
      sql`SELECT fr.id, fr.values, fv.form_id FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id
           WHERE fr.id = ${input.intake_form_response_id} AND fr.project_id = ${input.project_id}`,
    );
    if (!response || response.form_id !== form.id)
      throw notFound("That intake form response was not found.");
    const responseId: string | undefined = input.intake_form_response_id;
    return { formId: form.id, formVersion, responseId, values: response.values, issues: [] };
  }
  // The contract takes exactly one of the response and the inline values.
  const { values, issues } = checkFormValues(
    formVersion.schema,
    input.intake_values ?? {},
    "intake_values",
  );
  return { formId: form.id, formVersion, responseId: undefined, values, issues };
}

/** The intake response: the one given, or one created from the inline values. */
async function resolveIntake(
  ctx: OperationContext,
  input: StartInput,
  definition: ProcessDefinition,
) {
  const intake = await readIntake(ctx, input, definition);
  const responseId =
    intake.responseId ??
    (await insertFormResponse(ctx, input.project_id, intake.formVersion.id, intake.values)).id;
  return { ...intake, responseId };
}

/**
 * The Record: the one given, locked, of the Process's Object and in the Project or the
 * Organization; or one created from inline values over the intake fields that name an Attribute.
 * Every problem, the intake's and the new Record's, is answered at once; a Record's value that an
 * intake field gave, missing, of the wrong type, or a record of another Object, is named at that
 * field, and so is an intake answer that differs from the Record's value or the inline value of its
 * Attribute, which the Case would read in its place.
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
  const recordProblems = input.record_id
    ? []
    : [
        ...recordIssues(objectAttributes, values),
        ...(await foreignRecordIssues(ctx.tx, objectAttributes, values)),
      ];
  for (const issue of recordProblems) {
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
        message: intakeDiffers(a.name),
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
  input: {
    projectId: string;
    process: Process;
    recordId: string;
    responseId: string;
    externalRef: StartInput["external_ref"];
    requestedFor: string | null;
  },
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
    // The Organization's calendar as it stands, kept with the case (docs/process-definition.md, Deadlines).
    sql`INSERT INTO cases (id, organization_id, project_id, process_id, process_version_id, record_id, intake_form_response_id, number, title, version, started_at, calendar,
          external_source, external_id, external_url, external_app, requested_for_actor_id, created_by_actor_id)
        VALUES (${caseId}, ${ctx.session.organizationId}, ${input.projectId}, ${input.process.id}, ${input.process.current_version_id}, ${input.recordId}, ${input.responseId}, ${numbered.number}, ${title}, 0, ${ctx.now},
          ${calendarJson(ctx.session.organizationId)},
          ${input.externalRef?.source ?? null}, ${input.externalRef?.id ?? null}, ${input.externalRef?.url ?? null},
          ${input.externalRef ? (ctx.app?.slug ?? null) : null}, ${input.requestedFor}, ${ctx.actor.id})
        RETURNING ${caseColumns}`,
    "case",
  );
}

/**
 * The Member an App files a Case for (wave 5 exploratory X-S8), or null: only an App names one,
 * and it must be an active Member of the Organization, whom the Case's Role pools then ask as
 * its starter.
 */
async function requestedForOf(
  ctx: OperationContext,
  actorId: string | undefined,
): Promise<string | null> {
  if (actorId === undefined) return null;
  const refused = (message: string) => invalidFields([{ path: ["requested_for"], message }]);
  if (!ctx.app) throw refused("Only an app files a case for someone else.");
  const member = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT m.id FROM members m WHERE m.actor_id = ${actorId}::uuid AND m.status = 'active'`,
  );
  if (!member) throw refused("Name a member of the organization.");
  return actorId;
}

async function start(
  ctx: OperationContext,
  input: StartInput,
): Promise<z.input<typeof CommandOutput>> {
  const { process, definition } = await startableProcess(ctx, input);
  // A source system that retries gets the Case its first request started (ADR 0014, section 3).
  const earlier = input.external_ref && !ctx.dryRun ? await startedBefore(ctx, input) : undefined;
  if (earlier) return earlier;
  const expiresAt = input.callback ? await checkCallback(ctx, input.callback) : undefined;
  const requestedFor = await requestedForOf(ctx, input.requested_for);
  const objectAttributes = await attributesOfObject(ctx.tx, process.object_id);
  const processAttributes = await attributesOfProcess(ctx.tx, process.id);

  const intake = await resolveIntake(ctx, input, definition);
  const recordId = await resolveRecord(ctx, input, process, objectAttributes, intake);

  const attributes: AttributeDef[] = [...objectAttributes, ...processAttributes];
  const recordValues = await readValues(ctx.tx, { record_id: recordId }, objectAttributes, null);
  const facts = Object.fromEntries(
    attributes.map((a) => [a.slug, toLiteral(a, recordValues[a.slug] ?? null)]),
  );
  const context = await engineContext(
    ctx.tx,
    input.project_id,
    requestedFor ?? ctx.actor.id,
    definition,
    attributes,
    [],
    { facts, links: ctx.defaults.external_participant_links },
  );
  const actor = actorFor(ctx, input.project_id);
  const calendar = await calendarOf(ctx.tx, { organizationId: ctx.session.organizationId });
  const started = engineStart(
    {
      definition,
      facts,
      intake: { formId: intake.formId, formResponseId: intake.responseId, evidenceId: uuidv7() },
      requestedFor,
      ...context,
      ...(calendar ? { calendar } : {}),
    },
    actor,
    ctx.now,
    // Read for the actor who previews, whom it calls "you", as a command's preview is.
    ctx.dryRun ? actor.id : undefined,
  );
  if (ctx.dryRun) {
    const { before, after, difference } = started;
    throw new PreviewOnly({
      dry_run: true,
      before,
      after,
      difference,
      confirmation: confirmationText(contracts.startCase.confirmation, {
        process: process.name,
        difference: consequence(before, after, { caseName: "the case" }),
        overrides: await overridesConfirmed(ctx.tx, input.check_overrides),
      }),
    });
  }
  const refuse: Refuse = (refusal, details) =>
    refusedWithAudit(ctx, { kind: "process", id: process.id }, "start-case", refusal, details);
  const scope = intakeScope(input, definition.intake, intake.values);
  const checks = await holdUnderLock(ctx, scope, input.check_overrides, refuse);

  const row = await insertCase(ctx, {
    projectId: input.project_id,
    process,
    recordId,
    responseId: intake.responseId,
    externalRef: input.external_ref,
    requestedFor,
  });
  // The intake runs the start rested on join the Case they were asked for, unless another start
  // from the same draft took one first, which then asks again.
  const joined = await rows<{ id: string }>(
    ctx.tx,
    sql`UPDATE check_runs SET case_id = ${row.id} WHERE id = ANY(${uuidArray(checks?.counted ?? [])}) AND case_id IS NULL RETURNING id`,
  );
  if (checks?.runIds.some((id) => !joined.some((r) => r.id === id)))
    throw refuse(refusals.checkStale());
  const historyId = uuidv7();
  const xid = await persistResult({
    ctx,
    loaded: { row, projectId: input.project_id, requirementRowIds: new Map() },
    result: started,
    historyId,
    processVersionId: row.process_version_id,
    command: historyCommand("start-case"),
    ...(ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
    // A new Case has no earlier entry and no reader until this commits: the request's instant.
    now: ctx.now,
    checks,
  });
  // The starter's intake form kept unsent is spent, as a sent comment's words are (wave 7, CP-5).
  await clearIntake(ctx, process.id);
  // The new Case as `get-case` reads it, from this transaction.
  const detail = await caseDetail(ctx, {
    loaded: await loadCase(ctx, { caseId: row.id }),
    asOf: null,
    at: ctx.now,
  });
  const callback =
    input.callback && expiresAt
      ? await createCallback(ctx, {
          caseId: row.id,
          projectId: input.project_id,
          url: input.callback.url,
          expiresAt,
        })
      : undefined;
  return {
    ...detail,
    history_id: historyId,
    xid,
    difference: started.difference,
    ...(callback ? { callback } : {}),
  };
}

/** Nothing changed: the difference an answer for a Case that already existed carries. */
const unchanged = {
  introduced: [],
  withdrawn: [],
  needsReconfirmation: [],
  remainsValid: [],
  reopened: [],
  milestonesReached: [],
  milestonesLost: [],
  sentences: [],
};

/**
 * The Case an earlier `start-case` with the same External reference started, from the same App or,
 * for a person, from anyone in the Organization: answered as it stands, recording nothing more.
 * One in a Project the caller cannot read is not found, never another's.
 */
async function startedBefore(ctx: OperationContext, input: StartInput) {
  const ref = input.external_ref as NonNullable<StartInput["external_ref"]>;
  const found = await one<{ id: string; project_id: string }>(
    ctx.tx,
    sql`SELECT id, project_id FROM cases
         WHERE coalesce(external_app, '') = ${ctx.app?.slug ?? ""}
           AND external_source = ${ref.source} AND external_id = ${ref.id}`,
  );
  if (!found) return undefined;
  if (found.project_id !== input.project_id)
    throw invalid(`That reference already started a case in another project.`, [
      {
        path: ["external_ref", "id"],
        message: "That reference already started a case in another project.",
      },
    ]);
  const detail = await caseDetail(ctx, {
    loaded: await loadCase(ctx, { caseId: found.id }),
    asOf: null,
    at: ctx.now,
  });
  return { ...detail, history_id: null, xid: null, difference: unchanged };
}
