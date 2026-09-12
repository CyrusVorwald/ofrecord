import { describe, it, expect } from "vitest";
import { verify } from "../src/verify.js";
import type { ProcessDefinition } from "../src/definition.js";

/** Purchase request where Legal review is mandatory but the small-purchase
 *  path skips it — the acceptance-criterion case (brief §7). */
const bypassable: ProcessDefinition = {
  name: "Purchase request (broken)",
  start: ["intake"],
  steps: [
    { id: "intake", name: "Intake", kind: "intake", outcomes: [
      { name: "Under threshold", to: "budget" },
      { name: "Over threshold", to: "legal" },
    ]},
    { id: "legal", name: "Legal review", kind: "decision", mandatory: true, outcomes: [
      { name: "Approve", to: "budget" },
      { name: "Return", to: "intake" },
    ]},
    { id: "budget", name: "Budget review", kind: "decision", outcomes: [
      { name: "Approve", to: "final" },
      { name: "Reject", to: "END" },
    ]},
    { id: "final", name: "Final approval", kind: "decision", outcomes: [
      { name: "Approve", to: "END" },
      { name: "Reject", to: "END" },
    ]},
  ],
};

const fixed: ProcessDefinition = {
  ...bypassable,
  name: "Purchase request",
  steps: bypassable.steps.map((s) =>
    s.id === "intake"
      ? { ...s, outcomes: [
          { name: "Under threshold", to: "legal" },
          { name: "Over threshold", to: "legal" },
        ]}
      : s
  ),
};

describe("verification-on-save", () => {
  it("flags a bypassable mandatory step, in plain language", () => {
    const report = verify(bypassable);
    expect(report.sound).toBe(false);
    const msg = report.findings.map((f) => f.message).join(" ");
    expect(msg).toContain("Legal review");
    expect(msg).toContain("without passing");
    // No engine vocabulary leaks into user-facing sentences (brief §7).
    for (const banned of ["Petri", "place", "transition", "token", "marking"])
      expect(msg.toLowerCase()).not.toContain(banned.toLowerCase());
  });

  it("passes the fixed version", () => {
    const report = verify(fixed);
    expect(report.sound).toBe(true);
    expect(report.findings[0].message).toContain("Every case reaches a final decision");
  });

  it("verifies parallel branches that join (AND-split / AND-join)", () => {
    const parallel: ProcessDefinition = {
      name: "Parallel reviews",
      start: ["intake"],
      steps: [
        { id: "intake", name: "Intake", kind: "intake",
          outcomes: [{ name: "Submit", to: ["legal", "budget"] }] },
        { id: "legal", name: "Legal review", kind: "decision",
          outcomes: [{ name: "Approve", to: "final" }] },
        { id: "budget", name: "Budget review", kind: "decision",
          outcomes: [{ name: "Approve", to: "final" }] },
        { id: "final", name: "Final approval", kind: "decision", join: "all",
          outcomes: [{ name: "Approve", to: "END" }] },
      ],
    };
    expect(verify(parallel).sound).toBe(true);
  });

  it("detects a case that can finish with a branch still open", () => {
    const improper: ProcessDefinition = {
      name: "Improper completion",
      start: ["intake"],
      steps: [
        { id: "intake", name: "Intake", kind: "intake",
          outcomes: [{ name: "Submit", to: ["a", "b"] }] },
        { id: "a", name: "Review A", kind: "decision",
          outcomes: [{ name: "Approve", to: "END" }] },   // finishes while B is open
        { id: "b", name: "Review B", kind: "decision",
          outcomes: [{ name: "Approve", to: "END" }] },
      ],
    };
    const report = verify(improper);
    expect(report.sound).toBe(false);
    expect(report.findings.some((f) => f.message.includes("still open"))).toBe(true);
  });

  it("detects deadlock from a join that can never satisfy", () => {
    const deadlocked: ProcessDefinition = {
      name: "Deadlock",
      start: ["intake"],
      steps: [
        { id: "intake", name: "Intake", kind: "intake",
          outcomes: [{ name: "Submit", to: "a" }] },      // only one branch feeds the join
        { id: "a", name: "Review A", kind: "decision",
          outcomes: [{ name: "Approve", to: "final" }] },
        { id: "b", name: "Review B", kind: "decision",
          outcomes: [{ name: "Approve", to: "final" }] },
        { id: "final", name: "Final", kind: "decision", join: "all",
          outcomes: [{ name: "Approve", to: "END" }] },
      ],
    };
    const report = verify(deadlocked);
    expect(report.sound).toBe(false);
    expect(report.findings.some((f) => f.message.includes("stuck"))).toBe(true);
  });
});
