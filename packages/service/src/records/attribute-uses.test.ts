import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
} from "../testing/harness.ts";

type Uses = {
  items: {
    attribute_id: string;
    processes: { name: string; project_name: string | null; parts: string[] }[];
    forms: { name: string; project_name: string | null }[];
    archive_refusal: string;
  }[];
};

/**
 * `list-attribute-uses` (wave 7, OR-10): what uses each Attribute, as `archive-attribute` counts it,
 * in every Project for an Organization's Object (OBJ-X5), to who may define it.
 */
describe.skipIf(!hasDatabase())("what uses an attribute", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let template: ProcessDefinition;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    const { current_version } = await h.run<{
      current_version: { definition: ProcessDefinition };
    }>("get-process", "admin", { project_id: purchase.projectId, process_id: purchase.processId });
    template = current_version.definition;
  });
  afterAll(async () => {
    await h.close();
  });

  const usesOf = (input: Record<string, string>, who: "admin" | "requester" = "admin") =>
    h.run<Uses>("list-attribute-uses", who, input);

  it("names each process by its parts, and each intake form that sets it, with archive's refusal", async () => {
    const { items } = await usesOf({ object_id: purchase.objectId });
    const attributes = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: purchase.objectId },
    );
    const vendor = attributes.items.find((a) => a.slug === "vendor");
    const used = items.find((u) => u.attribute_id === vendor?.id);
    expect(used?.forms).toEqual([{ name: "Purchase request", project_name: null }]);
    // The refusal is archive's own, word for word.
    const refused = await failure(
      h.run("archive-attribute", "admin", { attribute_id: vendor?.id ?? "" }),
    );
    expect(used?.archive_refusal).toBe((refused.details.refusal as { message: string }).message);
  });

  it("leaves out an attribute nothing uses", async () => {
    const spare = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Spare note",
      slug: "spare_note",
      type: "text",
    });
    const { items } = await usesOf({ object_id: purchase.objectId });
    expect(items.map((u) => u.attribute_id)).not.toContain(spare.id);
  });

  it("reads a process's own attributes", async () => {
    const priority = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: purchase.processId,
      name: "Rush",
      slug: "rush",
      type: "checkbox",
    });
    await h.run("save-process-version", "admin", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
      definition: {
        ...template,
        requirements: template.requirements.map((r) =>
          r.id === "legal"
            ? {
                ...r,
                appliesWhen: { any: [r.appliesWhen, { all: [{ attribute: "rush", is: [true] }] }] },
              }
            : r,
        ),
      },
    });
    const { items } = await usesOf({ process_id: purchase.processId });
    expect(items.find((u) => u.attribute_id === priority.id)?.processes).toEqual([
      { name: "Purchase request", project_name: null, parts: ["Legal review"] },
    ]);
  });

  it("counts an organization's attribute in every project, naming each, as archive does", async () => {
    const tier = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: h.organization.partyObjectId,
      name: "Tier",
      slug: "tier",
      type: "text",
    });
    const hidden = await h.run<{ id: string }>("create-project", "admin", {
      name: "Hidden parties",
    });
    const process = await h.run<{ id: string }>("create-process", "admin", {
      project_id: hidden.id,
      object_id: h.organization.partyObjectId,
      name: "Vetting",
      slug: "vetting",
    });
    const { intake_form } = await h.run<{ intake_form: { schema: FormSchema } }>(
      "get-process",
      "admin",
      { project_id: purchase.projectId, process_id: purchase.processId },
    );
    await h.run("create-form", "admin", {
      project_id: hidden.id,
      name: "Vetting form",
      slug: "vetting-form",
      schema: {
        ...intake_form.schema,
        fields: [{ slug: "tier", label: "Tier", type: "text", attribute: "tier" }],
      },
    });
    await h.run("save-process-version", "admin", {
      project_id: hidden.id,
      process_id: process.id,
      definition: {
        schemaVersion: template.schemaVersion,
        name: "Vetting",
        intake: "vetting-form",
        milestones: [{ id: "vetted", name: "Vetted", requires: ["vet"], final: "approved" }],
        requirements: [
          {
            id: "vet",
            name: "Vetting review",
            kind: "review",
            satisfiedBy: { any: true },
            assignment: { role: "Approver" },
            appliesWhen: { all: [{ attribute: "tier", is: ["High"] }] },
          },
        ],
      },
    });
    const { items } = await usesOf({ object_id: h.organization.partyObjectId });
    const used = items.find((u) => u.attribute_id === tier.id);
    expect(used?.processes).toEqual([
      { name: "Vetting", project_name: "Hidden parties", parts: ["Vetting review"] },
    ]);
    expect(used?.forms).toEqual([{ name: "Vetting form", project_name: "Hidden parties" }]);
    // Archive refuses with the same sentence, counting the project the uses are in.
    const refused = await failure(h.run("archive-attribute", "admin", { attribute_id: tier.id }));
    expect(used?.archive_refusal).toBe((refused.details.refusal as { message: string }).message);
  });

  it("is refused to who may not define the object", async () => {
    await expect(usesOf({ object_id: purchase.objectId }, "requester")).rejects.toMatchObject({
      code: "not_permitted",
    });
  });
});
