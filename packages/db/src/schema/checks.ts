import { sql } from "drizzle-orm";
import { boolean, doublePrecision, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { caseRequirements, decisions } from "./case-state.ts";
import { cases } from "./cases.ts";
import { createdAt, id, timestamptz } from "./columns.ts";
import { processes, processVersions } from "./processes.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const checkRunAttachments = ["form", "document_type", "requirement", "return_ask"] as const;
export const checkRunMoments = ["filling", "upload", "submit", "return", "decide"] as const;
export const checkRunResults = ["clear", "concern", "unsure", "unavailable"] as const;
export const checkUnavailableReasons = [
  "timeout",
  "model_error",
  "no_text",
  "input_missing",
  "unsupported",
  "refused",
  "configuration_error",
] as const;
export const checkSettings = ["advise", "require", "decide"] as const;
/** What an allowance limits: the runs `run-checks` asks, or a reviewer's Return suggestions. */
export const checkAllowanceKinds = ["filling", "return"] as const;

/**
 * One Check run (A; docs/assisted-submission.md, The run record): what was asked, of which inputs by
 * reference and hash, what the model answered, and the result the service mapped it to. Inserted
 * once; `case_id` alone is set later, once, from null.
 */
export const checkRuns = pgTable(
  "check_runs",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    processId: uuid("process_id").notNull(),
    /** The Check's version is this version's number. */
    processVersionId: uuid("process_version_id").notNull(),
    checkId: text("check_id").notNull(),
    /** The Check as authored in that version. */
    checkSnapshot: jsonb("check_snapshot").$type<Record<string, unknown>>().notNull(),
    attachedTo: text("attached_to", { enum: checkRunAttachments }).notNull(),
    moment: text("moment", { enum: checkRunMoments }).notNull(),
    caseId: uuid("case_id"),
    caseRequirementId: uuid("case_requirement_id"),
    decisionId: uuid("decision_id"),
    askId: text("ask_id"),
    /** Per input its source, reference, label, SHA-256, length, and whether it was cut or sent. */
    inputs: jsonb("inputs").$type<Record<string, unknown>[]>().notNull(),
    inputHash: text("input_hash").notNull(),
    /** As sent; empty when no model was called. */
    questions: jsonb("questions").$type<Record<string, unknown>[]>().notNull(),
    answers: jsonb("answers").$type<Record<string, unknown>[]>(),
    result: text("result", { enum: checkRunResults }).notNull(),
    unavailableReason: text("unavailable_reason", { enum: checkUnavailableReasons }),
    confidence: doublePrecision("confidence"),
    compared: jsonb("compared").$type<Record<string, unknown>>(),
    steeringSuspected: boolean("steering_suspected").notNull().default(false),
    settingAuthored: text("setting_authored", { enum: checkSettings }).notNull(),
    settingInForce: text("setting_in_force", { enum: checkSettings }).notNull(),
    threshold: doublePrecision("threshold").notNull(),
    sampled: boolean("sampled").notNull().default(false),
    adapter: text("adapter").notNull(),
    modelName: text("model_name"),
    modelVersion: text("model_version"),
    inputUnits: integer("input_units"),
    outputUnits: integer("output_units"),
    latencyMs: integer("latency_ms"),
    channel: text("channel").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("check_runs", t);
    const fraction = (column: typeof t.confidence) => sql`${column} between 0 and 1`;
    return [
      ...c.scoped(),
      c.ref(t.processId, (): Scoped => processes),
      c.ref(t.processVersionId, (): Scoped => processVersions),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.caseRequirementId, (): Scoped => caseRequirements),
      c.ref(t.decisionId, (): Scoped => decisions),
      c.oneOf(t.attachedTo, checkRunAttachments),
      c.oneOf(t.moment, checkRunMoments),
      c.oneOf(t.result, checkRunResults),
      c.oneOf(t.unavailableReason, checkUnavailableReasons),
      c.oneOf(t.settingAuthored, checkSettings),
      c.oneOf(t.settingInForce, checkSettings),
      c.sha256(t.inputHash),
      c.check("requirement_case", sql`${t.caseRequirementId} is null or ${t.caseId} is not null`),
      c.check(
        "ask",
        sql`(${t.decisionId} is null and ${t.askId} is null) or ${t.attachedTo} = 'return_ask'`,
      ),
      c.check(
        "unavailable",
        sql`(${t.result} = 'unavailable') = (${t.unavailableReason} is not null)`,
      ),
      c.check("confidence", fraction(t.confidence)),
      c.check("threshold", fraction(t.threshold)),
      c.check(
        "counts",
        sql`${t.inputUnits} >= 0 and ${t.outputUnits} >= 0 and ${t.latencyMs} >= 0`,
      ),
      c.index(t.caseId),
      c.index(t.caseRequirementId),
      c.index(t.processId, t.checkId),
      c.index(t.processVersionId),
      c.index(t.decisionId),
      c.index(t.inputHash),
      c.index(t.createdByActorId, t.createdAt),
    ];
  },
);

/**
 * The Check runs an Actor may still ask for now (A; service C-2): a token bucket per Actor and kind,
 * refilled continuously to its capacity (`CHECK_RUNS_PER_MINUTE` in the service), from which a
 * request takes the runs it asks anew in one statement before any model call, so requests made at
 * once take in turn under the row's lock and cannot pass the limit together. One row per Actor and
 * kind, kept, so nothing is purged; what a request took is not given back when a call fails.
 */
export const checkRunAllowances = pgTable(
  "check_run_allowances",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    kind: text("kind", { enum: checkAllowanceKinds }).notNull(),
    /** The runs left at `refilled_at`, a fraction while it refills. */
    tokens: doublePrecision("tokens").notNull(),
    refilledAt: timestamptz("refilled_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("check_run_allowances", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      c.oneOf(t.kind, checkAllowanceKinds),
      c.check("owner", sql`${t.actorId} = ${t.createdByActorId}`),
      c.check("tokens", sql`${t.tokens} >= 0`),
      c.unique(t.organizationId, t.actorId, t.kind),
    ];
  },
);
