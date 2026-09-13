import type { Context } from "hono";
import { streamSSE } from "hono/streaming";

/**
 * Server-sent events. Every message is JSON with a `type`; there is no `event:` name so one listener
 * receives all of them, and `id:` carries the event id for later resumption. Phase 1 emits a heartbeat;
 * commands publish here once the service layer exists.
 */
export function eventsStream(c: Context) {
  return streamSSE(c, async (stream) => {
    let alive = true;
    let wake: (() => void) | undefined;
    stream.onAbort(() => {
      alive = false;
      wake?.();
    });
    let n = 0;
    while (alive) {
      n += 1;
      await stream.writeSSE({
        id: `heartbeat-${n}`,
        data: JSON.stringify({ type: "heartbeat", occurred_at: new Date().toISOString() }),
      });
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 15_000);
      });
    }
  });
}
