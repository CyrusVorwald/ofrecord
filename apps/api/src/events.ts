import type { Context } from "hono";
import { streamSSE } from "hono/streaming";

/** Server-sent events. Phase 1 emits a heartbeat; commands publish here once the service layer exists. */
export function eventsStream(c: Context) {
  return streamSSE(c, async (stream) => {
    let alive = true;
    stream.onAbort(() => {
      alive = false;
    });
    while (alive) {
      await stream.writeSSE({
        event: "heartbeat",
        data: JSON.stringify({ type: "heartbeat", at: Date.now() }),
      });
      await stream.sleep(15_000);
    }
  });
}
