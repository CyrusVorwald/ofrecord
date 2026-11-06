import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseDetail,
  CASE_ID as caseId,
  commandResult,
  json,
  PROJECT_ID as projectId,
} from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { decideDraft } from "../testing/stories";
import { useDecideOrDraft } from "./draft-decision";

// The drafted Outcome pressed on the decision panel sends the Draft as the reader: their edit kept
// on the Draft first, with who wrote which words, then the send against the version shown.

const draft = decideDraft("0190a000-0000-7000-8000-0000000000d1");
const sentAnswer = () =>
  json(200, { draft: { ...draft, status: "sent" }, result: commandResult(caseDetail()) });

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
/** Answers each request in turn. */
const answers = (...queue: (Response | Error)[]) => {
  fetch = vi.fn(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("No answer left for this request.");
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetch);
};
/** Each request sent: its method, its path under the API's root, and its body. */
const requests = () =>
  (fetch.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
    method: init.method,
    path: new URL(url, "http://localhost").pathname.replace(/^\/api\/v\d+/, ""),
    body: JSON.parse(String(init.body)),
  }));

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const decide = () =>
  renderHook(
    () => useDecideOrDraft({ projectId, caseId }, draft),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  ).result;
type Decide = ReturnType<typeof decide>;
const press = (result: Decide, rationale: string) =>
  act(async () => {
    await result.current.send(
      { requirement_id: "budget", outcome: "Approve", rationale },
      { expectedVersion: 3 },
    );
    // React Query tells the hook on the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const shown = (rationale: string) => ({
  project_id: projectId,
  case_id: caseId,
  requirement_id: "budget",
  outcome: "Approve",
  rationale,
});

describe("useDecideOrDraft", () => {
  it("keeps an edited reason on the Draft, with who wrote which words, then sends the Draft", async () => {
    answers(json(200, draft), sentAnswer());
    const result = decide();
    const edited = "Within budget, and checked.";
    await press(result, edited);
    // The model's "Within budget" and full stop kept, the reader's ", and checked" between them.
    const spans = [
      { start: 0, end: 13, by: "model" },
      { start: 13, end: 26, by: "person" },
      { start: 26, end: 27, by: "model" },
    ];
    expect(requests()).toEqual([
      {
        method: "PATCH",
        path: `/drafts/${draft.id}`,
        body: { input: shown(edited), provenance: [{ field: "rationale", spans }] },
      },
      {
        method: "POST",
        path: `/drafts/${draft.id}/send`,
        body: { input: shown(edited), base_version: 3 },
      },
    ]);
    expect(result.current.viaDraft).toBe(true);
    expect(result.current.isSuccess).toBe(true);
  });

  it("sends a Draft left as drafted without changing it first", async () => {
    answers(sentAnswer());
    const result = decide();
    await press(result, "Within budget.");
    expect(requests().map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /drafts/${draft.id}/send`,
    ]);
    expect(result.current.isSuccess).toBe(true);
  });

  it("answers a lost connection with its error, reading nothing again, and is sent on the next press", async () => {
    answers(new TypeError("Failed to fetch"), sentAnswer());
    const result = decide();
    await press(result, "Within budget.");
    expect(result.current.error).toMatchObject({ code: "network" });
    expect(fetch).toHaveBeenCalledOnce();
    await press(result, "Within budget.");
    expect(requests().map((r) => r.path)).toEqual([
      `/drafts/${draft.id}/send`,
      `/drafts/${draft.id}/send`,
    ]);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.error).toBeNull();
  });
});
