import {
  singleAuditFollowUp,
  subawardMonitoring,
  subrecipientReferences,
} from "@ofrecord/engine/fixtures/subrecipient";
import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";
import type { Template } from "./index.ts";
import { singleAuditFollowUpTemplate } from "./single-audit-follow-up.ts";
import { subawardMonitoringTemplate } from "./subaward-monitoring.ts";

/**
 * The subrecipient monitoring templates (docs/subrecipient-monitoring-plan.md, T3 and the
 * acceptance rows A1, A3 to A5, A8). Their engine behaviour is in the engine's subrecipient.test.ts.
 */
const both: [string, Template, typeof subawardMonitoring, string[]][] = [
  ["Subaward monitoring", subawardMonitoringTemplate, subawardMonitoring, ["agreement-amount"]],
  [
    "Single audit follow-up",
    singleAuditFollowUpTemplate,
    singleAuditFollowUp,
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

it.each(both)("%s is the engine fixture with its Checks", (_, t, fixture, checks) => {
  const { documentTypes, returnAsks, ...rest } = t.process.definition;
  expect(rest).toEqual(fixture);
  expect(returnAsks).toEqual({ setting: "advise" });
  expect((documentTypes ?? []).flatMap((d) => d.checks.map((c) => c.id))).toEqual(checks);
});

it("both templates install the names the engine fixture resolves", () => {
  const ts = [subawardMonitoringTemplate, singleAuditFollowUpTemplate];
  const once = <T extends { slug: string }>(list: T[]) => [
    ...new Map(list.map((x) => [x.slug, x])).values(),
  ];
  expect({
    roles: [...new Set(ts.flatMap((t) => Object.keys(t.roles)))],
    forms: ts.map((t) => t.form.slug),
    policies: once(ts.flatMap((t) => t.policies)).map(({ slug, name }) => ({ slug, name })),
    attributes: once(ts.flatMap((t) => t.object.attributes)).map(({ slug, name, type }) => ({
      slug,
      name,
      type,
    })),
    members: [],
    documentTypes: once(ts.flatMap((t) => t.documentTypes)),
  }).toEqual(subrecipientReferences);
});

it("each template names the attribute slugs the single audit watch reads, and the policies carry the regulation's text", () => {
  const slugs = (t: Template) => t.object.attributes.map((a) => a.slug);
  expect(slugs(singleAuditFollowUpTemplate)).toEqual(
    expect.arrayContaining([
      "party",
      "entity_type",
      "fiscal_year_end",
      "federal_expenditures",
      "assistance_listings",
      "fac_report_id",
      "audit_accepted",
      "fac_findings",
    ]),
  );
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
const usd = (amount: string) => ({ amount, currency: "USD" });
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
  /** A subaward of the Party at low risk, its budget period from 1 July 2026. */
  const subaward = (values: Values = {}) =>
    start("subaward-monitoring", {
      party: { record_id: party },
      federal_award_date: "2026-06-01",
      period_of_performance_start: "2026-07-01",
      period_of_performance_end: "2027-06-30",
      budget_period_start: "2026-07-01",
      budget_period_end: "2027-06-30",
      amount_obligated: usd("120000"),
      total_obligated: usd("120000"),
      total_committed: usd("240000"),
      latest_audit: choice("clean"),
      repeat_finding: choice("no"),
      fraud_indicators: choice("no"),
      open_corrective_action: choice("no"),
      prior_experience: choice("same"),
      new_personnel_or_systems: choice("no"),
      federal_monitoring: choice("none known"),
      ...values,
    });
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
      const enabled = await h.run<{ process: { id: string } }>("enable-template", "admin", {
        project_id: projectId,
        template,
      });
      process[template] = enabled.process.id;
    }
    await h.grantRole("reviewer", "Grants manager");
    await h.grantRole("approver", "Finance director");
    await h.grantRole("requester", "Subrecipient liaison");
    const created = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Ferncliff Housing Alliance", external_id: "DEMO0000FH01" },
    });
    party = created.id;
  });
  afterAll(async () => {
    await h.close();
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
    for (const role of [
      "Subrecipient liaison",
      "Grants manager",
      "Program officer",
      "Finance director",
    ])
      expect(roles.filter((r) => r === role)).toEqual([role]);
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
      expect([template, report.blocking]).toEqual([template, false]);
      // The deployment's warnings, none: every Check runs and nothing is unreachable.
      expect([template, report.findings.filter((f) => f.level !== "ok")]).toEqual([template, []]);
    }
    // A second enable of either changes nothing.
    const again = await h.run<{ process: { id: string } }>("enable-template", "admin", {
      project_id: projectId,
      template: "single-audit-follow-up",
    });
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
      "Exclusion check is strict and cannot be waived.",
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
      "Riley Requester does not have permission to add Specific conditions.",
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
          /^Rowan Reviewer set the condition Send monthly financial reports on Specific conditions on .*\. It blocks the end of the case until it is met\.$/,
        ),
      ],
    ]);
    expect((await requirement(c.id, "specific-conditions-condition-1-provide"))?.waitingOn).toEqual(
      [h.people.requester.id],
    );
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
    const { case: c } = await start("single-audit-follow-up", {
      party: { record_id: party },
      entity_type: choice("nonprofit"),
      fiscal_year_end: "2026-06-30",
      assistance_listings: "93.568",
    });
    expect((await requirement(c.id, "audit-obtained"))?.dueOn).toBe("2027-03-31");
    const leads = async () =>
      (await h.mailTo("approver"))
        .map((m) => m.text.split("\n")[0])
        .filter((l) => l === "Single audit obtained is overdue and was escalated to you.");
    const told = (await leads()).length;
    // Due at midnight UTC after 31 March 2027: no notice 29 days on, one after 30.
    const after = async (ms: number) => {
      h.clock.set(new Date(Date.UTC(2027, 3, 1) + ms));
      await h.drain();
      await h.drain();
      return (await leads()).length - told;
    };
    expect(await after(29 * 86_400_000)).toBe(0);
    expect(await after(30 * 86_400_000 + 60_000)).toBe(1);
    expect((await requirement(c.id, "audit-obtained"))?.overdue).toBe(true);
  });
});
