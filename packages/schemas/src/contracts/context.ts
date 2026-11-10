import { z } from "zod";
import { contextKinds, contextLinkModes, contextOrigins, contextVisibilities } from "../context.ts";
import { answeredInstant, rowId } from "../inputs.ts";
import { referenceTargetKinds } from "../page-text.ts";
import { Deleted, page, pageInput } from "../pagination.ts";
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
    at: answeredInstant,
    /** A suggestion a person linked. */
    confirmed_at: answeredInstant.nullable(),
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
    occurred_at: answeredInstant,
    /** Written outside the Organization: read as outside text (ADR 0013, section 8). */
    outside: z.boolean(),
    visibility: z.enum(contextVisibilities),
    /** When its app said it is gone. */
    gone_at: answeredInstant.nullable(),
    linked: ContextLink,
    /** What a reference to it names; null for a Meeting, whose transcript segments are cited. */
    cite: z
      .object({
        target_kind: z.enum(referenceTargetKinds).extract(["context_item", "evidence"]),
        target_id: z.string(),
      })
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
  input: z.strictObject({ ...inCase, ...pageInput }),
  output: page(ContextItem).extend({
    /**
     * Suggested and not yet linked or dismissed, newest first, every one, on the page read without a
     * cursor; null on a page read by one.
     */
    suggestions: z.array(ContextItem).nullable(),
    /**
     * The address mail forwarded or copied to lands on this case at, on the page read without a
     * cursor; null with no Case mailbox, and on a page read by a cursor.
     */
    mailbox: z.string().nullable(),
  }),
  permissions: ["project.read"],
  description:
    "Everything connected to a case from the apps people use, as the caller may read it: mail and chat threads, its meetings, and documents from a document source, each with its app, a link back, its author, when it happened, whether it was written outside the organization, and how it was linked. What a person or a rule linked pages, newest first; suggestions come apart, every one on the first page.",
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
  errors: [
    "context-link-unknown",
    "context-already-linked",
    "context-account-needed",
    "project-archived",
  ],
  description:
    "Brings an item from a connected app into a case by its link: the app is asked for it as the caller's connection reads it, and the case shows its title, author, time, and a link back. The same item linked again is one item. Mail from the caller's own mailbox shows others its subject, sender, and time alone unless the caller shares it whole, and its attachments are kept as documents a person may add as evidence. Nothing on the case changes.",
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
  output: Deleted,
  permissions: ["project.write"],
  confirmation: "Remove this from the case.",
  errors: ["context-not-linked-here", "project-archived"],
  description:
    "Removes an item pulled in from another app from the case, or dismisses a suggestion, which is not suggested again. The record of the link is kept. A meeting or a document is removed where it was added.",
});

/**
 * Federated search (wave 6, slice K2; ADR 0014, section 7): search broadly to discover, decide
 * narrowly from Evidence. Each connected provider is searched as the caller, so its own permissions
 * decide what they find; OfRecord's own decision-critical content (policies, Decisions and their
 * reasons, Evidence text, and closed cases as precedent) is searched in Postgres as the caller reads
 * it, with the transcripts the caller attended, the items pulled in from other apps, and frozen pages
 * (wave 6 fix phase, P5). Results from other apps are leads: kept nowhere, read by no brief,
 * Decision, or judge, until a person attaches one.
 */
const ContextLead = z
  .object({
    /** The provider searched, such as `microsoft`; `attach-lead` takes it back. */
    provider: z.string(),
    /** The app it is in. */
    source: z.string(),
    kind: z.enum(contextKinds),
    /** The provider's reference, which `attach-lead` takes back to read it again as the caller. */
    ref: z.string(),
    url: z.string().nullable(),
    title: z.string(),
    excerpt: z.string().nullable(),
    author: z.object({ name: z.string(), address: z.string().nullable() }),
    occurred_at: answeredInstant,
  })
  .meta({ id: "ContextLead" });

const RecordHit = z
  .object({
    /**
     * What it is in OfRecord: a policy, a Decision and its reason, Evidence's text, a closed case, a
     * line of a meeting's transcript, an item pulled in from another app, or a frozen page.
     */
    kind: z.enum([
      "policy",
      "decision",
      "evidence",
      "case",
      "transcript_segment",
      "context_item",
      "page",
    ]),
    id: z.string(),
    title: z.string(),
    excerpt: z.string().nullable(),
    project_id: z.string().nullable(),
    case_id: z.string().nullable(),
    occurred_at: answeredInstant.nullable(),
    /** The meeting a transcript line is of; null for any other kind. */
    meeting_id: z.string().nullable(),
    /** Who wrote it, when they are outside the organization; null otherwise. */
    outside_author: z.string().nullable(),
    /** What a reference to it names. */
    cite: z.object({
      target_kind: z
        .enum(referenceTargetKinds)
        .extract([
          "policy_version",
          "decision",
          "evidence",
          "case",
          "transcript_segment",
          "context_item",
          "page_block",
        ]),
      target_id: z.string(),
      /** The version a reference pins: a policy's number, or a frozen page's. */
      target_version: z.int().nullable(),
      /** The block of a frozen page it matched. */
      target_block_id: z.string().nullable(),
    }),
    /** Where it opens in the app, as every citation of it opens; null when it has no place. */
    href: z.string().nullable(),
  })
  .meta({ id: "RecordHit" });

const SearchCoverage = z
  .object({
    /** Who it searched as. */
    as: z.string(),
    /** The apps searched. */
    searched: z.array(z.string()),
    /** Apps the deployment offers that the caller has not connected. */
    not_connected: z.array(z.string()),
    /** Apps the caller or their organization may not search. */
    not_allowed: z.array(z.string()),
    /** Apps that did not answer this time. */
    failed: z.array(z.string()),
    /** In words: "Searched Outlook, Microsoft Teams, and SharePoint as Rowan Reviewer; Slack not connected." */
    sentence: z.string(),
  })
  .meta({ id: "SearchCoverage" });

export const searchContext = contract({
  name: "search-context",
  group: "context",
  kind: "read",
  tier: 1,
  method: "GET",
  path: `${casePath}/search`,
  input: z.strictObject({
    ...inCase,
    q: z.string().trim().min(1).max(200),
    /** Search only OfRecord, only the connected apps, or both. */
    within: z.enum(["all", "connected", "ofrecord"]).optional(),
  }),
  output: z.object({
    leads: z.array(ContextLead),
    records: z.array(RecordHit),
    coverage: SearchCoverage,
  }),
  permissions: ["project.read"],
  description:
    "Searches for a case, as the caller: the apps they connected, such as their mail, Teams, SharePoint, and OneDrive, each as its own permissions let them, and OfRecord's own policies, decisions and their reasons, evidence text, closed cases, the transcripts the caller attended, items pulled in from other apps, and frozen pages, each by how well it matches. What it finds in other apps are leads, kept nowhere until the caller adds one; it says what it searched and what it could not.",
});

export const attachLead = contract({
  name: "attach-lead",
  group: "context",
  kind: "write",
  tier: 2,
  sensitive: ["lead"],
  method: "POST",
  status: 201,
  path: `${casePath}/attach`,
  input: z.strictObject({
    ...inCase,
    provider: z.string().min(1).max(40),
    ref: z.string().min(1).max(1000),
    visibility: z.enum(contextVisibilities).optional(),
  }),
  output: ContextItem,
  permissions: ["project.write"],
  confirmation: "Add this to the case.",
  errors: [
    "context-account-needed",
    "context-lead-gone",
    "context-already-linked",
    "project-archived",
  ],
  description:
    "Adds a lead from search to a case: the provider is asked for it again as the caller, and it is kept as an item from its app, with its link, author, time, and whether it was written outside the organization, as the app has it now. Mail from the caller's own mailbox shows others its subject, sender, and time alone unless the caller shares it whole. Nothing on the case changes.",
});

/** A person's own connection to an app that reads with their grant, such as their Outlook mail. */
const ContextAccount = z
  .object({
    /** The provider, such as `microsoft`: one account for its apps' search and links. */
    provider: z.string(),
    /** The apps it serves, as context sources: `outlook`, `teams`, `sharepoint`, `onedrive`. */
    apps: z.array(z.string()),
    /** Whether this deployment can connect it. */
    available: z.boolean(),
    /** The account connected, or null. */
    account: z.string().nullable(),
    connected_at: answeredInstant.nullable(),
    /**
     * The apps its grant serves now: each is asked for when the person first connects it (static
     * review N-scopes); empty when not connected.
     */
    granted_apps: z.array(z.string()),
  })
  .meta({ id: "ContextAccount" });

const ownAccount = {
  permissions: [],
  ownPagesOnly: true,
  // No project is named.
  archived: "allowed",
} as const;

export const listContextAccounts = contract({
  name: "list-context-accounts",
  group: "context",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/context/accounts",
  input: z.strictObject({}),
  output: z.object({ items: z.array(ContextAccount) }),
  ...ownAccount,
  description:
    "The caller's own accounts that OfRecord searches and reads as them, read only, such as their Microsoft 365 account for mail, Teams, SharePoint, and OneDrive, one per provider the deployment offers.",
});

export const connectContextAccount = contract({
  name: "connect-context-account",
  group: "context",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/context/accounts",
  input: z.strictObject({
    provider: z.string().min(1).max(40),
    /**
     * The apps to connect now, kept with those already granted: only their scopes are asked
     * (static review N-scopes). Left out, every app the provider serves.
     */
    apps: z.array(z.string().min(1).max(40)).min(1).max(10).optional(),
  }),
  output: z.object({
    /** Where the browser goes to grant read-only access; it returns to OfRecord. */
    authorize_url: z.string(),
  }),
  ...ownAccount,
  errors: ["context-account-unavailable"],
  description:
    "Starts connecting the caller's own account, read only, such as Microsoft 365: answers the provider's address the browser goes to, which returns to OfRecord to finish. OfRecord then searches as the caller when they ask, and keeps only what they add to a case.",
});

export const disconnectContextAccount = contract({
  name: "disconnect-context-account",
  group: "context",
  kind: "write",
  tier: 1,
  method: "DELETE",
  path: "/context/accounts/{provider}",
  input: z.strictObject({ provider: z.string().min(1).max(40) }),
  output: ContextAccount,
  ...ownAccount,
  idempotent: true,
  destructive: true,
  description:
    "Disconnects the caller's own account and forgets its grant. What was added stays on its cases.",
});

export const contextContracts = [
  listCaseContext,
  getContextItem,
  linkContext,
  confirmContext,
  unlinkContext,
  listContextAccounts,
  connectContextAccount,
  disconnectContextAccount,
  searchContext,
  attachLead,
] as const;
