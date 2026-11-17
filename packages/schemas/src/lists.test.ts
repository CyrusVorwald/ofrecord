import { describe, expect, it } from "vitest";
import {
  atOnceNoticeKinds,
  booleanAttributeTypes,
  dateAttributeTypes,
  draftStatuses,
  heldNoticeKinds,
  isJudgement,
  judgementKinds,
  notificationKinds,
  requirementKinds,
  requirementStatuses,
  slugWords,
  storedDraftStatuses,
  storedRequirementStatuses,
} from "./lists.ts";

describe("the judgements", () => {
  it("are a review and an approval, among the kinds a Requirement may be", () => {
    expect(judgementKinds).toEqual(["review", "approval"]);
    for (const kind of judgementKinds) expect(requirementKinds).toContain(kind);
  });

  it("tell a judgement from an action, and from text that names no kind", () => {
    expect(requirementKinds.filter(isJudgement)).toEqual(["review", "approval"]);
    expect(isJudgement("Review")).toBe(false);
    expect(isJudgement("")).toBe(false);
  });
});

describe("a slug as words", () => {
  it("says each dash as a space", () => {
    expect(slugWords("claude-code")).toBe("claude code");
  });
});

describe("the attribute types a literal is compared with", () => {
  it("are the date and timestamp types for a date, and the checkbox for a boolean", () => {
    expect(dateAttributeTypes).toEqual(["date", "timestamp"]);
    expect(booleanAttributeTypes).toEqual(["checkbox"]);
  });
});

describe("a stored list beside its contract's", () => {
  it("stores a Requirement's status less the three the engine's storedStatus keeps as another", () => {
    // `blocked` and `ended` are stored as `open`, and `needs_reconfirmation` as `satisfied`.
    const derived = ["blocked", "ended", "needs_reconfirmation"];
    expect([...storedRequirementStatuses]).toEqual(
      requirementStatuses.filter((status) => !derived.includes(status)),
    );
  });

  it("stores a Draft's status less stale, which is derived on every read (ADR 0013, section 4)", () => {
    expect([...storedDraftStatuses]).toEqual(draftStatuses.filter((status) => status !== "stale"));
  });

  it("stores every notice kind: those held or sent at once, never both, the daily summary, and those no setting governs", () => {
    // A reminder a person set, told in the Inbox alone (wave 7, IW-7), and an outside participant's
    // receipt and its acceptance, which no Member's setting governs (wave 7, outside O21).
    const kinds = [
      ...atOnceNoticeKinds,
      ...heldNoticeKinds,
      "digest",
      "self_reminder",
      "received",
      "accepted",
    ];
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds.sort()).toEqual([...notificationKinds].sort());
  });
});
