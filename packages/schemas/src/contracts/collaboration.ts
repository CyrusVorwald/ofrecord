import { z } from "zod";
import { asOf, clientId, instant, rowId } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { CaseViewDefinition, ViewRow, viewTargets } from "../views.ts";

/**
 * Comments (docs/api-surface.md, Collaboration): threaded remarks on a Case or Record; the author
 * may delete their own. A deleted Comment keeps its row and loses its body in every read, so the
 * API and the Audit package show it the same way.
 */
export const CommentRow = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    case_id: z.string().nullable(),
    record_id: z.string().nullable(),
    parent_comment_id: z.string().nullable(),
    /** Null once its author deleted it. */
    body: z.string().nullable(),
    author_actor_id: z.string(),
    channel: z.string(),
    deleted_at: z.string().nullable(),
    created_at: z.string(),
  })
  .meta({ id: "CommentRow" });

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
      body: z.string().min(1),
    })
    .refine(
      (v) => (v.case_id === undefined) !== (v.record_id === undefined),
      "Name a case or a record, not both.",
    ),
  output: CommentRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Post the comment.",
  phase: 1,
  description:
    "Posts a comment on a case or a record, optionally as a reply. A client may name the new comment's id.",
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
    as_of: asOf,
    ...pageInput,
  }),
  output: page(CommentRow),
  permissions: ["project.read"],
  phase: 1,
  description:
    "The top-level comments on a case or a record, or those posted by a time, as they stood then.",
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
  confirmation: "Delete your comment.",
  destructive: true,
  phase: 1,
  description: "Deletes the caller's own comment; the row is kept.",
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
  deleteComment,
  listViews,
  getView,
  createView,
  updateView,
  deleteView,
];
