import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { attributes } from "./attributes.ts";
import { caseHistory, cases } from "./cases.ts";
import { createdAt, emptyUuidArray, id, oneOf, timestamptz, updatedAt } from "./columns.ts";
import { documentVersions } from "./documents.ts";
import { formResponses } from "./forms.ts";
import { records } from "./objects.ts";
import {
  actorRef,
  createdBy,
  createdByActorId,
  organizationId,
  orgKey,
  orgRef,
  projectScope,
  type Scoped,
} from "./tenancy.ts";

export const requirementKinds = ["review", "approval", "submission", "acknowledgement"] as const;
export const enforcements = ["mandatory", "standard", "strict"] as const;
export const requirementStatuses = [
  "not_applicable",
  "open",
  "satisfied",
  "waived",
  "vetoed",
  "withdrawn",
] as const;
export const requirementOrigins = ["definition", "added", "condition"] as const;
export const assignmentStatuses = ["open", "completed", "no_longer_needed", "cancelled"] as const;
export const outcomeEffects = [
  "satisfies",
  "returns",
  "rejects",
  "vetoes",
  "satisfies_with_condition",
] as const;
export const evidenceKinds = ["document", "form_response"] as const;

export const caseRequirements = pgTable(
  "case_requirements",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    /** The Requirement id in the Process definition. */
    requirementId: text("requirement_id").notNull(),
    kind: text("kind", { enum: requirementKinds }).notNull(),
    enforcement: text("enforcement", { enum: enforcements }).notNull(),
    status: text("status", { enum: requirementStatuses }).notNull(),
    origin: text("origin", { enum: requirementOrigins }).notNull(),
    /** For added Requirements and Conditions. */
    spec: jsonb("spec").$type<Record<string, unknown>>(),
    openedAt: timestamptz("opened_at"),
    dueAt: timestamptz("due_at"),
    createdByHistoryId: uuid("created_by_history_id").notNull(),
    closedByHistoryId: uuid("closed_by_history_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("case_requirements", t),
    createdBy("case_requirements", t),
    projectScope("case_requirements", t),
    orgRef("case_requirements", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef(
      "case_requirements",
      t,
      t.createdByHistoryId,
      (): Scoped => caseHistory,
      "created_by_history_id",
    ),
    orgRef(
      "case_requirements",
      t,
      t.closedByHistoryId,
      (): Scoped => caseHistory,
      "closed_by_history_id",
    ),
    check("case_requirements_kind_check", oneOf(t.kind, requirementKinds)),
    check("case_requirements_enforcement_check", oneOf(t.enforcement, enforcements)),
    check("case_requirements_status_check", oneOf(t.status, requirementStatuses)),
    check("case_requirements_origin_check", oneOf(t.origin, requirementOrigins)),
    unique("case_requirements_case_id_requirement_id_unique").on(t.caseId, t.requirementId),
    index("case_requirements_created_by_history_id_idx").on(t.createdByHistoryId),
    index("case_requirements_closed_by_history_id_idx").on(t.closedByHistoryId),
  ],
);

/** A projection: one per Case Requirement per designated Actor, or one with a null assignee. */
export const assignments = pgTable(
  "assignments",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    caseRequirementId: uuid("case_requirement_id").notNull(),
    /** Null means any eligible Actor. */
    assigneeActorId: uuid("assignee_actor_id"),
    dueAt: timestamptz("due_at"),
    status: text("status", { enum: assignmentStatuses }).notNull().default("open"),
    completedByHistoryId: uuid("completed_by_history_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("assignments", t),
    createdBy("assignments", t),
    projectScope("assignments", t),
    orgRef("assignments", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef(
      "assignments",
      t,
      t.caseRequirementId,
      (): Scoped => caseRequirements,
      "case_requirement_id",
    ),
    actorRef("assignments", t, t.assigneeActorId, "assignee_actor_id"),
    orgRef(
      "assignments",
      t,
      t.completedByHistoryId,
      (): Scoped => caseHistory,
      "completed_by_history_id",
    ),
    check("assignments_status_check", oneOf(t.status, assignmentStatuses)),
    index("assignments_assignee_actor_id_status_idx").on(t.assigneeActorId, t.status),
    index("assignments_case_requirement_id_idx").on(t.caseRequirementId),
    index("assignments_case_id_idx").on(t.caseId),
    index("assignments_completed_by_history_id_idx").on(t.completedByHistoryId),
  ],
);

/** Immutable except `superseded_by_history_id`, set once from null. */
export const decisions = pgTable(
  "decisions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    caseRequirementId: uuid("case_requirement_id").notNull(),
    historyId: uuid("history_id").notNull(),
    requirementNameSnapshot: text("requirement_name_snapshot").notNull(),
    outcome: text("outcome").notNull(),
    effect: text("effect", { enum: outcomeEffects }).notNull(),
    actorId: uuid("actor_id").notNull(),
    actorDisplayNameSnapshot: text("actor_display_name_snapshot").notNull(),
    authority: text("authority").notNull(),
    onBehalfOfActorId: uuid("on_behalf_of_actor_id"),
    channel: text("channel").notNull(),
    rationale: text("rationale"),
    evidenceIds: uuid("evidence_ids").array().notNull().default(emptyUuidArray),
    policyVersionIds: uuid("policy_version_ids").array().notNull().default(emptyUuidArray),
    dueAtSnapshot: timestamptz("due_at_snapshot"),
    supersededByHistoryId: uuid("superseded_by_history_id"),
    /** Set on a reconfirmation: the Decision it affirms. */
    reconfirmsDecisionId: uuid("reconfirms_decision_id"),
    occurredAt: timestamptz("occurred_at").notNull().defaultNow(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("decisions", t),
    createdBy("decisions", t),
    projectScope("decisions", t),
    orgRef("decisions", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef(
      "decisions",
      t,
      t.caseRequirementId,
      (): Scoped => caseRequirements,
      "case_requirement_id",
    ),
    orgRef("decisions", t, t.historyId, (): Scoped => caseHistory, "history_id"),
    actorRef("decisions", t, t.actorId, "actor_id"),
    actorRef("decisions", t, t.onBehalfOfActorId, "on_behalf_of_actor_id"),
    orgRef(
      "decisions",
      t,
      t.supersededByHistoryId,
      (): Scoped => caseHistory,
      "superseded_by_history_id",
    ),
    orgRef(
      "decisions",
      t,
      t.reconfirmsDecisionId,
      (): Scoped => decisions,
      "reconfirms_decision_id",
    ),
    check("decisions_effect_check", oneOf(t.effect, outcomeEffects)),
    index("decisions_case_requirement_id_idx").on(t.caseRequirementId),
    index("decisions_reconfirms_decision_id_idx").on(t.reconfirmsDecisionId),
    index("decisions_case_id_idx").on(t.caseId),
    index("decisions_history_id_idx").on(t.historyId),
    index("decisions_actor_id_idx").on(t.actorId),
    index("decisions_superseded_by_history_id_idx").on(t.supersededByHistoryId),
  ],
);

export const evidence = pgTable(
  "evidence",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    caseRequirementId: uuid("case_requirement_id"),
    kind: text("kind", { enum: evidenceKinds }).notNull(),
    documentVersionId: uuid("document_version_id"),
    formResponseId: uuid("form_response_id"),
    role: text("role"),
    supersedesEvidenceId: uuid("supersedes_evidence_id"),
    channel: text("channel").notNull(),
    historyId: uuid("history_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("evidence", t),
    createdBy("evidence", t),
    projectScope("evidence", t),
    orgRef("evidence", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef(
      "evidence",
      t,
      t.caseRequirementId,
      (): Scoped => caseRequirements,
      "case_requirement_id",
    ),
    orgRef(
      "evidence",
      t,
      t.documentVersionId,
      (): Scoped => documentVersions,
      "document_version_id",
    ),
    orgRef("evidence", t, t.formResponseId, (): Scoped => formResponses, "form_response_id"),
    orgRef("evidence", t, t.supersedesEvidenceId, (): Scoped => evidence, "supersedes_evidence_id"),
    orgRef("evidence", t, t.historyId, (): Scoped => caseHistory, "history_id"),
    check("evidence_kind_check", oneOf(t.kind, evidenceKinds)),
    check(
      "evidence_payload_check",
      sql`(${t.kind} = 'document' and ${t.documentVersionId} is not null and ${t.formResponseId} is null) or (${t.kind} = 'form_response' and ${t.formResponseId} is not null and ${t.documentVersionId} is null)`,
    ),
    index("evidence_case_id_idx").on(t.caseId),
    index("evidence_case_requirement_id_idx").on(t.caseRequirementId),
    index("evidence_document_version_id_idx").on(t.documentVersionId),
    index("evidence_form_response_id_idx").on(t.formResponseId),
    index("evidence_supersedes_evidence_id_idx").on(t.supersedesEvidenceId),
    index("evidence_history_id_idx").on(t.historyId),
  ],
);

/** Temporal: a new value closes the old one; contents are never updated (ADR 0001). */
export const attributeValues = pgTable(
  "attribute_values",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    attributeId: uuid("attribute_id").notNull(),
    recordId: uuid("record_id"),
    caseId: uuid("case_id"),
    value: jsonb("value").notNull(),
    ordinal: integer("ordinal").notNull().default(0),
    activeFrom: timestamptz("active_from").notNull().defaultNow(),
    activeUntil: timestamptz("active_until"),
    channel: text("channel").notNull(),
    /** Set when a command wrote the value. */
    historyId: uuid("history_id"),
    /** Copied from the Attribute by trigger on insert. */
    enforcedUnique: boolean("enforced_unique").notNull().default(false),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("attribute_values", t),
    createdBy("attribute_values", t),
    projectScope("attribute_values", t),
    orgRef("attribute_values", t, t.attributeId, (): Scoped => attributes, "attribute_id"),
    orgRef("attribute_values", t, t.recordId, (): Scoped => records, "record_id"),
    orgRef("attribute_values", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef("attribute_values", t, t.historyId, (): Scoped => caseHistory, "history_id"),
    check(
      "attribute_values_owner_check",
      sql`(${t.recordId} is not null) <> (${t.caseId} is not null)`,
    ),
    check(
      "attribute_values_interval_check",
      sql`${t.activeUntil} is null or ${t.activeUntil} >= ${t.activeFrom}`,
    ),
    index("attribute_values_current_record_idx")
      .on(t.attributeId, t.recordId)
      .where(sql`${t.activeUntil} is null`),
    index("attribute_values_current_case_idx")
      .on(t.attributeId, t.caseId)
      .where(sql`${t.activeUntil} is null`),
    uniqueIndex("attribute_values_unique_current_value")
      .on(t.attributeId, t.value)
      .where(sql`${t.activeUntil} is null and ${t.enforcedUnique}`),
    index("attribute_values_record_id_idx").on(t.recordId),
    index("attribute_values_case_id_idx").on(t.caseId),
    index("attribute_values_history_id_idx").on(t.historyId),
  ],
);
