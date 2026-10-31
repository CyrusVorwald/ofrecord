import type { ProcessDefinition } from "@ofrecord/schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError, apiFetch, type Output } from "./api";
import { findingTarget, marked, type Problem, problemsOf, useProcessCheck } from "./process-check";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

const invalid = (issues: { path: (string | number)[]; message: string }[]) =>
  new ApiError(400, {
    error: { code: "invalid", message: "Check the fields marked.", request_id: "r" },
    issues,
  });

const draft = {
  requirements: [
    { id: "documents" },
    { id: "budget", checks: [{ id: "amount" }, { id: "vendor" }, { id: "total" }] },
  ],
  stages: [{ id: "review" }],
  milestones: [{ id: "submitted" }, { id: "approved" }, { id: "done" }],
  forms: [{ form: "purchase-request", checks: [{ id: "named" }, { id: "reason" }] }],
  documentTypes: [{ type: "quote", checks: [{ id: "on-quote" }] }],
} as unknown as ProcessDefinition;
const placed = (issues: [(string | number)[], string][]) =>
  problemsOf(invalid(issues.map(([path, message]) => ({ path, message }))), draft);

describe("checking a process draft", () => {
  it("puts each issue of a 400 at a part's field it draws, the process's, or the part alone", () => {
    const budget = { section: "requirements", id: "budget" };
    const documents = { section: "requirements", id: "documents" };
    expect(
      placed([
        [["definition", "requirements", 1, "name"], "Enter a name."],
        [["definition", "requirements", 1, "name"], "Second."],
        [["definition", "requirements", 0, "requires", "documents", 0, "type"], "Too small."],
        [["definition", "requirements", 0, "requires", "forms", 0], "No such form."],
        [["definition", "requirements", 0, "plannableBy", 0], "Choose a role."],
        [["definition", "requirements", 0, "outcomes", 0, "name"], "Outcome."],
        [["definition", "requirements", 5, "name"], "Gone."],
        [["definition", "stages", 0, "completesAt"], "Stage."],
        [["definition", "milestones", 2, "requires"], "Milestone."],
        [["definition", "intake"], "Choose an intake form."],
        [["definition", "intake", 0], "Deep intake."],
        [["definition", "stages", "x", "name"], "Bad index."],
        [["definition", "description"], "Description."],
        [["definition", "name"], "Process name."],
        [["object_id"], "Object."],
      ]),
    ).toEqual([
      { message: "Enter a name.", target: budget, field: "name" },
      { message: "Second.", target: budget, field: "name" },
      { message: "Too small.", target: documents, field: "requires" },
      { message: "No such form.", target: documents, field: "requires.forms" },
      { message: "Choose a role.", target: documents, field: "plannableBy" },
      { message: "Outcome.", target: documents },
      { message: "Gone." },
      { message: "Stage.", target: { section: "stages", id: "review" }, field: "completesAt" },
      { message: "Milestone.", target: { section: "milestones", id: "done" }, field: "requires" },
      { message: "Choose an intake form.", field: "intake" },
      { message: "Deep intake." },
      { message: "Bad index." },
      { message: "Description.", field: "description" },
      { message: "Process name." },
      { message: "Object." },
    ]);
    expect(problemsOf(new Error("no"), draft)).toBeNull();
    expect(
      problemsOf(
        new ApiError(422, { error: { code: "refused", message: "No.", request_id: "r" } }),
        draft,
      ),
    ).toBeNull();
  });

  it("puts an issue about a check at a field its card draws, else at the card alone", () => {
    const at = (section: string, id: string, check: string) => ({ section, id, check });
    const amount = at("requirements", "budget", "amount");
    const checks = ["definition", "requirements", 1, "checks"];
    expect(
      placed([
        [[...checks, 0, "question"], "Q."],
        [[...checks, 2, "name"], "Name."],
        [["definition", "forms", 0, "checks", 1, "answer", "choices", 0, "label"], "Label."],
        [["definition", "documentTypes", 0, "checks", 0, "reads"], "Reads."],
        [checks, "A requirement takes at most 20 checks."],
        [[...checks, 0, "id"], "The id steering-probe is kept for the product's own check."],
        [[...checks, 0, "answer", "choices"], "A check offers at most 20 choices."],
        [[...checks, 0, "answer", "compare", "with"], "Invalid input"],
        [[...checks, 1, "answer", "compare", "with", "fact"], "Choose a field or fact."],
        [[...checks, 0, "answer", "compare", "within"], "Within is 0 or more."],
        [[...checks, 0, "answer", "min"], "Enter a number."],
        [[...checks, 0, "reads"], "A check reads each input once."],
        [[...checks, 0, "answer"], 'Unrecognized key: "choices"'],
        [[...checks, 0, "reads", 0, "role"], "Too small."],
        [[...checks, 9, "name"], "No such check."],
        [["definition", "forms"], "Each form appears once."],
        [["definition", "forms", 0, "form"], "Form."],
        [["definition", "documentTypes", 3, "checks", 0, "name"], "No such type."],
        [["definition", "stages", 0, "checks", 0, "name"], "Not a place."],
      ]),
    ).toEqual([
      { message: "Q.", target: amount, field: "question" },
      { message: "Name.", target: at("requirements", "budget", "total"), field: "name" },
      {
        message: "Label.",
        target: at("forms", "purchase-request", "reason"),
        field: "answer.choices.0.label",
      },
      { message: "Reads.", target: at("documentTypes", "quote", "on-quote"), field: "reads" },
      {
        message: "A requirement takes at most 20 checks.",
        target: { section: "requirements", id: "budget" },
      },
      { message: "The id steering-probe is kept for the product's own check.", target: amount },
      { message: "A check offers at most 20 choices.", target: amount, field: "answer.choices" },
      { message: "Invalid input", target: amount, field: "answer.compare.with" },
      {
        message: "Choose a field or fact.",
        target: at("requirements", "budget", "vendor"),
        field: "answer.compare.with",
      },
      { message: "Within is 0 or more.", target: amount, field: "answer.compare.within" },
      { message: "Enter a number.", target: amount, field: "answer.min" },
      { message: "A check reads each input once.", target: amount, field: "reads" },
      { message: 'Unrecognized key: "choices"', target: amount, field: "answer" },
      { message: "Too small.", target: amount },
      { message: "No such check.", target: { section: "requirements", id: "budget" } },
      { message: "Each form appears once." },
      { message: "Form." },
      { message: "No such type." },
      { message: "Not a place.", target: { section: "stages", id: "review" } },
    ]);
  });

  it("gives a card the first problem at each field it draws, and the process its own", () => {
    const problems = placed([
      [["definition", "requirements", 1, "checks", 0, "question"], "Q."],
      [["definition", "requirements", 1, "checks", 0, "question"], "Second."],
      [["definition", "requirements", 1, "checks", 0, "id"], "Id."],
      [["definition", "requirements", 1, "name"], "Name."],
      [["definition", "intake"], "Intake."],
    ]) as Problem[];
    expect(marked(problems, { section: "requirements", id: "budget", check: "amount" })).toEqual({
      question: "Q.",
    });
    expect(marked(problems, { section: "requirements", id: "budget" })).toEqual({ name: "Name." });
    expect(marked(problems)).toEqual({ intake: "Intake." });
  });

  it("ties a finding to its first check in the draft where it is held, before its requirement", () => {
    const def = {
      requirements: [{ id: "documents" }, { id: "budget", checks: [{ id: "amount" }] }],
      milestones: [],
      forms: [{ form: "purchase-request", checks: [{ id: "vendor-named" }] }],
      documentTypes: [{ type: "quote", checks: [{ id: "vendor-on-quote" }] }],
    } as unknown as ProcessDefinition;
    const finding = { code: "check-reads" as const, level: "ok" as const, message: "M." };
    expect(
      findingTarget({ ...finding, checkIds: ["amount"], requirementIds: ["documents"] }, def),
    ).toEqual({ section: "requirements", id: "budget", check: "amount" });
    expect(findingTarget({ ...finding, checkIds: ["gone", "vendor-named"] }, def)).toEqual({
      section: "forms",
      id: "purchase-request",
      check: "vendor-named",
    });
    expect(findingTarget({ ...finding, checkIds: ["vendor-on-quote"] }, def)).toEqual({
      section: "documentTypes",
      id: "quote",
      check: "vendor-on-quote",
    });
    expect(
      findingTarget({ ...finding, checkIds: ["gone"], requirementIds: ["documents"] }, def),
    ).toEqual({ section: "requirements", id: "documents" });
  });

  it("ties a finding to its first requirement in the draft, else its first milestone", () => {
    const def = {
      requirements: [{ id: "legal" }],
      milestones: [{ id: "approved" }],
    } as ProcessDefinition;
    const finding = {
      code: "mandatory-bypass" as const,
      level: "blocking" as const,
      message: "M.",
    };
    expect(
      findingTarget(
        { ...finding, requirementIds: ["gone", "legal"], milestoneIds: ["approved"] },
        def,
      ),
    ).toEqual({ section: "requirements", id: "legal" });
    expect(
      findingTarget({ ...finding, requirementIds: ["gone"], milestoneIds: ["approved"] }, def),
    ).toEqual({
      section: "milestones",
      id: "approved",
    });
    expect(findingTarget({ ...finding, requirementIds: ["gone"] }, def)).toBeNull();
    expect(findingTarget(finding, def)).toBeNull();
  });
});

describe("useProcessCheck", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(apiFetch).mockReset();
  });

  const process = { project_id: "p", id: "x", object_id: "o" };
  const draft = (name: string) => ({ name }) as unknown as ProcessDefinition;
  const answer = (name: string) => ({ name }) as unknown as Output<"check-process">;
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("checks a draft 400 ms after its last change, keeping the last answer, and gives a 400's problems", async () => {
    vi.useFakeTimers();
    const answers: ((result: Output<"check-process">) => void)[] = [];
    vi.mocked(apiFetch<"check-process">).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, rerender } = renderHook(
      ({ definition }: { definition: ProcessDefinition }) =>
        useProcessCheck(process, definition, null),
      { definition: draft("a") },
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    answers.shift()?.(answer("a"));
    await wait(0);
    expect(result.current).toMatchObject({ answer: answer("a"), current: true, checking: false });

    rerender({ definition: draft("b") });
    expect(result.current).toMatchObject({ current: false, checking: true });
    await wait(399);
    expect(answers).toHaveLength(0);
    await wait(1);
    expect(answers).toHaveLength(1);
    expect(result.current).toMatchObject({ answer: answer("a"), current: false, checking: true });
    answers.shift()?.(answer("b"));
    await wait(0);
    expect(result.current).toMatchObject({ answer: answer("b"), current: true, checking: false });

    vi.mocked(apiFetch).mockRejectedValueOnce(
      new ApiError(500, { error: { code: "internal", message: "No.", request_id: "r" } }),
    );
    rerender({ definition: draft("c") });
    await wait(400);
    await wait(0);
    expect(result.current).toMatchObject({
      answer: answer("b"),
      current: false,
      checking: false,
      problems: null,
    });

    const refusal = invalid([
      { path: ["definition", "intake"], message: "Choose an intake form." },
    ]);
    vi.mocked(apiFetch).mockRejectedValueOnce(refusal);
    rerender({ definition: draft("d") });
    expect(result.current.problems).toBeNull();
    await wait(400);
    await wait(0);
    expect(result.current.problems).toEqual(problemsOf(refusal, draft("d")));
  });
});
