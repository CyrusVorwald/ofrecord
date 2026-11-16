import { askText, noOneInvitedSentence, noticeLead, refusals, stepSubject } from "@ofrecord/engine";
import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createHarness,
  decideByLink,
  fails,
  type Harness,
  hasDatabase,
  refusedWith,
} from "../testing/harness.ts";
import { addByEmail, emailFile, subawardIntake, submitReports } from "../testing/participants.ts";
import type { Template } from "./index.ts";
import { auditYearSlugs, singleAuditFollowUpTemplate } from "./single-audit-follow-up.ts";
import { subawardMonitoringTemplate } from "./subaward-monitoring.ts";

/** The first line of a notice of an Assignment an escalation opened, as the engine words it. */
const escalatedLead = (requirement: string) =>
  noticeLead("assigned", { requirement, caseNumber: 1, escalated: true })[0] as string;

/**
 * The subrecipient monitoring templates with a database (docs/subrecipient-monitoring-plan.md, T3
 * and the acceptance rows A1, A3 to A5, A8). Their engine behaviour is in subrecipient-cases.test.ts.
 */
const both: [string, Template, string[]][] = [
  ["Subaward monitoring", subawardMonitoringTemplate, ["agreement-amount"]],
  [
    "Single audit follow-up",
    singleAuditFollowUpTemplate,
    [
      "audit-findings-on-listings",
      "audit-expenditures",
      "audit-period-end",
      "audit-corrective-action-plan",
      "decision-reference-numbers",
      "decision-each-finding",
    ],
  ],
];

it.each(both)("%s advises on returned asks and carries its Checks", (_, t, checks) => {
  const { documentTypes, returnAsks } = t.process.definition;
  expect(returnAsks).toEqual({ setting: "advise" });
  expect((documentTypes ?? []).flatMap((d) => d.checks.map((c) => c.id))).toEqual(checks);
});

it("subaward monitoring carries a risk determination and minutes as outlines, verified clean", () => {
  const { outlines } = subawardMonitoringTemplate.process.definition;
  expect(outlines?.map((o) => [o.kind, o.requirement ?? null])).toEqual([
    ["determination", "risk"],
    ["minutes", null],
  ]);
});

it("each template names the attribute slugs the single audit watch reads, and the policies carry the regulation's text", () => {
  const slugs = (t: Template) => t.object.attributes.map((a) => a.slug);
  expect(slugs(singleAuditFollowUpTemplate)).toEqual(expect.arrayContaining([...auditYearSlugs]));
  // The subrecipient comes first, so it titles each case.
  expect([slugs(singleAuditFollowUpTemplate)[0], slugs(subawardMonitoringTemplate)[0]]).toEqual([
    "party",
    "party",
  ]);
  expect(slugs(subawardMonitoringTemplate)).toEqual(
    expect.arrayContaining([
      "party",
      "period_of_performance_start",
      "period_of_performance_end",
      "assistance_listings",
    ]),
  );
  const policy = (slug: string) =>
    [...subawardMonitoringTemplate.policies, ...singleAuditFollowUpTemplate.policies].find(
      (p) => p.slug === slug,
    );
  expect(policy("cfr-200-332-a")).toEqual({
    slug: "cfr-200-332-a",
    name: "2 CFR 200.332(a)",
    text: "A pass-through entity must:\n\n(a) Verify that the subrecipient is not excluded or disqualified in accordance with § 180.300. Verification methods are provided in § 180.300, which include confirming in SAM.gov that a potential subrecipient is not suspended, debarred, or otherwise excluded from receiving Federal funds.",
    effectiveFrom: "2024-10-01",
  });
  // A paragraph runs to the next of its letter, not to a subparagraph that shares one.
  expect(policy("cfr-200-332-b")?.text).toMatch(
    /^A pass-through entity must:\n\n\(b\) Ensure .*\(6\) Appropriate terms and conditions concerning the closeout of the subaward\.$/s,
  );
  expect(policy("cfr-200-512-a")?.text).toContain("nine months after the end of the audit period");
  expect(policy("subrecipient-monitoring-procedures")?.text).toMatch(/^Placeholder: /);
});

type Values = Record<string, unknown>;
const choice = (option_id: string) => ({ option_id });

describe.skipIf(!hasDatabase())("the subrecipient monitoring templates", () => {
  let h: Harness;
  let projectId: string;
  const process: Record<string, string> = {};
  let party: string;

  const read = (caseId: string) =>
    h.run<CaseDetail>("get-case", "admin", { project_id: projectId, case_id: caseId });
  const requirement = async (caseId: string, id: string) =>
    (await read(caseId)).evaluation.requirements.find((r) => r.id === id);
  const start = (template: string, values: Values) =>
    h.run<{ case: { id: string; record_id: string; number: number } }>("start-case", "requester", {
      project_id: projectId,
      process_id: process[template],
      intake_values: values,
    });
  /** A subaward of the Party at low risk, its Quarter 1 reports asked 1 to 4 days before the clock's day. */
  const subaward = (values: Values = {}) =>
    start("subaward-monitoring", { ...subawardIntake(party, h.clock.now()), ...values });
  const bind = async (caseId: string, requirementId: string, typeSlug: string) => {
    const { versionIds } = await h.seedDocument({ name: typeSlug, typeSlug, projectId });
    await h.run("add-evidence", "reviewer", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: versionIds[0],
      requirement_id: requirementId,
    });
  };

  beforeAll(async () => {
    h = await createHarness();
    projectId = h.organization.projectId;
    for (const template of ["subaward-monitoring", "single-audit-follow-up"]) {
      // Whom to ask when separation of duties leaves no one, as setup asks (wave 5).
      process[template] = (
        await h.run<{ process: { id: string } }>("enable-template", "admin", {
          project_id: projectId,
          template,
          fallback_role: "Finance director",
        })
      ).process.id;
    }
    await h.grantRole("reviewer", "Grants manager");
    await h.grantRole("approver", "Finance director");
    const created = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Ferncliff Housing Alliance", external_id: "DEMO0000FH01" },
    });
    party = created.id;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("enabling both templates in one project installs two processes and forms and shares their roles, policies, and document types", async () => {
    const names = async (operation: string, input: Values = {}) =>
      (
        await h.runAll<{ items: { name: string }[]; next_cursor: string | null }>(
          operation,
          "admin",
          input,
        )
      ).flatMap((p) => p.items.map((i) => i.name));
    const roles = await names("list-roles");
    for (const role of ["Grants manager", "Program officer", "Finance director"])
      expect(roles.filter((r) => r === role)).toEqual([role]);
    expect(roles).not.toContain("Subrecipient liaison");
    const types = await names("list-document-types");
    expect(types.filter((t) => t === "Subaward agreement")).toEqual(["Subaward agreement"]);
    expect(types).toEqual(
      expect.arrayContaining(["Management decision letter", "Site visit report"]),
    );
    const policies = await names("list-policies", { project_id: projectId });
    expect(policies.filter((p) => p === "2 CFR 200.332(g)")).toEqual(["2 CFR 200.332(g)"]);
    expect(policies.filter((p) => p.startsWith("2 CFR ")).length).toBe(22);
    for (const [template, id] of Object.entries(process)) {
      const got = await h.run<{
        current_version: {
          verification_report: {
            blocking: boolean;
            findings: { level: string; message: string }[];
          };
        };
        intake_form: { schema: { fields: unknown[] } } | null;
      }>("get-process", "admin", { project_id: projectId, process_id: id });
      const report = got.current_version.verification_report;
      // The fallback named at setup is on the reviews and approvals it can staff.
      const definition = (
        got.current_version as unknown as {
          definition: { requirements: { fallback?: { role?: string } }[] };
        }
      ).definition;
      expect(definition.requirements.some((r) => r.fallback?.role === "Finance director")).toBe(
        true,
      );
      expect([template, report.blocking]).toEqual([template, false]);
      // The deployment's warnings, none but a fallback the setup's role cannot give a review that
      // role decides itself, and that no one holds a role yet in the new project (AU-8): every
      // Check runs and nothing is unreachable.
      expect([
        template,
        report.findings.filter(
          (f) =>
            f.level !== "ok" &&
            !f.message.endsWith("Name who decides then.") &&
            !/^As of .*, no one holds /.test(f.message),
        ),
      ]).toEqual([template, []]);
    }
    // A second enable of either changes nothing.
    const again = await h.enable("single-audit-follow-up");
    expect(again.process.id).toBe(process["single-audit-follow-up"]);
  });

  it("a subaward names its subrecipient at intake, and the party's page lists it", async () => {
    const { case: c } = await subaward();
    const listed = await h.run<{ items: { id: string }[] }>("list-cases", "admin", {
      project_id: projectId,
      party_record_id: party,
    });
    expect(listed.items.map((i) => i.id)).toContain(c.id);
  });

  it("a record referencing a party is named by the party", async () => {
    const { case: c } = await subaward();
    expect((await read(c.id)).title).toBe("Ferncliff Housing Alliance");
  });

  it("renaming the party retitles the open cases that reference it", async () => {
    const renamed = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Northwind Traders" },
    });
    await subaward({ party: { record_id: renamed.id } });
    await h.run("update-record", "admin", {
      record_id: renamed.id,
      values: { name: "Northwind Traders Ltd" },
    });
    await h.drain();
    const listed = await h.run<{ items: { title: string }[] }>("list-cases", "requester", {
      project_id: projectId,
      party_record_id: renamed.id,
    });
    expect(listed.items.map((c) => c.title)).toEqual(["Northwind Traders Ltd"]);
  });

  it("an excluded party ends the case as rejected and exclusion cannot be waived", async () => {
    const { case: c } = await subaward();
    await h.decide("reviewer", c.id, "determination", "Subaward");
    await fails(
      h.run("waive-requirement", "admin", {
        project_id: projectId,
        case_id: c.id,
        requirement_id: "exclusion",
        reason: "Known to us.",
      }),
      "mandatory",
      refusals.mandatory("Exclusion check", "strict", "waived").message,
    );
    await bind(c.id, "exclusion", "sam-exclusion-record");
    await h.decide("reviewer", c.id, "exclusion", "Excluded", {
      rationale: "Debarred in SAM.gov.",
    });
    expect((await read(c.id)).case.final_state).toBe("rejected");
  });

  it("a grants manager imposes a specific condition, which stays open until verified, and a requester cannot", async () => {
    const { case: c } = await subaward();
    const add = (person: "requester" | "reviewer") =>
      h.run("add-requirement", person, {
        project_id: projectId,
        case_id: c.id,
        requirement_id: "specific-conditions",
        reason: "Late reports.",
      });
    await fails(
      add("requester"),
      "not-permitted",
      refusals.permission("Riley Requester", "add Specific conditions").message,
    );
    await add("reviewer");
    await bind(c.id, "specific-conditions", "notice-of-specific-conditions");
    await bind(c.id, "specific-conditions", "notice-to-federal-agency");
    await h.decide("reviewer", c.id, "specific-conditions", "Impose", {
      condition_text: "Send monthly financial reports",
    });
    const { evaluation } = await read(c.id);
    expect(evaluation.conditions?.map((x) => [x.status, x.sentence])).toEqual([
      [
        "open",
        expect.stringMatching(
          /^Rowan Reviewer set a condition on Specific conditions on .*: Send monthly financial reports\. It blocks the end of the case until it is met\.$/,
        ),
      ],
    ]);
    // It asks the subrecipient's people, of whom Ferncliff has none yet, within 30 days.
    const provide = await requirement(c.id, "specific-conditions-condition-1-provide");
    expect(provide).toMatchObject({
      waitingOn: [],
      noOneInvited: {
        partyRecordId: party,
        sentence: noOneInvitedSentence("Ferncliff Housing Alliance"),
      },
    });
    const decided = h.clock.now();
    expect(Date.parse(provide?.dueAt ?? "") - decided.getTime()).toBe(30 * 86_400_000);
    // Overdue 14 days on, it asks the grants manager, who may invite someone or record it on paper.
    h.clock.set(new Date(Date.parse(provide?.dueAt ?? "") + 14 * 86_400_000 + 60_000));
    await h.drain();
    await h.drain();
    expect((await requirement(c.id, "specific-conditions-condition-1-provide"))?.waitingOn).toEqual(
      [h.people.reviewer.id],
    );
    expect((await h.mailTo("reviewer")).map((m) => m.text.split("\n")[0])).toContain(
      // A condition's part is named by the step it was set on, never by its words (clarity critique).
      escalatedLead(
        stepSubject(
          "specific-conditions-condition-1-provide",
          "Send monthly financial reports",
          (id) => (id === "specific-conditions" ? "Specific conditions" : undefined),
        ),
      ),
    );
    h.clock.set(decided);
  });

  /** A subaward of `partyId` awarded: the five before award decided by the grants manager and the finance director. */
  const awarded = async (partyId: string) => {
    const { case: c } = await subaward({ party: { record_id: partyId } });
    await h.decide("reviewer", c.id, "determination", "Subaward");
    await bind(c.id, "exclusion", "sam-exclusion-record");
    await h.decide("reviewer", c.id, "exclusion", "Not excluded");
    await bind(c.id, "risk", "risk-assessment-memo");
    await h.decide("reviewer", c.id, "risk", "Accept");
    await bind(c.id, "agreement", "subaward-agreement");
    await h.decide("reviewer", c.id, "agreement", "Submit");
    await h.decide("approver", c.id, "agreement-approval", "Approve");
    return c;
  };

  it("a subaward whose subrecipient has no one invited waits on no one for its reports, and says so", async () => {
    const marrow = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Marrow Hill Senior Services", kind: choice("organization") },
    });
    const c = await awarded(marrow.id);
    expect(await requirement(c.id, "q1-reports")).toMatchObject({
      status: "open",
      waitingOn: [],
      noOneInvited: {
        partyRecordId: marrow.id,
        sentence: noOneInvitedSentence("Marrow Hill Senior Services"),
      },
    });
    expect((await read(c.id)).evaluation.headline).toBe(
      noOneInvitedSentence("Marrow Hill Senior Services"),
    );
  });

  it("the emailed agreement approval offers a Return the intake fields alone, a question answered with no stop after it (final review EMA-X2)", async () => {
    const { case: c } = await subaward({ research_and_development: choice("no") });
    await h.decide("reviewer", c.id, "determination", "Subaward");
    await bind(c.id, "exclusion", "sam-exclusion-record");
    await h.decide("reviewer", c.id, "exclusion", "Not excluded");
    await bind(c.id, "risk", "risk-assessment-memo");
    await h.decide("reviewer", c.id, "risk", "Accept");
    await bind(c.id, "agreement", "subaward-agreement");
    await h.decide("reviewer", c.id, "agreement", "Submit");
    await h.drain();
    const { link, secret } = await h.linkFor("approver", "agreement-approval");
    const candidates = (await h.service.emailLanding(link, secret))?.asks?.candidates ?? [];
    const asked = subawardMonitoringTemplate.form.schema.fields;
    // Every field the requester answered at intake, and none only a reviewer sets.
    const fields = candidates.flatMap((x) => ("field" in x.about ? [x.about.field] : []));
    expect(fields).toEqual(asked.filter((f) => f.attribute).map((f) => f.slug));
    // The Attributes the intake Form does not ask, a reviewer's to set.
    const reviewers = subawardMonitoringTemplate.object.attributes
      .map((a) => a.slug)
      .filter((slug) => !asked.some((f) => f.attribute === slug));
    expect(reviewers).toEqual(expect.arrayContaining(["level_set", "level_reason"]));
    expect(fields.filter((slug) => reviewers.includes(slug))).toEqual([]);
    const question = asked.find((f) => f.slug === "research_and_development")?.label ?? "";
    expect(question).toMatch(/\?$/);
    expect(candidates.map((x) => x.text)).toContain(askText({ field: question, filled: true }));
    expect(candidates.filter((x) => /[.?]\.$/.test(x.text))).toEqual([]);
  });

  it("the subrecipient's person sends Quarter 1 reports from her link, and the review then asks the grants manager", async () => {
    const quillon = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Quillon County Youth Works", kind: choice("organization") },
    });
    const jonah = await h.run<{ actor_id: string }>("invite-external-participant", "admin", {
      record_id: quillon.id,
      email: "jonah@quillon.example",
      display_name: "Jonah Whitlock",
    });
    const c = await awarded(quillon.id);
    expect((await requirement(c.id, "q1-reports"))?.waitingOn).toEqual([jonah.actor_id]);
    await h.drain();
    const asked = h.ports.email.sent.filter(
      (m) =>
        m.to.some((t) => t.address === "jonah@quillon.example") &&
        /^Submit: Quarter 1 reports for /.test(m.subject),
    );
    expect(asked).toHaveLength(1);
    const opened = await h.service.resolveMagicLink(h.linkIn(asked[0] as (typeof asked)[number]));
    if (!opened.ok) throw new Error(`The link did not open: ${opened.reason}`);
    await submitReports(h, opened.link);
    expect((await requirement(c.id, "q1-reports"))?.status).toBe("satisfied");
    expect((await requirement(c.id, "q1-review"))?.waitingOn).toEqual([h.people.reviewer.id]);

    // Payments withheld: the corrective action asks him too, by an email that names it the
    // condition, and his page takes a file of any type the subaward asks for.
    await h.run("add-requirement", "approver", {
      project_id: projectId,
      case_id: c.id,
      requirement_id: "enforcement",
      reason: "The single audit is overdue.",
    });
    await h.decide("approver", c.id, "enforcement", "Withhold payments", {
      condition_text: "Send the general ledger detail for each drawdown",
    });
    await h.drain();
    const condition = h.ports.email.sent.find(
      (m) =>
        m.to.some((t) => t.address === "jonah@quillon.example") &&
        /^(Re: )?Meet a condition for /.test(m.subject),
    );
    expect(condition?.text).toContain(`Org ${h.slug} asks you to meet a condition.`);
    expect(condition?.text).toContain("Open the condition");
    const page = await h.service.resolveMagicLink(h.linkIn(condition as (typeof asked)[number]));
    if (!page.ok) throw new Error(`The link did not open: ${page.reason}`);
    const provide = "enforcement-condition-1-provide";
    expect(page.link.requirementId).toBe(provide);
    const view = await h.service.participantView(page.link);
    expect(view.upload.allowed).toBe(true);
    expect(view.needed).toEqual([]);
    const offered = view.upload.accepts.map((t) => t.name);
    expect(offered).toContain("Financial report");
    expect(offered).not.toContain("Single audit reporting package");
    await expect(
      addByEmail(h, page.link, {
        file: emailFile("Our reporting package went to the FAC today."),
        documentTypeSlug: "single-audit-reporting-package",
      }),
    ).rejects.toSatisfy(refusedWith("type-not-needed"));
    // A type only the Organization holds is refused from her, whatever a post names (review N5).
    expect(offered).not.toContain("Subaward agreement");
    await expect(
      addByEmail(h, page.link, {
        file: emailFile("Our copy of the agreement."),
        documentTypeSlug: "subaward-agreement",
      }),
    ).rejects.toSatisfy(refusedWith("type-not-needed"));
    await addByEmail(h, page.link, {
      file: emailFile("The general ledger entries behind each drawdown."),
      documentTypeSlug: "financial-report",
    });
    await decideByLink(h, page.link, "Submit");
    expect((await requirement(c.id, "enforcement-condition-1-verify"))?.waitingOn).toEqual([
      h.people.approver.id,
    ]);
  });

  it("escalated with no one invited, the grants manager records what came on paper: adds the reports, submits, and accepts the review", async () => {
    const marrow = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Marrow Hill Senior Services", kind: choice("organization") },
    });
    const c = await awarded(marrow.id);
    const due = (await requirement(c.id, "q1-reports"))?.dueOn as string;
    const today = h.clock.now();
    h.clock.set(new Date(Date.parse(due) + 16 * 86_400_000));
    await h.drain();
    expect((await requirement(c.id, "q1-reports"))?.waitingOn).toEqual([h.people.reviewer.id]);
    // His notice says why it came to him.
    const escalated = (await h.mailTo("reviewer")).find((m) =>
      m.text.startsWith(escalatedLead("Quarter 1 reports")),
    );
    expect(escalated?.text).toContain(noOneInvitedSentence("Marrow Hill Senior Services"));
    await bind(c.id, "q1-reports", "financial-report");
    await bind(c.id, "q1-reports", "performance-report");
    await h.decide("reviewer", c.id, "q1-reports", "Submit");
    expect((await requirement(c.id, "q1-review"))?.waitingOn).toEqual([h.people.reviewer.id]);
    await h.decide("reviewer", c.id, "q1-review", "Accept");
    expect((await requirement(c.id, "q1-review"))?.status).toBe("satisfied");
    // The submission is his by name, so the record shows he reviewed what he sent.
    const history = await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
      project_id: projectId,
      case_id: c.id,
    });
    expect(history.items.map((e) => e.sentence)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Rowan Reviewer chose Submit on Quarter 1 reports/),
        expect.stringMatching(/^Rowan Reviewer chose Accept on Quarter 1 review/),
      ]),
    );
    h.clock.set(today);
  });

  it("a changed risk factor makes site visit apply, and the change is on the timeline", async () => {
    const { case: c } = await subaward();
    expect((await requirement(c.id, "site-visit"))?.status).toBe("not_applicable");
    await h.run("update-record", "reviewer", {
      record_id: c.record_id,
      values: { repeat_finding: choice("yes") },
    });
    await h.drain();
    expect((await requirement(c.id, "site-visit"))?.whyRequired).toBe(
      "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Repeat finding is yes. Monitoring level is high: rule 5 matched. A repeat finding shows corrective action did not hold.",
    );
    const history = await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
      project_id: projectId,
      case_id: c.id,
    });
    expect(history.items.map((e) => e.sentence)).toEqual(
      expect.arrayContaining([expect.stringMatching(/after Repeat finding changed/)]),
    );
  });

  it("the single audit is due 9 months after the fiscal year end, at the month's end, and escalated 30 days after with one notice", async () => {
    // The latest 30 April, 30 June or 30 November before the clock's day: nine months on is a
    // month of 31 days, so the due day shows the month's end, and it is 4 to 9 months ahead. The
    // due rule moves to the next business day; it is the 31st here because the harness calendar
    // counts every day as a working day. Last year's 30 November is always before the clock's day,
    // so a year end is always found.
    const now = h.clock.now();
    const yearEnd = [-1, 0]
      .flatMap((y) => [3, 5, 10].map((m) => new Date(Date.UTC(now.getUTCFullYear() + y, m, 30))))
      .filter((d) => d < now)
      .at(-1) as Date;
    const due = new Date(Date.UTC(yearEnd.getUTCFullYear(), yearEnd.getUTCMonth() + 10, 0));
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const { case: c } = await start("single-audit-follow-up", {
      party: { record_id: party },
      entity_type: choice("nonprofit"),
      fiscal_year_end: day(yearEnd),
      assistance_listings: "93.568",
    });
    expect((await requirement(c.id, "audit-obtained"))?.dueOn).toBe(day(due));
    expect(due.getUTCDate()).toBe(31);
    const leads = async () =>
      (await h.mailTo("approver"))
        .map((m) => m.text.split("\n")[0])
        .filter((l) => l === escalatedLead("Single audit obtained"));
    const told = (await leads()).length;
    // Due at midnight UTC after the due day: no notice 29 days on, one after 30.
    const after = async (ms: number) => {
      h.clock.set(new Date(due.getTime() + 86_400_000 + ms));
      await h.drain();
      await h.drain();
      return (await leads()).length - told;
    };
    expect(await after(29 * 86_400_000)).toBe(0);
    expect(await after(30 * 86_400_000 + 60_000)).toBe(1);
    expect((await requirement(c.id, "audit-obtained"))?.overdue).toBe(true);
  });
});
