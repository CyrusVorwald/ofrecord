import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { citeOptions, citingRequirements } from "./policies";

const requirement = (id: string, cites?: string[]): ProcessDefinition["requirements"][number] => ({
  id,
  name: `Name of ${id}`,
  kind: "review",
  satisfiedBy: { any: true },
  assignment: { role: "Finance" },
  ...(cites ? { cites } : {}),
});

const version = {
  definition: {
    schemaVersion: 2,
    name: "Purchase request",
    intake: "purchase-request",
    requirements: [
      requirement("legal", ["procurement-policy"]),
      requirement("budget", ["delegation-of-authority", "procurement-policy"]),
      requirement("quote", ["delegation-of-authority"]),
      requirement("documents"),
    ],
    milestones: [],
  } satisfies ProcessDefinition,
  sentences: {
    requirements: { legal: "Sentence of legal.", quote: "Sentence of quote." },
    stages: {},
    milestones: {},
  },
};

describe("the requirements that cite a policy", () => {
  it("are those whose cites hold its slug, in the definition's order, in the engine's sentence", () => {
    expect(citingRequirements(version, "procurement-policy")).toEqual([
      { id: "legal", name: "Name of legal", sentence: "Sentence of legal." },
      // A version saved before its sentences were stored names the requirement.
      { id: "budget", name: "Name of budget", sentence: "Name of budget" },
    ]);
    expect(citingRequirements(version, "delegation-of-authority").map((r) => r.id)).toEqual([
      "budget",
      "quote",
    ]);
  });

  it("are none for a slug nothing cites, or a process with no version", () => {
    expect(citingRequirements(version, "travel")).toEqual([]);
    expect(citingRequirements(null, "procurement-policy")).toEqual([]);
  });
});

describe("citeOptions", () => {
  it("lists the project's own policies first, then the organization's that no own one shadows", () => {
    expect(
      citeOptions([
        { slug: "far", name: "Federal Acquisition Regulation", project_id: null },
        { slug: "procurement", name: "Organization procurement", project_id: null },
        { slug: "procurement", name: "Project procurement", project_id: "p1" },
      ]),
    ).toEqual([
      { value: "procurement", label: "Project procurement", group: "This project's policies" },
      { value: "far", label: "Federal Acquisition Regulation", group: "Organization policies" },
    ]);
  });
});
