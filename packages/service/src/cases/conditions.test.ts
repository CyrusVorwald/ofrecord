import { cantDo } from "@ofrecord/engine";
import { htmlText } from "@ofrecord/ports/testing";
import type {
  AuditBundle,
  CaseDetail,
  HistoryEntryPublic,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { assemblePackage } from "../audit-package/job.ts";
import { rows } from "../session/index.ts";
import { parseCsv, uuidsIn } from "../testing/audit-scenario.ts";
import { createHarness, type Harness, hasDatabase, refusedWith } from "../testing/harness.ts";

/**
 * Conditions through the service (docs/process-definition.md, Conditions; docs/case-model.md,
 * Commands, `decide`): Legal review approves with a condition the requester provides and Legal
 * verifies, blocking the Approved milestone, or under a second Outcome the end of the case.
 */
describe.skipIf(!hasDatabase())("conditions", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let definition: ProcessDefinition;

  const hint = "Name what the vendor must send before the order goes out.";
  const text = "Provide the insurance certificate";
  const conditional = (r: Requirement): Requirement =>
    r.id === "legal"
      ? {
          ...r,
          outcomes: [
            { name: "Approve", effect: "satisfies" },
            {
              name: "Approve with conditions",
              effect: "satisfies_with_condition",
              condition: {
                text: hint,
                owner: { role: "Requester" },
                verifier: { role: "Legal" },
                blocks: { milestone: "approved" },
              },
            },
            {
              name: "Approve until closed",
              effect: "satisfies_with_condition",
              condition: {
                text: hint,
                owner: { role: "Requester" },
                verifier: { role: "Legal" },
                blocks: { closure: true },
              },
            },
            { name: "Return", effect: "returns", returns: ["documents"] },
          ],
        }
      : r;
  const caseOf = (caseId: string) =>
    h.run<CaseDetail>("get-case", "admin", { project_id: projectId, case_id: caseId });
  const statusOf = async (caseId: string, id: string) =>
    (await caseOf(caseId)).evaluation.requirements.find((r) => r.id === id)?.status;
  const withCondition = async (outcome = "Approve with conditions") => {
    const c = await h.submittedPurchase();
    await h.decide("reviewer", c.id, "budget", "Approve");
    await h.decide("reviewer", c.id, "legal", outcome, { condition_text: text });
    return c;
  };
  const provide = "legal-condition-1-provide";
  const verify = "legal-condition-1-verify";

  beforeAll(async () => {
    h = await createHarness();
    const purchase = await h.installPurchaseRequest();
    ({ projectId, processId } = purchase);
    const current = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    definition = {
      ...current.current_version.definition,
      requirements: current.current_version.definition.requirements.map(conditional),
    };
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition,
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("decide with a condition: refused without its text, confirmed, recorded, and the owner asked", async () => {
    const c = await h.submittedPurchase({ vendor: "Registry" });
    const input = {
      project_id: projectId,
      case_id: c.id,
      requirement_id: "legal",
      outcome: "Approve with conditions",
    };
    await expect(h.run("decide", "reviewer", input)).rejects.toSatisfy(
      refusedWith("condition-required"),
    );
    await expect(
      h.run("decide", "reviewer", { ...input, outcome: "Approve", condition_text: text }),
    ).rejects.toSatisfy(refusedWith("condition-unexpected"));
    const preview = await h.run<{ confirmation: string }>(
      "decide",
      "reviewer",
      { ...input, condition_text: text },
      { dryRun: true },
    );
    expect(preview.confirmation).toBe(
      "Approve with conditions satisfies Legal review and sets the condition Provide the insurance certificate. Waiting on you for Budget review and on Riley Requester for Provide the insurance certificate.",
    );
    const done = await h.run<CaseDetail>("decide", "reviewer", { ...input, condition_text: text });
    expect(done.evaluation.conditions).toEqual([
      {
        id: "legal-condition-1",
        text,
        requirementId: "legal",
        owner: "Riley Requester",
        // Read by the reviewer who set it and verifies it.
        verifier: "you",
        blocks: { milestone: "approved" },
        status: "open",
        sentence: expect.stringMatching(
          /^You set a condition on Legal review on .+: Provide the insurance certificate\. It blocks the Approved milestone until it is met\.$/,
        ),
      },
    ]);
    const stored = await h.sql("admin", (tx) =>
      rows<{ requirement_id: string; origin: string; name: string }>(
        tx,
        sql`SELECT requirement_id, origin, spec->>'name' AS name FROM case_requirements
             WHERE case_id = ${c.id} AND origin = 'condition' ORDER BY requirement_id`,
      ),
    );
    expect(stored).toEqual([
      { requirement_id: provide, origin: "condition", name: text },
      {
        requirement_id: verify,
        origin: "condition",
        name: `Confirm the condition was met: ${text}`,
      },
    ]);
    const history = await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
      project_id: projectId,
      case_id: c.id,
      limit: 100,
    });
    expect(history.items.at(-1)?.sentence).toBe(
      "Rowan Reviewer chose Approve with conditions on Legal review through the API: Provide the insurance certificate.",
    );
    const asked = await h.sql("system", (tx) =>
      rows<{ requirement_id: string; assignee_role: string | null; notices: number }>(
        tx,
        sql`SELECT cr.requirement_id, a.assignee_role,
                   (SELECT count(*)::int FROM notifications n WHERE n.assignment_id = a.id AND n.kind = 'assigned') AS notices
              FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${c.id} AND a.status = 'open' AND cr.origin = 'condition'`,
      ),
    );
    expect(asked).toEqual([{ requirement_id: provide, assignee_role: "Requester", notices: 1 }]);
    // Its email names it by the step it was set on, the condition's words after, never "Provide
    // the insurance certificate. is waiting on you." (clarity critique, requester).
    await h.drain();
    const mail = (await h.mailTo("requester")).filter((m) => m.text.includes(text)).at(-1);
    expect(mail?.text).toMatch(/^Condition on Legal review is waiting on you\.\n/);
    expect(mail?.text).not.toContain(`${text} is waiting on you`);
  });

  // "Can't do this?" raises an acknowledgement added like any step, so its id must fit the 64
  // characters an added step's id takes, though a Condition's step's id is 25 already (review 3).
  it("raises \"Can't do this?\" on a Condition's step, its notice reassigning that step", async () => {
    const c = await withCondition();
    await h.drain();
    const { link } = await h.linkFor("requester", provide);
    await h.service.emailCantDo(link, { reason: "The vendor is away." });
    const raised = await h.sql("system", (tx) =>
      rows<{ requirement_id: string }>(
        tx,
        sql`SELECT requirement_id FROM case_requirements
             WHERE case_id = ${c.id} AND requirement_id LIKE 'cant-%'`,
      ),
    );
    expect(raised).toHaveLength(1);
    expect(raised[0]?.requirement_id.length).toBeLessThanOrEqual(64);
    await h.drain();
    const told = (await h.mailTo("admin")).filter((m) => m.text.includes(cantDo.action(text)));
    expect(told).not.toEqual([]);
  });

  it("a closure condition, stored and reloaded, blocks the final milestone and close-case until verified", async () => {
    // The engine's rules (engine conditions.test.ts); here, that the stored condition Requirements
    // reload and are decided, and the projection follows.
    const c = await withCondition("Approve until closed");
    await h.decide("approver", c.id, "approval", "Approve");
    const waiting = await caseOf(c.id);
    expect(waiting.case.final_state).toBeNull();
    expect(waiting.evaluation.milestones.find((m) => m.id === "approved")?.blockedBy).toEqual([
      verify,
    ]);
    await expect(
      h.run("close-case", "admin", { project_id: projectId, case_id: c.id, reason: "Done." }),
    ).rejects.toSatisfy(refusedWith("close-blocked"));
    await h.decide("requester", c.id, provide, "Submit");
    const verified = await h.decide<CaseDetail>("reviewer", c.id, verify, "Accept");
    expect(verified.case.final_state).toBe("approved");
    expect(verified.evaluation.conditions?.[0]?.status).toBe("met");
  });

  it("an owner who submitted may not hand on its verification as an assignee", async () => {
    const c = await withCondition();
    await h.grantRole("reviewer", "Requester");
    const lee = await h.addMember("lee", "Lee Legal", "Legal");
    await h.decide("reviewer", c.id, provide, "Submit");
    const handOn = {
      project_id: projectId,
      case_id: c.id,
      requirement_id: verify,
      assignee_actor_ids: [lee.actor.id],
    };
    await expect(h.run("reassign", "reviewer", handOn)).rejects.toSatisfy(
      refusedWith("reassign-not-allowed"),
    );
    const actions = (
      await h.run<CaseDetail>("get-case", "reviewer", { project_id: projectId, case_id: c.id })
    ).evaluation.actions;
    expect(actions.some((a) => a.command === "reassign" && a.requirementId === verify)).toBe(false);
    await h.revokeGrants("reviewer", { role: "Requester" });
  });

  it("a return on the deciding requirement withdraws its open conditions", async () => {
    const c = await withCondition();
    await h.decide("reviewer", c.id, "legal", "Return", { rationale: "The quote expired." });
    expect(await statusOf(c.id, provide)).toBe("withdrawn");
    expect(await statusOf(c.id, verify)).toBe("withdrawn");
    expect((await caseOf(c.id)).evaluation.conditions?.[0]?.status).toBe("withdrawn");
    const assignments = await h.sql("admin", (tx) =>
      rows<{ status: string }>(
        tx,
        sql`SELECT a.status FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${c.id} AND cr.requirement_id = ${provide}`,
      ),
    );
    expect(assignments).toEqual([{ status: "cancelled" }]);
  });

  it("the audit package names the conditions created, with no bare id, and is deterministic", async () => {
    const c = await withCondition();
    const asOf = h.clock.now();
    const bundleOf = () =>
      h.sql("admin", (tx) => buildBundle(tx, { caseId: c.id, projectId, asOf }));
    const assemble = async () =>
      assemblePackage({
        bundle: await bundleOf(),
        formats: ["json", "pdf", "csv"],
        generatedAt: asOf,
        generatedBy: { actor_id: h.people.admin.id, display_name: "Avery Admin" },
        pdfRenderer: h.ports.staticPdf,
      });
    const first = await assemble();
    const second = await assemble();
    expect(second.packageJson).toBe(first.packageJson);
    expect(second.csv).toEqual(first.csv);
    expect(second.html).toBe(first.html);
    const lines = htmlText(first.html as string);
    const section = lines.slice(
      lines.findIndex((l) => l.includes("4. Decisions")),
      lines.findIndex((l) => l.includes("5. Evidence")),
    );
    expect(section.join(" ")).toContain(`Conditions created ${text}`);
    // Only the Case id, in each section's stamp, and the Decision ids are printed (docs/audit-package.md).
    const packaged = (JSON.parse(first.packageJson) as AuditBundle).cases[0];
    const decisionIds = new Set([packaged?.id, ...(packaged?.decisions ?? []).map((d) => d.id)]);
    expect(uuidsIn(section.join("\n")).filter((id) => !decisionIds.has(id))).toEqual([]);
    const requirements = lines.slice(lines.findIndex((l) => l.includes("9. Steps")));
    expect(requirements.join(" ")).toContain(`${text} Condition Mandatory Open`);
    const [header, ...decisions] = parseCsv(first.csv["csv/decisions.csv"] as string);
    const at = (name: string) => header?.indexOf(name) ?? -1;
    const legal = decisions.find((d) => d[at("outcome")] === "Approve with conditions");
    expect(legal?.[at("condition_requirement_names")]).toBe(
      `${text};Confirm the condition was met: ${text}`,
    );
    expect(legal?.[at("condition_requirement_ids")]).toBe(`${provide};${verify}`);
    const bundle = await bundleOf();
    expect(
      bundle.cases[0]?.decisions.find((d) => d.outcome === "Approve with conditions")
        ?.condition_requirement_ids,
    ).toEqual([provide, verify]);
  });
});
