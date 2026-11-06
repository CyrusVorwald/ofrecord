import type { DefinitionSentences, ProcessDefinition, VerificationReport } from "@ofrecord/schemas";
import { type APIRequestContext, expect } from "@playwright/test";
import type { Page } from "../../src/lib/collections.ts";
import { api } from "./api.ts";
import { projectId } from "./projects.ts";

// An editor's draft as the server keeps it for its writer (wave 7, AU-11), read through the API, so
// a test waits on what is kept rather than on a request it may have missed or a fixed sleep.

/** The id of the process `process` (the purchase request unless named) in the project with `slug`. */
export async function processIdOf(
  ctx: APIRequestContext,
  slug: string,
  process = "purchase-request",
): Promise<string> {
  const project = await projectId(ctx, slug);
  const processes = await api(ctx).get<Page<{ id: string; slug: string }>>(
    `/api/v1/projects/${project}/processes?limit=200`,
  );
  return processes.items.find((p) => p.slug === process)?.id as string;
}

/** The writer's kept draft of the definition `subject` names (`process_id=…`), or none. */
export async function keptDraft(ctx: APIRequestContext, subject: string) {
  const read = await api(ctx).get<{ items: { place: string; body: string }[] }>(
    `/api/v1/unsent-texts?${subject}`,
  );
  return read.items.find((u) => u.place === "version" && u.body !== "")?.body;
}

/** Waits until the server keeps a draft of `subject` for its writer, or none once `none`. */
export const untilKept = (ctx: APIRequestContext, subject: string, none = false) =>
  expect.poll(async () => !!(await keptDraft(ctx, subject)), { timeout: 15_000 }).toBe(!none);

/** A saved process version, with the sentences and report the engine rendered when it was saved. */
interface ProcessVersion {
  definition: ProcessDefinition;
  sentences: DefinitionSentences;
  verification_report: VerificationReport;
}

/** The current version of the process `process` (the purchase request unless named) in the project with `slug`. */
export async function savedVersion(
  ctx: APIRequestContext,
  slug: string,
  process?: string,
): Promise<ProcessVersion> {
  const project = await projectId(ctx, slug);
  const id = await processIdOf(ctx, slug, process);
  const read = await api(ctx).get<{ current_version: ProcessVersion }>(
    `/api/v1/projects/${project}/processes/${id}`,
  );
  return read.current_version;
}

/** The current version's definition of the purchase request in the project with `slug`. */
export async function savedDefinition(
  ctx: APIRequestContext,
  slug: string,
): Promise<ProcessDefinition> {
  return (await savedVersion(ctx, slug)).definition;
}
