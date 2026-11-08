import { onlineManager, QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError } from "./api";
import { useLeaveGuard, wouldLose } from "./leave-guard";
import { change, drop, KEEPALIVE_MAX, slotOf } from "./outbox";

/** A write paused for the connection, as TanStack Query keeps one offline. */
const pausedWrite = (client: QueryClient) => {
  onlineManager.setOnline(false);
  void client
    .getMutationCache()
    .build(client, { mutationFn: async () => "sent", networkMode: "online" })
    .execute(undefined)
    .catch(() => undefined);
};

const unloading = () => {
  const event = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/** A slot of the outbox whose sends never answer, or whose first fails as `failing` says. */
const slot = (id: string, ordered = false, failing?: Error) => {
  let sent = 0;
  return slotOf<string, string, unknown>(id, {
    send: () => (failing && sent++ === 0 ? Promise.reject(failing) : new Promise(() => {})),
    pin: () => "r1",
    ...(ordered ? { ordered: true as const } : {}),
  });
};

afterEach(() => onlineManager.setOnline(true));

describe("the leave guard", () => {
  it("loses nothing with nothing waiting", () => {
    expect(wouldLose(new QueryClient())).toBe(false);
  });

  it("asks before leaving while a change waits for the connection, and not once it is armed no more", async () => {
    const client = new QueryClient();
    pausedWrite(client);
    await Promise.resolve();
    expect(wouldLose(client)).toBe(true);
    const { rerender, unmount } = renderHook(
      ({ armed }: { armed: boolean }) => useLeaveGuard(client, armed),
      { armed: true },
    );
    expect(unloading()).toBe(true);
    rerender({ armed: false });
    expect(unloading()).toBe(false);
    unmount();
  });

  it("does not ask when armed but nothing would be lost", () => {
    const client = new QueryClient();
    const { unmount } = renderHook(() => useLeaveGuard(client, true), undefined);
    expect(unloading()).toBe(false);
    unmount();
  });

  it("counts a page waiting offline, and online a page too large to send as the tab closes", () => {
    const client = new QueryClient();
    change(slot("guard:small"), "A few words", 60_000);
    expect(wouldLose(client)).toBe(false);
    onlineManager.setOnline(false);
    expect(wouldLose(client)).toBe(true);
    onlineManager.setOnline(true);
    change(slot("guard:large"), "x".repeat(KEEPALIVE_MAX + 1), 60_000);
    expect(wouldLose(client)).toBe(true);
    drop(slot("guard:large"));
    drop(slot("guard:small"));
  });

  it("counts a page whose save may have landed unanswered while newer text waits, which could then be refused", async () => {
    const client = new QueryClient();
    const lost = new ApiError(0, { error: { code: "network", message: "x", request_id: null } });
    const page = slot("guard:doubt", true, lost);
    change(page, "First", 0);
    await Promise.resolve();
    await Promise.resolve();
    change(page, "First, then more", 60_000);
    expect(wouldLose(client)).toBe(true);
  });

  it("asks before leaving while the outbox is busy, though the shell has not armed it", () => {
    const client = new QueryClient();
    const big = slot("guard:armed");
    const { unmount } = renderHook(() => useLeaveGuard(client, false), undefined);
    act(() => change(big, "x".repeat(KEEPALIVE_MAX + 1), 60_000));
    expect(unloading()).toBe(true);
    act(() => drop(big));
    unmount();
  });
});
