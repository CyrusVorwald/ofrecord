import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatDate } from "@ofrecord/engine";
import {
  DAY,
  type Demo,
  drain,
  HOUR,
  type InProject,
  type Person,
  run,
  uploadDocument,
} from "./demo-common.ts";

/**
 * The subrecipient monitoring demo (docs/subrecipient-monitoring-plan.md, The sample package and
 * the demo seed): a Subrecipient monitoring Project with both templates, Kettle Basin Community
 * Action Agency's four subrecipients as Party Records, the UEI each one's external id, and their
 * subawards and audit years written through the service as the four users, from
 * dev/demo-subrecipients.json and the documents in dev/documents/subrecipient. Every day is counted
 * from the run's now, so each case's state holds whenever the demo runs; a document's `{{name}}`
 * is that day, the subrecipient's name or UEI, `audit_year` and `prior_audit_year` from its fiscal
 * year end, or `dated`, the day it was uploaded. A second run finds the Project's cases and stops.
 * The Project watches single audits and starts each subrecipient's next audit year; the watch's
 * first sweep is due when the seed ends, and reads the FAC's answers `renderAuditFilings` writes.
 */

/**
 * A day counted from now: the first or last of a month from now's, or now; or the latest day of the
 * year at `latest` ("06-30") on or before the first of the month `monthsBefore` months before now's,
 * so a fiscal year end moves once a year, on the first of a month, not each month; then moved by days.
 */
interface When {
  month?: number;
  monthEnd?: number;
  latest?: string;
  monthsBefore?: number;
  days?: number;
}

type Step = { at: When; as: Person } & (
  | { decide: string; outcome: string; rationale?: string; condition?: string }
  | { add: string; reason: string }
  | { set: Record<string, unknown> }
  | { upload: string; type: string; name: string; to: string; vars?: Record<string, string> }
);

interface Subrecipient {
  name: string;
  uei: string;
  /** The days its facts and documents name. */
  dates: Record<string, When>;
  /** What the FAC answers for its UEI, in the audit filings port's shape, with `{{name}}` days. */
  filings?: Record<string, unknown>[];
  cases: { process: string; at: When; values: Record<string, unknown>; steps: Step[] }[];
}

const dev = resolve(import.meta.dirname, "../../../dev");
const seed = JSON.parse(readFileSync(resolve(dev, "demo-subrecipients.json"), "utf8")) as {
  project: { name: string; slug: string };
  roles: Record<Person, string>;
  /** Each process's intake values every case shares. */
  intake: Record<string, Record<string, unknown>>;
  /** The routine documents, by key, uploaded as `text:<key>`. */
  texts: Record<string, string>;
  subrecipients: Subrecipient[];
};

/** The latest `MM-DD` on or before the bound. */
function latestOn(bound: number, monthDay: string): number {
  const [month, day] = monthDay.split("-").map(Number) as [number, number];
  const year = new Date(bound).getUTCFullYear();
  return Date.UTC(Date.UTC(year, month - 1, day) <= bound ? year : year - 1, month - 1, day);
}

function dayOf(now: Date, w: When): Date {
  const [year, month] = [now.getUTCFullYear(), now.getUTCMonth()];
  const base =
    w.month !== undefined
      ? Date.UTC(year, month + w.month, 1)
      : w.monthEnd !== undefined
        ? Date.UTC(year, month + w.monthEnd + 1, 0)
        : w.latest !== undefined
          ? latestOn(Date.UTC(year, month - (w.monthsBefore ?? 0), 1), w.latest)
          : Date.UTC(year, month, now.getUTCDate());
  return new Date(base + (w.days ?? 0) * DAY);
}

/** The `n`th act on a day: mid-afternoon UTC, ten minutes apart, so a case's history keeps its order. */
const instant = (now: Date, w: When, n: number) =>
  new Date(dayOf(now, w).getTime() + 13 * HOUR + n * 600_000);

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

const valuesOf = <T = Record<string, unknown>>(values: T, t: Tokens) =>
  JSON.parse(fill(JSON.stringify(values), t, iso)) as T;

/**
 * The `file` adapter's audit filings for the demo, each subrecipient's from its own fiscal year
 * end: what the FAC answers for the four UEIs as of `now`, changing on 1 July and 1 October only.
 */
export const renderAuditFilings = (now: Date) =>
  `${JSON.stringify(
    Object.fromEntries(
      seed.subrecipients.map((s) => [s.uei, valuesOf(s.filings ?? [], tokensOf(s, now))]),
    ),
    null,
    2,
  )}\n`;

interface Seeding extends InProject {
  now: Date;
  processes: Record<string, string>;
}

/** A document as `step.as` uploads it, from a file of the sample package or a routine text. */
async function upload(d: Seeding, step: Extract<Step, { upload: string }>, t: Tokens, at: Date) {
  const text = step.upload.startsWith("text:")
    ? (seed.texts[step.upload.slice(5)] ?? "")
    : readFileSync(resolve(dev, "documents/subrecipient", step.upload), "utf8");
  const filled = fill(text, { ...t, ...step.vars, dated: at }, formatDate);
  const name = fill(step.name, t, formatDate);
  return (await uploadDocument(d, step.type, name, filled, step.as)).versionId;
}

async function act(
  d: Seeding,
  c: { id: string; record_id: string },
  step: Step,
  t: Tokens,
  at: Date,
) {
  const on = { project_id: d.projectId, case_id: c.id };
  if ("decide" in step)
    return run(d, step.as, "decide", {
      ...on,
      requirement_id: step.decide,
      outcome: step.outcome,
      ...(step.rationale ? { rationale: step.rationale } : {}),
      ...(step.condition ? { condition_text: fill(step.condition, t, formatDate) } : {}),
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
      values: valuesOf(step.set, t),
    });
  return run(d, step.as, "add-evidence", {
    ...on,
    kind: "document",
    document_version_id: await upload(d, step, t, at),
    requirement_id: step.to,
  });
}

/**
 * One case of a subrecipient, started by the grants manager naming its Party, then each act at its
 * time, after the deadlines due by then have fired.
 */
async function seedCase(d: Seeding, party: string, c: Subrecipient["cases"][number], t: Tokens) {
  d.clock.set(instant(d.now, c.at, 0));
  const started = await run(d, "reviewer", "start-case", {
    project_id: d.projectId,
    process_id: d.processes[c.process],
    intake_values: {
      ...valuesOf({ ...seed.intake[c.process], ...c.values }, t),
      party: { record_id: party },
    },
  });
  const made = started.case as { id: string; record_id: string };
  await drain(d);
  for (const [n, step] of c.steps.entries()) {
    const at = instant(d.now, step.at, n + 1);
    d.clock.set(at);
    await drain(d);
    await act(d, made, step, t, at);
    await drain(d);
  }
}

const items = async (d: Demo, operation: string, input: Record<string, unknown>) =>
  (await run(d, "admin", operation, { ...input, limit: 200 })).items as Record<string, string>[];

/** The Project, found or created, with both templates enabled and the users' Roles granted. */
async function project(d: Demo, found: string | undefined): Promise<Omit<Seeding, "now">> {
  const projectId = found ?? ((await run(d, "admin", "create-project", seed.project)).id as string);
  const processes: Record<string, string> = {};
  for (const template of ["subaward-monitoring", "single-audit-follow-up"]) {
    const enabled = await run(d, "admin", "enable-template", { project_id: projectId, template });
    processes[template] = (enabled.process as { id: string }).id;
  }
  const roles = await items(d, "list-roles", {});
  const session = d.people.admin.session;
  for (const [person, role] of Object.entries(seed.roles)) {
    const member = await d.service.findMemberByEmail(session, `${person}@example.com`);
    const roleId = roles.find((r) => r.name === role)?.id;
    if (!member || !roleId) throw new Error(`${person}@example.com cannot be granted ${role}.`);
    await d.service.ensureRoleGrants(session, member.id, [{ roleId, projectId }]);
  }
  return { ...d, projectId, processes };
}

/** Each subrecipient's Party Record; its external id is its UEI. */
async function parties(d: InProject) {
  const object = (await items(d, "list-objects", { project_id: d.projectId })).find(
    (o) => o.slug === "party",
  );
  const ids: string[] = [];
  for (const s of seed.subrecipients) {
    const values = { name: s.name, kind: { option_id: "organization" }, external_id: s.uei };
    ids.push(
      (await run(d, "admin", "create-record", { object_id: object?.id, values })).id as string,
    );
  }
  return ids;
}

/**
 * Seeds the subrecipients unless the Project has cases, on a clock a day before the earliest case,
 * so the Project and the Parties come before the cases that use them, then the Program officer
 * turns the single audit watch on, starting cases, the day before `now`, so its first sweep is due
 * by `now`; answers how many cases it added.
 */
export async function seedSubrecipients(demo: Demo, now: Date) {
  const found = (await items(demo, "list-projects", {})).find((p) => p.slug === seed.project.slug);
  if (found && (await items(demo, "list-cases", { project_id: found.id })).length > 0) return 0;
  const starts = seed.subrecipients.flatMap((s) => s.cases.map((c) => dayOf(now, c.at).getTime()));
  demo.clock.set(new Date(Math.min(...starts) - DAY));
  const d: Seeding = { ...(await project(demo, found?.id)), now };
  const ids = await parties(d);
  let made = 0;
  for (const [n, s] of seed.subrecipients.entries()) {
    const t = tokensOf(s, d.now);
    for (const c of s.cases) {
      await seedCase(d, ids[n] as string, c, t);
      made += 1;
    }
  }
  d.clock.set(new Date(now.getTime() - 25 * HOUR));
  await run(d, "admin", "update-project-audit-watch", {
    project_id: d.projectId,
    audit_watch: { process_id: d.processes["single-audit-follow-up"], starts_cases: true },
  });
  return made;
}
