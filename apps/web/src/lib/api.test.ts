import { afterEach, describe, expect, it, vi } from "vitest";
import { caseDetail, commandResult, failure, json } from "../testing/fixtures";
import { ApiError, apiFetch } from "./api";

const projectId = "0190a000-0000-7000-8000-0000000000aa";
const caseId = "0190a000-0000-7000-8000-000000000001";

function answer(response: Response | Error) {
  const fetch = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const sent = (fetch: ReturnType<typeof answer>) => {
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  return { url, init, headers: init.headers as Record<string, string> };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiFetch", () => {
  it("fills the path fields and sends the rest in the query on a read", async () => {
    const fetch = answer(json(200, caseDetail()));
    const detail = await apiFetch("get-case", {
      project_id: projectId,
      case_id: caseId,
      as_of: "2026-09-27T10:00:00.000Z",
    });
    const { url, init, headers } = sent(fetch);
    expect(url).toBe(
      `/api/v1/projects/${projectId}/cases/${caseId}?as_of=2026-09-27T10%3A00%3A00.000Z`,
    );
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(headers["content-type"]).toBeUndefined();
    // The envelope's `meta` is not part of the output.
    expect(detail).toEqual(caseDetail());
  });

  it("repeats a list's key for each item", async () => {
    const fetch = answer(json(200, { items: [], next_cursor: null }));
    await apiFetch("list-actors", { ids: [projectId, caseId], limit: 200 });
    expect(sent(fetch).url).toBe(`/api/v1/actors?ids=${projectId}&ids=${caseId}&limit=200`);
  });

  it("sends a write as JSON with its content type and idempotency key", async () => {
    const fetch = answer(json(200, commandResult(caseDetail())));
    await apiFetch(
      "decide",
      { project_id: projectId, case_id: caseId, requirement_id: "budget", outcome: "Approve" },
      { idempotencyKey: "key-1", dryRun: true },
    );
    const { url, init, headers } = sent(fetch);
    expect(url).toBe(`/api/v1/projects/${projectId}/cases/${caseId}/decide?dry_run=true`);
    expect(init.method).toBe("POST");
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["idempotency-key"]).toBe("key-1");
    expect(JSON.parse(init.body as string)).toEqual({
      requirement_id: "budget",
      outcome: "Approve",
    });
  });

  it("checks an answer against its contract in development and tests", async () => {
    answer(json(200, { ...caseDetail(), title: 4 }));
    await expect(
      apiFetch("get-case", { project_id: projectId, case_id: caseId }),
    ).rejects.toThrow();
  });

  it("carries the error envelope: status, code, message, reference, and what the status adds", async () => {
    answer(
      json(
        400,
        failure("invalid", "The request is not valid.", {
          issues: [{ path: ["case_id"], message: "Invalid UUID" }],
        }),
      ),
    );
    const invalid = await apiFetch("get-case", { project_id: projectId, case_id: "x" }).catch(
      (e: unknown) => e,
    );
    expect(invalid).toBeInstanceOf(ApiError);
    expect(invalid).toMatchObject({
      status: 400,
      code: "invalid",
      message: "The request is not valid.",
      requestId: "req-1",
      issues: [{ path: ["case_id"], message: "Invalid UUID" }],
    });

    const refusal = { code: "rationale-required", message: "Reject on Approval needs a reason." };
    answer(json(422, failure("refused", refusal.message, { refusal })));
    await expect(
      apiFetch("decide", {
        project_id: projectId,
        case_id: caseId,
        requirement_id: "a",
        outcome: "Reject",
      }),
    ).rejects.toMatchObject({ status: 422, refusal });

    const blocking = {
      code: "blocking-findings",
      message: "The process cannot be saved until its blocking findings are fixed.",
    };
    const report = {
      findings: [{ code: "x", level: "blocking" as const, message: "Approval has no outcome." }],
      blocking: true,
    };
    answer(json(422, failure("refused", blocking.message, { refusal: blocking, report })));
    await expect(
      apiFetch("enable-template", { project_id: projectId, template: "purchase-request" }),
    ).rejects.toMatchObject({ status: 422, refusal: blocking, report });

    const current = caseDetail({ version: 9 });
    const changes = ["Rowan Reviewer chose Approve on Legal review."];
    answer(
      json(
        409,
        failure("conflict", "The case changed since you last saw it.", { current, changes }),
      ),
    );
    await expect(
      apiFetch("decide", {
        project_id: projectId,
        case_id: caseId,
        requirement_id: "a",
        outcome: "Approve",
      }),
    ).rejects.toMatchObject({ status: 409, code: "conflict", current, changes });
  });

  it("reads an answer that is not JSON as a failure, with the reference the header carries", async () => {
    answer(
      new Response("<html>Bad gateway</html>", {
        status: 502,
        headers: { "content-type": "text/html", "x-request-id": "req-9" },
      }),
    );
    await expect(
      apiFetch("get-case", { project_id: projectId, case_id: caseId }),
    ).rejects.toMatchObject({
      status: 502,
      code: "unreadable",
      requestId: "req-9",
    });
  });

  it("reads a network failure as status 0, code network", async () => {
    answer(new TypeError("Failed to fetch"));
    await expect(
      apiFetch("get-case", { project_id: projectId, case_id: caseId }),
    ).rejects.toMatchObject({
      status: 0,
      code: "network",
      requestId: null,
    });
  });

  it("is never called on the server", async () => {
    const fetch = answer(json(200, caseDetail()));
    vi.stubGlobal("window", undefined);
    await expect(apiFetch("get-case", { project_id: projectId, case_id: caseId })).rejects.toThrow(
      "The API is called from the browser only.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
