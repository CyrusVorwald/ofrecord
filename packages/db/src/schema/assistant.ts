import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { createdAt, emptyObject, emptyUuidArray, id, timestamptz, updatedAt } from "./columns.ts";
import { drafts } from "./drafts.ts";
import { meetings } from "./meetings.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** The list equals a turn's `role` in `@ofrecord/schemas` (contracts/assistant.ts). */
export const turnRoles = ["person", "assistant"] as const;

/**
 * How a turn stands (quality F-1): an assistant turn is stored `running` before its first round and
 * ended `completed`, `stopped`, or `failed`; a person's turn is `completed` when stored. Equals the
 * contract's `status` (contracts/assistant.ts).
 */
export const turnStatuses = ["running", "completed", "stopped", "failed"] as const;

/**
 * The assistant's conversation (ADR 0013, section 2; docs/data-model.md, wave 6): its owner's
 * alone, never part of a Case or an Audit package, and read by no one else, an administrator and
 * the System included. `scope` names what it is about: a Case, a Party's Cases, or a Meeting.
 */
export const conversations = pgTable(
  "conversations",
  {
    id: id(),
    organizationId: organizationId(),
    ownerActorId: uuid("owner_actor_id").notNull(),
    /** `{ kind: "case", project_id, case_id }` or `{ kind: "party", record_id }`. */
    scope: jsonb("scope").notNull(),
    title: text("title").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("conversations", t);
    return [
      ...c.scoped(),
      c.actor(t.ownerActorId, "owner_actor_id"),
      c.check("owner", sql`${t.ownerActorId} = ${t.createdByActorId}`),
      c.check("title", sql`length(${t.title}) between 1 and 200`),
      index("conversations_owner_updated_idx").on(t.organizationId, t.ownerActorId, t.updatedAt),
    ];
  },
);

/**
 * One turn of a conversation: the person's words, or the assistant's answer with its
 * citations (character spans of `text`, each naming the ids, versions, and hashes it cites), its
 * coverage (what it read and could not), its work log (each operation it called and the ids it
 * read), the Drafts it made, whether it read text from outside the Organization, and which adapter
 * and model wrote it. An answer is stored `running` before its first round, keyed by the request's
 * idempotency key, each write it makes appended in that write's own transaction, and changes only
 * while it runs; once ended it never changes (quality F-1).
 */
export const conversationTurns = pgTable(
  "conversation_turns",
  {
    id: id(),
    organizationId: organizationId(),
    conversationId: uuid("conversation_id").notNull(),
    role: text("role", { enum: turnRoles }).notNull(),
    text: text("text").notNull(),
    citations: jsonb("citations").notNull().default(sql`'[]'::jsonb`),
    coverage: jsonb("coverage").notNull().default(emptyObject),
    workLog: jsonb("work_log").notNull().default(sql`'[]'::jsonb`),
    drafts: jsonb("drafts").notNull().default(sql`'[]'::jsonb`),
    readOutsideText: boolean("read_outside_text").notNull().default(false),
    adapter: text("adapter"),
    modelName: text("model_name"),
    modelVersion: text("model_version"),
    usage: jsonb("usage"),
    status: text("status", { enum: turnStatuses }).notNull().default("completed"),
    /** The request's idempotency key, on the answer it started; a retry with it answers this turn. */
    requestKey: text("request_key"),
    /** The request's hash, so the same key with another question is refused, never answered. */
    requestHash: text("request_hash"),
    /** When the turn's work began; `created_at` is when it was stored, with the person's turn. */
    startedAt: timestamptz("started_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("conversation_turns", t);
    return [
      ...c.scoped(),
      c.ref(t.conversationId, () => conversations, { name: "conversation_id" }),
      c.oneOf(t.role, turnRoles),
      c.oneOf(t.status, turnStatuses),
      c.check("text", sql`length(${t.text}) <= 40000`),
      c.check(
        "model",
        sql`case when ${t.role} = 'assistant' then ${t.status} = 'running' or ${t.adapter} is not null
             else ${t.adapter} is null and ${t.status} = 'completed' end`,
      ),
      c.check("request", sql`(${t.requestKey} is null) = (${t.requestHash} is null)`),
      c.index(t.conversationId),
      uniqueIndex("conversation_turns_request_key_unique")
        .on(t.organizationId, t.createdByActorId, t.requestKey)
        .where(sql`${t.requestKey} is not null`),
    ];
  },
);

/** How a brief came to be made: a person asked, or a meeting's transcript arrived (ADR 0018, section 4). */
export const briefTriggers = ["person", "transcript"] as const;

/**
 * How a brief stands (quality F-7): stored `drafting` before its turn, each Draft named on it as it is
 * made, and ended `ready` or `failed`; a failed one's Drafts are set aside.
 */
export const briefStatuses = ["drafting", "ready", "failed"] as const;

/**
 * A case brief or an Outline's draft the assistant made for one person (ADR 0018, section 4; ADR
 * 0016, section 7; docs/data-model.md, wave 6): the person's Draft of the page it is
 * (`draft_id`), the Drafts of the follow-ups it proposed, what it was made from (`basis`, hashed in
 * `basis_hash`, so a later read says whether anything it read has changed since), its coverage, and
 * the model that wrote it. Its owner's alone, as a Draft is; the newest `ready` per owner, Case, and
 * Outline stands. It is stored `drafting` before its turn, keyed by its run (the job, or the request's
 * idempotency key), each Draft named as it is made, and changes only while drafting (quality F-7).
 */
export const caseBriefs = pgTable(
  "case_briefs",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    ownerActorId: uuid("owner_actor_id").notNull(),
    /** The Outline of the Case's Process version it fills, or null for the case brief. */
    outlineId: text("outline_id"),
    /** The Meeting whose minutes it drafts; null for the case brief and an Outline's page. */
    meetingId: uuid("meeting_id"),
    /** The Meeting whose transcript set it off, for a brief the job made (`trigger` transcript). */
    sourceMeetingId: uuid("source_meeting_id"),
    trigger: text("trigger", { enum: briefTriggers }).notNull(),
    draftId: uuid("draft_id"),
    followUpDraftIds: uuid("follow_up_draft_ids").array().notNull().default(emptyUuidArray),
    basis: jsonb("basis"),
    basisHash: text("basis_hash"),
    coverage: jsonb("coverage").notNull().default(emptyObject),
    readOutsideText: boolean("read_outside_text").notNull().default(false),
    /** Lines the answer gave that cited nothing the turn read, dropped. */
    droppedLines: integer("dropped_lines").notNull().default(0),
    adapter: text("adapter"),
    modelName: text("model_name"),
    modelVersion: text("model_version"),
    status: text("status", { enum: briefStatuses }).notNull().default("ready"),
    /** The job's id, or the request's idempotency key: a retry of the run finds this row. */
    runKey: text("run_key"),
    /** When it was ready; the newest stands by it, in the order briefs finished. */
    madeAt: timestamptz("made_at"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_briefs", t);
    return [
      ...c.scoped(),
      c.sha256(t.basisHash),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.draftId, (): Scoped => drafts),
      c.ref(t.meetingId, (): Scoped => meetings),
      c.ref(t.sourceMeetingId, (): Scoped => meetings, { name: "source_meeting_id" }),
      c.actor(t.ownerActorId, "owner_actor_id"),
      c.oneOf(t.trigger, briefTriggers),
      c.oneOf(t.status, briefStatuses),
      c.check("owner", sql`${t.ownerActorId} = ${t.createdByActorId}`),
      c.check(
        "ready",
        sql`(${t.status} = 'ready') = (${t.madeAt} is not null) and (${t.status} <> 'ready' or (
             ${t.basis} is not null and ${t.basisHash} is not null and ${t.adapter} is not null
             and ${t.modelName} is not null and ${t.modelVersion} is not null))`,
      ),
      index("case_briefs_owner_case_idx").on(t.organizationId, t.ownerActorId, t.caseId, t.madeAt),
      uniqueIndex("case_briefs_run_key_unique")
        .on(t.organizationId, t.ownerActorId, t.runKey)
        .where(sql`${t.runKey} is not null and ${t.status} <> 'failed'`),
      c.index(t.draftId),
      c.index(t.meetingId),
      c.index(t.sourceMeetingId),
    ];
  },
);
