import { guessedByRule, typeByName, typesForFiles } from "@ofrecord/schemas/file-type";
import { describe, expect, it } from "vitest";
import { offerSentence, reviewerSentences, takenSentence } from "./check-sentences.ts";
import { evaluate } from "./evaluate/index.ts";
import { caseWith, document } from "./fixtures/state.ts";
import { expectWritten, name, sampleNames } from "./fixtures/writing.ts";
import { fileTarget } from "./index.ts";
import { factSourceSentence, typeSourceSentence } from "./text.ts";

// The type rule a file dropped toward a requirement is read by (wave 7; docs/interaction-standard.md,
// EF-5), fed by the engine's own `accepts`, so what the case page and the new case's form apply is
// what the requirement takes.

const accepted = (slug: string, missing: boolean) => ({ slug, name: slug, missing });
const quote = accepted("quote", true);
const justification = { slug: "justification", name: "Justification", missing: false };

describe("a dropped file's type", () => {
  it("is the requirement's one type, by rule, whatever the file is called", () => {
    expect(typesForFiles([quote], [{ name: "scan.pdf" }, { name: "memo.pdf" }])).toEqual([
      { slug: "quote", source: "only_type" },
      { slug: "quote", source: "only_type" },
    ]);
  });

  it("is the one type still missing when one file waits and its name names no other", () => {
    expect(typesForFiles([quote, justification], [{ name: "scan.pdf" }])).toEqual([
      { slug: "quote", source: "only_type" },
    ]);
    expect(typesForFiles([quote, justification], [{ name: "Northwind quote.pdf" }])).toEqual([
      { slug: "quote", source: "only_type" },
    ]);
  });

  it("is a guess when set by elimination among several types and the name does not name it (EF-5)", () => {
    const both = [quote, { ...justification, name: "Justification" }];
    // A memo dropped while the quote is missing is only guessed to be the quote.
    expect(guessedByRule("chairs-memo.pdf", "quote", both)).toBe(true);
    // Its own name confirms it, or the requirement takes that type alone: known.
    expect(guessedByRule("Northwind quote.pdf", "quote", both)).toBe(false);
    expect(guessedByRule("scan.pdf", "quote", [quote])).toBe(false);
  });

  it("proposes the type a lone file's name names over the one missing: a justification first", () => {
    expect(
      typesForFiles([quote, justification], [{ name: "Standing desk justification.pdf" }]),
    ).toEqual([{ slug: "justification", source: "file_name" }]);
  });

  it("reads two files dropped together by their names, the justification never filed as the quote", () => {
    expect(
      typesForFiles(
        [quote, justification],
        [{ name: "Standing desk justification.pdf" }, { name: "Northwind quote Q-2026-1022.pdf" }],
      ),
    ).toEqual([
      { slug: "justification", source: "file_name" },
      { slug: "quote", source: "file_name" },
    ]);
  });

  it("counts the files already typed, so the second file is read by its name, not the rule", () => {
    const files = [{ name: "a.pdf", type: "quote" }, { name: "Northwind justification.pdf" }];
    expect(typesForFiles([quote, justification], files)).toEqual([
      null,
      { slug: "justification", source: "file_name" },
    ]);
  });

  it("applies no rule to two files waiting for one missing type: each is read by its name", () => {
    const files = [{ name: "Northwind Quote Q-1022.pdf" }, { name: "scan.pdf" }];
    expect(typesForFiles([quote, justification], files)).toEqual([
      { slug: "quote", source: "file_name" },
      null,
    ]);
  });

  it("is proposed by a name only when it names one type, as a whole word", () => {
    const both = [quote, justification];
    expect(typeByName("quote-and-justification.pdf", both)).toBeNull();
    expect(typeByName("quoted-prices.pdf", both)).toBeNull();
    expect(typeByName("Q3_QUOTE.pdf", both)).toBe("quote");
    const multi = [{ slug: "budget-memo", name: "Budget memo", missing: true }, quote];
    expect(typeByName("Budget memo 2026.docx", multi)).toBe("budget-memo");
    expect(typeByName("budget-memo.docx", multi)).toBe("budget-memo");
  });

  it("is nothing when no rule decides and no name names a type", () => {
    expect(typesForFiles([quote, justification], [{ name: "a.pdf" }, { name: "b.pdf" }])).toEqual([
      null,
      null,
    ]);
  });

  it("reads the purchase request's evaluation: the quote applied, the justification optional", () => {
    const state = caseWith({ facts: { amount: 1000 } });
    const documents = evaluate(state, new Date("2026-10-22T12:00:00Z")).requirements.find(
      (r) => r.id === "documents",
    );
    const accepts = documents?.evidence.accepts ?? [];
    expect(accepts.map((a) => [a.slug, a.missing])).toEqual([
      ["quote", true],
      ["justification", false],
    ]);
    expect(documents?.evidence.needs).toEqual(["quote"]);
    expect(typesForFiles(accepts, [{ name: "anything.pdf" }])).toEqual([
      { slug: "quote", source: "only_type" },
    ]);
  });
});

describe("a file of a type already on the requirement", () => {
  it("becomes its new version, or a new document beside it when the person chooses", () => {
    const state = caseWith({
      evidence: [document(2, "documents", "doc-quote", "v1")],
      names: { ...caseWith().names, documents: { "doc-quote": "Desk quote" } },
    });
    expect(fileTarget(state, "documents", "quote")).toEqual({
      replaces: { documentId: "doc-quote", name: "Desk quote" },
    });
    expect(fileTarget(state, "documents", "quote", undefined, true)).toEqual({});
    expect(fileTarget(state, "documents", "justification", undefined, true)).toEqual({});
  });
});

describe("how the engine writes a new case's files and what it took from them (wave 7)", () => {
  it("says how a file's type was set: by rule, by the person, or a guess the person kept", () => {
    const riley = name.actor;
    const said = [
      typeSourceSentence("only_type", riley),
      typeSourceSentence("check", riley),
      typeSourceSentence("file_name", riley),
      typeSourceSentence("person", riley),
    ];
    expect(said).toEqual([
      "Type set by rule.",
      `Type guessed by a check, kept by ${riley}.`,
      `Type guessed from its file name, kept by ${riley}.`,
      `Type chosen by ${riley}.`,
    ]);
    expectWritten(said as string[], sampleNames);
  });
  it("says where a fact's value came from, a value read in a file, and one a check read back", () => {
    expect(factSourceSentence("Quote", name.actor)).toBe(
      `from the quote, accepted by ${name.actor}`,
    );
    const said = [offerSentence("Quote", "1,050.00 USD"), takenSentence("Amount", "Quote")];
    expect(said).toEqual(["The quote says 1,050.00 USD.", "Amount was taken from the quote."]);
    expectWritten(said, sampleNames);
    // A value check whose compared value was taken from the file it read says so, to the requester
    // and the reviewer alike, never "found no concern".
    const run = {
      name: name.check,
      settingInForce: "advise" as const,
      result: "clear" as const,
      unavailableReason: null,
      confidence: null,
      steering: false,
      cut: false,
      document: "Quote",
      compared: {
        parsed: "1,050.00 USD",
        expected: "1,050.00 USD",
        label: "Amount",
        outcome: true,
        taken: true,
      },
    };
    expect(reviewerSentences(run)).toEqual(["Amount was taken from the quote."]);
  });
});
