import { uuidv7 } from "@ofrecord/db/ids";
import {
  type Actor,
  addFileRefusal,
  type CaseState,
  type CommandInput,
  canonical,
  caseChanged,
  caseLabel,
  commandAuthority,
  conditionRequirementsOf,
  confirmationText,
  consequence,
  decisionEvidenceIds,
  difference,
  evaluate,
  fileTarget,
  historyCommand,
  historyLabels,
  isSatisfying,
  preview,
  refusals,
  remindedWhom,
  requirementSpecOf,
  run,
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
  type Refusal,
  type Requirement,
  type SetFact,
  StoredProcessDefinition,
  type StoredReturnAsk,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/commands";
import { fileName } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { asksForDecide } from "../checks/asks.ts";
import { checksRunning } from "../checks/case-checks.ts";
import { concernsFrom } from "../checks/concerns.ts";
import {
  type Held,
  holdUnderLock,
  overridesConfirmed,
  prepareHold,
  type Refuse,
  type RunsInput,
} from "../checks/hold.ts";
import {
  type PendingRead,
  pendingReadColumns,
  pendingUpload,
  type ReadBack,
  readOf,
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
  plainParse,
  refused,
  ServiceError,
} from "../errors.ts";
import { noticeManualReminder } from "../notifications/index.ts";
import { resolveReferences } from "../processes/references.ts";
import { readProject, refuseIfArchived } from "../projects.ts";
import {
  checkNamed,
  effectiveValues,
  readValues,
  setValues,
  toLiteral,
} from "../records/values.ts";
import { runAs } from "../registry/context.ts";
import {
  type CallerContext,
  implement,
  type Operation,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { serialize } from "../serialize.ts";
import { one, rows } from "../session/index.ts";
import { actorFor } from "./actor.ts";
import { RequirementCatalog } from "./catalog.ts";
import { caseDetail } from "./detail.ts";
import { resolveEligibility } from "./eligibility.ts";
import { currentEvidence } from "./evidence-items.ts";
import { changesSince } from "./history-names.ts";
import { entryInstant } from "./instant.ts";
import { type LoadedCase, loadCase, withDocumentName } from "./load-state.ts";
import { persistResult, type TypeSourceOf } from "./persist.ts";
import { repairProjections } from "./projections.ts";
import { type RemindedAssignment, readRemindTargets } from "./remind.ts";
import { starterIdOf } from "./starter.ts";
import { verifiedTypeSource } from "./type-source.ts";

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
  /** The version `migrate-case` moves to. */
  migration?: { versionId: string };
  /**
   * Rows the command writes beside the engine's once its entry is persisted, such as the value
   * `set-fact` stores; `ctx.now` is the entry's instant.
   */
  afterPersist?(ctx: OperationContext, historyId: string): Promise<void>;
  /** The entry's idempotency key, where the command derives its own: a Check's Decision (A). */
  idempotencyKey?: string;
  /** What the entry rests on, where the mapper read it under the lock: a Check's Decision (A). */
  held?: Held;
  /** The asks a Return carries, numbered and worded under the lock (A). */
  asks?: StoredReturnAsk[];
  /** Where an uploaded file's document type came from (wave 7). */
  typeSource?: TypeSourceOf;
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

/** A body that names a Requirement and carries a reason maps the same way for four commands. */
const requirementWithReason =
  (
    command: "remove-requirement" | "waive-requirement" | "reopen-requirement" | "override-veto",
  ): Mapper<{ requirement_id: string; reason: string }> =>
  async (_ctx, loaded, b, vars) => {
    vars.requirement = requirementName(loaded, b.requirement_id);
    vars.reason = b.reason;
    return {
      input: { command, requirementId: b.requirement_id, reason: b.reason },
    };
  };

async function mapDocumentEvidence(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof AddEvidence>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  // A Version still being processed is refused at once, before any lock: processing locks the
  // Version only once its text is extracted, and this command holds the Case lock meanwhile. A Case
  // cites only a Document of its own Project or of the Organization, so its readers can open
  // every one it cites (DECISIONS.md, A Case cites only a Document of its own Project or of the
  // Organization); another Project's is not found.
  const seen = await one<{ status: string }>(
    ctx.tx,
    sql`SELECT dv.status FROM document_versions dv JOIN documents d ON d.id = dv.document_id
         WHERE dv.id = ${b.document_version_id}
           AND (d.project_id = ${loaded.projectId} OR d.project_id IS NULL)`,
  );
  if (!seen) throw notFound("That document version was not found.");
  if (seen.status !== "ready") throw refused(refusals.versionNotReady());
  // Both rows are read under a share lock, in the order Case, Version, Document, so processing
  // that moves the Document's current Version either waits for this binding to commit and then
  // sees it among the Evidence it marks stale, or commits first and this binding reads the new
  // current Version (docs/documents.md, Versions on Cases). A ready Version stays ready.
  const v = await one<{
    id: string;
    document_id: string;
    source: string;
    source_changed_at: Date | null;
    sha256: string;
  }>(
    ctx.tx,
    sql`SELECT dv.id, dv.document_id, dv.source, dv.source_changed_at, f.sha256
          FROM document_versions dv JOIN files f ON f.id = dv.file_id
         WHERE dv.id = ${b.document_version_id} FOR SHARE OF dv`,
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
  if (d.archived_at) throw refused(refusals.documentArchived());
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
      // The bytes, by which the file a Return sent back is known when bound again (A).
      fileSha256: v.sha256,
      // Bound after its source changed: stale from the start (docs/documents.md, Sources).
      ...(v.source_changed_at ? { sourceChanged: true as const } : {}),
    },
    state: withDocumentName(loaded.state, d.id, d.name),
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
  document_type_slug?: string | undefined;
  as_new?: boolean | undefined;
};

/**
 * Reads an uploaded file back, hashes it, and extracts its text before the transaction opens, once
 * the Project is open, the Case is found in it, the caller may write there and add a file toward
 * the Requirement, and the upload is theirs and not yet added. The command refuses by the same
 * rules under the lock.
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
    refuseIfArchived(await readProject(ctx.tx, input.project_id, { lock: true, visible: true }));
    const loaded = await loadCase(ctx, { caseId: input.case_id, projectId: input.project_id });
    ctx.require("project.write", input.project_id);
    const actor = actorFor(ctx, input.project_id);
    const type = input.document_type_slug;
    const file = type ? { type, asNew: input.as_new === true } : undefined;
    const denied = addFileRefusal(loaded.state, input.requirement_id, actor, ctx.clock.now(), file);
    if (denied)
      throw refusedWithAudit(ctx, { kind: "case", id: loaded.row.id }, "add-evidence", denied);
    const upload = await one<PendingRead>(
      ctx.tx,
      sql`SELECT ${pendingReadColumns} FROM pending_uploads
           WHERE id = ${fileId} AND project_id = ${input.project_id}
             AND document_id IS NULL AND confirmed_at IS NULL`,
    );
    if (!upload) throw uploadMissing();
    return upload;
  });
  // An upload read when its bytes arrived (`read-upload`, wave 7) is not read again.
  return readOf(pending) ?? readStoredFile(deps.ports, pending.storage_key, pending.content_type);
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
  const target = fileTarget(
    loaded.state,
    b.requirement_id,
    b.document_type_slug,
    ctx.actor,
    b.as_new === true,
  );
  if ("code" in target) throw refused(target);
  const upload = { fileId: b.file_id, documentId: null };
  const { key } = await pendingUpload(ctx, upload, { confirm: true });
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
  // Read without `retryLater`, so its text is there and the Version is ready now.
  const version = await insertVersion(ctx, document, {
    fileId,
    originalName,
    source: "upload",
    extracted: prepared.extracted,
  });
  const mapped = await mapDocumentEvidence(
    ctx,
    loaded,
    { ...b, document_version_id: version.id, ...(target.role ? { role: target.role } : {}) },
    vars,
  );
  return {
    ...mapped,
    typeSource: {
      ...(await verifiedTypeSource(ctx, loaded, {
        requirementId: b.requirement_id,
        fileId: b.file_id,
        originalName,
        slug: b.document_type_slug,
        claimed: b.type_source,
        checkRunId: b.check_run_id,
      })),
      uploadId: b.file_id,
    },
  };
}

async function mapFormEvidence(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof AddEvidence>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  type Form = { formResponseId: string; formId: string; formSlug: string };
  const found = await one<Form & { project_id: string; form_name: string }>(
    ctx.tx,
    sql`SELECT fr.id AS "formResponseId", fr.project_id, fv.form_id AS "formId", fm.slug AS "formSlug", fm.name AS form_name
          FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id JOIN forms fm ON fm.id = fv.form_id
         WHERE fr.id = ${b.form_response_id}`,
  );
  if (!found || found.project_id !== loaded.projectId)
    throw notFound("That form response was not found.");
  const { project_id: _, form_name, ...form } = found;
  vars.document = historyLabels.theResponse(form_name);
  return {
    input: {
      command: "add-evidence",
      evidenceId: uuidv7(),
      kind: "form_response",
      ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
      ...(b.role ? { role: b.role } : {}),
      ...form,
    },
  };
}

async function mapSetFact(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof SetFact>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  const attribute = loaded.attributes.find((a) => a.slug === b.attribute);
  // An Attribute the Case does not have is the engine's to refuse.
  if (!attribute) return { input: { command: "set-fact", attribute: b.attribute, value: null } };
  if (attribute.process_id === null) throw refused(refusals.recordAttribute(attribute.name));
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
    };
  }
  const requirement = b.requirement;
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
    state: await withEligibilityFor(ctx, loaded, [requirement]),
  };
}

/**
 * The Case's Record under its share lock, taken before the Case row lock, the order every Record
 * write uses (docs/case-model.md, Execution core). The Case is read without a lock and only the
 * Record is locked; a Case with no Record locks nothing.
 */
const lockRecordFirst = (ctx: OperationContext, request: CommandRequest) =>
  ctx.tx.execute(
    sql`SELECT id FROM records WHERE id = (
          SELECT record_id FROM cases WHERE id = ${request.caseId} AND project_id = ${request.projectId}
        ) FOR SHARE`,
  );

/**
 * `reopen-case` (docs/case-model.md, Case lifecycle): the Attributes whose values the Case reads
 * now differ from those it read when it ended, which the engine records as changed. The values are
 * read under the Record's share lock, as the Audit package reads them: an update committed before
 * it is seen here, and one after it waits, then finds the Case active and re-evaluates it.
 */
async function mapReopenCase(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: { reason: string },
  vars: ConfirmationVars,
): Promise<Mapped> {
  vars.reason = b.reason;
  const factsAt = async (at: Date | null) => {
    const values = await effectiveValues(ctx.tx, loaded.row, loaded.attributes, at);
    return Object.fromEntries(
      loaded.attributes.map((a) => [a.slug, toLiteral(a, values[a.slug] ?? null)]),
    );
  };
  const then = await factsAt(new Date(loaded.row.ended_at ?? ctx.clock.now()));
  const facts = await factsAt(null);
  const changedAttributes = loaded.attributes
    .filter((a) => canonical(then[a.slug]) !== canonical(facts[a.slug]))
    .map((a) => a.slug);
  return {
    input: { command: "reopen-case", reason: b.reason, changedAttributes },
    state: { ...loaded.state, facts },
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
    throw refused(refusals.notNewer(loaded.versionNumber));
  }
  const definition = StoredProcessDefinition.parse(version.definition);
  vars.version = version.version_number;
  return {
    input: { command: "migrate-case", definition },
    // Who may work toward each Requirement of the new version; one a command added keeps the loader's.
    state: await withEligibilityFor(ctx, loaded, definition.requirements, true),
    migration: { versionId: version.id },
  };
}

/**
 * The state with who may work toward `requirements`, resolved as the loader resolves: the loader's
 * wins for a Requirement the Case already knows, unless `resolvedWins`, as a migration's newer
 * version does.
 */
async function withEligibilityFor(
  ctx: OperationContext,
  { state, projectId, row }: LoadedCase,
  requirements: Requirement[],
  resolvedWins = false,
): Promise<CaseState> {
  const party = { facts: state.facts, links: ctx.defaults.external_participant_links };
  const resolved = await resolveEligibility(
    ctx.tx,
    projectId,
    requirements,
    starterIdOf(row),
    party,
  );
  const merge = (loaded: Record<string, string[]>, found: Record<string, string[]>) =>
    resolvedWins ? { ...loaded, ...found } : { ...found, ...loaded };
  return {
    ...state,
    eligibility: merge(state.eligibility, resolved.eligibility),
    escalationEligibility: merge(state.escalationEligibility, resolved.escalationEligibility),
    fallbackEligibility: merge(state.fallbackEligibility ?? {}, resolved.fallbackEligibility),
    names: { ...state.names, parties: { ...state.names.parties, ...resolved.parties } },
  };
}

/** The Case a command runs on and its wire body, less the fields the path and the envelope carry. */
interface CommandRequest {
  projectId: string;
  caseId: string;
  body: Record<string, unknown>;
  expectedVersion?: number | undefined;
  /** What the command's `prepare` read before the transaction opened. */
  prepared?: unknown;
  /**
   * An inner command of a larger one whose answer no one reads (a start's files, wave 7, review
   * S8): its entry is written and its id answered, and the Case is not read back for it.
   */
  answerless?: boolean;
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
  { input }: Mapped,
  vars: ConfirmationVars,
  state: CaseState,
): Output {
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

/**
 * A refused command rolls back and is audited in a fresh transaction (docs/security.md,
 * `command_refused`), about its Case, or its Process for a `start-case` with no Case yet.
 */
export function refusedWithAudit(
  ctx: OperationContext,
  subject: { kind: "case" | "process"; id: string },
  command: string,
  refusal: Refusal,
  details?: Record<string, unknown>,
): ServiceError {
  const error = refused(refusal, details);
  const scope = scopeOf(ctx);
  const { channel, session } = ctx;
  error.afterRollback = (runIn) =>
    runIn(session, async (tx) => {
      await audit(tx, scope, {
        kind: "command_refused",
        actorId: scope.actorId,
        channel,
        subjectKind: subject.kind,
        subjectId: subject.id,
        detail: { command, code: refusal.code, message: refusal.message },
      });
    });
  return error;
}

/**
 * The answer of a command that records nothing: a value the Case already holds, which changes
 * nothing whatever the run would record for it, or a migration the engine found changes nothing,
 * Requirements, Milestones and Stages alike, which advances the pointer and writes no history
 * (DECISIONS.md). The new version may still ask for other people, such as a pool under another
 * Role, so the Case's projections are repaired to it, telling everyone it asks but the acting
 * Actor, and its Assignment events are queued.
 */
async function withoutEntry(
  ctx: OperationContext,
  loaded: LoadedCase,
  mapped: Mapped,
  result: { before: Evaluation; difference: Difference },
  now: Date,
): Promise<Output> {
  if (mapped.unchanged) {
    const said = difference(result.before, result.before);
    return unchangedAnswer({ ctx, loaded, now, difference: said });
  }
  if (!mapped.migration)
    return unchangedAnswer({ ctx, loaded, now, difference: result.difference });
  await ctx.tx.execute(
    sql`UPDATE cases SET process_version_id = ${mapped.migration.versionId} WHERE id = ${loaded.row.id}`,
  );
  await repairProjections(ctx, { ...scopeOf(ctx), now }, loaded.row.id, {
    skipActorId: ctx.actor.id,
  });
  // Read again under the lock this command holds, so the answer names the new version.
  const moved = await loadCase({ ...ctx, now }, { caseId: loaded.row.id });
  return unchangedAnswer({ ctx, loaded: moved, now, difference: result.difference });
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
  throw new ServiceError("conflict", caseChanged, {
    current: CaseDetail.parse(serialize(current)),
    changes: await changesSince(ctx, loaded, expectedVersion, ctx.actor.id),
  });
}

/**
 * Runs one command on a Case in the caller's transaction. It follows the command transaction
 * (docs/case-model.md, Execution core): lock, load, check authority, map the body, apply, evaluate
 * again, append history, rewrite projections, queue events; a refusal rolls back and is written to
 * the audit log afterwards. The registry entry runs it, and so do the service methods that record
 * a command of their own: adding a file from the emailed page and raising a failed job on its
 * Case, which refuse an archived Project first, as the registry does for its own.
 */
export async function runCaseCommand(
  ctx: OperationContext,
  command: CommandRunner,
  request: CommandRequest,
): Promise<Output> {
  await command.lockFirst?.(ctx, request);
  const loaded = await loadCase(ctx, {
    caseId: request.caseId,
    projectId: request.projectId,
    forUpdate: true,
  });
  // The entry's one instant, read once the Case is locked (instant.ts, `entryInstant`): the engine
  // runs with it and every row and event the command writes records it.
  const now = await entryInstant(ctx.tx, loaded.row.id, ctx.clock.now());
  const actor = actorFor(ctx, request.projectId);
  await refuseStaleVersion(ctx, loaded, request.expectedVersion, now);
  // Authority before the body is read: a caller without it learns nothing the body names, and a
  // refusal the mapper composes is audited as the engine's are.
  const subject = { kind: "case" as const, id: loaded.row.id };
  const refuse: Refuse = (refusal, details) =>
    ctx.dryRun ? refused(refusal) : refusedWithAudit(ctx, subject, command.name, refusal, details);
  const denied = commandAuthority({ state: loaded.state, actor }, command.name);
  if (denied) throw refuse(denied);
  const vars: ConfirmationVars = { case: caseLabel(loaded.row.number) };
  const mapped = await command
    .map(ctx, loaded, request.body, vars, request.prepared)
    .catch((e: unknown) => {
      throw isServiceError(e, "refused") ? refuse(e.details.refusal as Refusal) : e;
    });
  const state = mapped.state ?? loaded.state;

  // The engine refuses first; a migration that changes nothing and a repeated value then answer
  // without an entry.
  if (ctx.dryRun) {
    const result = preview(state, mapped.input, actor, now);
    if (!result.ok) throw refused(result.refusal);
    return previewAnswer(
      result.before,
      result.after,
      result.difference,
      command.confirmation,
      mapped,
      vars,
      state,
    );
  }
  const result = run(state, mapped.input, actor, now);
  if (!result.ok) throw refuse(result.refusal);
  const checks = mapped.held ?? (await command.hold?.(ctx, request, state, refuse));
  if (mapped.unchanged || !result.changed) return withoutEntry(ctx, loaded, mapped, result, now);
  const historyId = uuidv7();
  const idempotencyKey = mapped.idempotencyKey ?? ctx.idempotencyKey;
  const heard: { inbox?: "done" | "read" } = {};
  const xid = await persistResult({
    ctx,
    loaded,
    result,
    historyId,
    onInbox: (outcome) => {
      heard.inbox = outcome;
    },
    ...(mapped.attributeValueId ? { attributeValueId: mapped.attributeValueId } : {}),
    processVersionId: mapped.migration?.versionId ?? loaded.row.process_version_id,
    command: historyCommand(mapped.input.command),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    now,
    ...(mapped.afterPersist ? { afterPersist: mapped.afterPersist } : {}),
    checks,
    ...(mapped.asks ? { asks: mapped.asks } : {}),
    typeSource: mapped.typeSource,
  });
  return answerOf(ctx, request, loaded.row.id, now, {
    history_id: historyId,
    xid,
    difference: result.difference,
    ...heard,
  });
}

/**
 * A recorded command's answer: the Case as `get-case` would read it once this commits, read back
 * in its transaction under the Case lock it holds; for an inner command no one reads, its entry
 * alone (review S8).
 */
async function answerOf(
  ctx: OperationContext,
  request: CommandRequest,
  caseId: string,
  now: Date,
  entry: { history_id: string; xid: string; difference: unknown; inbox?: "done" | "read" },
): Promise<Output> {
  if (request.answerless) return entry as unknown as Output;
  const after = await loadCase({ ...ctx, now }, { caseId });
  return { ...(await caseDetail(ctx, { loaded: after, asOf: null, at: now })), ...entry } as Output;
}

/**
 * The precondition a submit meets under the lock once the engine accepts it (A): the Checks that
 * hold it, refused through `refuse`, or what it rested on.
 */
type Hold = (
  ctx: OperationContext,
  command: CommandRequest,
  state: CaseState,
  refuse: Refuse,
) => Promise<Held | undefined>;

/** One command: how its body maps to the engine input, and the registry entry that runs it. */
interface CaseCommand {
  name: CaseCommandName;
  confirmation: string;
  map: Mapper<Record<string, unknown>>;
  hold?: Hold;
  /** A lock the command takes before the Case row lock. */
  lockFirst?: (ctx: OperationContext, request: CommandRequest) => Promise<unknown>;
  operation: Operation;
}

/** What `runCaseCommand` runs: a command less its registry entry, such as a Check's Decision (A). */
export type CommandRunner = Omit<CaseCommand, "operation">;

/**
 * Implements one command contract (packages/schemas, contracts/commands.ts): its registry entry,
 * all bound the same way, and its mapper, which reads the body as the command's own body schema
 * parses it.
 */
function commandOperation<N extends CaseCommandName>(
  contract: CommandContract<N>,
  map: Mapper<z.output<(typeof commandBodies)[N]>>,
  { prepare, ...before }: Pick<CaseCommand, "hold" | "lockFirst"> & Pick<Operation, "prepare"> = {},
): CaseCommand {
  // The entry for this command's own name, so its output is this command's body. TypeScript reads
  // an index by a generic name as the union of every entry, so the correlation needs this cast.
  const body = commandBodies[contract.name] as unknown as z.ZodType<
    z.output<(typeof commandBodies)[N]>
  >;
  const command: CaseCommand = {
    name: contract.name,
    confirmation: contract.confirmation,
    map: (ctx, loaded, raw, vars, prepared) => {
      // The registry parsed the body already; a service method's body, such as the emailed page's
      // file name, is refused here as the registry would refuse it.
      const parsed = body.safeParse(raw, plainParse);
      if (!parsed.success) throw invalidRequest(parsed.error, body);
      return map(ctx, loaded, parsed.data, vars, prepared);
    },
    ...before,
    operation: implement(contract, {
      ...(prepare ? { prepare } : {}),
      async handler(ctx, raw, prepared) {
        const { project_id, case_id, expected_version, ...rest } = raw as Record<string, unknown> &
          z.output<typeof contracts.CaseCommandEnvelope>;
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

type DecideBody = z.output<typeof commandBodies.decide>;

/** The stand-in a dry run decides with while the reason is still to be written; never stored. */
const REASON_TO_COME = "-";

/**
 * The engine's `decide` for a body: every channel cites every current item on the Case
 * (docs/api-surface.md), but an External Participant the items toward their Requirement (2).
 */
const decideInput = (
  state: CaseState,
  b: DecideBody,
  actor: Pick<Actor, "id" | "kind">,
): Extract<CommandInput, { command: "decide" }> => ({
  command: "decide",
  requirementId: b.requirement_id,
  decisionId: uuidv7(),
  outcome: b.outcome,
  ...(b.rationale ? { rationale: b.rationale } : {}),
  evidenceIds: decisionEvidenceIds(state, { actor, requirementId: b.requirement_id }),
  ...(b.evidence_ids ? { shownEvidenceIds: b.evidence_ids } : {}),
  ...(b.on_behalf_of ? { onBehalfOf: b.on_behalf_of } : {}),
  ...(b.condition_text ? { conditionText: b.condition_text } : {}),
});

/** What a decide puts in scope of its Checks when it submits: a satisfying Outcome on a submission Requirement. */
function submitScope(
  b: DecideBody & { project_id: string; case_id: string },
  state: CaseState,
): RunsInput | null {
  const r = requirementSpecOf(state)(b.requirement_id);
  const submits =
    r?.kind === "submission" &&
    r.outcomes.some((o) => o.name === b.outcome && o.effect === "satisfies");
  return submits
    ? { project_id: b.project_id, case_id: b.case_id, requirement_id: b.requirement_id }
    : null;
}

/**
 * `remind` (wave 7, CL-3): the Requirement's open Assignments read under the Case lock say whom it
 * reminds, by `remindTargets`, the one computation that gives both the people told and what the
 * dry run and the entry name (a pool by its Role, never its members, DECISIONS.md), and the Case's
 * history when this person last reminded about it. Once the entry is recorded, each of those people
 * is told once, in a notice that names who reminded them; the person reminding never is. A manual
 * reminder is apart from the scheduled ones: it counts against no Assignment's cap and moves none
 * of their times, and the entry is its record.
 */
const mapRemind: Mapper<z.output<typeof commandBodies.remind>> = async (ctx, loaded, b, vars) => {
  vars.requirement = requirementName(loaded, b.requirement_id);
  const open = await rows<RemindedAssignment>(
    ctx.tx,
    sql`SELECT a.id, a.assignee_actor_id, a.assignee_role
          FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${loaded.row.id} AND cr.requirement_id = ${b.requirement_id} AND a.status = 'open'
         ORDER BY a.id FOR UPDATE OF a`,
  );
  const last = await one<{ at: Date | null }>(
    ctx.tx,
    sql`SELECT max(h.occurred_at) AS at FROM case_history h
          JOIN case_requirements cr ON cr.id = h.case_requirement_id
         WHERE h.case_id = ${loaded.row.id} AND cr.requirement_id = ${b.requirement_id}
           AND h.command = 'remind' AND h.actor_id = ${ctx.actor.id}`,
  );
  const requirement = evaluate(loaded.state, ctx.now, undefined, ctx.actor.id).requirements.find(
    (r) => r.id === b.requirement_id,
  );
  const targets = await readRemindTargets(ctx.tx, {
    loaded,
    open,
    requirement,
    self: ctx.actor.id,
    now: ctx.now,
  });
  const { asking } = targets;
  vars.recipients = remindedWhom(
    { actor_ids: asking.actorIds, roles: asking.roles },
    loaded.state.names.actors,
    ctx.actor.id,
  );
  return {
    input: {
      command: "remind",
      requirementId: b.requirement_id,
      asking,
      onlyYou: targets.onlyYou,
      unreached: targets.unreached,
      lastRemindedAt: last?.at ?? null,
    },
    async afterPersist(after, historyId) {
      await noticeManualReminder(after, {
        loaded,
        recipients: targets.recipients,
        historyId,
      });
    },
  };
};

/**
 * A decision that completes a step other than a submission, made beside the concerns its caller
 * names (`concerns_seen`), is refused while the case holds a concern not among them, or a check on a
 * file it held before this still runs (clarity critique, decider). Left out, nothing is held.
 */
async function holdForConcerns(
  ctx: OperationContext,
  request: { projectId: string; caseId: string; body: DecideBody },
  state: CaseState,
  refuse: Refuse,
) {
  const seen = request.body.concerns_seen;
  if (seen === undefined) return;
  const spec = requirementSpecOf(state)(request.body.requirement_id);
  const outcome = spec?.outcomes?.find((o) => o.name === request.body.outcome);
  if (!spec || spec.kind === "submission" || !outcome || !isSatisfying(outcome.effect)) return;
  const loaded = await loadCase(ctx, { caseId: request.caseId, projectId: request.projectId });
  const { checks, shown } = await currentEvidence(ctx, loaded);
  const concerns = concernsFrom(shown, checks.requirements);
  const unseen = concerns.filter((c) => !seen.includes(c.id));
  if (unseen.length)
    throw refuse(refusals.concernsUnseen(unseen.length), {
      concerns: concerns.map((c) => ({ check_run_id: c.id, sentence: c.sentence })),
    });
  if (await checksRunning(ctx, loaded.row.id)) throw refuse(refusals.checksRunning());
}

/** Every command, declared once each. */
export const caseCommands = {
  decide: commandOperation(
    contracts.decide,
    async (ctx, loaded, b, vars) => {
      vars.requirement = requirementName(loaded, b.requirement_id);
      vars.outcome = b.outcome;
      if (ctx.dryRun) vars.overrides = await overridesConfirmed(ctx.tx, b.check_overrides);
      const input = decideInput(loaded.state, b, ctx.actor);
      // A dry run reports what the decision changes, which the reason's words never change, so it
      // answers without one; the decision sent is refused at the reason as ever (wave 7, core-loop).
      if (ctx.dryRun && !b.rationale?.trim()) input.rationale = REASON_TO_COME;
      const asks = await asksForDecide(ctx, loaded, b, input);
      // Who a Condition the decision sets asks, resolved as for a Requirement written inline (2).
      const set = conditionRequirementsOf(
        loaded.state,
        b.requirement_id,
        b.outcome,
        b.condition_text,
      );
      const state = await withEligibilityFor(ctx, loaded, set);
      // The engine keeps what each ask is about, which a document ask's missing file reads (A).
      return asks
        ? { input: { ...input, asks: asks.map((a) => a.about) }, state, asks }
        : { input, state };
    },
    {
      // The Checks of a submit the engine would accept now are asked for before the lock.
      prepare: (deps, caller, raw) => {
        const input = raw as DecideBody & { project_id: string; case_id: string };
        return prepareHold(deps, caller, "decide", input, async (ctx) => {
          const loaded = await loadCase(ctx, {
            caseId: input.case_id,
            projectId: input.project_id,
          });
          const actor = actorFor(ctx, input.project_id);
          const accepted =
            !commandAuthority({ state: loaded.state, actor }, "decide") &&
            preview(loaded.state, decideInput(loaded.state, input, actor), actor, ctx.now).ok;
          return accepted ? submitScope(input, loaded.state) : null;
        });
      },
      hold: async (ctx, { projectId, caseId, body }, state, refuse) => {
        const b = body as DecideBody;
        const scope = submitScope({ project_id: projectId, case_id: caseId, ...b }, state);
        const held = await holdUnderLock(ctx, scope, b.check_overrides, refuse);
        // Last, once the engine and the Checks that hold a submit have accepted it: the concerns
        // the caller was shown, judged under the lock, so one found since is never decided past.
        await holdForConcerns(ctx, { projectId, caseId, body: b }, state, refuse);
        return held;
      },
    },
  ),
  reconfirm: commandOperation(contracts.reconfirm, async (_ctx, loaded, b, vars) => {
    const decision = loaded.state.decisions.find((d) => d.id === b.decision_id);
    vars.requirement = requirementName(loaded, decision?.requirementId);
    return {
      input: {
        command: "reconfirm",
        decisionId: uuidv7(),
        reconfirmsDecisionId: b.decision_id,
        ...(b.on_behalf_of ? { onBehalfOf: b.on_behalf_of } : {}),
      },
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
    { prepare: (deps, caller, input) => readUpload(deps, caller, input as UploadBody) },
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
  "override-veto": commandOperation(contracts.overrideVeto, requirementWithReason("override-veto")),
  reassign: commandOperation(contracts.reassign, async (_ctx, loaded, b, vars) => {
    vars.requirement = requirementName(loaded, b.requirement_id);
    return {
      input: {
        command: "reassign",
        requirementId: b.requirement_id,
        actorIds: b.assignee_actor_ids,
      },
    };
  }),
  "claim-assignment": commandOperation(contracts.claimAssignment, async (_ctx, loaded, b, vars) => {
    vars.requirement = requirementName(loaded, b.requirement_id);
    vars.act = b.aside
      ? "Stepping aside from"
      : b.release
        ? "Unassigning you from"
        : "Assigning you";
    const claim = b.aside ? "aside" : b.release ? "release" : "take";
    const input = { command: "reassign", requirementId: b.requirement_id, claim } as const;
    return { input };
  }),
  "reopen-requirement": commandOperation(
    contracts.reopenRequirement,
    requirementWithReason("reopen-requirement"),
  ),
  "close-case": commandOperation(contracts.closeCase, async (_ctx, _loaded, b, vars) => {
    vars.reason = b.reason;
    return { input: { command: "close-case", reason: b.reason } };
  }),
  "reopen-case": commandOperation(contracts.reopenCase, mapReopenCase, {
    lockFirst: lockRecordFirst,
  }),
  "migrate-case": commandOperation(contracts.migrateCase, mapMigrateCase),
  remind: commandOperation(contracts.remind, mapRemind),
};

export const commandOperations: Operation[] = Object.values(caseCommands).map((c) => c.operation);
