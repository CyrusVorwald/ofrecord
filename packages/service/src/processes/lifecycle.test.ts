import {
  appliesToEveryCase,
  definitionChanges,
  refusals,
  restoredSentence,
  tryOutSummary,
  verify,
  watchStopped,
} from "@ofrecord/engine";
import {
  purchaseRequest,
  references,
  withRequirement,
} from "@ofrecord/engine/fixtures/purchase-request";
import type { ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  refusedWith,
} from "../testing/harness.ts";

/** Rename, archive, duplicate, restore and compare versions, and try a definition (wave 7, AU-1, AU-3, AU-4, AU-8). */
describe.skipIf(!hasDatabase())("the lifecycle of processes, forms, and policies", () => {
  let h: Harness;
  let project: string;
  let processId: string;
  let objectId: string;
  let formId: string;
  type Process = {
    id: string;
    name: string;
    slug: string;
    archived_at: string | null;
    current_version_id: string | null;
  };
  type Version = {
    id: string;
    version_number: number;
    changes: string[];
    definition: ProcessDefinition;
    restored_from_version_id: string | null;
    source: Record<string, unknown> | null;
  };
  const versions = async (id = processId) =>
    (
      await h.run<{ items: Version[] }>("list-process-versions", "admin", {
        project_id: project,
        process_id: id,
      })
    ).items;
  const at = (input: Record<string, unknown>) => ({
    project_id: project,
    process_id: processId,
    ...input,
  });

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    project = installed.projectId;
    processId = installed.processId;
    objectId = installed.objectId;
    formId = installed.formId;
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("restore and compare (AU-3)", () => {
    it("restores an earlier version as a new one that says so first, never rewriting history", async () => {
      const [v1] = await versions();
      const v2 = await h.run<Version>(
        "save-process-version",
        "admin",
        at({ definition: { ...purchaseRequest, description: "Second." } }),
      );
      const v3 = await h.run<Version>(
        "save-process-version",
        "admin",
        at({
          definition: v1?.definition,
          base_version_id: v2.id,
          restored_from_version_id: v1?.id,
        }),
      );
      expect(v3.version_number).toBe(3);
      expect(v3.restored_from_version_id).toBe(v1?.id);
      expect(v3.changes[0]).toBe(restoredSentence(1));
      // The earlier versions are as they were.
      const listed = await versions();
      expect(listed.map((v) => v.version_number)).toEqual([3, 2, 1]);
      expect(listed.find((v) => v.id === v1?.id)?.restored_from_version_id).toBeNull();
    });

    it("refuses a restore from another process's version", async () => {
      const other = await h.run<Process>(
        "duplicate-process",
        "admin",
        at({ name: "Other purchase", slug: "other-purchase" }),
      );
      const [theirs] = await versions(other.id);
      await expect(
        h.run(
          "save-process-version",
          "admin",
          at({ definition: purchaseRequest, restored_from_version_id: theirs?.id }),
        ),
      ).rejects.toSatisfy(isNotFound);
    });

    it("compares any two versions of the process in sentences, to any reader", async () => {
      const [v3, v2] = await versions();
      const compared = await h.run<{ changes: string[] }>(
        "compare-process-versions",
        "requester",
        at({ from_version_id: v2?.id, to_version_id: v3?.id }),
      );
      const described = { ...purchaseRequest, description: "Changed." };
      expect(compared.changes).toContain(
        definitionChanges(purchaseRequest, described, references)[0],
      );
      const same = await h.run<{ changes: string[] }>(
        "compare-process-versions",
        "requester",
        at({ from_version_id: v3?.id, to_version_id: v3?.id }),
      );
      expect(same.changes).toEqual([]);
    });
  });

  describe("rename, archive, restore, duplicate (AU-4)", () => {
    it("renames a process, its slug and its versions kept, and audits it", async () => {
      const before = await versions();
      const renamed = await h.run<Process>("rename-process", "admin", at({ name: "Purchases" }));
      expect(renamed).toMatchObject({ name: "Purchases", slug: "purchase-request" });
      expect((await versions()).map((v) => v.definition.name)).toEqual(
        before.map((v) => v.definition.name),
      );
      expect(await h.auditDetails("definition.updated", processId)).toEqual([
        expect.objectContaining({
          definition: "process",
          name: "Purchases",
          from: "Purchase request",
        }),
      ]);
      await expect(h.run("rename-process", "requester", at({ name: "Mine" }))).rejects.toSatisfy(
        isNotPermitted,
      );
      // The check and the next version speak the new name (review S7).
      const checked = await h.run<{ findings: { message: string }[] }>("check-process", "admin", {
        project_id: project,
        object_id: objectId,
        process_id: processId,
        definition: { ...purchaseRequest, intake: "no-such-form" },
      });
      // The engine's finding over the definition under its new name.
      const renamedDefinition = { ...purchaseRequest, name: "Purchases", intake: "no-such-form" };
      const unknown = verify(renamedDefinition, references).findings.find(
        (f) => f.code === "unknown-reference",
      );
      expect(checked.findings.map((f) => f.message)).toContain(unknown?.message);
      const saved = await h.run<Version>(
        "save-process-version",
        "admin",
        at({ definition: purchaseRequest }),
      );
      expect(saved.definition.name).toBe("Purchases");
      await h.run("rename-process", "admin", at({ name: "Purchase request" }));
    });

    it("archives a process: no case starts and no version saves, open cases run on, and restore brings it back", async () => {
      const open = await h.submittedPurchase();
      const archived = await h.run<Process & { archived_by_actor_id: string | null }>(
        "archive-process",
        "admin",
        at({}),
      );
      expect(archived.archived_at).not.toBeNull();
      // Who archived it, which the page says (review S9).
      expect(archived.archived_by_actor_id).toBe(h.people.admin.id);
      // Again changes nothing.
      expect((await h.run<Process>("archive-process", "admin", at({}))).archived_at).toBe(
        archived.archived_at,
      );
      await expect(h.startPurchase({ amount: "100" })).rejects.toSatisfy(
        refusedWith("process-archived"),
      );
      await expect(
        h.run("save-process-version", "admin", at({ definition: purchaseRequest })),
      ).rejects.toSatisfy(refusedWith("process-archived"));
      const startable = await h.run<{ items: Process[] }>("list-processes", "requester", {
        project_id: project,
        startable: true,
      });
      expect(startable.items.map((p) => p.id)).not.toContain(processId);
      // The open case is decided as before.
      await h.decide("reviewer", open.id, "budget", "Approve");
      const restored = await h.run<Process & { archived_by_actor_id: string | null }>(
        "restore-process",
        "admin",
        at({}),
      );
      expect(restored).toMatchObject({ archived_at: null, archived_by_actor_id: null });
      await h.startPurchase({ amount: "100" });
    });

    it("duplicates a process: version 1 copies the current definition under the new name, with its own attributes", async () => {
      await h.run("create-attribute", "admin", {
        process_id: processId,
        name: "Cost centre",
        slug: "cost-centre",
        type: "text",
      });
      const copy = await h.run<Process>(
        "duplicate-process",
        "admin",
        at({ name: "Copy of purchase request", slug: "purchase-request-copy" }),
      );
      expect(copy).toMatchObject({
        name: "Copy of purchase request",
        slug: "purchase-request-copy",
      });
      const [first] = await versions(copy.id);
      const [current] = await versions();
      expect(first?.version_number).toBe(1);
      expect(first?.definition).toEqual({
        ...current?.definition,
        name: "Copy of purchase request",
      });
      expect(first?.source).toEqual({
        kind: "copy",
        process_id: processId,
        version_number: current?.version_number,
      });
      const own = await h.run<{ items: { slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        {
          process_id: copy.id,
        },
      );
      expect(own.items.map((a) => a.slug)).toEqual(["cost-centre"]);
      await expect(
        h.run("duplicate-process", "admin", at({ name: "Again", slug: "purchase-request-copy" })),
      ).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
    });

    it("refuses to archive a form a current process takes in, naming it, and archives one no process uses", async () => {
      await expect(h.run("archive-form", "admin", { form_id: formId })).rejects.toSatisfy(
        refusedWith("form-in-use"),
      );
      const spare = await h.run<{ form: { id: string } }>("create-form", "admin", {
        project_id: project,
        name: "Spare",
        slug: "spare",
      });
      const archived = await h.run<{ archived_at: string | null }>("archive-form", "admin", {
        form_id: spare.form.id,
      });
      expect(archived.archived_at).not.toBeNull();
      const renamed = await h.run<{ name: string; archived_at: string | null }>(
        "restore-form",
        "admin",
        { form_id: spare.form.id },
      );
      expect(renamed.archived_at).toBeNull();
      expect(
        (
          await h.run<{ name: string }>("rename-form", "admin", {
            form_id: spare.form.id,
            name: "Kept",
          })
        ).name,
      ).toBe("Kept");
    });

    it("refuses to archive a policy a current requirement cites, naming each, and restores one", async () => {
      const policies = await h.run<{ items: { id: string; slug: string }[] }>(
        "list-policies",
        "admin",
        { project_id: project },
      );
      const cited = policies.items.find((p) => p.slug === "procurement-policy");
      const refused = await h
        .run("archive-policy", "admin", { policy_id: cited?.id })
        .catch((e: unknown) => e);
      expect(refusedWith("policy-in-use")(refused)).toBe(true);
      const own = await h.run<{ id: string }>("create-policy", "admin", {
        project_id: project,
        name: "Spare policy",
        slug: "spare-policy",
      });
      await h.run("archive-policy", "admin", { policy_id: own.id });
      const back = await h.run<{ archived_at: string | null }>("restore-policy", "admin", {
        policy_id: own.id,
      });
      expect(back.archived_at).toBeNull();
      expect(
        (
          await h.run<{ name: string }>("rename-policy", "admin", {
            policy_id: own.id,
            name: "Kept policy",
          })
        ).name,
      ).toBe("Kept policy");
    });

    it("records a form and a policy version restored from an earlier one", async () => {
      const form = await h.run<{ items: { id: string; schema: unknown }[] }>(
        "list-form-versions",
        "admin",
        { form_id: formId },
      );
      const [v1] = form.items;
      const saved = await h.run<{ restored_from_version_id: string | null }>(
        "save-form-version",
        "admin",
        { form_id: formId, schema: v1?.schema, restored_from_version_id: v1?.id },
      );
      expect(saved.restored_from_version_id).toBe(v1?.id);
      const policy = await h.run<{ id: string }>("create-policy", "admin", {
        project_id: project,
        name: "Restored policy",
        slug: "restored-policy",
      });
      const first = await h.run<{ id: string }>("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "One.",
        effective_from: "2026-01-01",
      });
      await h.run("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "Two.",
        effective_from: "2026-02-01",
      });
      const third = await h.run<{ text: string; restored_from_version_id: string | null }>(
        "save-policy-version",
        "admin",
        {
          policy_id: policy.id,
          text: "One.",
          effective_from: "2026-03-01",
          restored_from_version_id: first.id,
        },
      );
      expect(third).toMatchObject({ text: "One.", restored_from_version_id: first.id });
    });
  });

  describe("what stays consistent around an archive (review B1 to S4)", () => {
    it("brings a process back only once the form it takes in is back, and starts no case through an archived form", async () => {
      const intake = await h.run<{ form: { id: string } }>("create-form", "admin", {
        project_id: project,
        name: "Separate intake",
        slug: "separate-intake",
        // It fills Amount, which Legal review's condition reads (authoring B2).
        schema: {
          schemaVersion: 1,
          fields: [
            { slug: "note", label: "Note", type: "text" },
            {
              slug: "amount",
              label: "Amount",
              type: "currency",
              currency: "USD",
              attribute: "amount",
            },
          ],
        },
      });
      const separate = await h.run<Process>(
        "duplicate-process",
        "admin",
        at({ name: "Separate", slug: "separate" }),
      );
      const [first] = await versions(separate.id);
      const own = { project_id: project, process_id: separate.id };
      await h.reviseProcess((definition) => ({ ...definition, intake: "separate-intake" }), {
        projectId: project,
        processId: separate.id,
      });
      await h.run("archive-process", "admin", own);
      // The only user is archived, so the form may be archived too.
      await h.run("archive-form", "admin", { form_id: intake.form.id });
      const refused = await h.run("restore-process", "admin", own).catch((e: unknown) => e);
      expect(refusedWith("form-archived")(refused)).toBe(true);
      expect((refused as Error).message).toBe(
        refusals.namesArchived("Separate", [{ kind: "form", name: "Separate intake" }]).message,
      );
      await h.run("restore-form", "admin", { form_id: intake.form.id });
      await h.run("restore-process", "admin", own);
      // An archived intake form takes no case in, and verification says it is archived.
      await h.run("archive-process", "admin", own);
      await h.sql("system", (tx) =>
        tx.execute(sql`UPDATE forms SET archived_at = now() WHERE slug = 'separate-intake'`),
      );
      await h.sql("system", (tx) =>
        tx.execute(sql`UPDATE processes SET archived_at = NULL WHERE id = ${separate.id}`),
      );
      await expect(
        h.run("start-case", "requester", { ...own, intake_values: {} }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
      const blocked = await h
        .run("save-process-version", "admin", {
          ...own,
          definition: { ...first?.definition, intake: "separate-intake" },
        })
        .catch((e: unknown) => e as { details?: { report?: { findings: { message: string }[] } } });
      // The engine's finding over a definition naming an archived form.
      const archivedIntake = verify(
        { ...purchaseRequest, name: "Separate", intake: "separate-intake" },
        { ...references, archived: ["separate-intake"] },
      ).findings.find((f) => f.code === "unknown-reference");
      expect(
        (
          blocked as { details: { report: { findings: { message: string }[] } } }
        ).details.report.findings.map((f) => f.message),
      ).toContain(archivedIntake?.message);
      // A copy would name the archived form too, so none is made.
      await expect(
        h.run("duplicate-process", "admin", { ...own, name: "Copy", slug: "separate-copy" }),
      ).rejects.toSatisfy(refusedWith("blocking-findings"));
    });

    it("brings a process back only once the policy it cites is back", async () => {
      const policy = await h.run<{ id: string }>("create-policy", "admin", {
        project_id: project,
        name: "Travel rule",
        slug: "travel-rule",
      });
      await h.run("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "Book economy.",
        effective_from: "2026-01-01",
      });
      const citing = await h.run<Process>(
        "duplicate-process",
        "admin",
        at({ name: "Citing", slug: "citing" }),
      );
      const own = { project_id: project, process_id: citing.id };
      await h.reviseProcess(
        (definition) => ({
          ...definition,
          requirements: definition.requirements.map((r) =>
            r.id === "approval" ? { ...r, cites: [...(r.cites ?? []), "travel-rule"] } : r,
          ),
        }),
        { projectId: project, processId: citing.id },
      );
      await h.run("archive-process", "admin", own);
      await h.run("archive-policy", "admin", { policy_id: policy.id });
      await expect(h.run("restore-process", "admin", own)).rejects.toSatisfy(
        refusedWith("policy-archived"),
      );
      await h.run("restore-policy", "admin", { policy_id: policy.id });
      await h.run("restore-process", "admin", own);
    });

    it("refuses a version of an archived form or policy, under the lock, through the API too", async () => {
      const form = await h.run<{ form: { id: string } }>("create-form", "admin", {
        project_id: project,
        name: "Retired",
        slug: "retired",
      });
      await h.run("archive-form", "admin", { form_id: form.form.id });
      await expect(
        h.run("save-form-version", "admin", {
          form_id: form.form.id,
          schema: { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] },
        }),
      ).rejects.toSatisfy(refusedWith("form-archived"));
      const policy = await h.run<{ id: string }>("create-policy", "admin", {
        project_id: project,
        name: "Retired policy",
        slug: "retired-policy",
      });
      await h.run("archive-policy", "admin", { policy_id: policy.id });
      await expect(
        h.run("save-policy-version", "admin", {
          policy_id: policy.id,
          text: "Now.",
          effective_from: "2026-10-01",
        }),
      ).rejects.toSatisfy(refusedWith("policy-archived"));
    });

    it("never leaves a current version naming an archived form when a save and an archive race", async () => {
      for (let round = 0; round < 3; round++) {
        const slug = `raced-${round}`;
        const form = await h.run<{ form: { id: string } }>("create-form", "admin", {
          project_id: project,
          name: `Raced ${round}`,
          slug,
          schema: { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] },
        });
        const [current] = await versions();
        await Promise.allSettled([
          h.run(
            "save-process-version",
            "admin",
            at({ definition: { ...current?.definition, intake: slug } }),
          ),
          h.run("archive-form", "admin", { form_id: form.form.id }),
        ]);
        const [after] = await versions();
        const archived = await h.sql("system", (tx) =>
          tx.execute(
            sql`SELECT archived_at IS NOT NULL AS a FROM forms WHERE id = ${form.form.id}`,
          ),
        );
        const isArchived = (archived.rows[0] as { a: boolean }).a;
        expect(isArchived && after?.definition.intake === slug).toBe(false);
        // Back to the purchase request's own intake for the next round.
        if (after?.definition.intake === slug)
          await h.run("save-process-version", "admin", at({ definition: current?.definition }));
      }
    });

    it("tells those who manage the project at once when the process its audit watch starts is archived", async () => {
      const other = await h.run<{ id: string }>("create-project", "admin", {
        name: `Watched ${Date.now()}`,
      });
      // The watch reads the subawards the monitoring template installs.
      await h.enable("subaward-monitoring", other.id);
      const enabled = await h.enable("single-audit-follow-up", other.id);
      await h.run("update-project-audit-watch", "admin", {
        project_id: other.id,
        audit_watch: { process_id: enabled.process.id, starts_cases: true },
      });
      await h.run("archive-process", "admin", {
        project_id: other.id,
        process_id: enabled.process.id,
      });
      const told = await h.sql("system", (tx) =>
        tx.execute(
          sql`SELECT detail->>'said' AS said FROM notifications WHERE project_id = ${other.id} AND kind = 'job_failed'`,
        ),
      );
      expect((told.rows as { said: string }[]).map((r) => r.said)).toContain(
        watchStopped("Single audit follow-up"),
      );
    });
  });

  describe("replay over closed cases (AU-1, backlog row 53)", () => {
    it("says which closed cases a draft would no longer have needed a requirement on, writing nothing", async () => {
      for (const _ of [1, 2]) {
        const c = await h.purchaseToApproval();
        await h.decide("approver", c.case.id, "approval", "Approve");
      }
      const higher = withRequirement("legal", {
        appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 50000 }] }] },
      });
      const replayed = await h.run<{
        cases: number;
        changes: {
          requirement_id: string;
          kind: string;
          sentence: string;
          cases: { number: number }[];
        }[];
        summary: string;
      }>("replay-process", "admin", at({ definition: higher }));
      expect(replayed.cases).toBeGreaterThanOrEqual(2);
      const legal = replayed.changes.find(
        (c) => c.requirement_id === "legal" && c.kind === "removed",
      );
      expect(legal?.sentence).toMatch(/would no longer have needed Legal review\.$/);
      expect(legal?.cases.length).toBeGreaterThanOrEqual(2);
      await expect(
        h.run("replay-process", "requester", at({ definition: higher })),
      ).rejects.toSatisfy(isNotPermitted);
    });
  });

  describe("who is asked (AU-8)", () => {
    it("answers each role's people in the project, and counts them against separation of duties", async () => {
      const checked = await h.run<{
        role_holders: Record<string, string[]>;
        findings: { code: string; message: string }[];
      }>("check-process", "admin", {
        project_id: project,
        object_id: objectId,
        process_id: processId,
        definition: purchaseRequest,
      });
      expect(checked.role_holders.Finance).toEqual([h.people.reviewer.id]);
      expect(checked.role_holders.Approver).toEqual([h.people.approver.id]);
      expect(checked.findings.map((f) => f.code)).not.toContain("sod-unverified");
      expect(checked.findings.map((f) => f.code)).not.toContain("fallback-missing");
      await expect(
        h.run("check-process", "requester", {
          project_id: project,
          object_id: objectId,
          definition: purchaseRequest,
        }),
      ).rejects.toSatisfy(isNotPermitted);
    });
  });

  describe("try a definition (AU-1)", () => {
    /**
     * Every table's rows, each counted on its own (review S5), so a write in one and a delete in
     * another never cancel out; the change feed (`events`) among them, so no event was emitted.
     */
    const written = () =>
      h.sql("system", async (tx) => {
        const tables = await tx.execute(
          sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
        );
        const counts: Record<string, number> = {};
        for (const { table_name } of tables.rows as { table_name: string }[]) {
          const n = await tx.execute(sql.raw(`SELECT count(*)::int AS n FROM "${table_name}"`));
          counts[table_name] = Number((n.rows[0] as { n: number }).n);
        }
        return counts;
      });
    type Tried = {
      requirements: {
        id: string;
        status: string;
        applies: boolean;
        why: string;
        asked: string[];
      }[];
      checks: string[];
      summary: string;
    };

    it("tries sample facts: which requirements apply and why, whom each asks, writing nothing", async () => {
      const lower = withRequirement("legal", {
        appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 10000 }] }] },
      });
      const before = await written();
      const tried = await h.run<Tried>("try-process", "admin", {
        project_id: project,
        object_id: objectId,
        process_id: processId,
        definition: lower,
        values: { amount: { amount: "12000", currency: "USD" }, vendor: "Northwind" },
      });
      const legal = tried.requirements.find((r) => r.id === "legal");
      expect(legal?.applies).toBe(true);
      // An amount exact with its currency's decimals and code (I18-2), through engineContext.
      expect(legal?.why).toContain("Amount is 12,000.00 USD");
      // Who holds Finance and reads every case.
      expect(tried.requirements.find((r) => r.id === "budget")?.asked).toEqual([
        h.people.reviewer.id,
      ]);
      // Why each applies and the summary, in the engine's words.
      expect(tried.requirements.find((r) => r.id === "documents")).toMatchObject({
        applies: true,
        why: appliesToEveryCase("Quote", []),
      });
      expect(tried.requirements.map((r) => r.applies)).toEqual([true, true, true, true]);
      expect(tried.summary).toBe(tryOutSummary(4, 4));
      expect(await written()).toEqual(before);
    });

    it("answers a sample value's problem at its field", async () => {
      await expect(
        h.run("try-process", "admin", {
          project_id: project,
          object_id: objectId,
          definition: purchaseRequest,
          values: { amount: "lots" },
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    });

    it("tries a case of the process, keeping its decisions, writing nothing", async () => {
      const c = await h.submittedPurchase();
      const before = await written();
      const tried = await h.run<Tried>("try-process", "admin", {
        project_id: project,
        object_id: objectId,
        process_id: processId,
        definition: purchaseRequest,
        case_id: c.id,
      });
      expect(tried.requirements.find((r) => r.id === "documents")?.status).toBe("satisfied");
      expect(await written()).toEqual(before);
      await expect(
        h.run("try-process", "requester", {
          project_id: project,
          object_id: objectId,
          process_id: processId,
          definition: purchaseRequest,
          case_id: c.id,
        }),
      ).rejects.toSatisfy(isNotPermitted);
    });
  });
});
