import { z } from "zod";
import { contextKinds, contextLinkModes, contextOrigins, contextVisibilities } from "../context.ts";
import { rowId } from "../inputs.ts";
import { contract } from "../registry.ts";

/**
 * A Case's context (wave 6, slice K1; ADR 0016, section 1; ADR 0014, section 7; docs/api-surface.md,
 * Context): what was pulled in from the apps people already use, a Meeting and Evidence from a
 * document source among it, in one shape. Soft data: linking decides nothing and takes no Case lock.
 */
const casePath = "/projects/{project_id}/cases/{case_id}/context";
const inCase = { project_id: rowId, case_id: rowId };

const ContextAuthor = z
  .object({
    actor_id: z.string().nullable(),
    name: z.string(),
    address: z.string().nullable(),
    party_id: z.string().nullable(),
  })
  .meta({ id: "ContextAuthor" });

const ContextLink = z
  .object({
    by: z.enum(contextLinkModes),
    /** The rule that linked or suggested it, in words. */
    rule: z.string().nullable(),
    actor_id: z.string(),
    at: z.string(),
    /** A suggestion a person linked. */
    confirmed_at: z.string().nullable(),
  })
  .meta({ id: "ContextLink" });

const ContextItem = z
  .object({
    id: z.string(),
    origin: z.enum(contextOrigins),
    case_id: z.string(),
    /** The app it came from; a document source's provider may be one not listed yet. */
    source: z.string(),
    kind: z.enum(contextKinds),
    external_id: z.string().nullable(),
    /** The link back to it in its app. */
    url: z.string().nullable(),
    title: z.string(),
    /** Null when the reader may see its title alone. */
    excerpt: z.string().nullable(),
    author: ContextAuthor,
    occurred_at: z.string(),
    /** Written outside the Organization: read as outside text (ADR 0013, section 8). */
    outside: z.boolean(),
    visibility: z.enum(contextVisibilities),
    /** When its app said it is gone. */
    gone_at: z.string().nullable(),
    linked: ContextLink,
    /** What a reference to it names; null for a Meeting, whose transcript segments are cited. */
    cite: z
      .object({ target_kind: z.enum(["context_item", "evidence"]), target_id: z.string() })
      .nullable(),
  })
  .meta({ id: "ContextItem" });

export const listCaseContext = contract({
  name: "list-case-context",
  group: "context",
  kind: "read",
  tier: 1,
  method: "GET",
  path: casePath,
  input: z.strictObject(inCase),
  output: z.object({
    /** Linked by a person or a rule, newest first. */
    items: z.array(ContextItem),
    /** Suggested and not yet linked or dismissed, newest first. */
    suggestions: z.array(ContextItem),
  }),
  permissions: ["project.read"],
  description:
    "Everything connected to a case from the apps people use, as the caller may read it: mail and chat threads, its meetings, and documents from a document source, each with its app, a link back, its author, when it happened, whether it was written outside the organization, and how it was linked. Suggestions come apart.",
});

export const getContextItem = contract({
  name: "get-context-item",
  group: "context",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/context/{context_item_id}",
  input: z.strictObject({ project_id: rowId, context_item_id: rowId, case_id: rowId }),
  output: ContextItem.extend({
    /** Its text as last read from its app; null when the reader may see its title alone. */
    text: z.string().nullable(),
  }),
  permissions: ["project.read"],
  description:
    "One item pulled in from another app, on a case the caller reads, with its text. Text written outside the organization is marked so.",
});

export const linkContext = contract({
  name: "link-context",
  group: "context",
  kind: "write",
  tier: 2,
  method: "POST",
  status: 201,
  path: casePath,
  input: z.strictObject({
    ...inCase,
    /** A link to the item in its app, as copied from it. */
    url: z.string().trim().min(1).max(2000),
    visibility: z.enum(contextVisibilities).optional(),
  }),
  output: ContextItem,
  permissions: ["project.write"],
  confirmation: "Link this to the case.",
  errors: ["context-link-unknown", "context-already-linked", "project-archived"],
  description:
    "Brings an item from a connected app into a case by its link: the app is asked for it as the caller's connection reads it, and the case shows its title, author, time, and a link back. The same item linked again is one item. Nothing on the case changes.",
});

const onItem = {
  ...inCase,
  context_item_id: rowId,
};

export const confirmContext = contract({
  name: "confirm-context",
  group: "context",
  kind: "write",
  tier: 2,
  method: "POST",
  path: `${casePath}/{context_item_id}/confirm`,
  input: z.strictObject(onItem),
  output: ContextItem,
  permissions: ["project.write"],
  confirmation: "Link this suggestion to the case.",
  errors: ["context-not-linked-here", "project-archived"],
  description: "Links a suggested item to the case, as the caller's own link.",
});

export const unlinkContext = contract({
  name: "unlink-context",
  group: "context",
  kind: "write",
  tier: 2,
  method: "DELETE",
  path: `${casePath}/{context_item_id}`,
  input: z.strictObject(onItem),
  output: z.object({ context_item_id: z.string(), unlinked_at: z.string() }),
  permissions: ["project.write"],
  confirmation: "Remove this from the case.",
  errors: ["context-not-linked-here", "project-archived"],
  description:
    "Removes an item pulled in from another app from the case, or dismisses a suggestion, which is not suggested again. The record of the link is kept. A meeting or a document is removed where it was added.",
});

export const contextContracts = [
  listCaseContext,
  getContextItem,
  linkContext,
  confirmContext,
  unlinkContext,
] as const;
