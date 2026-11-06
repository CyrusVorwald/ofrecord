import { type APIRequestContext, type APIResponse, expect } from "@playwright/test";

async function parsed<T>(method: string, path: string, response: APIResponse): Promise<T> {
  const text = await response.text();
  expect(response.ok(), `${method} ${path} answered ${response.status()}: ${text}`).toBe(true);
  return (text ? JSON.parse(text) : {}) as T;
}

/** How many times a call the API answered busy is tried in all. */
const TRIES = 5;

/**
 * A call tried again, as any client of the API should, while it answers 503 "busy": a wait the
 * database cut short rolled the request back whole (`busyDatabase`, packages/service/src/errors.ts),
 * so the same request a moment later is safe, after the `Retry-After` it names.
 */
async function patiently(call: () => Promise<APIResponse>): Promise<APIResponse> {
  for (let tried = 1; ; tried++) {
    const response = await call();
    if (response.status() !== 503 || tried === TRIES) return response;
    const after = Number(response.headers()["retry-after"] ?? 1);
    await new Promise((resolve) => setTimeout(resolve, after * 1000 * tried));
  }
}

/** JSON calls on a signed-in context. A JSON body satisfies the API's cross-site check. */
export function api(ctx: APIRequestContext) {
  return {
    async get<T = Record<string, unknown>>(path: string) {
      return parsed<T>("GET", path, await patiently(() => ctx.get(path)));
    },
    async post<T = Record<string, unknown>>(path: string, body: Record<string, unknown> = {}) {
      return parsed<T>("POST", path, await patiently(() => ctx.post(path, { data: body })));
    },
    async patch<T = Record<string, unknown>>(path: string, body: Record<string, unknown> = {}) {
      return parsed<T>("PATCH", path, await patiently(() => ctx.patch(path, { data: body })));
    },
    /** A delete, with the JSON content type the cross-site check asks of a call with no body. */
    async delete<T = Record<string, unknown>>(path: string) {
      const headers = { "content-type": "application/json" };
      return parsed<T>("DELETE", path, await patiently(() => ctx.delete(path, { headers })));
    },
  };
}

/**
 * A refusal as the API answers it: its problem, with the sentence a person reads, and for a command
 * the engine refuses, the engine's own code under `refusal`.
 */
export interface Refused {
  error: { code: string; message: string };
  refusal?: { code: string; message: string };
}

/**
 * What the API answers a post it refuses, so a test asserts the page shows the server's own
 * sentence rather than pinning it. A refused post writes nothing.
 */
export async function refusal(
  ctx: APIRequestContext,
  path: string,
  body: Record<string, unknown> = {},
): Promise<Refused> {
  const response = await patiently(() => ctx.post(path, { data: body }));
  expect(response.ok(), `POST ${path} is refused`).toBe(false);
  return (await response.json()) as Refused;
}
