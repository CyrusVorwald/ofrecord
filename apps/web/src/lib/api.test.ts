import { API_VERSION_HEADER, newestApiVersion } from "@ofrecord/schemas/api-versions";
import { describe, expect, it, vi } from "vitest";
import {
  caseDetail,
  CASE_ID as caseId,
  commandResult,
  failure,
  json,
  PROJECT_ID as projectId,
} from "../testing/fixtures";
import {
  ApiError,
  answerOf,
  apiFetch,
  apiStream,
  isTransient,
  retryDelay,
  retryTransient,
  streams,
  withServer,
} from "./api";
import { watchConnectivity } from "./online";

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
      findings: [
        {
          code: "no-final" as const,
          level: "blocking" as const,
          message: "Approval has no outcome.",
        },
      ],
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

  it("reads Retry-After, in seconds, as the wait in ms, and none where it is absent", async () => {
    const limited = failure("too_many_requests", "Try again in a minute.");
    answer(json(429, limited, { "retry-after": "49" }));
    await expect(
      apiFetch("get-case", { project_id: projectId, case_id: caseId }),
    ).rejects.toMatchObject({ status: 429, code: "too_many_requests", retryAfterMs: 49_000 });
    answer(json(503, failure("unavailable", "Away.")));
    await expect(
      apiFetch("get-case", { project_id: projectId, case_id: caseId }),
    ).rejects.toMatchObject({ status: 503, retryAfterMs: undefined });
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

/** A write its contract refuses (owner, 24 October; docs/client-architecture.md, Checking a form). */
describe("the browser's check of a write", () => {
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
  };

  it("refuses it at once as the server would, sending nothing but its dry run", async () => {
    const fetch = answer(json(400, failure("invalid", "The request is not valid.")));
    const refused = await apiFetch("create-project", { name: "" }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect((refused as ApiError).issues?.map((i) => i.path)).toEqual([["name"]]);
    await until(() => fetch.mock.calls.length > 0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sent(fetch).url).toBe("/api/v1/projects?dry_run=true");
  });

  it("merges in what only the server's dry run refuses: a problem at another field, a refusal beside them", async () => {
    answer(
      json(403, {
        error: { code: "not_permitted", message: "You may not create projects.", request_id: "r" },
      }),
    );
    const refused = (await apiFetch("create-project", { name: "" }).catch((e) => e)) as ApiError;
    await until(() => answerOf(refused) !== refused);
    const merged = answerOf(refused);
    expect(merged.issues?.map((i) => i.path)).toEqual([["name"]]);
    expect(merged.also?.message).toBe("You may not create projects.");
  });

  it("refuses with the form's own problems beside the contract's, at their paths", async () => {
    answer(json(400, failure("invalid", "The request is not valid.")));
    const problems = [
      { path: ["name"], message: "Taken." },
      { path: ["slug"], message: "Bad." },
    ];
    const refused = (await apiFetch("create-project", { name: "" }, { problems }).catch(
      (e) => e,
    )) as ApiError;
    expect(refused.issues?.map((i) => i.path.join("."))).toEqual(["name", "slug"]);
  });

  it("sends a request its contract takes, unchecked by the server's dry run", async () => {
    const fetch = answer(json(201, { id: "p", name: "Grants" }));
    await apiFetch("create-project", { name: "Grants" }).catch(() => null);
    expect(sent(fetch).url).toBe("/api/v1/projects");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the browser's problems where the server's dry run names the same field", () => {
    const browser = new ApiError(400, {
      error: { code: "invalid", message: "One.", request_id: null },
      issues: [{ path: ["name"], message: "Enter a name." }],
    });
    const server = new ApiError(400, {
      error: { code: "invalid", message: "Two.", request_id: "r" },
      issues: [
        { path: ["name"], message: "Enter a name, please." },
        { path: ["slug"], message: "That slug is taken." },
      ],
    });
    const merged = withServer(browser, server);
    expect(merged.issues).toEqual([
      { path: ["name"], message: "Enter a name." },
      { path: ["slug"], message: "That slug is taken." },
    ]);
    expect(merged.also).toBeUndefined();
  });
});

/** A project as the server answers it. */
const grants = {
  id: "0190a000-0000-7000-8000-0000000000aa",
  name: "Grants",
  slug: "grants",
  archived_at: null,
  created_at: "2026-10-24T00:00:00.000Z",
  updated_at: "2026-10-24T00:00:00.000Z",
};

/** What the browser's check reads, and what happens when it was wrong (review S1). */
describe("the browser's check, against the server", () => {
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
  };

  it("reads the body as it is sent: a field left undefined is not sent, so not refused", async () => {
    const fetch = answer(json(201, grants));
    await apiFetch("create-project", { name: "Grants", slug: undefined }).catch(() => null);
    expect(sent(fetch).url).toBe("/api/v1/projects");
  });

  it("asks no dry run of a write that takes none: the browser's refusal alone shows", async () => {
    const fetch = answer(json(400, failure("invalid", "Not sent.")));
    const refused = await apiFetch("create-webhook", { url: "", events: [] }).catch((e) => e);
    expect(refused).toBeInstanceOf(ApiError);
    await new Promise((r) => setTimeout(r, 30));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says the form changed when the server takes what the browser refused, and sends it next time", async () => {
    // A fresh answer each time: the dry run's, then the write's.
    const fetch = vi.fn(async (_url: string) => json(200, grants));
    vi.stubGlobal("fetch", fetch);
    const problems = [{ path: ["name"], message: "An older copy refused this." }];
    const refused = (await apiFetch("create-project", { name: "Grants" }, { problems }).catch(
      (e) => e,
    )) as ApiError;
    await until(() => answerOf(refused) !== refused);
    expect(answerOf(refused).issues ?? []).toEqual([]);
    expect(answerOf(refused).message).toBe(
      "This form has changed since the page opened. Send it again.",
    );
    await apiFetch("create-project", { name: "Grants" }, { problems });
    expect(fetch.mock.calls.map((c) => String(c[0]))).toEqual([
      "/api/v1/projects?dry_run=true",
      "/api/v1/projects",
    ]);
  });
});

describe("apiStream", () => {
  it("sends as an operation is sent, and answers a stream's response for its caller to read", async () => {
    const stream = new Response("event: turn\ndata: {}\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
    const fetch = answer(stream);
    expect(await apiStream(streams.ask(), { body: { text: "Why?" } })).toBe(stream);
    const { url, init, headers } = sent(fetch);
    expect(url).toBe("/api/v1/conversations/ask/stream");
    expect(init.method).toBe("POST");
    expect(headers["content-type"]).toBe("application/json");
    expect(headers[API_VERSION_HEADER]).toBe(newestApiVersion);
  });

  it("throws the server's refusal, and doubts the connection when the server is not reached", async () => {
    answer(json(404, failure("not_found", "That turn is not followed.")));
    await expect(apiStream(streams.turn("t1"), { lastEventId: 3 })).rejects.toMatchObject({
      status: 404,
      message: "That turn is not followed.",
    });
    const asked = vi.fn(async () => new Response(JSON.stringify({ ok: true })));
    const stop = watchConnectivity(asked as unknown as typeof fetch);
    try {
      answer(new TypeError("Failed to fetch"));
      await expect(apiStream(streams.stop("t1"), { body: {} })).rejects.toMatchObject({
        code: "network",
      });
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    } finally {
      stop();
    }
  });
});

/** A limit's 429 and a 503 with a long wait are not tried again in place (quality schemas PR 7). */
describe("trying again after a transient failure", () => {
  const refusal = (status: number, code: string, retryAfterMs?: number) =>
    new ApiError(status, failure(code, "Wait.") as never, undefined, { retryAfterMs });

  it("counts a 429 as transient, as a 503 is: the server stored nothing under the key", () => {
    expect(isTransient(refusal(429, "too_many_requests"))).toBe(true);
    expect(isTransient(refusal(409, "conflict"))).toBe(false);
  });

  it("tries again in place only when the wait is 5 s or less, a 429 and a 503 alike", () => {
    expect(retryTransient(0, refusal(429, "too_many_requests", 2_000))).toBe(true);
    expect(retryTransient(0, refusal(429, "too_many_requests", 60_000))).toBe(false);
    expect(retryTransient(0, refusal(429, "too_many_requests"))).toBe(false);
    expect(retryTransient(0, refusal(503, "unavailable", 120_000))).toBe(false);
    expect(retryTransient(0, refusal(503, "unavailable"))).toBe(true);
    expect(retryTransient(1, refusal(503, "unavailable", 1_000))).toBe(false);
  });

  it("waits the server's Retry-After before that one more try, else a second", () => {
    expect(retryDelay(0, refusal(429, "too_many_requests", 2_000))).toBe(2_000);
    expect(retryDelay(0, refusal(503, "unavailable"))).toBe(1_000);
  });
});
