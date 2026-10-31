import {
  addCalendar,
  jobFailure,
  parseDay,
  refusals,
  slugLacked,
  yearNotStarted,
} from "@ofrecord/engine";
import { type AuditFiling, isUei } from "@ofrecord/ports";
import type { ProcessDefinition } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { startCase } from "../cases/start-case.ts";
import { refused, ServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { createNotice, noticeKey } from "../notifications/index.ts";
import { holdersOf } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import { auditYearSlugs } from "../templates/single-audit-follow-up.ts";
import { subawardSlugs } from "../templates/subaward-monitoring.ts";
import { recordDisplayNames } from "./display-name.ts";
import { updateRecord } from "./index.ts";
import { type AttributeDef, attributesOfObject } from "./values.ts";
import type { watchedFacts } from "./watched-facts.ts";

/**
 * The single audit watch (docs/public-records-plan.md, The jobs): each day at 06:00 UTC a sweep per
 * Organization asks for one job per Project that watches single audits and per subrecipient an open
 * case there names, and each job reads the FAC for that subrecipient and sets the Facts it reports
 * on the subrecipient's open Audit years, as the System on channel `fac`, never over a person's
 * value. Where the Project allows it, the job also starts the subrecipient's next Audit year once its
 * fiscal year ends. Setting the watch starts the chain; the chain goes on while any Project of the
 * Organization keeps a watch, and a sweep that fails for good schedules the next day's too.
 */
const SWEEP_JOB = "audit-watch-sweep";
const PARTY_JOB = "audit-watch-party";
const DAY_MS = 86_400_000;
const SIX_HOURS_MS = 6 * 3_600_000;

/** The next 06:00 UTC after `now`, the day's slot. */
const nextSweepAt = (now: Date): Date =>
  new Date((Math.floor((now.getTime() - SIX_HOURS_MS) / DAY_MS) + 1) * DAY_MS + SIX_HOURS_MS);

/** Enqueues the Organization's next sweep, one per day, at its minute of the hour from its id. */
export async function scheduleAuditWatch(tx: Tx, scope: Scope): Promise<void> {
  const minute = Number.parseInt(scope.organizationId.slice(-2), 16) % 60;
  const runAt = new Date(nextSweepAt(scope.now).getTime() + minute * 60_000);
  await auditWatchSweep.enqueue(tx, scope, {}, { runAt });
}

/** The first of `slugs` the Object's Attributes lack or hold archived. */
const missingSlug = (attributes: readonly AttributeDef[], slugs: readonly string[]) => {
  const held = new Set(attributes.filter((a) => !a.archived_at).map((a) => a.slug));
  return slugs.find((slug) => !held.has(slug));
};

/**
 * The Subaward, whose Records give a started year its assistance listings: the Object with the slug
 * `subaward`, not archived, the Project's before the Organization's.
 */
const subawardOf = (tx: Tx, projectId: string) =>
  one<{ id: string; name: string }>(
    tx,
    sql`SELECT id, name FROM objects WHERE slug = 'subaward' AND archived_at IS NULL
          AND (project_id = ${projectId} OR project_id IS NULL) ORDER BY project_id NULLS LAST LIMIT 1`,
  );

/** Whether the Process's intake Form has a `require` Check, past which only a person submits. */
export const intakeRequires = ({ forms, intake }: ProcessDefinition) =>
  forms?.find((f) => f.form === intake)?.checks.some((c) => c.setting === "require") ?? false;

/**
 * The first fixed slug the watch's Objects lack or hold archived, with what the Project's managers
 * are told, checked when set and at each sweep: the Audit year's, then the Subaward's where the
 * watch starts cases.
 */
export async function lackedSlug(
  tx: Tx,
  projectId: string,
  year: { object_id: string; name: string },
  startsCases: boolean,
): Promise<{ key: string; said: string } | undefined> {
  const lacked = missingSlug(await attributesOfObject(tx, year.object_id), auditYearSlugs);
  if (lacked) return { key: lacked, said: slugLacked(year.name, lacked) };
  if (!startsCases) return undefined;
  const subaward = await subawardOf(tx, projectId);
  const slug = missingSlug(
    subaward ? await attributesOfObject(tx, subaward.id) : [],
    subawardSlugs,
  );
  return slug ? { key: `subaward.${slug}`, said: slugLacked(subaward?.name, slug) } : undefined;
}

interface PartyPayload {
  project_id: string;
  party_id: string;
  uei: string;
}

/** Tells the Project's managers what keeps the watch from its work, once by `key`, as the job's notice. */
async function tell(
  ctx: OperationContext,
  job: { id: string; kind: string },
  t: { project_id: string; key: string; said: string },
) {
  for (const actor_id of await holdersOf(ctx.tx, "project.manage", sql`= ${t.project_id}::uuid`))
    await createNotice(ctx.tx, scopeOf(ctx), {
      kind: "job_failed",
      key: noticeKey.auditWatch(job.kind, t.project_id, t.key, actor_id),
      actorId: actor_id,
      projectId: t.project_id,
      caseId: null,
      assignmentId: null,
      detail: { job_id: job.id, job_kind: job.kind, said: t.said },
    });
}

export const auditWatchSweep = defineJobKind({
  name: SWEEP_JOB,
  payload: z.object({}),
  key: (_, scope) => `${SWEEP_JOB}:${nextSweepAt(scope.now).toISOString()}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  /**
   * The subrecipients each Project that watches single audits, and is not archived, has an open case
   * about: a Party Record with an external id that the case's Record names through `party`, so a
   * subrecipient whose latest year ended stays watched while its subaward is open. A Project whose
   * Object lacks a fixed slug, and an external id that is not a UEI, are told to the Project's
   * managers once and not read.
   */
  async handler(ctx, job) {
    const scope = scopeOf(ctx);
    const watches = await rows<{
      project_id: string;
      object_id: string;
      name: string;
      starts_cases: boolean;
    }>(
      ctx.tx,
      sql`SELECT w.project_id, w.starts_cases, pr.object_id, o.name FROM project_audit_watches w
            JOIN projects pj ON pj.id = w.project_id AND pj.archived_at IS NULL
            JOIN processes pr ON pr.id = w.process_id JOIN objects o ON o.id = pr.object_id`,
    );
    /** What each Project's managers are told, once by its key. */
    const told: { project_id: string; key: string; said: string }[] = [];
    for (const w of watches) {
      const lacked = await lackedSlug(ctx.tx, w.project_id, w, w.starts_cases);
      if (lacked) told.push({ project_id: w.project_id, ...lacked });
    }
    const watched = await rows<PartyPayload & { value_id: string }>(
      ctx.tx,
      sql`SELECT DISTINCT w.project_id, pv.reference_record_id AS party_id, ext.value #>> '{}' AS uei, ext.id AS value_id
            FROM project_audit_watches w
            JOIN projects pj ON pj.id = w.project_id AND pj.archived_at IS NULL
            JOIN cases c ON c.project_id = w.project_id AND c.final_state IS NULL
            JOIN attribute_values pv ON pv.record_id = c.record_id AND pv.active_until IS NULL
            JOIN attributes pa ON pa.id = pv.attribute_id AND pa.slug = 'party' AND pa.archived_at IS NULL
            JOIN attribute_values ext ON ext.record_id = pv.reference_record_id AND ext.active_until IS NULL
            JOIN attributes ea ON ea.id = ext.attribute_id AND ea.slug = 'external_id' AND ea.archived_at IS NULL
           ORDER BY 1, 2`,
    );
    const read = watched.filter((p) => !told.some((t) => t.project_id === p.project_id));
    const malformed = read.filter((p) => !isUei(p.uei));
    const asCases = malformed.map((p) => ({ record_id: p.party_id, number: 0 }));
    const names = await recordDisplayNames(ctx.tx, asCases, null);
    for (const { project_id, party_id, value_id } of malformed) {
      const said = `The external id of ${names.text(party_id) ?? "a subrecipient"} is not a UEI.`;
      told.push({ project_id, key: value_id, said });
    }
    for (const t of told) await tell(ctx, job, t);
    // The payload's schema drops `value_id`.
    const ueis = read.filter((p) => isUei(p.uei));
    await auditWatchParty.enqueueAll(ctx.tx, scope, ueis);
    const any = await one(ctx.tx, sql`SELECT 1 AS found FROM project_audit_watches LIMIT 1`);
    if (any) await scheduleAuditWatch(ctx.tx, scope);
  },
  /** A sweep that ran out of attempts still schedules the next day's, so the chain goes on. */
  async onFailed(ctx) {
    await scheduleAuditWatch(ctx.tx, scopeOf(ctx));
  },
  async failure(ctx) {
    const watching = sql`IN (SELECT project_id FROM project_audit_watches)`;
    return {
      title: jobFailure.name("Single audit watch"),
      what: "read the FAC for the projects that watch single audits",
      ownerActorIds: await holdersOf(ctx.tx, "project.manage", watching),
      projectId: null,
    };
  },
});

/**
 * The subrecipient's open Audit years, each with its fiscal year end: the Records of the watched
 * Process's open cases that name it through `party`. The Records are locked for update first, then
 * the cases shared so one that ends meanwhile is not written: Record before Case, the one lock order
 * every writer keeps (DECISIONS.md, the entry on one lock order), so a writer holding a Record and
 * waiting on its Case never waits on this job in turn. None when the Project no longer watches; an
 * archived Project holds no open case.
 */
async function openYears(ctx: OperationContext, p: PartyPayload) {
  const years = (lock: SQL) =>
    rows<{ id: string; fiscal_year_end: string }>(
      ctx.tx,
      sql`SELECT c.record_id AS id, fy.value #>> '{}' AS fiscal_year_end
            FROM cases c
            JOIN project_audit_watches w ON w.project_id = c.project_id AND w.process_id = c.process_id
            JOIN attribute_values pv ON pv.record_id = c.record_id AND pv.active_until IS NULL AND pv.reference_record_id = ${p.party_id}
            JOIN attributes pa ON pa.id = pv.attribute_id AND pa.slug = 'party' AND pa.archived_at IS NULL
            JOIN attribute_values fy ON fy.record_id = c.record_id AND fy.active_until IS NULL
            JOIN attributes fa ON fa.id = fy.attribute_id AND fa.slug = 'fiscal_year_end' AND fa.archived_at IS NULL
           WHERE c.project_id = ${p.project_id} AND c.final_state IS NULL
           ORDER BY 1 ${lock}`,
    );
  const ids = [...new Set((await years(sql``)).map((y) => y.id))];
  if (!ids.length) return [];
  await ctx.tx.execute(
    sql`SELECT id FROM records WHERE id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )}) ORDER BY id FOR UPDATE`,
  );
  // A Record that gained an open case after the first read is not locked, so it waits for the next.
  return (await years(sql`FOR SHARE OF c`)).filter((y) => ids.includes(y.id));
}

/** The assistance listings a text value names, each item read whole: "93.568" in "LIHEAP, 93.568". */
export const listingsIn = (text: unknown): string[] =>
  String(text ?? "")
    .split(/[\s,;]+/)
    .filter((l) => /^\d{2}\.\d{3}$/.test(l));

/**
 * What the filing reports, by slug, as the Record stores it: FAC findings is yes when the FAC lists
 * findings on any listing the Record names, each item read whole, and is left alone while it names
 * none. Each is kept only where the Fact was never set or its value was set on channel `fac`
 * (Decisions 4): the System never clears, so a Fact whose latest value was cleared is a person's.
 */
function reported(
  filing: AuditFiling,
  held: ReadonlyMap<string, { value: unknown; ours: boolean }>,
): Record<string, unknown> {
  const listings = listingsIn(held.get("assistance_listings")?.value);
  const expended = filing.federalExpenditures;
  const met = listings.some((l) => filing.listingsWithFindings.includes(l));
  const facts: Record<(typeof watchedFacts)[number], unknown> = {
    fac_report_id: filing.reportId,
    audit_accepted: filing.acceptedOn,
    federal_expenditures:
      expended === null ? null : { amount: expended.toFixed(2), currency: "USD" },
    fac_findings: listings.length ? { option_id: met ? "yes" : "no" } : null,
  };
  return Object.fromEntries(
    Object.entries(facts).filter(
      ([slug, value]) => value !== null && (held.get(slug)?.ours ?? true),
    ),
  );
}

/**
 * Sets what the FAC reports on each open Audit year whose fiscal year end equals a filing's exactly,
 * through `update-record`, which writes only a value that differs and re-evaluates the open case.
 * A cleared Fact's latest value is null, and not ours.
 */
async function setReported(ctx: OperationContext, p: PartyPayload, filings: AuditFiling[]) {
  // Each Record is locked by `openYears` before each Fact's latest value is read.
  for (const year of await openYears(ctx, p)) {
    const held = await rows<{ slug: string; value: unknown; ours: boolean }>(
      ctx.tx,
      sql`SELECT DISTINCT ON (a.slug) a.slug, CASE WHEN v.active_until IS NULL THEN v.value END AS value,
                 v.active_until IS NULL AND v.channel = 'fac' AS ours
            FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
           WHERE v.record_id = ${year.id} AND a.archived_at IS NULL ORDER BY a.slug, v.active_from DESC`,
    );
    const bySlug = new Map(held.map((h) => [h.slug, h]));
    const filing = filings.find((f) => f.fiscalYearEnd === bySlug.get("fiscal_year_end")?.value);
    if (!filing) continue;
    const values = reported(filing, bySlug);
    if (Object.keys(values).length) await updateRecord.handler(ctx, { record_id: year.id, values });
  }
}

/** A Record's live value of the Attribute `slug`, as text, or as `column` reads it. */
const live = (slug: string, column = sql`v.value #>> '{}'`) =>
  sql`(SELECT ${column} FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id AND a.slug = ${slug} AND a.archived_at IS NULL
        WHERE v.record_id = r.id AND v.active_until IS NULL)`;
const naming = (p: PartyPayload) =>
  sql`r.project_id = ${p.project_id} AND ${live("party", sql`v.reference_record_id`)} = ${p.party_id}`;

/** The subrecipient's Audit years in the Project, ended or not and not archived, latest first. */
const yearsOf = (ctx: OperationContext, p: PartyPayload, objectId: string) =>
  rows<{ fiscal_year_end: string; entity_type: unknown }>(
    ctx.tx,
    sql`SELECT ${live("fiscal_year_end")} AS fiscal_year_end, ${live("entity_type", sql`v.value`)} AS entity_type
          FROM records r WHERE r.object_id = ${objectId} AND r.archived_at IS NULL AND ${naming(p)}
         ORDER BY 1 DESC NULLS LAST`,
  );

/**
 * The fiscal year the watch starts for a subrecipient whose latest year on record ended on `ended`:
 * the latest year after it, 12 months on as often as has passed, whose end was a day or more before
 * `now`: its end, and the first and last days it covers; null while none has. A pure rule, so the demo checks
 * its data against it (quality api T:T-10).
 */
export function auditYearToStart(ended: Date, now: Date) {
  const endOf = (years: number) => addCalendar(ended, 12 * years, 0, true);
  let years = 0;
  while (now.getTime() >= endOf(years + 1).getTime() + DAY_MS) years += 1;
  if (!years) return null;
  const end = endOf(years);
  return {
    end,
    begins: new Date(endOf(years - 1).getTime() + DAY_MS).toISOString().slice(0, 10),
    fiscalYearEnd: end.toISOString().slice(0, 10),
  };
}

/**
 * Starts the subrecipient's latest fiscal year that has ended, its latest year's end plus 12 months
 * as often as has passed, never an older one, as the System on its own channel, since a timer starts
 * it, not the FAC; under a lock on the year, so two runs start it once, and never where a Record of
 * that year is there. Its listings are those of the subrecipient's subawards in the Project whose
 * period of performance overlaps the year. With none, or where `start-case` refuses, nothing is
 * guessed: the Project's managers are told once, with the cause.
 */
async function startNextYear(
  ctx: OperationContext,
  job: { id: string; kind: string },
  p: PartyPayload,
) {
  const watch = await one<{ process_id: string; object_id: string; definition: ProcessDefinition }>(
    ctx.tx,
    sql`SELECT w.process_id, pr.object_id, v.definition FROM project_audit_watches w
          JOIN processes pr ON pr.id = w.process_id JOIN process_versions v ON v.id = pr.current_version_id
         WHERE w.project_id = ${p.project_id} AND w.starts_cases`,
  );
  const [latest] = watch ? await yearsOf(ctx, p, watch.object_id) : [];
  const ended = parseDay(latest?.fiscal_year_end);
  if (!(watch && latest && ended)) return;
  const year = auditYearToStart(ended, ctx.now);
  if (!year) return;
  const { end, fiscalYearEnd, begins } = year;
  await lockTx(ctx.tx, "audit-year", `${p.project_id}:${p.party_id}:${fiscalYearEnd}`);
  const held = await yearsOf(ctx, p, watch.object_id);
  if (held.some((y) => y.fiscal_year_end === fiscalYearEnd)) return;
  const subaward = await subawardOf(ctx.tx, p.project_id);
  const subawards = await rows<{ listings: string | null }>(
    ctx.tx,
    sql`SELECT ${live("assistance_listings")} AS listings FROM records r
         WHERE r.object_id = ${subaward?.id ?? null} AND r.archived_at IS NULL AND ${naming(p)}
           AND ${live("period_of_performance_start")} <= ${fiscalYearEnd}
           AND ${live("period_of_performance_end")} >= ${begins}`,
  );
  const listings = [...new Set(subawards.flatMap((s) => listingsIn(s.listings)))].sort();
  let cause: string | undefined;
  if (listings.length)
    try {
      if (intakeRequires(watch.definition)) throw refused(refusals.intakeCheckRequired());
      // The start runs in its own savepoint, so a refusal leaves the job's transaction whole.
      return await startCase.handler(ctx, {
        project_id: p.project_id,
        process_id: watch.process_id,
        intake_values: {
          party: { record_id: p.party_id },
          entity_type: latest.entity_type,
          fiscal_year_end: fiscalYearEnd,
          assistance_listings: listings.join(", "),
        },
      });
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      cause = error.message;
    }
  const names = await recordDisplayNames(ctx.tx, [{ record_id: p.party_id, number: 0 }], null);
  const said = yearNotStarted(names.text(p.party_id), end, cause);
  await tell(ctx, job, { project_id: p.project_id, key: `${p.party_id}:${fiscalYearEnd}`, said });
}

export const auditWatchParty = defineJobKind({
  name: PARTY_JOB,
  payload: z.object({ project_id: z.string(), party_id: z.string(), uei: z.string() }),
  /** One job per Project and subrecipient each day. */
  key: (p, scope) =>
    `${PARTY_JOB}:${p.project_id}:${p.party_id}:${nextSweepAt(scope.now).toISOString()}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  /**
   * One transaction starts the next Audit year where it is due, which reads no registry, so it runs
   * on every deployment; one reads the subrecipient's open Audit years, the FAC is asked with none
   * open, from the earliest fiscal year end among them, and one more writes as the System on
   * channel `fac`. Nothing is asked where the deployment reads no registry.
   */
  async perform(job, worker) {
    const p = job.payload;
    await worker.transaction((ctx) => startNextYear(ctx, job, p));
    const asked = await worker.transaction(async (ctx) => {
      const since = (await openYears(ctx, p)).map((y) => y.fiscal_year_end).sort()[0];
      const port = ctx.ports.auditFilings;
      return port && since ? { port, since } : null;
    });
    if (!asked) return;
    const filings = await asked.port.lookup({ uei: p.uei, since: asked.since });
    if (filings.length) await worker.transaction((ctx) => setReported(ctx, p, filings), "fac");
  },
  /** No case and no one person: those who manage the Project are told. */
  async failure(ctx, job) {
    const { project_id, party_id } = job.payload;
    const names = await recordDisplayNames(ctx.tx, [{ record_id: party_id, number: 0 }], null);
    return {
      title: jobFailure.name("Single audit watch"),
      what: `read the FAC for ${names.text(party_id) ?? "a subrecipient"}`,
      ownerActorIds: await holdersOf(ctx.tx, "project.manage", sql`= ${project_id}::uuid`),
      projectId: project_id,
    };
  },
});
