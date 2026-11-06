import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASE_ID as caseId, json, PROJECT_ID as projectId } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { useLatestAsk } from "./latest-ask";

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json(200, { candidates: [] })),
  );
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("useLatestAsk", () => {
  it("lets an ask go from the cache once a newer one is sent, rather than holding its input", async () => {
    const { result } = renderHook(
      () => useLatestAsk("suggest-return-asks"),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    const input = {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "budget",
      outcome: "Return",
      rationale: "Missing the quote.",
    };
    await act(async () => {
      for (let i = 0; i < 3; i++) await result.current.ask(input);
      // The cache lets a mutation go on the next task once nothing watches it.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // The newest stays while the hook watches it; the two before it are gone.
    expect(queryClient.getMutationCache().getAll()).toHaveLength(1);
  });
});
