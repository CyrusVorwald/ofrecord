import { describe, expect, it } from "vitest";
import { permissionNames } from "./lists.ts";
import {
  joinableRole,
  organizationOnly,
  organizationOnlyText,
  permissionText,
  roleSummary,
} from "./permission-text.ts";

describe("what a role allows, in plain words (SA-4)", () => {
  it("says every permission in one sentence", () => {
    expect(Object.keys(permissionText).sort()).toEqual([...permissionNames].sort());
    for (const sentence of Object.values(permissionText)) {
      expect(sentence).toMatch(/^[A-Z][^—!]*\.$/);
    }
  });

  it("marks a role with an organization permission as granted across the organization", () => {
    expect(organizationOnly(["project.read", "org.audit.read"])).toBe(true);
    expect(organizationOnly(["project.read", "project.manage"])).toBe(false);
    expect(organizationOnlyText("Admin")).toBe("Admin is granted across the organization.");
  });

  it("lets people who join by domain take only a role that manages nothing (review S3)", () => {
    expect(joinableRole(["project.read", "project.write", "project.assignments.complete"])).toBe(
      true,
    );
    for (const manages of [
      "org.audit.read",
      "project.manage",
      "project.definitions.manage",
      "project.assignments.manage",
    ])
      expect(joinableRole(["project.read", manages]), manages).toBe(false);
  });

  it("sums a role up in one line", () => {
    expect(roleSummary(permissionNames)).toBe("Administers the organization.");
    expect(
      roleSummary([
        "project.read",
        "project.cases.read_all",
        "project.write",
        "project.assignments.complete",
      ]),
    ).toBe("Decides what they are asked and reads every case.");
    expect(roleSummary(["project.read", "project.write", "project.assignments.complete"])).toBe(
      "Decides what they are asked and reads their own cases.",
    );
    expect(
      roleSummary(["project.read", "project.cases.read_all", "project.audit_package.generate"]),
    ).toBe("Reads every case.");
    expect(
      roleSummary([
        "project.manage",
        "project.read",
        "project.cases.read_all",
        "project.write",
        "project.assignments.complete",
      ]),
    ).toBe("Administers a project, decides what they are asked, and reads every case.");
    expect(roleSummary([])).toBe("Holds no permission yet.");
  });
});
