import { listExportKinds } from "@ofrecord/schemas/lists";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { type TableGrant, type TableName, tableGrants, tableNames } from "./grants.ts";
import { quotedList } from "./schema/columns.ts";
import * as schema from "./schema/index.ts";
import { type Session, settingNames } from "./session.ts";

/**
 * The row-level policies, grants, and standard triggers of each table, rendered from grants.ts.
 * A custom migration pastes `renderSql` for its new tables (`pnpm --filter @ofrecord/db render`),
 * and catalog.test.ts asserts the database equals this rendering for every table, so the
 * migrations and this file cannot drift. Of the guards, only the frozen columns are rendered.
 */

export type Command = "select" | "insert" | "update" | "delete";

export interface PolicySpec {
  /** The row filter: SELECT, UPDATE, and DELETE. */
  using?: string;
  /** The new-row check: INSERT and UPDATE. */
  check?: string;
}

export type TablePolicies = Partial<Record<Command, PolicySpec>>;

const drizzleTables = new Map(
  Object.values(schema as Record<string, unknown>)
    .filter((v): v is PgTable => is(v, PgTable))
    .map((t) => [getTableConfig(t).name, getTableConfig(t)] as const),
);

/** The Drizzle definition of `table`. */
export function tableConfig(table: TableName): ReturnType<typeof getTableConfig> {
  const config = drizzleTables.get(table);
  if (!config) throw new Error(`${table} has no Drizzle definition`);
  return config;
}

function hasUpdatedAt(table: TableName): boolean {
  return tableConfig(table).columns.some((c) => c.name === "updated_at");
}

/** The tables whose `file_id` references `files`; a File they name is visible with them. */
export const fileReferences: readonly TableName[] = [
  "document_versions",
  "renditions",
  "audit_packages",
  "audit_package_renewals",
  "hold_exports",
  "exports",
];

/** An export of a case list or a records list, which its requester asks for (wave 7). */
const LIST_EXPORT = `kind IN (${quotedList(listExportKinds)})`;

/**
 * A reference that shows its File to fewer than those who read its row: an export's file to its
 * requester alone, since an auditor who reads the list of exports does not read every case in one
 * (wave 7, SET-X6).
 */
const fileReaders: Partial<Record<TableName, string>> = {
  exports: "created_by_actor_id = (SELECT app_actor_id())",
};

const referencedFiles: string = fileReferences
  .map((table) => {
    const nullable = !tableConfig(table).columns.some((c) => c.name === "file_id" && c.notNull);
    const only = [nullable ? "file_id IS NOT NULL" : "", fileReaders[table] ?? ""].filter(Boolean);
    return `id IN (SELECT file_id FROM ${table}${only.length ? ` WHERE ${only.join(" AND ")}` : ""})`;
  })
  .join(" OR ");

/**
 * Every session function sits in a scalar subquery, so the planner evaluates it once per statement
 * as an InitPlan instead of once per row (docs/tenancy-and-authorization.md).
 */
const ACTOR = "(SELECT app_actor_id())";
const ORGANIZATION = "(SELECT app_organization_id())";
const WORKER = "(SELECT app_is_worker())";
const HOME = "organization_id = (SELECT session_organization_id())";
const ORGANIZATIONS = "organization_id = ANY((SELECT visible_organization_ids())::uuid[])";
const PROJECTS = "project_id = ANY((SELECT visible_project_ids())::uuid[])";
const NULLABLE_READ = `(project_id IS NULL AND ${ORGANIZATIONS}) OR ${PROJECTS}`;
const NULLABLE_WRITE = `(project_id IS NULL AND ${HOME}) OR ${PROJECTS}`;
const CREATED = `created_by_actor_id = ${ACTOR}`;
const CREATOR = `${HOME} AND ${CREATED}`;
/**
 * The session's Member holds `permission` across the Organization, by a Role granted with no
 * Project (`member_holds_organization_permission`, `sql/session.sql`): the System Actor is not
 * among them.
 */
const memberHolds = (permission: string) =>
  `(SELECT member_holds_organization_permission('${permission}'))`;
/**
 * The row's Project is one where the session's Actor holds `permission` (`permitted_project_ids`,
 * `sql/session.sql`), evaluated once per statement as `visible_project_ids()` is.
 */
const permitted = (permission: string) =>
  `project_id = ANY((SELECT permitted_project_ids('${permission}'))::uuid[])`;
export const READ_ALL = permitted("project.cases.read_all");
const ownCase = (column: string) => `${column} = ANY((SELECT own_case_ids())::uuid[])`;
const OWN = ownCase("case_id");
/** The Project branch, read with `read_all` or through `ownership`. */
const owned = (ownership: string) => `${READ_ALL} OR ((${ownership}) AND (${PROJECTS}))`;
/** The nullable-Project read with its Project branch owned. */
const ownedNullable = (ownership: string) =>
  `(project_id IS NULL AND ${ORGANIZATIONS}) OR ${owned(ownership)}`;
/** A row about a Case or a Record: an own Case's, or a visible Record's. */
const CASE_OR_RECORD = `${OWN} OR record_id IN (SELECT id FROM records)`;
const OWNER = `owner_actor_id = ${ACTOR}`;
const OWN_KEY = `actor_id = ${ACTOR} AND (${HOME})`;
/** The System Actor of the Organization `organization` names. */
const systemActorOf = (organization: string) =>
  `(SELECT system_actor_id FROM organizations WHERE id = ${organization})`;
/** The session is its Organization's System Actor. */
const IS_SYSTEM = `${ACTOR} = ${systemActorOf("(SELECT session_organization_id())")}`;
/** The session is its Organization's System Actor, as a job is, in its home Organization. */
const SYSTEM_ACTOR = `${IS_SYSTEM} AND (${HOME})`;
/** The Actor's own row in a visible Project. */
const OWN_IN_PROJECT = `actor_id = ${ACTOR} AND (${PROJECTS}) AND (${HOME})`;
/** A notice's recipient, or the System Actor, which records and sends notices. */
const RECIPIENT = `actor_id = ${ACTOR} OR ${IS_SYSTEM}`;
/** The Actor's own row in a visible Project or in none. */
const OWN_NULLABLE_PROJECT = `actor_id = ${ACTOR} AND (project_id IS NULL OR ${PROJECTS}) AND (${HOME})`;
/**
 * Views, as Linear and GitHub keep them: an owner keeps private Views with read access alone; a
 * shared View is changed by its owner with `project.write`, or by anyone who manages the Project's
 * definitions, so a removed Member's shared Views can still be managed. A View is created by its
 * owner as they could then change it.
 */
const VIEW_CHANGE = `${PROJECTS} AND ((NOT is_shared AND ${OWNER}) OR (is_shared AND ((${OWNER} AND ${permitted("project.write")}) OR ${permitted("project.definitions.manage")})))`;
/**
 * A View pinned as a tab (wave 6): pinned, moved, and removed by whoever may share a View, with
 * write access or managing the Project's definitions, and only for a shared View they can see.
 */
const TAB_CHANGE = `(${permitted("project.write")} OR ${permitted("project.definitions.manage")}) AND view_id IN (SELECT id FROM views WHERE is_shared) AND (${PROJECTS})`;
const COMMENT_DELETER = `author_actor_id = ${ACTOR} OR ${permitted("project.manage")}`;
/** A delegation's own delegator, or whoever manages the Project's assignments, in a visible Project. */
const DELEGATOR = `(from_actor_id = ${ACTOR} OR ${permitted("project.assignments.manage")}) AND (${PROJECTS})`;
/** Making one: the same two, but a manager never names themselves delegate. */
const DELEGATION_MAKER = `(from_actor_id = ${ACTOR} OR (${permitted("project.assignments.manage")} AND to_actor_id <> ${ACTOR})) AND (${PROJECTS})`;
/**
 * Who writes a permission rule or mode at its layer: the person their own; whoever manages the
 * Project its Project's; and a holder of `org.manage` the Organization's (`holds_organization_permission`,
 * `sql/session.sql`).
 */
const RULE_WRITER = `(layer = 'person' AND owner_actor_id = ${ACTOR}) OR (layer = 'project' AND ${permitted("project.manage")}) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))`;
/** Whoever manages the row's Project, in a visible Project. */
const PROJECT_MANAGER = `${permitted("project.manage")} AND (${PROJECTS})`;
/** The two inbox events, written as the System Actor and read by the Member their payload names. */
const INBOX_EVENTS = "('notification.created', 'inbox_state.changed')";
/**
 * The Member the payload names: the inbox's two events, a person's own preferences, and the end of
 * a brief job drafting for them.
 */
const INBOX_READER = `(payload->>'actor_id')::uuid = ${ACTOR}`;
/** A kind read by whoever reads the event's scope: its Project, its Case, or its Organization. */
export const SCOPE_READERS = "true";
/**
 * A kind read with its subject's own row: its id among the subjects of the kind the session reads,
 * `event_subject_ids` (sql/session.sql), so the subject's policy is one step of the events read's
 * plan, not all of its own. The function runs once per statement, and the subquery hashes its ids,
 * so each event is looked up, never compared with every id (explain.test.ts).
 */
const subjectRead = (kind: string) =>
  `subject_id IN (SELECT unnest((SELECT event_subject_ids('${kind}'))::uuid[]))`;
/**
 * Who reads an event, by the kind its type's prefix names (ADR 0011): every kind the service writes
 * (`eventTypes`, packages/schemas/src/events.ts, which a service test holds to this list), each read
 * as its subject's own row is read, or by its scope's readers. There is no catch-all: a kind no
 * entry names is read by its writer and the System Actor alone, until an entry names it. A kind
 * read with its subject's row is a branch of `event_subject_ids` and costs the plan one step; a
 * kind its scope's readers read costs none.
 */
export const eventSubjectRules: readonly (readonly [prefix: string, condition: string])[] = [
  ["case", SCOPE_READERS],
  ["assignment", SCOPE_READERS],
  ["notice", SCOPE_READERS],
  ["evidence", SCOPE_READERS],
  ["definition", SCOPE_READERS],
  ["audit_package", SCOPE_READERS],
  ["check_run", SCOPE_READERS],
  ["member", SCOPE_READERS],
  ["role_grant", SCOPE_READERS],
  // A Role's change names the Role alone, read by those who read its row: its Organization's Members.
  ["role", SCOPE_READERS],
  ["delegation", SCOPE_READERS],
  ["project", SCOPE_READERS],
  ["organization", SCOPE_READERS],
  ["installation", SCOPE_READERS],
  ["webhook", SCOPE_READERS],
  ["page", SCOPE_READERS],
  ["context", SCOPE_READERS],
  ["document", subjectRead("document")],
  // A Version's readiness, failure, or staleness, read only by those who can open its Document, its
  // uploader among them (owner, 31 October); a stale notice names its Case, whose readers open it.
  ["document_version", subjectRead("document_version")],
  ["record", subjectRead("record")],
  ["comment", subjectRead("comment")],
  ["draft", subjectRead("draft")],
  ["meeting", subjectRead("meeting")],
  // A Meeting's Transcript, read by its Member attendees who read the Meeting (ADR 0018, section 7).
  ["transcript", subjectRead("transcript")],
  // A deleted View has no row left to read, so its payload says whether it is or was shared.
  ["view", `(payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = ${ACTOR}`],
  ["notification", INBOX_READER],
  ["inbox_state", INBOX_READER],
  // A person's own preferences, read by that person alone, as the inbox's events are.
  ["preferences", INBOX_READER],
  // A background job's end (quality web-5b, A-5): a case brief's by the person it drafts for alone,
  // as `case_briefs` is; an export's as its row is, by its requester and an auditor; an import's by
  // whoever reads the import.
  ["brief", INBOX_READER],
  ["export", subjectRead("export")],
  ["import", subjectRead("import")],
];
/** `type LIKE` a kind's prefix, its underscores matched as themselves. */
const ofKind = (prefix: string) => `'${prefix.replaceAll("_", "\\_")}.%'`;
/**
 * An event's subject read as `eventSubjectRules` says; its writer reads it whatever its subject, so
 * the outbox's insert can return its sequence, but an inbox event, and so does the Organization's
 * System Actor, whose read of the newest sequence must see every event.
 */
const EVENT_SUBJECT = [
  `(${CREATED} AND type NOT IN ${INBOX_EVENTS})`,
  IS_SYSTEM,
  `type LIKE ANY (ARRAY[${eventSubjectRules
    .filter(([, condition]) => condition === SCOPE_READERS)
    .map(([prefix]) => ofKind(prefix))
    .join(", ")}])`,
  // The kinds that share a condition are tested once, as the scope's kinds are: each
  // `(SELECT app_actor_id())` a condition repeats is another step of every read's plan, and the
  // four the payload's Member reads cost three more than one (explain.test.ts, its ceiling).
  ...[
    ...Map.groupBy(
      eventSubjectRules.filter(([, condition]) => condition !== SCOPE_READERS),
      ([, condition]) => condition,
    ),
  ].map(([condition, rules]) =>
    rules.length === 1
      ? `(type LIKE ${ofKind(rules[0]?.[0] ?? "")} AND (${condition}))`
      : `(type LIKE ANY (ARRAY[${rules.map(([prefix]) => ofKind(prefix)).join(", ")}]) AND (${condition}))`,
  ),
].join(" OR ");
/** The worker, on an unsent text untouched for 30 days. */
const WORKER_STALE = `${WORKER} AND updated_at < now() - interval '30 days'`;
/**
 * The worker, on unsent words untouched for 30 days; an editor's draft of a definition (the place
 * `version`) waits for its save or Discard, as Linear's, Attio's, and ServiceNow's drafts do (AU-11).
 */
const UNSENT_STALE = `${WORKER_STALE} AND place <> 'version'`;
/** An unsent text's case, Record, Process, Form, Policy, or Object, which its writer reads. */
const UNSENT_SUBJECT =
  "(case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (process_id IS NULL OR process_id IN (SELECT id FROM processes)) AND (form_id IS NULL OR form_id IN (SELECT id FROM forms)) AND (policy_id IS NULL OR policy_id IN (SELECT id FROM policies)) AND (object_id IS NULL OR object_id IN (SELECT id FROM objects))";
/**
 * The worker, on a try made 30 days ago, or a delivery last tried then (each try moves its
 * `updated_at`): the delivery log's retention.
 */
const WORKER_LOG_OLD = `${WORKER} AND created_at < now() - interval '30 days'`;
const WORKER_DELIVERY_OLD = `${WORKER} AND updated_at < now() - interval '30 days' AND status <> 'pending'`;
/** The worker, on a row past its expiry. */
const WORKER_EXPIRED = `${WORKER} AND expires_at < now()`;
/**
 * The session's Actor holds `permission` across its Organization, or is its System Actor
 * (`holds_organization_permission`, wave 5): the database's own check for what only an
 * administrator may read or change, beside the service's.
 */
const holds = (permission: string) => `(SELECT holds_organization_permission('${permission}'))`;
const ADMINISTERS = holds("org.manage");
/** Whoever manages members across the Organization, the System included (`holds`). */
const MANAGES_MEMBERS = holds("org.members.manage");
/**
 * A Role's permissions, as `column` names them, hold no organization permission, tested on their
 * joined text so the check is no subquery run per row (explain.test.ts).
 */
const ADMINISTERS_NOTHING = (column: string) => `array_to_string(${column}, ' ') !~ '(^| )org[.]'`;
/**
 * Who may grant or revoke a Role's grant, as the service does: whoever manages members across the
 * Organization, or a Project's administrator in it, of a Role with no organization permission.
 */
const GRANTS = `${holds("org.members.manage")} OR (${permitted("project.manage")} AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE ${ADMINISTERS_NOTHING("r.permissions")})))`;
/**
 * The permissions a template's Roles hold (review R2-6): reading, every case, writing, deciding
 * what they are asked, and exporting, never overriding, waiving, routing, or managing anything.
 */
const TEMPLATE_ROLE = `permissions <@ ARRAY['project.read', 'project.cases.read_all', 'project.write', 'project.assignments.complete', 'project.export']::text[]`;
/** A View of the audit log: of no Project, in the home Organization, to a reader of the audit log. */
const AUDIT_VIEW = `(project_id IS NULL AND target = 'audit_events' AND (${HOME}) AND ${holds("org.audit.read")})`;
const OWN_WEBHOOK = `(owner_actor_id = ${ACTOR} OR ${ADMINISTERS}) AND (${HOME})`;
const WEBHOOK_SECRET = `(webhook_id IN (SELECT id FROM webhooks) OR ${ADMINISTERS}) AND (${HOME})`;
/** A delivery of a webhook the session reads, or of a callback on a Case it reads. */
const VISIBLE_DELIVERY = `webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR ${ADMINISTERS}`;
const VISIBLE_ATTEMPT = "delivery_id IN (SELECT id FROM webhook_deliveries)";

/**
 * A Meeting the session reads: one in a visible Project none of whose Cases it cannot read (ADR
 * 0018, section 7). `meeting_cases` is read Project-wide, so a link to a Case the session cannot
 * read is seen and hides the Meeting.
 */
const READABLE_MEETING =
  "id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases))";
const OF_MEETING = "meeting_id IN (SELECT id FROM meetings)";
/** A transcript is read by the Meeting's Member attendees alone (ADR 0018, section 7). */
const MEMBER_ATTENDEE = `meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = ${ACTOR} AND kind = 'member')`;
/** A segment is written by the person whose capture runs, through the relay. */
const CAPTURER = `meeting_id IN (SELECT id FROM meetings WHERE capture_actor_id = ${ACTOR})`;
/** The System Actor, on a Meeting whose transcript is a platform's, which it fetches. */
const PLATFORM_FETCH = `${SYSTEM_ACTOR} AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams')`;

/**
 * A context item the session reads (ADR 0014, section 7): one it linked, or one with a live tie to
 * a Case it reads. A connector's item is something its linker could already read in its app, and
 * linking it to a Case shares it with that Case's readers, as an attachment is read with its issue.
 */
const READABLE_CONTEXT = `(${CREATED} OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases)))`;
const OF_READABLE_CASE = "case_id IN (SELECT id FROM cases)";

/** Who reads an import (B4): its importer, the System Actor, and who may import and read every record. */
const IMPORT_READER = `(${NULLABLE_READ}) AND (${CREATED} OR (${SYSTEM_ACTOR}) OR (project_id IS NULL AND ${memberHolds("project.write")} AND ${memberHolds("project.cases.read_all")}) OR ((${READ_ALL}) AND ${permitted("project.write")}))`;

/** No session: what only the records role reads or writes (its own policy, `recordsAccess`). */
const NOBODY = "false";
/** A records officer (`org.records.manage`) in the home Organization. */
const RECORDS_OFFICER = `${holds("org.records.manage")} AND (${HOME})`;
/** A records officer, or an auditor of the Organization (`org.audit.read`). */
const RECORDS_READER = `(${holds("org.records.manage")} OR ${holds("org.audit.read")}) AND (${HOME})`;

/** A session setting, unset when empty (a pooled connection returns '' after a reset). */
const setting = (key: keyof Session) => `NULLIF(current_setting('${settingNames[key]}', true), '')`;

/**
 * An unbound request with no Organization: the active Members of every Organization that the
 * identity it names signs in as, and those Organizations, so a person in more than one may choose
 * which an MCP client connects to (ADR 0013, section 9, Clients).
 */
const ANY_ORGANIZATION_IDENTITY = `${ACTOR} IS NULL AND ${ORGANIZATION} IS NULL AND status = 'active' AND idp_issuer = ${setting("idpIssuer")} AND idp_subject = ${setting("idpSubject")}`;
const IDENTITY_ORGANIZATIONS = `${ACTOR} IS NULL AND ${ORGANIZATION} IS NULL AND id IN (SELECT organization_id FROM members)`;

/** A row found by its token hash alone, before any Actor is bound. */
const byHash = (column: string, key: keyof Session) =>
  `(${ACTOR} IS NULL AND ${column} = ${setting(key)})`;

const read = (using: string): PolicySpec => ({ using });
const write = (check: string): PolicySpec => ({ check });
const both = (using: string, check = using): PolicySpec => ({ using, check });

/**
 * What each class reads and writes (docs/tenancy-and-authorization.md, the class table). A table
 * names its class in grants.ts; `policyExtras` holds a table's deviations from it.
 */
const classPolicies = {
  /** `organizations`: its own id, or the pre-session slug. */
  self: {
    select: read(
      `id = ${ORGANIZATION} OR (slug = ${setting("organizationSlug")} AND ${ACTOR} IS NULL)`,
    ),
    insert: write(`id = ${ORGANIZATION} AND system_actor_id = ${ACTOR}`),
  },
  /**
   * `actors`: the raw Organization setting, because the session binding is derived from it. A
   * Member's Actor is made only as a Member is, by whoever manages members or the System (review R3-4).
   */
  actors: {
    select: read(`organization_id = ${ORGANIZATION}`),
    insert: write(
      `organization_id = ${ORGANIZATION} AND (${HOME} OR (id = ${ACTOR} AND id = ${systemActorOf(ORGANIZATION)})) AND (kind <> 'member' OR ${MANAGES_MEMBERS})`,
    ),
  },
  /** The bound session's home Organization, never a set function. */
  home: { select: read(HOME), insert: write(HOME), update: both(HOME) },
  organization: { select: read(ORGANIZATIONS), insert: write(HOME) },
  /**
   * An Organization's own definition read across its edges and written in its home alone, which it
   * may change there: a document type's `outside` (wave 7, review B2).
   */
  organization_definition: {
    select: read(ORGANIZATIONS),
    insert: write(HOME),
    update: both(HOME),
  },
  nullable_project: {
    select: read(NULLABLE_READ),
    insert: write(NULLABLE_WRITE),
    update: both(NULLABLE_READ, NULLABLE_WRITE),
  },
  project: { select: read(PROJECTS), insert: write(PROJECTS), update: both(PROJECTS) },
  /** A row of one Case: read as an own Case or with `read_all`, written as Project-scoped. */
  case: { select: read(owned(OWN)), insert: write(PROJECTS), update: both(PROJECTS) },
  /** Project-scoped, and shared or owned by the Actor; changed and deleted as `VIEW_CHANGE` says. */
  /**
   * A Project's Views by the Project; a View of the audit log (owner, 22 October), of no Project,
   * to a reader of the audit log in the home Organization: their own and the shared, each changed
   * by its owner or an organization administrator.
   */
  views: {
    select: read(
      `(${PROJECTS} AND (is_shared OR ${OWNER})) OR (${AUDIT_VIEW} AND (is_shared OR ${OWNER}))`,
    ),
    insert: write(`${OWNER} AND (${VIEW_CHANGE} OR ${AUDIT_VIEW})`),
    update: both(`${VIEW_CHANGE} OR (${AUDIT_VIEW} AND (${OWNER} OR ${ADMINISTERS}))`),
    delete: read(`${VIEW_CHANGE} OR (${AUDIT_VIEW} AND (${OWNER} OR ${ADMINISTERS}))`),
  },
  /** Home Organization, and created by the Actor or referenced by a row the session sees. */
  files: {
    select: read(`${HOME} AND (${CREATED} OR ${referencedFiles})`),
    insert: write(HOME),
  },
  /** Organization or worker session; completed rows may be deleted. */
  jobs: {
    select: read(`${HOME} OR ${WORKER}`),
    insert: write(HOME),
    update: both(`${HOME} OR ${WORKER}`),
    delete: read(`completed_at IS NOT NULL AND (${HOME} OR ${WORKER})`),
  },
  /**
   * `pending_uploads`: its creator in its home Organization, inserting only into a visible Project
   * or none; the worker reads and deletes expired rows, confirmed or not, across Organizations.
   */
  creator_or_worker: {
    select: read(`(${CREATOR}) OR (${WORKER_EXPIRED})`),
    insert: write(`(${CREATOR}) AND (project_id IS NULL OR ${PROJECTS})`),
    update: both(CREATOR),
    delete: read(WORKER_EXPIRED),
  },
} satisfies Record<string, TablePolicies>;

export type PolicyClass = keyof typeof classPolicies;

/**
 * Each table's own deviations from its class; each entry replaces that command's policy. An extra
 * narrows its class's condition or one of its branches, or adds branches for unbound or worker
 * sessions only (policies.test.ts holds the rule and its exceptions).
 */
export const policyExtras: Partial<Record<TableName, TablePolicies>> = {
  /** Meetings and what hangs from them (wave 6), each read as its Meeting is. */
  meetings: {
    select: read(`${READABLE_MEETING} AND (${PROJECTS})`),
    update: both(`${READABLE_MEETING} AND (${PROJECTS})`, PROJECTS),
  },
  meeting_attendees: {
    select: read(`${OF_MEETING} AND (${PROJECTS})`),
    insert: write(`${OF_MEETING} AND (${PROJECTS})`),
    update: both(`${OF_MEETING} AND (${PROJECTS})`, PROJECTS),
  },
  meeting_consent_events: {
    select: read(`${OF_MEETING} AND (${PROJECTS})`),
    insert: write(`actor_id = ${ACTOR} AND ${OF_MEETING} AND (${PROJECTS})`),
  },
  /**
   * A transcript is read by the Meeting's Member attendees and written by the capturing person, the
   * uploader included (wave 6, slice C); a platform's is also read and written by the System Actor,
   * which fetches it from Graph after the meeting.
   */
  transcript_segments: {
    select: read(`(${MEMBER_ATTENDEE} OR (${PLATFORM_FETCH})) AND ${OF_MEETING} AND (${PROJECTS})`),
    insert: write(`(${CAPTURER} OR (${PLATFORM_FETCH})) AND (${PROJECTS})`),
  },
  /** Context items and their ties to Cases (wave 6, slice K1). */
  context_items: {
    select: read(`${READABLE_CONTEXT} AND (${PROJECTS})`),
    update: both(`${READABLE_CONTEXT} AND (${PROJECTS})`, PROJECTS),
  },
  context_links: {
    insert: write(`${OF_READABLE_CASE} AND (${PROJECTS})`),
    update: both(`${OF_READABLE_CASE} AND (${PROJECTS})`, PROJECTS),
  },
  /** A platform's summary: read as the transcript, written by the System's fetch alone. */
  platform_summaries: {
    select: read(`(${MEMBER_ATTENDEE} OR (${PLATFORM_FETCH})) AND ${OF_MEETING} AND (${PROJECTS})`),
    insert: write(`${PLATFORM_FETCH} AND (${PROJECTS})`),
  },
  /** Your notes are their writer's alone: no administrator, no System (ADR 0018, section 7). */
  personal_notes: {
    select: read(`${OWNER} AND (${PROJECTS})`),
    insert: write(`${OWNER} AND ${OF_MEETING} AND (${PROJECTS})`),
    update: both(`${OWNER} AND (${PROJECTS})`),
  },
  /** An allowance of Check runs is its Actor's alone, taken by their own requests (service C-2). */
  check_run_allowances: {
    select: read(OWN_KEY),
    insert: write(OWN_KEY),
    update: both(OWN_KEY),
  },
  /** A person's own calendar, theirs alone. */
  account_connections: {
    select: read(OWN_KEY),
    insert: write(OWN_KEY),
    update: both(OWN_KEY),
  },
  /**
   * Graph subscriptions are the System's: it makes, renews, and ends them; an administrator reads
   * and may end them, to see why a Teams Meeting heard nothing.
   */
  platform_subscriptions: {
    select: read(`((${SYSTEM_ACTOR}) OR (${ADMINISTERS} AND ${HOME})) AND (${PROJECTS})`),
    insert: write(`(${SYSTEM_ACTOR}) AND ${OF_MEETING} AND (${PROJECTS})`),
    update: both(`((${SYSTEM_ACTOR}) OR (${ADMINISTERS} AND ${HOME})) AND (${PROJECTS})`),
  },

  /**
   * Only an External Participant is updated, in its home Organization, to disable it or bring it
   * back (2), an App Actor, disabled when its App is uninstalled (ADR 0014), and a Member's own
   * Actor, renamed by its Member (wave 7, SA-13).
   */
  actors: {
    update: both(
      `(kind = 'external_participant' OR (kind = 'app' AND ${ADMINISTERS}) OR (kind = 'member' AND id = ${ACTOR})) AND (${HOME})`,
    ),
  },
  /** The System Actor reserves an External Participant's upload under its own session (2). */
  pending_uploads: {
    select: read(`(${CREATOR}) OR (${SYSTEM_ACTOR}) OR (${WORKER_EXPIRED})`),
    insert: write(`((${CREATOR}) OR (${SYSTEM_ACTOR})) AND (project_id IS NULL OR ${PROJECTS})`),
    update: both(`(${CREATOR}) OR (${SYSTEM_ACTOR})`),
  },
  /**
   * A Case's callback, read by its Case's readers; and by the worker once it is past its expiry
   * and not ended, so maintenance opens a System transaction only in an Organization with an
   * expired wait to end (svc-infra review O-1).
   */
  case_callbacks: {
    select: read(
      `${classPolicies.case.select.using} OR (${WORKER} AND ended_at IS NULL AND expires_at < now())`,
    ),
  },
  /** The worker reads every Organization, to tell each of a raised profile ceiling (A). */
  /**
   * The worker reads every Organization; a request with no Actor and no Organization bound reads
   * those where the identity it names is an active Member, for the MCP consent page's chooser.
   */
  organizations: {
    select: read(`${classPolicies.self.select.using} OR ${WORKER} OR (${IDENTITY_ORGANIZATIONS})`),
    /**
     * Renamed in the home Organization by whoever manages it (wave 7, SA-8), in the new row's check,
     * so a refused rename raises instead of matching no row (owner, 2026-11-07).
     */
    update: both(
      "id = (SELECT session_organization_id())",
      `id = (SELECT session_organization_id()) AND ${ADMINISTERS}`,
    ),
  },
  /**
   * A home Organization's Role, its switchable permissions changed by whoever manages it (owner, 27
   * October; the trigger `guard_role_update` keeps every other permission as it is).
   */
  roles: {
    /**
     * Made by whoever manages the Organization, or by whoever manages its definitions when it holds
     * only what a template's Roles hold; built in only by the System (owner, 28 October, review N11
     * and R2-6: a Member no grant lets administer made a role of `org.manage`).
     */
    insert: write(
      `(${ADMINISTERS} OR (${holds("org.definitions.manage")} AND ${TEMPLATE_ROLE})) AND (NOT is_builtin OR ${SYSTEM_ACTOR}) AND (${HOME})`,
    ),
    // In the new row's check, so a refused change raises instead of matching no row (the owner's
    // delegate, 2026-11-07).
    update: both(HOME, `${ADMINISTERS} AND (${HOME})`),
  },
  /**
   * The organization class updates nothing; an Organization changes its own settings alone. The
   * worker reads them across Organizations, for the profile ceiling each was last told of (A).
   */
  organization_settings: {
    select: read(`${ORGANIZATIONS} OR ${WORKER}`),
    insert: write(`${ADMINISTERS} AND (${HOME})`),
    update: both(HOME, `${ADMINISTERS} AND (${HOME})`),
  },
  /**
   * A Project is made by whoever manages the Organization (db C-4); it is changed at home, since
   * every write that names it locks its row, and `guard_project_update` checks who renames,
   * archives, or numbers a Case in it.
   */
  projects: { insert: write(`${ADMINISTERS} AND (${HOME})`) },
  /**
   * A chat workspace is added and changed by whoever manages the Organization, and by the System,
   * which ends a lost one (db C-4).
   */
  chat_workspaces: {
    insert: write(`${ADMINISTERS} AND (${HOME})`),
    update: both(HOME, `${ADMINISTERS} AND (${HOME})`),
  },
  /**
   * A participant's address, where their links are sent, is corrected by whoever manages members,
   * or by whoever manages assignments in one of the Organization's own Projects, as sending a
   * notice again does (db C-4, H-1; PR 3 review N2).
   */
  external_participants: {
    update: both(
      HOME,
      `(${MANAGES_MEMBERS} OR EXISTS (SELECT 1 FROM projects p WHERE p.id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[]) AND p.organization_id = (SELECT session_organization_id()))) AND (${HOME})`,
    ),
  },
  /**
   * An Organization's own join domains, changed by whoever manages it; the worker reads every
   * Organization's, for the sign-up page's "Your address lets you join" (owner, 22 October).
   */
  join_domains: {
    select: read(`${HOME} OR ${WORKER}`),
    insert: write(`${ADMINISTERS} AND (${HOME})`),
    update: both(HOME, `${ADMINISTERS} AND (${HOME})`),
    delete: read(`${ADMINISTERS} AND (${HOME})`),
  },
  members: {
    select: read(
      `${HOME} OR (${ACTOR} IS NULL AND organization_id = ${ORGANIZATION} AND idp_issuer = ${setting("idpIssuer")} AND idp_subject = ${setting("idpSubject")}) OR (${ANY_ORGANIZATION_IDENTITY})`,
    ),
    /**
     * Made only by whoever manages members across the Organization, or by the System: signing up,
     * joining by domain, and the invitations a Project's administrator asks it to make (review R3-4:
     * a Member inserted an active member of their own identity, a sign-in that outlived them).
     */
    insert: write(`${MANAGES_MEMBERS} AND (${HOME})`),
  },
  role_grants: {
    select: read(`${HOME} OR member_id IN (SELECT id FROM members WHERE actor_id = ${ACTOR})`),
    /**
     * Granted as the service grants (docs/tenancy-and-authorization.md, Administration): anywhere
     * by whoever manages members across the Organization, and in a Project by its administrator, of
     * a Role with no organization permission; the System through `holds` (review N11).
     */
    insert: write(`(${GRANTS}) AND (${HOME})`),
    /**
     * Revoked by whoever may grant it (review R2-5), in the new row's check, so a refused revoke
     * raises instead of matching no row (the owner's delegate, 2026-11-07); `revoked_at` once, by
     * trigger.
     */
    update: both(HOME, `(${GRANTS}) AND (${HOME})`),
  },
  /**
   * The Check Actor's grants and an App Actor's, its Installation's Projects (ADR 0014): the Check
   * Actor's only `project.assignments.complete`, by whoever manages the Project's definitions, as
   * saving a Process version that sets a Check to decide does (db C-4); an App's only by an
   * administrator or the System (static review B7), which revoke one, as does the App itself.
   */
  actor_grants: {
    insert: write(
      `((actor_id IN (SELECT id FROM actors WHERE kind = 'check') AND permission = 'project.assignments.complete' AND ${permitted("project.definitions.manage")}) OR (actor_id IN (SELECT id FROM actors WHERE kind = 'app') AND ${ADMINISTERS})) AND (${HOME})`,
    ),
    update: both(HOME, `(${ADMINISTERS} OR actor_id = ${ACTOR}) AND (${HOME})`),
  },
  /**
   * An Installation is found by its client id before any Actor is bound, as a session is by its
   * token, so a token request can name it (ADR 0014, section 1).
   */
  installations: {
    select: read(`${HOME} OR ${byHash("client_id", "installationClientId")}`),
    // Installed and changed by an administrator, or by the App itself submitting its own version (B7).
    insert: write(`(${ADMINISTERS}) AND (${HOME})`),
    update: both(HOME, `(${ADMINISTERS} OR actor_id = ${ACTOR}) AND (${HOME})`),
  },
  /**
   * A webhook is its owner's, a Member's or an App's, and every one an administrator's and the
   * System's; its secrets, deliveries, and their tries are read with it (static review B7).
   */
  webhooks: {
    select: read(OWN_WEBHOOK),
    insert: write(OWN_WEBHOOK),
    // Not split into USING at home and the permission in the check, as the other administration
    // writes are: an UPDATE reads its rows through the select policy too, which is this same
    // condition, so a refused change would still match no row (owner, 2026-11-07).
    update: both(OWN_WEBHOOK),
  },
  signing_secrets: {
    select: read(WEBHOOK_SECRET),
    insert: write(WEBHOOK_SECRET),
    update: both(WEBHOOK_SECRET),
  },
  /**
   * A webhook's delivery log is kept 30 days (owner 2026-10-14): the worker alone reads and deletes
   * a settled delivery last tried by then, and the tries made by then; nothing else deletes either.
   */
  webhook_deliveries: {
    select: read(`(${VISIBLE_DELIVERY}) AND (${HOME}) OR (${WORKER_DELIVERY_OLD})`),
    insert: write(`(${VISIBLE_DELIVERY}) AND (${HOME})`),
    update: both(`(${VISIBLE_DELIVERY}) AND (${HOME})`),
    delete: read(WORKER_DELIVERY_OLD),
  },
  webhook_delivery_attempts: {
    select: read(`(${VISIBLE_ATTEMPT}) AND (${HOME}) OR (${WORKER_LOG_OLD})`),
    insert: write(`(${VISIBLE_ATTEMPT}) AND (${HOME})`),
    delete: read(WORKER_LOG_OLD),
  },
  /** An access token is found by its hash before any Actor is bound. */
  installation_tokens: {
    select: read(
      `${HOME} OR ${byHash("token_hash", "installationTokenHash")} OR (${WORKER_EXPIRED})`,
    ),
    delete: read(WORKER_EXPIRED),
  },
  sessions: {
    select: read(`${HOME} OR ${byHash("token_hash", "sessionTokenHash")} OR (${WORKER_EXPIRED})`),
    delete: read(WORKER_EXPIRED),
  },
  /**
   * A connection is found by the hash of its code, its access token, or its current refresh token,
   * before any Actor is bound, as a session is by its token (ADR 0013, section 9).
   */
  oauth_grants: {
    select: read(
      `${HOME} OR ${["code_hash", "access_hash", "refresh_hash"].map((c) => byHash(c, "oauthSecretHash")).join(" OR ")}`,
    ),
  },
  /** A replaced refresh token is found by its hash alone, so its return ends its connection. */
  oauth_retired_tokens: {
    select: read(`${HOME} OR ${byHash("token_hash", "oauthSecretHash")}`),
  },
  /** A stored answer carries what the request read, so only its caller reads it again. */
  idempotency_keys: {
    select: read(`(${OWN_KEY}) OR (${WORKER_EXPIRED})`),
    update: both(OWN_KEY),
    delete: read(
      `(${OWN_KEY} AND (state = 'in_flight' OR expires_at < now())) OR (${WORKER_EXPIRED})`,
    ),
  },
  /**
   * A first open is read as its Case is, and written by the person who opened it, or by the System
   * Actor, under whose session an External Participant's link is read (2).
   */
  case_opens: {
    insert: write(`(${RECIPIENT}) AND (${PROJECTS})`),
  },
  /**
   * What became of a Draft on a Case, with no text: read as its Case is, and written once by the
   * Draft's owner as they send or discard it (wave 6; ADR 0013, section 4).
   */
  draft_outcomes: {
    insert: write(
      `created_by_actor_id = ${ACTOR} AND draft_id IN (SELECT id FROM drafts WHERE owner_actor_id = ${ACTOR} AND status IN ('sent', 'discarded')) AND (${PROJECTS})`,
    ),
  },
  /**
   * The sending of an Assignment's notice is read as its Case (the Audit package's certificate) and
   * written only as the copy of a notice the session sees sent, or a card it sees posted, by the
   * triggers on `notifications` and `chat_cards`: same id, Assignment, channel, and instant.
   */
  assignment_notices: {
    insert: write(
      `((id, assignment_id, channel, sent_at) IN (SELECT n.id, n.assignment_id, 'email', n.sent_at FROM notifications n WHERE n.sent_at IS NOT NULL) OR (id, assignment_id, channel, sent_at) IN (SELECT k.id, k.assignment_id, k.platform, k.updated_at FROM chat_cards k WHERE k.message_id IS NOT NULL)) AND (${PROJECTS})`,
    ),
  },
  /**
   * A chat account is its owner's: they read, connect, and disconnect it; an administrator reads
   * and ends any, as removing a workspace or a Member does; the System reads every one to send a
   * card and to let a verified Entra sign-in take an account back (static review, chat_identities).
   */
  chat_identities: {
    select: read(`(actor_id = ${ACTOR} OR ${ADMINISTERS} OR ${WORKER}) AND (${HOME})`),
    insert: write(`(actor_id = ${ACTOR} OR ${ADMINISTERS}) AND (${HOME})`),
    update: both(`(actor_id = ${ACTOR} OR ${ADMINISTERS} OR ${WORKER}) AND (${HOME})`),
  },
  /** Before a session is bound, an event is written under its Organization's System Actor. */
  audit_events: {
    insert: write(
      `${HOME} OR (${ACTOR} IS NULL AND organization_id = ${ORGANIZATION} AND created_by_actor_id = ${systemActorOf(ORGANIZATION)})`,
    ),
  },
  /**
   * Read as the nullable-Project class, a Case's events as its Case, and an Audit package's with no
   * Case only where the package is read (C7b); the worker reads events across Organizations. An
   * event about a row with a reader rule of its own is read with that row (ADR 0011,
   * `eventSubjectRules`): a Document, a Document's Version, a Record, or a Comment only where it is read, and a View's only by its owner unless it is or was
   * shared, which its payload says, since a deleted View has no row left to read; an inbox event's
   * only by the Member whose inbox it is, whom its payload names, as their notices and inbox state
   * are read (ADR 0012); the event's writer reads it too, but an inbox event, which a notice's is
   * written as the System Actor so its writer never learns who was told.
   */
  events: {
    // The subject rule once, before its three scopes (db C-10): written beside each, its subqueries
    // were planned three times over, 264 InitPlans and 15 scans of cases for one poll of the feed.
    select: read(
      `(${EVENT_SUBJECT}) AND (${ownedNullable(`(case_id IS NULL AND (type NOT LIKE 'audit\\_package.%' OR subject_id IN (SELECT id FROM audit_packages))) OR ${OWN}`)}) OR ${WORKER}`,
    ),
  },
  /**
   * A comment is deleted by its author, or by whoever manages its Project (Slack's and Linear's
   * administrators delete others' messages), and records who deleted it.
   */
  comments: {
    select: read(ownedNullable(CASE_OR_RECORD)),
    update: both(
      `(${COMMENT_DELETER}) AND (${NULLABLE_READ})`,
      `(${COMMENT_DELETER}) AND deleted_by_actor_id = ${ACTOR} AND (${NULLABLE_WRITE})`,
    ),
  },
  /**
   * A Comment's versions are read as it is, and written by its author alone, on its subject, while
   * it lives. The subject is matched by its id, since a Case and a Record never share one, so the
   * subquery reads no column of the new row and is planned once per statement.
   */
  comment_versions: {
    select: read(ownedNullable(CASE_OR_RECORD)),
    insert: write(
      `${CREATED} AND (comment_id, COALESCE(case_id, record_id)) IN (SELECT c.id, COALESCE(c.case_id, c.record_id) FROM comments c WHERE c.author_actor_id = ${ACTOR} AND c.deleted_at IS NULL) AND (${NULLABLE_WRITE})`,
    ),
  },
  /**
   * A thread is resolved or reopened by anyone who may write on its subject, on its first comment
   * alone, and read as its Comment is (wave 7, CMP-6).
   */
  comment_resolutions: {
    select: read(ownedNullable(CASE_OR_RECORD)),
    insert: write(
      `${CREATED} AND (comment_id, COALESCE(case_id, record_id)) IN (SELECT c.id, COALESCE(c.case_id, c.record_id) FROM comments c WHERE c.parent_comment_id IS NULL) AND (${NULLABLE_WRITE})`,
    ),
  },
  /**
   * A read marker is its Member's alone; the send job, which runs as its Organization's System
   * Actor, reads it to drop a notice already read.
   */
  case_reads: {
    select: read(`(${OWN_KEY}) OR (${SYSTEM_ACTOR})`),
    insert: write(OWN_IN_PROJECT),
    update: both(OWN_IN_PROJECT),
  },
  /**
   * An inbox group's state is its Member's alone, as a read marker is; the job that ends a snooze,
   * which runs as its Organization's System Actor, reads it and stamps when the snooze ended.
   */
  inbox_states: {
    select: read(`(${OWN_KEY}) OR (${SYSTEM_ACTOR})`),
    insert: write(OWN_NULLABLE_PROJECT),
    update: both(
      `(${OWN_NULLABLE_PROJECT}) OR (${SYSTEM_ACTOR})`,
      `(${OWN_NULLABLE_PROJECT}) OR (${SYSTEM_ACTOR})`,
    ),
  },
  /**
   * A Follow is its Member's alone; the System Actor, which tells a Case's followers of a decision
   * or a comment, reads it.
   */
  case_follows: {
    select: read(`(${OWN_KEY}) OR (${SYSTEM_ACTOR})`),
    insert: write(OWN_IN_PROJECT),
    update: both(OWN_IN_PROJECT),
  },
  /**
   * A reminder about a Case is its Member's alone, on a Case they read; the self-reminder job, as
   * the System Actor, reads it and deletes it when its time comes (wave 7, IW-7).
   */
  case_reminders: {
    select: read(`(${OWN_KEY}) OR (${SYSTEM_ACTOR})`),
    insert: write(OWN_IN_PROJECT),
    update: both(OWN_IN_PROJECT),
    delete: read(`(${OWN_KEY}) OR (${SYSTEM_ACTOR})`),
  },
  /**
   * A query run is read by its runner, and by whoever reads every Case of its Project, in the home
   * Organization; each person keeps only their own (wave 6, slice V2).
   */
  query_runs: {
    select: read(owned(`actor_id = ${ACTOR} AND (${HOME})`)),
    insert: write(`actor_id = ${ACTOR} AND (${HOME}) AND (${PROJECTS})`),
  },
  /** A reader's own display of a list is theirs alone, in a Project they read (wave 6). */
  view_preferences: {
    select: read(OWN_IN_PROJECT),
    insert: write(OWN_IN_PROJECT),
    update: both(OWN_IN_PROJECT),
    delete: read(OWN_IN_PROJECT),
  },
  /**
   * A reader's favorite View is theirs alone, in a Project they read; the System Actor reads and removes the
   * favorites of a View deleted or made private (wave 6).
   */
  view_favorites: {
    select: read(`(${OWN_IN_PROJECT}) OR (${SYSTEM_ACTOR})`),
    insert: write(OWN_IN_PROJECT),
    update: both(OWN_IN_PROJECT),
    delete: read(`(${OWN_IN_PROJECT}) OR (${SYSTEM_ACTOR})`),
  },
  /**
   * A reader's subscription to a View is theirs alone, in a Project they read; the System Actor, which
   * judges each change against it, reads it (wave 6).
   */
  view_subscriptions: {
    select: read(`(${OWN_IN_PROJECT}) OR (${SYSTEM_ACTOR})`),
    insert: write(OWN_IN_PROJECT),
    // Its reader turns status changes on or off (`status_changes`).
    update: both(OWN_IN_PROJECT),
    delete: read(`(${OWN_IN_PROJECT}) OR (${SYSTEM_ACTOR})`),
  },
  /** A pinned View's tab is read with its View; written as `TAB_CHANGE` says (wave 6). */
  view_tabs: {
    select: read(`view_id IN (SELECT id FROM views) AND (${PROJECTS})`),
    insert: write(TAB_CHANGE),
    update: both(TAB_CHANGE),
    delete: read(TAB_CHANGE),
  },
  /**
   * A Draft is its owner's alone (ADR 0013, section 4); an administrator reads the one Draft the
   * audit read names, after the service recorded the opening (ADR 0013, section 6).
   */
  drafts: {
    select: read(
      `(owner_actor_id = ${ACTOR} OR (id::text = ${setting("draftAuditId")} AND ${memberHolds("org.audit.read")})) AND (${HOME})`,
    ),
    insert: write(`owner_actor_id = ${ACTOR} AND (${HOME})`),
    update: both(`owner_actor_id = ${ACTOR} AND (${HOME})`),
  },
  /**
   * The assistant's conversations are their owner's alone, an administrator and the System
   * included (ADR 0013, section 2); never part of a Case or an Audit package.
   */
  conversations: {
    select: read(`owner_actor_id = ${ACTOR} AND (${HOME})`),
    insert: write(`owner_actor_id = ${ACTOR} AND (${HOME})`),
    update: both(`owner_actor_id = ${ACTOR} AND (${HOME})`),
  },
  /**
   * A case brief is its owner's alone, as the Draft it holds is (ADR 0018, section 7): never an
   * administrator's or the System's; the System's job writes it as the person it is for.
   */
  case_briefs: {
    select: read(`owner_actor_id = ${ACTOR} AND (${HOME})`),
    insert: write(`owner_actor_id = ${ACTOR} AND created_by_actor_id = ${ACTOR} AND (${HOME})`),
    update: both(`owner_actor_id = ${ACTOR} AND created_by_actor_id = ${ACTOR} AND (${HOME})`),
  },
  /** Read and written with their conversation, by its owner alone. */
  conversation_turns: {
    select: read(`conversation_id IN (SELECT id FROM conversations) AND (${HOME})`),
    insert: write(
      `created_by_actor_id = ${ACTOR} AND conversation_id IN (SELECT id FROM conversations) AND (${HOME})`,
    ),
    update: both(
      `created_by_actor_id = ${ACTOR} AND conversation_id IN (SELECT id FROM conversations) AND (${HOME})`,
    ),
  },
  /** Read with its Draft, written by its owner. */
  draft_events: {
    select: read(`draft_id IN (SELECT id FROM drafts) AND (${HOME})`),
    insert: write(`actor_id = ${ACTOR} AND draft_id IN (SELECT id FROM drafts) AND (${HOME})`),
  },
  /**
   * The Organization's and Projects' rules are read by every Member; a person's own only by them.
   * Each is written only at a layer its writer manages, as the service checks first (ADR 0013,
   * section 9), so a session the service did not check cannot loosen them (wave 5 fix phase, DB1).
   */
  permission_rules: {
    select: read(`(layer <> 'person' OR owner_actor_id = ${ACTOR}) AND (${HOME})`),
    insert: write(`(${RULE_WRITER}) AND (${HOME})`),
  },
  permission_modes: {
    select: read(`(layer <> 'person' OR owner_actor_id = ${ACTOR}) AND (${HOME})`),
    insert: write(`(${RULE_WRITER}) AND (${HOME})`),
    update: both(`(${RULE_WRITER}) AND (${HOME})`),
    delete: read(`(${RULE_WRITER}) AND (${HOME})`),
  },
  /**
   * Unsent words are their writer's alone, the System Actor's jobs included: written only about a
   * case, Record, Process, Form, or Policy the writer reads (a Process for an intake form not yet sent, and a
   * Process, Form, or Policy for an editor's unsaved draft of its next version, wave 7);
   * the worker reads a row 30 days after it last changed, and nothing sooner (wave 4), in every
   * Organization so the purge can list the due ones, and deletes it only in its own Organization's
   * session (quality sweep, db C-1).
   */
  unsent_texts: {
    select: read(`(${OWN_KEY}) OR (${UNSENT_STALE})`),
    insert: write(`actor_id = ${ACTOR} AND ${UNSENT_SUBJECT} AND (${HOME})`),
    update: both(OWN_KEY, `actor_id = ${ACTOR} AND ${UNSENT_SUBJECT} AND (${HOME})`),
    delete: read(`(${OWN_KEY}) OR (${UNSENT_STALE} AND (${HOME}))`),
  },
  /**
   * How a Member hears of each kind of notice is theirs alone; the System Actor, which records each
   * notice and sends the daily summary, reads it to hold or drop a notice.
   */
  notification_preferences: {
    select: read(`(${OWN_KEY}) OR (${SYSTEM_ACTOR})`),
    insert: write(OWN_KEY),
    update: both(OWN_KEY),
  },
  /**
   * An emailed link is read with its Assignment, so a command that closes an Assignment revokes
   * its links; it is redeemed by its hash; only the worker deletes, and only expired rows.
   */
  magic_links: {
    select: read(
      `${owned("assignment_id IN (SELECT id FROM assignments)")} OR ${byHash("token_hash", "magicLinkHash")} OR (${WORKER_EXPIRED})`,
    ),
    delete: read(WORKER_EXPIRED),
  },
  /** The participants trigger reads its Case before the starter's row exists. */
  cases: { select: read(owned(`${CREATED} OR ${ownCase("id")}`)) },
  /**
   * A session reads its own participant rows, and the System Actor every one, to tell a Case's
   * followers; only the participants trigger writes one.
   */
  case_participants: {
    select: read(`(actor_id = ${ACTOR} AND (${HOME})) OR (${SYSTEM_ACTOR})`),
    insert: write(`pg_trigger_depth() > 0 AND (${HOME})`),
  },
  /** A Record is read by its creator and with the Cases it is the subject of. */
  records: {
    select: read(ownedNullable(`${CREATED} OR id IN (SELECT record_id FROM cases)`)),
  },
  attribute_values: { select: read(ownedNullable(CASE_OR_RECORD)) },
  /**
   * An import holds a copy of its file (wave 7, OR-7, review B4): read and written by the person
   * who imported it, and by those who may import into its Project and read every record there, or
   * for an Organization's object hold both across the Organization; the System Actor, which
   * exports it, reads it; the worker empties and deletes old ones.
   */
  import_jobs: {
    select: read(`(${IMPORT_READER}) OR ${WORKER}`),
    insert: write(`${CREATED} AND (${NULLABLE_WRITE})`),
    update: both(`(${IMPORT_READER}) OR ${WORKER}`, `(${NULLABLE_WRITE}) OR ${WORKER}`),
    // A draft untouched for 30 days goes, and one its importer discarded a day ago (owner).
    delete: read(
      `(${WORKER_STALE} AND status = 'draft') OR (${WORKER} AND status = 'draft' AND discarded_at < now() - interval '1 day')`,
    ),
  },
  /**
   * A notice is read by its recipient alone, while they read its Case, and by the System Actor,
   * which records and sends notices and alone writes one; nobody else learns who was told (ADR 0012).
   */
  notifications: {
    insert: write(`(${SYSTEM_ACTOR}) AND (${NULLABLE_WRITE})`),
    select: read(`(${RECIPIENT}) AND (${ownedNullable(`case_id IS NULL OR ${OWN}`)})`),
  },
  /**
   * A Document is read by its creator, with the Evidence that cites it, and, for a frozen page's,
   * with its page (ADR 0016, section 5).
   */
  documents: {
    select: read(
      ownedNullable(
        `${CREATED} OR id IN (SELECT document_id FROM evidence WHERE document_id IS NOT NULL) OR id IN (SELECT document_id FROM pages WHERE document_id IS NOT NULL)`,
      ),
    ),
  },
  /** A page's revision is written by its writer as themselves, on a page they read. */
  page_revisions: {
    insert: write(`${CREATED} AND page_id IN (SELECT id FROM pages) AND (${PROJECTS})`),
  },
  /**
   * A reference is read as its text: a page's and a reason's as their Case, a Comment's as the
   * Comment's Case or Record; written by the writer of that text (ADR 0016, section 2).
   */
  text_references: {
    select: read(ownedNullable(CASE_OR_RECORD)),
    insert: write(`${CREATED} AND (${NULLABLE_WRITE})`),
  },
  /** Every Version of a readable Document. */
  document_versions: {
    select: read(ownedNullable("document_id IN (SELECT id FROM documents)")),
  },
  renditions: {
    select: read(ownedNullable("document_version_id IN (SELECT id FROM document_versions)")),
  },
  /**
   * A run with a Case is read as its Case is; a run without one by the Actor who asked for it alone,
   * whatever else they read, so a run is written as the session's Actor only
   * (docs/assisted-submission.md, The run record), or as the System Actor, which runs an External
   * Participant's Checks under its own session (2).
   */
  check_runs: {
    select: read(
      `(case_id IS NOT NULL AND (${READ_ALL}) AND (${PROJECTS})) OR ((${OWN}) AND (${PROJECTS})) OR (case_id IS NULL AND ${CREATED} AND (${PROJECTS}))`,
    ),
    insert: write(`(${CREATED} OR (${SYSTEM_ACTOR})) AND (${PROJECTS})`),
  },
  /**
   * A package is read with its Case, and by its requester whatever Cases they read; one of several
   * Cases, which has none, only by its requester and holders of read_all (C7b). Before any Actor is bound, a request that names a package hash reads the ready packages with
   * that hash alone, which carry their case numbers, so anyone holding a package can check OfRecord
   * issued it (docs/security.md, Verifying a package); no other table widens, so no Case read pays
   * for it.
   */
  audit_packages: {
    select: read(
      `${owned(OWN)} OR (${CREATED} AND (${PROJECTS})) OR (${byHash("package_hash", "auditPackageHash")} AND status = 'ready')`,
    ),
  },
  /** The Cases a package of several names, read as the package is. */
  audit_package_cases: {
    select: read(`audit_package_id IN (SELECT id FROM audit_packages) AND (${PROJECTS})`),
  },
  /**
   * A package's archive timestamps, read as the package is; the worker reads every one, to find
   * those whose authority certificate nears its end.
   */
  audit_package_renewals: {
    select: read(
      `(audit_package_id IN (SELECT id FROM audit_packages) AND (${PROJECTS})) OR ${WORKER}`,
    ),
  },
  /**
   * A delegation is read across its Project, and made and revoked by its delegator or by whoever
   * manages the Project's assignments, who never makes themselves delegate (2).
   */
  delegations: {
    insert: write(DELEGATION_MAKER),
    update: both(DELEGATOR),
  },
  /**
   * A Project's single audit watch is read across its Project, the System's bound session included,
   * and set, changed, and turned off by whoever manages the Project (2).
   */
  project_audit_watches: {
    insert: write(PROJECT_MANAGER),
    update: both(PROJECT_MANAGER),
    delete: read(PROJECT_MANAGER),
  },
  /** A response is read by its submitter, with the Evidence that cites it, and as a Case's intake. */
  form_responses: {
    select: read(
      owned(
        `${CREATED} OR id IN (SELECT form_response_id FROM evidence WHERE form_response_id IS NOT NULL) OR id IN (SELECT intake_form_response_id FROM cases WHERE intake_form_response_id IS NOT NULL)`,
      ),
    ),
  },
  /** A legal hold: placed, read, and released by records officers (wave 6, slice F). */
  legal_holds: {
    select: read(RECORDS_OFFICER),
    insert: write(`${holds("org.records.manage")} AND ${CREATED} AND (${HOME})`),
    update: both(RECORDS_OFFICER),
  },
  /**
   * An export of the organization or its audit log (wave 7): read by its requester and by auditors
   * of the Organization, asked for by an auditor in their own name, and moved on by the System or
   * its requester, never another auditor (wave 7 review S7).
   */
  exports: {
    select: read(`(${CREATED} OR ${holds("org.audit.read")}) AND (${HOME})`),
    // A list export is asked for by anyone who reads the list, in their own name (wave 7, RL-1);
    // whether they read it is the operation's, which reads it as them.
    insert: write(`(${holds("org.audit.read")} OR ${LIST_EXPORT}) AND ${CREATED} AND (${HOME})`),
    // Moved on by the System alone, or by its requester's own request; no other auditor's session.
    // A list export only by the System, which builds, fails, and expires it (second review N6).
    update: both(
      `((${SYSTEM_ACTOR}) AND (${holds("org.audit.read")} OR ${LIST_EXPORT}) OR ${CREATED} AND NOT (${LIST_EXPORT}) AND ${holds("org.audit.read")}) AND (${HOME})`,
    ),
  },
  /** An export: written by the records functions alone, read by records officers and auditors. */
  hold_exports: {
    select: read(RECORDS_READER),
    insert: write(NOBODY),
    update: both(`file_id IS NULL AND ${RECORDS_OFFICER}`, RECORDS_OFFICER),
  },
  /** What the disposal job removed: written by the records functions, read by records officers and auditors. */
  disposals: { select: read(RECORDS_READER), insert: write(NOBODY) },
  /** Earlier words a hold kept: written and read by the records functions alone. */
  held_copies: { select: read(NOBODY), insert: write(NOBODY) },
};

/**
 * The records role, `ofrecord_records` (wave 6 fix, static review DB-2 to DB-4; ADR 0018,
 * section 8): no login, no inheritance, no bypass of row security, the owner of the records
 * functions alone and of no table. Judging a legal hold reads material no single session may, so
 * those functions run as this role, and on each table below it holds one more policy of its own,
 * `TO ofrecord_records`, bound to the session's Organization. No variable opens it: `ofrecord_app`
 * is never this role and cannot become it, and inside one of the functions the bound still holds,
 * so no answer is about another Organization. An unbound session sees nothing through it, and every
 * deletion path then refuses or skips (the hold check fails closed). It reads the tables
 * `recordsReads` lists, under the caller's own policies besides, since a policy's subqueries run
 * with the reader's privileges.
 */
export const RECORDS_ROLE = "ofrecord_records";
const RECORDS_BOUND = "organization_id = (SELECT session_organization_id())";

export interface RecordsAccess {
  commands: readonly Command[];
  /** The columns its UPDATE may change. */
  updateColumns?: readonly string[];
  /** The columns it may read, where it reads a lookup and not the row (`recordsReads`). */
  readColumns?: readonly string[];
  /** Its read, where it is not the session's Organization: a lookup a records function scopes itself. */
  using?: string;
}

/** A setting only a records function sets, for its own lookup, and clears before it answers. */
const recordsSetting = (name: string) => `NULLIF(current_setting('app.records_${name}', true), '')`;
/**
 * The live rows of one chat platform's tenant, as `chat_workspace_organization` and
 * `chat_account_members` look them up for a pasted case link (wave 7, CMP-7; review N2): the
 * functions set the platform, tenant, and person, answer only ids, and clear them again.
 */
const CHAT_LOOKUP = `revoked_at IS NULL AND platform = ${recordsSetting("chat_platform")} AND tenant_id = ${recordsSetting("chat_tenant")}`;

export const recordsAccess: Partial<Record<TableName, RecordsAccess>> = {
  legal_holds: { commands: ["select"] },
  organization_settings: { commands: ["select"] },
  meetings: { commands: ["select"] },
  meeting_cases: { commands: ["select"] },
  meeting_attendees: { commands: ["select"] },
  /** Disposal deletes a transcript; redaction clears a segment's words. */
  transcript_segments: {
    commands: ["select", "update", "delete"],
    updateColumns: ["text", "redacted_at"],
  },
  /** Disposal deletes notes their writer deleted. */
  personal_notes: { commands: ["select", "delete"] },
  unsent_texts: { commands: ["select"] },
  context_items: { commands: ["select"] },
  context_links: { commands: ["select"] },
  pages: { commands: ["select"] },
  page_revisions: { commands: ["select"] },
  text_references: { commands: ["select"] },
  hold_exports: { commands: ["insert"] },
  disposals: { commands: ["select", "insert"] },
  held_copies: { commands: ["select", "insert"] },
  /** A pasted case link's Organization, by its workspace (CMP-7); never its sealed token. */
  chat_workspaces: {
    commands: ["select"],
    using: CHAT_LOOKUP,
    readColumns: ["organization_id", "platform", "tenant_id", "revoked_at"],
  },
  /**
   * The Organizations holding an OAuth refresh grace past its 30 seconds, for the worker's purge
   * (`oauth_grace_due`, review N4); never a token, a hash, or the sealed pair.
   */
  oauth_grants: {
    commands: ["select"],
    using: "grace_until < now()",
    readColumns: ["organization_id", "grace_until"],
  },
  /** A pasted case link's Members, by the account that pasted it (CMP-7). */
  chat_identities: {
    commands: ["select"],
    using: `${CHAT_LOOKUP} AND user_id = ${recordsSetting("chat_user")}`,
  },
};

/**
 * The tables the records role reads (quality sweep, db C-14), and nothing else: what the records
 * functions read; what the session functions their policies call read, as that role; and every
 * table a policy that applies to it reads in turn, for the commands it runs, since a policy's
 * subqueries run with the reader's privileges. grants.test.ts fails a policy that reads past it.
 * So the role every hold check runs as never reads a session, a token, or a secret.
 */
export const recordsReads: readonly TableName[] = [
  // The records functions'.
  "cases",
  "chat_identities",
  "chat_workspaces",
  "context_items",
  "context_links",
  "disposals",
  "held_copies",
  "legal_holds",
  "meeting_attendees",
  "meeting_cases",
  "meetings",
  "oauth_grants",
  "organization_settings",
  "organizations",
  "page_revisions",
  "pages",
  "personal_notes",
  "text_references",
  "transcript_segments",
  "unsent_texts",
  // The session functions' (grants.test.ts reads their bodies, to the end of their calls).
  "actor_grants",
  "actors",
  "case_participants",
  "members",
  "projects",
  "role_grants",
  "roles",
  // Their policies'.
  "records",
];

/** The records role's policy for one command: the session's Organization, whatever the command. */
function recordsPolicy(command: Command, table?: TableName): PolicySpec {
  if (command === "insert") return write(RECORDS_BOUND);
  if (command === "update") return both(RECORDS_BOUND);
  return read((table && recordsAccess[table]?.using) ?? RECORDS_BOUND);
}

/** One CREATE POLICY per command the records role runs, named `{table}_records_{command}`. */
function renderRecordsPolicies(table: TableName): string[] {
  return (recordsAccess[table]?.commands ?? []).map((command) =>
    renderPolicy(
      table,
      `${table}_records_${command}`,
      command,
      recordsPolicy(command, table),
      RECORDS_ROLE,
    ),
  );
}

/**
 * What the records role holds on a table: SELECT on what `recordsReads` lists, only its lookup's
 * columns where `readColumns` names them, and the writes `recordsAccess` names.
 */
function renderRecordsGrants(table: TableName): string[] {
  const access = recordsAccess[table];
  const reads = recordsReads.includes(table);
  const writes = (access?.commands ?? [])
    .filter((c) => c === "insert" || c === "delete")
    .map((c) => c.toUpperCase());
  const out: string[] = [];
  if (reads && access?.readColumns)
    out.push(`GRANT SELECT (${access.readColumns.join(", ")}) ON "${table}" TO ${RECORDS_ROLE};`);
  const whole = [...(reads && !access?.readColumns ? ["SELECT"] : []), ...writes];
  if (whole.length) out.push(`GRANT ${whole.join(", ")} ON "${table}" TO ${RECORDS_ROLE};`);
  if (access?.updateColumns?.length)
    out.push(`GRANT UPDATE (${access.updateColumns.join(", ")}) ON "${table}" TO ${RECORDS_ROLE};`);
  return out;
}

/** The class of `table` as grants.ts names it, as rendered here. */
export function classPolicy(table: TableName): TablePolicies {
  return classPolicies[tableGrants[table].policy];
}

/**
 * The commands a table carries a policy for everyone for: SELECT and INSERT always, UPDATE and
 * DELETE as granted to `ofrecord_app`. What only the records role runs is its own policy.
 */
export function policyCommands(table: TableName): Command[] {
  return [
    "select",
    "insert",
    ...(grantShape(table).appendOnly ? [] : (["update"] as const)),
    ...(tableGrants[table].delete ? (["delete"] as const) : []),
  ];
}

export function tablePolicies(table: TableName): TablePolicies {
  const base = classPolicy(table);
  const extras = policyExtras[table] ?? {};
  const out: TablePolicies = {};
  for (const command of policyCommands(table)) {
    const spec = extras[command] ?? base[command];
    if (!spec) throw new Error(`${table} has no ${command} policy`);
    out[command] = spec;
  }
  return out;
}

/** One CREATE POLICY per command, named `{table}_{command}`, for everyone unless a role is named. */
function renderPolicy(
  table: string,
  name: string,
  command: Command,
  spec: PolicySpec,
  role?: string,
) {
  const to = role ? ` TO ${role}` : "";
  const using = spec.using ? ` USING (${spec.using})` : "";
  const check = spec.check ? ` WITH CHECK (${spec.check})` : "";
  return `CREATE POLICY "${name}" ON "${table}" FOR ${command.toUpperCase()}${to}${using}${check};`;
}

function renderPolicies(table: TableName): string[] {
  return Object.entries(tablePolicies(table)).map(([command, spec]) =>
    renderPolicy(table, `${table}_${command}`, command as Command, spec),
  );
}

interface GrantShape {
  /** Table-level privileges of `ofrecord_app`; UPDATE is never among them. */
  table: string[];
  /** The columns `ofrecord_app` may update. */
  updateColumns: string[];
  /** No column may be updated. */
  appendOnly: boolean;
}

/** What `TableGrant.update` and `delete` grant; the one reading of `update`. */
export function grantShape(table: TableName): GrantShape {
  const g: TableGrant = tableGrants[table];
  return {
    table: ["SELECT", "INSERT", ...(g.delete ? ["DELETE"] : [])],
    updateColumns: [...g.update],
    appendOnly: g.update.length === 0,
  };
}

/** Tables no row of which may be updated or deleted. */
export const appendOnlyTables = tableNames.filter(
  (t) => grantShape(t).appendOnly && !tableGrants[t].delete,
);

/**
 * A column grant follows a REVOKE UPDATE, which revokes UPDATE on the table and every column, so
 * the columns granted are exactly the list. Append-only tables also carry the explicit REVOKE an
 * auditor looks for.
 */
function renderGrants(table: TableName): string[] {
  const shape = grantShape(table);
  const grant = `GRANT ${shape.table.join(", ")} ON "${table}" TO ofrecord_app;`;
  const out = shape.appendOnly
    ? [grant]
    : [
        `REVOKE UPDATE ON "${table}" FROM ofrecord_app;`,
        grant,
        `GRANT UPDATE (${shape.updateColumns.join(", ")}) ON "${table}" TO ofrecord_app;`,
      ];
  if (appendOnlyTables.includes(table)) {
    out.push(`REVOKE UPDATE, DELETE ON "${table}" FROM ofrecord_app;`);
  }
  return out;
}

/**
 * One owner of a row: the column naming it, the owner's table, the label its messages use, and,
 * for an owner that may be the Organization's, `orOrganization`: the row is then in the owner's
 * Project, or in any Project of its Organization when the owner is in none.
 */
export type OwnerScope = readonly [
  column: string,
  table: string,
  label: string,
  orOrganization?: true,
];

/**
 * The owner-scope trigger's owners for each table. Every non-null owner column is checked: the
 * row's Organization and Project must be its owner's, and so must the Case and the Record it
 * copies (`case_id`, `record_id`) where the owner has one too; all null passes.
 */
export const ownerScopes: Partial<Record<TableName, readonly OwnerScope[]>> = {
  records: [["object_id", "objects", "object"]],
  attributes: [
    ["object_id", "objects", "object"],
    ["process_id", "processes", "process"],
  ],
  process_versions: [["process_id", "processes", "process"]],
  form_versions: [["form_id", "forms", "form"]],
  policy_versions: [["policy_id", "policies", "policy"]],
  document_versions: [["document_id", "documents", "document"]],
  renditions: [["document_version_id", "document_versions", "version"]],
  cases: [["process_id", "processes", "process"]],
  project_audit_watches: [["process_id", "processes", "process"]],
  case_participants: [["case_id", "cases", "case"]],
  case_history: [["case_id", "cases", "case"]],
  case_requirements: [["case_id", "cases", "case"]],
  assignments: [["case_id", "cases", "case"]],
  decisions: [["case_id", "cases", "case"]],
  evidence: [
    ["case_id", "cases", "case"],
    // A Case cites only a Document of its own Project or of the Organization (the owner's delegate,
    // 2026-11-07).
    ["document_id", "documents", "document", true],
  ],
  attribute_values: [
    ["record_id", "records", "record"],
    ["case_id", "cases", "case"],
  ],
  comments: [
    ["case_id", "cases", "case"],
    ["record_id", "records", "record"],
  ],
  comment_versions: [["comment_id", "comments", "comment"]],
  comment_resolutions: [["comment_id", "comments", "comment"]],
  case_reads: [["case_id", "cases", "case"]],
  inbox_states: [["case_id", "cases", "case"]],
  case_follows: [["case_id", "cases", "case"]],
  case_reminders: [["case_id", "cases", "case"]],
  notifications: [
    ["assignment_id", "assignments", "assignment"],
    ["case_id", "cases", "case"],
  ],
  magic_links: [["assignment_id", "assignments", "assignment"]],
  drafts: [["case_id", "cases", "case"]],
  case_briefs: [["case_id", "cases", "case"]],
  pages: [["case_id", "cases", "case"]],
  page_revisions: [["page_id", "pages", "page"]],
  text_references: [
    ["case_id", "cases", "case"],
    ["record_id", "records", "record"],
  ],
  unsent_texts: [
    ["case_id", "cases", "case"],
    ["record_id", "records", "record"],
    ["process_id", "processes", "process"],
    ["form_id", "forms", "form"],
    ["policy_id", "policies", "policy"],
    ["object_id", "objects", "object"],
  ],
  delivery_failures: [
    ["case_id", "cases", "case"],
    ["assignment_id", "assignments", "assignment"],
  ],
  access_codes: [["case_id", "cases", "case"]],
  pending_uploads: [["document_id", "documents", "document"]],
  /** A tab is in its View's Project; its page's Record may be the Organization's, as a Party's is. */
  view_tabs: [["view_id", "views", "view"]],
  view_favorites: [["view_id", "views", "view"]],
  view_subscriptions: [["view_id", "views", "view"]],
  /** A records View in a Project may list an Organization Object, as a Party is (views/index.ts). */
  views: [
    ["process_id", "processes", "process"],
    ["object_id", "objects", "object", true],
  ],
  object_namings: [["object_id", "objects", "object"]],
  audit_packages: [["case_id", "cases", "case"]],
  audit_package_cases: [["case_id", "cases", "case"]],
  check_runs: [
    ["case_id", "cases", "case"],
    ["process_id", "processes", "process"],
  ],
  events: [["case_id", "cases", "case"]],
  chat_cards: [
    ["case_id", "cases", "case"],
    ["assignment_id", "assignments", "assignment"],
  ],
  chat_interactions: [
    ["case_id", "cases", "case"],
    ["chat_card_id", "chat_cards", "card"],
  ],
  case_callbacks: [["case_id", "cases", "case"]],
  case_opens: [
    ["case_id", "cases", "case"],
    // A Case cites only a Document of its own Project or of the Organization (the owner's delegate,
    // 2026-11-07).
    ["document_id", "documents", "document", true],
  ],
  draft_outcomes: [["case_id", "cases", "case"]],
  assignment_notices: [
    ["case_id", "cases", "case"],
    ["assignment_id", "assignments", "assignment"],
  ],
  meeting_cases: [
    ["meeting_id", "meetings", "meeting"],
    ["case_id", "cases", "case"],
  ],
  // Not the item: a second person's tie names an item they cannot read yet, whose id is its key's.
  context_links: [["case_id", "cases", "case"]],
  meeting_attendees: [["meeting_id", "meetings", "meeting"]],
  meeting_consent_events: [["meeting_id", "meetings", "meeting"]],
  transcript_segments: [["meeting_id", "meetings", "meeting"]],
  personal_notes: [["meeting_id", "meetings", "meeting"]],
  platform_summaries: [["meeting_id", "meetings", "meeting"]],
  platform_subscriptions: [["meeting_id", "meetings", "meeting"]],
};

/** The columns whose change re-checks a table's owner scope, where not every update need. */
const ownerScopeColumns: Partial<Record<TableName, readonly string[]>> = {
  records: ["object_id", "organization_id", "project_id"],
};

/**
 * Tables whose owner scope is checked once a statement by a hand-written trigger, over the
 * statement's new rows, not once a row by `enforce_owner_scope`: `attribute_values`, which an
 * import writes by the hundred thousand (`attribute_values_check_scope`, `sql/guards.sql`).
 */
const statementScoped: readonly TableName[] = ["attribute_values"];

/**
 * The columns grants.ts names for a guard, each one the table has: a name it lacks would be read
 * as null and guard nothing, so the render refuses it (review S4).
 */
export function columnsOf(
  table: TableName,
  names: readonly string[],
  list: "freeze" | "setOnce",
): readonly string[] {
  const have = new Set(tableConfig(table).columns.map((c) => c.name));
  const missing = names.find((n) => !have.has(n));
  if (missing !== undefined)
    throw new Error(`grants.ts names ${table}.${missing} in ${list}, a column ${table} lacks.`);
  return names;
}

/**
 * Standard triggers: the owner scope when the table has an owner, the append-only guard when it is
 * append-only, the frozen columns when grants.ts freezes it, the set-once columns when it names
 * them, `updated_at` when it has the column.
 */
function renderTriggers(table: TableName): string[] {
  const out: string[] = [];
  const quoted = (args: readonly string[]) => args.map((a) => `'${a}'`).join(", ");
  const scopes = ownerScopes[table];
  if (scopes && !statementScoped.includes(table)) {
    // A table touched often (a Record, by its values' trigger) checks its scope only when an owner
    // column changes (records-lists review S6).
    const of = ownerScopeColumns[table];
    const on = of ? `INSERT OR UPDATE OF ${of.join(", ")}` : "INSERT OR UPDATE";
    // Four arguments an owner: its column, table and label, and whether it may be the Organization's.
    const args = scopes.flatMap(([column, owner, label, orOrganization]) => [
      column,
      owner,
      label,
      orOrganization ? "or_organization" : "same",
    ]);
    out.push(
      `CREATE TRIGGER ${table}_owner_scope BEFORE ${on} ON "${table}" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope(${quoted(args)});`,
    );
  }
  if (appendOnlyTables.includes(table)) {
    out.push(
      `CREATE TRIGGER ${table}_append_only BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION guard_append_only();`,
      `CREATE TRIGGER ${table}_no_truncate BEFORE TRUNCATE ON "${table}" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();`,
    );
  }
  const { freeze, setOnce }: TableGrant = tableGrants[table];
  if (freeze) {
    out.push(
      `CREATE TRIGGER ${table}_frozen_columns BEFORE UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns(${quoted([...grantShape(table).updateColumns, ...columnsOf(table, freeze, "freeze")])});`,
    );
  }
  if (setOnce) {
    out.push(
      `CREATE TRIGGER ${table}_set_once BEFORE UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION guard_set_once(${quoted(columnsOf(table, setOnce, "setOnce"))});`,
    );
  }
  if (hasUpdatedAt(table)) {
    out.push(
      `CREATE TRIGGER ${table}_set_updated_at BEFORE UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION set_updated_at();`,
    );
  }
  return out;
}

/** Everything a custom migration writes for a new table but its hand-written guards, one statement per line. */
export function renderSql(table: TableName): string {
  return [
    `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`,
    ...renderPolicies(table),
    ...renderRecordsPolicies(table),
    ...renderGrants(table),
    ...renderRecordsGrants(table),
    ...renderTriggers(table),
  ]
    .map((s) => `${s}--> statement-breakpoint`)
    .join("\n");
}
