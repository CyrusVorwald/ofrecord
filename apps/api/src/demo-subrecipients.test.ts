import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noOneInvitedSentence, stepSubject } from "@ofrecord/engine";
import type { CaseDetail } from "@ofrecord/schemas";
import { auditYearToStart } from "@ofrecord/service";
import { readZip } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Demo, drain } from "./demo-common.ts";
import {
  dayOf,
  demoWhens,
  instant,
  renderAuditFilings,
  seedSubrecipients,
  subrecipientDays,
} from "./demo-subrecipients.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * The subrecipient demo seed (docs/subrecipient-monitoring-plan.md, T4; acceptance rows A12 and
 * A13; docs/public-records-plan.md, the demo), over the harness's Organization with the dev
 * profile's `fixture` adapter answering the Checks from dev/model-answers.json and its `file`
 * adapter reading the FAC's answers the seed renders. It runs as of 10 October 2026, when Marrow
 * Hill's year ending 30 June 2026 has ended and Ferncliff's ending 31 December 2026 has not, and
 * again as of 10 February 2027, when both have, since which years the watch starts turns on the
 * month the demo runs.
 */
const now = new Date("2026-10-10T12:00:00Z");
const filing = (fiscalYearEnd: string, more: Record<string, unknown>) => ({
  fiscalYearEnd,
  entityType: "non-profit",
  ...more,
});

/**
 * A fresh Organization seeded as the demo's entry seeds it, as of `at`, reading the FAC's answers
 * the seed renders for that day: the notices held until the clock is back at `at`.
 */
async function seeded(at: Date) {
  const dir = await mkdtemp(join(tmpdir(), "ofrecord-demo-filings-"));
  const filings = join(dir, "audit-filings.json");
  await writeFile(filings, renderAuditFilings(at));
  const t = await testApp({ auditFilings: filings });
  const h = t.harness;
  h.useModel(t.profile.ports.model);
  const port = t.profile.ports.auditFilings;
  if (port) h.deps.ports.auditFilings = port;
  const people = {
    admin: h.caller("admin"),
    requester: h.caller("requester"),
    reviewer: h.caller("reviewer"),
    approver: h.caller("approver"),
  };
  const worker = h.service.worker({
    id: "demo-seed",
    concurrency: 8,
    hold: ["send-notification", "reminder"],
  });
  const demo: Demo = {
    service: h.service,
    storage: h.ports.ports.storage,
    worker,
    clock: h.clock,
    people,
  };
  const made = await seedSubrecipients(demo, at);
  h.clock.set(at);
  await drain(h);
  const run = async <T = Record<string, unknown>>(
    operation: string,
    input: Record<string, unknown>,
  ) => (await h.service.execute(operation, people.admin, input)).body as T;
  const projects = await run<{ items: { id: string; slug: string }[] }>("list-projects", {});
  const projectId = projects.items.find((p) => p.slug === "subrecipients")?.id as string;
  const close = async () => {
    await t.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { t, demo, made, run, projectId, close };
}

describe.skipIf(!hasDatabase())("the subrecipient demo seed", () => {
  let t: TestApp;
  let demo: Demo;
  let projectId: string;
  let run: Awaited<ReturnType<typeof seeded>>["run"];
  let close: () => Promise<void>;
  const made: number[] = [];
  const documents: number[] = [];

  /** How many documents and versions the Project holds. */
  async function documentCount() {
    const listed = await run<{ items: { id: string }[] }>("list-documents", {
      project_id: projectId,
      limit: 200,
    });
    let versions = 0;
    for (const d of listed.items)
      versions += (await run<{ items: unknown[] }>("list-document-versions", { document_id: d.id }))
        .items.length;
    return [listed.items.length, versions];
  }
  /** A subrecipient's Party Record, by its name. */
  async function partyNamed(name: string) {
    const records = await run<{ items: { id: string; title: string; object_id: string }[] }>(
      "list-records",
      { object_id: t.harness.organization.partyObjectId, limit: 200 },
    );
    const party = records.items.filter((r) => r.title === name);
    expect(party).toHaveLength(1);
    return party;
  }
  /** The people invited for a subrecipient, as its page lists them. */
  async function peopleOf(name: string) {
    const [party] = await partyNamed(name);
    const read = await run<{
      items: {
        people?: {
          actor_id: string;
          display_name: string;
          email: string;
          disabled_at: string | null;
        }[];
      }[];
    }>("get-records-by-ids", { ids: [party?.id] });
    return read.items[0]?.people ?? [];
  }
  /** The one person invited for a subrecipient, enabled or not. */
  const personAt = async (name: string) => (await peopleOf(name))[0];
  /** What reached an address: each message's sender, subject, and first line. */
  const mailOf = (address: string) =>
    t.harness.ports.email.sent
      .filter((m) => m.to.some((x) => x.address === address))
      .map((m) => [m.fromName, m.subject, m.text.split("\n")[0]]);

  /**
   * A subrecipient's cases by process slug, read whole, each titled by the subrecipient; the year
   * the System started is `started`.
   */
  async function casesOf(name: string, count = 2) {
    const party = await partyNamed(name);
    const listed = await run<{ items: { id: string; title: string }[] }>("list-cases", {
      project_id: projectId,
      party_record_id: party[0]?.id,
    });
    expect(listed.items.map((c) => c.title)).toEqual(Array(count).fill(name));
    const read = await Promise.all(
      listed.items.map((c) =>
        run<CaseDetail>("get-case", { project_id: projectId, case_id: c.id }),
      ),
    );
    const processes = await run<{ items: { id: string; slug: string }[] }>("list-processes", {
      project_id: projectId,
    });
    const slugOf = (c: CaseDetail) =>
      c.case.created_by_actor_id === t.harness.organization.systemActorId
        ? "started"
        : (processes.items.find((p) => p.id === c.case.process_id)?.slug ?? c.case.process_id);
    return Object.fromEntries(read.map((c) => [slugOf(c), c]));
  }
  const requirement = (c: CaseDetail | undefined, id: string) =>
    c?.evaluation.requirements.find((r) => r.id === id);
  /** The monitoring level, as the site visit's reason names it: by a rule, or by none. */
  const level = (c: CaseDetail | undefined) => {
    const why = requirement(c, "site-visit")?.whyRequired ?? "";
    const found = /Monitoring level is (\w+): rule|so it is (\w+)\.$/.exec(why);
    return found?.[1] ?? found?.[2];
  };

  /** The live values of a Record's Attributes the FAC reports, with who set each and on which channel. */
  const facFacts = async (c: CaseDetail | undefined) =>
    (
      await run<{
        items: {
          attribute: string;
          text: string;
          channel: string;
          created_by_actor_id: string;
          active_until: string | null;
        }[];
      }>("get-record-history", { record_id: c?.case.record_id })
    ).items
      .filter(
        (v) =>
          v.active_until === null &&
          ["fac_report_id", "audit_accepted", "federal_expenditures", "fac_findings"].includes(
            v.attribute,
          ),
      )
      .map((v) => [v.attribute, v.text, v.channel, v.created_by_actor_id])
      .sort();

  beforeAll(async () => {
    const first = await seeded(now);
    ({ t, demo, run, projectId, close } = first);
    made.push(first.made);
    documents.push(...(await documentCount()));
    made.push(await seedSubrecipients(demo, now));
  }, 600_000);
  afterAll(async () => {
    await close();
  });

  it("the demo seed renders the FAC's answers from its own fiscal year ends, changing on 1 July and 1 October only", () => {
    expect(JSON.parse(renderAuditFilings(now))).toEqual({
      DEMO0000BC01: [],
      DEMO0000MH01: [
        filing("2025-06-30", {
          reportId: "2025-06-DEMO-0000288",
          acceptedOn: "2026-06-10",
          federalExpenditures: 1600000,
          listingsWithFindings: [],
        }),
      ],
      DEMO0000FH01: [
        filing("2025-12-31", {
          reportId: "2025-12-DEMO-0000417",
          acceptedOn: "2026-05-11",
          federalExpenditures: 2900000,
          listingsWithFindings: ["93.568"],
        }),
      ],
      DEMO0000QY01: [],
    });
    // Each day from 30 September 2026 to 1 October 2027, and the days the file differs from the day before.
    const days = Array.from({ length: 367 }, (_, i) => new Date(Date.UTC(2026, 8, 30 + i, 12)));
    const changed = days.flatMap((day, i) =>
      i > 0 && renderAuditFilings(day) !== renderAuditFilings(days[i - 1] as Date)
        ? [day.toISOString().slice(0, 10)]
        : [],
    );
    expect(changed).toEqual(["2026-10-01", "2027-07-01", "2027-10-01"]);
  });

  it("the FAC filled Marrow Hill's year as the System, and Ferncliff's, set by a person, stands", async () => {
    const system = t.harness.organization.systemActorId;
    const marrow = await casesOf("Marrow Hill Senior Services", 3);
    expect(await facFacts(marrow["single-audit-follow-up"])).toEqual([
      ["audit_accepted", "10 June 2026", "fac", system],
      ["fac_findings", "No", "fac", system],
      ["fac_report_id", "2025-06-DEMO-0000288", "fac", system],
      ["federal_expenditures", "1,600,000.00 USD", "fac", system],
    ]);
    // Four months after the FAC accepted it, Marrow Hill's management decision is due in two.
    expect(requirement(marrow["single-audit-follow-up"], "management-decision")).toMatchObject({
      dueOn: "2026-12-10",
      overdue: false,
    });
    const reviewer = t.harness.people.reviewer.id;
    const admin = t.harness.people.admin.id;
    const ferncliff = await casesOf("Ferncliff Housing Alliance");
    const fern = await facFacts(ferncliff["single-audit-follow-up"]);
    // The person set the day the FAC answers, the seed's one date; the expenditures came with the
    // intake, from the Admin who started the case.
    expect(fern[0]?.slice(0, 2)).toEqual(["audit_accepted", "11 May 2026"]);
    expect(fern.map(([slug, , channel, by]) => [slug, channel, by])).toEqual([
      ["audit_accepted", "api", reviewer],
      ["fac_findings", "api", reviewer],
      ["fac_report_id", "api", reviewer],
      ["federal_expenditures", "api", admin],
    ]);
  });

  it("the System started Marrow Hill's year ending 30 June 2026, its listings from the subaward", async () => {
    const { started } = await casesOf("Marrow Hill Senior Services", 3);
    expect(started?.facts.find((f) => f.slug === "fiscal_year_end")?.text).toBe("30 June 2026");
    expect(started?.facts.find((f) => f.slug === "assistance_listings")?.text).toBe("93.569");
    expect(requirement(started, "audit-obtained")).toMatchObject({
      status: "open",
      dueOn: "2027-03-31",
    });
  });

  it("records no decision before the Assignment it completed was opened, as the certificate prints them", async () => {
    // The seed runs on a clock set back days before the database's own time.
    const tables = ["decisions", "assignments"];
    const force = (how: string) =>
      tables.map((n) => `ALTER TABLE ${n} ${how} ROW LEVEL SECURITY;`).join(" ");
    const [early, decided] = await t.harness.db.transaction(async (tx) => {
      await tx.execute(force("NO FORCE"));
      const decisions = `FROM decisions d JOIN assignments a ON a.completed_by_history_id = d.history_id
        WHERE d.organization_id = '${t.harness.organization.organizationId}'`;
      const found = [
        (await tx.execute(`SELECT d.id ${decisions} AND d.occurred_at < a.created_at`)).rows,
        (await tx.execute(`SELECT count(*)::int AS n ${decisions}`)).rows,
      ] as const;
      await tx.execute(force("FORCE"));
      return found;
    });
    expect(decided).toEqual([{ n: expect.any(Number) }]);
    expect((decided[0] as { n: number }).n).toBeGreaterThan(0);
    expect(early).toEqual([]);
  });

  it("the demo seed's run twice yields one set", async () => {
    expect(made).toEqual([8, 0]);
    const cases = await run<{ total: number }>("list-cases", { project_id: projectId });
    // The eight, and Marrow Hill's next year, which the System started.
    expect(cases.total).toBe(9);
    // Each document has its one version, and the second run added neither.
    expect(documents[0]).toBeGreaterThan(0);
    expect(documents[1]).toBe(documents[0]);
    expect(await documentCount()).toEqual(documents);
    for (const name of [
      "Brindle Creek Food Pantry",
      "Ferncliff Housing Alliance",
      "Quillon County Youth Works",
    ])
      expect(Object.keys(await casesOf(name)).sort()).toEqual([
        "single-audit-follow-up",
        "subaward-monitoring",
      ]);
    expect(Object.keys(await casesOf("Marrow Hill Senior Services", 3)).sort()).toEqual([
      "single-audit-follow-up",
      "started",
      "subaward-monitoring",
    ]);
  });

  it("the demo seed sends only the notices a person would get today", async () => {
    // Each notice by its party, what it is about, and what it says of it, so a change says which
    // notice came or went, not only that a count moved.
    const kinds: [RegExp, string][] = [
      [/^(.+) is still waiting on you\.$/, "reminded"],
      [/^(.+) is waiting on you\.$/, "asked"],
      [/^(.+) is overdue and was escalated to you\.$/, "escalated"],
      [/^(.+) is overdue\.$/, "overdue"],
      [/^No one is currently able to act on (.+?)\. /, "no one can act"],
    ];
    const noticesOf = async (person: "reviewer" | "approver" | "requester" | "admin") =>
      (await t.harness.mailTo(person))
        .map((m) => {
          const party = m.subject.replace(/^(Re: )?(\w+: )?/, "").split(",")[0];
          const lead = m.text.split("\n")[0] ?? "";
          const [found, kind] = kinds.flatMap(([re, k]) => {
            const hit = re.exec(lead);
            return hit ? [[hit[1], k] as const] : [];
          })[0] ?? [lead, "other"];
          return [party, found, kind];
        })
        .sort((a, b) => a.join().localeCompare(b.join()));
    const marrow = "Marrow Hill Senior Services";
    const quillon = "Quillon County Youth Works";
    const ferncliff = "Ferncliff Housing Alliance";
    // A condition's verification is named by the step it was set on, its words after the lead
    // (clarity critique, requester).
    const condition = stepSubject("enforcement-condition-1-verify", "", (id) =>
      id === "enforcement" ? "Enforcement review" : undefined,
    );
    // Marrow Hill's year, its single audit in the FAC but not yet obtained, is overdue and
    // escalated; its next year, which the System started, waits on the grants manager; so do
    // Marrow Hill's Quarter 1 reports, escalated with no one invited. The Admin starts each case,
    // so the grants manager is told of what it asks of them. What each was asked days before, by
    // the seed's clock, is reminded once besides. Two cases' Site visit is asked of the Program
    // officer role, which no one there may act on, so the Admin, who manages assignments, is told
    // once of each that no one can act on it (wave 7, CL-1).
    expect(await noticesOf("reviewer")).toEqual([
      [marrow, "Desk review", "asked"],
      [marrow, "Desk review", "reminded"],
      [marrow, "Quarter 1 reports", "escalated"],
      [marrow, "Single audit obtained", "asked"],
      [marrow, "Single audit obtained", "asked"],
      [marrow, "Single audit obtained", "overdue"],
      [quillon, "Desk review", "asked"],
      [quillon, "Desk review", "reminded"],
      [quillon, "Single audit obtained", "asked"],
      [quillon, "Single audit obtained", "overdue"],
    ]);
    expect(await noticesOf("approver")).toEqual([
      [ferncliff, "Management decision", "asked"],
      [ferncliff, "Management decision", "reminded"],
      [marrow, "Single audit obtained", "escalated"],
      [quillon, condition, "asked"],
      [quillon, condition, "reminded"],
      [quillon, "Single audit obtained", "escalated"],
    ]);
    expect(await noticesOf("requester")).toEqual([]);
    expect(await noticesOf("admin")).toEqual([
      [ferncliff, "Site visit", "no one can act"],
      [quillon, "Site visit", "no one can act"],
    ]);
    for (const mail of await t.harness.mailTo("admin"))
      expect(mail.text).toMatch(/^No one is currently able to act on Site visit\. /);
    // Each participant's open asks, from the organization, the first introducing who added them;
    // a quarter's reports are asked once it has ended, so the later quarters send nothing yet.
    const org = (await run<{ organization: { name: string } }>("whoami", {})).organization.name;
    const from = `${org} via OfRecord`;
    // What asks them, their receipts and results for what they already sent apart (outside O21).
    const told = (first?: string) => /(received|accepted) (your|what you sent)/.test(first ?? "");
    const asks = (address: string) => mailOf(address).filter(([, , first]) => !told(first));
    const receipts = (address: string) => mailOf(address).filter(([, , first]) => told(first));
    const q2 = (party: string) =>
      new RegExp(`^(Re: )?Submit: Quarter 2 reports for ${party}(, due \\d+ \\w{3})?$`);
    const marisol = asks("marisol.tan@brindlecreek.example");
    // Asked weeks before by the seed's clock, they are reminded once, for today, beside the ask,
    // the later email replying in the ask's thread (outside O1).
    expect(marisol).toHaveLength(2);
    expect(marisol.map(([sender, subject, first]) => [sender, subject, first])).toEqual(
      expect.arrayContaining([
        [
          from,
          expect.stringMatching(q2("Brindle Creek Food Pantry")),
          `${org} still asks Brindle Creek Food Pantry for Quarter 2 reports.`,
        ],
        [
          from,
          expect.stringMatching(q2("Brindle Creek Food Pantry")),
          `Avery Admin at ${org} added you as a contact for Brindle Creek Food Pantry.`,
        ],
      ]),
    );
    expect(marisol.filter(([, subject]) => subject?.startsWith("Re: "))).toHaveLength(1);
    // The introduction rides each one's nearest ask, whatever order the held notices went in.
    const introduced = (address: string) =>
      mailOf(address).flatMap(([, subject, first]) =>
        first?.startsWith("Avery Admin at") ? [[subject, first]] : [],
      );
    expect(introduced("marisol.tan@brindlecreek.example")).toEqual([
      [
        expect.stringMatching(q2("Brindle Creek Food Pantry")),
        `Avery Admin at ${org} added you as a contact for Brindle Creek Food Pantry.`,
      ],
    ]);
    // Dana's returned Quarter 2 reports: a new link, saying they came back, and her introduction.
    expect(introduced("dana.reyes@ferncliff.example").map(([subject]) => subject)).toEqual([
      expect.stringMatching(q2("Ferncliff Housing Alliance")),
    ]);
    const returned = t.harness.ports.email.sent.find(
      (m) =>
        m.to.some((x) => x.address === "dana.reyes@ferncliff.example") &&
        m.text.includes(`${org} sent Quarter 2 reports back.`),
    );
    expect(returned?.text).toContain("> The performance report covers July only.");
    expect(mailOf("owen.pruitt@marrowhill.example")).toEqual([]);
    // Each participant's asks by what they ask for: Dana's condition and her returned reports,
    // each asked and reminded once for today; Jonah, whose condition is met, none.
    const askedOf = (address: string) =>
      asks(address)
        .map(([, subject, first]) => [
          subject?.replace(/^(Re: )?(Submit: )?/, "").replace(/ for .*$/, ""),
          / added you as a contact /.test(first ?? "")
            ? "introduced"
            : / still asks /.test(first ?? "")
              ? "reminded"
              : "asked",
        ])
        .sort((x, y) => x.join().localeCompare(y.join()));
    expect(askedOf("dana.reyes@ferncliff.example")).toEqual([
      ["Meet a condition", "asked"],
      ["Meet a condition", "reminded"],
      ["Quarter 2 reports", "introduced"],
      ["Quarter 2 reports", "reminded"],
    ]);
    expect(askedOf("jonah.whitlock@quillonyouth.example")).toEqual([]);
    // Her Quarter 1 reports, sent and accepted in the seed, told her so, each with no link.
    expect(
      receipts("marisol.tan@brindlecreek.example").map(([, subject, first]) => [subject, first]),
    ).toEqual([
      [
        "Submit: Quarter 1 reports for Brindle Creek Food Pantry",
        `${org} received your Quarter 1 reports.`,
      ],
      [
        "Re: Submit: Quarter 1 reports for Brindle Creek Food Pantry",
        `${org} accepted your Quarter 1 reports.`,
      ],
    ]);
  });

  it("the agreement amount check raises a concern on Marrow Hill", async () => {
    const { "subaward-monitoring": subaward } = await casesOf("Marrow Hill Senior Services", 3);
    const runs = await run<{ items: Record<string, unknown>[] }>("list-check-runs", {
      project_id: projectId,
      case_id: subaward?.case.id,
    });
    const found =
      "The subaward agreement says 185,000.00 USD and Amount of Federal funds obligated in the subaward says 180,000.00 USD.";
    expect(runs.items.find((r) => r.check_id === "agreement-amount")).toMatchObject({
      adapter: "fixture",
      result: "concern",
      requester_sentence: found,
      reviewer_sentences: [expect.stringMatching(/found a concern/), found],
    });
  });

  it("the demo seed leaves the four subrecipients as the plan's table says", async () => {
    // One person invited for each, by Avery Admin; Owen Pruitt since disabled.
    const reviewer = t.harness.people.reviewer.id;
    const invited = await Promise.all(
      [
        "Brindle Creek Food Pantry",
        "Marrow Hill Senior Services",
        "Ferncliff Housing Alliance",
        "Quillon County Youth Works",
      ].map(personAt),
    );
    expect(invited.map((p) => [p?.display_name, p?.disabled_at !== null])).toEqual([
      ["Marisol Tan", false],
      ["Owen Pruitt", true],
      ["Dana Reyes", false],
      ["Jonah Whitlock", false],
    ]);
    const [marisol, , dana, jonah] = invited.map((p) => p?.actor_id);

    const brindle = await casesOf("Brindle Creek Food Pantry");
    expect(level(brindle["subaward-monitoring"])).toBe("low");
    expect(requirement(brindle["subaward-monitoring"], "q1-review")?.status).toBe("satisfied");
    const q1 = brindle["subaward-monitoring"]?.evidence.filter(
      (e) => e.requirement_id === "q1-reports",
    );
    expect(q1?.map((e) => [e.channel, e.created_by_actor_id])).toEqual([
      ["email", marisol],
      ["email", marisol],
    ]);
    expect(requirement(brindle["subaward-monitoring"], "q2-reports")).toMatchObject({
      status: "open",
      overdue: false,
      waitingOn: [marisol],
    });
    expect(requirement(brindle["subaward-monitoring"], "desk-review")?.status).toBe(
      "not_applicable",
    );
    const exemption = requirement(brindle["single-audit-follow-up"], "exemption");
    expect(exemption?.status).toBe("satisfied");
    expect(exemption?.whyRequired).toMatch(/Federal expenditures is 410,000.*so it is no\.$/);
    expect(brindle["single-audit-follow-up"]?.case.final_state).toBe("approved");

    const marrow = await casesOf("Marrow Hill Senior Services", 3);
    expect(level(marrow["subaward-monitoring"])).toBe("moderate");
    expect(requirement(marrow["subaward-monitoring"], "desk-review")).toMatchObject({
      status: "open",
      overdue: false,
    });
    expect(requirement(marrow["subaward-monitoring"], "desk-review")?.whyRequired).toMatch(
      /rule 10 matched/,
    );
    expect(requirement(marrow["subaward-monitoring"], "site-visit")?.status).toBe("not_applicable");
    // No one at Marrow Hill is invited, and 14 days after its Quarter 1 reports were due the grants manager is asked.
    const unsent = requirement(marrow["subaward-monitoring"], "q1-reports");
    expect(unsent).toMatchObject({
      status: "open",
      overdue: true,
      waitingOn: [reviewer],
      noOneInvited: { sentence: noOneInvitedSentence("Marrow Hill Senior Services") },
    });
    expect(unsent?.explanation).toContain(noOneInvitedSentence("Marrow Hill Senior Services"));

    const ferncliff = await casesOf("Ferncliff Housing Alliance");
    const site = requirement(ferncliff["subaward-monitoring"], "site-visit");
    expect(level(ferncliff["subaward-monitoring"])).toBe("high");
    expect(site).toMatchObject({ status: "open", overdue: false });
    expect(site?.whyRequired).toMatch(/rule 4 matched/);
    expect(ferncliff["subaward-monitoring"]?.evaluation.conditions?.map((c) => c.status)).toEqual([
      "open",
    ]);
    expect(
      requirement(ferncliff["subaward-monitoring"], "specific-conditions-condition-1-provide")
        ?.waitingOn,
    ).toEqual([dana]);
    // Dana's Quarter 2 reports, returned by Rowan with his reason and asks, wait on her again.
    expect(requirement(ferncliff["subaward-monitoring"], "q2-reports")).toMatchObject({
      status: "open",
      overdue: false,
      waitingOn: [dana],
    });
    // Her files are dated on the seed's day she sent them, nine days back, the evidence and the version alike.
    const sent = ferncliff["subaward-monitoring"]?.evidence.filter(
      (e) => e.requirement_id === "q2-reports",
    );
    const nineDaysBack = new Date(now.getTime() - 9 * 86_400_000).toISOString().slice(0, 10);
    expect(sent?.map((e) => [e.created_by_actor_id, e.created_at.slice(0, 10)])).toEqual([
      [dana, nineDaysBack],
      [dana, nineDaysBack],
    ]);
    for (const e of sent ?? []) {
      const { version } = await run<{ version: { created_at: string } }>("get-document-version", {
        document_version_id: e.document_version_id,
      });
      expect(version.created_at.slice(0, 10)).toBe(nineDaysBack);
    }
    const returned = ferncliff["subaward-monitoring"]?.returned_asks["q2-reports"];
    expect(returned?.reason).toBe("The performance report covers July only.");
    expect(returned?.asks.map((a) => a.text)).toEqual([
      "Replace the performance report.",
      "Send a performance report for the whole quarter",
    ]);
    const year = ferncliff["single-audit-follow-up"];
    expect(year?.facts.find((f) => f.slug === "repeat_finding")?.text).toBe("Yes");
    const auditPackage = year?.evidence.find((e) => e.requirement_id === "audit-obtained");
    const { content } = await run<{ content: string }>("get-rendition", {
      document_version_id: auditPackage?.document_version_id,
      kind: "text",
    });
    const audited = Number(/fiscal year ended \d{1,2} \w+ (\d{4})/.exec(content)?.[1]);
    expect(content).toContain("Total questioned costs: $4,180.");
    expect(content).toContain(`Repeat finding: yes, of finding ${audited - 1}-003.`);
    const runs = await run<{ items: { check_id: string; result: string }[] }>("list-check-runs", {
      project_id: projectId,
      case_id: year?.case.id,
    });
    expect(Object.fromEntries(runs.items.map((r) => [r.check_id, r.result]))).toEqual({
      "audit-findings-on-listings": "concern",
      "audit-expenditures": "clear",
      "audit-period-end": "clear",
      "audit-corrective-action-plan": "clear",
      "decision-reference-numbers": "concern",
      "decision-each-finding": "clear",
    });
    const decision = requirement(year, "management-decision");
    expect(decision).toMatchObject({ status: "open", overdue: false });
    expect(decision?.dueSentence).toMatch(
      /^It is due on \d{1,2} \w+ \d{4}, 6 months after Audit accepted \(\d{1,2} \w+ \d{4}\)\.$/,
    );
    const inAMonth = (Date.parse(decision?.dueOn ?? "") - now.getTime()) / 86_400_000;
    expect(inAMonth).toBeGreaterThan(26);
    expect(inAMonth).toBeLessThan(33);

    const quillon = await casesOf("Quillon County Youth Works");
    expect(level(quillon["subaward-monitoring"])).toBe("high");
    expect(requirement(quillon["single-audit-follow-up"], "audit-obtained")).toMatchObject({
      status: "open",
      overdue: true,
    });
    const leads = (await t.harness.mailTo("approver")).map((m) => m.text.split("\n")[0]);
    expect(leads).toContain("Single audit obtained is overdue and was escalated to you.");
    // A subaward's notice shows the four key facts its Process names, never its two dozen.
    const subaward = (await t.harness.mailTo("approver")).find((m) =>
      m.text.includes("Subaward monitoring, Case"),
    );
    const factLines = (subaward?.text ?? "")
      .split("\n\n")
      .find((block) => block.startsWith("Amount obligated:"))
      ?.split("\n");
    expect(factLines?.map((l) => l.split(":")[0])).toEqual([
      "Amount obligated",
      "Period of performance end",
      "Latest audit",
      "Entity type",
    ]);
    const held = quillon["subaward-monitoring"]?.evaluation.conditions ?? [];
    expect(held.map((c) => [c.status, c.sentence])).toEqual([
      [
        "open",
        expect.stringMatching(
          /^Ada Approver set a condition on Enforcement review on .*: Send the general ledger detail behind each drawdown since \d{1,2} \w+ \d{4}\./,
        ),
      ],
    ]);
    expect(
      requirement(quillon["subaward-monitoring"], "enforcement-condition-1-verify")?.waitingOn,
    ).toEqual([t.harness.people.approver.id]);
    // Jonah Whitlock provided the corrective action from his page.
    expect(
      quillon["subaward-monitoring"]?.evidence
        .filter((e) => e.requirement_id === "enforcement-condition-1-provide")
        .map((e) => [e.channel, e.created_by_actor_id]),
    ).toEqual([["email", jonah]]);
  });

  it("the Audit package over Ferncliff's cases names Dana Reyes with her Party", async () => {
    const ferncliff = await casesOf("Ferncliff Housing Alliance");
    const asked = await run<{ id: string }>("generate-cases-audit-package", {
      project_id: projectId,
      case_ids: Object.values(ferncliff).map((c) => c.case.id),
      formats: ["json"],
    });
    await t.harness.drain();
    const row = await run<{ status: string; download_url: string }>("get-audit-package", {
      project_id: projectId,
      audit_package_id: asked.id,
    });
    expect(row.status).toBe("ready");
    // The memory adapter's address names the key: memory://download/{key}.
    const key = new URL(row.download_url).pathname.slice(1);
    const zip = t.harness.ports.storage.objects.get(key)?.bytes ?? new Uint8Array();
    const json = readZip(zip).find((e) => e.path === "package.json")?.data;
    const bundle = JSON.parse(new TextDecoder().decode(json)) as {
      actors: { display_name: string; party?: { name: string } }[];
    };
    expect(bundle.actors.find((a) => a.display_name === "Dana Reyes")?.party?.name).toBe(
      "Ferncliff Housing Alliance",
    );
  });
});

describe("the subrecipient demo's days (T:T-10)", () => {
  const day = (iso: string) => new Date(`${iso}T12:00:00Z`);
  const isoDay = (d: Date | undefined) => d?.toISOString().slice(0, 10) ?? "";

  /** Each award made, and its performance started, on or before its budget period. */
  const beforeBudget = (now: Date) =>
    Object.entries(subrecipientDays(now)).flatMap(([name, d]) =>
      [d.federal_award_date, d.period_of_performance_start]
        .filter((at) => at && d.budget_period_start && at > d.budget_period_start)
        .map((at) => `${name}: ${isoDay(at)} after ${isoDay(d.budget_period_start)}`),
    );

  it("on a 31st, counts each day of a month from the month, as on the 30th, and the rest from today", () => {
    const [on30, on31] = [day("2026-10-30"), day("2026-10-31")];
    for (const w of demoWhens()) {
      const fromMonth = w.month !== undefined || w.monthEnd !== undefined || w.latest !== undefined;
      const moved = (dayOf(on31, w).getTime() - dayOf(on30, w).getTime()) / 86_400_000;
      // A day counted in months moves a day or none, as the month's length has it.
      if (fromMonth) expect(moved, JSON.stringify(w)).toBe(0);
      else if (!w.months) expect(moved, JSON.stringify(w)).toBe(1);
      expect([0, 1], JSON.stringify(w)).toContain(moved);
    }
    for (const now of [on30, on31, day("2026-12-31"), day("2027-02-28")])
      expect(beforeBudget(now), isoDay(now)).toEqual([]);
  });

  it("orders a case's acts within a day, ten minutes apart", () => {
    const now = day("2026-10-31");
    const at = { month: -1, days: 3 };
    expect(instant(now, at, 1).getTime() - instant(now, at, 0).getTime()).toBe(600_000);
    expect(instant(now, at, 0).toISOString()).toBe("2026-09-04T13:00:00.000Z");
  });

  it("gives the audit watch Marrow Hill's next year to start by October, and Ferncliff's too by February, each within its subaward", () => {
    // The watch's own rule names the year; it starts it only where a subaward's period of
    // performance overlaps that year.
    const startsNextYear = (now: Date) =>
      ["Marrow Hill Senior Services", "Ferncliff Housing Alliance"].map((name) => {
        const days = subrecipientDays(now)[name];
        const year = auditYearToStart(days?.fiscal_year_end as Date, now);
        const [from, to] = [days?.period_of_performance_start, days?.period_of_performance_end];
        if (!(year && from && to)) return false;
        return isoDay(from) <= year.fiscalYearEnd && isoDay(to) >= year.begins;
      });
    expect(startsNextYear(day("2026-10-10"))).toEqual([true, false]);
    expect(startsNextYear(day("2027-02-10"))).toEqual([true, true]);
  });
});
