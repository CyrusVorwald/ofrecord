import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { checkFormValues } from "./index.ts";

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

    const response = await h.run<{ id: string; values: Record<string, unknown>; channel: string }>(
      "submit-form",
      "requester",
      {
        form_id: created.form.id,
        project_id: h.organization.projectId,
        values: {
          reason: "New laptops",
          amount: { amount: "1200", currency: "USD" },
          when: "2026-06-01",
        },
      },
    );
    expect(response.values).toEqual({
      reason: "New laptops",
      amount: { amount: "1200", currency: "USD" },
      when: "2026-06-01",
    });
    expect(response.channel).toBe("test");
    const fetched = await h.run<{ id: string }>("get-form-response", "reviewer", {
      form_response_id: response.id,
    });
    expect(fetched.id).toBe(response.id);

    await expect(
      h.run("submit-form", "requester", {
        form_id: created.form.id,
        project_id: h.organization.projectId,
        values: { amount: { amount: "1", currency: "USD" } },
      }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && /Reason is required/.test(e.message),
    );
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
      h.run("submit-form", "requester", {
        form_id: created.form.id,
        project_id: h.organization.projectId,
        values: { reason: "x", extra: 1 },
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(
      h.run("create-form", "requester", { name: "Org form", slug: "org-form" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
  });

  it("answers a taken slug at the slug, and saves no form in an archived project", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Form shop" });
    const create = (slug: string) =>
      h.run<{ form: { id: string } }>("create-form", "admin", {
        project_id: project.id,
        name: "Intake",
        slug,
      });
    const { form } = await create("intake");
    await expect(create("intake")).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        JSON.stringify(e.details.issues) ===
          JSON.stringify([
            { path: ["slug"], message: "Another form in this project has the slug intake." },
          ]),
    );
    const org = () => h.run("create-form", "admin", { name: "Shared", slug: "shared-intake" });
    await org();
    await expect(org()).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        e.message === "Another form in the organization has the slug shared-intake.",
    );
    await h.run("archive-project", "admin", { project_id: project.id });
    const archived = (e: unknown) =>
      isServiceError(e, "refused") &&
      (e.details.refusal as { code: string }).code === "project-archived";
    await expect(create("second")).rejects.toSatisfy(archived);
    await expect(
      h.run("save-form-version", "admin", {
        form_id: form.id,
        schema: { schemaVersion: 1, fields: [{ slug: "why", label: "Why", type: "text" }] },
      }),
    ).rejects.toSatisfy(archived);
  });
});
