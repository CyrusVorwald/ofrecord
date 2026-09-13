import { sql } from "drizzle-orm";
import {
  bigint,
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
import {
  createdAt,
  emptyObject,
  emptyTextArray,
  emptyUuidArray,
  id,
  oneOf,
  timestamptz,
  updatedAt,
} from "./columns.ts";
import { formResponses } from "./forms.ts";
import { records } from "./objects.ts";
import { processes, processVersions } from "./processes.ts";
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

export const finalStates = ["approved", "closed", "rejected"] as const;

/** Registry names with underscores (docs/data-model.md). */
export const commands = [
  "start_case",
  "decide",
  "reconfirm",
  "add_evidence",
  "set_fact",
  "reevaluate",
  "add_requirement",
  "remove_requirement",
  "waive_requirement",
  "override_veto",
  "reassign",
  "reopen_requirement",
  "close_case",
  "reopen_case",
  "migrate_case",
] as const;

export const cases = pgTable(
  "cases",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    processId: uuid("process_id").notNull(),
    processVersionId: uuid("process_version_id").notNull(),
    recordId: uuid("record_id").notNull(),
    intakeFormResponseId: uuid("intake_form_response_id"),
    /** Per-Project display sequence from `projects.next_case_number`. */
    number: integer("number").notNull(),
    /** The sequence of the last history entry; maintained by trigger as history is appended. */
    version: bigint("version", { mode: "number" }).notNull().default(0),
    finalState: text("final_state", { enum: finalStates }),
    startedAt: timestamptz("started_at").notNull().defaultNow(),
    endedAt: timestamptz("ended_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("cases", t),
    createdBy("cases", t),
    projectScope("cases", t),
    orgRef("cases", t, t.processId, (): Scoped => processes, "process_id"),
    orgRef("cases", t, t.processVersionId, (): Scoped => processVersions, "process_version_id"),
    orgRef("cases", t, t.recordId, (): Scoped => records, "record_id"),
    orgRef(
      "cases",
      t,
      t.intakeFormResponseId,
      (): Scoped => formResponses,
      "intake_form_response_id",
    ),
    check("cases_final_state_check", oneOf(t.finalState, finalStates)),
    check("cases_ended_check", sql`(${t.finalState} is null) = (${t.endedAt} is null)`),
    unique("cases_project_id_number_unique").on(t.projectId, t.number),
    index("cases_process_id_idx").on(t.processId),
    index("cases_record_id_idx").on(t.recordId),
    index("cases_intake_form_response_id_idx").on(t.intakeFormResponseId),
  ],
);

/**
 * Append-only; one row per command applied. `case_requirement_id`, `decision_id`, and
 * `attribute_value_id` reference rows the same command creates, so their keys are added deferrable
 * in the custom migration and the ids are minted before the transaction writes.
 */
export const caseHistory = pgTable(
  "case_history",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    processVersionId: uuid("process_version_id").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    command: text("command", { enum: commands }).notNull(),
    caseRequirementId: uuid("case_requirement_id"),
    decisionId: uuid("decision_id"),
    attributeValueId: uuid("attribute_value_id"),
    actorId: uuid("actor_id").notNull(),
    authority: text("authority").notNull(),
    onBehalfOfActorId: uuid("on_behalf_of_actor_id"),
    channel: text("channel").notNull(),
    reason: text("reason"),
    /** Of the Requirement, on waive_requirement, override_veto, remove_requirement. */
    enforcement: text("enforcement"),
    requirementStatusesBefore: jsonb("requirement_statuses_before")
      .$type<Record<string, string>>()
      .notNull(),
    requirementStatusesAfter: jsonb("requirement_statuses_after")
      .$type<Record<string, string>>()
      .notNull(),
    milestonesBefore: text("milestones_before").array().notNull().default(emptyTextArray),
    milestonesAfter: text("milestones_after").array().notNull().default(emptyTextArray),
    evidenceIds: uuid("evidence_ids").array().notNull().default(emptyUuidArray),
    policyVersionIds: uuid("policy_version_ids").array().notNull().default(emptyUuidArray),
    /** Postgres transaction id, returned to the client. */
    xid: text("xid").notNull().default(sql`pg_current_xact_id()::text`),
    occurredAt: timestamptz("occurred_at").notNull().defaultNow(),
    idempotencyKey: text("idempotency_key"),
    /** What the engine recorded with the command and needs back on reload (HistoryDetail in schemas). */
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default(emptyObject),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("case_history", t),
    createdBy("case_history", t),
    projectScope("case_history", t),
    orgRef("case_history", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef(
      "case_history",
      t,
      t.processVersionId,
      (): Scoped => processVersions,
      "process_version_id",
    ),
    actorRef("case_history", t, t.actorId, "actor_id"),
    actorRef("case_history", t, t.onBehalfOfActorId, "on_behalf_of_actor_id"),
    check("case_history_command_check", oneOf(t.command, commands)),
    check("case_history_sequence_check", sql`${t.sequence} >= 1`),
    unique("case_history_case_id_sequence_unique").on(t.caseId, t.sequence),
    /** Keys are per Actor and Organization (docs/api-surface.md). */
    uniqueIndex("case_history_idempotency_key_unique")
      .on(t.organizationId, t.actorId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    index("case_history_actor_id_idx").on(t.actorId),
  ],
);
