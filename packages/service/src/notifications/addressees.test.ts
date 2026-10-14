import { describe, expect, it } from "vitest";
import { deadlineRecipients } from "./addressees.ts";

/** ADR 0017, section 8: a deadline's notices reach people, never an Agent, which reads none. */
describe("deadlineRecipients", () => {
  const persons = new Set(["rowan", "avery", "esme", "admin"]);
  const addressees = { escalation: ["esme"], administrators: ["admin"] };

  it("tells each person asked, and no one else, when no Agent is asked", () => {
    expect(deadlineRecipients(["rowan", "avery"], persons, addressees)).toEqual(["rowan", "avery"]);
  });

  it("tells the escalation's people in an Agent's place", () => {
    expect(deadlineRecipients(["intake-agent"], persons, addressees)).toEqual(["esme"]);
    expect(deadlineRecipients(["rowan", "intake-agent"], persons, addressees)).toEqual([
      "rowan",
      "esme",
    ]);
  });

  it("tells the administrators when the Requirement has no escalation of people", () => {
    expect(
      deadlineRecipients(["intake-agent"], persons, { escalation: [], administrators: ["admin"] }),
    ).toEqual(["admin"]);
    expect(
      deadlineRecipients(["intake-agent"], persons, {
        escalation: ["other-agent"],
        administrators: ["admin"],
      }),
    ).toEqual(["admin"]);
  });

  it("tells each person once", () => {
    expect(deadlineRecipients(["esme", "intake-agent"], persons, addressees)).toEqual(["esme"]);
  });
});
