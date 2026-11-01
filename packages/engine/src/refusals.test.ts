import type { RequirementStatus } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { refusalSamples } from "./fixtures/samples.ts";
import { name } from "./fixtures/writing.ts";
import { refusals, statusPhrase } from "./refusals.ts";

describe("the refusals the engine writes", () => {
  const r = name.requirement;

  it("each carries the contract's code and says its sentence as the person reads it", () => {
    expect(
      Object.values(refusalSamples)
        .flat()
        .map((x) => [x.code, x.message]),
    ).toEqual([
      ["case-ended", "This case ended on 1 May 2026 as closed."],
      ["process-archived", "Purchase request is archived. Restore it first."],
      ["form-archived", "The form Purchase request is archived. Restore it first."],
      [
        "form-archived",
        "Purchase request uses the form Purchase request and the policy Procurement policy, which are archived. Restore them first.",
      ],
      [
        "form-in-use",
        "Purchase request and Travel request use the form Purchase request. Change them first.",
      ],
      [
        "form-in-use",
        "Purchase request takes this form in, so this version is refused. Legal review never applies.",
      ],
      [
        "policy-in-use",
        "Vendor Record Review and Legal review in Purchase request cite the policy Procurement policy. Change them first.",
      ],
      ["not-ended", "This case has not ended, so it cannot be reopened."],
      ["not-permitted", `${name.actor} does not have permission to close this case.`],
      ["completed-by-operation", `${r} is done by setting the access code.`],
      ["not-a-person", `${name.actor} is not a person, so it cannot decide ${r}.`],
      ["not-a-person", `${name.actor} is not a person, so it cannot override the veto on ${r}.`],
      [
        "not-eligible",
        `${name.actor} may not decide ${r} because they are not among the people asked.`,
      ],
      [
        "not-eligible",
        `${name.actor} may not add evidence toward ${r} because they are not among the people asked.`,
      ],
      ["not-eligible", `${name.actor} cannot decide ${r} because no check on it is set to decide.`],
      [
        "not-eligible",
        `${name.actor} cannot decide ${r} because the process does not name it there. It can add evidence.`,
      ],
      [
        "separation-of-duties",
        `${name.actor} cannot decide ${r} because they decided ${name.other}.`,
      ],
      ["separation-of-duties", `${name.actor} cannot decide ${r} because they submitted the case.`],
      ["no-delegation", `${name.actor} holds no delegation from ${name.other} for ${r}.`],
      ["already-decided", `${name.actor} has already decided ${r}.`],
      ["unknown-requirement", "That step is not on this case."],
      ["type-not-needed", `${r} asks for no budget.`],
      ["type-not-needed", `${r} asks for no document of that kind.`],
      ["requirement-removed", `${r} was removed from this case on 1 May 2026.`],
      ["not-open", `${r} cannot be decided because it is already satisfied.`],
      [
        "evidence-target-closed",
        `Evidence cannot be added toward ${r} because it no longer applies.`,
      ],
      [
        "blocked",
        `${r} cannot be decided yet because it waits for ${name.other} and the ${name.milestone} milestone.`,
      ],
      [
        "blocked",
        `${r} cannot be removed yet because it waits for the ${name.milestone} milestone.`,
      ],
      [
        "unknown-outcome",
        `Maybe is not an outcome of ${r}. The outcomes are ${name.outcome} and Return.`,
      ],
      ["rationale-required", `${name.outcome} on ${r} needs a reason.`],
      ["condition-required", `${name.outcome} on ${r} needs a condition.`],
      ["condition-unexpected", `${name.outcome} on ${r} takes no condition.`],
      [
        "condition-blocks-missing",
        `The ${name.milestone} milestone is gone from the new version, and the condition ${name.field} still blocks it.`,
      ],
      ["reason-required", `A reason is required to waive ${r}.`],
      [
        "evidence-replaced",
        `The evidence cited for ${r} has been replaced. Cite the current version.`,
      ],
      ["evidence-unknown", `The evidence cited for ${r} is not on this case.`],
      ["evidence-missing", `${r} is not ready for ${name.outcome}. The quote is missing.`],
      [
        "submit-not-asked",
        `A case under ${name.project} asks you to submit nothing when it starts. Add its files once it has started.`,
      ],
      ["evidence-already-added", `The quote is already added to ${r}.`],
      ["evidence-already-added", `${name.other} is already added to this case.`],
      [
        "evidence-full",
        "This case already holds 1,000 evidence items, the most a case can hold. Add a new version of a document already here instead.",
      ],
      [
        "no-policy-version",
        `No version of ${name.policy} is in force today, so ${r} cannot be reconfirmed yet.`,
      ],
      ["unknown-decision", "There is no such decision on this case."],
      ["reconfirm-not-needed", `That decision on ${r} does not need to be reconfirmed.`],
      [
        "decision-superseded",
        `That decision on ${r} has been superseded and cannot be reconfirmed.`,
      ],
      ["waive-blocked", `${r} cannot be waived while it waits for ${name.other}.`],
      ["mandatory", `${r} is mandatory and cannot be removed.`],
      ["mandatory", `${r} is strict and cannot be waived.`],
      ["vetoed", `${r} was vetoed. Override the veto or reopen the step first.`],
      ["not-vetoed", `${r} has no veto to override.`],
      [
        "claim-shared",
        `${r} cannot be assigned to one person because it needs more than one person's decision.`,
      ],
      ["already-assigned", `${r} is already waiting on ${name.actor}.`],
      ["not-claimed", `${name.actor} is not assigned ${r}, so there is nothing to unassign.`],
      ["only-you", `${name.actor} is the only one asked for ${r}, so there is nothing to assign.`],
      [
        "aside-not-asked",
        `${name.actor} is not asked for ${r}, so there is nothing to step aside from.`,
      ],
      [
        "aside-too-few",
        `Too few others may decide ${r} for ${name.actor} to step aside. Ask whoever manages assignments to reassign it.`,
      ],
      ["already-present", `${r} is already on this case.`],
      ["requirement-unnamed", "Name the step to add."],
      ["not-discretionary", `${r} is not added only when needed.`],
      ["invalid-requirement", `${r} waits for itself.`],
      ["reassign-not-eligible", `${name.actor} is not among the people asked on ${r}.`],
      [
        "reassign-barred",
        `${name.actor} cannot be asked on ${r} because they decided ${name.other}.`,
      ],
      ["reassign-barred", `${name.actor} cannot be asked on ${r} because they submitted the case.`],
      ["reassign-no-one", `Name at least one person to reassign ${r} to.`],
      ["reassign-all", `${r} cannot be reassigned because everyone named must decide it.`],
      [
        "reassign-not-allowed",
        `${name.actor} cannot reassign ${r}. Only someone who manages assignments can.`,
      ],
      ["remind-no-one", `${r} waits on no one, so there is no one to remind.`],
      ["remind-no-one", `${r} waits only on you, so there is no one else to remind.`],
      ["remind-no-one", `${r} waits on ${name.actor}, which no reminder reaches.`],
      ["remind-too-soon", `You reminded about ${r} less than a day ago. Remind again tomorrow.`],
      [
        "remind-not-allowed",
        `${name.actor} cannot remind anyone about ${r}. Whoever started the case, or someone who manages assignments, can.`,
      ],
      [
        "close-blocked",
        `${r} was added to this case and must be satisfied, waived, or withdrawn before the case can be closed.`,
      ],
      [
        "close-blocked",
        `${r} and ${name.other} were added to this case and must be satisfied, waived, or withdrawn before the case can be closed.`,
      ],
      ["close-blocked", `The condition ${name.other} must be met before the case can be closed.`],
      [
        "close-blocked",
        `${r} was added to this case and must be satisfied, waived, or withdrawn before the case can be closed. The conditions ${name.other} and ${name.field} must be met before the case can be closed.`,
      ],
      ["unknown-attribute", `There is no attribute ${name.attribute} on this case.`],
      [
        "record-attribute",
        `${name.attribute} is the record's value; change it as the record's value.`,
      ],
      ["version-not-ready", "Only a ready version can be added as evidence."],
      ["document-archived", "An archived document cannot be added as evidence."],
      ["not-newer", "This case already runs under version 3 or later."],
      [
        "attribute-in-use",
        `${name.project} uses ${name.attribute} in ${r} and ${name.other}. The form ${name.policy} sets ${name.attribute}. Remove it there to archive ${name.attribute}.`,
      ],
      // Uses the reader cannot see are counted, never named (wave 7, review S2).
      [
        "attribute-in-use",
        `The form ${name.policy} sets ${name.attribute}. It is also used in 2 places you cannot see. Remove it there, and ask an administrator about the rest, to archive ${name.attribute}.`,
      ],
      [
        "attribute-in-use",
        `${name.attribute} is used in 1 place you cannot see. Ask an administrator to remove it there to archive ${name.attribute}.`,
      ],
      [
        "attribute-in-use",
        `${name.project} counts on the default of ${name.attribute}, so it cannot be cleared. ${r} never applies.`,
      ],
      [
        "attribute-in-use",
        `${name.project} and ${name.other} count on the default of ${name.attribute}, so it cannot be cleared. ${r} never applies. ${name.other} never applies. 2 processes you cannot see count on it too.`,
      ],
      [
        "attribute-in-use",
        `1 process you cannot see counts on the default of ${name.attribute}, so it cannot be cleared.`,
      ],
      [
        "project-archived",
        `${name.project} is archived, so its cases can be read but nothing starts or changes in it.`,
      ],
      ["project-has-open-cases", `${name.project} has 1 open case. Close it before archiving it.`],
      [
        "project-has-open-cases",
        `${name.project} has 3 open cases. Close them before archiving it.`,
      ],
      ["check-held", "This cannot be submitted yet. 1 check needs a fix or a reason."],
      ["check-held", "This cannot be submitted yet. 2 checks need a fix or a reason."],
      ["check-stale", "This changed after it was checked. Check it again."],
      [
        "concerns-unseen",
        "The checks found 1 concern on this case you have not seen. Look at it, then decide.",
      ],
      [
        "concerns-unseen",
        "The checks found 3 concerns on this case you have not seen. Look at them, then decide.",
      ],
      ["checks-running", "A check on this case is still running. Decide once it has finished."],
      [
        "intake-check-required",
        "Only a person can start a case of this process, since its intake form has a check set to require.",
      ],
    ]);
  });

  it("says what to do of evidence missing, in the person's words, beside why in the step's", () => {
    const refused = refusals.evidenceMissing(
      "Quote",
      "Submit",
      ["The quote is missing."],
      ["the quote"],
    );
    expect(refused).toEqual({
      code: "evidence-missing",
      message: "Quote is not ready for Submit. The quote is missing.",
      ask: "Add the quote.",
    });
    expect(
      refusals.evidenceMissing("Quote", "Submit", ["A new quote is missing."], ["a new quote"]).ask,
    ).toBe("Add a new quote.");
    expect(
      refusals.evidenceMissing("Quote", "Submit", ["The quote is missing."]),
    ).not.toHaveProperty("ask");
  });

  it("says each status inside a refusal", () => {
    const statuses = (Object.keys(statusPhrase) as RequirementStatus[]).map(
      (status) => refusals.notOpen(r, "waived", status).message,
    );
    expect(statuses).toEqual(
      [
        "does not apply to this case",
        "has not been decided yet",
        "is still open",
        "is already satisfied",
        "is already waived",
        "has been vetoed",
        "needs to be reconfirmed",
        "no longer applies",
        "ended with the case",
      ].map((phrase) => `${r} cannot be waived because it ${phrase}.`),
    );
  });
});
