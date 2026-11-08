import { z } from "zod";
import { QueryFilter } from "../case-query.ts";
import {
  clientId,
  instant,
  named,
  oneFieldSet,
  optionalInstant,
  queryBoolean,
  rowId,
  timeZone,
  written,
} from "../inputs.ts";
import { COMMENT_MAX } from "../limits.ts";
import { atOnceNoticeKinds, heldNoticeKinds, notificationModes, viewTabSources } from "../lists.ts";
import { countedPage, limitUpTo, page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { LOWER_UUID } from "../uuid.ts";
import { builtinViewIds } from "../view-keys.ts";
import { CaseDisplay, CaseViewDefinition, InsightSetting, ViewRow, viewTargets } from "../views.ts";

/**
 * Comments (docs/api-surface.md, Collaboration): threaded remarks on a Case or Record, written in
 * markdown; the author may change their own, keeping every earlier body, and may delete it, and
 * whoever manages the Project may delete any. A deleted Comment keeps its row and loses its body in
 * every read, so the API and the Audit package show it the same way.
 */
export const CommentRow = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    case_id: z.string().nullable(),
    record_id: z.string().nullable(),
    parent_comment_id: z.string().nullable(),
    /** Markdown; null once deleted. */
    body: z.string().nullable(),
    author_actor_id: z.string(),
    channel: z.string(),
    deleted_at: z.string().nullable(),
    /** Who deleted it: its author, or someone who manages the Project. */
    deleted_by_actor_id: z.string().nullable(),
    /** When its body last changed; null when it never changed, and once deleted. */
    edited_at: z.string().nullable(),
    created_at: z.string(),
    /**
     * When its thread was resolved, on a thread's first comment while it stands resolved (wave 7,
     * CMP-6); null for an open thread and for a reply.
     */
    resolved_at: z.string().nullable().optional(),
    /** Who resolved its thread; null while it is open and for a reply. */
    resolved_by_actor_id: z.string().nullable().optional(),
  })
  .meta({ id: "CommentRow" });

/** One body a Comment has had: its first, or one its author changed it to. */
export const CommentVersionRow = z
  .object({
    id: z.string(),
    comment_id: z.string(),
    /** Markdown. */
    body: z.string(),
    created_at: z.string(),
  })
  .meta({ id: "CommentVersionRow" });

/** What a comment with no text is told, by its schema and by the service once its markdown renders none. */
export const EMPTY_COMMENT = "Write a comment first.";
const commentBody = written(COMMENT_MAX, "comment").min(1, EMPTY_COMMENT);
/** A comment is on a case or on a record, never both. */
const oneSubject = [
  (v: { case_id?: string | undefined; record_id?: string | undefined }) =>
    (v.case_id === undefined) !== (v.record_id === undefined),
  "Name a case or a record.",
] as const;

export const createComment = contract({
  name: "create-comment",
  group: "collaboration",
  kind: "write",
  tier: 2,
  sensitive: ["text"],
  method: "POST",
  path: "/comments",
  input: oneFieldSet(
    z
      .strictObject({
        id: clientId,
        case_id: rowId.optional(),
        record_id: rowId.optional(),
        parent_comment_id: rowId.optional(),
        body: commentBody,
      })
      .refine(...oneSubject),
    ["case_id"],
    ["record_id"],
  ),
  output: CommentRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Post the comment.",
  errors: ["project-archived"],
  description:
    "Posts a comment in markdown on a case or a record, optionally as a reply. A client may name the new comment's id.",
});

export const listComments = contract({
  name: "list-comments",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/comments",
  input: oneFieldSet(
    z
      .strictObject({
        case_id: rowId.optional(),
        record_id: rowId.optional(),
        replies: queryBoolean,
        as_of: optionalInstant,
        ...pageInput,
      })
      .refine(...oneSubject),
    ["case_id"],
    ["record_id"],
  ),
  output: page(CommentRow).extend({
    /** How far the caller has read the case's comments; null for a record and before any read. */
    read_through: z.string().nullable(),
  }),
  permissions: ["project.read"],
  description:
    "The top-level comments on a case or a record, or those posted by a time, as they stood then. With replies, every comment, replies included, in thread order. Each page says how far the caller has read the case's comments.",
});

export const listCommentReplies = contract({
  name: "list-comment-replies",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/comments/{comment_id}/replies",
  input: z.strictObject({ comment_id: rowId, as_of: optionalInstant, ...pageInput }),
  output: page(CommentRow),
  permissions: ["project.read"],
  description: "The replies to a comment, or those posted by a time, as they stood then.",
});

export const updateComment = contract({
  name: "update-comment",
  group: "collaboration",
  kind: "write",
  tier: 2,
  sensitive: ["text"],
  method: "PATCH",
  path: "/comments/{comment_id}",
  input: z.strictObject({ comment_id: rowId, body: commentBody }),
  output: CommentRow,
  permissions: ["project.write"],
  confirmation: "Change your comment.",
  errors: ["project-archived"],
  description:
    "Changes the caller's own comment to a new body in markdown; every earlier body is kept, and an unchanged body changes nothing.",
});

export const listCommentVersions = contract({
  name: "list-comment-versions",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/comments/{comment_id}/versions",
  input: z.strictObject({ comment_id: rowId, as_of: optionalInstant, ...pageInput }),
  output: page(CommentVersionRow),
  permissions: ["project.read"],
  description:
    "Every body a comment has had, newest first, or those by a time. A comment deleted by then has none.",
});

export const deleteComment = contract({
  name: "delete-comment",
  group: "collaboration",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  method: "POST",
  path: "/comments/{comment_id}/delete",
  input: z.strictObject({ comment_id: rowId }),
  output: CommentRow,
  permissions: ["project.write"],
  confirmation: "Delete the comment.",
  destructive: true,
  errors: ["project-archived"],
  description:
    "Deletes the caller's own comment, or any comment for someone who manages the project; the row is kept, with who deleted it.",
});

/**
 * Resolve or reopen a comment thread (wave 7, CMP-6), as Linear's "Resolve thread" and GitHub's
 * resolved conversation: on the thread's first comment, by anyone who may write on its subject; a
 * resolved thread folds in the feed. Each resolve and reopen is kept, so the thread reads as it stood
 * at any instant. A soft write: reopening undoes it.
 */
export const resolveComment = contract({
  name: "resolve-comment",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "POST",
  path: "/comments/{comment_id}/resolve",
  input: z.strictObject({
    comment_id: rowId,
    /** True to resolve the thread, false to reopen it. */
    resolved: z.boolean(),
  }),
  output: CommentRow,
  permissions: ["project.write"],
  errors: ["project-archived"],
  description:
    "Resolves a comment thread, or reopens it, on the thread's first comment, a deleted one included. A thread already in that state changes nothing, however many ask at once. Each resolve and reopen is kept with who did it and when, and a reply on a resolved thread reopens it.",
});

/** One resolve or reopen of a thread, as the thread's history keeps it (wave 7, final review CMP-6). */
export const ThreadResolutionRow = z
  .object({
    id: z.string(),
    /** The thread's first comment. */
    comment_id: z.string(),
    /** True for a resolve, false for a reopen. */
    resolved: z.boolean(),
    actor_id: z.string(),
    created_at: z.string(),
  })
  .meta({ id: "ThreadResolutionRow" });

/**
 * Each resolve and reopen of the threads on a case or a record, in the order made, or those made
 * by a time (wave 7, final review CMP-6): what the case's History tells in its place in time, as
 * the Audit package prints them, beside the thread's own state on its first comment.
 */
export const listThreadResolutions = contract({
  name: "list-thread-resolutions",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/comment-resolutions",
  input: oneFieldSet(
    z
      .strictObject({
        case_id: rowId.optional(),
        record_id: rowId.optional(),
        as_of: optionalInstant,
        ...pageInput,
      })
      .refine(...oneSubject),
    ["case_id"],
    ["record_id"],
  ),
  output: page(ThreadResolutionRow),
  permissions: ["project.read"],
  description:
    "Each resolve and reopen of the comment threads on a case or a record, oldest first, with who did it and when, or those made by a time.",
});

/**
 * Unread comments (docs/api-surface.md, Collaboration): a person follows the cases they take part
 * in, commented on, or were mentioned or answered on, and a comment is unread to them when someone
 * else posted it after their read marker and it is not deleted.
 */
export const markCaseRead = contract({
  name: "mark-case-read",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "POST",
  path: "/projects/{project_id}/cases/{case_id}/read",
  input: z.strictObject({ project_id: rowId, case_id: rowId, read_through: instant }),
  output: z.object({
    read_through: z.string(),
    /** Where the marker stood before, null when the caller had read nothing: what an Undo puts back. */
    was_read_through: z.string().nullable(),
    /** Where the case's inbox group was read through before, null for not at all: the Undo's too. */
    was_inbox_read_through: z.string().nullable(),
  }),
  permissions: ["project.read"],
  // A read marker is the reader's own and changes no record.
  archived: "allowed",
  description:
    "Marks the case's comments read by the caller up to a time, the newest comment by someone else they were shown. The marker only moves forward and never past now. The answer says where it stood before, and where the case's inbox group was read through.",
});

/**
 * The Undo of Mark as read (wave 7, CL-3): the caller's marker goes back to where it stood, so the
 * comments after it are unread again, as Linear's Mark as unread. It never moves forward.
 */
export const markCaseUnread = contract({
  name: "mark-case-unread",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "POST",
  path: "/projects/{project_id}/cases/{case_id}/unread",
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    /** Where the marker goes back to, as `mark-case-read` answered it; null for nothing read. */
    read_through: instant.nullable(),
    /**
     * Where the case's inbox group goes back to, as `mark-case-read` answered it; null for unread.
     * Left out, the inbox is left as it is.
     */
    inbox_read_through: instant.nullable().optional(),
  }),
  output: z.object({ read_through: z.string().nullable() }),
  permissions: ["project.read"],
  archived: "allowed",
  description:
    "Marks the case's comments unread by the caller after a time, as `mark-case-read` answered where the marker stood before it, or all of them when the time is null. The marker only moves back. Given where the case's inbox group was read through, it goes back there too.",
});

/** A followed case with comments the caller has not read. */
export const UnreadCaseRow = z
  .object({
    case_id: z.string(),
    project_id: z.string(),
    number: z.int(),
    title: z.string(),
    process_name: z.string(),
    /** How many comments the caller has not read. */
    unread: z.int(),
    /** When the newest of them was posted, and by whom. */
    last_comment_at: z.string(),
    last_author_actor_id: z.string(),
  })
  .meta({ id: "UnreadCaseRow" });
export type UnreadCaseRow = z.infer<typeof UnreadCaseRow>;

export const listUnreadCases = contract({
  name: "list-unread-cases",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/unread-cases",
  input: z.strictObject({
    /** Only the cases with no open assignment waiting on the caller, which My work already shows. */
    unassigned: queryBoolean,
    ...pageInput,
    limit: limitUpTo(25),
  }),
  output: countedPage(UnreadCaseRow),
  permissions: [],
  description:
    "The cases the caller follows that have comments they have not read, in every project they can see, the newest comment first, 25 at most to a page, the first page saying how many there are. A person follows the cases they started, were asked on, decided, commented on, or were mentioned or answered on. Unassigned leaves out the cases with an open assignment waiting on the caller, as list-assignments with mine counts them.",
});

/**
 * How the caller hears of notices (docs/api-surface.md, Notices): a mode for each kind they may
 * hold for the daily summary or turn off, as Linear and GitHub let a person choose for mentions and
 * replies; the kinds always sent at once, since each asks for work or carries an emailed link to
 * act on (principle 5); and the time zone the summary comes by, at `summary_hour` there each day.
 */
const mode = z.enum(notificationModes);
/** Why the kinds always sent at once have no setting (principle 5). */
const ALWAYS_AT_ONCE_REASON =
  "Assignments, returns, overdue reminders, new links, invitations, and failures are always sent at once, so you can act on them from email.";
export const NotificationPreferences = z
  .object({
    /**
     * How each kind they may change comes, by kind: `mentioned`, `replied`, `decided`, `commented`,
     * `checks_ceiling_raised`, and `view_matched` (a case newly matching a view they subscribe to).
     */
    modes: z.record(z.enum(heldNoticeKinds), mode),
    always_at_once: z.array(z.enum(atOnceNoticeKinds)),
    /** The IANA time zone the caller's browser reported, or they chose; null until then, read as UTC. */
    time_zone: z.string().nullable(),
    /** Whether they chose it, so every time shown follows it, rather than their device (wave 7). */
    time_zone_chosen: z.boolean(),
    /** The hour of the caller's day the daily summary comes at. */
    summary_hour: z.int(),
  })
  .meta({ id: "NotificationPreferences" });
export type NotificationPreferences = z.infer<typeof NotificationPreferences>;

export const getNotificationPreferences = contract({
  name: "get-notification-preferences",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/notification-preferences",
  input: z.strictObject({}),
  output: NotificationPreferences,
  permissions: [],
  description:
    "How the caller hears of each kind of notice they may change: at once, in the daily summary, or not at all; the kinds always sent at once; and the time zone the daily summary comes by.",
});

export const updateNotificationPreferences = contract({
  name: "update-notification-preferences",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "PATCH",
  path: "/notification-preferences",
  input: z.strictObject({
    /**
     * The kinds to change, each with how it comes; a kind not named stays as it is. A kind always
     * sent at once is refused by name, with why, rather than dropped unread.
     */
    modes: z
      .partialRecord(z.enum(heldNoticeKinds), mode, {
        // zod 4 reports a key outside the enum as `unrecognized_keys` on the record itself, a code
        // its types for a record's issues leave out.
        error: (issue) =>
          (issue.code as string) === "unrecognized_keys" ? ALWAYS_AT_ONCE_REASON : undefined,
      })
      // Its keys are the six kinds, so it holds at most six; a key outside them is refused unread,
      // as a strict object's is. Said in zod's JSON Schema, which the bounded-inputs test reads; the
      // API's document closes the record instead.
      .meta({ maxProperties: heldNoticeKinds.length })
      .optional(),
    time_zone: timeZone.optional(),
    /** Sent with `time_zone` when the person chose it; omitted, it is the device's (wave 7). */
    time_zone_chosen: z.boolean().optional(),
  }),
  output: NotificationPreferences,
  permissions: [],
  // How a person hears of notices is their own and changes no record.
  archived: "allowed",
  description:
    "Sets how the caller hears of the kinds named, and the time zone their daily summary comes by; a kind or the time zone not named stays as it is. The kinds always sent at once cannot be changed. A change to the time zone the caller chose, or to whether they chose it, reaches their other open pages at once.",
});

/**
 * Views (docs/api-surface.md, Collaboration): a saved `list-cases` query in a Project, private to
 * its owner or shared with the Project. Anyone who can read the Project keeps private Views;
 * sharing one, or changing a shared one, takes write access for its owner, and whoever manages the
 * Project's definitions may change or delete any shared View.
 */
export const listViews = contract({
  name: "list-views",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/views",
  input: z.strictObject({
    project_id: rowId,
    target: z.enum(viewTargets).default("cases"),
    /** A Records View's Object; with `records`, only its Views. */
    object_id: rowId.optional(),
    ...pageInput,
  }),
  output: page(ViewRow),
  permissions: ["project.read"],
  description:
    "The views of a project the caller can use, of cases or of an object's records: their own and those shared with it.",
});

export const getView = contract({
  name: "get-view",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/views/{view_id}",
  input: z.strictObject({ project_id: rowId, view_id: rowId }),
  output: ViewRow,
  permissions: ["project.read"],
  description: "One view.",
});

/**
 * Whom a View reaches beyond its owner (wave 7, records-lists part 3, review B1): what making it
 * private or deleting it takes from other people, which the confirmation names before either.
 */
export const ViewReach = z
  .object({
    /** The other people who keep it among their favorites or subscribe to it, each once. */
    people: z.int(),
    /** The pages it is pinned on as a tab: a Process's or a Record's. */
    pages: z.int(),
  })
  .meta({ id: "ViewReach" });
export type ViewReach = z.infer<typeof ViewReach>;

export const getViewReach = contract({
  name: "get-view-reach",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/views/{view_id}/reach",
  input: z.strictObject({ project_id: rowId, view_id: rowId }),
  output: ViewReach,
  permissions: ["project.read"],
  description:
    "How many other people keep a view among their favorites or subscribe to it, and how many pages it is pinned on: what making it private or deleting it takes from them. Only for whoever may change the view.",
});

export const createView = contract({
  name: "create-view",
  group: "collaboration",
  kind: "write",
  dryRun: true,
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/views",
  input: z.strictObject({
    project_id: rowId,
    id: clientId,
    name: named(),
    /** Cases (the default), or the Records of `object_id`. */
    target: z.enum(viewTargets).default("cases"),
    process_id: rowId.optional(),
    /** A Records View's Object, which `target` `records` needs. */
    object_id: rowId.optional(),
    definition: CaseViewDefinition,
    is_shared: z.boolean().default(false),
  }),
  output: ViewRow,
  status: 201,
  permissions: ["project.read"],
  // A view is a preference and changes no record.
  archived: "allowed",
  confirmation: "Save the view {name}.",
  description:
    "Saves a view of the project's cases, or of an object's records: its filter, order, grouping, and columns, private or shared with the project. Sharing needs write access. A filter that names a stage, step, or milestone needs the view's process.",
});

export const updateView = contract({
  name: "update-view",
  group: "collaboration",
  kind: "write",
  dryRun: true,
  tier: 2,
  idempotent: true,
  method: "PATCH",
  path: "/projects/{project_id}/views/{view_id}",
  input: z.strictObject({
    project_id: rowId,
    view_id: rowId,
    name: named().optional(),
    process_id: rowId.nullable().optional(),
    definition: CaseViewDefinition.optional(),
    is_shared: z.boolean().optional(),
    /** The `updated_at` the caller last read; a view changed since is refused with a conflict. */
    expected_updated_at: instant.optional(),
  }),
  output: ViewRow,
  permissions: ["project.read"],
  // A view is a preference and changes no record.
  archived: "allowed",
  confirmation: "Change the view.",
  description:
    "Changes a view: the caller's own, sharing it only with write access, or a shared one when the caller manages the project's definitions. With the time the caller last read it, a view changed since is refused rather than overwritten.",
});

export const deleteView = contract({
  name: "delete-view",
  group: "collaboration",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  method: "DELETE",
  path: "/projects/{project_id}/views/{view_id}",
  input: z.strictObject({ project_id: rowId, view_id: rowId }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ["project.read"],
  // A view is a preference and changes no record.
  archived: "allowed",
  confirmation: "Delete the view.",
  destructive: true,
  description:
    "Deletes a view: the caller's own, a shared one only with write access, or any shared one when the caller manages the project's definitions.",
});

/** A reader's own display of one list (docs/api-surface.md, Collaboration). */
export const ViewPreferenceRow = z
  .object({
    /**
     * `view:<id>` for a saved View, a built-in list's key, such as `builtin:active`, or
     * `records:<object id>` for all of an Object's Records (wave 7).
     */
    view_key: z.string(),
    display: CaseDisplay,
    /**
     * The reader's last filter of the list, which its plain address brings back, as Linear
     * remembers a view's last filter; null while they use the View's own.
     */
    filter: QueryFilter.nullable(),
    /** The reader's own Insights reading of the list; slice V2's, null until set. */
    insight: InsightSetting.nullable(),
    updated_at: z.string(),
  })
  .meta({ id: "ViewPreferenceRow" });

/** A list's key: a saved View's, or a built-in list's. */
const viewKey = z.union([
  // The built-in lists are a closed list, stated in the pattern so the API document names them.
  z
    .string()
    .regex(
      new RegExp(`^(view:${LOWER_UUID}|builtin:(${builtinViewIds.join("|")}))$`),
      `Name a view as view:<id> or builtin:<name>, the name one of ${builtinViewIds.join(", ")}.`,
    ),
  // All of an Object's Records (wave 7), since the API version that added the records list's display.
  z
    .string()
    .regex(
      new RegExp(`^records:${LOWER_UUID}$`),
      "Name an object's records as records:<object id>.",
    ),
]);

export const listViewPreferences = contract({
  name: "list-view-preferences",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/view-preferences",
  input: z.strictObject({ project_id: rowId }),
  output: z.object({ items: z.array(ViewPreferenceRow) }),
  permissions: ["project.read"],
  description:
    "The caller's own display of each list of a project they changed: order, grouping, and columns over the view's default. Nobody else reads them.",
});

export const setViewPreference = contract({
  name: "set-view-preference",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "PATCH",
  path: "/projects/{project_id}/view-preferences",
  input: z.strictObject({
    project_id: rowId,
    view_key: viewKey,
    /** Replaces the caller's display of the list; left as it is when absent. */
    display: CaseDisplay.optional(),
    /**
     * The caller's last filter of the list, checked as the list's own filter would be; null goes
     * back to the View's filter. Left as it is when absent.
     */
    filter: QueryFilter.nullable().optional(),
    /** The caller's own Insights reading of the list; null goes back to the View's. Left as it is when absent. */
    insight: InsightSetting.nullable().optional(),
  }),
  output: ViewPreferenceRow,
  permissions: ["project.read"],
  // A reader's display is their own and changes no record.
  archived: "allowed",
  description:
    "Sets how the caller shows one list, for them alone: the display named replaces theirs, and the filter named is the one the list's plain address brings back, over the view's default for everyone, which it never changes. Their other open pages follow.",
});

export const resetViewPreference = contract({
  name: "reset-view-preference",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "DELETE",
  path: "/projects/{project_id}/view-preferences",
  input: z.strictObject({ project_id: rowId, view_key: viewKey }),
  output: z.object({ view_key: z.string(), reset: z.literal(true) }),
  permissions: ["project.read"],
  archived: "allowed",
  description:
    "Puts the caller's display of one list back to the view's default; a filter they last used stays until they clear it.",
});

/** A shared View pinned as a tab on a Process's or a Record's page (docs/api-surface.md, Collaboration). */
export const ViewTabRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    view_id: z.string(),
    source: z.enum(viewTabSources),
    process_id: z.string().nullable(),
    record_id: z.string().nullable(),
    position: z.int(),
    created_at: z.string(),
    updated_at: z.string(),
    created_by_actor_id: z.string(),
  })
  .meta({ id: "ViewTabRow" });

/** A page a View is pinned on: a Process's or a Record's, exactly one. */
const pageFields = { process_id: rowId.optional(), record_id: rowId.optional() };
const onePage = [
  (v: { process_id?: string | undefined; record_id?: string | undefined }) =>
    (v.process_id === undefined) !== (v.record_id === undefined),
  "Name a process or a record, not both.",
] as const;

export const listViewTabs = contract({
  name: "list-view-tabs",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/view-tabs",
  input: oneFieldSet(
    z.strictObject({ project_id: rowId, ...pageFields }).refine(...onePage),
    ["process_id"],
    ["record_id"],
  ),
  output: z.object({ items: z.array(ViewTabRow) }),
  permissions: ["project.read"],
  description:
    "The views pinned as tabs on a process's page or a record's page, in their order, each a shared view the caller can read.",
});

export const pinView = contract({
  name: "pin-view",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/view-tabs",
  input: oneFieldSet(
    z.strictObject({ project_id: rowId, view_id: rowId, ...pageFields }).refine(...onePage),
    ["process_id"],
    ["record_id"],
  ),
  output: ViewTabRow,
  status: 201,
  permissions: ["project.read"],
  archived: "allowed",
  confirmation: "Pin the view as a tab.",
  description:
    "Pins a shared view of cases as the last tab of a process's page or a record's page, for everyone who reads it. Needs what sharing a view needs. A view pinned there already is answered as it is.",
});

export const moveViewTab = contract({
  name: "move-view-tab",
  group: "collaboration",
  kind: "write",
  tier: 2,
  idempotent: true,
  method: "PATCH",
  path: "/projects/{project_id}/view-tabs/{view_tab_id}",
  input: z.strictObject({
    project_id: rowId,
    view_tab_id: rowId,
    /** Its place among the page's tabs, from 0; the others keep their order around it. */
    position: z.int().min(0).max(99),
  }),
  output: z.object({ items: z.array(ViewTabRow) }),
  permissions: ["project.read"],
  archived: "allowed",
  confirmation: "Move the tab.",
  description:
    "Moves a pinned view's tab to a place among its page's tabs, and answers the page's tabs in order.",
});

export const unpinView = contract({
  name: "unpin-view",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "DELETE",
  path: "/projects/{project_id}/view-tabs/{view_tab_id}",
  input: z.strictObject({ project_id: rowId, view_tab_id: rowId }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ["project.read"],
  archived: "allowed",
  confirmation: "Remove the tab.",
  description: "Removes a view's tab from its page; the view stays.",
});

/** A View a reader keeps in their sidebar's Favorites (docs/api-surface.md, Collaboration). */
export const ViewFavoriteRow = z
  .object({
    view_id: z.string(),
    project_id: z.string(),
    /** The Project's slug and name, for the sidebar's link and label. */
    project_slug: z.string(),
    project_name: z.string(),
    name: z.string(),
    target: z.enum(viewTargets),
    object_id: z.string().nullable(),
    /** A View of Records' Object's slug, for its page's link; null for a View of Cases. */
    object_slug: z.string().nullable(),
    position: z.int(),
    /** The folder the reader filed it in, as Linear's favorite folders; null at the top. */
    folder: z.string().nullable(),
  })
  .meta({ id: "ViewFavoriteRow" });

/** A favorite folder's name: what the sidebar heads its favorites with. */
const folderName = z
  .string()
  .trim()
  .min(1, "Name the folder.")
  .max(60, "Use 60 characters or fewer.");

export const fileFavoriteView = contract({
  name: "file-favorite-view",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "PATCH",
  path: "/projects/{project_id}/view-favorites/{view_id}",
  input: z.strictObject({ project_id: rowId, view_id: rowId, folder: folderName.nullable() }),
  output: ViewFavoriteRow,
  permissions: ["project.read"],
  archived: "allowed",
  description:
    "Files one of the caller's favorite views in a folder, by its name, or out of any with null, as Linear's favorite folders; a folder is the name its favorites share.",
});

export const renameFavoriteFolder = contract({
  name: "rename-favorite-folder",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "POST",
  path: "/view-favorite-folders/rename",
  input: z.strictObject({ from: folderName, to: folderName }),
  output: z.object({ folder: z.string(), moved: z.int() }),
  permissions: [],
  archived: "allowed",
  description:
    "Renames one of the caller's favorite folders: every favorite filed in it moves to the new name, joining a folder of that name if there is one.",
});

export const listFavoriteViews = contract({
  name: "list-favorite-views",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/view-favorites",
  input: z.strictObject({}),
  output: z.object({ items: z.array(ViewFavoriteRow) }),
  permissions: [],
  description:
    "The caller's favorite views in every project they read, in their order, as the sidebar lists them. Nobody else reads them.",
});

export const favoriteView = contract({
  name: "favorite-view",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "POST",
  path: "/projects/{project_id}/view-favorites",
  input: z.strictObject({ project_id: rowId, view_id: rowId }),
  output: ViewFavoriteRow,
  permissions: ["project.read"],
  archived: "allowed",
  description:
    "Adds a view the caller can read to their favorites, last; one there already is answered as it is.",
});

export const unfavoriteView = contract({
  name: "unfavorite-view",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "DELETE",
  path: "/projects/{project_id}/view-favorites/{view_id}",
  input: z.strictObject({ project_id: rowId, view_id: rowId }),
  output: z.object({ view_id: z.string(), favorited: z.literal(false) }),
  permissions: ["project.read"],
  archived: "allowed",
  description: "Removes a view from the caller's favorites; the view stays.",
});

/** A reader's subscription to a View (docs/api-surface.md, Collaboration). */
export const ViewSubscriptionRow = z
  .object({
    view_id: z.string(),
    project_id: z.string(),
    /** Also told when a matching case's state changes: ended, as which, or reopened. */
    status_changes: z.boolean(),
    created_at: z.string(),
  })
  .meta({ id: "ViewSubscriptionRow" });

export const listViewSubscriptions = contract({
  name: "list-view-subscriptions",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/view-subscriptions",
  input: z.strictObject({ project_id: rowId }),
  output: z.object({ items: z.array(ViewSubscriptionRow) }),
  permissions: ["project.read"],
  description: "The views of a project the caller subscribes to.",
});

export const subscribeView = contract({
  name: "subscribe-view",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "POST",
  path: "/projects/{project_id}/view-subscriptions",
  input: z.strictObject({
    project_id: rowId,
    view_id: rowId,
    /** Also tell the caller when a matching case's state changes, as Linear's "issue status changed". */
    status_changes: z.boolean().default(false),
  }),
  output: ViewSubscriptionRow,
  permissions: ["project.read"],
  archived: "allowed",
  description:
    "Subscribes the caller to a view of cases they can read, as Linear's view notifications: from then on, each case that newly matches the view's filter, judged at the instant of the change that made it match, reaches their inbox while they can read it; with status_changes, so does each change of a matching case's state, ended as which or reopened. Subscribing again sets status_changes. A view whose filter names a field known only now cannot be subscribed to.",
});

export const unsubscribeView = contract({
  name: "unsubscribe-view",
  group: "collaboration",
  kind: "write",
  tier: 1,
  idempotent: true,
  method: "DELETE",
  path: "/projects/{project_id}/view-subscriptions/{view_id}",
  input: z.strictObject({ project_id: rowId, view_id: rowId }),
  output: z.object({ view_id: z.string(), subscribed: z.literal(false) }),
  permissions: ["project.read"],
  archived: "allowed",
  description: "Ends the caller's subscription to a view.",
});

export const collaborationContracts = [
  createComment,
  listComments,
  listCommentReplies,
  updateComment,
  listCommentVersions,
  deleteComment,
  resolveComment,
  listThreadResolutions,
  markCaseRead,
  markCaseUnread,
  listUnreadCases,
  getNotificationPreferences,
  updateNotificationPreferences,
  listViews,
  getView,
  getViewReach,
  createView,
  updateView,
  deleteView,
  listViewPreferences,
  setViewPreference,
  resetViewPreference,
  listViewTabs,
  pinView,
  moveViewTab,
  unpinView,
  listFavoriteViews,
  favoriteView,
  unfavoriteView,
  fileFavoriteView,
  renameFavoriteFolder,
  listViewSubscriptions,
  subscribeView,
  unsubscribeView,
];
