import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createDb } from "@ofrecord/db";
import type { Service } from "@ofrecord/service";
import { loadProfile, serviceFor } from "./profile.ts";
import { seedDevelopment } from "./seed.ts";

/**
 * Demo data for development (`pnpm dev:demo`): the seeded `example` Organization with its realm
 * users signed in once, so each is an active Member, and about thirty purchase requests at every
 * point of the process, written through the service as the people themselves. Each case runs on a
 * clock set back to when it started, so ages differ and a Budget review left open past its 72 hours
 * is overdue. A second run finds the first vendor's case and stops.
 */

type Person = "admin" | "requester" | "reviewer" | "approver";
type Caller = Parameters<Service["execute"]>[1];
type People = Record<Person, Caller>;
type Storage = Awaited<ReturnType<typeof loadProfile>>["ports"]["storage"];

/** How far a case goes: each stop is where it is left waiting. */
type Path =
  | "draft"
  | "attached"
  | "reviews"
  | "legal"
  | "budget"
  | "approval"
  | "approved"
  | "rejected"
  | "returned"
  | "resubmitted"
  | "withdrawn"
  | "cancelled";

interface DemoCase {
  vendor: string;
  amount: number;
  category: "equipment" | "services" | "software";
  reason: string;
  path: Path;
  /** Days before now the case was started. */
  daysAgo: number;
  urgent?: boolean;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The cases, kept with the other development data; the first is the marker a second run looks for. */
const demoCases = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../dev/demo-cases.json"), "utf8"),
) as DemoCase[];

const usd = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });

/**
 * A movable clock: each case's steps run at their own time, and `null` is the real time. It never
 * runs past the real time, so nothing seeded is stamped in the future.
 */
function demoClock() {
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
type DemoClock = ReturnType<typeof demoClock>;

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
async function activate(service: Service, slug: string): Promise<People> {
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

interface Demo {
  service: Service;
  storage: Storage;
  worker: ReturnType<Service["worker"]>;
  clock: DemoClock;
  people: People;
  projectId: string;
  processId: string;
}

const run = async (d: Demo, person: Person, operation: string, input: Record<string, unknown>) =>
  (await d.service.execute(operation, d.people[person], input)).body as Record<string, unknown>;

/** Runs the jobs due until none are left, as the harness's `drain` does. */
async function drain(d: Demo) {
  for (let i = 0; i < 500; i++) if ((await d.worker.runOnce()) === 0) return;
}

/** One Document with one ready Version of `text`, as the requester uploads it. */
async function uploadDocument(d: Demo, typeSlug: string, name: string, text: string) {
  const created = await run(d, "requester", "create-document", {
    project_id: d.projectId,
    document_type_slug: typeSlug,
    name,
  });
  return addVersion(d, created.id as string, name, text);
}

/** A new Version of a Document; answers its id once processing has made it ready. */
async function addVersion(d: Demo, documentId: string, name: string, text: string) {
  const bytes = new TextEncoder().encode(text);
  const started = await run(d, "requester", "create-document-version", {
    document_id: documentId,
    content_type: "text/plain",
    size_bytes: bytes.byteLength,
  });
  const fileId = started.file_id as string;
  const organizationId = d.people.requester.session.organizationId;
  await d.storage.put(`${organizationId}/${fileId}`, bytes, "text/plain");
  const confirmed = await run(d, "requester", "confirm-document-version", {
    document_id: documentId,
    file_id: fileId,
    original_name: `${name.toLowerCase().replaceAll(" ", "-")}.txt`,
  });
  await drain(d);
  return { documentId, versionId: confirmed.id as string };
}

const quoteText = (c: DemoCase, n: number) =>
  [
    `${c.vendor}`,
    `Quote Q-2026-${String(1000 + n)}`,
    `For: ${c.reason}`,
    `Total ${usd(c.amount)} USD`,
    "Valid for 30 days.",
  ].join("\n");

const justificationText = (c: DemoCase) =>
  `Justification: ${c.reason.toLowerCase()}\n\n${c.reason} from ${c.vendor}. The quote is attached, and the cost is within this year's ${c.category} budget line.`;

async function attach(d: Demo, caseId: string, versionId: string) {
  await run(d, "requester", "add-evidence", {
    project_id: d.projectId,
    case_id: caseId,
    kind: "document",
    document_version_id: versionId,
    requirement_id: "documents",
  });
}

async function decide(
  d: Demo,
  person: Person,
  caseId: string,
  requirementId: string,
  outcome: string,
  extra: Record<string, unknown> = {},
) {
  d.clock.advance(3 * HOUR + Math.floor(Math.random() * 5 * HOUR));
  await run(d, person, "decide", {
    project_id: d.projectId,
    case_id: caseId,
    requirement_id: requirementId,
    outcome,
    ...extra,
  });
  await drain(d);
}

async function comment(d: Demo, person: Person, caseId: string, body: string, parent?: string) {
  d.clock.advance(40 * 60_000);
  const posted = await run(d, person, "create-comment", {
    case_id: caseId,
    body,
    ...(parent ? { parent_comment_id: parent } : {}),
  });
  await drain(d);
  return posted.id as string;
}

const mention = (d: Demo, person: Person) =>
  `@[${d.people[person].actor.displayName}](actor:${d.people[person].actor.id})`;

/** Starts the case and, unless it stays a bare draft, attaches its quote and justification. */
async function startCase(d: Demo, c: DemoCase, n: number) {
  const started = await run(d, "requester", "start-case", {
    project_id: d.projectId,
    process_id: d.processId,
    intake_values: {
      amount: { amount: String(c.amount), currency: "USD" },
      vendor: c.vendor,
      reason: c.reason,
      category: { option_id: c.category },
      ...(c.urgent ? { urgent: true } : {}),
    },
  });
  const caseId = (started.case as { id: string }).id;
  await drain(d);
  if (c.path === "draft") return { caseId, justification: null };
  d.clock.advance(2 * HOUR);
  const quote = await uploadDocument(d, "quote", `Quote from ${c.vendor}`, quoteText(c, n));
  const justification = await uploadDocument(
    d,
    "justification",
    `Justification`,
    justificationText(c),
  );
  await attach(d, caseId, quote.versionId);
  await attach(d, caseId, justification.versionId);
  return { caseId, justification };
}

const LEGAL_FROM = 25_000;

/** The reviews a case needs before Approval: Budget always, Legal from 25,000. */
async function reviews(d: Demo, c: DemoCase, caseId: string, only: "budget" | "legal" | "both") {
  if (only !== "legal") await decide(d, "reviewer", caseId, "budget", "Approve");
  if (c.amount >= LEGAL_FROM && only !== "budget")
    await decide(d, "reviewer", caseId, "legal", "Approve", {
      rationale: "Standard terms; no conflicts found.",
    });
}

const RETURN_ASKS = [
  { about: { document: "justification" }, origin: "named" },
  { about: { other: true }, origin: "named", text: "Say which sites the work covers." },
];

/** Returned by the approver with asks, and for `resubmitted`, answered and sent back to Approval. */
async function returnAndMaybeResubmit(
  d: Demo,
  c: DemoCase,
  caseId: string,
  justification: { documentId: string },
) {
  await decide(d, "approver", caseId, "approval", "Return", {
    rationale: "The justification does not say which sites are covered.",
    asks: RETURN_ASKS,
  });
  if (c.path !== "resubmitted") return;
  d.clock.advance(DAY);
  const revised = await addVersion(
    d,
    justification.documentId,
    "Justification",
    `${justificationText(c)}\n\nThe work covers the main office and the annex.`,
  );
  await attach(d, caseId, revised.versionId);
  await decide(d, "requester", caseId, "documents", "Submit");
  await reviews(d, c, caseId, "both");
}

const afterApprovalPaths: Path[] = ["approval", "approved", "rejected", "returned", "resubmitted"];

/** Everything after Submit, as far as the case's path goes. */
async function advance(
  d: Demo,
  c: DemoCase,
  caseId: string,
  justification: { documentId: string },
) {
  if (c.path === "budget" || c.path === "reviews") return;
  if (c.path === "legal") return reviews(d, c, caseId, "budget");
  if (c.path === "cancelled") return close(d, caseId, "The annex lease was not renewed.");
  await reviews(d, c, caseId, "both");
  if (c.path === "approved") return decide(d, "approver", caseId, "approval", "Approve");
  if (c.path === "rejected")
    return decide(d, "approver", caseId, "approval", "Reject", {
      rationale: "Not funded this year; bring it back with next year's budget.",
    });
  if (c.path === "returned" || c.path === "resubmitted")
    return returnAndMaybeResubmit(d, c, caseId, justification);
}

async function close(d: Demo, caseId: string, reason: string) {
  d.clock.advance(5 * HOUR);
  await run(d, "admin", "close-case", { project_id: d.projectId, case_id: caseId, reason });
  await drain(d);
}

/** The conversation on some cases: questions, mentions, and replies. */
async function discuss(d: Demo, c: DemoCase, caseId: string, n: number) {
  if (n % 3 === 1 && afterApprovalPaths.includes(c.path)) {
    const asked = await comment(
      d,
      "reviewer",
      caseId,
      `Budget is fine. ${mention(d, "approver")}, the ${c.vendor} quote is valid for 30 days, so this needs a decision soon.`,
    );
    await comment(d, "requester", caseId, "Thanks. I can ask them to extend it if needed.", asked);
  }
  if (n % 4 === 2) {
    const asked = await comment(
      d,
      "approver",
      caseId,
      `${mention(d, "requester")}, is this the only quote we got? Please note any others.`,
    );
    await comment(d, "requester", caseId, "We asked three vendors; this was the lowest.", asked);
  }
  if (c.amount >= LEGAL_FROM && n % 5 === 0)
    await comment(
      d,
      "requester",
      caseId,
      `${mention(d, "reviewer")}, the contract terms are in section 4 of the quote.`,
    );
}

/**
 * What reaches the approver's inbox beyond what asks them to act: on every third case they follow
 * from the start, as an approver watching a large purchase would, so its reviews reach them as
 * decisions; and after they decide, the requester answers, a comment on a case they follow.
 */
async function follow(d: Demo, c: DemoCase, caseId: string, n: number) {
  if (n % 3 !== 0 || c.path === "draft") return;
  await run(d, "approver", "follow-case", { project_id: d.projectId, case_id: caseId });
}

const thanks: Partial<Record<Path, string>> = {
  approved: "Thanks. I have sent the purchase order.",
  rejected: "Understood. I will bring it back with next year's budget.",
  returned: "I will add the sites to the justification today.",
};

async function answerDecision(d: Demo, c: DemoCase, caseId: string, n: number) {
  const said = thanks[c.path];
  if (said && n % 2 === 0) await comment(d, "requester", caseId, said);
}

async function demoCase(d: Demo, c: DemoCase, n: number) {
  d.clock.set(new Date(Date.now() - c.daysAgo * DAY));
  const { caseId, justification } = await startCase(d, c, n);
  await follow(d, c, caseId, n);
  if (c.path === "withdrawn") return close(d, caseId, "The training was moved to next year.");
  if (!justification || c.path === "attached") return discuss(d, c, caseId, n);
  await decide(d, "requester", caseId, "documents", "Submit");
  await advance(d, c, caseId, justification);
  await discuss(d, c, caseId, n);
  await answerDecision(d, c, caseId, n);
}

/** The purchase request Process on the Purchasing Project, as the seed installs it. */
async function purchasing(service: Service, admin: Caller) {
  const projects = (await service.execute("list-projects", admin, {})).body as {
    items: { id: string }[];
  };
  const project = projects.items[0];
  if (!project) throw new Error("The organization has no project.");
  const processes = (await service.execute("list-processes", admin, { project_id: project.id }))
    .body as { items: { id: string; name: string }[] };
  const process = processes.items.find((p) => p.name === "Purchase request");
  if (!process) throw new Error("The purchase request process is not installed.");
  return { projectId: project.id, processId: process.id };
}

async function alreadyThere(service: Service, admin: Caller, projectId: string) {
  const marker = demoCases[0]?.vendor ?? "";
  const found = (await service.execute("list-cases", admin, { project_id: projectId, q: marker }))
    .body as { items: unknown[] };
  return found.items.length > 0;
}

async function seedDemo(service: Service, storage: Storage, clock: DemoClock, slug: string) {
  await seedDevelopment(service, slug);
  const people = await activate(service, slug);
  const { projectId, processId } = await purchasing(service, people.admin);
  if (await alreadyThere(service, people.admin, projectId)) return 0;
  const worker = service.worker({ id: "demo", concurrency: 8 });
  const d: Demo = { service, storage, worker, clock, people, projectId, processId };
  for (const [n, c] of demoCases.entries()) await demoCase(d, c, n);
  // Back to the real time: the deadlines that passed while the cases waited now fire.
  clock.set(null);
  await drain(d);
  return demoCases.length;
}

if (import.meta.main) {
  const profile = await loadProfile();
  if (profile.name !== "dev") throw new Error("The demo data is for the dev profile only.");
  const slug = profile.defaultOrganizationSlug;
  if (!slug) throw new Error("The demo needs OFRECORD_ORGANIZATION, the slug to seed.");
  const clock = demoClock();
  const { db, pool } = createDb(profile.databaseUrl);
  try {
    const service = serviceFor({ ...profile, ports: { ...profile.ports, clock } }, db);
    const made = await seedDemo(service, profile.ports.storage, clock, slug);
    console.log(
      made
        ? `added ${made} demo cases to ${slug}; sign in as approver@example.com with password "password"`
        : `the demo cases are already in ${slug}; nothing added`,
    );
  } finally {
    await pool.end();
  }
}
