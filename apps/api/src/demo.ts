import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createDb, type Db } from "@ofrecord/db";
import { groupDigits } from "@ofrecord/engine";
import type { CaseDetail } from "@ofrecord/schemas";
import { z } from "zod";
import { seedApps } from "./demo-apps.ts";
import {
  activate,
  addVersion,
  alignAskedTimes,
  asAdmin,
  DAY,
  type Demo,
  demoClock,
  drain,
  grantRoles,
  HOUR,
  type InProject,
  type InputOf,
  items,
  keycloakAdminOf,
  type Person,
  persons,
  projectWith,
  run,
  uploadDocument,
} from "./demo-common.ts";
import { seedContext, seedMeeting } from "./demo-context.ts";
import { seedDeterminationPage } from "./demo-pages.ts";
import { renderAuditFilings, seedSubrecipients } from "./demo-subrecipients.ts";
import { repoRoot } from "./env.ts";
import { loadProfile, requireDevProfile, serviceFor } from "./profile.ts";
import { seedDevelopment } from "./seed.ts";

/**
 * Demo data for development (`pnpm dev:demo`): the seeded `example` Organization with its realm
 * users signed in once, so each is an active Member, and about thirty purchase requests at every
 * point of the process, written through the service as the people themselves. Each case runs on a
 * clock set back to when it started, so ages differ and a Budget review left open past its 72 hours
 * is overdue. A second run finds the first case by its item and stops. Then the subrecipients
 * (demo-subrecipients.ts), with the FAC's answers for them written first to
 * `.data/audit-filings.json`, which the demo reads, and a server started for it reads when
 * `OFRECORD_AUDIT_FILINGS_FILE` names it. Last, an installed App and a webhook (demo-apps.ts).
 */

interface Purchases extends InProject {
  processId: string;
  /** The instant the demo is seeded as of: each case starts its `daysAgo` before it. */
  now: Date;
}

/**
 * One demo case being seeded: its index, and how many judgements and decisions it has had, from
 * which the decisions' times and the files opened first are drawn, so a seed as of one instant
 * writes the same history every run (C-8).
 */
interface OnCase extends Purchases {
  n: number;
  judged: number;
  decided: number;
}

/** How far a case goes: each stop is where it is left waiting. */
const paths = z.enum([
  "draft",
  "attached",
  "reviews",
  "legal",
  "approval",
  "approved",
  "rejected",
  "returned",
  "resubmitted",
  "withdrawn",
  "cancelled",
]);
type Path = z.infer<typeof paths>;

/** A demo case as dev/demo-cases.json writes it, strict, so a misspelled key is refused (C-18). */
const demoCaseSchema = z.strictObject({
  /** What is bought, which titles the case (OWN-4). */
  item: z.string(),
  vendor: z.string(),
  amount: z.number().positive(),
  category: z.enum(["equipment", "services", "software"]),
  reason: z.string(),
  path: paths,
  /** Days before now the case was started. */
  daysAgo: z.number().nonnegative(),
  urgent: z.boolean().optional(),
  /** Once at Approval, the administrator asks the approver for a sign-off due in 24 hours. */
  signOff: z.literal(true).optional(),
  /** Who files it and answers for its documents: the requester unless named. */
  filer: persons.optional(),
  /** On a Return, what the decider says; the sites when absent. */
  returnReason: z.string().optional(),
  /**
   * The approver's client drafts the Approval (Wave 5 Drafts), and the approver sends it as
   * drafted, edited, or discards it, so process health has Drafts to count (wave 6).
   */
  drafted: z.enum(["as_is", "edited", "discarded"]).optional(),
});
type DemoCase = z.infer<typeof demoCaseSchema>;

/** dev/demo-cases.json's shape. */
export const demoCasesSchema = z.array(demoCaseSchema);

/** How many jobs the demo's worker runs at once. */
export const DEMO_SLOTS = 8;

const filerOf = (c: DemoCase): Person => c.filer ?? "requester";
/** Who decides Approval: the approver, or on a case they filed themselves, the administrator. */
const approverOf = (c: DemoCase): Person => (c.filer === "approver" ? "admin" : "approver");

/** The cases, kept with the other development data; the first is the marker a second run looks for. */
const demoCases = demoCasesSchema.parse(
  JSON.parse(readFileSync(resolve(repoRoot, "dev/demo-cases.json"), "utf8")),
);

const usd = (n: number) => groupDigits(n.toFixed(2));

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

async function attach(d: Purchases, caseId: string, versionId: string, by: Person) {
  await run(d, by, "add-evidence", {
    project_id: d.projectId,
    case_id: caseId,
    kind: "document",
    document_version_id: versionId,
    requirement_id: "documents",
  });
}

/**
 * Before two judgements in three, the decider opens the case's first file, recorded as a first
 * open (wave 4), so process health has evidence opened before deciding to count (wave 6). Which
 * two turns on the case's index, so the cases' first judgements are not all opened first.
 */
async function lookFirst(d: OnCase, person: Person, caseId: string) {
  d.judged += 1;
  if ((d.n + d.judged) % 3 === 0) return;
  const at = { project_id: d.projectId, case_id: caseId };
  const detail = (await run(d, person, "get-case", at)) as {
    evidence: { id: string; document_id: string | null }[];
  };
  const file = detail.evidence.find((e) => e.document_id !== null);
  if (!file) return;
  // Only the person's own page records an open.
  await d.service.execute(
    "record-case-open",
    { ...d.people[person], channel: "web" },
    { ...at, evidence_id: file.id },
  );
}

/** How long a decision takes after the last step: three hours, and up to five more by case and step. */
const decisionDelay = (d: OnCase) => 3 * HOUR + ((d.n * 7 + d.decided * 13) % 50) * 6 * 60_000;

async function decide(
  d: OnCase,
  person: Person,
  caseId: string,
  requirementId: string,
  outcome: string,
  extra: Record<string, unknown> = {},
) {
  if (requirementId !== "documents") await lookFirst(d, person, caseId);
  d.clock.advance(decisionDelay(d));
  d.decided += 1;
  await run(d, person, "decide", {
    project_id: d.projectId,
    case_id: caseId,
    requirement_id: requirementId,
    outcome,
    ...extra,
  });
  await drain(d);
}

/** The approver's MCP client drafts the Approval, and the approver sends or discards it from OfRecord. */
async function viaDraft(d: Purchases, c: DemoCase, caseId: string) {
  d.clock.advance(3 * HOUR);
  const input = {
    project_id: d.projectId,
    case_id: caseId,
    requirement_id: "approval",
    outcome: "Approve",
    rationale: "Within budget, and the quote matches the request.",
  };
  // An MCP client's channel is `mcp:<its slug>`, as the MCP server binds it.
  const slug = "claude-code";
  const client = { ...d.people.approver, channel: `mcp:${slug}` as const };
  const made = (await d.service.execute("decide", client, input)).body as { draft: { id: string } };
  // Only the person sends or discards a Draft, from their own session in OfRecord.
  const web = (operation: string, body: object) =>
    d.service.execute(operation, { ...d.people.approver, channel: "web" }, body);
  const draft = { draft_id: made.draft.id };
  d.clock.advance(HOUR);
  if (c.drafted === "discarded")
    return web("discard-draft", { ...draft, reason: "Waiting on the second quote." });
  const read = (await web("get-draft", draft)).body as { base_version: number | null };
  const sent =
    c.drafted === "edited"
      ? { ...input, rationale: "Within budget; the second quote was higher." }
      : input;
  if (c.drafted === "edited") await web("update-draft", { ...draft, input: sent });
  await web("send-draft", { ...draft, input: sent, base_version: read.base_version });
  await drain(d);
}

async function comment(
  d: Purchases,
  person: Person,
  caseId: string,
  body: string,
  parent?: string,
) {
  d.clock.advance(40 * 60_000);
  const posted = await run(d, person, "create-comment", {
    case_id: caseId,
    body,
    ...(parent ? { parent_comment_id: parent } : {}),
  });
  await drain(d);
  return posted.id as string;
}

const mention = (d: Purchases, person: Person) =>
  `@[${d.people[person].actor.displayName}](actor:${d.people[person].actor.id})`;

/** Starts the case and, unless it stays a bare draft, attaches its quote and justification. */
async function startCase(d: Purchases, c: DemoCase, n: number) {
  const by = filerOf(c);
  const started = await run(d, by, "start-case", {
    project_id: d.projectId,
    process_id: d.processId,
    intake_values: {
      item: c.item,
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
  const quote = await uploadDocument(d, "quote", `Quote from ${c.vendor}`, quoteText(c, n), by);
  const justification = await uploadDocument(
    d,
    "justification",
    `Justification`,
    justificationText(c),
    by,
  );
  await attach(d, caseId, quote.versionId, by);
  await attach(d, caseId, justification.versionId, by);
  return { caseId, justification };
}

/** Whether the case's Requirement applies, as the engine evaluated it: the process decides, not the seed (C-17). */
async function applies(d: Purchases, caseId: string, requirementId: string) {
  const detail = (await run(d, "admin", "get-case", {
    project_id: d.projectId,
    case_id: caseId,
  })) as unknown as Pick<CaseDetail, "evaluation">;
  const requirement = detail.evaluation.requirements.find((r) => r.id === requirementId);
  return requirement !== undefined && requirement.status !== "not_applicable";
}

/** The reviews a case needs before Approval: Budget, and Legal where the process applies it. */
async function reviews(d: OnCase, caseId: string, only: "budget" | "both") {
  await decide(d, "reviewer", caseId, "budget", "Approve");
  if (only === "both" && (await applies(d, caseId, "legal")))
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
  d: OnCase,
  c: DemoCase,
  caseId: string,
  justification: { documentId: string },
) {
  await decide(d, approverOf(c), caseId, "approval", "Return", {
    rationale: c.returnReason ?? "The justification does not say which sites are covered.",
    asks: RETURN_ASKS,
  });
  if (c.path !== "resubmitted") return;
  d.clock.advance(DAY);
  const revised = await addVersion(
    d,
    justification.documentId,
    "Justification",
    `${justificationText(c)}\n\nThe work covers the main office and the annex.`,
    filerOf(c),
  );
  await attach(d, caseId, revised.versionId, filerOf(c));
  await decide(d, "requester", caseId, "documents", "Submit");
  await reviews(d, caseId, "both");
}

const afterApprovalPaths: Path[] = ["approval", "approved", "rejected", "returned", "resubmitted"];

/** Everything after Submit, as far as the case's path goes. */
async function advance(
  d: OnCase,
  c: DemoCase,
  caseId: string,
  justification: { documentId: string },
) {
  if (c.path === "reviews") return;
  if (c.path === "legal") return reviews(d, caseId, "budget");
  if (c.path === "cancelled") return close(d, caseId, "The annex lease was not renewed.");
  await reviews(d, caseId, "both");
  if (c.signOff) await expedite(d, caseId);
  if (c.drafted) return viaDraft(d, c, caseId);
  // The administrator, an approver too, decides every third approval, so not every decision is one person's.
  if (c.path === "approved")
    return decide(d, d.n % 3 === 0 ? "admin" : "approver", caseId, "approval", "Approve");
  if (c.path === "rejected")
    return decide(d, "approver", caseId, "approval", "Reject", {
      rationale: "Not funded this year; bring it back with next year's budget.",
    });
  if (c.path === "returned" || c.path === "resubmitted")
    return returnAndMaybeResubmit(d, c, caseId, justification);
}

/** Adds a requirement written for this case alone, as the administrator, who may route cases. */
async function addRequirement(
  d: Purchases,
  caseId: string,
  reason: string,
  requirement: InputOf<"add-requirement">["requirement"],
) {
  d.clock.advance(2 * HOUR);
  await run(d, "admin", "add-requirement", {
    project_id: d.projectId,
    case_id: caseId,
    reason,
    requirement,
  });
  await drain(d);
}

/**
 * An urgent purchase the administrator asks the approver to sign off within 24 hours: on the demo
 * clock the deadline passes days before now, so the deadline job, run at the real time when the
 * seed ends, tells the approver it is overdue.
 */
const expedite = (d: Purchases, caseId: string) =>
  addRequirement(d, caseId, "Urgent: the vendor holds this price only until the end of the week.", {
    id: "expedited-sign-off",
    kind: "review",
    satisfiedBy: { any: true },
    name: "Expedited sign-off",
    assignment: { role: "Approver" },
    deadlineHours: 24,
  });

async function close(d: Purchases, caseId: string, reason: string) {
  d.clock.advance(5 * HOUR);
  await run(d, "admin", "close-case", { project_id: d.projectId, case_id: caseId, reason });
  await drain(d);
}

/** The conversation on some cases: questions, mentions, and replies. */
async function discuss(d: Purchases, c: DemoCase, caseId: string, n: number) {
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
  // The administrator presses for a decision on some, so the approver hears from them too.
  if (n % 5 === 3 && c.path === "approval")
    await comment(
      d,
      "admin",
      caseId,
      `${mention(d, "approver")}, procurement wants this settled before the quarter closes.`,
    );
  if (n % 5 === 0 && (await applies(d, caseId, "legal")))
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
async function follow(d: Purchases, c: DemoCase, caseId: string, n: number) {
  if (n % 3 !== 0 || c.path === "draft") return;
  await run(d, "approver", "follow-case", { project_id: d.projectId, case_id: caseId });
}

const thanks: Partial<Record<Path, string>> = {
  approved: "Thanks. I have sent the purchase order.",
  rejected: "Understood. I will bring it back with next year's budget.",
  returned: "I will add the sites to the justification today.",
};

async function answerDecision(d: Purchases, c: DemoCase, caseId: string, n: number) {
  const said = thanks[c.path];
  if (said && n % 2 === 0 && !c.filer) await comment(d, "requester", caseId, said);
  // The reviewer notes the budget line on others, so the comments are not all the requester's.
  else if (c.path === "approved")
    await comment(d, "reviewer", caseId, "Logged against this year's budget line.");
}

/** The first demo case that reaches the reviews, which the determination page is written on. */
const firstReviewed = () =>
  demoCases.findIndex(
    (c) => !c.filer && c.path !== "withdrawn" && c.path !== "attached" && c.path !== "draft",
  );

async function demoCase(seeding: Purchases, c: DemoCase, n: number) {
  const d: OnCase = { ...seeding, n, judged: 0, decided: 0 };
  d.clock.set(new Date(d.now.getTime() - c.daysAgo * DAY));
  const { caseId, justification } = await startCase(d, c, n);
  await follow(d, c, caseId, n);
  if (c.path === "withdrawn") return close(d, caseId, "The training was moved to next year.");
  if (!justification || c.path === "attached") return discuss(d, c, caseId, n);
  await decide(d, filerOf(c), caseId, "documents", "Submit");
  await advance(d, c, caseId, justification);
  // The conversation is the Purchasing team's; a case of the approver's own has none.
  if (!c.filer) await discuss(d, c, caseId, n);
  // The first case reviewed carries the reviewer's determination, frozen into evidence (ADR 0016).
  if (n === firstReviewed()) await seedDeterminationPage(d, caseId, c.vendor);
  // The case the second quote is asked for carries what was said about it in Teams, mail, and Slack.
  // Its meeting's transcript arrives after, and the reviewer's case brief is drafted from it all.
  if (c.vendor === "Cedar & Pike Consulting") {
    await seedContext(d, caseId);
    await seedMeeting(d, caseId, d.now);
  }
  await answerDecision(d, c, caseId, n);
}

/** The purchase request Process in the Project, found or made, the template enabled. */
async function purchasing(demo: Demo, project: { name: string; slug: string }) {
  const { projectId, processes } = await projectWith(demo, project, ["purchase-request"]);
  return { projectId, processId: processes["purchase-request"] as string };
}

/** Whether the first demo case is already in the Project, found by its title. */
const alreadyThere = async (demo: Demo, projectId: string) =>
  (await items(asAdmin(demo), "list-cases", { project_id: projectId, q: demoCases[0]?.item ?? "" }))
    .length > 0;

/**
 * The purchase requests in Purchasing and the approver's own in Finance office, as of `now`;
 * answers how many it added, none when the first is already there.
 */
export async function seedPurchases(demo: Demo, now: Date) {
  const { projectId, processId } = await purchasing(demo, {
    name: "Purchasing",
    slug: "purchasing",
  });
  if (await alreadyThere(demo, projectId)) return 0;
  const d: Purchases = { ...demo, projectId, processId, now };
  // The administrator approves as well, so not every decision and comment the approver hears of
  // is one person's.
  await grantRoles(asAdmin(d), projectId, [["admin", "Approver"]]);
  for (const [n, c] of demoCases.entries()) await demoCase(d, c, n);
  return demoCases.length + (await seedOwnPurchases(demo, now));
}

/**
 * The approver's own purchases, filed in the Finance office Project, where they request and the
 * administrator approves: the administrator returns both, so the approver's inbox holds a Return.
 */
const ownPurchases: DemoCase[] = [
  {
    item: "Monitor arms and footrests",
    vendor: "Wrenfield Ergonomics",
    amount: 2400,
    category: "equipment",
    reason: "Monitor arms and footrests for the finance team",
    path: "returned",
    daysAgo: 4,
    filer: "approver",
    returnReason:
      "Over 2,000 the policy asks for three quotes; put all three in the one quote you attach.",
  },
  {
    item: "Grant accounting course",
    vendor: "Larkspur Learning",
    amount: 3800,
    category: "services",
    reason: "Grant accounting course for two analysts",
    path: "returned",
    daysAgo: 2,
    filer: "approver",
    returnReason: "Say which grant pays for this; the training line is spent for the year.",
  },
];

async function seedOwnPurchases(demo: Demo, now: Date) {
  const office = { name: "Finance office", slug: "finance-office" };
  const { projectId, processId } = await purchasing(demo, office);
  await grantRoles(asAdmin(demo), projectId, [
    ["approver", "Requester"],
    ["reviewer", "Finance"],
    ["admin", "Approver"],
  ]);
  const d: Purchases = { ...demo, projectId, processId, now };
  for (const [n, c] of ownPurchases.entries()) await demoCase(d, c, demoCases.length + n);
  return ownPurchases.length;
}

/**
 * Everything the demo adds, as of `now`: the purchase requests, the subrecipients, and the App, then
 * each Assignment given its entry's time. Answers how many purchase requests, subrecipient cases,
 * and Apps it added.
 */
export async function seedDemo(demo: Demo, db: Db, now: Date) {
  const made = [
    await seedPurchases(demo, now),
    await seedSubrecipients(demo, now),
    await seedApps(demo),
  ];
  await alignAskedTimes(db);
  return made;
}

if (import.meta.main) {
  const filings = resolve(repoRoot, ".data/audit-filings.json");
  mkdirSync(dirname(filings), { recursive: true });
  const now = new Date();
  writeFileSync(filings, renderAuditFilings(now));
  // The demo's own process, started by `pnpm dev:demo`: its environment is the one place it reads.
  // biome-ignore lint/style/noProcessEnv: the script's entry hands its environment to the loader once.
  const env = { ...process.env, OFRECORD_AUDIT_FILINGS_FILE: filings };
  const profile = await loadProfile({ env });
  requireDevProfile(profile);
  const slug = profile.defaultOrganizationSlug;
  if (!slug) throw new Error("The demo needs OFRECORD_ORGANIZATION, the slug to seed.");
  const clock = demoClock(now);
  // The workers' slots plus a renewal, maintenance, and 2 for the seeding itself, as the server's
  // floor (env.ts, POOL_FLOOR; runtime R3-3).
  const { db, pool } = createDb(profile.databaseUrl, { max: DEMO_SLOTS + 4 });
  try {
    const service = serviceFor({ ...profile, ports: { ...profile.ports, clock } }, db);
    // On a new database the Organization is the pass-through the subrecipients' notices come from.
    await seedDevelopment(service, slug, "Kettle Basin Community Action Agency", "Kettle Basin");
    const people = await activate(service, slug, {
      issuer: profile.oidcIssuer,
      admin: keycloakAdminOf(env),
    });
    // Reminders wait for the real time too, so each assignment is reminded once, for today.
    const worker = service.worker({
      id: "demo",
      concurrency: DEMO_SLOTS,
      hold: ["send-notification", "reminder"],
    });
    const demo: Demo = { service, storage: profile.ports.storage, worker, clock, people };
    const made = await seedDemo(demo, db, now);
    // Back to the real time: the deadlines that passed while the cases waited now fire, the single
    // audit watch's first sweep runs, and the notices held go out, those of Assignments closed
    // since dropped.
    clock.set(null);
    await drain({ worker: service.worker({ id: "demo-notices", concurrency: DEMO_SLOTS }) });
    console.log(
      made.some((n) => n > 0)
        ? `added ${made[0]} purchase requests and ${made[1]} subrecipient cases to ${slug}; sign in as approver@example.com with password "password"`
        : `the demo cases are already in ${slug}; nothing added`,
    );
  } finally {
    await pool.end();
  }
}
