import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { createdAt, emptyObject, emptyUuidArray, id, timestamptz, updatedAt } from "./columns.ts";
import { drafts } from "./drafts.ts";
import { meetings } from "./meetings.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** The lists equal `@ofrecord/schemas`' (assistant.ts). */
export const turnRoles = ["person", "assistant"] as const;
export const contextModes = ["full", "searched"] as const;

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
 * One turn of a conversation, append-only: the person's words, or the assistant's answer with its
 * citations (character spans of `text`, each naming the ids, versions, and hashes it cites), its
 * coverage (what it read and could not), its work log (each operation it called and the ids it
 * read), the Drafts it made, whether it read text from outside the Organization, and which adapter
 * and model wrote it.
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
    contextMode: text("context_mode", { enum: contextModes }),
    adapter: text("adapter"),
    modelName: text("model_name"),
    modelVersion: text("model_version"),
    usage: jsonb("usage"),
    /** When the turn's work began; `created_at` is when it was stored. */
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
      c.check(
        "context_mode",
        sql`${t.contextMode} is null or ${t.contextMode} in ('full', 'searched')`,
      ),
      c.check("text", sql`length(${t.text}) <= 40000`),
      c.check("model", sql`(${t.role} = 'assistant') = (${t.adapter} is not null)`),
      c.index(t.conversationId),
    ];
  },
);

/** How a brief came to be made: a person asked, or a meeting's transcript arrived (ADR 0018, section 4). */
export const briefTriggers = ["person", "transcript"] as const;

/**
 * A case brief or an Outline's draft the assistant made for one person (ADR 0018, section 4; ADR
 * 0016, section 7; docs/data-model.md, wave 6), append-only: the person's Draft of the page it is
 * (`draft_id`), the Drafts of the follow-ups it proposed, what it was made from (`basis`, hashed in
 * `basis_hash`, so a later read says whether anything it read has changed since), its coverage, and
 * the model that wrote it. Its owner's alone, as a Draft is; the newest per owner, Case, and Outline
 * stands.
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
    basis: jsonb("basis").notNull(),
    basisHash: text("basis_hash").notNull(),
    coverage: jsonb("coverage").notNull().default(emptyObject),
    readOutsideText: boolean("read_outside_text").notNull().default(false),
    /** Lines the answer gave that cited nothing the turn read, dropped. */
    droppedLines: integer("dropped_lines").notNull().default(0),
    adapter: text("adapter").notNull(),
    modelName: text("model_name").notNull(),
    modelVersion: text("model_version").notNull(),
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
      c.check("owner", sql`${t.ownerActorId} = ${t.createdByActorId}`),
      index("case_briefs_owner_case_idx").on(
        t.organizationId,
        t.ownerActorId,
        t.caseId,
        t.createdAt,
      ),
      c.index(t.draftId),
      c.index(t.meetingId),
      c.index(t.sourceMeetingId),
    ];
  },
);
