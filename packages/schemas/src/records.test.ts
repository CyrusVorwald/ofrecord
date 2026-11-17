import { describe, expect, it } from "vitest";
import { retentionClasses } from "./lists.ts";
import { RetentionRules, retentionDefaults, retentionRuleFor } from "./records.ts";

const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.success ? [] : (r.error?.issues.map((i) => i.message) ?? []);

describe("retention classes (ADR 0018, section 8)", () => {
  it("cites a schedule for every class, and times only those the disposal job removes", () => {
    for (const c of retentionClasses) expect(retentionDefaults[c].citation).not.toBe("");
    const timed = retentionClasses.filter((c) => retentionDefaults[c].days !== null);
    expect(timed).toEqual(["intermediary_transcript", "personal_notes"]);
  });

  it("takes a Process's rule over the default, and keeps the default's days when it names none", () => {
    const rule = { class: "intermediary_transcript" as const, citation: "Agency 12, item 4" };
    const rules = [rule];
    expect(retentionRuleFor(rules, "intermediary_transcript")).toEqual({
      citation: "Agency 12, item 4",
      days: 30,
    });
    expect(retentionRuleFor([{ ...rule, days: 7 }], "intermediary_transcript").days).toBe(7);
    expect(retentionRuleFor(undefined, "page_revision")).toEqual({
      citation: "36 CFR 1222.12(c) (working files)",
      days: null,
    });
  });

  it("refuses a class named twice, and days on a class kept with the case", () => {
    expect(
      messages(
        RetentionRules.safeParse([
          { class: "brief", citation: "A" },
          { class: "brief", citation: "B" },
        ]),
      ),
    ).toEqual(["Name each class once."]);
    expect(
      messages(RetentionRules.safeParse([{ class: "case_file", citation: "A", days: 9 }])),
    ).toEqual(["This class is kept with the case, so it takes no days."]);
    expect(messages(RetentionRules.safeParse([{ class: "lead", citation: " " }]))).toEqual([
      "Enter the records schedule this follows.",
    ]);
  });
});
