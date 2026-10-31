import { describe, expect, it } from "vitest";
import { emptyEvaluation, preview } from "./commands/run.ts";
import { consequence } from "./difference.ts";
import { evaluate } from "./evaluate/index.ts";
import { references } from "./fixtures/purchase-request.ts";
import { actors, at, caseWith, decision, document } from "./fixtures/state.ts";
import { expectWritten, stateNames } from "./fixtures/writing.ts";
import type { CaseState } from "./state.ts";

describe("what a command's preview says", () => {
  it("says what a command does past what its own words name, by the rules", () => {
    const quote = document(2, "documents", "doc-quote", "v1");
    const justification = document(2, "documents", "doc-just", "v1", {
      documentTypeSlug: "justification",
    });
    const submitted = caseWith({
      evidence: [quote, justification],
      decisions: [
        decision(3, "documents", "ana", {
          outcome: "Submit",
          evidenceIds: [quote.id, justification.id],
        }),
      ],
      lastSequence: 3,
    });
    const said = (s: CaseState, input: Parameters<typeof preview>[1], requirementId?: string) => {
      const p = preview(s, input, actors.kim, at(9));
      if (!p.ok) throw new Error(p.refusal.message);
      return consequence(p.before, p.after, {
        caseName: "Case 4",
        ...(requirementId ? { requirementId } : {}),
      });
    };
    // A new version of a submitted quote: the template names the document, not the requirement.
    const newer = {
      command: "add-evidence",
      evidenceId: "e-new",
      kind: "document",
      requirementId: "documents",
      documentId: "doc-quote",
      documentVersionId: "v2",
      documentCurrentVersionId: "v2",
      documentTypeSlug: "quote",
    } as const;
    const sentences = [
      said(submitted, newer),
      said(submitted, newer, "documents"),
      said(
        caseWith({
          ...submitted,
          decisions: [
            ...submitted.decisions,
            decision(4, "budget", "sam"),
            decision(5, "legal", "lee"),
          ],
          lastSequence: 5,
        }),
        { command: "reopen-requirement", requirementId: "budget", reason: "Recheck." },
        "budget",
      ),
      said(
        caseWith(),
        { command: "waive-requirement", requirementId: "documents", reason: "On file." },
        "documents",
      ),
    ];
    expect(sentences).toEqual([
      "requires Quote to reconfirm. Waiting on Ana Ruiz for Quote.",
      "changes nothing else. Waiting on Ana Ruiz for Quote.",
      "means the Reviewed milestone would no longer be reached. Waiting on Sam Lee for Budget review.",
      "opens Budget review and Legal review. Waiting on Sam Lee for Budget review and on Lee Park for Legal review.",
    ]);
    expectWritten(
      sentences.map((fragment) => `Doing this ${fragment}`),
      [...stateNames(caseWith())],
    );
    // A start previewed by its requester, as the case reads to them.
    const started = consequence(emptyEvaluation, evaluate(caseWith(), at(9), undefined, "ana"), {
      caseName: "the case",
    });
    expect(started).toBe(
      "introduces Quote, Budget review, Legal review, and Approval. Waiting on you for Quote.",
    );
    expectWritten([`Starting it ${started}`], [...stateNames(caseWith()), "You", "you"]);
  });
  it("says when a requirement a command introduces asks no one", () => {
    const requirement = {
      id: "insurance",
      name: "Insurance Record Check",
      kind: "acknowledgement",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
    } as const;
    const adding = (s: CaseState) => {
      const p = preview(
        s,
        { command: "add-requirement", requirement, reason: "Insurer asks", references },
        actors.kim,
        at(9),
      );
      if (!p.ok) throw new Error(p.refusal.message);
      const act = { caseName: "Case 4", requirementId: "insurance" };
      return {
        sentences: [...p.difference.sentences, consequence(p.before, p.after, act)],
        unattended: p.difference.unattended,
      };
    };
    const unasked = adding(caseWith());
    expect(unasked).toEqual({
      sentences: ["This introduces Insurance Record Check.", "changes nothing else."],
      unattended: ["No one is currently able to act on Insurance Record Check."],
    });
    expectWritten(unasked.unattended ?? [], ["Insurance Record Check"]);
    const asked = caseWith({ eligibility: { ...caseWith().eligibility, insurance: ["sam"] } });
    expect(adding(asked)).toEqual({
      sentences: [
        "This introduces Insurance Record Check.",
        "changes nothing else. Waiting on Ana Ruiz for Quote and on Sam Lee for Insurance Record Check.",
      ],
      unattended: [],
    });
  });
});
