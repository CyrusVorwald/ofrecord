import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Output } from "./api";
import { createSync, laterOrSame, PULL_MS } from "./sync";

type Delta = Output<"get-sync-delta">;

const delta = (sync_id: string, more: Partial<Delta> = {}): Delta => ({
  events: [],
  rows: [],
  tombstones: [],
  sync_id,
  has_more: false,
  ...more,
});
const event = (
  sync_id: string,
  type: Delta["events"][number]["type"],
  payload: Record<string, unknown> = {},
) => ({
  id: `event-${sync_id}`,
  sync_id,
  type,
  subject_id: "subject",
  project_id: null,
  case_id: null,
  occurred_at: "2026-10-10T10:00:00.000Z",
  payload,
});

/** The reader the harness's store belongs to. */
const ME = "actor-me";

/** A sync over a feed the test answers: each delta read takes the next answer. */
function harness(...answers: (Delta | Error)[]) {
  const asked: string[] = [];
  const applied: Delta[] = [];
  const deps = {
    delta: vi.fn(async (after: string) => {
      asked.push(after);
      const next = answers.shift();
      if (next === undefined) throw new Error(`No delta left after ${after}.`);
      if (next instanceof Error) throw next;
      return next;
    }),
    apply: vi.fn((d: Delta) => applied.push(d)),
    recheck: vi.fn(),
    reset: vi.fn(),
    reader: () => ME,
  };
  return { sync: createSync(deps), deps, asked, applied };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("laterOrSame", () => {
  it("orders decimal positions by value, not as text", () => {
    expect(laterOrSame("10", "9")).toBe(true);
    expect(laterOrSame("9", "10")).toBe(false);
    expect(laterOrSame("42", "42")).toBe(true);
    expect(laterOrSame("123456789012345678", "99")).toBe(true);
  });
});

describe("createSync", () => {
  it("does nothing before the store holds a read, then starts at that read's position", async () => {
    const { sync, deps, asked } = harness(delta("12"));
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(deps.delta).not.toHaveBeenCalled();
    sync.observe("10");
    expect(sync.cursor).toBe("10");
    sync.notify("12");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(asked).toEqual(["10"]);
    expect(sync.cursor).toBe("12");
  });

  it("asks at once for the first event of a burst, whose delta holds the rest", async () => {
    const { sync, asked, applied } = harness(delta("15"));
    sync.observe("10");
    sync.notify("11");
    expect(asked).toEqual(["10"]);
    sync.notify("13");
    sync.notify("15");
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["10"]);
    expect(applied).toHaveLength(1);
    expect(sync.cursor).toBe("15");
  });

  it("asks once more after a burst whose rest the first delta did not reach", async () => {
    const { sync, asked } = harness(delta("11"), delta("15"));
    sync.observe("10");
    sync.notify("11");
    sync.notify("13");
    sync.notify("15");
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["10", "11"]);
    expect(sync.cursor).toBe("15");
  });

  it("drops an event at or before its cursor, a duplicate or one that came late", async () => {
    const { sync, deps } = harness(delta("20"));
    sync.observe("20");
    sync.notify("20");
    sync.notify("19");
    sync.notify("7");
    await vi.advanceTimersByTimeAsync(PULL_MS * 4);
    expect(deps.delta).not.toHaveBeenCalled();
  });

  it("reads in feed order whatever order events arrive in, page after page", async () => {
    const { sync, asked } = harness(delta("30", { has_more: true }), delta("40"));
    sync.observe("20");
    sync.notify("40");
    sync.notify("25");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(asked).toEqual(["20", "30"]);
    expect(sync.cursor).toBe("40");
  });

  it("reads again for an event that arrives while a delta is read", async () => {
    let answer: (d: Delta) => void = () => {};
    const { sync, deps, asked } = harness();
    deps.delta
      .mockImplementationOnce(async (after) => {
        asked.push(after);
        return new Promise<Delta>((resolve) => {
          answer = resolve;
        });
      })
      .mockImplementationOnce(async (after) => {
        asked.push(after);
        return delta("60");
      });
    sync.observe("40");
    sync.notify("50");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    sync.notify("60");
    answer(delta("50"));
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(asked).toEqual(["40", "50"]);
    expect(sync.cursor).toBe("60");
  });

  it("moves back to a read held from before its cursor, so the events between reach its rows", async () => {
    const { sync, asked } = harness(delta("50"));
    sync.observe("50");
    sync.observe("45");
    expect(sync.cursor).toBe("45");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(asked).toEqual(["45"]);
    expect(sync.cursor).toBe("50");
  });

  it("checks every row again after an event that changes what this reader may read", async () => {
    const mine = { actor_id: ME, project_id: "project-1" };
    const { sync, deps } = harness(
      delta("11", { events: [event("11", "comment.created")] }),
      delta("12", { events: [event("12", "role_grant.changed", mine)] }),
    );
    sync.observe("10");
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(deps.recheck).not.toHaveBeenCalled();
    sync.notify("12");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(deps.recheck).toHaveBeenCalledTimes(1);
  });

  // Linear tells a client of its own sync groups alone; any grant in the Organization used to make
  // every open client read every list again (the sync.spec flakes).
  it.each([
    ["role_grant.changed", { actor_id: "someone-else", project_id: "project-1" }, false],
    ["member.changed", { actor_id: "someone-else" }, false],
    ["member.changed", { actor_id: ME }, true],
    ["role_grant.changed", {}, true],
    ["project.changed", {}, false],
    ["project.changed", { archived: true }, true],
    ["project.changed", { archived: false }, true],
  ] as const)("after %s saying %o, checks every row again: %s", async (type, payload, again) => {
    const { sync, deps } = harness(delta("11", { events: [event("11", type, payload)] }));
    sync.observe("10");
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(deps.recheck).toHaveBeenCalledTimes(again ? 1 : 0);
  });

  it.each([
    ["role_grant.changed", { actor_id: ME, project_id: "project-1" }, null, new Set(["project-1"])],
    ["role_grant.changed", { actor_id: ME, project_id: null }, null, null],
    ["member.changed", { actor_id: ME }, null, null],
    ["project.changed", { archived: true }, "project-2", new Set(["project-2"])],
  ] as const)(
    "after %s saying %o, checks again where it reaches",
    async (type, payload, project, reach) => {
      const said = { ...event("11", type, payload), project_id: project };
      const { sync, deps } = harness(delta("11", { events: [said] }));
      sync.observe("10");
      sync.notify("11");
      await vi.advanceTimersByTimeAsync(PULL_MS);
      expect(deps.recheck).toHaveBeenCalledWith(reach);
    },
  );

  it("does not check every row again after a delegation, which changes no one's reads", async () => {
    const { sync, deps } = harness(delta("11", { events: [event("11", "delegation.changed")] }));
    sync.observe("10");
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(deps.recheck).not.toHaveBeenCalled();
  });

  it("starts again from nothing on a reset, and from the next read held", async () => {
    const { sync, asked } = harness(delta("101"));
    sync.observe("10");
    sync.reset();
    expect(sync.cursor).toBeUndefined();
    sync.notify("100");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(asked).toEqual([]);
    sync.observe("100");
    sync.notify("101");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(asked).toEqual(["100"]);
  });

  it("a 400 about the limit is retried, not a reset", async () => {
    const refused = Object.assign(new Error("Limit is at most 500."), {
      status: 400,
      code: "invalid",
      details: { issues: [{ path: ["limit"], message: "Limit is at most 500." }] },
    });
    const { sync, deps, asked } = harness(refused, delta("11"));
    sync.observe("10");
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(deps.reset).not.toHaveBeenCalled();
    expect(sync.cursor).toBe("10");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked).toEqual(["10", "10"]);
    expect(sync.cursor).toBe("11");
  });

  it("an answer that says reset empties the store and drops the cursor", async () => {
    const { sync, deps, applied } = harness(delta("120", { reset: true }));
    sync.observe("500");
    sync.notify("501");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(deps.reset).toHaveBeenCalled();
    expect(applied).toEqual([]);
    expect(sync.cursor).toBeUndefined();
  });

  it("tries a failed read again later", async () => {
    const { sync, asked } = harness(new Error("offline"), delta("11"));
    sync.observe("10");
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(asked).toEqual(["10"]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked).toEqual(["10", "10"]);
    expect(sync.cursor).toBe("11");
  });

  describe("settle", () => {
    it("settles a write once the store has applied its change, asking for it at once", async () => {
      const { sync, asked } = harness(delta("21"));
      sync.observe("20");
      const settled = sync.settle("21", 2_000);
      // No pause for a burst: the write's own change is asked for now.
      await vi.advanceTimersByTimeAsync(0);
      expect(asked).toEqual(["20"]);
      await expect(settled).resolves.toBe(true);
    });

    it("settles at once when the store already holds the change", async () => {
      const { sync, deps } = harness();
      sync.observe("30");
      await expect(sync.settle("29", 2_000)).resolves.toBe(true);
      await expect(sync.settle("30", 2_000)).resolves.toBe(true);
      expect(deps.delta).not.toHaveBeenCalled();
    });

    it("waits past a delta that has not reached the change yet", async () => {
      const { sync } = harness(delta("24"), delta("25"));
      sync.observe("20");
      let echoed: boolean | undefined;
      void sync.settle("25", 2_000).then((value) => {
        echoed = value;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(sync.cursor).toBe("25");
      expect(echoed).toBe(true);
    });

    it("gives up after its wait, so the answer is applied directly", async () => {
      const { sync, deps } = harness();
      deps.delta.mockImplementation(() => new Promise(() => {}));
      sync.observe("20");
      let echoed: boolean | undefined;
      void sync.settle("21", 2_000).then((value) => {
        echoed = value;
      });
      await vi.advanceTimersByTimeAsync(1_999);
      expect(echoed).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(echoed).toBe(false);
    });

    it("does not wait when the store holds nothing", async () => {
      const { sync } = harness();
      await expect(sync.settle("5", 2_000)).resolves.toBe(false);
    });

    it("ends every wait on a reset", async () => {
      const { sync, deps } = harness();
      deps.delta.mockImplementation(() => new Promise(() => {}));
      sync.observe("20");
      const settled = sync.settle("21", 2_000);
      sync.reset();
      await expect(settled).resolves.toBe(false);
    });
  });
});
