import { sql } from "drizzle-orm";

/** Array parameters: the `sql` template spreads a JS array into chunks, so arrays are built explicitly. */
export const textArray = (values: readonly string[]) =>
  values.length === 0
    ? sql`'{}'::text[]`
    : sql`ARRAY[${sql.join(
        values.map((v) => sql`${v}`),
        sql`, `,
      )}]::text[]`;

export const uuidArray = (values: readonly string[]) =>
  values.length === 0
    ? sql`'{}'::uuid[]`
    : sql`ARRAY[${sql.join(
        values.map((v) => sql`${v}::uuid`),
        sql`, `,
      )}]::uuid[]`;

export const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;
