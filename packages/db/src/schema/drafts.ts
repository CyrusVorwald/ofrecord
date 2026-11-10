import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { installations } from "./apps.ts";
import { cases } from "./cases.ts";
import {
  createdAt,
  emptyTextArray,
  id,
  nonEmptySubsetOf,
  timestamptz,
  updatedAt,
} from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** The lists equal `@ofrecord/schemas`' (drafts.ts). */
export const draftStatuses = ["open", "sent", "discarded", "superseded"] as const;
export const draftEventKinds = [
  "made",
  "edited",
  "reviewed_again",
  "sent",
  "discarded",
  "restored",
  "superseded",
] as const;
export const draftOutcomeKinds = ["sent_as_is", "sent_edited", "discarded"] as const;
export const permissionEffects = ["act", "draft", "deny"] as const;
export const ruleLayers = ["organization", "project", "person"] as const;
export const channelModes = ["read_only", "draft_all", "default"] as const;
export const channelKinds = ["assistant", "mcp", "api", "app"] as const;

/**
 * A Draft (ADR 0013, section 4; docs/data-model.md, Drafts): an operation and its input that the
 * assistant or an outside client prepared for one person, changing nothing on the record until that
 * person sends it from their own web session. The model's input stays as proposed; the person's
 * edits and unticked fields are `amended_input`, and `provenance` keeps, per text field, which
 * character ranges the model wrote and which the person did, so the label and the record read the
 * same stored spans. Staleness is derived from `base_version` against the Case, never stored. A
 * Draft is its owner's alone; an administrator reads one only through the audit read, which names
 * its id in `app.draft_audit_id`, the statement recording the opening the first to read it (its
 * owner, as the person the opening was done to; owner, 22 October).
 */
export const drafts = pgTable(
  "drafts",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    ownerActorId: uuid("owner_actor_id").notNull(),
    operation: text("operation").notNull(),
    /** The input as the drafter proposed it; never changed. */
    input: jsonb("input").notNull(),
    /** SHA-256 of the canonical input, which the record of a sent Draft keeps instead of its text. */
    inputHash: text("input_hash").notNull(),
    /** The person's edits and unticked fields, over `input`; null until they change anything. */
    amendedInput: jsonb("amended_input"),
    /** Per text field, `{ field, spans: [{ start, end, by }] }` over the text as it stands. */
    provenance: jsonb("provenance").notNull().default(sql`'[]'::jsonb`),
    /** The Case version the Draft was made or last reviewed at; null for a Draft about no Case. */
    baseVersion: integer("base_version"),
    /** The channel that drafted it, `mcp:<client>` or the assistant's. */
    draftedVia: text("drafted_via").notNull(),
    why: text("why").array().notNull(),
    /** What decided it: the effect, the deciding rule by layer, id, and version, and every rule that matched. */
    decision: jsonb("decision").notNull(),
    confirmation: text("confirmation").notNull(),
    changes: text("changes").array().notNull().default(emptyTextArray),
    status: text("status", { enum: draftStatuses }).notNull(),
    discardReason: text("discard_reason"),
    resolvedAt: timestamptz("resolved_at"),
    resolvedByActorId: uuid("resolved_by_actor_id"),
    /** The channel it was sent from: `web`. */
    sentChannel: text("sent_channel"),
    /** What sending it answered, so a client's retry is answered with it. */
    result: jsonb("result"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("drafts", t);
    return [
      ...c.scoped(),
      c.sha256(t.inputHash),
      c.ref(t.caseId, (): Scoped => cases),
      c.actor(t.ownerActorId, "owner_actor_id"),
      c.actor(t.resolvedByActorId, "resolved_by_actor_id"),
      c.oneOf(t.status, draftStatuses),
      c.check("resolved", sql`(${t.status} = 'open') = (${t.resolvedAt} is null)`),
      c.check("reason", sql`${t.discardReason} is null or ${t.status} = 'discarded'`),
      c.check("discard_reason_length", sql`length(${t.discardReason}) <= 10000`),
      c.check("sent", sql`(${t.status} = 'sent') = (${t.sentChannel} is not null)`),
      index("drafts_owner_status_idx").on(t.organizationId, t.ownerActorId, t.status),
      // One open Draft per person, client, operation, and input: two identical calls at once make
      // one Draft, the second answered with the first (wave 5 static review N10).
      uniqueIndex("drafts_open_retry_unique")
        .on(t.organizationId, t.ownerActorId, t.draftedVia, t.operation, t.inputHash)
        .where(sql`${t.status} = 'open'`),
      c.index(t.caseId),
    ];
  },
);

/**
 * What happened to a Draft, append-only (ADR 0013, section 4, Discarding): made, edited, reviewed
 * again, sent, or discarded with its optional reason, by whom and on which channel. Read with its
 * Draft.
 */
export const draftEvents = pgTable(
  "draft_events",
  {
    id: id(),
    organizationId: organizationId(),
    draftId: uuid("draft_id").notNull(),
    kind: text("kind", { enum: draftEventKinds }).notNull(),
    actorId: uuid("actor_id").notNull(),
    channel: text("channel").notNull(),
    reason: text("reason"),
    detail: jsonb("detail").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("draft_events", t);
    return [
      ...c.scoped(),
      c.ref(t.draftId, () => drafts, { name: "draft_id" }),
      c.actor(t.actorId),
      c.oneOf(t.kind, draftEventKinds),
      c.index(t.draftId),
    ];
  },
);

/**
 * What became of a Draft about a Case (wave 6; ADR 0013, section 4; docs/assisted-submission.md,
 * Measures): sent as drafted, sent after the person edited it, or discarded, with when it was
 * drafted and resolved by the database's clock and the channel that drafted it. No text and no
 * input, so it is read as its Case is, unlike the Draft, which is its owner's alone. Written by the
 * owner in the transaction that sends or discards the Draft; append-only.
 */
export const draftOutcomes = pgTable(
  "draft_outcomes",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    outcome: text("outcome", { enum: draftOutcomeKinds }).notNull(),
    draftedVia: text("drafted_via").notNull(),
    draftedAt: timestamptz("drafted_at").notNull(),
    resolvedAt: timestamptz("resolved_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("draft_outcomes", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.draftId, () => drafts, { name: "draft_id" }),
      c.oneOf(t.outcome, draftOutcomeKinds),
      c.check("resolved", sql`${t.resolvedAt} >= ${t.draftedAt}`),
      c.unique(t.draftId),
      c.index(t.caseId, t.resolvedAt),
    ];
  },
);

/**
 * One version of a permission rule (ADR 0013, section 9): its effect on the operations it names,
 * for the channels, Projects, Processes, and input fields it is scoped to. Saving a rule adds a
 * version and removing it adds one with `removed`, so every act names the rule that decided it by
 * layer, id, and version, and that version stays readable. A rule carries example acts with the
 * effect each must get, checked against the whole layered set when it is saved.
 */
export const permissionRules = pgTable(
  "permission_rules",
  {
    id: id(),
    organizationId: organizationId(),
    ruleId: uuid("rule_id").notNull(),
    version: integer("version").notNull(),
    layer: text("layer", { enum: ruleLayers }).notNull(),
    projectId: uuid("project_id"),
    ownerActorId: uuid("owner_actor_id"),
    effect: text("effect", { enum: permissionEffects }).notNull(),
    name: text("name").notNull(),
    /** Registry names, `group:<group>`, or `*` for every operation. */
    operations: text("operations").array().notNull(),
    /** A kind (`assistant`, `mcp`, `api`, `app`) or one client's or App's channel; empty for every channel. */
    channels: text("channels").array().notNull().default(emptyTextArray),
    /** Process slugs; empty for every Process. */
    processes: text("processes").array().notNull().default(emptyTextArray),
    /** Input field names the act must set; empty for any input. */
    fields: text("fields").array().notNull().default(emptyTextArray),
    /** ADR 0017, section 4: an act this rule lets through goes to the judge in `auto`. */
    judgeRequired: boolean("judge_required").notNull().default(false),
    /** `[{ operation, channel, project_id?, process?, fields?, expect }]`, checked on save. */
    examples: jsonb("examples").notNull(),
    removed: boolean("removed").notNull().default(false),
    /**
     * Set on the rule that is an Installation's grants (ADR 0014, section 1): the operations it may
     * call, on its own channel, written by installing, approving, and updating it, never by a person.
     */
    installationId: uuid("installation_id"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("permission_rules", t);
    return [
      ...c.scoped(),
      c.actor(t.ownerActorId, "owner_actor_id"),
      c.oneOf(t.layer, ruleLayers),
      c.oneOf(t.effect, permissionEffects),
      c.check("project", sql`(${t.layer} = 'project') = (${t.projectId} is not null)`),
      c.check("owner", sql`(${t.layer} = 'person') = (${t.ownerActorId} is not null)`),
      c.check("operations", sql`cardinality(${t.operations}) > 0`),
      c.check("version", sql`${t.version} > 0`),
      c.check("name", sql`length(${t.name}) between 1 and 200`),
      c.ref(t.installationId, (): Scoped => installations, { name: "installation_id" }),
      c.index(t.installationId),
      c.check(
        "installation",
        sql`${t.installationId} is null or (${t.layer} = 'organization' and ${t.effect} = 'act')`,
      ),
      unique("permission_rules_rule_version_unique").on(t.organizationId, t.ruleId, t.version),
    ];
  },
);

/**
 * A channel's mode at one layer (ADR 0013, section 9, Modes): the Organization's row holds the set
 * of modes a Project or a person may choose from for that channel; a Project's or a person's row
 * holds its one choice, which must be in that set and no looser than the layer above.
 */
export const permissionModes = pgTable(
  "permission_modes",
  {
    id: id(),
    organizationId: organizationId(),
    layer: text("layer", { enum: ruleLayers }).notNull(),
    projectId: uuid("project_id"),
    ownerActorId: uuid("owner_actor_id"),
    channelKind: text("channel_kind", { enum: channelKinds }).notNull(),
    modes: text("modes").array().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("permission_modes", t);
    return [
      ...c.scoped(),
      c.actor(t.ownerActorId, "owner_actor_id"),
      c.oneOf(t.layer, ruleLayers),
      c.oneOf(t.channelKind, channelKinds),
      c.check("modes", nonEmptySubsetOf(t.modes, channelModes)),
      c.check("project", sql`(${t.layer} = 'project') = (${t.projectId} is not null)`),
      c.check("owner", sql`(${t.layer} = 'person') = (${t.ownerActorId} is not null)`),
      c.check("choice", sql`${t.layer} = 'organization' or cardinality(${t.modes}) = 1`),
      unique("permission_modes_place_unique")
        .on(t.organizationId, t.layer, t.projectId, t.ownerActorId, t.channelKind)
        .nullsNotDistinct(),
    ];
  },
);
