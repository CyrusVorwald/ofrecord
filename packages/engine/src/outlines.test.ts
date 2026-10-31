import type { Outline, ProcessDefinition } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { describe, expect, it } from "vitest";
import { purchaseRequest, references } from "./fixtures/purchase-request.ts";
import { verify } from "./verify.ts";

/** Verification of a Process version's Outlines (docs/process-definition.md, Outlines). */
const memo: Outline = {
  id: "budget-memo",
  kind: "memo",
  name: "Budget memo",
  requirement: "budget",
  facts: ["amount"],
  sections: [
    { heading: "Background", instruction: "What is being bought and why." },
    { heading: "Finding", instruction: "Whether the budget covers it." },
  ],
};
const withOutlines = (...outlines: Outline[]): ProcessDefinition => ({
  ...purchaseRequest,
  outlines,
});
/** What a definition's outlines add to the findings of the definition without them. */
const outlineFindings = (d: ProcessDefinition) => {
  const base = new Set(verify(purchaseRequest, references).findings.map((f) => f.message));
  return verify(d, references)
    .findings.filter((f) => !base.has(f.message))
    .map((f) => [f.code, f.level, f.message])
    .sort((a, b) => byCodeUnit(String(a[0]), String(b[0])));
};

describe("outlines", () => {
  it("passes a sound outline with nothing to say", () => {
    expect(outlineFindings(withOutlines(memo))).toEqual([]);
  });

  it("refuses an outline with no section", () => {
    expect(outlineFindings(withOutlines({ ...memo, sections: [] }))).toEqual([
      ["outline-empty", "blocking", "The outline Budget memo has no section. Add one."],
    ]);
  });

  it("refuses two sections with one heading, ignoring case and the spaces around it", () => {
    const [background] = memo.sections;
    if (!background) throw new Error("the memo has no section");
    const sections = [
      background,
      { heading: " Finding ", instruction: "Whether the budget covers it." },
      { heading: "finding", instruction: "Again." },
    ];
    expect(outlineFindings(withOutlines({ ...memo, sections }))).toEqual([
      [
        "outline-duplicate-heading",
        "blocking",
        "The outline Budget memo has two sections headed finding.",
      ],
    ]);
  });

  it("refuses a requirement the definition lacks and a fact that is no attribute", () => {
    expect(
      outlineFindings(withOutlines({ ...memo, requirement: "audit", facts: ["colour"] })),
    ).toEqual([
      [
        "outline-unknown-fact",
        "blocking",
        "The outline Budget memo fills the fact colour, which is not an attribute of this object.",
      ],
      [
        "unknown-reference",
        "blocking",
        "The outline Budget memo refers to audit, which does not exist.",
      ],
    ]);
  });

  it("refuses two outlines with one id", () => {
    const report = verify(withOutlines(memo, { ...memo, name: "Another" }), references);
    expect(report.findings.filter((f) => f.code === "duplicate-id").map((f) => f.message)).toEqual([
      "Two outlines share the id budget-memo.",
    ]);
  });
});

/** A Process's key facts (wave 7): each an Attribute of its Object, or the version is refused. */
describe("key facts", () => {
  const keyed = (keyFacts: string[]) =>
    verify({ ...purchaseRequest, keyFacts }, references)
      .findings.filter((f) => f.code === "key-fact-unknown")
      .map((f) => [f.level, f.message]);

  it("refuses a key fact named twice", () => {
    expect(
      verify({ ...purchaseRequest, keyFacts: ["amount", "amount"] }, references)
        .findings.filter((f) => f.code === "key-fact-duplicate")
        .map((f) => f.message),
    ).toEqual(["The key fact amount is named twice. Name each once."]);
  });

  it("passes attributes and refuses anything else", () => {
    expect(keyed(["amount", "vendor"])).toEqual([]);
    expect(keyed(["amount", "colour"])).toEqual([
      ["blocking", "The key fact colour is not an attribute of this object."],
    ]);
  });
});
