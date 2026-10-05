import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("policy operations", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("creates a policy, saves versions with effective dates, and reads the version in force", async () => {
    const policy = await h.run<{ id: string }>("create-policy", "admin", {
      name: "Procurement policy",
      slug: "procurement",
      citation: "Policy 3.1",
    });
    const v1 = await h.run<{ version_number: number; effective_from: string }>(
      "save-policy-version",
      "admin",
      {
        policy_id: policy.id,
        text: "Version one.",
        effective_from: "2024-01-01",
        effective_until: "2025-01-01",
      },
    );
    expect(v1).toMatchObject({ version_number: 1, effective_from: "2024-01-01" });
    const v2 = await h.run<{ version_number: number }>("save-policy-version", "admin", {
      policy_id: policy.id,
      text: "Version two.",
      effective_from: "2025-01-01",
    });
    expect(v2.version_number).toBe(2);
    const current = await h.run<{
      version: { version_number: number } | null;
      versions: unknown[];
    }>("get-policy", "reviewer", {
      policy_id: policy.id,
    });
    expect(current.version?.version_number).toBe(2);
    expect(current.versions).toHaveLength(2);
    const early = await h.run<{ version: { version_number: number } | null }>(
      "get-policy",
      "reviewer",
      { policy_id: policy.id, as_of: "2024-06-30" },
    );
    expect(early.version?.version_number).toBe(1);
    const gap = await h.run<{ version: { version_number: number } | null }>(
      "get-policy",
      "reviewer",
      { policy_id: policy.id, as_of: "2023-12-31" },
    );
    expect(gap.version).toBeNull();
    const list = await h.run<{ items: { slug: string }[] }>("list-policies", "reviewer", {
      project_id: h.organization.projectId,
    });
    expect(list.items.map((p) => p.slug)).toContain("procurement");
    await expect(
      h.run("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "x",
        effective_from: "2025-01-01",
        effective_until: "2025-01-01",
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        JSON.stringify(e.details.issues) ===
          JSON.stringify([
            { path: ["effective_until"], message: "The version must end after it starts." },
          ]),
    );
    await expect(h.run("create-policy", "reviewer", { name: "x", slug: "x" })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted"),
    );
  });

  it("answers a taken slug at the slug, and saves no policy in an archived project", async () => {
    const taken = h.run("create-policy", "admin", { name: "Again", slug: "procurement" });
    await expect(taken).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        (e.details.issues as { message: string }[])[0]?.message ===
          "Another policy in the organization has the slug procurement.",
    );
    const { id: projectId } = await h.run<{ id: string }>("create-project", "admin", {
      name: "Policy shop",
    });
    const local = await h.run<{ id: string }>("create-policy", "admin", {
      project_id: projectId,
      name: "Local rule",
      slug: "local-rule",
    });
    await h.run("archive-project", "admin", { project_id: projectId });
    for (const [operation, input] of [
      ["create-policy", { project_id: projectId, name: "Later", slug: "later" }],
      ["save-policy-version", { policy_id: local.id, text: "T", effective_from: "2026-01-01" }],
    ] as const) {
      await expect(h.run(operation, "admin", input)).rejects.toSatisfy(
        (e) => isServiceError(e, "refused") && e.message.startsWith("Policy shop is archived"),
      );
    }
  });
});
