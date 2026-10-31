import { uuidv7 } from "@ofrecord/db/ids";
import {
  canonical,
  consequence,
  startCase as engineStart,
  historyCommand,
  intakeDiffers,
  refusals,
  sentTo,
} from "@ofrecord/engine";
import {
  type CaseRow,
  type CommandOutput,
  type Evaluation,
  type Issue,
  type PreviewResult,
  type ProcessDefinition,
  StoredProcessDefinition,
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
import { valueCheckOptions } from "../value-era.ts";
import { checkCallback, createCallback } from "../webhooks/callbacks.ts";
import { actorFor } from "./actor.ts";
import { bindThenDecide } from "./bind-files.ts";
import { refusedWithAudit } from "./command.ts";
import { confirmationText } from "./confirmation.ts";
import { caseDetail } from "./detail.ts";
import { engineContext, loadCase } from "./load-state.ts";
import { persistResult } from "./persist.ts";
import { caseColumns } from "./rows.ts";
import {
  askedOfStarter,
  type FileReads,
  keptSources,
  prepareStartFiles,
  previewFiles,
  submitting,
} from "./start-files.ts";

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
  // The intake Checks of a start that could be made now are asked for before the transaction, and
  // its files read and the Checks that may hold their submit asked for (wave 7).
  async prepare(deps, caller, input) {
    await prepareHold(deps, caller, "start-case", input, async (ctx) => {
      const { definition } = await startableProcess(ctx, input);
      const intake = await readIntake(ctx, input, definition);
      return intake.issues.length ? null : intakeScope(input, definition.intake, intake.values);
    });
    return prepareStartFiles(deps, caller, input);
  },
  async handler(ctx, body, reads): Promise<z.input<typeof CommandOutput>> {
    try {
      // A savepoint: a preview throws out of it and its writes roll back while the outer transaction stands.
      return await inSavepoint(ctx, (inner) => start(inner, body, reads));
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
  // Locked alone: a start that waited for a save re-reads only the locked row, so its current
  // version is read by the next statement, which starts once the lock is held (runtime R1-4).
  const process = await one<Process & { archived_at: Date | null }>(
    ctx.tx,
    sql`SELECT id, object_id, current_version_id, name, archived_at FROM processes
         WHERE id = ${input.process_id} AND project_id = ${input.project_id} FOR SHARE`,
  );
  const version = process?.current_version_id
    ? await one<{ definition: unknown }>(
        ctx.tx,
        sql`SELECT definition FROM process_versions WHERE id = ${process.current_version_id}`,
      )
    : null;
  if (!process || !version)
    throw notFound("That process was not found, or cannot start cases yet.");
  if (process.archived_at) throw refused(refusals.processArchived(process.name));
  return { process, definition: StoredProcessDefinition.parse(version.definition) };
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
    valueCheckOptions(),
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
  // Where a value came from when the person took it from a file, kept only when true (wave 7).
  const sources = await keptSources(
    ctx,
    intake.formVersion.schema,
    intake.values,
    input.intake_sources,
    (input.files ?? []).map((f) => f.file_id),
  );
  const responseId =
    intake.responseId ??
    (await insertFormResponse(ctx, input.project_id, intake.formVersion.id, intake.values, sources))
      .id;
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
      // A Record an import's Undo archived is gone, as every read but its history says (eow-c C1).
      sql`SELECT id, object_id, project_id FROM records WHERE id = ${input.record_id} AND archived_at IS NULL FOR UPDATE`,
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
  const values = withDefaults(objectAttributes, given, valueCheckOptions());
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
    sql`INSERT INTO records (id, organization_id, project_id, object_id, created_at, updated_at, created_by_actor_id) VALUES (${recordId}, ${ctx.session.organizationId}, ${input.project_id}, ${process.object_id}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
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
  reads: FileReads = new Map(),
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
  if (ctx.dryRun) throw await previewOnly(ctx, { input, started, actor, process });
  const refuse: Refuse = (refusal, details) =>
    refusedWithAudit(ctx, { kind: "process", id: process.id }, "start-case", refusal, details);
  const scope = intakeScope(input, definition.intake, intake.values);
  // A reason given for a file's Check is the submit's; the start's are the intake Form's own.
  const overrides = await splitOverrides(ctx, input.check_overrides);
  const checks = await holdUnderLock(ctx, scope, overrides.intake, refuse);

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
  // Its files bound and its submission decided, in this same transaction (wave 7).
  const submitted = await fileAndSubmit(ctx, {
    input,
    caseId: row.id,
    process,
    reads,
    refuse,
    overrides,
    after: started.after,
  });
  // The new Case as `get-case` reads it, from this transaction, read once.
  const loaded = await loadCase(ctx, { caseId: row.id });
  const detail = await caseDetail(ctx, { loaded, asOf: null, at: ctx.now });
  const sent = sentAfter(ctx, submitted, loaded, input.project_id);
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
    ...(sent !== undefined ? { sent } : {}),
  };
}

/**
 * A start's dry run: what starting does, and, with files and a submit, binding and submitting them
 * too, in the engine alone, so its confirmation says whom the case goes to (wave 7).
 */
async function previewOnly(
  ctx: OperationContext,
  at: {
    input: StartInput;
    started: ReturnType<typeof engineStart>;
    actor: ReturnType<typeof actorFor>;
    process: { name: string };
  },
): Promise<PreviewOnly> {
  const { input, started, actor } = at;
  const { before } = started;
  const filed =
    input.files?.length || input.submit ? previewFiles(started, input, actor, ctx.now) : null;
  const { after, difference } = filed ?? started;
  return new PreviewOnly({
    dry_run: true,
    before,
    after,
    difference,
    confirmation: confirmationText(contracts.startCase.confirmation, {
      process: at.process.name,
      difference: consequence(before, after, { caseName: "the case" }),
      overrides: await overridesConfirmed(ctx.tx, input.check_overrides),
    }),
  });
}

/**
 * A reason given to submit past a held Check, split by what it answers: the start's own, a run on
 * the intake Form, or the submit's, a run on a file (wave 7). A reason naming no run stays with the
 * start, which says it rests on no such run.
 */
async function splitOverrides(ctx: OperationContext, given: StartInput["check_overrides"]) {
  const ids = (given ?? []).map((o) => o.check_run_id);
  const files = ids.length
    ? await rows<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM check_runs WHERE id = ANY(${uuidArray(ids)}) AND attached_to <> 'form'`,
      )
    : [];
  const onFile = (o: { check_run_id: string }) => files.some((f) => f.id === o.check_run_id);
  const intake = (given ?? []).filter((o) => !onFile(o));
  const submit = (given ?? []).filter(onFile);
  return {
    intake: intake.length ? intake : undefined,
    submit: submit.length ? submit : undefined,
  };
}

/** A file's read, which `prepare` made before the transaction. */
const readOf = (reads: FileReads, fileId: string) => {
  const prepared = reads.get(fileId);
  if (!prepared) throw new Error("The file was not read before the transaction.");
  return prepared;
};

/** The submit's decision, with the reasons given for its own Checks. */
const decision = (outcome: string, overrides: StartInput["check_overrides"]) => ({
  outcome,
  ...(overrides ? { check_overrides: overrides } : {}),
});

/**
 * Binds a new case's files toward the submission it asks its starter and, with `submit`, decides
 * it, under the lock the start holds (wave 7): refused, so nothing is made, when the starter is
 * asked no submission that takes files. Answers whom the case went to, for the toast.
 */
async function fileAndSubmit(
  ctx: OperationContext,
  started: {
    input: StartInput;
    caseId: string;
    process: { name: string };
    reads: FileReads;
    refuse: Refuse;
    overrides: Awaited<ReturnType<typeof splitOverrides>>;
    /** The engine's start, whose evaluation names what it asks the starter. */
    after: Evaluation;
  },
): Promise<boolean | undefined> {
  const { input, caseId, reads, refuse } = started;
  if (!input.files?.length && !input.submit) return undefined;
  const actor = actorFor(ctx, input.project_id);
  const asked = askedOfStarter(started.after, actor.id);
  const outcome = asked && submitting(asked);
  // `submit` with no files submits what the starter is asked, and starts a case that asks them
  // nothing as it is: a form that submits at the start serves whoever starts (wave 7).
  if (!asked && !input.files?.length) return false;
  if (!asked || (input.submit && !outcome)) {
    if (input.submit) throw refuse(refusals.submitNotAsked(started.process.name));
    throw invalidFields([{ path: ["files"], message: "This case takes no files when it starts." }]);
  }
  await bindThenDecide(ctx, {
    projectId: input.project_id,
    caseId,
    requirementId: asked.id,
    files: (input.files ?? []).map((f) => ({ ...f, prepared: readOf(reads, f.file_id) })),
    ...(input.submit && outcome ? { decide: decision(outcome, started.overrides.submit) } : {}),
    // The start reads the Case once, after everything (review S8).
    answerless: true,
  });
  return input.submit === true;
}

/** Whom a start's submit sent the case to, for the toast; null when it submitted nothing. */
const sentAfter = (
  ctx: OperationContext,
  submitted: boolean | undefined,
  loaded: Awaited<ReturnType<typeof loadCase>>,
  projectId: string,
) => {
  if (submitted === undefined) return undefined;
  return submitted ? sentTo(loaded.state, ctx.now, actorFor(ctx, projectId).id) : null;
};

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
