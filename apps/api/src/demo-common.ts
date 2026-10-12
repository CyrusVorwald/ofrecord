import type { Service } from "@ofrecord/service";
import { emailCaller } from "./caller.ts";
import type { loadProfile } from "./profile.ts";

/**
 * What the demo seeds share (`pnpm dev:demo`): the four realm users signed in once, each an active
 * Member, a clock each case sets back to its own time, and documents uploaded as a person does.
 */

export type Person = "admin" | "requester" | "reviewer" | "approver";
type Caller = Parameters<Service["execute"]>[1];
export type People = Record<Person, Caller>;
type Storage = Awaited<ReturnType<typeof loadProfile>>["ports"]["storage"];

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/**
 * A movable clock: each case's steps run at their own time, and `null` is the real time. It never
 * runs past the real time, so nothing seeded is stamped in the future.
 */
export function demoClock() {
  let at: Date | null = null;
  return {
    now: () => at ?? new Date(),
    set: (to: Date | null) => {
      at = to;
    },
    advance: (ms: number) => {
      at = new Date(Math.min((at ?? new Date()).getTime() + ms, Date.now()));
    },
  };
}

/** The realm's users from the Keycloak admin API, each with the `sub` its sign-in carries. */
async function realmUsers(issuer: string) {
  const { origin, pathname } = new URL(issuer);
  const realm = pathname.split("/").at(-1);
  const token = await fetch(`${origin}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "admin-cli",
      username: process.env.KEYCLOAK_ADMIN ?? "admin",
      password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? "admin",
    }),
  });
  if (!token.ok) throw new Error(`Keycloak refused the admin sign-in (${token.status}).`);
  const { access_token } = (await token.json()) as { access_token: string };
  const users = await fetch(`${origin}/admin/realms/${realm}/users?max=100`, {
    headers: { authorization: `Bearer ${access_token}` },
  });
  if (!users.ok) throw new Error(`Keycloak would not list the realm's users (${users.status}).`);
  return (await users.json()) as { id: string; email?: string; emailVerified?: boolean }[];
}

/** The issuer exactly as the provider's tokens name it, so a later browser sign-in matches. */
async function discoveredIssuer() {
  const configured = process.env.OIDC_ISSUER ?? "http://localhost:8080/realms/ofrecord";
  const found = await fetch(`${configured}/.well-known/openid-configuration`);
  if (!found.ok) throw new Error(`Keycloak is not answering at ${configured}.`);
  return ((await found.json()) as { issuer: string }).issuer;
}

/** Signs each realm user in once, as a first browser sign-in does, which activates the invitation. */
export async function activate(service: Service, slug: string): Promise<People> {
  const issuer = await discoveredIssuer();
  const users = await realmUsers(issuer);
  const people: Partial<People> = {};
  for (const person of ["admin", "requester", "reviewer", "approver"] as const) {
    const email = `${person}@example.com`;
    const user = users.find((u) => u.email?.toLowerCase() === email);
    if (!user) throw new Error(`The realm has no user ${email}.`);
    const signedIn = await service.signIn({
      organizationSlug: slug,
      claims: { issuer, subject: user.id, email, emailVerified: user.emailVerified === true },
    });
    people[person] = { ...signedIn, channel: "api" };
  }
  return people as People;
}

/**
 * What a seed writes with: the service as the people, their uploads' storage, the jobs, the clock.
 * The worker holds the notices, which the last drain sends at the real time, so a closed
 * Assignment's ask is dropped and Mailpit holds what a person would be told today.
 */
export interface Demo {
  service: Service;
  storage: Storage;
  worker: ReturnType<Service["worker"]>;
  clock: { set(to: Date): void; advance(ms: number): void };
  people: People;
}

/** A seed at work in one Project. */
export interface InProject extends Demo {
  projectId: string;
}

export const run = async (d: Demo, person: Person, operation: string, input: object) =>
  (await d.service.execute(operation, d.people[person], input)).body as Record<string, unknown>;

/**
 * An External Participant at their emailed page (2): a link for their open Assignment on the
 * Requirement, minted and sent nowhere, since the seed holds their notices until the end; through
 * it files are added and the decision, which uses it, recorded on channel `email`, as the page's
 * two forms post.
 */
export async function asParticipant(
  d: Demo,
  actorId: string,
  caseId: string,
  requirementId: string,
) {
  const organizationId = d.people.admin.session.organizationId;
  const secret = await d.service.linkForOpenAssignment({
    organizationId,
    actorId,
    caseId,
    requirementId,
  });
  const opened = secret ? await d.service.resolveMagicLink(secret) : undefined;
  if (!opened?.ok) throw new Error(`No link of theirs opens ${requirementId}.`);
  const { link } = opened;
  return {
    add: (documentTypeSlug: string, name: string, text: string) => {
      const blob = new Blob([text]);
      const file = { body: blob.stream(), contentType: "text/plain", sizeBytes: blob.size };
      return d.service.emailAddEvidence(link, {
        file: { ...file, originalName: fileName(name) },
        documentTypeSlug,
        name,
      });
    },
    decide: async (outcome: string) =>
      (
        await d.service.execute("decide", emailCaller(link, null), {
          project_id: link.projectId,
          case_id: link.caseId,
          requirement_id: requirementId,
          outcome,
        })
      ).body,
  };
}

/** Runs the jobs due until none are left, as the harness's `drain` does. */
export async function drain(d: Pick<Demo, "worker">) {
  for (let i = 0; i < 500; i++) if ((await d.worker.runOnce()) === 0) return;
}

/** A document's file name from its name: "Quarter 1 financial report" is quarter-1-financial-report.txt. */
const fileName = (name: string) => `${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}.txt`;

/** One Document with one ready Version of `text`, as `by` uploads it. */
export async function uploadDocument(
  d: InProject,
  typeSlug: string,
  name: string,
  text: string,
  by: Person = "requester",
) {
  const created = await run(d, by, "create-document", {
    project_id: d.projectId,
    document_type_slug: typeSlug,
    name,
  });
  return addVersion(d, created.id as string, name, text, by);
}

/** A new Version of a Document; answers its id once processing has made it ready. */
export async function addVersion(
  d: Demo,
  documentId: string,
  name: string,
  text: string,
  by: Person = "requester",
) {
  const bytes = new TextEncoder().encode(text);
  const started = await run(d, by, "create-document-version", {
    document_id: documentId,
    content_type: "text/plain",
    size_bytes: bytes.byteLength,
  });
  const fileId = started.file_id as string;
  const organizationId = d.people[by].session.organizationId;
  await d.storage.put(`${organizationId}/${fileId}`, bytes, "text/plain");
  const confirmed = await run(d, by, "confirm-document-version", {
    document_id: documentId,
    file_id: fileId,
    original_name: fileName(name),
  });
  await drain(d);
  return { documentId, versionId: confirmed.id as string };
}

/** Every row a list answers, up to 200, read as the administrator. */
export const items = async (d: Demo, operation: string, input: Record<string, unknown>) =>
  (await run(d, "admin", operation, { ...input, limit: 200 })).items as Record<string, string>[];

/** Grants each person the Role named in a Project (`grant-role`), which answers one in force as it is. */
export async function grantRoles(d: Demo, projectId: string, grants: [Person, string][]) {
  const roles = await items(d, "list-roles", {});
  const members = await items(d, "list-members", {});
  for (const [person, role] of grants) {
    const member = members.find((m) => m.email === `${person}@example.com`);
    const role_id = roles.find((r) => r.name === role)?.id;
    if (!member || !role_id) throw new Error(`${person}@example.com cannot be granted ${role}.`);
    await run(d, "admin", "grant-role", { member_id: member.id, role_id, project_id: projectId });
  }
}

/** The Project `slug`, found or made, with each template enabled: its id and each template's process. */
export async function projectWith(
  d: Demo,
  project: { name: string; slug: string },
  templates: string[],
) {
  const found = (await items(d, "list-projects", {})).find((p) => p.slug === project.slug);
  const projectId = found?.id ?? ((await run(d, "admin", "create-project", project)).id as string);
  const processes: Record<string, string> = {};
  for (const template of templates) {
    const enabled = await run(d, "admin", "enable-template", { project_id: projectId, template });
    processes[template] = (enabled.process as { id: string }).id;
  }
  return { projectId, processes };
}
