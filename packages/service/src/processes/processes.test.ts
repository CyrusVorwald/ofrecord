import { uuidv7 } from "@ofrecord/db/ids";
import {
  definitionChanges,
  definitionSentences,
  findings as finding,
  refusals,
  unavailableSentence,
  verify,
} from "@ofrecord/engine";
import {
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "@ofrecord/engine/fixtures/purchase-request";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { Finding } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { ensureRole } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import { templates } from "../templates/index.ts";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import { singleAuditFollowUpTemplate } from "../templates/single-audit-follow-up.ts";
import { subawardMonitoringTemplate } from "../templates/subaward-monitoring.ts";
import { quoteTotal, yesNoCheck } from "../testing/checks.ts";
import {
  createHarness,
  fails,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  refusedWith,
} from "../testing/harness.ts";

it("names each template's records only by an attribute its seed has", () => {
  for (const t of Object.values(templates))
    if (t.object.namedBy)
      expect(
        t.object.attributes.map((a) => a.slug),
        t.name,
      ).toContain(t.object.namedBy);
});

it("the template's definition is the engine fixture with four Checks and asks, none blocking", () => {
  const { definition } = purchaseRequestTemplate.process;
  const { forms, documentTypes, returnAsks, outlines, description, ...rest } = definition;
  expect(rest).toEqual(purchaseRequest);
  // Its one line, which New case shows under its name, is the template's own (CMP-8).
  expect(description).toBe(purchaseRequestTemplate.description);
  expect(outlines?.map((o) => o.kind)).toEqual(["memo", "minutes"]);
  expect(returnAsks).toEqual({ setting: "advise" });
  expect(
    [...(forms ?? []), ...(documentTypes ?? [])].flatMap((p) => p.checks.map((c) => c.id)),
  ).toEqual(["vendor-named", "vendor-on-quote", "quote-vendor", "quote-amount"]);
  const { form } = purchaseRequestTemplate;
  const { findings } = verify(definition, {
    ...references,
    formFields: [{ slug: form.slug, name: form.name, fields: form.schema.fields }],
    checks: {
      ceiling: "decide",
      model: { answerTypes: ["yes_no", "value"], reportsConfidence: true },
      current: {},
      figures: {},
    },
  });
  // Its warnings are only that its reviews and approval name no fallback: setup asks for one.
  expect(findings.filter((f) => f.level !== "ok" && f.code !== "fallback-missing")).toEqual([]);
});

it("no template's step is skipped or left with no one by what its intake form leaves out (wave 7, authoring B2)", () => {
  for (const t of Object.values(templates)) {
    const { findings } = verify(t.process.definition, {
      ...references,
      forms: [t.form.slug],
      attributes: t.object.attributes.map((a) => ({
        slug: a.slug,
        name: a.name,
        type: a.type,
        party: a.objectSlug === "party",
      })),
      formFields: [{ slug: t.form.slug, name: t.form.name, fields: t.form.schema.fields }],
    });
    expect(
      findings.filter((f) => f.code === "never-applies" || f.code === "unsatisfiable"),
      t.name,
    ).toEqual([]);
  }
});

/** An installed Attribute, as `get-process` lists it. */
type Installed = { slug: string; name: string; type: string; is_required: boolean; config: object };

describe.skipIf(!hasDatabase())("process operations", () => {
  let h: Harness;
  let installed: {
    object_id: string;
    process: { id: string; current_version_id: string };
    process_version: { id: string; version_number: number };
    form_id: string;
  };
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("lists the templates a project can install, each with what it installs", async () => {
    const listed = await h.run<{ items: unknown[] }>("list-templates", "admin", {});
    expect(listed.items).toEqual([
      {
        slug: "purchase-request",
        name: "Purchase request",
        description: "A purchase with its quote, reviewed by Finance and Legal, then approved.",
        // Its requester is not its Finance or Legal reviewer, so it asks no one first.
        who_reviews: null,
        // Its reviews and approval are kept from the requester and name no fallback (wave 5).
        asks_fallback: true,
        installs: {
          process: "Purchase request",
          object: "Purchase request",
          forms: ["Purchase request"],
          policies: ["Procurement policy", "Delegation of authority"],
          roles: ["Requester", "Finance", "Legal", "Approver"],
          document_types: ["Quote", "Justification", "Budget"],
        },
        enabled_process_id: null,
        // Its steps as the engine says them, read before enabling (wave 7, AU-12).
        requirement_sentences: expect.arrayContaining([expect.stringMatching(/^Budget review: /)]),
        // What a fallback named at enable would cover, each with the role it asks (authoring A2).
        fallback_requirements: [
          { name: "Budget review", role: "Finance" },
          { name: "Legal review", role: "Legal" },
          { name: "Approval", role: "Approver" },
        ],
      },
      ...[singleAuditFollowUpTemplate, subawardMonitoringTemplate].map((t) => ({
        slug: t.name,
        name: t.title,
        description: t.description,
        who_reviews: t.whoReviews,
        asks_fallback: true,
        installs: {
          process: t.process.definition.name,
          object: t.object.name,
          forms: [t.form.name],
          policies: t.policies.map((p) => p.name),
          roles: Object.keys(t.roles),
          document_types: t.documentTypes.map((d) => d.name),
        },
        enabled_process_id: null,
        requirement_sentences: expect.any(Array),
        fallback_requirements: expect.any(Array),
      })),
    ]);
    // Only whoever may install one reads the list.
    await expect(h.run("list-templates", "requester", {})).rejects.toSatisfy(isNotPermitted);
  });

  it("installs the purchase request template once and reports what it created", async () => {
    installed = await h.run("enable-template", "admin", {
      project_id: h.organization.projectId,
      template: "purchase-request",
    });
    expect(installed.process_version.version_number).toBe(1);
    const roles = await h.run<{ items: { name: string }[] }>("list-roles", "admin", {});
    expect(roles.items.map((r) => r.name).sort()).toEqual([
      "Admin",
      "Approver",
      "Contributor",
      "Finance",
      "Legal",
      "Project admin",
      "Requester",
      "Viewer",
    ]);
    const again = await h.enable("purchase-request");
    expect(again.process.id).toBe(installed.process.id);
    await expect(
      h.run("enable-template", "admin", { project_id: h.organization.projectId, template: "nope" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    // A fallback to a role no one defines is a blocking finding, so nothing is installed.
    const fresh = await h.run<{ id: string }>("create-project", "admin", { name: "Fallback shop" });
    await expect(
      h.run("enable-template", "admin", {
        project_id: fresh.id,
        template: "purchase-request",
        fallback_role: "Nobody",
      }),
    ).rejects.toSatisfy(refusedWith("blocking-findings"));
    const process = await h.run<{
      process: { slug: string };
      current_version: { verification_report: { blocking: boolean }; definition: { name: string } };
      intake_form: {
        form_id: string;
        form_version_id: string;
        schema: { fields: { slug: string; attribute?: string }[] };
      } | null;
      object_attributes: Installed[];
    }>("get-process", "requester", {
      project_id: h.organization.projectId,
      process_id: installed.process.id,
    });
    expect(process.process.slug).toBe("purchase-request");
    // What starting a Case asks for: the intake Form start-case checks, and the Record's Attributes.
    expect(process.intake_form?.form_id).toBe(installed.form_id);
    // What is bought comes first, required, and names each request (OWN-4).
    expect(process.intake_form?.schema.fields.map((f) => f.slug)).toEqual([
      "item",
      "amount",
      "vendor",
      "urgent",
      "category",
      "reason",
    ]);
    expect(process.object_attributes.map((a) => [a.slug, a.is_required])).toEqual(
      expect.arrayContaining([
        ["item", true],
        ["amount", true],
        ["vendor", true],
      ]),
    );
    const objects = await h.run<{
      items: { id: string; title_attribute_id: string | null }[];
    }>("list-objects", "admin", { project_id: h.organization.projectId });
    const item = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM attributes WHERE object_id = ${installed.object_id} AND slug = 'item'`,
      ),
    );
    expect(objects.items.find((o) => o.id === installed.object_id)?.title_attribute_id).toBe(
      item[0]?.id,
    );
    expect(process.current_version?.verification_report.blocking).toBe(false);
    expect(process.current_version?.definition.name).toBe("Purchase request");
    // Installed as the template seeds it: the Object's Attributes, the Form, and the version.
    const { object, form } = purchaseRequestTemplate;
    expect(process.object_attributes.map((a) => [a.slug, a.name, a.type, a.config])).toEqual(
      object.attributes.map((a) => [a.slug, a.name, a.type, "config" in a ? a.config : {}]),
    );
    expect(process.intake_form?.schema).toEqual(form.schema);
    expect(process.current_version?.definition).toEqual(purchaseRequestTemplate.process.definition);
  });

  /** Enables the purchase request with a reference to `slug` added, in a Project of its own. */
  const enableReferring = async (slug: string, made?: string) => {
    const project = await h.run<{ id: string }>("create-project", "admin", {
      name: `Refers ${slug}${made ? ` beside ${made}` : ""}`,
    });
    // An Object made in the Project first, which the reference must not bind, whatever its slug.
    if (made)
      await h.run("create-object", "admin", {
        project_id: project.id,
        name: made,
        plural_name: `${made}s`,
        slug: made.toLowerCase(),
      });
    const { object } = purchaseRequestTemplate;
    const reference = {
      slug: "party",
      name: "Party",
      type: "record_reference" as const,
      objectSlug: slug,
    };
    templates.referring = {
      ...purchaseRequestTemplate,
      name: "referring",
      object: { ...object, attributes: [...object.attributes, reference] },
    };
    try {
      const { process } = await h.enable("referring", project.id);
      return h.run<{ object_attributes: Installed[] }>("get-process", "admin", {
        project_id: project.id,
        process_id: process.id,
      });
    } finally {
      delete templates.referring;
    }
  };

  it("a seed reference to the party object resolves at install", async () => {
    const { object_attributes } = await enableReferring("party", "Site");
    expect(object_attributes.find((a) => a.slug === "party")?.config).toEqual({
      object_id: h.organization.partyObjectId,
    });
  });

  it("a seed reference to the party object binds the built-in Party, not a Project's own party object", async () => {
    // A Project may make its own Object with the slug party (slugs are unique per scope).
    const { object_attributes } = await enableReferring("party", "Party");
    expect(object_attributes.find((a) => a.slug === "party")?.config).toEqual({
      object_id: h.organization.partyObjectId,
    });
  });

  it("a seed reference to a slug no object has fails the install as a template's bug", async () => {
    // No shipped template can: they name only the Party Object every Organization has.
    await expect(enableReferring("subrecipient")).rejects.toThrow(
      "No object has the slug subrecipient, which a template names.",
    );
  });

  it("checks a definition against real references and refuses to save a bypassable mandatory review", async () => {
    const bypass = withMilestone(
      "reviewed",
      { requires: ["documents", "budget"] },
      purchaseRequest,
    );
    const report = await h.run<{ blocking: boolean; findings: { code: string }[] }>(
      "check-process",
      "admin",
      {
        project_id: h.organization.projectId,
        object_id: installed.object_id,
        process_id: installed.process.id,
        definition: bypass,
      },
    );
    expect(report.blocking).toBe(true);
    expect(report.findings.map((f) => f.code)).toContain("mandatory-bypass");
    await expect(
      h.run("save-process-version", "admin", {
        project_id: h.organization.projectId,
        process_id: installed.process.id,
        definition: bypass,
      }),
    ).rejects.toSatisfy(refusedWith("blocking-findings"));
    const unknown = {
      ...purchaseRequest,
      requirements: purchaseRequest.requirements.map((r) =>
        r.id === "budget" ? { ...r, assignment: { role: "Nobody" } } : r,
      ),
    };
    const unknownReport = await h.run<{ findings: { code: string }[] }>("check-process", "admin", {
      project_id: h.organization.projectId,
      object_id: installed.object_id,
      definition: unknown,
    });
    expect(unknownReport.findings.map((f) => f.code)).toContain("unknown-reference");
  });

  it("refuses a step every case would skip once the intake form no longer fills what its condition reads (walkthrough B2)", async () => {
    const projectId = h.organization.projectId;
    await h.run("create-form", "admin", {
      project_id: projectId,
      name: "Equipment loan request",
      slug: "equipment-loan-request",
      schema: { schemaVersion: 1, fields: [{ slug: "item", label: "Item", type: "text" }] },
    });
    const manager = {
      id: "manager",
      name: "Manager approval",
      kind: "approval",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Approver" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 5,
      appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">", value: 1000 }] }] },
    };
    const loan = { ...purchaseRequest, requirements: [...purchaseRequest.requirements, manager] };
    const check = (definition: object) =>
      h.run<{ blocking: boolean; findings: { code: string; level: string; message: string }[] }>(
        "check-process",
        "admin",
        {
          project_id: projectId,
          object_id: installed.object_id,
          process_id: installed.process.id,
          definition,
        },
      );
    const skips = async (definition: object) =>
      (await check(definition)).findings.filter((f) => f.code === "never-applies");
    // The purchase request form saves Amount, so Manager approval can apply.
    expect(await skips(loan)).toEqual([]);
    // Switched to a form whose one field saves nowhere, every case would skip it.
    const switched = { ...loan, intake: "equipment-loan-request" };
    expect((await check(switched)).blocking).toBe(true);
    expect((await skips(switched)).map((f) => [f.level, f.message])).toEqual(
      ["Legal review", "Manager approval"].map((step, i) => [
        "blocking",
        `${step} applies when Amount is ${i ? "more than 1,000" : "at least 25,000"}, but no case starts with Amount: Equipment loan request does not save an answer to it, and it has no default. So every case skips ${step} unless someone sets Amount by hand.`,
      ]),
    );
    await expect(
      h.run("save-process-version", "admin", {
        project_id: projectId,
        process_id: installed.process.id,
        definition: switched,
      }),
    ).rejects.toSatisfy(refusedWith("blocking-findings"));
  });

  it("refuses a version of the intake form that would leave a step skipped on every case (authoring review S6)", async () => {
    const { current_version: current } = await h.run<{
      current_version: {
        id: string;
        schema: { schemaVersion: 1; fields: { attribute?: string }[] };
      };
    }>("get-form", "admin", { form_id: installed.form_id });
    const save = (fields: object[]) =>
      h.run("save-form-version", "admin", {
        form_id: installed.form_id,
        schema: { schemaVersion: 1, fields },
        base_version_id: current.id,
      });
    // Amount kept as a field, but saving nowhere.
    const nowhere = current.schema.fields.map((f) =>
      f.attribute === "amount" ? { ...f, attribute: undefined } : f,
    );
    const refused = save(nowhere);
    // The process that takes the form in, and the step every case would skip, in the engine's words.
    const skipsLegal = refusals.formSkipsStep(
      "Purchase request",
      finding.neverAppliesUnfilled({
        requirement: { id: "legal", name: "Legal review" },
        sentence: "Amount is at least 25,000",
        attributes: ["Amount"],
        intake: "Purchase request",
      }).message,
    );
    await expect(refused).rejects.toSatisfy(refusedWith("form-in-use"));
    await expect(refused).rejects.toHaveProperty("message", skipsLegal.message);
    // Removing the field is the same.
    const removed = save(current.schema.fields.filter((f) => f.attribute !== "amount"));
    await expect(removed).rejects.toSatisfy(refusedWith("form-in-use"));
    await expect(removed).rejects.toHaveProperty("message", skipsLegal.message);
  });

  it("refuses clearing a default a step of a current process counts on, saying so (authoring review S6, follow-up)", async () => {
    const { items } = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: installed.object_id },
    );
    const amount = items.find((a) => a.slug === "amount");
    const setDefault = (default_value: unknown) =>
      h.run("update-attribute", "admin", { attribute_id: amount?.id, default_value });
    const { current_version: current } = await h.run<{
      current_version: {
        id: string;
        schema: { schemaVersion: 1; fields: { attribute?: string }[] };
      };
    }>("get-form", "admin", { form_id: installed.form_id });
    const saveForm = (fields: object[], base: string) =>
      h.run<{ id: string }>("save-form-version", "admin", {
        form_id: installed.form_id,
        schema: { schemaVersion: 1, fields },
        base_version_id: base,
      });
    // With a default, the intake form may stop asking for Amount: Legal review applies by it.
    await setDefault({ amount: "500", currency: "USD" });
    // A second process on the form, so the refusal must name both (re-check R2-N6, review N3).
    const copy = await h.run<{ id: string }>("duplicate-process", "admin", {
      project_id: h.organization.projectId,
      process_id: installed.process.id,
      name: "Purchase request copy",
      slug: "purchase-request-copy",
    });
    const without = await saveForm(
      current.schema.fields.filter((f) => f.attribute !== "amount"),
      current.id,
    );
    const cleared = setDefault(null);
    await expect(cleared).rejects.toSatisfy(refusedWith("attribute-in-use"));
    // The sentence is the engine's (writing.test.ts); here, that it names the step it would skip.
    await expect(cleared).rejects.toHaveProperty(
      "message",
      expect.stringContaining("Legal review"),
    );
    // Every process it would break is named, not the first found.
    await expect(cleared).rejects.toHaveProperty(
      "message",
      expect.stringMatching(
        /Purchase request.*Purchase request copy|Purchase request copy.*Purchase request/,
      ),
    );
    // Once the form asks for it again, the default clears as before.
    await saveForm(current.schema.fields, without.id);
    await expect(setDefault(null)).resolves.toMatchObject({ default_value: null });
    await h.run("archive-process", "admin", {
      project_id: h.organization.projectId,
      process_id: copy.id,
    });
  });

  it("checks a definition only against an object of its project or of the organization", async () => {
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Object home" });
    const foreign = await h.run<{ id: string }>("create-object", "admin", {
      project_id: other.id,
      name: "Foreign",
      plural_name: "Foreigns",
      slug: "foreign",
    });
    const shared = await h.run<{ id: string }>("create-object", "admin", {
      project_id: null,
      name: "Shared",
      plural_name: "Shareds",
      slug: "shared-thing",
    });
    const checkWith = (object_id: string) =>
      h.run("check-process", "admin", {
        project_id: h.organization.projectId,
        object_id,
        definition: purchaseRequest,
      });
    await expect(checkWith(foreign.id)).rejects.toMatchObject({
      code: "not_found",
      message: "That object was not found.",
    });
    await expect(checkWith(shared.id)).resolves.toMatchObject({ blocking: expect.any(Boolean) });
  });

  it("refuses to save a definition in which two requirements share an id, and stores no version", async () => {
    const [, budget] = purchaseRequest.requirements;
    const twice = {
      ...purchaseRequest,
      requirements: [...purchaseRequest.requirements, { ...budget, name: "Other budget" }],
    };
    const path = { project_id: h.organization.projectId, process_id: installed.process.id };
    const versions = () => h.run<{ items: unknown[] }>("list-process-versions", "admin", path);
    const before = (await versions()).items.length;
    await expect(
      h.run("save-process-version", "admin", { ...path, definition: twice }),
    ).rejects.toSatisfy(refusedWith("blocking-findings"));
    expect((await versions()).items).toHaveLength(before);
  });

  it("refuses to save a table that breaks its hit policy or has a rule no case reaches, and names a gap", async () => {
    const table = (hit: "unique" | "first") => ({
      id: "risk",
      name: "Vendor risk",
      inputs: [{ attribute: "amount" }],
      output: { name: "Risk" },
      hit,
      rules: [
        { when: [[{ op: ">=", value: 50000 }]], result: "high" },
        { when: [[{ op: ">=", value: 100000 }]], result: "high" },
      ],
    });
    const legal = withRequirement("legal", { appliesWhen: { table: "risk", is: ["high"] } });
    const path = { project_id: h.organization.projectId, process_id: installed.process.id };
    for (const hit of ["unique", "first"] as const) {
      const definition = { ...legal, tables: [table(hit)] };
      const report = await h.run<{ findings: { code: string; message: string }[] }>(
        "check-process",
        "admin",
        { project_id: h.organization.projectId, object_id: installed.object_id, definition },
      );
      expect(report.findings.filter((f) => f.code.startsWith("rule-")).map((f) => f.code)).toEqual([
        hit === "unique" ? "rule-overlap" : "rule-unreachable",
        "rule-gap",
      ]);
      await expect(
        h.run("save-process-version", "admin", { ...path, definition }),
      ).rejects.toSatisfy(refusedWith("blocking-findings"));
    }
  });

  it("saves a second version, moves the pointer, and keeps every version", async () => {
    const v2Definition = { ...purchaseRequest, description: "Second version." };
    const v2 = await h.run<{ id: string; version_number: number }>(
      "save-process-version",
      "admin",
      {
        project_id: h.organization.projectId,
        process_id: installed.process.id,
        definition: v2Definition,
        source: { kind: "editor" },
      },
    );
    expect(v2.version_number).toBe(2);
    const versions = await h.run<{ items: { version_number: number }[] }>(
      "list-process-versions",
      "requester",
      {
        project_id: h.organization.projectId,
        process_id: installed.process.id,
      },
    );
    expect(versions.items.map((v) => v.version_number)).toEqual([2, 1]);
    const one = await h.run<{ id: string }>("get-process-version", "requester", {
      project_id: h.organization.projectId,
      process_version_id: v2.id,
    });
    expect(one.id).toBe(v2.id);
    const list = await h.run<{ items: { current_version_id: string }[] }>(
      "list-processes",
      "requester",
      { project_id: h.organization.projectId },
    );
    expect(list.items[0]?.current_version_id).toBe(v2.id);
    const created = await h.run<{ id: string; current_version_id: string | null }>(
      "create-process",
      "admin",
      {
        project_id: h.organization.projectId,
        object_id: installed.object_id,
        name: "Other",
        slug: "other",
      },
    );
    expect(created.current_version_id).toBeNull();
    await expect(
      h.run("save-process-version", "requester", {
        project_id: h.organization.projectId,
        process_id: installed.process.id,
        definition: purchaseRequest,
      }),
    ).rejects.toSatisfy(isNotPermitted);
  });

  it("keeps what each version changed from the one before it, and says what a draft changes from its base", async () => {
    const [v2, v1] = (
      await h.run<{ items: { id: string; changes: string[] }[] }>(
        "list-process-versions",
        "admin",
        {
          project_id: h.organization.projectId,
          process_id: installed.process.id,
        },
      )
    ).items as [{ id: string; changes: string[] }, { id: string; changes: string[] }];
    // The engine's changes over the template's definition and the engine's fixture, which leaves
    // out the template's checks, named by the fixture's references.
    const template = purchaseRequestTemplate.process.definition;
    expect(v1.changes).toEqual(definitionChanges(null, template, references));
    expect(v2.changes).toEqual(
      definitionChanges(
        template,
        { ...purchaseRequest, description: "Second version." },
        references,
      ),
    );
    const read = await h.run<{ changes: string[] }>("get-process-version", "requester", {
      project_id: h.organization.projectId,
      process_version_id: v2.id,
    });
    expect(read.changes).toEqual(v2.changes);
    const draft = {
      ...purchaseRequest,
      description: "Second version.",
      requirements: purchaseRequest.requirements.map((r) =>
        r.id === "budget" ? { ...r, deadlineHours: 48 } : r,
      ),
    };
    const check = async (base?: string | null, process_id = installed.process.id) =>
      (
        await h.run<{ changes: string[] }>("check-process", "admin", {
          project_id: h.organization.projectId,
          object_id: installed.object_id,
          process_id,
          definition: draft,
          ...(base === undefined ? {} : { base_version_id: base }),
        })
      ).changes;
    expect(await check(v2.id)).toEqual(
      definitionChanges({ ...purchaseRequest, description: "Second version." }, draft, references),
    );
    expect(await check(null)).toEqual(definitionChanges(null, draft, references));
    expect(await check()).toEqual([]);
    await expect(check(installed.object_id)).rejects.toSatisfy(isNotFound);
    // A version of another process is no base for this one.
    const other = (
      await h.run<{ items: { id: string; slug: string }[] }>("list-processes", "admin", {
        project_id: h.organization.projectId,
      })
    ).items.find((p) => p.slug === "other") as { id: string };
    await expect(check(v2.id, other.id)).rejects.toSatisfy(isNotFound);
  });

  it("lists the attributes of an object and of a process together", async () => {
    const own = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: installed.process.id,
      name: "Urgency",
      slug: "urgency",
      type: "text",
    });
    const both = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: installed.object_id, process_id: installed.process.id },
    );
    expect(both.items.map((a) => a.id)).toContain(own.id);
    expect(both.items.map((a) => a.slug)).toEqual(expect.arrayContaining(["amount", "urgency"]));
  });

  it("says each part in a sentence, and keeps a version's as named when it was saved", async () => {
    type Sentences = { sentences: { requirements: Record<string, string> } };
    const legal = (when: string) =>
      definitionSentences(purchaseRequest, {
        ...references,
        attributes: references.attributes.map((a) =>
          a.slug === "amount" ? { ...a, name: when } : a,
        ),
      }).requirements.legal;
    const checked = () =>
      h.run<Sentences>("check-process", "admin", {
        project_id: h.organization.projectId,
        object_id: installed.object_id,
        definition: purchaseRequest,
      });
    const current = await h.run<{ current_version: Sentences & { id: string } }>(
      "get-process",
      "requester",
      { project_id: h.organization.projectId, process_id: installed.process.id },
    );
    expect(current.current_version.sentences.requirements.legal).toBe(legal("Amount"));
    expect((await checked()).sentences.requirements.legal).toBe(legal("Amount"));
    const { object_attributes } = await h.run<{
      object_attributes: { id: string; slug: string }[];
    }>("get-process", "admin", {
      project_id: h.organization.projectId,
      process_id: installed.process.id,
    });
    const amount = object_attributes.find((a) => a.slug === "amount")?.id;
    const rename = (name: string) =>
      h.run("update-attribute", "admin", { attribute_id: amount, name });
    await rename("Total");
    try {
      expect((await checked()).sentences.requirements.legal).toBe(legal("Total"));
      const saved = await h.run<Sentences>("get-process-version", "requester", {
        project_id: h.organization.projectId,
        process_version_id: current.current_version.id,
      });
      expect(saved.sentences.requirements.legal).toBe(legal("Amount"));
    } finally {
      await rename("Amount");
    }
  });

  it("names an App a requirement asks by its installation's name, not its slug", async () => {
    await h.run("install-app", "admin", {
      manifest: {
        slug: "expense-sync",
        name: "Expense sync",
        api_version: "2026-10-11",
        scopes: [{ operation: "add-evidence", purpose: "Attach the receipt." }],
      },
      project_ids: [h.organization.projectId],
    });
    const checked = await h.run<{ sentences: { requirements: Record<string, string> } }>(
      "check-process",
      "admin",
      {
        project_id: h.organization.projectId,
        object_id: installed.object_id,
        definition: withRequirement("documents", { assignment: { app: "expense-sync" } }),
      },
    );
    expect(checked.sentences.requirements.documents).toContain("the app Expense sync");
  });

  it("names the project's policy in a sentence where it takes the organization's slug", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Own rules" });
    const enabled = await h.enable("purchase-request", project.id);
    await h.run("create-policy", "admin", {
      project_id: project.id,
      name: "Own procurement",
      slug: "procurement-policy",
    });
    // A save to the organization's policy rewrites its row, after the project's.
    const { items } = await h.run<{
      items: { id: string; slug: string; project_id: string | null }[];
    }>("list-policies", "admin", { project_id: null });
    const organization = items.find((p) => p.slug === "procurement-policy" && !p.project_id);
    await h.run("save-policy-version", "admin", {
      policy_id: organization?.id,
      text: "Again.",
      effective_from: "2020-01-01",
    });
    const { sentences } = await h.run<{ sentences: { requirements: Record<string, string> } }>(
      "check-process",
      "admin",
      { project_id: project.id, object_id: enabled.object_id, definition: purchaseRequest },
    );
    expect(sentences.requirements.legal).toContain("under Own procurement,");
  });

  type Listed = {
    id: string;
    slug: string;
    current_version_number: number | null;
    intake: string | null;
    open_cases: number;
  };
  const processes = async () =>
    (
      await h.run<{ items: Listed[] }>("list-processes", "admin", {
        project_id: h.organization.projectId,
      })
    ).items;
  const versions = async () =>
    (
      await h.run<{ items: { id: string; version_number: number; open_cases: number }[] }>(
        "list-process-versions",
        "admin",
        { project_id: h.organization.projectId, process_id: installed.process.id },
      )
    ).items;

  it("lists each process with its current version's number, intake form, and open cases, and each version with its own", async () => {
    const purchase = async () => (await processes()).find((p) => p.id === installed.process.id);
    expect(await purchase()).toMatchObject({
      current_version_number: 2,
      intake: "purchase-request",
      open_cases: 0,
    });
    expect((await processes()).find((p) => p.slug === "other")).toMatchObject({
      current_version_number: null,
      open_cases: 0,
    });
    const started = await h.startPurchase({ amount: "100" });
    expect((await purchase())?.open_cases).toBe(1);
    expect((await versions()).map((v) => [v.version_number, v.open_cases])).toEqual([
      [2, 1],
      [1, 0],
    ]);
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      reason: "Bought elsewhere.",
    });
    expect((await purchase())?.open_cases).toBe(0);
  });

  it("answers a taken slug at its field", async () => {
    const message = "Another process in this project has the slug other.";
    const taken = h.run("create-process", "admin", {
      project_id: h.organization.projectId,
      object_id: installed.object_id,
      name: "Other again",
      slug: "other",
    });
    await expect(taken).rejects.toSatisfy(
      (e) => isServiceError(e, "conflict") && e.message === message,
    );
    await expect(taken).rejects.toHaveProperty("details.issues", [{ path: ["slug"], message }]);
  });

  it("refuses a save edited from a version that is no longer current", async () => {
    const save = (base: string | null | undefined) =>
      h.run<{ id: string; version_number: number }>("save-process-version", "admin", {
        project_id: h.organization.projectId,
        process_id: installed.process.id,
        definition: purchaseRequest,
        ...(base === undefined ? {} : { base_version_id: base }),
      });
    const [v2] = await versions();
    const v3 = await save(v2?.id);
    expect(v3.version_number).toBe(3);
    const sentence =
      "Version 3 of Purchase request was published after the version you edited. Your changes were not published.";
    await fails(save(v2?.id), "process-changed", sentence);
    await fails(save(null), "process-changed", sentence);
    await fails(save("01900000-0000-7000-8000-000000000000"), "not_found");
    expect((await versions()).length).toBe(3);
    // Of two saves from one base, one is saved and the other refused.
    const raced = await Promise.allSettled([save(v3.id), save(v3.id)]);
    expect(raced.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = raced.find((r) => r.status === "rejected");
    await fails(
      Promise.reject(lost?.reason),
      "process-changed",
      "Version 4 of Purchase request was published after the version you edited. Your changes were not published.",
    );
    // Without a base, a save is taken as the API always took it.
    expect((await save(undefined)).version_number).toBe(5);
    // A version of another process is none of this one's.
    const other = (await processes()).find((p) => p.current_version_number === null);
    await fails(
      h.run("save-process-version", "admin", {
        project_id: h.organization.projectId,
        process_id: other?.id,
        definition: purchaseRequest,
        base_version_id: v2?.id,
      }),
      "not_found",
    );
    const first = await h.run<{ version_number: number }>("save-process-version", "admin", {
      project_id: h.organization.projectId,
      process_id: other?.id,
      definition: purchaseRequest,
      base_version_id: null,
    });
    expect(first.version_number).toBe(1);
  });

  it("installs a template only over a process the template made", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Hand made" });
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: project.id,
      name: "Order",
      plural_name: "Orders",
      slug: "order",
    });
    await h.run("create-process", "admin", {
      project_id: project.id,
      object_id: object.id,
      name: "Purchase request",
      slug: "purchase-request",
    });
    await expect(
      h.run("enable-template", "admin", { project_id: project.id, template: "purchase-request" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
  });

  it("refers only to what the project may use now", async () => {
    const projectId = h.organization.projectId;
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" });
    const schema = { schemaVersion: 1, fields: [{ slug: "note", label: "Note", type: "text" }] };
    await h.run("create-form", "admin", {
      project_id: other.id,
      name: "Away",
      slug: "away-form",
      schema,
    });
    await h.run("create-policy", "admin", {
      project_id: other.id,
      name: "Away",
      slug: "away-policy",
    });
    await h.run("create-document-type", "admin", { slug: "retired", name: "Retired" });
    // Archived by the owner: no operation archives a document type.
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE document_types NO FORCE ROW LEVEL SECURITY`);
      await tx.execute(sql`UPDATE document_types SET archived_at = now() WHERE slug = 'retired'`);
      await tx.execute(sql`ALTER TABLE document_types FORCE ROW LEVEL SECURITY`);
    });
    await h.run("invite-member", "admin", {
      email: "invited@example.org",
      display_name: "Ivy Invited",
      grants: [{ role_id: await h.roleId("Requester"), project_id: projectId }],
    });
    await h.run("create-attribute", "admin", {
      process_id: installed.process.id,
      name: "Own",
      slug: "own",
      type: "text",
    });
    const unknown = async (definition: unknown, processId?: string) =>
      (
        await h.run<{ findings: Finding[] }>("check-process", "admin", {
          project_id: projectId,
          object_id: installed.object_id,
          ...(processId ? { process_id: processId } : {}),
          definition,
        })
      ).findings.filter((f) => f.code === "unknown-reference");
    const budget = (patch: object) => withRequirement("budget", patch);
    // The engine's finding for the part each names and what it refers to.
    const onBudget = (name: string) => [finding.unknownReference("Budget review", name, "budget")];
    expect(await unknown({ ...purchaseRequest, intake: "away-form" })).toEqual([
      finding.unknownReference("Purchase request", "away-form"),
    ]);
    expect(await unknown(budget({ cites: ["away-policy"] }))).toEqual(onBudget("away-policy"));
    expect(await unknown(budget({ assignment: { members: ["invited@example.org"] } }))).toEqual(
      onBudget("invited@example.org"),
    );
    // Only the Members a definition names are read, matched without regard to case (quality H-12).
    const named = h.people.reviewer.email.toUpperCase();
    expect(await unknown(budget({ assignment: { members: [named] } }))).toEqual([]);
    expect(await unknown(budget({ requires: { documents: [{ type: "retired" }] } }))).toEqual(
      onBudget("retired"),
    );
    const own = budget({ appliesWhen: { all: [{ attribute: "own", is: ["x"] }] } });
    expect(await unknown(own)).toEqual(onBudget("own"));
    expect(await unknown(own, installed.process.id)).toEqual([]);
  });

  it("says what this deployment's model and ceiling will not run, and a value compared with a list", async () => {
    await h.run("create-attribute", "admin", {
      process_id: installed.process.id,
      name: "Counts",
      slug: "counts",
      type: "number",
      is_multi_value: true,
    });
    const compared = { ...quoteTotal.answer, compare: { op: "=", with: { fact: "counts" } } };
    const definition = withRequirement("documents", {
      checks: [{ ...quoteTotal, setting: "require", answer: compared as typeof quoteTotal.answer }],
    });
    const checked = () =>
      h.run<{ findings: Finding[]; checks_unavailable: string | null }>("check-process", "admin", {
        project_id: h.organization.projectId,
        object_id: installed.object_id,
        process_id: installed.process.id,
        definition,
      });
    // The engine's finding for the check each is about, on the requirement it is attached to.
    const said = async (code: string) => (await checked()).findings.filter((f) => f.code === code);
    const total = {
      check: { id: "quote-total", name: "Total on the quote" },
      requirement: { id: "documents", name: "Quote" },
    };
    expect(await said("check-compare-type")).toEqual([
      finding.checkCompareType(total, "an amount", "Counts", "a list"),
    ]);
    const scripted = h.deps.ports.model;
    try {
      h.useModel(undefined);
      expect(await said("checks-unavailable")).toEqual([finding.checksUnavailable(total)]);
      expect((await checked()).checks_unavailable).toBe(unavailableSentence());
      h.useModel(scriptedModel({ describe: { answerTypes: ["yes_no"] } }));
      expect((await checked()).checks_unavailable).toBeNull();
      expect(await said("check-unsupported-answer")).toEqual([
        finding.checkUnsupportedAnswer(total, "a value"),
      ]);
      const capped = [finding.checkCapped(total, "require", "advise")];
      await h.run("update-organization-settings", "admin", { checks_ceiling: "advise" });
      expect(await said("check-capped")).toEqual(capped);
      // The profile below an Organization at decide caps the Check as well.
      await h.run("update-organization-settings", "admin", { checks_ceiling: "decide" });
      h.deps.defaults.checks_ceiling = "advise";
      expect(await said("check-capped")).toEqual(capped);
    } finally {
      h.useModel(scripted);
      h.deps.defaults.checks_ceiling = "decide";
      await h.run("update-organization-settings", "admin", { checks_ceiling: null });
    }
  });

  it("reads a Check's fields from the Project's own Form before the Organization's of the same slug", async () => {
    const form = (field: string, project_id?: string) =>
      h.run("create-form", "admin", {
        ...(project_id ? { project_id } : {}),
        name: "Shadowed",
        slug: "shadowed",
        schema: { schemaVersion: 1, fields: [{ slug: field, label: field, type: "text" }] },
      });
    await form("organization_field");
    await form("project_field", h.organization.projectId);
    const unknown = async (field: string) =>
      (
        await h.run<{ findings: Finding[] }>("check-process", "admin", {
          project_id: h.organization.projectId,
          object_id: installed.object_id,
          process_id: installed.process.id,
          definition: {
            ...purchaseRequest,
            forms: [{ form: "shadowed", checks: [yesNoCheck("shadow", [{ field }])] }],
          },
        })
      ).findings.filter((f) => f.code === "check-unknown-input");
    expect(await unknown("project_field")).toEqual([]);
    // The Project's Form, named Shadowed, has no organization_field, so the Check names the slug.
    expect(await unknown("organization_field")).toEqual([
      finding.checkUnknownInput(
        { check: { id: "shadow", name: "Check shadow" } },
        "organization_field",
        "Shadowed",
      ),
    ]);
  });

  it("counts every open case for whoever may save the process, as archiving counts them", async () => {
    await h.sql("admin", (tx) =>
      ensureRole(
        tx,
        { organizationId: h.organization.organizationId, actorId: h.people.admin.id },
        "Definer",
        ["project.read", "project.definitions.manage"],
      ),
    );
    await h.runFull("start-case", "reviewer", {
      project_id: h.organization.projectId,
      process_id: installed.process.id,
      intake_values: {
        amount: { amount: "100", currency: "USD" },
        item: "V",
        vendor: "V",
        reason: "R",
      },
    });
    const counted = async () =>
      (
        await h.run<{ items: Listed[] }>("list-processes", "requester", {
          project_id: h.organization.projectId,
        })
      ).items.find((p) => p.id === installed.process.id)?.open_cases;
    const all = (await processes()).find((p) => p.id === installed.process.id)?.open_cases;
    expect(await counted()).toBeLessThan(all ?? 0);
    await h.grantRole("requester", "Definer");
    expect(await counted()).toBe(all);
  });

  it("lets only an organization owner turn separation from the submitter off, and audits it", async () => {
    await h.sql("admin", (tx) =>
      ensureRole(
        tx,
        { organizationId: h.organization.organizationId, actorId: h.people.admin.id },
        "Process author",
        ["project.read", "project.definitions.manage"],
      ),
    );
    const author = await h.addMember("author", "Ari Author", "Process author");
    const created = await h.run<{ id: string }>("create-process", "admin", {
      project_id: h.organization.projectId,
      object_id: installed.object_id,
      name: "Separated",
      slug: "separated",
    });
    const save = (who: "admin" | typeof author, definition: typeof purchaseRequest) =>
      h.run<{ id: string }>("save-process-version", who, {
        project_id: h.organization.projectId,
        process_id: created.id,
        definition,
      });
    // Every review and approval kept from the person who submitted the case: anyone may save it.
    await save(author, purchaseRequest);
    const off = withRequirement("approval", { distinctFromSubmitter: undefined });
    await fails(
      save(author, off),
      "separation-owner-only",
      "Only an organization owner can let the person who submitted a case decide Approval.",
    );
    const saved = await save("admin", off);
    expect(await h.auditDetails("separation.turned_off", saved.id)).toEqual([
      { process_id: created.id, version_number: 2, requirement_id: "approval" },
    ]);
    // Already off, it stays off through another author's save, which turns nothing off.
    const again = await save(author, { ...off, description: "Kept as it was." });
    expect(await h.auditDetails("separation.turned_off", again.id)).toEqual([]);
  });

  it("names the process a template installed in a project, and only there", async () => {
    type Templates = { items: { slug: string; enabled_process_id: string | null }[] };
    const enabled = async (input: Record<string, unknown>) =>
      (await h.run<Templates>("list-templates", "admin", input)).items.find(
        (t) => t.slug === "purchase-request",
      )?.enabled_process_id;
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Templates" });
    expect(await enabled({ project_id: other.id })).toBeNull();
    const done = await h.enable("purchase-request", other.id);
    expect(await enabled({ project_id: other.id })).toBe(done.process.id);
    expect(await enabled({ project_id: h.organization.projectId })).toBe(installed.process.id);
    expect(await enabled({})).toBeNull();
    await expect(h.run("list-templates", "admin", { project_id: uuidv7() })).rejects.toSatisfy(
      isNotFound,
    );
  });

  it("creates the check actor with the first version that sets a check to decide, granted once on its project, as no member", async () => {
    const checkActors = () =>
      h.sql("admin", (tx) =>
        rows<{ id: string; display_name: string; created_by_actor_id: string }>(
          tx,
          sql`SELECT id, display_name, created_by_actor_id FROM actors WHERE kind = 'check'`,
        ),
      );
    expect(await checkActors()).toEqual([]);
    const decider = yesNoCheck("signed", [{ document: "quote" }], {
      setting: "decide",
      threshold: 0.8,
    });
    const definition = withRequirement("documents", { checks: [decider] });
    const save = () =>
      h.run("save-process-version", "admin", {
        project_id: h.organization.projectId,
        process_id: installed.process.id,
        definition,
      });
    await save();
    await save();
    const [actor, ...more] = await checkActors();
    expect(more).toEqual([]);
    expect(actor).toMatchObject({
      display_name: "Automated check",
      created_by_actor_id: h.people.admin.id,
    });
    const held = await h.sql("admin", (tx) =>
      rows<{ permission: string; project_id: string | null }>(
        tx,
        sql`SELECT g.permission, g.project_id FROM actor_grants g WHERE g.actor_id = ${actor?.id}
             UNION ALL SELECT 'member', NULL FROM members m WHERE m.actor_id = ${actor?.id}`,
      ),
    );
    expect(held).toEqual([
      { permission: "project.assignments.complete", project_id: h.organization.projectId },
    ]);
    const listed = await h.run<{ items: { id: string; kind: string; display_name: string }[] }>(
      "list-actors",
      "admin",
      {},
    );
    expect(listed.items.find((a) => a.id === actor?.id)).toMatchObject({
      kind: "check",
      display_name: "Automated check",
    });
  });
});
