import type { OperationName } from "@ofrecord/schemas/operations";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { notFound, useRouteContext } from "@tanstack/react-router";
import { apiFetch, type Input, type Output } from "./api";
import { defineCollection } from "./collections";
import { readInstant } from "./format";
import { keys } from "./keys";
import { scopeOf } from "./store";

export type Project = Output<"list-projects">["items"][number];
export const projectList = defineCollection("projects", "list-projects").listOptions({
  include_archived: true,
  limit: 200,
});
/**
 * The project a page is in, as the list now reads it: the route found it at navigation, and a
 * rename or an archive since shows once the list is read again.
 */
export function useProject(): Project {
  const { project } = useRouteContext({ from: "/_app/projects/$projectSlug" });
  return useSuspenseQuery({
    ...projectList,
    select: (page) => page.items.find((p) => p.id === project.id) ?? project,
  }).data;
}
/** A version page's loader: a number no version of the definition has is not found. */
export function versionOr404(versions: { version_number: number }[], number: string) {
  if (!versions.some((v) => String(v.version_number) === number)) throw notFound();
}
/** The Organization's members, Roles, and grants in force, each read whole for the settings. */
export const memberList = defineCollection("members", "list-members").listOptions({ limit: 200 });
export type Member = Output<"list-members">["items"][number];
export const roleList = defineCollection("roles", "list-roles").listOptions({ limit: 200 });
export const grantList = defineCollection("role-grants", "list-role-grants").listOptions({
  limit: 200,
});
/** The delegations the reader made, holds, or manages, read whole for the settings (2). */
export const delegationList = defineCollection("delegations", "list-delegations").listOptions({
  limit: 200,
});
/** The cases of a Project, replicated: the store keeps each row shown current (The client store). */
export const cases = defineCollection("cases", "list-cases", { model: "case" });
/** A Project's Views, read whole and replicated, so a View made elsewhere joins the list. */
export const views = defineCollection("views", "list-views", {
  model: "view",
  scope: ({ project_id }) => `project:${project_id}`,
});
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
export type PolicyRow = Output<"list-policies">["items"][number];
export const policyOptions = (id: string, day: string) =>
  readUnder("policies", "get-policy", { policy_id: id, as_of: day });
export type PolicyVersion = Output<"get-policy">["versions"][number];
export const formList = (projectId: string) =>
  defineCollection("forms", "list-forms").listOptions({ project_id: projectId, limit: 200 });
export type FormRow = Output<"list-forms">["items"][number];
/**
 * The policy or form a slug names in a project: the project's own when it has one, as a citation
 * resolves the slug (docs/data-model.md), else the organization's.
 */
export const bySlugProjectFirst = <R extends { slug: string; project_id: string | null }>(
  rows: R[],
  slug: string,
): R | undefined =>
  rows.find((r) => r.slug === slug && r.project_id) ?? rows.find((r) => r.slug === slug);
/** A form's versions, oldest first, read whole under the forms so a save reaches them. */
export const formVersionList = (formId: string) =>
  defineCollection("forms", "list-form-versions").listOptions({ form_id: formId, limit: 200 });
export type FormVersion = Output<"list-form-versions">["items"][number];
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
export const records = defineCollection("records", "list-records");
export type RecordRow = Output<"list-records">["items"][number];
/** A record's name, its title or else `unnamed`, and the facts after it, its title's left out. */
export const recordName = (record: RecordRow, unnamed: string) => ({
  name: record.title ?? unnamed,
  rest: record.facts.filter((f) => f.slug !== record.title_slug),
});
/** One read of `operation`, keyed under `table` by its input, so what invalidates the table reaches it. */
const readUnder = <N extends OperationName>(
  table: string,
  operation: N,
  params: Input<N>,
  paging: "all" | "pages" = "all",
) =>
  queryOptions({
    queryKey: keys.list(table, params, paging),
    queryFn: ({ signal }) => apiFetch(operation, params, { signal }),
  });
/**
 * As of an instant, the record as it was then; an instant the API would refuse, a day the calendar
 * lacks among them, is now. The key is always named, since the router lays it over the raw search.
 */
export const asOfSearch = ({ as_of }: Record<string, unknown>): { as_of?: string | undefined } => ({
  as_of: readInstant(as_of),
});

/** One record, now or as of an instant, under the records so a change reaches it. */
export const recordOptions = (id: string, asOf?: string) =>
  readUnder("records", "get-records-by-ids", { ids: [id], ...(asOf ? { as_of: asOf } : {}) });
/** A record's cases in every project the reader can read, page by page. */
export const recordCases = defineCollection("record-cases", "list-record-cases");
/** Every value a record and its cases held, with when each held, page by page. */
export const recordHistory = defineCollection("record-history", "get-record-history");
const assignments = defineCollection("assignments", "list-assignments", { model: "assignment" });
/** What comments are on: a case, under whose key its comments sit, or a record. */
export type CommentSubject = { case_id: string } | { record_id: string };
/** A subject's comments, replies included, in thread order, every page (200 each), now or as of an instant. */
export const commentList = (subject: CommentSubject, asOf?: string) =>
  (asOf ? pastComments : comments).listOptions({
    ...subject,
    ...(asOf ? { as_of: asOf } : {}),
    replies: true,
    limit: 200,
  });
/** The comments now, replicated, so one posted elsewhere joins its subject's list. */
const comments = defineCollection("comments", "list-comments", {
  model: "comment",
  scope: (params) => scopeOf("comment", params),
});
/** The comments as they stood at an instant, which no change reaches. */
const pastComments = defineCollection("comments", "list-comments");
/**
 * A comment as read, as posted and not yet confirmed (`pending`), or with a new body not yet saved
 * (`saving`).
 */
export type Comment = Output<"list-comments">["items"][number] & { pending?: true; saving?: true };
/** Every body a comment has had, newest first, in one read, by its subject so an edit reaches it. */
export const commentVersions = (subject: CommentSubject, commentId: string) => {
  const params = { comment_id: commentId, limit: 200 } as const;
  return queryOptions({
    queryKey: keys.list("comment-versions", { ...subject, ...params }, "all"),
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
export const packageList = (projectId: string, caseId: string) =>
  readUnder(
    "audit-packages",
    "list-audit-packages",
    { project_id: projectId, case_id: caseId, limit: 200, direction: "desc" },
    "pages",
  );

/** One audit package of several cases, which no case lists, read where it was asked for. */
export const auditPackage = (projectId: string, id: string) =>
  queryOptions({
    queryKey: keys.lists("audit-package", { audit_package_id: id }),
    queryFn: ({ signal }) =>
      apiFetch("get-audit-package", { project_id: projectId, audit_package_id: id }, { signal }),
  });

/** Each Check's figures on a process's cases, read at now, under the processes (A). */
export const checkAccuracy = (projectId: string, processId: string) =>
  queryOptions({
    queryKey: keys.process(projectId, processId, "get-check-accuracy"),
    queryFn: ({ signal }) =>
      apiFetch("get-check-accuracy", { project_id: projectId, process_id: processId }, { signal }),
  });
/** A process's health, read at now, under the processes (A). */
export const processHealth = (projectId: string, processId: string) =>
  queryOptions({
    queryKey: keys.process(projectId, processId, "get-process-health"),
    queryFn: ({ signal }) =>
      apiFetch("get-process-health", { project_id: projectId, process_id: processId }, { signal }),
  });

/** The Organization's settings: the check ceiling as set, with what unset means and what is in force. */
export const organizationSettingsOptions = queryOptions({
  queryKey: keys.organizationSettings(),
  queryFn: ({ signal }) => apiFetch("get-organization-settings", {}, { signal }),
});

/** The templates a Project can enable, each with the process it installed there, in one read. */
export const templateList = (projectId: string) =>
  readUnder("templates", "list-templates", { project_id: projectId });

/** What waits on the reader across every Project: overdue first, then by deadline, then oldest. */
export const inbox = assignments.infiniteListOptions({ mine: true, sort: "due" });
/** The reader's snoozed assignments, My work's Snoozed view, by deadline as the inbox is. */
export const snoozedList = assignments.infiniteListOptions({
  mine: true,
  snoozed: "only",
  sort: "due",
});

/**
 * The cases the reader follows with comments they have not read and nothing waiting on them, the
 * newest comment first; My work shows the others' on their assignments.
 */
export const unreadCases = defineCollection(
  "unread-cases",
  "list-unread-cases",
).infiniteListOptions({ unassigned: true });

/** How many wait on the reader, from the smallest page of the same list, for the sidebar. */
export const waitingCount = queryOptions({
  queryKey: keys.waitingCount(),
  queryFn: async ({ signal }) =>
    (await apiFetch("list-assignments", { mine: true, limit: 1 }, { signal })).total,
});

/** How many of the reader's assignments are snoozed, from the smallest page of the same list. */
export const snoozedCount = queryOptions({
  queryKey: keys.snoozedCount(),
  queryFn: async ({ signal }) =>
    (await apiFetch("list-assignments", { mine: true, snoozed: "only", limit: 1 }, { signal }))
      .total,
});

/** The Organization's Actor directory, read whole; reads name Actors by bare id (DECISIONS.md). */
export const actorDirectory = defineCollection("actors", "list-actors").listOptions({ limit: 200 });

const namesById = (page: Output<"list-actors">) =>
  new Map(page.items.map((actor) => [actor.id, actor.display_name]));

/** The directory's names by Actor id. */
export function useActorNames(): (id: string) => string | null {
  const { data } = useSuspenseQuery({ ...actorDirectory, select: namesById });
  return (id) => data.get(id) ?? null;
}
