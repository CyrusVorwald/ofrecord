import { z } from "zod";
import { ModelStamp } from "../history.ts";
import { answeredInstant, definitionRef, named, rowId } from "../inputs.ts";
import { briefTriggers, draftStatuses, turnRoles, turnStatuses } from "../lists.ts";
import { blockId, PageDocument, SegmentMoment } from "../page.ts";
import { referenceTargetKinds } from "../page-text.ts";
import { limitUpTo, page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/**
 * The assistant (ADR 0013, section 2; docs/api-surface.md, wave 6): it acts as the person who asked,
 * through the registry's own operations, while that person is in a turn. A conversation is its
 * owner's alone, never part of a Case or an Audit package. An answer cites what it rests on by id
 * and version as character spans of its text, ends with a coverage note written from what the
 * turn read, never by the model, and keeps its work log. Only OfRecord's own pages call these.
 */

/** What a conversation is about: one Case, or a Party's Cases across the Projects the person reads. */
const Scope = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("case"), project_id: z.string(), case_id: z.string() }),
    z.object({ kind: z.literal("party"), record_id: z.string() }),
  ])
  .meta({ id: "AssistantScope" });

/**
 * What a citation names: a row the turn read, cited as every reference is (slice A's `CiteTarget`,
 * ADR 0016, section 2), whole, with the hash of the text read.
 */
const CitedSource = z
  .object({
    target_kind: z.enum(referenceTargetKinds),
    target_id: z.string(),
    /** The version read, where the target is versioned: a Policy's or a Document's. */
    target_version: z.int().nullable(),
    /** The cited block, for a frozen page's (`page_block`) only. */
    target_block_id: z.string().nullable(),
    /** SHA-256 of the text the turn read from it, so a later reader can tell it changed. */
    hash: z.string(),
    /** Its name as the turn read it: "Desk quote, version 2", "Comment by Dana Reyes". */
    label: z.string(),
    /** The Case it belongs to, for its link; null for a Policy version or a Record. */
    case_id: z.string().nullable(),
    project_id: z.string().nullable(),
    /** Written outside the Organization, by whom. */
    outside_author: z.string().nullable(),
    /**
     * Where it stands now, read as the reader when the answer is shown: as cited; replaced since,
     * with what replaced it in `newer_label`; or gone or no longer readable ("Source unavailable").
     */
    standing: z.enum(["current", "superseded", "unavailable"]),
    newer_label: z.string().nullable(),
    /** Where it opens in the app, as every citation opens (`landingHref`); null when nowhere. */
    href: z.string().nullable(),
    /** A transcript line's meeting and moment, so the answer can say when it was said. */
    moment: SegmentMoment.nullable(),
  })
  .meta({ id: "CitedSource" });

/** A character span of the answer's text and the sources it rests on. */
const TurnCitation = z
  .object({ start: z.int().min(0), end: z.int().min(0), sources: z.array(CitedSource) })
  .meta({ id: "TurnCitation" });

/** What the turn read, written by the service from its work log, never by the model. */
const Coverage = z
  .object({
    /** "Based on Case 35 at version 12: 14 history entries and 6 evidence items. Comments not read." */
    sentence: z.string(),
    read: z.array(z.object({ kind: z.string(), count: z.int() })),
    case_versions: z.array(z.object({ case_id: z.string(), number: z.int(), version: z.int() })),
  })
  .meta({ id: "AssistantCoverage" });

/** One registry operation the turn called, as its folded work log names it. */
const WorkLogEntry = z
  .object({
    operation: z.string(),
    /** "Read Case 35", "Drafted: add a comment", "Could not read: that case was not found." */
    sentence: z.string(),
    outcome: z.enum(["read", "acted", "drafted", "refused"]),
    /** The ids it read or wrote. */
    ids: z.array(z.string()),
    ms: z.int().min(0),
  })
  .meta({ id: "AssistantWorkLogEntry" });

const TurnDraft = z.object({ id: z.string(), operation: z.string(), confirmation: z.string() });

const Turn = z
  .object({
    id: z.string(),
    role: z.enum(turnRoles),
    /**
     * How it stands: an answer is `running` from before its first round until it ends `completed`,
     * `stopped` (Stop), or `failed`, its text then saying so; one whose work was cut off reads
     * `failed` once its time is past. The person's own turn is `completed`.
     */
    status: z.enum(turnStatuses),
    text: z.string(),
    citations: z.array(TurnCitation),
    coverage: Coverage.nullable(),
    work_log: z.array(WorkLogEntry),
    /** The Drafts the turn made for the person, which wait in My work and on the case. */
    drafts: z.array(TurnDraft),
    /** The turn read text written outside the Organization, so what outsiders see was drafted. */
    read_outside_text: z.boolean(),
    /** The engine's one sentence saying so (`outsideTextSentence`), as the brief's; else null. */
    outside_text: z.string().nullable(),
    /**
     * Whether "Share this answer" may add it as a Comment: only when every source it cites is one
     * every reader of the case may read; otherwise the sentence naming what stops it.
     */
    share: z.object({ allowed: z.boolean(), blocker: z.string().nullable() }).nullable(),
    /** Which adapter and model wrote it; null for the person's own turn. */
    model: ModelStamp.nullable(),
    /** How long the turn's work took, for "Worked for 8 seconds". */
    worked_ms: z.int().min(0),
    created_at: answeredInstant,
  })
  .meta({ id: "AssistantTurn" });

const Conversation = z
  .object({
    id: z.string(),
    scope: Scope,
    title: z.string(),
    updated_at: answeredInstant,
  })
  .meta({ id: "Conversation" });

export const listConversations = contract({
  name: "list-conversations",
  group: "assistant",
  kind: "read",
  tier: 1,
  ownPagesOnly: true,
  method: "GET",
  path: "/conversations",
  input: z.strictObject({
    /** Only those about this Case. */
    case_id: rowId.optional(),
    /** Only those about this Party's Cases. */
    record_id: rowId.optional(),
    ...pageInput,
    limit: limitUpTo(50),
  }),
  output: page(Conversation),
  permissions: [],
  description:
    "The caller's own conversations with the assistant, newest first, about one case or a party's cases when asked.",
});

export const getConversation = contract({
  name: "get-conversation",
  group: "assistant",
  kind: "read",
  tier: 1,
  ownPagesOnly: true,
  method: "GET",
  path: "/conversations/{conversation_id}",
  input: z.strictObject({ conversation_id: rowId }),
  output: Conversation.extend({ turns: z.array(Turn) }),
  permissions: [],
  description:
    "One of the caller's conversations with the assistant and its turns, each answer with its citations, coverage note, and work log.",
});

export const askAssistant = contract({
  name: "ask-assistant",
  group: "assistant",
  kind: "write",
  tier: 1,
  ownPagesOnly: true,
  method: "POST",
  path: "/conversations/ask",
  limited: true,
  input: z.strictObject({
    /** The conversation to continue; a new one is started from the scope when absent. */
    conversation_id: rowId.optional(),
    /** What a new conversation is about; a continued one keeps its own. */
    scope: z
      .discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("case"), project_id: rowId, case_id: rowId }),
        z.strictObject({ kind: z.literal("party"), record_id: rowId }),
      ])
      .optional(),
    text: z.string().trim().min(1).max(4000),
    /** A fixed task on the conversation's case, beside the words. */
    task: z
      .discriminatedUnion("kind", [
        /**
         * Draft the reason for the Outcome the person chose on a Requirement, named by its name,
         * as a Draft of `decide` for them to edit and send.
         */
        z.strictObject({
          kind: z.literal("draft_reason"),
          requirement_id: definitionRef,
          outcome: named(),
        }),
        /**
         * A selection action on one block of a page (ADR 0016, section 3), whose result is a
         * suggestion Draft of the page for the person: shorten the block, draft the section under
         * a heading, or find the case's sources for it.
         */
        z.strictObject({
          kind: z.literal("page_selection"),
          page_id: rowId,
          block_id: blockId,
          action: z.enum(["shorten", "draft_section", "find_citations"]),
        }),
      ])
      .optional(),
  }),
  output: z.object({ conversation: Conversation, turns: z.array(Turn) }),
  permissions: [],
  // Asking about a case of an archived project reads it; the turn's writes meet the archive themselves.
  archived: "allowed",
  status: 201,
  description:
    "Asks the assistant in a conversation about a case or a party's cases. It reads and acts as the caller through the same operations, so it sees only what the caller may see; what the rules hold for the caller becomes a Draft. The answer cites by id, ends with what it read, and is the caller's alone.",
});

/** Who set a brief off: the person who asked, or a meeting's transcript arriving. */
const briefTrigger = z.enum(briefTriggers);

/**
 * A case brief (ADR 0018, section 4; ADR 0016, section 7): what the assistant drafted for one person
 * from the Case's context, as their Draft of a page, with the follow-ups it proposed as Drafts of
 * real operations. `stale` is worked out on every read: something it read has changed since.
 */
const CaseBrief = z
  .object({
    id: z.string(),
    case_id: z.string(),
    /** The Outline of the Case's Process version it fills; null for the case brief. */
    outline_id: z.string().nullable(),
    /** The Meeting whose minutes it drafts; null for the case brief. */
    meeting_id: z.string().nullable(),
    /** The meeting whose transcript set it off, for a brief made after a meeting without asking. */
    source_meeting_id: z.string().nullable(),
    /** `person` when asked for; `transcript` when a meeting's transcript arrived. */
    trigger: briefTrigger,
    made_at: answeredInstant,
    stale: z.boolean(),
    /** The page it drafted, as the person's Draft of `create-page`; null when it found nothing to cite. */
    draft: z
      .object({
        id: z.string(),
        status: z.enum(draftStatuses),
        title: z.string(),
        kind: z.string(),
        content: PageDocument,
        /** The page sending it made, once sent. */
        page_id: z.string().nullable(),
      })
      .nullable(),
    follow_ups: z.array(
      z.object({
        id: z.string(),
        operation: z.string(),
        confirmation: z.string(),
        status: z.enum(draftStatuses),
      }),
    ),
    coverage: z.object({ sentence: z.string() }),
    read_outside_text: z.boolean(),
    /** The engine's one sentence saying it read outside text, as an answer's; else null. */
    outside_text: z.string().nullable(),
    /** Lines the model wrote that cited nothing it read, left out. */
    dropped_lines: z.int().min(0),
    /** Which adapter and model wrote it. */
    model: ModelStamp,
  })
  .meta({ id: "CaseBrief" });

const BRIEFS = "/projects/{project_id}/cases/{case_id}/briefs";

export const draftCaseBrief = contract({
  name: "draft-case-brief",
  group: "assistant",
  kind: "write",
  tier: 1,
  ownPagesOnly: true,
  method: "POST",
  path: BRIEFS,
  limited: true,
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    /** Fill this Outline of the Case's Process version instead of the case brief. */
    outline_id: definitionRef.optional(),
    /** The Meeting whose minutes it drafts, with an Outline of kind minutes. */
    meeting_id: rowId.optional(),
  }),
  output: CaseBrief,
  permissions: ["project.read"],
  archived: "allowed",
  status: 201,
  errors: ["unknown-outline", "meeting-ai-off"],
  description:
    "Has the assistant draft the caller's case brief, or fill an outline of the case's process version, from the case's context, as the caller. Every line cites what it rests on by id; a section with nothing reads Nothing recorded. The page waits as the caller's Draft, and each follow-up it proposes as a Draft of a real operation; nothing is written until the caller sends it.",
});

export const getCaseBrief = contract({
  name: "get-case-brief",
  group: "assistant",
  kind: "read",
  tier: 1,
  ownPagesOnly: true,
  method: "GET",
  path: `${BRIEFS}/latest`,
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    outline_id: definitionRef.optional(),
    meeting_id: rowId.optional(),
  }),
  output: z.object({
    brief: CaseBrief.nullable(),
    /**
     * The caller's brief being drafted now, or null. `person`: asked for, in any tab, with the turn
     * to follow and when it started; the turn may be gone (404), as after a restart or for a brief
     * asked without its stream. `transcript`: the worker drafts it after a meeting's transcript
     * arrived, or will once it is free; never for an outline's draft or a meeting's minutes.
     */
    drafting: z
      .discriminatedUnion("trigger", [
        z.object({
          trigger: z.literal(briefTrigger.enum.person),
          /** The turn `GET /conversations/turns/{turn_id}/stream` follows, which may be gone. */
          follow_id: z.string(),
          started_at: answeredInstant,
        }),
        z.object({ trigger: z.literal(briefTrigger.enum.transcript) }),
      ])
      .nullable(),
  }),
  permissions: ["project.read"],
  description:
    "The caller's newest case brief on a case, or their newest draft of an outline, with its Draft, its follow-ups, and whether anything it read has changed since.",
});

export const assistantContracts = [
  listConversations,
  getConversation,
  askAssistant,
  draftCaseBrief,
  getCaseBrief,
] as const;
