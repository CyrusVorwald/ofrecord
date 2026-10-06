import { type SQL, sql } from "drizzle-orm";

/** Array parameters: the `sql` template spreads a JS array into chunks, so arrays are built explicitly. */
const array = (type: "text" | "uuid") => (values: readonly string[]) =>
  sql`ARRAY[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::${sql.raw(type)}[]`;
export const textArray = array("text");
export const uuidArray = array("uuid");

/** The Projects the session's Actor may see, as a predicate on a `projects` row. */
export const visibleProject = sql`id = ANY((SELECT visible_project_ids())::uuid[])`;

export const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

/**
 * A definition list's rows: the Organization's, and those of the Projects the caller may read,
 * narrowed to one Project and the Organization's when the list names a Project.
 */
export const orgOrProject = (projectId: string | null | undefined, ctx: Readable) =>
  sql`(${projectId ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${projectId ?? null}::uuid)
      AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})`;
type Readable = { permissions: { projectFilter(permission: string): SQL } };
