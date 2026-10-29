import { z } from "zod";
import { actorKinds } from "../actors.ts";
import { enumSince, since } from "../api-versions.ts";
import { instant, queryBoolean, rowId } from "../inputs.ts";
import { caseStates, inboxNoticeKinds } from "../lists.ts";
import { countedPage, limitUpTo, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { AssignmentListItem } from "./assignments.ts";
import { exportKinds } from "./exports.ts";

/**
 * The inbox (ADR 0012; docs/api-surface.md, Inbox): what happened that involves the caller, as
 * Linear's inbox answers it beside My issues. Each row is a group of the caller's notices, one per
 * case, or one notice that names no case, with the caller's own state of it: read or unread, Done,
 * snoozed. That state is theirs alone and changes nothing about any case, so every write here is a
 * soft write of the caller's own, which an Undo reverses.
 */

/**
 * A group of the caller's notices: `case:<case id>`, `notice:<notice id>` for one with no case, or
 * `reminders:<their actor id>` for their automatic reminders together (wave 7, IW-2), which a caller
 * pinned to 2026-10-11 is never shown (`api-changes.ts`).
 */
const inboxGroupKey = z
  .string()
  .regex(
    /^(case|notice|reminders):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    "That is not an inbox group.",
  )
  .meta({ id: "InboxGroupKey" });

/**
 * Where an ask a notice told of stands now, beside the event its reason names (wave 7, IW-1), for a
 * notice that asked the caller to act on a requirement (assigned, reassigned, returned, a reminder,
 * due soon, overdue): `waiting_on_you` while it still waits on them; `waiting` with the engine's
 * sentence while it waits on something else, "Waiting for Quote to be
 * resubmitted."; `done`, "No longer waiting on you.", once it no longer asks them.
 */
export const InboxAskStanding = z
  .object({
    state: z.enum(["waiting_on_you", "waiting", "done"]),
    sentence: z.string().nullable(),
  })
  .meta({ id: "InboxAskStanding" });

/** One notice in a group, with what its reason line says and what the pane opens at. */
export const InboxNotice = z
  .object({
    id: z.string(),
    kind: enumSince(z.enum(inboxNoticeKinds), {
      no_one_able: "2026-10-21",
      self_reminder: "2026-10-21",
      export_ready: "2026-10-21",
      import_done: "2026-10-21",
      delegated: "2026-10-21",
      delegation_ended: "2026-10-21",
    }),
    created_at: z.string(),
    /** Newer than the caller's read mark of its group. */
    unread: z.boolean(),
    /** Who caused it: the person who commented, decided, or returned, else whoever's act made it; null when the caller cannot read them. */
    actor: z.object({ id: z.string(), name: z.string(), kind: z.enum(actorKinds) }).nullable(),
    /**
     * The engine's reason line, one sentence: "Ana Ruiz mentioned you: can you check the quote?",
     * "Budget review passed its deadline.", "Rowan Reviewer chose Approve on Legal review.".
     */
    reason: z.string(),
    /** The words the reason quotes, as plain text: a comment's first words or a Return's reason; else null. */
    excerpt: z.string().nullable(),
    /** The comment a mention, reply, or comment notice is about, which the pane scrolls to; else null. */
    comment_id: z.string().nullable(),
    /** The requirement it is about, by its id in the case and its name; null when it names none. */
    requirement: z.object({ id: z.string(), name: z.string() }).nullable(),
    /** The assignment an asking notice opened; else null. */
    assignment_id: z.string().nullable(),
    /** The outcome a decision notice tells of, as its process names it ("Approve"); else null. */
    outcome: z.string().nullable(),
    /**
     * The export a ready notice is about, which its row downloads, and its kind, which its row is
     * titled by (wave 7, RL-1; second review S3); else null.
     */
    export: since(z.object({ id: z.string(), kind: z.enum(exportKinds) }).nullable(), "2026-10-21"),
    /**
     * The import a done notice is about, which its row opens, and the file's name; else null
     * (records-lists R2-S4).
     */
    import: since(
      z.object({ id: z.string(), file_name: z.string() }).nullable().optional(),
      "2026-10-21",
    ),
  })
  .meta({ id: "InboxNotice" });
export type InboxNotice = z.infer<typeof InboxNotice>;

/** The case a group is about, as its row shows it: number, title, process, and its state glyph. */
const InboxCase = z
  .object({
    id: z.string(),
    project_id: z.string(),
    number: z.int(),
    title: z.string(),
    process_name: z.string(),
    /** Active, or how it ended. */
    state: z.enum(caseStates),
    /** A requirement of it is past its deadline. */
    overdue: z.boolean(),
  })
  .meta({ id: "InboxCase" });

/**
 * One inbox row: a group of the caller's notices and their state of it. `main` is the notice the
 * row shows: an unread one before a read one, then a Return or an overdue deadline, then a mention
 * or reply from the last 72 hours, then the newest. `others` are the rest, newest first. Notices the
 * caller marked Done are left out; a newer one reopens the group with only what is new.
 */
export const InboxRow = z
  .object({
    /** The group key, which names the row in the change feed. */
    id: inboxGroupKey,
    case: InboxCase.nullable(),
    main: InboxNotice,
    others: z.array(InboxNotice),
    /** Some notice of it is unread, or the caller marked it unread. */
    unread: z.boolean(),
    /** Every notice of it is Done; never true in `list-inbox`, which leaves such groups out. */
    done: z.boolean(),
    /** Until when the caller snoozed it, while that hides it; else null. */
    snoozed_until: z.string().nullable(),
    /** When it last came into the inbox: its newest notice, or the end of a snooze, whichever is later. */
    moved_to_inbox_at: z.string(),
    /** When the caller last marked it unread, so a client does not read it again at once; else null. */
    marked_unread_at: z.string().nullable(),
  })
  .meta({ id: "InboxRow" });
export type InboxRow = z.infer<typeof InboxRow>;

/** Which snoozed groups `list-inbox` lists: none of them, only them, or both. */
const snoozedFilters = ["exclude", "only", "include"] as const;
/** The orders `list-inbox` offers: newest first, as Linear's inbox opens, or oldest first. */
const inboxOrders = ["newest", "oldest"] as const;

export const listInbox = contract({
  name: "list-inbox",
  group: "inbox",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/inbox",
  input: z.strictObject({
    /** Only groups with something unread. */
    unread_only: queryBoolean,
    /** The caller's snoozed groups: left out unless named. */
    snoozed: z.enum(snoozedFilters).default("exclude"),
    /** Only groups whose notices include one of these kinds. */
    kinds: z
      .array(
        enumSince(z.enum(inboxNoticeKinds), {
          no_one_able: "2026-10-21",
          self_reminder: "2026-10-21",
          export_ready: "2026-10-21",
          import_done: "2026-10-21",
          delegated: "2026-10-21",
          delegation_ended: "2026-10-21",
        }),
      )
      .max(inboxNoticeKinds.length, "Choose each kind once.")
      .optional(),
    /** Only groups with a notice caused by this member. */
    from_actor_id: rowId.optional(),
    /** Only groups about a case of this process. */
    process_id: rowId.optional(),
    order: z.enum(inboxOrders).default("newest"),
    /** Unread groups before read ones, each part in `order`. */
    unread_first: queryBoolean,
    ...pageInput,
    limit: limitUpTo(100, 50),
  }),
  output: countedPage(InboxRow),
  permissions: [],
  description:
    "The caller's inbox: their notices grouped one row per case, each notice with no case its own row, newest first unless asked otherwise. Each row names its case and the case's state, the notice it shows and the others, whether something is unread, and until when it is snoozed. Groups marked Done are left out until a newer notice arrives, snoozed ones unless asked for. Filters: unread only, kinds, who caused a notice, and process. The first page says how many rows match.",
});

/**
 * Where the asks of the caller's notices stand now (wave 7, IW-1): its own read, apart from the
 * rows, since it changes with the case, not the notice, so a client reads it again whenever a case
 * it shows changes, its own decision included.
 */
export const listInboxStandings = contract({
  name: "list-inbox-standings",
  group: "inbox",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/inbox/standings",
  input: z.strictObject({ notice_ids: z.array(rowId).max(200) }),
  output: z.object({
    /** By the notice's id; a notice that asks nothing, or is not the caller's, is not named. */
    standings: z.record(z.string(), InboxAskStanding),
  }),
  permissions: [],
  description:
    "Where the ask each of the caller's notices named stands now, for the notices given that asked them to act on a requirement: still waiting on them, waiting on something else with the sentence why, or no longer waiting on them.",
});

/**
 * One automatic reminder of the caller's folded Reminders row (wave 7, IW-2): the ask it reminded
 * them of, as My work lists it, and where that ask stands now.
 */
export const InboxReminder = z
  .object({
    notice_id: z.string(),
    created_at: z.string(),
    assignment: AssignmentListItem,
    /** Where the ask stands now; null when the caller can no longer read what it was about. */
    standing: InboxAskStanding.nullable(),
  })
  .meta({ id: "InboxReminder" });

export const listInboxReminders = contract({
  name: "list-inbox-reminders",
  group: "inbox",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/inbox/reminders",
  input: z.strictObject({}),
  output: z.object({ items: z.array(InboxReminder) }),
  permissions: [],
  description:
    "The caller's automatic reminders the Inbox folds into one Reminders row, those since they last marked it Done (all of them when every one is Done), one per assignment, the soonest due first and those with no deadline last, at most 50: each with its assignment as My work lists it and where its ask stands now.",
});

export const getInboxCount = contract({
  name: "get-inbox-count",
  group: "inbox",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/inbox/count",
  input: z.strictObject({}),
  output: z.object({ unread: z.int() }),
  permissions: [],
  description:
    "How many of the caller's inbox groups are unread, not snoozed, and not Done: the badge beside Inbox. The automatic reminders' row is not counted, since My work counts every ask it repeats.",
});

/** A group as a write left it, with its marks before, so an Undo can put them back. */
export const InboxGroupState = z
  .object({
    group_key: inboxGroupKey,
    read_through: z.string().nullable(),
    done_through: z.string().nullable(),
    snoozed_until: z.string().nullable(),
    /** The marks before this write. */
    previous: z.object({
      read_through: z.string().nullable(),
      done_through: z.string().nullable(),
      snoozed_until: z.string().nullable(),
    }),
  })
  .meta({ id: "InboxGroupState" });
export type InboxGroupState = z.infer<typeof InboxGroupState>;

const changed = z.object({ groups: z.array(InboxGroupState) });

/** One to 500 of the caller's groups, as a bulk inbox write takes them. */
const someNotices = <T extends z.ZodType>(item: T) =>
  z.array(item).min(1, "Choose at least one notice.").max(500, "Choose at most 500 notices.");
const groupKeys = someNotices(inboxGroupKey);

/**
 * Up to when: the newest notice the caller was shown, so one that arrived after they looked stays
 * new; when absent, and at most, the later of now and the group's newest notice, so a notice
 * stamped ahead of the server's clock can still be read.
 */
const through = instant.optional();

const soft = {
  kind: "write",
  tier: 1,
  method: "POST",
  permissions: [],
  // Inbox state is the caller's own and changes no record.
  archived: "allowed",
} as const;

export const markInboxRead = contract({
  ...soft,
  name: "mark-inbox-read",
  idempotent: true,
  group: "inbox",
  path: "/inbox/read",
  input: z.strictObject({ group_keys: groupKeys, through }),
  output: changed,
  description:
    "Marks the caller's inbox groups read up to a time, now when absent. The mark only moves forward; a newer notice is unread again.",
});

export const markInboxUnread = contract({
  ...soft,
  name: "mark-inbox-unread",
  idempotent: true,
  group: "inbox",
  path: "/inbox/unread",
  input: z.strictObject({ group_keys: groupKeys }),
  output: changed,
  description: "Marks the caller's inbox groups unread: every notice in them reads as new again.",
});

export const markAllInboxRead = contract({
  ...soft,
  name: "mark-all-inbox-read",
  idempotent: true,
  group: "inbox",
  path: "/inbox/read-all",
  input: z.strictObject({ through }),
  output: changed,
  description:
    "Marks every group in the caller's inbox read up to a time, now when absent, snoozed ones too.",
});

export const markInboxDone = contract({
  ...soft,
  name: "mark-inbox-done",
  idempotent: true,
  group: "inbox",
  path: "/inbox/done",
  input: z.strictObject({ group_keys: groupKeys, through }),
  output: changed,
  description:
    "Marks the caller's inbox groups Done up to a time, now when absent: they leave the inbox until a newer notice arrives. Nothing about the case changes: an assignment stays in My work. The answer carries the marks before, for `undo-inbox-done`.",
});

export const undoInboxDone = contract({
  ...soft,
  name: "undo-inbox-done",
  group: "inbox",
  path: "/inbox/undo-done",
  input: z.strictObject({
    groups: someNotices(
      z.strictObject({ group_key: inboxGroupKey, done_through: instant.nullable() }),
    ),
  }),
  output: changed,
  description:
    "Puts back the Done mark each group had before `mark-inbox-done`, as its answer gave it, so the group shows again. A mark is only moved back.",
});

export const markReadInboxDone = contract({
  ...soft,
  name: "mark-read-inbox-done",
  idempotent: true,
  group: "inbox",
  path: "/inbox/done-read",
  input: z.strictObject({}),
  output: changed,
  description:
    "Marks Done every group in the caller's inbox that is read and not snoozed. The answer carries the marks before, for `undo-inbox-done`.",
});

export const snoozeInbox = contract({
  ...soft,
  name: "snooze-inbox",
  group: "inbox",
  path: "/inbox/snooze",
  input: z.strictObject({ group_keys: groupKeys, until: instant }),
  output: changed,
  description:
    "Hides the caller's inbox groups until a time to come; a newer notice shows a group again at once. When the time comes the group comes back to the top as if new. Snoozing again moves the time.",
});

export const unsnoozeInbox = contract({
  ...soft,
  name: "unsnooze-inbox",
  idempotent: true,
  group: "inbox",
  path: "/inbox/unsnooze",
  input: z.strictObject({ group_keys: groupKeys }),
  output: changed,
  description:
    "Shows the caller's snoozed inbox groups again now, at the top. One not snoozed is left as it is.",
});

/** Whether the caller follows a case, as a Follow or Unfollow left it. */
const CaseFollow = z
  .object({ case_id: z.string(), following: z.boolean() })
  .meta({ id: "CaseFollow" });

export const followCase = contract({
  ...soft,
  name: "follow-case",
  idempotent: true,
  group: "inbox",
  path: "/projects/{project_id}/cases/{case_id}/follow",
  input: z.strictObject({ project_id: rowId, case_id: rowId }),
  output: CaseFollow,
  permissions: ["project.read"],
  description:
    "Follows a case: its decisions and comments reach the caller's inbox. A person follows the cases they started, were asked on, decided on, commented on, or were mentioned in without asking.",
});

export const unfollowCase = contract({
  ...soft,
  name: "unfollow-case",
  idempotent: true,
  group: "inbox",
  path: "/projects/{project_id}/cases/{case_id}/unfollow",
  input: z.strictObject({ project_id: rowId, case_id: rowId }),
  output: CaseFollow,
  permissions: ["project.read"],
  description:
    "Stops following a case, even one the caller takes part in: its decisions and comments no longer reach their inbox. What asks them to act, and a mention or reply, still does.",
});

/**
 * The caller's reminder about a case, "Remind me" (wave 7, IW-7), as Linear's issue reminder: one
 * per case and person, which lands in their Inbox at its time as "You asked to be reminded about
 * this case."; `previous`, the time it had before this write, or null, for an Undo.
 */
export const CaseReminder = z
  .object({
    case_id: z.string(),
    project_id: z.string(),
    /** When it comes; null once removed. */
    remind_at: z.string().nullable(),
    previous: z.string().nullable(),
  })
  .meta({ id: "CaseReminder" });

export const remindMe = contract({
  ...soft,
  name: "remind-me",
  idempotent: true,
  group: "inbox",
  since: "2026-10-21",
  path: "/projects/{project_id}/cases/{case_id}/remind-me",
  input: z.strictObject({ project_id: rowId, case_id: rowId, at: instant }),
  output: CaseReminder,
  permissions: ["project.read"],
  description:
    "Sets the caller's reminder about a case they read, replacing any they had: at that time a notice in their Inbox says they asked to be reminded about it. Theirs alone; it changes nothing about the case. The answer carries the time it had before, for an Undo.",
});

export const cancelReminder = contract({
  ...soft,
  name: "cancel-reminder",
  idempotent: true,
  group: "inbox",
  since: "2026-10-21",
  path: "/projects/{project_id}/cases/{case_id}/cancel-reminder",
  input: z.strictObject({ project_id: rowId, case_id: rowId }),
  output: CaseReminder,
  permissions: ["project.read"],
  description:
    "Removes the caller's reminder about a case, if they have one. The answer carries the time it had, for an Undo.",
});

export const listMyReminders = contract({
  name: "list-my-reminders",
  group: "inbox",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/reminders",
  input: z.strictObject({}),
  output: z.object({
    items: z.array(
      z.object({ case_id: z.string(), project_id: z.string(), remind_at: z.string() }),
    ),
  }),
  permissions: [],
  description:
    "The caller's reminders about cases still to come, soonest first, at most 200, on cases they still read.",
});

export const inboxContracts = [
  listInbox,
  listInboxStandings,
  listInboxReminders,
  getInboxCount,
  markInboxRead,
  markInboxUnread,
  markAllInboxRead,
  markInboxDone,
  undoInboxDone,
  markReadInboxDone,
  snoozeInbox,
  unsnoozeInbox,
  followCase,
  unfollowCase,
  remindMe,
  cancelReminder,
  listMyReminders,
];
