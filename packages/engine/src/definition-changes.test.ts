import { describe, expect, it } from "vitest";
import { definitionChanges } from "./definition-changes.ts";
import { check, withChecks } from "./fixtures/checks.ts";
import { references } from "./fixtures/purchase-request.ts";

const quote = check("quote", "Quote check");
const before = withChecks({ requirements: { documents: [quote] } });
const changes = (checks: (typeof quote)[]) =>
  definitionChanges(before, withChecks({ requirements: { documents: checks } }), references);

describe("definitionChanges of checks", () => {
  it("says a setting alone moves", () => {
    expect(changes([{ ...quote, setting: "require" }])).toEqual([
      "Quote check moves from advise to require.",
    ]);
  });

  it("says a check is added", () => {
    expect(changes([quote, check("named", "Vendor named")])).toEqual([
      "This adds the check Vendor named.",
    ]);
  });

  it("says a check changes when more than its setting does", () => {
    expect(changes([{ ...quote, question: "Is it signed?" }])).toEqual([
      "This changes the check Quote check.",
    ]);
    expect(changes([{ ...quote, question: "Is it signed?", setting: "require" }])).toEqual([
      "This changes the check Quote check.",
    ]);
  });
});
