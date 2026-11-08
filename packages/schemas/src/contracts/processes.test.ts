import { describe, expect, it } from "vitest";
import { enableTemplate } from "./processes.ts";

const id = "0190a000-0000-7000-8000-000000000001";
const problems = (result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((i) => [i.path.join("."), i.message]) ?? [];

// A fallback Role is picked from a list, so its refusal says choose (diff review 3).
describe("a template's fallback role", () => {
  it("is named, and asked for as a choice", () => {
    const enable = (fallback_role: string) =>
      problems(enableTemplate.input.safeParse({ project_id: id, template: "t", fallback_role }));
    expect(enable("Finance director")).toEqual([]);
    expect(enable("  ")).toEqual([["fallback_role", "Choose a role."]]);
    expect(enable("a\nb").map(([p]) => p)).toEqual(["fallback_role"]);
  });
});
