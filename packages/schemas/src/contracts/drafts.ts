import { z } from "zod";
import { boundedRecord } from "../bounded.ts";
import { PermissionDecision } from "../drafts.ts";
import { Channel } from "../history.ts";
import { answeredInstant, rowId, written } from "../inputs.ts";
import { COMMENT_MAX, VALUES_MAX } from "../limits.ts";
import { draftReasons, draftStatuses } from "../lists.ts";
import { limitUpTo, page, pageInput } from "../pagination.ts";
import { draftSpanAuthors } from "../provenance.ts";
import { contract } from "../registry.ts";

/**
 * Drafts (ADR 0013, sections 4 and 5; docs/api-surface.md, Drafts): an act the assistant or an
 * outside client prepared for one person, held on the server until that person sends it from their
 * own web session or discards it. A Draft is its owner's alone; an administrator reads one only
 * through `audit-draft`, which records the opening.
 */

/** Who wrote which characters of a text field, over the text as it stands. */
const Span = z.strictObject({
  start: z.int().min(0),
  end: z.int().min(0),
  by: z.enum(draftSpanAuthors),
});
const FieldProvenance = z
  .strictObject({ field: z.string().min(1).max(200), spans: z.array(Span).max(2000) })
  .meta({ id: "DraftFieldProvenance" });

/** One field of the act, as the Draft page shows it: what it is now, and what the Draft sets. */
const DraftField = z
  .object({
    /** The input field, or `values.<attribute id>` for one value of a map. */
    field: z.string(),
    label: z.string(),
    /**
     * `text` when the drafter wrote it; `page` for a page's content, shown and edited as the page;
     * `value` for anything else structured.
     */
    kind: z.enum(["text", "value", "page"]),
    /** What the record holds now, as shown; null when there is nothing yet. */
    old: z.string().nullable(),
    /** What the drafter proposed. */
    proposed: z.unknown(),
    /** What sending it would set, the person's edits included. */
    value: z.unknown(),
    /** Whether sending it includes the field; the person may untick an optional one. */
    included: z.boolean(),
    optional: z.boolean(),
  })
  .meta({ id: "DraftField" });

/**
 * What a Draft acts on, which its row and page name first, as Attio's card heads itself "Update
 * company / Airbnb": its Case, or the Record its input names; null for a Draft about neither, or a
 * subject the reader cannot see.
 */
const DraftSubject = z
  .object({
    kind: z.enum(["case", "record"]),
    id: z.string(),
    /** Its plain name: the Case's title, or the Record's display name. */
    label: z.string(),
    /** The Project its page is in; null for a Record of an Organization-level Object. */
    project_slug: z.string().nullable(),
    /** The Case's number and title; null for a Record. */
    case_number: z.int().nullable(),
    case_title: z.string().nullable(),
    /** The Requirement a decision is on, its id and name; null otherwise. */
    requirement_id: z.string().nullable(),
    requirement_name: z.string().nullable(),
    /** The Record's Object, which its page is under; null for a Case. */
    object_slug: z.string().nullable(),
  })
  .meta({ id: "DraftSubject" });

const DraftSummary = z
  .object({
    id: z.string(),
    operation: z.string(),
    status: z.enum(draftStatuses),
    confirmation: z.string(),
    why: z.array(z.enum(draftReasons)),
    /** The channel that drafted it, `mcp:<client>` or `assistant`. */
    drafted_via: z.string(),
    /** Who drafted it, as the label reads: "Claude", or "the assistant". */
    drafted_by: z.string(),
    /** Whether the person changed anything the drafter proposed. */
    edited: z.boolean(),
    project_id: z.string().nullable(),
    case_id: z.string().nullable(),
    subject: DraftSubject.nullable(),
    /** What sending makes, as the Draft's heading says it: "New page: Case brief" (wave 7). */
    title: z.string().optional(),
    /** The act its button names: "Create page", "Post comment", "Decide", "Update", "Send". */
    act: z.string().optional(),
    url: z.string(),
    created_at: answeredInstant,
  })
  .meta({ id: "DraftSummary" });

const DraftDetail = DraftSummary.extend({
  changes: z.array(z.string()),
  /**
   * The outside parties who would see what sending does, by name, as the page's "Visible to …"
   * line says; empty when no one outside the organization would.
   */
  audience: z.array(z.string()),
  decision: PermissionDecision,
  /** The Case version the Draft was made or last reviewed at; null for a Draft about no Case. */
  base_version: z.int().nullable(),
  /** The Case's version now, which a send names as its base once the person reviewed it again. */
  case_version: z.int().nullable(),
  /** Once stale, the sentences of what changed since its base; null otherwise. */
  stale_changes: z.array(z.string()).nullable(),
  /** The input as the drafter proposed it. */
  input: z.record(z.string(), z.unknown()),
  /** The person's edits and unticked fields over it; null until they change anything. */
  amended_input: z.record(z.string(), z.unknown()).nullable(),
  fields: z.array(DraftField),
  provenance: z.array(FieldProvenance),
  discard_reason: z.string().nullable(),
  resolved_at: answeredInstant.nullable(),
  /** What sending it answered. */
  result: z.unknown().nullable(),
}).meta({ id: "Draft" });

/** The input a send or an edit names: the act's input as the page shows it. */
const shownInput = boundedRecord(z.string(), z.unknown(), VALUES_MAX);

export const listDrafts = contract({
  name: "list-drafts",
  group: "drafts",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/drafts",
  input: z.strictObject({
    status: z.enum(draftStatuses).extract(["open", "sent", "discarded"]).optional(),
    case_id: rowId.optional(),
    // A page of 200 when no limit is named, as before paging (wave 5 DT-11).
    limit: limitUpTo(200, 200),
    cursor: pageInput.cursor,
  }),
  output: page(DraftSummary),
  permissions: [],
  description:
    "The caller's own Drafts, newest first, a page at a time: the open ones unless a status is named. A Draft another client or the assistant made for someone else is never listed.",
});

export const getDraft = contract({
  name: "get-draft",
  group: "drafts",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/drafts/{draft_id}",
  input: z.strictObject({ draft_id: rowId }),
  output: DraftDetail,
  permissions: [],
  description:
    "One of the caller's Drafts: the act it would run, each field with what the record holds now and what the Draft sets, why it was drafted and the rule that decided it, and, once its case has moved on, what changed since.",
});

export const updateDraft = contract({
  name: "update-draft",
  group: "drafts",
  kind: "write",
  tier: 1,
  ownPagesOnly: true,
  method: "PATCH",
  path: "/drafts/{draft_id}",
  input: z.strictObject({
    draft_id: rowId,
    /** The act's input as the person has it now: their edits, with unticked fields left out. */
    // No provenance: the server works out who wrote which part from the stored spans and the edit
    // (wave 5 static review A8), so a client cannot relabel the model's words as the person's.
    input: shownInput,
  }),
  output: DraftDetail,
  permissions: [],
  archived: "allowed",
  description:
    "Keeps the person's edits to their own open Draft, and works out from the edit who wrote which part of each text. Only from the person's own session in OfRecord; the drafter's proposal is kept apart and never changed.",
});

export const sendDraft = contract({
  name: "send-draft",
  group: "drafts",
  kind: "write",
  tier: 2,
  ownPagesOnly: true,
  method: "POST",
  path: "/drafts/{draft_id}/send",
  // A drafted export or import reaches its limiter when the Draft is sent (drafts/send.ts).
  limited: true,
  input: z.strictObject({
    draft_id: rowId,
    /** The input the page showed, which must be the Draft's as it stands. */
    input: shownInput,
    /** The Case version the page showed; the Draft's base, or the Case's now once reviewed again. */
    base_version: z.int().min(0).nullable(),
  }),
  output: z.object({ draft: DraftDetail, result: z.unknown() }),
  permissions: [],
  confirmation: "Send this draft.",
  archived: "allowed",
  // A suggestion to a page the writer has since changed in the same place (ADR 0016, section 4).
  errors: ["page-merge-conflict"],
  description:
    "Sends one of the caller's open Drafts: runs its act as the caller, with the act's own confirmation and checks at this moment. Only from the caller's own session in OfRecord; no token or client can send a Draft. A stale Draft is refused until the person reviews it again.",
});

export const discardDraft = contract({
  name: "discard-draft",
  group: "drafts",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/drafts/{draft_id}/discard",
  input: z.strictObject({
    draft_id: rowId,
    reason: written(COMMENT_MAX, "reason").min(1, "Enter a reason.").optional(),
  }),
  output: DraftSummary,
  permissions: [],
  archived: "allowed",
  idempotent: true,
  description:
    "Discards one of the caller's open Drafts, with an optional reason the drafter is told. The Draft is kept, marked discarded, with who and when. For `UNDO_HOLD_MS` (30 seconds) after, its person may restore it (restore-draft); only then is its outcome counted.",
});

/**
 * Undoes a discard (wave 7, eow-c C8): the person's own Draft back to open while the discard is
 * held, as Gmail's Undo puts back a discarded draft, so the toast's Undo and ⌘Z after it are real.
 */
export const restoreDraft = contract({
  name: "restore-draft",
  group: "drafts",
  kind: "write",
  tier: 1,
  ownPagesOnly: true,
  method: "POST",
  path: "/drafts/{draft_id}/restore",
  input: z.strictObject({ draft_id: rowId }),
  output: DraftSummary,
  permissions: [],
  archived: "allowed",
  idempotent: true,
  errors: ["draft-not-restorable"],
  description:
    "Puts one of the caller's discarded Drafts back to open, as it was before the discard, within `UNDO_HOLD_MS` (30 seconds) of it, before its outcome is counted; an open Draft is answered as it is. Refused `draft-not-restorable` once that window has passed, or for a Draft that was sent.",
});

export const auditDraft = contract({
  name: "audit-draft",
  group: "drafts",
  kind: "write",
  tier: 1,
  ownPagesOnly: true,
  method: "POST",
  path: "/drafts/{draft_id}/audit",
  input: z.strictObject({ draft_id: rowId }),
  output: DraftDetail.extend({
    owner_actor_id: z.string(),
    events: z.array(
      z.object({
        kind: z.string(),
        actor_id: z.string(),
        channel: Channel,
        reason: z.string().nullable(),
        at: answeredInstant,
      }),
    ),
  }),
  permissions: ["org.audit.read"],
  archived: "allowed",
  description:
    "Opens any Draft of the organization for audit: the drafter's proposal, the person's edits, who wrote which part, and what happened to it. Every opening is recorded in the audit log with who opened it and when.",
});

export const draftContracts = [
  listDrafts,
  getDraft,
  updateDraft,
  sendDraft,
  discardDraft,
  restoreDraft,
  auditDraft,
] as const;
