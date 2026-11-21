import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { busy, change, clearOutbox, type Entry, flush, type Slot, settled, slotOf } from "./outbox";

type Sent = Entry<string, string>;

/** Every send the slot makes, each answered or failed by the test when it chooses. */
let sends: { entry: Sent; resolve: (answer: string) => void; reject: (error: unknown) => void }[];
let failures: unknown[];
let refusals: unknown[];

const slot = (id: string): Slot<string, string, string> =>
  slotOf<string, string, string>(id, {
    send: (entry) =>
      new Promise((resolve, reject) => {
        sends.push({ entry, resolve, reject });
      }),
    pin: () => "base-1",
    failing: (error) => {
      failures.push(error);
    },
    refused: (error) => {
      refusals.push(error);
    },
  });

const failure = (status: number, code: string, requestId: string | null = "req-1") =>
  new ApiError(status, { error: { code, message: "x", request_id: requestId } } as never);
const fail = (error: unknown) => act(() => sends.at(-1)?.reject(error));
const land = (answer: string) => act(() => sends.at(-1)?.resolve(answer));
const act = async (run: () => void) => {
  run();
  await vi.advanceTimersByTimeAsync(0);
};
const bodies = () => sends.map((s) => s.entry.body);

beforeEach(() => {
  vi.useFakeTimers();
  sends = [];
  failures = [];
  refusals = [];
});
afterEach(() => {
  clearOutbox();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

describe("the outbox", () => {
  it("an application 500 holds nothing newer back: the newer body goes under a new key, the failed one never again, and the slot is busy until it lands (R3)", async () => {
    const s = slot("r3-500");
    change(s, "A", 0);
    await fail(failure(500, "internal", "req-500"));
    expect((failures.at(-1) as ApiError).requestId).toBe("req-500");
    change(s, "B", 0);
    expect(bodies()).toEqual(["A", "B"]);
    expect(sends[1]?.entry.key).not.toBe(sends[0]?.entry.key);
    expect(sends[1]?.entry.pinned).toBe("base-1");
    expect(busy(s)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bodies()).toEqual(["A", "B"]);
    await land("r2");
    expect(busy(s)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bodies()).toEqual(["A", "B"]);
  });

  it("an application 500 with nothing newer is still tried again on the backoff (R3)", async () => {
    const s = slot("r3-500-alone");
    change(s, "A", 0);
    await fail(failure(500, "internal"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(bodies()).toEqual(["A", "A"]);
  });

  it("a gateway 502 with an unreadable body may have landed: the failed body goes again under its key before the newer (R3)", async () => {
    const s = slot("r3-502");
    change(s, "A", 0);
    await fail(failure(502, "unreadable", null));
    change(s, "B", 2000);
    expect(bodies()).toEqual(["A"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(bodies()).toEqual(["A", "A"]);
    expect(sends[1]?.entry.key).toBe(sends[0]?.entry.key);
    await land("r2");
    await vi.advanceTimersByTimeAsync(1000);
    expect(bodies()).toEqual(["A", "A", "B"]);
  });

  it("a gateway 504 with an unreadable body is in doubt too (R3)", async () => {
    const s = slot("r3-504");
    change(s, "A", 0);
    await fail(failure(504, "unreadable", null));
    change(s, "B", 2000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(bodies()).toEqual(["A", "A"]);
  });

  it("409 in_flight is not a refusal: the body goes again under its key after the wait (R4)", async () => {
    const s = slot("r4");
    change(s, "A", 0);
    await fail(failure(409, "in_flight"));
    expect(refusals).toEqual([]);
    change(s, "B", 2000);
    expect(bodies()).toEqual(["A"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(bodies()).toEqual(["A", "A"]);
    expect(sends[1]?.entry.key).toBe(sends[0]?.entry.key);
    expect(refusals).toEqual([]);
  });

  it("settled answers null at once while offline with text waiting, so Freeze never waits (R1)", async () => {
    onlineManager.setOnline(false);
    const s = slot("r1-offline");
    change(s, "A", 0);
    let heard: string | null | undefined;
    void settled(s).then((answer) => {
      heard = answer;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toBeNull();
    expect(bodies()).toEqual([]);
  });

  it("settled answers null at the first failed attempt, not waiting for the retry (R1)", async () => {
    const s = slot("r1-failed");
    change(s, "A", 0);
    let heard: string | null | undefined;
    void settled(s).then((answer) => {
      heard = answer;
    });
    await fail(failure(0, "network", null));
    expect(heard).toBeNull();
  });

  it("back from the back-forward cache, an ordered slot settles the body in doubt first, then sends the newer on the base it answered", async () => {
    let base = "r1";
    const away: Sent[] = [];
    const s = slotOf<string, string, string>("bfcache", {
      ordered: true,
      send: (entry, options) => {
        if (!options.keepalive)
          return new Promise((resolve, reject) => {
            sends.push({ entry, resolve, reject });
          });
        away.push(entry);
        return Promise.resolve("away");
      },
      pin: () => base,
      answered: (answer) => {
        base = answer;
      },
    });
    change(s, "A", 0);
    change(s, "B", 2000);
    window.dispatchEvent(new Event("pagehide"));
    // A and then B go with keepalive; A lands there, so B, on r1, is refused.
    expect(away.map((e) => [e.body, e.pinned])).toEqual([
      ["A", "r1"],
      ["B", "r1"],
    ]);
    // The ordinary send of A, cut off as the page went.
    await fail(failure(0, "network", null));
    const shown = Object.assign(new Event("pageshow"), { persisted: true });
    window.dispatchEvent(shown);
    await vi.advanceTimersByTimeAsync(0);
    expect(sends.at(-1)?.entry.body).toBe("A");
    expect(sends.at(-1)?.entry.key).toBe(sends[0]?.entry.key);
    await land("r2");
    expect(sends.at(-1)?.entry.body).toBe("B");
    expect(sends.at(-1)?.entry.pinned).toBe("r2");
    expect(sends.at(-1)?.entry.key).not.toBe(away[1]?.key);
  });

  it("waits a Retry-After of at most an hour, as a job does, however long the server names", async () => {
    const s = slot("limited-long");
    change(s, "A", 0);
    await fail(
      new ApiError(
        503,
        { error: { code: "unavailable", message: "x", request_id: null } },
        undefined,
        {
          retryAfterMs: 7_200_000,
        },
      ),
    );
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(bodies()).toEqual(["A", "A"]);
  });

  it("a 429 is not a refusal: the body goes again under its key, no sooner than its Retry-After (quality schemas PR 7)", async () => {
    const s = slot("limited");
    change(s, "A", 0);
    await fail(
      new ApiError(
        429,
        { error: { code: "too_many_requests", message: "x", request_id: null } },
        undefined,
        {
          retryAfterMs: 10_000,
        },
      ),
    );
    expect(refusals).toEqual([]);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(bodies()).toEqual(["A"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(bodies()).toEqual(["A", "A"]);
    expect(sends[1]?.entry.key).toBe(sends[0]?.entry.key);
  });

  it("waits 1, then 2, then 4 seconds between tries, and a flush starts again at 1", async () => {
    const s = slot("backoff");
    change(s, "A", 0);
    await fail(failure(500, "internal"));
    await vi.advanceTimersByTimeAsync(999);
    expect(sends).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sends).toHaveLength(2);
    await fail(failure(500, "internal"));
    await vi.advanceTimersByTimeAsync(1999);
    expect(sends).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sends).toHaveLength(3);
    await fail(failure(500, "internal"));
    await vi.advanceTimersByTimeAsync(3999);
    expect(sends).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(sends).toHaveLength(4);
    await fail(failure(500, "internal"));
    flush(s);
    expect(sends).toHaveLength(5);
    await fail(failure(500, "internal"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sends).toHaveLength(6);
  });
});
