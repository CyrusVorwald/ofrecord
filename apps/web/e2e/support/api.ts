import { type APIRequestContext, type APIResponse, expect } from "@playwright/test";

/** JSON calls on a signed-in context. A JSON body satisfies the API's cross-site check. */
export interface Api {
  get<T = Record<string, unknown>>(path: string): Promise<T>;
  post<T = Record<string, unknown>>(path: string, body?: Record<string, unknown>): Promise<T>;
}

async function parsed<T>(method: string, path: string, response: APIResponse): Promise<T> {
  const text = await response.text();
  expect(response.ok(), `${method} ${path} answered ${response.status()}: ${text}`).toBe(true);
  return (text ? JSON.parse(text) : {}) as T;
}

export function api(ctx: APIRequestContext): Api {
  return {
    async get<T>(path: string) {
      return parsed<T>("GET", path, await ctx.get(path));
    },
    async post<T>(path: string, body: Record<string, unknown> = {}) {
      return parsed<T>("POST", path, await ctx.post(path, { data: body }));
    },
  };
}
