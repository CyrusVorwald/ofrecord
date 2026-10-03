import { purchaseRequest, withMilestone } from "@ofrecord/engine/fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("process operations", () => {
  let h: Harness;
  let installed: {
    object_id: string;
    process: { id: string; current_version_id: string };
    process_version: { id: string; version_number: number };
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
        description:
          "A purchase with its quote and justification, reviewed by Finance and Legal, then approved.",
        installs: {
          process: "Purchase request",
          object: "Purchase request",
          forms: ["Purchase request"],
          policies: ["Procurement policy", "Delegation of authority"],
          roles: ["Requester", "Finance", "Legal", "Approver"],
          document_types: ["Quote", "Justification", "Budget"],
        },
        enabled_process_id: null,
      },
    ]);
    // Only whoever may install one reads the list.
    await expect(h.run("list-templates", "requester", {})).rejects.toSatisfy((e) =>
      isServiceError(e, "not_permitted"),
    );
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
    const again = await h.run<{ process: { id: string } }>("enable-template", "admin", {
      project_id: h.organization.projectId,
      template: "purchase-request",
    });
    expect(again.process.id).toBe(installed.process.id);
    await expect(
      h.run("enable-template", "admin", { project_id: h.organization.projectId, template: "nope" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    const process = await h.run<{
      process: { slug: string };
      current_version: { verification_report: { blocking: boolean }; definition: { name: string } };
      intake_form: {
        form_id: string;
        form_version_id: string;
        schema: { fields: { slug: string; attribute?: string }[] };
      } | null;
      object_attributes: { slug: string; is_required: boolean }[];
    }>("get-process", "requester", {
      project_id: h.organization.projectId,
      process_id: installed.process.id,
    });
    expect(process.process.slug).toBe("purchase-request");
    // What starting a Case asks for: the intake Form start-case checks, and the Record's Attributes.
    expect(process.intake_form?.form_id).toBe((installed as { form_id?: string }).form_id);
    expect(process.intake_form?.schema.fields.map((f) => f.slug)).toEqual([
      "amount",
      "vendor",
      "urgent",
      "category",
      "reason",
    ]);
    expect(process.object_attributes.map((a) => [a.slug, a.is_required])).toEqual(
      expect.arrayContaining([
        ["amount", true],
        ["vendor", true],
      ]),
    );
    expect(process.current_version?.verification_report.blocking).toBe(false);
    expect(process.current_version?.definition.name).toBe("Purchase request");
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
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        (e.details.refusal as { code: string }).code === "blocking-findings",
    );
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
    expect(versions.items.map((v) => v.version_number)).toEqual([1, 2]);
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
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
  });
});
