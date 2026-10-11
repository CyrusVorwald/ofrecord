import { canonical } from "@ofrecord/engine";
import { type AuditFiling, isUei, PortError } from "@ofrecord/ports";
import type { HistoryEntryPublic, ProcessDefinition } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { rows } from "../session/index.ts";
import { asOwner, createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * The single audit watch (docs/public-records-plan.md, P2; acceptance rows R2, R3, R4, R7): the
 * setting, the daily sweep, and the Facts the System sets from the FAC on channel `fac`.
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
    processId = (
      await h.run<{ process: { id: string } }>("enable-template", "admin", {
        project_id: projectId,
        template: "single-audit-follow-up",
      })
    ).process.id;
    await h.grantRole("reviewer", "Grants manager");
    await h.grantRole("approver", "Finance director");
    await h.grantRole("requester", "Subrecipient liaison");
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
    await h.close();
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
      "Purchase request needs an attribute with the slug party.",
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
      { setting: "audit_watch", from: null, to: { process_id: processId, starts_cases: false } },
    ]);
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
      "The requirements were rechecked after FAC report id, Audit accepted, Federal expenditures, and FAC findings changed. Management decision is now due on 15 November 2026.",
    );
    // The FAC corrects the day; a value the FAC set follows it, and the move is on the timeline.
    answers.DEMO0000FH01 = [filing("2025-12-31", { acceptedOn: "2026-05-20" })];
    await nextSweep();
    expect((await heldValue(c.record_id, "audit_accepted"))?.value).toBe("2026-05-20");
    expect((await sentences(c.id)).at(-1)).toBe(
      "The requirements were rechecked after Audit accepted changed. Management decision is now due on 20 November 2026, not 15 November 2026.",
    );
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
    const enabled = await h.run<{ process: { id: string } }>("enable-template", "admin", {
      project_id: other.id,
      template: "single-audit-follow-up",
    });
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
      "Only a person can start a case of this process, since its intake form has a check set to require.",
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
      "OfRecord could not read the FAC for Juniper Tenants Union after 3 tries.",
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
        said: "Audit year needs an attribute with the slug fac_report_id.",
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
});
