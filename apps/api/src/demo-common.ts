import type { Db } from "@ofrecord/db";
import type { contracts } from "@ofrecord/schemas";
import type { Service } from "@ofrecord/service";
import { z } from "zod";
import { emailCaller } from "./caller.ts";
import type { loadProfile } from "./profile.ts";

/**
 * What the demo seeds share (`pnpm dev:demo`): the four realm users signed in once, each an active
 * Member, a clock each case sets back to its own time, and documents uploaded as a person does.
 */

/** The four realm users a demo acts as. */
export const persons = z.enum(["admin", "requester", "reviewer", "approver"]);
export type Person = z.infer<typeof persons>;
type Caller = Parameters<Service["execute"]>[1];
export type People = Record<Person, Caller>;
type Storage = Awaited<ReturnType<typeof loadProfile>>["ports"]["storage"];

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/**
 * A movable clock: each case's steps run at their own time, and `null` is the real time. It never
 * runs past `now`, the instant the demo is seeded as of, so nothing seeded is stamped after it.
 */
export function demoClock(now: Date) {
  let at: Date | null = null;
  return {
    now: () => at ?? new Date(),
    set: (to: Date | null) => {
      at = to;
    },
    advance: (ms: number) => {
      at = new Date(Math.min((at ?? now).getTime() + ms, now.getTime()));
    },
  };
}

/**
 * The Keycloak administrator the demo lists the realm's users as: the compose realm's own unless
 * the environment names another. The demo's alone, so it is not among the server's settings.
 */
const keycloakAdminSchema = z.object({
  KEYCLOAK_ADMIN: z.string().min(1).default("admin"),
  KEYCLOAK_ADMIN_PASSWORD: z.string().min(1).default("admin"),
});
export type KeycloakAdmin = z.infer<typeof keycloakAdminSchema>;
export const keycloakAdminOf = (env: Record<string, string | undefined>): KeycloakAdmin =>
  keycloakAdminSchema.parse(
    Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== "")),
  );

/** The realm's users from the Keycloak admin API, each with the `sub` its sign-in carries. */
async function realmUsers(issuer: string, admin: KeycloakAdmin) {
  const { origin, pathname } = new URL(issuer);
  const realm = pathname.split("/").at(-1);
  const token = await fetch(`${origin}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "admin-cli",
      username: admin.KEYCLOAK_ADMIN,
      password: admin.KEYCLOAK_ADMIN_PASSWORD,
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
async function discoveredIssuer(configured: string) {
  const found = await fetch(`${configured}/.well-known/openid-configuration`);
  if (!found.ok) throw new Error(`Keycloak is not answering at ${configured}.`);
  return ((await found.json()) as { issuer: string }).issuer;
}

/** Signs each realm user in once, as a first browser sign-in does, which activates the invitation. */
export async function activate(
  service: Service,
  slug: string,
  keycloak: { issuer: string; admin: KeycloakAdmin },
): Promise<People> {
  const issuer = await discoveredIssuer(keycloak.issuer);
  const users = await realmUsers(issuer, keycloak.admin);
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
 * The worker holds the notices and the reminders, which the last drain runs at the real time, so a
 * closed Assignment's ask is dropped, each open one is reminded once for today, and Mailpit holds
 * what a person would be told today.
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

type Contract = (typeof contracts)[number];
/** An operation's name, as the registry names it. */
export type Operation = Contract["name"];
/** What `operation` takes, as its contract reads it, so a misspelled name or field fails typecheck. */
export type InputOf<N extends Operation> = z.input<Extract<Contract, { name: N }>["input"]>;

export const run = async <N extends Operation>(
  d: Demo,
  person: Person,
  operation: N,
  input: InputOf<N>,
) => (await d.service.execute(operation, d.people[person], input)).body as Record<string, unknown>;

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
    // As the page posts it: staged as it arrives, then added.
    add: async (documentTypeSlug: string, name: string, text: string) => {
      const file = await d.service.emailStageFile(
        link,
        { contentType: "text/plain", originalName: fileName(name) },
        new Blob([text]).stream(),
      );
      return d.service.emailAddEvidence(link, { file, documentTypeSlug, name });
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

/**
 * Gives each Assignment a command opened the instant of the entry that opened it. A command's
 * Assignments take the database's time, which the entry of the same transaction shares, while the
 * entry records the clock's (cases/rows.ts, `assignmentOpenedAt`); on the seed's clock, set back to
 * each case's own time, the two differ by days, and the certificate printed "Asked" days after the
 * decision. Run as the demo's login role, which owns the tables, before the drain at the real time.
 */
export async function alignAskedTimes(db: Db) {
  // As the owner, with row-level security lifted from the two tables and the triggers of the one
  // written held, for this transaction alone: no other column changes, `updated_at` included.
  const force = (how: string, triggers: string) =>
    `ALTER TABLE assignments ${how} ROW LEVEL SECURITY; ALTER TABLE case_history ${how} ROW LEVEL SECURITY; ALTER TABLE assignments ${triggers} TRIGGER USER`;
  await db.transaction(async (tx) => {
    await tx.execute(force("NO FORCE", "DISABLE"));
    await tx.execute(
      `UPDATE assignments a SET created_at = h.occurred_at
         FROM case_history h
        WHERE h.case_id = a.case_id AND h.created_at = a.created_at AND h.occurred_at < a.created_at
          AND h.sequence = (SELECT min(f.sequence) FROM case_history f
                             WHERE f.case_id = a.case_id AND f.created_at = a.created_at)`,
    );
    await tx.execute(force("FORCE", "ENABLE"));
  });
}

/** Runs the jobs due until none are left, as the harness's `drain` does; refuses work that never ends. */
export async function drain(d: Pick<Demo, "worker">, rounds = 500) {
  for (let i = 0; i < rounds; i++) if ((await d.worker.runOnce()) === 0) return;
  throw new Error(
    `The jobs still had work after ${rounds} rounds; the seed stops rather than leave it.`,
  );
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

/** Who a seed acts as: the service and one caller, a person's or the System's. */
export interface Acting {
  service: Service;
  caller: Caller;
}

/** The demo's administrator, who lists and grants. */
export const asAdmin = (d: Demo): Acting => ({ service: d.service, caller: d.people.admin });

/** The lists that take a page size, so `items` never sends one to a list that refuses it. */
type Paged = { [N in Operation]: "limit" extends keyof InputOf<N> ? N : never }[Operation];

/** A list's input but its page size, left out when the list needs nothing else. */
type ListInput<N extends Paged> =
  Record<never, never> extends Omit<InputOf<N>, "limit">
    ? [input?: Omit<InputOf<N>, "limit">]
    : [input: Omit<InputOf<N>, "limit">];

/** Every row a list answers, up to 200. */
export const items = async <N extends Paged>(by: Acting, operation: N, ...[input]: ListInput<N>) =>
  (
    (await by.service.execute(operation, by.caller, { ...input, limit: 200 })).body as {
      items: Record<string, string>[];
    }
  ).items;

/**
 * Grants each person the Role named in a Project (`grant-role`), which answers one in force as it
 * is; answers how many it added.
 */
export async function grantRoles(by: Acting, projectId: string, grants: [Person, string][]) {
  const roles = await items(by, "list-roles");
  const members = await items(by, "list-members");
  let added = 0;
  for (const [person, role] of grants) {
    const member = members.find((m) => m.email === `${person}@example.com`);
    const role_id = roles.find((r) => r.name === role)?.id;
    if (!member || !role_id) throw new Error(`${person}@example.com cannot be granted ${role}.`);
    const input = { member_id: member.id, role_id, project_id: projectId };
    const granted = (await by.service.execute("grant-role", by.caller, input)).body as {
      added: boolean;
    };
    if (granted.added) added += 1;
  }
  return added;
}

/** The Project `slug`, found or made, with each template enabled: its id and each template's process. */
export async function projectWith(
  d: Demo,
  project: { name: string; slug: string },
  templates: string[],
) {
  const found = (await items(asAdmin(d), "list-projects")).find((p) => p.slug === project.slug);
  const projectId = found?.id ?? ((await run(d, "admin", "create-project", project)).id as string);
  const processes: Record<string, string> = {};
  for (const template of templates) {
    const enabled = await run(d, "admin", "enable-template", { project_id: projectId, template });
    processes[template] = (enabled.process as { id: string }).id;
  }
  return { projectId, processes };
}
