import type { CaseDetail, ProcessDefinition } from "@ofrecord/schemas";
import type { APIRequestContext } from "@playwright/test";
import type { Page } from "../../src/lib/collections.ts";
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

/** A run's marker, the administrator's API, and a project of the test's own named for it. */
export async function ownProject(admin: { ctx: APIRequestContext }, name: string, run: string) {
  const project = await projectWithTemplate(admin.ctx, `${name} ${run}`);
  return { run, calls: api(admin.ctx), projectId: project.id, slug: project.slug };
}

/** The id of the project with `slug` the caller sees, if there is one. */
export async function projectId(ctx: APIRequestContext, slug: string): Promise<string | undefined> {
  const projects = await api(ctx).get<Page<{ id: string; slug: string }>>(
    "/api/v1/projects?limit=200",
  );
  return projects.items.find((p) => p.slug === slug)?.id;
}

/** Grants the active Member with `email` the Role named `role` in a project. */
export async function grantRole(
  ctx: APIRequestContext,
  email: string,
  role: string,
  projectId: string,
): Promise<void> {
  const calls = api(ctx);
  const members = await calls.get<Page<{ id: string; email: string }>>("/api/v1/members?limit=200");
  const roles = await calls.get<Page<{ id: string; name: string }>>("/api/v1/roles?limit=200");
  await calls.post("/api/v1/role-grants", {
    member_id: members.items.find((m) => m.email === email)?.id,
    role_id: roles.items.find((r) => r.name === role)?.id,
    project_id: projectId,
  });
}

/** Saves a new version of the project's process with `slug`, its current definition changed by `edit`. */
export async function saveDefinition(
  ctx: APIRequestContext,
  projectId: string,
  slug: string,
  edit: (current: ProcessDefinition) => ProcessDefinition,
): Promise<void> {
  const calls = api(ctx);
  const base = `/api/v1/projects/${projectId}/processes`;
  const processes = await calls.get<Page<{ id: string; slug: string }>>(`${base}?limit=200`);
  const id = processes.items.find((p) => p.slug === slug)?.id;
  const read = await calls.get<{ current_version: { definition: ProcessDefinition } }>(
    `${base}/${id}`,
  );
  await calls.post(`${base}/${id}/versions`, { definition: edit(read.current_version.definition) });
}

/**
 * Closes the case at `casePath`, if one was started, first removing what a command added and left
 * open, which would block closing it, and archives the project with this slug, if there is one, so
 * no later run or parallel worker finds either open.
 */
export async function cleanUp(
  ctx: APIRequestContext,
  casePath?: string,
  slug?: string,
): Promise<void> {
  const calls = api(ctx);
  if (casePath) {
    const read = await calls.get<CaseDetail>(casePath).catch(() => null);
    for (const r of read?.evaluation.requirements ?? []) {
      if (r.origin !== "added" || r.status === "withdrawn") continue;
      const body = { requirement_id: r.id, reason: "E2E cleanup" };
      await calls.post(`${casePath}/remove-requirement`, body).catch(() => {});
    }
    await calls.post(`${casePath}/close-case`, { reason: "E2E cleanup" }).catch(() => {});
  }
  const left = slug && (await projectId(ctx, slug).catch(() => undefined));
  if (left) await calls.post(`/api/v1/projects/${left}/archive`).catch(() => {});
}
