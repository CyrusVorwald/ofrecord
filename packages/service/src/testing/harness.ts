import { randomBytes } from "node:crypto";
import { createDb, type Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { databaseUrl } from "@ofrecord/db/testing";
import { sql } from "drizzle-orm";
import { builtinRoles, type CreatedOrganization } from "../bootstrap.ts";
import { createService, type Service, type Worker } from "../index.ts";
import type { ActingActor, CallerContext } from "../registry/definition.ts";
import { type Tx, withSession } from "../session/index.ts";
import { recordCovered } from "./coverage.ts";
import { fakeClock, fakePorts } from "./ports.ts";

/**
 * One Organization with an Admin and three Contributors, on the shared test database from the
 * packages/db global setup. `run` executes an operation as one of them and records it for the
 * coverage check.
 */
export type Person = "admin" | "requester" | "reviewer" | "approver";

export interface Harness {
  db: Db;
  service: Service;
  clock: ReturnType<typeof fakeClock>;
  ports: ReturnType<typeof fakePorts>;
  organization: CreatedOrganization;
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
  /** Grants a Role by name to a person, Organization-wide when `projectId` is null. */
  grantRole(person: Person, role: string, projectId?: string | null): Promise<void>;
  /** A Document with one ready Version, for tests that need Evidence before the documents module. */
  seedDocument(input: {
    name: string;
    typeSlug: string;
    projectId: string;
    versions?: number;
  }): Promise<{ documentId: string; versionIds: string[] }>;
  /** The service's worker over the test database; `runOnce` drains due jobs. */
  worker: Worker;
  /** As `run`, returning the status and the replay flag too. */
  runFull(
    operation: string,
    person: Person,
    input: unknown,
    extra?: Partial<CallerContext>,
  ): Promise<{ status: number; body: unknown; replayed: boolean }>;
  close(): Promise<void>;
}

export const hasDatabase = () => databaseUrl() !== undefined;

export async function createHarness(): Promise<Harness> {
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL is not set");
  const { db, pool } = createDb(url);
  const clock = fakeClock();
  const ports = fakePorts(clock);
  const service = createService({
    db,
    ports: ports.ports,
    clock,
    defaults: { require_sign_in_for_decisions: false, mcp_tier4_enabled: true },
  });
  const slug = `org-${randomBytes(3).toString("hex")}`;
  const organization = await service.createOrganization({
    name: `Org ${slug}`,
    slug,
    project: { name: "Purchasing", slug: "purchasing" },
    admin: {
      email: "admin@example.com",
      displayName: "Avery Admin",
      issuer: "https://idp.test",
      subject: "admin",
    },
    now: clock.now(),
  });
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
  for (const [person, name] of [
    ["requester", "Riley Requester"],
    ["reviewer", "Rowan Reviewer"],
    ["approver", "Ada Approver"],
  ] as const) {
    const email = `${person}@example.com`;
    const created = await service.createMember(session, {
      email,
      displayName: name,
      issuer: "https://idp.test",
      subject: person,
      status: "active",
      grants: [{ roleId: organization.roles.Contributor, projectId: organization.projectId }],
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
    channel: "test",
    ...extra,
  });
  const runFull: Harness["runFull"] = async (operation, person, input, extra) => {
    try {
      const result = await service.execute(operation, caller(person, extra), input);
      recordCovered(url, `${operation}:${result.status}`);
      return result;
    } catch (error) {
      const code = (error as { code?: string; details?: { refusal?: { code?: string } } }).code;
      const refusal = (error as { details?: { refusal?: { code?: string } } }).details?.refusal
        ?.code;
      recordCovered(url, `${operation}:${refusal ? `refused:${refusal}` : (code ?? "error")}`);
      throw error;
    }
  };
  const runSql: Harness["sql"] = (person, fn) => withSession(db, caller(person).session, fn);
  const grantRole: Harness["grantRole"] = async (
    person,
    role,
    projectId = organization.projectId,
  ) => {
    await runSql("admin", async (tx) => {
      await tx.execute(
        sql`INSERT INTO role_grants (id, organization_id, member_id, role_id, project_id, created_by_actor_id)
            SELECT ${uuidv7()}, ${organization.organizationId}, ${people[person].memberId}, r.id, ${projectId}, ${people.admin.id}
              FROM roles r WHERE r.name = ${role}`,
      );
    });
  };
  const seedDocument: Harness["seedDocument"] = async ({
    name,
    typeSlug,
    projectId,
    versions = 1,
  }) => {
    const document = await runFull("create-document", "admin", {
      project_id: projectId,
      document_type_slug: typeSlug,
      name,
    });
    const documentId = (document.body as { id: string }).id;
    const versionIds: string[] = [];
    for (let n = 1; n <= versions; n++) {
      const bytes = new TextEncoder().encode(`${name} version ${n}`);
      const started = await runFull("create-document-version", "admin", {
        document_id: documentId,
        content_type: "text/plain",
        size_bytes: bytes.byteLength,
      });
      const fileId = (started.body as { file_id: string }).file_id;
      await ports.storage.put(`${organization.organizationId}/${fileId}`, bytes, "text/plain");
      const confirmed = await runFull("confirm-document-version", "admin", {
        document_id: documentId,
        file_id: fileId,
        original_name: `${name}-${n}.txt`,
      });
      versionIds.push((confirmed.body as { id: string }).id);
    }
    // The processing job makes each Version ready.
    for (let i = 0; i < 10 && (await worker.runOnce()) > 0; i++) {}
    return { documentId, versionIds };
  };
  const worker = service.worker({ id: `test-${slug}`, concurrency: 8 });
  return {
    db,
    service,
    clock,
    ports,
    organization,
    slug,
    people,
    caller,
    worker,
    sql: runSql,
    grantRole,
    seedDocument,
    runFull,
    run: async (operation, person, input, extra) =>
      (await runFull(operation, person, input, extra)).body as never,
    close: () => pool.end(),
  };
}

export { builtinRoles };
