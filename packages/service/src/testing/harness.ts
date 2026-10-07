import { randomBytes } from "node:crypto";
import { createDb, type Db } from "@ofrecord/db";
import { databaseNow, databaseUrl } from "@ofrecord/db/testing";
import type { OutboundEmail, PdfRendererPort } from "@ofrecord/ports";
import { type FakeClock, fakeClock } from "@ofrecord/ports/testing";
import { sql } from "drizzle-orm";
import type { ResolvedLink } from "../auth/magic-links.ts";
import type { CreatedOrganization } from "../bootstrap.ts";
import type { ProjectionReport } from "../cases/projections.ts";
import { createService, type Service, type Worker } from "../index.ts";
import { ensureRole } from "../organization/writes.ts";
import { runInContext } from "../registry/context.ts";
import type {
  ActingActor,
  CallerContext,
  OperationContext,
  ServiceDefaults,
  ServiceDeps,
} from "../registry/definition.ts";
import { type Tx, withSession } from "../session/index.ts";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import { recordCovered } from "./coverage.ts";
import { fakePorts } from "./ports.ts";

export type Person = "admin" | "requester" | "reviewer" | "approver";

/**
 * One Organization with an Admin, a requester who holds the Requester Role, and a reviewer and an
 * approver who hold Contributor, on the test file's own clone of the database (DECISIONS.md).
 * `run` executes an operation as one of them and records it for the coverage check.
 */
export interface Harness {
  db: Db;
  /** What the service was built with, for a test that runs an operation or a worker directly. */
  deps: ServiceDeps;
  service: Service;
  clock: FakeClock;
  ports: ReturnType<typeof fakePorts>;
  organization: CreatedOrganization & { projectId: string };
  slug: string;
  people: Record<Person, ActingActor & { memberId: string; email: string }>;
  caller(person: Person, extra?: Partial<CallerContext>): CallerContext;
  run<T = unknown>(
    operation: string,
    person: Person,
    input: unknown,
    extra?: Partial<CallerContext>,
  ): Promise<T>;
  /** Runs `fn` in a transaction under `person`'s session, for setup no operation covers. */
  sql<T>(person: Person, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Runs `fn` as a handler runs, as `person`: the events it queues are written last. */
  inContext<T>(person: Person, fn: (ctx: OperationContext) => Promise<T>): Promise<T>;
  /**
   * Grants a Role by name to a person, Organization-wide when `projectId` is null, through
   * `ensureRoleGrants`: open Cases the grant reaches are re-projected.
   */
  grantRole(person: Person, role: string, projectId?: string | null): Promise<void>;
  /** A Document, or `documentId`, with ready Versions added by `by`, the requester unless named. */
  seedDocument(input: {
    name: string;
    typeSlug: string;
    projectId: string;
    versions?: number;
    by?: Person;
    documentId?: string;
  }): Promise<{ documentId: string; versionIds: string[] }>;
  /** The service's worker over the test database; `runOnce` drains due jobs. */
  worker: Worker;
  /** Runs due jobs until none is left (at most twenty rounds); returns how many ran. */
  drain(): Promise<number>;
  /** The messages sent to a person for this Organization's notices, oldest first. */
  mailTo(person: Person): Promise<OutboundEmail[]>;
  /** The emailed link's secret in a message's text, or throws. */
  linkIn(message: OutboundEmail): string;
  /**
   * The newest message to a person whose text opens with `lead`, with its link's secret and the
   * link it opens; throws when there is none or it does not open.
   */
  linkFor(
    person: Person,
    lead: string,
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
  submittedPurchase(input?: { vendor?: string }): Promise<StartedCase["case"]>;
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
  /** The public origin links point at. */
  publicUrl: string;
  /**
   * Installs the purchase request template in the Organization's Project and grants its Roles:
   * the reviewer Finance and Legal, the approver Approver; the requester holds Requester already.
   */
  installPurchaseRequest(): Promise<PurchaseRequest>;
  /** Starts a purchase request from inline intake values. */
  startPurchase(input: { amount: string; vendor?: string; reason?: string }): Promise<StartedCase>;
  /** Seeds a quote and a justification and binds each toward the documents Requirement. */
  bindQuoteAndJustification(
    caseId: string,
  ): Promise<{ quote: SeededDocument; justification: SeededDocument }>;
  /**
   * Starts a purchase request of 30000 (so Legal review applies), binds its documents, submits
   * them as the requester, and approves Budget and Legal review as the reviewer, leaving Approval
   * open and waiting on the approver.
   */
  purchaseToApproval(input?: { vendor?: string }): Promise<StartedCase>;
  /** As `run`, returning the status and the replay flag too. */
  runFull(
    operation: string,
    person: Person,
    input: unknown,
    extra?: Partial<CallerContext>,
  ): Promise<{ status: number; body: unknown; replayed: boolean }>;
  close(): Promise<void>;
}

export interface PurchaseRequest {
  projectId: string;
  objectId: string;
  processId: string;
  processVersionId: string;
  formId: string;
}

interface SeededDocument {
  documentId: string;
  versionIds: string[];
}

/** The shape every command answers with, as tests read it. */
export interface StartedCase {
  case: {
    id: string;
    number: number;
    version: number;
    final_state: string | null;
    record_id: string;
    process_version_id: string;
  };
  history_id: string | null;
  xid: string | null;
  evaluation: {
    requirements: {
      id: string;
      status: string;
      dueAt?: string;
      eligible: string[];
      explanation: string;
    }[];
    stages: { id: string; status: string }[];
    milestones: { id: string; reached: boolean }[];
    ended?: { state: string };
    actions: { command: string; requirementId?: string }[];
  };
  difference: { sentences: string[]; introduced: string[]; needsReconfirmation: string[] };
}

export const hasDatabase = () => databaseUrl() !== undefined;

/** A projection report that names no difference. */
export const isClean = (r: ProjectionReport) =>
  r.requirement_statuses.length === 0 &&
  r.assignments.opened.length === 0 &&
  r.assignments.updated.length === 0 &&
  r.assignments.closed.length === 0 &&
  r.case.final_state === null;

export interface HarnessOptions {
  defaults?: Partial<ServiceDefaults>;
  publicUrl?: string;
  /** A real PDF renderer in place of the static fake; the caller closes it. */
  pdfRenderer?: PdfRendererPort;
}

const linkPattern = /\/email\/([A-Za-z0-9_-]{43})/;

/** The notice a sent message carries, from its `Message-ID` of `<notice>.<attempt>@host`. */
export const noticeIdOf = (message: OutboundEmail): string | undefined =>
  /^<([^.@]+)\.\d+@/.exec(message.headers?.["Message-ID"] ?? "")?.[1];

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL is not set");
  const { db, pool } = createDb(url);
  const clock = fakeClock(new Date(databaseNow()));
  const ports = fakePorts(clock, options.pdfRenderer ? { pdfRenderer: options.pdfRenderer } : {});
  const publicUrl = options.publicUrl ?? "http://localhost:3000";
  const deps: ServiceDeps = {
    db,
    ports: ports.ports,
    clock,
    defaults: {
      require_sign_in_for_decisions: false,
      mcp_tier4_enabled: true,
      ...options.defaults,
    },
    publicUrl,
  };
  const service = createService(deps);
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
  const runFull: Harness["runFull"] = async (operation, person, input, extra) => {
    try {
      const result = await service.execute(operation, caller(person, extra), input);
      recordCovered(`${operation}:${result.status}`);
      return result;
    } catch (error) {
      const code = (error as { code?: string; details?: { refusal?: { code?: string } } }).code;
      const refusal = (error as { details?: { refusal?: { code?: string } } }).details?.refusal
        ?.code;
      recordCovered(`${operation}:${refusal ? `refused:${refusal}` : (code ?? "error")}`);
      throw error;
    }
  };
  const runSql: Harness["sql"] = (person, fn) => withSession(db, caller(person).session, fn);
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
    // As the Admin would grant it: an identical grant is not added twice, and the open Cases the
    // grant reaches are re-projected once the repair jobs run.
    const roleId = await roleIdNamed(role);
    await service.ensureRoleGrants(caller("admin").session, people[person].memberId, [
      { roleId, projectId },
    ]);
    await drain();
  };
  const seedDocument: Harness["seedDocument"] = async ({
    name,
    typeSlug,
    projectId,
    versions = 1,
    by = "requester",
    documentId: existing,
  }) => {
    const documentId =
      existing ??
      (
        (
          await runFull("create-document", by, {
            project_id: projectId,
            document_type_slug: typeSlug,
            name,
          })
        ).body as { id: string }
      ).id;
    const versionIds: string[] = [];
    for (let n = 1; n <= versions; n++) {
      const bytes = new TextEncoder().encode(`${name} version ${n}`);
      const started = await runFull("create-document-version", by, {
        document_id: documentId,
        content_type: "text/plain",
        size_bytes: bytes.byteLength,
      });
      const fileId = (started.body as { file_id: string }).file_id;
      await ports.storage.put(`${organization.organizationId}/${fileId}`, bytes, "text/plain");
      const confirmed = await runFull("confirm-document-version", by, {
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
  const worker = service.worker({ id: `test-${slug}`, concurrency: 8 });
  let purchase: PurchaseRequest | undefined;
  const installPurchaseRequest: Harness["installPurchaseRequest"] = async () => {
    const projectId = organization.projectId;
    const installed = await runFull("enable-template", "admin", {
      project_id: projectId,
      template: "purchase-request",
    });
    const body = installed.body as {
      object_id: string;
      process: { id: string; current_version_id: string };
      form_id: string;
    };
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
    reason = "Because",
  }) => {
    const installed = purchase ?? (await installPurchaseRequest());
    const started = await runFull("start-case", "requester", {
      project_id: installed.projectId,
      process_id: installed.processId,
      intake_values: { amount: { amount, currency: "USD" }, vendor, reason },
    });
    return started.body as StartedCase;
  };
  const bindQuoteAndJustification: Harness["bindQuoteAndJustification"] = async (caseId) => {
    const projectId = organization.projectId;
    const quote = await seedDocument({ name: "Quote", typeSlug: "quote", projectId });
    const justification = await seedDocument({
      name: "Justification",
      typeSlug: "justification",
      projectId,
    });
    for (const v of [quote.versionIds[0], justification.versionIds[0]]) {
      await runFull("add-evidence", "requester", {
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
  const submittedPurchase: Harness["submittedPurchase"] = async ({ vendor = "Northwind" } = {}) => {
    const started = await startPurchase({ amount: "30000", vendor, reason: "New laptops" });
    await bindQuoteAndJustification(started.case.id);
    await decide("requester", started.case.id, "documents", "Submit");
    return started.case;
  };
  const purchaseToApproval: Harness["purchaseToApproval"] = async (input = {}) => {
    const c = await submittedPurchase(input);
    await decide("reviewer", c.id, "budget", "Approve");
    return decide<StartedCase>("reviewer", c.id, "legal", "Approve");
  };
  type Grants = { items: { id: string; role_id: string; project_id: string | null }[] };
  const grantsOf = async (person: Person) =>
    (
      await runFull("list-role-grants", "admin", {
        member_id: people[person].memberId,
        limit: 100,
      })
    ).body as Grants;
  const removeMember: Harness["removeMember"] = async (person) => {
    const { memberId, email, displayName } = people[person];
    const held = await grantsOf(person);
    await runFull("remove-member", "admin", { member_id: memberId });
    await drain();
    return async () => {
      await runFull("invite-member", "admin", {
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
      await runFull("revoke-role", "admin", { role_grant_id: g.id });
    }
    await drain();
  };
  const drain: Harness["drain"] = async () => {
    let ran = 0;
    for (let i = 0; i < 20; i++) {
      const n = await worker.runOnce();
      ran += n;
      if (n === 0) break;
    }
    return ran;
  };
  // The worker serves every Organization in the shared database, so a message counts as this
  // Organization's only when its Message-ID (`<notice>.<attempt>@host`) names one of its notices.
  const mailTo: Harness["mailTo"] = async (person) => {
    const mine = await runSql("admin", (tx) =>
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
  const linkFor: Harness["linkFor"] = async (person, lead) => {
    const message = (await mailTo(person)).findLast((m) => m.text.startsWith(`${lead}\n`));
    if (!message) throw new Error(`No message to the ${person} opening "${lead}".`);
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
    removeMember,
    revokeGrants,
    publicUrl,
    organization,
    slug,
    people,
    caller,
    worker,
    sql: runSql,
    inContext: (person, fn) =>
      runInContext(deps, caller(person), { auditSubject: { kind: "operation", detail: {} } }, fn),
    grantRole,
    seedDocument,
    installPurchaseRequest,
    startPurchase,
    bindQuoteAndJustification,
    purchaseToApproval,
    runFull,
    run: async (operation, person, input, extra) =>
      (await runFull(operation, person, input, extra)).body as never,
    close: () => pool.end(),
  };
}
