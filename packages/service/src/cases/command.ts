import { uuidv7 } from "@ofrecord/db/ids";
import {
  type Actor,
  type CommandInput,
  evaluate,
  migrationPlan,
  preview,
  run,
} from "@ofrecord/engine";
import {
  AddEvidence,
  AddRequirement,
  CloseCase,
  Decide,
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
import { defineOperation, type Operation, type OperationContext } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { confirmationText } from "./confirmation.ts";
import { allRequirements } from "./eligibility.ts";
import { type LoadedCase, loadCase } from "./load-state.ts";
import { currentXid, persistResult } from "./persist.ts";
import { type CaseRow, CommandOutput, caseColumns } from "./rows.ts";

/**
 * The command transaction (docs/case-model.md, Execution core): lock, load, check, apply, evaluate
 * again, append history, rewrite projections, enqueue events, all in the transaction the executor
 * opened. A refusal rolls back and is written to the audit log afterwards.
 */
const human = new Set(["member", "external_participant"]);

interface Mapped {
  input: CommandInput;
  /** The value row `set-fact` writes, minted before the engine runs. */
  attributeValueId?: string;
  /** `set-fact` with the value the Case already holds: nothing to record. */
  unchanged?: true;
  /** The definition `migrate-case` moves to. */
  migration?: { versionId: string; definition: ProcessDefinition; versionNumber: number };
  confirmationVars: Record<string, string | number | undefined>;
}

const actorFor = (ctx: OperationContext, projectId: string): Actor => ({
  id: ctx.actor.id,
  kind: ctx.actor.kind,
  permissions: [...ctx.permissions.project(projectId)],
});

const requirementName = (loaded: LoadedCase, id: string | undefined) => {
  if (!id) return undefined;
  const fromDefinition = loaded.definition.requirements.find((r) => r.id === id);
  if (fromDefinition) return fromDefinition.name;
  for (const c of loaded.state.changes) {
    if (c.kind === "added" && c.requirementId === id && c.spec) return c.spec.name;
  }
  return id;
};

async function mapInput(
  ctx: OperationContext,
  loaded: LoadedCase,
  command: string,
  body: Record<string, unknown>,
): Promise<Mapped> {
  const vars: Mapped["confirmationVars"] = { case: `Case ${loaded.row.number}` };
  switch (command) {
    case "decide": {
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
    }
    case "reconfirm": {
      const b = Reconfirm.parse(body);
      const decision = loaded.state.decisions.find((d) => d.id === b.decision_id);
      vars.requirement = requirementName(loaded, decision?.requirementId);
      return {
        input: { command: "reconfirm", decisionId: uuidv7(), reconfirmsDecisionId: b.decision_id },
        confirmationVars: vars,
      };
    }
    case "add-evidence": {
      const b = AddEvidence.parse(body);
      vars.requirement = requirementName(loaded, b.requirement_id);
      const evidenceId = uuidv7();
      if (b.kind === "document") {
        if (!b.document_version_id) throw invalid("Name the document version to add.");
        const v = await one<{
          id: string;
          status: string;
          document_id: string;
          project_id: string | null;
        }>(
          ctx.tx,
          sql`SELECT id, status, document_id, project_id FROM document_versions WHERE id = ${b.document_version_id}`,
        );
        if (!v) throw notFound("That document version was not found.");
        if (v.status !== "ready")
          throw refused({
            code: "version-not-ready",
            message: "Only a ready version can be added as evidence.",
          });
        const d = await one<{
          id: string;
          name: string;
          document_type_slug: string;
          current_version_id: string | null;
          archived_at: Date | null;
        }>(
          ctx.tx,
          sql`SELECT id, name, document_type_slug, current_version_id, archived_at FROM documents WHERE id = ${v.document_id}`,
        );
        if (!d) throw notFound("That document was not found.");
        if (d.archived_at)
          throw refused({
            code: "document-archived",
            message: "An archived document cannot be added as evidence.",
          });
        loaded.state.names.documents[d.id] = d.name;
        vars.document = d.name;
        return {
          input: {
            command: "add-evidence",
            evidenceId,
            kind: "document",
            ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
            ...(b.role ? { role: b.role } : {}),
            documentId: d.id,
            documentVersionId: v.id,
            documentTypeSlug: d.document_type_slug,
            ...(d.current_version_id ? { documentCurrentVersionId: d.current_version_id } : {}),
          },
          confirmationVars: vars,
        };
      }
      if (!b.form_response_id) throw invalid("Name the form response to add.");
      const fr = await one<{ id: string; project_id: string; form_id: string }>(
        ctx.tx,
        sql`SELECT fr.id, fr.project_id, fv.form_id FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id WHERE fr.id = ${b.form_response_id}`,
      );
      if (!fr || fr.project_id !== loaded.projectId)
        throw notFound("That form response was not found.");
      return {
        input: {
          command: "add-evidence",
          evidenceId,
          kind: "form_response",
          ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
          ...(b.role ? { role: b.role } : {}),
          formId: fr.form_id,
          formResponseId: fr.id,
        },
        confirmationVars: vars,
      };
    }
    case "set-fact": {
      const b = SetFact.parse(body);
      const attribute = loaded.attributes.find((a) => a.slug === b.attribute);
      if (!attribute)
        throw refused({
          code: "unknown-attribute",
          message: `There is no attribute named ${b.attribute} on this case.`,
        });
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
    }
    case "add-requirement": {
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
      return {
        input: {
          command: "add-requirement",
          ...(b.requirement_id ? { requirementId: b.requirement_id } : {}),
          ...(b.requirement ? { requirement: b.requirement as Requirement } : {}),
          reason: b.reason,
          ...(references ? { references } : {}),
        },
        confirmationVars: vars,
      };
    }
    case "remove-requirement": {
      const b = RemoveRequirement.parse(body);
      vars.requirement = requirementName(loaded, b.requirement_id);
      vars.reason = b.reason;
      return {
        input: { command: "remove-requirement", requirementId: b.requirement_id, reason: b.reason },
        confirmationVars: vars,
      };
    }
    case "waive-requirement": {
      const b = WaiveRequirement.parse(body);
      vars.requirement = requirementName(loaded, b.requirement_id);
      vars.reason = b.reason;
      return {
        input: { command: "waive-requirement", requirementId: b.requirement_id, reason: b.reason },
        confirmationVars: vars,
      };
    }
    case "reopen-requirement": {
      const b = ReopenRequirement.parse(body);
      vars.requirement = requirementName(loaded, b.requirement_id);
      vars.reason = b.reason;
      return {
        input: { command: "reopen-requirement", requirementId: b.requirement_id, reason: b.reason },
        confirmationVars: vars,
      };
    }
    case "reassign": {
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
    }
    case "close-case": {
      const b = CloseCase.parse(body);
      vars.reason = b.reason;
      return { input: { command: "close-case", reason: b.reason }, confirmationVars: vars };
    }
    case "migrate-case": {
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
      if (!version || version.process_id !== loaded.row.process_id)
        throw notFound("That process version was not found.");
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
    }
    default:
      throw invalid("That command is not known.");
  }
}

export interface CommandRequest {
  projectId: string;
  caseId: string;
  command: string;
  body: Record<string, unknown>;
  expectedVersion?: number | undefined;
  confirmation?: string;
  tierByRequirementKind?: boolean;
}

export async function runCaseCommand(
  ctx: OperationContext,
  request: CommandRequest,
): Promise<z.input<typeof CommandOutput>> {
  const loaded = await loadCase(ctx.tx, {
    caseId: request.caseId,
    projectId: request.projectId,
    forUpdate: true,
  });
  const actor = actorFor(ctx, request.projectId);
  if (request.expectedVersion !== undefined && request.expectedVersion !== loaded.row.version) {
    throw new ServiceError("conflict", "The case changed since you last saw it.", {
      current: { case: loaded.row, evaluation: evaluate(loaded.state, ctx.now, actor) },
    });
  }
  const mapped = await mapInput(ctx, loaded, request.command, request.body);
  if (request.tierByRequirementKind && !human.has(ctx.actor.kind)) {
    const requirementId =
      mapped.input.command === "decide"
        ? mapped.input.requirementId
        : loaded.state.decisions.find(
            (d) =>
              mapped.input.command === "reconfirm" && d.id === mapped.input.reconfirmsDecisionId,
          )?.requirementId;
    const added = loaded.state.changes
      .filter(
        (c): c is typeof c & { kind: "added"; spec: Requirement } =>
          c.kind === "added" && c.spec !== undefined,
      )
      .map((c) => c.spec);
    const kind = allRequirements(loaded.definition, added).find(
      (r) => r.id === requirementId,
    )?.kind;
    if (kind === "review" || kind === "approval")
      throw notPermitted("Only a person can decide a review or an approval.");
  }

  // A migration that changes nothing advances the pointer and writes no history (DECISIONS.md).
  if (mapped.migration) {
    const plan = migrationPlan(loaded.state, mapped.migration.definition, ctx.now);
    if (plan.added.length === 0 && plan.removed.length === 0 && plan.migrated.length === 0) {
      const evaluation = evaluate(loaded.state, ctx.now, actor);
      const empty = {
        introduced: [],
        withdrawn: [],
        needsReconfirmation: [],
        remainsValid: [],
        reopened: [],
        milestonesReached: [],
        milestonesLost: [],
        sentences: ["Nothing about this case changes."],
      };
      if (ctx.dryRun) {
        return {
          dry_run: true,
          before: evaluation,
          after: evaluation,
          difference: empty,
          confirmation: confirmationText(request.confirmation, mapped.confirmationVars, empty),
        };
      }
      await ctx.tx.execute(
        sql`UPDATE cases SET process_version_id = ${mapped.migration.versionId} WHERE id = ${loaded.row.id}`,
      );
      const row = await one<CaseRow>(
        ctx.tx,
        sql`SELECT ${caseColumns} FROM cases WHERE id = ${loaded.row.id}`,
      );
      return { case: row as CaseRow, evaluation, history_id: null, xid: null, difference: empty };
    }
  }

  if (ctx.dryRun) {
    const result = preview(loaded.state, mapped.input, actor, ctx.now);
    if (!result.ok) throw refused(result.refusal);
    return {
      dry_run: true,
      before: result.before,
      after: result.after,
      difference: result.difference,
      confirmation: confirmationText(
        request.confirmation,
        mapped.confirmationVars,
        result.difference,
      ),
    };
  }

  if (mapped.unchanged) {
    const evaluation = evaluate(loaded.state, ctx.now, actor);
    const empty = {
      introduced: [],
      withdrawn: [],
      needsReconfirmation: [],
      remainsValid: [],
      reopened: [],
      milestonesReached: [],
      milestonesLost: [],
      sentences: ["Nothing about this case changes."],
    };
    return { case: loaded.row, evaluation, history_id: null, xid: null, difference: empty };
  }
  const result = run(loaded.state, mapped.input, actor, ctx.now);
  if (!result.ok) {
    const error = refused(result.refusal);
    const { organizationId } = ctx.session;
    const { id: actorId } = ctx.actor;
    const channel = ctx.channel;
    const now = ctx.now;
    const caseId = loaded.row.id;
    error.afterRollback = (runIn) =>
      runIn(ctx.session, async (tx) => {
        await audit(
          tx,
          { organizationId, by: actorId, now },
          {
            kind: "command_refused",
            actorId,
            channel,
            subjectKind: "case",
            subjectId: caseId,
            detail: {
              command: request.command,
              code: result.refusal.code,
              message: result.refusal.message,
            },
          },
        );
      });
    throw error;
  }
  if (!result.changed) {
    const evaluation = evaluate(loaded.state, ctx.now, actor);
    return {
      case: loaded.row,
      evaluation,
      history_id: null,
      xid: null,
      difference: result.difference,
    };
  }
  const historyId = uuidv7();
  const sequence = loaded.state.lastSequence + 1;
  await persistResult({
    ctx,
    loaded,
    result,
    sequence,
    historyId,
    ...(mapped.attributeValueId ? { attributeValueId: mapped.attributeValueId } : {}),
    processVersionId: mapped.migration?.versionId ?? loaded.row.process_version_id,
    command: request.command.replace(/-/g, "_"),
    after: result.after,
    before: result.before,
    ...(ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
  });
  if (mapped.input.command === "set-fact" && mapped.attributeValueId) {
    const attribute = loaded.attributes.find(
      (a) => a.slug === (mapped.input as { attribute: string }).attribute,
    );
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
        now: ctx.now,
        firstValueId: mapped.attributeValueId,
      });
    }
  }
  const row = await one<CaseRow>(
    ctx.tx,
    sql`SELECT ${caseColumns} FROM cases WHERE id = ${loaded.row.id}`,
  );
  return {
    case: row as CaseRow,
    evaluation: evaluate(result.state, ctx.now, actor),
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
