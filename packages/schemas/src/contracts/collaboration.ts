import { z } from "zod";
import { COMMENT_MAX } from "../comment-text.ts";
import { asOf, clientId, instant, queryBoolean, rowId } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { CaseViewDefinition, ViewRow, viewTargets } from "../views.ts";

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

const commentBody = z
  .string()
  .trim()
  .min(1, "Write a comment first.")
  .max(COMMENT_MAX, "A comment can be up to 10,000 characters.");

export const createComment = contract({
  name: "create-comment",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/comments",
  input: z
    .object({
      id: clientId,
      case_id: rowId.optional(),
      record_id: rowId.optional(),
      parent_comment_id: rowId.optional(),
      body: commentBody,
    })
    .refine(
      (v) => (v.case_id === undefined) !== (v.record_id === undefined),
      "Name a case or a record, not both.",
    ),
  output: CommentRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Post the comment.",
  errors: ["project-archived"],
  phase: 1,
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
  input: z.object({
    case_id: rowId.optional(),
    record_id: rowId.optional(),
    replies: queryBoolean,
    as_of: asOf,
    ...pageInput,
  }),
  output: page(CommentRow),
  permissions: ["project.read"],
  phase: 1,
  description:
    "The top-level comments on a case or a record, or those posted by a time, as they stood then. With replies, every comment, replies included, in thread order.",
});

export const listCommentReplies = contract({
  name: "list-comment-replies",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/comments/{comment_id}/replies",
  input: z.object({ comment_id: rowId, as_of: asOf, ...pageInput }),
  output: page(CommentRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The replies to a comment, or those posted by a time, as they stood then.",
});

export const updateComment = contract({
  name: "update-comment",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "PATCH",
  path: "/comments/{comment_id}",
  input: z.object({ comment_id: rowId, body: commentBody }),
  output: CommentRow,
  permissions: ["project.write"],
  confirmation: "Change your comment.",
  errors: ["project-archived"],
  phase: 1,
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
  input: z.object({ comment_id: rowId, as_of: asOf, ...pageInput }),
  output: page(CommentVersionRow),
  permissions: ["project.read"],
  phase: 1,
  description:
    "Every body a comment has had, newest first, or those by a time. A comment deleted by then has none.",
});

export const deleteComment = contract({
  name: "delete-comment",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/comments/{comment_id}/delete",
  input: z.object({ comment_id: rowId }),
  output: CommentRow,
  permissions: ["project.write"],
  confirmation: "Delete the comment.",
  destructive: true,
  errors: ["project-archived"],
  phase: 1,
  description:
    "Deletes the caller's own comment, or any comment for someone who manages the project; the row is kept, with who deleted it.",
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
  input: z.object({
    project_id: rowId,
    target: z.enum(viewTargets).default("cases"),
    ...pageInput,
  }),
  output: page(ViewRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The views of a project the caller can use: their own and those shared with it.",
});

export const getView = contract({
  name: "get-view",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/views/{view_id}",
  input: z.object({ project_id: rowId, view_id: rowId }),
  output: ViewRow,
  permissions: ["project.read"],
  phase: 1,
  description: "One view.",
});

export const createView = contract({
  name: "create-view",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/views",
  input: z.object({
    project_id: rowId,
    id: clientId,
    name: z.string().trim().min(1),
    process_id: rowId.optional(),
    definition: CaseViewDefinition,
    is_shared: z.boolean().default(false),
  }),
  output: ViewRow,
  status: 201,
  permissions: ["project.read"],
  confirmation: "Save the view {name}.",
  phase: 1,
  description:
    "Saves a view of the project's cases: filters, sort, grouping, and columns, private or shared with the project. Sharing needs write access. Filters that name a stage, requirement, or milestone need the view's process.",
});

export const updateView = contract({
  name: "update-view",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "PATCH",
  path: "/projects/{project_id}/views/{view_id}",
  input: z.object({
    project_id: rowId,
    view_id: rowId,
    name: z.string().trim().min(1).optional(),
    process_id: rowId.nullable().optional(),
    definition: CaseViewDefinition.optional(),
    is_shared: z.boolean().optional(),
    /** The `updated_at` the caller last read; a view changed since is refused with a conflict. */
    expected_updated_at: instant.optional(),
  }),
  output: ViewRow,
  permissions: ["project.read"],
  confirmation: "Change the view.",
  phase: 1,
  description:
    "Changes a view: the caller's own, sharing it only with write access, or a shared one when the caller manages the project's definitions. With the time the caller last read it, a view changed since is refused rather than overwritten.",
});

export const deleteView = contract({
  name: "delete-view",
  group: "collaboration",
  kind: "write",
  tier: 2,
  method: "DELETE",
  path: "/projects/{project_id}/views/{view_id}",
  input: z.object({ project_id: rowId, view_id: rowId }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ["project.read"],
  confirmation: "Delete the view.",
  destructive: true,
  phase: 1,
  description:
    "Deletes a view: the caller's own, a shared one only with write access, or any shared one when the caller manages the project's definitions.",
});

export const collaborationContracts = [
  createComment,
  listComments,
  listCommentReplies,
  updateComment,
  listCommentVersions,
  deleteComment,
  listViews,
  getView,
  createView,
  updateView,
  deleteView,
];
