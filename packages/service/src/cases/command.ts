import { uuidv7 } from "@ofrecord/db/ids";
import {
  addFileRefusal,
  type CaseState,
  type CommandInput,
  canonical,
  consequence,
  decisionEvidenceIds,
  evaluate,
  fileTarget,
  historyCommand,
  isPerson,
  migrationPlan,
  noDifference,
  preview,
  refusals,
  run,
  targetsJudgement,
} from "@ofrecord/engine";
import {
  type AddEvidence,
  type AddRequirement,
  type CaseCommandName,
  CaseDetail,
  type CommandContract,
  type CommandOutput,
  commandBodies,
  type Difference,
  type Evaluation,
  type MigrateCase,
  ProcessDefinition,
  type Refusal,
  type Requirement,
  type SetFact,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/commands";
import { fileName } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import {
  confirmPendingUpload,
  type ReadBack,
  readStoredFile,
  recordFile,
  uploadMissing,
} from "../documents/files.ts";
import { insertDocument, insertVersion, loadDocument } from "../documents/operations.ts";
import { scheduleSourceCheck } from "../documents/source-check.ts";
import {
  invalid,
  invalidRequest,
  isServiceError,
  notFound,
  notPermitted,
  plainParse,
  refused,
  ServiceError,
} from "../errors.ts";
import { resolveReferences } from "../processes/references.ts";
import { checkNamed, readValues, setValues, toLiteral } from "../records/values.ts";
import {
  type CallerContext,
  implement,
  type Operation,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { scopeOf } from "../scope.ts";
import { serialize } from "../serialize.ts";
import { one } from "../session/index.ts";
import { actorFor } from "./actor.ts";
import { RequirementCatalog } from "./catalog.ts";
import { confirmationText } from "./confirmation.ts";
import { caseDetail } from "./detail.ts";
import { resolveEligibility } from "./eligibility.ts";
import { changesSince } from "./history-names.ts";
import { entryInstant } from "./instant.ts";
import { type LoadedCase, loadCase, refuseArchived, withDocumentName } from "./load-state.ts";
import { persistResult } from "./persist.ts";
import { repairProjections } from "./projections.ts";

type ConfirmationVars = Record<string, string | number | undefined>;

/** What a mapper turns a wire body into: the engine input, the names for the confirmation, and what the runner needs to persist. */
interface Mapped {
  input: CommandInput;
  /** The state the engine runs on, when the mapper learned a name the sentences need. */
  state?: CaseState;
  /** The value row `set-fact` writes, minted before the engine runs. */
  attributeValueId?: string;
  /** `set-fact` with the value the Case already holds: nothing to record. */
  unchanged?: true;
  /** The definition `migrate-case` moves to. */
  migration?: { versionId: string; definition: ProcessDefinition; versionNumber: number };
  /**
   * Rows the command writes beside the engine's once its entry is persisted, such as the value
   * `set-fact` stores; `ctx.now` is the entry's instant.
   */
  afterPersist?(ctx: OperationContext, historyId: string): Promise<void>;
  confirmationVars: ConfirmationVars;
}

type Mapper<B> = (
  ctx: OperationContext,
  loaded: LoadedCase,
  body: B,
  vars: ConfirmationVars,
  /** What the command's `prepare` read before its transaction opened. */
  prepared?: unknown,
) => Promise<Mapped>;

const requirementName = (loaded: LoadedCase, id: string | undefined) =>
  id ? (RequirementCatalog.of(loaded.definition, loaded.state.changes).name(id) ?? id) : undefined;

/** A body that names a Requirement and carries a reason maps the same way for three commands. */
const requirementWithReason =
  (
    command: "remove-requirement" | "waive-requirement" | "reopen-requirement",
  ): Mapper<{ requirement_id: string; reason: string }> =>
  async (_ctx, loaded, b, vars) => {
    vars.requirement = requirementName(loaded, b.requirement_id);
    vars.reason = b.reason;
    return {
      input: { command, requirementId: b.requirement_id, reason: b.reason },
      confirmationVars: vars,
    };
  };

async function mapDocumentEvidence(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof AddEvidence>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  if (!b.document_version_id) throw invalid("Name the document version to add.");
  // A Version still being processed is refused at once, before any lock: processing locks the
  // Version only once its text is extracted, and this command holds the Case lock meanwhile.
  const seen = await one<{ status: string }>(
    ctx.tx,
    sql`SELECT status FROM document_versions WHERE id = ${b.document_version_id}`,
  );
  if (!seen) throw notFound("That document version was not found.");
  if (seen.status !== "ready") {
    throw refused({
      code: "version-not-ready",
      message: "Only a ready version can be added as evidence.",
    });
  }
  // Both rows are read under a share lock, in the order Case, Version, Document, so processing
  // that moves the Document's current Version either waits for this binding to commit and then
  // sees it among the Evidence it marks stale, or commits first and this binding reads the new
  // current Version (docs/documents.md, Versions on Cases). A ready Version stays ready.
  const v = await one<{
    id: string;
    document_id: string;
    source: string;
    source_changed_at: Date | null;
  }>(
    ctx.tx,
    sql`SELECT id, document_id, source, source_changed_at FROM document_versions WHERE id = ${b.document_version_id} FOR SHARE`,
  );
  if (!v) throw notFound("That document version was not found.");
  const d = await one<{
    id: string;
    name: string;
    document_type_slug: string;
    current_version_id: string | null;
    archived_at: Date | null;
  }>(
    ctx.tx,
    sql`SELECT id, name, document_type_slug, current_version_id, archived_at FROM documents WHERE id = ${v.document_id} FOR SHARE`,
  );
  if (!d) throw notFound("That document was not found.");
  if (d.archived_at) {
    throw refused({
      code: "document-archived",
      message: "An archived document cannot be added as evidence.",
    });
  }
  vars.document = d.name;
  return {
    input: {
      command: "add-evidence",
      evidenceId: uuidv7(),
      kind: "document",
      ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
      ...(b.role ? { role: b.role } : {}),
      documentId: d.id,
      documentVersionId: v.id,
      documentTypeSlug: d.document_type_slug,
      ...(d.current_version_id ? { documentCurrentVersionId: d.current_version_id } : {}),
      // Bound after its source changed: stale from the start (docs/documents.md, Sources).
      ...(v.source_changed_at ? { sourceChanged: true as const } : {}),
    },
    state: withDocumentName(loaded.state, d.id, d.name),
    confirmationVars: vars,
    // A Version from a source restarts the polling chain when it had stopped; the slot key keeps
    // it to one check per slot (docs/documents.md, Sources).
    ...(v.source !== "upload"
      ? {
          afterPersist: (at: OperationContext) => scheduleSourceCheck(at.tx, scopeOf(at)),
        }
      : {}),
  };
}

type UploadBody = {
  project_id: string;
  case_id: string;
  requirement_id: string;
  file_id?: string | undefined;
};

/**
 * Reads an uploaded file back, hashes it, and extracts its text before the transaction opens, once
 * the Case is found in the Project, the caller may write there and add a file toward the
 * Requirement, and the upload is theirs and not yet added. The command refuses by the same rule
 * under the lock.
 */
async function readUpload(
  deps: ServiceDeps,
  caller: CallerContext,
  input: UploadBody,
): Promise<ReadBack | undefined> {
  const fileId = input.file_id;
  if (!fileId) return undefined;
  if (caller.dryRun) throw invalid("A file cannot be previewed. Send it without dry_run.");
  const pending = await runAs(deps, caller, "add-evidence", async (ctx) => {
    const loaded = await loadCase(ctx.tx, { caseId: input.case_id, projectId: input.project_id });
    ctx.require("project.write", input.project_id);
    const actor = actorFor(ctx, input.project_id);
    const denied = addFileRefusal(loaded.state, input.requirement_id, actor, ctx.clock.now());
    if (denied) throw refusedWithAudit(ctx, loaded.row.id, "add-evidence", denied);
    const upload = await one<{ storage_key: string; content_type: string }>(
      ctx.tx,
      sql`SELECT storage_key, content_type FROM pending_uploads
           WHERE id = ${fileId} AND project_id = ${input.project_id}
             AND document_id IS NULL AND confirmed_at IS NULL`,
    );
    if (!upload) throw uploadMissing();
    return upload;
  });
  return readStoredFile(deps.ports, pending.storage_key, pending.content_type);
}

/** An uploaded file's body, whose contract requires these fields beside `file_id`. */
type FileBody = z.output<typeof AddEvidence> &
  Record<"file_id" | "document_type_slug" | "original_name" | "requirement_id", string>;

/**
 * An uploaded file toward a Requirement (docs/documents.md, Versions on Cases), where the engine's
 * `fileTarget` puts it: a new Document, or a new Version of the Document it replaces, which keeps
 * its name. The upload is confirmed, its File recorded, and its Version made ready with the text
 * `prepared` read, then bound as a ready Version is. A refusal rolls back, so the upload stays
 * unconfirmed and can be sent again with another type.
 */
async function mapUploadedEvidence(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: FileBody,
  vars: ConfirmationVars,
  prepared: ReadBack | undefined,
): Promise<Mapped> {
  if (!prepared) throw new Error("The upload was not read before the transaction.");
  const originalName = fileName(b.original_name);
  const target = fileTarget(loaded.state, b.requirement_id, b.document_type_slug);
  if ("code" in target) throw refused(target);
  const { key } = await confirmPendingUpload(ctx, { fileId: b.file_id, documentId: null });
  const document = target.replaces
    ? await loadDocument(ctx.tx, target.replaces.documentId)
    : await insertDocument(ctx, {
        projectId: loaded.projectId,
        documentTypeSlug: b.document_type_slug,
        name: b.name ?? originalName,
      });
  const fileId = await recordFile(ctx, {
    fileId: b.file_id,
    key,
    sha256: prepared.sha256,
    size: prepared.size,
    contentType: prepared.contentType,
    originalName,
  });
  const version = await insertVersion(ctx, document, {
    fileId,
    source: "upload",
    extracted: prepared.extracted,
  });
  return mapDocumentEvidence(
    ctx,
    loaded,
    { ...b, document_version_id: version.id, ...(target.role ? { role: target.role } : {}) },
    vars,
  );
}

async function mapFormEvidence(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof AddEvidence>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  if (!b.form_response_id) throw invalid("Name the form response to add.");
  const fr = await one<{ id: string; project_id: string; form_id: string; form_name: string }>(
    ctx.tx,
    sql`SELECT fr.id, fr.project_id, fv.form_id, fm.name AS form_name FROM form_responses fr
          JOIN form_versions fv ON fv.id = fr.form_version_id JOIN forms fm ON fm.id = fv.form_id
         WHERE fr.id = ${b.form_response_id}`,
  );
  if (!fr || fr.project_id !== loaded.projectId) {
    throw notFound("That form response was not found.");
  }
  vars.document = `the ${fr.form_name} response`;
  return {
    input: {
      command: "add-evidence",
      evidenceId: uuidv7(),
      kind: "form_response",
      ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
      ...(b.role ? { role: b.role } : {}),
      formId: fr.form_id,
      formResponseId: fr.id,
    },
    confirmationVars: vars,
  };
}

async function mapSetFact(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof SetFact>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  const attribute = loaded.attributes.find((a) => a.slug === b.attribute);
  if (!attribute) {
    throw refused({
      code: "unknown-attribute",
      message: `There is no attribute named ${b.attribute} on this case.`,
    });
  }
  if (attribute.process_id === null) {
    throw refused({
      code: "record-attribute",
      message: `${attribute.name} belongs to the record; change it on the record.`,
    });
  }
  // A required or archived Attribute refuses no value before it is compared with the stored one.
  const [, elements] = checkNamed(new Map([[attribute.slug, attribute]]), attribute.slug, b.value);
  const stored = attribute.is_multi_value ? elements : (elements[0] ?? null);
  vars.attribute = attribute.name;
  const current = await readValues(ctx.tx, { case_id: loaded.row.id }, [attribute], null);
  const unchanged = canonical(current[attribute.slug] ?? null) === canonical(stored);
  // A cleared value writes no row, so the entry names none.
  const attributeValueId = elements.length ? uuidv7() : undefined;
  return {
    input: {
      command: "set-fact",
      attribute: attribute.slug,
      value: toLiteral(attribute, stored),
    },
    ...(attributeValueId ? { attributeValueId } : {}),
    ...(unchanged ? { unchanged: true as const } : {}),
    // The value rows the history entry names, written once the entry exists.
    async afterPersist(at, historyId) {
      await setValues(
        at.tx,
        { ...scopeOf(at), channel: at.channel, projectId: loaded.projectId },
        { case_id: loaded.row.id },
        [attribute],
        { [attribute.slug]: b.value },
        { historyId, ...(attributeValueId ? { firstValueId: attributeValueId } : {}) },
      );
    },
    confirmationVars: vars,
  };
}

async function mapAddRequirement(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof AddRequirement>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  vars.requirement = b.requirement?.name ?? requirementName(loaded, b.requirement_id);
  vars.reason = b.reason;
  // An inline Requirement is not in the definition the loader resolved eligibility for, so who
  // may work toward it is resolved here; otherwise a `members` policy would ask nobody. A
  // Requirement the Case already knows keeps the eligibility the loader resolved.
  if (!b.requirement) {
    return {
      input: {
        command: "add-requirement",
        ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
        reason: b.reason,
      },
      confirmationVars: vars,
    };
  }
  const requirement = b.requirement as Requirement;
  const eligibility = await resolveEligibility(
    ctx.tx,
    loaded.projectId,
    [requirement],
    loaded.row.created_by_actor_id,
  );
  return {
    input: {
      command: "add-requirement",
      requirement,
      reason: b.reason,
      references: await resolveReferences(ctx.tx, {
        projectId: loaded.projectId,
        objectId: loaded.processObjectId,
        processId: loaded.row.process_id,
      }),
    },
    state: { ...loaded.state, eligibility: { ...eligibility, ...loaded.state.eligibility } },
    confirmationVars: vars,
  };
}

async function mapMigrateCase(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof MigrateCase>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  const version = await one<{
    id: string;
    process_id: string;
    version_number: number;
    definition: unknown;
  }>(
    ctx.tx,
    sql`SELECT id, process_id, version_number, definition FROM process_versions WHERE id = ${b.process_version_id}`,
  );
  if (!version || version.process_id !== loaded.row.process_id) {
    throw notFound("That process version was not found.");
  }
  if (version.version_number <= loaded.versionNumber) {
    throw refused({
      code: "not-newer",
      message: `This case already runs under version ${loaded.versionNumber} or later.`,
    });
  }
  const definition = ProcessDefinition.parse(version.definition);
  vars.version = version.version_number;
  // Who may work toward each Requirement of the new version; one a command added keeps the loader's.
  const eligibility = await resolveEligibility(
    ctx.tx,
    loaded.projectId,
    definition.requirements,
    loaded.row.created_by_actor_id,
  );
  return {
    input: { command: "migrate-case", definition },
    state: { ...loaded.state, eligibility: { ...loaded.state.eligibility, ...eligibility } },
    migration: { versionId: version.id, definition, versionNumber: version.version_number },
    confirmationVars: vars,
  };
}

/** The Case a command runs on and its wire body, less the fields the path and the envelope carry. */
export interface CommandRequest {
  projectId: string;
  caseId: string;
  body: Record<string, unknown>;
  expectedVersion?: number | undefined;
  /** What the command's `prepare` read before the transaction opened. */
  prepared?: unknown;
}

type Output = z.input<typeof CommandOutput>;

/**
 * The answer when the command recorded nothing: the Case as it stands, read in the command's own
 * transaction under the Case lock, and no history row.
 */
const unchangedAnswer = async (answer: {
  ctx: OperationContext;
  loaded: LoadedCase;
  now: Date;
  difference: Difference;
}): Promise<Output> => ({
  ...(await caseDetail(answer.ctx, { loaded: answer.loaded, asOf: null, at: answer.now })),
  history_id: null,
  xid: null,
  difference: answer.difference,
});

/** A dry run's answer: its evaluations, its difference, and what it does, in its template's words. */
function previewAnswer(
  before: Evaluation,
  after: Evaluation,
  difference: Difference,
  confirmation: string,
  mapped: Mapped,
  state: CaseState,
): Output {
  const { input, confirmationVars: vars } = mapped;
  // A reconfirmation says what its Decision says again, as a decision does.
  const decided =
    input.command === "reconfirm"
      ? state.decisions.find((d) => d.id === input.reconfirmsDecisionId)
      : input.command === "decide"
        ? input
        : undefined;
  // The Requirement the command's template names, by id or, for one written for the case, inline;
  // add-evidence's names the document, so its consequence names the Requirement.
  const requirementId =
    decided?.requirementId ??
    (input.command !== "add-evidence" &&
      (("requirementId" in input && input.requirementId) ||
        ("requirement" in input && input.requirement?.id)));
  const act = {
    caseName: String(vars.case),
    ...(requirementId ? { requirementId } : {}),
    ...(decided ? { outcome: decided.outcome } : {}),
  };
  return {
    dry_run: true,
    before,
    after,
    difference,
    confirmation: confirmationText(confirmation, {
      ...vars,
      difference: consequence(before, after, act),
    }),
  };
}

/** A refused command rolls back and is audited in a fresh transaction (docs/security.md, `command_refused`). */
function refusedWithAudit(
  ctx: OperationContext,
  caseId: string,
  command: string,
  refusal: { code: string; message: string },
): ServiceError {
  const error = refused(refusal);
  const scope = scopeOf(ctx);
  const { channel, session } = ctx;
  error.afterRollback = (runIn) =>
    runIn(session, async (tx) => {
      await audit(tx, scope, {
        kind: "command_refused",
        actorId: scope.actorId,
        channel,
        subjectKind: "case",
        subjectId: caseId,
        detail: { command, code: refusal.code, message: refusal.message },
      });
    });
  return error;
}

/**
 * A migration that changes nothing advances the pointer and writes no history (DECISIONS.md). The
 * new version may still ask for other people, such as a pool under another Role, so the Case's
 * projections are repaired to it, telling everyone it asks but the acting Actor, and its Assignment
 * events are written last. Returns the answer when that applies, else null so the runner continues.
 */
async function emptyMigration(
  ctx: OperationContext,
  loaded: LoadedCase,
  mapped: Mapped,
  command: CaseCommand,
  now: Date,
): Promise<Output | null> {
  if (!mapped.migration) return null;
  const plan = migrationPlan(loaded.state, mapped.migration.definition, now);
  if (plan.added.length || plan.removed.length || plan.migrated.length) return null;
  const difference = noDifference();
  if (ctx.dryRun) {
    const evaluation = evaluate(loaded.state, now, undefined, ctx.actor.id);
    return previewAnswer(
      evaluation,
      evaluation,
      difference,
      command.confirmation,
      mapped,
      loaded.state,
    );
  }
  await ctx.tx.execute(
    sql`UPDATE cases SET process_version_id = ${mapped.migration.versionId} WHERE id = ${loaded.row.id}`,
  );
  const repaired = await repairProjections(ctx.tx, { ...scopeOf(ctx), now }, loaded.row.id, {
    skipActorId: ctx.actor.id,
  });
  // Read again under the lock this command holds, so the answer names the new version.
  const moved = await loadCase(ctx.tx, { caseId: loaded.row.id });
  const answer = await unchangedAnswer({ ctx, loaded: moved, now, difference });
  await repaired.emit();
  return answer;
}

/**
 * Refuses a command the client sent from a version of the Case no longer current: `current` is the
 * Case as `get-case` answers it, read under the lock this command holds, and `changes` what
 * happened since the version the client sent.
 */
async function refuseStaleVersion(
  ctx: OperationContext,
  loaded: LoadedCase,
  expectedVersion: number | undefined,
  now: Date,
): Promise<void> {
  if (expectedVersion === undefined || expectedVersion === loaded.row.version) return;
  const current = await caseDetail(ctx, { loaded, asOf: null, at: now });
  throw new ServiceError("conflict", "The case changed since you last saw it.", {
    current: CaseDetail.parse(serialize(current)),
    changes: await changesSince(ctx, loaded.row.id, expectedVersion, ctx.actor.id),
  });
}

/**
 * Runs one command on a Case in the caller's transaction. It follows the command transaction
 * (docs/case-model.md, Execution core): lock, load, check, apply, evaluate again, append history,
 * rewrite projections, enqueue events; a refusal rolls back and is written to the audit log
 * afterwards. The registry entry runs it, and so do
 * the service methods that record a command of their own: attaching a file from the emailed page
 * and raising a failed job on its Case.
 */
export async function runCaseCommand(
  ctx: OperationContext,
  command: CaseCommand,
  request: CommandRequest,
): Promise<Output> {
  const loaded = await loadCase(ctx.tx, {
    caseId: request.caseId,
    projectId: request.projectId,
    forUpdate: true,
  });
  await refuseArchived(ctx.tx, loaded.row.project_id);
  // The entry's one instant, read once the Case is locked (instant.ts, `entryInstant`): the engine
  // runs with it and every row and event the command writes records it.
  const now = await entryInstant(ctx.tx, loaded.row.id, ctx.clock.now());
  const actor = actorFor(ctx, request.projectId);
  await refuseStaleVersion(ctx, loaded, request.expectedVersion, now);
  // A refusal the mapper composes is audited as the engine's are.
  const mapped = await command
    .map(ctx, loaded, request.body, { case: `Case ${loaded.row.number}` }, request.prepared)
    .catch((e: unknown) => {
      if (ctx.dryRun || !isServiceError(e, "refused")) throw e;
      throw refusedWithAudit(ctx, loaded.row.id, command.name, e.details.refusal as Refusal);
    });
  const state = mapped.state ?? loaded.state;
  if (
    command.tierByRequirementKind &&
    !isPerson(ctx.actor.kind) &&
    targetsJudgement(state, mapped.input, now)
  ) {
    throw notPermitted("Only a person can decide a review or an approval.");
  }

  // The engine refuses first; a migration that changes nothing and a repeated value then answer
  // without an entry.
  if (ctx.dryRun) {
    const result = preview(state, mapped.input, actor, now);
    if (!result.ok) throw refused(result.refusal);
    const migrated = await emptyMigration(ctx, loaded, mapped, command, now);
    if (migrated) return migrated;
    return previewAnswer(
      result.before,
      result.after,
      result.difference,
      command.confirmation,
      mapped,
      state,
    );
  }
  const result = run(state, mapped.input, actor, now);
  if (!result.ok) throw refusedWithAudit(ctx, loaded.row.id, command.name, result.refusal);
  const migrated = await emptyMigration(ctx, loaded, mapped, command, now);
  if (migrated) return migrated;
  if (mapped.unchanged) return unchangedAnswer({ ctx, loaded, now, difference: noDifference() });
  if (!result.changed) {
    return unchangedAnswer({ ctx, loaded, now, difference: result.difference });
  }
  const historyId = uuidv7();
  const persisted = await persistResult({
    ctx,
    loaded,
    result,
    historyId,
    ...(mapped.attributeValueId ? { attributeValueId: mapped.attributeValueId } : {}),
    processVersionId: mapped.migration?.versionId ?? loaded.row.process_version_id,
    command: historyCommand(mapped.input.command),
    ...(ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
    now,
  });
  await mapped.afterPersist?.({ ...ctx, now }, historyId);
  // The command's own snapshot: read back in its transaction, under the Case lock it holds, as
  // `get-case` would read it once this commits. The events are written after it, last, since the
  // Organization's events lock they take is held until commit (persist.ts, `Persisted.emit`).
  const after = await loadCase(ctx.tx, { caseId: loaded.row.id });
  const answer: Output = {
    ...(await caseDetail(ctx, { loaded: after, asOf: null, at: now })),
    history_id: historyId,
    xid: persisted.xid,
    difference: result.difference,
  };
  await persisted.emit();
  return answer;
}

/** One command: how its body maps to the engine input, and the registry entry that runs it. */
export interface CaseCommand {
  name: string;
  confirmation: string;
  tierByRequirementKind?: true;
  map: Mapper<Record<string, unknown>>;
  operation: Operation;
}

/**
 * Implements one command contract (packages/schemas, contracts/commands.ts): its registry entry,
 * all bound the same way, and its mapper, which reads the body as the command's own body schema
 * parses it.
 */
function commandOperation<N extends CaseCommandName>(
  contract: CommandContract<N>,
  map: Mapper<z.output<(typeof commandBodies)[N]>>,
  prepare?: Operation["prepare"],
): CaseCommand {
  // The entry for this command's own name, so its output is this command's body. TypeScript reads
  // an index by a generic name as the union of every entry, so the correlation needs this cast.
  const body = commandBodies[contract.name] as unknown as z.ZodType<
    z.output<(typeof commandBodies)[N]>
  >;
  const command: CaseCommand = {
    name: contract.name,
    confirmation: contract.confirmation,
    ...(contract.tierByRequirementKind ? { tierByRequirementKind: true as const } : {}),
    map: (ctx, loaded, raw, vars, prepared) => {
      // The registry parsed the body already; a service method's body, such as the emailed page's
      // file name, is refused here as the registry would refuse it.
      const parsed = body.safeParse(raw, plainParse);
      if (!parsed.success) throw invalidRequest(parsed.error);
      return map(ctx, loaded, parsed.data, vars, prepared);
    },
    operation: implement(contract, {
      ...(prepare ? { prepare } : {}),
      async handler(ctx, raw, prepared) {
        const { project_id, case_id, expected_version, ...rest } = raw as Record<
          string,
          unknown
        > & {
          project_id: string;
          case_id: string;
          expected_version?: number;
        };
        return runCaseCommand(ctx, command, {
          projectId: project_id,
          caseId: case_id,
          body: rest,
          expectedVersion: expected_version,
          prepared,
        });
      },
    }),
  };
  return command;
}

/** Every command, declared once each. */
export const caseCommands = {
  decide: commandOperation(contracts.decide, async (_ctx, loaded, b, vars) => {
    vars.requirement = requirementName(loaded, b.requirement_id);
    vars.outcome = b.outcome;
    const cited = decisionEvidenceIds(loaded.state);
    // A caller that names what it was shown is refused when the Case's evidence has changed since.
    const shown = b.evidence_ids;
    if (shown && (shown.length !== cited.length || cited.some((id) => !shown.includes(id))))
      throw refused(refusals.evidenceReplaced(vars.requirement ?? b.requirement_id));
    return {
      input: {
        command: "decide",
        requirementId: b.requirement_id,
        decisionId: uuidv7(),
        outcome: b.outcome,
        ...(b.rationale ? { rationale: b.rationale } : {}),
        // Every channel cites the same items: every current one on the Case (docs/api-surface.md).
        evidenceIds: cited,
      },
      confirmationVars: vars,
    };
  }),
  reconfirm: commandOperation(contracts.reconfirm, async (_ctx, loaded, b, vars) => {
    const decision = loaded.state.decisions.find((d) => d.id === b.decision_id);
    vars.requirement = requirementName(loaded, decision?.requirementId);
    return {
      input: { command: "reconfirm", decisionId: uuidv7(), reconfirmsDecisionId: b.decision_id },
      confirmationVars: vars,
    };
  }),
  "add-evidence": commandOperation(
    contracts.addEvidence,
    async (ctx, loaded, b, vars, prepared) => {
      vars.requirement = requirementName(loaded, b.requirement_id);
      if (b.kind !== "document") return mapFormEvidence(ctx, loaded, b, vars);
      return b.file_id
        ? mapUploadedEvidence(ctx, loaded, b as FileBody, vars, prepared as ReadBack | undefined)
        : mapDocumentEvidence(ctx, loaded, b, vars);
    },
    (deps, caller, input) => readUpload(deps, caller, input as UploadBody),
  ),
  "set-fact": commandOperation(contracts.setFact, mapSetFact),
  "add-requirement": commandOperation(contracts.addRequirement, mapAddRequirement),
  "remove-requirement": commandOperation(
    contracts.removeRequirement,
    requirementWithReason("remove-requirement"),
  ),
  "waive-requirement": commandOperation(
    contracts.waiveRequirement,
    requirementWithReason("waive-requirement"),
  ),
  reassign: commandOperation(contracts.reassign, async (_ctx, loaded, b, vars) => {
    vars.requirement = requirementName(loaded, b.requirement_id);
    return {
      input: {
        command: "reassign",
        requirementId: b.requirement_id,
        actorIds: b.assignee_actor_ids,
      },
      confirmationVars: vars,
    };
  }),
  "reopen-requirement": commandOperation(
    contracts.reopenRequirement,
    requirementWithReason("reopen-requirement"),
  ),
  "close-case": commandOperation(contracts.closeCase, async (_ctx, _loaded, b, vars) => {
    vars.reason = b.reason;
    return { input: { command: "close-case", reason: b.reason }, confirmationVars: vars };
  }),
  "migrate-case": commandOperation(contracts.migrateCase, mapMigrateCase),
};

export const commandOperations: Operation[] = Object.values(caseCommands).map((c) => c.operation);
