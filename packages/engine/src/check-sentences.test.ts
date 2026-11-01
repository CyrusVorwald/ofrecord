import { describe, expect, it } from "vitest";
import {
  askStanding,
  checkDecidedSentence,
  checkDecideNote,
  checkedFor,
  type DecidingCheck,
  heldPrompt,
  heldSentence,
  overrideConfirmation,
  provingSentence,
  requesterSentence,
  requesterSummary,
  reviewerSentences,
  type StoredRun,
  trackRecordSentence,
  withChecksLine,
} from "./check-sentences.ts";
import { askStandingSentence } from "./return-ask-sentences.ts";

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

  it("says an administrator must act when the model refused the deployment's configuration (ports C-2)", () => {
    const refused = { result: "unavailable", unavailableReason: "configuration_error" } as const;
    expect(requesterSentence(run(refused))).toBe(
      "A check could not run. You can still submit. The model refused this deployment's configuration, so an administrator must fix it before checks can run.",
    );
    const held = run({ ...refused, settingInForce: "require" });
    expect(requesterSentence(held)).toBe(
      "A check could not run. Give a reason to submit without it. The model refused this deployment's configuration, so an administrator must fix it before checks can run.",
    );
    // The sentence asks for the reason itself, so no prompt repeats it.
    expect(heldPrompt(held)).toBeNull();
    expect(reviewerSentences(run(refused))).toEqual([
      "The check Vendor on the quote could not run when this was submitted.",
      "The model refused this deployment's configuration, so an administrator must fix it before checks can run.",
    ]);
  });

  it("asks for a person on a file written to steer the check, and gives the concern otherwise", () => {
    const steered = { result: "concern", steering: true } as const;
    expect(requesterSentence(run({ ...steered, document: "Quote" }))).toBe(
      "This file needs a person to look at it.",
    );
    expect(requesterSentence(run(steered))).toBe("The check Vendor on the quote found a concern.");
    expect(requesterSentence(run({ result: "concern", advice: "Add the signed quote" }))).toBe(
      "Add the signed quote.",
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
  it("names each result, never the model's confidence beside its track record (DECISIONS.md)", () => {
    expect(reviewerSentences(run())).toEqual(["The check Vendor on the quote found no concern."]);
    expect(reviewerSentences(run({ result: "concern", confidence: 0.005 }))).toEqual([
      "The check Vendor on the quote found a concern.",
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

  it("reads after a concern what it found, the sentence the requester reads", () => {
    const found = run({ result: "concern", compared: compared(), document: "Subaward agreement" });
    expect(reviewerSentences(found)).toEqual([
      "The check Vendor on the quote found a concern.",
      "The subaward agreement says 1,200.00 and Total says 1,250.00 USD.",
    ]);
    expect(reviewerSentences(found)[1]).toBe(requesterSentence(found));
    expect(reviewerSentences(run({ result: "concern", advice: "Add the signed quote" }))).toEqual([
      "The check Vendor on the quote found a concern.",
      "Add the signed quote.",
    ]);
  });

  it("says first that the text steered the check and that it was cut", () => {
    const steered = { result: "concern", steering: true, cut: true } as const;
    expect(reviewerSentences(run({ ...steered, document: "Quote" }))).toEqual([
      "This file contains text that seems written to influence the check.",
      "The check read only the first part of this file.",
      "The check Vendor on the quote found a concern.",
    ]);
    expect(reviewerSentences(run(steered))[0]).toBe(
      "What was entered seems written to influence the check.",
    );
  });

  it("gives the check's track record, or says it has none yet", () => {
    expect(trackRecordSentence({ hits: 4, scored: 5 })).toBe(
      "Reviewers agreed with this check in 4 of 5 scored runs.",
    );
    expect(trackRecordSentence({ hits: 0, scored: 1 })).toBe(
      "Reviewers agreed with this check in 0 of 1 scored runs.",
    );
    expect(trackRecordSentence({ hits: 0, scored: 0 })).toBe("This check has no track record yet.");
  });

  it("says a proving check is sampled at half until its runs are scored", () => {
    expect(provingSentence(60)).toBe(
      "This check is sampled at half until 60 of its runs are scored.",
    );
  });
});

describe("the line above the submit button", () => {
  it("counts the concerns, and says when a check has not run rather than that nothing was found", () => {
    expect(requesterSummary([run(), run()])).toBe(
      "The checks found nothing a reviewer is likely to send back.",
    );
    expect(requesterSummary([run(), run({ result: "unavailable" })])).toBe(
      "Some checks have not run yet.",
    );
    expect(requesterSummary([run({ result: "concern" }), run()])).toBe(
      "Before you submit: 1 thing a reviewer may send back.",
    );
    expect(requesterSummary([run({ result: "concern" }), run({ result: "concern" })])).toBe(
      "Before you submit: 2 things a reviewer may send back.",
    );
  });
});

describe("a held submit", () => {
  it("tells the requester what holds it, a missing input as a check that could not run", () => {
    const concern = run({ result: "concern", settingInForce: "require" });
    expect(heldSentence(concern)).toBe("The check Vendor on the quote found a concern.");
    const missing = { result: "unavailable", unavailableReason: "input_missing" } as const;
    expect(heldSentence(run({ ...missing, settingInForce: "require" }))).toBe(
      "A check could not run. Give a reason to submit without it.",
    );
    // The prompt asks for a reason wherever the sentence does not already.
    const prompt =
      "Fix this, or give a reason to submit anyway. The reviewer will see your reason.";
    const away = (unavailableReason: "no_text" | "timeout" | "input_missing") =>
      heldPrompt(run({ result: "unavailable", unavailableReason, settingInForce: "require" }));
    expect([heldPrompt(concern), away("no_text"), away("timeout"), away("input_missing")]).toEqual([
      prompt,
      prompt,
      null,
      null,
    ]);
  });

  it("confirms each check it submits past, with the reason as written and ended as a sentence", () => {
    expect(
      overrideConfirmation([
        { name: "Vendor on the quote", reasonKind: "check_wrong" },
        { name: "Total", reasonKind: "other", reason: "Trades as Acme" },
        { name: "Signature", reasonKind: "fix_later", reason: "Monday!" },
      ]),
    ).toBe(
      "This submits past the check Vendor on the quote. Reason: The check is wrong. This submits past the check Total. Reason: Other. Trades as Acme. This submits past the check Signature. Reason: Fixing it later. Monday!",
    );
    expect(overrideConfirmation([])).toBe("");
    expect(
      overrideConfirmation([
        { name: "ask:other:3", ask: "Sign the second page.", reasonKind: "fix_later" },
      ]),
    ).toBe(
      `${askStandingSentence("to_do", "Sign the second page.")} This submits anyway. Reason: Fixing it later.`,
    );
  });

  it("shows the reviewer who submitted past a concern or a check that could not run, and why", () => {
    const override = {
      person: "Riley Requester",
      reasonKind: "other",
      reason: "Trades as Acme.",
    } as const;
    expect(reviewerSentences(run({ result: "concern", override }))).toEqual([
      "The check Vendor on the quote found a concern.",
      "Riley Requester submitted despite this concern. Reason: Other. Trades as Acme.",
    ]);
    expect(
      reviewerSentences(
        run({
          result: "unavailable",
          override: { ...override, reasonKind: "fix_later", reason: null },
        }),
      ),
    ).toEqual([
      "The check Vendor on the quote could not run when this was submitted.",
      "Riley Requester submitted without this check. Reason: Fixing it later.",
    ]);
  });
});

describe("what a submission is checked for", () => {
  it("names each Check as the engine joins a list, and nothing for none", () => {
    expect(checkedFor(["Vendor on quote"])).toBe(
      "What you submit is checked for: Vendor on quote.",
    );
    expect(checkedFor(["Vendor named", "Vendor on quote", "Quoted amount"])).toBe(
      "What you submit is checked for: Vendor named, Vendor on quote, and Quoted amount.",
    );
    expect(checkedFor([])).toBeNull();
  });
});

describe("a check that decides", () => {
  it("names one check and its confidence, or how many and the lowest, each as a whole percent", () => {
    const decided = (checks: DecidingCheck[]) =>
      checkDecidedSentence({ requirement: "Terms acknowledged", outcome: "Acknowledge", checks });
    expect(decided([{ name: "Quote signed", confidence: 0.805 }])).toBe(
      "Terms acknowledged: Acknowledge, by the check Quote signed at confidence 81%.",
    );
    expect(
      decided([
        { name: "Quote signed", confidence: 0.996 },
        { name: "Vendor on quote", confidence: 0.904 },
      ]),
    ).toBe("Terms acknowledged: Acknowledge, by 2 checks, lowest confidence 90%.");
  });

  it("notes a check may decide before any run, a spot check when sampled, and otherwise a person", () => {
    expect(checkDecideNote({ ran: false, sampled: false })).toBe(
      "A check may complete this without a person.",
    );
    expect(checkDecideNote({ ran: true, sampled: true })).toBe(
      "You are asked because this item was picked for a spot check.",
    );
    expect(checkDecideNote({ ran: true, sampled: false })).toBe(
      "A check looked at this and left it to a person.",
    );
  });
});

describe("what a run about a return's ask says", () => {
  const ask = (
    patch: Partial<NonNullable<StoredRun["ask"]>> = {},
    result: StoredRun["result"] = "clear",
  ) =>
    run({
      result,
      ask: {
        text: "Replace the quote.",
        suggestion: false,
        answered: true,
        kind: "document",
        ...patch,
      },
    });
  it("says nothing of a suggestion", () => {
    const suggestion = ask({ suggestion: true });
    expect(requesterSentence(suggestion)).toBeNull();
    expect(reviewerSentences(suggestion)).toEqual([]);
  });

  it("is done when clear, which only the reviewer is told", () => {
    expect(requesterSentence(ask())).toBeNull();
    expect(reviewerSentences(ask())).toEqual([askStandingSentence("done", "Replace the quote.")]);
  });

  it("doubts a concern a model answered, and is still to do on one a test in code found", () => {
    const doubt = ask({}, "concern");
    const said = askStandingSentence("doubt", "Replace the quote.");
    expect(requesterSentence(doubt)).toBe(said);
    expect(reviewerSentences(doubt)).toEqual([said]);
    const todo = ask({ answered: false }, "concern");
    expect(heldSentence(todo)).toBe(askStandingSentence("to_do", "Replace the quote."));
    expect(heldPrompt(todo)).toBe(
      "Fix this, or give a reason to submit anyway. The reviewer will see your reason.",
    );
  });

  it("leaves an ask in the reviewer's words to them when the model is not sure or away", () => {
    for (const result of ["unsure", "unavailable"] as const) {
      const other = ask({ kind: "other", text: "Sign it." }, result);
      expect(requesterSentence(other)).toBe(askStandingSentence("judge", "Sign it."));
      expect(requesterSentence(ask({}, result))).toBeNull();
    }
  });

  it("shows the reviewer the reason given past it", () => {
    const override = { person: "Riley Requester", reasonKind: "fix_later", reason: null } as const;
    expect(reviewerSentences({ ...ask({ answered: false }, "concern"), override })).toEqual([
      askStandingSentence("to_do", "Replace the quote."),
      "Riley Requester submitted despite this concern. Reason: Fixing it later.",
    ]);
  });
});

describe("where a return's ask stands", () => {
  const stands = (
    kind: Parameters<typeof askStanding>[0]["kind"],
    passed: boolean,
    result: StoredRun["result"] | null,
    resubmitted = false,
    answered = true,
  ) => askStanding({ kind, passed, run: result && { result, answered }, resubmitted });

  it("reads an ask about a check by the check's run: done when clear, else still to do, then the reviewer's", () => {
    expect(stands("check", false, "clear")).toBe("done");
    expect(stands("check", false, "concern", true)).toBe("to_do");
    expect(stands("check", false, null)).toBe("to_do");
    expect(stands("check", false, "unsure", true)).toBe("judge");
    expect(stands("check", false, null, true)).toBe("judge");
  });

  it("is still to do while its test in code fails, whatever ran", () => {
    for (const kind of ["document", "field", "other"] as const)
      expect(stands(kind, false, "clear", true)).toBe("to_do");
  });

  it("reads a passed test by its run: the doubt on an answered concern, done or the reviewer's otherwise", () => {
    expect(stands("document", true, "clear")).toBe("done");
    expect(stands("field", true, "concern")).toBe("doubt");
    expect(stands("field", true, "concern", false, false)).toBe("to_do");
    expect(stands("document", true, "unavailable")).toBe("done");
    expect(stands("document", true, null)).toBe("done");
    expect(stands("other", true, "unsure")).toBe("judge");
    // A model's yes never marks the reviewer's own words done: nobody may have done them.
    expect(stands("other", true, "clear", true)).toBe("judge");
    expect(stands("other", true, null)).toBe("to_do");
    expect(stands("other", true, null, true)).toBe("judge");
  });
});

describe("withChecksLine", () => {
  const waits = {
    kind: "dependencies" as const,
    met: true,
    sentence: "Budget review is satisfied.",
  };
  const due = { kind: "deadline" as const, met: true, sentence: "It is due on 3 May 2026." };
  it("puts the Checks' line after what it waits for, naming a lone Check and counting several", () => {
    expect(withChecksLine([waits, due], [{ name: "Vendor", result: "clear" }])).toEqual([
      waits,
      { kind: "checks", met: true, sentence: "The checks found no concern." },
      due,
    ]);
    expect(
      withChecksLine(
        [due],
        [
          { name: "Vendor", result: "concern" },
          { name: "Amount", result: "unavailable" },
          { name: "Dates", result: "unavailable" },
        ],
      ),
    ).toEqual([
      {
        kind: "checks",
        met: false,
        sentence: "The check Vendor found a concern. 2 checks could not run.",
        // Three things to look at, as the line above counts them.
        things: 3,
      },
      due,
    ]);
    expect(withChecksLine([due], [])).toEqual([due]);
  });

  it("never says no concern while a Check is still running, naming a lone one and counting several", () => {
    expect(
      withChecksLine(
        [due],
        [
          { name: "Vendor on quote", result: "clear" },
          { name: "Dates", result: "running" },
        ],
      ),
    ).toEqual([
      {
        kind: "checks",
        met: false,
        sentence: "The check Dates is still running.",
        running: true,
        things: 1,
      },
      due,
    ]);
    expect(
      withChecksLine(
        [],
        [
          { name: "Vendor on quote", result: "concern" },
          { name: "Dates", result: "running" },
          { name: "Amount", result: "running" },
        ],
      ),
    ).toEqual([
      {
        kind: "checks",
        met: false,
        sentence: "The check Vendor on quote found a concern. 2 checks are still running.",
        things: 1,
      },
    ]);
  });
});
