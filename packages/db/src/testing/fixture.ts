import { randomBytes } from "node:crypto";
import type { TableName } from "../grants.ts";
import { uuidv7 } from "../ids.ts";
import type { BoundSession } from "../session.ts";
import { rowOf, sha256Hex } from "./rows.ts";
import { actingAs, applySession, insertStatement, type Queryable, type Row } from "./session.ts";

/**
 * Two Organizations, A with one Project and B with two, each with a row in every table,
 * written through `ofrecord_app` under the write policies. B also has two requesters whose only
 * grant is Project-level on its first Project and lacks `project.cases.read_all`, and the Cases
 * `Limited` names. Every row is recorded, with the participants the triggers wrote, so
 * a test can derive what each session should see (docs/tenancy-and-authorization.md, "Monitoring
 * isolation test", Phase 1 part, and "Case ownership").
 */
export interface SeededRow {
  table: TableName;
  id: string;
  organizationId: string;
  projectId: string | null;
  createdByActorId: string;
  ownerActorId?: string;
  isShared?: boolean;
  /** The row as inserted, keyed by column. */
  values: Row;
}

export interface ProjectFixture {
  id: string;
  objectId: string;
  recordId: string;
  processId: string;
  processVersionId: string;
  caseId: string;
  startHistoryId: string;
  decideHistoryId: string;
  caseRequirementId: string;
  assignmentId: string;
  documentId: string;
  fileId: string;
  renditionFileId: string;
  documentVersionId: string;
  decisionId: string;
  commentId: string;
  commentVersionId: string;
  commentResolutionId: string;
  /** A page on the Case and its first revision (ADR 0016). */
  pageId: string;
  pageRevisionId: string;
  sharedViewId: string;
  ownViewId: string;
  magicLinkId: string;
  magicLinkHash: string;
  notificationId: string;
  eventId: string;
  openJobId: string;
  completedJobId: string;
  /** A ready Audit package of the Case and its ZIP. */
  auditPackageId: string;
  auditPackageFileId: string;
  /** A package of several Cases by the Admin, naming the Project's Case. */
  severalPackageId: string;
  /** An unexpired, unconfirmed upload into the Document, reserved by the Admin. */
  pendingUploadId: string;
  /** The Admin's delegation of reviews in the Project to the Organization's other Member (2). */
  delegationId: string;
  /** The Project's single audit watch of its Process, set by the Admin (2). */
  auditWatchId: string;
}

/**
 * B's requester: a Member whose only grant is Project-level on B's first Project and lacks
 * `project.cases.read_all`, so they read their own Cases only.
 */
interface Limited {
  /** Bound as the Member. */
  session: BoundSession;
  actorId: string;
  memberId: string;
  projectId: string;
  /**
   * A Case they started, about a Record they created, citing a Document they created; the Admin
   * added a newer Version of that Document, which no Evidence cites.
   */
  started: SeededCase & { newerVersionId: string };
  /** A Case B's Admin started that names them on an Assignment; its Evidence is the Admin's. */
  asked: SeededCase & { assignmentId: string };
  /** A Record and a Document they created that no Case names. */
  loose: { recordId: string; documentId: string };
  /** A Case B's Admin started about the Record of `started`, citing the Version `asked` cites. */
  shared: { caseId: string };
  /** A Case B's Admin started, with a Document of the Admin's, on which they decided. */
  decided: SeededCase & { decisionId: string };
  /** A second requester, granted as they are, with a Case of their own. */
  other: SeededCase & { session: BoundSession };
  /** Check runs: theirs on `started` and theirs and the Admin's on no Case. */
  checkRuns: { started: string; loose: string; adminLoose: string };
  /**
   * Audit packages (C7b): theirs of several, naming `started` and `asked`; the Admin's of several,
   * naming `started` and the second requester's, with its event; and the Admin's of `started` alone.
   */
  packages: {
    several: string;
    severalCase: string;
    admins: string;
    adminsEvent: string;
    adminsOfStarted: string;
  };
}

interface SeededCase {
  caseId: string;
  recordId: string;
  documentId: string;
  documentVersionId: string;
}

export interface OrgFixture<P extends ProjectFixture[] = ProjectFixture[]> {
  id: string;
  slug: string;
  /** Bound as the Admin. */
  admin: BoundSession;
  /** Bound as the system Actor. */
  system: BoundSession;
  systemActorId: string;
  /** The Check Actor (A), holding `project.assignments.complete` in the first Project alone. */
  checkActorId: string;
  adminActorId: string;
  adminMemberId: string;
  adminRoleId: string;
  partyObjectId: string;
  partyNameAttributeId: string;
  partyRecordId: string;
  partyNameValueId: string;
  /** An External Participant invited for the Party's Record by the Admin (2). */
  participantActorId: string;
  closedValueId: string;
  documentTypeSlug: string;
  formId: string;
  formVersionId: string;
  inFlightKeyId: string;
  completedKeyId: string;
  sessionId: string;
  sessionTokenHash: string;
  /** A job-failure notice with no Project, read through the Organization. */
  orgNotificationId: string;
  /** An event about an Organization-level Record, with no Project. */
  orgEventId: string;
  projects: P;
}

export interface Fixture {
  rows: SeededRow[];
  A: OrgFixture<[ProjectFixture]>;
  B: OrgFixture<[ProjectFixture, ProjectFixture]> & { limited: Limited };
}

/** Inserts rows through the session's transaction and records each in `rows`. */
class Seeder {
  private readonly client: Queryable;
  private readonly rows: SeededRow[];
  private readonly session: BoundSession;
  constructor(client: Queryable, rows: SeededRow[], session: BoundSession) {
    this.client = client;
    this.rows = rows;
    this.session = session;
  }

  /** Inserts a notice as its Organization's System Actor, its one writer (policies.ts). */
  async notice(row: Row & { id: string; organization_id: string; created_by_actor_id: string }) {
    return this.asSystem(row.organization_id, () => this.insert("notifications", row));
  }

  /** Runs `fn` as the Organization's System Actor, answering its Actor id to `fn`. */
  async asSystem<T>(organizationId: string, fn: (systemActorId: string) => Promise<T>) {
    const { rows } = await this.client.query<{ id: string }>(
      "SELECT system_actor_id AS id FROM organizations WHERE id = $1",
      [organizationId],
    );
    const systemActorId = rows[0]?.id ?? "";
    await applySession(this.client, { ...this.session, actorId: systemActorId });
    try {
      return await fn(systemActorId);
    } finally {
      await applySession(this.client, this.session);
    }
  }

  /**
   * Runs `fn` as the records functions run (wave 6, slice F): as `ofrecord_records`, bound to the
   * session's Organization, the one role that writes disposals, held copies, and exports.
   */
  async asRecordsFunction<T>(fn: () => Promise<T>) {
    await this.client.query("SET LOCAL ROLE ofrecord_records");
    // A failure aborts the transaction, so only a success sets the role back.
    const result = await fn();
    await this.client.query("SET LOCAL ROLE ofrecord_app");
    return result;
  }

  async insert(
    table: TableName,
    row: Row & { id: string; organization_id?: string; created_by_actor_id: string },
    meta: Partial<SeededRow> = {},
  ): Promise<string> {
    const { text, values } = insertStatement(table, row);
    await this.client.query(text, values);
    this.rows.push({
      table,
      id: row.id,
      organizationId: row.organization_id ?? row.id,
      projectId: (row.project_id as string | null | undefined) ?? null,
      createdByActorId: row.created_by_actor_id,
      values: row,
      ...meta,
    });
    return row.id;
  }
}

/** Runs `fn` with a Seeder in one transaction bound to `session`. */
const seeding = <T>(
  client: Queryable,
  rows: SeededRow[],
  session: BoundSession,
  fn: (s: Seeder, c: Queryable) => Promise<T>,
): Promise<T> => actingAs(client, session).tx((c) => fn(new Seeder(c, rows, session), c));

export async function seed(client: Queryable): Promise<Fixture> {
  const suffix = randomBytes(3).toString("hex");
  const rows: SeededRow[] = [];
  const a = await seedOrganization(client, rows, `a-${suffix}`, 1);
  const b = await seedOrganization(client, rows, `b-${suffix}`, 2);
  const [a1] = a.projects;
  const [b1, b2] = b.projects;
  if (!a1 || !b1 || !b2) throw new Error("The fixture was not seeded in full.");
  const limited = await seedLimitedMember(client, rows, b, b1);
  await seedParticipantRows(client, rows, a, a1);
  await recordParticipants(client, rows, [a.id, b.id]);
  return {
    rows,
    A: { ...a, projects: [a1] },
    B: { ...b, projects: [b1, b2], limited },
  };
}

/**
 * The External Participant's own rows on A's Case, which a session bound to their Actor still never
 * reads (2): an Assignment, its link, its notice, and a check run the System wrote for them.
 */
async function seedParticipantRows(
  client: Queryable,
  rows: SeededRow[],
  org: OrgFixture,
  project: ProjectFixture,
) {
  const pat = org.participantActorId;
  const base = { organization_id: org.id, project_id: project.id, created_by_actor_id: pat };
  let assignmentId = "";
  await seeding(client, rows, org.admin, async (s) => {
    assignmentId = await s.insert("assignments", {
      id: uuidv7(),
      case_id: project.caseId,
      case_requirement_id: project.caseRequirementId,
      assignee_actor_id: pat,
      status: "open",
      ...base,
    });
    await s.insert("magic_links", {
      id: uuidv7(),
      token_hash: sha256Hex(),
      actor_id: pat,
      assignment_id: assignmentId,
      expires_at: new Date(Date.now() + 3_600_000),
      ...base,
    });
    await s.notice({
      id: uuidv7(),
      case_id: project.caseId,
      assignment_id: assignmentId,
      actor_id: pat,
      kind: "assigned",
      key: `assigned:${assignmentId}:${pat}`,
      send_after: new Date(),
      ...base,
    });
  });
  await seeding(client, rows, { organizationId: org.id, actorId: org.systemActorId }, async (s) => {
    await s.insert(
      "check_runs",
      rowOf.checkRun({ id: org.id, adminActorId: pat }, project, {
        case_id: project.caseId,
      }) as SeedRow,
    );
    // A notice sent to the participant, and when it went out, as the trigger on its sending copies it.
    const sentAt = new Date();
    const noticeId = await s.insert("notifications", {
      id: uuidv7(),
      case_id: project.caseId,
      assignment_id: assignmentId,
      actor_id: pat,
      kind: "resent",
      key: `resent:${assignmentId}:${pat}`,
      sent_at: sentAt,
      send_after: new Date(),
      ...base,
      created_by_actor_id: org.systemActorId,
    });
    await s.insert("assignment_notices", {
      id: noticeId,
      case_id: project.caseId,
      assignment_id: assignmentId,
      channel: "email",
      sent_at: sentAt,
      ...base,
      created_by_actor_id: org.systemActorId,
    });
  });
}

/** An Actor of kind `member` and its active Member, named after `handle`. */
async function seedMember(
  s: Seeder,
  base: { organization_id: string; created_by_actor_id: string },
  slug: string,
  member: { actorId: string; memberId: string; displayName: string; handle: string },
): Promise<void> {
  await s.insert("actors", {
    id: member.actorId,
    kind: "member",
    display_name: member.displayName,
    ...base,
  });
  await s.insert("members", {
    id: member.memberId,
    actor_id: member.actorId,
    email: `${member.handle}@${slug}.example`,
    idp_issuer: "https://idp.example",
    idp_subject: `${member.handle}-${slug}`,
    status: "active",
    ...base,
  });
}

/**
 * B's two requesters, granted the Requester Role on `project` only and written as the system Actor,
 * with the Cases and rows `Limited` names: each requester's written under their own session, the
 * Admin's under the Admin's.
 */
async function seedLimitedMember(
  client: Queryable,
  rows: SeededRow[],
  org: OrgFixture,
  project: ProjectFixture,
): Promise<Limited> {
  const person = (handle: string, displayName: string) => ({
    actorId: uuidv7(),
    memberId: uuidv7(),
    displayName,
    handle,
  });
  const lee = person("lee", "Lee Limited");
  const kit = person("kit", "Kit Other");
  await seeding(client, rows, org.system, async (s) => {
    const base = { organization_id: org.id, created_by_actor_id: org.systemActorId };
    const requesterRoleId = await s.insert("roles", {
      id: uuidv7(),
      name: "Requester",
      permissions: ["project.read", "project.write"],
      ...base,
    });
    for (const member of [lee, kit]) {
      await seedMember(s, base, org.slug, member);
      await s.insert("role_grants", {
        id: uuidv7(),
        member_id: member.memberId,
        role_id: requesterRoleId,
        project_id: project.id,
        ...base,
      });
    }
  });
  const ctx = { org, project };
  const actor = (actorId: string): SeedActor => ({
    actorId,
    base: { ...projectBase(ctx), created_by_actor_id: actorId },
  });
  const session = (actorId: string) => ({ actorId, organizationId: org.id });
  const asLee = actor(lee.actorId);
  const started = await seeding(client, rows, session(lee.actorId), async (s) => {
    const intake = await s.insert("form_responses", {
      id: uuidv7(),
      form_version_id: org.formVersionId,
      values: { amount: 300 },
      channel: "web",
      submitted_at: new Date(),
      ...asLee.base,
    });
    const own = await seedCase(s, ctx, asLee, { number: 2, intakeFormResponseId: intake });
    const loose = {
      recordId: await s.insert("records", {
        id: uuidv7(),
        object_id: project.objectId,
        ...asLee.base,
      }),
      documentId: (await seedDocument(s, ctx, asLee)).documentId,
    };
    return { own, loose };
  });
  const admin = actor(org.adminActorId);
  const byAdmin = await seeding(client, rows, org.admin, async (s) => {
    const asked = await seedCase(s, ctx, admin, { number: 3, assigneeActorId: lee.actorId });
    const newer = await seedDocument(s, ctx, admin, {
      documentId: started.own.documentId,
      versionNumber: 2,
    });
    const shared = await seedCase(s, ctx, admin, {
      number: 4,
      recordId: started.own.recordId,
      cites: asked,
    });
    const decided = await seedCase(s, ctx, admin, { number: 5, decidedBy: lee });
    const adminLoose = await s.insert("check_runs", rowOf.checkRun(org, project) as SeedRow);
    return { asked, newerVersionId: newer.documentVersionId, shared, decided, adminLoose };
  });
  const leeRuns = await seeding(client, rows, session(lee.actorId), async (s) => {
    const run = (caseId: string | null) =>
      s.insert("check_runs", {
        ...rowOf.checkRun(org, project, { case_id: caseId }),
        ...asLee.base,
      } as SeedRow);
    return { started: await run(started.own.caseId), loose: await run(null) };
  });
  // Their inbox state of the case that asks them, and their Follow of it, which only they and the
  // System Actor read.
  await seeding(client, rows, session(lee.actorId), async (s) => {
    await s.insert("inbox_states", {
      id: uuidv7(),
      case_id: byAdmin.asked.caseId,
      group_key: `case:${byAdmin.asked.caseId}`,
      actor_id: lee.actorId,
      read_through: new Date(),
      snoozed_until: new Date(Date.now() + 3_600_000),
      snoozed_at: new Date(),
      ...asLee.base,
    });
    await s.insert("case_follows", {
      id: uuidv7(),
      case_id: byAdmin.asked.caseId,
      actor_id: lee.actorId,
      following: true,
      ...asLee.base,
    });
    await s.insert("case_reminders", {
      id: uuidv7(),
      case_id: byAdmin.asked.caseId,
      actor_id: lee.actorId,
      remind_at: new Date(Date.now() + 3_600_000),
      ...asLee.base,
    });
  });
  // A notice to them and the inbox events that announce it and their state, written by the System
  // Actor: read by them alone, never by a holder of read_all who reads the case (ADR 0012).
  await seeding(client, rows, org.system, async (s) => {
    await s.notice({
      id: uuidv7(),
      organization_id: org.id,
      project_id: project.id,
      case_id: byAdmin.asked.caseId,
      actor_id: lee.actorId,
      kind: "decided",
      key: `decided:${byAdmin.asked.caseId}:${lee.actorId}`,
      created_by_actor_id: org.systemActorId,
      send_after: new Date(),
    });
    for (const type of ["notification.created", "inbox_state.changed"]) {
      await s.insert("events", {
        id: uuidv7(),
        organization_id: org.id,
        project_id: project.id,
        type,
        subject_id: byAdmin.asked.caseId,
        case_id: byAdmin.asked.caseId,
        payload: { actor_id: lee.actorId, group_keys: [`case:${byAdmin.asked.caseId}`] },
        created_by_actor_id: org.systemActorId,
        occurred_at: new Date(),
      });
    }
  });
  // How they hear of replies, theirs alone, as the administrator's choice is the administrator's,
  // and the event that tells their other pages their own preferences changed, read by them alone.
  await seeding(client, rows, session(lee.actorId), async (s) => {
    await s.insert("notification_preferences", {
      id: uuidv7(),
      actor_id: lee.actorId,
      kind: "replied",
      mode: "off",
      organization_id: org.id,
      created_by_actor_id: lee.actorId,
    });
    await s.insert("events", {
      id: uuidv7(),
      organization_id: org.id,
      project_id: null,
      type: "preferences.changed",
      subject_id: lee.memberId,
      payload: { actor_id: lee.actorId },
      created_by_actor_id: lee.actorId,
      occurred_at: new Date(),
    });
  });
  const other = await seeding(client, rows, session(kit.actorId), (s) =>
    seedCase(s, ctx, actor(kit.actorId), { number: 6 }),
  );
  const leePackage = await seeding(client, rows, session(lee.actorId), (s) =>
    seedPackage(s, asLee, [started.own.caseId, byAdmin.asked.caseId]),
  );
  const adminPackages = await seeding(client, rows, org.admin, async (s) => {
    const several = await seedPackage(s, admin, [started.own.caseId, other.caseId]);
    const event = await s.insert("events", {
      id: uuidv7(),
      type: "audit_package.generated",
      subject_id: several.packageId,
      case_id: null,
      payload: { audit_package_id: several.packageId },
      occurred_at: new Date(),
      ...admin.base,
    });
    return { several, event, ofStarted: await seedPackage(s, admin, [started.own.caseId]) };
  });
  return {
    session: session(lee.actorId),
    actorId: lee.actorId,
    memberId: lee.memberId,
    projectId: project.id,
    started: { ...started.own, newerVersionId: byAdmin.newerVersionId },
    asked: { ...byAdmin.asked, assignmentId: byAdmin.asked.assignmentId as string },
    loose: started.loose,
    shared: { caseId: byAdmin.shared.caseId },
    decided: { ...byAdmin.decided, decisionId: byAdmin.decided.decisionId as string },
    other: { ...other, session: session(kit.actorId) },
    checkRuns: { ...leeRuns, adminLoose: byAdmin.adminLoose },
    packages: {
      several: leePackage.packageId,
      severalCase: leePackage.caseRowIds[0] as string,
      admins: adminPackages.several.packageId,
      adminsEvent: adminPackages.event,
      adminsOfStarted: adminPackages.ofStarted.packageId,
    },
  };
}

/** A queued Audit package by `by`: of one Case, or of several, each named by a row in order. */
async function seedPackage(s: Seeder, by: SeedActor, caseIds: string[]) {
  const several = caseIds.length > 1;
  const packageId = await s.insert("audit_packages", {
    id: uuidv7(),
    case_id: several ? null : caseIds[0],
    as_of: new Date(),
    formats: ["json"],
    ...by.base,
  });
  const caseRowIds: string[] = [];
  for (const [position, caseId] of (several ? caseIds : []).entries()) {
    caseRowIds.push(
      await s.insert("audit_package_cases", {
        id: uuidv7(),
        audit_package_id: packageId,
        case_id: caseId,
        position,
        ...by.base,
      }),
    );
  }
  return { packageId, caseRowIds };
}

type SeedContext = { org: OrgFixture; project: ProjectFixture };
type SeedRow = Row & { id: string; organization_id: string; created_by_actor_id: string };
type SeedActor = {
  actorId: string;
  base: Row & { organization_id: string; created_by_actor_id: string };
};

const projectBase = ({ org, project }: SeedContext) => ({
  organization_id: org.id,
  project_id: project.id,
});

/** A Document with one Version on a new File, created by `by`, or a later Version of `documentId`. */
async function seedDocument(
  s: Seeder,
  { org }: SeedContext,
  by: SeedActor,
  later?: { documentId: string; versionNumber: number },
) {
  const fileId = await seedFile(
    s,
    { organizationId: org.id, actorId: by.actorId },
    {
      sha256: "4".repeat(64),
      size_bytes: 9,
      content_type: "application/pdf",
      original_name: "quote.pdf",
      channel: "web",
    },
  );
  const documentId =
    later?.documentId ??
    (await s.insert("documents", {
      id: uuidv7(),
      document_type_slug: org.documentTypeSlug,
      name: "Quote",
      ...by.base,
    }));
  const documentVersionId = await s.insert("document_versions", {
    id: uuidv7(),
    document_id: documentId,
    version_number: later?.versionNumber ?? 1,
    file_id: fileId,
    original_name: "quote.pdf",
    status: "received",
    source: "upload",
    channel: "web",
    ...by.base,
  });
  return { documentId, documentVersionId };
}

/**
 * A Case started by `by` about `recordId` or a new Record, with its start, one Requirement, and
 * Evidence citing `cites` or a new Document of theirs; an Assignment naming `assigneeActorId` and a
 * Decision by `decidedBy` when given.
 */
async function seedCase(
  s: Seeder,
  ctx: SeedContext,
  by: SeedActor,
  input: {
    number: number;
    recordId?: string;
    intakeFormResponseId?: string;
    assigneeActorId?: string;
    cites?: { documentId: string; documentVersionId: string };
    decidedBy?: { actorId: string; displayName: string };
  },
) {
  const { project } = ctx;
  const recordId =
    input.recordId ??
    (await s.insert("records", {
      id: uuidv7(),
      object_id: project.objectId,
      ...by.base,
    }));
  const caseId = await s.insert("cases", {
    id: uuidv7(),
    process_id: project.processId,
    process_version_id: project.processVersionId,
    record_id: recordId,
    intake_form_response_id: input.intakeFormResponseId ?? null,
    number: input.number,
    title: `Case ${input.number}`,
    started_at: new Date(),
    ...by.base,
  });
  // The starter's read marker, which only they read back.
  await s.insert("case_reads", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: by.actorId,
    read_through: new Date(),
    ...by.base,
  });
  const history = {
    case_id: caseId,
    process_version_id: project.processVersionId,
    channel: "web",
    ...by.base,
  };
  const historyId = await s.insert("case_history", {
    id: uuidv7(),
    sequence: 1,
    command: "start_case",
    actor_id: by.actorId,
    subject_actor_id: by.actorId,
    authority: "project.write",
    requirement_statuses_before: {},
    requirement_statuses_after: { budget: "open" },
    occurred_at: new Date(),
    stages_after: [],
    ...history,
  });
  const caseRequirementId = await s.insert("case_requirements", {
    id: uuidv7(),
    case_id: caseId,
    requirement_id: "budget",
    kind: "review",
    enforcement: "standard",
    status: "open",
    origin: "definition",
    opened_at: new Date(),
    created_by_history_id: historyId,
    ...by.base,
  });
  const assignmentId = input.assigneeActorId
    ? await s.insert("assignments", {
        id: uuidv7(),
        case_id: caseId,
        case_requirement_id: caseRequirementId,
        assignee_actor_id: input.assigneeActorId,
        status: "open",
        ...by.base,
      })
    : undefined;
  // The starter's unsent comment on it, which they alone read.
  await s.insert("unsent_texts", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: by.actorId,
    place: "comment",
    body: "Not sent yet",
    client_at: new Date(),
    ...by.base,
  });
  // The asked person's link went unopened past its deadline: read as the Case is.
  if (assignmentId && input.assigneeActorId) {
    await s.insert("delivery_failures", {
      id: uuidv7(),
      case_id: caseId,
      assignment_id: assignmentId,
      actor_id: input.assigneeActorId,
      failure: "unopened",
      permanent: false,
      occurred_at: new Date(),
      ...by.base,
    });
  }
  const { documentId, documentVersionId } = input.cites ?? (await seedDocument(s, ctx, by));
  await s.insert("evidence", {
    id: uuidv7(),
    case_id: caseId,
    case_requirement_id: caseRequirementId,
    kind: "document",
    document_version_id: documentVersionId,
    document_id: documentId,
    role: "quote",
    channel: "web",
    history_id: historyId,
    ...by.base,
  });
  // A page on the Case, read as the Case is.
  const pageId = await s.insert("pages", {
    id: uuidv7(),
    case_id: caseId,
    kind: "memo",
    title: "Memo",
    ...by.base,
  });
  await s.insert("page_revisions", {
    id: uuidv7(),
    case_id: caseId,
    page_id: pageId,
    number: 1,
    content: { type: "doc", content: [] },
    text_hash: "5".repeat(64),
    previous_hash: "",
    hash: "6".repeat(64),
    spans: [],
    channel: "web",
    ...by.base,
  });
  let decisionId: string | undefined;
  if (input.decidedBy) {
    decisionId = uuidv7();
    const decideHistoryId = await s.insert("case_history", {
      id: uuidv7(),
      sequence: 2,
      command: "decide",
      case_requirement_id: caseRequirementId,
      actor_id: input.decidedBy.actorId,
      subject_actor_id: input.decidedBy.actorId,
      authority: "eligibility",
      requirement_statuses_before: { budget: "open" },
      requirement_statuses_after: { budget: "satisfied" },
      occurred_at: new Date(),
      stages_after: [],
      ...history,
    });
    await s.insert("decisions", {
      id: decisionId,
      case_id: caseId,
      case_requirement_id: caseRequirementId,
      history_id: decideHistoryId,
      requirement_name_snapshot: "Budget review",
      outcome: "Approve",
      effect: "satisfies",
      actor_id: input.decidedBy.actorId,
      actor_display_name_snapshot: input.decidedBy.displayName,
      authority: "eligibility",
      channel: "web",
      identification_method: "signed_in",
      occurred_at: new Date(),
      ...by.base,
    });
  }
  return { caseId, recordId, assignmentId, decisionId, documentId, documentVersionId };
}

/**
 * The participants the triggers wrote for the Organizations' Cases, read past row-level security
 * as a migration reads, so the oracle sees every row of the table.
 */
async function recordParticipants(
  client: Queryable,
  rows: SeededRow[],
  organizationIds: string[],
): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query('ALTER TABLE "case_participants" NO FORCE ROW LEVEL SECURITY');
    const found = await client.query<
      Row & { id: string; organization_id: string; project_id: string; created_by_actor_id: string }
    >("SELECT * FROM case_participants WHERE organization_id = ANY($1::uuid[]) ORDER BY id", [
      organizationIds,
    ]);
    await client.query('ALTER TABLE "case_participants" FORCE ROW LEVEL SECURITY');
    await client.query("COMMIT");
    for (const r of found.rows) {
      rows.push({
        table: "case_participants",
        id: r.id,
        organizationId: r.organization_id,
        projectId: r.project_id,
        createdByActorId: r.created_by_actor_id,
        values: r,
      });
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function seedOrganization(
  client: Queryable,
  rows: SeededRow[],
  slug: string,
  projectCount: number,
): Promise<OrgFixture> {
  const organizationId = uuidv7();
  const systemActorId = uuidv7();
  const adminActorId = uuidv7();
  const adminMemberId = uuidv7();
  const delegateActorId = uuidv7();
  const adminRoleId = uuidv7();
  const checkActorId = uuidv7();
  const projectIds = Array.from({ length: projectCount }, () => uuidv7());
  const system = { actorId: systemActorId, organizationId };
  const admin = { actorId: adminActorId, organizationId };

  // Phase 1, as the system Actor: the Organization, its Actors, Members, Roles, grants, Projects.
  await seeding(client, rows, system, async (s) => {
    const base = { organization_id: organizationId, created_by_actor_id: systemActorId };
    await s.insert("organizations", {
      id: organizationId,
      name: `Org ${slug}`,
      slug,
      system_actor_id: systemActorId,
      created_by_actor_id: systemActorId,
    });
    await s.insert("actors", {
      id: systemActorId,
      kind: "system",
      display_name: "System",
      ...base,
    });
    await seedMember(s, base, slug, {
      actorId: adminActorId,
      memberId: adminMemberId,
      displayName: "Ada Admin",
      handle: "ada",
    });
    await seedMember(s, base, slug, {
      actorId: delegateActorId,
      memberId: uuidv7(),
      displayName: "Dana Delegate",
      handle: "dana",
    });
    await s.insert("roles", {
      id: adminRoleId,
      name: "Admin",
      permissions: [
        "org.manage",
        "org.members.manage",
        "org.audit.read",
        "org.records.manage",
        "project.read",
        "project.cases.read_all",
        "project.write",
        "project.route",
        "project.manage",
      ],
      is_builtin: true,
      ...base,
    });
    await s.insert("role_grants", {
      id: uuidv7(),
      member_id: adminMemberId,
      role_id: adminRoleId,
      project_id: null,
      ...base,
    });
    for (const [i, id] of projectIds.entries()) {
      await s.insert("projects", { id, name: `Project ${i + 1}`, slug: `p${i + 1}`, ...base });
    }
    await s.insert("organization_settings", { id: uuidv7(), checks_ceiling: "advise", ...base });
    // A domain people join by, verified by the Admin's address (owner, 22 October).
    await s.insert("join_domains", {
      id: uuidv7(),
      domain: `${slug}.example`,
      dns_token: "0123456789abcdef0123456789abcdef",
      verified_by: "address",
      verified_at: new Date(),
      ...base,
    });
    // The Check Actor (A), granted in the first Project, whose version sets a Check to decide.
    await s.insert("actors", {
      id: checkActorId,
      kind: "check",
      display_name: "Automated check",
      ...base,
    });
    await s.insert("actor_grants", {
      id: uuidv7(),
      actor_id: checkActorId,
      permission: "project.assignments.complete",
      project_id: projectIds[0],
      ...base,
    });
  });

  // Phase 2, as the Admin: everything else.
  return seeding(client, rows, admin, async (s, c) => {
    const base = { organization_id: organizationId, created_by_actor_id: adminActorId };
    const partyObjectId = await s.insert("objects", {
      id: uuidv7(),
      project_id: null,
      name: "Party",
      plural_name: "Parties",
      slug: "party",
      is_builtin: true,
      ...base,
    });
    const partyNameAttributeId = await s.insert("attributes", {
      id: uuidv7(),
      project_id: null,
      owner_kind: "object",
      object_id: partyObjectId,
      name: "Name",
      slug: "name",
      type: "text",
      is_builtin: true,
      ...base,
    });
    const partyRecordId = await s.insert("records", {
      id: uuidv7(),
      project_id: null,
      object_id: partyObjectId,
      ...base,
    });
    // A Comment on a Record of no Project and its version, for the policies' null-Project branch.
    const partyComment = { project_id: null, record_id: partyRecordId, ...base };
    const partyCommentId = await s.insert("comments", {
      id: uuidv7(),
      author_actor_id: adminActorId,
      channel: "web",
      ...partyComment,
    });
    await s.insert("comment_versions", {
      id: uuidv7(),
      comment_id: partyCommentId,
      body: "Known.",
      ...partyComment,
    });
    const partyNameValueId = await s.insert("attribute_values", {
      id: uuidv7(),
      project_id: null,
      attribute_id: partyNameAttributeId,
      record_id: partyRecordId,
      value: JSON.stringify("Acme"),
      channel: "web",
      // No fixture Attribute is unique; every writer of a value states it (runtime R1-5).
      enforced_unique: false,
      active_from: new Date(),
      ...base,
    });
    const participantActorId = await s.insert("actors", {
      id: uuidv7(),
      kind: "external_participant",
      display_name: "Pat Participant",
      ...base,
    });
    await s.insert("external_participants", {
      id: uuidv7(),
      actor_id: participantActorId,
      email: `pat@party-${slug}.example`,
      party_record_id: partyRecordId,
      ...base,
    });
    const closedValueId = await s.insert("attribute_values", {
      id: uuidv7(),
      project_id: null,
      attribute_id: partyNameAttributeId,
      record_id: partyRecordId,
      value: JSON.stringify("Acme Holdings"),
      channel: "web",
      enforced_unique: false,
      active_from: new Date(Date.now() - 3_600_000),
      ...base,
    });
    await c.query("UPDATE attribute_values SET active_until = now() WHERE id = $1", [
      closedValueId,
    ]);
    const documentTypeSlug = "quote";
    await s.insert("document_types", {
      id: uuidv7(),
      slug: documentTypeSlug,
      name: "Quote",
      ...base,
    });
    const formId = uuidv7();
    const formVersionId = uuidv7();
    await s.insert("forms", {
      id: formId,
      project_id: null,
      name: "Purchase request",
      slug: "purchase-request",
      ...base,
    });
    await s.insert("form_versions", {
      id: formVersionId,
      project_id: null,
      form_id: formId,
      version_number: 1,
      schema: { fields: [] },
      schema_version: 1,
      ...base,
    });
    await c.query("UPDATE forms SET current_version_id = $1 WHERE id = $2", [
      formVersionId,
      formId,
    ]);
    const policyId = uuidv7();
    const policyVersionId = uuidv7();
    await s.insert("policies", {
      id: policyId,
      project_id: null,
      name: "Procurement policy",
      slug: "procurement-policy",
      citation: "2 CFR 200.318",
      ...base,
    });
    await s.insert("policy_versions", {
      id: policyVersionId,
      project_id: null,
      policy_id: policyId,
      version_number: 1,
      text: "Procure competitively.",
      effective_from: "2024-01-01",
      ...base,
    });
    await s.insert("audit_events", {
      id: uuidv7(),
      kind: "sign_in.succeeded",
      actor_id: adminActorId,
      channel: "web",
      subject_kind: "member",
      subject_id: adminMemberId,
      detail: {},
      occurred_at: new Date(),
      ...base,
    });
    // The administrator's own choice for mentions, which only they and the System Actor read.
    await s.insert("notification_preferences", {
      id: uuidv7(),
      actor_id: adminActorId,
      kind: "mentioned",
      mode: "immediate",
      ...base,
    });
    // The Admin's allowance of Check runs, part spent (service C-2).
    await s.insert("check_run_allowances", {
      id: uuidv7(),
      actor_id: adminActorId,
      kind: "filling",
      tokens: 100,
      refilled_at: new Date(),
      ...base,
    });
    const inFlightKeyId = await s.insert("idempotency_keys", {
      id: uuidv7(),
      actor_id: adminActorId,
      key: `key-${uuidv7()}`,
      operation: "create-record",
      request_hash: "0".repeat(64),
      expires_at: new Date(Date.now() + 86_400_000),
      started_at: new Date(),
      ...base,
    });
    const completedKeyId = await s.insert("idempotency_keys", {
      id: uuidv7(),
      actor_id: adminActorId,
      key: `key-${uuidv7()}`,
      operation: "create-record",
      request_hash: "1".repeat(64),
      state: "completed",
      status: 201,
      response: { id: "x" },
      expires_at: new Date(Date.now() - 1000),
      started_at: new Date(),
      ...base,
    });

    const sessionTokenHash = sha256Hex();
    const sessionId = await s.insert("sessions", {
      id: uuidv7(),
      actor_id: adminActorId,
      token_hash: sessionTokenHash,
      expires_at: new Date(Date.now() + 12 * 3_600_000),
      last_seen_at: new Date(),
      ...base,
    });
    const orgNotificationId = await s.notice({
      id: uuidv7(),
      project_id: null,
      case_id: null,
      assignment_id: null,
      actor_id: adminActorId,
      kind: "job_failed",
      key: `job_failed:${uuidv7()}:${adminActorId}`,
      detail: {},
      send_after: new Date(),
      ...base,
    });
    const orgEventId = await s.insert("events", {
      id: uuidv7(),
      project_id: null,
      type: "record.created",
      subject_id: partyRecordId,
      case_id: null,
      payload: { record_id: partyRecordId },
      occurred_at: new Date(),
      ...base,
    });

    const projects: ProjectFixture[] = [];
    for (const projectId of projectIds) {
      projects.push(
        await seedProject(s, {
          organizationId,
          projectId,
          decides: projectId === projectIds[0],
          adminActorId,
          delegateActorId,
          participantActorId,
          formVersionId,
          documentTypeSlug,
          policyVersionId,
        }),
      );
    }
    return {
      id: organizationId,
      slug,
      admin,
      system,
      systemActorId,
      checkActorId,
      adminActorId,
      adminMemberId,
      adminRoleId,
      partyObjectId,
      partyNameAttributeId,
      partyRecordId,
      partyNameValueId,
      participantActorId,
      closedValueId,
      documentTypeSlug,
      formId,
      formVersionId,
      inFlightKeyId,
      completedKeyId,
      sessionId,
      sessionTokenHash,
      orgNotificationId,
      orgEventId,
      projects,
    };
  });
}

/** A File of the Organization created by `ctx.actorId`. */
function seedFile(
  s: Seeder,
  ctx: { organizationId: string; actorId: string },
  file: {
    sha256: string;
    size_bytes: number;
    content_type: string;
    original_name: string;
    channel: string;
  },
): Promise<string> {
  return s.insert("files", {
    id: uuidv7(),
    organization_id: ctx.organizationId,
    storage_key: `files/${uuidv7()}`,
    ...file,
    created_by_actor_id: ctx.actorId,
  });
}

async function seedProject(
  s: Seeder,
  ctx: {
    organizationId: string;
    projectId: string;
    /** Whether its version sets a Check to decide, which the Check Actor's backfill looks for. */
    decides: boolean;
    adminActorId: string;
    /** Whom the Admin's delegation names. */
    delegateActorId: string;
    /** The Organization's External Participant, whose access code the case holds (wave 7). */
    participantActorId: string;
    formVersionId: string;
    documentTypeSlug: string;
    policyVersionId: string;
  },
): Promise<ProjectFixture> {
  const { organizationId, projectId, adminActorId } = ctx;
  const admin = { organizationId, actorId: adminActorId };
  const base = {
    organization_id: organizationId,
    project_id: projectId,
    created_by_actor_id: adminActorId,
  };
  const objectId = await s.insert("objects", {
    id: uuidv7(),
    name: "Purchase request",
    plural_name: "Purchase requests",
    slug: "purchase-request",
    ...base,
  });
  const attributeId = await s.insert("attributes", {
    id: uuidv7(),
    owner_kind: "object",
    object_id: objectId,
    name: "Amount",
    slug: "amount",
    type: "number",
    ...base,
  });
  // A spreadsheet's import into the Object, mapped and not yet applied (wave 7, OR-7).
  const importJobId = await s.insert("import_jobs", {
    id: uuidv7(),
    target: "records",
    object_id: objectId,
    file_name: "requests.csv",
    // pg writes a JavaScript array as a Postgres array, so the JSON arrays go as text.
    columns: JSON.stringify(["Amount"]),
    rows: JSON.stringify([["1200"]]),
    row_count: 1,
    mapping: JSON.stringify(["amount"]),
    ...base,
  });
  // The rule names its Records until now (wave 7).
  await s.insert("object_namings", {
    id: uuidv7(),
    object_id: objectId,
    attribute_id: null,
    active_from: new Date("2026-01-01T00:00:00Z"),
    ...base,
  });
  // An archive of the Attribute, since restored (final review M1).
  await s.insert("attribute_archive_periods", {
    id: uuidv7(),
    attribute_id: attributeId,
    archived_from: new Date("2026-01-02T00:00:00Z"),
    archived_until: new Date("2026-01-03T00:00:00Z"),
    ...base,
  });
  const processId = uuidv7();
  const processVersionId = uuidv7();
  await s.insert("processes", {
    id: processId,
    object_id: objectId,
    name: "Purchase request",
    slug: "purchase-request",
    ...base,
  });
  await s.insert("process_versions", {
    id: processVersionId,
    process_id: processId,
    version_number: 1,
    definition: {
      schemaVersion: 2,
      name: "Purchase request",
      intake: "purchase-request",
      ...(ctx.decides
        ? { requirements: [{ id: "documents", checks: [{ id: "vendor", setting: "decide" }] }] }
        : {}),
    },
    definition_schema_version: 2,
    verification_report: { findings: [] },
    sentences: { requirements: {}, stages: {}, milestones: {} },
    changes: [],
    ...base,
  });
  const processAttributeId = await s.insert("attributes", {
    id: uuidv7(),
    owner_kind: "process",
    process_id: processId,
    name: "Urgency",
    slug: "urgency",
    type: "text",
    ...base,
  });
  const recordId = await s.insert("records", { id: uuidv7(), object_id: objectId, ...base });
  await s.insert("attribute_values", {
    id: uuidv7(),
    attribute_id: attributeId,
    record_id: recordId,
    value: JSON.stringify(1200),
    channel: "web",
    enforced_unique: false,
    active_from: new Date(),
    ...base,
  });
  const formResponseId = await s.insert("form_responses", {
    id: uuidv7(),
    form_version_id: ctx.formVersionId,
    values: { amount: 1200 },
    channel: "web",
    submitted_at: new Date(),
    ...base,
  });
  const caseId = uuidv7();
  await s.insert("cases", {
    id: caseId,
    process_id: processId,
    process_version_id: processVersionId,
    record_id: recordId,
    intake_form_response_id: formResponseId,
    number: 1,
    title: "Case 1",
    started_at: new Date(),
    ...base,
  });
  const caseRequirementId = uuidv7();
  const decisionId = uuidv7();
  const historyBase = {
    case_id: caseId,
    process_version_id: processVersionId,
    actor_id: adminActorId,
    subject_actor_id: adminActorId,
    authority: "project.write",
    channel: "web",
    requirement_statuses_before: {},
    requirement_statuses_after: { budget: "open" },
    stages_after: [],
  };
  const startHistoryId = await s.insert("case_history", {
    id: uuidv7(),
    sequence: 1,
    command: "start_case",
    occurred_at: new Date(),
    ...historyBase,
    ...base,
  });
  await s.insert("case_requirements", {
    id: caseRequirementId,
    case_id: caseId,
    requirement_id: "budget",
    kind: "review",
    enforcement: "standard",
    status: "open",
    origin: "definition",
    opened_at: new Date(),
    created_by_history_id: startHistoryId,
    ...base,
  });
  await s.insert("attribute_values", {
    id: uuidv7(),
    attribute_id: processAttributeId,
    case_id: caseId,
    value: JSON.stringify("routine"),
    channel: "web",
    history_id: startHistoryId,
    enforced_unique: false,
    active_from: new Date(),
    ...base,
  });
  const assignmentId = await s.insert("assignments", {
    id: uuidv7(),
    case_id: caseId,
    case_requirement_id: caseRequirementId,
    assignee_actor_id: adminActorId,
    status: "open",
    ...base,
  });
  const fileId = await seedFile(s, admin, {
    sha256: "0".repeat(64),
    size_bytes: 12,
    content_type: "application/pdf",
    original_name: "quote.pdf",
    channel: "web",
  });
  const documentId = uuidv7();
  const documentVersionId = uuidv7();
  await s.insert("documents", {
    id: documentId,
    document_type_slug: ctx.documentTypeSlug,
    name: "Vendor quote",
    ...base,
  });
  await s.insert("document_versions", {
    id: documentVersionId,
    document_id: documentId,
    version_number: 1,
    file_id: fileId,
    original_name: "vendor-quote.pdf",
    status: "received",
    source: "upload",
    channel: "web",
    ...base,
  });
  const renditionFileId = await seedFile(s, admin, {
    sha256: "1".repeat(64),
    size_bytes: 10,
    content_type: "text/plain",
    original_name: "quote.txt",
    channel: "system",
  });
  await s.insert("renditions", {
    id: uuidv7(),
    document_version_id: documentVersionId,
    kind: "text",
    file_id: renditionFileId,
    ...base,
  });
  const decideHistoryId = await s.insert("case_history", {
    id: uuidv7(),
    sequence: 2,
    command: "decide",
    case_requirement_id: caseRequirementId,
    occurred_at: new Date(),
    ...historyBase,
    authority: "eligibility",
    requirement_statuses_before: { budget: "open" },
    requirement_statuses_after: { budget: "satisfied" },
    policy_version_ids: [ctx.policyVersionId],
    ...base,
  });
  const evidenceId = await s.insert("evidence", {
    id: uuidv7(),
    case_id: caseId,
    case_requirement_id: caseRequirementId,
    kind: "document",
    document_version_id: documentVersionId,
    document_id: documentId,
    role: "quote",
    channel: "web",
    history_id: startHistoryId,
    ...base,
  });
  await s.insert("decisions", {
    id: decisionId,
    case_id: caseId,
    case_requirement_id: caseRequirementId,
    history_id: decideHistoryId,
    requirement_name_snapshot: "Budget review",
    outcome: "Approve",
    effect: "satisfies",
    actor_id: adminActorId,
    actor_display_name_snapshot: "Ada Admin",
    authority: "eligibility",
    channel: "web",
    identification_method: "signed_in",
    evidence_ids: [evidenceId],
    policy_version_ids: [ctx.policyVersionId],
    occurred_at: new Date(),
    ...base,
  });
  const commentId = await s.insert("comments", {
    id: uuidv7(),
    case_id: caseId,
    author_actor_id: adminActorId,
    channel: "web",
    ...base,
  });
  const commentVersionId = await s.insert("comment_versions", {
    id: uuidv7(),
    case_id: caseId,
    comment_id: commentId,
    body: "Looks fine.",
    ...base,
  });
  const commentResolutionId = await s.insert("comment_resolutions", {
    id: uuidv7(),
    case_id: caseId,
    comment_id: commentId,
    resolved: true,
    ...base,
  });
  await s.insert("case_reads", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: adminActorId,
    read_through: new Date(),
    ...base,
  });
  // A Comment on the Record and its version, so the policies' record branch has a row to read.
  const recordComment = { record_id: recordId, ...base };
  const recordCommentId = await s.insert("comments", {
    id: uuidv7(),
    author_actor_id: adminActorId,
    channel: "web",
    ...recordComment,
  });
  await s.insert("comment_versions", {
    id: uuidv7(),
    comment_id: recordCommentId,
    body: "On the record.",
    ...recordComment,
  });
  // A page on the Case, its first revision, a reference from it to the Policy version's span, and a
  // reference from the Record's Comment, so the reference rules have a row of each subject.
  const pageId = await s.insert("pages", {
    id: uuidv7(),
    case_id: caseId,
    kind: "determination",
    title: "Risk determination",
    ...base,
  });
  const pageRevisionId = await s.insert("page_revisions", {
    id: uuidv7(),
    case_id: caseId,
    page_id: pageId,
    number: 1,
    content: { type: "doc", content: [] },
    text_hash: "2".repeat(64),
    previous_hash: "",
    hash: "3".repeat(64),
    spans: [],
    channel: "web",
    ...base,
  });
  await s.insert("text_references", {
    id: uuidv7(),
    case_id: caseId,
    source_kind: "page_revision",
    source_id: pageRevisionId,
    block_id: "b1",
    source_start: 0,
    source_end: 4,
    target_kind: "policy_version",
    target_id: ctx.policyVersionId,
    target_version: 1,
    target_start: 0,
    target_end: 4,
    quote_hash: "4".repeat(64),
    ...base,
  });
  await s.insert("text_references", {
    id: uuidv7(),
    record_id: recordId,
    source_kind: "comment_version",
    source_id: recordCommentId,
    source_start: 0,
    source_end: 2,
    target_kind: "decision",
    target_id: decisionId,
    ...base,
  });
  const sharedViewId = await s.insert(
    "views",
    {
      id: uuidv7(),
      name: "Open cases",
      target: "cases",
      process_id: processId,
      definition: { filters: [] },
      definition_schema_version: 1,
      owner_actor_id: adminActorId,
      is_shared: true,
      ...base,
    },
    { isShared: true, ownerActorId: adminActorId },
  );
  const ownViewId = await s.insert(
    "views",
    {
      id: uuidv7(),
      name: "My cases",
      target: "cases",
      process_id: processId,
      definition: { filters: [] },
      definition_schema_version: 1,
      owner_actor_id: adminActorId,
      is_shared: false,
      ...base,
    },
    { isShared: false, ownerActorId: adminActorId },
  );
  // The administrator's own display of the shared View, and that View pinned on the Process (wave 6).
  await s.insert("view_preferences", {
    id: uuidv7(),
    actor_id: adminActorId,
    view_key: `view:${sharedViewId}`,
    display: { group: "process" },
    ...base,
  });
  await s.insert("view_tabs", {
    id: uuidv7(),
    view_id: sharedViewId,
    source: "process",
    process_id: processId,
    position: 0,
    ...base,
  });
  // The administrator's favorite and subscription of the shared View (wave 6).
  await s.insert("view_favorites", {
    id: uuidv7(),
    actor_id: adminActorId,
    view_id: sharedViewId,
    position: 0,
    ...base,
  });
  await s.insert("view_subscriptions", {
    id: uuidv7(),
    actor_id: adminActorId,
    view_id: sharedViewId,
    ...base,
  });
  const magicLinkHash = sha256Hex();
  const magicLinkId = await s.insert("magic_links", {
    id: uuidv7(),
    token_hash: magicLinkHash,
    actor_id: adminActorId,
    assignment_id: assignmentId,
    expires_at: new Date(Date.now() + 3_600_000),
    ...base,
  });
  await s.insert("inbox_states", {
    id: uuidv7(),
    case_id: caseId,
    group_key: `case:${caseId}`,
    actor_id: adminActorId,
    read_through: new Date(),
    ...base,
  });
  await s.insert("case_follows", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: adminActorId,
    following: false,
    ...base,
  });
  await s.insert("case_reminders", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: adminActorId,
    remind_at: new Date(Date.now() + 3_600_000),
    ...base,
  });
  const notificationId = await s.notice({
    id: uuidv7(),
    case_id: caseId,
    assignment_id: assignmentId,
    actor_id: adminActorId,
    kind: "assigned",
    key: `assigned:${assignmentId}:${adminActorId}`,
    send_after: new Date(),
    ...base,
  });
  await s.insert("unsent_texts", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: adminActorId,
    place: "reason:budget",
    body: "Half a reason",
    client_at: new Date(),
    ...base,
  });
  await s.insert("access_codes", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: ctx.participantActorId,
    code_hash: "scrypt$c2FsdA$aGFzaA",
    ...base,
  });
  await s.insert("delivery_failures", {
    id: uuidv7(),
    case_id: caseId,
    assignment_id: assignmentId,
    notification_id: notificationId,
    actor_id: adminActorId,
    failure: "bounced",
    permanent: true,
    said: "HardBounce",
    occurred_at: new Date(),
    ...base,
  });
  const eventId = await s.insert("events", {
    id: uuidv7(),
    type: "case.command_applied",
    subject_id: caseId,
    case_id: caseId,
    payload: { history_id: startHistoryId },
    occurred_at: new Date(),
    ...base,
  });
  const openJobId = await s.insert("jobs", {
    id: uuidv7(),
    organization_id: organizationId,
    kind: "deadline",
    payload: { case_id: caseId },
    key: `deadline:${caseId}`,
    created_by_actor_id: adminActorId,
    run_at: new Date(),
  });
  const completedJobId = await s.insert("jobs", {
    id: uuidv7(),
    organization_id: organizationId,
    kind: "deadline",
    payload: { case_id: caseId },
    completed_at: new Date(),
    created_by_actor_id: adminActorId,
    run_at: new Date(),
  });
  const auditPackageFileId = await seedFile(s, admin, {
    sha256: "2".repeat(64),
    size_bytes: 2048,
    content_type: "application/zip",
    original_name: "case-1-audit-2026-05-03-140500.zip",
    channel: "system",
  });
  const auditPackageId = await s.insert("audit_packages", {
    id: uuidv7(),
    case_id: caseId,
    as_of: new Date(),
    formats: ["json", "pdf", "csv"],
    status: "ready",
    file_id: auditPackageFileId,
    package_hash: "2".repeat(64),
    manifest_hash: "3".repeat(64),
    generator_version: "ofrecord-audit-package/6",
    generated_at: new Date(),
    ...base,
  });
  // A package of several Cases (C7b), naming the one Case this Project holds.
  const severalPackageId = await s.insert("audit_packages", {
    id: uuidv7(),
    case_id: null,
    case_filter: JSON.stringify([{ field: "final_state", value: "active", text: "Active" }]),
    as_of: new Date(),
    formats: ["json"],
    ...base,
  });
  await s.insert("audit_package_cases", {
    id: uuidv7(),
    audit_package_id: severalPackageId,
    case_id: caseId,
    position: 0,
    ...base,
  });
  // The archive timestamp a package's PDF was sealed with (wave 5 fix phase), naming that PDF,
  // kept as a File of its own (service B-4).
  const sealedPdfId = await seedFile(s, admin, {
    sha256: "4".repeat(64),
    size_bytes: 1024,
    content_type: "application/pdf",
    original_name: "project-audit-2026-05-03-140500.pdf",
    channel: "system",
  });
  await s.insert("audit_package_renewals", {
    id: uuidv7(),
    audit_package_id: severalPackageId,
    sequence: 0,
    file_id: sealedPdfId,
    timestamped_at: new Date(),
    valid_until: new Date(Date.now() + 365 * 86_400_000),
    authority: "timestamp.test",
    chain: ["MAA="],
    ...base,
  });
  const pendingUploadId = uuidv7();
  await s.insert("pending_uploads", {
    id: pendingUploadId,
    document_id: documentId,
    storage_key: `uploads/${pendingUploadId}`,
    content_type: "application/pdf",
    size_bytes: 12,
    expires_at: new Date(Date.now() + 3_600_000),
    ...base,
  });
  const delegationId = await s.insert("delegations", {
    id: uuidv7(),
    from_actor_id: adminActorId,
    to_actor_id: ctx.delegateActorId,
    requirement_kinds: ["review"],
    starts_at: new Date(),
    ends_at: new Date(Date.now() + 7 * 86_400_000),
    ...base,
  });
  const auditWatchId = await s.insert("project_audit_watches", {
    id: uuidv7(),
    process_id: processId,
    ...base,
  });
  // The Admin's Teams account, a copy of the card asking them, and one press of it (ADR 0014).
  const { project_id: _, ...orgBase } = base;
  const chatIdentityId = await s.insert("chat_identities", {
    id: uuidv7(),
    actor_id: adminActorId,
    platform: "teams",
    tenant_id: projectId,
    user_id: adminActorId,
    basis: "connected",
    service_url: "https://smba.example.test/teams/",
    conversation_id: `a:${projectId}`,
    connect_nonce: uuidv7(),
    ...orgBase,
  });
  const chatCardId = await s.insert("chat_cards", {
    id: uuidv7(),
    case_id: caseId,
    assignment_id: assignmentId,
    actor_id: adminActorId,
    chat_identity_id: chatIdentityId,
    platform: "teams",
    state: "recording",
    shown_version: 2,
    service_url: "https://smba.example.test/teams/",
    conversation_id: `a:${projectId}`,
    message_id: "1",
    ...base,
  });
  // The Admin's calendar, connected and then disconnected (wave 6, slice C): one per Project, so
  // none is live and the live one per person and provider stays free.
  await s.insert("account_connections", {
    id: uuidv7(),
    actor_id: adminActorId,
    provider: "microsoft",
    purpose: "calendar",
    account: "admin@example.test",
    scopes: ["Calendars.Read"],
    state_nonce: `calendar-${projectId}`,
    revoked_at: new Date(),
    ...orgBase,
    created_by_actor_id: adminActorId,
  });
  // The Slack workspace the Organization added the app to (ADR 0014).
  await s.insert("chat_workspaces", {
    id: uuidv7(),
    platform: "slack",
    tenant_id: `T${projectId}`,
    team_id: `T${projectId}`,
    name: "Example workspace",
    scopes: ["chat:write", "im:write"],
    token_sealed: "sealed",
    ...orgBase,
  });
  await s.insert("chat_interactions", {
    id: uuidv7(),
    case_id: caseId,
    chat_card_id: chatCardId,
    platform: "teams",
    interaction_id: `press-${chatCardId}`,
    actor_id: adminActorId,
    outcome: "Approve",
    ...base,
  });
  // An MCP client the Organization allowed, and the Admin's connection of it (ADR 0013, section 9).
  const oauthClientId = await s.insert("oauth_clients", {
    id: uuidv7(),
    client_id: `https://client.example.test/${projectId}`,
    kind: "metadata_document",
    name: "Example client",
    slug: `example-${projectId}`,
    redirect_uris: ["https://client.example.test/callback"],
    access: "write",
    api_version: "2026-10-11",
    ...orgBase,
  });
  const oauthGrantId = await s.insert("oauth_grants", {
    id: uuidv7(),
    oauth_client_id: oauthClientId,
    actor_id: adminActorId,
    scope: "read write",
    resource: "https://ofrecord.example.test/mcp",
    redirect_uri: "https://client.example.test/callback",
    code_hash: sha256Hex(`code-${projectId}`),
    code_challenge: "challenge",
    code_expires_at: new Date(Date.now() + 60_000),
    code_used_at: new Date(),
    access_hash: sha256Hex(`access-${projectId}`),
    access_expires_at: new Date(Date.now() + 3_600_000),
    refresh_hash: sha256Hex(`refresh-${projectId}`),
    refresh_expires_at: new Date(Date.now() + 86_400_000),
    ...orgBase,
  });
  await s.insert("oauth_retired_tokens", {
    id: uuidv7(),
    oauth_grant_id: oauthGrantId,
    token_hash: sha256Hex(`retired-${projectId}`),
    ...orgBase,
  });
  // An App installed in the Project, its token, its webhook, and a callback on the Case (ADR 0014).
  const appActorId = await s.insert("actors", {
    id: uuidv7(),
    kind: "app",
    display_name: "Expense sync",
    ...orgBase,
  });
  const installationId = await s.insert("installations", {
    id: uuidv7(),
    slug: `expense-sync-${projectId}`,
    name: "Expense sync",
    actor_id: appActorId,
    client_id: `client-${projectId}`,
    secret_hash: sha256Hex(),
    api_version: "2026-10-11",
    manifest: { slug: "expense-sync", name: "Expense sync", scopes: [] },
    project_ids: [projectId],
    approved_by_actor_id: adminActorId,
    approved_at: new Date(),
    ...orgBase,
  });
  await s.insert("actor_grants", {
    id: uuidv7(),
    actor_id: appActorId,
    permission: "project.read",
    project_id: projectId,
    ...orgBase,
  });
  await s.insert("installation_tokens", {
    id: uuidv7(),
    installation_id: installationId,
    token_hash: sha256Hex(`token-${projectId}`),
    expires_at: new Date(Date.now() + 3_600_000),
    ...orgBase,
  });
  await s.insert("signing_secrets", {
    id: uuidv7(),
    installation_id: installationId,
    ciphertext: "sealed",
    hint: "abcd",
    ...orgBase,
  });
  const webhookId = await s.insert("webhooks", {
    id: uuidv7(),
    owner_actor_id: adminActorId,
    url: "https://hooks.example.test/ofrecord",
    api_version: "2026-10-11",
    ...orgBase,
  });
  await s.insert("signing_secrets", {
    id: uuidv7(),
    webhook_id: webhookId,
    ciphertext: "sealed",
    hint: "efgh",
    ...orgBase,
  });
  const callbackId = await s.insert("case_callbacks", {
    id: uuidv7(),
    case_id: caseId,
    installation_id: installationId,
    url: "https://hooks.example.test/wait",
    expires_at: new Date(Date.now() + 86_400_000),
    ...base,
  });
  const deliveryId = await s.insert("webhook_deliveries", {
    id: uuidv7(),
    webhook_id: webhookId,
    event_type: "case.ended",
    body: { id: "event", type: "case.ended" },
    ...orgBase,
  });
  await s.insert("webhook_deliveries", {
    id: uuidv7(),
    case_callback_id: callbackId,
    event_type: "case.ended",
    body: { id: "event", type: "case.ended" },
    ...orgBase,
  });
  await s.insert("webhook_delivery_attempts", {
    id: uuidv7(),
    delivery_id: deliveryId,
    number: 1,
    url: "https://hooks.example.test/ofrecord",
    request_headers: {},
    status_code: 500,
    response_headers: {},
    duration_ms: 12,
    attempted_at: new Date(),
    ...orgBase,
  });
  // An address whose mail bounced, read by the Organization's Members (wave 5).
  await s.insert("email_addresses", {
    id: uuidv7(),
    address: `bounced-${projectId}@example.test`,
    state: "bounced",
    permanent: true,
    failed_at: new Date(),
    ...orgBase,
  });
  // A Draft the Admin's client made on the Case, what happened to it, and the Organization's
  // permission rule and modes (ADR 0013, sections 4 and 9).
  const draftId = await s.insert("drafts", {
    id: uuidv7(),
    case_id: caseId,
    owner_actor_id: adminActorId,
    operation: "create-comment",
    input: { case_id: caseId, body: "Drafted words." },
    input_hash: "3".repeat(64),
    base_version: 2,
    drafted_via: `mcp:example-${projectId}`,
    why: ["text"],
    decision: { effect: "draft", rule: { layer: "builtin", id: "text", version: 1 }, matched: [] },
    confirmation: "Add a comment.",
    status: "open",
    ...base,
  });
  // A second Draft its owner sent as drafted, and its outcome, read as the Case is (wave 6).
  const sentDraftId = await s.insert("drafts", {
    id: uuidv7(),
    case_id: caseId,
    owner_actor_id: adminActorId,
    operation: "create-comment",
    input: { case_id: caseId, body: "Sent words." },
    input_hash: "4".repeat(64),
    base_version: 2,
    drafted_via: `mcp:example-${projectId}`,
    why: ["text"],
    decision: { effect: "draft", rule: { layer: "builtin", id: "text", version: 1 }, matched: [] },
    confirmation: "Add a comment.",
    status: "sent",
    sent_channel: "web",
    resolved_at: new Date(),
    resolved_by_actor_id: adminActorId,
    ...base,
  });
  await s.insert("draft_outcomes", {
    id: uuidv7(),
    case_id: caseId,
    draft_id: sentDraftId,
    outcome: "sent_as_is",
    drafted_via: `mcp:example-${projectId}`,
    drafted_at: new Date(),
    resolved_at: new Date(),
    ...base,
  });
  // The Admin's kept reading of the Project's cases (wave 6, slice V2).
  await s.insert("query_runs", {
    id: uuidv7(),
    actor_id: adminActorId,
    channel: "web",
    why: "kept",
    spec: { measure: "cases" },
    spec_hash: "0".repeat(64),
    as_of: new Date(),
    basis: { permissions: ["project.read"], read: "all" },
    row_ids: [caseId],
    result: { total: 1 },
    result_hash: "0".repeat(64),
    code_version: "development",
    computed_at: new Date(),
    ...base,
  });
  await s.insert("draft_events", {
    id: uuidv7(),
    draft_id: draftId,
    kind: "made",
    actor_id: adminActorId,
    channel: `mcp:example-${projectId}`,
    ...orgBase,
  });
  // The Admin's conversation with the assistant about the Case, and one turn (wave 6).
  const conversationId = await s.insert("conversations", {
    id: uuidv7(),
    owner_actor_id: adminActorId,
    scope: { kind: "case", project_id: projectId, case_id: caseId },
    title: "What is missing?",
    ...orgBase,
  });
  await s.insert("conversation_turns", {
    id: uuidv7(),
    conversation_id: conversationId,
    role: "person",
    text: "What is missing?",
    started_at: new Date(),
    ...orgBase,
  });
  // The Admin's case brief, holding the Draft above (wave 6, slice E).
  await s.insert("case_briefs", {
    id: uuidv7(),
    case_id: caseId,
    owner_actor_id: adminActorId,
    trigger: "person",
    draft_id: draftId,
    basis: { case_version: 2, items: [] },
    basis_hash: "5".repeat(64),
    adapter: "fixture",
    model_name: "fixture",
    model_version: "1",
    made_at: new Date(),
    ...base,
  });
  await s.insert("permission_rules", {
    id: uuidv7(),
    rule_id: uuidv7(),
    version: 1,
    layer: "project",
    effect: "draft",
    name: "Comments wait for a person",
    operations: ["create-comment"],
    examples: JSON.stringify([{ operation: "create-comment", channel: "mcp", expect: "draft" }]),
    ...base,
  });
  await s.insert("permission_modes", {
    id: uuidv7(),
    layer: "project",
    channel_kind: "mcp",
    modes: ["default"],
    ...base,
  });
  // The Admin's first open of the Assignment and of the cited Version (docs/audit-package.md).
  await s.insert("case_opens", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: adminActorId,
    assignment_id: assignmentId,
    channel: "web",
    opened_at: new Date(),
    ...base,
  });
  await s.insert("case_opens", {
    id: uuidv7(),
    case_id: caseId,
    actor_id: adminActorId,
    document_version_id: documentVersionId,
    document_id: documentId,
    channel: "email",
    opened_at: new Date(),
    ...base,
  });
  // A Meeting about the Case the Admin captures, its link, the Admin as attendee, the gate's
  // answer, and a segment (wave 6; ADR 0018).
  const meetingId = await s.insert("meetings", {
    id: uuidv7(),
    title: "Risk review",
    starts_at: new Date(),
    source: "ofrecord",
    capture_state: "capturing",
    capture_actor_id: adminActorId,
    ...base,
  });
  await s.insert("meeting_cases", {
    id: uuidv7(),
    meeting_id: meetingId,
    case_id: caseId,
    ...base,
  });
  await s.insert("meeting_attendees", {
    id: uuidv7(),
    meeting_id: meetingId,
    actor_id: adminActorId,
    name: "Admin",
    kind: "member",
    ...base,
  });
  await s.insert("meeting_consent_events", {
    id: uuidv7(),
    meeting_id: meetingId,
    kind: "gate_answered",
    actor_id: adminActorId,
    occurred_at: new Date(),
    ...base,
  });
  await s.insert("transcript_segments", {
    id: uuidv7(),
    meeting_id: meetingId,
    sequence: 1,
    starts_ms: 0,
    ends_ms: 1000,
    text: "This meeting is transcribed.",
    channel: 0,
    speaker_source: "channel",
    speaker_actor_id: adminActorId,
    adapter: "fixture",
    model_name: "fixture",
    model_version: "1",
    ...base,
  });
  // A Teams thread the Admin linked to the Case (wave 6, slice K1; ADR 0014, section 7).
  const contextItemId = await s.insert("context_items", {
    id: uuidv7(),
    source: "teams",
    kind: "chat_thread",
    external_id: `19:${projectId}@thread.v2`,
    url: "https://teams.microsoft.com/l/message/19:x/1",
    title: "Second quote",
    excerpt: "Can we get a second quote?",
    body: "Can we get a second quote?",
    content_hash: "c".repeat(64),
    author_name: "Admin",
    occurred_at: new Date(),
    outside: false,
    connector: "fixture",
    fetched_at: new Date(),
    ...base,
  });
  await s.insert("context_links", {
    id: uuidv7(),
    context_item_id: contextItemId,
    case_id: caseId,
    linked_by: "person",
    linked_by_actor_id: adminActorId,
    linked_at: new Date(),
    ...base,
  });
  // The Admin's own notes for the Meeting (wave 6, slice C).
  await s.insert("personal_notes", {
    id: uuidv7(),
    meeting_id: meetingId,
    owner_actor_id: adminActorId,
    content: { type: "doc", content: [] },
    client_at: new Date(),
    ...base,
  });
  // A Teams Meeting linked to the Case: the System's subscription, a segment, and Copilot's summary.
  const teamsMeetingId = await s.insert("meetings", {
    id: uuidv7(),
    title: "Kickoff",
    starts_at: new Date(),
    source: "teams",
    platform_state: "fetched",
    platform_meeting: { tenant_id: "t", organizer_id: "o", online_meeting_id: "m" },
    ...base,
  });
  await s.insert("meeting_cases", {
    id: uuidv7(),
    meeting_id: teamsMeetingId,
    case_id: caseId,
    ...base,
  });
  await s.insert("meeting_attendees", {
    id: uuidv7(),
    meeting_id: teamsMeetingId,
    actor_id: adminActorId,
    name: "Admin",
    kind: "member",
    ...base,
  });
  // Written by the System, as the Graph fetch writes them.
  await s.asSystem(organizationId, async (system) => {
    await s.insert("transcript_segments", {
      id: uuidv7(),
      meeting_id: teamsMeetingId,
      sequence: 1,
      starts_ms: 0,
      ends_ms: 1000,
      text: "Welcome.",
      speaker_label: "Admin",
      speaker_source: "platform",
      adapter: "platform",
      model_name: "teams",
      model_version: "webvtt",
      ...base,
      created_by_actor_id: system,
    });
    await s.insert("platform_summaries", {
      id: uuidv7(),
      meeting_id: teamsMeetingId,
      platform: "teams",
      product: "Microsoft 365 Copilot",
      source_id: "insight-1",
      content: { notes: [], action_items: [] },
      content_hash: "0".repeat(64),
      fetched_at: new Date(),
      ...base,
      created_by_actor_id: system,
    });
    await s.insert("platform_subscriptions", {
      id: uuidv7(),
      platform: "teams",
      meeting_id: teamsMeetingId,
      subscription_id: `sub-${projectId}`,
      expires_at: new Date(Date.now() + 86_400_000),
      secret_hash: "0".repeat(64),
      ...base,
      created_by_actor_id: system,
    });
  });
  // An export of the audit log the Admin asked for, still queued (wave 7, SA-3).
  const exportId = await s.insert("exports", {
    id: uuidv7(),
    kind: "audit_log",
    filters: JSON.stringify({}),
    as_of: new Date(),
    ...orgBase,
    created_by_actor_id: adminActorId,
  });
  // A legal hold over the Case, placed by the Admin, a records officer, and what the owner's
  // records functions write under it: an export, a removal, and earlier words kept (slice F).
  const legalHoldId = await s.insert("legal_holds", {
    id: uuidv7(),
    name: "Hold on the case",
    kind: "litigation",
    reason: "A notice of claim.",
    case_ids: [caseId],
    ...orgBase,
    created_by_actor_id: adminActorId,
  });
  await s.asRecordsFunction(async () => {
    await s.insert("hold_exports", {
      id: uuidv7(),
      legal_hold_id: legalHoldId,
      items: JSON.stringify([]),
      counts: {},
      ...orgBase,
      created_by_actor_id: adminActorId,
    });
    await s.insert("disposals", {
      id: uuidv7(),
      subject_kind: "transcript_segments",
      meeting_id: teamsMeetingId,
      retention_class: "intermediary_transcript",
      citation: "GRS 5.2, item 020",
      count: 1,
      subject_ids: [uuidv7()],
      hashes: ["0".repeat(64)],
      ...orgBase,
      created_by_actor_id: adminActorId,
    });
    await s.insert("held_copies", {
      id: uuidv7(),
      subject_kind: "personal_notes",
      subject_id: uuidv7(),
      legal_hold_ids: [legalHoldId],
      content: { type: "doc" },
      content_hash: "0".repeat(64),
      ...orgBase,
      created_by_actor_id: adminActorId,
    });
  });
  const org = { id: organizationId, adminActorId };
  const runIn = { id: projectId, processId, processVersionId };
  // Check runs by the Admin: one on the Case, one that joined no Case.
  await s.insert("check_runs", rowOf.checkRun(org, runIn, { case_id: caseId }) as SeedRow);
  await s.insert("check_runs", rowOf.checkRun(org, runIn) as SeedRow);
  // One event of each kind read through its subject's rule, about a subject of the Admin's some
  // session cannot read, so the oracle's comparison holds each rule (ADR 0011; PR 3 review S1).
  // A background job's end is read as its subject's row is (quality web-5b, A-5): the Admin's own
  // brief on the Case, their export, which names no Project, and the import they made and applied.
  const subjectEvents: [string, string, Record<string, unknown>, Record<string, unknown>?][] = [
    ["document.updated", documentId, {}],
    ["document_version.ready", documentVersionId, { document_id: documentId }],
    ["comment.updated", commentId, {}],
    ["draft.changed", draftId, {}],
    ["meeting.changed", meetingId, {}],
    ["transcript.changed", meetingId, {}],
    ["view.updated", ownViewId, { shared: false, owner_actor_id: adminActorId }],
    ["brief.changed", caseId, { actor_id: adminActorId, meeting_id: null }, { case_id: caseId }],
    ["export.changed", exportId, { export_id: exportId, status: "ready" }, { project_id: null }],
    ["import.changed", importJobId, { import_id: importJobId, status: "applied" }],
  ];
  for (const [type, subjectId, payload, row] of subjectEvents) {
    await s.insert("events", {
      id: uuidv7(),
      type,
      subject_id: subjectId,
      payload,
      occurred_at: new Date(),
      ...base,
      ...row,
    });
  }
  return {
    id: projectId,
    objectId,
    recordId,
    processId,
    processVersionId,
    caseId,
    startHistoryId,
    decideHistoryId,
    caseRequirementId,
    assignmentId,
    documentId,
    fileId,
    renditionFileId,
    documentVersionId,
    decisionId,
    commentId,
    pageId,
    pageRevisionId,
    commentVersionId,
    commentResolutionId,
    sharedViewId,
    ownViewId,
    magicLinkId,
    magicLinkHash,
    notificationId,
    eventId,
    openJobId,
    completedJobId,
    auditPackageId,
    auditPackageFileId,
    severalPackageId,
    pendingUploadId,
    delegationId,
    auditWatchId,
  };
}
