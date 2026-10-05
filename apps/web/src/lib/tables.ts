import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { apiFetch, type Output } from "./api";
import { defineCollection } from "./collections";
import { keys } from "./keys";

export const projects = defineCollection("projects", "list-projects");
export type Project = Output<"list-projects">["items"][number];
export const projectList = projects.listOptions({ include_archived: true, limit: 200 });
/** The Organization's members, Roles, and grants in force, each read whole for the settings. */
export const memberList = defineCollection("members", "list-members").listOptions({ limit: 200 });
export type Member = Output<"list-members">["items"][number];
export const roleList = defineCollection("roles", "list-roles").listOptions({ limit: 200 });
export const grantList = defineCollection("role-grants", "list-role-grants").listOptions({
  limit: 200,
});
export const cases = defineCollection("cases", "list-cases");
export const views = defineCollection("views", "list-views");
export const processes = defineCollection("processes", "list-processes");
export const processList = (projectId: string) =>
  processes.listOptions({ project_id: projectId, limit: 200 });
export type ProcessListItem = Output<"list-processes">["items"][number];
export type ProcessVersion = Output<"list-process-versions">["items"][number];
export const versionList = (projectId: string, processId: string) =>
  defineCollection("processes", "list-process-versions").listOptions({
    project_id: projectId,
    process_id: processId,
    limit: 200,
  });
/** What a process refers to, each read whole: the Organization's and this Project's. */
export const objectList = (projectId: string) =>
  defineCollection("objects", "list-objects").listOptions({ project_id: projectId, limit: 200 });
export const policyList = (projectId: string) =>
  defineCollection("policies", "list-policies").listOptions({ project_id: projectId, limit: 200 });
export const formList = (projectId: string) =>
  defineCollection("forms", "list-forms").listOptions({ project_id: projectId, limit: 200 });
export const documentTypeList = defineCollection(
  "document-types",
  "list-document-types",
).listOptions({ limit: 200 });
/**
 * Attributes, archived ones among them, by creation, read whole: an object's, a process's own, or,
 * as a process's applicability may name them, both.
 */
export const attributeList = (owner: { object_id?: string; process_id?: string }) =>
  defineCollection("attributes", "list-attribute-definitions").listOptions({
    ...owner,
    limit: 200,
  });
export type Attribute = Output<"list-attribute-definitions">["items"][number];
export type DataObject = Output<"list-objects">["items"][number];
const assignments = defineCollection("assignments", "list-assignments");
const actors = defineCollection("actors", "list-actors");
/** A case's comments, replies included, in thread order, every page (200 each), under the case. */
export const commentList = (caseId: string) =>
  defineCollection("comments", "list-comments").listOptions({
    case_id: caseId,
    replies: true,
    limit: 200,
  });
/**
 * A comment as read, as posted and not yet confirmed (`pending`), or with a new body not yet saved
 * (`saving`).
 */
export type Comment = Output<"list-comments">["items"][number] & { pending?: true; saving?: true };
/** Every body a comment has had, newest first, in one read, under its case so an edit reaches it. */
export const commentVersions = (caseId: string, commentId: string) => {
  const params = { comment_id: commentId, limit: 200 } as const;
  return queryOptions({
    queryKey: keys.list("comment-versions", { case_id: caseId, ...params }, "all"),
    queryFn: ({ signal }) => apiFetch("list-comment-versions", params, { signal }),
  });
};
/** Who can read a case, by name, whom a comment on it may mention; under the case. */
export const readerList = (projectId: string, caseId: string) =>
  defineCollection("case-readers", "list-case-readers").listOptions({
    project_id: projectId,
    case_id: caseId,
    limit: 200,
  });
/** A case's history, which nests under the case since its input names it. */
export const history = defineCollection("history", "get-case-history");
/** A case's latest 200 audit packages, newest first, in one read, under the case like its history. */
export const packageList = (projectId: string, caseId: string) => {
  const params = { project_id: projectId, case_id: caseId, limit: 200, direction: "desc" } as const;
  return queryOptions({
    queryKey: keys.list("audit-packages", params, "pages"),
    queryFn: ({ signal }) => apiFetch("list-audit-packages", params, { signal }),
  });
};

/** The templates a Project can enable, each with the process it installed there, in one read. */
export const templateList = (projectId: string) => {
  const params = { project_id: projectId };
  return queryOptions({
    queryKey: keys.list("templates", params, "all"),
    queryFn: ({ signal }) => apiFetch("list-templates", params, { signal }),
  });
};

/** What waits on the reader across every Project: overdue first, then by deadline, then oldest. */
export const inbox = assignments.infiniteListOptions({ mine: true, status: "open", sort: "due" });

/** The cases the reader follows with comments they have not read, the newest comment first. */
export const unreadCases = defineCollection(
  "unread-cases",
  "list-unread-cases",
).infiniteListOptions({});

/** How many wait on the reader, from the smallest page of the same list, for the sidebar. */
export const waitingCount = queryOptions({
  queryKey: keys.waitingCount(),
  queryFn: async ({ signal }) =>
    (await apiFetch("list-assignments", { mine: true, status: "open", limit: 1 }, { signal }))
      .total,
});

/** The Organization's Actor directory, read whole; reads name Actors by bare id (DECISIONS.md). */
export const actorDirectory = actors.listOptions({ limit: 200 });

const namesById = (page: Output<"list-actors">) =>
  new Map(page.items.map((actor) => [actor.id, actor.display_name]));

/** The directory's names by Actor id. */
export function useActorNames(): (id: string) => string | null {
  const { data } = useSuspenseQuery({ ...actorDirectory, select: namesById });
  return (id) => data.get(id) ?? null;
}
