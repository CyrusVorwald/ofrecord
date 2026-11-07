import { type TableName, tableGrants } from "../grants.ts";
import { eventSubjectRules, fileReferences } from "../policies.ts";
import type { SeededRow } from "./fixture.ts";

/**
 * The event kinds read through their subject's own rule, written here independently of the
 * policy's `eventSubjectRules`; policies.test.ts holds the two lists equal both ways, so a kind moved
 * to its scope's readers, or to a rule, in one and not the other fails.
 */
export const subjectRuledKinds = [
  "document",
  "document_version",
  "record",
  "comment",
  "draft",
  "meeting",
  "transcript",
  "view",
  "notification",
  "inbox_state",
  "preferences",
  "brief",
  "export",
  "import",
] as const;
type SubjectRuledKind = (typeof subjectRuledKinds)[number];

/** A session bound to an Actor, with the Projects its grants reach and those it reads every Case of. */
export interface OracleSession {
  actorId: string;
  organizationId: string;
  visibleProjectIds: string[];
  /** The Projects where it holds `project.cases.read_all`. */
  readAllProjectIds: string[];
}

/**
 * What a session bound to an Actor should see, derived from the recorded rows by the rules
 * docs/tenancy-and-authorization.md states, not from the policies' SQL. Own Cases come from the
 * source rows (started, named by an Assignment, decided), not from `case_participants`, so the
 * triggers that write it are checked too. The branches that serve unbound sessions and the worker
 * are tested on their own in rls.test.ts and immutability.test.ts.
 */
export function expectedVisible(
  rows: SeededRow[],
  table: TableName,
  session: OracleSession,
): SeededRow[] {
  const value = (r: SeededRow, column: string) => r.values[column] as string | null | undefined;
  const of = (t: TableName) => rows.filter((r) => r.table === t);
  const me = session.actorId;
  const own = new Set([
    ...of("cases")
      .filter((r) => r.createdByActorId === me)
      .map((r) => r.id),
    ...of("assignments")
      .filter((r) => value(r, "assignee_actor_id") === me)
      .map((r) => value(r, "case_id")),
    ...of("decisions")
      .filter((r) => value(r, "actor_id") === me)
      .map((r) => value(r, "case_id")),
  ]);
  const home = (r: SeededRow) => r.organizationId === session.organizationId;
  const systemActorId = of("organizations").find((r) => r.id === session.organizationId)?.values
    .system_actor_id;
  const inProject = (r: SeededRow) =>
    r.projectId !== null && session.visibleProjectIds.includes(r.projectId);
  const readAll = (r: SeededRow) =>
    r.projectId !== null && session.readAllProjectIds.includes(r.projectId);
  const created = (r: SeededRow) => r.createdByActorId === me;
  /** Whether the session holds `permission` across its Organization, or is its System Actor. */
  const holdsOrganization = (permission: string) =>
    me === systemActorId ||
    of("members").some(
      (m) =>
        value(m, "actor_id") === me &&
        value(m, "status") === "active" &&
        of("role_grants").some(
          (g) =>
            value(g, "member_id") === m.id &&
            g.organizationId === session.organizationId &&
            value(g, "project_id") == null &&
            value(g, "revoked_at") == null &&
            (
              (of("roles").find((role) => role.id === value(g, "role_id"))?.values.permissions ??
                []) as string[]
            ).includes(permission),
        ),
    );
  const ownCase = (r: SeededRow) => own.has(value(r, "case_id"));
  /** Whether the session holds `permission` in Project `projectId`, by a grant there or with none. */
  const holdsIn = (permission: string, projectId: string) =>
    of("members").some(
      (m) =>
        value(m, "actor_id") === me &&
        value(m, "status") === "active" &&
        of("role_grants").some(
          (g) =>
            value(g, "member_id") === m.id &&
            g.organizationId === session.organizationId &&
            (value(g, "project_id") == null || value(g, "project_id") === projectId) &&
            value(g, "revoked_at") == null &&
            (
              (of("roles").find((role) => role.id === value(g, "role_id"))?.values.permissions ??
                []) as string[]
            ).includes(permission),
        ),
    );
  /**
   * An import (wave 7, review B4): its importer's, the System Actor's, and theirs who may import and
   * read every record, in its Project or, for an Organization's object, across the Organization.
   */
  const importReader = (r: SeededRow) =>
    r.projectId === null
      ? home(r) &&
        (created(r) ||
          me === systemActorId ||
          (holdsOrganization("project.write") && holdsOrganization("project.cases.read_all")))
      : inProject(r) &&
        (created(r) ||
          (me === systemActorId && home(r)) ||
          (readAll(r) && holdsIn("project.write", r.projectId)));

  const memo = new Map<SeededRow, boolean>();
  /** Whether some visible row of `t` has `column` equal to `id`. */
  const named = (t: TableName, column: string, id: string | null | undefined) =>
    id != null && of(t).some((r) => value(r, column) === id && visible(r));
  const owned = (r: SeededRow, ownership: boolean) => inProject(r) && (readAll(r) || ownership);
  const ownedNullable = (r: SeededRow, ownership: () => boolean) =>
    (r.projectId === null && home(r)) || owned(r, ownership());
  const caseOrRecord = (r: SeededRow) =>
    ownCase(r) || (value(r, "record_id") != null && named("records", "id", value(r, "record_id")));

  const displayTables = new Set([
    "view_preferences",
    "view_tabs",
    "view_favorites",
    "view_subscriptions",
    "query_runs",
  ]);

  function visible(r: SeededRow): boolean {
    const cached = memo.get(r);
    if (cached !== undefined) return cached;
    const seen = displayTables.has(r.table) ? inProject(r) && listDisplay(r) : rule(r);
    memo.set(r, seen);
    return seen;
  }

  /**
   * A Draft is its owner's alone, and what happened to it is read with it; a rule or a mode of the
   * Organization or a Project is every Member's, a person's theirs (ADR 0013).
   */
  function draftsAndRules(r: SeededRow): boolean {
    if (r.table === "drafts" || r.table === "conversations" || r.table === "case_briefs")
      return value(r, "owner_actor_id") === me;
    if (r.table === "conversation_turns")
      return named("conversations", "id", value(r, "conversation_id"));
    if (r.table === "draft_events") return named("drafts", "id", value(r, "draft_id"));
    return value(r, "layer") !== "person" || value(r, "owner_actor_id") === me;
  }

  /**
   * A reader's own display of a list, favorite View, and subscription are theirs; a pinned View's
   * tab is read with its View, each in a Project the session reads (wave 6).
   */
  function listDisplay(r: SeededRow): boolean {
    if (r.table === "view_tabs") return named("views", "id", value(r, "view_id"));
    // A query run: its runner's, and whoever reads every Case of its Project (wave 6, slice V2).
    if (r.table === "query_runs") return value(r, "actor_id") === me || readAll(r);
    // A favorite and a subscription are read by the System Actor too, which judges each change
    // against a subscription and removes both from a View its readers lose.
    const system = r.table !== "view_preferences" && me === systemActorId;
    return value(r, "actor_id") === me || system;
  }

  /** A chat account: its owner's, and an administrator's and the System's (wave 5 fixes). */
  function chatIdentity(r: SeededRow): boolean {
    return home(r) && (value(r, "actor_id") === me || holdsOrganization("org.manage"));
  }

  /**
   * A webhook is its owner's and an administrator's; its secrets, deliveries, and their tries are
   * read with it, a callback's delivery with its Case (static review B7).
   */
  function webhookRow(r: SeededRow): boolean {
    return home(r) && webhookReader(r);
  }

  function webhookReader(r: SeededRow): boolean {
    const admin = holdsOrganization("org.manage");
    if (r.table === "webhooks") return value(r, "owner_actor_id") === me || admin;
    if (r.table === "signing_secrets")
      return named("webhooks", "id", value(r, "webhook_id")) || admin;
    if (r.table === "webhook_deliveries")
      return (
        named("webhooks", "id", value(r, "webhook_id")) ||
        named("case_callbacks", "id", value(r, "case_callback_id")) ||
        admin
      );
    return named("webhook_deliveries", "id", value(r, "delivery_id"));
  }

  function rule(r: SeededRow): boolean {
    switch (r.table) {
      case "cases":
        return owned(r, created(r) || own.has(r.id));
      case "case_reads":
      case "inbox_states":
      case "case_follows":
      case "case_reminders":
      case "notification_preferences":
      case "case_participants":
        return home(r) && (value(r, "actor_id") === me || me === systemActorId);
      // A chat account: its owner's, and an administrator's and the System's (wave 5 fixes).
      case "chat_identities":
        return chatIdentity(r);
      case "webhooks":
      case "signing_secrets":
      case "webhook_deliveries":
      case "webhook_delivery_attempts":
        return webhookRow(r);
      case "idempotency_keys":
      // A person's unsent words: theirs alone, the System Actor's jobs included (wave 4).
      case "unsent_texts":
      // An allowance of Check runs is its Actor's alone (service C-2).
      case "check_run_allowances":
        return home(r) && value(r, "actor_id") === me;
      // The assistant's conversations are their owner's alone (ADR 0013, section 2), as Drafts are.
      case "conversations":
      case "conversation_turns":
      case "case_briefs":
      case "drafts":
      case "draft_events":
      case "permission_rules":
      case "permission_modes":
        return home(r) && draftsAndRules(r);
      case "records":
        return ownedNullable(r, () => created(r) || named("cases", "record_id", r.id));
      case "import_jobs":
        return importReader(r);
      case "attribute_values":
      case "comments":
      case "comment_versions":
      case "comment_resolutions":
      case "text_references":
        return ownedNullable(r, () => caseOrRecord(r));
      case "events":
        // An event about a row with a reader rule of its own only with that row (ADR 0011); a
        // package's event with no Case only where the package is read (C7b).
        return (
          eventSubject(r) &&
          ownedNullable(r, () =>
            value(r, "case_id") == null
              ? !String(value(r, "type")).startsWith("audit_package.") ||
                named("audit_packages", "id", value(r, "subject_id"))
              : ownCase(r),
          )
        );
      case "notifications":
        return noticeVisible(r);
      case "documents":
        return ownedNullable(
          r,
          () =>
            created(r) ||
            named("evidence", "document_id", r.id) ||
            named("pages", "document_id", r.id),
        );
      case "document_versions":
        return ownedNullable(r, () => named("documents", "id", value(r, "document_id")));
      case "renditions":
        return ownedNullable(r, () =>
          named("document_versions", "id", value(r, "document_version_id")),
        );
      case "form_responses":
        return owned(
          r,
          created(r) ||
            named("evidence", "form_response_id", r.id) ||
            named("cases", "intake_form_response_id", r.id),
        );
      case "check_runs":
        return value(r, "case_id") != null ? owned(r, ownCase(r)) : inProject(r) && created(r);
      case "magic_links":
        return owned(r, named("assignments", "id", value(r, "assignment_id")));
      // A package by its requester too; one of several names no Case, so no own Case (C7b).
      case "audit_packages":
        return owned(r, ownCase(r) || created(r));
      case "meetings":
      case "meeting_attendees":
      case "meeting_consent_events":
      case "transcript_segments":
      case "platform_summaries":
        return meetingRow(r);
      case "context_items":
        return contextItemRow(r);
      case "personal_notes":
      case "account_connections":
      case "platform_subscriptions":
        return ownMeetingMaterial(r);
      // An export is read by its requester and by the Organization's auditors (wave 7).
      case "exports":
        return exportRow(r);
      case "legal_holds":
      case "hold_exports":
      case "disposals":
      case "held_copies":
        return recordsRow(r);
      case "audit_package_cases":
      case "audit_package_renewals":
        return inProject(r) && named("audit_packages", "id", value(r, "audit_package_id"));
      default:
        return byClass(r);
    }
  }

  /**
   * Whether an event's subject is read: the System Actor reads every one, and its writer every one
   * but an inbox event; a Document's, Version's, Record's, Comment's, Draft's, or Meeting's with that
   * row; a View's by its owner unless shared; an inbox event, a person's own preferences, and their
   * brief's end by the Member it names alone; an export's end and an import's with that row; and a
   * kind the policy does not name by no one else.
   */
  function eventSubject(r: SeededRow): boolean {
    const type = String(value(r, "type"));
    const inbox = type === "notification.created" || type === "inbox_state.changed";
    if ((created(r) && !inbox) || me === systemActorId) return true;
    const payload = (r.values.payload ?? {}) as Record<string, unknown>;
    const subject = value(r, "subject_id");
    const bySubject: Record<SubjectRuledKind, () => boolean> = {
      document: () => named("documents", "id", subject),
      document_version: () => named("document_versions", "id", subject),
      record: () => named("records", "id", subject),
      comment: () => named("comments", "id", subject),
      draft: () => named("drafts", "id", subject),
      meeting: () => named("meetings", "id", subject),
      transcript: () => named("meetings", "id", subject) && memberAttendee(subject),
      view: () => payload.shared === true || payload.owner_actor_id === me,
      notification: () => payload.actor_id === me,
      inbox_state: () => payload.actor_id === me,
      preferences: () => payload.actor_id === me,
      // A background job's end: a brief by the person it drafts for alone, as their briefs are; an
      // export and an import with its row.
      brief: () => payload.actor_id === me,
      export: () => named("exports", "id", subject),
      import: () => named("import_jobs", "id", subject),
    };
    // The oracle's own rules decide a kind it rules; any other kind the policy names is read by
    // whoever reads its scope, and a kind the policy does not name by no one else.
    const prefix = type.split(".")[0] ?? "";
    const rule = (bySubject as Record<string, () => boolean>)[prefix];
    if (rule) return rule();
    return eventSubjectRules.some(([kind]) => kind === prefix);
  }

  /** Whether the session's Actor is a Member attendee of the Meeting `meetingId` (ADR 0018). */
  function memberAttendee(meetingId: unknown): boolean {
    return of("meeting_attendees").some(
      (a) =>
        value(a, "meeting_id") === meetingId &&
        value(a, "actor_id") === me &&
        value(a, "kind") === "member" &&
        visible(a),
    );
  }

  /**
   * A Meeting is read in its Project unless it is about a Case the session cannot read; what hangs
   * from it is read with it, and its transcript by its Member attendees alone (ADR 0018, section 7).
   */
  function meetingRow(r: SeededRow): boolean {
    if (!inProject(r)) return false;
    if (r.table === "meetings")
      return !of("meeting_cases").some(
        (mc) =>
          value(mc, "meeting_id") === r.id &&
          inProject(mc) &&
          !named("cases", "id", value(mc, "case_id")),
      );
    const meeting = value(r, "meeting_id");
    if (!named("meetings", "id", meeting)) return false;
    if (r.table !== "transcript_segments" && r.table !== "platform_summaries") return true;
    return memberAttendee(meeting) || platformFetch(r, meeting);
  }

  /**
   * Your notes are their writer's alone and a calendar its owner's (ADR 0018, sections 4 and 9);
   * Graph subscriptions are the System's, and an administrator's to read (wave 6, slice C).
   */
  function ownMeetingMaterial(r: SeededRow): boolean {
    if (r.table === "personal_notes") return inProject(r) && value(r, "owner_actor_id") === me;
    if (r.table === "account_connections") return home(r) && value(r, "actor_id") === me;
    return home(r) && inProject(r) && holdsOrganization("org.manage");
  }

  /**
   * Legal holds are records officers'; exports and disposals theirs and auditors'; held copies no
   * session's, only the owner's records functions read them (wave 6, slice F).
   */
  const exportRow = (r: SeededRow) =>
    home(r) && (created(r) || holdsOrganization("org.audit.read"));
  const fileRow = (r: SeededRow) =>
    home(r) && (created(r) || fileReferences.some((t) => namesFile(t, r.id)));

  /** Whether a visible row of `t` names the File; an export's, only its requester's (fileReaders). */
  function namesFile(t: TableName, fileId: string): boolean {
    if (t !== "exports") return named(t, "file_id", fileId);
    return of(t).some((x) => value(x, "file_id") === fileId && created(x) && visible(x));
  }

  function recordsRow(r: SeededRow): boolean {
    if (!home(r) || r.table === "held_copies") return false;
    const officer = holdsOrganization("org.records.manage");
    return r.table === "legal_holds" ? officer : officer || holdsOrganization("org.audit.read");
  }

  /** The System Actor fetches a platform's transcript, so it reads it (wave 6, slice C). */
  function platformFetch(r: SeededRow, meetingId: unknown): boolean {
    return (
      home(r) &&
      me === systemActorId &&
      of("meetings").some((m) => m.id === meetingId && value(m, "source") === "teams")
    );
  }

  /** A context item by its linker, or with a live tie to a Case the session reads (ADR 0014, 7). */
  function contextItemRow(r: SeededRow): boolean {
    const tied = (cl: SeededRow) =>
      value(cl, "context_item_id") === r.id &&
      value(cl, "unlinked_at") == null &&
      named("cases", "id", value(cl, "case_id"));
    return inProject(r) && (created(r) || of("context_links").some(tied));
  }

  /** A notice is its recipient's alone, and the System Actor's, while they read its Case (ADR 0012). */
  function noticeVisible(r: SeededRow): boolean {
    return (
      (value(r, "actor_id") === me || me === systemActorId) &&
      ownedNullable(r, () => value(r, "case_id") == null || ownCase(r))
    );
  }

  function byClass(r: SeededRow): boolean {
    const p = tableGrants[r.table].policy;
    switch (p) {
      case "self":
      case "actors":
      case "home":
      case "organization":
      case "organization_definition":
      case "jobs":
        return home(r);
      case "nullable_project":
        return (r.projectId === null && home(r)) || inProject(r);
      case "project":
        return inProject(r);
      case "case":
        return owned(r, ownCase(r));
      case "views":
        return inProject(r) && (r.isShared === true || r.ownerActorId === me);
      case "files":
        return fileRow(r);
      case "creator_or_worker":
        return home(r) && (created(r) || me === systemActorId);
      default:
        throw new Error(`unknown policy class ${p satisfies never}`);
    }
  }

  return of(table).filter(visible);
}
