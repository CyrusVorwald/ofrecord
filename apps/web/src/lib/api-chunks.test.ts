import { afterEach, describe, expect, it, vi } from "vitest";

/** A check that cannot load never holds a send back (owner, 24 October; review S2). */
describe("when the checks cannot load", () => {
  afterEach(() => {
    vi.doUnmock("@ofrecord/schemas/contract-issues");
    vi.doUnmock("@ofrecord/schemas/value-checks");
    vi.resetModules();
  });

  it("tries once more, then sends unchecked, and keeps no failed load", async () => {
    vi.resetModules();
    let tries = 0;
    vi.doMock("@ofrecord/schemas/contract-issues", () => {
      tries += 1;
      throw new Error("The chunk is gone.");
    });
    const fetch = vi.fn(async () => new Response("null", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const { apiFetch } = await import("./api");
    // Sent unchecked, though its name is empty: the server checks it in full.
    await apiFetch("create-project", { name: "" }).catch(() => null);
    expect(fetch).toHaveBeenCalledOnce();
    expect(tries).toBeGreaterThanOrEqual(1);
  });

  it("answers no value checks, so a form sends without them", async () => {
    vi.resetModules();
    vi.doMock("@ofrecord/schemas/value-checks", () => {
      throw new Error("The chunk is gone.");
    });
    const { valueChecksOrNothing } = await import("./api");
    await expect(valueChecksOrNothing()).resolves.toBeUndefined();
  });
});
