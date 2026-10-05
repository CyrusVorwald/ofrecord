import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { caseDetail, commandResult, failure, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { FakeUpload, fakeUploads } from "../testing/uploads";
import { setSessionEnded, useSessionEnded } from "./session";
import { putFile, useAddFile } from "./upload";

const projectId = "0190a000-0000-7000-8000-0000000000aa";
const caseId = "0190a000-0000-7000-8000-000000000001";
const reserved = (n: number) => ({
  file_id: `0190a000-0000-7000-8000-00000000f00${n}`,
  upload: {
    url: `/storage/org/file-${n}?sig=x`,
    method: "PUT" as const,
    headers: { "Content-Type": "application/pdf" },
    expires_at: "2026-09-28T10:15:00.000Z",
  },
});
const refusal = (code: string) =>
  json(422, failure("refused", `Sentinel ${code}.`, { refusal: { code, message: "Sentinel." } }));

type Answer = Response | Error | ((init: RequestInit) => Promise<Response> | Response);
let fetch: ReturnType<typeof vi.fn>;
function answers(...queue: Answer[]) {
  fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const next = queue.shift();
    if (next === undefined) throw new Error("No answer left for this request.");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(init) : next;
  });
  vi.stubGlobal("fetch", fetch);
}
/** An answer that never comes, refused as fetch refuses when its signal aborts. */
const hangs = (init: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init.signal?.addEventListener("abort", () => reject(new DOMException("", "AbortError"))),
  );
const calls = () =>
  fetch.mock.calls.map(([url, init]) => ({
    url: String(url),
    key: ((init as RequestInit).headers as Record<string, string>)["idempotency-key"],
    body: (init as RequestInit).body ? JSON.parse(String((init as RequestInit).body)) : undefined,
  }));
const uploads = `/api/v1/projects/${projectId}/uploads`;
const adds = `/api/v1/projects/${projectId}/cases/${caseId}/add-evidence`;

let restore: () => void;
beforeEach(() => {
  restore = fakeUploads();
});
afterEach(() => {
  restore();
  vi.unstubAllGlobals();
});

describe("putFile", () => {
  const file = new Blob(["%PDF-1.7"], { type: "" });
  const options = { onProgress: () => {}, signal: new AbortController().signal };

  it("sends exactly the answered headers and reports the share sent", async () => {
    const shares: number[] = [];
    FakeUpload.answer = (request) => {
      request.progress(0.5);
      request.upload.onprogress?.({ lengthComputable: false });
      request.finish();
    };
    await putFile(reserved(1).upload, file, { ...options, onProgress: (s) => shares.push(s) });
    const [sent] = FakeUpload.sent;
    expect(sent).toMatchObject({ method: "PUT", url: "/storage/org/file-1?sig=x", body: file });
    expect(sent?.headers).toEqual({ "Content-Type": "application/pdf" });
    expect(shares).toEqual([0.5]);
  });

  it("says the upload stopped when storage refuses it or the connection fails", async () => {
    FakeUpload.answer = (request) => request.finish(403);
    await expect(putFile(reserved(1).upload, file, options)).rejects.toMatchObject({
      code: "network",
      message: "The upload stopped. Check your connection, then try again.",
    });
    FakeUpload.answer = (request) => request.fail();
    await expect(putFile(reserved(1).upload, file, options)).rejects.toMatchObject({
      code: "network",
    });
  });

  it("aborts when its signal does, and sends nothing when it already has", async () => {
    FakeUpload.answer = () => {};
    const controller = new AbortController();
    const sending = putFile(reserved(1).upload, file, { ...options, signal: controller.signal });
    controller.abort();
    await expect(sending).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeUpload.sent[0]?.aborted).toBe(true);

    await expect(
      putFile(reserved(1).upload, file, { ...options, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeUpload.sent).toHaveLength(1);
  });
});

describe("useAddFile", () => {
  let queryClient: QueryClient;
  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  const quote = new File(["%PDF-1.7"], "quote.pdf", { type: "application/pdf" });

  const flow = () =>
    renderHook(
      () => useAddFile({ projectId, caseId, requirementId: "documents" }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );

  it("starts again from the reservation after a stopped upload, and keeps the command's key across a network failure", async () => {
    answers(
      json(201, reserved(1)),
      json(201, reserved(2)),
      new TypeError("Failed to fetch"),
      json(200, commandResult(caseDetail())),
    );
    const { result } = flow();
    FakeUpload.answer = (request) => request.fail();
    await act(() => result.current.add(quote, "quote", ""));
    expect(result.current.failure).toMatchObject({ file: quote, error: { code: "network" } });

    FakeUpload.answer = (request) => request.finish();
    await act(() => result.current.add(quote, "quote", ""));
    expect(result.current.commandError).toMatchObject({ code: "network" });
    await act(() => result.current.add(quote, "quote", ""));

    const sent = calls();
    expect(sent.map((c) => c.url)).toEqual([uploads, uploads, adds, adds]);
    expect(sent[0]?.key).not.toBe(sent[1]?.key);
    expect(sent[3]?.key).toBe(sent[2]?.key);
    expect(FakeUpload.sent.map((r) => r.url)).toEqual([
      "/storage/org/file-1?sig=x",
      "/storage/org/file-2?sig=x",
    ]);
    expect(sent[3]?.body).toEqual({
      kind: "document",
      requirement_id: "documents",
      file_id: reserved(2).file_id,
      document_type_slug: "quote",
      original_name: "quote.pdf",
    });
  });

  it("after a refusal, sends the same upload again with another type", async () => {
    answers(
      json(201, reserved(1)),
      refusal("type-not-needed"),
      json(200, commandResult(caseDetail())),
    );
    const { result } = flow();
    await act(() => result.current.add(quote, "budget", ""));
    expect(await act(() => result.current.add(quote, "quote", ""))).not.toBeNull();
    expect(calls().map((c) => [c.url, c.body?.document_type_slug])).toEqual([
      [uploads, undefined],
      [adds, "budget"],
      [adds, "quote"],
    ]);
    expect(FakeUpload.sent).toHaveLength(1);
  });

  it("uploads again once the server no longer has the kept upload", async () => {
    answers(
      json(201, reserved(1)),
      refusal("upload-missing"),
      json(201, reserved(2)),
      json(200, commandResult(caseDetail())),
    );
    const { result } = flow();
    await act(() => result.current.add(quote, "quote", ""));
    await act(() => result.current.add(quote, "quote", ""));
    expect(calls().map((c) => c.body?.file_id ?? c.url)).toEqual([
      uploads,
      reserved(1).file_id,
      uploads,
      reserved(2).file_id,
    ]);
  });

  it("sends nothing more when cancelled while the upload is being reserved", async () => {
    answers(hangs);
    const { result } = flow();
    let adding: Promise<unknown> = Promise.resolve();
    act(() => {
      adding = result.current.add(quote, "quote", "");
    });
    act(() => result.current.cancel());
    expect(await act(() => adding)).toBeNull();
    expect(calls().map((c) => c.url)).toEqual([uploads]);
    expect(FakeUpload.sent).toEqual([]);
    expect(result.current.failure).toBeNull();
    expect(result.current.progress).toBeNull();
  });

  it("sends nothing more when cancelled between the reservation and the upload", async () => {
    const hook = flow();
    answers(() => {
      hook.result.current.cancel();
      return json(201, reserved(1));
    });
    expect(await act(() => hook.result.current.add(quote, "quote", ""))).toBeNull();
    expect(calls().map((c) => c.url)).toEqual([uploads]);
    expect(FakeUpload.sent).toEqual([]);
  });

  it("says the session ended when the reservation is refused for it, and sends nothing more", async () => {
    onTestFinished(() => setSessionEnded(false));
    answers(json(401, failure("not_signed_in", "Sentinel sign in.")));
    const { result } = renderHook(
      () => ({
        flow: useAddFile({ projectId, caseId, requirementId: "documents" }),
        ended: useSessionEnded(),
      }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    expect(await act(() => result.current.flow.add(quote, "quote", ""))).toBeNull();
    expect(result.current.flow.failure).toMatchObject({ file: quote });
    expect(result.current.ended).toBe(true);
    expect(calls().map((c) => c.url)).toEqual([uploads]);
    expect(FakeUpload.sent).toEqual([]);
  });

  it("stops the upload and sends nothing once the section is gone", async () => {
    answers(json(201, reserved(1)));
    FakeUpload.answer = () => {};
    const hook = flow();
    let adding: Promise<unknown> = Promise.resolve();
    act(() => {
      adding = hook.result.current.add(quote, "quote", "");
    });
    await vi.waitFor(() => expect(FakeUpload.sent).toHaveLength(1));
    hook.unmount();
    expect(await adding).toBeNull();
    expect(FakeUpload.sent[0]?.aborted).toBe(true);
    expect(calls().map((c) => c.url)).toEqual([uploads]);
  });
});
