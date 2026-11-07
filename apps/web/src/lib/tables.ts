import type { OperationName } from "@ofrecord/schemas/operations";
import {
  type QueryClient,
  queryOptions,
  useQuery,
  useSuspenseQueries,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { notFound, useRouteContext } from "@tanstack/react-router";
import { apiFetch, type Input, type Output } from "./api";
import { defineCollection } from "./collections";
import { readInstant } from "./format";
import { keys, readFreshness, staleTimeOf, type Table, tableFreshness } from "./keys";
import { scopeOf } from "./store";
import type { WorkParams } from "./work";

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
/**
 * The processes of every Project the reader reads, in one read (`list-organization-processes`),
 * where a list across Projects offers them; a process's change reads it again (`src/lib/events.ts`).
 */
export const organizationProcessList = defineCollection(
  "organization-processes",
  "list-organization-processes",
).listOptions({ limit: 200 });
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
/** One form as `get-form` reads it, with the open processes that use it (AU-10). */
export const formDetail = (formId: string) => readUnder("forms", "get-form", { form_id: formId });
/** A form's fields, as its current version holds them; none for a form no read has. */
export function useFormFields(projectId: string, slug: string) {
  const form = bySlugProjectFirst(useSuspenseQuery(formList(projectId)).data.items, slug);
  const [versions] = useSuspenseQueries({
    queries: [form].flatMap((f) => (f ? [formVersionList(f.id)] : [])),
  });
  return versions?.data.items.find((v) => v.id === form?.current_version_id)?.schema.fields ?? [];
}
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
/**
 * What uses each attribute of an object or a process, in every project, for who may define it
 * (wave 7, OR-10), read again on a change to an attribute, a process's version, or a form's.
 */
export const attributeUseList = (owner: { object_id: string } | { process_id: string }) =>
  readUnder("attribute-uses", "list-attribute-uses", owner);
export type AttributeUses = Output<"list-attribute-uses">["items"][number];
export type DataObject = Output<"list-objects">["items"][number];
export const records = defineCollection("records", "list-records");
export type RecordRow = Output<"list-records">["items"][number];
/**
 * What a record field offers: an object's first 50 records, as its records list reads them, or with
 * `q` those whose name holds it (`list-records` with `q`).
 */
export const recordChoices = (objectId: string, q = "") =>
  records.infiniteListOptions({ object_id: objectId, ...(q ? { q } : {}), limit: 50 });
/** A record's name, its title or else `unnamed`, and the facts after it, its title's left out. */
export const recordName = (record: RecordRow, unnamed: string) => ({
  name: record.title ?? unnamed,
  rest: record.facts.filter((f) => f.slug !== record.title_slug),
});
/** One read of `operation`, keyed under `table` by its input, so what invalidates the table reaches it. */
const readUnder = <N extends OperationName>(
  table: Table,
  operation: N,
  params: Input<N>,
  paging: "all" | "pages" = "all",
) =>
  queryOptions({
    // Every read's input is an object; TypeScript stops resolving that across so many operations.
    queryKey: keys.list(table, params as Record<string, unknown>, paging),
    queryFn: ({ signal }) => apiFetch(operation, params, { signal }),
    ...staleTimeOf(tableFreshness[table]),
  });
/**
 * The cases a search finds in every Project the reader can read, best first (`search-cases`): the
 * palette's best ten, the search page's fifty, read again by the timer its table names.
 */
export const caseSearchOptions = (q: string, limit: number) =>
  readUnder("case-search", "search-cases", { q, limit });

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
/** Records by id, now, under the records so a change reaches them; 200 ids at most. */
export const recordsByIds = (ids: string[]) => readUnder("records", "get-records-by-ids", { ids });
/** A record's cases in every project the reader can read, page by page, replicated as a case list. */
export const recordCases = defineCollection("record-cases", "list-record-cases", { model: "case" });
/** Records found by name across a Project, as the command palette finds them (wave 7). */
export const recordSearch = (params: Input<"search-records">) =>
  readUnder("record-search", "search-records", params);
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
/**
 * Each resolve and reopen of a subject's threads, oldest first, for the History (final review
 * CMP-6), read again whenever a thread's standing in the store changes (`standing`), so another's
 * resolve and the reader's own once sent both reach it; as of an instant, the acts by then.
 */
export const threadResolutionList = (subject: CommentSubject, standing: string, asOf?: string) => {
  const params = { ...subject, ...(asOf ? { as_of: asOf } : {}), limit: 200 } as const;
  return queryOptions({
    queryKey: keys.list("comment-resolutions", { ...params, standing }, "all"),
    // Every page, oldest first, so the History never loses the newest past the first 200.
    queryFn: async ({ signal }) => {
      const items: Output<"list-thread-resolutions">["items"] = [];
      let cursor: string | undefined;
      do {
        const page = await apiFetch(
          "list-thread-resolutions",
          { ...params, ...(cursor ? { cursor } : {}) },
          { signal },
        );
        items.push(...page.items);
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      return { items, next_cursor: null };
    },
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

/** Who may join by email domain (owner, 22 October), for whoever may change it. */
export const joinDomains = queryOptions({
  queryKey: keys.joinDomains(),
  staleTime: readFreshness.joinDomains.ms,
  queryFn: ({ signal }) => apiFetch("get-join-domains", {}, { signal }),
});
/**
 * How busy each project is, as the projects list says it (wave 7, SA-10), read again by the timer
 * its table names.
 */
export const projectCounts = readUnder("project-counts", "list-project-counts", {});
/** Everyone outside the organization invited for a party, for whoever manages members (wave 7, SET-X4). */
export const participantList = readUnder("participants", "list-participants", {
  status: "any",
  limit: 200,
});
export type Participant = Output<"list-participants">["items"][number];

/** The Organization's legal holds, for records officers (wave 6, slice F). */
export const legalHoldList = readUnder("legal-holds", "list-legal-holds", {});
/**
 * What a legal hold can name, in one read: each Project's newest cases and meetings the reader
 * reads (`list-hold-choices`). No event names it, so the Place hold dialog reads it again as it opens.
 */
export const holdChoices = queryOptions({
  ...readUnder("hold-choices", "list-hold-choices", {}),
  staleTime: 0,
});

/** The templates a Project can enable, each with the process it installed there, in one read. */
export const templateList = (projectId?: string) =>
  readUnder("templates", "list-templates", projectId ? { project_id: projectId } : {});

/**
 * What the authoring index says of each process, form, and policy (AU-5): who published it last,
 * what uses it, and whether the reader keeps a draft, under the processes so a definition's change
 * reaches it.
 */
export const definitionSummaries = (projectId: string) =>
  readUnder("processes", "list-definition-summaries", { project_id: projectId });
export type DefinitionSummary = Output<"list-definition-summaries">["items"][number];

/**
 * What waits on the reader across every Project, page by page, filtered and ordered as `params`
 * asks (`workParams`), the server placing every row.
 */
export const workList = (params: WorkParams) => assignments.infiniteListOptions(params);

/**
 * The reader's Inbox (ADR 0012), page by page and replicated: a group's state follows the delta,
 * and a new group joins whichever list is shown through the store's one `inbox` scope.
 */
export const inboxGroups = defineCollection("inbox", "list-inbox", {
  model: "inbox",
  scope: () => "inbox",
});
/** The feed position of the count's last read, by client (ADR 0011). */
const countRead = new WeakMap<QueryClient, string>();

/**
 * Where the badge's count was last read in the change feed: it holds every write answered at or
 * before it. Undefined for a count no read gave, as a story's.
 */
export const inboxCountAt = (queryClient: QueryClient): string | undefined =>
  countRead.get(queryClient);

/** How many inbox groups are unread, not snoozed, and not Done: the badge beside Inbox. */
export const inboxCount = queryOptions({
  queryKey: keys.inboxCount(),
  queryFn: async ({ signal, client }) => {
    let at: string | undefined;
    const { unread } = await apiFetch(
      "get-inbox-count",
      {},
      { signal, onSyncId: (id) => (at = id) },
    );
    if (at === undefined) countRead.delete(client);
    else countRead.set(client, at);
    return unread;
  },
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

/** Who acted, as a row says it: a person or App by name, the System as OfRecord. */
export const whoActed = (actorId: string | null, nameOf: (id: string) => string | null) =>
  actorId === null ? "OfRecord" : (nameOf(actorId) ?? "Someone");

/** As `useActorNames`, without waiting: null for every id until the directory is read, as the shell needs. */
export function useActorNamesLater(enabled = true): (id: string) => string | null {
  const { data } = useQuery({ ...actorDirectory, select: namesById, enabled });
  return (id) => data?.get(id) ?? null;
}

/** The installed apps, uninstalled ones too, read whole for the settings (ADR 0014). */
export const installationList = queryOptions({
  queryKey: keys.list("installations", { include_uninstalled: true }, "all"),
  queryFn: ({ signal }) =>
    apiFetch("list-installations", { include_uninstalled: true }, { signal }),
});
export type Installation = Output<"list-installations">["items"][number];
/** The reader's webhooks, every one for an administrator, read whole for the settings (ADR 0014). */
export const webhookList = queryOptions({
  queryKey: keys.list("webhooks", {}, "all"),
  queryFn: ({ signal }) => apiFetch("list-webhooks", {}, { signal }),
});
export type Webhook = Output<"list-webhooks">["items"][number];
/** A webhook's newest deliveries, each with every try at it, as its log shows them. */
export const deliveryList = (webhookId: string) =>
  queryOptions({
    queryKey: keys.list("webhook-deliveries", { webhook_id: webhookId }, "all"),
    queryFn: ({ signal }) =>
      apiFetch("list-webhook-deliveries", { webhook_id: webhookId, limit: 100 }, { signal }),
  });
export type Delivery = Output<"list-webhook-deliveries">["items"][number];

/** The audit log, newest first, page by page, filtered as the page asks (wave 7, SA-3). */
const auditEvents = defineCollection("audit-events", "list-audit-events");
/** The saved views of the audit log the reader can use (owner, 22 October). */
export const auditViewList = readUnder("audit-views", "list-audit-views", { limit: 200 });
export type AuditView = Output<"list-audit-views">["items"][number];
export const auditEventList = (params: Input<"list-audit-events">) =>
  auditEvents.infiniteListOptions(params);
/**
 * The organization's exports, newest first, read again every few seconds while one is being built,
 * since no event tells of one (wave 7, SET-X6).
 */
export const exportList = queryOptions({
  queryKey: keys.lists("exports"),
  staleTime: tableFreshness.exports.ms,
  queryFn: ({ signal }) => apiFetch("list-exports", { limit: 50 }, { signal }),
  refetchInterval: (query) =>
    query.state.data?.items.some((e) => e.status === "queued" || e.status === "building")
      ? 3000
      : false,
});
export type ExportRow = Output<"list-exports">["items"][number];
/** One export, as its requester reads their list's export (wave 7, RL-1). */
export const exportRow = (id: string) =>
  queryOptions({
    queryKey: keys.lists("export", { export_id: id }),
    staleTime: tableFreshness.export.ms,
    queryFn: ({ signal }) => apiFetch("get-export", { export_id: id }, { signal }),
  });
/** How people sign in, from the deployment profile (wave 7, SA-14). */
export const signInSettings = queryOptions({
  queryKey: keys.lists("sign-in-settings"),
  staleTime: tableFreshness["sign-in-settings"].ms,
  queryFn: ({ signal }) => apiFetch("get-sign-in-settings", {}, { signal }),
});
