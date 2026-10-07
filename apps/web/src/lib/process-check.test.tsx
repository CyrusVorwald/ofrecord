import type { ProcessDefinition } from "@ofrecord/schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError, apiFetch, type Output } from "./api";
import { findingTarget, problemsOf, useProcessCheck } from "./process-check";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

const invalid = (issues: { path: (string | number)[]; message: string }[]) =>
  new ApiError(400, {
    error: { code: "invalid", message: "Check the fields marked.", request_id: "r" },
    issues,
  });

describe("checking a process draft", () => {
  it("puts each issue of a 400 at its part's field, the process's, or with the rest", () => {
    expect(
      problemsOf(
        invalid([
          { path: ["definition", "requirements", 1, "name"], message: "Enter a name." },
          { path: ["definition", "requirements", 1, "name"], message: "Second." },
          {
            path: ["definition", "requirements", 0, "requires", "documents", 0, "type"],
            message: "Too small.",
          },
          { path: ["definition", "stages", 0, "name"], message: "Stage name." },
          { path: ["definition", "milestones", 2, "requires"], message: "Milestone." },
          { path: ["definition", "intake"], message: "Choose an intake form." },
          { path: ["definition", "intake"], message: "Second intake." },
          { path: ["definition", "intake", 0], message: "Deep intake." },
          { path: ["definition", "stages", "x", "name"], message: "Bad index." },
          { path: ["definition", "description"], message: "Description." },
          { path: ["definition", "name"], message: "Process name." },
          { path: ["object_id"], message: "Object." },
        ]),
      ),
    ).toEqual({
      requirements: { 1: { name: "Enter a name." }, 0: { requires: "Too small." } },
      stages: { 0: { name: "Stage name." } },
      milestones: { 2: { requires: "Milestone." } },
      process: { intake: "Choose an intake form.", description: "Description." },
      other: ["Deep intake.", "Bad index.", "Process name.", "Object."],
    });
    expect(problemsOf(new Error("no"))).toBeNull();
    expect(
      problemsOf(
        new ApiError(422, { error: { code: "refused", message: "No.", request_id: "r" } }),
      ),
    ).toBeNull();
  });

  it("ties a finding to its first requirement in the draft, else its first milestone", () => {
    const def = {
      requirements: [{ id: "legal" }],
      milestones: [{ id: "approved" }],
    } as ProcessDefinition;
    const finding = { code: "mandatory-bypass", level: "blocking" as const, message: "M." };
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
    expect(result.current.problems).toEqual(problemsOf(refusal));
  });
});
