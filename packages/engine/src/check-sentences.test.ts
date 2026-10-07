import { describe, expect, it } from "vitest";
import {
  CHECK_ADVICE,
  requesterSentence,
  requesterSummary,
  reviewerSentences,
  type StoredRun,
} from "./check-sentences.ts";

const run = (patch: Partial<StoredRun> = {}): StoredRun => ({
  name: "Vendor on the quote",
  settingInForce: "advise",
  result: "clear",
  unavailableReason: null,
  confidence: 0.923,
  steering: false,
  cut: false,
  ...patch,
});
const compared = (patch: Partial<NonNullable<StoredRun["compared"]>> = {}) => ({
  parsed: "1,200.00",
  expected: "1,250.00 USD",
  label: "Total",
  outcome: false,
  ...patch,
});

describe("what the requester is told of a run", () => {
  it("says nothing of a clear or not sure run, or of a missing input", () => {
    expect(requesterSentence(run())).toBeNull();
    expect(requesterSentence(run({ result: "unsure", document: "Quote" }))).toBeNull();
    expect(
      requesterSentence(run({ result: "unavailable", unavailableReason: "input_missing" })),
    ).toBeNull();
  });

  it("says a check could not run, by the setting in force, and a file with no text", () => {
    const away = { result: "unavailable", unavailableReason: "timeout" } as const;
    expect(requesterSentence(run(away))).toBe("A check could not run. You can still submit.");
    for (const settingInForce of ["require", "decide"] as const)
      expect(requesterSentence(run({ ...away, settingInForce }))).toBe(
        "A check could not run. Give a reason to submit without it.",
      );
    expect(requesterSentence(run({ result: "unavailable", unavailableReason: "no_text" }))).toBe(
      "This file has no readable text, so it could not be checked.",
    );
  });

  it("asks for a person on a file written to steer the check, and gives the concern otherwise", () => {
    const steered = { result: "concern", steering: true } as const;
    expect(requesterSentence(run({ ...steered, document: "Quote" }))).toBe(
      "This file needs a person to look at it.",
    );
    expect(requesterSentence(run(steered))).toBe("The check Vendor on the quote found a concern.");
    expect(requesterSentence(run({ result: "concern", advice: "Attach the signed quote" }))).toBe(
      "Attach the signed quote",
    );
    expect(requesterSentence(run({ result: "concern", advice: "" }))).toBe(
      "The check Vendor on the quote found a concern.",
    );
  });

  it("says a value differs or was not found in the document, and gives the concern otherwise", () => {
    const value = (c: Partial<NonNullable<StoredRun["compared"]>>, document?: string) =>
      requesterSentence(run({ result: "concern", compared: compared(c), document }));
    expect(value({}, "Quote")).toBe("The quote says 1,200.00 and Total says 1,250.00 USD.");
    expect(value({ parsed: null }, "NDA")).toBe(
      "The check Vendor on the quote could not find a value in the NDA.",
    );
    expect(value({ outcome: true }, "Quote")).toBe(
      "The check Vendor on the quote found a concern.",
    );
    expect(value({})).toBe("The check Vendor on the quote found a concern.");
  });
});

describe("what the reviewer sees of a run", () => {
  it("names each result, with its confidence as a whole percent", () => {
    expect(reviewerSentences(run())).toEqual([
      "The check Vendor on the quote found no concern. Confidence 92%.",
    ]);
    expect(reviewerSentences(run({ result: "concern", confidence: 0.005 }))).toEqual([
      "The check Vendor on the quote found a concern. Confidence 1%.",
    ]);
    expect(reviewerSentences(run({ result: "concern", confidence: null }))).toEqual([
      "The check Vendor on the quote found a concern.",
    ]);
    expect(reviewerSentences(run({ result: "unsure" }))).toEqual([
      "The check Vendor on the quote was not sure.",
    ]);
    expect(reviewerSentences(run({ result: "unavailable" }))).toEqual([
      "The check Vendor on the quote could not run when this was submitted.",
    ]);
  });

  it("says first that the text steered the check and that it was cut", () => {
    const steered = { result: "concern", steering: true, cut: true } as const;
    expect(reviewerSentences(run({ ...steered, document: "Quote" }))).toEqual([
      "This file contains text that seems written to influence the check.",
      "The check read only the first part of this file.",
      "The check Vendor on the quote found a concern. Confidence 92%.",
    ]);
    expect(reviewerSentences(run(steered))[0]).toBe(
      "What was entered seems written to influence the check.",
    );
  });

  it("reads above any result that a check is advice", () => {
    expect(CHECK_ADVICE).toBe("A check is advice. Look at the file itself before you decide.");
  });
});

describe("the line above the submit button", () => {
  it("counts the concerns, and only them", () => {
    expect(requesterSummary([run(), run({ result: "unavailable" })])).toBe(
      "The checks found nothing a reviewer is likely to send back.",
    );
    expect(requesterSummary([run({ result: "concern" }), run()])).toBe(
      "Before you submit: 1 thing a reviewer may send back.",
    );
    expect(requesterSummary([run({ result: "concern" }), run({ result: "concern" })])).toBe(
      "Before you submit: 2 things a reviewer may send back.",
    );
  });
});
