import { describe, expect, it } from "vitest";
import { isPortError } from "./errors.ts";
import { accessTokenOf, heldToken } from "./tokens.ts";

const MINUTE = 60_000;

/** A holder over a token source the test steers, on a clock it moves. */
function holder() {
  let at = 0;
  let asked = 0;
  let failing = false;
  let gate: Promise<void> | undefined;
  let open = () => {};
  const token = heldToken(
    async () => {
      asked++;
      await gate;
      if (failing) throw new Error("The source is away.");
      return { value: `token-${asked}`, expiresAt: at + 60 * MINUTE };
    },
    { advisoryMs: 5 * MINUTE, mandatoryMs: MINUTE, clock: { now: () => new Date(at) } },
  );
  return {
    token,
    asked: () => asked,
    at: (ms: number) => {
      at = ms;
    },
    fail: (on: boolean) => {
      failing = on;
    },
    /** Holds the next renewal open until `release`. */
    hold: () => {
      gate = new Promise((done) => (open = done));
    },
    release: () => {
      open();
      gate = undefined;
    },
  };
}

describe("heldToken", () => {
  it("serves the held token until the advisory window, asking once", async () => {
    const h = holder();
    expect(await h.token.get()).toBe("token-1");
    h.at(54 * MINUTE);
    expect(await h.token.get()).toBe("token-1");
    expect(h.asked()).toBe(1);
  });

  it("renews beside the call in the advisory window, the held token serving meanwhile", async () => {
    const h = holder();
    await h.token.get();
    h.at(56 * MINUTE);
    h.hold();
    expect(await h.token.get()).toBe("token-1");
    expect(await h.token.get()).toBe("token-1");
    expect(h.asked()).toBe(2);
    h.release();
    await new Promise((done) => setTimeout(done, 0));
    expect(await h.token.get()).toBe("token-2");
  });

  it("keeps the held token when a renewal in the advisory window fails", async () => {
    const h = holder();
    await h.token.get();
    h.at(56 * MINUTE);
    h.fail(true);
    expect(await h.token.get()).toBe("token-1");
    await new Promise((done) => setTimeout(done, 0));
    expect(await h.token.get()).toBe("token-1");
  });

  it("asks again beside the call only five seconds after a renewal failed", async () => {
    const h = holder();
    await h.token.get();
    h.at(56 * MINUTE);
    h.fail(true);
    await h.token.get();
    await new Promise((done) => setTimeout(done, 0));
    await h.token.get();
    expect(h.asked()).toBe(2);
    h.at(56 * MINUTE + 5000);
    h.fail(false);
    await h.token.get();
    await new Promise((done) => setTimeout(done, 0));
    expect(h.asked()).toBe(3);
    expect(await h.token.get()).toBe("token-3");
  });

  it("waits for the renewal inside the mandatory window, and fails with it", async () => {
    const h = holder();
    await h.token.get();
    h.at(59.5 * MINUTE);
    h.fail(true);
    await expect(h.token.get()).rejects.toThrow("The source is away.");
    h.fail(false);
    expect(await h.token.get()).toBe("token-3");
  });

  it("shares one renewal between every call that waits", async () => {
    const h = holder();
    const both = await Promise.all([h.token.get(), h.token.get()]);
    expect(both).toEqual(["token-1", "token-1"]);
    expect(h.asked()).toBe(1);
  });

  it("asks again after drop, as after a 401", async () => {
    const h = holder();
    await h.token.get();
    h.token.drop();
    expect(await h.token.get()).toBe("token-2");
  });
});

describe("accessTokenOf", () => {
  it("reads the token and when it ends, an hour when the answer names no end", () => {
    expect(accessTokenOf({ access_token: "t", expires_in: 60 }, "x", 1000)).toEqual({
      value: "t",
      expiresAt: 61_000,
    });
    expect(accessTokenOf({ access_token: "t" }, "x", 0).expiresAt).toBe(3_600_000);
  });

  it.each([{}, { access_token: "" }, { access_token: "t", expires_in: 0 }, { access_token: 5 }])(
    "refuses %j with provider_error naming who answered",
    (answered) => {
      let error: unknown;
      try {
        accessTokenOf(answered, "token service", 0);
      } catch (e) {
        error = e;
      }
      expect(isPortError(error, "provider_error")).toBe(true);
      expect((error as Error).message).toBe(
        "The token service answered a body that is not a token.",
      );
    },
  );
});
