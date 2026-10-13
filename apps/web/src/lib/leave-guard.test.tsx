import { onlineManager, QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { renderHook } from "../testing/render-hook";
import { useLeaveGuard, wouldLose } from "./leave-guard";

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
});
