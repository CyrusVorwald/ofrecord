import { savePolicyVersion } from "@ofrecord/schemas/contracts/policies";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, isNotPermitted } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("policy operations", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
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
    const asOf = (as_of: string) =>
      h.run<{ version: { version_number: number } | null }>("get-policy", "reviewer", {
        policy_id: policy.id,
        as_of,
      });
    // A version's last day is the day before its end.
    expect((await asOf("2025-01-01")).version).toBeNull();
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
    expect((await asOf("2024-06-30")).version?.version_number).toBe(1);
    expect((await asOf("2023-12-31")).version).toBeNull();
    // Where two versions are in force, the one in force from later answers.
    await h.run("save-policy-version", "admin", {
      policy_id: policy.id,
      text: "Version three.",
      effective_from: "2025-06-01",
    });
    expect((await asOf("2025-07-01")).version?.version_number).toBe(3);
    // The later-starting answers, not the later-saved: version 4 covers the day too, from earlier.
    await h.run("save-policy-version", "admin", {
      policy_id: policy.id,
      text: "Version four.",
      effective_from: "2025-03-01",
    });
    expect((await asOf("2025-07-01")).version?.version_number).toBe(3);
    expect((await asOf("2025-04-01")).version?.version_number).toBe(4);
    // On the same start day, the higher version number.
    await h.run("save-policy-version", "admin", {
      policy_id: policy.id,
      text: "Version five.",
      effective_from: "2025-06-01",
    });
    expect((await asOf("2025-07-01")).version?.version_number).toBe(5);
    // The contract words each issue, and its own test pins it: the service answers its issues at
    // their paths, in the words the contract's own parse of the same input gives, each with the
    // code the service gives every invalid field.
    const owner = (input: Record<string, unknown>) =>
      (savePolicyVersion.input.safeParse(input).error?.issues ?? []).map(({ path, message }) => ({
        path,
        message,
        code: "invalid_value",
      }));
    const someId = "0190f5a4-7c1e-7d3a-9b2f-1a2b3c4d5e6f";
    // An end on its start comes back with the other fields' problems in one answer.
    const endedInput = {
      text: "x",
      effective_from: "2025-01-01",
      effective_until: "2025-01-01",
      source_url: "example",
    };
    const ended = h.run("save-policy-version", "admin", { policy_id: policy.id, ...endedInput });
    await expect(ended).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(ended).rejects.toMatchObject({
      details: { issues: [{ path: ["source_url"] }, { path: ["effective_until"] }] },
    });
    await expect(ended).rejects.toHaveProperty(
      "details.issues",
      owner({ policy_id: someId, ...endedInput }),
    );
    const emptyInput = { text: "", effective_from: "2025-02-30" };
    const empty = h.run("save-policy-version", "admin", { policy_id: policy.id, ...emptyInput });
    await expect(empty).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(empty).rejects.toMatchObject({
      details: { issues: [{ path: ["text"] }, { path: ["effective_from"] }] },
    });
    await expect(empty).rejects.toHaveProperty(
      "details.issues",
      owner({ policy_id: someId, ...emptyInput }),
    );
    await expect(h.run("create-policy", "reviewer", { name: "x", slug: "x" })).rejects.toSatisfy(
      isNotPermitted,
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

  it("lists a project's policies only to those who read the project", async () => {
    await h.run("create-policy", "admin", { name: "Travel", slug: "organization-policy" });
    await h.run("create-policy", "admin", {
      project_id: h.organization.projectId,
      name: "Purchasing",
      slug: "project-policy",
    });
    const slugs = async (person: "reviewer" | "approver", input: { project_id?: string }) =>
      (await h.run<{ items: { slug: string }[] }>("list-policies", person, input)).items.map(
        (p) => p.slug,
      );
    const both = ["organization-policy", "project-policy"];
    expect(await slugs("reviewer", { project_id: h.organization.projectId })).toEqual(
      expect.arrayContaining(both),
    );
    expect(await slugs("reviewer", {})).toEqual(expect.arrayContaining(both));
    await h.revokeGrants("approver");
    const outside = await slugs("approver", {});
    expect(outside).toContain("organization-policy");
    expect(outside).not.toContain("project-policy");
  });
});
