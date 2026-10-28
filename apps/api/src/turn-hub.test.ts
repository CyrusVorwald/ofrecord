import type { CallerContext, Service } from "@ofrecord/service";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnHub } from "./assistant-stream.ts";

/**
 * Runtime audit R2-15: an ended turn was forgotten only when another turn started or was found, so
 * its buffered text outlived its ten minutes whenever the assistant then went quiet.
 */
describe("the assistant's turns kept in the process", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const caller = {
    session: { organizationId: "o", actorId: "a" },
    actor: { id: "a", kind: "member", displayName: "Ada" },
    channel: "web",
  } as unknown as CallerContext;
  const service = {
    execute: async () => ({ status: 200, body: { text: "done" }, replayed: false, syncId: 0 }),
  } as unknown as Pick<Service, "execute">;
  const kept = (hub: TurnHub) => (hub as unknown as { turns: Map<string, unknown> }).turns.size;

  it("close ends a running turn's listeners with the restarting error, aborts it, and waits for its work (A-4)", async () => {
    let settled = false;
    let heard: AbortSignal | undefined;
    const working = {
      execute: (_op: string, ctx: { stream: { signal: AbortSignal } }) =>
        new Promise((resolve) => {
          heard = ctx.stream.signal;
          ctx.stream.signal.addEventListener("abort", () =>
            setImmediate(() => {
              settled = true;
              resolve({ status: 200, body: { stopped: true }, replayed: false, syncId: 0 });
            }),
          );
        }),
    } as unknown as Pick<Service, "execute">;
    const hub = new TurnHub();
    const turn = hub.start(working, caller, "ask-assistant", {});
    const ends: unknown[] = [];
    turn.listeners.add((event) => ends.push(event));
    await hub.close();
    expect(heard?.aborted).toBe(true);
    expect(settled).toBe(true);
    expect(ends).toEqual([
      {
        name: "error",
        data: {
          status: 503,
          error: {
            code: "unavailable",
            message: "OfRecord is restarting. Ask again.",
            request_id: null,
          },
        },
      },
    ]);
    // The work's own end, arriving after, changes nothing a listener heard.
    expect(turn.final?.name).toBe("error");
    // A turn asked for once the hub is closing ends at once, its work never started.
    let started = false;
    const late = hub.start(
      {
        execute: async () => {
          started = true;
        },
      } as unknown as Pick<Service, "execute">,
      caller,
      "ask-assistant",
      {},
    );
    expect(started).toBe(false);
    expect(late.final?.name).toBe("error");
  });

  it("forgets an ended turn ten minutes after it ended, with no other turn to sweep it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hub = new TurnHub();
    const turn = hub.start(service, caller, "ask-assistant", {});
    await new Promise((resolve) => setImmediate(resolve));
    expect(turn.final?.name).toBe("done");
    expect(kept(hub)).toBe(1);
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(kept(hub)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(kept(hub)).toBe(0);
  });
});
