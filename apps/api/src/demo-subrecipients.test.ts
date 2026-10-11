import type { CaseDetail } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Demo, drain } from "./demo-common.ts";
import { seedSubrecipients } from "./demo-subrecipients.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * The subrecipient demo seed (docs/subrecipient-monitoring-plan.md, T4; acceptance rows A12 and
 * A13), over the harness's Organization with the dev profile's `fixture` adapter answering the
 * Checks from dev/model-answers.json.
 */
describe.skipIf(!hasDatabase())("the subrecipient demo seed", () => {
  let t: TestApp;
  let demo: Demo;
  let projectId: string;
  const made: number[] = [];
  const documents: number[] = [];

  const run = async <T = Record<string, unknown>>(
    operation: string,
    input: Record<string, unknown>,
  ) => (await t.harness.service.execute(operation, demo.people.admin, input)).body as T;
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
  /** A subrecipient's cases by process slug, read whole, each titled by the subrecipient. */
  async function casesOf(name: string) {
    const records = await run<{ items: { id: string; title: string; object_id: string }[] }>(
      "list-records",
      { object_id: t.harness.organization.partyObjectId, limit: 200 },
    );
    const party = records.items.filter((r) => r.title === name);
    expect(party).toHaveLength(1);
    const listed = await run<{ items: { id: string; title: string }[] }>("list-cases", {
      project_id: projectId,
      party_record_id: party[0]?.id,
    });
    expect(listed.items.map((c) => c.title)).toEqual([name, name]);
    const read = await Promise.all(
      listed.items.map((c) =>
        run<CaseDetail>("get-case", { project_id: projectId, case_id: c.id }),
      ),
    );
    const processes = await run<{ items: { id: string; slug: string }[] }>("list-processes", {
      project_id: projectId,
    });
    const slugOf = (id: string) => processes.items.find((p) => p.id === id)?.slug ?? id;
    return Object.fromEntries(read.map((c) => [slugOf(c.case.process_id), c]));
  }
  const requirement = (c: CaseDetail | undefined, id: string) =>
    c?.evaluation.requirements.find((r) => r.id === id);
  /** The monitoring level, as the site visit's reason names it: by a rule, or by none. */
  const level = (c: CaseDetail | undefined) => {
    const why = requirement(c, "site-visit")?.whyRequired ?? "";
    const found = /Monitoring level is (\w+): rule|so it is (\w+)\.$/.exec(why);
    return found?.[1] ?? found?.[2];
  };

  beforeAll(async () => {
    t = await testApp();
    const h = t.harness;
    h.useModel(t.profile.ports.model);
    const people = {
      admin: h.caller("admin"),
      requester: h.caller("requester"),
      reviewer: h.caller("reviewer"),
      approver: h.caller("approver"),
    };
    // As the demo's entry seeds: the notices held until the clock is back at now.
    const worker = h.service.worker({
      id: "demo-seed",
      concurrency: 8,
      hold: ["send-notification"],
    });
    demo = { service: h.service, storage: h.ports.ports.storage, worker, clock: h.clock, people };
    made.push(await seedSubrecipients(demo));
    h.clock.set(new Date());
    await drain(h);
    const projects = await run<{ items: { id: string; slug: string }[] }>("list-projects", {});
    projectId = projects.items.find((p) => p.slug === "subrecipients")?.id as string;
    documents.push(...(await documentCount()));
    made.push(await seedSubrecipients(demo));
  }, 600_000);
  afterAll(async () => {
    await t.close();
  });

  it("the demo seed's run twice yields one set", async () => {
    expect(made).toEqual([8, 0]);
    const cases = await run<{ total: number }>("list-cases", { project_id: projectId });
    expect(cases.total).toBe(8);
    expect(documents).toEqual([27, 27]);
    expect(await documentCount()).toEqual(documents);
    for (const name of [
      "Brindle Creek Food Pantry",
      "Marrow Hill Senior Services",
      "Ferncliff Housing Alliance",
      "Quillon County Youth Works",
    ])
      expect(Object.keys(await casesOf(name)).sort()).toEqual([
        "single-audit-follow-up",
        "subaward-monitoring",
      ]);
  });

  it("the demo seed sends only the notices a person would get today", async () => {
    const people = ["reviewer", "approver", "requester", "admin"] as const;
    const sent = await Promise.all(people.map((p) => t.harness.mailTo(p)));
    expect(Object.fromEntries(people.map((p, i) => [p, sent[i]?.length]))).toEqual({
      reviewer: 15,
      approver: 3,
      requester: 1,
      admin: 2,
    });
  });

  it("the agreement amount check raises a concern on Marrow Hill", async () => {
    const { "subaward-monitoring": subaward } = await casesOf("Marrow Hill Senior Services");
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
    const brindle = await casesOf("Brindle Creek Food Pantry");
    expect(level(brindle["subaward-monitoring"])).toBe("low");
    expect(requirement(brindle["subaward-monitoring"], "q1-reports")?.status).toBe("satisfied");
    expect(requirement(brindle["subaward-monitoring"], "q2-reports")).toMatchObject({
      status: "open",
      overdue: false,
    });
    expect(requirement(brindle["subaward-monitoring"], "desk-review")?.status).toBe(
      "not_applicable",
    );
    const exemption = requirement(brindle["single-audit-follow-up"], "exemption");
    expect(exemption?.status).toBe("satisfied");
    expect(exemption?.whyRequired).toMatch(/Federal expenditures is 410,000.*so it is no\.$/);
    expect(brindle["single-audit-follow-up"]?.case.final_state).toBe("approved");

    const marrow = await casesOf("Marrow Hill Senior Services");
    expect(level(marrow["subaward-monitoring"])).toBe("moderate");
    expect(requirement(marrow["subaward-monitoring"], "desk-review")).toMatchObject({
      status: "open",
      overdue: false,
    });
    expect(requirement(marrow["subaward-monitoring"], "desk-review")?.whyRequired).toMatch(
      /rule 10 matched/,
    );
    expect(requirement(marrow["subaward-monitoring"], "site-visit")?.status).toBe("not_applicable");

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
    ).toEqual([t.harness.people.requester.id]);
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
      /^It is due on \d{1,2} \w+ \d{4}, 6 months after Audit accepted\.$/,
    );
    const inAMonth = (Date.parse(decision?.dueOn ?? "") - Date.now()) / 86_400_000;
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
    const held = quillon["subaward-monitoring"]?.evaluation.conditions ?? [];
    expect(held.map((c) => [c.status, c.sentence])).toEqual([
      [
        "open",
        expect.stringMatching(
          /^Ada Approver set the condition Submit the single audit reporting package for the fiscal year ended \d{1,2} \w+ \d{4} on Enforcement review on .*\./,
        ),
      ],
    ]);
    expect(
      requirement(quillon["subaward-monitoring"], "enforcement-condition-1-verify")?.waitingOn,
    ).toEqual([t.harness.people.approver.id]);
  });
});
