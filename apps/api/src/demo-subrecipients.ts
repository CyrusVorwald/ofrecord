import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { addCalendar, formatDate } from "@ofrecord/engine";
import { decide } from "@ofrecord/schemas";
import { z } from "zod";
import {
  asAdmin,
  asParticipant,
  DAY,
  type Demo,
  drain,
  grantRoles,
  HOUR,
  type InProject,
  items,
  type Person,
  persons,
  projectWith,
  run,
  uploadDocument,
} from "./demo-common.ts";

/**
 * The subrecipient monitoring demo, as docs/subrecipient-monitoring-plan.md's "The sample package
 * and the demo seed" describes it, from dev/demo-subrecipients.json and dev/documents/subrecipient.
 */

/**
 * A day counted from now: the first or last of a month from now's, or now; or the latest day of the
 * year at `latest` ("06-30") on or before the first of the month `monthsBefore` months before now's,
 * so a fiscal year end moves once a year, on the first of a month, not each month; then moved by
 * days; then, with `months`, moved by calendar months, clamped to the month's last day.
 */
const whenSchema = z.strictObject({
  month: z.int().optional(),
  monthEnd: z.int().optional(),
  latest: z
    .string()
    .regex(/^\d{2}-\d{2}$/)
    .optional(),
  monthsBefore: z.int().optional(),
  days: z.int().optional(),
  months: z.int().optional(),
});
type When = z.infer<typeof whenSchema>;

const values = z.record(z.string(), z.unknown());
const by = { at: whenSchema, as: z.union([persons, z.literal("participant")]) };
/**
 * A step's act, by a person, or by the subrecipient's participant from their emailed page. Each
 * shape is strict, so a misspelled key is refused when the file is read rather than skipped
 * (quality api C-18).
 */
const stepSchema = z.union([
  z.strictObject({
    ...by,
    decide: z.string(),
    outcome: z.string(),
    rationale: z.string().optional(),
    condition: z.string().optional(),
    /** As `decide` takes them, so the file holds only asks the command accepts. */
    asks: decide.input.shape.asks,
  }),
  z.strictObject({ ...by, add: z.string(), reason: z.string() }),
  z.strictObject({ ...by, set: values }),
  z.strictObject({
    ...by,
    upload: z.string(),
    type: z.string(),
    name: z.string(),
    to: z.string(),
    vars: z.record(z.string(), z.string()).optional(),
  }),
  z.strictObject({ ...by, disable: z.literal(true) }),
]);
type Step = z.infer<typeof stepSchema>;

const subrecipientSchema = z.strictObject({
  name: z.string(),
  uei: z.string(),
  /** The person at it Avery Admin invites, on an `example` address. */
  participant: z.strictObject({ name: z.string(), email: z.string() }),
  /** The days its facts and documents name. */
  dates: z.record(z.string(), whenSchema),
  /** What the FAC answers for its UEI, in the audit filings port's shape, with `{{name}}` days. */
  filings: z.array(values).optional(),
  cases: z.array(
    z.strictObject({ process: z.string(), at: whenSchema, values, steps: z.array(stepSchema) }),
  ),
});
type Subrecipient = z.infer<typeof subrecipientSchema>;

/** dev/demo-subrecipients.json's shape. */
export const seedFileSchema = z.strictObject({
  project: z.strictObject({ name: z.string(), slug: z.string() }),
  roles: z.partialRecord(persons, z.string()),
  /** Each process's intake values every case shares. */
  intake: z.record(z.string(), values),
  /** The routine documents, by key, uploaded as `text:<key>`. */
  texts: z.record(z.string(), z.string()),
  subrecipients: z.array(subrecipientSchema),
});

const dev = resolve(import.meta.dirname, "../../../dev");
const seed = seedFileSchema.parse(
  JSON.parse(readFileSync(resolve(dev, "demo-subrecipients.json"), "utf8")),
);

/** The latest `MM-DD` on or before the bound. */
function latestOn(bound: number, monthDay: string): number {
  const [month, day] = monthDay.split("-").map(Number) as [number, number];
  const year = new Date(bound).getUTCFullYear();
  return Date.UTC(Date.UTC(year, month - 1, day) <= bound ? year : year - 1, month - 1, day);
}

export function dayOf(now: Date, w: When): Date {
  const [year, month] = [now.getUTCFullYear(), now.getUTCMonth()];
  const base =
    w.month !== undefined
      ? Date.UTC(year, month + w.month, 1)
      : w.monthEnd !== undefined
        ? Date.UTC(year, month + w.monthEnd + 1, 0)
        : w.latest !== undefined
          ? latestOn(Date.UTC(year, month - (w.monthsBefore ?? 0), 1), w.latest)
          : Date.UTC(year, month, now.getUTCDate());
  return addCalendar(new Date(base + (w.days ?? 0) * DAY), w.months ?? 0, 0);
}

/** The `n`th act on a day: mid-afternoon UTC, ten minutes apart, so a case's history keeps its order. */
export const instant = (now: Date, w: When, n: number) =>
  new Date(dayOf(now, w).getTime() + 13 * HOUR + n * 600_000);

/** Each subrecipient's named days as of `now`, by its name. */
export const subrecipientDays = (now: Date) =>
  Object.fromEntries(
    seed.subrecipients.map((s) => [
      s.name,
      Object.fromEntries(Object.entries(s.dates).map(([key, w]) => [key, dayOf(now, w)])),
    ]),
  );

/** Every day the file names, a subrecipient's, a case's, or a step's. */
export const demoWhens = (): When[] =>
  seed.subrecipients.flatMap((s) => [
    ...Object.values(s.dates),
    ...s.cases.flatMap((c) => [c.at, ...c.steps.map((st) => st.at)]),
  ]);

/** A subrecipient's names and days, each day as `asDay` writes it. */
type Tokens = Record<string, string | Date>;

const fill = (text: string, t: Tokens, asDay: (d: Date) => string) =>
  text.replaceAll(/\{\{(\w+)\}\}/g, (all, key: string) => {
    const v = t[key];
    return v === undefined ? all : typeof v === "string" ? v : asDay(v);
  });
const iso = (d: Date) => d.toISOString().slice(0, 10);

function tokensOf(s: Subrecipient, now: Date): Tokens {
  const days = Object.entries(s.dates).map(([key, w]) => [key, dayOf(now, w)] as const);
  const year = dayOf(now, s.dates.fiscal_year_end ?? {}).getUTCFullYear();
  return {
    subrecipient: s.name,
    uei: s.uei,
    audit_year: String(year),
    prior_audit_year: String(year - 1),
    ...Object.fromEntries(days),
  };
}

/** `v` with its `{{name}}` days filled, read back as `schema` says, never cast. */
const valuesOf = <S extends z.ZodType>(schema: S, v: z.input<S>, t: Tokens): z.output<S> =>
  schema.parse(JSON.parse(fill(JSON.stringify(v), t, iso)));

/**
 * The `file` adapter's audit filings for the demo, each subrecipient's from its own fiscal year
 * end: what the FAC answers for the four UEIs as of `now`, changing on 1 July and 1 October only.
 */
export const renderAuditFilings = (now: Date) =>
  `${JSON.stringify(
    Object.fromEntries(
      seed.subrecipients.map((s) => [
        s.uei,
        valuesOf(z.array(values), s.filings ?? [], tokensOf(s, now)),
      ]),
    ),
    null,
    2,
  )}\n`;

interface Seeding extends InProject {
  now: Date;
  processes: Record<string, string>;
  /** Each participant's page by Case and Requirement, its one link serving the files and the decision. */
  pages: Map<string, ReturnType<typeof asParticipant>>;
}

/** A document's name and text, from a file of the sample package or a routine text. */
function documentOf(step: Extract<Step, { upload: string }>, t: Tokens, at: Date) {
  const text = step.upload.startsWith("text:")
    ? (seed.texts[step.upload.slice(5)] ?? "")
    : readFileSync(resolve(dev, "documents/subrecipient", step.upload), "utf8");
  return {
    name: fill(step.name, t, formatDate),
    text: fill(text, { ...t, ...step.vars, dated: at }, formatDate),
  };
}

/**
 * The subrecipient's participant adds a file or decides from their page, on channel `email`, its one
 * link toward a Requirement serving the files and then the decision, which uses it.
 */
async function participantAct(
  d: Seeding,
  caseId: string,
  participant: string,
  step: Step,
  t: Tokens,
  at: Date,
) {
  if (!("decide" in step || "upload" in step))
    throw new Error("A participant only adds files and decides.");
  const requirement = "decide" in step ? step.decide : step.to;
  const key = `${caseId} ${requirement}`;
  const page = d.pages.get(key) ?? asParticipant(d, participant, caseId, requirement);
  d.pages.set(key, page);
  if ("upload" in step) {
    const { name, text } = documentOf(step, t, at);
    return (await page).add(step.type, name, text);
  }
  d.pages.delete(key);
  return (await page).decide(step.outcome);
}

async function act(
  d: Seeding,
  c: { id: string; record_id: string },
  participant: string,
  step: Step,
  t: Tokens,
  at: Date,
) {
  const on = { project_id: d.projectId, case_id: c.id };
  if (step.as === "participant") return participantAct(d, c.id, participant, step, t, at);
  if ("disable" in step)
    return run(d, step.as, "disable-external-participant", { actor_id: participant });
  if ("decide" in step)
    return run(d, step.as, "decide", {
      ...on,
      requirement_id: step.decide,
      outcome: step.outcome,
      ...(step.rationale ? { rationale: step.rationale } : {}),
      ...(step.condition ? { condition_text: fill(step.condition, t, formatDate) } : {}),
      ...(step.asks ? { asks: step.asks } : {}),
    });
  if ("add" in step)
    return run(d, step.as, "add-requirement", {
      ...on,
      requirement_id: step.add,
      reason: fill(step.reason, t, formatDate),
    });
  if ("set" in step)
    return run(d, step.as, "update-record", {
      record_id: c.record_id,
      values: valuesOf(values, step.set, t),
    });
  if ("upload" in step) {
    const { name, text } = documentOf(step, t, at);
    return run(d, step.as, "add-evidence", {
      ...on,
      kind: "document",
      document_version_id: (await uploadDocument(d, step.type, name, text, step.as)).versionId,
      requirement_id: step.to,
    });
  }
  const unknown: never = step;
  throw new Error(`The demo has no act for ${JSON.stringify(unknown)}.`);
}

/** The Process a template made for `slug`, or a refusal naming it. */
function processOf(d: Pick<Seeding, "processes">, slug: string) {
  const id = d.processes[slug];
  if (!id) throw new Error(`The subrecipients' Project has no ${slug} process.`);
  return id;
}

/**
 * One case of a subrecipient, started by the Admin naming its Party Record, so the grants manager
 * who reviews it did not submit it (docs/process-definition.md, Separation of duties), then each act
 * at its time, after the deadlines due by then have fired; `participant` is the Actor invited for it.
 */
async function seedCase(
  d: Seeding,
  party: { id: string; participant: string },
  c: Subrecipient["cases"][number],
  t: Tokens,
) {
  d.clock.set(instant(d.now, c.at, 0));
  const started = await run(d, "admin", "start-case", {
    project_id: d.projectId,
    process_id: processOf(d, c.process),
    intake_values: {
      ...valuesOf(values, { ...seed.intake[c.process], ...c.values }, t),
      party: { record_id: party.id },
    },
  });
  const made = started.case as { id: string; record_id: string };
  await drain(d);
  for (const [n, step] of c.steps.entries()) {
    const at = instant(d.now, step.at, n + 1);
    d.clock.set(at);
    await drain(d);
    await act(d, made, party.participant, step, t, at);
    await drain(d);
  }
}

/** The Project, found or created, with both templates enabled and the users' Roles granted. */
async function project(d: Demo): Promise<Omit<Seeding, "now" | "pages">> {
  const templates = ["subaward-monitoring", "single-audit-follow-up"];
  const { projectId, processes } = await projectWith(d, seed.project, templates);
  await grantRoles(asAdmin(d), projectId, Object.entries(seed.roles) as [Person, string][]);
  return { ...d, projectId, processes };
}

/**
 * Each subrecipient's Party Record, its external id its UEI, with the person at it Avery Admin
 * invites on its page, whose first notice names Avery as who added them.
 */
async function parties(d: InProject) {
  const objectId = (await items(asAdmin(d), "list-objects", { project_id: d.projectId })).find(
    (o) => o.slug === "party",
  )?.id;
  if (!objectId) throw new Error("The subrecipients' Project has no Party object.");
  const made: { id: string; participant: string }[] = [];
  for (const s of seed.subrecipients) {
    const values = { name: s.name, kind: { option_id: "organization" }, external_id: s.uei };
    const id = (await run(d, "admin", "create-record", { object_id: objectId, values }))
      .id as string;
    const invited = await run(d, "admin", "invite-external-participant", {
      record_id: id,
      email: s.participant.email,
      display_name: s.participant.name,
    });
    made.push({ id, participant: invited.actor_id as string });
  }
  return made;
}

/**
 * Seeds the subrecipients unless the Project has cases, on a clock a day before the earliest case,
 * so the Project and the Parties come before the cases that use them, then the Program officer
 * turns the single audit watch on, starting cases, the day before `now`, so its first sweep is due
 * by `now`; answers how many cases it added.
 */
export async function seedSubrecipients(demo: Demo, now: Date) {
  const found = (await items(asAdmin(demo), "list-projects")).find(
    (p) => p.slug === seed.project.slug,
  );
  if (found?.id && (await items(asAdmin(demo), "list-cases", { project_id: found.id })).length > 0)
    return 0;
  const starts = seed.subrecipients.flatMap((s) => s.cases.map((c) => dayOf(now, c.at).getTime()));
  demo.clock.set(new Date(Math.min(...starts) - DAY));
  const d: Seeding = { ...(await project(demo)), now, pages: new Map() };
  const invitedFor = await parties(d);
  let made = 0;
  for (const [n, s] of seed.subrecipients.entries()) {
    const t = tokensOf(s, d.now);
    for (const c of s.cases) {
      await seedCase(d, invitedFor[n] as { id: string; participant: string }, c, t);
      made += 1;
    }
  }
  d.clock.set(new Date(now.getTime() - 25 * HOUR));
  await run(d, "admin", "update-project-audit-watch", {
    project_id: d.projectId,
    audit_watch: { process_id: processOf(d, "single-audit-follow-up"), starts_cases: true },
  });
  return made;
}
