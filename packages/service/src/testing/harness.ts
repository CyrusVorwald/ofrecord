import { randomBytes } from "node:crypto";
import { createDb, type Db } from "@ofrecord/db";
import { databaseNow, databaseUrl } from "@ofrecord/db/testing";
import type {
  ChatPorts,
  ModelPort,
  OutboundEmail,
  PdfRendererPort,
  Ports,
  TextCompletionPort,
  TranscriptionPort,
} from "@ofrecord/ports";
import { type FakeClock, fakeClock, memoryTenantConsent } from "@ofrecord/ports/testing";
import type {
  CommandResult,
  HistoryEntryPublic,
  ProcessDefinition,
  Refusal,
  RefusalCode,
  Requirement,
} from "@ofrecord/schemas";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { type SQL, sql } from "drizzle-orm";
import { expect } from "vitest";
import type { z } from "zod";
import type { ResolvedLink } from "../auth/magic-links.ts";
import type { CreatedOrganization } from "../bootstrap.ts";
import type { ProjectionReport } from "../cases/projections.ts";
import { isServiceError, type ServiceError } from "../errors.ts";
import { eventFollowers } from "../event-followers.ts";
import { createService, type Service, type Worker } from "../index.ts";
import { maintenanceTasks } from "../maintenance.ts";
import { raiseFailedJob } from "../notifications/raise.ts";
import type { AssignmentNotice } from "../notifications/templates.ts";
import { ensureRole } from "../organization/writes.ts";
import { asSystem } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import type {
  ActingActor,
  CallerContext,
  OperationContext,
  RegistryDeps,
  ServiceDefaults,
  ServiceDeps,
} from "../registry/definition.ts";
import { exactlyOne, rows, type Tx, withSession } from "../session/index.ts";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import { EMITTED, recordCovered } from "./coverage.ts";
import { fakePorts } from "./ports.ts";
import { scriptedSpeech, webVttTranscripts } from "./transcription.ts";

export type Person = "admin" | "requester" | "reviewer" | "approver";

/**
 * One Organization with an Admin, a requester who holds the Requester Role, and a reviewer and an
 * approver who hold Contributor, on the test file's own clone of the database (DECISIONS.md).
 * `run` executes an operation as one of them and records it for the coverage check.
 */
export interface Harness {
  db: Db;
  /**
   * What the service was built with, and its registry, for a test that runs an operation or a
   * worker directly.
   */
  deps: RegistryDeps;
  service: Service;
  clock: FakeClock;
  ports: ReturnType<typeof fakePorts>;
  organization: CreatedOrganization & { projectId: string };
  slug: string;
  people: Record<Person, ActingActor & { memberId: string; email: string }>;
  caller(person: Person, extra?: Partial<CallerContext>): CallerContext;
  run<T = unknown>(
    operation: string,
    person: Person | CallerContext,
    input: unknown,
    extra?: Partial<CallerContext>,
  ): Promise<T>;
  /** Runs a list operation from its first page to its last, and returns every page in order. */
  runAll<P extends { next_cursor: string | null }>(
    operation: string,
    person: Person | CallerContext,
    input: Record<string, unknown>,
  ): Promise<P[]>;
  /** Runs `fn` in a transaction under `person`'s session, for setup no operation covers. */
  sql<T>(person: Person | "system", fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** The details of the audit events of one kind about one subject, oldest first. */
  auditDetails<T = Record<string, unknown>>(kind: string, subjectId: string): Promise<T[]>;
  /** Runs `fn` as a handler runs, as `person`: the events it queues are written last. */
  inContext<T>(person: Person, fn: (ctx: OperationContext) => Promise<T>): Promise<T>;
  /**
   * Grants a Role by name to a person as the Admin, Organization-wide when `projectId` is null,
   * through `grant-role`: open Cases the grant reaches are re-projected.
   */
  grantRole(person: Person, role: string, projectId?: string | null): Promise<void>;
  /** The id of the Role named `name`. */
  roleId(name: string): Promise<string>;
  /**
   * A Document, or `documentId`, with ready Versions added by `by`, the requester unless named,
   * each holding `text`, or its name and number.
   */
  seedDocument(input: {
    name: string;
    typeSlug: string;
    /** The Document's Project, or null for one of the Organization. */
    projectId: string | null;
    versions?: number;
    by?: Person;
    documentId?: string;
    text?: string;
  }): Promise<{ documentId: string; versionIds: string[] }>;
  /** The service's worker over the test database; `runOnce` drains due jobs. */
  worker: Worker;
  /**
   * Runs a worker's due jobs (the harness's by default) until none is left; returns how many ran.
   * Throws, naming the kinds still due, when jobs are due after `DRAIN_PASSES` passes, so a job that
   * queues itself without end fails the test instead of leaving work undone behind its asserts; and
   * when the harness closes while it runs, so a drain its test's timeout abandoned ends there.
   */
  drain(other?: Worker): Promise<number>;
  /** The messages sent to a person for this Organization's notices, oldest first. */
  mailTo(person: Person): Promise<OutboundEmail[]>;
  /** The emailed link's secret in a message's text, or throws. */
  linkIn(message: OutboundEmail): string;
  /**
   * The last message sent to a person for a notice of `kind` (an Assignment's, `assigned` unless
   * named) on the Requirement `requirementId`, with its link's secret and the link it opens; throws
   * when there is none or it does not open. Found by the notice, never by its words.
   */
  linkFor(
    person: Person,
    requirementId: string,
    kind?: AssignmentNotice["kind"],
  ): Promise<{ message: OutboundEmail; secret: string; link: ResolvedLink }>;
  /** Records a decision as a person in the Organization's Project; `extra` adds to the body. */
  decide<T = StartedCase>(
    person: Person,
    caseId: string,
    requirementId: string,
    outcome: string,
    extra?: Record<string, unknown>,
  ): Promise<T>;
  /**
   * A purchase request of 30000 with its documents bound and submitted by the requester: Budget
   * review and Legal review open. The documents' processing runs while they are seeded; no job runs
   * after the submission.
   */
  submittedPurchase(input?: {
    vendor?: string;
    item?: string;
    /** 30000 unless named, so Legal review applies. */
    amount?: string;
    processId?: string;
  }): Promise<StartedCase["case"]>;
  /**
   * Saves a new version of a Process, `change` applied to its current definition, over that version
   * as its base: the purchase request's in the Organization's Project unless named.
   */
  reviseProcess(
    change: (definition: ProcessDefinition) => ProcessDefinition,
    at?: { projectId?: string; processId?: string },
  ): Promise<void>;
  /** Whom the open Assignments of a case's requirement ask, a person or a role, oldest first. */
  openAssignees(
    caseId: string,
    requirementId: string,
  ): Promise<{ actor_id: string | null; role: string | null }[]>;
  /** The sentences of a case's history as the Admin reads it, in the Organization's Project unless named. */
  historySentences(caseId: string, projectId?: string): Promise<string[]>;
  /**
   * Removes a person through `remove-member` as the Admin; answers the function that brings them
   * back with the grants they held, through `invite-member`, and signs them in again.
   */
  removeMember(person: Person): Promise<() => Promise<void>>;
  /**
   * Revokes a person's grants in force through `revoke-role` as the Admin: of one Role when `role`
   * is given, and only the Organization-wide ones when `projectId` is null.
   */
  revokeGrants(person: Person, filter?: { role?: string; projectId?: null }): Promise<void>;
  /** An active member granted `role` in the Organization's Project, as a caller for `run`. */
  addMember(subject: string, displayName: string, role?: string): Promise<CallerContext>;
  /**
   * Renames or disables an Actor. No operation does either and `ofrecord_app` may not, so the owner
   * writes past row-level security; answers the function that writes the old values back.
   */
  updateActor(
    actorId: string,
    set: { display_name?: string; disabled_at?: Date | null },
  ): Promise<() => Promise<void>>;
  /** The public origin links point at. */
  publicUrl: string;
  /** Swaps the typed-decision adapter the service calls from now on. */
  /** The typed-decision adapter the next calls use; none, as a profile that selects none. */
  useModel(model: ModelPort | undefined): void;
  /** Serves text completion with `text`, or none (ADR 0009, section 2). */
  useText(text: TextCompletionPort | undefined): void;
  /**
   * Installs the purchase request template in the Organization's Project and grants its Roles:
   * the reviewer Finance and Legal, the approver Approver; the requester holds Requester already.
   */
  installPurchaseRequest(): Promise<PurchaseRequest>;
  /** Enables a template as the Admin, in the Organization's Project unless `projectId` is named. */
  enable(template: string, projectId?: string): Promise<Enabled>;
  /** Starts a purchase request from inline intake values, as the requester unless `by` is named. */
  startPurchase<T = StartedCase>(input: {
    amount: string;
    vendor?: string;
    /** What is bought, which titles the case; the vendor's text unless named. */
    item?: string;
    reason?: string;
    by?: Person | CallerContext;
    /** The Organization's Project unless named, with the Process it names there. */
    projectId?: string;
    processId?: string;
    recordId?: string | undefined;
  }): Promise<T>;
  /**
   * Seeds a quote and a justification and binds each toward the documents Requirement, added as
   * `by`, the requester unless named.
   */
  bindQuoteAndJustification(
    caseId: string,
    by?: Person,
  ): Promise<{ quote: SeededDocument; justification: SeededDocument }>;
  /**
   * Starts a purchase request of 30000 (so Legal review applies), binds its documents, submits
   * them as the requester, and approves Budget and Legal review as the reviewer, leaving Approval
   * open and waiting on the approver.
   */
  purchaseToApproval(input?: { vendor?: string; item?: string }): Promise<StartedCase>;
  /**
   * A case of a one-Requirement Process, Sign-off, whose Approval (Approve, Reject) is emailed to
   * the approver at once, with the link that message carries: a lighter case than
   * `purchaseToApproval` for a test about the emailed page rather than the purchase flow (quality
   * api D-18). `title` names the case and is in its email.
   */
  emailedApproval(title: string): Promise<{
    case: StartedCase["case"];
    message: OutboundEmail;
    secret: string;
    link: ResolvedLink;
  }>;
  /** As `run`, returning the status and the replay flag too. */
  runFull<T = unknown>(
    operation: string,
    person: Person | CallerContext,
    input: unknown,
    extra?: Partial<CallerContext>,
  ): Promise<{ status: number; body: T; replayed: boolean; syncId: number }>;
  /**
   * Has each person hear of mentions, replies, and a raised ceiling at once rather than in the
   * daily summary, everyone when none is named, for a test about those notices' own sends.
   */
  noticesAtOnce(...persons: Person[]): Promise<void>;
  /**
   * Claims `tenant` as the Organization's Microsoft tenant by the admin consent round trip, as an
   * administrator does in Settings (SB-1), through Entra pretended in memory.
   */
  claimMicrosoftTenant(tenant: string): Promise<void>;
  close(): Promise<void>;
}

export interface PurchaseRequest {
  projectId: string;
  objectId: string;
  processId: string;
  processVersionId: string;
  formId: string;
}

type Enabled = {
  object_id: string;
  form_id: string;
  process: { id: string; current_version_id: string };
};

interface SeededDocument {
  documentId: string;
  versionIds: string[];
}

/**
 * A job's last error that says the database turned the attempt away, not that the job failed: the
 * service's own `busyDatabase` sentence and the pool's and server's refusals under load.
 */
const BUSY_DATABASE =
  "OfRecord is busy|too many clients|remaining connection slots|timeout exceeded when trying to connect|connection terminated due to connection timeout|canceling statement due to (lock|statement) timeout|terminating connection";

/** The shape every command answers with. */
export type StartedCase = z.infer<typeof CommandResult>;

export const hasDatabase = () => databaseUrl() !== undefined;

/**
 * A list read one row a page, from its first page to its last, beside the same list read in one
 * page of 200 (quality schemas A-16): a test asserts the two hold the same rows, in the same order,
 * and that more than one page was read.
 */
export async function readOneByOne<T>(
  h: Pick<Harness, "run" | "runAll">,
  operation: string,
  person: Person,
  input: Record<string, unknown> = {},
) {
  const pages = await h.runAll<{ items: T[]; next_cursor: string | null }>(operation, person, {
    ...input,
    limit: 1,
  });
  const whole = await h.run<{ items: T[] }>(operation, person, { ...input, limit: 200 });
  return { pages: pages.length, byOne: pages.flatMap((p) => p.items), whole: whole.items };
}

/** A request through an emailed link, as the API builds it. */
export const linkCaller = (link: ResolvedLink, signedInAs?: string): CallerContext => ({
  session: link.session,
  actor: link.actor,
  channel: "email",
  magicLink: { id: link.id, ...(signedInAs ? { signedInAs } : {}) },
});

/** A decision through the link, toward its own Case and Requirement unless `body` names others. */
export const decideByLink = (
  h: Harness,
  link: ResolvedLink,
  outcome: string,
  { signedInAs, ...body }: { signedInAs?: string } & Record<string, unknown> = {},
) =>
  h.runFull("decide", linkCaller(link, signedInAs), {
    project_id: link.projectId,
    case_id: link.caseId,
    requirement_id: link.requirementId,
    outcome,
    ...body,
  });

/** Runs `query` as the owner with row-level security lifted from `tables`, to stage rows no operation writes. */
export const asOwner = (h: Harness, tables: string[], query: SQL) =>
  h.db.transaction(async (tx) => {
    const force = async (how: string) => {
      for (const t of tables)
        await tx.execute(sql.raw(`ALTER TABLE "${t}" ${how} ROW LEVEL SECURITY`));
    };
    await force("NO FORCE");
    await tx.execute(query);
    await force("FORCE");
  });

/** A projection report that names no difference. */
export const isClean = (r: ProjectionReport) =>
  r.requirements.length === 0 &&
  r.assignments.opened.length === 0 &&
  r.assignments.updated.length === 0 &&
  r.assignments.closed.length === 0 &&
  r.case.final_state === null &&
  r.case.stage_ids === null;

/** A refusal with `code`. */
export const refusedWith =
  (code: RefusalCode) =>
  (e: unknown): e is ServiceError =>
    isServiceError(e, "refused") && (e.details.refusal as Refusal).code === code;
export const isNotFound = (e: unknown) => isServiceError(e, "not_found");
export const isNotPermitted = (e: unknown) => isServiceError(e, "not_permitted");

/** Expects `promise` to fail with a service error or refusal of `code`, and `message` if given. */
/** Each Role of the harness's Organization by name to its id, as the administration tests name them. */
export async function roleIds(h: Harness): Promise<Record<string, string>> {
  const page = await h.run<{ items: { id: string; name: string }[] }>("list-roles", "admin", {});
  return Object.fromEntries(page.items.map((r) => [r.name, r.id]));
}

export const fails = (promise: Promise<unknown>, code: string, message?: string) =>
  expect(promise).rejects.toSatisfy(
    (e) =>
      isServiceError(e) &&
      (e.code === code || (e.details.refusal as { code?: string } | undefined)?.code === code) &&
      (message === undefined || e.message === message),
  );

/** The error an operation answers with, or throws when it succeeds. */
export async function failure(run: Promise<unknown>): Promise<ServiceError> {
  try {
    await run;
  } catch (error) {
    if (isServiceError(error)) return error;
    throw error;
  }
  throw new Error("expected the operation to fail");
}

/**
 * How long `untilWaiting` polls before it fails: two thirds of a service test's own timeout
 * (`vitest.config.ts`, 30 s here and 90 s on CI's slower runner), so a session that is slow to
 * reach its lock under load is still waited for, and one that never does fails with the helper's
 * count, leaving the last third for the test's setup and the rest of its steps.
 */
const WAIT_LIMIT_MS = process.env.CI ? 60_000 : 20_000;

/**
 * True once at least `n` sessions of the test database match `where` in pg_stat_activity; or,
 * given `work`, false once that settles first, as a test that allows either outcome expects. It
 * answers only once its poll has stopped: a poll left running after a race had answered went on
 * into the next test (the quality sweep's db flake, `packages/db/src/holds.test.ts`). Throws if
 * neither happens within `WAIT_LIMIT_MS`.
 */
export async function untilWaiting(
  h: Harness,
  where: SQL,
  n = 1,
  work?: Promise<unknown>,
): Promise<boolean> {
  let ended = false;
  const end = () => {
    ended = true;
  };
  work?.then(end, end);
  const deadline = Date.now() + WAIT_LIMIT_MS;
  let seen = 0;
  while (!ended && Date.now() < deadline) {
    const waiting = await h.db.execute(
      sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND ${where}`,
    );
    seen = waiting.rows.length;
    if (seen >= n) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (ended) return false;
  throw new Error(`${seen} of ${n} sessions were waiting after ${WAIT_LIMIT_MS / 1000} s`);
}

/**
 * Starts `runs` together while a transaction as `person` holds `lock` (a `SELECT ... FOR UPDATE`)
 * until each waits on that row, then lets them go, so they meet at the row as requests sent at
 * the same moment do; how each ended.
 */
export async function atOnce<T>(
  h: Harness,
  person: Person | "system",
  lock: SQL,
  runs: readonly (() => Promise<T>)[],
): Promise<PromiseSettledResult<T>[]> {
  const held = await h.sql(person, async (tx) => {
    await tx.execute(lock);
    const all = Promise.allSettled(runs.map((run) => run()));
    await untilWaiting(h, sql`wait_event_type = 'Lock'`, runs.length);
    return { all };
  });
  return held.all;
}

export interface HarnessOptions {
  defaults?: Partial<ServiceDefaults>;
  publicUrl?: string;
  /** Chat adapters by platform, so approval cards are sent (ADR 0014); none by default. */
  chat?: ChatPorts;
  /** A real PDF renderer in place of the static fake; the caller closes it. */
  pdfRenderer?: PdfRendererPort;
  /** Reads a client's metadata document in place of the network, when one is allowed. */
  fetchClientMetadata?: (url: string) => Promise<string>;
  /** The transcription adapter capture relays to (wave 6); a scripted one by default, null for none. */
  transcription?: TranscriptionPort | null;
  /** Meeting platforms and calendars (wave 6, slice C); none by default. */
  meetingPlatforms?: Ports["meetingPlatforms"];
  calendars?: Ports["calendars"];
  /**
   * Where the harness records each operation a test runs and each event kind it emits, for the
   * coverage gate (coverage.ts); a test of the harness itself passes its own.
   */
  record?: (line: string) => void;
}

const linkPattern = /\/email\/([A-Za-z0-9_-]{43})/;

/** The notice a sent message carries, from its `Message-ID` of `<notice>@host`. */
export const noticeIdOf = (message: OutboundEmail): string | undefined =>
  /^<([^.@]+)@/.exec(message.headers?.["Message-ID"] ?? "")?.[1];

/**
 * A review a test adds to a case or a definition inline: decided by anyone `role` names, once,
 * after the requirements `dependsOn` names.
 */
export const inlineReview = (
  id: string,
  name: string,
  role: string,
  dependsOn?: string[],
): Requirement => ({
  id,
  name,
  kind: "review",
  ...(dependsOn ? { dependsOn } : {}),
  satisfiedBy: { any: true },
  assignment: { role },
});

/**
 * The passes a drain runs before it asks what is still due. Twenty were too few for work that is
 * deep by design: the hourly summary chain catches up one slot a pass (notifications/digest.ts), so
 * a test that moves the clock on leaves it a pass per hour behind, 744 for a month, and a webhook
 * wait far behind sends a batch a pass. A test that moves the clock a month on drains only its own
 * kinds.
 */
export const DRAIN_PASSES = 1000;

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const url = databaseUrl();
  if (!url) throw new Error("No test database: the db package's global setup did not run");
  const record = options.record ?? recordCovered;
  // Four sessions a file, not the server's ten: the test cluster serves every worktree's files at
  // once, three a run and several runs (end-of-wave fix list, 29 October).
  const { db, pool } = createDb(url, { max: 4 });
  const clock = fakeClock(new Date(databaseNow()));
  const ports = fakePorts(clock, options.pdfRenderer ? { pdfRenderer: options.pdfRenderer } : {});
  const publicUrl = options.publicUrl ?? "http://localhost:3000";
  const given: ServiceDeps = {
    db,
    ports: {
      ...ports.ports,
      ...(options.chat ? { chat: options.chat } : {}),
      ...(options.transcription !== null && {
        transcription: options.transcription ?? scriptedSpeech().port,
      }),
      transcripts: webVttTranscripts,
      ...(options.meetingPlatforms && { meetingPlatforms: options.meetingPlatforms }),
      ...(options.calendars && { calendars: options.calendars }),
    },
    clock,
    release: "development",
    followers: eventFollowers,
    maintenance: maintenanceTasks,
    raiseFailedJob,
    defaults: {
      require_sign_in_for_decisions: false,
      sign_in: { provider: "oidc", issuer_host: "id.example.com" },
      sign_up: { offered: true, blocked_domains: ["burner.example"] },
      mcp_tier4_enabled: true,
      checks_ceiling: "decide",
      checks_organization_default: "profile",
      checks_timeout_ms: 2000,
      checks_sample_rate: 0.1,
      external_participant_links: true,
      mcp_enabled: true,
      oauth_metadata_documents: true,
      webhook_destinations: { hosts: null, private_addresses: true, http: true },
      meeting_capture: "transcript",
      calendar_reading: true,
      platform_notifications: true,
      // The paused native meetings stay tested (DECISIONS.md); a test turns them off to see them refuse.
      native_meetings: true,
      deployment_shape: "dev",
      legal_holds: true,
      ...options.defaults,
    },
    publicUrl,
    ...(options.fetchClientMetadata ? { fetchClientMetadata: options.fetchClientMetadata } : {}),
    // The emit-coverage check (registry-coverage.test.ts) reads which operations and jobs wrote one.
    observeEvents: (subject, written) => {
      if (written > 0) record(`${EMITTED}${subject.kind}:${subject.name}`);
    },
  };
  const service = createService(given);
  // A worker a test builds directly runs operations through the service's own registry.
  const deps: RegistryDeps = { ...given, registryCall: service.execute };
  let claimedTenant = false;
  const slug = `org-${randomBytes(3).toString("hex")}`;
  const created = await service.createOrganization({
    name: `Org ${slug}`,
    slug,
    project: { name: "Purchasing", slug: "purchasing" },
    admin: {
      email: "admin@example.com",
      displayName: "Avery Admin",
      issuer: "https://idp.test",
      subject: "admin",
    },
    // UTC, every day, no holidays: the calendar the deadline tests count in, each setting its own.
    calendar: {
      time_zone: "UTC",
      working_days: [0, 1, 2, 3, 4, 5, 6],
      holidays: "none",
      closed_days: [],
    },
  });
  if (!created.projectId) throw new Error("The organization has no project.");
  const organization = { ...created, projectId: created.projectId };
  const session = {
    organizationId: organization.organizationId,
    actorId: organization.admin.actorId,
  };
  const people = {
    admin: {
      id: organization.admin.actorId,
      kind: "member" as const,
      displayName: "Avery Admin",
      memberId: organization.admin.memberId,
      email: "admin@example.com",
    },
  } as Harness["people"];
  // The Requester Role as the template makes it, which installing the template then keeps, so a
  // requester reads their own cases from the start.
  const requesterRoleId = await withSession(db, session, (tx) =>
    ensureRole(tx, session, "Requester", purchaseRequestTemplate.roles.Requester),
  );
  for (const [person, name, roleId] of [
    ["requester", "Riley Requester", requesterRoleId],
    ["reviewer", "Rowan Reviewer", organization.roles.Contributor],
    ["approver", "Ada Approver", organization.roles.Contributor],
  ] as const) {
    const email = `${person}@example.com`;
    const created = await service.createMember(session, {
      email,
      displayName: name,
      issuer: "https://idp.test",
      subject: person,
      status: "active",
      grants: [{ roleId, projectId: organization.projectId }],
    });
    people[person] = {
      id: created.actorId,
      kind: "member",
      displayName: name,
      memberId: created.memberId,
      email,
    };
  }
  const caller: Harness["caller"] = (person, extra = {}) => ({
    session: { organizationId: organization.organizationId, actorId: people[person].id },
    actor: { id: people[person].id, kind: "member", displayName: people[person].displayName },
    channel: "api",
    ...extra,
  });
  /**
   * Runs an operation; `recorded` says whether the coverage gate counts it. A test's own call
   * counts; a call this harness makes as setup, such as granting a Role or adding a file, does not,
   * so "every registry operation runs to a success" is met by a call a test makes (service T1-d1).
   */
  const execute = async <T>(
    recorded: boolean,
    operation: string,
    person: Person | CallerContext,
    input: unknown,
    extra?: Partial<CallerContext>,
  ): Promise<{ status: number; body: T; replayed: boolean; syncId: number }> => {
    const context = typeof person === "string" ? caller(person, extra) : { ...person, ...extra };
    const note = (line: string) => {
      if (recorded) record(`${operation}:${line}`);
    };
    try {
      const result = await service.execute(operation, context, input);
      note(String(result.status));
      return result as never;
    } catch (error) {
      const code = isServiceError(error) ? error.code : "error";
      const refusal = isServiceError(error, "refused") && (error.details.refusal as Refusal).code;
      note(refusal ? `refused:${refusal}` : code);
      throw error;
    }
  };
  const runFull: Harness["runFull"] = (operation, person, input, extra) =>
    execute(true, operation, person, input, extra);
  /** As `runFull`, for the harness's own setup, which the coverage gate does not count. */
  const setup = <T = unknown>(operation: string, person: Person, input: unknown) =>
    execute<T>(false, operation, person, input);
  const runAll: Harness["runAll"] = async <P extends { next_cursor: string | null }>(
    operation: string,
    person: Person | CallerContext,
    input: Record<string, unknown>,
  ) => {
    const pages: P[] = [];
    let cursor: string | null = null;
    do {
      const { body }: { body: P } = await runFull<P>(
        operation,
        person,
        cursor ? { ...input, cursor } : input,
      );
      pages.push(body);
      cursor = body.next_cursor;
    } while (cursor);
    return pages;
  };
  // "system": as the Organization's System Actor, which reads every notice (ADR 0012).
  const runSql: Harness["sql"] = (person, fn) =>
    person === "system"
      ? withSession(db, caller("admin").session, (tx) =>
          asSystem(tx, caller("admin").session, (inner) => fn(inner)),
        )
      : withSession(db, caller(person).session, fn);
  const roleIdNamed = async (name: string) => {
    const found = await runSql("admin", (tx) =>
      tx.execute(sql`SELECT id FROM roles WHERE name = ${name}`),
    );
    const id = found.rows[0]?.id as string | undefined;
    if (!id) throw new Error(`There is no role named ${name}.`);
    return id;
  };
  const grantRole: Harness["grantRole"] = async (
    person,
    role,
    projectId = organization.projectId,
  ) => {
    // An identical grant is not added twice, and the open Cases the grant reaches are re-projected
    // once the repair jobs run.
    await setup("grant-role", "admin", {
      member_id: people[person].memberId,
      role_id: await roleIdNamed(role),
      project_id: projectId,
    });
    await drain();
  };
  const seedDocument: Harness["seedDocument"] = async ({
    name,
    typeSlug,
    projectId,
    versions = 1,
    by = "requester",
    documentId: existing,
    text,
  }) => {
    const documentId =
      existing ??
      (
        (
          await setup("create-document", by, {
            project_id: projectId,
            document_type_slug: typeSlug,
            name,
          })
        ).body as { id: string }
      ).id;
    const versionIds: string[] = [];
    for (let n = 1; n <= versions; n++) {
      const bytes = new TextEncoder().encode(text ?? `${name} version ${n}`);
      const started = await setup("create-document-version", by, {
        document_id: documentId,
        content_type: "text/plain",
        size_bytes: bytes.byteLength,
      });
      const fileId = (started.body as { file_id: string }).file_id;
      await ports.storage.put(`${organization.organizationId}/${fileId}`, bytes, "text/plain");
      const confirmed = await setup("confirm-document-version", by, {
        document_id: documentId,
        file_id: fileId,
        original_name: `${name}-${n}.txt`,
      });
      versionIds.push((confirmed.body as { id: string }).id);
    }
    // The processing job makes each Version ready.
    await drain();
    return { documentId, versionIds };
  };
  // Its own Organization's jobs alone: a test file may open several harnesses on its one clone.
  const worker = service.worker({
    id: `test-${slug}`,
    concurrency: 8,
    organizations: [organization.organizationId],
  });
  let purchase: PurchaseRequest | undefined;
  const enable: Harness["enable"] = async (template, projectId = organization.projectId) =>
    (await setup("enable-template", "admin", { project_id: projectId, template })).body as never;
  const installPurchaseRequest: Harness["installPurchaseRequest"] = async () => {
    const projectId = organization.projectId;
    const body = await enable("purchase-request");
    if (!purchase) {
      await grantRole("reviewer", "Finance");
      await grantRole("reviewer", "Legal");
      await grantRole("approver", "Approver");
    }
    purchase = {
      projectId,
      objectId: body.object_id,
      processId: body.process.id,
      processVersionId: body.process.current_version_id,
      formId: body.form_id,
    };
    return purchase;
  };
  const startPurchase: Harness["startPurchase"] = async ({
    amount,
    vendor = "Vendor",
    item = vendor,
    reason = "Because",
    by = "requester",
    projectId,
    processId,
    recordId,
  }) => {
    const installed = purchase ?? (await installPurchaseRequest());
    const started = await runFull("start-case", by, {
      project_id: projectId ?? installed.projectId,
      process_id: processId ?? installed.processId,
      ...(recordId ? { record_id: recordId } : {}),
      intake_values: { item, amount: { amount, currency: "USD" }, vendor, reason },
    });
    return started.body as never;
  };
  const bindQuoteAndJustification: Harness["bindQuoteAndJustification"] = async (
    caseId,
    by = "requester",
  ) => {
    const projectId = organization.projectId;
    const quote = await seedDocument({ name: "Quote", typeSlug: "quote", projectId });
    const justification = await seedDocument({
      name: "Justification",
      typeSlug: "justification",
      projectId,
    });
    for (const v of [quote.versionIds[0], justification.versionIds[0]]) {
      await runFull("add-evidence", by, {
        project_id: projectId,
        case_id: caseId,
        kind: "document",
        document_version_id: v,
        requirement_id: "documents",
      });
    }
    return { quote, justification };
  };
  const decide: Harness["decide"] = async (person, caseId, requirementId, outcome, extra = {}) =>
    (
      await runFull("decide", person, {
        project_id: organization.projectId,
        case_id: caseId,
        requirement_id: requirementId,
        outcome,
        ...extra,
      })
    ).body as never;
  const submittedPurchase: Harness["submittedPurchase"] = async ({
    vendor = "Northwind",
    item = vendor,
    amount = "30000",
    processId,
  } = {}) => {
    const started = await startPurchase({
      amount,
      vendor,
      item,
      reason: "New laptops",
      ...(processId ? { processId } : {}),
    });
    await bindQuoteAndJustification(started.case.id);
    await decide("requester", started.case.id, "documents", "Submit");
    return started.case;
  };
  const reviseProcess: Harness["reviseProcess"] = async (change, at = {}) => {
    const installed = purchase ?? (await installPurchaseRequest());
    const where = {
      project_id: at.projectId ?? installed.projectId,
      process_id: at.processId ?? installed.processId,
    };
    const { current_version } = (await setup("get-process", "admin", where)).body as {
      current_version: { id: string; definition: ProcessDefinition };
    };
    await setup("save-process-version", "admin", {
      ...where,
      base_version_id: current_version.id,
      definition: change(current_version.definition),
    });
  };
  const openAssignees: Harness["openAssignees"] = (caseId, requirementId) =>
    runSql("system", (tx) =>
      rows<{ actor_id: string | null; role: string | null }>(
        tx,
        sql`SELECT a.assignee_actor_id AS actor_id, a.assignee_role AS role
              FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND cr.requirement_id = ${requirementId} AND a.status = 'open'
             ORDER BY a.id`,
      ),
    );
  const historySentences: Harness["historySentences"] = async (
    caseId,
    projectId = organization.projectId,
  ) =>
    (
      (
        await setup("get-case-history", "admin", {
          project_id: projectId,
          case_id: caseId,
          limit: 200,
        })
      ).body as { items: HistoryEntryPublic[] }
    ).items.map((e) => e.sentence);
  const purchaseToApproval: Harness["purchaseToApproval"] = async (input = {}) => {
    const c = await submittedPurchase(input);
    await decide("reviewer", c.id, "budget", "Approve");
    return decide<StartedCase>("reviewer", c.id, "legal", "Approve");
  };
  let signOff: string | undefined;
  /** The Sign-off Process, created once: its own object, named by Name, and one Approval to the Approver. */
  const signOffProcess = async () => {
    if (signOff) return signOff;
    const projectId = organization.projectId;
    const created = (
      await setup("create-process", "admin", {
        project_id: projectId,
        name: "Sign-off",
        slug: "sign-off",
      })
    ).body as { id: string; intake_form_slug: string | null };
    // The template's Roles, the approver's Approver among them.
    if (!purchase) await installPurchaseRequest();
    await setup("save-process-version", "admin", {
      project_id: projectId,
      process_id: created.id,
      definition: {
        schemaVersion: purchaseRequestTemplate.process.definition.schemaVersion,
        name: "Sign-off",
        intake: created.intake_form_slug,
        milestones: [
          { id: "signed", name: "Signed off", requires: ["approval"], final: "approved" },
        ],
        requirements: [
          {
            id: "approval",
            name: "Approval",
            kind: "approval",
            satisfiedBy: { any: true },
            assignment: { role: "Approver" },
            outcomes: [
              { name: "Approve", effect: "satisfies" },
              { name: "Reject", effect: "rejects" },
            ],
          },
        ],
      },
    });
    signOff = created.id;
    return signOff;
  };
  const emailedApproval: Harness["emailedApproval"] = async (title) => {
    const started = (
      await setup("start-case", "requester", {
        project_id: organization.projectId,
        process_id: await signOffProcess(),
        intake_values: { name: title },
      })
    ).body as StartedCase;
    await drain();
    const message = (await mailTo("approver")).findLast((m) => m.text.includes(title));
    if (!message) throw new Error(`No email to the approver about ${title}.`);
    const secret = linkIn(message);
    const resolved = await service.resolveMagicLink(secret);
    if (!resolved.ok) throw new Error(`The approver's link did not open: ${resolved.reason}.`);
    return { case: started.case, message, secret, link: resolved.link };
  };
  type Grants = { items: { id: string; role_id: string; project_id: string | null }[] };
  const grantsOf = async (person: Person) =>
    (
      await setup("list-role-grants", "admin", {
        member_id: people[person].memberId,
        limit: 100,
      })
    ).body as Grants;
  const removeMember: Harness["removeMember"] = async (person) => {
    const { memberId, email, displayName } = people[person];
    const held = await grantsOf(person);
    await setup("remove-member", "admin", { member_id: memberId });
    await drain();
    return async () => {
      await setup("invite-member", "admin", {
        email,
        display_name: displayName,
        grants: held.items.map((g) => ({ role_id: g.role_id, project_id: g.project_id })),
      });
      await service.signIn({
        organizationSlug: slug,
        claims: { issuer: "https://idp.test", subject: person, email, emailVerified: true },
      });
      await drain();
    };
  };
  const revokeGrants: Harness["revokeGrants"] = async (person, filter = {}) => {
    const roleId = filter.role ? await roleIdNamed(filter.role) : undefined;
    for (const g of (await grantsOf(person)).items) {
      if (filter.role && g.role_id !== roleId) continue;
      if (filter.projectId === null && g.project_id !== null) continue;
      await setup("revoke-role", "admin", { role_grant_id: g.id });
    }
    // A revoke's re-routing waits out the Undo window (wave 7, SA-1): past it, the repair runs.
    clock.advance(UNDO_HOLD_MS);
    await drain();
  };
  /** The kinds of the jobs still due now, with how many of each, to say what a drain left. */
  const dueKinds = async () => {
    // This harness's Organization alone, the one its workers claim for: another harness on the
    // clone keeps its own jobs.
    const due = await withSession(db, { worker: true }, (tx) =>
      rows<{ kind: string; n: number }>(
        tx,
        sql`SELECT kind, count(*)::int AS n FROM jobs
             WHERE organization_id = ${organization.organizationId} AND completed_at IS NULL
               AND run_at <= ${clock.now()} GROUP BY kind ORDER BY kind`,
      ),
    );
    return due.map((d) => `${d.kind} (${d.n})`).join(", ") || "none";
  };
  /**
   * Aborted by `close`. A count of passes, not a clock, bounds a drain, so a slow machine fails no
   * test: under load a runaway reaches the test's timeout first, and the drain it abandoned ends
   * here when `afterAll` closes the harness, naming what was still due.
   */
  const closing = new AbortController();
  const draining = new Set<Promise<unknown>>();
  /** Runs `other`'s passes until one runs nothing; answers how many jobs ran. */
  const passes = async (other: Worker) => {
    let ran = 0;
    for (let i = 1; ; i++) {
      if (closing.signal.aborted)
        throw new Error(`The harness closed while a drain ran; still due: ${await dueKinds()}.`);
      const n = await other.runOnce();
      ran += n;
      if (n === 0) return ran;
      // Every pass so far ran a job: what is still due decides, so a fan-out exactly as deep as the
      // limit ends clean and one that never ends fails here, not in the asserts after it (G-24).
      if (i > DRAIN_PASSES) {
        const left = await dueKinds();
        if (left === "none") return ran;
        throw new Error(`Jobs were still due when the drain stopped, after ${i} passes: ${left}.`);
      }
    }
  };
  const drainRounds = async (other: Worker) => {
    let ran = 0;
    const rounds = 4;
    for (let round = 0; round < rounds; round++) {
      ran += await passes(other);
      // An attempt the loaded database turned away is retried after a backoff the frozen clock never
      // reaches, so the test would see no runs or no email and not why: make it due again at once.
      // A job that failed for its own reason keeps its backoff, which some tests read. A Drizzle-wrapped
      // failure stores only "Failed query: …" and is not recognised; the last round makes nothing due it
      // would not run.
      if (round === rounds - 1) break;
      const due = await withSession(db, { worker: true }, (tx) =>
        tx.execute(
          sql`UPDATE jobs SET run_at = ${clock.now()}
               WHERE completed_at IS NULL AND locked_at IS NULL AND run_at > ${clock.now()}
                 AND last_error ~* ${BUSY_DATABASE}
              RETURNING id`,
        ),
      );
      if (due.rows.length === 0) break;
    }
    return ran;
  };
  /** `drainRounds`, held while it runs, so `close` waits for it to end before the pool does. */
  const drain: Harness["drain"] = async (other = worker) => {
    const run = drainRounds(other);
    draining.add(run);
    try {
      return await run;
    } finally {
      draining.delete(run);
    }
  };
  const addMember: Harness["addMember"] = async (subject, displayName, role = "Requester") => {
    const created = await service.createMember(session, {
      email: `${subject}@example.com`,
      displayName,
      issuer: "https://idp.test",
      subject,
      status: "active",
      grants: [{ roleId: await roleIdNamed(role), projectId: organization.projectId }],
    });
    return {
      session: { organizationId: organization.organizationId, actorId: created.actorId },
      actor: { id: created.actorId, kind: "member", displayName },
      channel: "api",
    };
  };
  type ActorValues = { display_name: string; disabled_at: Date | null };
  const writeActor = (actorId: string, set: Partial<ActorValues>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE actors NO FORCE ROW LEVEL SECURITY`);
      const was = await exactlyOne<ActorValues>(
        tx,
        sql`SELECT display_name, disabled_at FROM actors WHERE id = ${actorId} FOR UPDATE`,
        "actor",
      );
      const to = { ...was, ...set };
      await tx.execute(
        sql`UPDATE actors SET display_name = ${to.display_name}, disabled_at = ${to.disabled_at} WHERE id = ${actorId}`,
      );
      await tx.execute(sql`ALTER TABLE actors FORCE ROW LEVEL SECURITY`);
      return was;
    });
  const updateActor: Harness["updateActor"] = async (actorId, set) => {
    const was = await writeActor(actorId, set);
    return async () => {
      await writeActor(actorId, was);
    };
  };
  // A file's harnesses share its clone, so a message counts as this Organization's only when its
  // Message-ID (`<notice>@host`) names one of its notices.
  const mailTo: Harness["mailTo"] = async (person) => {
    // As the System Actor, since a notice is its recipient's alone and they may have lost the case.
    const mine = await runSql("system", (tx) =>
      tx.execute(sql`SELECT id FROM notifications WHERE actor_id = ${people[person].id}`),
    );
    const ids = new Set(mine.rows.map((r) => r.id as string));
    return ports.email.sent.filter((m) => {
      const id = noticeIdOf(m);
      return (
        id !== undefined && ids.has(id) && m.to.some((t) => t.address === people[person].email)
      );
    });
  };
  const linkIn: Harness["linkIn"] = (message) => {
    const found = linkPattern.exec(message.text)?.[1];
    if (!found) throw new Error(`No emailed link in the message "${message.subject}".`);
    return found;
  };
  const linkFor: Harness["linkFor"] = async (person, requirementId, kind = "assigned") => {
    const notices = await runSql("system", (tx) =>
      tx.execute(
        sql`SELECT n.id FROM notifications n
              JOIN assignments a ON a.id = n.assignment_id
              JOIN case_requirements r ON r.id = a.case_requirement_id
             WHERE n.actor_id = ${people[person].id} AND n.kind = ${kind} AND r.requirement_id = ${requirementId}`,
      ),
    );
    const ids = new Set(notices.rows.map((r) => r.id as string));
    const message = (await mailTo(person)).findLast((m) => ids.has(noticeIdOf(m) ?? ""));
    if (!message)
      throw new Error(`No ${kind} message to the ${person} for the requirement ${requirementId}.`);
    const secret = linkIn(message);
    const resolved = await service.resolveMagicLink(secret);
    if (!resolved.ok) throw new Error(`The ${person}'s link did not open: ${resolved.reason}.`);
    return { message, secret, link: resolved.link };
  };
  return {
    db,
    deps,
    service,
    clock,
    ports,
    drain,
    mailTo,
    linkIn,
    linkFor,
    decide,
    submittedPurchase,
    reviseProcess,
    openAssignees,
    historySentences,
    removeMember,
    revokeGrants,
    publicUrl,
    useModel: (model) => {
      if (model) deps.ports.model = model;
      else delete deps.ports.model;
    },
    useText: (text) => {
      if (text) deps.ports.text = text;
      else delete deps.ports.text;
    },
    organization,
    slug,
    people,
    caller,
    worker,
    sql: runSql,
    auditDetails: async <T>(kind: string, subjectId: string) =>
      (
        await runSql("admin", (tx) =>
          rows<{ detail: T }>(
            tx,
            sql`SELECT detail FROM audit_events WHERE kind = ${kind} AND subject_id = ${subjectId} ORDER BY id`,
          ),
        )
      ).map((a) => a.detail),
    inContext: (person, fn) =>
      runInContext(deps, caller(person), { auditSubject: { kind: "operation", detail: {} } }, fn),
    grantRole,
    roleId: roleIdNamed,
    seedDocument,
    installPurchaseRequest,
    enable,
    startPurchase,
    bindQuoteAndJustification,
    purchaseToApproval,
    emailedApproval,
    runFull,
    runAll,
    addMember,
    updateActor,
    run: async (operation, person, input, extra) =>
      (await runFull(operation, person, input, extra)).body as never,
    noticesAtOnce: async (...persons) => {
      const all = ["admin", "requester", "reviewer", "approver"] as const;
      for (const person of persons.length ? persons : all)
        await setup("update-notification-preferences", person, {
          modes: {
            mentioned: "immediate",
            replied: "immediate",
            checks_ceiling_raised: "immediate",
          },
        });
    },
    async claimMicrosoftTenant(tenant) {
      claimedTenant = true;
      deps.ports.microsoftTenant = memoryTenantConsent(tenant);
      const admin = caller("admin");
      const { body } = await service.execute("connect-microsoft-tenant", admin, {});
      const consented = new URL((body as { authorize_url: string }).authorize_url);
      const signIn = new URL(
        await service.microsoftTenant.consented(admin, {
          state: consented.searchParams.get("state") ?? "",
          tenant,
          adminConsent: true,
        }),
      );
      await service.microsoftTenant.finish(admin, {
        code: `admin@example.com|${tenant}|${signIn.searchParams.get("nonce")}`,
        state: signIn.searchParams.get("state") ?? "",
      });
    },
    // A tenant is one Organization's at a time across the database, so the next harness may claim it.
    close: async () => {
      closing.abort();
      await Promise.allSettled(draining);
      if (claimedTenant) await service.execute("disconnect-microsoft-tenant", caller("admin"), {});
      await pool.end();
    },
  };
}
