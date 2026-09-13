import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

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
        { slug: "amount", label: "Amount", type: "currency" },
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
        values: { reason: "x", when: "tomorrow" },
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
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
});
