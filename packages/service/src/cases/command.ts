import { uuidv7 } from "@ofrecord/db/ids";
import {
  type CaseState,
  type CommandInput,
  evaluate,
  migrationPlan,
  noDifference,
  preview,
  run,
  targetsJudgement,
} from "@ofrecord/engine";
import {
  AddEvidence,
  AddRequirement,
  CloseCase,
  Decide,
  type Difference,
  type Evaluation,
  MigrateCase,
  ProcessDefinition,
  Reassign,
  Reconfirm,
  RemoveRequirement,
  ReopenRequirement,
  type Requirement,
  SetFact,
  WaiveRequirement,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { invalid, notFound, notPermitted, refused, ServiceError } from "../errors.ts";
import { resolveReferences } from "../processes/references.ts";
import { checkValue, readValues, setValues, toLiteral } from "../records/values.ts";
import {
  defineOperation,
  isHuman,
  type Operation,
  type OperationContext,
} from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one } from "../session/index.ts";
import { actorFor } from "./actor.ts";
import { confirmationText } from "./confirmation.ts";
import { resolveEligibility } from "./eligibility.ts";
import { historyCommand } from "./history.ts";
import { type LoadedCase, loadCase, withDocumentName } from "./load-state.ts";
import { currentXid, entryInstant, persistResult } from "./persist.ts";
import { type CaseRow, CommandOutput, caseColumns } from "./rows.ts";

/**
 * The command transaction (docs/case-model.md, Execution core): lock, load, check, apply, evaluate
 * again, append history, rewrite projections, enqueue events, all in the transaction the executor
 * opened. A refusal rolls back and is written to the audit log afterwards.
 */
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
  confirmationVars: ConfirmationVars;
}

type Mapper = (
  ctx: OperationContext,
  loaded: LoadedCase,
  body: Record<string, unknown>,
  vars: ConfirmationVars,
) => Promise<Mapped>;

const requirementName = (loaded: LoadedCase, id: string | undefined) => {
  if (!id) return undefined;
  const fromDefinition = loaded.definition.requirements.find((r) => r.id === id);
  if (fromDefinition) return fromDefinition.name;
  for (const c of loaded.state.changes) {
    if (c.kind === "added" && c.requirementId === id && c.spec) return c.spec.name;
  }
  return id;
};

/** A body that names a Requirement and carries a reason maps the same way for four commands. */
const requirementWithReason =
  (command: "remove-requirement" | "waive-requirement" | "reopen-requirement"): Mapper =>
  async (_ctx, loaded, body, vars) => {
    const b = RemoveRequirement.parse(body);
    vars.requirement = requirementName(loaded, b.requirement_id);
    vars.reason = b.reason;
    return {
      input: { command, requirementId: b.requirement_id, reason: b.reason },
      confirmationVars: vars,
    };
  };

const versionNotReady = () =>
  refused({
    code: "version-not-ready",
    message: "Only a ready version can be added as evidence.",
  });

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
  if (seen.status !== "ready") throw versionNotReady();
  // Both rows are read under a share lock, in the order Case, Version, Document, so processing
  // that moves the Document's current Version either waits for this binding to commit and then
  // sees it among the Evidence it marks stale, or commits first and this binding reads the new
  // current Version (docs/documents.md, Versions on Cases). A ready Version stays ready.
  const v = await one<{
    id: string;
    status: string;
    document_id: string;
    source_changed_at: Date | null;
  }>(
    ctx.tx,
    sql`SELECT id, status, document_id, source_changed_at FROM document_versions WHERE id = ${b.document_version_id} FOR SHARE`,
  );
  if (!v) throw notFound("That document version was not found.");
  if (v.status !== "ready") throw versionNotReady();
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
  };
}

async function mapFormEvidence(
  ctx: OperationContext,
  loaded: LoadedCase,
  b: z.output<typeof AddEvidence>,
  vars: ConfirmationVars,
): Promise<Mapped> {
  if (!b.form_response_id) throw invalid("Name the form response to add.");
  const fr = await one<{ id: string; project_id: string; form_id: string }>(
    ctx.tx,
    sql`SELECT fr.id, fr.project_id, fv.form_id FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id WHERE fr.id = ${b.form_response_id}`,
  );
  if (!fr || fr.project_id !== loaded.projectId) {
    throw notFound("That form response was not found.");
  }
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

/** One mapper per command: the wire body to the engine input, with the lookups the body implies. */
const mappers: Record<string, Mapper> = {
  async decide(_ctx, loaded, body, vars) {
    const b = Decide.parse(body);
    vars.requirement = requirementName(loaded, b.requirement_id);
    vars.outcome = b.outcome;
    return {
      input: {
        command: "decide",
        requirementId: b.requirement_id,
        decisionId: uuidv7(),
        outcome: b.outcome,
        ...(b.rationale ? { rationale: b.rationale } : {}),
        ...(b.evidence_ids ? { evidenceIds: b.evidence_ids } : {}),
      },
      confirmationVars: vars,
    };
  },
  async reconfirm(_ctx, loaded, body, vars) {
    const b = Reconfirm.parse(body);
    const decision = loaded.state.decisions.find((d) => d.id === b.decision_id);
    vars.requirement = requirementName(loaded, decision?.requirementId);
    return {
      input: { command: "reconfirm", decisionId: uuidv7(), reconfirmsDecisionId: b.decision_id },
      confirmationVars: vars,
    };
  },
  "add-evidence": async (ctx, loaded, body, vars) => {
    const b = AddEvidence.parse(body);
    vars.requirement = requirementName(loaded, b.requirement_id);
    return b.kind === "document"
      ? mapDocumentEvidence(ctx, loaded, b, vars)
      : mapFormEvidence(ctx, loaded, b, vars);
  },
  "set-fact": async (ctx, loaded, body, vars) => {
    const b = SetFact.parse(body);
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
    const elements = checkValue(attribute, b.value);
    const stored = attribute.is_multi_value ? elements : (elements[0] ?? null);
    vars.attribute = attribute.name;
    const current = await readValues(ctx.tx, { case_id: loaded.row.id }, [attribute], null);
    const unchanged = JSON.stringify(current[attribute.slug] ?? null) === JSON.stringify(stored);
    return {
      input: {
        command: "set-fact",
        attribute: attribute.slug,
        value: toLiteral(attribute, stored),
      },
      attributeValueId: uuidv7(),
      ...(unchanged ? { unchanged: true as const } : {}),
      confirmationVars: vars,
    };
  },
  "add-requirement": async (ctx, loaded, body, vars) => {
    const b = AddRequirement.parse(body);
    vars.requirement = b.requirement?.name ?? requirementName(loaded, b.requirement_id);
    vars.reason = b.reason;
    const references = b.requirement
      ? await resolveReferences(ctx.tx, {
          projectId: loaded.projectId,
          objectId: loaded.processObjectId,
          processId: loaded.row.process_id,
        })
      : undefined;
    // An inline Requirement is not in the definition the loader resolved eligibility for, so who
    // may work toward it is resolved here; otherwise a `members` policy would ask nobody. A
    // Requirement the Case already knows keeps the eligibility the loader resolved.
    const eligibility = b.requirement
      ? await resolveEligibility(ctx.tx, loaded.projectId, [b.requirement as Requirement])
      : undefined;
    return {
      input: {
        command: "add-requirement",
        ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
        ...(b.requirement ? { requirement: b.requirement as Requirement } : {}),
        reason: b.reason,
        ...(references ? { references } : {}),
      },
      ...(eligibility
        ? {
            state: {
              ...loaded.state,
              eligibility: { ...eligibility, ...loaded.state.eligibility },
            },
          }
        : {}),
      confirmationVars: vars,
    };
  },
  "remove-requirement": requirementWithReason("remove-requirement"),
  "waive-requirement": requirementWithReason("waive-requirement"),
  "reopen-requirement": requirementWithReason("reopen-requirement"),
  async reassign(_ctx, loaded, body, vars) {
    const b = Reassign.parse(body);
    vars.requirement = requirementName(loaded, b.requirement_id);
    return {
      input: {
        command: "reassign",
        requirementId: b.requirement_id,
        actorIds: b.assignee_actor_ids,
      },
      confirmationVars: vars,
    };
  },
  "close-case": async (_ctx, _loaded, body, vars) => {
    const b = CloseCase.parse(body);
    vars.reason = b.reason;
    return { input: { command: "close-case", reason: b.reason }, confirmationVars: vars };
  },
  "migrate-case": async (ctx, loaded, body, vars) => {
    const b = MigrateCase.parse(body);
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
    return {
      input: { command: "migrate-case", definition },
      migration: { versionId: version.id, definition, versionNumber: version.version_number },
      confirmationVars: vars,
    };
  },
};

export interface CommandRequest {
  projectId: string;
  caseId: string;
  command: string;
  body: Record<string, unknown>;
  expectedVersion?: number | undefined;
  confirmation?: string;
  tierByRequirementKind?: boolean;
}

type Output = z.input<typeof CommandOutput>;

const loadRow = (ctx: OperationContext, caseId: string) =>
  exactlyOne<CaseRow>(ctx.tx, sql`SELECT ${caseColumns} FROM cases WHERE id = ${caseId}`, "case");

/** The answer when the command changes nothing: the Case as it stands and no history row. */
const unchangedAnswer = (
  row: CaseRow,
  state: CaseState,
  ctx: OperationContext,
  now: Date,
  projectId: string,
  difference: Difference,
): Output => ({
  case: row,
  evaluation: evaluate(state, now, actorFor(ctx, projectId)),
  history_id: null,
  xid: null,
  difference,
});

const previewAnswer = (
  before: Evaluation,
  after: Evaluation,
  difference: Difference,
  request: CommandRequest,
  vars: ConfirmationVars,
): Output => ({
  dry_run: true,
  before,
  after,
  difference,
  confirmation: confirmationText(request.confirmation, vars, difference),
});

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
 * A migration that changes nothing advances the pointer and writes no history (DECISIONS.md).
 * Returns the answer when that applies, else null so the runner continues.
 */
async function emptyMigration(
  ctx: OperationContext,
  loaded: LoadedCase,
  mapped: Mapped,
  request: CommandRequest,
  now: Date,
): Promise<Output | null> {
  if (!mapped.migration) return null;
  const plan = migrationPlan(loaded.state, mapped.migration.definition, now);
  if (plan.added.length || plan.removed.length || plan.migrated.length) return null;
  const difference = noDifference();
  if (ctx.dryRun) {
    const evaluation = evaluate(loaded.state, now, actorFor(ctx, request.projectId));
    return previewAnswer(evaluation, evaluation, difference, request, mapped.confirmationVars);
  }
  await ctx.tx.execute(
    sql`UPDATE cases SET process_version_id = ${mapped.migration.versionId} WHERE id = ${loaded.row.id}`,
  );
  const row = await loadRow(ctx, loaded.row.id);
  return unchangedAnswer(row, loaded.state, ctx, now, request.projectId, difference);
}

export async function runCaseCommand(
  ctx: OperationContext,
  request: CommandRequest,
): Promise<Output> {
  const mapper = mappers[request.command];
  if (!mapper) throw invalid("That command is not known.");
  const loaded = await loadCase(ctx.tx, {
    caseId: request.caseId,
    projectId: request.projectId,
    forUpdate: true,
  });
  // The entry's one instant, read once the Case is locked (persist.ts, `entryInstant`): the engine
  // runs with it and every row and event the command writes records it.
  const now = await entryInstant(ctx.tx, loaded.row.id, ctx.clock.now());
  const actor = actorFor(ctx, request.projectId);
  if (request.expectedVersion !== undefined && request.expectedVersion !== loaded.row.version) {
    throw new ServiceError("conflict", "The case changed since you last saw it.", {
      current: { case: loaded.row, evaluation: evaluate(loaded.state, now, actor) },
    });
  }
  const mapped = await mapper(ctx, loaded, request.body, { case: `Case ${loaded.row.number}` });
  const state = mapped.state ?? loaded.state;
  if (
    request.tierByRequirementKind &&
    !isHuman(ctx.actor.kind) &&
    targetsJudgement(state, mapped.input, now)
  ) {
    throw notPermitted("Only a person can decide a review or an approval.");
  }

  const migrated = await emptyMigration(ctx, loaded, mapped, request, now);
  if (migrated) return migrated;

  if (ctx.dryRun) {
    const result = preview(state, mapped.input, actor, now);
    if (!result.ok) throw refused(result.refusal);
    return previewAnswer(
      result.before,
      result.after,
      result.difference,
      request,
      mapped.confirmationVars,
    );
  }
  if (mapped.unchanged) {
    return unchangedAnswer(loaded.row, state, ctx, now, request.projectId, noDifference());
  }

  const result = run(state, mapped.input, actor, now);
  if (!result.ok) throw refusedWithAudit(ctx, loaded.row.id, request.command, result.refusal);
  if (!result.changed) {
    return unchangedAnswer(loaded.row, state, ctx, now, request.projectId, result.difference);
  }
  const historyId = uuidv7();
  await persistResult({
    ctx,
    loaded,
    result,
    historyId,
    ...(mapped.attributeValueId ? { attributeValueId: mapped.attributeValueId } : {}),
    processVersionId: mapped.migration?.versionId ?? loaded.row.process_version_id,
    command: historyCommand(request.command),
    ...(ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
    now,
  });
  if (mapped.input.command === "set-fact" && mapped.attributeValueId) {
    const slug = mapped.input.attribute;
    const attribute = loaded.attributes.find((a) => a.slug === slug);
    if (attribute) {
      await setValues(ctx.tx, {
        organizationId: ctx.session.organizationId,
        projectId: loaded.projectId,
        owner: { case_id: loaded.row.id },
        attributes: [attribute],
        values: { [attribute.slug]: (request.body as { value: unknown }).value },
        actorId: ctx.actor.id,
        channel: ctx.channel,
        historyId,
        now,
        firstValueId: mapped.attributeValueId,
      });
    }
  }
  return {
    case: await loadRow(ctx, loaded.row.id),
    evaluation: evaluate(result.state, now, actor),
    history_id: historyId,
    xid: await currentXid(ctx.tx, historyId),
    difference: result.difference,
  };
}

/** One registry entry per command, all bound the same way (docs/api-surface.md, Processes and Cases). */
function commandOperation<B extends z.ZodRawShape>(spec: {
  name: string;
  tier: 2 | 3 | 4;
  tierByRequirementKind?: true;
  body: z.ZodObject<B>;
  permissions: string[];
  confirmation: string;
  description: string;
  destructive?: true;
  errors?: string[];
}): Operation {
  const input = z
    .object({
      project_id: z.string(),
      case_id: z.string(),
      expected_version: z.number().int().optional(),
    })
    .extend(spec.body.shape);
  return defineOperation({
    name: spec.name,
    group: "cases",
    kind: "command",
    tier: spec.tier,
    ...(spec.tierByRequirementKind ? { tierByRequirementKind: true as const } : {}),
    method: "POST",
    path: `/projects/{project_id}/cases/{case_id}/${spec.name}`,
    input,
    output: CommandOutput,
    permissions: spec.permissions,
    confirmation: spec.confirmation,
    ...(spec.destructive ? { destructive: true as const } : {}),
    errors: spec.errors ?? [],
    phase: 1,
    description: spec.description,
    async handler(ctx, raw) {
      const { project_id, case_id, expected_version, ...body } = raw as Record<string, unknown> & {
        project_id: string;
        case_id: string;
        expected_version?: number;
      };
      return runCaseCommand(ctx, {
        projectId: project_id,
        caseId: case_id,
        command: spec.name,
        body,
        expectedVersion: expected_version,
        confirmation: spec.confirmation,
        ...(spec.tierByRequirementKind ? { tierByRequirementKind: true } : {}),
      });
    },
  }) as unknown as Operation;
}

export const commandOperations: Operation[] = [
  commandOperation({
    name: "decide",
    tier: 4,
    tierByRequirementKind: true,
    body: Decide,
    permissions: ["project.assignments.complete"],
    confirmation: "Record {outcome} on {requirement} for {case}. {difference}",
    description:
      "Records a decision on a requirement: the outcome, the rationale, and the evidence cited.",
    errors: [
      "not-permitted",
      "not-eligible",
      "separation-of-duties",
      "unknown-requirement",
      "not-open",
      "blocked",
      "unknown-outcome",
      "rationale-required",
      "evidence-replaced",
      "evidence-unknown",
      "evidence-missing",
      "no-policy-version",
      "case-ended",
    ],
  }),
  commandOperation({
    name: "reconfirm",
    tier: 4,
    tierByRequirementKind: true,
    body: Reconfirm,
    permissions: ["project.assignments.complete"],
    confirmation: "Reconfirm the decision on {requirement} for {case}.",
    description: "Affirms an earlier decision against the current evidence.",
    errors: [
      "unknown-decision",
      "reconfirm-not-needed",
      "decision-superseded",
      "not-eligible",
      "case-ended",
    ],
  }),
  commandOperation({
    name: "add-evidence",
    tier: 2,
    body: AddEvidence,
    permissions: ["project.write"],
    confirmation: "Add {document} to {case}. {difference}",
    description:
      "Binds a ready document version or a form response to the case, optionally toward a requirement in a role. Returns the impact preview.",
    errors: ["evidence-target-closed", "version-not-ready", "document-archived", "case-ended"],
  }),
  commandOperation({
    name: "set-fact",
    tier: 2,
    body: SetFact,
    permissions: ["project.write"],
    confirmation: "Change {attribute} on {case}. {difference}",
    description: "Changes a case attribute value. Returns the impact preview.",
    errors: ["unknown-attribute", "record-attribute", "case-ended"],
  }),
  commandOperation({
    name: "add-requirement",
    tier: 3,
    body: AddRequirement,
    permissions: ["project.route"],
    confirmation: "Add {requirement} to {case}. {difference}",
    description:
      "Adds a requirement to the case: a discretionary one by id, or an inline definition checked like a saved one.",
    errors: [
      "not-permitted",
      "already-present",
      "requirement-unnamed",
      "not-discretionary",
      "invalid-requirement",
      "case-ended",
    ],
  }),
  commandOperation({
    name: "remove-requirement",
    tier: 3,
    body: RemoveRequirement,
    permissions: ["project.route"],
    confirmation: "Remove {requirement} from {case}. {difference}",
    description: "Removes a requirement from the case; mandatory requirements cannot be removed.",
    destructive: true,
    errors: ["not-permitted", "unknown-requirement", "mandatory", "case-ended"],
  }),
  commandOperation({
    name: "waive-requirement",
    tier: 4,
    body: WaiveRequirement,
    permissions: ["project.waive"],
    confirmation: "Waive {requirement} on {case}: {reason}. {difference}",
    description: "Excuses a requirement by authority, with a reason.",
    errors: ["not-permitted", "unknown-requirement", "waive-blocked", "case-ended"],
  }),
  commandOperation({
    name: "reassign",
    tier: 2,
    body: Reassign,
    permissions: ["project.assignments.manage"],
    confirmation: "Reassign {requirement} on {case}.",
    description: "Changes who is asked to act on a requirement, without touching decisions.",
    errors: [
      "reassign-not-eligible",
      "reassign-no-one",
      "reassign-all",
      "reassign-not-allowed",
      "case-ended",
    ],
  }),
  commandOperation({
    name: "reopen-requirement",
    tier: 3,
    body: ReopenRequirement,
    permissions: ["project.route"],
    confirmation: "Reopen {requirement} on {case}. {difference}",
    description:
      "Reopens a satisfied, waived, or vetoed requirement; its decisions are superseded.",
    errors: ["not-permitted", "unknown-requirement", "not-open", "case-ended"],
  }),
  commandOperation({
    name: "close-case",
    tier: 3,
    body: CloseCase,
    permissions: ["project.route"],
    confirmation: "Close {case}: {reason}.",
    description: "Ends the case as closed, with a reason.",
    destructive: true,
    errors: ["not-permitted", "close-blocked", "case-ended"],
  }),
  commandOperation({
    name: "migrate-case",
    tier: 3,
    body: MigrateCase,
    permissions: ["project.route"],
    confirmation: "Move {case} to version {version} of its process. {difference}",
    description: "Applies a newer process version's difference to the case. Preview first.",
    errors: ["not-permitted", "not-newer", "case-ended"],
  }),
];
