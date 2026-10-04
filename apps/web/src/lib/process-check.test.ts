import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { findingTarget, problemsOf } from "./process-check";

const invalid = (issues: { path: (string | number)[]; message: string }[]) =>
  new ApiError(400, {
    error: { code: "invalid", message: "Check the fields marked.", request_id: "r" },
    issues,
  });

describe("checking a process draft", () => {
  it("puts each issue of a 400 at its part's field, the process's, or with the rest", () => {
    expect(
      problemsOf(
        invalid([
          { path: ["definition", "requirements", 1, "name"], message: "Enter a name." },
          { path: ["definition", "requirements", 1, "name"], message: "Second." },
          {
            path: ["definition", "requirements", 0, "requires", "documents", 0, "type"],
            message: "Too small.",
          },
          { path: ["definition", "stages", 0, "name"], message: "Stage name." },
          { path: ["definition", "milestones", 2, "requires"], message: "Milestone." },
          { path: ["definition", "intake"], message: "Choose an intake form." },
          { path: ["definition", "description"], message: "Description." },
          { path: ["definition", "name"], message: "Process name." },
          { path: ["object_id"], message: "Object." },
        ]),
      ),
    ).toEqual({
      requirements: { 1: { name: "Enter a name." }, 0: { requires: "Too small." } },
      stages: { 0: { name: "Stage name." } },
      milestones: { 2: { requires: "Milestone." } },
      process: { intake: "Choose an intake form.", description: "Description." },
      other: ["Process name.", "Object."],
    });
    expect(problemsOf(new Error("no"))).toBeNull();
    expect(
      problemsOf(
        new ApiError(422, { error: { code: "refused", message: "No.", request_id: "r" } }),
      ),
    ).toBeNull();
  });

  it("ties a finding to its first requirement in the draft, else its first milestone", () => {
    const def = {
      requirements: [{ id: "legal" }],
      milestones: [{ id: "approved" }],
    } as ProcessDefinition;
    const finding = { code: "mandatory-bypass", level: "blocking" as const, message: "M." };
    expect(
      findingTarget(
        { ...finding, requirementIds: ["gone", "legal"], milestoneIds: ["approved"] },
        def,
      ),
    ).toEqual({ section: "requirements", id: "legal" });
    expect(
      findingTarget({ ...finding, requirementIds: ["gone"], milestoneIds: ["approved"] }, def),
    ).toEqual({
      section: "milestones",
      id: "approved",
    });
    expect(findingTarget({ ...finding, requirementIds: ["gone"] }, def)).toBeNull();
    expect(findingTarget(finding, def)).toBeNull();
  });
});
