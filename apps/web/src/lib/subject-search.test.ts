import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failure } from "../testing/fixtures";
import { ApiError, apiFetch } from "./api";
import { loadSubjectList } from "./subject-search";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

describe("a subject list's loader (quality web-7, K-7)", () => {
  afterEach(() => vi.mocked(apiFetch).mockReset());
  const load = (cause: "enter" | "stay" = "enter") =>
    loadSubjectList(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      "list-decisions",
      "p1",
      { filter: { field: "gone", op: "contains", value: "x" } },
      cause,
    );

  it("leaves a refused read to the page, which offers Clear filters", async () => {
    for (const [status, code] of [
      [400, "invalid"],
      [422, "refused"],
    ] as const) {
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(status, failure(code, "No field is called gone.") as never),
      );
      await expect(load()).resolves.toBeUndefined();
    }
  });

  it("leaves a network or server failure to the page too", async () => {
    for (const [status, code] of [
      [0, "network"],
      [503, "unavailable"],
    ] as const) {
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(status, failure(code, "The server could not be reached.") as never),
      );
      await expect(load()).resolves.toBeUndefined();
    }
  });

  it("never throws on a change of filter, which reads while the list stays", async () => {
    const signedOut = new ApiError(401, failure("not_signed_in", "Sign in to continue.") as never);
    vi.mocked(apiFetch).mockRejectedValueOnce(signedOut);
    await expect(load("stay")).resolves.toBeUndefined();
  });

  it("throws an ended session, so the router sends the browser to sign in", async () => {
    const signedOut = new ApiError(401, failure("not_signed_in", "Sign in to continue.") as never);
    vi.mocked(apiFetch).mockRejectedValueOnce(signedOut);
    await expect(load()).rejects.toBe(signedOut);
  });
});
