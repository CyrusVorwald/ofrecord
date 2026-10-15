import type { Service, TurnEvent } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { apiCallerFrom } from "./app-caller.ts";
import { apiErrorOf, errorResponse, notSignedIn } from "./caller.ts";
import { API_BASE } from "./router.ts";

/**
 * The assistant's turn, followed as it is worked (docs/api-surface.md, The assistant), as Claude
 * streams a completion: `POST /api/v1/conversations/ask/stream` takes `ask-assistant`'s body and
 * answers server-sent events: `round` as each round of the model begins, `text` with each piece of
 * the answer as it is written, and `work` with each entry of the work log as it happens; then
 * `done` with what `ask-assistant` answers, its citations, coverage note, and Drafts, once the
 * turn is stored, or `error` in the API's error shape. Nothing in the record is shown before the
 * server confirms it: the text is the model's, labelled as such, and Drafts arrive with `done`.
 * Closing the request stops the turn, and nothing of it is kept.
 */
export function bindAssistantStream(app: Hono<Env>, service: Service): void {
  app.post(`${API_BASE}/conversations/ask/stream`, async (c: Context) => {
    const caller = await apiCallerFrom(c, service);
    if (caller === null || caller === "bad_token") return errorResponse(c, notSignedIn());
    const input = await c.req.json().catch(() => null);
    const stop = new AbortController();
    c.req.raw.signal.addEventListener("abort", () => stop.abort());
    return streamSSE(c, async (stream) => {
      stream.onAbort(() => stop.abort());
      const emit = (event: TurnEvent) =>
        void stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
      try {
        const { body } = await service.execute(
          "ask-assistant",
          { ...caller, stream: { emit, signal: stop.signal } },
          input ?? {},
        );
        await stream.writeSSE({ event: "done", data: JSON.stringify(body) });
      } catch (error) {
        if (stop.signal.aborted) return;
        const failure = apiErrorOf(error);
        if (failure.status >= 500) console.error(c.get("requestId"), error);
        const request_id = c.get("requestId") ?? null;
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({
            error: { code: failure.code, message: failure.message, request_id },
          }),
        });
      }
    });
  });
}
