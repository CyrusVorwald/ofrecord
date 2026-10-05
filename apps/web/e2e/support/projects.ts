import type { APIRequestContext } from "@playwright/test";
import { api } from "./api.ts";

/**
 * A project of the test's own with the purchase request template enabled, created through the API,
 * so a version it saves never moves the process another worker reads.
 */
export async function projectWithTemplate(
  ctx: APIRequestContext,
  name: string,
): Promise<{ id: string; slug: string }> {
  const calls = api(ctx);
  const { id, slug } = await calls.post<{ id: string; slug: string }>("/api/v1/projects", {
    name,
  });
  await calls.post(`/api/v1/projects/${id}/enable-template`, { template: "purchase-request" });
  return { id, slug };
}

/**
 * Closes the case at `casePath`, if one was started, archives the project with this slug, if there
 * is one, and disposes of the context, so no later run or parallel worker finds either open.
 */
export async function cleanUp(
  ctx: APIRequestContext,
  slug: string,
  casePath?: string,
): Promise<void> {
  const calls = api(ctx);
  if (casePath)
    await calls.post(`${casePath}/close-case`, { reason: "E2E cleanup" }).catch(() => {});
  const read = await calls.get<{ items: { id: string; slug: string }[] }>(
    "/api/v1/projects?limit=200",
  );
  const left = read.items.find((p) => p.slug === slug);
  if (left) await calls.post(`/api/v1/projects/${left.id}/archive`).catch(() => {});
  await ctx.dispose();
}
