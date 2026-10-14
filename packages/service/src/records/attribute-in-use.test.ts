import type { Applicability, FormSchema, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
} from "../testing/harness.ts";

/**
 * `archive-attribute` refuses an Attribute the current version of a Process names wherever
 * verification looks one up, or its intake Form's current version sets, and says where
 * (docs/api-surface.md, Data; docs/process-definition.md, Verification). Each test names a new
 * Attribute in one place, in a version saved from the template's, so no test's use outlives it.
 */
describe.skipIf(!hasDatabase())("archiving an attribute a current version uses", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let template: ProcessDefinition;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    const { current_version } = await h.run<{
      current_version: { definition: ProcessDefinition };
    }>("get-process", "admin", processIds());
    template = current_version.definition;
  });
  afterAll(async () => {
    await h.close();
  });

  const processIds = () => ({ project_id: purchase.projectId, process_id: purchase.processId });
  /** A new Attribute of the Purchase request Process. */
  const processAttribute = (fields: Record<string, unknown>) =>
    h.run<{ id: string }>("create-attribute", "admin", {
      process_id: purchase.processId,
      ...fields,
    });
  /** Saves the Process's next version, as `change` makes it from the template's. */
  const saveProcess = (change: (d: ProcessDefinition) => ProcessDefinition) =>
    h.run("save-process-version", "admin", { ...processIds(), definition: change(template) });
  /** A definition with the Requirement `id` as `patch` changes it. */
  const patching =
    (id: string, patch: (r: Requirement) => Requirement) =>
    (d: ProcessDefinition): ProcessDefinition => ({
      ...d,
      requirements: d.requirements.map((r) => (r.id === id ? patch(r) : r)),
    });
  /** The refusal `archive-attribute` answers for the Attribute. */
  const refusal = async (attributeId: string) =>
    (await failure(h.run("archive-attribute", "admin", { attribute_id: attributeId }))).details
      .refusal;
  const inUse = (message: string) => ({ code: "attribute-in-use", message });

  it("in a requirement's applicability", async () => {
    const priority = await processAttribute({
      name: "Priority",
      slug: "priority",
      type: "checkbox",
    });
    await saveProcess(
      patching("legal", (r) => ({
        ...r,
        appliesWhen: {
          any: [r.appliesWhen as Applicability, { all: [{ attribute: "priority", is: [true] }] }],
        },
      })),
    );
    expect(await refusal(priority.id)).toEqual(
      inUse("Purchase request uses Priority in Legal review. Remove it there to archive Priority."),
    );
  });

  it("as a requirement's deadline fact, until a version no longer counts from it", async () => {
    const opened = await processAttribute({
      name: "Budget opened",
      slug: "budget_opened",
      type: "date",
    });
    await saveProcess(
      patching("budget", ({ deadlineHours: _, ...r }) => ({
        ...r,
        deadlineFrom: { fact: "budget_opened", days: 30 },
      })),
    );
    expect(await refusal(opened.id)).toEqual(
      inUse(
        "Purchase request uses Budget opened in Budget review. Remove it there to archive Budget opened.",
      ),
    );
    await saveProcess((d) => d);
    const archived = await h.run<{ archived_at: string | null }>("archive-attribute", "admin", {
      attribute_id: opened.id,
    });
    expect(archived.archived_at).not.toBeNull();
  });

  it("as a requirement's opening day fact, which verification then refuses as missing", async () => {
    const starts = await processAttribute({
      name: "Budget starts",
      slug: "budget_starts",
      type: "date",
    });
    await saveProcess(
      patching("budget", (r) => ({ ...r, opensFrom: { fact: "budget_starts", days: 3 } })),
    );
    expect(await refusal(starts.id)).toEqual(
      inUse(
        "Purchase request uses Budget starts in Budget review. Remove it there to archive Budget starts.",
      ),
    );
    // Missing, it blocks the version, as a deadline's fact does.
    const checked = await h.run<{ blocking: boolean; findings: { message: string }[] }>(
      "check-process",
      "admin",
      {
        ...processIds(),
        object_id: purchase.objectId,
        definition: patching("budget", (r) => ({ ...r, opensFrom: { fact: "ghost", days: 3 } }))(
          template,
        ),
      },
    );
    expect(checked.blocking).toBe(true);
    expect(checked.findings.map((f) => f.message)).toContain(
      "Budget review refers to ghost, which does not exist.",
    );
  });

  it("as the party whom a requirement asks", async () => {
    const supplier = await processAttribute({
      name: "Supplier",
      slug: "supplier",
      type: "record_reference",
      config: { object_id: h.organization.partyObjectId },
    });
    await saveProcess((d) => ({
      ...d,
      requirements: [
        ...d.requirements,
        {
          id: "supplier-terms",
          name: "Supplier terms",
          kind: "acknowledgement",
          assignment: { partyAttribute: "supplier" },
          satisfiedBy: { any: true },
        },
      ],
    }));
    expect(await refusal(supplier.id)).toEqual(
      inUse(
        "Purchase request uses Supplier in Supplier terms. Remove it there to archive Supplier.",
      ),
    );
  });

  it("as what a check reads", async () => {
    const cap = await processAttribute({
      name: "Spending cap",
      slug: "spending_cap",
      type: "currency",
      config: { currency: "USD" },
    });
    await saveProcess(
      patching("budget", (r) => ({
        ...r,
        checks: [
          {
            id: "within-cap",
            name: "Within cap",
            question: "Is the request within the spending cap?",
            answer: { type: "yes_no", expect: "yes" },
            reads: [{ fact: "spending_cap" }],
            setting: "advise",
          },
        ],
      })),
    );
    expect(await refusal(cap.id)).toEqual(
      inUse(
        "Purchase request uses Spending cap in the check Within cap. Remove it there to archive Spending cap.",
      ),
    );
  });

  it("as a rule table's input, naming the table and not the requirement that tests it", async () => {
    const region = await processAttribute({ name: "Region", slug: "region", type: "text" });
    await saveProcess((d) =>
      patching("legal", (r) => ({
        ...r,
        appliesWhen: {
          any: [r.appliesWhen as Applicability, { table: "spend-tier", is: ["high"] }],
        },
      }))({
        ...d,
        tables: [
          {
            id: "spend-tier",
            name: "Spend tier",
            inputs: [{ attribute: "region" }],
            output: { name: "Tier", otherwise: "standard" },
            rules: [{ when: [["North"]], result: "high" }],
          },
        ],
      }),
    );
    expect(await refusal(region.id)).toEqual(
      inUse(
        "Purchase request uses Region in the rule table Spend tier. Remove it there to archive Region.",
      ),
    );
  });

  it("as a field of the intake form", async () => {
    const centre = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Cost centre",
      slug: "cost_centre",
      type: "text",
    });
    const { intake_form } = await h.run<{ intake_form: { schema: FormSchema } }>(
      "get-process",
      "admin",
      processIds(),
    );
    await h.run("save-form-version", "admin", {
      form_id: purchase.formId,
      schema: {
        ...intake_form.schema,
        fields: [
          ...intake_form.schema.fields,
          { slug: "cost_centre", label: "Cost centre", type: "text", attribute: "cost_centre" },
        ],
      },
    });
    expect(await refusal(centre.id)).toEqual(
      inUse("The form Purchase request sets Cost centre. Remove it there to archive Cost centre."),
    );
  });
});
