import { type Check, NewProcessDefinition, type ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  addCheck,
  checksAt,
  inputKey,
  inputOf,
  mintCheckId,
  moveCheck,
  removeCheck,
  updateCheck,
} from "./check-draft";

const check = (id: string, fields: Partial<Check> = {}): Check => ({
  id,
  name: id,
  question: `Is ${id} so?`,
  answer: { type: "yes_no" },
  reads: [{ field: "vendor" }],
  setting: "advise",
  ...fields,
});

const def: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "documents",
      name: "Quote and justification",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { role: "Requester" },
    },
    {
      id: "budget",
      name: "Budget review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
      checks: [check("amount")],
    },
  ],
  milestones: [],
  forms: [{ form: "purchase-request", checks: [check("check")] }],
  documentTypes: [{ type: "quote", checks: [check("vendor-on-quote"), check("check-2")] }],
};
const budget = { section: "requirements", id: "budget" } as const;
const documents = { section: "requirements", id: "documents" } as const;
const intake = { section: "forms", id: "purchase-request" } as const;
const quote = { section: "documentTypes", id: "quote" } as const;
const budgetForm = { section: "forms", id: "budget-form" } as const;
const ids = (d: ProcessDefinition, place: Parameters<typeof checksAt>[1]) =>
  checksAt(d, place).map((c) => c.id);
/** The definition as the server reads what an author sends: strictly, every key known. */
const parses = (d: ProcessDefinition) => expect(NewProcessDefinition.parse(d)).toEqual(d);

describe("a draft's checks", () => {
  it("reads the checks at a requirement, a form, and a document type, and none elsewhere", () => {
    expect(ids(def, budget)).toEqual(["amount"]);
    expect(ids(def, intake)).toEqual(["check"]);
    expect(ids(def, quote)).toEqual(["vendor-on-quote", "check-2"]);
    expect(ids(def, documents)).toEqual([]);
    expect(ids(def, budgetForm)).toEqual([]);
    expect(ids(def, { section: "documentTypes", id: "budget" })).toEqual([]);
  });

  it("mints an id no check of the definition or of its version has, wherever it is held", () => {
    expect(mintCheckId(def)).toBe("check-3");
    const none = { ...def, forms: undefined, documentTypes: undefined };
    expect(mintCheckId(none)).toBe("check");
    // A Check removed from the draft keeps its id, which its runs and figures are kept by.
    expect(mintCheckId(none, def)).toBe("check-3");
  });

  it("adds an empty check that advises, last, making the entry for a form or type that had none", () => {
    const empty = { id: "new", name: "", question: "", answer: { type: "yes_no" }, reads: [] };
    expect(checksAt(addCheck(def, budget, "new"), budget).at(-1)).toEqual({
      ...empty,
      setting: "advise",
    });
    expect(ids(addCheck(def, documents, "new"), documents)).toEqual(["new"]);
    parses(updateCheck(addCheck(def, budget, "new"), budget, "new", { name: "N", question: "Q?" }));
    const added = addCheck(def, budgetForm, "new");
    expect(added.forms).toEqual([
      ...(def.forms ?? []),
      { form: "budget-form", checks: [{ ...empty, setting: "advise" }] },
    ]);
    const typed = addCheck({ ...def, documentTypes: undefined }, quote, "new");
    expect(typed.documentTypes).toEqual([
      { type: "quote", checks: [{ ...empty, setting: "advise" }] },
    ]);
  });

  it("sets what an edit gives and deletes an optional field it empties, leaving the rest", () => {
    const set = updateCheck(def, quote, "check-2", {
      name: "Total",
      threshold: 0.9,
      advice: "Fix.",
      sample: 0.5,
    });
    expect(checksAt(set, quote)[1]).toEqual({
      ...check("check-2"),
      name: "Total",
      threshold: 0.9,
      advice: "Fix.",
      sample: 0.5,
    });
    parses(set);
    const emptied = updateCheck(set, quote, "check-2", {
      threshold: undefined,
      advice: "",
      sample: undefined,
      name: "",
      reads: [],
    });
    expect(checksAt(emptied, quote)[1]).toEqual({ ...check("check-2"), name: "", reads: [] });
    expect(checksAt(emptied, quote)[0]).toBe(checksAt(def, quote)[0]);
    expect(emptied.requirements).toBe(def.requirements);
    // Emptied and filled again, an answer is the one the version saved.
    expect(updateCheck(set, quote, "check-2", checksAt(set, quote)[1] as Check)).toEqual(set);
  });

  it("removes a check, and the list, the entry, and the entries once they are empty", () => {
    expect(ids(removeCheck(def, quote, "check-2"), quote)).toEqual(["vendor-on-quote"]);
    const noBudget = removeCheck(def, budget, "amount");
    expect(noBudget.requirements[1]).not.toHaveProperty("checks");
    const noIntake = removeCheck(def, intake, "check");
    expect(noIntake).not.toHaveProperty("forms");
    const twoForms = addCheck(def, budgetForm, "new");
    expect(removeCheck(twoForms, intake, "check").forms).toEqual([
      { form: "budget-form", checks: [expect.objectContaining({ id: "new" })] },
    ]);
    const noTypes = removeCheck(removeCheck(def, quote, "check-2"), quote, "vendor-on-quote");
    expect(noTypes).not.toHaveProperty("documentTypes");
    expect(removeCheck(def, documents, "amount")).toEqual(def);
    for (const removed of [noBudget, noIntake, noTypes]) parses(removed);
  });

  it("moves a check past the one beside it, and returns the draft itself at either end", () => {
    expect(ids(moveCheck(def, quote, "check-2", -1), quote)).toEqual([
      "check-2",
      "vendor-on-quote",
    ]);
    expect(ids(moveCheck(def, quote, "vendor-on-quote", 1), quote)).toEqual([
      "check-2",
      "vendor-on-quote",
    ]);
    parses(moveCheck(def, quote, "check-2", -1));
    expect(moveCheck(def, quote, "vendor-on-quote", -1)).toBe(def);
    expect(moveCheck(def, quote, "check-2", 1)).toBe(def);
    expect(moveCheck(def, quote, "gone", 1)).toBe(def);
  });

  it("writes each input as one string and reads it back whole, whatever its role holds", () => {
    const inputs = [
      { field: "vendor" },
      { fact: "amount" },
      { document: "quote" },
      { document: "quote", role: "Quote: signed" },
      { returnReason: true as const },
    ];
    expect(new Set(inputs.map(inputKey)).size).toBe(inputs.length);
    expect(inputs.map(inputKey).map(inputOf)).toEqual(inputs);
    // The same input, its keys in another order, is the same string.
    expect(inputKey({ role: "signed", document: "quote" })).toBe(
      inputKey({ document: "quote", role: "signed" }),
    );
  });
});
