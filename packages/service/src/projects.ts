import { refusals } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { notFound, refused } from "./errors.ts";
import type { OperationContext } from "./registry/definition.ts";
import { one, type Tx } from "./session/index.ts";
import { visibleProject } from "./sql.ts";

type Project = { name: string; archived_at: Date | null };

/**
 * The Project an operation names, read once: a write holds `FOR KEY SHARE`, which archiving's
 * `FOR UPDATE` waits on and a start's numbering does not. Not found when it does not exist or, with
 * `visible`, when the caller cannot see it, whatever they hold elsewhere.
 */
export async function readProject(
  tx: Tx,
  projectId: string,
  options: { lock: boolean; visible: boolean },
): Promise<Project> {
  const project = await one<Project>(
    tx,
    sql`SELECT name, archived_at FROM projects WHERE id = ${projectId}
         ${options.visible ? sql`AND ${visibleProject}` : sql``} ${options.lock ? sql`FOR KEY SHARE` : sql``}`,
  );
  if (!project) throw notFound("That project was not found.");
  return project;
}

/** Whether the caller sees the Project: a Role in it or across the Organization, an App's grant, or the System. */
export async function seesProject(tx: Tx, projectId: string): Promise<boolean> {
  return Boolean(
    await one(
      tx,
      sql`SELECT 1 AS seen FROM projects WHERE id = ${projectId} AND ${visibleProject}`,
    ),
  );
}

/** No case of an archived Project changes or starts, nor its definitions or records (DECISIONS.md). */
export function refuseIfArchived(project: Project): void {
  if (project.archived_at) throw refused(refusals.projectArchived(project.name));
}

/**
 * The archived guard for a write that reaches its Project through a row, run after the read; the
 * registry runs it for every write whose input names one. A row of the Organization, with no
 * Project, is never refused.
 */
export async function refuseArchived(tx: Tx, projectId: string | null): Promise<void> {
  if (projectId) refuseIfArchived(await readProject(tx, projectId, { lock: true, visible: false }));
}

/**
 * The caller may change definitions where they live, a Project or, for none, the Organization, and
 * the Project is open: what every write of an Object, Attribute, Form, or Policy checks first, in
 * one read of the Project.
 */
export async function mayDefine(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  projectId: string | null,
): Promise<void> {
  const project = projectId
    ? await readProject(ctx.tx, projectId, { lock: true, visible: true })
    : null;
  ctx.permissions.requireOn(projectId, "definitions");
  if (project) refuseIfArchived(project);
}
