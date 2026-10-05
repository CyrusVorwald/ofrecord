import { sql } from "drizzle-orm";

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
