import { contracts } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { overrideConfirmation } from "./check-sentences.ts";
import { emptyEvaluation } from "./commands/run.ts";
import { confirmationText } from "./confirmation.ts";
import { consequence } from "./difference.ts";
import { evaluate } from "./evaluate/index.ts";
import { at, caseWith } from "./fixtures/state.ts";
import { breaches, expectWritten, name, stateNames } from "./fixtures/writing.ts";

describe("confirmation text", () => {
  it("fills the template with its variables, the engine's consequence among them", () => {
    expect(
      confirmationText("{outcome} {difference}", {
        outcome: "Approve",
        difference: "satisfies Budget review.",
      }),
    ).toBe("Approve satisfies Budget review.");
    expect(confirmationText("Adding {document} {difference}", { difference: "x." })).toBe(
      "Adding x.",
    );
  });

  it("keeps one full stop after a reason that ends with its own", () => {
    const template = "Closing {case} ends it as closed. Reason: {reason}.";
    expect(confirmationText(template, { case: "Case 4", reason: "Done." })).toBe(
      "Closing Case 4 ends it as closed. Reason: Done.",
    );
    expect(confirmationText(template, { case: "Case 4", reason: "Done" })).toBe(
      "Closing Case 4 ends it as closed. Reason: Done.",
    );
  });

  it("leaves what a person typed and names as authored", () => {
    expect(
      confirmationText("Closing {case} ends it as closed. Reason: {reason}.", {
        case: "Notes...",
        reason: "Wait... then go",
      }),
    ).toBe("Closing Notes... ends it as closed. Reason: Wait... then go.");
  });

  it("reads a plural possessive as one, and a quote opened after any mark as a quote", () => {
    expect(breaches("Change the records' values.", [])).toEqual([]);
    expect(breaches("Named:'Grants' here.", [])).toEqual(["quotation mark"]);
    expect(breaches("Named 'Grants' here.", [])).toEqual(["quotation mark"]);
  });

  it("fills every operation's template by the rules, the engine's consequence and overrides among its variables", () => {
    const difference = consequence(emptyEvaluation, evaluate(caseWith(), at(9), undefined, "ana"), {
      caseName: "the case",
    });
    const vars = {
      display_name: name.actor,
      name: name.form,
      email: "ada@example.com",
      template: name.project,
      process: name.project,
      difference,
      overrides: overrideConfirmation([{ name: name.check, reasonKind: "check_wrong" }]),
      outcome: name.outcome,
      requirement: name.requirement,
      document: "Quote",
      attribute: name.attribute,
      reason: "Signed off by the board",
      act: "Taking",
      case: "Case 4",
      version: 3,
      recipients: name.actor,
      effective_from: "1 May 2026",
      slug: "Quote",
      provider: "SharePoint",
      url: "https://example.com/hook",
      title: name.milestone,
    };
    const templates = contracts.flatMap((c) =>
      "confirmation" in c && typeof c.confirmation === "string" ? [[c.name, c.confirmation]] : [],
    );
    // Every variable a template reads is given a sample here.
    const unknown = templates.flatMap(([op, t]) =>
      [...(t ?? "").matchAll(/\{([a-z_]+)\}/g)].flatMap((m) =>
        (m[1] ?? "") in vars ? [] : [`${op}: ${m[1]}`],
      ),
    );
    expect(unknown).toEqual([]);
    expectWritten(
      templates.map(([, t]) => confirmationText(t ?? "", vars)),
      [
        ...stateNames(caseWith()),
        ...Object.values(name),
        "Quote",
        "SharePoint",
        "You",
        "you",
        "https://example.com/hook",
        "ada@example.com",
      ],
    );
  });
});
