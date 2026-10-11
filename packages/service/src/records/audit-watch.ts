import { type AuditFiling, isUei } from "@ofrecord/ports";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { defineJobKind } from "../jobs/define.ts";
import { createNotice } from "../notifications/index.ts";
import { activeGrants } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { auditYearSlugs } from "../templates/single-audit-follow-up.ts";
import { recordDisplayNames } from "./display-name.ts";
import { updateRecord } from "./index.ts";
import { type AttributeDef, attributesOfObject } from "./values.ts";

/**
 * The single audit watch (docs/public-records-plan.md, The jobs): each day at 06:00 UTC a sweep per
 * Organization asks for one job per Project that watches single audits and per subrecipient an open
 * case there names, and each job reads the FAC for that subrecipient and sets the Facts it reports
 * on the subrecipient's open Audit years, as the System on channel `fac`, never over a person's
 * value. Setting the watch starts the chain; the chain goes on while any Project of the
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

/** The fixed slug the Object's Attributes lack or hold archived, checked when set and at each sweep. */
export const missingSlug = (attributes: readonly AttributeDef[]): string | undefined => {
  const held = new Set(attributes.filter((a) => !a.archived_at).map((a) => a.slug));
  return auditYearSlugs.find((slug) => !held.has(slug));
};

/** The active Members who manage the Projects `project` names, or the whole Organization. */
const managers = (tx: Tx, project: SQL) =>
  rows<{ actor_id: string }>(
    tx,
    sql`SELECT DISTINCT g.actor_id FROM ${activeGrants}
         WHERE 'project.manage' = ANY(g.permissions) AND g.member_status = 'active'
           AND (g.project_id IS NULL OR g.project_id ${project})`,
  );

interface PartyPayload {
  project_id: string;
  party_id: string;
  uei: string;
}

export const auditWatchSweep = defineJobKind({
  name: SWEEP_JOB,
  payload: z.object({}),
  key: (_, scope) => `${SWEEP_JOB}:${nextSweepAt(scope.now).toISOString()}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  /**
   * The subrecipients each Project that watches single audits, and is not archived, has an open case
   * of the watched Process about: a Party Record with an external id that the case's Record names
   * through `party`. A Project whose Object lacks a fixed slug, and an external id that is not a UEI,
   * are told to the Project's managers once and not read.
   */
  async handler(ctx, job) {
    const scope = scopeOf(ctx);
    const watches = await rows<{ project_id: string; object_id: string; name: string }>(
      ctx.tx,
      sql`SELECT w.project_id, pr.object_id, o.name FROM project_audit_watches w
            JOIN projects pj ON pj.id = w.project_id AND pj.archived_at IS NULL
            JOIN processes pr ON pr.id = w.process_id JOIN objects o ON o.id = pr.object_id`,
    );
    /** What each Project's managers are told, once by its key. */
    const told: { project_id: string; key: string; said: string }[] = [];
    for (const w of watches) {
      const slug = missingSlug(await attributesOfObject(ctx.tx, w.object_id));
      const said = `${w.name} needs an attribute with the slug ${slug}.`;
      if (slug) told.push({ project_id: w.project_id, key: slug, said });
    }
    const watched = await rows<PartyPayload & { value_id: string }>(
      ctx.tx,
      sql`SELECT DISTINCT w.project_id, pv.reference_record_id AS party_id, ext.value #>> '{}' AS uei, ext.id AS value_id
            FROM project_audit_watches w
            JOIN projects pj ON pj.id = w.project_id AND pj.archived_at IS NULL
            JOIN cases c ON c.project_id = w.project_id AND c.process_id = w.process_id AND c.final_state IS NULL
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
    for (const t of told)
      for (const { actor_id } of await managers(ctx.tx, sql`= ${t.project_id}::uuid`))
        await createNotice(ctx.tx, scope, {
          kind: "job_failed",
          key: `${SWEEP_JOB}:${t.project_id}:${t.key}:${actor_id}`,
          actorId: actor_id,
          projectId: t.project_id,
          caseId: null,
          assignmentId: null,
          detail: { job_id: job.id, job_kind: SWEEP_JOB, said: t.said },
        });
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
    const told = await managers(ctx.tx, sql`IN (SELECT project_id FROM project_audit_watches)`);
    return {
      title: "Single audit watch failed",
      what: "read the FAC for the projects that watch single audits",
      ownerActorIds: told.map((m) => m.actor_id),
      projectId: null,
    };
  },
});

/**
 * The subrecipient's open Audit years, each with its fiscal year end: the Records of the watched
 * Process's open cases that name it through `party`, the cases locked so one that ends meanwhile is
 * not written. None when the Project no longer watches; an archived Project holds no open case.
 */
const openYears = (ctx: OperationContext, p: PartyPayload) =>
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
         ORDER BY 1 FOR SHARE OF c`,
  );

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
  const named = String(held.get("assistance_listings")?.value ?? "").split(/[\s,;]+/);
  const listings = named.filter((l) => /^\d{2}\.\d{3}$/.test(l));
  const expended = filing.federalExpenditures;
  const met = listings.some((l) => filing.listingsWithFindings.includes(l));
  const facts = {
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
 * The Record is locked before each Fact's latest value is read: a cleared one is null, and not ours.
 */
async function setReported(ctx: OperationContext, p: PartyPayload, filings: AuditFiling[]) {
  for (const year of await openYears(ctx, p)) {
    await ctx.tx.execute(sql`SELECT id FROM records WHERE id = ${year.id} FOR UPDATE`);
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

export const auditWatchParty = defineJobKind({
  name: PARTY_JOB,
  payload: z.object({ project_id: z.string(), party_id: z.string(), uei: z.string() }),
  /** One job per Project and subrecipient each day. */
  key: (p, scope) =>
    `${PARTY_JOB}:${p.project_id}:${p.party_id}:${nextSweepAt(scope.now).toISOString()}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  /**
   * One transaction reads the subrecipient's open Audit years, the FAC is asked with none open, from
   * the earliest fiscal year end among them, and one more writes as the System on channel `fac`.
   * Nothing is asked where the deployment reads no registry.
   */
  async perform(job, worker) {
    const p = job.payload;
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
    const told = await managers(ctx.tx, sql`= ${project_id}::uuid`);
    const names = await recordDisplayNames(ctx.tx, [{ record_id: party_id, number: 0 }], null);
    return {
      title: "Single audit watch failed",
      what: `read the FAC for ${names.text(party_id) ?? "a subrecipient"}`,
      ownerActorIds: told.map((m) => m.actor_id),
      projectId: project_id,
    };
  },
});
