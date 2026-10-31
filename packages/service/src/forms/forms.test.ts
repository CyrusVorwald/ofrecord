import { FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  refusedWith,
} from "../testing/harness.ts";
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
  // The shared value checks word each issue, and their own tests pin the words: here, where each
  // lands.
  const issues = (values: Record<string, unknown>) =>
    checkFormValues(schema, values, "values").issues.map((i) => i.path);
  const required = [
    ["values", "amount"],
    ["values", "vendor"],
    ["values", "areas"],
  ];

  it("is required, whether missing, blank, or an amount without one", () => {
    expect(issues({})).toEqual(required);
    for (const blank of ["", " "]) {
      expect(
        issues({ amount: { amount: blank, currency: "USD" }, vendor: blank, areas: [] }),
      ).toEqual(required);
      expect(
        issues({ amount: { amount: blank }, vendor: "V", areas: [{ option_id: "a" }] }),
      ).toEqual([["values", "amount"]]);
    }
    expect(
      issues({ amount: { currency: "USD" }, vendor: "V", areas: [{ option_id: "a" }] }),
    ).toEqual([["values", "amount"]]);
  });

  it("names a field the form lacks, and a list field given one value", () => {
    const filled = { amount: { amount: "1", currency: "USD" }, vendor: "V" };
    const paths = (values: Record<string, unknown>) =>
      checkFormValues(schema, values, "values").issues.map((i) => i.path);
    expect(paths({ ...filled, areas: [{ option_id: "a" }], extra: 1 })).toEqual([
      ["values", "extra"],
    ]);
    expect(paths({ ...filled, areas: "a" })).toEqual([["values", "areas"]]);
  });
});

describe.skipIf(!hasDatabase())("form operations", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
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
    expect(response.channel).toBe("api");
    expect(response.form_version_id).toBe(got.form.current_version_id);
    const fetched = await h.run<{ id: string; values: unknown; form_version_id: string }>(
      "get-form-response",
      "reviewer",
      { form_response_id: response.id },
    );
    expect(fetched).toMatchObject({
      id: response.id,
      values: response.values,
      form_version_id: got.form.current_version_id,
    });

    const unfilledValues = { when: "tomorrow", amount: { amount: "1", currency: "USD" } };
    const unfilled = h.run("submit-form", "requester", {
      form_id: created.form.id,
      project_id: h.organization.projectId,
      values: unfilledValues,
    });
    await expect(unfilled).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(unfilled).rejects.toMatchObject({
      details: { issues: [{ path: ["values", "reason"] }, { path: ["values", "when"] }] },
    });
    // In the shared value checks' own words, which their own tests pin.
    const current = FormSchema.parse({
      ...schema,
      fields: [...schema.fields, { slug: "notes", label: "Notes", type: "text" }],
    });
    await expect(unfilled).rejects.toHaveProperty(
      "details.issues",
      checkFormValues(current, unfilledValues, "values").issues,
    );
    await expect(
      h.run("create-form", "requester", { name: "Org form", slug: "org-form" }),
    ).rejects.toSatisfy(isNotPermitted);
  });

  it("answers a form response only to those who read its project", async () => {
    const elsewhere = await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" });
    const form = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: elsewhere.id,
      name: "Elsewhere intake",
      slug: "elsewhere-intake",
      schema: { schemaVersion: 1, fields: [{ slug: "reason", label: "Reason", type: "text" }] },
    });
    const response = await h.run<{ id: string }>("submit-form", "admin", {
      form_id: form.form.id,
      project_id: elsewhere.id,
      values: { reason: "Elsewhere" },
    });
    await expect(
      h.run("get-form-response", "reviewer", { form_response_id: response.id }),
    ).rejects.toSatisfy(isNotFound);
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
    const taken = create("intake");
    await expect(taken).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
    await expect(taken).rejects.toHaveProperty("details.issues", [
      { path: ["slug"], message: "Another form in this project has the slug intake." },
    ]);
    const org = () => h.run("create-form", "admin", { name: "Shared", slug: "shared-intake" });
    await org();
    await expect(org()).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        e.message === "Another form in the organization has the slug shared-intake.",
    );
    await h.run("archive-project", "admin", { project_id: project.id });
    const archived = refusedWith("project-archived");
    await expect(create("second")).rejects.toSatisfy(archived);
    await expect(
      h.run("save-form-version", "admin", {
        form_id: form.id,
        schema: { schemaVersion: 1, fields: [{ slug: "why", label: "Why", type: "text" }] },
      }),
    ).rejects.toSatisfy(archived);
  });

  it("lists a form's versions oldest first, and refuses a save edited from a version no longer current", async () => {
    const field = (slug: string) => ({ slug, label: slug, type: "text" });
    const schema = (...slugs: string[]) => ({ schemaVersion: 1, fields: slugs.map(field) });
    const { form, current_version: v1 } = await h.run<{
      form: { id: string };
      current_version: { id: string };
    }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Bases",
      slug: "bases",
      schema: schema("why"),
    });
    const save = (base: string | null | undefined, ...slugs: string[]) =>
      h.run<{ id: string; version_number: number }>("save-form-version", "admin", {
        form_id: form.id,
        schema: schema(...slugs),
        ...(base === undefined ? {} : { base_version_id: base }),
      });
    const v2 = await save(v1.id, "why", "when");
    expect(v2.version_number).toBe(2);
    for (const base of [v1.id, null]) {
      const late = save(base, "late");
      await expect(late).rejects.toSatisfy((e) => isServiceError(e, "refused"));
      await expect(late).rejects.toHaveProperty("details.refusal", {
        code: "form-changed",
        message:
          "Version 2 of Bases was published after the version you edited. Your changes were not published.",
      });
    }
    const other = await h.run<{ current_version: { id: string } }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Other",
      slug: "other-bases",
      schema: schema("x"),
    });
    await expect(save(other.current_version.id, "late")).rejects.toSatisfy(
      (e) => isServiceError(e, "not_found") && e.message === "That form version was not found.",
    );
    expect((await save(undefined, "why", "where")).version_number).toBe(3);
    const listed = await h.run<{ items: { version_number: number }[] }>(
      "list-form-versions",
      "requester",
      { form_id: form.id },
    );
    expect(listed.items.map((v) => v.version_number)).toEqual([1, 2, 3]);
    const unsaved = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Unsaved",
      slug: "unsaved",
    });
    const first = await h.run<{ version_number: number }>("save-form-version", "admin", {
      form_id: unsaved.form.id,
      schema: schema("why"),
      base_version_id: null,
    });
    expect(first.version_number).toBe(1);
  });

  it("names every problem with a schema at its field, all at once", async () => {
    const { form } = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Problems",
      slug: "problems",
    });
    const schema = {
      schemaVersion: 1,
      fields: [
        { slug: "kind", label: "", type: "select" },
        { slug: "kind", label: "Kind", type: "text", options: [{ id: "a", label: "A" }] },
        {
          slug: "areas",
          label: "Areas",
          type: "multi_select",
          options: [
            { id: "a", label: "A" },
            { id: "a", label: " " },
          ],
        },
      ],
    };
    const error = await h
      .run("save-form-version", "admin", { form_id: form.id, schema })
      .catch((e: unknown) => e);
    const issues = isServiceError(error, "invalid")
      ? (error.details.issues as { path: unknown; message: string }[])
      : [];
    expect(issues.map(({ path }) => path)).toEqual([
      ["schema", "fields", 0, "label"],
      ["schema", "fields", 0, "options"],
      ["schema", "fields", 1, "options"],
      ["schema", "fields", 2, "options", 1, "label"],
      ["schema", "fields", 2, "options"],
      ["schema", "fields", 1, "slug"],
    ]);
    // Each in the shared schema's own words, which its own test pins.
    const owner = FormSchema.safeParse(schema).error?.issues ?? [];
    expect(issues.map(({ path, message }) => ({ path, message }))).toEqual(
      owner.map((i) => ({ path: ["schema", ...i.path], message: i.message })),
    );
  });

  it("saves one of two versions from one base and refuses the other, naming the version saved", async () => {
    const schema = (slug: string) => ({
      schemaVersion: 1,
      fields: [{ slug, label: slug, type: "text" }],
    });
    const { form, current_version: v1 } = await h.run<{
      form: { id: string };
      current_version: { id: string };
    }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Raced",
      slug: "raced",
      schema: schema("why"),
    });
    const raced = await Promise.allSettled(
      ["a", "b"].map((slug) =>
        h.run("save-form-version", "admin", {
          form_id: form.id,
          schema: schema(slug),
          base_version_id: v1.id,
        }),
      ),
    );
    expect(raced.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = raced.find((r) => r.status === "rejected")?.reason;
    expect(isServiceError(lost, "refused") && lost.details.refusal).toEqual({
      code: "form-changed",
      message:
        "Version 2 of Raced was published after the version you edited. Your changes were not published.",
    });
  });

  it("refuses a field saving to an attribute the object of a process taking the form in lacks", async () => {
    const { formId } = await h.installPurchaseRequest();
    const { current_version: current } = await h.run<{
      current_version: { id: string; schema: { schemaVersion: 1; fields: object[] } };
    }>("get-form", "admin", { form_id: formId });
    const colour = { slug: "colour", label: "Colour", type: "text", attribute: "colour" };
    const error = await h
      .run("save-form-version", "admin", {
        form_id: formId,
        schema: { ...current.schema, fields: [...current.schema.fields, colour] },
      })
      .catch((e: unknown) => e);
    expect(isServiceError(error, "invalid") && error.details.issues).toEqual([
      {
        path: ["schema", "fields", current.schema.fields.length, "attribute"],
        message: "Purchase request has no attribute colour.",
      },
    ]);
    const cost = { slug: "cost", label: "Cost", type: "text", attribute: "amount" };
    const mismatch = await h
      .run("save-form-version", "admin", {
        form_id: formId,
        schema: { ...current.schema, fields: [...current.schema.fields, cost] },
      })
      .catch((e: unknown) => e);
    expect(isServiceError(mismatch, "invalid") && mismatch.details.issues).toEqual([
      {
        path: ["schema", "fields", current.schema.fields.length, "attribute"],
        message: "Amount is a different type, so this field cannot save to it.",
      },
    ]);
    // A currency field takes its attribute's currency: another is refused at the field's currency.
    const amount = (current.schema.fields as { attribute?: string; currency?: string }[]).find(
      (f) => f.attribute === "amount",
    );
    const held = amount?.currency ?? "USD";
    const other = held === "EUR" ? "GBP" : "EUR";
    const euros = {
      slug: "cost",
      label: "Cost",
      type: "currency",
      currency: other,
      attribute: "amount",
    };
    const wrong = await h
      .run("save-form-version", "admin", {
        form_id: formId,
        schema: { ...current.schema, fields: [...current.schema.fields, euros] },
      })
      .catch((e: unknown) => e);
    const issues = isServiceError(wrong, "invalid") ? wrong.details.issues : [];
    expect(issues).toEqual([
      {
        path: ["schema", "fields", current.schema.fields.length, "currency"],
        message: `Amount holds amounts in ${held}, so Cost must be in ${held} too.`,
      },
    ]);
    // Its own fields, each of its attribute's type, save.
    await h.run("save-form-version", "admin", { form_id: formId, schema: current.schema });
    // A form no process takes in is not checked: its fields save nowhere yet.
    const loose = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: h.organization.projectId,
      name: "Loose",
      slug: "loose",
    });
    const saved = await h.run<{ version_number: number }>("save-form-version", "admin", {
      form_id: loose.form.id,
      schema: { schemaVersion: 1, fields: [colour] },
    });
    expect(saved.version_number).toBe(1);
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
    ).rejects.toSatisfy(isNotFound);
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

  it("takes no response in an archived project, and takes one again once it is restored", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Shut shop" });
    const { form } = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: project.id,
      name: "Note",
      slug: "note",
      schema: { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] },
    });
    const submit = () =>
      h.run("submit-form", "admin", {
        form_id: form.id,
        project_id: project.id,
        values: { note: "n" },
      });
    await h.run("archive-project", "admin", { project_id: project.id });
    await expect(submit()).rejects.toSatisfy(refusedWith("project-archived"));
    const stored = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT 1 FROM form_responses WHERE project_id = ${project.id}`),
    );
    expect(stored).toEqual([]);
    await h.run("restore-project", "admin", { project_id: project.id });
    await submit();
  });
});
