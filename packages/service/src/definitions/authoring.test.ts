import { formChanges } from "@ofrecord/engine";
import { purchaseRequest } from "@ofrecord/engine/fixtures/purchase-request";
import type { FormSchema } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  readOneByOne,
} from "../testing/harness.ts";

/** Starting a process, the authoring index, and what each version records (wave 7, p2-authoring). */
describe.skipIf(!hasDatabase())("authoring: start, index, and versions", () => {
  let h: Harness;
  let project: string;
  let processId: string;
  let formId: string;
  type FormVersion = {
    id: string;
    version_number: number;
    changes: string[];
    reason: string | null;
    schema: FormSchema;
  };

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    project = installed.projectId;
    processId = installed.processId;
    formId = installed.formId;
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("a process from scratch (authoring A6)", () => {
    it("makes its own object, named by Name, and an intake form asking for Name, in one write", async () => {
      const created = await h.run<{ id: string; object_id: string; intake_form_slug: string }>(
        "create-process",
        "admin",
        { project_id: project, name: "Equipment loan", slug: "equipment-loan" },
      );
      expect(created.intake_form_slug).toBe("equipment-loan");
      const objects = await h.run<{
        items: { id: string; name: string; plural_name: string; slug: string }[];
      }>("list-objects", "admin", { project_id: project });
      const object = objects.items.find((o) => o.id === created.object_id);
      expect(object).toMatchObject({
        name: "Equipment loan",
        plural_name: "Equipment loans",
        slug: "equipment-loan",
      });
      const attributes = await h.run<{
        items: { slug: string; type: string; is_required: boolean }[];
      }>("list-attribute-definitions", "admin", { object_id: created.object_id });
      expect(attributes.items.map((a) => [a.slug, a.type, a.is_required])).toEqual([
        ["name", "text", true],
      ]);
      const forms = await h.run<{ items: { id: string; slug: string; name: string }[] }>(
        "list-forms",
        "admin",
        { project_id: project },
      );
      const form = forms.items.find((f) => f.slug === "equipment-loan");
      expect(form?.name).toBe("Equipment loan form");
      const got = await h.run<{ current_version: { schema: FormSchema } }>("get-form", "admin", {
        form_id: form?.id,
      });
      expect(got.current_version.schema.fields).toEqual([
        { slug: "name", label: "Name", type: "text", required: true, attribute: "name" },
      ]);
      // A first version taking that form in, and a step, saves: the form fills what it asks.
      const saved = await h.run<{ version_number: number }>("save-process-version", "admin", {
        project_id: project,
        process_id: created.id,
        definition: {
          schemaVersion: 2,
          name: "Equipment loan",
          intake: created.intake_form_slug,
          requirements: [
            {
              id: "approval",
              name: "Manager approval",
              kind: "approval",
              satisfiedBy: { any: true },
              assignment: { role: "Approver" },
            },
          ],
          milestones: [
            { id: "approved", name: "Approved", requires: ["approval"], final: "approved" },
          ],
        },
      });
      expect(saved.version_number).toBe(1);
    });

    type Created = { id: string; object_id: string; intake_form_slug: string };
    const objectSlug = async (id: string) =>
      (
        await h.run<{ items: { id: string; slug: string }[] }>("list-objects", "admin", {
          project_id: project,
        })
      ).items.find((o) => o.id === id)?.slug;

    it("numbers the object's and the form's slugs past those the project and the organization hold", async () => {
      // The project holds an object and a form of the slug, the organization another form.
      await h.run("create-object", "admin", {
        project_id: project,
        name: "Loan Z",
        plural_name: "Loan Zs",
        slug: "loan-z",
      });
      await h.run("create-form", "admin", { project_id: project, name: "Loan Z", slug: "loan-z" });
      await h.run("create-form", "admin", { name: "Loan Z org", slug: "loan-z-2" });
      const made = await h.run<Created>("create-process", "admin", {
        project_id: project,
        name: "Loan Z",
        slug: "loan-z",
      });
      expect(await objectSlug(made.object_id)).toBe("loan-z-2");
      // loan-z is the project's, loan-z-2 the organization's: the form takes the next.
      expect(made.intake_form_slug).toBe("loan-z-3");
      // A numbered slug stays within the limit, its base cut to fit.
      const long = `l${"o".repeat(99)}`;
      await h.run("create-form", "admin", { project_id: project, name: "Long", slug: long });
      const longer = await h.run<Created>("create-process", "admin", {
        project_id: project,
        name: "Long",
        slug: long,
      });
      expect(longer.intake_form_slug).toBe(`l${"o".repeat(97)}-2`);
      await expect(
        h.run("create-process", "requester", { project_id: project, name: "No", slug: "no" }),
      ).rejects.toSatisfy(isNotPermitted);
    });

    it("refuses a taken process slug, writing no object or form", async () => {
      const count = async () => {
        const objects = await h.run<{ items: unknown[] }>("list-objects", "admin", {
          project_id: project,
        });
        const forms = await h.run<{ items: unknown[] }>("list-forms", "admin", {
          project_id: project,
        });
        return [objects.items.length, forms.items.length];
      };
      const before = await count();
      await expect(
        h.run("create-process", "admin", {
          project_id: project,
          name: "Twice",
          slug: "equipment-loan",
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
      expect(await count()).toEqual(before);
    });

    it("never shares an object another write takes at the same time: one of them is refused", async () => {
      const results = await Promise.allSettled([
        h.run<Created>("create-process", "admin", {
          project_id: project,
          name: "Race",
          slug: "race",
        }),
        h.run<{ id: string }>("create-object", "admin", {
          project_id: project,
          name: "Race",
          plural_name: "Races",
          slug: "race",
        }),
      ]);
      const [process, object] = results;
      if (process.status === "fulfilled" && object.status === "fulfilled")
        expect(process.value.object_id).not.toBe(object.value.id);
      for (const r of results)
        if (r.status === "rejected") expect(isServiceError(r.reason, "conflict")).toBe(true);
    });
  });

  describe("templates before enabling (AU-12, authoring A2)", () => {
    it("lists each requirement's sentence and the reviews a fallback would cover", async () => {
      const { items } = await h.run<{
        items: {
          slug: string;
          requirement_sentences: string[];
          fallback_requirements: { name: string; role: string | null }[];
        }[];
      }>("list-templates", "admin", {});
      const purchase = items.find((t) => t.slug === "purchase-request");
      expect(purchase?.requirement_sentences.length).toBeGreaterThan(1);
      for (const s of purchase?.requirement_sentences ?? []) expect(s).toMatch(/^[A-Z].*\.$/);
      expect(purchase?.requirement_sentences.some((s) => s.includes("Procurement policy"))).toBe(
        true,
      );
      for (const t of items)
        for (const f of t.fallback_requirements) expect(f.name.length).toBeGreaterThan(0);
    });
  });

  describe("what a form version records (AU-10, AU-13)", () => {
    const fieldsOf = async () =>
      (await h.run<{ current_version: FormVersion }>("get-form", "admin", { form_id: formId }))
        .current_version;

    it("stores what it changed and why, and compares any two versions", async () => {
      const v1 = await fieldsOf();
      const schema = {
        ...v1.schema,
        fields: [...v1.schema.fields, { slug: "notes", label: "Notes", type: "text" as const }],
      };
      const v2 = await h.run<FormVersion>("save-form-version", "admin", {
        form_id: formId,
        schema,
        base_version_id: v1.id,
        reason: "  Ask for notes from the 2026 audit.  ",
      });
      expect(v2.changes).toEqual(formChanges(v1.schema, schema));
      expect(v2.changes).toContain("Notes added, text.");
      expect(v2.reason).toBe("Ask for notes from the 2026 audit.");
      const compared = await h.run<{ changes: string[] }>("compare-form-versions", "requester", {
        form_id: formId,
        from_version_id: v2.id,
        to_version_id: v1.id,
      });
      expect(compared.changes).toEqual(["Notes removed."]);
      const restored = await h.run<FormVersion>("save-form-version", "admin", {
        form_id: formId,
        schema: v1.schema,
        base_version_id: v2.id,
        restored_from_version_id: v1.id,
        reason: " ",
      });
      expect(restored.changes).toEqual(["Restored from version 1.", "Notes removed."]);
      expect(restored.reason).toBeNull();
    });

    it("refuses a reason over 500 characters at its field", async () => {
      const v = await fieldsOf();
      const long = h.run("save-form-version", "admin", {
        form_id: formId,
        schema: v.schema,
        reason: "x".repeat(501),
      });
      await expect(long).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
      await expect(long).rejects.toHaveProperty("details.issues", [
        expect.objectContaining({
          path: ["reason"],
          message: "A reason is at most 500 characters.",
        }),
      ]);
    });

    it("checks a draft's changes against its base, for a definer only", async () => {
      const v = await fieldsOf();
      const draft = {
        ...v.schema,
        fields: v.schema.fields.map((f, i) => (i === 0 ? { ...f, required: !f.required } : f)),
      };
      const checked = await h.run<{ changes: string[] }>("check-form", "admin", {
        form_id: formId,
        schema: draft,
        base_version_id: v.id,
      });
      expect(checked.changes).toEqual(formChanges(v.schema, draft));
      expect(checked.changes).toHaveLength(1);
      await expect(
        h.run("check-form", "requester", { form_id: formId, schema: draft }),
      ).rejects.toSatisfy(isNotPermitted);
    });

    it("names the processes that take the form in", async () => {
      const got = await h.run<{ used_by: { process_id: string; use: string; name: string }[] }>(
        "get-form",
        "requester",
        { form_id: formId },
      );
      expect(got.used_by).toEqual([
        expect.objectContaining({ process_id: processId, use: "intake", name: "Purchase request" }),
      ]);
    });
  });

  describe("why a process or policy version was published (AU-13)", () => {
    it("keeps a process version's reason with it and in its audit entry", async () => {
      const { items } = await h.run<{ items: { id: string }[] }>("list-process-versions", "admin", {
        project_id: project,
        process_id: processId,
      });
      const saved = await h.run<{ id: string; reason: string | null }>(
        "save-process-version",
        "admin",
        {
          project_id: project,
          process_id: processId,
          definition: { ...purchaseRequest, description: "Why kept." },
          base_version_id: items[0]?.id,
          reason: "Legal asked for a description.",
        },
      );
      expect(saved.reason).toBe("Legal asked for a description.");
      const [detail] = await h.auditDetails<{ reason?: string }>("process_version.saved", saved.id);
      expect(detail?.reason).toBe("Legal asked for a description.");
    });

    it("keeps a policy version's reason", async () => {
      const policy = await h.run<{ id: string }>("create-policy", "admin", {
        project_id: project,
        name: "Loan policy",
        slug: "loan-policy",
      });
      const version = await h.run<{ reason: string | null }>("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "Loans over 1,000 need approval.",
        effective_from: "2026-01-01",
        reason: "First text.",
      });
      expect(version.reason).toBe("First text.");
    });
  });

  describe("the authoring index (AU-5)", () => {
    type Summary = {
      kind: string;
      id: string;
      changed_at: string | null;
      changed_by_actor_id: string | null;
      used_by: { process_id: string; name: string }[];
      your_draft: boolean;
      citing_requirements: number;
      decisions: number;
    };
    it("says who published each, what uses a form, and a policy's citations and decisions", async () => {
      const started = await h.purchaseToApproval();
      await h.run("decide", "approver", {
        project_id: project,
        case_id: started.case.id,
        requirement_id: "approval",
        outcome: "Approve",
      });
      await h.run("save-unsent-text", "admin", {
        form_id: formId,
        place: "version",
        body: JSON.stringify({ base_version_id: null, value: { schemaVersion: 1, fields: [] } }),
      });
      const { items } = await h.run<{ items: Summary[] }>("list-definition-summaries", "admin", {
        project_id: project,
      });
      const process = items.find((s) => s.id === processId);
      expect(process?.kind).toBe("process");
      expect(process?.changed_by_actor_id).toBe(h.people.admin.id);
      expect(process?.changed_at).not.toBeNull();
      const form = items.find((s) => s.id === formId);
      expect(form?.used_by.map((u) => u.process_id)).toContain(processId);
      // The caller's own draft is said; no one else's ever is.
      expect(form?.your_draft).toBe(true);
      expect(process?.your_draft).toBe(false);
      await h.grantRole("reviewer", "Admin", null);
      const theirs = await h.run<{ items: Summary[] }>("list-definition-summaries", "reviewer", {
        project_id: project,
      });
      expect(theirs.items.find((s) => s.id === formId)?.your_draft).toBe(false);
      const policies = await h.run<{ items: { id: string; slug: string }[] }>(
        "list-policies",
        "admin",
        { project_id: project },
      );
      const delegation = policies.items.find((p) => p.slug === "delegation-of-authority");
      const summary = items.find((s) => s.id === delegation?.id);
      expect(summary?.citing_requirements).toBeGreaterThan(0);
      expect(summary?.decisions).toBeGreaterThan(0);
      // Processes, then forms, then policies, one row a page (quality schemas A-16).
      const read = await readOneByOne<Summary>(h, "list-definition-summaries", "admin", {
        project_id: project,
      });
      expect(read.pages).toBeGreaterThan(2);
      expect(read.byOne).toEqual(read.whole);
      const kinds = read.whole.map((s) => s.kind);
      expect(kinds).toEqual(
        [...kinds].sort(
          (a, b) =>
            ["process", "form", "policy"].indexOf(a) - ["process", "form", "policy"].indexOf(b),
        ),
      );
      await expect(
        h.run("list-definition-summaries", "requester", { project_id: project }),
      ).rejects.toSatisfy(isNotPermitted);
    });
  });
});
