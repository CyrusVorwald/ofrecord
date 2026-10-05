import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { checkFormValues, findIntakeForm } from "./index.ts";

describe("a required field left empty", () => {
  const schema = {
    schemaVersion: 1 as const,
    fields: [
      {
        slug: "amount",
        label: "Amount",
        type: "currency" as const,
        currency: "USD",
        required: true,
      },
      { slug: "vendor", label: "Vendor", type: "text" as const, required: true },
      {
        slug: "areas",
        label: "Areas",
        type: "multi_select" as const,
        required: true,
        options: [{ id: "a", label: "A" }],
      },
    ],
  };
  const issues = (values: Record<string, unknown>) =>
    checkFormValues(schema, values, "values").issues.map((i) => i.message);
  const required = ["Amount is required.", "Vendor is required.", "Areas is required."];

  it("is required, whether missing, blank, or an amount without one", () => {
    expect(issues({})).toEqual(required);
    for (const blank of ["", " "]) {
      expect(
        issues({ amount: { amount: blank, currency: "USD" }, vendor: blank, areas: [] }),
      ).toEqual(required);
      expect(
        issues({ amount: { amount: blank }, vendor: "V", areas: [{ option_id: "a" }] }),
      ).toEqual(["Amount is required."]);
    }
    expect(
      issues({ amount: { currency: "USD" }, vendor: "V", areas: [{ option_id: "a" }] }),
    ).toEqual(["Amount is required."]);
  });

  it("names a field the form lacks, and a list field given one value", () => {
    const filled = { amount: { amount: "1", currency: "USD" }, vendor: "V" };
    expect(
      checkFormValues(schema, { ...filled, areas: [{ option_id: "a" }], extra: 1 }, "values")
        .issues,
    ).toEqual([{ path: ["values", "extra"], message: "The form has no field named extra." }]);
    expect(checkFormValues(schema, { ...filled, areas: "a" }, "values").issues).toEqual([
      { path: ["values", "areas"], message: "Areas takes a list of options." },
    ]);
  });
});

describe.skipIf(!hasDatabase())("form operations", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("creates, versions, lists, and answers a form", async () => {
    const schema = {
      schemaVersion: 1,
      fields: [
        { slug: "reason", label: "Reason", type: "text", required: true },
        { slug: "amount", label: "Amount", type: "currency", currency: "USD" },
        { slug: "when", label: "When", type: "date" },
      ],
    };
    const created = await h.run<{
      form: { id: string; current_version_id: string };
      current_version: { version_number: number };
    }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Intake",
      slug: "intake",
      schema,
    });
    expect(created.current_version?.version_number).toBe(1);
    const v2 = await h.run<{ version_number: number }>("save-form-version", "admin", {
      form_id: created.form.id,
      schema: {
        ...schema,
        fields: [...schema.fields, { slug: "notes", label: "Notes", type: "text" }],
      },
    });
    expect(v2.version_number).toBe(2);
    const got = await h.run<{
      form: { current_version_id: string };
      current_version: { version_number: number };
    }>("get-form", "requester", {
      form_id: created.form.id,
    });
    expect(got.current_version?.version_number).toBe(2);
    const list = await h.run<{ items: { slug: string }[] }>("list-forms", "requester", {
      project_id: h.organization.projectId,
    });
    expect(list.items.map((f) => f.slug)).toContain("intake");

    const response = await h.run<{
      id: string;
      values: Record<string, unknown>;
      channel: string;
      form_version_id: string;
    }>("submit-form", "requester", {
      form_id: created.form.id,
      project_id: h.organization.projectId,
      values: {
        reason: "New laptops",
        amount: { amount: "1200", currency: "USD" },
        when: "2026-06-01",
      },
    });
    expect(response.values).toEqual({
      reason: "New laptops",
      amount: { amount: "1200", currency: "USD" },
      when: "2026-06-01",
    });
    expect(response.channel).toBe("test");
    expect(response.form_version_id).toBe(got.form.current_version_id);
    const fetched = await h.run<{ id: string }>("get-form-response", "reviewer", {
      form_response_id: response.id,
    });
    expect(fetched.id).toBe(response.id);

    await expect(
      h.run("submit-form", "requester", {
        form_id: created.form.id,
        project_id: h.organization.projectId,
        values: { when: "tomorrow", amount: { amount: "1", currency: "USD" } },
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        JSON.stringify(e.details.issues) ===
          JSON.stringify([
            { path: ["values", "reason"], message: "Reason is required." },
            { path: ["values", "when"], message: "When must be a date." },
          ]),
    );
    await expect(
      h.run("create-form", "requester", { name: "Org form", slug: "org-form" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
  });

  it("takes a response only in its own project and only to a form with a version", async () => {
    const schema = { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] };
    const make = (slug: string, project_id?: string, withSchema = true) =>
      h.run<{ form: { id: string } }>("create-form", "admin", {
        ...(project_id ? { project_id } : {}),
        name: slug,
        slug,
        ...(withSchema ? { schema } : {}),
      });
    const projectId = h.organization.projectId;
    await make("shared");
    const own = await make("shared", projectId);
    const found = await h.sql("admin", (tx) => findIntakeForm(tx, projectId, "shared"));
    expect(found?.id).toBe(own.form.id);

    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Travel" });
    await expect(
      h.run("submit-form", "admin", { form_id: own.form.id, project_id: other.id, values: {} }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    const empty = await make("empty", projectId, false);
    await expect(
      h.run("submit-form", "admin", { form_id: empty.form.id, project_id: projectId, values: {} }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "The form has no version to respond to.",
    );
  });

  it("numbers versions saved at once one after the other", async () => {
    const schema = { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] };
    const created = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Racing",
      slug: "racing",
      schema,
    });
    const save = () =>
      h.run<{ version_number: number }>("save-form-version", "admin", {
        form_id: created.form.id,
        schema,
      });
    const saved = await Promise.all([save(), save(), save(), save()]);
    expect(saved.map((v) => v.version_number).sort()).toEqual([2, 3, 4, 5]);
  });
});
