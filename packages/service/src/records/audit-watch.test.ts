import {
  automaticStart,
  canonical,
  jobFailure,
  refusals,
  slugLacked,
  yearNotStarted,
} from "@ofrecord/engine";
import { type AuditFiling, isUei, PortError } from "@ofrecord/ports";
import type { CaseDetail, HistoryEntryPublic, ProcessDefinition } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { readCaseHeading } from "../cases/summary.ts";
import { rows } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import {
  asOwner,
  createHarness,
  fails,
  type Harness,
  hasDatabase,
  untilWaiting,
} from "../testing/harness.ts";
import { auditWatchParty, auditYearToStart, listingsIn } from "./audit-watch.ts";

/**
 * The single audit watch (docs/public-records-plan.md, P2 and P3; acceptance rows R2 to R7): the
 * setting, the daily sweep, the Facts the System sets from the FAC on channel `fac`, and the
 * subrecipient's next Audit year the System starts when its fiscal year ends.
 */
type Values = Record<string, unknown>;
const choice = (option_id: string) => ({ option_id });

/** A filing as the FAC reports it, accepted on 15 May 2026 with findings on 93.568. */
const filing = (fiscalYearEnd: string, more: Partial<AuditFiling> = {}): AuditFiling => ({
  reportId: `${fiscalYearEnd}-DEMO-0000417`,
  fiscalYearEnd,
  acceptedOn: "2026-05-15",
  entityType: "non-profit",
  federalExpenditures: 2900000,
  listingsWithFindings: ["93.568"],
  ...more,
});

describe("the year the watch starts", () => {
  it("is the latest year after the one on record that ended a day or more ago, and none before", () => {
    const ended = new Date("2025-06-30T00:00:00Z");
    expect(auditYearToStart(ended, new Date("2026-06-30T12:00:00Z"))).toBeNull();
    expect(auditYearToStart(ended, new Date("2026-07-01T00:00:00Z"))).toEqual({
      end: new Date("2026-06-30T00:00:00Z"),
      begins: "2025-07-01",
      fiscalYearEnd: "2026-06-30",
    });
    expect(auditYearToStart(ended, new Date("2027-07-01T00:00:00Z"))).toMatchObject({
      begins: "2026-07-01",
      fiscalYearEnd: "2027-06-30",
    });
  });

  it.each([
    // A latest year three years old starts the most recent ended year only.
    ["2024-06-30", "2027-07-01T06:01:00Z", "2026-07-01", "2027-06-30"],
    // A year ending on 29 February ends on the last day of February after it.
    ["2024-02-29", "2025-02-28T12:00:00Z", null, null],
    ["2024-02-29", "2025-03-01T00:00:00Z", "2024-03-01", "2025-02-28"],
    ["2024-02-29", "2028-03-01T00:00:00Z", "2027-03-01", "2028-02-29"],
    ["2027-02-28", "2028-03-01T00:00:00Z", "2027-03-01", "2028-02-29"],
  ])("after a year ending %s, at %s, begins %s and ends %s", (ended, now, begins, end) => {
    const year = auditYearToStart(new Date(`${ended}T00:00:00Z`), new Date(now));
    expect(year && { begins: year.begins, fiscalYearEnd: year.fiscalYearEnd }).toEqual(
      begins === null ? null : { begins, fiscalYearEnd: end },
    );
  });
});

describe("the listings a text names", () => {
  it.each([
    ["LIHEAP, 93.568", ["93.568"]],
    ["10.555, 93.568", ["10.555", "93.568"]],
    ["Community Services Block Grant, 93.569; 93.568", ["93.569", "93.568"]],
    ["93.568 10.558\n21.027", ["93.568", "10.558", "21.027"]],
    // Each item is read whole: 193.5681 is not 93.568, nor is 93.5680 or 93.56.
    ["193.5681", []],
    ["93.5680, 93.56", []],
    ["", []],
    [null, []],
  ])("%j names %j", (text, listings) => {
    expect(listingsIn(text)).toEqual(listings);
  });
});

describe.skipIf(!hasDatabase())("the single audit watch", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  /** What the FAC answers, by UEI: its filings, or a failure. */
  const answers: Record<string, AuditFiling[] | Error> = {};

  const party = async (name: string, externalId: string) =>
    (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { name, external_id: externalId },
      })
    ).id;
  const start = async (partyId: string, values: Values) =>
    (
      await h.run<{ case: { id: string; record_id: string } }>("start-case", "requester", {
        project_id: projectId,
        process_id: processId,
        intake_values: {
          party: { record_id: partyId },
          entity_type: choice("nonprofit"),
          ...values,
        },
      })
    ).case;
  const watch = (
    audit_watch: { process_id: string; starts_cases: boolean } | null,
    at = projectId,
  ) =>
    h.run<{ audit_watch: unknown }>("update-project-audit-watch", "admin", {
      project_id: at,
      audit_watch,
    });
  /** The pending sweep's time, the Organization's minute after 06:00 UTC, with every job due run. */
  const nextSweep = async () => {
    const [due] = await h.sql("admin", (tx) =>
      rows<{ run_at: Date }>(
        tx,
        sql`SELECT run_at FROM jobs WHERE kind = 'audit-watch-sweep' AND completed_at IS NULL ORDER BY run_at`,
      ),
    );
    if (due) h.clock.set(new Date(due.run_at));
    await h.drain();
  };
  const values = (recordId: string) =>
    h.sql("admin", (tx) =>
      rows<{ slug: string; value: unknown; channel: string; created_by_actor_id: string }>(
        tx,
        sql`SELECT a.slug, v.value, v.channel, v.created_by_actor_id FROM attribute_values v
              JOIN attributes a ON a.id = v.attribute_id
             WHERE v.record_id = ${recordId} AND v.active_until IS NULL ORDER BY a.slug`,
      ),
    );
  const heldValue = async (recordId: string, slug: string) =>
    (await values(recordId)).find((v) => v.slug === slug);
  const count = async (query: SQL) =>
    (await h.sql("admin", (tx) => rows<{ n: number }>(tx, query)))[0]?.n;
  const sentences = async (caseId: string) =>
    (
      await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
        project_id: projectId,
        case_id: caseId,
      })
    ).items.map((e) => e.sentence);
  const pendingSweeps = () =>
    count(
      sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'audit-watch-sweep' AND completed_at IS NULL`,
    );

  beforeAll(async () => {
    h = await createHarness();
    projectId = h.organization.projectId;
    processId = (await h.enable("single-audit-follow-up")).process.id;
    await h.grantRole("reviewer", "Grants manager");
    await h.grantRole("approver", "Finance director");
    h.deps.ports.auditFilings = {
      async lookup({ uei, since }) {
        if (!isUei(uei)) throw new PortError("invalid_input", "That is not a UEI.");
        const answer = answers[uei] ?? [];
        if (answer instanceof Error) throw answer;
        return answer.filter((f) => f.fiscalYearEnd >= since);
      },
    };
  });
  afterAll(async () => {
    await h?.close();
  });

  it("a registry the deployment lacks is refused at update, and so is a process without the fixed slugs", async () => {
    const port = h.deps.ports.auditFilings;
    delete h.deps.ports.auditFilings;
    try {
      await fails(
        watch({ process_id: processId, starts_cases: false }),
        "registry-unavailable",
        "This deployment does not read the FAC.",
      );
    } finally {
      if (port) h.deps.ports.auditFilings = port;
    }
    const purchase = await h.installPurchaseRequest();
    await fails(
      watch({ process_id: purchase.processId, starts_cases: false }),
      "attribute-missing",
      slugLacked("Purchase request", "party"),
    );
    expect(
      (await h.run<{ audit_watch: unknown }>("get-project", "admin", { project_id: projectId }))
        .audit_watch,
    ).toBeNull();
  });

  it("saving the setting starts the chain, and get-project returns the watch", async () => {
    expect(await pendingSweeps()).toBe(0);
    const saved = await watch({ process_id: processId, starts_cases: false });
    expect(saved.audit_watch).toEqual({ process_id: processId, starts_cases: false });
    expect(
      (await h.run<{ audit_watch: unknown }>("get-project", "reviewer", { project_id: projectId }))
        .audit_watch,
    ).toEqual({ process_id: processId, starts_cases: false });
    // Saving again adds no sweep and no audit entry.
    await watch({ process_id: processId, starts_cases: false });
    expect(await pendingSweeps()).toBe(1);
    expect(await h.auditDetails("settings.changed", projectId)).toEqual([
      {
        setting: "audit_watch",
        from: null,
        to: { process_id: processId, starts_cases: false, process_name: expect.any(String) },
      },
    ]);
  });

  it("counts what the watch fills as filled on the process it watches (authoring review S4)", async () => {
    const { process, current_version: current } = await h.run<{
      process: { object_id: string };
      current_version: { definition: ProcessDefinition };
    }>("get-process", "admin", { project_id: projectId, process_id: processId });
    const definition = {
      ...current.definition,
      requirements: current.definition.requirements.map((r, i) =>
        i === 1 ? { ...r, appliesWhen: { all: [{ attribute: "fac_findings", is: ["yes"] }] } } : r,
      ),
    };
    const checked = await h.run<{ findings: { code: string }[]; starts_with: string[] | null }>(
      "check-process",
      "admin",
      { project_id: projectId, object_id: process.object_id, process_id: processId, definition },
    );
    expect(checked.starts_with).toEqual(expect.arrayContaining(["fac_findings", "audit_accepted"]));
    expect(checked.findings.filter((f) => f.code === "never-applies")).toEqual([]);
  });

  it("a FAC acceptance sets Audit accepted as the System on channel fac, and the deadline move is recorded", async () => {
    const id = await party("Ferncliff Housing Alliance", "DEMO0000FH01");
    answers.DEMO0000FH01 = [filing("2025-12-31")];
    const c = await start(id, { fiscal_year_end: "2025-12-31", assistance_listings: "93.568" });
    const { versionIds } = await h.seedDocument({
      name: "Reporting package",
      typeSlug: "single-audit-reporting-package",
      projectId,
    });
    await h.run("add-evidence", "reviewer", {
      project_id: projectId,
      case_id: c.id,
      kind: "document",
      document_version_id: versionIds[0],
      requirement_id: "audit-obtained",
    });
    await h.decide("reviewer", c.id, "audit-obtained", "Accept");
    await h.run("update-record", "reviewer", {
      record_id: c.record_id,
      values: { findings_on_subaward: choice("yes") },
    });
    await h.drain();
    await h.decide("reviewer", c.id, "audit-review", "Accept");
    await nextSweep();
    const system = h.organization.systemActorId;
    expect(await values(c.record_id)).toEqual(
      expect.arrayContaining([
        {
          slug: "audit_accepted",
          value: "2026-05-15",
          channel: "fac",
          created_by_actor_id: system,
        },
        {
          slug: "fac_report_id",
          value: "2025-12-31-DEMO-0000417",
          channel: "fac",
          created_by_actor_id: system,
        },
        {
          slug: "federal_expenditures",
          value: { amount: "2900000.00", currency: "USD" },
          channel: "fac",
          created_by_actor_id: system,
        },
        { slug: "fac_findings", value: choice("yes"), channel: "fac", created_by_actor_id: system },
      ]),
    );
    // The Attribute history keeps the value with who set it and the channel (R2).
    const history = await h.run<{
      items: { attribute: string; text: string; channel: string; created_by_actor_id: string }[];
    }>("get-record-history", "reviewer", { record_id: c.record_id });
    expect(
      history.items
        .filter((v) => v.attribute === "audit_accepted")
        .map((v) => [v.text, v.created_by_actor_id, v.channel]),
    ).toEqual([["15 May 2026", system, "fac"]]);
    expect((await sentences(c.id)).at(-1)).toBe(
      "The steps were rechecked after FAC report id, Audit accepted, Federal expenditures, and FAC findings changed. Audit review is now due on 15 August 2026. Management decision is now due on 15 November 2026.",
    );
    // The FAC corrects the day; a value the FAC set follows it, and the move is on the timeline.
    answers.DEMO0000FH01 = [filing("2025-12-31", { acceptedOn: "2026-05-20" })];
    await nextSweep();
    expect((await heldValue(c.record_id, "audit_accepted"))?.value).toBe("2026-05-20");
    expect((await sentences(c.id)).at(-1)).toBe(
      "The steps were rechecked after Audit accepted changed. Audit review is now due on 20 August 2026, not 15 August 2026. Management decision is now due on 20 November 2026, not 15 November 2026.",
    );
  });

  it("locks the record before the case, so a writer holding the record and then its case never deadlocks with it", async () => {
    await watch({ process_id: processId, starts_cases: false });
    const id = await party("Larkspur Youth Services", "DEMO0000LY01");
    answers.DEMO0000LY01 = [filing("2026-06-30")];
    const c = await start(id, { fiscal_year_end: "2026-06-30", assistance_listings: "93.568" });
    await h.drain();
    // A writer in the one order: the record, as update-record locks it, then its case, as a command
    // locks it. The watch waits on the record before it holds the case.
    const locked = Promise.withResolvers<void>();
    const watchWaits = Promise.withResolvers<void>();
    const writer = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT id FROM records WHERE id = ${c.record_id} FOR UPDATE`);
      locked.resolve();
      await watchWaits.promise;
      await tx.execute(sql`SELECT id FROM cases WHERE id = ${c.id} FOR NO KEY UPDATE`);
    });
    await locked.promise;
    const sweep = nextSweep();
    await untilWaiting(
      h,
      sql`wait_event_type = 'Lock' AND query ILIKE '%FROM records WHERE id%FOR UPDATE%'`,
    );
    watchWaits.resolve();
    await Promise.all([writer, sweep]);
    expect((await heldValue(c.record_id, "fac_report_id"))?.channel).toBe("fac");
  });

  it("a person's Audit accepted is never replaced", async () => {
    const id = await party("Marrow Hill Senior Services", "DEMO0000MH01");
    answers.DEMO0000MH01 = [filing("2026-06-30", { acceptedOn: "2026-09-01" })];
    const c = await start(id, { fiscal_year_end: "2026-06-30", assistance_listings: "93.568" });
    await h.run("update-record", "reviewer", {
      record_id: c.record_id,
      values: { audit_accepted: "2026-08-28" },
    });
    await nextSweep();
    expect(await heldValue(c.record_id, "audit_accepted")).toEqual({
      slug: "audit_accepted",
      value: "2026-08-28",
      channel: "api",
      created_by_actor_id: h.people.reviewer.id,
    });
    expect((await heldValue(c.record_id, "fac_report_id"))?.channel).toBe("fac");
  });

  it("a person's clear is not refilled", async () => {
    const id = await party("Hollis Bay Legal Aid", "DEMO0000HB01");
    answers.DEMO0000HB01 = [filing("2026-06-30")];
    const c = await start(id, { fiscal_year_end: "2026-06-30", assistance_listings: "93.568" });
    await nextSweep();
    expect((await heldValue(c.record_id, "fac_report_id"))?.channel).toBe("fac");
    await h.run("update-record", "reviewer", {
      record_id: c.record_id,
      values: { fac_report_id: null },
    });
    await nextSweep();
    expect(await heldValue(c.record_id, "fac_report_id")).toBeUndefined();
    expect((await heldValue(c.record_id, "audit_accepted"))?.channel).toBe("fac");
  });

  it("a second run with nothing changed writes nothing, and the audit package as of after it equals one as of before", async () => {
    const id = await party("Brindle Creek Food Pantry", "DEMO0000BC01");
    answers.DEMO0000BC01 = [filing("2026-06-30", { federalExpenditures: 410000 })];
    const c = await start(id, { fiscal_year_end: "2026-06-30", assistance_listings: "93.568" });
    await nextSweep();
    expect((await heldValue(c.record_id, "federal_expenditures"))?.channel).toBe("fac");
    const counts = async () => [
      await count(
        sql`SELECT count(*)::int AS n FROM attribute_values WHERE record_id = ${c.record_id}`,
      ),
      await count(sql`SELECT count(*)::int AS n FROM case_history WHERE case_id = ${c.id}`),
      await count(
        sql`SELECT count(*)::int AS n FROM events WHERE case_id = ${c.id} OR subject_id = ${c.record_id}`,
      ),
      await count(sql`SELECT count(*)::int AS n FROM attribute_values WHERE channel = 'fac'`),
    ];
    const before = await counts();
    const bundle = (asOf: Date) =>
      h.sql("admin", (tx) => buildBundle(tx, { caseId: c.id, projectId, asOf }));
    const { as_of: _, ...asOfBefore } = await bundle(h.clock.now());
    await nextSweep();
    expect(await counts()).toEqual(before);
    const { as_of: __, ...asOfAfter } = await bundle(h.clock.now());
    expect(canonical(asOfAfter)).toBe(canonical(asOfBefore));
  });

  it("fac_findings is yes only for findings on the record's listings", async () => {
    const id = await party("Quillon County Youth Works", "DEMO0000QY01");
    answers.DEMO0000QY01 = [filing("2026-06-30"), filing("2025-06-30"), filing("2024-06-30")];
    const ours = await start(id, {
      fiscal_year_end: "2026-06-30",
      assistance_listings: "10.555, 93.568",
    });
    const other = await start(id, { fiscal_year_end: "2025-06-30", assistance_listings: "10.555" });
    // A listing is read whole: 193.5681 is not 93.568, so the record names none.
    const none = await start(id, {
      fiscal_year_end: "2024-06-30",
      assistance_listings: "193.5681",
    });
    await nextSweep();
    expect((await heldValue(ours.record_id, "fac_findings"))?.value).toEqual(choice("yes"));
    expect((await heldValue(other.record_id, "fac_findings"))?.value).toEqual(choice("no"));
    expect(await heldValue(none.record_id, "fac_findings")).toBeUndefined();
  });

  it("findings on our subaward and repeat finding are never written by the System", async () => {
    const written = await h.sql("admin", (tx) =>
      rows<{ slug: string }>(
        tx,
        sql`SELECT DISTINCT a.slug FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
             WHERE v.channel = 'fac' ORDER BY a.slug`,
      ),
    );
    expect(written.map((w) => w.slug)).toEqual([
      "audit_accepted",
      "fac_findings",
      "fac_report_id",
      "federal_expenditures",
    ]);
  });

  it("a closed case's record is not touched", async () => {
    const id = await party("Alder Street Shelter", "DEMO0000AS01");
    answers.DEMO0000AS01 = [filing("2026-06-30")];
    const c = await start(id, { fiscal_year_end: "2026-06-30", assistance_listings: "93.568" });
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: c.id,
      reason: "Started twice.",
    });
    await nextSweep();
    expect((await values(c.record_id)).filter((v) => v.channel === "fac")).toEqual([]);
  });

  it("an archived project is skipped, and a process whose intake form has a require check cannot start cases", async () => {
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Archived" });
    const enabled = await h.enable("single-audit-follow-up", other.id);
    await h.enable("subaward-monitoring", other.id);
    const process = await h.run<{
      current_version: { id: string; definition: ProcessDefinition };
    }>("get-process", "admin", { project_id: other.id, process_id: enabled.process.id });
    const { definition } = process.current_version;
    await h.run("save-process-version", "admin", {
      project_id: other.id,
      process_id: enabled.process.id,
      base_version_id: process.current_version.id,
      definition: {
        ...definition,
        forms: [
          {
            form: definition.intake,
            checks: [
              {
                id: "year-named",
                name: "Year named",
                question: "Does the answer name a fiscal year?",
                answer: { type: "yes_no" },
                reads: [{ field: "fiscal_year_end" }],
                setting: "require",
              },
            ],
          },
        ],
      },
    });
    await fails(
      watch({ process_id: enabled.process.id, starts_cases: true }, other.id),
      "intake-check-required",
    );
    await watch({ process_id: enabled.process.id, starts_cases: false }, other.id);
    const id = await party("Cedar Ridge Clinic", "DEMO0000CR01");
    answers.DEMO0000CR01 = [filing("2026-06-30")];
    const { case: c } = await h.run<{ case: { id: string; record_id: string } }>(
      "start-case",
      "admin",
      {
        project_id: other.id,
        process_id: enabled.process.id,
        intake_values: {
          party: { record_id: id },
          entity_type: choice("nonprofit"),
          fiscal_year_end: "2026-06-30",
          assistance_listings: "93.568",
        },
      },
    );
    // No operation archives a project with an open case; the owner stages it.
    await asOwner(
      h,
      ["projects"],
      sql`UPDATE projects SET archived_at = now() WHERE id = ${other.id}`,
    );
    await nextSweep();
    expect((await values(c.record_id)).filter((v) => v.channel === "fac")).toEqual([]);
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'audit-watch-party' AND payload->>'project_id' = ${other.id}`,
      ),
    ).toBe(0);
  });

  it("a party job that runs out of attempts raises to project managers that the FAC could not be read", async () => {
    const failing = await party("Juniper Tenants Union", "DEMO0000JT01");
    answers.DEMO0000JT01 = new PortError("provider_error", "The FAC answered 500.");
    await start(failing, { fiscal_year_end: "2026-06-30", assistance_listings: "93.568" });
    const told = () =>
      h.sql("admin", (tx) =>
        rows<{ party_id: string; actor_id: string; project_id: string }>(
          tx,
          sql`SELECT j.payload->>'party_id' AS party_id, n.actor_id, n.project_id FROM notifications n
               JOIN jobs j ON n.key = 'job_failed:' || j.id || ':' || n.actor_id
              WHERE j.kind = 'audit-watch-party'`,
        ),
      );
    await nextSweep();
    for (let i = 0; i < 12 && (await told()).length < 1; i++) {
      h.clock.advance(15 * 60 * 1000);
      await h.drain();
    }
    expect(await told()).toEqual([
      { party_id: failing, actor_id: h.people.admin.id, project_id: projectId },
    ]);
    expect((await h.mailTo("admin")).map((m) => m.text.split("\n")[0])).toContain(
      jobFailure.sentence("read the FAC for Juniper Tenants Union", 3),
    );
    delete answers.DEMO0000JT01;
  });

  /** The sentences the sweep told the Project's managers, each once, without reading the FAC. */
  const sweepTold = () =>
    h.sql("admin", (tx) =>
      rows<{ said: string; actor_id: string }>(
        tx,
        sql`SELECT detail->>'said' AS said, actor_id FROM notifications
             WHERE key LIKE 'audit-watch-sweep:%' ORDER BY created_at, said`,
      ),
    );

  it("an external id that is not a UEI is told once, and never read", async () => {
    const malformed = await party("Larch Valley Pantry", "not a UEI");
    await start(malformed, { fiscal_year_end: "2026-06-30", assistance_listings: "93.568" });
    await nextSweep();
    await nextSweep();
    const said = "The external id of Larch Valley Pantry is not a UEI.";
    expect(await sweepTold()).toEqual([{ said, actor_id: h.people.admin.id }]);
    expect((await h.mailTo("admin")).map((m) => m.text.split("\n")[0])).toContain(said);
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'audit-watch-party' AND payload->>'party_id' = ${malformed}`,
      ),
    ).toBe(0);
  });

  it("a fixed slug the object lost is told once per project, whatever its subrecipients, and nothing is read", async () => {
    const before = (await sweepTold()).length;
    const archive = (at: SQL) =>
      asOwner(
        h,
        ["attributes", "processes", "objects"],
        sql`UPDATE attributes SET archived_at = ${at} WHERE slug = 'fac_report_id'
              AND object_id = (SELECT object_id FROM processes WHERE id = ${processId})`,
      );
    await archive(sql`now()`);
    const partyJobs = () =>
      count(sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'audit-watch-party'`);
    const jobs = await partyJobs();
    try {
      await nextSweep();
      await nextSweep();
    } finally {
      await archive(sql`NULL`);
    }
    expect((await sweepTold()).slice(before)).toEqual([
      {
        said: slugLacked("Audit year", "fac_report_id"),
        actor_id: h.people.admin.id,
      },
    ]);
    expect(await partyJobs()).toBe(jobs);
  });

  it("deleting the last watch ends the chain", async () => {
    const other = await h.run<{ items: { id: string }[] }>("list-projects", "admin", {
      include_archived: true,
    });
    for (const p of other.items) await watch(null, p.id);
    expect(
      (await h.run<{ audit_watch: unknown }>("get-project", "admin", { project_id: projectId }))
        .audit_watch,
    ).toBeNull();
    expect(await pendingSweeps()).toBe(1);
    await nextSweep();
    expect(await pendingSweeps()).toBe(0);
  });
  describe("the yearly start", () => {
    let yearsAt: string;
    let yearProcess: string;
    let subawardObject: string;
    const hand = async (partyId: string, fiscal_year_end: string, entity = "nonprofit") =>
      (
        await h.run<{ case: { id: string; record_id: string } }>("start-case", "admin", {
          project_id: yearsAt,
          process_id: yearProcess,
          intake_values: {
            party: { record_id: partyId },
            entity_type: choice(entity),
            fiscal_year_end,
            assistance_listings: "93.568",
          },
        })
      ).case;
    /** A Subaward of the subrecipient over its period of performance, naming its listings. */
    const subaward = (partyId: string, from: string, to: string, listings: string) =>
      h.run("create-record", "admin", {
        object_id: subawardObject,
        values: {
          party: { record_id: partyId },
          federal_award_date: from,
          period_of_performance_start: from,
          period_of_performance_end: to,
          budget_period_start: from,
          budget_period_end: to,
          amount_obligated: { amount: "100000.00", currency: "USD" },
          total_obligated: { amount: "100000.00", currency: "USD" },
          total_committed: { amount: "100000.00", currency: "USD" },
          assistance_listings: listings,
          latest_audit: choice("clean"),
          repeat_finding: choice("no"),
          fraud_indicators: choice("no"),
          open_corrective_action: choice("no"),
          prior_experience: choice("same"),
          new_personnel_or_systems: choice("no"),
          federal_monitoring: choice("none known"),
        },
      });
    /** A subrecipient with an Audit year a person started, the 30 June 2026 one by default. */
    const subrecipient = async (name: string, uei: string, years = ["2026-06-30"]) => {
      const id = await party(name, uei);
      for (const fy of years) await hand(id, fy);
      return id;
    };
    const yearsOf = async (partyId: string) =>
      (
        await h.run<{ items: { id: string; number: number }[] }>("list-cases", "admin", {
          project_id: yearsAt,
          party_record_id: partyId,
        })
      ).items;
    const startsWatch = (starts_cases: boolean) =>
      watch({ process_id: yearProcess, starts_cases }, yearsAt);
    /** The advisory locks this database's sessions wait on. */
    const waiting = async () =>
      (await count(
        sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      )) ?? 0;
    /**
     * Runs `jobs` party jobs of the subrecipient, days apart and all due now, as when a sweep runs
     * late, while this test holds its year ending 30 June 2027: each reads the years first, and
     * once all wait on the year, `meanwhile` runs and the year is let go.
     */
    const whileHeld = async (
      id: string,
      uei: string,
      jobs: number,
      meanwhile: () => Promise<unknown> = async () => {},
    ) => {
      const payload = { project_id: yearsAt, party_id: id, uei };
      await h.sql("admin", async (tx) => {
        const runAt = h.clock.now();
        for (let day = 0; day < jobs; day++) {
          const now = new Date(runAt.getTime() + day * 86_400_000);
          const scope = {
            organizationId: h.organization.organizationId,
            actorId: h.people.admin.id,
            now,
          };
          await auditWatchParty.enqueue(tx, scope, payload, { runAt });
        }
      });
      const held = await h.sql("admin", async (tx) => {
        await lockTx(tx, "audit-year", `${yearsAt}:${id}:2027-06-30`);
        const run = h.worker.runOnce();
        for (let i = 0; i < 200 && (await waiting()) < jobs; i++)
          await new Promise((resolve) => setTimeout(resolve, 25));
        const waited = await waiting();
        await meanwhile();
        return { run, waited };
      });
      expect(held.waited).toBe(jobs);
      await held.run;
    };

    beforeAll(async () => {
      // A year ending 30 June 2026 is followed by one ending 30 June 2027, which has passed by the
      // first sweep after this, at the Organization's minute after 06:00 UTC on 1 July 2027.
      h.clock.set(new Date("2027-06-30T12:00:00Z"));
      yearsAt = (await h.run<{ id: string }>("create-project", "admin", { name: "Yearly starts" }))
        .id;
      yearProcess = (await h.enable("single-audit-follow-up", yearsAt)).process.id;
      await h.grantRole("reviewer", "Grants manager", yearsAt);
      await fails(startsWatch(true), "attribute-missing", slugLacked("Subaward", "party"));
      await h.enable("subaward-monitoring", yearsAt);
      const objects = await h.run<{ items: { id: string; slug: string }[] }>(
        "list-objects",
        "admin",
        { project_id: yearsAt },
      );
      subawardObject = objects.items.find((o) => o.slug === "subaward")?.id as string;
      await startsWatch(true);
    });

    it("a fiscal year that ended starts one case, with its clock and no filing, and the next run starts none", async () => {
      const id = await party("Wren Hollow Clinic", "DEMO0000WH01");
      await hand(id, "2026-06-30", "government");
      await subaward(id, "2026-01-01", "2026-12-31", "Low-Income Home Energy Assistance, 93.568");
      await subaward(
        id,
        "2027-03-01",
        "2028-02-29",
        "Community Services Block Grant, 93.569; 93.568",
      );
      await subaward(id, "2025-07-01", "2026-06-30", "Child and Adult Care Food Program, 10.558");
      await nextSweep();
      const [started, ...rest] = (await yearsOf(id)).sort((x, y) => y.number - x.number);
      expect(rest).toHaveLength(1);
      const c = await h.run<CaseDetail>("get-case", "admin", {
        project_id: yearsAt,
        case_id: started?.id,
      });
      const system = h.organization.systemActorId;
      expect(
        (await values(c.case.record_id)).map((v) => [
          v.slug,
          v.value,
          v.channel,
          v.created_by_actor_id,
        ]),
      ).toEqual([
        ["assistance_listings", "93.568, 93.569", "system", system],
        ["entity_type", choice("government"), "system", system],
        ["fiscal_year_end", "2027-06-30", "system", system],
        ["party", expect.anything(), "system", system],
      ]);
      const history = await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
        project_id: yearsAt,
        case_id: c.case.id,
      });
      // The System started it; the sentence that says so is the engine's, pinned by its own test.
      expect(history.items[0]).toMatchObject({
        command: "start_case",
        actor_id: h.organization.systemActorId,
      });
      const heading = await h.sql("admin", (tx) => readCaseHeading(tx, c.case.id));
      expect(heading.started).toBe(automaticStart(new Date("2027-07-01T12:00:00Z")));
      // No filing and no Federal expenditures: a single audit is expected and its clock runs (R5).
      expect(c.evaluation.requirements.find((r) => r.id === "audit-obtained")).toMatchObject({
        status: "open",
        dueOn: "2028-03-31",
      });
      await nextSweep();
      expect(await yearsOf(id)).toHaveLength(2);
    });

    it("a year a person started by hand while the job waited is not started again", async () => {
      const id = await subrecipient("Ostrey Mutual Aid", "DEMO0000OM01");
      await subaward(id, "2026-01-01", "2027-12-31", "93.568");
      await whileHeld(id, "DEMO0000OM01", 1, () => hand(id, "2027-06-30"));
      expect(await yearsOf(id)).toHaveLength(2);
    });

    it("starts_cases off starts nothing", async () => {
      const id = await subrecipient("Pellam Ridge Housing", "DEMO0000PR01");
      await subaward(id, "2026-01-01", "2027-12-31", "93.568");
      await startsWatch(false);
      try {
        await nextSweep();
      } finally {
        await startsWatch(true);
      }
      expect(await yearsOf(id)).toHaveLength(1);
    });

    it("an older year with no record starts nothing", async () => {
      const id = await subrecipient("Tamsin Fields Pantry", "DEMO0000TF01", [
        "2025-06-30",
        "2027-06-30",
      ]);
      await subaward(id, "2025-01-01", "2027-12-31", "93.568");
      await nextSweep();
      expect(await yearsOf(id)).toHaveLength(2);
    });

    it("a party with no overlapping subaward starts nothing and is raised once", async () => {
      const id = await subrecipient("Ferncliff Housing Alliance", "DEMO0000FH02");
      await subaward(id, "2027-07-01", "2028-06-30", "93.568");
      await nextSweep();
      await nextSweep();
      expect(await yearsOf(id)).toHaveLength(1);
      const said = yearNotStarted("Ferncliff Housing Alliance", new Date("2027-06-30T00:00:00Z"));
      const told = await h.sql("admin", (tx) =>
        rows<{ actor_id: string }>(
          tx,
          sql`SELECT actor_id FROM notifications WHERE detail->>'said' = ${said}`,
        ),
      );
      expect(told).toEqual([{ actor_id: h.people.admin.id }]);
      expect((await h.mailTo("admin")).map((m) => m.text.split("\n")[0])).toContain(said);
    });

    it("the start works on none", async () => {
      const id = await subrecipient("Vossen Creek Shelter", "DEMO0000VC01");
      await subaward(id, "2026-01-01", "2027-12-31", "93.568");
      const port = h.deps.ports.auditFilings;
      delete h.deps.ports.auditFilings;
      try {
        await nextSweep();
      } finally {
        if (port) h.deps.ports.auditFilings = port;
      }
      expect(await yearsOf(id)).toHaveLength(2);
    });

    it("a year is started once when two sweeps overlap", async () => {
      const id = await subrecipient("Yarrow Bend Youth Center", "DEMO0000YB01");
      await subaward(id, "2026-01-01", "2027-12-31", "93.568");
      await whileHeld(id, "DEMO0000YB01", 2);
      expect(await yearsOf(id)).toHaveLength(2);
    });

    it("a start refused for a require check added after the watch is told once, and the FAC still read", async () => {
      const id = await subrecipient("Ferncliff Housing Alliance", "DEMO0000FH03");
      await subaward(id, "2026-01-01", "2027-12-31", "93.568");
      answers.DEMO0000FH03 = [filing("2026-06-30")];
      const process = await h.run<{
        current_version: { id: string; definition: ProcessDefinition };
      }>("get-process", "admin", { project_id: yearsAt, process_id: yearProcess });
      const { definition } = process.current_version;
      const check = {
        id: "year-named",
        name: "Year named",
        question: "Does the answer name a fiscal year?",
        answer: { type: "yes_no" },
        reads: [{ field: "fiscal_year_end" }],
        setting: "require",
      };
      await h.run("save-process-version", "admin", {
        project_id: yearsAt,
        process_id: yearProcess,
        base_version_id: process.current_version.id,
        definition: { ...definition, forms: [{ form: definition.intake, checks: [check] }] },
      });
      await nextSweep();
      await nextSweep();
      const [year, ...more] = await yearsOf(id);
      expect(more).toEqual([]);
      const c = await h.run<CaseDetail>("get-case", "admin", {
        project_id: yearsAt,
        case_id: year?.id,
      });
      expect(await heldValue(c.case.record_id, "fac_report_id")).toMatchObject({
        value: "2026-06-30-DEMO-0000417",
        channel: "fac",
      });
      const said = yearNotStarted(
        "Ferncliff Housing Alliance",
        new Date("2027-06-30T00:00:00Z"),
        refusals.intakeCheckRequired().message,
      );
      expect(
        await count(
          sql`SELECT count(*)::int AS n FROM notifications WHERE detail->>'said' = ${said}`,
        ),
      ).toBe(1);
    });
  });
});
