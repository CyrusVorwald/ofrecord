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
