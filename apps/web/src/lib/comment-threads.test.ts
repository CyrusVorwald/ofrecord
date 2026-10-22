import type { EvidenceItem } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { earlierVersionOf, resolvedLine } from "./comment-threads";

const V1 = "0190a000-0000-7000-8000-000000000001";
const V2 = "0190a000-0000-7000-8000-000000000002";
const E1 = "0190a000-0000-7000-8000-0000000000e1";

const item = (fields: Partial<EvidenceItem>) =>
  ({
    id: E1,
    document_version_id: V1,
    current_version_id: V1,
    document_name: "Quote",
    superseded_by_evidence_id: null,
    superseded_sentence: null,
    ...fields,
  }) as EvidenceItem;

describe("earlierVersionOf", () => {
  it("marks a comment citing a version the case has moved past, and nothing else", () => {
    const cites = `See [the quote](cite:document_version/${V1}).`;
    expect(earlierVersionOf(cites, [item({})])).toBeNull();
    expect(earlierVersionOf(cites, [item({ current_version_id: V2 })])).toBe(
      "A newer version of Quote is current.",
    );
    expect(
      earlierVersionOf(`[it](cite:evidence/${E1})`, [
        item({ superseded_by_evidence_id: V2, superseded_sentence: "The quote was replaced." }),
      ]),
    ).toBe("The quote was replaced.");
    // A version the case does not hold, no citation, or a deleted body says nothing.
    expect(earlierVersionOf(`[x](cite:document_version/${V2})`, [item({})])).toBeNull();
    expect(earlierVersionOf("No citation.", [item({ current_version_id: V2 })])).toBeNull();
    expect(earlierVersionOf(null, [])).toBeNull();
  });
});

describe("resolvedLine", () => {
  it("says who resolved a thread and how many comments it holds", () => {
    expect(resolvedLine("Ada Approver", 1)).toBe("Resolved by Ada Approver · 1 comment");
    expect(resolvedLine("Ada Approver", 3)).toBe("Resolved by Ada Approver · 3 comments");
  });
});
